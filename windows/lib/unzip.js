'use strict';

/**
 * Electron patches Node `fs` so paths ending in `.asar` act like directories.
 * Writing a real `app.asar` through that API throws "Invalid package".
 * Self-update / catalog ZIP extraction must use the raw filesystem.
 */
function rawFs() {
  try {
    return require('original-fs');
  } catch {
    return require('fs');
  }
}

const path = require('path');
const yauzl = require('yauzl');
const { assertSafeZipEntry, isZipSymlink, assertPathInside } = require('./security');

function listZipEntries(zipPath) {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true, autoClose: true }, (err, zip) => {
      if (err) {
        reject(err);
        return;
      }
      const names = [];
      zip.readEntry();
      zip.on('entry', (entry) => {
        names.push(entry.fileName);
        zip.readEntry();
      });
      zip.on('end', () => resolve(names));
      zip.on('error', reject);
    });
  });
}

function extractZip(zipPath, destDir) {
  const fs = rawFs();
  fs.mkdirSync(destDir, { recursive: true });
  const destRoot = fs.realpathSync(destDir);
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true, autoClose: true }, (err, zip) => {
      if (err) {
        reject(new Error(`ZIP nejde otevřít: ${err.message}`));
        return;
      }
      zip.readEntry();
      zip.on('entry', (entry) => {
        try {
          if (isZipSymlink(entry.externalFileAttributes)) {
            throw new Error(`ZIP obsahuje symlink (zakázáno): ${entry.fileName}`);
          }
          const target = assertSafeZipEntry(entry.fileName, destRoot);
          const isDir = /\/$/.test(entry.fileName);
          if (isDir) {
            fs.mkdirSync(target, { recursive: true });
            zip.readEntry();
            return;
          }
          fs.mkdirSync(path.dirname(target), { recursive: true });
          zip.openReadStream(entry, (streamErr, readStream) => {
            if (streamErr) {
              reject(streamErr);
              return;
            }
            const out = fs.createWriteStream(target);
            readStream.pipe(out);
            out.on('close', () => zip.readEntry());
            out.on('error', reject);
            readStream.on('error', reject);
          });
        } catch (entryErr) {
          reject(entryErr);
        }
      });
      zip.on('end', () => {
        try {
          walkAssertInside(fs, destRoot, destRoot);
          resolve(destRoot);
        } catch (walkErr) {
          reject(walkErr);
        }
      });
      zip.on('error', reject);
    });
  });
}

function walkAssertInside(fs, root, current) {
  const entries = fs.readdirSync(current, { withFileTypes: true });
  for (const ent of entries) {
    const full = path.join(current, ent.name);
    // Never recurse into .asar as a virtual directory.
    if (ent.name.toLowerCase().endsWith('.asar')) {
      assertPathInside(full, root);
      continue;
    }
    if (ent.isSymbolicLink()) {
      const real = fs.realpathSync(full);
      assertPathInside(real, root);
      continue;
    }
    assertPathInside(full, root);
    if (ent.isDirectory()) walkAssertInside(fs, root, full);
  }
}

module.exports = {
  listZipEntries,
  extractZip,
  rawFs,
};
