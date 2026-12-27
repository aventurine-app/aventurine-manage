'use strict';

// ─── Metrics (Reports) ───────────────────────────────────────────────────────
// A tab of the Reports page (pages/reports.html): the selected year's money,
// broken down, as TWO CARDS: the five headline totals (income, expenses,
// net, savings, invested), each carrying a sparkline of every tracked year
// under the number; and VITALS, the four ratios those totals imply, each drawn
// as a gauge with its ranges coloured in.
//
// Two cards rather than two sections of one: they answer two separate
// questions, and the card border is the separator this page already uses (the
// Spending tab is two cards). The frames, titles and
// tooltips are static markup in pages/reports.html — this file fills them — so
// the year picker keeps the one listener UI.wirePicker bound to it.
//
// This is the old standalone "Yearly Report Card" page, which had no route into
// it, turned into a report. The shape changed with the move: a wall of one card
// per year became ONE year chosen from a picker, because that is how every other
// report on this page is read (Cash Flow picks a year, Spending and Forecast
// pick a window) and because a breakdown of six ratios needs the room that
// stacking every year at once was spending.
//
// THE RATIO TILES ARE GAUGES, not bars with a target on them. A meter that
// filled from the left graded the year in ONE place — the tip of the fill — so
// a reader had to already know what a good number was before the tile meant
// anything. The gauge inverts that: the whole track is pre-coloured into the
// three ranges the ratio can land in (`bands`, from the backend), the boundary
// between two ranges carries a tick and its percentage underneath, and the
// year's own value rides ABOVE the track in a waypoint pin that takes the
// colour of the range it landed in. The scale is readable before the value is,
// which is the thing the fill could not do.
//
// GRADING IS THREE-LEVEL, and it now comes from the band the value falls in
// rather than from the backend's per-goal `status`. That replaced the ✓/!/✕
// badge and the graded fill colour: with the ranges drawn on the track, a
// second verdict beside the number said the same thing twice. `goals` is still
// on the payload (other readers and the tests pin it) and this file no longer
// reads it — the two YoY pills grade themselves from `changes`.
//
// Colour is not the only carrier: each gauge is one role="img" whose label
// states the value, the range it fell in, and that range's verdict in words.
//
// All computation is server-side (GET /api/report-card, newest year first);
// this script picks a span out of the response and formats it. The picker is
// the Cash Flow tab's, markup and wiring both (widgets/cashflow-sankey.js): a
// joined pair whose left half picks the year and whose right half picks how
// much of it to report on — "Entire year", or one month of it. The payload
// carries both spans (`years` and `months`), so switching either half is a
// re-render rather than a re-fetch.
//
// A month reports the same five figures and the same gauges over that month
// alone, with its YoY pills comparing against the SAME month a year earlier and
// its sparklines plotting that month across every tracked year. Debt-to-Income
// is the one tile that goes N/A: debt is a balance carried, not a flow, so the
// backend sends no debt for a month rather than measuring it against a twelfth
// of the income servicing it.
//
// Drawn in Ant Design like the rest of the page: the figures are Statistics
// with a sparkline and a caret change line, the two sections are inner Cards.
// The sparklines and the gauges are Apache ECharts (widgets/echart-kit.js),
// in the theme's colours.
//
// Globals (loaded before this script): apiFetch (api.js), escapeHtml
// (escape.js), formatCurrency (currency.js), UI (ui.js), Ant (ant.js),
// EChartKit (echart-kit.js).

(function () {
  // The charts a render() has written placeholders for, mounted once the
  // markup is in the page (ECharts draws into an element, not a string).
  const pending = { sparks: [], gauges: [] };

  // How close two of a gauge's boundary labels may sit, as a percent of the
  // track, before they are drawn as one range label instead of two crowded ones.
  // Sized for the NARROWEST the track ever gets — the four-column ratio grid just
  // above its 1100px breakpoint — and for a label to have AIR around it, not
  // merely to avoid overlapping: two percentages touching read as one number.
  const MIN_LABEL_GAP = 12;

  // Mirrors NEAR_TREND in electron/backend/services/reportCard.js: an adverse
  // year-over-year move smaller than this is "slightly off", not "off". The two
  // trend goals are graded on the pills rather than on a tile, so this is the
  // one grading threshold the renderer has to hold a copy of.
  const NEAR_TREND = 0.02;

  // The month half's options, and the caption for having picked none. All
  // twelve are listed whatever the ledger holds, so the list is the same twelve
  // rows in the same order every time it opens; a month with no activity reads
  // as zeroes, which is what the year scope already does with an empty year.
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'];
  const ENTIRE_YEAR = I18N.t('Entire year');
  // MONTHS are the data's keys (English); what a person reads for each.
  const monthLabel = (m) => I18N.monthLong(MONTHS.indexOf(m));

  const state = {
    years: [],    // the /api/report-card year rows, newest first
    months: {},   // month name → that month's rows across the years, newest first
    year: null,   // selected year (number)
    month: null,  // selected month name, or null for the whole year
    asc: [],      // the selected span's rows oldest-first — the sparklines' x axis
    bands: {},    // metric key → the gauge's coloured ranges (from the payload)
  };

  /** The cards for the span the picker names: one month across every tracked
   *  year, or the years themselves. */
  function spanRows() {
    return state.month ? (state.months[state.month] || []) : state.years;
  }

  /** Re-derive the sparklines' x axis after either half of the picker moves.
   *  Made once per span change rather than per figure per render. */
  function setSpan() {
    state.asc = [...spanRows()].sort((a, b) => a.year - b.year);
  }

  // ─── Formatting ────────────────────────────────────────────────────────────

  const fmtMoney = (n) => formatCurrency(n, true);

  /** A 0..1 ratio as a whole-ish percent ("62%"); null → "N/A". */
  function fmtPct(ratio) {
    if (ratio == null || !Number.isFinite(ratio)) return 'N/A';
    return `${Math.round(ratio * 100)}%`;
  }

  /** A 0..1 ratio as a position along the gauge track, in percent. */
  const clampPct = (r) => Math.max(0, Math.min(1, r)) * 100;

  /** InfoCircleOutlined carrying `tip` as a Tooltip. */
  function infoIcon(tip) {
    const t = escapeHtml(tip);
    return `<span class="ant-info-tip" tabindex="0" role="note" aria-label="${t}" data-tip="${t}">${Ant.icon('info-circle-outlined')}</span>`;
  }

  // ─── Sparkline ─────────────────────────────────────────────────────────────

  /**
   * One figure's value across every tracked year, with the selected year's point
   * marked: a bare Apache ECharts line (no axes) under the figure, in the
   * tile's colour (--met-spark, metrics.css). Scaled to the series' min..max,
   * since it shows shape rather than magnitude (the figure beside it gives the
   * magnitude), and skipped below two points, where there is no trend to draw.
   *
   * aria-hidden: the pill underneath already states the change in words and
   * every plotted value is one year-pick away, so this adds emphasis, not
   * information.
   */
  function sparkline(field, values, activeIdx) {
    if (!values || values.length < 2 || activeIdx < 0) return '';
    pending.sparks.push({ field, values, activeIdx });
    return `<div class="met-spark" data-spark="${field}" aria-hidden="true"></div>`;
  }

  function mountSpark(el, { values, activeIdx }) {
    const min = Math.min(...values);
    const max = Math.max(...values);
    // Room above and below so the dot on the highest or lowest year stays
    // inside the box; a flat series is drawn down the middle.
    const pad = max === min ? Math.abs(max) || 1 : (max - min) * 0.12;
    EChartKit.mount(el, (t) => {
      const color = EChartKit.color('--met-spark', el) || t.primary;
      return {
        grid: { left: 0, right: 0, top: 16, bottom: 4 },
        xAxis: { type: 'category', show: false, boundaryGap: false, data: values.map((_, i) => i) },
        yAxis: { type: 'value', show: false, min: min - pad, max: max + pad },
        series: [{
          type: 'line',
          silent: true,
          symbol: 'none',
          color,
          lineStyle: { width: 1.5 },
          areaStyle: { color: EChartKit.alpha(color, 0.14), origin: 'start' },
          data: values.map((v, i) => (i === activeIdx
            ? { value: v, symbol: 'circle', symbolSize: 6, itemStyle: { color } }
            : v)),
        }],
      };
    });
  }

  /** Every tracked year's value for one figure, oldest first, plus the index of
   *  the selected year within it. */
  function seriesFor(field) {
    return {
      values: state.asc.map((row) => (Number.isFinite(row[field]) ? row[field] : 0)),
      idx: state.asc.findIndex((row) => row.year === state.year),
    };
  }

  // ─── Pieces ────────────────────────────────────────────────────────────────

  /**
   * A year-over-year change line under a headline figure: Ant's caret and the
   * percentage, in the success or error colour. `goodWhenUp` colours an
   * increase green (income) or red (expenses).
   *
   * Growth from a non-positive prior year has no finite percentage, so the pill
   * falls back to the ABSOLUTE change rather than a special word: it is still a
   * real, signed movement, so it can carry the same arrow and the same
   * good/bad colour as every other pill. (It used to render a green "new"
   * whatever the figure was, which painted an expense appearing out of nowhere
   * as good news.)
   */
  function changePill(change, goodWhenUp) {
    if (!change) return `<span class="met-change met-change-none">${I18N.t('first year')}</span>`;
    const usePct = change.pct != null && Number.isFinite(change.pct);
    const delta = usePct ? change.pct : change.abs;
    const epsilon = usePct ? 0.0005 : 0.005;
    const up = delta > epsilon;
    const down = delta < -epsilon;
    // A flat year has no direction to point, so it carries no caret.
    const caret = up ? Ant.icon('caret-up') : down ? Ant.icon('caret-down') : '';
    const good = up ? goodWhenUp : down ? !goodWhenUp : null;
    // Adverse, but barely: the same amber a gauge's caution range uses. Only
    // on the percentage form — NEAR_TREND is a share, and the
    // fallback below is money, which has no comparable band.
    const near = good === false && usePct && Math.abs(change.pct) <= NEAR_TREND;
    const tone = good === null ? 'flat' : good ? 'good' : near ? 'near' : 'bad';
    // Unsigned: the caret carries the direction.
    const text = usePct ? fmtPct(Math.abs(change.pct)) : fmtMoney(Math.abs(change.abs));
    // The caret is a picture of the direction; the words say it for a screen
    // reader, since the sign of the figure is dropped beside the caret.
    const word = up ? `${I18N.t('up')} ` : down ? `${I18N.t('down')} ` : '';
    return `<span class="met-change met-change-${tone}">${caret}<span class="ant-visually-hidden">${word}</span>${escapeHtml(text)}<span class="met-change-suffix">${I18N.t('YoY')}</span></span>`;
  }

  /** One headline figure as Ant's Statistic: the title, the value, the change
   *  line, then the sparkline. The tile's class (met-figure-<field>) picks the
   *  sparkline's colour (metrics.css). */
  function figure(label, value, change, goodWhenUp, field) {
    const neg = Number.isFinite(value) && value < 0 ? ' met-figure-negative' : '';
    const s = seriesFor(field);
    return `<div class="met-figure met-figure-${field}${neg}">
    <div class="ant-statistic-title">${escapeHtml(label)}</div>
    <div class="ant-statistic-content met-figure-value">${escapeHtml(fmtMoney(value))}</div>
    ${changePill(change, goodWhenUp)}
    ${sparkline(field, s.values, s.idx)}
  </div>`;
  }

  // tone → the verdict, in words. The gauge is coloured, so the words are what
  // stop the verdict from being carried by colour alone; they go in the one
  // aria-label the gauge exposes, not on screen, because the ticks and the pin's
  // position already say it visually.
  const TONE_WORD = { good: I18N.t('on target'), caution: I18N.t('caution'), bad: I18N.t('off target') };

  /**
   * The range a ratio lands in: the FIRST band whose `to` it does not exceed, so
   * a value sitting exactly on a boundary belongs to the range below it (70%
   * expenses is inside "under 70%"), and a value off either end of the 0–100%
   * track clamps into an end range with no extra rule.
   */
  function bandFor(bands, ratio) {
    if (!bands || !bands.length) return null;
    if (ratio == null || !Number.isFinite(ratio)) return null;
    return bands.find((b) => ratio <= b.to) || bands[bands.length - 1];
  }

  /**
   * The gauge: a 0–100% track pre-coloured into its ranges, a label at each
   * boundary between two of them, and the year's value marked on the track,
   * wearing the range's colour. Drawn with Apache ECharts on a 0–100 axis: the
   * ranges are markArea bands in their full colours, and a markPoint tag above
   * the track carries the number.
   *
   * ONLY the interior boundaries get a number. The track's two ends ARE 0% and
   * 100%, so labelling them would spend two more numbers saying what the
   * track's extent already says, on a tile that has three of them already.
   *
   * The tag is centred on the true value even at the extremes, where it
   * overhangs the track by about half its width, rather than nudged inwards to
   * point at a percentage the year did not have.
   *
   * role="img" with one label, because every part of this is one reading: read
   * out piecemeal it would be a list of coordinates.
   */
  function gauge(key, label, ratio, bands) {
    if (!bands || !bands.length) return '';
    const hit = bandFor(bands, ratio);
    const reading = hit
      ? I18N.t('{value}, {verdict}, in the {from} to {to} range', { value: fmtPct(ratio), verdict: TONE_WORD[hit.tone], from: fmtPct(hit.from), to: fmtPct(hit.to) })
      : I18N.t('no value for this year');
    pending.gauges.push({ key, ratio, bands, hit });
    // A ratio with no value has nowhere on the track to stand, so it says so
    // above the track instead of leaving the tile with a label and an empty gauge.
    return `<div class="met-gauge" role="img" aria-label="${escapeHtml(`${label}: ${reading}`)}">
      ${hit ? '' : `<span class="met-gauge-none">${I18N.t('N/A')}</span>`}
      <div class="met-gauge-chart" data-gauge="${key}"></div>
    </div>`;
  }

  /** The boundary labels: one per interior boundary, except that two closer
   *  than MIN_LABEL_GAP share ONE label spanning them ("15–20%"), centred
   *  between the pair — it names the narrow band they bracket, and is the only
   *  way to keep both numbers when they will not fit side by side.
   *  Returns Map<position on the 0–100 axis, text>. */
  function boundaryLabels(bands) {
    const groups = [];
    for (const at of bands.slice(0, -1).map((b) => b.to)) {
      const last = groups[groups.length - 1];
      if (last && clampPct(at) - clampPct(last[last.length - 1]) < MIN_LABEL_GAP) last.push(at);
      else groups.push([at]);
    }
    return new Map(groups.map((g) => {
      const lo = clampPct(g[0]);
      const hi = clampPct(g[g.length - 1]);
      const text = g.length === 1 ? fmtPct(g[0]) : `${Math.round(g[0] * 100)}–${fmtPct(g[g.length - 1])}`;
      return [(lo + hi) / 2, text];
    }));
  }

  const TONE_TOKEN = { good: 'success', caution: 'warning', bad: 'error' };
  // How far a gauge's canvas reaches past its tile on each side
  // (--met-gauge-bleed in metrics.css).
  const GAUGE_BLEED = 28;

  function mountGauge(el, { ratio, bands, hit }) {
    const marks = boundaryLabels(bands);
    EChartKit.mount(el, (t) => {
      const tone = (name) => t[TONE_TOKEN[name]] || t.textTertiary;
      const at = hit ? clampPct(ratio) : null;
      const series = {
        type: 'bar',
        silent: true,
        // No fill to the value: the tag above the track marks it, and a fill
        // would grade the year in one place rather than against the ranges.
        data: [],
        // The ranges, in their full colours: they are the scale the tag is
        // read against. A year with no value still gets its scale, faded.
        markArea: {
          silent: true,
          itemStyle: { borderColor: t.bgContainer, borderWidth: 2 },
          data: bands.map((b) => [
            { xAxis: clampPct(b.from), itemStyle: { color: hit ? tone(b.tone) : EChartKit.alpha(tone(b.tone), 0.45) } },
            { xAxis: clampPct(b.to) },
          ]),
        },
      };
      if (hit) {
        series.markPoint = {
          silent: true,
          symbol: 'triangle',
          symbolSize: [10, 6],
          symbolRotate: 180,
          symbolOffset: [0, -10],
          itemStyle: { color: tone(hit.tone) },
          label: {
            show: true,
            position: 'top',
            distance: 4,
            formatter: fmtPct(ratio),
            color: t.text,
            fontFamily: t.font,
            fontSize: 20,
            fontWeight: 600,
            padding: [2, 8],
            borderRadius: 6,
            borderWidth: 1,
            borderColor: EChartKit.alpha(tone(hit.tone), 0.6),
            backgroundColor: EChartKit.alpha(tone(hit.tone), 0.12),
          },
          data: [{ coord: [at, 0] }],
        };
      }
      return {
        // Inset by the canvas's bleed into the gutter (metrics.css), so the
        // track lines up with the tile and a tag at either end has room.
        grid: { left: GAUGE_BLEED, right: GAUGE_BLEED, top: 48, bottom: 22, containLabel: false },
        xAxis: {
          type: 'value',
          min: 0,
          max: 100,
          splitLine: { show: false },
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: EChartKit.axisLabel(t, {
            customValues: [...marks.keys()],
            formatter: (v) => marks.get(v) || '',
            margin: 6,
          }),
        },
        yAxis: { type: 'category', show: false, data: [''] },
        series: [series],
      };
    });
  }

  /**
   * One ratio tile: the label, and the gauge that carries the value on its pin.
   *
   * There is NO headline percentage under the label. The pin says the same
   * number in the same size, and having both put one percentage on the tile
   * twice within a few pixels.
   */
  function metric(label, ratio, tip, opts) {
    const o = opts || {};
    const bands = (o.key && state.bands[o.key]) || null;
    const known = ratio != null && Number.isFinite(ratio);
    const na = known ? '' : ' met-metric-na';

    return `<div class="met-metric${na}">
    <div class="met-metric-label">${escapeHtml(label)}${infoIcon(tip)}</div>
    ${gauge(o.key, label, ratio, bands)}
  </div>`;
  }

  // ─── Bodies ────────────────────────────────────────────────────────────────
  // One per card. The card frames, their titles and the info tooltip are
  // static markup in pages/reports.html — only the contents are rendered here,
  // so the year picker keeps the listener UI.wirePicker bound to it once.

  function figuresBody(y) {
    return `<div class="met-figures">
      ${figure(I18N.t('Income'), y.income, y.changes.income, true, 'income')}
      ${figure(I18N.t('Expenses'), y.expenses, y.changes.expenses, false, 'expenses')}
      ${figure(I18N.t('Net'), y.net, y.changes.net, true, 'net')}
      ${figure(I18N.t('Savings'), y.saved, y.changes.saved, true, 'saved')}
      ${figure(I18N.t('Invested'), y.invested, y.changes.invested, true, 'invested')}
    </div>`;
  }

  function vitalsBody(y) {
    return `<div class="met-metrics">
      ${metric(I18N.t('Expense-to-Income'), y.metrics.expenseToIncome,
        I18N.t('Total expenses divided by total income.'),
        { key: 'expenseToIncome' })}
      ${metric(I18N.t('Debt-to-Income'), y.metrics.debtToIncome,
        I18N.t('Total debt from your Balance Sheet (latest month this year) divided by the year’s income.'),
        { key: 'debtToIncome' })}
      ${metric(I18N.t('Savings Rate'), y.metrics.savingsRate,
        I18N.t('The share of income you moved into your own savings or brokerage accounts, across every transfer category.'),
        { key: 'savingsRate' })}
      ${metric(I18N.t('Investing Rate'), y.metrics.investedRate,
        I18N.t('The share of income that went to the Investing category specifically. Money moved to any other transfer category counts towards the savings rate, not this one.'),
        { key: 'investedRate' })}
    </div>`;
  }

  // ─── Render ────────────────────────────────────────────────────────────────

  function render() {
    const host = document.getElementById('metrics-body');
    if (!host) return;
    const vitals = document.getElementById('metrics-vitals-card');
    const y = spanRows().find((row) => row.year === state.year);

    // Nothing to report: the first card carries the empty state and the second
    // stays down, so an untouched database shows one invitation rather than two
    // empty frames.
    if (vitals) vitals.hidden = !y;
    if (!y) {
      host.innerHTML = Ant.empty({
        title: I18N.t('No metrics yet'),
        desc: I18N.t('Add a year of income and expenses and Aventurine Manage works out the ratios behind it, and grades the year against six money goals.'),
        action: { label: I18N.t('Add transactions'), href: '/transactions' },
      });
      return;
    }

    pending.sparks = [];
    pending.gauges = [];
    host.innerHTML = figuresBody(y);
    const vitalsHost = document.getElementById('metrics-vitals');
    if (vitalsHost) vitalsHost.innerHTML = vitalsBody(y);
    for (const spark of pending.sparks) {
      const el = host.querySelector(`[data-spark="${spark.field}"]`);
      if (el) mountSpark(el, spark);
    }
    for (const g of pending.gauges) {
      const el = vitalsHost && vitalsHost.querySelector(`[data-gauge="${g.key}"]`);
      if (el) mountGauge(el, g);
    }
  }

  // ─── Span picker (the Cash Flow tab's, both halves) ────────────────────────

  // The chosen span is printed twice: across the two picker buttons and as the
  // shell's heading, so the report's title and its control never disagree. The
  // heading carries both halves ("March 2025"), since it is the title of
  // everything under it and a month alone would not say which year's.
  function showSpan() {
    const btn = document.getElementById('metrics-year-btn');
    const monthBtn = document.getElementById('metrics-month-btn');
    const heading = document.getElementById('metrics-year-heading');
    const none = state.year == null;
    if (btn) UI.setPickerLabel(btn, none ? I18N.t('No data') : String(state.year));
    if (monthBtn) UI.setPickerLabel(monthBtn, state.month ? monthLabel(state.month) : ENTIRE_YEAR);
    if (heading) {
      heading.textContent = none ? ''
        : state.month ? I18N.t('{month} {year}', { month: monthLabel(state.month), year: state.year }) : String(state.year);
    }
  }

  function buildYearMenu() {
    const btn = document.getElementById('metrics-year-btn');
    const menu = document.getElementById('metrics-year-menu');
    const monthBtn = document.getElementById('metrics-month-btn');
    if (!btn || !menu) return;

    if (!state.years.length) {
      showSpan();
      btn.disabled = true;
      if (monthBtn) monthBtn.disabled = true;
      menu.innerHTML = '';
      return;
    }
    btn.disabled = false;
    if (monthBtn) monthBtn.disabled = false;
    showSpan();
    menu.innerHTML = state.years
      .map((row) => `<button type="button" data-year="${escapeHtml(row.year)}">${escapeHtml(row.year)}</button>`)
      .join('');
  }

  function buildMonthMenu() {
    const menu = document.getElementById('metrics-month-menu');
    if (!menu) return;
    // data-month is empty for the whole-year option, which is what state.month
    // being null means — one attribute covers both cases with no sentinel.
    menu.innerHTML = [`<button type="button" data-month="">${ENTIRE_YEAR}</button>`]
      .concat(MONTHS.map((m) => `<button type="button" data-month="${m}">${monthLabel(m)}</button>`))
      .join('');
    // Pin the half to its widest caption, so picking September does not widen
    // the pair and shove the seam sideways under the year beside it.
    UI.lockPickerWidth(document.getElementById('metrics-month-btn'),
      [ENTIRE_YEAR].concat(MONTHS.map(monthLabel)));
  }

  function wirePickers() {
    UI.wirePicker('metrics-year-btn', 'metrics-year-menu', (b) => {
      const y = parseInt(b.dataset.year, 10);
      if (y === state.year) return;
      state.year = y;
      showSpan();
      render();
    });

    // The month choice SURVIVES a year change, and the year choice survives a
    // month change — "March, and now show me last March" is the comparison the
    // pair is for.
    UI.wirePicker('metrics-month-btn', 'metrics-month-menu', (b) => {
      const m = b.dataset.month || null;
      if (m === state.month) return;
      state.month = m;
      setSpan();
      showSpan();
      render();
    });
  }

  async function load() {
    const res = await apiFetch('/api/report-card');
    if (!res.ok) return;
    const data = await res.json();
    // The endpoint sorts both spans newest-first, which the picker and the
    // default selection both rely on. The sparklines need ascending order, so
    // setSpan makes that copy once per span change rather than per figure per
    // render.
    state.years = data.years || [];
    state.months = data.months || {};
    // The coloured ranges are a constant of the report, not of a span, so they
    // ride once on the response rather than on every card.
    state.bands = data.bands || {};
    if (state.year === null || !state.years.some((row) => row.year === state.year)) {
      state.year = state.years.length ? state.years[0].year : null;
    }
    setSpan();
    buildYearMenu();
    render();
  }

  document.addEventListener('DOMContentLoaded', () => {
    if (!document.getElementById('metrics-body')) return;
    buildMonthMenu();
    wirePickers();
    window.addEventListener('currencychange', render);
    load();
  });
}());
