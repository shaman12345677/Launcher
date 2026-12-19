'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { cleanProcessEnv } = require('./security');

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

function needsElevation(targetPath) {
  return process.platform === 'win32' && isUnderProgramFiles(targetPath);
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

async function elevateReplaceDirectory(sourceDir, destDir) {
  const src = path.resolve(sourceDir);
  const dest = path.resolve(destDir);
  if (!fs.existsSync(src)) {
    throw new Error('Zdroj pro instalaci neexistuje.');
  }
  const parent = path.dirname(dest);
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
`);
}

async function elevateRemoveDirectory(destDir) {
  const dest = path.resolve(destDir);
  await runElevatedPowerShell(`
$dest = ${psQuote(dest)}
if (Test-Path -LiteralPath $dest) {
  Remove-Item -LiteralPath $dest -Recurse -Force
}
`);
}

module.exports = {
  psQuote,
  programFilesCandidates,
  isUnderProgramFiles,
  needsElevation,
  runElevatedPowerShell,
  elevateReplaceDirectory,
  elevateRemoveDirectory,
  elevateWorkDir,
  writePowerShellFile,
};
