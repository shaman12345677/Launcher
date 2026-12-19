'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const {
  UPDATE_REPO_FULL,
  RELEASES_URL,
  assertAllowedUrl,
  assertSafeAssetName,
  sha256File,
  requireMatchingSha256,
  currentArch,
  cleanProcessEnv,
  compareVersions,
  stripVersion,
} = require('./security');
const { lookupRelease, downloadToFile } = require('./github');
const { extractZip } = require('./unzip');
const { needsElevation, psQuote, writePowerShellFile } = require('./elevate');

async function lookupSelfUpdate(currentVersion, arch = currentArch()) {
  const offer = await lookupRelease(UPDATE_REPO_FULL, {
    arch,
    currentVersion,
    preferSetup: true,
  });
  if (!offer || offer.upToDate || !offer.assetURL) return null;
  return offer;
}

/**
 * Stáhne a ověří ZIP, připraví replacer, který po ukončení procesu
 * zkopíruje novou app do stávajícího adresáře (jen vedle exe, ne do %APPDATA%).
 */
async function prepareSelfUpdate(offer, currentExecPath) {
  if (!offer?.sha256) {
    throw new Error('Self-update vyžaduje SHA256SUMS. Bez hashe odmítám.');
  }
  assertAllowedUrl(offer.assetURL, 'self-update');
  assertSafeAssetName(offer.assetName);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'seznam-aplikaci-update-'));
  const packagePath = path.join(work, offer.assetName);
  await downloadToFile(offer.assetURL, packagePath);
  const actual = await sha256File(packagePath);
  requireMatchingSha256(actual, offer.sha256, offer.assetName);

  const lower = offer.assetName.toLowerCase();
  let payload = packagePath;
  if (lower.endsWith('.zip')) {
    const unpack = path.join(work, 'unpack');
    await extractZip(packagePath, unpack);
    const { findMainExecutable } = require('./security');
    const exe = findMainExecutable(unpack, [
      path.basename(currentExecPath),
      'Seznam Aplikací.exe',
      'SeznamAplikaci.exe',
    ]);
    if (!exe) {
      throw new Error('V aktualizačním zipu není Seznam Aplikací.exe.');
    }
    payload = path.dirname(exe);
  } else if (lower.endsWith('.exe')) {
    return { kind: 'setup', packagePath, work };
  } else {
    throw new Error('Self-update umí jen .zip (portable) nebo .exe (installer).');
  }
  return { kind: 'zip', payload, work, currentExecPath };
}

/**
 * Hidden PowerShell replacer. Avoid cmd `tasklist | find` — on Win11 that opens a
 * visible Terminal tab titled `find "PID"` and can hang waiting on stdin.
 */
function writeReplacerScript(sourceDir, targetDir, exeName) {
  const script = path.join(os.tmpdir(), `seznam-aplikaci-replace-${Date.now()}.ps1`);
  const pid = process.pid;
  const elevate = needsElevation(targetDir);
  const copyBlock = elevate
    ? `Start-Process -FilePath robocopy.exe -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList @(${psQuote(sourceDir)},${psQuote(targetDir)},'/E','/NFL','/NDL','/NJH','/NJS','/nc','/ns','/np') | Out-Null`
    : `$rc = Start-Process -FilePath robocopy.exe -Wait -PassThru -WindowStyle Hidden -ArgumentList @(${psQuote(sourceDir)},${psQuote(targetDir)},'/E','/NFL','/NDL','/NJH','/NJS','/nc','/ns','/np'); if ($rc.ExitCode -ge 8) { throw "robocopy $($rc.ExitCode)" }`;

  const body = [
    '$ErrorActionPreference = "Stop"',
    `$pidToWait = ${pid}`,
    `while (Get-Process -Id $pidToWait -ErrorAction SilentlyContinue) { Start-Sleep -Milliseconds 400 }`,
    'Start-Sleep -Milliseconds 600',
    copyBlock,
    `Start-Process -FilePath ${psQuote(path.join(targetDir, exeName))} -WorkingDirectory ${psQuote(targetDir)}`,
    `Remove-Item -LiteralPath ${psQuote(script)} -Force -ErrorAction SilentlyContinue`,
  ].join('\r\n');
  writePowerShellFile(script, body);
  return script;
}

function launchReplacer(sourceDir, currentExecPath) {
  const targetDir = path.dirname(currentExecPath);
  const exeName = path.basename(currentExecPath);
  const script = writeReplacerScript(sourceDir, targetDir, exeName);
  const child = spawn(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', script],
    {
      detached: true,
      stdio: 'ignore',
      env: cleanProcessEnv(),
      windowsHide: true,
    },
  );
  child.unref();
}

function prettyVersion(tag) {
  return stripVersion(tag);
}

function isNewer(current, remote) {
  return compareVersions(current, remote) < 0;
}

module.exports = {
  lookupSelfUpdate,
  prepareSelfUpdate,
  launchReplacer,
  writeReplacerScript,
  prettyVersion,
  isNewer,
  RELEASES_URL,
};
