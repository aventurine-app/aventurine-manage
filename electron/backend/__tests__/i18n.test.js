'use strict';

// The app's languages: resolving the choice, the preference file, catalogs,
// page translation (electron/i18nPolicy.js, electron/i18nHtml.js), and that
// every translation shipped in translations/ keeps its placeholders and tags.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const policy = require('../../i18nPolicy');
const { translatePage, keysOf } = require('../../i18nHtml');

const TRANSLATIONS = path.join(__dirname, '..', '..', '..', 'translations');

// A new database's categories are named in the app's language (seed.js), and
// a category name may be at most 18 characters (handlers/categories.js), so
// every shipped wording of a default category has to fit.
test('i18n: every translated default category name fits a category name', () => {
    const { DEFAULT_CATEGORIES } = require('../seed');
    const MAX = 18;
    for (const { code } of policy.LANGUAGES.filter((l) => l.code !== policy.SOURCE_LANGUAGE)) {
        const { all } = policy.loadCatalog(TRANSLATIONS, code);
        for (const [, english] of DEFAULT_CATEGORIES) {
            const name = all.get(english) || english;
            assert.ok(name.length <= MAX, `${code}: "${name}" (${english}) is over ${MAX} characters`);
        }
    }
});

test('i18n: "system" follows the OS, matching the tag, then the language', () => {
    assert.equal(policy.resolveLanguage('system', ['de-DE', 'en-US']), 'de');
    assert.equal(policy.resolveLanguage('system', ['pt-BR']), 'pt-BR');
    assert.equal(policy.resolveLanguage('system', ['pt-PT']), 'pt-BR');
    assert.equal(policy.resolveLanguage('system', ['es_MX']), 'es');
    assert.equal(policy.resolveLanguage('system', ['ja-JP', 'fr-CA']), 'fr');
    assert.equal(policy.resolveLanguage('system', ['ja-JP']), 'en');
    assert.equal(policy.resolveLanguage('system', []), 'en');
    assert.equal(policy.resolveLanguage('es', ['de-DE']), 'es');
});

test('i18n: the choice is saved and read back; anything else reads as system', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'i18n-pref-'));
    assert.equal(policy.readLanguageChoice(dir), 'system');
    policy.writeLanguageChoice(dir, 'fr');
    assert.equal(policy.readLanguageChoice(dir), 'fr');
    assert.throws(() => policy.writeLanguageChoice(dir, 'xx'));
    fs.writeFileSync(path.join(dir, policy.PREFERENCE_FILE), '{"language":"xx"}');
    assert.equal(policy.readLanguageChoice(dir), 'system');
    const errors = [];
    fs.writeFileSync(path.join(dir, policy.PREFERENCE_FILE), 'not json');
    assert.equal(policy.readLanguageChoice(dir, { onError: (e) => errors.push(e) }), 'system');
    assert.equal(errors.length, 1);
});

test('i18n: catalogs merge their files; pages*.json stays out of the scripts dictionary', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'i18n-cat-'));
    fs.mkdirSync(path.join(dir, 'es'));
    fs.writeFileSync(path.join(dir, 'es', 'shell.json'), JSON.stringify({ 'Save  it': 'Guárdalo', Blank: '' }));
    fs.writeFileSync(path.join(dir, 'es', 'pages.json'), JSON.stringify({ Title: 'Título' }));
    fs.writeFileSync(path.join(dir, 'es', 'broken.json'), '{');
    const errors = [];
    const { all, scripts } = policy.loadCatalog(dir, 'es', { onError: (e) => errors.push(e) });
    assert.equal(all.get('Save it'), 'Guárdalo', 'keys are whitespace-normalized');
    assert.equal(all.get('Title'), 'Título');
    assert.equal(all.has('Blank'), false, 'an empty translation shows the English');
    assert.deepEqual(Object.keys(scripts), ['Save it']);
    assert.equal(errors.length, 1, 'a bad file is reported and skipped');
    assert.equal(policy.loadCatalog(dir, 'en').all.size, 0);
});

test('i18n: problems() catches a lost placeholder or tag', () => {
    assert.deepEqual(policy.problems('Hi {name}', 'Hola {name}'), []);
    assert.equal(policy.problems('Hi {name}', 'Hola').length, 1);
    assert.equal(policy.problems('a <strong>b</strong>', 'a b').length, 1);
    assert.deepEqual(policy.problems('a <strong>b</strong>', '<strong>b</strong> a'), []);
});

test('i18n: a page is translated in place, segments, attributes and <html lang>', () => {
    const html = `<!DOCTYPE html>
<html lang="en"><head><title>Aventurine Manage | Budgets</title></head><body>
  <p class="x">Whether the symbol sits <strong>before</strong> the number.</p>
  <button aria-label="Close" title="Close">×</button>
  <h2>Cash Flow<span class="tip" aria-label="Income on the left" data-tip="Income on the left"><span class="icon"></span></span></h2>
  <span class="nav-label" translate="no">Manage</span>
  <div>Import &amp; export</div>
</body></html>`;
    assert.deepEqual(keysOf(html), [
        'Aventurine Manage | Budgets',
        'Whether the symbol sits <strong>before</strong> the number.',
        'Cash Flow',
        'Import & export',
        'Close', 'Close', 'Income on the left', 'Income on the left',
    ]);
    const catalog = new Map([
        ['Aventurine Manage | Budgets', 'Aventurine Manage | Presupuestos'],
        ['Whether the symbol sits <strong>before</strong> the number.', 'Si el símbolo va <strong>antes</strong> del número.'],
        ['Cash Flow', 'Flujo de caja'],
        ['Close', 'Cerrar'],
        ['Income on the left', 'Ingresos a la "izquierda"'],
        ['Import & export', 'Importar y exportar <ya>'],
        ['Manage', 'Gestionar'],
    ]);
    const out = translatePage(html, { lang: 'es', catalog });
    assert.match(out, /<html lang="es">/);
    assert.match(out, /<title>Aventurine Manage \| Presupuestos<\/title>/);
    assert.match(out, /Si el símbolo va <strong>antes<\/strong> del número\./);
    assert.match(out, /aria-label="Cerrar" title="Cerrar"/);
    assert.match(out, /<h2>Flujo de caja<span class="tip" aria-label="Ingresos a la &quot;izquierda&quot;"/);
    assert.match(out, /translate="no">Manage</, 'translate="no" is left alone');
    assert.match(out, /<div>Importar y exportar &lt;ya&gt;<\/div>/, 'plain text is escaped on the way in');
    assert.equal(translatePage(html, { lang: 'es', catalog: new Map() }).replace('lang="es"', 'lang="en"'), html,
        'an empty catalog changes nothing but the language');
});

test('i18n: every shipped translation keeps its placeholders and tags', () => {
    const problems = [];
    for (const { code } of policy.LANGUAGES) {
        const dir = path.join(TRANSLATIONS, code);
        if (!fs.existsSync(dir)) continue;
        for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json'))) {
            const entries = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
            for (const [english, translation] of Object.entries(entries)) {
                if (typeof translation !== 'string') { problems.push(`${code}/${file}: "${english}" is not a string`); continue; }
                if (!translation) continue;
                for (const p of policy.problems(english, translation)) problems.push(`${code}/${file}: "${english}": ${p}`);
            }
        }
    }
    assert.deepEqual(problems, []);
});
