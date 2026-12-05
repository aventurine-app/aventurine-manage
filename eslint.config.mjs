// ─── ESLint flat config ──────────────────────────────────────────────────────
// Dev-only static analysis; nothing here affects what ships (the app remains
// build-step-free — see PRODUCT.md). Run via `npm run lint` from electron/
// (ESLint itself lives in electron/node_modules; this file sits at the repo
// root so both the frontend and the backend are covered by one config).
//
// Two very different JS worlds live in this repo:
//
//   static/js/**        Classic browser <script>s, no modules. Files share
//                       one global scope; cross-file names must be declared
//                       in `globals` below or no-undef flags them. That is
//                       deliberate — the globals list documents the app's
//                       real cross-file API surface, and anything NOT listed
//                       stays an error, which catches typos and undeclared
//                       cross-file coupling alike.
//
//   electron/**         CommonJS under Node (main process, backend, scripts,
//                       node:test suites).
//
// electron/dist/** holds packaged copies of static/js — never lint those.

// The repo's only node_modules lives in electron/ (there is deliberately no
// root package.json), so resolve ESLint's helper packages from there rather
// than via bare ESM imports, which would only search upward from this file.
import { createRequire } from 'node:module';
const require = createRequire(new URL('./electron/', import.meta.url));
const js = require('@eslint/js');
const globals = require('globals');

// Cross-file globals the classic scripts share. Each entry is defined in
// exactly one IIFE-wrapped file, which attaches it via an explicit
// `window.X = X` at its bottom, and is read-only everywhere (shadowing
// inside the defining file's IIFE is fine). Grouped by defining file:
const appGlobals = {
  // core/i18n.js (I18N.t / I18N.tn / I18N.locale; reads window.I18N_STRINGS)
  I18N: 'readonly',
  // core/escape.js
  escapeHtml: 'readonly',
  // core/avatar.js (core/merchant-icons.js is generated and only sets
  // window.MERCHANT_ICONS{,_BLEED}, which avatar.js reads off `window`)
  merchantAvatarHtml: 'readonly',
  merchantIconSlug: 'readonly',
  // core/api.js
  apiFetch: 'readonly',
  dbStatus: 'readonly',
  // core/store.js
  Store: 'readonly',
  // core/viewstate.js
  ViewState: 'readonly',
  // core/subscription.js
  Subscription: 'readonly',
  // core/currency.js
  CURRENCY_SYMBOL: 'readonly',
  formatCurrency: 'readonly',
  axisFormatter: 'readonly',
  applyCurrencyFormat: 'readonly',
  stripCurrencyValue: 'readonly',
  formatDate: 'readonly',
  setCurrencySymbol: 'readonly',
  setSymbolPosition: 'readonly',
  currencyFormat: 'readonly',
  setHideCents: 'readonly',
  setNegativeStyle: 'readonly',
  setNumberFormat: 'readonly',
  setDateFormat: 'readonly',
  // core/chartramp.js
  ChartRamp: 'readonly',
  // core/chartmath.js
  ChartMath: 'readonly',
  // core/encryption.js
  securityActions: 'readonly',
  // shell/ui.js
  UI: 'readonly',
  // shell/settings.js
  openPreferences: 'readonly',
  // shell/nav.js
  setUncatBadge: 'readonly',
  refreshUncatBadge: 'readonly',
  // shell/dbactions.js
  dbActions: 'readonly',
  // shell/zoom.js
  aventurineZoom: 'readonly',
  // widgets/chart.js
  FinanceChart: 'readonly',
  // widgets/spending-echart.js (Reports → Spending Trends)
  SpendingChart: 'readonly',
  // vendor/echarts (Apache ECharts: draws every chart in the app, loaded by the
  // pages that have charts — Dashboard, Reports, Budgets, Plan)
  echarts: 'readonly',
  // widgets/echart-kit.js (the app's layer over ECharts: theme colours,
  // sizing, lifecycle, the shared frame and tooltip)
  EChartKit: 'readonly',
  // widgets/dashgrid.js / dashperiod.js (the Dashboard's grid engine and period
  // rules; pure, and also require()d by the backend test suite)
  DashGrid: 'readonly',
  DashPeriod: 'readonly',
  // pages/dashcards.js (the Dashboard's card registry)
  DashCards: 'readonly',
  // widgets/donut.js
  DonutChart: 'readonly',
  // widgets/cellselect.js
  enableCellSelection: 'readonly',
  // shell/theme-init.js (the stored surface and graph palette; loaded in <head>)
  appTheme: 'readonly',
  // widgets/ant.js (Ant Design's Modal, Tooltip, Popconfirm, month picker,
  // message and tabs; loaded by the pages drawn in Ant Design — Recurring,
  // Reports, Budgets, Statements)
  Ant: 'readonly',
  // core/format.js
  debounce: 'readonly',
  applyCommaFormat: 'readonly',
  formatDisplay: 'readonly',
  MONTHS_SHORT: 'readonly',
  todayIso: 'readonly',
  fmtShortDate: 'readonly',
  formatDayMonth: 'readonly',
  // widgets/tables.js (the Statements grid)
  bootstrapYearTablePage: 'readonly',
  // pages/stmtmanagers.js (the Statements page's Manage Years / Manage Columns,
  // and Manage categories on Transactions)
  StatementManagers: 'readonly',
  // widgets/txparse.js (pure parsing core; also require()d by the backend
  // test suite) / txfileimport.js / txexport.js / txtags.js
  TxParse: 'readonly',
  TxFileImport: 'readonly',
  TxFileExport: 'readonly',
  TxTags: 'readonly',
  // widgets/onboarding.js (first-run setup; loaded by Home only)
  Onboarding: 'readonly',
  // electron/preload.js contextBridge surface (undefined in plain browsers;
  // code must feature-detect before use)
  electronWindow: 'readonly',
  electronFile: 'readonly',
  financeApi: 'readonly',
  electronApp: 'readonly',
  electronUpdater: 'readonly',
  electronLicense: 'readonly',

  // ── The Plan section (static/js/plan/) ──
  // prefs.js, format.js, icons.js (data from the generated icon-data.js)
  PlanPrefs: 'readonly',
  Fmt: 'readonly',
  planIcon: 'readonly',
  // sim/ (pure; also require()d by the backend, services/planSim.js)
  PlanCatalog: 'readonly',
  PlanModel: 'readonly',
  PlanEngine: 'readonly',
  PlanGoals: 'readonly',
  PlanSummary: 'readonly',
  // notice.js, pickers.js, components.js
  planNotice: 'readonly',
  PlanPickers: 'readonly',
  Components: 'readonly',
  // describe.js, report.js, example.js, store.js, runs.js, export-menu.js
  Describe: 'readonly',
  PlanReport: 'readonly',
  PlanExample: 'readonly',
  PlanStore: 'readonly',
  Runs: 'readonly',
  ExportMenu: 'readonly',
  // canvas.js, chart.js, inspector.js, sankey.js, outlook.js
  Canvas: 'readonly',
  PlanChart: 'readonly',
  Inspector: 'readonly',
  PlanSankey: 'readonly',
  Outlook: 'readonly',
};

export default [
  {
    ignores: [
      'electron/dist/**',
      // The account server's build output: copies of account-server/static.
      'account-server/dist/**',
      '**/node_modules/**',
      // Throwaway working files, not app code. See .scratch/README.md.
      '.scratch/**',
      // Third-party builds, committed as shipped. See each one's README.
      'static/js/vendor/**',
    ],
  },

  js.configs.recommended,

  // Rules shared by both worlds.
  {
    rules: {
      'no-var': 'error',
      'prefer-const': ['error', { destructuring: 'all' }],
      // The codebase uses `== null` deliberately (matches both null and
      // undefined); everything else must be strict.
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-unused-vars': ['error', {
        argsIgnorePattern: '^_',
        caughtErrorsIgnorePattern: '^_',
      }],
      // `catch { /* comment explaining why */ }` is an accepted pattern for
      // best-effort cleanup; no-empty still flags truly bare blocks elsewhere.
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },

  // Frontend: classic scripts in the renderer.
  {
    files: ['static/js/**/*.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'script',
      globals: {
        ...globals.browser,
        ...appGlobals,
      },
    },
  },

  // txparse.js, dashgrid.js and dashperiod.js are dual-environment — browser
  // classic scripts that also module.exports themselves for the backend test
  // suite. Declare `module` so their typeof-guarded CJS branches lint.
  {
    files: ['static/js/widgets/txparse.js', 'static/js/widgets/dashgrid.js', 'static/js/widgets/dashperiod.js'],
    languageOptions: { globals: { module: 'readonly' } },
  },
  // The Plan section's model is dual-environment too, and its files require()
  // one another in their CommonJS branch.
  {
    files: ['static/js/plan/sim/*.js'],
    languageOptions: { globals: { module: 'readonly', require: 'readonly' } },
  },

  // Electron main process, backend, build/train scripts, tests: Node CJS.
  {
    files: ['electron/**/*.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'commonjs',
      globals: globals.node,
    },
  },

  // The account server (account-server/): a Cloudflare Worker (ES modules,
  // Web APIs), its Node build scripts (CJS) and node:test suites (ESM), and
  // the privacy page's classic browser scripts.
  {
    files: ['account-server/worker/src/**/*.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: { ...globals.serviceworker, console: 'readonly' },
    },
  },
  {
    files: ['account-server/scripts/**/*.js'],
    languageOptions: { ecmaVersion: 2024, sourceType: 'commonjs', globals: globals.node },
  },
  {
    files: ['account-server/**/*.mjs'],
    languageOptions: { ecmaVersion: 2024, sourceType: 'module', globals: globals.node },
  },
  {
    files: ['account-server/static/js/**/*.js'],
    // common.js sets window.authPost for the page script after it.
    languageOptions: { ecmaVersion: 2024, sourceType: 'script', globals: { ...globals.browser, authPost: 'readonly' } },
  },

  // This config file itself: Node ESM.
  {
    files: ['eslint.config.mjs'],
    languageOptions: {
      sourceType: 'module',
      globals: globals.node,
    },
  },
];
