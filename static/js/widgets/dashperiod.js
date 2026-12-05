'use strict';

// ─── dashperiod.js ────────────────────────────────────────────────────────────
// Every Dashboard card carries its own period, and this file is the one place a
// period's meaning is decided: the months (or days) a card covers, and the words
// its header shows for them. Pure, like dashgrid.js: no DOM, and `now` is a
// parameter, so electron/backend/__tests__/dashPeriod.test.js can pin a date.
//
// A SPEC is what a card stores: { preset, month }
//   preset   'month'                         one calendar month
//            'm3' 'm6' 'ytd' 'y1' 'y3' 'y5'   months ending with the current one
//            'd14' 'd30' 'd60'                days ahead from today (Upcoming Bills)
//            'f1' 'f3' 'f6'                   months ahead (Balance Forecast)
//   month    'YYYY-MM' fixes a 'month' preset on that month. null follows the
//            current month, so it moves on by itself when the month turns.
//
// THE RANGES END WITH THE CURRENT, PARTIAL MONTH, the rule the Dashboard's Year
// to Year range always followed: "1Y" is the twelve months ending with this one,
// and YTD is January through this month. A month in the future is never a
// period, so a pin past the current month falls back to it.
//
// SLOTS are { year, monthIdx } (monthIdx 0-11), the shape widgets/chart.js plots
// across, so a resolved period hands its months straight to a chart.
//
// Dual-environment: window.DashPeriod in the browser, module.exports under Node.
// The words are in the app's language in the browser (core/i18n.js) and
// English under Node, where the tests pin them.

(function () {
    const LOCAL = typeof I18N !== 'undefined' ? I18N : null;
    /** Marks words for the catalog (electron/scripts/i18n.js) and translates
     *  them when the app's I18N is there; {name} placeholders from `vars`. */
    const T_ = (text, vars) => {
        const words = LOCAL ? LOCAL.t(text) : text;
        return vars ? words.replace(/\{(\w+)\}/g, (m, k) => (Object.hasOwn(vars, k) ? String(vars[k]) : m)) : words;
    };
    // MONTH_KEYS are the English names the API uses as keys in its month data
    // (entries[year]['March']); they never change with the app's language.
    // MONTH_NAMES and MONTH_SHORT are for display, in the app's language.
    const MONTH_KEYS = Object.freeze(['January', 'February', 'March', 'April', 'May', 'June',
        'July', 'August', 'September', 'October', 'November', 'December']);
    const MONTH_NAMES = LOCAL ? MONTH_KEYS.map((_, i) => LOCAL.monthLong(i)) : MONTH_KEYS;
    const MONTH_SHORT = LOCAL ? MONTH_KEYS.map((_, i) => LOCAL.monthShort(i)) : MONTH_KEYS.map((m) => m.slice(0, 3));

    const PRESETS = {
        month: { kind: 'month', name: T_('Month') },
        m3:  { kind: 'range', months: 3,  name: T_('Past 3 months'), short: T_('3M') },
        m6:  { kind: 'range', months: 6,  name: T_('Past 6 months'), short: T_('6M') },
        ytd: { kind: 'range', name: T_('Year to date'), short: T_('YTD') },
        y1:  { kind: 'range', months: 12, name: T_('Past year'), short: T_('1Y') },
        y3:  { kind: 'range', months: 36, name: T_('Past 3 years'), short: T_('3Y') },
        y5:  { kind: 'range', months: 60, name: T_('Past 5 years'), short: T_('5Y') },
        d14: { kind: 'ahead', days: 14, name: T_('Next 14 days'), short: T_('14 days') },
        d30: { kind: 'ahead', days: 30, name: T_('Next 30 days'), short: T_('30 days') },
        d60: { kind: 'ahead', days: 60, name: T_('Next 60 days'), short: T_('60 days') },
        f1:  { kind: 'ahead', months: 1, name: T_('Next month'), short: T_('1 month') },
        f3:  { kind: 'ahead', months: 3, name: T_('Next 3 months'), short: T_('3 months') },
        f6:  { kind: 'ahead', months: 6, name: T_('Next 6 months'), short: T_('6 months') },
    };

    const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
    const toIndex = (s) => s.year * 12 + s.monthIdx;
    const fromIndex = (t) => ({ year: Math.floor(t / 12), monthIdx: ((t % 12) + 12) % 12 });
    const currentSlot = (now) => ({ year: now.getFullYear(), monthIdx: now.getMonth() });

    /** 'YYYY-MM' → slot, or null when it is not one. */
    function parseMonth(text) {
        const m = MONTH_RE.exec(String(text || ''));
        return m ? { year: Number(m[1]), monthIdx: Number(m[2]) - 1 } : null;
    }
    const formatMonth = (s) => `${s.year}-${String(s.monthIdx + 1).padStart(2, '0')}`;

    /** Every month from `a` to `b`, both included. */
    function monthsBetween(a, b) {
        const out = [];
        for (let t = toIndex(a); t <= toIndex(b); t++) out.push(fromIndex(t));
        return out;
    }

    const yy = (year) => `’${String(year).slice(2)}`;

    /** "October 2026" / "January – October 2026" / "November 2025 – October 2026". */
    function longLabel(slots) {
        const a = slots[0], b = slots[slots.length - 1];
        if (slots.length === 1) return T_('{month} {year}', { month: MONTH_NAMES[a.monthIdx], year: a.year });
        return a.year === b.year
            ? T_('{from} – {to} {year}', { from: MONTH_NAMES[a.monthIdx], to: MONTH_NAMES[b.monthIdx], year: b.year })
            : T_('{from} {fromYear} – {to} {toYear}', { from: MONTH_NAMES[a.monthIdx], fromYear: a.year, to: MONTH_NAMES[b.monthIdx], toYear: b.year });
    }

    /** The header's form: "Oct 2026" / "Jan – Oct 2026" / "Nov ’25 – Oct ’26". */
    function shortLabel(slots) {
        const a = slots[0], b = slots[slots.length - 1];
        if (slots.length === 1) return T_('{month} {year}', { month: MONTH_SHORT[a.monthIdx], year: a.year });
        return a.year === b.year
            ? T_('{from} – {to} {year}', { from: MONTH_SHORT[a.monthIdx], to: MONTH_SHORT[b.monthIdx], year: b.year })
            : T_('{from} {fromYear} – {to} {toYear}', { from: MONTH_SHORT[a.monthIdx], fromYear: yy(a.year), to: MONTH_SHORT[b.monthIdx], toYear: yy(b.year) });
    }

    // "Oct 4", in the language's order when core/format.js is loaded.
    const dayLabel = (d) => (typeof formatDayMonth === 'function'
        ? formatDayMonth(d.getFullYear(), d.getMonth() + 1, d.getDate(), false)
        : `${MONTH_SHORT[d.getMonth()]} ${d.getDate()}`);
    const startOfDay = (now) => new Date(now.getFullYear(), now.getMonth(), now.getDate());

    /**
     * Resolve a spec against `now`. Month and range periods answer with their
     * `slots` (first to last), a long `label` for prose and screen readers and a
     * `short` one for the card header. Look-ahead periods answer with the dates
     * they span (`start` today, `end` inclusive) and, for the forecast presets,
     * `months` ahead. An unknown preset reads as the current month.
     */
    function resolve(spec, now = new Date()) {
        const preset = spec && Object.hasOwn(PRESETS, spec.preset) ? spec.preset : 'month';
        const def = PRESETS[preset];

        if (def.kind === 'ahead') {
            const start = startOfDay(now);
            const end = def.days
                ? new Date(start.getFullYear(), start.getMonth(), start.getDate() + def.days - 1)
                : new Date(start.getFullYear(), start.getMonth() + def.months, start.getDate() - 1);
            return {
                kind: 'ahead', preset, days: def.days || null, months: def.months || null,
                start, end,
                label: T_('{period}, {from} – {to}', { period: def.name, from: dayLabel(start), to: dayLabel(end) }),
                short: def.name,
            };
        }

        const current = currentSlot(now);
        let slots;
        if (def.kind === 'month') {
            const pinned = parseMonth(spec && spec.month);
            slots = [pinned && toIndex(pinned) <= toIndex(current) ? pinned : current];
        } else if (preset === 'ytd') {
            slots = monthsBetween({ year: current.year, monthIdx: 0 }, current);
        } else {
            slots = monthsBetween(fromIndex(toIndex(current) - (def.months - 1)), current);
        }
        return {
            kind: def.kind,
            preset,
            slots,
            first: slots[0],
            last: slots[slots.length - 1],
            // The single month that is the one in progress: a card names it
            // "this month" in its empty state rather than as a past month.
            isCurrentMonth: def.kind === 'month' && toIndex(slots[0]) === toIndex(current),
            label: longLabel(slots),
            short: shortLabel(slots),
        };
    }

    /**
     * A spec a card may hold: `allowed` is the card's list of presets and
     * `fallback` the spec it starts with. Anything else in a stored spec (an
     * unknown preset, a pin on a range, a field an older build stored) is
     * dropped rather than trusted, so a hand-edited or older layout still loads.
     */
    function clean(spec, allowed, fallback) {
        const s = spec && typeof spec === 'object' ? spec : {};
        const base = allowed.includes(s.preset) ? s : fallback;
        return {
            preset: base.preset,
            month: base.preset === 'month' && parseMonth(base.month) ? base.month : null,
        };
    }

    const DashPeriod = {
        PRESETS, MONTH_KEYS, MONTH_NAMES, MONTH_SHORT,
        resolve, clean, formatMonth, monthsBetween, longLabel,
    };

    if (typeof module !== 'undefined' && module.exports) module.exports = DashPeriod;
    else window.DashPeriod = DashPeriod;
}());
