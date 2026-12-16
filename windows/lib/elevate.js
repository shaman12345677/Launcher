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

function runElevatedPowerShell(scriptBody) {
  if (process.platform !== 'win32') {
    return Promise.reject(new Error('Elevace je jen na Windows.'));
  }
  const stamp = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const scriptPath = path.join(os.tmpdir(), `seznam-elev-${stamp}.ps1`);
  const resultPath = path.join(os.tmpdir(), `seznam-elev-${stamp}.result`);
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
  fs.writeFileSync(scriptPath, full, 'utf8');

  return new Promise((resolve, reject) => {
    const argList = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath]
      .map(psQuote)
      .join(',');
    const child = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        `Start-Process -FilePath powershell.exe -Verb RunAs -Wait -PassThru -ArgumentList @(${argList}) | ForEach-Object { exit $_.ExitCode }`,
      ],
      {
        windowsHide: true,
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
      if (!result) {
        reject(
          new Error(
            'Zápis do Program Files vyžaduje potvrzení UAC. Dialog byl zrušen nebo elevace selhala.',
          ),
        );
        return;
      }
      reject(new Error(result === 'OK' ? `Elevovaný zápis selhal (kód ${code}).` : result));
    });

    function cleanup() {
      try {
        fs.unlinkSync(scriptPath);
      } catch {
        /* ignore */
      }
      try {
        fs.unlinkSync(resultPath);
      } catch {
        /* ignore */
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
  Remove-Item -LiteralPath $dest -Recurse -Force
}
New-Item -ItemType Directory -Force -Path $dest | Out-Null
Copy-Item -Path (Join-Path $src '*') -Destination $dest -Recurse -Force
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
};
