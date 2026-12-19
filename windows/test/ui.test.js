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
assert.equal(pkg.build.nsis.include, 'build/installer.nsh');
assert.equal(pkg.author, 'Samek Tomáš', 'vydavatel launcheru v Nastavení → Aplikace');
assert.ok(
  fs.readFileSync(path.join(__dirname, '..', 'build', 'installer.nsh'), 'utf8').includes('Publisher" "Samek Tomáš"'),
  'NSIS zapíše Publisher Samek Tomáš',
);
assert.ok(fs.existsSync(path.join(__dirname, '..', 'build', 'installer.nsh')));
assert.ok(mainJs.includes('autoHideMenuBar: true'));
assert.ok(!mainJs.includes('buildMenu'));
assert.ok(appJs.includes('seznam://icons/'), 'katalogové ikony z embedded Resources/icons');

const catalog = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', '..', 'catalog', 'apps.json'), 'utf8'),
);
const iconsDir = path.join(__dirname, '..', '..', 'Resources', 'icons');
for (const app of catalog.apps) {
  const iconPath = path.join(iconsDir, `${app.id}.png`);
  assert.ok(fs.existsSync(iconPath), `chybí ikona ${app.id}.png`);
  assert.ok(fs.statSync(iconPath).size > 1000, `ikona ${app.id}.png je prázdná`);
}
const ico = fs.readFileSync(path.join(__dirname, '..', 'build', 'icon.ico'));
assert.ok(ico.length > 10_000);
assert.equal(ico.readUInt16LE(2), 1, 'ICO type image');
const icoCount = ico.readUInt16LE(4);
assert.ok(icoCount >= 4, 'ICO musí mít víc velikostí pro zástupce');
for (let i = 0; i < icoCount; i += 1) {
  const off = 6 + i * 16;
  const planes = ico.readUInt16LE(off + 4);
  const bpp = ico.readUInt16LE(off + 6);
  assert.equal(planes, 1, `ICO #${i} planes musí být 1 (0 → prázdná ikona zástupce)`);
  assert.ok(bpp === 32 || bpp === 0, `ICO #${i} bpp`);
}
assert.ok(fs.statSync(path.join(__dirname, '..', '..', 'Resources', 'AppIcon.icns')).size > 10_000);

const installerJs = fs.readFileSync(path.join(__dirname, '..', 'lib', 'installer.js'), 'utf8');
const libraryJs = fs.readFileSync(path.join(__dirname, '..', 'lib', 'library.js'), 'utf8');
assert.ok(installerJs.includes('async function removeTree'), 'mazání instalace přes original-fs');
assert.ok(!installerJs.includes('fs.rmSync(destDir'), 'placeInstalledTree nesmí mazat dest patched fs');
assert.ok(libraryJs.includes('return { restart: true }'), 'setup self-update ukončí launcher');
assert.ok(mainJs.includes('if (result.restart)'), 'main po self-update volá quit');
assert.ok(libraryJs.includes('root: this.installRoot'), 'katalog instaluje do Program Files');
assert.ok(libraryJs.includes('installed.legacy'), 'AppData kopie lze přesunout i bez nové verze');
assert.ok(mainJs.includes('r.installed?.legacy'), 'aktualizovat vše přesune i AppData kopie');
const elevateJs = fs.readFileSync(path.join(__dirname, '..', 'lib', 'elevate.js'), 'utf8');
assert.ok(elevateJs.includes("Publisher -Value 'Samek Tomáš'"), 'katalogové appky mají stejného vydavatele');
assert.ok(elevateJs.includes('EstimatedSize'), 'katalogové appky zapisují velikost do Nastavení → Aplikace');
assert.ok(mainJs.includes('refreshUninstallEntries'), 'start launcheru doplní EstimatedSize u starších instalací');
assert.ok(elevateJs.includes('\\uFEFF') || elevateJs.includes('\uFEFF'), 'PowerShell skripty s UTF-8 BOM');
assert.ok(elevateJs.includes('ensureUserWritableInstallRoot'), 'Program Files bez UAC u každé app');
assert.ok(installerJs.includes('ensureUserWritableInstallRoot'), 'instalace nejdřív připraví zapisovatelnou složku');

console.log('test-ui: OK');
