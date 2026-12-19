'use strict';

const fs = require('fs');
const path = require('path');
const {
  compareVersions,
  stripVersion,
  currentArch,
  macOnly,
} = require('./security');
const { loadCatalog, isWebApp } = require('./catalog');
const {
  loadSettings,
  saveSettings,
  installRootDir,
  legacyInstallRootDir,
} = require('./settings');
const { lookupRelease } = require('./github');
const {
  scanInstalled,
  refreshUninstallEntries,
  installAsset,
  openInstalled,
  launchSetup,
  spawnDetached,
  appDir,
  trashDir,
  allowedRoots,
} = require('./installer');
const { lookupSelfUpdate, prepareSelfUpdate, launchReplacer } = require('./updater');
const cursor = require('./cursor');

function pretty(tag) {
  return stripVersion(tag);
}

function compareNames(lhs, rhs) {
  return String(lhs || '').localeCompare(String(rhs || ''), 'cs', { sensitivity: 'base' });
}

function supportsWindows(app) {
  if (isWebApp(app)) return true;
  const platforms = Array.isArray(app?.platforms) ? app.platforms : [];
  if (!platforms.length) return true;
  return platforms.includes('windows');
}

function unavailableHere(app, installed, lookup) {
  if (installed) return false;
  if (isWebApp(app)) return false;
  if (!supportsWindows(app)) return true;
  if (lookup?.kind === 'release' && lookup.release?.macOnly && !lookup.release?.assetURL) {
    return true;
  }
  if (app.appStore) return true;
  return false;
}

function makeRow(app, installed, lookup) {
  const remote = lookup && lookup.kind === 'release' ? lookup.release : null;
  const updateAvailable = Boolean(
    !isWebApp(app) &&
      installed &&
      remote?.assetURL &&
      compareVersions(installed.version, remote.tag) < 0,
  );
  const canInstall = Boolean(
    !isWebApp(app) &&
      remote?.assetURL &&
      (!installed || updateAvailable || installed.legacy),
  );
  return {
    app,
    installed: installed || null,
    lookup: lookup || { kind: 'none' },
    busy: false,
    message: null,
    progress: null,
    updateAvailable,
    canInstall,
    unavailableHere: unavailableHere(app, installed, lookup),
    remoteVersion: remote ? pretty(remote.tag) : null,
    published: remote?.published || null,
  };
}

function releaseStatusText(row, { trashed = false } = {}) {
  if (isWebApp(row.app)) return 'WEBOVÁ APLIKACE';
  if (row.app.storeURL) return 'APP STORE';
  if (row.app.appStore && !row.app.repo) return 'JEŠTĚ NENÍ VYDÁNO';
  if (!supportsWindows(row.app)) {
    const platforms = Array.isArray(row.app.platforms) ? row.app.platforms : [];
    if (platforms.includes('ios') && !platforms.includes('macos')) return 'JEN IPHONE';
    return 'JEN MACOS';
  }
  if (row.lookup?.kind === 'release' && row.lookup.release?.macOnly && !row.lookup.release?.assetURL) {
    return 'JEN MACOS';
  }
  if (row.canInstall && row.installed?.legacy && !row.updateAvailable) return 'PŘESUNOUT DO PROGRAM FILES';
  if (row.canInstall) return 'K DISPOZICI K INSTALACI';
  if (row.installed?.legacy) return 'NAINSTALOVÁNO (APPDATA)';
  if (row.installed) return 'NAINSTALOVÁNO';
  if (trashed) return 'JE V KOŠI';
  switch (row.lookup?.kind) {
    case 'unavailable':
      return 'GITHUB NEDOSTUPNÝ';
    case 'none':
      return 'NEZKONTROLOVÁNO';
    case 'release':
      if (!row.lookup.release?.assetURL) return 'BEZ WINDOWS BALÍČKU';
      return 'BEZ VEŘEJNÉHO RELEASE';
    default:
      return 'NEZKONTROLOVÁNO';
  }
}

class Library {
  constructor({ catalogRoot, dataDir, installRoot, legacyInstallRoot } = {}) {
    this.catalog = loadCatalog(catalogRoot);
    this.dataDir = dataDir;
    this.installRoot = installRoot || installRootDir();
    this.legacyInstallRoot =
      legacyInstallRoot === undefined ? legacyInstallRootDir() : legacyInstallRoot;
    this.settings = loadSettings(dataDir);
    this.rows = this.catalog.map((app) => makeRow(app, null, { kind: 'none' }));
    this.checking = false;
    this.installingAll = false;
    this.query = '';
    this.lastChecked = null;
    this.launcherOffer = null;
    this.launcherProgress = null;
    this.cursor = { kind: 'idle' };
  }

  persist(partial) {
    this.settings = saveSettings(partial, this.dataDir);
  }

  async refreshUninstallEntries() {
    const found = scanInstalled(this.catalog, this.installRoot, this.legacyInstallRoot);
    await refreshUninstallEntries(found);
  }

  reloadInstalled() {
    const found = scanInstalled(this.catalog, this.installRoot, this.legacyInstallRoot);
    this.rows = this.rows.map((row) => {
      const installed = found[row.app.id] || null;
      const next = makeRow(row.app, installed, row.lookup);
      next.busy = row.busy;
      next.message = row.busy ? row.message : row.message;
      next.progress = row.progress;
      return next;
    });
  }

  visible() {
    const needle = this.query.trim().toLowerCase();
    const hidden = new Set(this.settings.hiddenIDs || []);
    const pinned = new Set(this.settings.pinnedIDs || []);
    const opens = this.settings.opens || {};
    return this.rows
      .filter((row) => !hidden.has(row.app.id))
      .filter((row) => {
        if (!needle) return true;
        const hay = `${row.app.name} ${row.app.subtitle} ${row.app.summary}`.toLowerCase();
        return hay.includes(needle);
      })
      .sort((lhs, rhs) => {
        const leftPin = pinned.has(lhs.app.id);
        const rightPin = pinned.has(rhs.app.id);
        if (leftPin !== rightPin) return leftPin ? -1 : 1;
        switch (this.settings.sort) {
          case 'nameDesc':
            return compareNames(rhs.app.name, lhs.app.name);
          case 'updated': {
            const byDate = new Date(rhs.published || 0) - new Date(lhs.published || 0);
            return byDate !== 0 ? byDate : compareNames(lhs.app.name, rhs.app.name);
          }
          case 'frequent': {
            const byOpens = (opens[rhs.app.id] || 0) - (opens[lhs.app.id] || 0);
            return byOpens !== 0 ? byOpens : compareNames(lhs.app.name, rhs.app.name);
          }
          default:
            return compareNames(lhs.app.name, rhs.app.name);
        }
      });
  }

  snapshot() {
    return {
      rows: this.rows.map((row) => ({
        ...row,
        releaseStatus: releaseStatusText(row, {
          trashed: Boolean(this.settings.trash?.[row.app.id]),
        }),
      })),
      visible: this.visible().map((row) => row.app.id),
      checking: this.checking,
      installingAll: this.installingAll,
      query: this.query,
      lastChecked: this.lastChecked,
      launcherOffer: this.launcherOffer,
      launcherProgress: this.launcherProgress,
      cursor: this.cursor,
      settings: this.settings,
      version: process.env.npm_package_version || null,
      updateCount: this.rows.filter((r) => r.updateAvailable || r.installed?.legacy).length,
    };
  }

  async checkUpdates() {
    if (this.checking) return this.snapshot();
    this.checking = true;
    try {
      this.reloadInstalled();
      for (const row of this.rows) {
        if (isWebApp(row.app)) {
          const idx = this.rows.findIndex((r) => r.app.id === row.app.id);
          this.rows[idx] = makeRow(this.rows[idx].app, this.rows[idx].installed, { kind: 'web' });
          continue;
        }
        if (!row.app.repo) continue;
        try {
          const offer = await lookupRelease(row.app.repo, { arch: currentArch() });
          const release = {
            tag: offer.tag || offer.version,
            assetName: offer.assetName || null,
            assetURL: offer.assetURL || null,
            sha256: offer.sha256 || null,
            macOnly: Boolean(offer.macOnly),
            published: offer.published || null,
          };
          const idx = this.rows.findIndex((r) => r.app.id === row.app.id);
          this.rows[idx] = makeRow(this.rows[idx].app, this.rows[idx].installed, {
            kind: 'release',
            release,
          });
        } catch (err) {
          const idx = this.rows.findIndex((r) => r.app.id === row.app.id);
          this.rows[idx].lookup = { kind: 'unavailable', reason: err.message };
          if (!this.rows[idx].installed) this.rows[idx].message = err.message;
        }
      }
      this.lastChecked = new Date().toISOString();
    } finally {
      this.checking = false;
    }
    return this.snapshot();
  }

  async install(id, onProgress) {
    const idx = this.rows.findIndex((r) => r.app.id === id);
    if (idx < 0) throw new Error('Aplikace není v katalogu.');
    const row = this.rows[idx];
    if (row.lookup?.kind !== 'release' || !row.lookup.release?.assetURL) {
      throw new Error(
        row.lookup?.kind === 'unavailable'
          ? row.lookup.reason
          : row.lookup?.release?.macOnly
            ? 'Veřejný release je jen pro macOS.'
            : 'Veřejný release nemá Windows balíček (.zip/.exe/.msi) s SHA256SUMS.',
      );
    }
    this.rows[idx].busy = true;
    this.rows[idx].progress = 0;
    this.rows[idx].message = 'Stahuji…';
    const wasLegacy = Boolean(row.installed?.legacy);
    try {
      const remote = row.lookup.release;
      const result = await installAsset({
        id: row.app.id,
        name: row.app.name,
        assetURL: remote.assetURL,
        assetName: remote.assetName,
        sha256: remote.sha256,
        version: pretty(remote.tag),
        exeNames: row.app.exeNames || [],
        root: this.installRoot,
        legacyRoot: this.legacyInstallRoot,
        allowAppDataFallback: true,
        onProgress: (msg, p) => {
          this.rows[idx].message = msg;
          this.rows[idx].progress = p;
          if (onProgress) onProgress(this.snapshot());
        },
      });
      this.reloadInstalled();
      const after = this.rows.findIndex((r) => r.app.id === id);
      this.rows[after].busy = false;
      this.rows[after].progress = null;
      this.rows[after].message = result.needsLaunchInstaller
        ? 'Balíček ověřen. Spouštím oficiální instalátor (jen ten soubor, nic dalšího).'
        : result.usedAppDataFallback
          ? `Program Files se nepodařilo${result.fallbackReason ? ` (${result.fallbackReason})` : ''}. Nainstalováno do AppData.`
          : wasLegacy
            ? 'Přesunuto do Program Files. Stará kopie v AppData byla odstraněna.'
            : null;
      return this.snapshot();
    } catch (err) {
      this.rows[idx].busy = false;
      this.rows[idx].progress = null;
      this.rows[idx].message = err.message;
      throw err;
    }
  }

  async resolveOpenPath(row) {
    const pathMod = require('path');
    const { isInstallerPackage, findMainExecutable } = require('./security');
    const { resolveInstalledAppExe } = require('./installer');
    let exePath = row.installed?.url;
    if (exePath && fs.existsSync(exePath) && !isInstallerPackage(exePath)) return exePath;
    const candidates = [];
    if (exePath) candidates.push(pathMod.dirname(exePath));
    for (const root of [row.installed?.installRoot, this.installRoot, this.legacyInstallRoot]) {
      if (!root) continue;
      try {
        candidates.push(appDir(row.app.id, root));
      } catch {
        /* ignore */
      }
    }
    for (const dir of candidates) {
      const found = findMainExecutable(dir, row.app.exeNames || []);
      if (found && !isInstallerPackage(found)) return found;
    }
    return resolveInstalledAppExe({
      name: row.app.name,
      exeNames: row.app.exeNames || [],
      installDir: row.installed?.installRoot
        ? appDir(row.app.id, row.installed.installRoot)
        : null,
    });
  }

  async open(id) {
    const row = this.rows.find((r) => r.app.id === id);
    if (isWebApp(row?.app)) {
      const opens = { ...(this.settings.opens || {}) };
      opens[id] = (opens[id] || 0) + 1;
      this.persist({ opens });
      return { kind: 'web', url: row.app.webURL };
    }
    if (!row?.installed?.url) throw new Error('Aplikace není nainstalovaná.');
    const exePath = await this.resolveOpenPath(row);
    if (!exePath) {
      throw new Error(
        'Nenašel jsem spustitelný soubor aplikace. Zástupce na ploše může fungovat — zkus Odinstalovat a Instalovat znovu.',
      );
    }
    const opens = { ...(this.settings.opens || {}) };
    opens[id] = (opens[id] || 0) + 1;
    this.persist({ opens });
    // Vyčisti starou hlášku o UAC fallbacku při běžném otevření.
    const idx = this.rows.findIndex((r) => r.app.id === id);
    if (idx >= 0 && this.rows[idx].message && /UAC/i.test(this.rows[idx].message)) {
      this.rows[idx].message = null;
    }
    const roots = allowedRoots(this.installRoot, this.legacyInstallRoot);
    roots.push(path.dirname(exePath));
    openInstalled(exePath, roots);
    return { kind: 'app' };
  }

  async uninstall(id) {
    const row = this.rows.find((r) => r.app.id === id);
    const root = row?.installed?.installRoot || this.installRoot;
    const dir = appDir(id, root);
    if (!fs.existsSync(dir)) throw new Error('Složka aplikace neexistuje.');
    await trashDir(dir, root);
    const trash = { ...(this.settings.trash || {}) };
    delete trash[id];
    this.persist({ trash });
    this.reloadInstalled();
    return this.snapshot();
  }

  async checkLauncher(currentVersion) {
    try {
      const offer = await lookupSelfUpdate(currentVersion);
      this.launcherOffer = offer
        ? {
            version: offer.version,
            asset: offer.assetURL,
            name: offer.assetName,
            sha256: offer.sha256,
          }
        : null;
      return this.launcherOffer;
    } catch (err) {
      this.launcherOffer = null;
      throw err;
    }
  }

  async installLauncher(currentVersion, execPath, onProgress) {
    if (!this.launcherOffer) throw new Error('Není co aktualizovat.');
    this.launcherProgress = 'STAHUJI…';
    if (onProgress) onProgress(this.launcherProgress);
    try {
      const offer = {
        version: this.launcherOffer.version,
        assetURL: this.launcherOffer.asset,
        assetName: this.launcherOffer.name,
        sha256: this.launcherOffer.sha256,
      };
      const prepared = await prepareSelfUpdate(offer, execPath);
      this.launcherProgress = 'PŘIPRAVUJI VÝMĚNU…';
      if (onProgress) onProgress(this.launcherProgress);
      if (prepared.kind === 'setup') {
        await spawnDetached(prepared.packagePath);
        this.launcherProgress = 'SPOUŠTÍM INSTALÁTOR…';
        if (onProgress) onProgress(this.launcherProgress);
        // NSIS nemůže přepsat běžící launcher — po startu setupu se ukonči.
        return { restart: true };
      }
      launchReplacer(prepared.payload, execPath);
      return { restart: true };
    } catch (err) {
      this.launcherProgress = null;
      throw err;
    }
  }

  async checkCursor() {
    try {
      const remote = await cursor.latestCursor();
      const installed = cursor.installedCursorVersion();
      if (installed && compareVersions(installed, remote.version) >= 0) {
        this.cursor = { kind: 'current', version: installed };
      } else {
        this.cursor = {
          kind: 'offer',
          version: remote.version,
          url: remote.url,
          installed: Boolean(installed),
        };
      }
    } catch (err) {
      this.cursor = { kind: 'failed', message: err.message };
    }
    return this.cursor;
  }

  async installCursor(onProgress) {
    if (this.cursor.kind !== 'offer') throw new Error('Cursor nemá nabídku k instalaci.');
    const url = this.cursor.url;
    const version = this.cursor.version;
    const osTmp = require('os').tmpdir();
    const dest = path.join(osTmp, `Cursor-${version}-setup.exe`);
    this.cursor = { kind: 'working', label: 'STAHUJI…' };
    if (onProgress) onProgress(this.snapshot());
    await cursor.downloadCursorInstaller(url, dest);
    cursor.launchCursorInstaller(dest);
    this.cursor = { kind: 'working', label: 'SPOUŠTÍM INSTALÁTOR…' };
    return this.snapshot();
  }
}

module.exports = {
  Library,
  makeRow,
  releaseStatusText,
  pretty,
  compareNames,
  supportsWindows,
  unavailableHere,
  macOnly,
  isWebApp,
};
