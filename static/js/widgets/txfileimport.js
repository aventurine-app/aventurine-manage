'use strict';

// ─── txfileimport.js ──────────────────────────────────────────────────────────
// Multi-format transaction import — the UI half, drawn in Ant Design: one Modal
// that walks through its steps under a progress bar (Ant.progressSteps).
//
// All parsing (format sniffing, CSV/OFX/QIF/JSON/XLSX, date/amount
// normalisation, column detection, dup fingerprints) lives in txparse.js
// (window.TxParse, loaded before this file), which is pure and covered by
// the fixture-corpus regression suite in electron/backend/__tests__/
// txParse.test.js. This file holds everything with a DOM or network
// dependency.
//
// The steps:
//   1. Account  — which account the export is from, in tiles: one of the
//                 user's, or a new one of a kind they name. Pre-picked from
//                 the account used last (not in first-run setup). Asked once;
//                 every later step uses it, the file's month-end balances
//                 included
//   2. File     — Upload.Dragger: drop a file or pick one. The format is found
//                 from the bytes, so a misnamed file still imports
//   3. Columns  — which column is which, shown for every format (a fixed schema
//                 such as OFX only arrives already right), with a preview of
//                 the first rows read through the mapping as it changes
//   4. Review   — "Here's what we found": new rows, rows already in the ledger,
//                 what the categorizer filled in and what still needs a
//                 category, the rows that could not be read, and every row
//                 with its category, which can be changed before anything is
//                 written. A duplicate is left out unless ticked
//
// The categories on the Review step come from a dry run of the import
// endpoint, so they are the ones the real import would give. A category the
// user changes there rides along with its row and is kept (and remembered for
// next time); the rest are filled in by the same passes again.
//
// Importing ends on a Done step that offers another account (back to Account,
// in the same modal) or Finish; Done is a step on the progress bar too.
// First-run setup (onboarding.js) runs this same modal, step for step.

(function () {
    const TxFileImport = (() => {

        const esc = escapeHtml;

        // The pure parsing core (txparse.js) — see the header comment.
        const { parseFile, detectColumns, applyMapping, deriveBalances, fingerprint } = TxParse;

        // Rows on one page of the Review table.
        const REVIEW_PAGE = 8;
        const PREVIEW_ROWS = 6;

        // ── API ───────────────────────────────────────────────────────────────────
        // The row shape the import endpoint accepts — shared by the dry run and
        // the real commit so both send identical data for identical rows. A
        // category is sent only for a row whose category the user changed.
        const toApiRow = ({ date, description, tx_type, amount, notes }) => ({ date, description, tx_type, amount, notes });

        async function postJson(url, body) {
            const r = await apiFetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            const data = await r.json().catch(() => ({}));
            if (!r.ok) throw new Error(data.error || 'request failed');
            return data;
        }

        async function fetchHashes(since) {
            const url = since ? `/api/transactions/hashes?since=${encodeURIComponent(since)}` : '/api/transactions/hashes';
            try {
                const r = await apiFetch(url);
                const data = await r.json().catch(() => ({}));
                return new Set(data.hashes || []);
            } catch {
                return new Set();  // dup detection is best-effort; don't block import
            }
        }

        async function fetchCategories() {
            try {
                const r = await apiFetch('/api/categories');
                return r.ok ? ((await r.json()).categories || []) : [];
            } catch {
                return [];
            }
        }

        // The accounts this import can land in. `include_hidden` is what makes the
        // pre-named starter accounts ("Checking", "Credit Card") selectable before
        // any have been adopted — the one that receives the import becomes visible
        // (the backend adopts it; see services/accounts.js).
        async function fetchBalanceColumns() {
            try {
                const r = await apiFetch('/api/balance/columns?include_hidden=true');
                if (!r.ok) return [];
                return await r.json().catch(() => []);
            } catch {
                return [];
            }
        }

        async function renameBalanceColumn(key, label) {
            const r = await apiFetch(`/api/balance/columns/${encodeURIComponent(key)}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ label }),
            });
            const data = await r.json().catch(() => ({}));
            if (!r.ok) throw new Error(data.error || 'could not name the account');
        }

        async function createBalanceColumn(label, type) {
            return (await postJson('/api/balance/columns', { label, type })).column; // { key, label, type }
        }

        // The account used by the last import, which pre-picks the account
        // question next time. Nothing about the file can identify an account: it
        // is a bucket the user defines, and someone who changes banks mid-year
        // still has one "Checking".
        const LAST_ACCT_KEY = 'balance-import-last-account';
        function lastUsedAccount() {
            try { return localStorage.getItem(LAST_ACCT_KEY) || null; } catch { return null; }
        }
        function rememberAccount(key) {
            try { localStorage.setItem(LAST_ACCT_KEY, key); } catch { /* a nicety, not required */ }
        }

        // The kinds of account a user can add: the four col_types. `kind` matches
        // the key of the seeded starter row the first account of its type takes
        // over (seed.js DEFAULT_BALANCE_COLUMNS); `type` is the col_type a new
        // column gets otherwise. The placeholders are generic examples of the
        // user's own names.
        const ACCOUNT_KINDS = [
            { kind: 'checking',    label: I18N.t('Cash'),       type: 'cash',       placeholder: I18N.t('e.g. Joint Checking') },
            { kind: 'retirement',  label: I18N.t('Retirement'), type: 'retirement', placeholder: I18N.t('e.g. Work 401(k)') },
            { kind: 'investments', label: I18N.t('Investment'), type: 'investment', placeholder: I18N.t('e.g. Brokerage') },
            { kind: 'credit_card', label: I18N.t('Debt'),       type: 'debt',       placeholder: I18N.t('e.g. Everyday Card') },
        ];
        const kindLabel = (type) => ACCOUNT_KINDS.find((k) => k.type === type)?.label || '';

        /**
         * Settle an account choice into { key, label }: an existing account as
         * it is, or a new one of `kind` named `label`. A new one first takes over
         * the matching unadopted STARTER row, renamed, which keeps its seeded key
         * for the common "first account of this kind" case; a second account of a
         * kind gets a column of its own. Either way it stays hidden until an
         * import lands in it, so backing out leaves nothing behind.
         */
        async function resolveAccount(accounts, choice) {
            if (choice.key) {
                const a = accounts.find((x) => x.key === choice.key);
                return { key: a.key, label: a.label };
            }
            const kind = ACCOUNT_KINDS.find((k) => k.kind === choice.kind);
            const starter = accounts.find((a) => a.key === kind.kind && a.hidden);
            if (starter) {
                await renameBalanceColumn(starter.key, choice.label);
                return { key: starter.key, label: choice.label };
            }
            const col = await createBalanceColumn(choice.label, kind.type);
            return { key: col.key, label: col.label };
        }

        // ── The account question ──────────────────────────────────────────────────
        // Radio tiles (tximport.css §2), the wizard's Account step: the user's
        // accounts, then the kinds a new one can be, a new one named before it
        // can be chosen. Nothing is created here; the choice is settled by
        // resolveAccount at Import, so backing out leaves nothing behind.
        // `onValidityChange(ok)` lets the caller gate its button.
        function accountChoicesHtml(accounts, { name = 'acct-choice', preselect = null } = {}) {
            const adopted = accounts.filter((a) => !a.hidden);
            const tile = (value, label, hint, checked) => `
                <label class="acct-tile">
                    <input type="radio" name="${esc(name)}" value="${esc(value)}"${checked ? ' checked' : ''}>
                    <span class="acct-tile-body">
                        <span class="acct-tile-name">${esc(label)}</span>
                        ${hint ? `<span class="acct-tile-hint">${esc(hint)}</span>` : ''}
                    </span>
                </label>`;
            const pre = preselect?.key ? preselect.key : preselect?.kind ? `new:${preselect.kind}` : null;
            return `
                ${adopted.length ? `
                <div class="acct-section-label">${I18N.t('Your accounts')}</div>
                <div class="acct-tiles">
                    ${adopted.map((a) => tile(a.key, a.label, kindLabel(a.type), a.key === pre)).join('')}
                </div>` : ''}
                <div class="acct-section-label">${adopted.length ? I18N.t('Add New Account') : I18N.t('Add your first account')}</div>
                <div class="acct-tiles">
                    ${ACCOUNT_KINDS.map((k) => tile(`new:${k.kind}`, k.label, '', `new:${k.kind}` === pre)).join('')}
                </div>
                <div class="acct-custom" hidden>
                    <label class="acct-custom-label" for="${esc(name)}-new-name">${I18N.t('What do you call it?')}</label>
                    <input type="text" id="${esc(name)}-new-name" class="tx-input acct-custom-name" maxlength="100"
                        placeholder="${I18N.t('Account name')}" aria-label="${I18N.t('Name for the new account')}" value="${esc(preselect?.label || '')}">
                </div>`;
        }

        /** → { choice() }: { key } or { kind, label }, or null while incomplete. */
        function wireAccountChoices(root, { onValidityChange = () => {} } = {}) {
            const custom = root.querySelector('.acct-custom');
            const nameInput = root.querySelector('.acct-custom-name');
            const chosen = () => root.querySelector('input[type="radio"]:checked');
            const kindOf = (sel) => (sel && sel.value.startsWith('new:'))
                ? ACCOUNT_KINDS.find((k) => k.kind === sel.value.slice(4))
                : null;
            const choice = () => {
                const sel = chosen();
                if (!sel) return null;
                const kind = kindOf(sel);
                if (!kind) return { key: sel.value };
                const label = nameInput.value.trim();
                return label ? { kind: kind.kind, label } : null;
            };
            const refresh = () => {
                const kind = kindOf(chosen());
                custom.hidden = !kind;
                if (kind) nameInput.placeholder = kind.placeholder;
                onValidityChange(!!choice());
            };
            root.querySelectorAll('input[type="radio"]').forEach((r) => {
                r.addEventListener('change', () => {
                    refresh();
                    if (kindOf(chosen())) nameInput.focus();
                });
            });
            nameInput.addEventListener('input', refresh);
            refresh();
            return { choice };
        }

        // ── Small pieces ──────────────────────────────────────────────────────────
        const nextPaint = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
            const money = (n) => (typeof formatCurrency === 'function' ? formatCurrency(Math.abs(n)) : Math.abs(n).toFixed(2));
        const signedMoney = (n) => (typeof formatCurrency === 'function' ? formatCurrency(n) : n.toFixed(2));
        const fmtDate = (iso) => (typeof formatDate === 'function' ? formatDate(iso) : iso);
        // A row error from txparse.js in the app's language: its template with
        // the bad value put back, or its fixed reason.
        const reasonText = (e) => (e.template
            ? I18N.t(e.template, { value: e.value }) // i18n-dynamic: txparse's T_ reasons
            : I18N.t(e.reason)); // i18n-dynamic: txparse's T_ reasons

        const flowAmount = (r) => `<span class="tx-amount tx-amount-${esc(r.tx_type)}">${r.tx_type === 'income' ? '+' : '-'} ${esc(money(r.amount))}</span>`;
        const selectHtml = (inner, attrs = '', small = false) =>
            `<span class="ant-select${small ? ' ant-select-sm' : ''}"><select class="ant-select-selector" ${attrs}>${inner}</select><span class="ant-select-arrow">${Ant.icon('down')}</span></span>`;
        const alertHtml = (type, iconName, title, desc = '') => `
            <div class="ant-alert ant-alert-${type}${desc ? ' ant-alert-with-description' : ''}" role="${type === 'error' ? 'alert' : 'status'}">
                <span class="ant-alert-icon">${Ant.icon(iconName)}</span>
                <div class="ant-alert-content"><div class="ant-alert-message">${esc(title)}</div>
                ${desc ? `<div class="ant-alert-description">${desc}</div>` : ''}</div>
            </div>`;

        /** The categories a row on its side of the ledger can take: income
         *  for money in, expense and transfer for money out. */
        function categoryOptions(categories, txType, selectedId) {
            const groups = txType === 'income' ? [['income', I18N.t('Income')]] : [['expense', I18N.t('Expenses')], ['transfer', I18N.t('Transfers')]];
            return groups.map(([type, title]) => {
                const cats = categories.filter((c) => c.cat_type === type && !c.locked).sort((a, b) => a.position - b.position);
                if (!cats.length) return '';
                return `<optgroup label="${title}">${cats.map((c) => `<option value="${esc(c.id)}"${c.id === selectedId ? ' selected' : ''}>${esc(c.name)}</option>`).join('')}</optgroup>`;
            }).join('');
        }

        // ── The wizard ────────────────────────────────────────────────────────────
        // Every import runs the same steps, Account to Done, and Done can go
        // round again for another account in the same modal. First-run setup
        // (widgets/onboarding.js) differs only in its opening title and in
        // not pre-picking an account:
        // opts.firstRun — first-run setup
        // opts.onFinish — called once as the modal closes, with
        //                 { imported, skipped }: how many accounts were imported,
        //                 and whether it was left before any was
        async function run(opts = {}) {
            const firstRun = !!opts.firstRun;
            const stepTitles = ['Account', 'File', 'Columns', 'Review', 'Done'];
            const openingTitle = firstRun ? I18N.t('Let’s start with one account') : I18N.t('Import transactions');
            // Step keys (w.step) and the words the progress bar shows for them.
            const STEP_LABELS = { Account: I18N.t('Account'), File: I18N.t('File'), Columns: I18N.t('Columns'), Review: I18N.t('Review'), Done: I18N.t('Done') };
            const w = {
                step: 'Account',
                accounts: [],
                categories: [],
                choice: null,          // { key } or { kind, label }
                account: null,         // { key, label }, settled at Import
                file: null,            // { name }
                table: null,           // TxParse.parseFile's result
                firstRowNum: 2,
                mapping: null,
                flip: false,
                review: null,          // see buildReview()
                busy: false,
                done: false,           // imported
                imported: [],          // the accounts imported so far
            };
            // The account as it will be named: the one chosen, or the new one.
            const accountLabel = () => w.account?.label
                || (w.choice?.key ? w.accounts.find((a) => a.key === w.choice.key)?.label : w.choice?.label) || '';

            const { dialog, close, setTitle } = Ant.modal({
                title: openingTitle,
                width: 820,
                className: `tx-import-modal${firstRun ? ' tx-import-firstrun' : ''}`,
                canClose: () => !w.busy,
                onClose: () => opts.onFinish?.({ imported: w.imported.length, skipped: !w.imported.length }),
                body: '<div class="tx-steps"></div><div class="tx-import-body"></div>',
                footer: '<div class="tx-modal-buttons"></div>',
            });
            let bodyEl = dialog.querySelector('.tx-import-body');
            const footEl = dialog.querySelector('.tx-modal-buttons');
            const progress = Ant.progressSteps(dialog.querySelector('.tx-steps'), stepTitles.map((s) => STEP_LABELS[s]));

            function setBusy(on, tip = '') {
                w.busy = on;
                if (on) {
                    bodyEl.innerHTML = Ant.spin(tip);
                    footEl.innerHTML = '';
                }
            }

            function footer(buttons) {
                footEl.innerHTML = buttons.map((b) => `<button type="button" class="ant-btn ${b.primary ? 'ant-btn-primary' : 'ant-btn-default'}"
                    data-act="${b.act}"${b.disabled ? ' disabled' : ''}>${esc(b.label)}</button>`).join('');
            }

            /** Each step draws into a body of its own, so the listeners one step
             *  puts on it leave with it. */
            function show(step, arg) {
                w.step = step;
                progress.set(stepTitles.indexOf(step));
                setTitle(step === 'Account'
                    ? (w.imported.length ? I18N.t('Add another account') : openingTitle)
                    : I18N.t('Import into {account}', { account: accountLabel() }));
                const fresh = document.createElement('div');
                fresh.className = 'tx-import-body';
                bodyEl.replaceWith(fresh);
                bodyEl = fresh;
                ({ Account: renderAccount, File: renderFile, Columns: renderColumns, Review: renderReview, Done: renderDone })[step](arg);
            }

            // ── Account ──
            // Radio tiles. Only an EXISTING account is ever pre-picked — the
            // one the last import went to, on an ordinary import's first pass —
            // since a new "Checking" accepted by clicking through, or a card
            // statement imported into Checking, has to be undone by hand.
            // First-run setup pre-picks nothing, and leaving it by the × with
            // nothing imported is skipping setup.
            function renderAccount() {
                const again = w.imported.length > 0;
                if (!w.choice && !firstRun && !again) {
                    const last = w.accounts.find((a) => !a.hidden && a.key === lastUsedAccount());
                    if (last) w.choice = { key: last.key };
                }
                bodyEl.innerHTML = `
                    <p class="tx-import-intro">${again
                        ? I18N.t('Which account is this one from? Pick it, then drop in its export.')
                        : I18N.t('Download a transaction export from your bank — CSV, Excel, OFX/QFX, or QIF — and Aventurine Manage will read it, sort it, and build your statements.')}</p>
                    ${again ? `<div class="tx-import-done-list">
                        ${w.imported.map((a) => `<span class="tx-import-done-chip">${esc(a.label)}</span>`).join('')}
                    </div>` : ''}
                    <div>${accountChoicesHtml(w.accounts, { name: 'tx-import-acct', preselect: w.choice })}</div>`;
                footer([
                    ...(again ? [{ act: 'finish', label: I18N.t('Finish') }] : []),
                    { act: 'next', label: I18N.t('Next'), primary: true, disabled: true },
                ]);
                const nextBtn = footEl.querySelector('[data-act="next"]');
                let picker = null;
                picker = wireAccountChoices(bodyEl, {
                    onValidityChange: (ok) => {
                        if (picker) w.choice = picker.choice();
                        nextBtn.disabled = !ok;
                    },
                });
                w.choice = picker.choice();
                (bodyEl.querySelector('input[type="radio"]:checked') || bodyEl.querySelector('input[type="radio"]'))?.focus();
            }

            // ── File ──
            function renderFile(error = '') {
                bodyEl.innerHTML = `
                    ${error ? alertHtml('error', 'close-circle', error) : ''}
                    <button type="button" class="ant-upload-drag">
                        <span class="ant-upload-drag-icon">${Ant.icon('inbox')}</span>
                        <span class="ant-upload-text">${I18N.t('Drop a bank export here, or click to choose one')}</span>
                        <span class="ant-upload-hint">${I18N.t('CSV, TSV, TXT, OFX, QFX, QIF, JSON or Excel. The file is read on this computer and never uploaded.')}</span>
                    </button>
                    <input type="file" hidden accept=".csv,.tsv,.txt,.ofx,.qfx,.qif,.json,.xlsx,text/csv,application/json">`;
                footer([{ act: 'back', label: I18N.t('Back') }, { act: 'cancel', label: I18N.t('Cancel') }]);
                const zone = bodyEl.querySelector('.ant-upload-drag');
                const input = bodyEl.querySelector('input[type="file"]');
                zone.addEventListener('click', () => input.click());
                input.addEventListener('change', () => { if (input.files?.[0]) readFile(input.files[0]); });
                zone.addEventListener('dragover', (e) => {
                    e.preventDefault();
                    zone.classList.add('ant-upload-drag-hover');
                });
                zone.addEventListener('dragleave', () => zone.classList.remove('ant-upload-drag-hover'));
                zone.addEventListener('drop', (e) => {
                    e.preventDefault();
                    zone.classList.remove('ant-upload-drag-hover');
                    const file = e.dataTransfer?.files?.[0];
                    if (file) readFile(file);
                });
                zone.focus();
            }

            async function readFile(file) {
                // Parsing a big file (xlsx inflate, format sniffing) runs here in
                // the renderer, so the spinner gets a frame to paint first.
                setBusy(true, I18N.t('Reading file…'));
                await nextPaint();
                let table = null;
                let error = '';
                try {
                    const buf = await file.arrayBuffer();
                    if (!buf.byteLength) throw new Error('the file is empty');
                    table = await parseFile(file.name, buf);
                    if (!table.headers.length || !table.rows.length) error = I18N.t('{file} has no rows in it.', { file: file.name });
                } catch (err) {
                    error = I18N.t('{file} could not be read: {error}', { file: file.name, error: I18N.t(err.message) }); // i18n-dynamic: a reader message
                }
                setBusy(false);
                if (error) { show('File', error); return; }
                w.file = { name: file.name };
                w.table = table;
                w.firstRowNum = table.fixed ? 1 : 2;
                w.mapping = table.fixed
                    ? { date: 0, description: 1, amount: 2, debit: null, credit: null, notes: 3, balance: null }
                    : detectColumns(table.headers, table.rows);
                w.flip = false;
                show('Columns');
            }

            // ── Columns ──
            // Split mode (money out and money in in two columns) is a fact about
            // the file, found once from its headers, so it is not a choice here;
            // each column guess still is.
            /** The mapping as applyMapping takes it, or an error to show. */
            function mappingFor() {
                const m = w.mapping;
                if (m.date == null) return { error: I18N.t('Choose the Date column.') };
                if (m.description == null) return { error: I18N.t('Choose the Description column.') };
                if (m.split) {
                    if (m.debit == null && m.credit == null) return { error: I18N.t('Choose the Money out or Money in column.') };
                    if (m.debit != null && m.debit === m.credit) return { error: 'Money out and Money in have to be different columns.' };
                    return { mapping: { date: m.date, description: m.description, amount: null, debit: m.debit, credit: m.credit, notes: m.notes, balance: m.balance } };
                }
                if (m.amount == null) return { error: I18N.t('Choose the Amount column.') };
                return { mapping: { date: m.date, description: m.description, amount: m.amount, debit: null, credit: null, notes: m.notes, balance: m.balance } };
            }

            /** Rows read through the mapping, the sign flipped when asked. */
            function readRows(rows, startNum) {
                const { mapping } = mappingFor();
                if (!mapping) return { parsed: [], errors: [] };
                let out;
                try { out = applyMapping(rows, mapping, startNum); } catch { return { parsed: [], errors: [] }; }
                if (w.flip && !w.mapping.split) {
                    out.parsed.forEach((r) => { r.tx_type = r.tx_type === 'income' ? 'expense' : 'income'; });
                }
                return out;
            }

            // Each column's Select sits in the preview's header, over the column
            // it fills, so what a choice does shows directly under it.
            function renderColumns() {
                const m = w.mapping;
                if (m.split === undefined) m.split = m.debit !== null && m.credit !== null;
                const headers = w.table.headers;
                const options = (field, required) => (required ? '' : `<option value="">${I18N.t('— skip —')}</option>`)
                    + headers.map((h, i) => `<option value="${i}"${m[field] === i ? ' selected' : ''}>${esc(h || I18N.t('Column {n}', { n: i + 1 }))}</option>`).join('');
                // A required field shows some column, so it holds one.
                ['date', 'description'].concat(m.split ? [] : ['amount']).forEach((f) => { if (m[f] == null) m[f] = 0; });
                const th = (label, f, required, cls = '') => `<th class="tx-map-th ${cls}"><label class="tx-map-field">
                    <span class="tx-map-label">${label}</span>
                    ${selectHtml(options(f, required), `data-map="${f}" aria-label="${label} column"`, true)}</label></th>`;
                bodyEl.innerHTML = `
                    ${alertHtml('success', 'check-circle', I18N.tn(w.table.rows.length, '{file}: {n} row', '{file}: {n} rows', { file: w.file.name, n: I18N.count(w.table.rows.length) }), I18N.t('Check which column holds what. The preview below updates as you change them.'))}
                    <div class="ant-table-wrapper tx-import-preview">
                        <table class="ant-table ant-table-small ant-table-fixed">
                            <thead><tr>
                                ${th(I18N.t('Date'), 'date', true, 'tx-p-date')}
                                ${th(I18N.t('Description'), 'description', true)}
                                ${m.split
                                    ? th(I18N.t('Money out'), 'debit', false, 'tx-p-amt') + th(I18N.t('Money in'), 'credit', false, 'tx-p-amt')
                                    : th(I18N.t('Amount'), 'amount', true, 'tx-p-amt')}
                                ${th(I18N.t('Notes'), 'notes', false, 'tx-p-notes')}
                                ${th(I18N.t('Balance'), 'balance', false, 'tx-p-amt')}
                            </tr></thead>
                            <tbody></tbody>
                        </table>
                    </div>
                    ${m.split ? '' : `<label class="ant-checkbox-wrapper"><input type="checkbox" class="ant-checkbox" data-flip${w.flip ? ' checked' : ''}>${I18N.t('This bank writes money out as a positive number')}</label>`}
                    <div class="ant-form-item-explain tx-import-map-error" role="alert"></div>`;
                footer([{ act: 'back', label: I18N.t('Back') }, { act: 'cancel', label: I18N.t('Cancel') }, { act: 'continue', label: I18N.t('Continue'), primary: true }]);
                bodyEl.addEventListener('change', (e) => {
                    if (e.target.matches('[data-map]')) m[e.target.dataset.map] = e.target.value === '' ? null : Number(e.target.value);
                    if (e.target.matches('[data-flip]')) w.flip = e.target.checked;
                    renderPreview();
                });
                renderPreview();
                bodyEl.querySelector('[data-map]').focus();
            }

            // The first rows of the file, read through the mapping on screen.
            function renderPreview() {
                const { error } = mappingFor();
                bodyEl.querySelector('.tx-import-map-error').textContent = error || '';
                footEl.querySelector('[data-act="continue"]').disabled = !!error;
                const split = w.mapping.split;
                const cols = split ? 6 : 5;
                const rows = readRows(w.table.rows.slice(0, 20), w.firstRowNum).parsed.slice(0, PREVIEW_ROWS);
                const amountCells = (r) => (split
                    ? `<td class="ant-table-cell-end">${r.tx_type === 'income' ? '' : flowAmount(r)}</td><td class="ant-table-cell-end">${r.tx_type === 'income' ? flowAmount(r) : ''}</td>`
                    : `<td class="ant-table-cell-end">${flowAmount(r)}</td>`);
                bodyEl.querySelector('.tx-import-preview tbody').innerHTML = rows.length
                    ? rows.map((r) => `<tr><td class="tx-num">${esc(fmtDate(r.date))}</td>
                        <td class="ant-table-cell-ellipsis" title="${esc(r.description)}">${esc(r.description)}</td>
                        ${amountCells(r)}
                        <td class="ant-table-cell-ellipsis ant-typography-secondary">${esc(r.notes || '')}</td>
                        <td class="ant-table-cell-end tx-num ant-typography-secondary">${r.balance == null ? '' : esc(signedMoney(r.balance))}</td></tr>`).join('')
                    : `<tr><td colspan="${cols}">${Ant.empty({ title: I18N.t('Nothing reads with these columns'), desc: I18N.t('Pick the columns that hold the date, the description and the amount.'), compact: true })}</td></tr>`;
            }

            async function toReview() {
                setBusy(true, I18N.t('Preparing your import…'));
                await nextPaint();
                const { parsed, errors } = readRows(w.table.rows, w.firstRowNum);
                if (!parsed.length) {
                    setBusy(false);
                    show('Columns');
                    bodyEl.querySelector('.tx-import-map-error').textContent =
                        errors[0] ? I18N.t('No row could be read with these columns (row {row}: {reason}).', { row: errors[0].row, reason: reasonText(errors[0]) })
                            : I18N.t('No row could be read with these columns.');
                    return;
                }
                const minDate = parsed.reduce((min, r) => (r.date < min ? r.date : min), parsed[0].date);
                const [dupes, dry, categories] = await Promise.all([
                    fetchHashes(minDate),
                    postJson('/api/transactions/import', { rows: parsed.map(toApiRow), dry_run: true }).catch(() => null),
                    w.categories.length ? w.categories : fetchCategories(),
                ]);
                w.categories = categories;
                const suggested = new Map((dry?.rows || []).map((x) => [x.row, x]));
                w.review = {
                    errors,
                    balances: deriveBalances(parsed, w.table.ledgerBalance),
                    rows: parsed.map((r, i) => ({
                        ...r,
                        key: i,
                        dupe: dupes.has(fingerprint(r)),
                        suggested: suggested.get(i)?.category_id ?? null,
                        how: suggested.get(i)?.how ?? null,
                        display: suggested.get(i)?.display_name || null,
                    })),
                    keep: new Set(),       // duplicates ticked to import anyway
                    chosen: new Map(),     // key → category id (or null), where the user changed it
                    page: 1,
                };
                setBusy(false);
                show('Review');
            }

            // ── Review ──
            const catOf = (r) => (w.review.chosen.has(r.key) ? w.review.chosen.get(r.key) : r.suggested);
            const included = (r) => !r.dupe || w.review.keep.has(r.key);

            function renderReview() {
                const rv = w.review;
                const lines = (b) => {
                    const raw = w.table.rows[b.row - w.firstRowNum];
                    const text = Array.isArray(raw) ? raw.join(', ') : '';
                    const what = I18N.t('Row {row}: {reason}', { row: b.row, reason: esc(reasonText(b)) });
                    return `<li>${what}${text ? ` <code class="ant-typography-code">${esc(text.slice(0, 60) || I18N.t('(empty)'))}</code>` : ''}</li>`;
                };
                bodyEl.innerHTML = `
                    <h3 class="tx-import-title">${I18N.t('Here’s what we found')}</h3>
                    <div class="tx-import-stats"></div>
                    ${rv.errors.length ? alertHtml('error', 'close-circle', I18N.tn(rv.errors.length, '{n} row could not be read and will be skipped', '{n} rows could not be read and will be skipped', { n: I18N.count(rv.errors.length) }),
                        `<ul class="tx-review-list">${rv.errors.slice(0, 4).map(lines).join('')}${rv.errors.length > 4 ? '<li>…</li>' : ''}</ul>`) : ''}
                    ${rv.balances.length ? `<div class="ant-typography-secondary tx-import-balances">${I18N.tn(rv.balances.length, 'The file’s {n} month-end balance also goes to this account on the Balance Sheet.', 'The file’s {n} month-end balances also go to this account on the Balance Sheet.', { n: I18N.count(rv.balances.length) })}</div>` : ''}
                    <div class="ant-table-wrapper tx-import-table"></div>
                    <ul class="tx-import-pages" aria-label="${I18N.t('Pages of rows')}"></ul>`;
                footer([{ act: 'back', label: I18N.t('Back') }, { act: 'cancel', label: I18N.t('Cancel') }, { act: 'import', label: I18N.t('Import'), primary: true }]);
                const pager = Ant.pagination(bodyEl.querySelector('.tx-import-pages'), {
                    current: rv.page, pageSize: REVIEW_PAGE, total: rv.rows.length, pageSizeOptions: [],
                    onChange: (current) => { rv.page = current; renderRows(); },
                });
                bodyEl.querySelector('.tx-import-pages').hidden = rv.rows.length <= REVIEW_PAGE;
                pager.update({ current: rv.page });
                bodyEl.addEventListener('change', (e) => {
                    const tr = e.target.closest('tr[data-key]');
                    if (!tr) return;
                    const r = rv.rows[Number(tr.dataset.key)];
                    if (e.target.matches('[data-keep]')) {
                        if (e.target.checked) rv.keep.add(r.key);
                        else rv.keep.delete(r.key);
                        renderRows();
                    } else if (e.target.matches('[data-cat]')) {
                        const id = e.target.value ? Number(e.target.value) : null;
                        if (id === r.suggested) rv.chosen.delete(r.key);
                        else rv.chosen.set(r.key, id);
                        renderRows();
                        // The row was redrawn; the focus goes to its new Select.
                        bodyEl.querySelector(`tr[data-key="${r.key}"] [data-cat]`)?.focus();
                    }
                });
                renderRows();
                footEl.querySelector('[data-act="import"]').focus();
            }

            function renderRows() {
                const rv = w.review;
                const fresh = rv.rows.filter(included);
                const filled = fresh.filter((r) => catOf(r) != null).length;
                const stat = (title, value, suffix = '') => `<div class="ant-card ant-card-small"><div class="ant-card-body">
                    <div class="ant-statistic-title">${title}</div><div class="ant-statistic-content">${I18N.count(value)}${suffix ? `<span class="tx-import-stat-suffix">${suffix}</span>` : ''}</div></div></div>`;
                bodyEl.querySelector('.tx-import-stats').innerHTML = stat('New transactions', fresh.length)
                    + stat(I18N.t('Already in the ledger'), rv.rows.filter((r) => r.dupe).length)
                    + stat(I18N.t('Categorized for you'), filled, ` / ${I18N.count(fresh.length)}`)
                    + stat(I18N.t('Need a category'), fresh.length - filled);

                const start = (rv.page - 1) * REVIEW_PAGE;
                const page = rv.rows.slice(start, start + REVIEW_PAGE);
                const tip = (how) => (how === 'rule' ? I18N.t('From a category you gave this description before') : I18N.t('Recognized from the description'));
                bodyEl.querySelector('.tx-import-table').innerHTML = `
                    <table class="ant-table ant-table-small ant-table-fixed">
                        <thead><tr><th class="tx-p-date">${I18N.t('Date')}</th><th>${I18N.t('Description')}</th><th class="tx-p-catsel">${I18N.t('Category')}</th><th class="tx-p-amt ant-table-cell-end">${I18N.t('Amount')}</th></tr></thead>
                        <tbody>${page.map((r) => {
                            const on = included(r);
                            const cat = catOf(r);
                            const auto = r.how && r.how !== 'chosen' && !rv.chosen.has(r.key) && cat != null;
                            return `<tr data-key="${r.key}" class="${on ? '' : 'tx-import-muted'}">
                                <td class="tx-num">${esc(fmtDate(r.date))}</td>
                                <td><div class="tx-import-desc"><span class="tx-desc-name" title="${esc(r.description)}">${esc(r.display || r.description)}</span>
                                    ${r.dupe ? `<label class="ant-checkbox-wrapper tx-import-dupe" data-tip="${I18N.t('This exact transaction is already in the ledger. Tick it to import it anyway.')}">
                                        <input type="checkbox" class="ant-checkbox" data-keep${on ? ' checked' : ''} aria-label="${I18N.t('Import {name} anyway', { name: esc(r.description) })}"><span class="ant-tag">${I18N.t('Duplicate')}</span></label>` : ''}</div></td>
                                <td><div class="tx-import-cat">${selectHtml(`<option value="">${I18N.t('Uncategorized')}</option>${categoryOptions(w.categories, r.tx_type, cat)}`,
                                    `data-cat aria-label="${I18N.t('Category of {name}', { name: esc(r.description) })}"${on ? '' : ' disabled'}`, true)}
                                    ${auto ? `<span class="tx-import-auto" tabindex="0" data-tip="${tip(r.how)}" aria-label="${tip(r.how)}">${Ant.icon('thunderbolt')}</span>` : ''}</div></td>
                                <td class="ant-table-cell-end">${flowAmount(r)}</td></tr>`;
                        }).join('')}</tbody>
                    </table>`;
                const n = fresh.length;
                const btn = footEl.querySelector('[data-act="import"]');
                btn.textContent = I18N.tn(n, 'Import {n} transaction', 'Import {n} transactions', { n: I18N.count(n) });
                btn.disabled = n === 0;
            }

            async function commit() {
                const rv = w.review;
                const toSend = rv.rows.filter(included).map((r) => {
                    const row = toApiRow(r);
                    if (rv.chosen.has(r.key)) row.category_id = rv.chosen.get(r.key);
                    return row;
                });
                setBusy(true, I18N.tn(toSend.length, 'Importing {n} transaction…', 'Importing {n} transactions…', { n: I18N.count(toSend.length) }));
                let result;
                try {
                    if (!w.account) w.account = await resolveAccount(w.accounts, w.choice);
                    rememberAccount(w.account.key);
                    // Month-end balances from the file go to the same account,
                    // as ordinary Balance Sheet cells that can be edited after.
                    const balances = rv.balances.map((b) => ({ account_key: w.account.key, date: b.date, value: b.value, source: b.source }));
                    const body = { rows: toSend, account_key: w.account.key };
                    if (balances.length) body.balances = balances;
                    result = await postJson('/api/transactions/import', body);
                } catch (err) {
                    setBusy(false);
                    show('Review');
                    Ant.message.error(I18N.t('The import failed: {error}', { error: I18N.t(err.message) })); // i18n-dynamic: a server message
                    return;
                }
                setBusy(false);
                w.done = true;
                // Imported rows change the Cash Flow cells the Dashboard draws from
                // the Store cache; balances and an adopted account change the
                // Balance Sheet's.
                if (window.Store) {
                    window.Store.invalidate('ie');
                    if (result.balances_applied || result.account_adopted) window.Store.invalidate('balance');
                }
                window.dispatchEvent(new Event('transactions:reload'));
                w.summary = `${I18N.tn(result.inserted, '{n} transaction imported.', '{n} transactions imported.', { n: I18N.count(result.inserted) })} ${I18N.t('{n} categorized automatically.', { n: I18N.count(result.auto_categorized) })}`;
                w.imported.push(w.account);
                show('Done');
            }

            // ── Done ──
            // A new account "is set up"; an existing one was imported into.
            function renderDone() {
                bodyEl.innerHTML = `<div class="tx-import-done">
                    <span class="tx-import-done-icon">${Ant.icon('check-circle')}</span>
                    <div class="tx-import-done-title">${w.choice?.key ? I18N.t('Imported into {account}', { account: esc(w.account.label) }) : I18N.t('{account} is set up', { account: esc(w.account.label) })}</div>
                    <div class="ant-typography-secondary">${esc(w.summary)}</div></div>`;
                footer([{ act: 'more', label: I18N.t('Import another account') }, { act: 'finish', label: I18N.t('Finish'), primary: true }]);
                footEl.querySelector('[data-act="finish"]').focus();
            }

            // The accounts the Account step offers, fetched again before each
            // round, since an import adopts or adds one.
            async function loadAccounts() {
                setBusy(true);
                w.accounts = await fetchBalanceColumns();
                setBusy(false);
            }

            /** "Import another account": the same modal, from
             *  the Account step, with nothing carried over but the list of
             *  accounts already imported. */
            async function again() {
                Object.assign(w, { choice: null, account: null, file: null, table: null, mapping: null, flip: false, review: null, done: false });
                await loadAccounts();
                show('Account');
            }

            footEl.addEventListener('click', (e) => {
                const act = e.target.closest('[data-act]')?.dataset.act;
                if (!act || w.busy) return;
                if (act === 'cancel' || act === 'finish') close();
                if (act === 'next') show('File');
                if (act === 'back') show({ File: 'Account', Columns: 'File', Review: 'Columns' }[w.step]);
                if (act === 'continue') toReview();
                if (act === 'import') commit();
                if (act === 'more') again();
            });

            await loadAccounts();
            show(w.step);
        }

        return { run };
    })();

    window.TxFileImport = TxFileImport;
}());
