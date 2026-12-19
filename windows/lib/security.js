'use strict';

const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');

const UPDATE_OWNER = 'shaman12345677';
const UPDATE_REPO = 'Launcher';
const UPDATE_REPO_FULL = `${UPDATE_OWNER}/${UPDATE_REPO}`;
const APP_ID = 'cz.samekt.launcher';
const PRODUCT_NAME = 'Seznam Aplikací';
const USER_AGENT = 'samek-launcher-windows';

const RELEASES_API = `https://api.github.com/repos/${UPDATE_REPO_FULL}/releases/latest`;
const RELEASES_URL = `https://github.com/${UPDATE_REPO_FULL}/releases`;
const RELEASES_LATEST_HTML = `${RELEASES_URL}/latest`;

const ALLOWED_UPDATE_HOSTS = new Set([
  'github.com',
  'api.github.com',
  'objects.githubusercontent.com',
  'github-releases.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);

const CURSOR_HOSTS = new Set([
  'downloads.cursor.com',
  'download.todesktop.com',
  'cdn.cursor.sh',
  'cursor.com',
]);

const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);
const AUTH_ENV_KEYS = [
  'GITHUB_TOKEN',
  'GH_TOKEN',
  'GH_ENTERPRISE_TOKEN',
  'GITHUB_PAT',
  'GH_PAT',
];

function releaseDownloadUrl(repoFull, tag, fileName) {
  const repo = String(repoFull || UPDATE_REPO_FULL);
  const t = String(tag || '').startsWith('v') ? String(tag) : `v${tag}`;
  return `https://github.com/${repo}/releases/download/${t}/${fileName}`;
}

function remainingFromHeaders(headers) {
  const raw = headers?.['x-ratelimit-remaining'] ?? headers?.['X-RateLimit-Remaining'];
  if (raw === undefined || raw === null || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function resetFromHeaders(headers) {
  const raw = headers?.['x-ratelimit-reset'] ?? headers?.['X-RateLimit-Reset'];
  if (!raw) return null;
  const sec = Number(raw);
  if (!Number.isFinite(sec)) return null;
  return new Date(sec * 1000);
}

/** 429, nebo 403 s `x-ratelimit-remaining: 0` (anonymní API kvóta 60/h). */
function isRateLimitResponse(statusCode, headers, bodyText = '') {
  if (statusCode === 429) return true;
  if (statusCode !== 403) return false;
  if (remainingFromHeaders(headers) === 0) return true;
  const text = String(bodyText || '').toLowerCase();
  return text.includes('rate limit') || text.includes('api rate limit exceeded');
}

function formatRateLimitMessage(statusCode, headers) {
  const reset = resetFromHeaders(headers);
  let when = '';
  if (reset && !Number.isNaN(reset.getTime())) {
    when = ` Limit se obnoví kolem ${reset.toLocaleString('cs-CZ', {
      timeZone: 'Europe/Prague',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      day: 'numeric',
      month: 'numeric',
      year: 'numeric',
    })} (Europe/Prague).`;
  }
  return `GitHub API rate limit (HTTP ${statusCode}, anonymně max 60/h na IP).${when} Zkusím fallback bez API.`;
}

function headerLocation(headers) {
  if (!headers) return null;
  const raw = headers.location ?? headers.Location;
  if (Array.isArray(raw)) return raw[0] || null;
  return raw || null;
}

function resolveRedirectLocation(statusCode, headers, currentUrl) {
  if (!REDIRECT_CODES.has(Number(statusCode))) return null;
  const loc = headerLocation(headers);
  if (!loc) return null;
  try {
    return new URL(loc, currentUrl).href;
  } catch {
    return null;
  }
}

function tagFromReleasesUrl(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error(`Neplatná release URL: ${rawUrl}`);
  }
  const match = url.pathname.match(/\/releases\/tag\/([^/]+)\/?$/);
  if (!match) {
    throw new Error(`Nepodařilo se zjistit tag z ${url.href}`);
  }
  return decodeURIComponent(match[1]);
}

function extraHostsFrom(extraHosts) {
  if (!extraHosts) return new Set();
  if (extraHosts instanceof Set) return extraHosts;
  return new Set(extraHosts);
}

function isAllowedWebOpenURL(rawUrl) {
  let url;
  try {
    url = typeof rawUrl === 'string' ? new URL(rawUrl) : rawUrl;
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  const host = (url.hostname || '').toLowerCase();
  if (!host) return false;
  if (host === 'github.com' || host.endsWith('.github.com')) return true;
  if (host === 'github.io' || host.endsWith('.github.io')) return true;
  if (host === 'apps.apple.com' || host.endsWith('.apple.com')) return true;
  if (CURSOR_HOSTS.has(host)) return true;
  return isAllowedDownloadURL(url);
}

function isAllowedDownloadURL(rawUrl, extraHosts = []) {
  let url;
  try {
    url = typeof rawUrl === 'string' ? new URL(rawUrl) : rawUrl;
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  const host = (url.hostname || '').toLowerCase();
  if (!host) return false;
  if (ALLOWED_UPDATE_HOSTS.has(host)) return true;
  if (host.endsWith('.githubusercontent.com')) return true;
  if (host.endsWith('.github.com')) return true;
  if (extraHostsFrom(extraHosts).has(host)) return true;
  return false;
}

function assertAllowedUrl(rawUrl, label = 'update', extraHosts = []) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error(`Neplatná ${label} URL.`);
  }
  if (!isAllowedDownloadURL(url, extraHosts)) {
    if (url.protocol !== 'https:') {
      throw new Error(`${label} musí používat HTTPS.`);
    }
    throw new Error(`Nepovolený hostitel ${label}: ${url.hostname}`);
  }
  return url;
}

function assertSafeAssetName(name, { windows = true } = {}) {
  if (!name || typeof name !== 'string') {
    throw new Error('Neplatný název balíčku aktualizace.');
  }
  if (name.includes('..') || /[\\/\0]/.test(name) || /[\r\n]/.test(name)) {
    throw new Error('Neplatný název balíčku aktualizace.');
  }
  const lower = name.toLowerCase();
  const ok = windows
    ? lower.endsWith('.zip') || lower.endsWith('.exe') || lower.endsWith('.msi')
    : lower.endsWith('.zip') || lower.endsWith('.dmg');
  if (!ok) {
    throw new Error('Nepodporovaný typ balíčku aktualizace.');
  }
  return name;
}

function parseSHA256Sums(text) {
  const result = {};
  for (const raw of String(text || '').split(/\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 2) continue;
    const hash = parts[0].toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(hash)) continue;
    let name = parts[1];
    if (name.startsWith('*') || name.startsWith('?')) name = name.slice(1);
    name = name.split(/[/\\]/).pop();
    if (!name) continue;
    result[name] = hash;
    result[name.toLowerCase()] = hash;
  }
  return result;
}

function parseSingleSha256File(text, fallbackName) {
  const trimmed = String(text || '').trim();
  const first = trimmed.split(/\s+/)[0].toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(first)) return {};
  const result = {};
  if (fallbackName) {
    result[fallbackName] = first;
    result[String(fallbackName).toLowerCase()] = first;
  }
  return result;
}

function stripVersion(tag) {
  let text = String(tag || '').trim();
  if (text.toLowerCase().startsWith('v')) text = text.slice(1);
  return text;
}

function compareVersions(lhs, rhs) {
  const parts = (raw) =>
    stripVersion(raw)
      .split(/[-+]/)[0]
      .split('.')
      .map((p) => parseInt(String(p).replace(/\D.*/, ''), 10) || 0);
  const a = parts(lhs);
  const b = parts(rhs);
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i += 1) {
    const left = a[i] || 0;
    const right = b[i] || 0;
    if (left < right) return -1;
    if (left > right) return 1;
  }
  return 0;
}

function currentArch(arch = process.arch) {
  if (arch === 'arm64' || arch === 'aarch64') return 'arm64';
  return 'x64';
}

function isIgnorableAssetName(name) {
  const lower = String(name || '').toLowerCase();
  if (!lower || lower === 'sha256sums') return true;
  if (lower.includes('ci-smoke')) return true;
  if (lower.endsWith('.blockmap') || lower.endsWith('.yml') || lower.endsWith('.yaml')) return true;
  if (lower.endsWith('.sha256')) return true;
  return false;
}

function isWindowsPackageName(name) {
  const lower = String(name || '').toLowerCase();
  if (isIgnorableAssetName(lower)) return false;
  if (lower.endsWith('.dmg')) return false;
  if (lower.includes('macos') || lower.includes('darwin') || lower.includes('osx')) return false;
  if (lower.endsWith('.exe') || lower.endsWith('.msi')) return true;
  if (lower.endsWith('.zip') && (lower.includes('win') || lower.includes('windows') || lower.includes('portable'))) {
    return true;
  }
  return false;
}

function isMacPackageName(name) {
  const lower = String(name || '').toLowerCase();
  if (isIgnorableAssetName(lower)) return false;
  if (lower.endsWith('.exe') || lower.endsWith('.msi')) return false;
  if (lower.includes('win') && !lower.includes('darwin')) return false;
  return lower.endsWith('.dmg') || lower.endsWith('.zip');
}

function macOnly(names) {
  const packages = (names || []).filter((name) => {
    const lower = String(name).toLowerCase();
    if (isIgnorableAssetName(lower)) return false;
    return (
      lower.endsWith('.exe') ||
      lower.endsWith('.msi') ||
      lower.endsWith('.dmg') ||
      lower.endsWith('.zip')
    );
  });
  if (!packages.length) return false;
  return packages.every((name) => !isWindowsPackageName(name) && isMacPackageName(name));
}

function isSetupPackageName(name) {
  const lower = String(name || '').toLowerCase();
  return lower.includes('setup') || lower.includes('nsis') || lower.includes('installer') || lower.endsWith('.msi');
}

/**
 * NSIS/Inno payload even when the GitHub asset is named *portable.exe
 * (Znaky 1.0.6 windows-x64-portable.exe is Nullsoft, not a real app).
 */
function isWindowsInstallerBinary(filePath) {
  if (!filePath) return false;
  let rfs = fs;
  try {
    rfs = require('original-fs');
  } catch {
    /* node / tests */
  }
  let fd;
  try {
    const st = rfs.statSync(filePath);
    if (!st.isFile() || st.size < 64) return false;
    const len = Math.min(st.size, 1024 * 1024);
    const buf = Buffer.alloc(len);
    fd = rfs.openSync(filePath, 'r');
    rfs.readSync(fd, buf, 0, len, 0);
    return (
      buf.includes(Buffer.from('Nullsoft')) ||
      buf.includes(Buffer.from('NSIS')) ||
      buf.includes(Buffer.from('Inno Setup'))
    );
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try {
        rfs.closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
}

function isInstallerPackage(filePath) {
  const base = path.basename(String(filePath || ''));
  if (isSetupPackageName(base) || base.toLowerCase().endsWith('.msi')) return true;
  return isWindowsInstallerBinary(filePath);
}

/**
 * @param {string} name
 * @param {string} arch
 * @param {{ preferSetup?: boolean }} [opts]
 * preferSetup=true → launcher self-update (NSIS).
 * preferSetup=false → katalog: portable, ať OTEVŘÍT nespouští setup dokola.
 */
function rankWindowsAsset(name, arch, opts = {}) {
  const lower = String(name).toLowerCase();
  const preferSetup = Boolean(opts.preferSetup);
  let score = 0;
  if (preferSetup) {
    if (isSetupPackageName(lower)) score += 80;
    if (lower.endsWith('.zip')) score += 40;
    if (lower.includes('portable') && lower.endsWith('.zip')) score += 20;
    if (lower.includes('portable') && lower.endsWith('.exe')) score += 15;
  } else {
    if (lower.includes('portable') && lower.endsWith('.zip')) score += 70;
    else if (lower.endsWith('.zip')) score += 55;
    if (lower.includes('portable') && lower.endsWith('.exe')) score += 65;
    if (isSetupPackageName(lower)) score += 8;
    if (lower.endsWith('.exe') && !isSetupPackageName(lower) && !lower.includes('portable')) score += 25;
  }
  if (lower.endsWith('.exe') && !isSetupPackageName(lower) && !lower.includes('portable') && preferSetup) {
    score += 5;
  }
  if (lower.endsWith('.msi')) score += preferSetup ? 8 : 5;
  if (arch === 'arm64' && (lower.includes('arm64') || lower.includes('aarch64'))) score += 40;
  if (arch === 'x64' && (lower.includes('x64') || lower.includes('x86_64') || lower.includes('win64'))) {
    score += 40;
  }
  if (arch === 'x64' && (lower.includes('arm64') || lower.includes('aarch64'))) score -= 50;
  if (arch === 'arm64' && (lower.includes('x64') || lower.includes('x86_64') || lower.includes('ia32'))) {
    score -= 50;
  }
  if (lower.includes('win') || lower.includes('windows')) score += 8;
  if (lower.includes('macos') || lower.includes('darwin')) score -= 80;
  return score;
}

function pickWindowsAsset(assets, arch = currentArch(), opts = {}) {
  const usable = (assets || []).filter((asset) => {
    const name = String(asset.name || '');
    if (!isWindowsPackageName(name)) return false;
    const lower = name.toLowerCase();
    if (arch === 'arm64' && (lower.includes('x64') || lower.includes('x86_64')) && !lower.includes('arm64')) {
      return false;
    }
    if (arch === 'x64' && (lower.includes('arm64') || lower.includes('aarch64'))) return false;
    return true;
  });
  if (!usable.length) return null;
  return usable.reduce((best, cur) =>
    rankWindowsAsset(cur.name, arch, opts) > rankWindowsAsset(best.name, arch, opts) ? cur : best,
  );
}

function publicHeaders(accept) {
  return {
    'User-Agent': USER_AGENT,
    Accept: accept || 'application/vnd.github+json',
  };
}

function assertNoAuthHeaders(headers) {
  const keys = Object.keys(headers || {});
  for (const key of keys) {
    if (key.toLowerCase() === 'authorization') {
      throw new Error('Updater nesmí posílat Authorization hlavičku.');
    }
  }
}

function cleanProcessEnv(env = process.env) {
  const out = { ...env };
  for (const key of AUTH_ENV_KEYS) {
    delete out[key];
  }
  return out;
}

function userDataDir(home = os.homedir(), appData = process.env.APPDATA) {
  if (appData) return path.join(appData, 'SeznamAplikaci');
  if (process.platform === 'win32') {
    return path.join(home, 'AppData', 'Roaming', 'SeznamAplikaci');
  }
  return path.join(home, '.config', 'SeznamAplikaci');
}

/** Program Files (x64) — nové instalace katalogových app i NSIS launcheru. */
function programFilesRoot(
  programFiles = process.env.ProgramW6432 || process.env.PROGRAMFILES,
) {
  if (programFiles) return programFiles;
  if (process.platform === 'win32') return 'C:\\Program Files';
  return null;
}

function installRootDir(programFiles = programFilesRoot()) {
  if (programFiles) return path.join(programFiles, 'SeznamAplikaci');
  if (process.platform === 'win32') {
    return path.join('C:\\Program Files', 'SeznamAplikaci');
  }
  return path.join(os.homedir(), '.local', 'share', 'SeznamAplikaci');
}

/** Starší per-user cesta z 1.0.5 — pořád čteme/spouštíme, dokud uživatel nepřeinstaluje. */
function legacyInstallRootDir(home = os.homedir(), localAppData = process.env.LOCALAPPDATA) {
  if (localAppData) return path.join(localAppData, 'Programs', 'SeznamAplikaci');
  if (process.platform === 'win32') {
    return path.join(home, 'AppData', 'Local', 'Programs', 'SeznamAplikaci');
  }
  return path.join(home, 'AppData', 'Local', 'Programs', 'SeznamAplikaci');
}

function assertPathInside(target, root) {
  const resolvedTarget = path.resolve(target);
  const resolvedRoot = path.resolve(root);
  if (resolvedTarget !== resolvedRoot && !resolvedTarget.startsWith(resolvedRoot + path.sep)) {
    throw new Error('Cesta opouští povolený adresář launcheru.');
  }
  return resolvedTarget;
}

function assertSafeZipEntry(entryName, destDir) {
  const name = String(entryName || '').replace(/\\/g, '/');
  if (!name) throw new Error('Prázdný název v ZIP.');
  if (name.startsWith('/') || /^[a-zA-Z]:/.test(name)) {
    throw new Error(`Absolutní cesta v ZIP: ${name}`);
  }
  const parts = name.split('/').filter((p) => p && p !== '.');
  if (parts.some((p) => p === '..')) {
    throw new Error(`Nebezpečná cesta v ZIP (..): ${name}`);
  }
  const target = path.resolve(destDir, ...parts);
  assertPathInside(target, destDir);
  return target;
}

function isZipSymlink(externalAttr) {
  const mode = (Number(externalAttr) >> 16) & 0o170000;
  return mode === 0o120000;
}

async function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

function requireMatchingSha256(actualHex, expectedHex, fileName) {
  const actual = String(actualHex || '').toLowerCase();
  const expected = String(expectedHex || '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(expected)) {
    throw new Error(`Neplatný SHA-256 v SHA256SUMS pro ${fileName}.`);
  }
  if (actual !== expected) {
    throw new Error(
      `SHA-256 nesedí u ${fileName}.\nOčekáváno: ${expected}\nSpočteno: ${actual}`,
    );
  }
}

function hashForAsset(hashes, name) {
  if (!hashes || !name) return null;
  return hashes[name] || hashes[String(name).toLowerCase()] || null;
}

function findMainExecutable(root, preferredNames = []) {
  const wanted = preferredNames.map((n) => n.toLowerCase());
  const found = [];
  const stack = [root];
  let rfs = fs;
  try {
    rfs = require('original-fs');
  } catch {
    /* node / tests */
  }
  while (stack.length) {
    const current = stack.pop();
    let entries = [];
    try {
      entries = rfs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      const full = path.join(current, ent.name);
      // Electron reports *.asar as directories; never walk into them.
      if (ent.name.toLowerCase().endsWith('.asar')) continue;
      if (ent.isDirectory()) {
        if (ent.name === 'node_modules' || ent.name === '$RECYCLE.BIN') continue;
        stack.push(full);
        continue;
      }
      if (!ent.name.toLowerCase().endsWith('.exe')) continue;
      const lower = ent.name.toLowerCase();
      if (lower.includes('uninstall') || lower.includes('update') || lower.includes('crash')) {
        continue;
      }
      if (isSetupPackageName(ent.name) || isWindowsInstallerBinary(full)) continue;
      found.push(full);
    }
  }
  if (!found.length) return null;
  const preferred = found.find((p) => wanted.includes(path.basename(p).toLowerCase()));
  if (preferred) return preferred;
  found.sort((a, b) => a.split(path.sep).length - b.split(path.sep).length);
  return found[0];
}

function versionFromName(name) {
  const match = String(name || '').match(/\d+\.\d+(?:\.\d+)?/);
  return match ? match[0] : null;
}

module.exports = {
  UPDATE_OWNER,
  UPDATE_REPO,
  UPDATE_REPO_FULL,
  APP_ID,
  PRODUCT_NAME,
  USER_AGENT,
  RELEASES_API,
  RELEASES_URL,
  RELEASES_LATEST_HTML,
  ALLOWED_UPDATE_HOSTS,
  CURSOR_HOSTS,
  REDIRECT_CODES,
  AUTH_ENV_KEYS,
  releaseDownloadUrl,
  remainingFromHeaders,
  resetFromHeaders,
  isRateLimitResponse,
  formatRateLimitMessage,
  headerLocation,
  resolveRedirectLocation,
  tagFromReleasesUrl,
  isAllowedDownloadURL,
  isAllowedWebOpenURL,
  assertAllowedUrl,
  assertSafeAssetName,
  parseSHA256Sums,
  parseSingleSha256File,
  stripVersion,
  compareVersions,
  currentArch,
  isIgnorableAssetName,
  isWindowsPackageName,
  isMacPackageName,
  macOnly,
  isSetupPackageName,
  isWindowsInstallerBinary,
  isInstallerPackage,
  rankWindowsAsset,
  pickWindowsAsset,
  publicHeaders,
  assertNoAuthHeaders,
  cleanProcessEnv,
  userDataDir,
  programFilesRoot,
  installRootDir,
  legacyInstallRootDir,
  assertPathInside,
  assertSafeZipEntry,
  isZipSynlink: isZipSymlink,
  isZipSymlink,
  sha256File,
  requireMatchingSha256,
  hashForAsset,
  findMainExecutable,
  versionFromName,
};
