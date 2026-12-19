'use strict';

const { app, BrowserWindow, ipcMain, shell, Menu, dialog, nativeTheme, protocol, net } = require('electron');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { userDataDir, assertPathInside, APP_ID, PRODUCT_NAME } = require('./lib/security');
const { Library } = require('./lib/library');
const pkg = require('./package.json');

protocol.registerSchemesAsPrivileged([
  { scheme: 'seznam', privileges: { secure: true, standard: true, supportFetchAPI: true, corsEnabled: true } },
]);

const dataDir = userDataDir();
app.setName('SeznamAplikaci');
app.setPath('userData', dataDir);
if (process.platform === 'win32') {
  app.setAppUserModelId(APP_ID);
}

function windowIconPath() {
  const candidates = [
    path.join(__dirname, 'build', 'icon.ico'),
    path.join(__dirname, 'build', 'icon.png'),
  ];
  if (app.isPackaged) {
    candidates.unshift(
      path.join(process.resourcesPath, 'icon.ico'),
      path.join(process.resourcesPath, 'icon.png'),
    );
  }
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return undefined;
}

let mainWindow = null;
let library = null;

function catalogRoot() {
  if (app.isPackaged) return process.resourcesPath;
  return path.join(__dirname, '..');
}

function resourceRoot(kind) {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, kind);
  }
  if (kind === 'catalog') return path.join(__dirname, '..', 'catalog');
  return path.join(__dirname, '..', 'Resources', kind);
}

function resolveResource(kind, name) {
  const allowed = new Set(['icons', 'shots', 'catalog']);
  if (!allowed.has(kind)) throw new Error('Neplatný typ zdroje.');
  const base = path.basename(String(name || ''));
  if (!base || base !== name || base.includes('..')) {
    throw new Error('Neplatný název zdroje.');
  }
  const root = resourceRoot(kind);
  const full = path.join(root, base.endsWith('.png') || base.endsWith('.json') ? base : `${base}.png`);
  assertPathInside(full, root);
  return full;
}

function emit() {
  if (mainWindow && !mainWindow.isDestroyed() && library) {
    const snap = library.snapshot();
    snap.version = pkg.version;
    snap.appId = APP_ID;
    snap.packaged = app.isPackaged;
    snap.userData = dataDir;
    snap.installRoot = library.installRoot;
    mainWindow.webContents.send('library:changed', snap);
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 980,
    minHeight: 640,
    title: PRODUCT_NAME,
    icon: windowIconPath(),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#121213' : '#f5f5f7',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
    autoHideMenuBar: true,
    show: false,
  });
  Menu.setApplicationMenu(null);
  mainWindow.setMenuBarVisibility(false);
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function openHttps(url) {
  const { isAllowedWebOpenURL } = require('./lib/security');
  const parsed = new URL(url);
  if (!isAllowedWebOpenURL(parsed.href)) {
    throw new Error('Odkaz nejde otevřít.');
  }
  return shell.openExternal(parsed.href);
}

async function checkLauncher(interactive) {
  try {
    const offer = await library.checkLauncher(pkg.version);
    emit();
    if (!offer && interactive) {
      dialog.showMessageBox(mainWindow, {
        type: 'info',
        title: 'Aktualizace',
        message: `Máš nejnovější verzi ${pkg.version}.`,
      });
    }
  } catch (err) {
    emit();
    if (interactive) {
      dialog.showErrorBox('Chyba aktualizace', err.message);
    }
  }
}

app.whenReady().then(async () => {
  protocol.handle('seznam', (request) => {
    try {
      const url = new URL(request.url);
      const kind = url.hostname;
      const name = decodeURIComponent(url.pathname.replace(/^\//, ''));
      const full = resolveResource(kind, name);
      if (!fs.existsSync(full)) {
        return new Response('not found', { status: 404 });
      }
      return net.fetch(pathToFileURL(full).href);
    } catch {
      return new Response('forbidden', { status: 400 });
    }
  });
  fs.mkdirSync(dataDir, { recursive: true });
  library = new Library({
    catalogRoot: catalogRoot(),
    dataDir,
  });
  library.reloadInstalled();
  library.refreshUninstallEntries().catch(() => {});
  const appearance = library.settings.appearance || 'system';
  nativeTheme.themeSource = appearance === 'system' ? 'system' : appearance;
  createWindow();

  if (library.settings.checkOnLaunch) {
    setTimeout(() => {
      library.checkUpdates().then(emit).catch(() => emit());
      library.checkCursor().then(emit).catch(() => emit());
    }, 800);
  }
  setTimeout(() => {
    checkLauncher(false).catch(() => {});
  }, 4000);
});

app.on('window-all-closed', () => {
  app.quit();
});

ipcMain.handle('library:state', () => {
  const snap = library.snapshot();
  snap.version = pkg.version;
  snap.appId = APP_ID;
  snap.packaged = app.isPackaged;
  snap.userData = dataDir;
  snap.installRoot = library.installRoot;
  return snap;
});

ipcMain.handle('library:query', (_e, query) => {
  library.query = String(query || '');
  emit();
  return library.snapshot();
});

ipcMain.handle('library:sort', (_e, sort) => {
  library.persist({ sort });
  emit();
  return library.snapshot();
});

ipcMain.handle('library:layout', (_e, layout) => {
  library.persist({ layout });
  emit();
  return library.snapshot();
});

ipcMain.handle('library:appearance', (_e, value) => {
  if (!['system', 'dark', 'light'].includes(value)) return library.snapshot();
  library.persist({ appearance: value });
  nativeTheme.themeSource = value === 'system' ? 'system' : value;
  emit();
  return library.snapshot();
});

ipcMain.handle('library:checkOnLaunch', (_e, value) => {
  library.persist({ checkOnLaunch: Boolean(value) });
  emit();
  return library.snapshot();
});

ipcMain.handle('library:pin', (_e, id) => {
  const pinned = new Set(library.settings.pinnedIDs || []);
  if (pinned.has(id)) pinned.delete(id);
  else pinned.add(id);
  library.persist({ pinnedIDs: [...pinned] });
  emit();
  return library.snapshot();
});

ipcMain.handle('library:hide', (_e, id) => {
  const hidden = new Set(library.settings.hiddenIDs || []);
  hidden.add(id);
  library.persist({ hiddenIDs: [...hidden] });
  emit();
  return library.snapshot();
});

ipcMain.handle('library:unhide', (_e, id) => {
  const hidden = new Set(library.settings.hiddenIDs || []);
  hidden.delete(id);
  library.persist({ hiddenIDs: [...hidden] });
  emit();
  return library.snapshot();
});

ipcMain.handle('library:check', async () => {
  const snap = await library.checkUpdates();
  emit();
  return snap;
});

ipcMain.handle('library:install', async (_e, id) => {
  try {
    const snap = await library.install(id, emit);
    emit();
    return snap;
  } catch (err) {
    emit();
    return { ...library.snapshot(), error: err.message };
  }
});

ipcMain.handle('library:installAll', async () => {
  const ids = library.rows.filter((r) => r.updateAvailable || r.installed?.legacy).map((r) => r.app.id);
  library.installingAll = true;
  emit();
  try {
    for (const id of ids) {
      try {
        await library.install(id, emit);
      } catch {
        /* row.message already set */
      }
    }
  } finally {
    library.installingAll = false;
    emit();
  }
  return library.snapshot();
});

ipcMain.handle('library:open', async (_e, id) => {
  const result = await library.open(id);
  if (result?.kind === 'web') {
    await openHttps(result.url);
  }
  emit();
  return library.snapshot();
});

ipcMain.handle('library:uninstall', async (_e, id) => {
  const row = library.rows.find((r) => r.app.id === id);
  const root = row?.installed?.installRoot || library.installRoot;
  const dir = row ? path.join(root, id) : null;
  // Koš přes shell funguje u per-user AppData; Program Files potřebuje elevaci.
  if (dir && fs.existsSync(dir) && shell.trashItem && root === library.legacyInstallRoot) {
    try {
      await shell.trashItem(dir);
      library.reloadInstalled();
      emit();
      return library.snapshot();
    } catch {
      /* fallback níže */
    }
  }
  try {
    await library.uninstall(id);
  } catch (err) {
    emit();
    return { ...library.snapshot(), error: err.message };
  }
  emit();
  return library.snapshot();
});

ipcMain.handle('library:reveal', (_e, id) => {
  const row = library.rows.find((r) => r.app.id === id);
  if (row?.installed?.url) shell.showItemInFolder(row.installed.url);
});

ipcMain.handle('launcher:check', (_e, interactive) => checkLauncher(Boolean(interactive)));

ipcMain.handle('launcher:install', async () => {
  try {
    const result = await library.installLauncher(pkg.version, process.execPath, (label) => {
      library.launcherProgress = label;
      emit();
    });
    if (result.restart) {
      setTimeout(() => app.quit(), 400);
    }
    emit();
    return result;
  } catch (err) {
    dialog.showErrorBox('Chyba aktualizace', err.message);
    emit();
    throw err;
  }
});

ipcMain.handle('cursor:check', async () => {
  await library.checkCursor();
  emit();
  return library.snapshot();
});

ipcMain.handle('cursor:install', async () => {
  try {
    await library.installCursor(emit);
    emit();
    return library.snapshot();
  } catch (err) {
    library.cursor = { kind: 'failed', message: err.message };
    emit();
    throw err;
  }
});

ipcMain.handle('shell:open', (_e, url) => {
  try {
    return openHttps(url);
  } catch (err) {
    throw new Error(err.message || 'Odkaz nejde otevřít.');
  }
});

ipcMain.handle('resource:url', (_e, kind, name) => {
  try {
    const full = resolveResource(kind, name);
    if (!fs.existsSync(full)) return null;
    return pathToFileURL(full).href;
  } catch {
    return null;
  }
});
