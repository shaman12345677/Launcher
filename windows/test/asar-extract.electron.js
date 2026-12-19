'use strict';

/**
 * Spouštět pod Electronem (patched fs):
 *   ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/electron test/asar-extract.electron.js
 * Ověří, že extractZip zvládne resources/app.asar bez "Invalid package".
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { extractZip } = require('../lib/unzip');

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

/** Known-good Chromium asar (`@electron/asar pack`) so patched fs treats it as a directory. */
const VALID_ASAR = Buffer.from(
  'BAAAAAgBAAAEAQAA/gAAAHsiZmlsZXMiOnsiaW5kZXguanMiOnsic2l6ZSI6MTcsIm9mZnNldCI6IjAiLCJpbnRlZ3JpdHkiOnsiYWxnb3JpdGhtIjoiU0hBMjU2IiwiaGFzaCI6IjAwOTFhMTUyZjk0MTc5MjExZmQ1Njk5YWJhZjNhN2U3OTNkN2E2OGIzYTg4ZTE4NWU1ZDBjYzkxYzUwMTFhNjQiLCJibG9ja1NpemUiOjQxOTQzMDQsImJsb2NrcyI6WyIwMDkxYTE1MmY5NDE3OTIxMWZkNTY5OWFiYWYzYTdlNzkzZDdhNjhiM2E4OGUxODVlNWQwY2M5MWM1MDExYTY0Il19fX19AABtb2R1bGUuZXhwb3J0cz0xCg==',
  'base64',
);

(async () => {
  assert.ok(process.versions.electron, 'tento test musí běžet v Electronu');
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'asar-electron-'));
  const payload = Buffer.alloc(4096, 0x5a);
  const zipPath = path.join(dest, 'pack.zip');
  fs.writeFileSync(
    zipPath,
    makeStoredZip([
      { name: 'SeznamAplikaci.exe', data: Buffer.from('exe') },
      { name: 'resources/app.asar', data: payload },
    ]),
  );
  const out = path.join(dest, 'out');
  await extractZip(zipPath, out);
  const asar = path.join(out, 'resources', 'app.asar');
  // Verify with original-fs — patched fs.existsSync returns false / throws on fake asar bytes.
  const raw = require('original-fs');
  assert.ok(raw.existsSync(asar), 'app.asar musí existovat (original-fs)');
  assert.ok(raw.statSync(asar).isFile(), 'app.asar musí být soubor');
  assert.deepEqual(raw.readFileSync(asar), payload);
  // Patched fs still sees asar as dir — findMainExecutable must not crash when walking.
  const { findMainExecutable } = require('../lib/security');
  const exe = findMainExecutable(out, ['SeznamAplikaci.exe']);
  assert.equal(path.basename(exe), 'SeznamAplikaci.exe');

  // installAsset path: extractZip then copyTree must survive app.asar
  const { copyTree, removeTree, placeInstalledTree } = require('../lib/installer');
  const stage = path.join(dest, 'stage');
  copyTree(out, stage);
  assert.ok(raw.existsSync(path.join(stage, 'resources', 'app.asar')));
  assert.deepEqual(raw.readFileSync(path.join(stage, 'resources', 'app.asar')), payload);

  // Valid asar: patched recursive rm treats it as a directory and fails rmdir.
  const packed = path.join(dest, 'packed.asar');
  raw.writeFileSync(packed, VALID_ASAR);
  const live = path.join(dest, 'live-app');
  raw.mkdirSync(path.join(live, 'resources'), { recursive: true });
  raw.copyFileSync(packed, path.join(live, 'resources', 'app.asar'));
  raw.writeFileSync(path.join(live, 'QR.exe'), 'exe');
  let patchedFailed = false;
  try {
    fs.rmSync(live, { recursive: true, force: true });
  } catch (err) {
    patchedFailed = true;
    assert.match(String(err.message), /app\.asar|not a directory|EBUSY|resource busy/i);
  }
  assert.ok(patchedFailed, 'patched fs.rmSync musí selhat na app.asar');
  assert.ok(raw.existsSync(path.join(live, 'resources', 'app.asar')), 'asar po patched rm zůstane');

  await removeTree(live);
  assert.ok(!raw.existsSync(live), 'removeTree smaže strom s app.asar');

  const live2 = path.join(dest, 'live-replace');
  raw.mkdirSync(path.join(live2, 'resources'), { recursive: true });
  raw.copyFileSync(packed, path.join(live2, 'resources', 'app.asar'));
  raw.writeFileSync(path.join(live2, 'QR.exe'), 'old');
  const stage2 = path.join(dest, 'stage2');
  raw.mkdirSync(path.join(stage2, 'resources'), { recursive: true });
  raw.copyFileSync(packed, path.join(stage2, 'resources', 'app.asar'));
  raw.writeFileSync(path.join(stage2, 'QR.exe'), 'new');
  await placeInstalledTree(stage2, live2, dest);
  assert.equal(raw.readFileSync(path.join(live2, 'QR.exe'), 'utf8'), 'new');
  assert.ok(raw.existsSync(path.join(live2, 'resources', 'app.asar')));
  console.log('asar-extract.electron: OK');
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
