'use strict';

// ─── i18n.js ────────────────────────────────────────────────────────────────
// The words the renderer writes, in the user's language. Loaded first of the
// shared scripts (pages/partials/scripts.html), straight after
// app://aventurine/i18n/strings.js, which the main process serves for the
// current language (electron/i18n.js) and which sets window.I18N_STRINGS to
// { English: translation }. In English it is empty and every string comes
// back as written. The page itself arrives already translated: the main
// process translates its HTML as it serves it.
//
//   I18N.t('Delete account')
//   I18N.t('Imported {count} rows', { count })
//   I18N.tn(n, '{n} transaction', '{n} transactions', { n })
//   I18N.tc('weekday', 'On')      the same English with another meaning
//                                 elsewhere: keyed 'weekday|On'
//
// tn picks the English form by the language's plural rules, then translates
// it; each of the app's languages has a "one" and an "other" form (French and
// Portuguese also count 0 as "one"). Only literal strings may be passed, so
// electron/scripts/i18n.js can find them, and a string is never assembled
// from pieces: word order differs between languages, so a sentence with a
// value in it is one string with a {placeholder}.
//
// Placeholder values are inserted as given. In HTML, escape a user's text
// (escapeHtml) before passing it, exactly as without I18N.
//
// Dates and numbers: I18N.locale is the page's language as a BCP 47 tag, for
// Intl. The user's own Format preferences (number and date format, currency)
// still decide how amounts and dates are written; the language decides only
// the words in them, such as month names (I18N.monthShort).
//
// Dependencies: none (window.I18N_STRINGS is optional).

window.I18N = (function () {
    const locale = document.documentElement.lang || 'en';
    const strings = window.I18N_STRINGS || {};
    const plurals = new Intl.PluralRules(locale);

    /** Lookup form, as the main process keys its catalog (i18nPolicy.normalize). */
    const keyOf = (text) => text.replace(/\s+/g, ' ').trim();

    function fill(text, vars) {
        if (!vars) return text;
        return text.replace(/\{(\w+)\}/g, (m, key) => (Object.hasOwn(vars, key) ? String(vars[key]) : m));
    }

    function t(text, vars) {
        const key = keyOf(text);
        return fill(Object.hasOwn(strings, key) ? strings[key] : text, vars);
    }

    function tn(count, one, other, vars) {
        return t(plurals.select(count) === 'one' ? one : other, vars);
    }

    /** `text` where the same English means something else elsewhere ("On"
     *  the switch, "On" a weekday): looked up as 'context|text', shown as
     *  `text` until translated. */
    function tc(context, text, vars) {
        const key = `${context}|${keyOf(text)}`;
        return fill(Object.hasOwn(strings, key) ? strings[key] : text, vars);
    }

    // Month and weekday names in the language, built once: index 0 is January
    // and Sunday. Dates on the 15th at noon UTC, formatted in UTC, so no time
    // zone can move a name to the neighbouring month or day.
    function names(options, count, dateOf) {
        const fmt = new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' });
        return Array.from({ length: count }, (_, i) => fmt.format(dateOf(i)));
    }
    const MONTHS_SHORT = names({ month: 'short' }, 12, (i) => Date.UTC(2026, i, 15, 12));
    const MONTHS_LONG = names({ month: 'long' }, 12, (i) => Date.UTC(2026, i, 15, 12));
    // 2026-02-15 was a Sunday.
    const WEEKDAYS_SHORT = names({ weekday: 'short' }, 7, (i) => Date.UTC(2026, 1, 15 + i, 12));
    const WEEKDAYS_LONG = names({ weekday: 'long' }, 7, (i) => Date.UTC(2026, 1, 15 + i, 12));
    const WEEKDAYS_NARROW = names({ weekday: 'narrow' }, 7, (i) => Date.UTC(2026, 1, 15 + i, 12));

    const integerFmt = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });

    return {
        locale,
        t,
        tn,
        tc,
        /** "Jan" … "Dec" in the language (0-based month). */
        monthShort: (i) => MONTHS_SHORT[i],
        /** "January" … "December" in the language. */
        monthLong:  (i) => MONTHS_LONG[i],
        /** "Sun" … "Sat" in the language (0 = Sunday, as Date#getDay). */
        weekdayShort: (i) => WEEKDAYS_SHORT[i],
        /** "Sunday" … "Saturday" in the language. */
        weekdayLong:  (i) => WEEKDAYS_LONG[i],
        /** "S" "M" … in the language, for a calendar's column heads. */
        weekdayNarrow: (i) => WEEKDAYS_NARROW[i],
        /** A count ("1,204 rows"), grouped the language's way. Not for money:
         *  amounts follow the Number Format preference (currency.js). */
        count: (n) => integerFmt.format(n),
    };
}());
