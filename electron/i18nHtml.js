'use strict';

// ─── i18nHtml.js ────────────────────────────────────────────────────────────
// Translates a page's HTML as the app:// handler serves it (main.js
// servePage), so a page arrives in the user's language with no flash of
// English and no markup changes in pages/. Pure: the catalog is passed in.
//
// It is enough of a parser to know which text sits inside which element, and
// every node keeps its offsets in the source. Translations are spliced into
// the original string at those offsets; everything left alone (comments,
// indentation, attributes) comes out byte for byte.
//
// What counts as one piece of text (a "segment"): a run of text and inline
// elements (a, b, strong, span, br…) between block boundaries, such as a
// description's whole sentence with its <strong>s, because word order changes
// between languages. A run that is one element alone (<span>Light</span>) is
// unwrapped to that element's content, and so is each element of a run with
// only whitespace between its elements (a row of buttons). A segment with no
// tags is looked up and written back as plain text (entities decoded, then
// escaped), so it shares its catalog entry with the same words in I18N.t();
// one with tags is looked up as HTML and its translation inserted as is. An
// element with no text at either end of a run (an icon, an info tip's span)
// is left out of the sentence and read on its own, attributes and all.
//
// Never translated: script, style, svg, pre, textarea and the like (SKIP),
// anything inside translate="no", text with no letters, and a run that is only
// code (<code>, <kbd>). Attributes: alt, title, aria-label, aria-description,
// placeholder and data-tip (the app's tooltips).
//
// Kept in step with the website's scripts/i18n/html.js, which it was adapted
// from (aventurine-app.com); the two differ only in what they look for.

const { normalize } = require('./i18nPolicy');

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta',
    'source', 'track', 'wbr']);
/* Their content is text up to the matching close tag, never markup. */
const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title']);
const INLINE = new Set(['a', 'abbr', 'b', 'bdi', 'bdo', 'br', 'cite', 'code', 'data', 'del', 'dfn',
    'em', 'i', 'ins', 'kbd', 'mark', 'q', 's', 'samp', 'small', 'span', 'strong', 'sub', 'sup',
    'time', 'u', 'var', 'wbr']);
/* An inline element of this kind on its own is code or a key name, not prose. */
const CODE = new Set(['code', 'kbd', 'samp', 'var']);
const SKIP = new Set(['script', 'style', 'textarea', 'svg', 'math', 'pre', 'noscript',
    'iframe', 'canvas', 'video', 'audio', 'object']);
const TEXT_ATTRS = new Set(['alt', 'title', 'aria-label', 'aria-description', 'placeholder', 'data-tip']);

/* Start tags that close an open <p>, and the other optional end tags. Only the
   top of the stack is checked. */
const P_CLOSERS = new Set(['address', 'article', 'aside', 'blockquote', 'details', 'div', 'dl',
    'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header',
    'hr', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'table', 'ul']);
const CLOSED_BY = {
    p:      P_CLOSERS,
    li:     new Set(['li']),
    dt:     new Set(['dt', 'dd']),
    dd:     new Set(['dt', 'dd']),
    option: new Set(['option', 'optgroup']),
    tr:     new Set(['tr']),
    td:     new Set(['td', 'th', 'tr']),
    th:     new Set(['td', 'th', 'tr']),
};

// ── Parsing ─────────────────────────────────────────────────────────────────

function readAttributes(html, from, tagEnd) {
    const attrs = [];
    let i = from;
    while (i < tagEnd) {
        while (i < tagEnd && /[\s/]/.test(html[i])) i++;
        if (i >= tagEnd) break;
        const nameStart = i;
        while (i < tagEnd && !/[\s"'>/=]/.test(html[i])) i++;
        const name = html.slice(nameStart, i).toLowerCase();
        if (!name) { i++; continue; }
        while (i < tagEnd && /\s/.test(html[i])) i++;
        let value = null;
        let vStart = -1;
        let vEnd = -1;
        let quote = '';
        if (html[i] === '=') {
            i++;
            while (i < tagEnd && /\s/.test(html[i])) i++;
            if (html[i] === '"' || html[i] === "'") {
                quote = html[i];
                vStart = i + 1;
                vEnd = html.indexOf(quote, vStart);
                if (vEnd < 0) vEnd = tagEnd;
                i = vEnd + 1;
            } else {
                vStart = i;
                while (i < tagEnd && !/[\s>]/.test(html[i])) i++;
                vEnd = i;
            }
            value = html.slice(vStart, vEnd);
        }
        attrs.push({ name, value, nameStart, vStart, vEnd, quote });
    }
    return attrs;
}

/* The end of a start tag: the first ">" outside a quoted attribute value. */
function tagEndFrom(html, i) {
    let quote = '';
    for (; i < html.length; i++) {
        const c = html[i];
        if (quote) { if (c === quote) quote = ''; } else if (c === '"' || c === "'") quote = c;
        else if (c === '>') return i;
    }
    return html.length;
}

/**
 * Parses `html` into a tree of { type, name, attrs, start, openEnd, end,
 * children, parent } nodes. Offsets index into `html`: start..openEnd is the
 * start tag, start..end the whole element. Text and comment nodes carry start
 * and end only.
 */
function parse(html) {
    const root = { type: 'root', name: '#root', children: [], start: 0, end: html.length, attrs: [] };
    const stack = [root];
    const top = () => stack[stack.length - 1];
    const closeTop = (at) => { stack.pop().end = at; };
    const addText = (start, end) => {
        if (end > start) top().children.push({ type: 'text', start, end, parent: top() });
    };

    let i = 0;
    let textStart = 0;
    while (i < html.length) {
        const lt = html.indexOf('<', i);
        if (lt < 0) break;
        const next = html[lt + 1];

        if (html.startsWith('<!--', lt)) {
            addText(textStart, lt);
            const close = html.indexOf('-->', lt + 4);
            const end = close < 0 ? html.length : close + 3;
            top().children.push({ type: 'comment', start: lt, end, parent: top() });
            i = textStart = end;
            continue;
        }
        if (next === '!' || next === '?') {
            addText(textStart, lt);
            const end = html.indexOf('>', lt) + 1 || html.length;
            top().children.push({ type: 'doctype', start: lt, end, parent: top() });
            i = textStart = end;
            continue;
        }
        if (next === '/') {
            const m = /^<\/([a-zA-Z][\w:-]*)\s*>/.exec(html.slice(lt, lt + 64));
            if (!m) { i = lt + 1; continue; }
            addText(textStart, lt);
            const name = m[1].toLowerCase();
            const at = stack.findLastIndex((n) => n.name === name);
            if (at > 0) {
                while (stack.length - 1 > at) closeTop(lt);
                closeTop(lt + m[0].length);
            }
            i = textStart = lt + m[0].length;
            continue;
        }
        if (!/[a-zA-Z]/.test(next || '')) { i = lt + 1; continue; }

        addText(textStart, lt);
        const nameEnd = lt + 1 + /^[a-zA-Z][\w:-]*/.exec(html.slice(lt + 1, lt + 65))[0].length;
        const name = html.slice(lt + 1, nameEnd).toLowerCase();
        const tagEnd = tagEndFrom(html, nameEnd);
        const selfClosing = html[tagEnd - 1] === '/';

        while (CLOSED_BY[top().name] && CLOSED_BY[top().name].has(name)) closeTop(lt);

        const el = {
            type: 'element', name, attrs: readAttributes(html, nameEnd, selfClosing ? tagEnd - 1 : tagEnd),
            start: lt, nameEnd, openEnd: tagEnd + 1, end: tagEnd + 1, children: [], parent: top(),
        };
        top().children.push(el);
        i = textStart = tagEnd + 1;

        if (VOID.has(name) || selfClosing) continue;
        if (RAW_TEXT.has(name)) {
            const close = html.toLowerCase().indexOf(`</${name}`, el.openEnd);
            const contentEnd = close < 0 ? html.length : close;
            if (contentEnd > el.openEnd) el.children.push({ type: 'text', start: el.openEnd, end: contentEnd, parent: el });
            const closeEnd = close < 0 ? html.length : html.indexOf('>', close) + 1;
            el.end = closeEnd;
            i = textStart = closeEnd;
            continue;
        }
        stack.push(el);
    }
    addText(textStart, html.length);
    while (stack.length > 1) closeTop(html.length);
    return root;
}

// ── Entities ────────────────────────────────────────────────────────────────

const NAMED = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', times: '×', middot: '·',
    mdash: '—', ndash: '–', hellip: '…', rarr: '→', larr: '←', copy: '©', bull: '•', minus: '−',
    lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', thinsp: ' ',
};

function decodeEntities(s) {
    return s.replace(/&(#\d+|#x[\da-f]+|[a-z]+);/gi, (m, body) => {
        if (body[0] === '#') {
            const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
            return Number.isFinite(code) ? String.fromCodePoint(code) : m;
        }
        return Object.hasOwn(NAMED, body.toLowerCase()) ? NAMED[body.toLowerCase()] : m;
    });
}

const escapeText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttr = (s, quote) => escapeText(s).replace(quote === "'" ? /'/g : /"/g, quote === "'" ? '&#39;' : '&quot;');

// ── Finding the text ────────────────────────────────────────────────────────

const attr = (el, name) => {
    const a = el.attrs && el.attrs.find((x) => x.name === name);
    return a ? a.value : null;
};

const hasTags = (s) => /<[a-z/][^>]*>/i.test(s);
const hasLetters = (s) => /\p{L}/u.test(decodeEntities(s.replace(/<[^>]*>/g, ' ')).replace(/&\w+;/g, ' '));

function isInlineContent(node, memo) {
    if (node.type === 'text') return true;
    if (node.type !== 'element') return false;
    if (memo.has(node)) return memo.get(node);
    const inline = INLINE.has(node.name) && attr(node, 'translate') !== 'no'
        && node.children.every((c) => isInlineContent(c, memo));
    memo.set(node, inline);
    return inline;
}

/**
 * Everything translatable in `html`, as
 *   { root, segments: [{ start, end, text }], attrs: [{ start, end, text, name, quote }] }
 * Segment and attribute text is raw (entities as written).
 */
function findTranslatable(html) {
    const root = parse(html);
    const memo = new Map();
    const segments = [];
    const visited = [];

    const isWhitespace = (n) => n.type === 'text' && !html.slice(n.start, n.end).trim();
    /** The text inside a node, tags and attributes left out. */
    const textOf = (n) => (n.type === 'text' ? html.slice(n.start, n.end)
        : (n.children || []).map(textOf).join(''));
    // An element with no text of its own at either end of a run (an icon, an
    // info tip) is not part of the sentence: it is peeled off and visited on
    // its own, so "Cash Flow" is one entry and its tip's words another.
    const isBare = (n) => n.type === 'element' && !textOf(n).trim();

    function addRun(run) {
        for (;;) {
            while (run.length && isWhitespace(run[0])) run.shift();
            while (run.length && isWhitespace(run[run.length - 1])) run.pop();
            if (run.length > 1 && isBare(run[0])) { visit(run.shift()); continue; }
            if (run.length > 1 && isBare(run[run.length - 1])) { visit(run.pop()); continue; }
            break;
        }
        if (!run.length) return;
        if (run.length === 1 && run[0].type === 'element') {
            if (!CODE.has(run[0].name)) visit(run[0]);
            return;
        }
        // Elements with only whitespace between them are separate items (a
        // row of buttons), not a sentence, which has words between its tags.
        if (run.every((n) => n.type === 'element' || isWhitespace(n))) {
            run.forEach((n) => { if (n.type === 'element') addRun([n]); });
            return;
        }
        let start = run[0].start;
        let end = run[run.length - 1].end;
        while (/\s/.test(html[start])) start++;
        while (end > start && /\s/.test(html[end - 1])) end--;
        const text = html.slice(start, end);
        if (hasLetters(text)) segments.push({ start, end, text });
        else run.forEach((n) => { if (n.type === 'element') visit(n); });
    }

    function collect(parent) {
        let run = [];
        for (const child of parent.children) {
            if (isInlineContent(child, memo)) { run.push(child); continue; }
            addRun(run);
            run = [];
            if (child.type === 'element') visit(child);
        }
        addRun(run);
    }

    function visit(el) {
        if (attr(el, 'translate') === 'no') return;
        visited.push(el);
        if (SKIP.has(el.name)) return;
        collect(el);
    }

    collect(root);

    const attrs = [];
    for (const el of visited) {
        for (const a of el.attrs) {
            if (a.vStart < 0 || !TEXT_ATTRS.has(a.name) || !hasLetters(a.value)) continue;
            attrs.push({ start: a.vStart, end: a.vEnd, text: a.value, name: a.name, quote: a.quote });
        }
    }
    segments.sort((a, b) => a.start - b.start);
    attrs.sort((a, b) => a.start - b.start);
    return { root, segments, attrs };
}

/**
 * The catalog key for a segment or attribute value: plain text (entities
 * decoded) unless it carries tags, in which case the HTML as written.
 */
function keyOf(raw) {
    return hasTags(raw) ? normalize(raw) : normalize(decodeEntities(raw));
}

// ── Translating ─────────────────────────────────────────────────────────────

/** The edit that sets <html lang> (the renderer's I18N.locale and the screen
 *  reader's), or null for a fragment with no <html>. */
function langEdit(root, lang) {
    const htmlEl = root.children.find((c) => c.type === 'element');
    if (!htmlEl || htmlEl.name !== 'html') return null;
    const a = htmlEl.attrs.find((x) => x.name === 'lang');
    if (a && a.vStart >= 0) return { start: a.vStart, end: a.vEnd, text: lang };
    return { start: htmlEl.nameEnd, end: htmlEl.nameEnd, text: ` lang="${lang}"` };
}

/**
 * `html` in `lang`, translated from `catalog` (a Map of key → translation,
 * i18nPolicy.loadCatalog's `all`). Text with no translation stays English and
 * is reported to `onMissing(key)` when given (electron/scripts/i18n.js uses
 * that; the app does not).
 */
function translatePage(html, { lang, catalog, onMissing }) {
    const { root, segments, attrs } = findTranslatable(html);
    const edits = [];
    for (const seg of segments) {
        const key = keyOf(seg.text);
        const tr = catalog.get(key);
        if (tr === undefined) { if (onMissing) onMissing(key); continue; }
        edits.push({ start: seg.start, end: seg.end, text: hasTags(seg.text) ? tr : escapeText(tr) });
    }
    for (const a of attrs) {
        const key = normalize(decodeEntities(a.text));
        const tr = catalog.get(key);
        if (tr === undefined) { if (onMissing) onMissing(key); continue; }
        edits.push({ start: a.start, end: a.end, text: escapeAttr(tr, a.quote || '"') });
    }
    const langChange = langEdit(root, lang);
    if (langChange) edits.push(langChange);
    // Splice from the end so earlier offsets stay valid. No two edits
    // overlap: attribute values sit inside start tags, text between them.
    edits.sort((a, b) => b.start - a.start);
    let out = html;
    for (const e of edits) out = out.slice(0, e.start) + e.text + out.slice(e.end);
    return out;
}

/** Every catalog key `html` asks for, segments then attributes. */
function keysOf(html) {
    const { segments, attrs } = findTranslatable(html);
    return [...segments.map((s) => keyOf(s.text)), ...attrs.map((a) => normalize(decodeEntities(a.text)))];
}

module.exports = { parse, findTranslatable, translatePage, keysOf, keyOf, decodeEntities, hasLetters };
