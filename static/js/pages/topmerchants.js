'use strict';

// ─── Top Merchants (Reports → Spending) ──────────────────────────────────────
// The twenty merchants the user spent the most with over the selected window.
// Sibling of trends.js in the same panel: that one plots categories over time,
// this one totals merchants.
//
// Data comes from GET /api/top-merchants (already ranked, already capped at 20).
// The merchant-grouping rule lives in the backend, since it is shared with the
// Recurring page's detection.
//
// WHY HORIZONTAL BARS AND NOT THE SHARED FinanceChart: twenty merchant names
// will not fit under twenty columns, and this is one measure over twenty
// merchants, not a series over time — the readable form is a ranked list of
// bars from a common left baseline, where the eye compares lengths down one
// edge. It's rows of HTML rather than SVG for the same reason the ledger is:
// each row carries the merchant avatar (brand icon or initials, avatar.js) and
// is a link into the ledger, both of which come free in the DOM.
//
// THE BAR IS A SHARE OF THE PERIOD'S SPENDING, not a share of rank 1. Scaled
// against the top merchant, the first bar always ran the full width whatever it
// was worth — a chart whose longest mark is a constant states nothing about the
// amount, only about the order, which the rank column already gives. The
// denominator is the payload's `total`: every expense in the window, including
// the rows no bar was built from (the unidentifiable ones and everything past
// rank 20), so a bar's length is its share of what was actually spent rather
// than its share of the chart.
//
// COLOUR IS THE CATEGORY, never the rank. A categorical ramp must encode
// identity, and a bar's identity is the category its merchant spent the most in
// over the window (`category` on the payload). The hues are the Spending Trends
// rail's own, arriving over `aventurine:category-colors`, so a band up in that
// chart and the bars beneath it are the same colour for the same category. They
// are applied to the rows already on screen as a custom property rather than by
// re-rendering, the same in-place refresh the merchant-icon setting uses, so a
// map that lands after the first paint does not restart the bars' animation.
// Without the map the bars keep the palette's first stop, which is what the
// card drew when every bar wore one hue.
//
// THE BAR IS ANT'S PROGRESS LINE, its figure at the end. The total sits beside
// the bar it measures, in its own right-aligned column, the way Progress prints
// its percentage: the ranking is still read down one edge of lengths, and every
// total is on screen without hovering a row for it.
//
// ONE LIST, RANK 1 TO 20, UNDER A HEADER ROW. Every row is drawn the same way,
// so the ranking is read down one column of lengths with nothing promoted out
// of it. The header names the three cells; it sits outside the <ol> so the list
// stays a list of merchants, and it shares the row grid so the labels sit over
// the cells they name.
//
// THE ROW IS THE BAR AND NOTHING ELSE. Two cells that answered "is this
// rising" — a 50px sparkline of the merchant's own months and a percentage
// pill against the window before this one — have both been removed. The card
// ranks who was spent the most with over a stated window; the direction each
// merchant is moving is a second question with its own chart above it, and
// twenty small marks answering it in the margin were the bulk of both the DOM
// and the payload.
//
// THE CATEGORY CHIP mirrors the Trends rail's focus, over the
// `aventurine:category-focus` event. Clearing it here clears it there.
//
// THE RAIL'S SWATCHES ALSO GOVERN THIS LIST, over `aventurine:category-hidden`:
// a category switched off up there is dropped from the ranking down here, so
// one legend covers both cards of the tab. It is a filter on the LIST and not
// on the arithmetic — every bar keeps the length it had, because a merchant's
// share is of what was spent and not of what is still listed, and switching a
// swatch is a question about who is shown rather than about what anything cost.
// The keys go back to the endpoint rather than being applied to the response,
// because the ranking is capped at twenty in the backend: filtered here, a
// hidden category would leave gaps in the twenty instead of the merchants below
// them moving up.
//
// Globals: apiFetch (api.js), escapeHtml (escape.js), formatCurrency
// (currency.js), merchantAvatarHtml (avatar.js), UI (ui.js), Ant (ant.js).

(function () {
  // The windows the picker offers, matching the Spending Trends card beside it
  // so the two cards of this tab cover the same spans. The endpoint also takes
  // `window=all`, which nothing here asks for.
  // The range button's caption, worded as its menu item is so the menu can mark it.
  const windowLabel = (w) => (w % 12 === 0
    ? I18N.tn(w / 12, '{n} Year', '{n} Years', { n: w / 12 })
    : I18N.tn(w, '{n} Month', '{n} Months', { n: w }));
  const ALLOWED_WINDOWS = ['3', '6', '12', '24', '60'];
  const FOCUS_EVENT = 'aventurine:category-focus';
  const COLORS_EVENT = 'aventurine:category-colors';
  const HIDDEN_EVENT = 'aventurine:category-hidden';

  const state = {
    window: '12',
    category: null,     // { key, name } when the Trends rail has focused one
    data: null,         // { window, from, category, total, limit, merchants:[…] }
    colors: null,       // Map<categoryKey, hex> published by the Trends rail
    hidden: [],         // categoryKeys the Trends rail's swatches have switched off
  };

  // ─── Data ──────────────────────────────────────────────────────────────────

  /** One request per burst of events. The rail fires its hidden-set and focus
   *  events back to back on a single click, and each is a different ranking, so
   *  without this the card would fetch the intermediate one and paint it. */
  let pending = false;
  function scheduleLoad() {
    if (pending) return;
    pending = true;
    Promise.resolve().then(() => { pending = false; load(); });
  }

  async function load() {
    let url = `/api/top-merchants?window=${encodeURIComponent(state.window)}`;
    if (state.category) url += `&category=${encodeURIComponent(state.category.key)}`;
    if (state.hidden.length) url += `&exclude=${encodeURIComponent(state.hidden.join(','))}`;
    const res = await apiFetch(url);
    if (!res.ok) return;
    state.data = await res.json();
    render();
  }

  // The bars are the whole report: no description above them, the same as the
  // Forecast card, which keeps its method in the title's tooltip. The window
  // picker in the header states the span they cover.
  function render() {
    const btn = document.getElementById('merchants-range-btn');
    if (btn) UI.setPickerLabel(btn, windowLabel(Number(state.window)));
    renderFilter();
    renderChart();
  }

  // ─── Category tag ──────────────────────────────────────────────────────────
  // Ant's closable Tag in the processing blue: it names the filter in effect.

  function renderFilter() {
    const el = document.getElementById('merchants-filter');
    if (!el) return;
    if (!state.category) { el.innerHTML = ''; return; }
    const name = escapeHtml(state.category.name);
    el.innerHTML = `<span class="ant-tag ant-tag-processing tm-chip">${name}<button type="button"
      class="ant-tag-close-icon" aria-label="${I18N.t('Clear the {name} filter', { name })}">${Ant.icon('close')}</button></span>`;
    el.querySelector('.ant-tag-close-icon').addEventListener('click', () => {
      // Dispatched rather than applied directly: the rail owns the focus, and
      // its own listener is what puts this card back to the full ranking.
      window.dispatchEvent(new CustomEvent(FOCUS_EVENT, { detail: null }));
    });
  }

  // ─── Bar colour ────────────────────────────────────────────────────────────

  /** Paint the rows on screen from the current map. In place, on the rows that
   *  are already there: the map can arrive before or after the first response,
   *  and a re-render would restart twenty bar animations for a colour change. */
  function applyColors() {
    const el = document.getElementById('merchants-chart');
    if (!el) return;
    el.querySelectorAll('.tm-row[data-cat]').forEach((row) => {
      const color = state.colors && state.colors.get(row.dataset.cat);
      if (color) row.style.setProperty('--tm-bar', color);
      else row.style.removeProperty('--tm-bar');
    });
  }

  // ─── Chart ─────────────────────────────────────────────────────────────────

  /** The merchant's own name, as a link into the ledger where one is possible.
   *  Same rule as the Recurring calendar's merchant link: a bar is a group of
   *  transactions, so clicking it opens that group in the ledger's Name filter.
   *  A merchant with no usable search term stays plain text rather than linking
   *  to a table that would come back empty. */
  function merchantLink(m, inner, cls) {
    const label = escapeHtml(m.name);
    return m.search
      ? `<a class="${cls} ${cls}-link" href="/transactions?name=${encodeURIComponent(m.search)}"
           title="${I18N.t('See {name} transactions in the ledger', { name: label })}">${inner}</a>`
      : `<span class="${cls}" title="${label}">${inner}</span>`;
  }

  function barRow(m, rank, spent) {
    // The full track is everything spent in the window, so a bar's length is the
    // merchant's share of it. The floor keeps a small merchant visible as a mark
    // rather than as nothing; below it the ranking would end in a row of empty
    // tracks that all read the same.
    const share = spent > 0 ? m.total / spent : 0;
    const pct = spent > 0 ? Math.max(share * 100, 1.5) : 0;
    // Each bar animates shortly after the one above it, so the list fills
    // top-down in rank order, as the other charts fill left-to-right in time
    // order.
    const delay = Math.min((rank - 1) * 25, 500);
    const label = escapeHtml(m.name);
    const inner = `${merchantAvatarHtml(m.name)}<span class="tm-name">${label}</span>`;
    const times = `${m.count} transaction${m.count === 1 ? '' : 's'}`;
    // The share is the one thing the bar now states that nothing else on the
    // row does — the track has no printed scale, so the reading goes in the
    // tooltip beside the transaction count.
    const shareText = spent > 0 ? I18N.t(', {share}% of spending', { share: (share * 100).toFixed(1) }) : '';
    // Cents are always drawn, even on a whole-dollar total, so every amount
    // lines up on its decimal point down the column.
    const amount = escapeHtml(formatCurrency(m.total));
    // data-cat carries the category the bar is coloured from; applyColors reads
    // it off the row rather than the row being re-rendered for a colour.
    const cat = m.category ? ` data-cat="${escapeHtml(m.category)}"` : '';
    return `<li class="tm-row"${cat}>
      <span class="tm-rank">${rank}</span>
      ${merchantLink(m, inner, 'tm-merchant')}
      <span class="ant-progress tm-bar" title="${label}: ${times}${shareText}">
        <span class="ant-progress-outer"><span class="ant-progress-inner">
          <span class="ant-progress-bg tm-fill" style="width:${pct.toFixed(2)}%;animation-delay:${delay}ms"></span>
        </span></span>
        <span class="ant-progress-text tm-amount">${amount}</span>
      </span>
    </li>`;
  }

  // The column labels, as Ant's table header. Aligned by the row grid itself,
  // so each label sits over the cell it names at every breakpoint.
  const HEAD_ROW = `<div class="tm-row tm-head">
      <span>#</span>
      <span>${I18N.t('Merchant')}</span>
      <span>${I18N.t('Share of spending')}</span>
      <span class="tm-h-total">${I18N.t('Total')}</span>
    </div>`;

  function renderChart() {
    const el = document.getElementById('merchants-chart');
    if (!el || !state.data) return;
    const list = state.data.merchants;

    if (!list.length) {
      // Compact in both readings, and no CTA: on an empty ledger the Spending
      // Trends card directly above is already showing the full empty state
      // with the "Add transactions" button, and two of those stacked is a wall.
      // Three readings, and the hidden one is its own: the ledger has spending
      // in this time frame, it is all in categories the rail switched off, so
      // pointing at a longer time frame would be wrong advice.
      const hiding = state.hidden.length > 0 && !state.category;
      el.innerHTML = Ant.empty({
        compact: true,
        title: state.category
          ? I18N.t('Nothing in {name}', { name: state.category.name })
          : (hiding ? I18N.t('Nothing left to rank') : I18N.t('No spending to rank yet')),
        desc: state.category
          ? I18N.t('No merchants in this category over this time frame.')
          : (hiding
            ? I18N.t('Every merchant in this time frame is in a category switched off above.')
            : I18N.t('Nothing in this time frame. Try a longer one.')),
      });
      return;
    }

    // Every expense in the window, named or not, ranked or not — see barRow.
    // Falls back to the ranking's own sum on an older response that carried no
    // total, which is the widest denominator available there.
    const spent = state.data.total > 0
      ? state.data.total
      : list.reduce((sum, m) => sum + m.total, 0);
    const rows = list.map((m, i) => barRow(m, i + 1, spent)).join('');
    // One wrapper holds the header and the list, so the bleed to the card's
    // edges is set once and the two grids stay in the same box.
    el.innerHTML = `<div class="tm-table">${HEAD_ROW}<ol class="tm-rows">${rows}</ol></div>`;
    applyColors();
  }

  // ─── Controls ──────────────────────────────────────────────────────────────

  function wireRangePicker() {
    // The window is a STRING here ('3' … '60'), since it goes straight into the
    // query and the endpoint's own 'all' has no number to parse.
    UI.wirePicker('merchants-range-btn', 'merchants-range-menu', (b) => {
      const w = b.dataset.window;
      if (!ALLOWED_WINDOWS.includes(w)) return;
      state.window = w;
      load();
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    if (!document.getElementById('merchants-chart')) return;
    wireRangePicker();
    // Amounts are re-rendered from state, so a currency/format change lands
    // without another round trip.
    window.addEventListener('currencychange', render);
    // The Trends rail beside this card owns the focus. A change of category is
    // a different ranking, so it costs a request; the chip is drawn from the
    // event rather than from the response so it appears with the click.
    // The Trends rail assigns the category colours; the bars follow them. The
    // map can land either side of this card's own response, so it is stored on
    // arrival and applied to whatever rows are on screen.
    window.addEventListener(COLORS_EVENT, (e) => {
      state.colors = (e.detail && e.detail.colors) || null;
      applyColors();
    });
    // The rail's swatches decide which categories count here. A different set
    // is a different ranking and a different total, so it costs a request; an
    // unchanged set is dropped, since the rail republishes on every load.
    window.addEventListener(HIDDEN_EVENT, (e) => {
      const next = ((e.detail && e.detail.hidden) || []).slice().sort();
      if (next.join(',') === state.hidden.join(',')) return;
      state.hidden = next;
      scheduleLoad();
    });
    window.addEventListener(FOCUS_EVENT, (e) => {
      const next = e.detail ? { key: e.detail.key, name: e.detail.name } : null;
      const same = (state.category && state.category.key) === (next && next.key);
      if (same) return;
      state.category = next;
      renderFilter();
      scheduleLoad();
    });
    load();
  });
}());
