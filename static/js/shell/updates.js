'use strict';

// ─── Software updates (Preferences → About) ─────────────────────────────────
// Draws the update state the main process holds (electron/updater.js) and sends
// the user's choices back over the electronUpdater bridge (preload.js). Every
// decision is made in the main process; this file only renders what it's told.
//
// Two surfaces:
//   • The Updates section of the About tab: the Automatic Updates switch, a
//     status line, a progress bar and one action button at a time.
//   • A toast when a background check turns something up while Preferences is
//     closed, so a ready update isn't left unseen behind the modal.
//
// State arrives two ways: getState() once when the page loads, then every
// change as an 'update:status' push. Both carry the same snapshot, and they
// arrive in the order the main process sent them, so the latest one to arrive
// is always the one to draw. The action calls' own return values are ignored
// for that reason, since each change they cause is pushed anyway.
//
// In a plain browser the bridge is absent and the section stays hidden.

(function () {
    const updater = window.electronUpdater;
    const section = document.querySelector('[data-updates-section]');
    if (!updater || !section) return;

    const autoDesc   = section.querySelector('[data-update-auto-desc]');
    const statusEl   = section.querySelector('[data-update-status]');
    const errorEl    = section.querySelector('[data-update-error]');
    const progressEl = section.querySelector('[data-update-progress]');
    const barEl      = section.querySelector('[data-update-progress-bar]');
    const radios     = section.querySelectorAll('.settings-update-radio');
    const buttons = {
        check:            section.querySelector('[data-update-action="check"]'),
        download:         section.querySelector('[data-update-action="download"]'),
        install:          section.querySelector('[data-update-action="install"]'),
        openDownloadPage: section.querySelector('[data-update-action="open-download-page"]'),
    };
    const prefsModal = document.querySelector('[data-modal="preferences"]');

    // What "automatic" does depends on what this install can do
    // (updatePolicy.js, resolveUpdateMode).
    const AUTO_DESCRIPTIONS = {
        replace: I18N.t('Checks for a new version when Aventurine Manage starts and every few hours, downloads it in the background, and installs it the next time you quit.'),
        package: I18N.t('Checks for a new version when Aventurine Manage starts and every few hours and downloads it in the background. Installing needs your administrator password, so it waits for you to choose Restart & Install.'),
        notify:  '',
    };

    let current = null;

    function statusText(s) {
        const vars = { version: s.newVersion, current: s.currentVersion, percent: Math.floor(s.percent || 0) };
        switch (s.state) {
            case 'checking':    return I18N.t('Checking for updates…');
            case 'up-to-date':  return I18N.t('You have the latest version, {current}.', vars);
            case 'available':   return I18N.t('Aventurine Manage {version} is available.', vars);
            case 'downloading': return I18N.t('Downloading version {version} ({percent}%)…', vars);
            case 'downloaded':  return s.mode === 'package'
                ? I18N.t('Aventurine Manage {version} is ready. Installing asks for your administrator password.', vars)
                : I18N.t('Aventurine Manage {version} is ready. It installs when you quit, or you can restart now.', vars);
            case 'installing':  return I18N.t('Installing version {version}…', vars);
            // idle, and error (whose message shows on its own line below)
            default:            return I18N.t('You have version {current}.', vars);
        }
    }

    // The single action each state offers. Downloading and installing offer
    // none: there is nothing to do but wait.
    function actionFor(s) {
        switch (s.state) {
            case 'available':   return s.mode === 'notify' ? 'openDownloadPage' : 'download';
            case 'downloaded':  return 'install';
            case 'downloading':
            case 'installing':  return null;
            default:            return 'check';
        }
    }

    function syncRadios(autoUpdate) {
        radios.forEach(r => { r.checked = (r.value === 'on') === autoUpdate; });
    }

    function render(s) {
        current = s;
        section.hidden = false;

        autoDesc.textContent = AUTO_DESCRIPTIONS[s.mode] ?? '';
        autoDesc.hidden = !autoDesc.textContent;
        syncRadios(s.autoUpdate);

        statusEl.textContent = statusText(s);
        errorEl.textContent = s.error || '';
        errorEl.hidden = !s.error;

        const downloading = s.state === 'downloading';
        progressEl.hidden = !downloading;
        if (downloading) {
            const pct = Math.max(0, Math.min(100, Number(s.percent) || 0));
            barEl.style.transform = `scaleX(${pct / 100})`;
            progressEl.setAttribute('aria-valuenow', String(Math.round(pct)));
        }

        const action = actionFor(s);
        for (const [name, btn] of Object.entries(buttons)) btn.hidden = name !== action;
        // The loading state of Check: it stays where it is, disabled, so the
        // row doesn't jump and a second click can't queue another check.
        const busy = s.state === 'checking';
        buttons.check.disabled = busy;
        buttons.check.textContent = busy ? I18N.t('Checking…') : I18N.t('Check for Updates');
        buttons.install.disabled = s.state === 'installing';
    }

    // Toast only when a background check changes something the user can act on,
    // and only while Preferences is closed. With it open, the status row is
    // already in view.
    function announce(prev, s) {
        if (prefsModal && !prefsModal.hidden) return;
        if (prev && prev.state === s.state) return;
        if (s.state === 'downloaded') {
            UI.toast(s.mode === 'package'
                ? I18N.t('Aventurine Manage {version} is ready to install.', { version: s.newVersion })
                : I18N.t('Aventurine Manage {version} is ready. It installs when you quit.', { version: s.newVersion }), {
                duration: 10000,
                action: { label: I18N.t('Restart & Install'), run: () => call(updater.install) },
            });
        } else if (s.state === 'available' && s.mode === 'notify') {
            UI.toast(I18N.t('Aventurine Manage {version} is available.', { version: s.newVersion }), {
                duration: 10000,
                action: { label: I18N.t('Download'), run: openDownloadPage },
            });
        }
    }

    // The main process turns every update failure into an 'error' state, so a
    // rejected call here means the bridge itself failed. Log it for debugging.
    function call(fn) {
        return fn().catch(err => console.error('[updates]', err));
    }

    function openDownloadPage() {
        updater.openDownloadPage().catch(err => {
            console.error('[updates] opening the download page failed:', err);
            UI.toast(I18N.t('Couldn’t open the download page.'), { type: 'error' });
        });
    }

    buttons.check.addEventListener('click', () => call(updater.check));
    buttons.download.addEventListener('click', () => call(updater.download));
    buttons.install.addEventListener('click', () => call(updater.install));
    buttons.openDownloadPage.addEventListener('click', openDownloadPage);

    // The switch is the one control whose answer isn't pushed (it changes a
    // preference, not the update state), so its reply is drawn directly. If the
    // save fails, the switch goes back to what is actually stored.
    radios.forEach(radio => {
        radio.addEventListener('change', async () => {
            if (!radio.checked) return;
            try {
                render(await updater.setAutoUpdate(radio.value === 'on'));
            } catch (err) {
                console.error('[updates] saving Automatic Updates failed:', err);
                if (current) syncRadios(current.autoUpdate);
                UI.toast(I18N.t('Couldn’t save the Automatic Updates setting.'), { type: 'error' });
            }
        });
    });

    updater.onStatus(s => {
        const prev = current;
        render(s);
        announce(prev, s);
    });

    updater.getState()
        .then(render)
        .catch(err => console.error('[updates] reading the update state failed:', err));
}());
