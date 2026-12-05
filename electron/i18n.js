'use strict';

// ─── i18n.js ────────────────────────────────────────────────────────────────
// The app's language, in the main process: the user's choice (Preferences →
// Format → Language), the catalog for the language it resolves to, and the
// three places that catalog is used (main-process code calls i18n.t(), which
// electron/scripts/i18n.js looks for, as it looks for I18N.t() in static/):
//
//   translatePage(html)  every page as main.js servePage hands it out
//   stringsScript()      app://aventurine/i18n/strings.js, the dictionary
//                        static/js/core/i18n.js reads for I18N.t()
//   t() / tn()           the main process's own words (native dialogs)
//
// The rules (languages, resolving "system", the preference file, catalog
// files) are i18nPolicy.js; the HTML work is i18nHtml.js. A change of
// language takes effect on the next page load: the renderer reloads itself
// once setLanguage resolves (static/js/shell/settings.js).

const { app, ipcMain } = require('electron');
const {
    LANGUAGES, SOURCE_LANGUAGE, SYSTEM, isValidChoice, resolveLanguage,
    readLanguageChoice, writeLanguageChoice, loadCatalog, normalize, fill,
} = require('./i18nPolicy');
const { translatePage: translateHtml } = require('./i18nHtml');

let translationsDir = null;
let prefsDir = null;
let choice = SYSTEM;
let language = SOURCE_LANGUAGE;
let catalog = { all: new Map(), scripts: Object.create(null) };
let script = null;
let plurals = new Intl.PluralRules(SOURCE_LANGUAGE);

const logError = (err) => console.error('[i18n]', err.message);

function systemLanguages() {
    try { return app.getPreferredSystemLanguages(); } catch { return [app.getLocale()]; }
}

function apply(nextChoice) {
    choice = nextChoice;
    language = resolveLanguage(choice, systemLanguages());
    catalog = loadCatalog(translationsDir, language, { onError: logError });
    plurals = new Intl.PluralRules(language);
    script = null;
}

/** The current state, as Preferences shows it. */
function state() {
    return { choice, language, languages: LANGUAGES.map((l) => ({ ...l })) };
}

/** `html` in the current language (unchanged apart from <html lang> in English). */
function translatePage(html) {
    return translateHtml(html, { lang: language, catalog: catalog.all });
}

/** The renderer's dictionary as a script, built once per language. */
function stringsScript() {
    if (script === null) {
        script = `window.I18N_STRINGS = ${JSON.stringify(catalog.scripts)};\n`;
    }
    return script;
}

/** A main-process string in the current language; {name} placeholders from vars. */
function t(text, vars) {
    const tr = catalog.all.get(normalize(text));
    return fill(tr === undefined ? text : tr, vars);
}

/** The "one" or "other" English form for `count`, translated. */
function tn(count, one, other, vars) {
    return t(plurals.select(count) === 'one' ? one : other, vars);
}

/**
 * Call once the app is ready (userData is final by then), before the first
 * window and before anything that can show a dialog.
 */
function initI18n({ translationsDir: dir, onLanguageChange = () => {} }) {
    translationsDir = dir;
    prefsDir = app.getPath('userData');
    apply(readLanguageChoice(prefsDir, { onError: logError }));

    ipcMain.handle('i18n:get-state', () => state());
    // Resolves to { ok, state } or { ok: false, error: code }; the renderer
    // words the error and reloads on ok. Nothing here touches its windows.
    ipcMain.handle('i18n:set-language', (_e, next) => {
        if (!isValidChoice(next)) return { ok: false, error: 'unknown_language' };
        try {
            writeLanguageChoice(prefsDir, next);
        } catch (err) {
            logError(err);
            return { ok: false, error: 'not_saved' };
        }
        apply(next);
        // Saved and applied already; a failure here (relabelling the open
        // database) is logged, not reported as a failed switch.
        try { onLanguageChange(); } catch (err) { logError(err); }
        return { ok: true, state: state() };
    });
}

module.exports = { initI18n, translatePage, stringsScript, t, tn };
