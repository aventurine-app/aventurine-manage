'use strict';

// ─── Transactions page ────────────────────────────────────────────────────────
// The ledger, drawn in Ant Design (ant.css, widgets/ant.js). Above the table,
// seven filters: a search over descriptions and notes, a date range, Type,
// Account, Category and Tag (each several values at once) and an Amount range.
// The table is one page of the rows they leave, sortable by date, description
// or amount, with a selection column. Three cells edit in place: a row's
// category (a Select over the categories on its side of the ledger; the
// header's gear opens Manage categories, pages/stmtmanagers.js), its tag
// (widgets/txtags.js, which also holds the Manage tags dialog) and its note. Four
// dialogs act on rows: Add transaction, Edit (one row field by field, several
// as one change, with "apply to similar"), Import (widgets/txfileimport.js) and
// Export (widgets/txexport.js).
//
// Each row's direction (income, expense or transfer) comes from its category,
// so there is no Type column: the amount's sign and colour carry it.
//
// State:
//   state.rows        — every transaction, newest first (the API's order)
//   state.categories  — the category vocabulary
//   state.tags        — the tag vocabulary, [{ id, name }] alphabetical
//   state.accounts    — the Balance Sheet accounts a row can belong to,
//                       [{ key, label }] in column order
//   state.filters     — the seven filters; a blank value or an empty list is off.
//                       Mirrored into the query string and the window's view
//                       state on every change (see "Filters in the URL")
//   state.sort        — { key: 'date' | 'description' | 'amount', order:
//                       'ascend' | 'descend' } or { key: null }
//   state.page / state.pageSize — the page of the sorted, filtered rows shown
//   state.selected    — ids of the ticked rows; only rows the filters leave
//                       visible can stay ticked, so a batch action never
//                       reaches a row that is not on screen

(function () {
    const esc = escapeHtml;

    const TYPE_LABELS = { income: I18N.t('Income'), expense: I18N.t('Expense'), transfer: I18N.t('Transfer') };
    // The category groups, in the order every category list shows them.
    const TYPE_GROUPS = [['income', I18N.t('Income')], ['expense', I18N.t('Expenses')], ['transfer', I18N.t('Transfers')]];
    const PAGE_SIZES = [25, 50, 100, 200];
    const PAGE_SIZE_KEY = 'tx_page_size';
    // "Apply to similar" and the similar-transactions notice start here.
    const MATCH_DEFAULT = 0.8;

    const EMPTY_FILTERS = () => ({
        name: '', dateFrom: '', dateTo: '', type: [], account: [], category: [], tag: [], amountMin: '', amountMax: '',
    });

    const state = {
        rows: [],
        categories: [],
        tags: [],
        accounts: [],
        filters: EMPTY_FILTERS(),
        sort: { key: 'date', order: 'descend' },
        page: 1,
        pageSize: readPageSize(),
        selected: new Set(),
        loaded: false,
    };

    // The widgets built once at start-up (see init()).
    const ui = { dates: null, type: null, account: null, category: null, tag: null, pager: null };

    function readPageSize() {
        try {
            const n = Number(localStorage.getItem(PAGE_SIZE_KEY));
            return PAGE_SIZES.includes(n) ? n : 100;
        } catch {
            return 100;
        }
    }

    // ─── API ─────────────────────────────────────────────────────────────────
    // Every write changes the Cash Flow cells the Dashboard draws from the
    // shared Store cache (store.js), so each one drops the 'ie' dataset and the
    // next Dashboard visit refetches.
    function invalidateDerived() {
        if (window.Store) window.Store.invalidate('ie');
    }

    async function api(url, { method = 'GET', body } = {}) {
        const r = await apiFetch(url, body === undefined ? { method } : {
            method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        });
        const data = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(data.error || `${method} ${url} failed`);
        if (method !== 'GET') invalidateDerived();
        return data;
    }

    async function load() {
        try {
            const [data, cols] = await Promise.all([
                api('/api/transactions'),
                api('/api/balance/columns').catch(() => []),
            ]);
            state.rows = data.transactions || [];
            state.categories = data.categories || [];
            state.tags = data.tags || [];
            state.accounts = (cols || []).map((c) => ({ key: c.key, label: c.label }));
        } catch (err) {
            console.error(err);
        }
        state.loaded = true;
    }

    // ─── Lookups and formats ─────────────────────────────────────────────────
    const catById = (id) => state.categories.find((c) => c.id === id) || null;
    const tagById = (id) => (id == null ? null : state.tags.find((g) => g.id === id) || null);
    const accountLabel = (key) => state.accounts.find((a) => a.key === key)?.label ?? null;
    const label = (t) => t.display_name || t.description || '';
    // Money in or out: income is in; expenses and transfers go out.
    const flowOf = (t) => (t.tx_type === 'income' ? 'in' : 'out');
    const fitsFlow = (catType, flow) => (catType === 'income') === (flow === 'in');

    /** "+ $3,035.76" for money in, "- $109.49" for money out. */
    const flowMoney = (t) => `${t.tx_type === 'income' ? '+' : '-'} ${formatCurrency(Math.abs(t.amount))}`;

    /** "+$12.00" / "-$5.00", for a net that may go either way. */
    function signedMoney(n) {
        const body = formatCurrency(Math.abs(n));
        if (Math.abs(n) < 0.005) return body;
        return `${n < 0 ? '-' : '+'}${body}`;
    }

    function amountHtml(t) {
        return `<span class="tx-amount tx-amount-${esc(t.tx_type)}">${esc(flowMoney(t))}</span>`;
    }

    // A category tag wears its side of the ledger: expenses red, income green,
    // transfers blue (income and transfers match their amounts' colours).
    const TYPE_HUES = {
        expense: 'var(--ant-color-error)',
        income: 'var(--ant-color-success)',
        transfer: 'var(--ant-color-info-text)',
    };

    /** A category as a tag in its type's hue; no category is the warning tag. */
    function categoryTag(catId) {
        const c = catId == null ? null : catById(catId);
        if (!c || c.locked) return `<span class="ant-tag ant-tag-warning tx-cat-tag">${I18N.t('Uncategorized')}</span>`;
        const hue = TYPE_HUES[c.cat_type] ?? Ant.categoryHue(c.key);
        return `<span class="ant-tag ant-tag-hue tx-cat-tag" style="--ant-tag-hue: ${hue}">${esc(c.name)}</span>`;
    }

    /** The Tag cell: the row's tag as the button that changes it or, with no
     *  tag, an "Add tag" button that waits for the row to be pointed at or
     *  focused (as an empty note's pencil does). */
    function tagCellHtml(t, name) {
        const tag = tagById(t.tag_id);
        return tag
            ? `<button type="button" class="tx-tag-btn" data-tag-edit aria-label="${I18N.t('Tag: {tag}. Change the tag of {name}', { tag: esc(tag.name), name: esc(name) })}">${TxTags.tagHtml(tag.name)}</button>`
            : `<button type="button" class="tx-tag-btn tx-tag-add" data-tag-edit aria-label="${I18N.t('Tag {name}', { name: esc(name) })}">${Ant.icon('plus')}${I18N.t('Add tag')}</button>`;
    }

    function accountTag(key) {
        return `<span class="ant-tag ant-tag-filled tx-acct-tag">${esc(accountLabel(key) ?? I18N.t('No account'))}</span>`;
    }

    /** The categories a row on `flow`'s side of the ledger can take, as
     *  <optgroup> markup (null flow: every category). */
    function categoryOptionsHtml(flow, selectedId = null) {
        return TYPE_GROUPS
            .filter(([type]) => !flow || fitsFlow(type, flow))
            .map(([type, title]) => {
                const cats = state.categories
                    .filter((c) => c.cat_type === type && !c.locked)
                    .sort((a, b) => a.position - b.position);
                if (!cats.length) return '';
                return `<optgroup label="${title}">${cats.map((c) => `<option value="${esc(c.id)}"${c.id === selectedId ? ' selected' : ''}>${esc(c.name)}</option>`).join('')}</optgroup>`;
            }).join('');
    }

    const selectHtml = (inner, attrs = '', small = false) =>
        `<span class="ant-select${small ? ' ant-select-sm' : ''}"><select class="ant-select-selector" ${attrs}>${inner}</select><span class="ant-select-arrow">${Ant.icon('down')}</span></span>`;

    /** A tag field: the text input TxTags.picker turns into a searchable
     *  Select, drawn with the Selects' arrow so it reads as one of them. */
    const tagFieldHtml = (attrs, small = false) =>
        `<span class="ant-select${small ? ' ant-select-sm' : ''}"><input type="text" class="ant-input tx-tag-field" ${attrs}><span class="ant-select-arrow">${Ant.icon('down')}</span></span>`;

    function sortRows() {
        state.rows.sort((a, b) => (a.date !== b.date ? (a.date < b.date ? 1 : -1) : b.id - a.id));
    }

    // ─── Filtering, sorting, paging ──────────────────────────────────────────
    const parseAmount = (raw) => {
        const v = parseFloat(String(raw ?? '').replace(/,/g, '').trim());
        return Number.isFinite(v) ? v : null;
    };

    /** The current filters as a row predicate. Built once per pass so the
     *  query and the amount bounds are parsed once, not once per row: the
     *  predicate runs over the whole ledger on every keystroke. */
    function rowFilter() {
        const f = state.filters;
        const q = f.name.trim().toLowerCase();
        const min = parseAmount(f.amountMin);
        const max = parseAmount(f.amountMax);
        return (t) => {
            if (q && !`${t.description || ''}\n${t.display_name || ''}\n${t.notes || ''}`.toLowerCase().includes(q)) return false;
            if (f.dateFrom && t.date < f.dateFrom) return false;
            if (f.dateTo && t.date > f.dateTo) return false;
            if (f.type.length && !f.type.includes(t.tx_type)) return false;
            if (f.account.length && !f.account.includes(t.account_key ?? 'none')) return false;
            if (f.category.length && !f.category.includes(t.category_id == null ? 'none' : String(t.category_id))) return false;
            if (f.tag.length && !f.tag.includes(t.tag_id == null ? 'none' : String(t.tag_id))) return false;
            if (min !== null && t.amount < min) return false;
            if (max !== null && t.amount > max) return false;
            return true;
        };
    }

    const signed = (t) => (t.tx_type === 'income' ? t.amount : -t.amount);
    const SORTERS = {
        date: (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id),
        description: (a, b) => label(a).localeCompare(label(b)),
        amount: (a, b) => signed(a) - signed(b),
    };

    /** The filtered rows in the order on screen. */
    function visibleRows() {
        const rows = state.rows.filter(rowFilter());
        const { key, order } = state.sort;
        if (key) {
            const by = SORTERS[key];
            rows.sort(order === 'ascend' ? by : (a, b) => by(b, a));
        }
        return rows;
    }

    function pageOf(rows) {
        const pages = Math.max(1, Math.ceil(rows.length / state.pageSize));
        state.page = Math.min(Math.max(1, state.page), pages);
        const start = (state.page - 1) * state.pageSize;
        return rows.slice(start, start + state.pageSize);
    }

    const filtersActive = () => JSON.stringify(state.filters) !== JSON.stringify(EMPTY_FILTERS());

    // ─── The table ───────────────────────────────────────────────────────────
    const SORT_TIPS = { null: I18N.t('Click to sort ascending'), ascend: I18N.t('Click to sort descending'), descend: I18N.t('Click to cancel sorting') };

    function sortableTh(key, title, cls) {
        const order = state.sort.key === key ? state.sort.order : null;
        const aria = order ? ` aria-sort="${order === 'ascend' ? 'ascending' : 'descending'}"` : '';
        const caret = (dir, name) => `<span class="${order === dir ? 'ant-table-column-sorter-on' : ''}">${Ant.icon(name)}</span>`;
        return `<th class="${cls} ant-table-column-has-sorters${order ? ' ant-table-column-sort' : ''}"${aria}>
            <button type="button" class="ant-table-column-sorters" data-sort="${key}" data-tip="${SORT_TIPS[order]}">
                <span class="ant-table-column-title">${title}</span>
                <span class="ant-table-column-sorter" aria-hidden="true">${caret('ascend', 'caret-up')}${caret('descend', 'caret-down')}</span>
            </button></th>`;
    }

    function renderHead() {
        document.getElementById('tx-thead').innerHTML = `<tr>
            <th class="ant-table-selection-column tx-col-select"><input type="checkbox" class="ant-checkbox" id="tx-select-all" aria-label="${I18N.t('Select every transaction on this page')}"></th>
            ${sortableTh('date', I18N.t('Date'), 'tx-col-date')}
            ${sortableTh('description', I18N.t('Description'), 'tx-col-desc')}
            <th class="tx-col-account">${I18N.t('Account')}</th>
            <th class="tx-col-category"><span class="tx-th-manage">${I18N.t('Category')}
                <button type="button" class="ant-btn ant-btn-text ant-btn-sm ant-btn-icon-only tx-manage-btn" data-manage-categories
                    aria-label="${I18N.t('Manage categories')}" data-tip="${I18N.t('Manage categories')}">${Ant.icon('setting')}</button></span></th>
            ${sortableTh('amount', I18N.t('Amount'), 'tx-col-amount ant-table-cell-end')}
            <th class="tx-col-tag"><span class="tx-th-manage">${I18N.t('Tag')}
                <button type="button" class="ant-btn ant-btn-text ant-btn-sm ant-btn-icon-only tx-manage-btn" data-manage-tags
                    aria-label="${I18N.t('Manage tags')}" data-tip="${I18N.t('Manage tags')}">${Ant.icon('setting')}</button></span></th>
            <th class="tx-col-notes">${I18N.t('Notes')}</th>
        </tr>`;
    }

    function rowHtml(t) {
        const sorted = (key) => (state.sort.key === key ? ' ant-table-column-sort' : '');
        const on = state.selected.has(t.id);
        const name = label(t);
        const raw = t.display_name && t.display_name !== t.description
            ? `<span class="tx-desc-raw ant-typography-secondary" title="${esc(t.description)}">${esc(t.description)}</span>` : '';
        const notes = t.notes || '';
        return `<tr class="tx-row${on ? ' ant-table-row-selected' : ''}" data-id="${esc(t.id)}">
            <td class="ant-table-selection-column tx-col-select"><input type="checkbox" class="ant-checkbox tx-row-cb" ${on ? 'checked' : ''}
                aria-label="${I18N.t('Select {name}, {date}', { name: esc(name), date: esc(formatDate(t.date)) })}"></td>
            <td class="tx-col-date tx-num${sorted('date')}">${esc(formatDate(t.date))}</td>
            <td class="tx-col-desc${sorted('description')}"><div class="tx-desc">${merchantAvatarHtml(name)}
                <div class="tx-desc-text"><span class="tx-desc-name" title="${esc(name)}">${esc(name)}</span>${raw}</div></div></td>
            <td class="tx-col-account">${accountTag(t.account_key)}</td>
            <td class="tx-col-category"><button type="button" class="tx-cat-btn" data-cat-edit
                aria-label="${I18N.t('Category: {category}. Change the category of {name}', { category: esc(catById(t.category_id)?.name ?? I18N.t('Uncategorized')), name: esc(name) })}">${categoryTag(t.category_id)}</button></td>
            <td class="tx-col-amount ant-table-cell-end${sorted('amount')}">${amountHtml(t)}</td>
            <td class="tx-col-tag">${tagCellHtml(t, name)}</td>
            <td class="tx-col-notes"><div class="tx-notes${notes ? '' : ' tx-notes-empty'}">
                <span class="tx-notes-text ant-typography-secondary" data-notes-edit>${esc(notes)}</span>
                <button type="button" class="ant-typography-edit" data-notes-edit aria-label="${I18N.t('Edit the note on {name}', { name: esc(name) })}" data-tip="${I18N.t('Edit note')}">${Ant.icon('edit')}</button>
            </div></td>
        </tr>`;
    }

    function emptyRow() {
        const inner = state.rows.length
            ? Ant.empty({ title: I18N.t('No matching transactions'), desc: I18N.t('Try clearing a filter.'), action: { label: I18N.t('Clear filters'), name: 'tx-clear-filters' } })
            : Ant.empty({ title: I18N.t('No transactions yet'), desc: I18N.t('Import a bank export or add one by hand.'), action: { label: I18N.t('Import transactions'), name: 'tx-import' } });
        return `<tr class="tx-empty-row"><td colspan="8">${inner}</td></tr>`;
    }

    function skeletonRows(n) {
        const cell = (w) => `<td><div class="skeleton skeleton-line sk-w-${w}"></div></td>`;
        return `<tr class="tx-skeleton-row"><td class="tx-col-select"></td>${cell(75)}
            <td class="tx-col-desc"><div class="tx-desc"><div class="skeleton skeleton-circle"></div><div class="skeleton skeleton-line sk-w-60"></div></div></td>
            <td class="tx-col-account"><div class="skeleton skeleton-line sk-w-60"></div></td>${cell(50)}${cell(50)}<td class="tx-col-tag"></td><td class="tx-col-notes"></td></tr>`.repeat(n);
    }

    /** Redraw everything that follows the rows: the table, the pages, the
     *  select-all box, the batch bar and the filters' Clear. */
    function render() {
        const visible = visibleRows();
        const ids = new Set(visible.map((t) => t.id));
        for (const id of state.selected) if (!ids.has(id)) state.selected.delete(id);
        const page = pageOf(visible);

        renderHead();
        document.getElementById('tx-tbody').innerHTML = visible.length ? page.map(rowHtml).join('') : emptyRow();

        const pager = document.getElementById('tx-pagination');
        pager.hidden = !visible.length;
        ui.pager.update({ current: state.page, pageSize: state.pageSize, total: visible.length });

        syncSelectionUi(page);
        syncFilterChrome();
        document.getElementById('tx-export-btn').disabled = !state.rows.length;
    }

    /** `page` is the rows on screen; render() passes the page it just drew
     *  rather than filtering and sorting the whole ledger a second time. */
    function syncSelectionUi(page = pageOf(visibleRows())) {
        const onPage = page.filter((t) => state.selected.has(t.id)).length;
        const all = document.getElementById('tx-select-all');
        if (all) {
            all.checked = page.length > 0 && onPage === page.length;
            all.indeterminate = onPage > 0 && onPage < page.length;
            all.disabled = !page.length;
        }
        const n = state.selected.size;
        const bar = document.getElementById('tx-batch');
        bar.hidden = n === 0;
        if (n) {
            const net = state.rows.filter((t) => state.selected.has(t.id)).reduce((s, t) => s + signed(t), 0);
            document.getElementById('tx-batch-count').textContent = I18N.t('{count} selected', { count: I18N.count(n) });
            document.getElementById('tx-batch-net').textContent = I18N.t('Net {amount}', { amount: signedMoney(net) });
        }
    }

    // ─── Filters ─────────────────────────────────────────────────────────────
    function setFilters(patch) {
        Object.assign(state.filters, patch);
        state.page = 1;
        render();
        syncUrl();
    }

    /** Clear filters follows the filters; the Amount button names its range. */
    function syncFilterChrome() {
        document.getElementById('tx-clear-filters').hidden = !filtersActive();

        const min = parseAmount(state.filters.amountMin);
        const max = parseAmount(state.filters.amountMax);
        const money = (n) => formatCurrency(n, true);
        const active = min !== null || max !== null;
        const text = min !== null && max !== null ? `${money(min)} – ${money(max)}`
            : min !== null ? I18N.t('Over {amount}', { amount: money(min) })
                : max !== null ? I18N.t('Under {amount}', { amount: money(max) }) : I18N.t('Amount');
        document.getElementById('tx-amount-text').textContent = text;
        const btn = document.getElementById('tx-amount-btn');
        btn.classList.toggle('ant-btn-default', !active);
        btn.classList.toggle('ant-btn-primary', active);
        btn.classList.toggle('ant-btn-background-ghost', active);
        btn.setAttribute('aria-label', active ? I18N.t('Amount: {range}, change', { range: text }) : I18N.t('Filter by amount'));
    }

    /** Put the filters' values back into their controls (after a reset, a
     *  deep link or a reload). */
    function syncControlsFromState() {
        const f = state.filters;
        document.getElementById('tx-search').value = f.name;
        ui.dates.setValue([f.dateFrom || null, f.dateTo || null]);
        ui.type.setValue(f.type);
        ui.account.setValue(f.account);
        ui.category.setValue(f.category);
        ui.tag.setValue(f.tag);
    }

    function categoryFilterOptions() {
        const items = [{ value: 'none', label: I18N.t('Uncategorized') }];
        for (const [type, title] of TYPE_GROUPS) {
            const cats = state.categories.filter((c) => c.cat_type === type && !c.locked).sort((a, b) => a.position - b.position);
            if (!cats.length) continue;
            items.push({ group: title });
            cats.forEach((c) => items.push({ value: String(c.id), label: c.name, grouped: true }));
        }
        return items;
    }

    const tagFilterOptions = () => [{ value: 'none', label: I18N.t('No tag') }, ...state.tags.map((g) => ({ value: String(g.id), label: g.name }))];

    const accountFilterOptions = () => [{ value: 'none', label: I18N.t('No account') }, ...state.accounts.map((a) => ({ value: a.key, label: a.label }))];

    function datePresets() {
        const now = new Date();
        const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        const today = iso(now);
        const day = (y, m, d) => iso(new Date(y, m, d));
        const y = now.getFullYear();
        const m = now.getMonth();
        const back = weekStart() === 1 ? (now.getDay() + 6) % 7 : now.getDay();
        return [
            { label: I18N.t('This week'), value: [day(y, m, now.getDate() - back), today] },
            { label: I18N.t('This month'), value: [day(y, m, 1), today] },
            { label: I18N.t('Last 30 days'), value: [day(y, m, now.getDate() - 29), today] },
            { label: I18N.t('This year'), value: [day(y, 0, 1), today] },
            { label: I18N.t('Last 12 months'), value: [day(y, m - 12, now.getDate() + 1), today] },
        ];
    }

    function weekStart() {
        try { return localStorage.getItem('week_start') === 'monday' ? 1 : 0; } catch { return 0; }
    }

    function openAmountPopover(btn) {
        const f = state.filters;
        const money = (n) => formatCurrency(n, true);
        const body = document.createElement('div');
        body.className = 'tx-amount-pop';
        body.innerHTML = `
            <div class="tx-amount-presets">
                <button type="button" class="ant-btn ant-btn-default ant-btn-sm" data-range=",50">${esc(I18N.t('Under {amount}', { amount: money(50) }))}</button>
                <button type="button" class="ant-btn ant-btn-default ant-btn-sm" data-range=",100">${esc(I18N.t('Under {amount}', { amount: money(100) }))}</button>
                <button type="button" class="ant-btn ant-btn-default ant-btn-sm" data-range="100,">${esc(I18N.t('Over {amount}', { amount: money(100) }))}</button>
            </div>
            <div class="tx-amount-fields">
                <input type="number" class="ant-input" id="tx-amount-min" placeholder="${I18N.t('Min')}" min="0" step="any" aria-label="${I18N.t('Minimum amount')}" value="${esc(f.amountMin)}">
                <span aria-hidden="true">–</span>
                <input type="number" class="ant-input" id="tx-amount-max" placeholder="${I18N.t('Max')}" min="0" step="any" aria-label="${I18N.t('Maximum amount')}" value="${esc(f.amountMax)}">
            </div>
            <div class="tx-amount-actions">
                <button type="button" class="ant-btn ant-btn-text ant-btn-sm" data-clear${f.amountMin || f.amountMax ? '' : ' disabled'}>${I18N.t('Clear')}</button>
                <button type="button" class="ant-btn ant-btn-primary ant-btn-sm" data-apply>${I18N.t('Apply')}</button>
            </div>`;
        const pop = Ant.popover(btn, { title: I18N.t('Amount'), content: body, className: 'tx-amount-popover' });
        if (!pop) return;
        const apply = (min, max) => {
            pop.close();
            btn.focus();
            setFilters({ amountMin: min, amountMax: max });
        };
        body.addEventListener('click', (e) => {
            const preset = e.target.closest('[data-range]');
            if (preset) {
                const [min, max] = preset.dataset.range.split(',');
                apply(min, max);
            } else if (e.target.closest('[data-clear]')) {
                apply('', '');
            } else if (e.target.closest('[data-apply]')) {
                apply(body.querySelector('#tx-amount-min').value.trim(), body.querySelector('#tx-amount-max').value.trim());
            }
        });
        body.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && e.target.matches('input')) {
                e.preventDefault();
                body.querySelector('[data-apply]').click();
            }
        });
        body.querySelector('#tx-amount-min').focus();
    }

    function initFilters() {
        const search = document.getElementById('tx-search');
        search.addEventListener('input', () => setFilters({ name: search.value }));
        document.getElementById('tx-search-clear').addEventListener('click', () => {
            search.value = '';
            search.focus();
            setFilters({ name: '' });
        });

        ui.dates = Ant.rangePicker(document.getElementById('tx-dates'), {
            presets: datePresets(),
            format: formatDate,
            placeholder: [I18N.t('From'), I18N.t('To')],
            ariaLabel: I18N.t('Dates'),
            weekStart: weekStart(),
            onChange: ([from, to]) => setFilters({ dateFrom: from || '', dateTo: to || '' }),
        });
        ui.type = Ant.multiSelect(document.getElementById('tx-filter-type'), {
            placeholder: I18N.t('Type'),
            ariaLabel: I18N.t('Filter by type'),
            options: Object.entries(TYPE_LABELS).map(([value, text]) => ({ value, label: text })),
            onChange: (v) => setFilters({ type: v }),
        });
        ui.account = Ant.multiSelect(document.getElementById('tx-filter-account'), {
            placeholder: I18N.t('Account'),
            ariaLabel: I18N.t('Filter by account'),
            options: accountFilterOptions(),
            onChange: (v) => setFilters({ account: v }),
        });
        ui.category = Ant.multiSelect(document.getElementById('tx-filter-category'), {
            placeholder: I18N.t('Category'),
            ariaLabel: I18N.t('Filter by category'),
            search: true,
            options: categoryFilterOptions(),
            onChange: (v) => setFilters({ category: v }),
        });
        ui.tag = Ant.multiSelect(document.getElementById('tx-filter-tag'), {
            placeholder: I18N.t('Tag'),
            ariaLabel: I18N.t('Filter by tag'),
            search: true,
            options: tagFilterOptions(),
            onChange: (v) => setFilters({ tag: v }),
        });

        document.getElementById('tx-amount-btn').addEventListener('click', (e) => openAmountPopover(e.currentTarget));
        document.getElementById('tx-clear-filters').addEventListener('click', clearFilters);
    }

    function clearFilters() {
        state.filters = EMPTY_FILTERS();
        state.page = 1;
        syncControlsFromState();
        render();
        syncUrl();
    }

    /** After a reload: drop picks that name a category, an account or a tag
     *  that is gone, and give the Selects the current lists. */
    function reconcileFilters() {
        const f = state.filters;
        f.category = f.category.filter((c) => c === 'none' || catById(Number(c)));
        f.account = f.account.filter((a) => a === 'none' || accountLabel(a) !== null);
        f.tag = f.tag.filter((g) => g === 'none' || tagById(Number(g)));
        ui.category.setOptions(categoryFilterOptions());
        ui.account.setOptions(accountFilterOptions());
        ui.tag.setOptions(tagFilterOptions());
        syncControlsFromState();
    }

    // ─── Filters in the URL ──────────────────────────────────────────────────
    // The filters are written to two places, because the two ways back to this
    // page differ. The query string belongs to one history entry, so it is what
    // Back, Forward and a refresh restore. The window's view state
    // (core/viewstate.js) belongs to none, so it is what a fresh arrival from
    // the sidebar (a bare /transactions) restores. Both hold the same string.
    //
    // Other pages link in pre-filtered: Cash Flow and Budgets send
    // ?year=&month=&cat=<category key>, Recurring sends ?name=<merchant term>,
    // and the Cash Flow Sankey's tag bands send ?tag=<tag id>.
    // Those are explicit requests and beat anything remembered. Values travel
    // as stable keys and are checked against the live vocabulary on the way
    // in, so one naming something deleted since simply drops out.
    //
    // replaceState, never pushState: the search writes on every keystroke,
    // and narrowing a filter changes what is shown, not where you are.
    const URL_PARAMS = ['year', 'month', 'from', 'to', 'name', 'type', 'cat', 'acct', 'tag', 'min', 'max', 'page'];
    const VIEW_KEY = 'transactions.filters';
    const csv = (raw) => (raw || '').split(',').map((s) => s.trim()).filter(Boolean);
    const isoParam = (raw) => (/^\d{4}-\d{2}-\d{2}$/.test(raw || '') ? raw : '');

    function filtersToQuery() {
        const f = state.filters;
        const params = new URLSearchParams();
        const put = (key, value) => { if (value) params.set(key, value); };
        put('from', f.dateFrom);
        put('to', f.dateTo);
        put('name', f.name.trim());
        put('min', String(f.amountMin).trim());
        put('max', String(f.amountMax).trim());
        put('type', f.type.join(','));
        put('cat', f.category.map((v) => (v === 'none' ? 'none' : catById(Number(v))?.key || '')).filter(Boolean).join(','));
        put('acct', f.account.join(','));
        put('tag', f.tag.join(','));
        if (state.page > 1) put('page', String(state.page));
        return params.toString();
    }

    function syncUrl() {
        const q = filtersToQuery();
        try {
            history.replaceState(null, '', q ? `${location.pathname}?${q}` : location.pathname);
        } catch { /* the filters still apply to the page in front of us */ }
        // An empty string records that the filters were cleared.
        window.ViewState?.set(VIEW_KEY, q);
    }

    /** The filters this page opens under: the query string when it says
     *  anything, else the remembered set. Runs once the vocabulary is in. */
    function applyUrlFilters() {
        let params;
        try { params = new URLSearchParams(location.search); } catch { return; }
        if (!URL_PARAMS.some((k) => params.has(k))) {
            const remembered = window.ViewState?.get(VIEW_KEY);
            if (!remembered) return;
            try { params = new URLSearchParams(remembered); } catch { return; }
            if (!URL_PARAMS.some((k) => params.has(k))) return;
        }
        const f = state.filters;
        f.name = (params.get('name') || '').trim();
        f.amountMin = (params.get('min') || '').trim();
        f.amountMax = (params.get('max') || '').trim();

        f.dateFrom = isoParam(params.get('from'));
        f.dateTo = isoParam(params.get('to'));
        if (!f.dateFrom && !f.dateTo) {
            const year = parseInt(params.get('year'), 10);
            if (Number.isInteger(year) && year > 0) {
                // A single month when one was sent; day 0 of the next month is
                // the last day of this one.
                const month = parseInt(params.get('month'), 10);
                const scoped = Number.isInteger(month) && month >= 1 && month <= 12;
                const pad = (n) => String(n).padStart(2, '0');
                f.dateFrom = scoped ? `${year}-${pad(month)}-01` : `${year}-01-01`;
                f.dateTo = scoped ? `${year}-${pad(month)}-${pad(new Date(year, month, 0).getDate())}` : `${year}-12-31`;
            }
        }

        f.type = csv(params.get('type')).filter((t) => Object.hasOwn(TYPE_LABELS, t));
        // The locked uncat_* buckets are NULL-category sums, not assignments,
        // so the Cash Flow "Uncategorized" band arrives as the 'none' pick.
        f.category = [...new Set(csv(params.get('cat')).map((key) => {
            if (key === 'none') return 'none';
            const cat = state.categories.find((c) => c.key === key);
            return cat ? (cat.locked ? 'none' : String(cat.id)) : '';
        }).filter(Boolean))];
        f.account = csv(params.get('acct')).filter((a) => a === 'none' || accountLabel(a) !== null);
        // Tags travel as ids (a rename keeps the link); one deleted since drops out.
        f.tag = [...new Set(csv(params.get('tag'))
            .map((v) => (v === 'none' ? 'none' : tagById(Number(v)) ? String(Number(v)) : ''))
            .filter(Boolean))];

        const page = parseInt(params.get('page'), 10);
        state.page = Number.isInteger(page) && page > 0 ? page : 1;
        syncControlsFromState();
        render();
        // Rewrite the address from state, so a shorthand link becomes the full
        // form and coming back to it restores the same view.
        syncUrl();
    }

    // ─── Selection ───────────────────────────────────────────────────────────
    function toggleRow(id, on) {
        if (on) state.selected.add(id);
        else state.selected.delete(id);
        document.querySelector(`.tx-row[data-id="${id}"]`)?.classList.toggle('ant-table-row-selected', on);
        syncSelectionUi();
    }

    function togglePage(on) {
        for (const t of pageOf(visibleRows())) {
            if (on) state.selected.add(t.id);
            else state.selected.delete(t.id);
        }
        render();
    }

    async function deleteSelected() {
        const ids = [...state.selected];
        if (!ids.length) return;
        const ok = await Ant.confirm({
            title: I18N.tn(ids.length, 'Delete {n} transaction?', 'Delete {n} transactions?', { n: I18N.count(ids.length) }),
            content: `<p>${I18N.t('They are removed from the ledger and every report built from it. This cannot be undone.')}</p>`,
            okText: I18N.t('Delete'),
            danger: true,
        });
        if (!ok) return;
        try {
            await api('/api/transactions/bulk-delete', { method: 'POST', body: { ids } });
        } catch {
            Ant.message.error(I18N.tn(ids.length, 'The {n} transaction could not be deleted.', 'The {n} transactions could not be deleted.', { n: I18N.count(ids.length) }));
            return;
        }
        const gone = new Set(ids);
        state.rows = state.rows.filter((t) => !gone.has(t.id));
        state.selected.clear();
        render();
        Ant.message.success(I18N.tn(ids.length, 'Deleted {n} transaction', 'Deleted {n} transactions', { n: I18N.count(ids.length) }));
    }

    // ─── Editing in place: category, tag and note ────────────────────────────
    const rowById = (id) => state.rows.find((t) => t.id === id);

    function replaceRow(saved) {
        state.rows = state.rows.map((t) => (t.id === saved.id ? saved : t));
    }

    /** Redraw, then put the focus back on `selector` inside row `id` if that
     *  row is still on the page. */
    function renderKeepingFocus(id, selector) {
        render();
        document.querySelector(`.tx-row[data-id="${id}"] ${selector}`)?.focus();
    }

    // Category: the tag turns into a Select of the categories on the row's
    // side of the ledger, already open. Picking one saves; leaving it, or
    // Escape, puts the tag back.
    function editCategory(td, t) {
        const flow = flowOf(t);
        td.innerHTML = selectHtml(
            `${t.category_id == null ? `<option value="" selected disabled hidden>${I18N.t('Choose a category')}</option>` : ''}${categoryOptionsHtml(flow, t.category_id)}`,
            `aria-label="${I18N.t('Category of {name}', { name: esc(label(t)) })}"`, true);
        const sel = td.querySelector('select');
        let done = false;
        // Escape hands the focus back to the tag; leaving for somewhere else
        // keeps it where it went.
        const restore = (refocus) => {
            if (done) return;
            done = true;
            if (refocus) renderKeepingFocus(t.id, '.tx-cat-btn');
            else render();
        };
        sel.addEventListener('change', async () => {
            if (done) return;
            done = true;
            const catId = Number(sel.value);
            const was = t.category_id;
            try {
                const { transaction } = await api(`/api/transactions/${t.id}`, { method: 'PUT', body: { category_id: catId } });
                replaceRow(transaction);
            } catch {
                Ant.message.error(I18N.t('The category could not be saved.'));
            }
            renderKeepingFocus(t.id, '.tx-cat-btn');
            if (was == null) offerSimilar(rowById(t.id) || t, catId);
        });
        sel.addEventListener('blur', () => restore(false));
        sel.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                restore(true);
            }
        });
        sel.focus();
        try { sel.showPicker(); } catch { /* the Select is focused; Space opens it */ }
    }

    /** Add a tag just created to the vocabulary and the Tag filter's list. */
    function addTag(tag) {
        if (tagById(tag.id)) return;
        state.tags = [...state.tags, tag].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
        ui.tag.setOptions(tagFilterOptions());
    }

    // Tag: the cell turns into the tag picker (widgets/txtags.js), already
    // open. Picking saves, creating a new tag first; Escape or leaving puts the
    // cell back.
    function editTag(td, t) {
        td.innerHTML = tagFieldHtml(`aria-label="${I18N.t('Tag of {name}', { name: esc(label(t)) })}"`, true);
        const input = td.querySelector('input');
        let done = false;
        const restore = (refocus) => {
            if (done) return;
            done = true;
            if (refocus) renderKeepingFocus(t.id, '[data-tag-edit]');
            else render();
        };
        // Registered before the picker's own keys, so Escape ends the edit
        // outright rather than only closing the list.
        input.addEventListener('keydown', (e) => {
            if (e.key !== 'Escape') return;
            e.preventDefault();
            e.stopPropagation();
            restore(true);
        });
        const tag = tagById(t.tag_id);
        TxTags.picker(input, {
            tags: () => state.tags,
            value: tag ? { kind: 'tag', id: tag.id, name: tag.name } : TxTags.NONE,
            onChoose: async (choice) => {
                if (done) return;
                done = true;
                try {
                    const { tagId, created } = await TxTags.resolve(choice);
                    if (created) addTag(created);
                    if (tagId !== (t.tag_id ?? null)) {
                        const { transaction } = await api(`/api/transactions/${t.id}`, { method: 'PUT', body: { tag_id: tagId } });
                        replaceRow(transaction);
                    }
                } catch {
                    Ant.message.error(I18N.t('The tag could not be saved.'));
                }
                renderKeepingFocus(t.id, '[data-tag-edit]');
            },
            onBlur: () => restore(false),
        });
        input.focus();
    }

    // Note: Typography's editable text. A text area takes the note's place;
    // Enter saves, Shift+Enter is a new line, Escape cancels, leaving saves.
    function editNotes(td, t) {
        td.innerHTML = `<div class="ant-typography-edit-content">
            <textarea class="ant-input" rows="1" maxlength="500" aria-label="${I18N.t('Note on {name}', { name: esc(label(t)) })}">${esc(t.notes || '')}</textarea>
            <span class="ant-typography-edit-content-confirm" aria-hidden="true">${Ant.icon('enter')}</span></div>`;
        const area = td.querySelector('textarea');
        const fit = () => { area.style.height = 'auto'; area.style.height = `${area.scrollHeight + 2}px`; };
        let done = false;
        /** `refocus`: Enter or Escape ended it, so the focus goes back to the
         *  pencil; leaving for somewhere else keeps it where it went. */
        async function finish(save, refocus) {
            if (done) return;
            done = true;
            const notes = area.value.trim();
            if (save && notes !== (t.notes || '')) {
                try {
                    const { transaction } = await api(`/api/transactions/${t.id}`, { method: 'PUT', body: { notes } });
                    replaceRow(transaction);
                } catch {
                    Ant.message.error(I18N.t('The note could not be saved.'));
                }
            }
            if (refocus) renderKeepingFocus(t.id, 'button[data-notes-edit]');
            else render();
        }
        area.addEventListener('input', fit);
        area.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                finish(true, true);
            } else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                finish(false, true);
            }
        });
        area.addEventListener('blur', () => finish(true, false));
        fit();
        area.focus();
        area.setSelectionRange(area.value.length, area.value.length);
    }

    // ─── Similar transactions ────────────────────────────────────────────────
    // After a row that had no category is given one (in the table or in Add
    // transaction), the uncategorized rows whose description is close to it
    // are offered the same category in a notification: one press applies it
    // to all of them, and remembers each description.
    async function offerSimilar(t, catId) {
        const cat = catById(catId);
        if (!cat || !t.description) return;
        let hits = [];
        try {
            const params = new URLSearchParams({ description: t.description, threshold: String(MATCH_DEFAULT), exclude_id: String(t.id) });
            hits = (await api(`/api/transactions/similar?${params}`)).transactions || [];
        } catch {
            return;   // an offer, not a step; nothing to report
        }
        hits = hits.filter((x) => fitsFlow(cat.cat_type, flowOf(x)));
        if (!hits.length) return;
        const names = [...new Set(hits.map(label))];
        Ant.notification({
            key: `similar-${t.id}`,
            title: I18N.tn(hits.length, '{n} similar transaction is uncategorized', '{n} similar transactions are uncategorized', { n: I18N.count(hits.length) }),
            description: `${names.slice(0, 3).join(', ')}${names.length > 3 ? '…' : ''}`,
            icon: 'thunderbolt',
            iconClass: 'tx-similar-icon',
            duration: 8000,
            actions: [
                { label: I18N.t('Not now') },
                {
                    label: I18N.t('Make them {category}', { category: cat.name }),
                    primary: true,
                    onClick: async () => {
                        const ids = hits.map((x) => x.id);
                        try {
                            await api('/api/transactions/categorize-similar', { method: 'POST', body: { ids, category_id: cat.id } });
                        } catch {
                            Ant.message.error(I18N.t('The similar transactions could not be categorized.'));
                            return;
                        }
                        const set = new Set(ids);
                        state.rows = state.rows.map((x) => (set.has(x.id) && x.category_id == null
                            ? { ...x, category_id: cat.id, tx_type: cat.cat_type } : x));
                        render();
                        Ant.message.success(I18N.tn(ids.length, '{n} transaction now in {category}', '{n} transactions now in {category}', { n: I18N.count(ids.length), category: cat.name }));
                    },
                },
            ],
        });
    }

    // ─── Add transaction ─────────────────────────────────────────────────────
    // Money out or in first, since it decides which categories fit; then the
    // date and amount, the description (with the ledger's descriptions offered
    // as it is typed), the account and the category, a tag and a note. While the
    // category is untouched, the description's learned or recognized category
    // fills it in, tagged as such.
    function openAddDialog() {
        const today = typeof todayIso === 'function' ? todayIso() : new Date().toISOString().slice(0, 10);
        const descriptions = [...new Set(state.rows.map((t) => t.description).filter(Boolean))].sort();
        const body = `
            <div class="ant-segmented ant-segmented-block tx-flow" role="group" aria-label="${I18N.t('Direction')}">
                <button type="button" class="ant-segmented-item" data-flow="out" aria-pressed="true">${I18N.t('Money out')}</button>
                <button type="button" class="ant-segmented-item" data-flow="in" aria-pressed="false">${I18N.t('Money in')}</button>
            </div>
            <div class="tx-form-row">
                <label class="ant-form-item"><span class="ant-form-item-label">${I18N.t('Date')}</span>
                    <input type="date" class="ant-input" data-f="date" value="${today}" required>
                    <span class="ant-form-item-explain" data-explain="date"></span></label>
                <label class="ant-form-item"><span class="ant-form-item-label">${I18N.t('Amount')}</span>
                    <span class="ant-input-affix-wrapper"><span class="ant-input-prefix ant-input-prefix-text">${esc(window.CURRENCY_SYMBOL || '$')}</span>
                    <input type="text" class="ant-input" data-f="amount" inputmode="decimal" autocomplete="off" placeholder="0.00"></span>
                    <span class="ant-form-item-explain" data-explain="amount"></span></label>
            </div>
            <label class="ant-form-item"><span class="ant-form-item-label">${I18N.t('Description')}</span>
                <input type="text" class="ant-input" data-f="description" maxlength="200" placeholder="${I18N.t('e.g. GROCERIES')}" spellcheck="false">
                <span class="ant-form-item-explain" data-explain="description"></span></label>
            <div class="tx-form-row">
                <label class="ant-form-item"><span class="ant-form-item-label">${I18N.t('Account')}</span>
                    ${selectHtml(`<option value="">${I18N.t('No account')}</option>${state.accounts.map((a, i) => `<option value="${esc(a.key)}"${i === 0 ? ' selected' : ''}>${esc(a.label)}</option>`).join('')}`, 'data-f="account"')}</label>
                <label class="ant-form-item"><span class="ant-form-item-label">${I18N.t('Category')}
                    <span class="ant-tag ant-tag-processing tx-suggest-tag" hidden></span></span>
                    ${selectHtml('', 'data-f="category"')}</label>
            </div>
            <label class="ant-form-item"><span class="ant-form-item-label">${I18N.t('Tag')}</span>
                ${tagFieldHtml('data-f="tag"')}</label>
            <label class="ant-form-item"><span class="ant-form-item-label">${I18N.t('Notes')}</span>
                <textarea class="ant-input tx-notes-field" data-f="notes" rows="1" maxlength="500"></textarea></label>`;
        const footer = `<button type="button" class="ant-btn ant-btn-default" data-act="cancel">${I18N.t('Cancel')}</button>
            <button type="button" class="ant-btn ant-btn-primary" data-act="add">${I18N.t('Add')}</button>`;
        const { dialog, close } = Ant.modal({ title: I18N.t('Add transaction'), body, footer, width: 520, className: 'tx-form-modal' });
        const $ = (sel) => dialog.querySelector(sel);
        const field = (name) => $(`[data-f="${name}"]`);
        let flow = 'out';
        let touched = false;     // the user picked a category themselves
        let suggestion = null;   // { category_id, how } for the description now typed
        let asked = '';

        const fillCategories = () => {
            const sel = field('category');
            const keep = Number(sel.value) || null;
            sel.innerHTML = `<option value="">${I18N.t('Uncategorized')}</option>${categoryOptionsHtml(flow, keep)}`;
            if (keep && !sel.querySelector(`option[value="${keep}"]`)) sel.value = '';
            syncSuggestTag();
        };
        const syncSuggestTag = () => {
            const tag = $('.tx-suggest-tag');
            const shown = !!suggestion && Number(field('category').value) === suggestion.category_id;
            tag.hidden = !shown;
            tag.textContent = suggestion?.how === 'rule' ? I18N.t('Learned') : I18N.t('Suggested');
            tag.dataset.tip = suggestion?.how === 'rule' ? I18N.t('From a category you gave this description before') : I18N.t('Recognized from the description');
        };

        // The suggestion follows the description, a moment after typing stops.
        const suggest = debounce(async () => {
            const text = field('description').value.trim();
            const key = `${flow}|${text}`;
            if (key === asked) return;
            asked = key;
            suggestion = null;
            if (text.length > 2) {
                try {
                    const params = new URLSearchParams({ description: text, flow });
                    suggestion = (await api(`/api/transactions/suggest?${params}`)).suggestion;
                } catch { /* no suggestion; the field stays as it is */ }
                if (asked !== key) return;
            }
            if (!touched) field('category').value = suggestion ? String(suggestion.category_id) : '';
            syncSuggestTag();
        }, 250);

        fillCategories();
        const tagPicker = TxTags.picker(field('tag'), { tags: () => state.tags });
        Ant.autocomplete(field('description'), {
            source: (q) => {
                const needle = q.trim().toLowerCase();
                return needle ? descriptions.filter((d) => d.toLowerCase().includes(needle)) : [];
            },
        });
        field('description').addEventListener('input', suggest);
        field('category').addEventListener('change', () => { touched = true; syncSuggestTag(); });
        $('.tx-flow').addEventListener('click', (e) => {
            const btn = e.target.closest('[data-flow]');
            if (!btn || btn.dataset.flow === flow) return;
            flow = btn.dataset.flow;
            $('.tx-flow').querySelectorAll('[data-flow]').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
            fillCategories();
            suggest();
        });
        const notes = field('notes');
        notes.addEventListener('input', () => { notes.style.height = 'auto'; notes.style.height = `${notes.scrollHeight + 2}px`; });

        function explain(name, text) {
            const el = $(`[data-explain="${name}"]`);
            el.textContent = text;
            field(name).setAttribute('aria-invalid', String(!!text));
        }

        async function submit(btn) {
            if (Ant.isLoading(btn)) return;
            const date = field('date').value;
            const amount = parseAmount(field('amount').value);
            const description = field('description').value.trim();
            explain('date', date ? '' : I18N.t('Date is required.'));
            explain('amount', amount === null ? I18N.t('Enter an amount.') : amount <= 0 ? I18N.t('The amount has to be more than zero.') : '');
            explain('description', description ? '' : I18N.t('Describe the transaction.'));
            const bad = dialog.querySelector('[aria-invalid="true"]');
            if (bad) { bad.focus(); return; }
            const catRaw = field('category').value;
            const payload = {
                date, description, amount,
                tx_type: flow === 'in' ? 'income' : 'expense',
                category_id: catRaw ? Number(catRaw) : null,
                account_key: field('account').value || null,
                notes: notes.value.trim(),
            };
            const saved = await Ant.whileLoading(btn, async () => {
                const { tagId, created } = await TxTags.resolve(tagPicker.value());
                if (created) addTag(created);
                return api('/api/transactions', { method: 'POST', body: { ...payload, tag_id: tagId } });
            });
            if (!saved) {
                Ant.message.error(I18N.t('The transaction could not be added.'));
                return;
            }
            close();
            state.rows.unshift(saved.transaction);
            sortRows();
            render();
            Ant.message.success(I18N.t('Added {description}', { description }));
            if (saved.transaction.category_id != null) offerSimilar(saved.transaction, saved.transaction.category_id);
        }

        dialog.addEventListener('click', (e) => {
            const act = e.target.closest('[data-act]')?.dataset.act;
            if (act === 'cancel') close();
            if (act === 'add') submit(e.target.closest('[data-act]'));
        });
        // Enter in a one-line field adds, unless it just picked a suggestion.
        dialog.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.defaultPrevented && e.target.matches('input')) {
                e.preventDefault();
                submit($('[data-act="add"]'));
            }
        });
        field('amount').focus();
    }

    // ─── Edit ────────────────────────────────────────────────────────────────
    // A wizard in one Modal. Step 1 edits: one row's date, amount and
    // description, and for any number of rows the account, the category, the
    // tag and the note, each starting at "Keep current" so only what is set
    // changes. A tag typed that does not exist yet is created on Save.
    // The rows are listed under the fields as they will read, the changed
    // values in the primary colour. With a category set, "Apply to similar
    // transactions" adds a step that finds rows with close descriptions (the
    // match strength is a slider) and ticks them all to take the category too.
    // The last step says what will change, behind one Save.
    const KEEP = '__keep';
    // A row's tag_id while the new tag it is to take has not been created yet.
    const NEW_TAG = '__new_tag';

    /** The tag_id a picker choice sets: null, an id, or NEW_TAG. */
    const tagIdOf = (choice) => (choice.kind === 'none' ? null : choice.kind === 'tag' ? choice.id : NEW_TAG);

    function openEditDialog(ids) {
        const rows = state.rows.filter((t) => ids.includes(t.id));
        if (!rows.length) return;
        const single = rows.length === 1 ? rows[0] : null;
        const flows = new Set(rows.map(flowOf));
        const flow = flows.size === 1 ? [...flows][0] : null;
        const edit = single ? { date: single.date, description: single.description, amount: single.amount } : {};
        let step = 0;
        let cascade = false;
        let strength = MATCH_DEFAULT;
        let candidates = [];   // [{ t, score }]
        let picked = new Set();
        let saving = false;
        let fetchToken = 0;

        const keepLabel = I18N.t('Keep current');
        // Each field sits in the preview's header cell, over the column it
        // changes, as in the import wizard's column mapping. Date, Description
        // and Amount are editable for one row only; for several they are labels.
        const th = (cls, name, control = '', explain = '') => `<th class="tx-edit-th ${cls}">${control
            ? `<label class="tx-edit-field"><span class="tx-edit-label">${name}</span>${control}${explain ? `<span class="ant-form-item-explain" data-explain="${explain}"></span>` : ''}</label>`
            : `<span class="tx-edit-label">${name}</span>`}</th>`;
        const fieldsHtml = `
            <div class="ant-table-wrapper tx-edit-preview">
                <table class="ant-table ant-table-small ant-table-fixed">
                    <thead><tr>
                        ${th('tx-p-date', I18N.t('Date'), single ? `<input type="date" class="ant-input" data-e="date" value="${esc(single.date)}" required>` : '')}
                        ${th('', I18N.t('Description'), single ? `<input type="text" class="ant-input" data-e="description" maxlength="200" value="${esc(single.description)}" spellcheck="false">` : '', 'description')}
                        ${th('tx-p-acct', I18N.t('Account'), selectHtml(`<option value="${KEEP}">${keepLabel}</option><option value="">${I18N.t('No account')}</option>${state.accounts.map((a) => `<option value="${esc(a.key)}">${esc(a.label)}</option>`).join('')}`, 'data-e="account"'))}
                        ${th('tx-p-cat', I18N.t('Category'), selectHtml(flow
                            ? `<option value="${KEEP}">${keepLabel}</option><option value="none">${I18N.t('Uncategorized')}</option>${categoryOptionsHtml(flow)}`
                            : `<option value="">${I18N.t('Mixed money in and out')}</option>`, `data-e="category"${flow ? '' : ' disabled'}`))}
                        ${th('tx-p-tag', I18N.t('Tag'), tagFieldHtml('data-e="tag"'))}
                        ${th('tx-p-notes', I18N.t('Notes'), `<input type="text" class="ant-input" data-e="notes" maxlength="500" placeholder="${single ? '' : keepLabel}" value="${esc(single ? single.notes || '' : '')}">`)}
                        ${th('tx-p-amt ant-table-cell-end', I18N.t('Amount'), single ? `<span class="ant-input-affix-wrapper"><span class="ant-input-prefix ant-input-prefix-text">${esc(window.CURRENCY_SYMBOL || '$')}</span>
                            <input type="text" class="ant-input" data-e="amount" inputmode="decimal" autocomplete="off" value="${Number(single.amount).toFixed(2)}"></span>` : '', 'amount')}
                    </tr></thead>
                    <tbody></tbody>
                </table>
            </div>`;

        const { dialog, close, setTitle } = Ant.modal({
            title: '',
            width: 1200,
            className: 'tx-wizard',
            canClose: () => !saving,
            body: `<div class="tx-steps"></div><div class="tx-step" data-step="edit">${fieldsHtml}</div>
                <div class="tx-step" data-step="match" hidden></div><div class="tx-step" data-step="review" hidden></div>`,
            footer: `<label class="ant-checkbox-wrapper tx-cascade"><input type="checkbox" class="ant-checkbox" disabled>${I18N.t('Apply to similar transactions')}</label>
                <div class="tx-modal-buttons">
                    <button type="button" class="ant-btn ant-btn-default" data-act="back" hidden>${I18N.t('Back')}</button>
                    <button type="button" class="ant-btn ant-btn-default" data-act="cancel">${I18N.t('Cancel')}</button>
                    <button type="button" class="ant-btn ant-btn-primary" data-act="next">${I18N.t('Next')}</button>
                </div>`,
        });
        const $ = (sel) => dialog.querySelector(sel);
        const control = (name) => $(`[data-e="${name}"]`);
        const cascadeBox = $('.tx-cascade input');
        const singleTag = single && tagById(single.tag_id);
        const tagPicker = TxTags.picker(control('tag'), {
            tags: () => state.tags,
            allowKeep: !single,
            value: single ? (singleTag ? { kind: 'tag', id: singleTag.id, name: singleTag.name } : TxTags.NONE) : TxTags.KEEP,
            onChoose: () => syncEditStep(),
        });
        const nextBtn = $('[data-act="next"]');

        // The category similar rows take: the one picked, or, while Category is
        // "Keep current", the one every edited row already shares, so a row
        // that is already categorized can pass it on without re-picking it.
        const sharedCategory = (() => {
            const ids = new Set(rows.map((t) => t.category_id ?? null));
            return ids.size === 1 ? [...ids][0] : null;
        })();
        const target = () => {
            if (edit.category === undefined) return flow ? sharedCategory : null;
            return edit.category !== 'none' ? Number(edit.category) : null;
        };
        // Step keys, matched to each step's data-step; STEP_LABELS words them.
        const stepNames = () => (cascade && target() ? ['edit', 'match', 'review'] : ['edit', 'review']);
        const STEP_LABELS = { edit: I18N.t('Edit'), match: I18N.t('Find similar'), review: I18N.t('Review') };

        /** Read the controls into `edit`; undefined means keep. */
        function readControls() {
            if (single) {
                edit.date = control('date').value || single.date;
                edit.description = control('description').value.trim();
                edit.amount = parseAmount(control('amount').value);
            }
            const acct = control('account').value;
            edit.account = acct === KEEP ? undefined : acct;
            const cat = control('category').value;
            edit.category = !flow || cat === KEEP ? undefined : cat;
            const tag = tagPicker.value();
            edit.tag = tag.kind === 'keep' ? undefined : tag;
            const notes = control('notes').value.trim();
            edit.notes = single ? notes : (notes || undefined);
        }

        /** Each row's changes as the API's fields, only where they differ. */
        function changes() {
            const out = [];
            for (const t of rows) {
                const patch = {};
                if (single) {
                    if (edit.date && edit.date !== t.date) patch.date = edit.date;
                    if (edit.description && edit.description !== t.description) patch.description = edit.description;
                    if (edit.amount !== null && edit.amount > 0 && Math.abs(edit.amount - t.amount) > 0.0001) patch.amount = edit.amount;
                }
                if (edit.account !== undefined && (edit.account || null) !== (t.account_key ?? null)) patch.account_key = edit.account || null;
                if (edit.category !== undefined) {
                    const id = edit.category === 'none' ? null : Number(edit.category);
                    if (id !== t.category_id) patch.category_id = id;
                }
                if (edit.tag !== undefined && tagIdOf(edit.tag) !== (t.tag_id ?? null)) patch.tag_id = tagIdOf(edit.tag);
                if (edit.notes !== undefined && edit.notes !== (t.notes || '')) patch.notes = edit.notes;
                if (Object.keys(patch).length) out.push({ id: t.id, patch, t });
            }
            return out;
        }

        function validSingle() {
            if (!single) return true;
            const amountBad = edit.amount === null || edit.amount <= 0;
            $('[data-explain="amount"]').textContent = amountBad ? I18N.t('The amount has to be more than zero.') : '';
            control('amount').setAttribute('aria-invalid', String(amountBad));
            const descBad = !edit.description;
            $('[data-explain="description"]').textContent = descBad ? I18N.t('Describe the transaction.') : '';
            control('description').setAttribute('aria-invalid', String(descBad));
            return !amountBad && !descBad;
        }

        // The rows under the fields, as they will read after saving.
        function renderPreview() {
            const changed = (on, html) => (on ? `<span class="tx-changed">${html}</span>` : html);
            $('.tx-edit-preview tbody').innerHTML = rows.map((t) => {
                const date = single ? edit.date : t.date;
                const desc = single && edit.description ? edit.description : label(t);
                const acct = edit.account !== undefined ? edit.account || null : t.account_key;
                const cat = edit.category !== undefined ? (edit.category === 'none' ? null : Number(edit.category)) : t.category_id;
                const amount = single && edit.amount > 0 ? edit.amount : t.amount;
                const tagName = edit.tag !== undefined ? (edit.tag.name ?? null) : tagById(t.tag_id)?.name ?? null;
                const tagChanged = edit.tag !== undefined && tagIdOf(edit.tag) !== (t.tag_id ?? null);
                const notes = edit.notes !== undefined ? edit.notes : t.notes || '';
                const notesChanged = notes !== (t.notes || '');
                return `<tr>
                    <td class="tx-num">${changed(date !== t.date, esc(formatDate(date)))}</td>
                    <td class="ant-table-cell-ellipsis" title="${esc(desc)}">${changed(single && edit.description !== t.description, esc(desc))}</td>
                    <td>${edit.account !== undefined ? changed(true, esc(accountLabel(acct) ?? I18N.t('No account'))) : accountTag(acct)}</td>
                    <td>${categoryTag(cat)}</td>
                    <td>${tagName ? changed(tagChanged, TxTags.tagHtml(tagName)) : changed(tagChanged, I18N.t('No tag'))}</td>
                    <td class="ant-table-cell-ellipsis" title="${esc(notes)}">${notes ? changed(notesChanged, esc(notes)) : changed(notesChanged, `<span class="ant-typography-secondary">${I18N.t('No note')}</span>`)}</td>
                    <td class="ant-table-cell-end">${amountHtml({ ...t, amount })}</td></tr>`;
            }).join('');
        }

        function syncEditStep() {
            readControls();
            renderPreview();
            cascadeBox.disabled = !target();
            if (!target()) cascadeBox.checked = false;
            const why = !flow ? I18N.t('The rows mix money in and out, so they cannot share a category')
                : !target() ? I18N.t('Pick a category to give the similar transactions') : '';
            if (why) $('.tx-cascade').dataset.tip = why;
            else delete $('.tx-cascade').dataset.tip;
            cascade = cascadeBox.checked;
            nextBtn.disabled = !(changes().length || (cascade && target()));
            renderSteps();
        }

        function renderSteps() {
            $('.tx-steps').innerHTML = Ant.steps(stepNames().map((key) => STEP_LABELS[key]), step);
        }

        function showStep(next) {
            step = next;
            const name = stepNames()[step];
            dialog.querySelectorAll('.tx-step').forEach((el) => {
                el.hidden = el.dataset.step !== name;
            });
            setTitle(step === 0 ? I18N.tn(rows.length, 'Edit {n} transaction', 'Edit {n} transactions', { n: I18N.count(rows.length) })
                : name === 'match' ? I18N.t('Find similar transactions') : I18N.t('Review changes'));
            $('.tx-cascade').hidden = step !== 0;
            $('[data-act="back"]').hidden = step === 0;
            $('[data-act="cancel"]').hidden = step !== 0;
            nextBtn.textContent = name === 'review' ? I18N.t('Save all changes') : I18N.t('Next');
            nextBtn.disabled = false;
            renderSteps();
            if (name === 'edit') syncEditStep();
            if (name === 'match') renderMatchStep();
            if (name === 'review') renderReview();
        }

        // ── Find similar ──
        function renderMatchStep() {
            const el = $('[data-step="match"]');
            if (!el.firstElementChild) {
                el.innerHTML = `
                    <div class="tx-match-strength">
                        <label class="ant-typography-strong" for="tx-match-slider">${I18N.t('Match strength')}</label>
                        <span class="ant-typography-secondary">${I18N.t('Loose')}</span>
                        <input type="range" class="ant-slider" id="tx-match-slider" min="0.5" max="1" step="0.05" value="${strength}">
                        <span class="ant-typography-secondary">${I18N.t('Exact')}</span>
                        <span class="ant-tag tx-num" id="tx-match-value" aria-live="polite"></span>
                    </div>
                    <div class="tx-match-target"></div>
                    <div class="ant-table-wrapper tx-match-table"></div>`;
                const slider = el.querySelector('#tx-match-slider');
                Ant.slider(slider);
                const refetch = debounce(fetchMatches, 250);
                slider.addEventListener('input', () => {
                    strength = Number(slider.value);
                    el.querySelector('#tx-match-value').textContent = `${Math.round(strength * 100)}%`;
                    refetch();
                });
                el.addEventListener('change', (e) => {
                    if (e.target.matches('.tx-match-all')) {
                        picked = e.target.checked ? new Set(candidates.map((c) => c.t.id)) : new Set();
                        renderMatches();
                    } else if (e.target.matches('.tx-match-cb')) {
                        const id = Number(e.target.closest('tr').dataset.id);
                        if (e.target.checked) picked.add(id);
                        else picked.delete(id);
                        e.target.closest('tr').classList.toggle('ant-table-row-selected', e.target.checked);
                        syncMatchAll();
                    }
                });
            }
            el.querySelector('#tx-match-value').textContent = `${Math.round(strength * 100)}%`;
            el.querySelector('.tx-match-target').innerHTML = I18N.t('Ticked transactions will become {category}', { category: categoryTag(target()) });
            fetchMatches();
        }

        async function fetchMatches() {
            const token = ++fetchToken;
            const cat = catById(target());
            const table = $('.tx-match-table');
            table.classList.add('tx-loading');
            const exclude = rows.map((t) => t.id).join(',');
            const best = new Map();
            for (const description of new Set(rows.map((t) => t.description).filter(Boolean))) {
                let hits = [];
                try {
                    const params = new URLSearchParams({ description, threshold: String(strength), include_categorized: '1', exclude_ids: exclude });
                    hits = (await api(`/api/transactions/similar?${params}`)).transactions || [];
                } catch { /* skip this description */ }
                if (token !== fetchToken) return;
                for (const x of hits) {
                    if (x.category_id === cat.id || !fitsFlow(cat.cat_type, flowOf(x))) continue;
                    if (!best.has(x.id) || best.get(x.id).score < x.score) best.set(x.id, { t: x, score: x.score ?? 1 });
                }
            }
            candidates = [...best.values()].sort((a, b) => b.score - a.score || (a.t.date < b.t.date ? 1 : -1));
            picked = new Set(candidates.map((c) => c.t.id));
            table.classList.remove('tx-loading');
            renderMatches();
        }

        function renderMatches() {
            const table = $('.tx-match-table');
            if (!candidates.length) {
                table.innerHTML = Ant.empty({ title: I18N.t('No similar transactions at this strength'), desc: I18N.t('Loosen the match to look wider.'), compact: true });
                return;
            }
            table.innerHTML = `<table class="ant-table ant-table-small ant-table-fixed">
                <thead><tr>
                    <th class="ant-table-selection-column tx-p-check"><input type="checkbox" class="ant-checkbox tx-match-all" aria-label="${I18N.t('Tick every similar transaction')}"></th>
                    <th class="tx-p-date">${I18N.t('Date')}</th><th>${I18N.t('Description')}</th><th class="tx-p-cat">${I18N.t('Now')}</th><th class="tx-p-match">${I18N.t('Match')}</th><th class="tx-p-amt ant-table-cell-end">${I18N.t('Amount')}</th>
                </tr></thead>
                <tbody>${candidates.map(({ t, score }) => `<tr data-id="${esc(t.id)}" class="${picked.has(t.id) ? 'ant-table-row-selected' : ''}">
                    <td class="ant-table-selection-column"><input type="checkbox" class="ant-checkbox tx-match-cb" ${picked.has(t.id) ? 'checked' : ''} aria-label="${I18N.t('Tick {name}, {date}', { name: esc(label(t)), date: esc(formatDate(t.date)) })}"></td>
                    <td class="tx-num">${esc(formatDate(t.date))}</td>
                    <td><div class="tx-desc tx-desc-small">${merchantAvatarHtml(label(t))}<span class="tx-desc-name" title="${esc(t.description)}">${esc(label(t))}</span></div></td>
                    <td>${categoryTag(t.category_id)}</td>
                    <td class="tx-num">${Math.round(score * 100)}%</td>
                    <td class="ant-table-cell-end">${amountHtml(t)}</td></tr>`).join('')}</tbody></table>`;
            syncMatchAll();
        }

        function syncMatchAll() {
            const all = $('.tx-match-all');
            if (!all) return;
            all.checked = picked.size > 0 && picked.size === candidates.length;
            all.indeterminate = picked.size > 0 && picked.size < candidates.length;
        }

        // ── Review ──
        function describe() {
            const parts = [];
            if (edit.category !== undefined) {
                const name = edit.category === 'none' ? I18N.t('Uncategorized') : catById(Number(edit.category))?.name;
                parts.push(I18N.t('category to {name}', { name }));
            }
            if (edit.account !== undefined) parts.push(I18N.t('account to {name}', { name: accountLabel(edit.account || null) ?? I18N.t('No account') }));
            if (edit.tag !== undefined && changes().some((c) => 'tag_id' in c.patch)) {
                parts.push(edit.tag.kind === 'none' ? I18N.t('the tag cleared')
                    : edit.tag.kind === 'new' ? I18N.t('tag to {name} (new)', { name: edit.tag.name })
                        : I18N.t('tag to {name}', { name: edit.tag.name }));
            }
            if (edit.notes !== undefined && changes().some((c) => 'notes' in c.patch)) parts.push(edit.notes ? I18N.t('a new note') : I18N.t('the note cleared'));
            if (single && changes().some((c) => 'date' in c.patch || 'description' in c.patch || 'amount' in c.patch)) {
                parts.push(I18N.t('the date, description or amount edited'));
            }
            return parts.length ? I18N.t('set {changes}', { changes: parts.join(', ') }) : I18N.t('no field changes');
        }

        function renderReview() {
            const own = changes().length;
            const extra = cascade && target() ? picked.size : 0;
            const total = own + extra;
            const cat = catById(target());
            $('[data-step="review"]').innerHTML = `
                <div class="ant-alert ant-alert-info ant-alert-with-description" role="status">
                    <span class="ant-alert-icon">${Ant.icon('info-circle')}</span>
                    <div class="ant-alert-content">
                        <div class="ant-alert-message">${esc(I18N.tn(total, '{n} transaction will change', '{n} transactions will change', { n: I18N.count(total) }))}</div>
                        <div class="ant-alert-description"><ul class="tx-review-list">
                            ${own ? `<li>${esc(I18N.t('{count} selected: {changes}', { count: I18N.count(own), changes: describe() }))}</li>` : ''}
                            ${extra ? `<li>${esc(I18N.tn(extra, '{n} similar transaction will become {category}', '{n} similar transactions will become {category}', { n: I18N.count(extra), category: cat.name }))}</li>` : ''}
                        </ul></div>
                    </div>
                </div>
                ${target() && (extra || edit.category !== undefined) ? `<div class="ant-typography-secondary tx-review-note">${I18N.t('Their descriptions are remembered, so future imports that match are categorized for you.')}</div>` : ''}`;
            nextBtn.disabled = total === 0;
        }

        async function save() {
            const own = changes();
            const cascading = cascade && target() ? [...picked] : [];
            saving = true;
            const ok = await Ant.whileLoading(nextBtn, async () => {
                // A new tag is created only now, once, for every row taking it.
                if (own.some((c) => c.patch.tag_id === NEW_TAG)) {
                    const { tagId, created } = await TxTags.resolve(edit.tag);
                    if (created) addTag(created);
                    for (const c of own) if (c.patch.tag_id === NEW_TAG) c.patch.tag_id = tagId;
                }
                if (own.length) {
                    const { transactions } = await api('/api/transactions/bulk-update', {
                        method: 'POST', body: { updates: own.map(({ id, patch }) => ({ id, ...patch })) },
                    });
                    transactions.forEach(replaceRow);
                }
                if (cascading.length) {
                    await api('/api/transactions/categorize-similar', {
                        method: 'POST', body: { ids: cascading, category_id: target(), overwrite: true },
                    });
                    const cat = catById(target());
                    const set = new Set(cascading);
                    state.rows = state.rows.map((x) => (set.has(x.id) ? { ...x, category_id: cat.id, tx_type: cat.cat_type } : x));
                }
                return true;
            });
            saving = false;
            if (!ok) {
                Ant.message.error(I18N.t('Your changes could not be saved. No transactions were changed.'));
                return;
            }
            close();
            state.selected.clear();
            sortRows();
            render();
            Ant.message.success(I18N.tn(own.length + cascading.length, 'Saved changes to {n} transaction', 'Saved changes to {n} transactions', { n: I18N.count(own.length + cascading.length) }));
        }

        $('[data-step="edit"]').addEventListener('input', syncEditStep);
        $('[data-step="edit"]').addEventListener('change', syncEditStep);
        cascadeBox.addEventListener('change', syncEditStep);
        dialog.addEventListener('click', (e) => {
            const act = e.target.closest('[data-act]')?.dataset.act;
            if (!act) return;
            if (act === 'cancel') close();
            if (act === 'back') showStep(step - 1);
            if (act === 'next') {
                if (step === 0 && !validSingle()) return;
                if (step === stepNames().length - 1) save();
                else showStep(step + 1);
            }
        });
        showStep(0);
        (single ? control('date') : control('account')).focus();
    }

    // ─── Wiring ──────────────────────────────────────────────────────────────
    function onTableClick(e) {
        const sorter = e.target.closest('[data-sort]');
        if (sorter) {
            const key = sorter.dataset.sort;
            const order = state.sort.key === key ? state.sort.order : null;
            const next = order === null ? 'ascend' : order === 'ascend' ? 'descend' : null;
            state.sort = next ? { key, order: next } : { key: null, order: null };
            render();
            document.querySelector(`[data-sort="${key}"]`)?.focus();
            return;
        }
        if (e.target.closest('[data-manage-tags]')) {
            TxTags.manage({ onChanged: () => reloadLedger({ keepPlace: true }) });
            return;
        }
        if (e.target.closest('[data-manage-categories]')) {
            StatementManagers.openCategories({ onChanged: () => reloadLedger({ keepPlace: true }) });
            return;
        }
        const empty = e.target.closest('[data-empty-action]');
        if (empty) {
            if (empty.dataset.emptyAction === 'tx-import') TxFileImport.run();
            else clearFilters();
            return;
        }
        const tr = e.target.closest('.tx-row');
        if (!tr) return;
        const t = rowById(Number(tr.dataset.id));
        if (!t) return;
        if (e.target.closest('[data-cat-edit]')) editCategory(e.target.closest('td'), t);
        else if (e.target.closest('[data-tag-edit]')) editTag(e.target.closest('td'), t);
        else if (e.target.closest('[data-notes-edit]')) editNotes(e.target.closest('td'), t);
    }

    function onTableChange(e) {
        if (e.target.id === 'tx-select-all') { togglePage(e.target.checked); return; }
        const cb = e.target.closest('.tx-row-cb');
        if (cb) toggleRow(Number(cb.closest('.tx-row').dataset.id), cb.checked);
    }

    function exportFilters() {
        const f = state.filters;
        const out = {};
        if (f.dateFrom) out.date_from = f.dateFrom;
        if (f.dateTo) out.date_to = f.dateTo;
        if (f.name.trim()) out.description = f.name.trim();
        if (f.type.length) out.tx_type = [...f.type];
        if (f.category.length) out.category_id = f.category.map((v) => (v === 'none' ? null : Number(v)));
        if (f.account.length) out.account_key = f.account.map((v) => (v === 'none' ? null : v));
        if (f.tag.length) out.tag_id = f.tag.map((v) => (v === 'none' ? null : Number(v)));
        const min = parseAmount(f.amountMin);
        const max = parseAmount(f.amountMax);
        if (min !== null) out.amount_min = min;
        if (max !== null) out.amount_max = max;
        return Object.keys(out).length ? out : null;
    }

    async function init() {
        ui.pager = Ant.pagination(document.getElementById('tx-pagination'), {
            current: state.page,
            pageSize: state.pageSize,
            pageSizeOptions: PAGE_SIZES,
            showTotal: (total, [a, b]) => I18N.t('Showing {from}–{to} of {total}', { from: I18N.count(a), to: I18N.count(b), total: I18N.count(total) }),
            onChange: (current, size) => {
                state.page = current;
                if (size !== state.pageSize) {
                    state.pageSize = size;
                    try { localStorage.setItem(PAGE_SIZE_KEY, String(size)); } catch { /* per-window only */ }
                }
                render();
                syncUrl();
                // Back to the top of the ledger, if the page change left it above the window.
                const card = document.querySelector('.tx-ledger');
                if (card && card.getBoundingClientRect().top < 0) card.scrollIntoView({ block: 'start' });
            },
        });

        renderHead();
        const tbody = document.getElementById('tx-tbody');
        const cancelSkeleton = UI.skeletonGuard(() => { tbody.innerHTML = skeletonRows(8); });
        await load();
        cancelSkeleton();
        initFilters();
        render();

        const table = document.querySelector('.tx-table');
        table.addEventListener('click', onTableClick);
        table.addEventListener('change', onTableChange);
        document.getElementById('tx-add-btn').addEventListener('click', openAddDialog);
        document.getElementById('tx-import-btn').addEventListener('click', () => TxFileImport.run());
        document.getElementById('tx-export-btn').addEventListener('click', () => TxFileExport.run({
            filters: exportFilters(),
            shown: visibleRows().length,
            selectedIds: [...state.selected],
            total: state.rows.length,
        }));
        document.getElementById('tx-batch-edit').addEventListener('click', () => openEditDialog([...state.selected]));
        document.getElementById('tx-batch-delete').addEventListener('click', deleteSelected);
        document.getElementById('tx-batch-clear').addEventListener('click', () => {
            state.selected.clear();
            render();
        });

        applyUrlFilters();
    }

    document.addEventListener('DOMContentLoaded', init);

    /** Re-fetch and redraw: after an import (back to the first page, nothing
     *  ticked), and after Manage tags or Manage categories changed the
     *  vocabulary, since a rename,
     *  merge or delete reaches rows on every page (`keepPlace`: stay put). */
    async function reloadLedger({ keepPlace = false } = {}) {
        if (!keepPlace) {
            state.selected.clear();
            state.page = 1;
        }
        await load();
        reconcileFilters();
        render();
        syncUrl();
    }

    window.addEventListener('transactions:reload', () => reloadLedger());
}());
