'use strict';

// Idempotent default seeding. Safe to run on every startup and after a New Database
// reset: each tracker is only seeded when still empty, and categories are
// filled in by key so a partially-populated DB is completed, not duplicated.

const { SYSTEM_CATEGORY_KEYS, insertPos } = require('./services/categories');

// The default names below are English: the stable form tests and the
// translation catalog use. T_ only marks them for the catalog
// (electron/scripts/i18n.js); seedDefaults' `label` puts each one into the
// app's language as it is written to a database. A name, once written, is the
// user's own data and stays as it is — with one exception, the two system
// Uncategorized buckets, which nobody can rename, so they follow the language.
const T_ = (text) => text;

// (key, name, cat_type, position)
//
// The default category set: a standard personal-finance taxonomy shipped with a
// new database. Users can add their own categories (POST /api/categories) and
// rename or delete these — keys are stable slugs, so a rename does not break
// references. The built-in import categorizer (services/merchantCategories.js)
// targets these keys; broad buckets here (a single Food bucket for groceries and
// restaurants, a dedicated Insurance/Travel category) raise the share of rows
// auto-categorization can fill. The two uncat_* buckets are system buckets
// (NULL-category sums) — see services/statement.js NULL_KEYS — and
// must not be removed.
const DEFAULT_CATEGORIES = [
  ['income',         T_('Primary Income'),      'income',    0],
  ['other_income',   T_('Other Income'),        'income',    1],
  ['uncat_income',   T_('Uncategorized'),       'income',    2],
  ['rent',           T_('Rent / Mortgage'),     'expense',   3],
  ['utilities',      T_('Utilities'),           'expense',   4],
  ['food',           T_('Food'),                'expense',   5],
  ['automobile',     T_('Auto & Transport'),    'expense',   6],
  ['health',         T_('Health & Wellness'),   'expense',   7],
  ['entertainment',  T_('Entertainment'),       'expense',   8],
  ['shopping',       T_('Shopping'),            'expense',   9],
  ['travel',         T_('Travel'),              'expense',   10],
  ['insurance',      T_('Insurance'),           'expense',   11],
  ['general',        T_('General'),             'expense',   12],
  ['uncat_expense',  T_('Uncategorized'),       'expense',   13],
  // Transfers: money moved between the user's own accounts (savings, brokerage).
  // Excluded from every income/spend surface. Keys are unchanged so the import
  // categorizer's merchant lexicon (which targets these keys) still maps here.
  //
  // Two buckets, not three: a separate Emergency Fund row split saving by
  // PURPOSE, a distinction the ledger cannot derive and most users do not draw,
  // since the destination account is the same either way. It can be re-added as
  // a custom category. (Renamed 2026-07-25; `savings` and `investing` keep their
  // keys, so the lexicon and the trained classifier are unaffected.)
  ['savings',        T_('Savings'),             'transfer',  14],
  ['investing',      T_('Investing'),           'transfer',  15],
];

// (key, label, col_type, position)
//
// The starter accounts. Unlike the category taxonomy above, these are seeded
// HIDDEN (see balance_columns.hidden): account names are specific to each user,
// so there is no useful default, and five generic columns nobody chose would
// fill the Balance Sheet with unused rows. They exist only as stably-keyed,
// pre-named CHOICES for onboarding and the import account picker ("Which account
// is this from?"), and each appears in the app once adopted. A user can also
// create an account with any name, which is visible immediately; this list is a
// shortcut, not a limit (two checking accounts are allowed).
// Positions keep each col_type's run contiguous, in typeOrder — the invariant
// yearTable.insertPos maintains and the Balance Sheet groups by. Presentation
// order in the onboarding picker is a separate concern (Credit Card is one of
// the most-imported accounts but sorts last here, under debt).
const DEFAULT_BALANCE_COLUMNS = [
  ['checking',    T_('Checking'),    'cash',       0],
  ['savings',     T_('Savings'),     'cash',       1],
  ['investments', T_('Investments'), 'investment', 2],
  ['retirement',  T_('Retirement'),  'retirement', 3],
  ['credit_card', T_('Credit Card'), 'debt',       4],
  ['debt',        T_('Loan'),        'debt',       5],
];

const DEFAULT_APP_SETTINGS = { tx_auto_match: 'on' };

/**
 * @param {object} [options]
 * @param {(english: string) => string} [options.label] the app's wording for a
 *   default name (main.js passes the i18n lookup); English when omitted.
 */
function seedDefaults(db, { label = (text) => text } = {}) {
  const year = new Date().getFullYear();

  if (!db.prepare('SELECT 1 FROM active_years LIMIT 1').get()) {
    db.prepare('INSERT INTO active_years (year) VALUES (?)').run(year);
  }

  // The default taxonomy seeds only into an EMPTY table, like every other
  // tracker in this function. Re-filling by key on every open would re-create
  // defaults the user deleted, and re-insert them at their original seed
  // position, colliding with whatever occupies it now. A delete must persist
  // across relaunch, so a non-empty table is left alone.
  if (!db.prepare('SELECT 1 FROM categories LIMIT 1').get()) {
    const insCat = db.prepare(
      'INSERT INTO categories ("key", name, cat_type, position) VALUES (?, ?, ?, ?)'
    );
    for (const [key, name, catType, pos] of DEFAULT_CATEGORIES) {
      insCat.run(key, label(name), catType, pos);
    }
  }

  // System buckets (the two uncat_* rows) are the one exception: they are
  // required (NULL-category sums — without the row the Uncategorized column
  // disappears from Cash Flow), so a DB written before the API lock existed gets
  // them re-created if deleted, and repaired if renamed or re-typed. Applied
  // here at the storage boundary, on every open, so every read path gets the
  // canonical rows. "Canonical" includes the name in the app's language, so a
  // language change renames them too (conn.refreshDefaults re-runs this).
  // Position is not repaired: reordering is allowed.
  const healCat = db.prepare(
    'UPDATE categories SET name = ?, cat_type = ? WHERE "key" = ? AND (name != ? OR cat_type != ?)'
  );
  for (const [key, english, catType] of DEFAULT_CATEGORIES) {
    if (!SYSTEM_CATEGORY_KEYS.has(key)) continue;
    const name = label(english);
    if (db.prepare('SELECT 1 FROM categories WHERE "key" = ?').get(key)) {
      healCat.run(name, catType, key, name, catType);
    } else {
      const pos = insertPos(db, catType);
      db.prepare('UPDATE categories SET position = position + 1 WHERE position >= ?').run(pos);
      db.prepare(
        'INSERT INTO categories ("key", name, cat_type, position) VALUES (?, ?, ?, ?)'
      ).run(key, name, catType, pos);
    }
  }

  if (!db.prepare('SELECT 1 FROM balance_active_years LIMIT 1').get()) {
    db.prepare('INSERT INTO balance_active_years (year) VALUES (?)').run(year);
  }
  // Seeded hidden (hidden = 1) — the starter accounts are offered as choices in
  // onboarding and the import picker, and each becomes a real, visible account
  // only when the user adopts it. A fresh Balance Sheet therefore starts with no
  // columns at all rather than five the user never chose.
  if (!db.prepare('SELECT 1 FROM balance_columns LIMIT 1').get()) {
    const insCol = db.prepare(
      'INSERT INTO balance_columns ("key", label, col_type, position, hidden) VALUES (?, ?, ?, ?, 1)'
    );
    for (const [key, english, colType, pos] of DEFAULT_BALANCE_COLUMNS) {
      insCol.run(key, label(english), colType, pos);
    }
  }

  if (!db.prepare('SELECT 1 FROM portfolio_accounts LIMIT 1').get()) {
    db.prepare('INSERT INTO portfolio_accounts (name) VALUES (?)').run(label(T_('My Portfolio')));
  }

  const hasSetting = db.prepare('SELECT 1 FROM app_settings WHERE "key" = ?');
  const insSetting = db.prepare('INSERT INTO app_settings ("key", value) VALUES (?, ?)');
  for (const [k, v] of Object.entries(DEFAULT_APP_SETTINGS)) {
    if (!hasSetting.get(k)) insSetting.run(k, v);
  }
}

module.exports = {
  seedDefaults,
  DEFAULT_CATEGORIES,
  DEFAULT_BALANCE_COLUMNS,
  DEFAULT_APP_SETTINGS,
};
