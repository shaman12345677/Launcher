'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const appJs = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'app.js'), 'utf8');
const mainJs = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'styles.css'), 'utf8');
const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));

assert.ok(appJs.includes('state.visible'));
assert.match(appJs, /visibleRows[\s\S]*state\.visible/);
assert.ok(!appJs.includes('.filter((r) => ids.has(r.app.id))'));
assert.ok(appJs.includes('function icon('), 'inline SVG helper');
assert.ok(appJs.includes('xmlns="http://www.w3.org/2000/svg"'));
assert.ok(!/>bell</.test(appJs), 'nesmí vypsat text bell');
assert.ok(!appJs.includes('systemName'));
assert.ok(appJs.includes("icon('bell')"));
assert.ok(appJs.includes("icon('gear')"));
assert.ok(appJs.includes("icon('star')"));
assert.ok(appJs.includes("icon('refresh')"));
assert.ok(appJs.includes("icon('close')"));
assert.ok(appJs.includes('panel-close'));
assert.ok(css.includes('.card.unavailable'));
assert.ok(appJs.includes('unavailableHere'));
assert.ok(css.includes('.panel-close'));
assert.ok(css.includes('margin-left: auto'));
assert.ok(mainJs.includes('Menu.setApplicationMenu(null)'));
assert.ok(mainJs.includes('windowIconPath'));
assert.ok(mainJs.includes('setAppUserModelId'));
assert.ok(fs.existsSync(path.join(__dirname, '..', 'build', 'icon.ico')));
assert.ok(fs.existsSync(path.join(__dirname, '..', 'build', 'icon.png')));
assert.equal(pkg.build.win.icon, 'build/icon.ico');
assert.equal(
  pkg.build.win.signAndEditExecutable,
  true,
  'bez rcedit zůstane v .exe výchozí Electron ikona (zástupce na ploše)',
);
assert.equal(pkg.build.nsis.installerIcon, 'build/icon.ico');
assert.ok(mainJs.includes('autoHideMenuBar: true'));
assert.ok(!mainJs.includes('buildMenu'));

console.log('test-ui: OK');
