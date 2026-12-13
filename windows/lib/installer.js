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
  assertPathInside,
  findMainExecutable,
  cleanProcessEnv,
  APP_ID,
} = require('./security');
const { downloadToFile } = require('./github');
const { extractZip } = require('./unzip');
const { ensureInstallRoot } = require('./settings');

function appDir(id, root = installRootDir()) {
  if (!id || /[\\/\0]/.test(id) || id.includes('..')) {
    throw new Error('Neplatné id aplikace.');
  }
  const dir = path.join(root, id);
  assertPathInside(dir, root);
  return dir;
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
      return { ...rec, url: exe, dir };
    }
    if (rec.exe) return { ...rec, url: null, dir };
    return { ...rec, url: null, dir };
  } catch {
    return null;
  }
}

function writeInstallRecord(dir, record) {
  assertPathInside(dir, installRootDir());
  const file = path.join(dir, 'install.json');
  assertPathInside(file, dir);
  fs.writeFileSync(file, JSON.stringify(record, null, 2), 'utf8');
}

function scanInstalled(catalog, root = installRootDir()) {
  const found = {};
  if (!fs.existsSync(root)) return found;
  for (const app of catalog) {
    const rec = readInstallRecord(app.id, root);
    if (rec?.url) {
      found[app.id] = {
        bundleID: app.id,
        name: rec.name || app.name,
        version: rec.version || '?',
        url: rec.url,
      };
    }
  }
  return found;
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

    const dest = appDir(id, ensureInstallRoot(root));
    if (fs.existsSync(dest)) {
      fs.rmSync(dest, { recursive: true, force: true });
    }
    fs.mkdirSync(dest, { recursive: true });
    assertPathInside(dest, root);

    const lower = assetName.toLowerCase();
    let exeRel = null;
    if (lower.endsWith('.zip')) {
      onProgress('Rozbaluji…', 0.95);
      const unpack = path.join(work, 'unpack');
      await extractZip(packagePath, unpack);
      copyTree(unpack, dest);
      const exe = findMainExecutable(dest, exeNames);
      if (!exe) {
        throw new Error('V balíčku není spustitelný .exe.');
      }
      exeRel = path.relative(dest, exe);
    } else if (lower.endsWith('.exe') || lower.endsWith('.msi')) {
      const copied = path.join(dest, assetName);
      fs.copyFileSync(packagePath, copied);
      exeRel = assetName;
      writeInstallRecord(dest, {
        id,
        name,
        version,
        exe: exeRel,
        installedAt: new Date().toISOString(),
        kind: lower.endsWith('.msi') ? 'msi' : 'installer-or-portable-exe',
      });
      return {
        bundleID: id,
        name,
        version,
        url: copied,
        needsLaunchInstaller: /setup|nsis|installer/i.test(assetName) || lower.endsWith('.msi'),
      };
    } else {
      throw new Error('Nepodporovaný typ balíčku.');
    }

    writeInstallRecord(dest, {
      id,
      name,
      version,
      exe: exeRel,
      installedAt: new Date().toISOString(),
      kind: 'portable',
    });
    return {
      bundleID: id,
      name,
      version,
      url: path.join(dest, exeRel),
      needsLaunchInstaller: false,
    };
  } finally {
    try {
      fs.rmSync(work, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

function copyTree(src, dest) {
  const realSrc = fs.realpathSync(src);
  const entries = fs.readdirSync(src, { withFileTypes: true });
  fs.mkdirSync(dest, { recursive: true });
  for (const ent of entries) {
    const from = path.join(src, ent.name);
    const to = path.join(dest, ent.name);
    assertPathInside(from, realSrc);
    assertPathInside(to, dest);
    if (ent.isSymbolicLink()) {
      throw new Error(`Balíček obsahuje symlink (zakázáno): ${ent.name}`);
    }
    if (ent.isDirectory()) {
      copyTree(from, to);
    } else {
      fs.copyFileSync(from, to);
    }
  }
}

function openInstalled(exePath, root = installRootDir()) {
  assertPathInside(exePath, root);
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

function spawnDetached(exePath) {
  if (!exePath || !fs.existsSync(exePath)) {
    throw new Error('Spouštěný soubor neexistuje.');
  }
  const child = spawn(exePath, [], {
    detached: true,
    stdio: 'ignore',
    cwd: path.dirname(exePath),
    env: cleanProcessEnv(),
    windowsHide: false,
    shell: false,
  });
  child.unref();
}

function launchSetup(exePath, root = installRootDir()) {
  assertPathInside(exePath, root);
  spawnDetached(exePath);
}

function trashDir(dir, root = installRootDir()) {
  assertPathInside(dir, root);
  if (dir === root) {
    throw new Error('Nelze smazat kořen instalační složky.');
  }
  fs.rmSync(dir, { recursive: true, force: true });
}

const LAUNCHER_ID = APP_ID;

module.exports = {
  appDir,
  readInstallRecord,
  writeInstallRecord,
  scanInstalled,
  installAsset,
  copyTree,
  openInstalled,
  launchSetup,
  trashDir,
  spawnDetached,
  LAUNCHER_ID,
};
