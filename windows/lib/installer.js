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

function removeLegacyApp(id, legacyRoot = legacyInstallRootDir()) {
  if (!legacyRoot || !id) return;
  let dir;
  try {
    dir = appDir(id, legacyRoot);
  } catch {
    return;
  }
  if (fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function placeInstalledTree(stageDir, destDir, root) {
  assertPathInside(destDir, root);
  if (needsElevation(root)) {
    await elevateReplaceDirectory(stageDir, destDir);
    return { elevated: true, root };
  }
  ensureInstallRoot(root);
  if (fs.existsSync(destDir)) {
    fs.rmSync(destDir, { recursive: true, force: true });
  }
  fs.mkdirSync(destDir, { recursive: true });
  copyTree(stageDir, destDir);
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
    if (needsElevation(installRoot) && lower.endsWith('.zip')) {
      onProgress('Čekám na UAC (Program Files)…', 0.97);
    }
    try {
      await placeInstalledTree(stage, dest, installRoot);
      if (installRoot !== legacyRoot) {
        removeLegacyApp(id, legacyRoot);
      }
    } catch (err) {
      const canFallback =
        allowAppDataFallback &&
        needsElevation(installRoot) &&
        legacyRoot &&
        path.resolve(legacyRoot) !== path.resolve(installRoot);
      if (!canFallback) throw err;
      onProgress('UAC selhalo — instaluji do AppData…', 0.98);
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
    };
  } finally {
    try {
      const { rawFs } = require('./unzip');
      rawFs().rmSync(work, { recursive: true, force: true });
    } catch {
      try {
        fs.rmSync(work, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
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
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        env: cleanProcessEnv(),
      },
    );
    child.on('error', (err) => {
      reject(new Error(`Nelze spustit instalátor (${path.basename(target)}): ${err.message}`));
    });
    child.on('spawn', () => {
      child.unref();
      resolve();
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
  if (needsElevation(root)) {
    await elevateRemoveDirectory(dir);
    return;
  }
  fs.rmSync(dir, { recursive: true, force: true });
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
  openInstalled,
  launchSetup,
  trashDir,
  spawnDetached,
  LAUNCHER_ID,
};
