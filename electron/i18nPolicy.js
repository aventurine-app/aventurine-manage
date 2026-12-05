'use strict';

// ─── i18nPolicy.js ──────────────────────────────────────────────────────────
// The pure rules behind the app's languages (electron/i18n.js does the I/O
// and holds the current state).
//
// Languages: English, Spanish, French, German and Brazilian Portuguese. The
// user's choice is "system" (the default) or one of those codes, kept in
// <userData>/language.json beside update-preferences.json. "system" follows
// the OS's preferred languages, so a Spanish Windows opens in Spanish and an
// unsupported one in English.
//
// Translations live in translations/<code>/*.json at the repo root, each file
// a flat { "English": "translation" } object. The key is the English exactly
// as the code or page has it, with runs of whitespace collapsed to one space,
// so re-indenting a page never orphans a translation but changing a word
// does (the screen then shows the new English until it is translated again;
// electron/scripts/i18n.js lists what is missing). Files named pages*.json
// hold text only the pages' HTML uses; every other file is also sent to the
// renderer for I18N.t() (static/js/core/i18n.js), so a string both use (a
// button's "Cancel") belongs in those.
//
// Placeholders are {name}; I18N.tn() picks between a "one" and an "other"
// English form by the language's plural rules, then translates the form it
// picked. That covers all five languages (French and Portuguese count 0 as
// "one", which Intl.PluralRules knows).

const fs = require('fs');
const path = require('path');

const LANGUAGES = Object.freeze([
    Object.freeze({ code: 'en',    name: 'English' }),
    Object.freeze({ code: 'es',    name: 'Español' }),
    Object.freeze({ code: 'fr',    name: 'Français' }),
    Object.freeze({ code: 'de',    name: 'Deutsch' }),
    Object.freeze({ code: 'pt-BR', name: 'Português (Brasil)' }),
]);

const SOURCE_LANGUAGE = 'en';
const SYSTEM = 'system';
const CODES = new Set(LANGUAGES.map((l) => l.code));

/** True for 'system' and every supported language code. */
function isValidChoice(choice) {
    return choice === SYSTEM || CODES.has(choice);
}

/**
 * The language to show for a choice. 'system' takes the first of the OS's
 * preferred languages the app has, matching the whole tag first ("pt-BR")
 * and then the language alone ("es-MX" → es, "pt-PT" → pt-BR, the app's only
 * Portuguese). Anything unmatched is English.
 */
function resolveLanguage(choice, systemLanguages = []) {
    if (CODES.has(choice)) return choice;
    const byLower = new Map(LANGUAGES.map((l) => [l.code.toLowerCase(), l.code]));
    for (const tag of systemLanguages) {
        if (typeof tag !== 'string' || !tag) continue;
        const lower = tag.toLowerCase().replace(/_/g, '-');
        if (byLower.has(lower)) return byLower.get(lower);
        const primary = lower.split('-')[0];
        const match = LANGUAGES.find((l) => l.code.toLowerCase().split('-')[0] === primary);
        if (match) return match.code;
    }
    return SOURCE_LANGUAGE;
}

// ── Preference file ─────────────────────────────────────────────────────────

const PREFERENCE_FILE = 'language.json';

// A missing file is the normal first-run case. An unreadable or malformed one
// falls back to 'system' too, but is reported, because it means a choice the
// user made has been lost.
function readLanguageChoice(dir, { onError = () => {} } = {}) {
    let raw;
    try {
        raw = fs.readFileSync(path.join(dir, PREFERENCE_FILE), 'utf8');
    } catch (err) {
        if (err.code !== 'ENOENT') onError(err);
        return SYSTEM;
    }
    try {
        const { language } = JSON.parse(raw);
        return isValidChoice(language) ? language : SYSTEM;
    } catch (err) {
        onError(err);
        return SYSTEM;
    }
}

// Write-then-rename, as updatePolicy.js does, so a crash mid-write leaves the
// previous file intact. Throws, so the caller can say the change wasn't saved.
function writeLanguageChoice(dir, choice) {
    if (!isValidChoice(choice)) throw new TypeError(`unknown language: ${choice}`);
    const file = path.join(dir, PREFERENCE_FILE);
    const tmp = `${file}.tmp`;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify({ language: choice }));
    fs.renameSync(tmp, file);
}

// ── Catalogs ────────────────────────────────────────────────────────────────

/** The lookup form of a string: whitespace runs collapsed, ends trimmed. */
function normalize(text) {
    return String(text).replace(/\s+/g, ' ').trim();
}

/** Replace {name} placeholders from `vars`; unknown names stay as written. */
function fill(text, vars) {
    if (!vars) return text;
    return text.replace(/\{(\w+)\}/g, (m, key) => (Object.hasOwn(vars, key) ? String(vars[key]) : m));
}

/** Files whose entries only the pages' HTML uses (see the header). */
const isPagesFile = (name) => /^pages[\w-]*\.json$/i.test(name);

/**
 * Reads translations/<code>/*.json into
 *   { all: Map(English → translation), scripts: { English: translation } }
 * `scripts` is what the renderer receives (every file except pages*.json).
 * English has no files and comes back empty. A file that cannot be read or
 * parsed is reported and skipped, so one bad file costs its own strings, not
 * the whole language. Empty translations are skipped too: an entry someone
 * has not filled in yet must show the English, not a blank.
 */
function loadCatalog(translationsDir, code, { onError = () => {} } = {}) {
    const all = new Map();
    const scripts = Object.create(null);
    if (code === SOURCE_LANGUAGE || !CODES.has(code)) return { all, scripts };
    const dir = path.join(translationsDir, code);
    let files;
    try {
        files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
    } catch (err) {
        onError(err);
        return { all, scripts };
    }
    for (const file of files) {
        let entries;
        try {
            entries = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
        } catch (err) {
            onError(new Error(`${code}/${file}: ${err.message}`));
            continue;
        }
        const toScripts = !isPagesFile(file);
        for (const [english, translation] of Object.entries(entries)) {
            if (typeof translation !== 'string' || !translation.trim()) continue;
            const key = normalize(english);
            all.set(key, translation);
            if (toScripts) scripts[key] = translation;
        }
    }
    return { all, scripts };
}

/**
 * What is wrong with a translation, as a list of messages (empty when fine):
 * a {placeholder} added or lost, or, for HTML, a tag added or lost. Checked
 * by the test suite and electron/scripts/i18n.js, never at runtime.
 */
function problems(english, translation) {
    const out = [];
    const placeholders = (s) => (s.match(/\{\w+\}/g) || []).sort().join(' ');
    if (placeholders(english) !== placeholders(translation)) {
        out.push(`placeholders differ: [${placeholders(english)}] vs [${placeholders(translation)}]`);
    }
    const tags = (s) => (s.match(/<\/?[a-z][^>]*>/gi) || []).map((t) => t.replace(/\s+/g, ' ')).sort().join(' ');
    if (tags(english) !== tags(translation)) {
        out.push(`markup differs: [${tags(english)}] vs [${tags(translation)}]`);
    }
    return out;
}

module.exports = {
    LANGUAGES,
    SOURCE_LANGUAGE,
    SYSTEM,
    PREFERENCE_FILE,
    isValidChoice,
    resolveLanguage,
    readLanguageChoice,
    writeLanguageChoice,
    normalize,
    fill,
    isPagesFile,
    loadCatalog,
    problems,
};
