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

function loadCatalog(rootDir = path.join(__dirname, '..', '..')) {
  const file = catalogPath(rootDir);
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!raw || !Array.isArray(raw.apps)) {
    throw new Error('catalog/apps.json musí obsahovat pole apps.');
  }
  for (const app of raw.apps) {
    if (!app.id || !app.name) {
      throw new Error('Položka katalogu musí mít id a name.');
    }
  }
  return raw.apps;
}

module.exports = {
  catalogPath,
  loadCatalog,
};
