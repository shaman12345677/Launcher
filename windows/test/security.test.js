'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const {
  assertAllowedUrl,
  assertSafeAssetName,
  parseSHA256Sums,
  parseSingleSha256File,
  compareVersions,
  stripVersion,
  pickWindowsAsset,
  isWindowsPackageName,
  macOnly,
  ALLOWED_UPDATE_HOSTS,
  isRateLimitResponse,
  formatRateLimitMessage,
  releaseDownloadUrl,
  resolveRedirectLocation,
  tagFromReleasesUrl,
  publicHeaders,
  assertNoAuthHeaders,
  cleanProcessEnv,
  AUTH_ENV_KEYS,
  userDataDir,
  installRootDir,
  legacyInstallRootDir,
  assertPathInside,
  assertSafeZipEntry,
  isZipSymlink,
  requireMatchingSha256,
  hashForAsset,
  isAllowedDownloadURL,
  isAllowedWebOpenURL,
  isWindowsInstallerBinary,
  isInstallerPackage,
} = require('../lib/security');
const { loadCatalog, isWebApp } = require('../lib/catalog');
const { Library, releaseStatusText, makeRow, compareNames, unavailableHere } = require('../lib/library');
const { extractZip, listZipEntries } = require('../lib/unzip');
const { offerFromHashes } = require('../lib/github');
const { mergeSums } = require('../scripts/sha256sums');
const { scanInstalled, writeInstallRecord, appDir } = require('../lib/installer');
const {
  needsElevation,
  isUnderProgramFiles,
  uninstallKeyPath,
  canWriteDir,
  estimatedSizeKb,
  arpScript,
} = require('../lib/elevate');

function expectThrow(fn, re) {
  let threw = false;
  try {
    fn();
  } catch (err) {
    threw = true;
    if (re && !re.test(String(err.message || err))) {
      throw new Error(`Očekávána chyba /${re}/, dostáno: ${err.message}`);
    }
  }
  assert.ok(threw, 'očekávána výjimka');
}

function makeStoredZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = Buffer.from(entry.data);
    const crc = zlib.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc >>> 0, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const localFile = Buffer.concat([local, name, data]);
    localParts.push(localFile);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc >>> 0, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(entry.externalAttr || 0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(Buffer.concat([central, name]));
    offset += localFile.length;
  }
  const locals = Buffer.concat(localParts);
  const centrals = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centrals.length, 12);
  eocd.writeUInt32LE(locals.length, 16);
  return Buffer.concat([locals, centrals, eocd]);
}

async function main() {
  assert.ok(ALLOWED_UPDATE_HOSTS.has('github.com'));
  assert.ok(ALLOWED_UPDATE_HOSTS.has('release-assets.githubusercontent.com'));
  assert.ok(isAllowedDownloadURL('https://github.com/shaman12345677/Launcher/releases/latest'));
  assertAllowedUrl('https://github.com/shaman12345677/Launcher/releases/latest', 'releases');
  expectThrow(() => assertAllowedUrl('http://github.com/x', 'releases'), /HTTPS/i);
  expectThrow(() => assertAllowedUrl('https://evil.example/x', 'releases'), /hostitel/i);
  assert.ok(!isAllowedDownloadURL('https://evil.example/x'));
  assertAllowedUrl(
    'https://downloads.cursor.com/file.exe',
    'cursor',
    new Set(['downloads.cursor.com']),
  );

  assertSafeAssetName('SeznamAplikaci-1.0.5-win-x64-portable.zip');
  assertSafeAssetName('SeznamAplikaci-1.0.5-win-x64-setup.exe');
  expectThrow(() => assertSafeAssetName('../evil.zip'), /Neplatný/);
  expectThrow(() => assertSafeAssetName('evil.dmg'), /Nepodporovaný/);

  const sums = parseSHA256Sums(
    'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa  SeznamAplikaci-1.0.5-win-x64-portable.zip\n',
  );
  assert.equal(
    sums['SeznamAplikaci-1.0.5-win-x64-portable.zip'],
    'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  );
  const sidecar = parseSingleSha256File(
    'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb *Tiskarny.zip\n',
    'Tiskarny-1.0.0-win-x64.zip',
  );
  assert.equal(
    sidecar['Tiskarny-1.0.0-win-x64.zip'],
    'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  );

  assert.equal(compareVersions('1.0.1', '1.0.2'), -1);
  assert.equal(compareVersions('1.0.5', 'v1.0.5'), 0);
  assert.equal(stripVersion('v1.0.5'), '1.0.5');

  const pickedCatalog = pickWindowsAsset(
    [
      { name: 'SHA256SUMS' },
      { name: 'SeznamAplikaci-1.0.5-notarized.dmg' },
      { name: 'SeznamAplikaci-1.0.5-win-arm64-portable.zip' },
      { name: 'SeznamAplikaci-1.0.5-win-x64-setup.exe' },
      { name: 'SeznamAplikaci-1.0.5-win-x64-portable.zip' },
    ],
    'x64',
  );
  assert.equal(
    pickedCatalog.name,
    'SeznamAplikaci-1.0.5-win-x64-portable.zip',
    'katalog preferuje portable (OTEVŘÍT ≠ setup)',
  );
  const pickedSelf = pickWindowsAsset(
    [
      { name: 'SeznamAplikaci-1.0.5-win-x64-setup.exe' },
      { name: 'SeznamAplikaci-1.0.5-win-x64-portable.zip' },
    ],
    'x64',
    { preferSetup: true },
  );
  assert.equal(pickedSelf.name, 'SeznamAplikaci-1.0.5-win-x64-setup.exe');
  const pickedZnaky = pickWindowsAsset(
    [
      { name: 'Znaky-1.0.5-windows-x64-setup.exe' },
      { name: 'Znaky-1.0.5-windows-x64-portable.exe' },
    ],
    'x64',
  );
  assert.equal(pickedZnaky.name, 'Znaky-1.0.5-windows-x64-portable.exe');
  assert.ok(isWindowsPackageName('Tiskarny-1.2.0-win-x64.zip'));
  assert.ok(!isWindowsPackageName('Znaky-1.0.4-macos-arm64-notarized.zip'));
  assert.ok(
    macOnly([
      'Znaky-1.0.4-macos-arm64-notarized.zip',
      'Znaky-1.0.4-macos-arm64-notarized.dmg',
      'SHA256SUMS',
    ]),
  );

  assert.equal(
    releaseDownloadUrl('shaman12345677/Launcher', 'v1.0.5', 'SHA256SUMS'),
    'https://github.com/shaman12345677/Launcher/releases/download/v1.0.5/SHA256SUMS',
  );
  assert.ok(isRateLimitResponse(429, {}));
  assert.ok(isRateLimitResponse(403, { 'x-ratelimit-remaining': '0' }));
  assert.ok(!isRateLimitResponse(403, { 'x-ratelimit-remaining': '12' }));
  assert.ok(isRateLimitResponse(403, {}, 'API rate limit exceeded'));
  const rlMsg = formatRateLimitMessage(403, {
    'x-ratelimit-remaining': '0',
    'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 3600),
  });
  assert.ok(/rate limit/i.test(rlMsg));
  assert.ok(!/auth selhala/i.test(rlMsg));
  assert.ok(/Europe\/Prague/.test(rlMsg));

  const redirected = resolveRedirectLocation(
    302,
    { location: 'https://github.com/shaman12345677/Launcher/releases/tag/v1.0.5' },
    'https://github.com/shaman12345677/Launcher/releases/latest',
  );
  assert.equal(redirected, 'https://github.com/shaman12345677/Launcher/releases/tag/v1.0.5');
  assert.equal(tagFromReleasesUrl(redirected), 'v1.0.5');
  assert.equal(
    tagFromReleasesUrl(
      resolveRedirectLocation(
        302,
        { Location: '/shaman12345677/Launcher/releases/tag/v1.0.6' },
        'https://github.com/shaman12345677/Launcher/releases/latest',
      ),
    ),
    'v1.0.6',
  );

  const hashesBoth = parseSHA256Sums(
    [
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa  SeznamAplikaci-1.0.11-win-x64-portable.zip',
      'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb  SeznamAplikaci-1.0.11-win-x64-setup.exe',
      'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc  SeznamAplikaci-1.0.11-notarized.dmg',
    ].join('\n'),
  );
  const offerCatalog = offerFromHashes(
    'shaman12345677/Launcher',
    'v1.0.11',
    hashesBoth,
    'x64',
    '1.0.7',
  );
  assert.equal(offerCatalog.assetName, 'SeznamAplikaci-1.0.11-win-x64-portable.zip');
  const offerSetup = offerFromHashes(
    'shaman12345677/Launcher',
    'v1.0.11',
    hashesBoth,
    'x64',
    '1.0.7',
    { preferSetup: true },
  );
  assert.equal(offerSetup.assetName, 'SeznamAplikaci-1.0.11-win-x64-setup.exe');

  const hashes = parseSHA256Sums(
    [
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa  SeznamAplikaci-1.0.11-win-x64-portable.zip',
      'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc  SeznamAplikaci-1.0.11-notarized.dmg',
    ].join('\n'),
  );
  const offer = offerFromHashes(
    'shaman12345677/Launcher',
    'v1.0.11',
    hashes,
    'x64',
    '1.0.5',
  );
  assert.equal(offer.assetName, 'SeznamAplikaci-1.0.11-win-x64-portable.zip');
  assert.equal(offer.sha256, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
  assert.equal(
    offer.assetURL,
    'https://github.com/shaman12345677/Launcher/releases/download/v1.0.11/SeznamAplikaci-1.0.11-win-x64-portable.zip',
  );
  assert.equal(hashForAsset(hashes, offer.assetName), offer.sha256);
  const current = offerFromHashes('shaman12345677/Launcher', 'v1.0.5', hashes, 'x64', '1.0.5');
  assert.equal(current.upToDate, true);

  expectThrow(
    () => requireMatchingSha256('0'.repeat(64), '1'.repeat(64), 'x.zip'),
    /SHA-256 nesedí/,
  );

  process.env.GITHUB_TOKEN = 'ghp_should_never_leak';
  process.env.GH_TOKEN = 'gho_should_never_leak';
  const headers = publicHeaders('application/vnd.github+json');
  assertNoAuthHeaders(headers);
  assert.equal(headers.Authorization, undefined);
  const cleaned = cleanProcessEnv(process.env);
  for (const key of AUTH_ENV_KEYS) {
    assert.equal(cleaned[key], undefined);
  }
  delete process.env.GITHUB_TOKEN;
  delete process.env.GH_TOKEN;

  const dataDir = userDataDir('/tmp/home', '/tmp/AppData/Roaming');
  assert.equal(dataDir, path.join('/tmp/AppData/Roaming', 'SeznamAplikaci'));
  const inst = installRootDir('/tmp/Program Files');
  assert.equal(inst, path.join('/tmp/Program Files', 'SeznamAplikaci'));
  const legacy = legacyInstallRootDir('/tmp/home', '/tmp/AppData/Local');
  assert.equal(legacy, path.join('/tmp/AppData/Local', 'Programs', 'SeznamAplikaci'));
  assertPathInside(path.join(inst, 'cz.samek.znaky'), inst);
  expectThrow(() => assertPathInside('/etc/passwd', inst), /opouští/);
  assert.equal(isUnderProgramFiles(path.join('C:\\Program Files', 'SeznamAplikaci', 'x')), true);
  assert.equal(
    uninstallKeyPath('cz.samekt.seznam', true),
    'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\SeznamAplikaci.cz.samekt.seznam',
  );
  const sizeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-size-'));
  fs.mkdirSync(path.join(sizeRoot, 'resources'));
  fs.writeFileSync(path.join(sizeRoot, 'app.exe'), Buffer.alloc(2048));
  fs.writeFileSync(path.join(sizeRoot, 'resources', 'app.asar'), Buffer.alloc(1024));
  assert.equal(estimatedSizeKb(sizeRoot), 3);
  const arp = arpScript({
    appId: 'cz.samekt.seznam',
    name: 'Seznam',
    version: '1.0.5',
    installDir: sizeRoot,
    exePath: path.join(sizeRoot, 'app.exe'),
    machine: false,
    estimatedSizeKb: 3,
  });
  assert.ok(arp.includes('EstimatedSize'), 'Uninstall klíč musí mít EstimatedSize');
  assert.ok(arp.includes('-Value 3 -PropertyType DWord'), 'EstimatedSize je v kilobajtech');
  assert.equal(isUnderProgramFiles(path.join('/tmp/AppData/Local', 'Programs', 'SeznamAplikaci')), false);
  assert.equal(needsElevation(path.join('/tmp/home', 'apps')), false);
  const writable = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-writable-'));
  assert.equal(canWriteDir(writable), true);
  assert.equal(needsElevation(writable), false);

  const primaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-pf-'));
  const legacyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-legacy-'));
  const sampleId = 'com.samek.znaky';
  const legacyDir = appDir(sampleId, legacyRoot);
  fs.mkdirSync(legacyDir, { recursive: true });
  fs.writeFileSync(path.join(legacyDir, 'Znaky.exe'), 'fake');
  writeInstallRecord(legacyDir, {
    id: sampleId,
    name: 'Znaky',
    version: '1.0.5',
    exe: 'Znaky.exe',
    installedAt: new Date().toISOString(),
    kind: 'portable',
  });
  const scanned = scanInstalled(
    [{ id: sampleId, name: 'Znaky' }],
    primaryRoot,
    legacyRoot,
  );
  assert.equal(scanned[sampleId].legacy, true);
  assert.equal(scanned[sampleId].installRoot, legacyRoot);
  assert.equal(
    releaseStatusText(makeRow({ id: sampleId, name: 'Znaky', platforms: ['windows'] }, scanned[sampleId], { kind: 'none' })),
    'NAINSTALOVÁNO (APPDATA)',
  );
  const primaryDir = appDir(sampleId, primaryRoot);
  fs.mkdirSync(primaryDir, { recursive: true });
  fs.writeFileSync(path.join(primaryDir, 'Znaky.exe'), 'new');
  writeInstallRecord(primaryDir, {
    id: sampleId,
    name: 'Znaky',
    version: '1.0.6',
    exe: 'Znaky.exe',
    installedAt: new Date().toISOString(),
    kind: 'portable',
  });
  const preferPrimary = scanInstalled(
    [{ id: sampleId, name: 'Znaky' }],
    primaryRoot,
    legacyRoot,
  );
  assert.equal(preferPrimary[sampleId].legacy, false);
  assert.equal(preferPrimary[sampleId].version, '1.0.6');

  const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-zip-'));
  const nsisFake = path.join(dest, 'Znaky-1.0.6-windows-x64-portable.exe');
  fs.writeFileSync(nsisFake, Buffer.concat([Buffer.from('MZ'), Buffer.alloc(200), Buffer.from('NullsoftInst')]));
  assert.ok(isWindowsInstallerBinary(nsisFake), 'NSIS portable.exe musí být instalátor');
  assert.ok(isInstallerPackage(nsisFake));
  const appFake = path.join(dest, 'Znaky.exe');
  fs.writeFileSync(appFake, Buffer.concat([Buffer.from('MZ'), Buffer.alloc(200), Buffer.from('not-an-installer')]));
  assert.ok(!isWindowsInstallerBinary(appFake));
  assertSafeZipEntry('Seznam Aplikací/Seznam Aplikací.exe', dest);
  expectThrow(() => assertSafeZipEntry('../evil.exe', dest), /\.\./);
  expectThrow(() => assertSafeZipEntry('/tmp/evil', dest), /Absolutní/);
  assert.equal(isZipSymlink(0o120000 << 16), true);
  assert.equal(isZipSymlink(0o100644 << 16), false);

  const safeZip = path.join(dest, 'safe.zip');
  fs.writeFileSync(safeZip, makeStoredZip([{ name: 'App/App.exe', data: Buffer.from('hello') }]));
  const names = await listZipEntries(safeZip);
  assert.ok(names.includes('App/App.exe'));
  const extracted = path.join(dest, 'out');
  await extractZip(safeZip, extracted);
  assert.ok(fs.existsSync(path.join(extracted, 'App', 'App.exe')));
  assert.equal(fs.readFileSync(path.join(extracted, 'App', 'App.exe'), 'utf8'), 'hello');

  // Self-update ZIP contains resources/app.asar — must extract as a real file
  // (Electron's patched fs would throw "Invalid package" without original-fs).
  const asarPayload = Buffer.from('not-a-real-asar-but-must-survive-write');
  const asarZip = path.join(dest, 'with-asar.zip');
  fs.writeFileSync(
    asarZip,
    makeStoredZip([
      { name: 'Seznam Aplikací.exe', data: Buffer.from('exe') },
      { name: 'resources/app.asar', data: asarPayload },
    ]),
  );
  const asarOut = path.join(dest, 'asar-out');
  await extractZip(asarZip, asarOut);
  const asarPath = path.join(asarOut, 'resources', 'app.asar');
  assert.ok(fs.existsSync(asarPath), 'app.asar musí existovat po extractZip');
  assert.ok(fs.statSync(asarPath).isFile(), 'app.asar musí být soubor, ne složka');
  assert.deepEqual(fs.readFileSync(asarPath), asarPayload);

  const slipZip = path.join(dest, 'slip.zip');
  fs.writeFileSync(slipZip, makeStoredZip([{ name: '../evil.exe', data: Buffer.from('nope') }]));
  await extractZip(slipZip, path.join(dest, 'slip-out')).then(
    () => {
      throw new Error('zip-slip nesmí projít');
    },
    (err) => {
      assert.match(String(err.message), /\.\.|Nebezpečná|unsafe/i);
    },
  );

  const catalog = loadCatalog(path.join(__dirname, '..', '..'));
  assert.ok(catalog.length >= 10);
  const ids = catalog.map((a) => a.id);
  assert.ok(ids.includes('cz.samekt.seznam'));
  assert.ok(ids.includes('cz.samek.tiskarny'));
  const qr = catalog.find((a) => a.id === 'com.qrtext.github');
  assert.ok(!isWebApp(qr));
  assert.ok((qr.exeNames || []).includes('QR Text Generator.exe'));
  const qrRow = makeRow(qr, null, {
    kind: 'release',
    release: {
      tag: 'v1.0.9',
      assetURL:
        'https://github.com/shaman12345677/qr-text-public/releases/download/v1.0.9/QR-Text-Generator-1.0.9-win-x64.zip',
      sha256: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    },
  });
  assert.equal(qrRow.canInstall, true);
  assert.equal(qrRow.unavailableHere, false);
  assert.equal(qrRow.remoteVersion, '1.0.9');
  const qrLegacy = makeRow(
    qr,
    { version: '1.0.9', url: 'C:\\Users\\x\\AppData\\Local\\Programs\\SeznamAplikaci\\com.qrtext.github\\QR Text Generator.exe', legacy: true },
    {
      kind: 'release',
      release: {
        tag: 'v1.0.9',
        assetURL:
          'https://github.com/shaman12345677/qr-text-public/releases/download/v1.0.9/QR-Text-Generator-1.0.9-win-x64.zip',
        sha256: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      },
    },
  );
  assert.equal(qrLegacy.canInstall, true);
  assert.equal(qrLegacy.updateAvailable, false);
  assert.equal(releaseStatusText(qrLegacy), 'PŘESUNOUT DO PROGRAM FILES');
  const mail = catalog.find((a) => a.id === 'cz.samekt.mail-barvy-radku');
  assert.ok(unavailableHere(mail, null, { kind: 'none' }));
  assert.equal(releaseStatusText(makeRow(mail, null, { kind: 'none' })), 'JEN MACOS');
  const printers = catalog.find((a) => a.id === 'cz.samek.tiskarny');
  assert.equal(unavailableHere(printers, null, { kind: 'none' }), false);
  assert.ok(
    isAllowedWebOpenURL('https://shaman12345677.github.io/qr-text-public/'),
  );
  assert.ok(!isAllowedWebOpenURL('http://shaman12345677.github.io/qr-text-public/'));

  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-sort-'));
  const lib = new Library({
    catalogRoot: path.join(__dirname, '..', '..'),
    dataDir: tmpHome,
    installRoot: path.join(tmpHome, 'apps'),
  });
  lib.persist({ sort: 'nameAsc', pinnedIDs: [] });
  const desktopNames = lib
    .visible()
    .filter((r) => !r.app.appStore)
    .map((r) => r.app.name);
  const expectedDesktop = [...desktopNames].sort(compareNames);
  assert.deepEqual(desktopNames, expectedDesktop);
  assert.ok(desktopNames[0] !== 'Seznam', 'katalogové pořadí nesmí zůstat na mřížce');
  fs.rmSync(tmpHome, { recursive: true, force: true });

  const swift = fs.readFileSync(path.join(__dirname, '..', '..', 'Sources', 'Catalog.swift'), 'utf8');
  const swiftIds = [...swift.matchAll(/id: "([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual([...ids].sort(), [...swiftIds].sort());

  const rooted = path.join(__dirname, '..');
  for (const file of ['main.js', 'preload.js', 'lib/security.js', 'lib/github.js', 'lib/updater.js']) {
    const text = fs.readFileSync(path.join(rooted, file), 'utf8');
    assert.ok(!text.includes('ghp_'), `${file} nesmí obsahovat ghp_`);
    assert.ok(!text.includes('github_pat_'), `${file} nesmí obsahovat github_pat_`);
  }

  const macLine =
    'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd  SeznamAplikaci-1.0.5-notarized.dmg\n';
  const dummy = path.join(dest, 'SeznamAplikaci-1.0.5-win-x64-portable.zip');
  fs.writeFileSync(dummy, 'abc');
  const merged = mergeSums(macLine, [dummy]);
  assert.match(merged, /SeznamAplikaci-1\.0\.5-notarized\.dmg/);
  assert.match(merged, /SeznamAplikaci-1\.0\.5-win-x64-portable\.zip/);
  assert.ok(!merged.toLowerCase().includes('sha256sums\n'));

  const { writePowerShellFile } = require('../lib/elevate');
  const bomPath = path.join(dest, 'bom-check.ps1');
  writePowerShellFile(bomPath, "Write-Output 'Tomáš'\n");
  const bomBytes = fs.readFileSync(bomPath);
  assert.equal(bomBytes[0], 0xef);
  assert.equal(bomBytes[1], 0xbb);
  assert.equal(bomBytes[2], 0xbf);
  assert.ok(bomBytes.toString('utf8').includes('Tomáš'));

  const { writeReplacerScript } = require('../lib/updater');
  const replacerPath = writeReplacerScript(dest, dest, 'SeznamAplikaci.exe');
  const replacer = fs.readFileSync(replacerPath, 'utf8');
  assert.ok(replacerPath.endsWith('.ps1'), 'replacer musí být PowerShell, ne cmd');
  assert.ok(replacer.includes('Get-Process'), 'čekání na PID přes Get-Process');
  assert.ok(!/\bfind\b/i.test(replacer), 'žádné cmd find (viditelný Terminal hang)');
  assert.ok(!/tasklist/i.test(replacer), 'žádné tasklist|find');
  fs.unlinkSync(replacerPath);

  const { removeTree } = require('../lib/installer');
  const asarTree = path.join(dest, 'asar-tree');
  fs.mkdirSync(path.join(asarTree, 'resources'), { recursive: true });
  fs.writeFileSync(path.join(asarTree, 'resources', 'app.asar'), 'asar-bytes');
  fs.writeFileSync(path.join(asarTree, 'app.exe'), 'exe');
  await removeTree(asarTree);
  assert.ok(!fs.existsSync(asarTree), 'removeTree smaže strom s app.asar');

  fs.rmSync(dest, { recursive: true, force: true });
  console.log('test-security: OK');
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
