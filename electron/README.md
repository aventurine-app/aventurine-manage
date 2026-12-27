# Electron shell for Aventurine Manage

The desktop app. Electron with an **in-process Node backend** (`backend/`):
the renderer talks to it over a single IPC channel — there is no HTTP server,
no socket, and no port.

## First-time setup

From this `electron/` directory:

```bash
flatpak-spawn --host npm install
```

The SQLite binaries for every platform come inside the
`better-sqlite3-multiple-ciphers` package and run in both host Node and
Electron, so `npm test` and `npm start` share one `node_modules` with no build
step. (Drops `node_modules/` next to this README.) Electron itself downloads the
first time it runs.

## Running

```bash
flatpak-spawn --host npm start    # the app as a customer sees it: sign in to open it
flatpak-spawn --host npm run start:pro      # opt-in: Pro without signing in (AVENTURINE_DEV_UNLOCK=1)
flatpak-spawn --host npm test     # backend test suite (host Node, no Electron)
flatpak-spawn --host npm run smoke            # backend stack under real Electron
flatpak-spawn --host npx electron scripts/verify-e2e.js   # boots the app, asserts from the renderer
```

What `npm start` does:

1. Electron starts and `main.js` sets `AVENTURINE_DATA_DIR` to `<userData>/data`.
2. `backend/conn.js` `init()` opens/migrates/seeds the SQLite DB in-process.
3. A window loads the `app://aventurine` scheme; pages come from `pages/*.html`
   (partials spliced in at serve time), static assets from `static/`.
4. The renderer calls `window.financeApi.request(...)` → `ipcMain.handle('api:request')`
   → `backend/router.js` `dispatch`.

Dev loop: renderer changes (HTML in `../pages/`, JS/CSS in `../static/`) →
Ctrl+R in the window. Backend changes (`backend/`, `main.js`, `preload.js`) →
restart `npm start`.

## Data location

User data (finance.db, the `active-db.json` pointer, backups) lives in the
OS-appropriate userData directory:

| OS      | Path                                                    |
| ------- | ------------------------------------------------------- |
| Linux   | `~/.config/aventurine-manage/data/`                     |
| macOS   | `~/Library/Application Support/aventurine-manage/data/` |
| Windows | `%APPDATA%\aventurine-manage\data\`                     |

The folder is named after package.json `"name"`. (Packaged builds; `npm start`
uses a separate `aventurine-manage-dev` profile — see main.js.)
First launch creates this directory and seeds a fresh DB.
`AVENTURINE_DB_PATH` overrides the DB path and suppresses pointer writes
(the test suite uses it).

## What to validate

- [ ] Electron window opens with the Dashboard page rendered.
- [ ] Navigate to Income & Expenses; edit a cell.
- [ ] Close and re-launch. Your edit from the previous run is still there.

## Notes / limitations

- No app icon, no menu-bar customisation, no signing yet.
- No auto-reload on backend changes; restart the app to pick up backend edits.
  Frontend changes (JS/CSS/HTML) take effect on page refresh (Ctrl+R).
- Electron must stay on a supported major: it carries Chromium, and only the
  latest three majors get security fixes
  (<https://releases.electronjs.org/schedule>). Electron 45 is supported until
  April 2027. The SQLite binaries don't depend on the Electron version.
