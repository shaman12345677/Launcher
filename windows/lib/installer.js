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
  isInstallerPackage,
  APP_ID,
} = require('./security');
const { downloadToFile } = require('./github');
const { extractZip } = require('./unzip');
const { ensureInstallRoot } = require('./settings');
const {
  needsElevation,
  isUnderProgramFiles,
  elevateReplaceDirectory,
  elevateRemoveDirectory,
  ensureUserWritableInstallRoot,
  registerUserUninstall,
  unregisterUserUninstall,
  estimatedSizeKb,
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
    if (rec.launchPath && path.isAbsolute(rec.launchPath) && fs.existsSync(rec.launchPath)) {
      return { ...rec, url: rec.launchPath, dir, installRoot: root };
    }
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
  unregisterUserUninstall(id);
}

async function placeInstalledTree(stageDir, destDir, root, arp = null) {
  assertPathInside(destDir, root);
  const { rawFs } = require('./unzip');
  const rfs = rawFs();
  if (needsElevation(root)) {
    await stopProcessesUnder(destDir);
    await elevateReplaceDirectory(stageDir, destDir, arp);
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
    if (needsElevation(installRoot)) {
      onProgress('Připravuji složku v Program Files…', 0.93);
      try {
        await ensureUserWritableInstallRoot(installRoot);
      } catch (err) {
        if (!allowAppDataFallback) throw err;
      }
    }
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
      needsLaunchInstaller = isInstallerPackage(copied) || lower.endsWith('.msi');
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
    const arpBase = {
      appId: id,
      name,
      version,
      exePath: path.join(dest, exeRel),
    };
    if (needsElevation(installRoot)) {
      onProgress('Čekám na UAC (Program Files)…', 0.97);
    } else if (process.platform === 'win32' && isUnderProgramFiles(installRoot)) {
      onProgress('Instaluji do Program Files…', 0.97);
    }
    try {
      await placeInstalledTree(stage, dest, installRoot, {
        ...arpBase,
        exePath: path.join(dest, exeRel),
      });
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

    let launchPath = path.join(dest, exeRel);
    if (needsLaunchInstaller) {
      onProgress('Spouštím instalátor…', 0.99);
      await runWindowsInstaller(launchPath);
      const resolved = await resolveInstalledAppExe({
        name,
        exeNames,
        installDir: dest,
      });
      if (resolved) {
        launchPath = resolved;
        const inside = (() => {
          try {
            assertPathInside(resolved, dest);
            return true;
          } catch {
            return false;
          }
        })();
        writeInstallRecord(dest, {
          id,
          name,
          version,
          exe: inside ? path.relative(dest, resolved) : exeRel,
          launchPath: resolved,
          installedAt: new Date().toISOString(),
          kind,
        });
      }
    }

    if (launchPath && fs.existsSync(launchPath) && !isInstallerPackage(launchPath)) {
      try {
        await ensureDesktopShortcut({ name, exePath: launchPath });
      } catch {
        /* shortcut is optional */
      }
    }

    const arp = {
      appId: id,
      name,
      version,
      installDir: dest,
      exePath: launchPath && fs.existsSync(launchPath) ? launchPath : path.join(dest, exeRel),
      estimatedSizeKb: estimatedSizeKb(dest),
    };
    try {
      if (needsElevation(installRoot)) {
        // HKLM zápis už proběhl v elevateReplaceDirectory.
      } else {
        await registerUserUninstall(arp);
      }
    } catch {
      /* seznam aplikací ve Windows je doplněk, instalace už je na disku */
    }

    return {
      bundleID: id,
      name,
      version,
      url: launchPath,
      installRoot,
      needsLaunchInstaller: false,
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

function clearZoneIdentifierTree(dir) {
  if (process.platform !== 'win32' || !dir) return;
  const { rawFs } = require('./unzip');
  const rfs = rawFs();
  const stack = [dir];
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
      if (ent.name.toLowerCase().endsWith('.asar')) {
        clearZoneIdentifier(full);
        continue;
      }
      if (ent.isDirectory()) {
        stack.push(full);
        continue;
      }
      clearZoneIdentifier(full);
    }
  }
}

function openInstalled(exePath, roots = allowedRoots()) {
  const extra = path.dirname(exePath);
  const allRoots = Array.isArray(roots) ? [...roots, extra] : [roots, extra];
  assertInsideAny(exePath, allRoots);
  if (!fs.existsSync(exePath)) {
    throw new Error('Aplikace už na disku není.');
  }
  if (isInstallerPackage(exePath)) {
    throw new Error('Tenhle soubor je instalátor, ne aplikace.');
  }
  clearZoneIdentifier(exePath);
  try {
    clearZoneIdentifierTree(path.dirname(exePath));
  } catch {
    /* ignore */
  }
  if (process.platform === 'win32') {
    try {
      const electron = require('electron');
      if (electron?.shell?.openPath) {
        Promise.resolve(electron.shell.openPath(exePath)).catch(() => {});
        return;
      }
    } catch {
      /* node tests */
    }
    const { psQuote } = require('./elevate');
    const child = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-WindowStyle',
        'Hidden',
        '-Command',
        `Start-Process -FilePath ${psQuote(exePath)} -WorkingDirectory ${psQuote(path.dirname(exePath))}`,
      ],
      {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        env: cleanProcessEnv(),
      },
    );
    child.unref();
    return;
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

function runPowerShell(command, { timeoutMs = 120000 } = {}) {
  const { writePowerShellFile, elevateWorkDir } = require('./elevate');
  const script = path.join(elevateWorkDir(), `run-${Date.now()}-${Math.random().toString(16).slice(2)}.ps1`);
  writePowerShellFile(script, command);
  return new Promise((resolve, reject) => {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script],
      { windowsHide: true, env: cleanProcessEnv(), stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let stdout = '';
    child.stdout?.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      reject(new Error('PowerShell timeout.'));
    }, timeoutMs);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      try {
        fs.unlinkSync(script);
      } catch {
        /* ignore */
      }
      if (code === 0) resolve(stdout.trim());
      else reject(new Error(stdout.trim() || `PowerShell kód ${code}`));
    });
  });
}

async function runWindowsInstaller(exePath) {
  if (process.platform !== 'win32') return;
  clearZoneIdentifier(exePath);
  const { psQuote } = require('./elevate');
  const lower = path.basename(exePath).toLowerCase();
  const silent = lower.endsWith('.msi')
    ? ''
    : isWindowsInstallerInno(exePath)
      ? "-ArgumentList '/VERYSILENT','/NORESTART'"
      : "-ArgumentList '/S'";
  try {
    await runPowerShell(
      `Start-Process -FilePath ${psQuote(exePath)} ${silent} -Wait`,
      { timeoutMs: 300000 },
    );
  } catch {
    await runPowerShell(`Start-Process -FilePath ${psQuote(exePath)} -Wait`, { timeoutMs: 300000 });
  }
}

function isWindowsInstallerInno(filePath) {
  try {
    const { rawFs } = require('./unzip');
    const rfs = rawFs();
    const st = rfs.statSync(filePath);
    const len = Math.min(st.size, 1024 * 1024);
    const buf = Buffer.alloc(len);
    const fd = rfs.openSync(filePath, 'r');
    rfs.readSync(fd, buf, 0, len, 0);
    rfs.closeSync(fd);
    return buf.includes(Buffer.from('Inno Setup'));
  } catch {
    return false;
  }
}

async function shortcutTarget(lnkPath) {
  if (process.platform !== 'win32' || !lnkPath || !fs.existsSync(lnkPath)) return null;
  const { psQuote } = require('./elevate');
  try {
    const target = await runPowerShell(
      `$s = (New-Object -ComObject WScript.Shell).CreateShortcut(${psQuote(lnkPath)}); Write-Output $s.TargetPath`,
      { timeoutMs: 15000 },
    );
    return target && fs.existsSync(target) ? target : null;
  } catch {
    return null;
  }
}

function desktopDirCandidates() {
  const home = os.homedir();
  return [
    path.join(home, 'Desktop'),
    path.join(home, 'Plocha'),
    process.env.USERPROFILE ? path.join(process.env.USERPROFILE, 'Desktop') : null,
    process.env.USERPROFILE ? path.join(process.env.USERPROFILE, 'OneDrive', 'Desktop') : null,
    process.env.USERPROFILE ? path.join(process.env.USERPROFILE, 'OneDrive', 'Plocha') : null,
  ].filter(Boolean);
}

async function resolveDesktopDir() {
  if (process.platform !== 'win32') return desktopDirCandidates()[0];
  try {
    const dir = await runPowerShell("[Environment]::GetFolderPath('Desktop')", { timeoutMs: 10000 });
    if (dir) return dir;
  } catch {
    /* fallback */
  }
  return desktopDirCandidates().find((d) => fs.existsSync(d)) || desktopDirCandidates()[0];
}

function safeShortcutName(name) {
  return String(name || 'Aplikace')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim() || 'Aplikace';
}

async function findAppShortcut(name) {
  const lnkName = `${safeShortcutName(name)}.lnk`;
  const dirs = desktopDirCandidates();
  try {
    dirs.unshift(await resolveDesktopDir());
  } catch {
    /* ignore */
  }
  const startMenu = process.env.APPDATA
    ? path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs')
    : null;
  if (startMenu) dirs.push(startMenu);
  for (const dir of dirs) {
    if (!dir) continue;
    const lnk = path.join(dir, lnkName);
    const target = await shortcutTarget(lnk);
    if (target && !isInstallerPackage(target)) return target;
  }
  return null;
}

async function resolveInstalledAppExe({ name, exeNames = [], installDir }) {
  if (installDir && fs.existsSync(installDir)) {
    const local = findMainExecutable(installDir, exeNames);
    if (local && !isInstallerPackage(local)) return local;
  }
  const fromShortcut = await findAppShortcut(name);
  if (fromShortcut) return fromShortcut;
  const guesses = [];
  const localApp = process.env.LOCALAPPDATA;
  const pf = process.env.ProgramW6432 || process.env.PROGRAMFILES;
  for (const exeName of exeNames) {
    if (localApp) {
      guesses.push(path.join(localApp, 'Programs', name, exeName));
      guesses.push(path.join(localApp, name, exeName));
    }
    if (pf) guesses.push(path.join(pf, name, exeName));
  }
  for (const candidate of guesses) {
    if (fs.existsSync(candidate) && !isInstallerPackage(candidate)) return candidate;
  }
  return null;
}

async function ensureDesktopShortcut({ name, exePath }) {
  if (process.platform !== 'win32' || !exePath || !fs.existsSync(exePath)) return false;
  if (isInstallerPackage(exePath)) return false;
  const desktop = await resolveDesktopDir();
  if (!desktop) return false;
  fs.mkdirSync(desktop, { recursive: true });
  const lnk = path.join(desktop, `${safeShortcutName(name)}.lnk`);
  if (fs.existsSync(lnk)) {
    const existing = await shortcutTarget(lnk);
    if (existing) return false;
  }
  const { psQuote } = require('./elevate');
  await runPowerShell(
    [
      `$desktop = ${psQuote(desktop)}`,
      `$lnk = Join-Path $desktop ${psQuote(`${safeShortcutName(name)}.lnk`)}`,
      'if (Test-Path -LiteralPath $lnk) { exit 0 }',
      '$s = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)',
      `$s.TargetPath = ${psQuote(exePath)}`,
      `$s.WorkingDirectory = ${psQuote(path.dirname(exePath))}`,
      `$s.IconLocation = ${psQuote(`${exePath},0`)}`,
      '$s.Save()',
    ].join('\n'),
    { timeoutMs: 15000 },
  );
  return true;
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

/** Doplní EstimatedSize u už nainstalovaných katalogových app (starší zápisy ho neměly). */
async function refreshUninstallEntries(found) {
  if (process.platform !== 'win32' || !found) return;
  for (const rec of Object.values(found)) {
    if (!rec?.bundleID || !rec.installRoot) continue;
    const dest = appDir(rec.bundleID, rec.installRoot);
    if (!fs.existsSync(dest)) continue;
    try {
      await registerUserUninstall({
        appId: rec.bundleID,
        name: rec.name,
        version: rec.version,
        installDir: dest,
        exePath: rec.url && fs.existsSync(rec.url) ? rec.url : dest,
        estimatedSizeKb: estimatedSizeKb(dest),
      });
    } catch {
      /* seznam aplikací ve Windows je doplněk */
    }
  }
}

async function trashDir(dir, root = installRootDir()) {
  assertPathInside(dir, root);
  if (dir === root || path.resolve(dir) === path.resolve(root)) {
    throw new Error('Nelze smazat kořen instalační složky.');
  }
  if (!fs.existsSync(dir)) return;
  await stopProcessesUnder(dir);
  const appId = path.basename(dir);
  if (needsElevation(root)) {
    await elevateRemoveDirectory(dir, appId);
    return;
  }
  await removeTree(dir);
  unregisterUserUninstall(appId);
}

const LAUNCHER_ID = APP_ID;

module.exports = {
  appDir,
  allowedRoots,
  assertInsideAny,
  readInstallRecord,
  writeInstallRecord,
  scanInstalled,
  refreshUninstallEntries,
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
  ensureDesktopShortcut,
  resolveInstalledAppExe,
  LAUNCHER_ID,
};
