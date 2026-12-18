'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { parseSHA256Sums } = require('../lib/security');

function sha256(file) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(file));
  return hash.digest('hex');
}

function formatLine(hash, name) {
  return `${hash}  ${name}`;
}

function mergeSums(existingText, files) {
  const parsed = parseSHA256Sums(existingText || '');
  const order = [];
  const seen = new Set();
  for (const raw of String(existingText || '').split(/\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 2) continue;
    const name = parts[1].replace(/^[*?]/, '').split(/[/\\]/).pop();
    if (name && !seen.has(name)) {
      order.push(name);
      seen.add(name);
    }
  }
  for (const file of files) {
    const name = path.basename(file);
    parsed[name] = sha256(file);
    parsed[name.toLowerCase()] = parsed[name];
    if (!seen.has(name)) {
      order.push(name);
      seen.add(name);
    }
  }
  const lines = [];
  for (const name of order) {
    const hash = parsed[name] || parsed[name.toLowerCase()];
    if (hash && name.toUpperCase() !== 'SHA256SUMS') {
      lines.push(formatLine(hash, name));
    }
  }
  return `${lines.join('\n')}\n`;
}

function main() {
  const out = process.argv[2];
  const files = process.argv.slice(3);
  if (!out || !files.length) {
    console.error('použití: node sha256sums.js SHA256SUMS soubor [soubor…]');
    process.exit(1);
  }
  let existing = '';
  if (fs.existsSync(out)) existing = fs.readFileSync(out, 'utf8');
  const text = mergeSums(existing, files);
  fs.writeFileSync(out, text, 'utf8');
  process.stdout.write(text);
}

if (require.main === module) main();

module.exports = { sha256, mergeSums };
