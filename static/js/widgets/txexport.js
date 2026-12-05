'use strict';

// ─── txexport.js ──────────────────────────────────────────────────────────────
// The Export transactions dialog for the Transactions page, drawn in Ant
// Design — the counterpart of txfileimport.js, kept in a separate file for the
// same reason.
//
// The renderer never touches the filesystem: serialisation and writes are in the
// backend (electron/backend/services/txExport.js behind
// POST /api/transactions/export). This file provides the dialog and drives the
// chunked export loop — one POST per chunk of rows, each appending to
// <path>.part until the final call renames it into place — so the progress bar
// tracks rows actually written rather than elapsed time.
//
// The dialog: the format (CSV, OFX, QFX, QIF) and which transactions (the ones
// shown, the ones ticked, or all of them) as two rows of radio buttons, then
// where the file goes. Browse… opens the native save dialog under Electron; in
// a plain browser (fixture mode) it is hidden and the path is typed. Export
// swaps the form for a progress bar, then for where the file landed.

(function () {
    const TxFileExport = (() => {

        const esc = escapeHtml;

        const FORMATS = [
            { id: 'csv', label: 'CSV', desc: I18N.t('Comma-separated values — opens in Excel, Sheets and most tools.') },
            { id: 'ofx', label: 'OFX', desc: I18N.t('Open Financial Exchange — accepted by most finance apps.') },
            { id: 'qfx', label: 'QFX', desc: I18N.t('Quicken Web Connect — OFX flavoured for Quicken.') },
            { id: 'qif', label: 'QIF', desc: I18N.t('Quicken Interchange Format — for older finance software.') },
        ];
        const EXT_RX = /\.(csv|ofx|qfx|qif)$/i;

        const radios = (name, items, checked) => items.map((it) => `<label class="ant-radio-button-wrapper">
            <input type="radio" name="${name}" value="${it.value}"${it.value === checked ? ' checked' : ''}${it.disabled ? ' disabled' : ''}>${esc(it.label)}</label>`).join('');

        const progressHtml = (pct, status = '') => `<div class="ant-progress${status ? ` ant-progress-status-${status}` : ''}" role="progressbar"
            aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}">
            <div class="ant-progress-outer"><div class="ant-progress-inner"><div class="ant-progress-bg" style="width:${pct}%"></div></div></div>
            <span class="ant-progress-text">${status === 'success' ? Ant.icon('check-circle') : `${pct}%`}</span></div>`;

        /**
         * `filters`: the export endpoint's filters for the rows the ledger shows
         * (null when none are set); `shown`, `total`: how many rows that is and
         * how many the ledger holds; `selectedIds`: the rows ticked. The backend
         * re-applies the filters itself, so the counts are for display only.
         */
        function run({ filters = null, shown = 0, selectedIds = [], total = 0 } = {}) {
            const fileApi = window.electronFile || null;
            const scopes = [
                { value: 'shown', label: I18N.t('Shown ({n})', { n: I18N.count(shown) }) },
                { value: 'selected', label: I18N.t('Selected ({n})', { n: I18N.count(selectedIds.length) }), disabled: !selectedIds.length },
                { value: 'all', label: I18N.t('All ({n})', { n: I18N.count(total) }) },
            ];
            const placeholder = (fmt) => I18N.t('e.g. {path}', { path: `~/Documents/transactions-${todayIso()}.${fmt}` });
            let busy = false;

            const { dialog, close } = Ant.modal({
                title: I18N.t('Export transactions'),
                width: 600,
                className: 'tx-export-modal',
                canClose: () => !busy,
                body: `
                    <div class="tx-export-form">
                        <fieldset class="tx-export-choice"><legend>${I18N.t('Format')}</legend>
                            <div class="ant-radio-group">${radios('tx-export-format', FORMATS.map((f) => ({ value: f.id, label: f.label })), 'csv')}</div>
                            <div class="ant-typography-secondary tx-export-format-hint">${esc(FORMATS[0].desc)}</div>
                        </fieldset>
                        <fieldset class="tx-export-choice"><legend>${I18N.t('Transactions')}</legend>
                            <div class="ant-radio-group">${radios('tx-export-scope', scopes, selectedIds.length ? 'selected' : 'shown')}</div>
                        </fieldset>
                        <label class="ant-form-item"><span class="ant-form-item-label">${I18N.t('Save to')}</span>
                            <span class="tx-export-path">
                                <input type="text" class="ant-input" placeholder="${esc(placeholder('csv'))}" spellcheck="false" autocomplete="off">
                                <button type="button" class="ant-btn ant-btn-default" data-act="browse"${fileApi ? '' : ' hidden'}>${I18N.t('Browse…')}</button>
                            </span>
                            <span class="ant-form-item-explain" role="alert"></span>
                        </label>
                    </div>
                    <div class="tx-export-progress" hidden></div>`,
                footer: `<button type="button" class="ant-btn ant-btn-default" data-act="cancel">${I18N.t('Cancel')}</button>
                    <button type="button" class="ant-btn ant-btn-primary" data-act="export">${Ant.icon('download')}${I18N.t('Export')}</button>`,
            });
            const $ = (sel) => dialog.querySelector(sel);
            const form = $('.tx-export-form');
            const progress = $('.tx-export-progress');
            const pathInput = $('.tx-export-path input');
            const explain = $('.ant-form-item-explain');
            const footer = $('.ant-modal-footer');
            const format = () => $('input[name="tx-export-format"]:checked').value;
            const scope = () => $('input[name="tx-export-scope"]:checked').value;

            // The native save dialog already confirms replacing a file; a typed
            // path has not been, so the backend's 409 is asked about instead.
            let overwriteConfirmed = false;

            function showError(text) {
                explain.textContent = text;
                pathInput.setAttribute('aria-invalid', String(!!text));
            }

            form.addEventListener('change', (e) => {
                if (e.target.name !== 'tx-export-format') return;
                const fmt = format();
                $('.tx-export-format-hint').textContent = FORMATS.find((f) => f.id === fmt).desc;
                pathInput.placeholder = placeholder(fmt);
                const p = pathInput.value.trim();
                if (p && EXT_RX.test(p)) pathInput.value = p.replace(EXT_RX, `.${fmt}`);
            });
            pathInput.addEventListener('input', () => { overwriteConfirmed = false; showError(''); });
            pathInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') { e.preventDefault(); start(); }
            });

            footer.addEventListener('click', (e) => {
                const act = e.target.closest('[data-act]')?.dataset.act;
                if (act === 'cancel' || act === 'done') close();
                if (act === 'export') start();
            });
            $('[data-act="browse"]').addEventListener('click', async () => {
                const p = await fileApi.chooseExportPath(format());
                if (p) {
                    pathInput.value = p;
                    overwriteConfirmed = true;
                    showError('');
                }
            });

            const scopeFilters = () => (scope() === 'selected' ? { ids: [...selectedIds] } : scope() === 'all' ? null : filters);

            async function start() {
                if (busy) return;
                let path = pathInput.value.trim();
                if (!path) { showError(I18N.t('Choose where to save the export.')); pathInput.focus(); return; }
                // A bare folder-and-name path gets the format's extension.
                if (!EXT_RX.test(path)) path += `.${format()}`;
                showError('');
                const fmt = format();
                const flt = scopeFilters();

                busy = true;
                form.hidden = true;
                progress.hidden = false;
                progress.innerHTML = `<div>${I18N.t('Exporting transactions…')}</div>${progressHtml(0)}<div class="ant-typography-secondary tx-num" aria-live="polite">${I18N.t('Starting…')}</div>`;
                footer.hidden = true;

                let overwrite = overwriteConfirmed;
                let offset = 0;
                let result = {};
                try {
                    for (;;) {
                        const r = await apiFetch('/api/transactions/export', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            // The chunk protocol is stateless, so the filters ride
                            // along on every call, as the offset does.
                            body: JSON.stringify(flt ? { path, format: fmt, offset, overwrite, filters: flt } : { path, format: fmt, offset, overwrite }),
                        });
                        const data = await r.json().catch(() => ({}));
                        if (r.status === 409 && offset === 0 && !overwrite) {
                            busy = false;
                            const replace = await Ant.confirm({
                                title: I18N.t('Replace the file?'),
                                content: `<p>${I18N.t('A file already exists at {path}.', { path: esc(path) })}</p>`,
                                okText: I18N.t('Replace'),
                                danger: true,
                            });
                            if (!replace) { backToForm(); return; }
                            busy = true;
                            overwrite = true;
                            continue;
                        }
                        if (!r.ok) throw new Error(data.error || 'the export failed');
                        if (typeof data.exported === 'number' && typeof data.total === 'number') {
                            const pct = data.total > 0 ? Math.round((data.exported / data.total) * 100) : 100;
                            progress.querySelector('.ant-progress').outerHTML = progressHtml(pct);
                            progress.lastElementChild.textContent = I18N.tn(data.total, '{done} of {n} transaction', '{done} of {n} transactions', { done: I18N.count(data.exported), n: I18N.count(data.total) });
                        }
                        result = data;
                        // `done === false` (not merely falsy) keeps going: fixture
                        // mode's bare {ok:true} must end the loop.
                        if (data.done === false) { offset = data.exported; continue; }
                        break;
                    }
                } catch (err) {
                    backToForm();
                    showError(I18N.t('The export failed: {error}', { error: I18N.t(err.message) })); // i18n-dynamic: a server message
                    return;
                }

                busy = false;
                const n = typeof result.exported === 'number' ? result.exported : null;
                const where = `<span class="ant-typography-code tx-export-path-text">${esc(result.path || path)}</span>`;
                progress.innerHTML = `<div>${I18N.t('Export complete')}</div>${progressHtml(100, 'success')}
                    <div class="ant-typography-secondary">${n === null ? I18N.t('Saved to {path}', { path: where })
                        : I18N.tn(n, '{n} transaction saved to {path}', '{n} transactions saved to {path}', { n: I18N.count(n), path: where })}</div>`;
                footer.innerHTML = `<button type="button" class="ant-btn ant-btn-primary" data-act="done">${I18N.t('Done')}</button>`;
                footer.hidden = false;
                footer.querySelector('[data-act="done"]').focus();
            }

            function backToForm() {
                busy = false;
                progress.hidden = true;
                form.hidden = false;
                footer.hidden = false;
                pathInput.focus();
            }

            pathInput.focus();
        }

        return { run };
    })();

    window.TxFileExport = TxFileExport;
}());
