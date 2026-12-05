'use strict';

// ─── scripts/i18n.js ────────────────────────────────────────────────────────
// Keeps the translations in translations/<language>/ in step with the English
// in the code. Run from electron/:
//
//   node scripts/i18n.js check            every language: missing, broken, unused
//   node scripts/i18n.js todo <lang>      the English <lang> still lacks, as JSON
//                                         stubs grouped by the file they belong in
//   node scripts/i18n.js prune            drop entries nothing uses any more
//
// The English comes from four places:
//   pages     each page's HTML with its partials spliced in, read the way the
//             app translates it (electron/i18nHtml.js)
//   scripts   string literals passed to I18N.t() / I18N.tn() under static/js
//             (and I18N.tc('context', 'text'), keyed 'context|text'),
//             and to T_(), the no-op marker files shared with the backend use
//             (txparse.js, plan/sim/): their words stay English there and are
//             translated where the page shows them, through I18N.t(value)
//   main      the same for i18n.t() / i18n.tn() in electron/*.js
//   server    the messages the backend throws (bad('…'), new ApiError('…')),
//             which the renderer shows through I18N.t(); snake_case codes
//             ("db_locked") are codes, not words, and are skipped; and T_()
//             in the backend, which marks the default names seed.js writes
//             into a new database through the main process's i18n.t()
//
// A call whose text is not a literal (I18N.t(label)) must say why on its
// line with an `i18n-dynamic` comment, meaning the words were put in the
// catalog some other way (a table of I18N.t() calls, a server message); any
// other non-literal call is an error, because its English would never be
// found. A template literal with ${…} is an error too: use a {placeholder}.
//
// `check` exits 1 on an extraction error or a broken translation (a lost
// placeholder or tag, a scripts string kept in a pages*.json file the
// renderer never receives). Missing translations are reported, not fatal:
// the screen shows the English until they are done.

const fs = require('fs');
const path = require('path');
const {
    LANGUAGES, SOURCE_LANGUAGE, normalize, isPagesFile, problems,
} = require('../i18nPolicy');
const { keysOf } = require('../i18nHtml');

const ROOT = path.resolve(__dirname, '..', '..');
const TRANSLATIONS = path.join(ROOT, 'translations');
const PAGES_DIR = path.join(ROOT, 'pages');
const STATIC_JS = path.join(ROOT, 'static', 'js');
const ELECTRON = path.join(ROOT, 'electron');

/** Generated or third-party scripts, never translated. */
const SKIP_SCRIPTS = new Set(['vendor', 'merchant-icons.js', 'icon-data.js']);

// ── Reading the English ─────────────────────────────────────────────────────

function walk(dir, skip = new Set()) {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (skip.has(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walk(full, skip));
        else if (entry.name.endsWith('.js')) out.push(full);
    }
    return out.sort();
}

function unescapeJs(body) {
    return body.replace(/\\(u\{[\da-f]+\}|u[\da-f]{4}|x[\da-f]{2}|[\s\S])/gi, (m, e) => {
        if (e[0] === 'u' && e[1] === '{') return String.fromCodePoint(parseInt(e.slice(2, -1), 16));
        if (e[0] === 'u' || e[0] === 'x') return String.fromCharCode(parseInt(e.slice(1), 16));
        return { n: '\n', t: '\t', r: '\r', 0: '\0' }[e] ?? (e === '\n' ? '' : e);
    });
}

/** Skips whitespace and comments from i; returns the next index. */
function skipSpace(src, i) {
    for (;;) {
        while (i < src.length && /\s/.test(src[i])) i++;
        if (src.startsWith('//', i)) { const nl = src.indexOf('\n', i); i = nl < 0 ? src.length : nl + 1; continue; }
        if (src.startsWith('/*', i)) { const end = src.indexOf('*/', i + 2); i = end < 0 ? src.length : end + 2; continue; }
        return i;
    }
}

/** A quoted or template literal at i: { value, end, dynamic } or null. */
function readLiteral(src, i) {
    const quote = src[i];
    if (quote !== '"' && quote !== "'" && quote !== '`') return null;
    let j = i + 1;
    while (j < src.length && src[j] !== quote) {
        if (src[j] === '\\') j++;
        j++;
    }
    const raw = src.slice(i + 1, j);
    return { value: unescapeJs(raw), end: j + 1, dynamic: quote === '`' && raw.includes('${') };
}

/** Skips one argument (balanced brackets, strings) from i to its comma. */
function skipArgument(src, i) {
    let depth = 0;
    while (i < src.length) {
        const c = src[i];
        if (c === '"' || c === "'" || c === '`') { i = readLiteral(src, i).end; continue; }
        if (c === '(' || c === '[' || c === '{') depth++;
        else if (c === ')' || c === ']' || c === '}') { if (depth === 0) return i; depth--; }
        else if (c === ',' && depth === 0) return i;
        i++;
    }
    return i;
}

/**
 * A string argument at i: literals joined by +. Returns
 * { value, end } when it is one, { error } for ${…}, or null when it is not
 * a literal at all (a variable, a call).
 */
function readStringArgument(src, i) {
    let value = '';
    let first = true;
    for (;;) {
        i = skipSpace(src, i);
        const lit = readLiteral(src, i);
        if (!lit) return first ? null : { value, end: i };
        if (lit.dynamic) return { error: '${…} in a translated string: use a {placeholder}' };
        value += lit.value;
        first = false;
        const after = skipSpace(src, lit.end);
        if (src[after] !== '+') return { value, end: after };
        i = after + 1;
    }
}

/**
 * `src` with every comment's text replaced by spaces (newlines kept, so line
 * numbers hold), leaving strings, templates and regex literals alone. Enough
 * of a tokenizer for this codebase: a "/" starts a regex after an operator or
 * an opening bracket, otherwise it is division.
 */
function blankComments(src) {
    const out = src.split('');
    const blank = (from, to) => { for (let k = from; k < to; k++) if (out[k] !== '\n') out[k] = ' '; };
    let i = 0;
    let prev = '';
    while (i < src.length) {
        const c = src[i];
        if (c === '"' || c === "'" || c === '`') {
            let j = i + 1;
            while (j < src.length && src[j] !== c) { if (src[j] === '\\') j++; j++; }
            i = j + 1; prev = c; continue;
        }
        if (c === '/' && src[i + 1] === '/') {
            const nl = src.indexOf('\n', i);
            const end = nl < 0 ? src.length : nl;
            blank(i, end); i = end; continue;
        }
        if (c === '/' && src[i + 1] === '*') {
            const close = src.indexOf('*/', i + 2);
            const end = close < 0 ? src.length : close + 2;
            blank(i, end); i = end; continue;
        }
        if (c === '/' && (prev === '' || /[(,=:[!&|?{};+\-*%<>~^]/.test(prev))) {
            let j = i + 1;
            let inClass = false;
            while (j < src.length && src[j] !== '\n') {
                if (src[j] === '\\') { j += 2; continue; }
                if (src[j] === '[') inClass = true;
                else if (src[j] === ']') inClass = false;
                else if (src[j] === '/' && !inClass) break;
                j++;
            }
            i = j + 1; prev = '/'; continue;
        }
        if (!/\s/.test(c)) prev = c;
        i++;
    }
    return out.join('');
}

const lineAt = (src, i) => src.slice(0, i).split('\n').length;
const lineText = (src, i) => {
    const start = src.lastIndexOf('\n', i) + 1;
    const end = src.indexOf('\n', i);
    return src.slice(start, end < 0 ? src.length : end);
};

/**
 * Every string `pattern`'s calls pass in `src`: { text, line } entries plus
 * { line, error } problems. `plural` is the name of the tn-style call, whose
 * first argument is the count and whose next two are strings.
 */
function extractCalls(source, pattern, { plural = 'tn', literalsOnly = false } = {}) {
    const found = [];
    const errors = [];
    const src = blankComments(source);
    pattern.lastIndex = 0;
    let m;
    while ((m = pattern.exec(src))) {
        let i = m.index + m[0].length;
        const name = m.slice(2).find(Boolean);
        const isPlural = name === plural;
        if (isPlural) i = skipArgument(src, i) + 1;
        // tc('context', 'text'): one entry, keyed 'context|text'.
        if (name === 'tc') {
            const ctx = readStringArgument(src, i);
            const at = ctx && !ctx.error ? skipSpace(src, ctx.end) : -1;
            const text = at >= 0 && src[at] === ',' ? readStringArgument(src, at + 1) : null;
            if (!text || text.error) errors.push({ line: lineAt(src, i), error: 'tc() needs a literal context and text' });
            else found.push({ text: `${ctx.value}|${text.value}`, line: lineAt(src, i) });
            continue;
        }
        const wanted = isPlural ? 2 : 1;
        for (let k = 0; k < wanted; k++) {
            const arg = readStringArgument(src, i);
            const line = lineAt(src, i);
            if (arg === null) {
                if (!literalsOnly && !/i18n-dynamic/.test(lineText(source, i))) {
                    errors.push({ line, error: `${name}() needs a literal string (or an i18n-dynamic comment)` });
                }
                break;
            }
            if (arg.error) { errors.push({ line, error: arg.error }); break; }
            if (arg.value !== arg.value.trim()) {
                errors.push({ line, error: 'a translated string must not start or end with whitespace' });
            }
            found.push({ text: arg.value, line });
            i = skipSpace(src, arg.end);
            if (src[i] === ',') i++;
        }
    }
    return { found, errors };
}

const RENDERER_CALL = /(^|[^\w$.])(?:I18N\.(t|tn|tc)|(T_))\(/g;
const MAIN_CALL = /(^|[^\w$.])i18n\.(t|tn)\(/g;
const SERVER_CALL = /(^|[^\w$.])(bad|new ApiError)\(/g;
const SEED_CALL = /(^|[^\w$.])(T_)\(/g;

/** The catalog file a source file's strings belong in. */
function groupOf(file) {
    const rel = path.relative(ROOT, file).split(path.sep).join('/');
    if (rel.startsWith('pages/')) return 'pages';
    if (rel.startsWith('static/js/plan/')) return 'plan';
    if (rel.startsWith('static/js/core/') || rel.startsWith('static/js/shell/')) return 'shell';
    if (rel.startsWith('static/js/')) return 'manage';
    if (rel.startsWith('electron/backend/')) return 'server';
    return 'main';
}

/**
 * Everything the app asks to have translated, as a Map of key →
 * { group, sources: [file:line], scripts: bool } plus extraction errors.
 * `scripts` marks keys the renderer or main process looks up through t(),
 * which must therefore sit outside pages*.json.
 */
function collectEnglish() {
    const keys = new Map();
    const errors = [];
    const add = (text, group, source, scripts) => {
        const key = normalize(text);
        if (!key) return;
        const entry = keys.get(key);
        if (!entry) { keys.set(key, { group, sources: [source], scripts }); return; }
        entry.sources.push(source);
        if (scripts && !entry.scripts) { entry.scripts = true; entry.group = group; }
    };

    const include = /<!--\s*@include\s+([\w-]+)\s*-->/g;
    for (const name of fs.readdirSync(PAGES_DIR).filter((f) => f.endsWith('.html')).sort()) {
        const html = fs.readFileSync(path.join(PAGES_DIR, name), 'utf8')
            .replace(include, (_, part) => fs.readFileSync(path.join(PAGES_DIR, 'partials', `${part}.html`), 'utf8'));
        for (const key of keysOf(html)) add(key, 'pages', `pages/${name}`, false);
    }

    const scan = (files, pattern, options) => {
        for (const file of files) {
            const src = fs.readFileSync(file, 'utf8');
            const rel = path.relative(ROOT, file);
            const { found, errors: errs } = extractCalls(src, pattern, options);
            found.forEach(({ text, line }) => add(text, groupOf(file), `${rel}:${line}`, true));
            errs.forEach(({ line, error }) => errors.push(`${rel}:${line}: ${error}`));
        }
    };
    scan(walk(STATIC_JS, SKIP_SCRIPTS), RENDERER_CALL);
    scan(fs.readdirSync(ELECTRON).filter((f) => f.endsWith('.js')).map((f) => path.join(ELECTRON, f)), MAIN_CALL);

    // Server messages: literal first arguments that read as words.
    for (const file of walk(path.join(ELECTRON, 'backend'), new Set(['__tests__']))) {
        const src = fs.readFileSync(file, 'utf8');
        const rel = path.relative(ROOT, file);
        const { found } = extractCalls(src, SERVER_CALL, { plural: null, literalsOnly: true });
        found.filter(({ text }) => !/^[a-z0-9_]+$/.test(text))
            .forEach(({ text, line }) => add(text, 'server', `${rel}:${line}`, true));
        const seeded = extractCalls(src, SEED_CALL, { plural: null });
        seeded.found.forEach(({ text, line }) => add(text, 'server', `${rel}:${line}`, true));
        seeded.errors.forEach(({ line, error }) => errors.push(`${rel}:${line}: ${error}`));
    }
    return { keys, errors };
}

// ── Reading the translations ────────────────────────────────────────────────

/** translations/<code>/*.json as [{ file, entries }] (raw, as written). */
function readLanguage(code) {
    const dir = path.join(TRANSLATIONS, code);
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort()
        .map((file) => ({ file, entries: JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) }));
}

function report(code, keys) {
    const files = readLanguage(code);
    const where = new Map();
    const broken = [];
    for (const { file, entries } of files) {
        for (const [english, translation] of Object.entries(entries)) {
            const key = normalize(english);
            if (typeof translation !== 'string') { broken.push(`${code}/${file}: "${english}" is not a string`); continue; }
            if (!translation.trim()) continue;
            if (where.has(key)) broken.push(`${code}/${file}: "${english}" is also in ${where.get(key).file}`);
            where.set(key, { file, translation });
            problems(english, translation).forEach((p) => broken.push(`${code}/${file}: "${english}": ${p}`));
        }
    }
    const missing = [];
    for (const [key, info] of keys) {
        const hit = where.get(key);
        if (!hit) { missing.push(key); continue; }
        if (info.scripts && isPagesFile(hit.file)) {
            broken.push(`${code}/${hit.file}: "${key}" is used by a script (${info.sources[0]}), so it belongs in ${info.group}.json`);
        }
    }
    const unused = [...where.keys()].filter((k) => !keys.has(k));
    return { files, missing, broken, unused };
}

// ── Commands ────────────────────────────────────────────────────────────────

function check() {
    const { keys, errors } = collectEnglish();
    let failed = errors.length > 0;
    errors.forEach((e) => console.error(`error: ${e}`));
    const lines = [];
    for (const { code } of LANGUAGES) {
        if (code === SOURCE_LANGUAGE) continue;
        const { missing, broken, unused } = report(code, keys);
        broken.forEach((b) => console.error(`error: ${b}`));
        if (broken.length) failed = true;
        lines.push(`${code}: ${keys.size - missing.length} of ${keys.size} translated`
            + `${broken.length ? `, ${broken.length} broken` : ''}${unused.length ? `, ${unused.length} unused` : ''}`);
    }
    console.log(lines.join('; '));
    if (failed) process.exitCode = 1;
}

function todo(code, only) {
    if (!LANGUAGES.some((l) => l.code === code) || code === SOURCE_LANGUAGE) {
        throw new Error(`usage: todo <${LANGUAGES.filter((l) => l.code !== SOURCE_LANGUAGE).map((l) => l.code).join('|')}> [group]`);
    }
    const { keys, errors } = collectEnglish();
    errors.forEach((e) => console.error(`error: ${e}`));
    const { missing } = report(code, keys);
    const byGroup = new Map();
    for (const key of missing) {
        const { group } = keys.get(key);
        if (only && group !== only) continue;
        if (!byGroup.has(group)) byGroup.set(group, {});
        byGroup.get(group)[key] = '';
    }
    for (const [group, stubs] of byGroup) {
        console.log(`// ${code}/${group}.json (${Object.keys(stubs).length})`);
        console.log(JSON.stringify(stubs, null, 2));
    }
}

function prune() {
    const { keys } = collectEnglish();
    for (const { code } of LANGUAGES) {
        if (code === SOURCE_LANGUAGE) continue;
        for (const { file, entries } of readLanguage(code)) {
            const kept = Object.fromEntries(Object.entries(entries).filter(([english]) => keys.has(normalize(english))));
            const dropped = Object.keys(entries).length - Object.keys(kept).length;
            if (!dropped) continue;
            fs.writeFileSync(path.join(TRANSLATIONS, code, file), `${JSON.stringify(kept, null, 2)}\n`);
            console.log(`${code}/${file}: dropped ${dropped}`);
        }
    }
}

if (require.main === module) {
    const [command, ...args] = process.argv.slice(2);
    try {
        if (command === 'check') check();
        else if (command === 'todo') todo(args[0], args[1]);
        else if (command === 'prune') prune();
        else {
            console.error('usage: node scripts/i18n.js check | todo <lang> [group] | prune');
            process.exitCode = 2;
        }
    } catch (err) {
        console.error(err.message);
        process.exitCode = 1;
    }
}

module.exports = { collectEnglish, extractCalls, report };
