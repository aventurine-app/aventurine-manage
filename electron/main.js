'use strict';

// ─── Electron shell for Aventurine Manage ────────────────────────────────
//
// The backend runs in THIS process (electron/backend/) and the renderer reaches
// it over IPC ('api:request' → backend/routes.dispatch). There is no HTTP
// server, no socket, no port, which removes the localhost attack surface the
// Flask era needed middleware for (host allowlist, origin gate, per-launch token,
// DNS-rebinding defence): no other process on the machine can reach a channel
// held only by this renderer.
//
// Pages are pre-rendered static HTML in pages/ (see MIGRATION.md), served from
// the custom app:// scheme. The fixed origin (app://aventurine) keeps
// localStorage (theme, currency symbol, zoom) stable across launches, replacing
// the Flask-era persisted-port handling.

const { app, BrowserWindow, Menu, ipcMain, dialog, protocol, net, powerMonitor } = require('electron');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { initUpdater } = require('./updater');
const { initLicense } = require('./license');
const { initThemes, readThemeFile } = require('./themes');
const i18n = require('./i18n');

const APP_HOST = 'aventurine';
const APP_ORIGIN = `app://${APP_HOST}`;

// Repo layout: electron/ sits next to pages/ and static/.
const PROJECT_ROOT = path.resolve(__dirname, '..');
const PAGES_DIR = path.join(PROJECT_ROOT, 'pages');
const STATIC_DIR = path.join(PROJECT_ROOT, 'static');
// translations/<language>/*.json (i18n.js; the rules are in i18nPolicy.js).
const TRANSLATIONS_DIR = path.join(PROJECT_ROOT, 'translations');

// Route → page file, mirroring the old Flask pages blueprint so the
// navbar's absolute hrefs keep working unchanged.
const PAGE_ROUTES = {
    '/':                'dashboard.html',
    '/statements':      'statements.html',
    '/budgets':         'budgets.html',
    '/transactions':    'transactions.html',
    // Cash Flow, Spending and Forecast are tabs of this one page.
    '/reports':         'reports.html',
    '/recurring':       'recurring.html',
    // The Plan section (Aventurine Planner). The hash names its workspace:
    // /plan#plans, #goals, #analyze or #compare.
    '/plan':            'plan.html',
    // Shown instead of every page above until the app is signed in with a
    // Basic or Pro subscription (license.js; showPageForTier below).
    '/signin':          'signin.html',
};
const SIGNIN_PATH = '/signin';

// Another program could start the installed app with Chromium's debugging port
// open, wait for the database to be unlocked, and read it through the window.
// Nobody debugs an installed copy, so drop the switches (`npm start` keeps them).
if (app.isPackaged) {
    app.commandLine.removeSwitch('remote-debugging-port');
    app.commandLine.removeSwitch('remote-debugging-pipe');
}

// app:// must be registered as standard+secure BEFORE app.whenReady so the
// renderer treats it as a normal origin (localStorage, fetch, etc.).
protocol.registerSchemesAsPrivileged([
    { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

// Remove the default File/Edit/View menu; the title bar is drawn by
// pages/partials/chrome.html.
Menu.setApplicationMenu(null);

// One-time rebrand migrations. The userData dir is named after package.json
// "name" (there is no productName in package.json, and electron-builder's
// productName does not reach it), so each rename would strand the existing
// profile, and with it the default database and every setting. The names so far:
//   oliv → aventurine (2026-07, what released builds up to 0.9.8 use)
//   → lodestar (2026-10, never released) → aventurine-manage (2026-10)
// These are the exact folder names, lowercase: Linux paths are case-sensitive.
// If an old dir exists and the new one holds no data yet, move the old one's
// contents in, and re-point a pointer-file path that lived inside it. A custom
// DB outside the profile is an absolute path and unaffected.
//
// "Holds no data yet" is checked on the data/ folder, not on the profile folder
// itself: Electron creates the userData folder (Crashpad/) before this code
// runs, so on the first launch after a rename it always exists already. That is
// also why the move goes entry by entry. Anything Electron made first wins, and
// the old copy of it stays behind in the old folder.
//
// Newest name first: only the first old profile found is moved (after that the
// new one has data/), and the most recent one is what the user was last running.
const LEGACY_PROFILES     = ['lodestar', 'aventurine', 'oliv'];
const LEGACY_DEV_PROFILES = ['lodestar-dev', 'aventurine-dev', 'oliv-dev'];

function migrateLegacyProfile(oldDir, newDir) {
    try {
        if (!fs.existsSync(oldDir) || fs.existsSync(path.join(newDir, 'data'))) return;
        fs.mkdirSync(newDir, { recursive: true });
        for (const entry of fs.readdirSync(oldDir)) {
            const target = path.join(newDir, entry);
            if (!fs.existsSync(target)) fs.renameSync(path.join(oldDir, entry), target);
        }
        try {
            fs.rmdirSync(oldDir);
        } catch {
            // Not empty: only Electron's own leftovers (Crashpad/) remain.
        }
        const pointer = path.join(newDir, 'data', 'active-db.json');
        const d = JSON.parse(fs.readFileSync(pointer, 'utf8'));
        if (typeof d.path === 'string' && d.path.startsWith(oldDir + path.sep)) {
            d.path = path.join(newDir, path.relative(oldDir, d.path));
            fs.writeFileSync(pointer, JSON.stringify(d));
        }
    } catch {
        // No/unreadable pointer, or the move failed — the app proceeds exactly
        // as it would on a fresh profile.
    }
}

// Dev (npm start) uses a separate profile so it does not share state with an
// installed "/opt/Aventurine Manage" build. Both would otherwise use the
// 'aventurine-manage' userData dir, so running dev while the packaged app is
// open leaves the second instance
// contending for the Chromium DOM-Storage LevelDB lock: the renderer's first
// localStorage access then stalls ~4s (twice — localStorage + sessionStorage)
// before falling back to in-memory, which produces the "blank for seconds on
// launch" symptom. A separate dev userData dir (its own Local Storage and its own
// data/finance.db) avoids the collision. Must run before whenReady →
// startBackend, which derives AVENTURINE_DATA_DIR from userData.
if (app.isPackaged) {
    const profile = app.getPath('userData');
    for (const name of LEGACY_PROFILES) {
        migrateLegacyProfile(path.join(app.getPath('appData'), name), profile);
    }
} else {
    const devDir = path.join(app.getPath('appData'), 'aventurine-manage-dev');
    for (const name of LEGACY_DEV_PROFILES) {
        migrateLegacyProfile(path.join(app.getPath('appData'), name), devDir);
    }
    app.setPath('userData', devDir);
}

// ─── Single instance ────────────────────────────────────────────────────────
// One process per profile. Without this a second launch (a double-clicked
// launcher, the Start Menu entry alongside the desktop shortcut) opens a second
// window on the SAME finance.db with its own connection and its own in-memory
// passphrase, and both contend for Chromium's DOM-Storage LevelDB lock — the
// ~4s blank-window stall described in the dev-profile note above, now with two
// writers on one SQLite file behind it.
//
// The lock is keyed on userData, which the block above has already pointed at a
// separate dev directory, so `npm start` and an installed build stay
// independent by design — the collision this guards is two copies of the SAME
// install.
//
// Must be requested BEFORE whenReady → startBackend so a losing instance quits
// without ever opening the database.
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
    app.quit();
} else {
    // The user asked for the app; they get the window they already have.
    app.on('second-instance', () => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
    });
}

// ─── Backend (in-process) ───────────────────────────────────────────────────

let conn = null;
// The subscription check (license.js), set once the app is ready.
let license = null;
// The single app window.
let mainWindow = null;

function startBackend() {
    // Same data-dir contract as the Flask era: <userData>/data.
    process.env.AVENTURINE_DATA_DIR = path.join(app.getPath('userData'), 'data');
    // Electron resolves the localized, XDG-aware Documents folder; the backend
    // derives the location it proposes for new databases from it
    // (dbstate.defaultDbDir), and falls back to ~/Documents if this is unset.
    try {
        process.env.AVENTURINE_DOCUMENTS_DIR = app.getPath('documents');
    } catch {
        // no documents path on this platform — the backend's fallback applies
    }
    const { createConn } = require('./backend/conn');
    const { dispatch } = require('./backend/routes');
    // New databases get their default category and account names in the app's
    // language (backend/seed.js); i18n is initialised before this runs.
    conn = createConn({ label: (english) => i18n.t(english) }); // i18n-dynamic: seed.js marks the names with T_
    try {
        conn.init();
    } catch (err) {
        // A database from a NEWER build: migrate.js climbs and never descends,
        // so this install will never open that file. Don't strand the user —
        // let them pick another database or start a new one (the file itself
        // is left untouched for the newer version).
        if (!(err && err.code === 'db_schema_too_new')) throw err;
        if (!recoverFromUnopenableDb(conn.state.path)) {
            const quit = new Error('quit');
            quit.code = 'user_quit';
            throw quit;
        }
    }

    // Renderer-trust-boundary containment for file writes (see conn.js). The
    // backend writes only to paths the renderer sends; for anything not chosen
    // through a native dialog (approveWrite, below), require an OS-level
    // confirmation the sandboxed renderer cannot forge or dismiss.
    // The subscription's tier: below Basic no API answers, and Plan edits need
    // Pro (conn.js, "Subscription tiers"). The license starts after the
    // backend, so this reads it late; until then the app is locked.
    conn.setSubscriptionCheck(() => (license ? license.tier() : 'none'));

    conn.setWriteGuard({
        confirm: (filePath) => {
            const win = BrowserWindow.getFocusedWindow() || mainWindow || undefined;
            const choice = dialog.showMessageBoxSync(win, {
                type:      'warning',
                buttons:   [i18n.t('Cancel'), i18n.t('Write file')],
                defaultId: 0,
                cancelId:  0,
                noLink:    true,
                title:     i18n.t('Confirm file write'),
                message:   i18n.t('Aventurine Manage is about to write to a location you didn’t pick from a file dialog:'),
                detail:    `${filePath}\n\n${i18n.t('Continue only if you started this action. Cancel if you didn’t.')}`,
            });
            return choice === 1;
        },
    });

    // The single data-plane channel. The renderer sends HTTP-shaped requests
    // (method, '/api/...', body); routing, validation and status codes are all in
    // backend/ — this bridge only forwards, and validates nothing on the
    // renderer's behalf.
    ipcMain.handle('api:request', (_e, method, url, body) => {
        if (typeof method !== 'string' || typeof url !== 'string') {
            return { status: 400, body: { ok: false, error: 'invalid request' } };
        }
        return dispatch(conn, method, url, body ?? null);
    });
}

/**
 * The database the app was about to open was written by a newer version.
 * Offer: open another database, create a new one, or quit. Loops until a
 * database opens (true) or the user quits (false). Runs before any window
 * exists, so it uses the native dialogs only.
 */
function recoverFromUnopenableDb(badPath) {
    const { validateFinanceDb } = require('./backend/handlers/database');
    const { connect } = require('./backend/db');
    const { defaultDbDir } = require('./backend/dbstate');
    let current = badPath;

    for (;;) {
        const choice = dialog.showMessageBoxSync({
            type:      'warning',
            title:     'Aventurine Manage',
            buttons:   [i18n.t('Open Another Database…'), i18n.t('Create New Database…'), i18n.t('Quit')],
            defaultId: 0,
            cancelId:  2,
            noLink:    true,
            message:   i18n.t('This database was created by a newer version of Aventurine Manage, so this version can’t open it.'),
            detail:    `${current || i18n.t('(unknown location)')}\n\n`
                     + i18n.t('Open a different database or create a new one. This file is left unchanged — '
                     + 'install the newer version of Aventurine Manage to open it again.'),
        });
        if (choice !== 0 && choice !== 1) return false;

        let target;
        if (choice === 0) {
            const picked = dialog.showOpenDialogSync({
                title:       i18n.t('Open Database'),
                properties:  ['openFile'],
                filters:     dbFileFilters(),
                defaultPath: current ? path.dirname(current) : undefined,
            });
            if (!picked || !picked.length) continue;
            target = picked[0];
        } else {
            target = dialog.showSaveDialogSync({
                title:       i18n.t('New Database'),
                defaultPath: path.join(defaultDbDir(current), 'finance.db'),
                filters:     dbFileFilters(),
            });
            if (!target) continue;
            if (fs.existsSync(target)) {
                dialog.showErrorBox('Aventurine Manage',
                    i18n.t('A file already exists at that location:\n{path}\n\nChoose a new file name.', { path: target }));
                continue;
            }
        }

        try {
            if (choice === 0) {
                // An encrypted file can't be checked without its passphrase;
                // it opens locked and the unlock prompt checks it. A plaintext
                // file must be a Manage database, or bootstrapSchema would
                // write the app's tables into someone else's SQLite file.
                const fd = fs.openSync(target, 'r');
                const head = Buffer.alloc(16);
                const n = fs.readSync(fd, head, 0, 16, 0);
                fs.closeSync(fd);
                if (n === 16 && head.toString('latin1') === 'SQLite format 3\x00') {
                    const problem = validateFinanceDb(() => connect(target, null));
                    if (problem) throw new Error(problem);
                }
            } else {
                fs.mkdirSync(path.dirname(target), { recursive: true });
            }
            conn.openAtStartup(target, { create: choice === 1 });
            return true;
        } catch (err) {
            if (err && err.code === 'db_schema_too_new') {
                current = target;  // same problem, new file: ask again about it
                continue;
            }
            const vars = { path: target, error: err.message };
            dialog.showErrorBox('Aventurine Manage', choice === 0
                ? i18n.t('Could not open the database:\n{path}\n\n{error}', vars)
                : i18n.t('Could not create the database:\n{path}\n\n{error}', vars));
        }
    }
}

// ─── Window-control + zoom IPC (unchanged from the Flask era) ───────────────

ipcMain.on('window-min', () => BrowserWindow.getFocusedWindow()?.minimize());
ipcMain.on('window-max', () => {
    const w = BrowserWindow.getFocusedWindow();
    if (!w) return;
    if (w.isMaximized()) w.unmaximize();
    else                 w.maximize();
});
ipcMain.on('window-close', () => BrowserWindow.getFocusedWindow()?.close());

// Which directions the sender's session history holds. The renderer drives the
// move itself (history.back() in static/js/shell/history.js) — this answers only
// the question it cannot answer for itself, so its back/forward buttons can show
// a truthful disabled state.
ipcMain.handle('nav-state', (e) => {
    const nav = e.sender.navigationHistory;
    return { canGoBack: nav.canGoBack(), canGoForward: nav.canGoForward() };
});

ipcMain.on('zoom-set', (_e, level) => {
    const w = BrowserWindow.getFocusedWindow();
    if (!w) return;
    const clamped = Math.max(-3, Math.min(5, Number(level) || 0));
    w.webContents.setZoomLevel(clamped);
});

// Native file dialogs for the New / Open Database modal (dbactions.js). The
// renderer receives only a path string (or null); all file I/O happens in
// backend/, which validates the path.
// Filters are built per dialog, not once, because their names are in the
// current language, which is not known when this file loads.
const allFilesFilter = () => ({ name: i18n.t('All Files'), extensions: ['*'] });
const dbFileFilters = () => [
    { name: i18n.t('SQLite Database'), extensions: ['db', 'sqlite', 'sqlite3'] },
    allFilesFilter(),
];

ipcMain.handle('db-choose-new-path', async (e, suggested) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    // The modal already shows a destination; opening the dialog there means
    // "Change…" starts where the user is, not in some unrelated folder. Only a
    // starting point — nothing is written until the dialog returns a path.
    const r = await dialog.showSaveDialog(w, {
        title:       i18n.t('New Database'),
        defaultPath: typeof suggested === 'string' && suggested ? suggested : 'finance.db',
        filters:     dbFileFilters(),
    });
    if (r.canceled) return null;
    // The user picked this through a native dialog the renderer can't drive —
    // pre-authorize it so the subsequent create/save-as write isn't re-confirmed.
    conn?.approveWrite(r.filePath);
    return r.filePath;
});

ipcMain.handle('db-choose-existing-path', async (e) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    const r = await dialog.showOpenDialog(w, {
        title:      i18n.t('Open Database'),
        properties: ['openFile'],
        filters:    dbFileFilters(),
    });
    return (r.canceled || !r.filePaths.length) ? null : r.filePaths[0];
});

// Save dialog for Export Transactions (txexport.js). The chosen format
// drives the filter and the suggested file name; the renderer's format
// string is untrusted, so anything unknown falls back to CSV.
const exportFileFilters = () => ({
    csv: { name: i18n.t('CSV (Comma-Separated Values)'),     extensions: ['csv'] },
    ofx: { name: i18n.t('OFX (Open Financial Exchange)'),    extensions: ['ofx'] },
    qfx: { name: i18n.t('QFX (Quicken Web Connect)'),        extensions: ['qfx'] },
    qif: { name: i18n.t('QIF (Quicken Interchange Format)'), extensions: ['qif'] },
});

ipcMain.handle('export-choose-path', async (e, format) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    const filters = exportFileFilters();
    const fmt = Object.prototype.hasOwnProperty.call(filters, format)
        ? format : 'csv';
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const today = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const r = await dialog.showSaveDialog(w, {
        title:       i18n.t('Export Transactions'),
        defaultPath: `transactions-${today}.${fmt}`,
        filters:     [filters[fmt], allFilesFilter()],
    });
    if (r.canceled) return null;
    conn?.approveWrite(r.filePath); // dialog-issued → no write re-confirmation
    return r.filePath;
});

// ─── Plan exports ──────────────────────────────────────────────────────────
// The Plan section saves a plan file, a plan's CSV, the Download All zip and
// a PDF report. The renderer names the kind and suggests a file name (a plan's
// name); both are untrusted, so the kind falls back to a plan file and the
// name is cut down to a plain file name before it seeds the dialog.

const planFileFilters = () => ({
    plan: { name: i18n.t('Aventurine Plan'),   extensions: ['json'] },
    csv:  { name: i18n.t('Spreadsheet (CSV)'), extensions: ['csv'] },
    zip:  { name: i18n.t('Zip Archive'),       extensions: ['zip'] },
    pdf:  { name: i18n.t('PDF Document'),      extensions: ['pdf'] },
});

/** A suggested name as a bare file name with `ext`: no folders, no characters
 *  file systems refuse, at most 80 characters. */
function planFileName(suggested, ext) {
    // eslint-disable-next-line no-control-regex
    const base = path.basename(String(suggested || '')).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').trim().slice(0, 80);
    const name = base || i18n.t('Plan');
    return name.toLowerCase().endsWith(`.${ext}`) ? name : `${name}.${ext}`;
}

function planSaveDialog(sender, kind, suggested, title) {
    const filter = planFileFilters()[kind];
    return dialog.showSaveDialog(BrowserWindow.fromWebContents(sender), {
        title,
        defaultPath: planFileName(suggested, filter.extensions[0]),
        filters: [filter, allFilesFilter()],
    });
}

// A plan file, a CSV or the zip: the backend writes it (handlers/plans.js) to
// the path chosen here, approved like Export Transactions' path.
ipcMain.handle('plan-export-choose-path', async (e, kind, suggested) => {
    const k = ['plan', 'csv', 'zip'].includes(kind) ? kind : 'plan';
    const r = await planSaveDialog(e.sender, k, suggested, k === 'zip' ? i18n.t('Download All Plans') : i18n.t('Export Plan'));
    if (r.canceled || !r.filePath) return null;
    conn?.approveWrite(r.filePath);
    return r.filePath;
});

// The PDF report: the page has already put the report in the document
// (plan/report.js; report.css shows only it in print media), so this prints
// the calling page to PDF and writes it where the user chose. Resolves
// { saved: true }, { canceled: true } or { error }.
ipcMain.handle('plan-save-pdf', async (e, suggested) => {
    const r = await planSaveDialog(e.sender, 'pdf', suggested, i18n.t('Save PDF Report'));
    if (r.canceled || !r.filePath) return { canceled: true };
    // The page's margins are painted in the window's background colour (dark,
    // for the frameless window's first paint), so the window is white while
    // the paper is printed.
    const w = BrowserWindow.fromWebContents(e.sender);
    const background = w?.getBackgroundColor();
    try {
        w?.setBackgroundColor('#ffffff');
        const pdf = await e.sender.printToPDF({ printBackground: true, preferCSSPageSize: true });
        await fs.promises.writeFile(r.filePath, pdf);
        return { saved: true };
    } catch (err) {
        console.error('[plan] the PDF report could not be saved:', err);
        return { error: i18n.t('The report could not be saved.') };
    } finally {
        if (w && background) w.setBackgroundColor(background);
    }
});

// The installed version, for the About modal. Read from app.getVersion() (the
// packaged build's package.json) rather than baked into the page, so a release
// cannot ship a stale number.
ipcMain.handle('app:version', () => app.getVersion());

// ─── app:// protocol ────────────────────────────────────────────────────────

/** Resolve a decoded URL path inside `root`, rejecting anything that escapes it
 *  (`..` segments, absolute paths). Returns the absolute path or null. */
function safeJoin(root, urlPath) {
    const resolved = path.resolve(root, '.' + path.posix.normalize('/' + urlPath));
    return resolved.startsWith(root + path.sep) || resolved === root ? resolved : null;
}

// Text types get an explicit utf-8 Content-Type: there is no Flask response
// header any more to declare the charset, and without one Chromium falls back
// to windows-1252 (mojibake for every em-dash in the UI). The HTML also
// carries <meta charset="utf-8"> — this is the belt to that braces.
const TEXT_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js':   'text/javascript; charset=utf-8',
    '.css':  'text/css; charset=utf-8',
    '.svg':  'image/svg+xml; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
};

async function serveFile(file) {
    const res = await net.fetch(pathToFileURL(file).href);
    const type = TEXT_TYPES[path.extname(file).toLowerCase()];
    if (!type) return res;
    const headers = new Headers(res.headers);
    headers.set('Content-Type', type);
    return new Response(res.body, { status: res.status, headers });
}

// The shared chrome (head CSS block, title bar, sidebar, settings/db modals,
// script block) lives once in pages/partials/ and is spliced into each page
// at its <!-- @include name --> markers — server-side includes without a
// server or a build step. Everything is read fresh per request so the normal
// dev loop (edit → Ctrl+R) covers partials too. A missing partial throws,
// which fails the page load loudly instead of shipping half a page. The
// assembled page is then put in the user's language (i18n.js).
const PARTIALS_DIR = path.join(PAGES_DIR, 'partials');
const INCLUDE_RE = /<!--\s*@include\s+([\w-]+)\s*-->/g;

// Sent with every page as a header rather than a <meta> tag: it then covers
// the whole document, including any page that skips the shared head partial,
// and frame-ancestors only works in a header.
const PAGE_CSP = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
].join('; ');

async function servePage(file) {
    const html = i18n.translatePage((await fs.promises.readFile(file, 'utf8')).replace(
        INCLUDE_RE,
        (_, name) => fs.readFileSync(path.join(PARTIALS_DIR, `${name}.html`), 'utf8'),
    ));
    return new Response(html, {
        status:  200,
        headers: { 'Content-Type': TEXT_TYPES['.html'], 'Content-Security-Policy': PAGE_CSP },
    });
}

function registerAppProtocol() {
    protocol.handle('app', (request) => {
        const url = new URL(request.url);
        if (url.host !== APP_HOST) return new Response('not found', { status: 404 });
        // decodeURIComponent throws on a malformed %-escape; fail the request
        // closed (400) instead of letting the exception escape the handler.
        let p;
        try { p = decodeURIComponent(url.pathname); }
        catch { return new Response('bad request', { status: 400 }); }

        if (p in PAGE_ROUTES) {
            // Every version of the app is paid: below Basic, whatever page is
            // asked for, the sign-in page is what loads (a reload, a link, a
            // page left open when the subscription ran out).
            const page = appUnlocked() ? PAGE_ROUTES[p] : PAGE_ROUTES[SIGNIN_PATH];
            return servePage(path.join(PAGES_DIR, page));
        }
        if (p.startsWith('/static/')) {
            const file = safeJoin(STATIC_DIR, p.slice('/static/'.length));
            if (file) return serveFile(file);
        }
        // The renderer's words in the user's language (i18n.js), read by
        // static/js/core/i18n.js. no-store: it changes with the language.
        if (p === '/i18n/strings.js') {
            return new Response(i18n.stringsScript(), {
                status:  200,
                headers: { 'Content-Type': TEXT_TYPES['.js'], 'Cache-Control': 'no-store' },
            });
        }
        // The chosen theme file, from the user's themes folder (themes.js).
        // no-store: the file is edited in place, and an edit must show on the
        // next load rather than a cached copy.
        if (p.startsWith('/themes/')) {
            return readThemeFile(p.slice('/themes/'.length)).then((css) => (css === null
                ? new Response('not found', { status: 404 })
                : new Response(css, {
                    status:  200,
                    headers: { 'Content-Type': TEXT_TYPES['.css'], 'Cache-Control': 'no-store' },
                })));
        }
        return new Response('not found', { status: 404 });
    });
}

// ─── Sign-in gate ───────────────────────────────────────────────────────────
// The app opens only with a Basic or Pro subscription (license.js). Below
// that the window shows /signin, and when the subscription stops opening the
// app this moves an open window there. The way back is the sign-in page's
// own (static/js/shell/signin.js). The protocol handler above and the
// backend's router hold the same line, so this is the view, not the lock.

function appUnlocked() {
    return Boolean(license) && license.tier() !== 'none';
}

function showPageForTier() {
    const win = mainWindow;
    if (!win || win.isDestroyed() || appUnlocked()) return;
    let current = '';
    try { current = new URL(win.webContents.getURL()).pathname; } catch { /* not loaded yet */ }
    if (current === SIGNIN_PATH) return;
    win.loadURL(`${APP_ORIGIN}${SIGNIN_PATH}`)
        // No Back from the sign-in page into pages that can't load.
        .then(() => win.webContents.navigationHistory.clear())
        .catch((err) => console.error('[electron] showing the sign-in page failed:', err));
}

// ─── Window ─────────────────────────────────────────────────────────────────

async function createWindow() {
    const win = new BrowserWindow({
        width:  1280,
        height: 800,
        title:  'Aventurine Manage',
        // Frameless: the page draws the title bar (pages/partials/chrome.html).
        frame:            false,
        // Electron 43 began rounding frameless windows on Linux. Keep the
        // square corners the page's own title bar is drawn for.
        roundedCorners:   process.platform !== 'linux',
        backgroundColor:  '#212121',
        webPreferences: {
            // Set explicitly (not via defaults) so a future Electron major
            // or an accidental edit can't silently weaken them.
            contextIsolation: true,
            nodeIntegration:  false,
            sandbox:          true,
            preload: path.join(__dirname, 'preload.js'),
        },
    });

    // One legitimate origin. Deny window.open entirely and block navigation
    // anywhere else, so even a successful XSS can't steer the window (and its
    // preload bridge) to remote content.
    //
    // NOTE: compare protocol+host, NOT URL.origin — Node's URL parser returns
    // the literal string "null" as the origin of any custom scheme, so an
    // origin comparison silently blocks every in-app link click.
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e, navUrl) => {
        let u = null;
        try { u = new URL(navUrl); } catch { /* malformed → block */ }
        if (!u || u.protocol !== 'app:' || u.host !== APP_HOST) e.preventDefault();
    });

    // The app needs no camera, mic, geolocation, notifications, USB, etc.
    const sess = win.webContents.session;
    sess.setPermissionRequestHandler((_wc, _permission, cb) => cb(false));
    sess.setPermissionCheckHandler(() => false);

    // Killing the default menu (above) also dropped its reload accelerators,
    // so the dev loop's "Ctrl+R to pick up renderer changes" went dead.
    // Wire reload back to the keys by hand. reload() re-fetches the current
    // page through the app:// handler (re-splicing partials) without leaving
    // the page the user is on.
    win.webContents.on('before-input-event', (e, input) => {
        if (input.type !== 'keyDown') return;
        const key = input.key.toLowerCase();
        const isReload = key === 'f5' || (input.control && key === 'r');
        if (!isReload) return;
        e.preventDefault();
        win.webContents.reload();
    });

    // The mouse's side buttons (Windows and Linux; macOS mice have none).
    // Electron reports them here and performs no navigation of its own, so hand
    // the direction to the renderer rather than calling goBack() from this side:
    // shell/history.js holds the gate that stops a locked database being
    // navigated away from, and every input path has to pass it.
    win.on('app-command', (_e, cmd) => {
        if (cmd === 'browser-backward')     win.webContents.send('nav-command', 'back');
        else if (cmd === 'browser-forward') win.webContents.send('nav-command', 'forward');
    });

    // A crashed renderer (out of memory, a GPU fault) leaves a blank window
    // with no way back short of quitting. Reload the page instead, unless it
    // keeps crashing: past the cap the page itself is the fault, and the
    // error box says so rather than reloading forever. The database lives in
    // this process, so every write that already returned is safe either way.
    const CRASH_WINDOW_MS = 60_000;
    const CRASH_RELOADS_MAX = 3;
    let crashTimes = [];
    win.webContents.on('render-process-gone', (_e, details) => {
        if (details.reason === 'clean-exit' || win.isDestroyed()) return;
        console.error('[electron] renderer gone:', details.reason, details.exitCode);
        const now = Date.now();
        crashTimes = crashTimes.filter((t) => now - t < CRASH_WINDOW_MS);
        crashTimes.push(now);
        if (crashTimes.length > CRASH_RELOADS_MAX) {
            dialog.showErrorBox('Aventurine Manage', i18n.t(
                'The window stopped responding several times in a row ({reason}). '
                + 'Restart Aventurine Manage. Changes you already saved are safe.', { reason: details.reason }));
            return;
        }
        win.webContents.reload();
    });

    mainWindow = win;
    win.on('closed', () => { if (mainWindow === win) mainWindow = null; });

    await win.loadURL(`${APP_ORIGIN}${appUnlocked() ? '/' : SIGNIN_PATH}`);
    return win;
}

// ─── App lifecycle ──────────────────────────────────────────────────────────

app.whenReady().then(async () => {
    // Lost the single-instance race — app.quit() is already in flight.
    if (!gotSingleInstanceLock) return;

    registerAppProtocol();
    // Before anything can show a dialog or serve a page, both of which speak
    // the user's language.
    i18n.initI18n({
        translationsDir: TRANSLATIONS_DIR,
        // The system Uncategorized buckets are named in the app's language.
        onLanguageChange: () => conn?.refreshDefaults(),
    });
    // Before the window: the page asks for its theme file as it loads.
    initThemes({ builtinDir: path.join(STATIC_DIR, 'themes') });
    try {
        startBackend();
    } catch (err) {
        // A too-new database was already offered a way out in startBackend
        // (recoverFromUnopenableDb); reaching here with user_quit means the
        // user chose Quit there.
        if (!(err && err.code === 'user_quit')) {
            console.error('[electron] backend failed to start:', err);
            dialog.showErrorBox('Aventurine Manage',
                i18n.t('The database backend failed to start:\n{error}', { error: err.message }));
        }
        app.quit();
        return;
    }
    // Before the window: the About tab asks for the update state as soon as
    // the page runs, and an IPC handler registered after that call is too late.
    initUpdater({ getWindow: () => mainWindow });
    // Same reason: Preferences → Account asks for the sign-in state on load.
    license = initLicense({ getWindow: () => mainWindow, onTierChange: showPageForTier });
    await createWindow();

    // The user has walked away: the computer is going to sleep, or (macOS and
    // Windows only) its screen was locked. The inactivity timer can't cover
    // this, because it stops while the computer sleeps. The page decides
    // whether to lock the database (static/js/shell/autolock.js), since the
    // Auto-Lock setting lives there.
    const announceAway = () => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('system-away');
    };
    powerMonitor.on('suspend', announceAway);
    powerMonitor.on('lock-screen', announceAway);

    // macOS: re-open the main window from the dock. No-op elsewhere.
    app.on('activate', async () => {
        if (BrowserWindow.getAllWindows().length === 0) {
            await createWindow();
        }
    });
});

app.on('window-all-closed', () => {
    // macOS convention: apps stay running after all windows close.
    if (process.platform !== 'darwin') app.quit();
});

app.on('will-quit', () => {
    if (conn) {
        conn.closeAll();
        conn = null;
    }
});
