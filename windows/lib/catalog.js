'use strict';

const fs = require('fs');
const path = require('path');

function catalogPath(rootDir) {
  const candidates = [
    path.join(rootDir, 'catalog', 'apps.json'),
    path.join(rootDir, '..', 'catalog', 'apps.json'),
    process.resourcesPath ? path.join(process.resourcesPath, 'catalog', 'apps.json') : null,
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error('Nenalezen catalog/apps.json.');
}

function isWebApp(app) {
  return Boolean(app && app.kind === 'web');
}

function assertCatalogApp(app) {
  if (!app.id || !app.name) {
    throw new Error('Položka katalogu musí mít id a name.');
  }
  if (!isWebApp(app)) return;
  if (!app.webURL) {
    throw new Error(`${app.id}: webová aplikace musí mít webURL.`);
  }
  let url;
  try {
    url = new URL(app.webURL);
  } catch {
    throw new Error(`${app.id}: neplatné webURL.`);
  }
  if (url.protocol !== 'https:') {
    throw new Error(`${app.id}: webURL musí používat HTTPS.`);
  }
}

function loadCatalog(rootDir = path.join(__dirname, '..', '..')) {
  const file = catalogPath(rootDir);
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!raw || !Array.isArray(raw.apps)) {
    throw new Error('catalog/apps.json musí obsahovat pole apps.');
  }
  for (const app of raw.apps) {
    assertCatalogApp(app);
  }
  return raw.apps;
}

module.exports = {
  catalogPath,
  loadCatalog,
  isWebApp,
  assertCatalogApp,
};
