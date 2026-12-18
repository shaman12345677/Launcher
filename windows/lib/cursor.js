'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const {
  CURSOR_HOSTS,
  assertAllowedUrl,
  currentArch,
  cleanProcessEnv,
  compareVersions,
} = require('./security');
const { githubData, downloadToFile } = require('./github');

function cursorPlatform(arch = currentArch()) {
  return arch === 'arm64' ? 'win32-arm64' : 'win32-x64';
}

function defaultCursorExe() {
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(local, 'Programs', 'cursor', 'Cursor.exe');
}

function installedCursorVersion() {
  const exe = defaultCursorExe();
  if (!fs.existsSync(exe)) return null;
  try {
    const { execFileSync } = require('child_process');
    if (process.platform === 'win32') {
      const out = execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          `(Get-Item -LiteralPath '${exe.replace(/'/g, "''")}').VersionInfo.ProductVersion`,
        ],
        { encoding: 'utf8', timeout: 8000 },
      );
      const v = String(out || '').trim();
      return v || 'nainstalováno';
    }
  } catch {
    /* ignore */
  }
  return 'nainstalováno';
}

async function latestCursor() {
  const platform = cursorPlatform();
  const url = `https://cursor.com/api/download?platform=${platform}&releaseTrack=stable`;
  assertAllowedUrl(url, 'cursor-api', CURSOR_HOSTS);
  const { body } = await githubData(url, 'application/json', CURSOR_HOSTS);
  const payload = JSON.parse(body.toString('utf8'));
  const file = payload.downloadUrl;
  if (!file) throw new Error('Cursor nevrátil odkaz ke stažení.');
  const parsed = new URL(file);
  const ext = path.extname(parsed.pathname).toLowerCase();
  if (ext !== '.exe') {
    throw new Error('Cursor nevrátil Windows instalátor (.exe).');
  }
  assertAllowedUrl(file, 'cursor-download', CURSOR_HOSTS);
  return { version: payload.version, url: file };
}

async function downloadCursorInstaller(url, destPath) {
  assertAllowedUrl(url, 'cursor-download', CURSOR_HOSTS);
  await downloadToFile(url, destPath, CURSOR_HOSTS);
}

function launchCursorInstaller(exePath) {
  const child = spawn(exePath, [], {
    detached: true,
    stdio: 'ignore',
    env: cleanProcessEnv(),
    windowsHide: false,
  });
  child.unref();
}

function openCursor() {
  const exe = defaultCursorExe();
  if (!fs.existsSync(exe)) return false;
  const child = spawn(exe, [], {
    detached: true,
    stdio: 'ignore',
    env: cleanProcessEnv(),
    windowsHide: false,
  });
  child.unref();
  return true;
}

module.exports = {
  cursorPlatform,
  defaultCursorExe,
  installedCursorVersion,
  latestCursor,
  downloadCursorInstaller,
  launchCursorInstaller,
  openCursor,
  compareVersions,
};
