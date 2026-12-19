'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { cleanProcessEnv } = require('./security');
const { rawFs } = require('./unzip');

function psQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function programFilesCandidates() {
  return [
    process.env.ProgramW6432,
    process.env.PROGRAMFILES,
    process.env['ProgramFiles(x86)'],
    'C:\\Program Files',
    'C:\\Program Files (x86)',
  ].filter(Boolean);
}

function isUnderProgramFiles(targetPath) {
  const resolved = path.resolve(targetPath);
  return programFilesCandidates().some((pf) => {
    const root = path.resolve(pf);
    return resolved === root || resolved.startsWith(root + path.sep);
  });
}

function canWriteDir(dir) {
  if (!dir) return false;
  const probe = path.join(dir, `.write-${process.pid}-${Date.now()}`);
  let createdDir = false;
  try {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
      createdDir = true;
    }
    fs.writeFileSync(probe, '1');
    fs.unlinkSync(probe);
    return true;
  } catch {
    try {
      fs.unlinkSync(probe);
    } catch {
      /* ignore */
    }
    if (createdDir) {
      try {
        fs.rmdirSync(dir);
      } catch {
        /* ignore */
      }
    }
    return false;
  }
}

function needsElevation(targetPath) {
  if (process.platform !== 'win32' || !isUnderProgramFiles(targetPath)) return false;
  return !canWriteDir(targetPath);
}

function grantCurrentUserModifyScript(root) {
  return `
$root = ${psQuote(root)}
$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if (-not (Test-Path -LiteralPath $root)) {
  New-Item -ItemType Directory -Force -Path $root | Out-Null
}
& icacls.exe $root /grant "*$($sid):(OI)(CI)M" /T | Out-Null
if ($LASTEXITCODE -ne 0) {
  throw "Nelze nastavit práva zápisu na $root (icacls $LASTEXITCODE)."
}
`;
}

async function ensureUserWritableInstallRoot(root) {
  if (process.platform !== 'win32' || !root) return;
  if (canWriteDir(root)) return;
  if (!isUnderProgramFiles(root)) {
    throw new Error(`Nelze zapisovat do ${root}.`);
  }
  await runElevatedPowerShell(grantCurrentUserModifyScript(root));
  if (!canWriteDir(root)) {
    throw new Error('Složka Program Files\\SeznamAplikaci pořád není zapisovatelná.');
  }
}

function elevateWorkDir() {
  const base =
    process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const dir = path.join(base, 'SeznamAplikaci', 'elevate');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Windows PowerShell 5.1 reads a UTF-8 script without BOM as the system ANSI
 * code page. Paths like C:\Users\Tomáš Samek\... then break and elevation
 * fails even after the user accepts UAC.
 */
function writePowerShellFile(filePath, body) {
  fs.writeFileSync(filePath, `\uFEFF${String(body)}`, 'utf8');
}

/**
 * Run a PowerShell body elevated via ProcessStartInfo Verb=runas.
 * Nested `Start-Process -Verb RunAs` from a hidden powershell often never
 * shows the UAC prompt and fails silently — .NET Start + UseShellExecute is reliable.
 */
function runElevatedPowerShell(scriptBody) {
  if (process.platform !== 'win32') {
    return Promise.reject(new Error('Elevace je jen na Windows.'));
  }
  const stamp = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const work = elevateWorkDir();
  const scriptPath = path.join(work, `elev-${stamp}.ps1`);
  const resultPath = path.join(work, `elev-${stamp}.result`);
  const launcherPath = path.join(work, `elev-${stamp}-launch.ps1`);

  const full = `$ErrorActionPreference = 'Stop'
try {
${scriptBody}
  'OK' | Set-Content -LiteralPath ${psQuote(resultPath)} -Encoding utf8
  exit 0
} catch {
  ($_ | Out-String) | Set-Content -LiteralPath ${psQuote(resultPath)} -Encoding utf8
  exit 1
}
`;
  writePowerShellFile(scriptPath, full);

  // Separate launcher so the elevated process is clearly requesting admin.
  const launcher = `$ErrorActionPreference = 'Stop'
$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = 'powershell.exe'
$psi.Arguments = '-NoProfile -ExecutionPolicy Bypass -File ${psQuote(scriptPath)}'
$psi.Verb = 'runas'
$psi.UseShellExecute = $true
try {
  $p = [System.Diagnostics.Process]::Start($psi)
  if ($null -eq $p) {
    'UAC_NO_PROCESS' | Set-Content -LiteralPath ${psQuote(resultPath)} -Encoding utf8
    exit 1
  }
  $p.WaitForExit()
  exit $p.ExitCode
} catch {
  $msg = ($_ | Out-String)
  if ($msg -match 'canceled|cancelled|zruš|zamítnul|The operation was canceled') {
    'UAC_CANCELLED' | Set-Content -LiteralPath ${psQuote(resultPath)} -Encoding utf8
  } else {
    $msg | Set-Content -LiteralPath ${psQuote(resultPath)} -Encoding utf8
  }
  exit 1
}
`;
  writePowerShellFile(launcherPath, launcher);

  return new Promise((resolve, reject) => {
    // Visible-enough host: windowsHide false so ShellExecute/UAC can attach.
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', launcherPath],
      {
        windowsHide: false,
        env: cleanProcessEnv(),
      },
    );
    child.on('error', (err) => {
      cleanup();
      reject(err);
    });
    child.on('exit', (code) => {
      let result = '';
      try {
        result = fs.readFileSync(resultPath, 'utf8').trim();
      } catch {
        /* ignore */
      }
      cleanup();
      if (code === 0 && result === 'OK') {
        resolve();
        return;
      }
      if (result === 'UAC_CANCELLED' || result === 'UAC_NO_PROCESS' || !result) {
        reject(
          new Error(
            'Windows neukázal nebo nepotvrdil UAC pro zápis do Program Files. ' +
              'Zkus znovu a v dialogu UAC zvol Ano. Když UAC nepřijde, nainstaluju do AppData.',
          ),
        );
        return;
      }
      reject(new Error(result === 'OK' ? `Elevovaný zápis selhal (kód ${code}).` : result));
    });

    function cleanup() {
      for (const p of [scriptPath, resultPath, launcherPath]) {
        try {
          fs.unlinkSync(p);
        } catch {
          /* ignore */
        }
      }
    }
  });
}

function uninstallKeyPath(appId, machine) {
  const hive = machine ? 'HKLM:' : 'HKCU:';
  return `${hive}\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\SeznamAplikaci.${appId}`;
}

function directorySizeBytes(dir) {
  const rfs = rawFs();
  if (!dir) return 0;
  let total = 0;
  const walk = (current) => {
    let entries;
    try {
      entries = rfs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const child = path.join(current, entry.name);
      try {
        if (entry.isDirectory()) walk(child);
        else if (entry.isFile()) total += rfs.statSync(child).size;
      } catch {
        /* přeskoč zamčený nebo zmizelý soubor */
      }
    }
  };
  walk(dir);
  return total;
}

/** Windows Nastavení → Aplikace čte EstimatedSize jako DWORD v kilobajtech. */
function estimatedSizeKb(dir) {
  const bytes = directorySizeBytes(dir);
  if (bytes <= 0) return 0;
  return Math.max(1, Math.round(bytes / 1024));
}

function arpScript({ appId, name, version, installDir, exePath, machine, estimatedSizeKb: sizeKb }) {
  const key = uninstallKeyPath(appId, machine);
  const icon = `${exePath},0`;
  const uninstall = `powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Remove-Item -LiteralPath '${String(installDir).replace(/'/g, "''")}' -Recurse -Force; Remove-Item -LiteralPath '${key.replace(/'/g, "''")}' -Recurse -Force"`;
  const size = Number.isFinite(sizeKb) ? Math.max(0, Math.round(sizeKb)) : estimatedSizeKb(installDir);
  return `
$arp = ${psQuote(key)}
New-Item -Path $arp -Force | Out-Null
New-ItemProperty -Path $arp -Name DisplayName -Value ${psQuote(name)} -PropertyType String -Force | Out-Null
New-ItemProperty -Path $arp -Name DisplayVersion -Value ${psQuote(version || '')} -PropertyType String -Force | Out-Null
New-ItemProperty -Path $arp -Name Publisher -Value 'Samek Tomáš' -PropertyType String -Force | Out-Null
New-ItemProperty -Path $arp -Name InstallLocation -Value ${psQuote(installDir)} -PropertyType String -Force | Out-Null
New-ItemProperty -Path $arp -Name DisplayIcon -Value ${psQuote(icon)} -PropertyType String -Force | Out-Null
New-ItemProperty -Path $arp -Name UninstallString -Value ${psQuote(uninstall)} -PropertyType String -Force | Out-Null
New-ItemProperty -Path $arp -Name EstimatedSize -Value ${size} -PropertyType DWord -Force | Out-Null
New-ItemProperty -Path $arp -Name NoModify -Value 1 -PropertyType DWord -Force | Out-Null
New-ItemProperty -Path $arp -Name NoRepair -Value 1 -PropertyType DWord -Force | Out-Null
`;
}

async function elevateReplaceDirectory(sourceDir, destDir, arp = null) {
  const src = path.resolve(sourceDir);
  const dest = path.resolve(destDir);
  if (!fs.existsSync(src)) {
    throw new Error('Zdroj pro instalaci neexistuje.');
  }
  const parent = path.dirname(dest);
  const arpBlock = arp
    ? arpScript({
        ...arp,
        machine: true,
        installDir: dest,
        estimatedSizeKb: Number.isFinite(arp.estimatedSizeKb)
          ? arp.estimatedSizeKb
          : estimatedSizeKb(src),
      })
    : '';
  await runElevatedPowerShell(`
$src = ${psQuote(src)}
$dest = ${psQuote(dest)}
$parent = ${psQuote(parent)}
if (-not (Test-Path -LiteralPath $parent)) {
  New-Item -ItemType Directory -Force -Path $parent | Out-Null
}
if (Test-Path -LiteralPath $dest) {
  Remove-Item -LiteralPath $dest -Recurse -Force -ErrorAction Stop
}
New-Item -ItemType Directory -Force -Path $dest | Out-Null
Copy-Item -Path (Join-Path $src '*') -Destination $dest -Recurse -Force -ErrorAction Stop
${arpBlock}
`);
}

async function elevateRemoveDirectory(destDir, appId = null) {
  const dest = path.resolve(destDir);
  const key = appId ? uninstallKeyPath(appId, true) : '';
  await runElevatedPowerShell(`
$dest = ${psQuote(dest)}
if (Test-Path -LiteralPath $dest) {
  Remove-Item -LiteralPath $dest -Recurse -Force
}
${key ? `Remove-Item -LiteralPath ${psQuote(key)} -Recurse -Force -ErrorAction SilentlyContinue` : ''}
`);
}

async function registerUserUninstall(arp) {
  if (process.platform !== 'win32' || !arp?.appId) return;
  const script = path.join(elevateWorkDir(), `arp-${Date.now()}.ps1`);
  writePowerShellFile(
    script,
    `$ErrorActionPreference = 'Stop'\n${arpScript({
      ...arp,
      machine: false,
      estimatedSizeKb: Number.isFinite(arp.estimatedSizeKb)
        ? arp.estimatedSizeKb
        : estimatedSizeKb(arp.installDir),
    })}`,
  );
  await new Promise((resolve, reject) => {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script],
      { windowsHide: true, env: cleanProcessEnv() },
    );
    child.on('error', reject);
    child.on('exit', (code) => {
      try {
        fs.unlinkSync(script);
      } catch {
        /* ignore */
      }
      if (code === 0) resolve();
      else reject(new Error(`Zápis do seznamu aplikací selhal (kód ${code}).`));
    });
  });
}

function unregisterUserUninstall(appId) {
  if (process.platform !== 'win32' || !appId) return;
  const key = uninstallKeyPath(appId, false).replace(/^HKCU:/, 'HKCU');
  try {
    spawn(
      'reg.exe',
      ['delete', key, '/f'],
      { windowsHide: true, env: cleanProcessEnv(), stdio: 'ignore' },
    );
  } catch {
    /* ignore */
  }
}

module.exports = {
  psQuote,
  programFilesCandidates,
  isUnderProgramFiles,
  canWriteDir,
  needsElevation,
  ensureUserWritableInstallRoot,
  grantCurrentUserModifyScript,
  runElevatedPowerShell,
  elevateReplaceDirectory,
  elevateRemoveDirectory,
  elevateWorkDir,
  writePowerShellFile,
  registerUserUninstall,
  unregisterUserUninstall,
  uninstallKeyPath,
  directorySizeBytes,
  estimatedSizeKb,
  arpScript,
};
