'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const {
  assertAllowedUrl,
  assertSafeAssetName,
  sha256File,
  requireMatchingSha256,
  installRootDir,
  legacyInstallRootDir,
  assertPathInside,
  findMainExecutable,
  cleanProcessEnv,
  APP_ID,
} = require('./security');
const { downloadToFile } = require('./github');
const { extractZip } = require('./unzip');
const { ensureInstallRoot } = require('./settings');
const {
  needsElevation,
  elevateReplaceDirectory,
  elevateRemoveDirectory,
} = require('./elevate');

function appDir(id, root = installRootDir()) {
  if (!id || /[\\/\0]/.test(id) || id.includes('..')) {
    throw new Error('Neplatné id aplikace.');
  }
  const dir = path.join(root, id);
  assertPathInside(dir, root);
  return dir;
}

function allowedRoots(primary = installRootDir(), legacy = legacyInstallRootDir()) {
  const roots = [primary];
  if (legacy && path.resolve(legacy) !== path.resolve(primary)) {
    roots.push(legacy);
  }
  return roots;
}

function assertInsideAny(target, roots) {
  const list = Array.isArray(roots) ? roots : [roots];
  for (const root of list) {
    try {
      return assertPathInside(target, root);
    } catch {
      /* try next */
    }
  }
  throw new Error('Cesta opouští povolený adresář launcheru.');
}

function readInstallRecord(id, root = installRootDir()) {
  const dir = appDir(id, root);
  const file = path.join(dir, 'install.json');
  if (!fs.existsSync(file)) return null;
  try {
    const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (rec.id !== id) return null;
    const exe = rec.exe ? path.join(dir, rec.exe) : null;
    if (exe && fs.existsSync(exe)) {
      assertPathInside(exe, dir);
      return { ...rec, url: exe, dir, installRoot: root };
    }
    if (rec.exe) return { ...rec, url: null, dir, installRoot: root };
    return { ...rec, url: null, dir, installRoot: root };
  } catch {
    return null;
  }
}

function writeInstallRecord(dir, record) {
  const file = path.join(dir, 'install.json');
  assertPathInside(file, dir);
  fs.writeFileSync(file, JSON.stringify(record, null, 2), 'utf8');
}

function scanInstalled(
  catalog,
  root = installRootDir(),
  legacyRoot = legacyInstallRootDir(),
) {
  const found = {};
  for (const app of catalog) {
    const primary = fs.existsSync(root) ? readInstallRecord(app.id, root) : null;
    if (primary?.url) {
      found[app.id] = {
        bundleID: app.id,
        name: primary.name || app.name,
        version: primary.version || '?',
        url: primary.url,
        installRoot: root,
        legacy: false,
      };
      continue;
    }
    if (!legacyRoot || path.resolve(legacyRoot) === path.resolve(root)) continue;
    const legacy = fs.existsSync(legacyRoot) ? readInstallRecord(app.id, legacyRoot) : null;
    if (legacy?.url) {
      found[app.id] = {
        bundleID: app.id,
        name: legacy.name || app.name,
        version: legacy.version || '?',
        url: legacy.url,
        installRoot: legacyRoot,
        legacy: true,
      };
    }
  }
  return found;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableFsError(err) {
  const code = err && err.code;
  return (
    code === 'EBUSY' ||
    code === 'EPERM' ||
    code === 'EACCES' ||
    code === 'ENOTEMPTY' ||
    code === 'EMFILE'
  );
}

/**
 * Delete an install tree with original-fs. Electron's patched fs treats
 * `*.asar` as a directory, so recursive `fs.rmSync` rmdirs the archive file
 * (Linux: ENOTDIR; Windows: EBUSY) and can leave a half-deleted app.
 */
async function removeTree(dir, { retries = 10 } = {}) {
  const { rawFs } = require('./unzip');
  const rfs = rawFs();
  if (!dir) return;
  let lastErr = null;
  for (let attempt = 0; attempt < retries; attempt += 1) {
    try {
      if (!rfs.existsSync(dir)) return;
      rfs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      if (!rfs.existsSync(dir)) return;
    } catch (err) {
      lastErr = err;
      if (err.code === 'ENOENT') return;
      if (!isRetryableFsError(err)) throw err;
    }
    await delay(120 * (attempt + 1));
  }
  if (!rfs.existsSync(dir)) return;
  const detail = lastErr ? lastErr.message : dir;
  const err = new Error(
    `Složka je zamčená (soubor používá jiný proces): ${detail}. Zavři aplikaci a zkus to znovu.`,
  );
  err.code = (lastErr && lastErr.code) || 'EBUSY';
  throw err;
}

/**
 * Stop processes whose executable lives under `dir` so an update can replace files.
 * Same-user catalog apps only; failures are ignored (caller retries the delete).
 */
async function stopProcessesUnder(dir) {
  if (process.platform !== 'win32' || !dir) return;
  const { psQuote } = require('./elevate');
  const resolved = path.resolve(dir);
  const script = [
    `$root = ${psQuote(resolved)}`,
    `$prefix = $root.TrimEnd('\\') + '\\'`,
    'Get-CimInstance Win32_Process | ForEach-Object {',
    '  $p = $_.ExecutablePath',
    '  if (-not $p) { return }',
    '  if ($p.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) -or $p.Equals($root, [StringComparison]::OrdinalIgnoreCase)) {',
    '    try { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } catch {}',
    '  }',
    '}',
  ].join('\n');
  await new Promise((resolve) => {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-Command', script],
      { windowsHide: true, env: cleanProcessEnv() },
    );
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      resolve();
    }, 20000);
    child.on('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    child.on('error', () => {
      clearTimeout(timer);
      resolve();
    });
  });
  await delay(400);
}

async function removeLegacyApp(id, legacyRoot = legacyInstallRootDir()) {
  if (!legacyRoot || !id) return;
  let dir;
  try {
    dir = appDir(id, legacyRoot);
  } catch {
    return;
  }
  const { rawFs } = require('./unzip');
  if (rawFs().existsSync(dir)) {
    await stopProcessesUnder(dir);
    await removeTree(dir);
  }
}

async function placeInstalledTree(stageDir, destDir, root) {
  assertPathInside(destDir, root);
  const { rawFs } = require('./unzip');
  const rfs = rawFs();
  if (needsElevation(root)) {
    await stopProcessesUnder(destDir);
    await elevateReplaceDirectory(stageDir, destDir);
    return { elevated: true, root };
  }
  ensureInstallRoot(root);
  await stopProcessesUnder(destDir);
  const backup = `${destDir}.__replacing`;
  if (rfs.existsSync(backup)) {
    await removeTree(backup);
  }
  let moved = false;
  if (rfs.existsSync(destDir)) {
    try {
      rfs.renameSync(destDir, backup);
      moved = true;
    } catch {
      await removeTree(destDir);
    }
  }
  try {
    rfs.mkdirSync(destDir, { recursive: true });
    copyTree(stageDir, destDir);
  } catch (err) {
    try {
      await removeTree(destDir);
    } catch {
      /* ignore */
    }
    if (moved && rfs.existsSync(backup) && !rfs.existsSync(destDir)) {
      try {
        rfs.renameSync(backup, destDir);
      } catch {
        /* ignore */
      }
    }
    throw err;
  }
  if (moved) {
    try {
      await removeTree(backup);
    } catch {
      /* leftover backup is cleaned on the next update */
    }
  }
  return { elevated: false, root };
}

async function installAsset({
  id,
  name,
  assetURL,
  assetName,
  sha256,
  version,
  exeNames = [],
  extraHosts = [],
  onProgress = () => {},
  root = installRootDir(),
  legacyRoot = legacyInstallRootDir(),
  allowAppDataFallback = true,
}) {
  if (!sha256) {
    throw new Error('Release postrádá SHA-256. Bez ověření hash instalaci odmítám.');
  }
  assertAllowedUrl(assetURL, 'asset', extraHosts);
  assertSafeAssetName(assetName);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'seznam-aplikaci-'));
  try {
    const packagePath = path.join(work, assetName);
    onProgress('Stahuji…', 0);
    await downloadToFile(assetURL, packagePath, extraHosts);
    onProgress('Ověřuji SHA-256…', 0.9);
    const actual = await sha256File(packagePath);
    requireMatchingSha256(actual, sha256, assetName);

    let installRoot = root;
    const stage = path.join(work, 'stage');
    fs.mkdirSync(stage, { recursive: true });

    const lower = assetName.toLowerCase();
    let exeRel = null;
    let kind = 'portable';
    let needsLaunchInstaller = false;

    if (lower.endsWith('.zip')) {
      onProgress(
        needsElevation(installRoot) ? 'Připravuji instalaci (UAC)…' : 'Rozbaluji…',
        0.95,
      );
      const unpack = path.join(work, 'unpack');
      await extractZip(packagePath, unpack);
      copyTree(unpack, stage);
      const exe = findMainExecutable(stage, exeNames);
      if (!exe) {
        throw new Error('V balíčku není spustitelný .exe.');
      }
      exeRel = path.relative(stage, exe);
    } else if (lower.endsWith('.exe') || lower.endsWith('.msi')) {
      const copied = path.join(stage, assetName);
      fs.copyFileSync(packagePath, copied);
      exeRel = assetName;
      kind = lower.endsWith('.msi') ? 'msi' : 'installer-or-portable-exe';
      needsLaunchInstaller = /setup|nsis|installer/i.test(assetName) || lower.endsWith('.msi');
      onProgress(
        needsElevation(installRoot) ? 'Zapisuji do Program Files (UAC)…' : 'Instaluji…',
        0.95,
      );
    } else {
      throw new Error('Nepodporovaný typ balíčku.');
    }

    writeInstallRecord(stage, {
      id,
      name,
      version,
      exe: exeRel,
      installedAt: new Date().toISOString(),
      kind,
    });

    let dest = appDir(id, installRoot);
    let usedFallback = false;
    let fallbackReason = null;
    if (needsElevation(installRoot) && lower.endsWith('.zip')) {
      onProgress('Čekám na UAC (Program Files)…', 0.97);
    }
    try {
      await placeInstalledTree(stage, dest, installRoot);
      if (installRoot !== legacyRoot) {
        await removeLegacyApp(id, legacyRoot);
      }
    } catch (err) {
      const canFallback =
        allowAppDataFallback &&
        needsElevation(installRoot) &&
        legacyRoot &&
        path.resolve(legacyRoot) !== path.resolve(installRoot);
      if (!canFallback) throw err;
      fallbackReason = err && err.message ? String(err.message) : String(err);
      onProgress('Program Files selhalo — instaluji do AppData…', 0.98);
      installRoot = legacyRoot;
      dest = appDir(id, installRoot);
      await placeInstalledTree(stage, dest, installRoot);
      usedFallback = true;
    }

    return {
      bundleID: id,
      name,
      version,
      url: path.join(dest, exeRel),
      installRoot,
      needsLaunchInstaller,
      usedAppDataFallback: usedFallback,
      fallbackReason,
    };
  } finally {
    try {
      await removeTree(work);
    } catch {
      /* ignore */
    }
  }
}

/**
 * Copy extracted package trees with original-fs. Electron's patched fs treats
 * `*.asar` as directories — readdir/copy then throws ENOENT / Invalid package
 * (QR Text Generator and other Electron apps).
 */
function copyTree(src, dest) {
  const { rawFs } = require('./unzip');
  const rfs = rawFs();
  const realSrc = rfs.realpathSync(src);
  const entries = rfs.readdirSync(src, { withFileTypes: true });
  rfs.mkdirSync(dest, { recursive: true });
  for (const ent of entries) {
    const from = path.join(src, ent.name);
    const to = path.join(dest, ent.name);
    assertPathInside(from, realSrc);
    assertPathInside(to, dest);
    if (ent.isSymbolicLink()) {
      throw new Error(`Balíček obsahuje symlink (zakázáno): ${ent.name}`);
    }
    // Always copy *.asar as an opaque file (never recurse into virtual asar FS).
    if (ent.name.toLowerCase().endsWith('.asar')) {
      rfs.copyFileSync(from, to);
      continue;
    }
    if (ent.isDirectory()) {
      copyTree(from, to);
    } else {
      rfs.copyFileSync(from, to);
    }
  }
}

function openInstalled(exePath, roots = allowedRoots()) {
  assertInsideAny(exePath, roots);
  if (!fs.existsSync(exePath)) {
    throw new Error('Aplikace už na disku není.');
  }
  const child = spawn(exePath, [], {
    detached: true,
    stdio: 'ignore',
    cwd: path.dirname(exePath),
    env: cleanProcessEnv(),
    windowsHide: false,
  });
  child.unref();
}

function clearZoneIdentifier(filePath) {
  if (process.platform !== 'win32' || !filePath) return;
  try {
    fs.unlinkSync(`${filePath}:Zone.Identifier`);
  } catch {
    /* no Mark-of-the-Web or ADS unsupported */
  }
}

/**
 * Copy installer out of %TEMP% — CreateProcess on freshly downloaded Temp exes
 * often returns EACCES (Defender / MOTW / Attachment Execution).
 */
function stageUpdateExecutable(exePath) {
  const base =
    process.env.LOCALAPPDATA || path.join(require('os').homedir(), 'AppData', 'Local');
  const dir = path.join(base, 'SeznamAplikaci', 'pending-update');
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, path.basename(exePath));
  fs.copyFileSync(exePath, dest);
  clearZoneIdentifier(dest);
  return dest;
}

/**
 * Launch a downloaded .exe. On Windows use PowerShell Start-Process (ShellExecute)
 * instead of spawn(exe) — Node CreateProcess on Temp downloads hits EACCES.
 * Returns a Promise that resolves once the launcher process has started.
 */
function spawnDetached(exePath) {
  if (!exePath || !fs.existsSync(exePath)) {
    return Promise.reject(new Error('Spouštěný soubor neexistuje.'));
  }
  if (process.platform !== 'win32') {
    return new Promise((resolve, reject) => {
      const child = spawn(exePath, [], {
        detached: true,
        stdio: 'ignore',
        cwd: path.dirname(exePath),
        env: cleanProcessEnv(),
      });
      child.on('error', reject);
      child.on('spawn', () => {
        child.unref();
        resolve();
      });
    });
  }

  clearZoneIdentifier(exePath);
  let target = exePath;
  try {
    target = stageUpdateExecutable(exePath);
  } catch {
    target = exePath;
  }

  const { psQuote } = require('./elevate');
  return new Promise((resolve, reject) => {
    const child = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-WindowStyle',
        'Hidden',
        '-Command',
        `Start-Process -FilePath ${psQuote(target)}`,
      ],
      {
        stdio: 'ignore',
        windowsHide: true,
        env: cleanProcessEnv(),
      },
    );
    child.on('error', (err) => {
      reject(new Error(`Nelze spustit instalátor (${path.basename(target)}): ${err.message}`));
    });
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else {
        reject(new Error(`Spuštění instalátoru selhalo (kód ${code}).`));
      }
    });
  });
}

function launchSetup(exePath, roots = allowedRoots()) {
  assertInsideAny(exePath, roots);
  return spawnDetached(exePath);
}

async function trashDir(dir, root = installRootDir()) {
  assertPathInside(dir, root);
  if (dir === root || path.resolve(dir) === path.resolve(root)) {
    throw new Error('Nelze smazat kořen instalační složky.');
  }
  if (!fs.existsSync(dir)) return;
  await stopProcessesUnder(dir);
  if (needsElevation(root)) {
    await elevateRemoveDirectory(dir);
    return;
  }
  await removeTree(dir);
}

const LAUNCHER_ID = APP_ID;

module.exports = {
  appDir,
  allowedRoots,
  assertInsideAny,
  readInstallRecord,
  writeInstallRecord,
  scanInstalled,
  removeLegacyApp,
  installAsset,
  copyTree,
  removeTree,
  placeInstalledTree,
  stopProcessesUnder,
  openInstalled,
  launchSetup,
  trashDir,
  spawnDetached,
  LAUNCHER_ID,
};
