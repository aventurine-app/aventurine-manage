'use strict';

// Fails a build whose app folder doesn't hold exactly the SQLite binary for the
// platform being built. electron-builder runs it as `afterPack`, once per
// platform and architecture. The wrong binary builds without a complaint and
// only shows as an app that can't open any database, and the Windows and Intel
// Mac builds are cross-built, so nobody would see it before users did.

const fs = require('fs');
const path = require('path');
const { Arch } = require('builder-util');

const PREBUILDS = path.join('app.asar.unpacked', 'node_modules', 'better-sqlite3-multiple-ciphers', 'prebuilds');

exports.default = async function checkNativeBinary({ packager, electronPlatformName, appOutDir, arch }) {
    const dir = path.join(packager.getResourcesDir(appOutDir), PREBUILDS);
    const expected = `${electronPlatformName}-${Arch[arch]}.node`;
    const found = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
    if (found.length !== 1 || found[0] !== expected) {
        throw new Error(`[check-native-binary] expected only ${expected} in ${dir}, found: ${found.join(', ') || 'nothing'}`);
    }
    console.log(`[check-native-binary] ok — ${expected}`);
};
