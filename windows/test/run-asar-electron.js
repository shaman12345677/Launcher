'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const electronBin = path.join(__dirname, '..', 'node_modules', 'electron', 'dist', 'electron');
const script = path.join(__dirname, 'asar-extract.electron.js');

if (!fs.existsSync(electronBin)) {
  console.log('asar-extract.electron: SKIP (electron není nainstalovaný — CI --omit=dev)');
  process.exit(0);
}

const result = spawnSync(electronBin, [script], {
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  stdio: 'inherit',
});
process.exit(result.status == null ? 1 : result.status);
