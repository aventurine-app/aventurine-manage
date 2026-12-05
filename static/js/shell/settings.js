'use strict';

// ─── Settings widget wiring ─────────────────────────────────────────────────
// The settings widgets live in the title-bar Preferences modal (spliced in
// from pages/partials/chrome.html on every page). We wire every instance on
// the page independently — selectors use classes, not IDs, for that reason.

(function () {
    // ── Currency symbol ───────────────────────────────────────────────────────

    function wireCurrencyInput(input) {
        const row = input.closest('.settings-currency-row');
        const preview = row?.querySelector('.settings-currency-preview');
        if (!preview) return;

        const renderPreview = () => {
            // formatCurrency (currency.js) bakes in the symbol, group/decimal
            // style, symbol position, and hide-cents — so the preview tracks
            // every Format setting at once.
            preview.textContent = formatCurrency(1234.56);
        };

        input.value = CURRENCY_SYMBOL;
        renderPreview();

        input.addEventListener('input', () => {
            setCurrencySymbol(input.value);
            renderPreview();
            // Keep any other live instance of this input in sync.
            document.querySelectorAll('.settings-currency-input').forEach(other => {
                if (other !== input) other.value = input.value;
                const otherPreview = other.closest('.settings-currency-row')
                    ?.querySelector('.settings-currency-preview');
                if (otherPreview) otherPreview.textContent = preview.textContent;
            });
        });

        // Re-show the canonical value on blur so an empty input doesn't
        // look broken (setCurrencySymbol already falls back to '$').
        input.addEventListener('blur', () => { input.value = CURRENCY_SYMBOL; });
    }

    document.querySelectorAll('.settings-currency-input').forEach(wireCurrencyInput);


    // ── Mode and theme ────────────────────────────────────────────────────────
    // Two choices (shell/theme-init.js, window.appTheme, owns the keys and the
    // painter): the mode, Light / Dark / System, and the theme, Default or one
    // of the theme files in the user's themes folder (electron/themes.js). Every
    // theme has a light and a dark half, so the mode applies whatever the theme.
    //
    // A change swaps tokens on <html> (and the theme's <link>), so everything
    // painted by CSS updates at once. Only the charts go stale, since they write
    // token values into their options at draw time; the 'themechange' event
    // (the same shape as 'currencychange') makes them repaint from the state
    // they hold. It fires after the new theme file has loaded, so they read the
    // new colours. This used to reload the page instead, which closed the open
    // Settings modal.

    const _prefersDark = window.matchMedia('(prefers-color-scheme: dark)');
    const themesApi = window.electronThemes;

    /** The Default theme's swatch colours (theme.css: layout, container,
     *  primary), and the stand-ins for any a theme file does not declare. */
    const DEFAULT_PREVIEW = {
        light: { bg: '#f5f5f5', surface: '#ffffff', accent: '#1677ff' },
        dark:  { bg: '#000000', surface: '#141414', accent: '#1668dc' },
    };
    const DEFAULT_THEME = { id: '', name: I18N.t('Default'), preview: DEFAULT_PREVIEW };

    /** The theme files last listed; null until the first list arrives. */
    let fileThemes = null;

    async function repaint(opts) {
        await appTheme.apply(opts);
        window.dispatchEvent(new CustomEvent('themechange', {
            detail: { mode: appTheme.mode(), effectiveMode: appTheme.effectiveMode(), theme: appTheme.theme() },
        }));
    }

    function setMode(mode) {
        localStorage.setItem('color-mode', mode);
        return repaint();
    }

    function setTheme(id) {
        localStorage.setItem('app-theme', id);
        return repaint();
    }

    /** One picker tile: the theme's page, card and accent in the mode now
     *  painted, and its name. */
    function themeTile(theme) {
        const mode = appTheme.effectiveMode();
        const own = theme.preview[mode] || {};
        const fallback = DEFAULT_PREVIEW[mode];

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'settings-theme-btn';
        btn.setAttribute('role', 'radio');
        btn.dataset.themeId = theme.id;
        btn.title = theme.id ? `${theme.name} (${theme.id}.css)` : theme.name;

        const swatch = document.createElement('div');
        swatch.className = 'settings-theme-swatch';
        swatch.style.setProperty('--sw-bg', own.bg || fallback.bg);
        swatch.style.setProperty('--sw-surface', own.surface || fallback.surface);
        swatch.style.setProperty('--sw-accent', own.accent || fallback.accent);

        const label = document.createElement('span');
        label.className = 'settings-theme-label';
        label.textContent = theme.name;

        btn.append(swatch, label);
        btn.addEventListener('click', () => setTheme(theme.id));
        return btn;
    }

    function renderThemeTiles() {
        const themes = [DEFAULT_THEME, ...(fileThemes || [])];
        document.querySelectorAll('.settings-theme-options').forEach(box => {
            box.replaceChildren(...themes.map(themeTile));
        });
        syncThemeControls();
    }

    /** Reflect the stored choices on every picker instance. */
    function syncThemeControls() {
        const current = appTheme.theme();
        document.querySelectorAll('.settings-theme-btn').forEach(btn => {
            const on = btn.dataset.themeId === current;
            btn.classList.toggle('active', on);
            btn.setAttribute('aria-checked', String(on));
        });
        const mode = appTheme.mode();
        document.querySelectorAll('.settings-pref-radio[name="color-mode"]').forEach(radio => {
            radio.checked = radio.value === mode;
        });
    }

    /** Re-read the themes folder. A chosen theme whose file has gone falls
     *  back to Default, so the picker never shows nothing chosen. */
    async function loadThemes() {
        if (!themesApi) return;
        try {
            fileThemes = await themesApi.list();
        } catch (err) {
            console.error('[themes] listing the themes folder failed:', err);
            return;
        }
        const current = appTheme.theme();
        if (current && !fileThemes.some(t => t.id === current)) await setTheme('');
        renderThemeTiles();
    }

    function wireThemeControls() {
        renderThemeTiles();
        loadThemes();

        document.querySelectorAll('.settings-pref-radio[name="color-mode"]').forEach(radio => {
            radio.addEventListener('change', () => { if (radio.checked) setMode(radio.value); });
        });
        // Re-resolve live when the OS flips while System is selected.
        _prefersDark.addEventListener('change', () => {
            if (appTheme.mode() === 'system') repaint();
        });

        document.querySelectorAll('.settings-theme-folder').forEach(btn => {
            if (!themesApi) { btn.hidden = true; return; }
            btn.addEventListener('click', async () => {
                const res = await themesApi.openFolder().catch(() => ({ ok: false }));
                if (res.ok) return;
                // Ant (widgets/ant.js) is on every page but the sign-in page.
                if (window.Ant) Ant.message.error(I18N.t('The themes folder could not be opened.'));
                else console.error('[themes] the themes folder could not be opened:', res.error);
            });
        });

        // A theme file was saved, added or removed: re-list, and reload the
        // chosen one so an edit shows without leaving the page.
        if (themesApi) {
            themesApi.onChanged(async () => {
                await loadThemes();
                if (appTheme.theme()) await repaint({ reload: true });
            });
        }
    }

    wireThemeControls();


    // Every change funnels through 'themechange' (a pick, the OS flipping, a
    // file edit). The tiles are redrawn here once rather than at each call
    // site, since their swatches show the mode now painted.
    window.addEventListener('themechange', renderThemeTiles);


    // ── Display preferences (localStorage-backed pill toggles + selects) ───────
    // Density / symbol-position / hide-cents are simple radio pill toggles backed
    // by localStorage; number-format is a select. Each may exist twice (page +
    // title-bar modal), so we keep every instance in sync on change.

    function wirePrefRadios(name, key, fallback, onChange) {
        const saved = localStorage.getItem(key) ?? fallback;
        document.querySelectorAll(`.settings-pref-radio[name="${name}"]`).forEach(radio => {
            if (radio.value === saved) radio.checked = true;
            radio.addEventListener('change', () => {
                if (!radio.checked) return;
                document.querySelectorAll(`.settings-pref-radio[name="${name}"][value="${radio.value}"]`)
                    .forEach(r => { r.checked = true; });
                onChange(radio.value);
            });
        });
    }

    wirePrefRadios('ui-density', 'ui-density', '', (v) => {
        if (v === 'compact') document.documentElement.dataset.density = 'compact';
        else delete document.documentElement.dataset.density;
        localStorage.setItem('ui-density', v);
    });
    // Merchant brand icons (avatar.js), on by default. Off falls every avatar
    // back to the initials circle; refreshMerchantAvatars converts the ones
    // already drawn, so the change lands on the open page without a reload.
    wirePrefRadios('merchant_icons', 'merchant_icons', '1', (v) => {
        localStorage.setItem('merchant_icons', v);
        if (window.refreshMerchantAvatars) window.refreshMerchantAvatars();
    });
    // These setters (currency.js) persist and fire 'currencychange' for re-render.
    wirePrefRadios('symbol_position', 'symbol_position', 'prefix', (v) => setSymbolPosition(v));
    wirePrefRadios('hide_cents', 'hide_cents', '', (v) => setHideCents(v === '1'));
    wirePrefRadios('negative_style', 'negative_style', 'minus', (v) => setNegativeStyle(v));
    // The dots that run along a plan's links on the Plan page, which follows
    // a change through 'flowmotionchange' (static/js/plan/main.js).
    wirePrefRadios('flow-motion', 'flow-motion', 'on', (v) => {
        localStorage.setItem('flow-motion', v);
        window.dispatchEvent(new Event('flowmotionchange'));
    });
    // Read at use time by the Transactions date-filter quick ranges ("This week").
    wirePrefRadios('week_start', 'week_start', 'sunday', (v) => localStorage.setItem('week_start', v));

    // Format selects (number grouping + date style). Same shape: seed from
    // localStorage, persist via the currency.js setter, keep instances in sync.
    function wireSelect(selector, key, fallback, setter) {
        document.querySelectorAll(selector).forEach(sel => {
            sel.value = localStorage.getItem(key) || fallback;
            sel.addEventListener('change', () => {
                setter(sel.value);
                document.querySelectorAll(selector).forEach(o => { o.value = sel.value; });
            });
        });
    }
    wireSelect('.settings-number-format', 'number_format', 'us', setNumberFormat);
    wireSelect('.settings-date-format', 'date_format', 'long', setDateFormat);

    // ── Language (Electron only) ──────────────────────────────────────────────
    // Kept by the main process (electron/i18n.js), which translates each page
    // as it serves it, so a change reloads the window. The options are the
    // languages' own names; "System" also names the language it resolves to.
    async function wireLanguage() {
        if (!window.electronI18n) return;
        let state;
        try {
            state = await window.electronI18n.getState();
        } catch (err) {
            console.error('[settings] language state unavailable:', err);
            return;
        }
        const resolved = state.languages.find(l => l.code === state.language);
        const options = [
            { value: 'system', label: I18N.t('System ({language})', { language: resolved ? resolved.name : state.language }) },
            ...state.languages.map(l => ({ value: l.code, label: l.name })),
        ];
        document.querySelectorAll('.settings-language').forEach(sel => {
            sel.replaceChildren(...options.map(({ value, label }) => new Option(label, value)));
            sel.value = state.choice;
            sel.addEventListener('change', async () => {
                const chosen = sel.value;
                const res = await window.electronI18n.setLanguage(chosen)
                    .catch(err => {
                        console.error('[settings] language not saved:', err);
                        return { ok: false };
                    });
                if (res.ok) {
                    location.reload();
                    return;
                }
                sel.value = state.choice;
                UI.toast(I18N.t('The language could not be saved.'), { type: 'error' });
            });
        });
        document.querySelectorAll('.settings-language-row').forEach(row => { row.hidden = false; });
    }
    wireLanguage();

    // Keep the currency preview chip in step with any Format change.
    window.addEventListener('currencychange', () => {
        document.querySelectorAll('.settings-currency-preview').forEach(p => {
            p.textContent = formatCurrency(1234.56);
        });
    });


    // ── Zoom (Electron only) ───────────────────────────────────────────────────
    // The control drives the shared zoom API in zoom.js. NOTE: zoom.js loads
    // AFTER this file (see scripts.html order), so window.aventurineZoom does not
    // exist while settings.js executes and wiring it here would do nothing. Defer
    // to DOMContentLoaded, by which point every body script (including zoom.js)
    // has run. The row stays hidden in a plain browser, where
    // window.aventurineZoom is absent.

    function wireZoom() {
        if (!window.aventurineZoom) return;
        document.querySelectorAll('.settings-zoom-row').forEach(row => { row.hidden = false; });

        const render = () => {
            document.querySelectorAll('.settings-zoom-value').forEach(el => {
                el.textContent = window.aventurineZoom.percent() + '%';
            });
        };
        document.querySelectorAll('[data-zoom-action]').forEach(btn => {
            btn.addEventListener('click', () => {
                const action = btn.dataset.zoomAction;
                if (action === 'in') window.aventurineZoom.zoomIn();
                else if (action === 'out') window.aventurineZoom.zoomOut();
                else if (action === 'reset') window.aventurineZoom.reset();
            });
        });
        window.addEventListener('zoomchange', render);
        render();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', wireZoom);
    } else {
        wireZoom();
    }


    // ── Restore defaults ───────────────────────────────────────────────────────
    // Clears every Preference back to its first-run default: the localStorage
    // display/format prefs AND the DB-backed transaction-matching settings. We
    // reload afterwards so every widget re-seeds from defaults in one shot,
    // rather than hand-resetting each control. Confirmed first — it's a wide
    // reset (though it only touches settings, never financial data).

    const PREF_KEYS = [
        'color-mode', 'app-theme', 'ui-density', 'merchant_icons', 'currency_symbol', 'number_format',
        'symbol_position', 'hide_cents', 'negative_style', 'date_format', 'week_start',
        'zoom_level', 'flow-motion',
    ];

    async function restoreDefaults() {
        if (!window.confirm(I18N.t('Reset all preferences to their defaults? This affects only settings, not your financial data.'))) {
            return;
        }
        // Reset the DB-backed matching setting to its seed value.
        await saveAppSetting('tx_auto_match', 'on')
            .catch(() => { /* non-critical; defaults still apply on reload */ });
        // Snap the live zoom back to 100% before clearing its key (a stored
        // webContents zoom otherwise survives the reload).
        if (window.aventurineZoom) window.aventurineZoom.reset();
        PREF_KEYS.forEach(k => localStorage.removeItem(k));
        // The language lives in the main process; its default is "System".
        if (window.electronI18n) {
            await window.electronI18n.setLanguage('system')
                .catch(() => { /* non-critical; the reload still resets the rest */ });
        }
        location.reload();
    }

    document.querySelectorAll('.settings-restore-defaults').forEach(btn => {
        btn.addEventListener('click', restoreDefaults);
    });


    // ── Security: auto-lock + database encryption ──────────────────────────────
    // Auto-lock is localStorage-backed (default on, 5 min); autolock.js listens
    // for the 'autolockchange' event to re-arm. The encryption row opens the
    // dedicated modal (encryption.js) and shows the current encrypted/plain
    // state.
    //
    // Encryption is listed FIRST and the two auto-lock rows depend on it: locking
    // re-prompts for the password, so on a plaintext DB there is no password to
    // prompt for and the timer would have no effect. Both rows are therefore
    // dimmed until the DB is encrypted, rather than being controls with no
    // effect. The stored preference is not changed while dimmed, so encrypting a
    // DB restores the last selected value. Encrypt/decrypt reloads the page (see
    // core/encryption.js), so this state is read once at load and never
    // re-fetched.

    function setAutolockLabel(slider) {
        const label = slider.closest('.settings-threshold-control')
            ?.querySelector('.settings-autolock-value');
        if (label) label.textContent = slider.value + ' min';
    }

    // Pending until /api/db/status responds. Starts false so the controls do not
    // flash as usable on a plaintext DB; a failed status fetch falls back to
    // true, so an unreadable state does not disable the settings.
    let dbEncrypted = false;

    // Two independent conditions: the timer row needs encryption AND the
    // auto-lock switch on; the switch itself only needs encryption.
    function applyAutolockState() {
        const on = localStorage.getItem('auto_lock') !== '0';
        document.querySelectorAll('.settings-autolock-row').forEach(r => {
            r.classList.toggle('settings-row-disabled', !dbEncrypted);
        });
        document.querySelectorAll('.settings-pref-radio[name="auto_lock"]')
            .forEach(radio => { radio.disabled = !dbEncrypted; });
        document.querySelectorAll('.settings-autolock-slider').forEach(s => {
            s.disabled = !(dbEncrypted && on);
        });
        document.querySelectorAll('.settings-autolock-timer-row').forEach(r => {
            r.classList.toggle('settings-row-disabled', !(dbEncrypted && on));
        });
    }

    wirePrefRadios('auto_lock', 'auto_lock', '1', (v) => {
        localStorage.setItem('auto_lock', v);
        applyAutolockState();
        window.dispatchEvent(new Event('autolockchange'));
    });

    document.querySelectorAll('.settings-autolock-slider').forEach(slider => {
        slider.value = localStorage.getItem('auto_lock_minutes') || '5';
        setAutolockLabel(slider);
        slider.addEventListener('input', () => {
            document.querySelectorAll('.settings-autolock-slider').forEach(other => {
                if (other !== slider) other.value = slider.value;
                setAutolockLabel(other);
            });
            setAutolockLabel(slider);
        });
        slider.addEventListener('change', () => {
            localStorage.setItem('auto_lock_minutes', slider.value);
            window.dispatchEvent(new Event('autolockchange'));
        });
    });
    applyAutolockState();

    // Encryption: reflect current state, gate the auto-lock rows on it, and show
    // the action rows that state allows. A plaintext database offers Encrypt
    // only; an encrypted one offers Change and Remove only. Every row starts
    // hidden in the markup, so a failed status read shows none rather than one
    // that would be rejected downstream.
    function applyEncryptionRows() {
        const allowed = dbEncrypted ? ['change', 'decrypt'] : ['encrypt'];
        document.querySelectorAll('[data-enc-row]').forEach(row => {
            row.hidden = !allowed.includes(row.dataset.encRow);
        });
    }

    dbStatus()
        .then(s => {
            dbEncrypted = !!s.encrypted;
            applyAutolockState();
            applyEncryptionRows();
            document.querySelectorAll('[data-enc-settings-status]').forEach(el => {
                el.textContent = s.encrypted ? I18N.t('Currently encrypted.') : I18N.t('Currently not encrypted.');
            });
        })
        .catch(() => {
            // Status unavailable — leave the hint blank and unblock the rows
            // rather than dimming settings over a failed read.
            dbEncrypted = true;
            applyAutolockState();
        });

    // Each row carries its own action straight through to the password form.
    document.querySelectorAll('.settings-enc-open').forEach(btn => {
        btn.addEventListener('click', () => {
            // encryption.js loads after this file, so resolve it at click time.
            if (window.securityActions) {
                window.securityActions.showEncryption(btn.dataset.encAction);
            }
        });
    });


    // ── Transaction matching settings ─────────────────────────────────────────
    // The auto-categorization radio group, backed by /api/app-settings. One
    // cached fetch serves every widget; radios are selected by their name
    // attribute since they share the .settings-match-* styling classes. (The
    // match-strength slider lives in the Transactions bulk-edit wizard now,
    // passed per request — it is no longer a stored setting.)

    let _appSettingsPromise = null;

    function loadAppSettings() {
        if (!_appSettingsPromise) {
            _appSettingsPromise = apiFetch('/api/app-settings')
                .then(res => (res.ok ? res.json() : {}))
                .catch(() => ({}));   // fall back to per-widget defaults
        }
        return _appSettingsPromise;
    }

    async function saveAppSetting(key, value) {
        // Keep all other instances in sync immediately (no refetch needed) —
        // the page and the Electron title-bar modal can coexist.
        document.querySelectorAll(`.settings-match-radio[name="${key}"][value="${value}"]`)
            .forEach(r => { r.checked = true; });
        try {
            await apiFetch('/api/app-settings/' + key, {
                method:  'PUT',
                headers: { 'Content-Type': 'application/json' },
                body:    JSON.stringify({ value }),
            });
        } catch (_) { /* non-critical; next load will re-read from DB */ }
    }

    async function wireSettingRadios(key, fallback) {
        const settings = await loadAppSettings();
        const value = settings[key] || fallback;
        document.querySelectorAll(`.settings-match-radio[name="${key}"]`).forEach(radio => {
            if (radio.value === value) radio.checked = true;
            radio.addEventListener('change', () => {
                if (radio.checked) saveAppSetting(key, radio.value);
            });
        });
    }


    wireSettingRadios('tx_auto_match', 'on');


    // ── Delete all transactions (Transactions tab, danger zone) ────────────────
    // Irreversible: wipes the whole ledger (DELETE /api/transactions) but nothing
    // else. Because it's so destructive, the confirm modal keeps its button
    // disabled until the user types the exact phrase, and we reload afterward so
    // every surface re-reads from the now-empty table.

    const DELETE_ALL_TX_PHRASE = 'DELETE';

    function wireDeleteAllTx() {
        const overlay = document.querySelector('[data-modal="delete-all-tx"]');
        if (!overlay) return;
        const input  = overlay.querySelector('[data-delete-all-tx-input]');
        const submit = overlay.querySelector('[data-delete-all-tx-submit]');
        const cancel = overlay.querySelector('[data-delete-all-tx-cancel]');
        const error  = overlay.querySelector('[data-delete-all-tx-error]');

        const close = () => { overlay.hidden = true; };
        const reset = () => {
            input.value = '';
            submit.disabled = true;
            if (error) { error.hidden = true; error.textContent = ''; }
        };

        function open() {
            reset();
            overlay.hidden = false;
            input.focus();
        }

        input.addEventListener('input', () => {
            submit.disabled = input.value.trim() !== DELETE_ALL_TX_PHRASE;
        });
        // Enter submits once the phrase matches.
        input.addEventListener('keydown', e => {
            if (e.key === 'Enter' && !submit.disabled) { e.preventDefault(); run(); }
        });

        cancel.addEventListener('click', close);

        async function run() {
            if (input.value.trim() !== DELETE_ALL_TX_PHRASE) return;
            submit.disabled = true;
            try {
                const res = await apiFetch('/api/transactions', { method: 'DELETE' });
                if (!res.ok) throw new Error('request failed');
                location.reload();
            } catch (_) {
                if (error) {
                    error.textContent = I18N.t('Could not delete transactions. Please try again.');
                    error.hidden = false;
                }
                submit.disabled = false;
            }
        }

        submit.addEventListener('click', run);

        document.querySelectorAll('.settings-delete-all-tx').forEach(btn => {
            btn.addEventListener('click', open);
        });
    }

    wireDeleteAllTx();


    // ── Section tabs (Preferences modal) ───────────────────────────────────────
    // The Preferences sections are split across horizontal tabs. Each tab reveals
    // one .settings-tabpanel; inactive panels carry the [hidden] attribute. Roving
    // tabindex + arrow-key navigation follow the WAI-ARIA tabs pattern. Controls in
    // hidden panels stay in the DOM, so the class-based wiring above is unaffected.

    // Each wired modal's tab switcher, by modal, for openPreferences below.
    const tabSwitchers = new Map();

    // Says a tab's panel just came into view: chosen while the modal is open,
    // or the modal opened on it. A panel that wants fresh data on sight
    // (Account re-checks the subscription, account.js) listens for this on
    // document as 'settings:tab-shown', with the tab's name in detail.tab.
    function announceShown(modal) {
        const overlay = modal && modal.closest('.settings-modal-overlay');
        if (overlay && overlay.hidden) return;
        const tab = modal && modal.querySelector('.settings-tab.active');
        if (tab) document.dispatchEvent(new CustomEvent('settings:tab-shown', { detail: { tab: tab.dataset.tab } }));
    }

    function wireSettingsTabs(tabBar) {
        const tabs = Array.from(tabBar.querySelectorAll('.settings-tab'));
        const modal = tabBar.closest('.settings-modal');
        const panels = modal ? Array.from(modal.querySelectorAll('.settings-tabpanel')) : [];
        // The footer holds Restore Defaults, which only means something on a tab
        // of settings. A tab that carries data-footer="hide" (About) takes the
        // whole bar away rather than showing a button with nothing to restore.
        const footer = modal ? modal.querySelector('[data-settings-footer]') : null;

        function activate(tab, focus) {
            const wasActive = tab.classList.contains('active');
            tabs.forEach(t => {
                const on = t === tab;
                t.classList.toggle('active', on);
                t.setAttribute('aria-selected', on ? 'true' : 'false');
                t.tabIndex = on ? 0 : -1;
            });
            panels.forEach(p => { p.hidden = p.dataset.tabpanel !== tab.dataset.tab; });
            if (footer) footer.hidden = tab.dataset.footer === 'hide';
            if (focus) tab.focus();
            if (!wasActive) announceShown(modal);
        }

        tabs.forEach((tab, i) => {
            tab.addEventListener('click', () => activate(tab));
            tab.addEventListener('keydown', e => {
                let next = null;
                if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = tabs[(i + 1) % tabs.length];
                else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = tabs[(i - 1 + tabs.length) % tabs.length];
                else if (e.key === 'Home') next = tabs[0];
                else if (e.key === 'End') next = tabs[tabs.length - 1];
                if (next) { e.preventDefault(); activate(next, true); }
            });
        });
        if (modal) {
            tabSwitchers.set(modal, (name) => {
                const tab = tabs.find(t => t.dataset.tab === name);
                if (tab) activate(tab);
            });
        }
    }

    document.querySelectorAll('.settings-tabs').forEach(wireSettingsTabs);


    // ── Open ───────────────────────────────────────────────────────────────────
    // The sidebar's Settings button opens Preferences where it was left; the
    // Plan page opens it with Ctrl+, (static/js/plan/main.js). A named tab
    // opens on that tab; an unknown one is ignored.

    function openPreferences(tab) {
        const modal = document.querySelector('[data-modal="preferences"]');
        if (!modal) return;
        const wasOpen = !modal.hidden;
        if (tab) tabSwitchers.get(modal.querySelector('.settings-modal'))?.(tab);
        modal.hidden = false;
        // Opening shows whichever tab is active. Already open, a switch to
        // another tab announced itself in activate().
        if (!wasOpen) announceShown(modal.querySelector('.settings-modal'));
    }

    window.openPreferences = openPreferences;


    // ── Modal close ────────────────────────────────────────────────────────────
    // Every settings modal closes on its × button, a backdrop click, or Escape.

    document.querySelectorAll('.settings-modal-overlay').forEach(modal => {
        const close = () => { modal.hidden = true; };
        modal.querySelector('.settings-modal-close')?.addEventListener('click', close);
        modal.addEventListener('click', e => { if (e.target === modal) close(); });
    });

    document.addEventListener('keydown', e => {
        if (e.key !== 'Escape') return;
        document.querySelectorAll('.settings-modal-overlay:not([hidden])')
            .forEach(m => { m.hidden = true; });
    });


    // ── About: installed version ───────────────────────────────────────────────
    // Read once on load from the preload bridge (main process app.getVersion()).
    // In a plain browser the bridge is absent and the placeholder stays.

    const versionEl = document.querySelector('[data-about-version]');
    if (versionEl && window.electronApp) {
        window.electronApp.getVersion()
            .then(v => { if (v) versionEl.textContent = String(v); })
            .catch(() => { /* leave the placeholder */ });
    }
}());
