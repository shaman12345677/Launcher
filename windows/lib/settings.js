'use strict';

const fs = require('fs');
const path = require('path');
const {
  userDataDir,
  installRootDir,
  legacyInstallRootDir,
  assertPathInside,
} = require('./security');
const { needsElevation } = require('./elevate');

const DEFAULTS = {
  hiddenIDs: [],
  pinnedIDs: [],
  opens: {},
  sort: 'nameAsc',
  layout: 'grid',
  checkOnLaunch: true,
  appearance: 'system',
  trash: {},
  releaseCache: {},
};

function settingsFile(dataDir = userDataDir()) {
  return path.join(dataDir, 'settings.json');
}

function loadSettings(dataDir = userDataDir()) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = settingsFile(dataDir);
  try {
    assertPathInside(file, dataDir);
  } catch {
    throw new Error('Soubor nastavení je mimo %APPDATA%\\SeznamAplikaci.');
  }
  if (!fs.existsSync(file)) return { ...DEFAULTS };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { ...DEFAULTS, ...parsed };
  } catch {
    return { ...DEFAULTS };
  }
}

function saveSettings(partial, dataDir = userDataDir()) {
  fs.mkdirSync(dataDir, { recursive: true });
  const current = loadSettings(dataDir);
  const next = { ...current, ...partial };
  const file = settingsFile(dataDir);
  assertPathInside(file, dataDir);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
  fs.renameSync(tmp, file);
  return next;
}

function ensureInstallRoot(root = installRootDir()) {
  if (needsElevation(root)) {
    // Program Files vytváří elevovaný helper až při instalaci appky.
    return root;
  }
  fs.mkdirSync(root, { recursive: true });
  return root;
}

module.exports = {
  DEFAULTS,
  settingsFile,
  loadSettings,
  saveSettings,
  ensureInstallRoot,
  userDataDir,
  installRootDir,
  legacyInstallRootDir,
};
