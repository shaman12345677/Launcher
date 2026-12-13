'use strict';

const https = require('https');
const http = require('http');
const fs = require('fs');
const path = require('path');
const {
  USER_AGENT,
  RELEASES_API,
  RELEASES_LATEST_HTML,
  UPDATE_REPO_FULL,
  assertAllowedUrl,
  assertNoAuthHeaders,
  publicHeaders,
  resolveRedirectLocation,
  tagFromReleasesUrl,
  isRateLimitResponse,
  formatRateLimitMessage,
  releaseDownloadUrl,
  parseSHA256Sums,
  parseSingleSha256File,
  pickWindowsAsset,
  assertSafeAssetName,
  hashForAsset,
  stripVersion,
  compareVersions,
  currentArch,
  macOnly,
} = require('./security');

const MAX_HOPS = 8;

function rateLimitError(statusCode, headers) {
  const err = new Error(formatRateLimitMessage(statusCode, headers));
  err.code = 'RATE_LIMIT';
  err.statusCode = statusCode;
  err.headers = headers;
  return err;
}

function requestOnce(rawUrl, { accept, method = 'GET', extraHosts = [] } = {}) {
  const url = assertAllowedUrl(rawUrl, 'request', extraHosts);
  const headers = publicHeaders(accept);
  delete headers.Authorization;
  delete headers.authorization;
  assertNoAuthHeaders(headers);
  const lib = url.protocol === 'https:' ? https : http;

  return new Promise((resolve, reject) => {
    const req = lib.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || undefined,
        path: `${url.pathname}${url.search}`,
        method,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode || 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
            url: rawUrl,
          });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

/**
 * Veřejný GitHub fetch bez ambient tokenu.
 * Redirecty se následují — finální URL musí projít allowlist.
 * 403/429 + remaining 0 → RATE_LIMIT.
 * Jiný 401/403 → jedna anonymní retry, pak chyba.
 */
async function githubData(rawUrl, accept, extraHosts = []) {
  let current = rawUrl;
  for (let hop = 0; hop < MAX_HOPS; hop += 1) {
    assertAllowedUrl(current, 'request', extraHosts);
    let res = await requestOnce(current, { accept, extraHosts });
    const next = resolveRedirectLocation(res.statusCode, res.headers, current);
    if (next) {
      assertAllowedUrl(next, 'redirect', extraHosts);
      current = next;
      continue;
    }

    const bodyText = res.body.toString('utf8');
    if (isRateLimitResponse(res.statusCode, res.headers, bodyText)) {
      throw rateLimitError(res.statusCode, res.headers);
    }
    if (res.statusCode === 401 || res.statusCode === 403) {
      res = await requestOnce(current, { accept, extraHosts });
      const retryNext = resolveRedirectLocation(res.statusCode, res.headers, current);
      if (retryNext) {
        assertAllowedUrl(retryNext, 'redirect', extraHosts);
        current = retryNext;
        continue;
      }
      const retryText = res.body.toString('utf8');
      if (isRateLimitResponse(res.statusCode, res.headers, retryText)) {
        throw rateLimitError(res.statusCode, res.headers);
      }
      if (res.statusCode === 401 || res.statusCode === 403) {
        throw new Error(
          `GitHub odpověděl HTTP ${res.statusCode}. Repozitář je veřejný — updater nepoužívá token.`,
        );
      }
    }
    if (res.statusCode !== 200) {
      throw new Error(`GitHub odpověděl ${res.statusCode} při načítání release.`);
    }
    return { body: res.body, finalUrl: current, headers: res.headers };
  }
  throw new Error('Příliš mnoho redirectů při načítání release.');
}

function downloadToFile(rawUrl, destPath, extraHosts = []) {
  return new Promise((resolve, reject) => {
    const start = (urlString, redirectsLeft, retriedAuth) => {
      let url;
      try {
        url = assertAllowedUrl(urlString, 'download', extraHosts);
      } catch (err) {
        reject(err);
        return;
      }
      const headers = publicHeaders('application/octet-stream');
      delete headers.Authorization;
      delete headers.authorization;
      assertNoAuthHeaders(headers);
      const lib = url.protocol === 'https:' ? https : http;
      const req = lib.get(
        {
          protocol: url.protocol,
          hostname: url.hostname,
          port: url.port || undefined,
          path: `${url.pathname}${url.search}`,
          headers,
        },
        (res) => {
          const code = res.statusCode || 0;
          if ([301, 302, 303, 307, 308].includes(code) && res.headers.location) {
            res.resume();
            if (redirectsLeft <= 0) {
              reject(new Error('Příliš mnoho redirectů při stahování.'));
              return;
            }
            const next = new URL(res.headers.location, urlString).href;
            try {
              assertAllowedUrl(next, 'redirect', extraHosts);
            } catch (err) {
              reject(err);
              return;
            }
            start(next, redirectsLeft - 1, retriedAuth);
            return;
          }
          if (isRateLimitResponse(code, res.headers)) {
            res.resume();
            reject(rateLimitError(code, res.headers));
            return;
          }
          if (code === 401 || code === 403) {
            res.resume();
            if (!retriedAuth) {
              start(rawUrl, 4, true);
              return;
            }
            reject(
              new Error(
                `Stažení selhalo (HTTP ${code}). Repozitář je veřejný — updater nepoužívá token.`,
              ),
            );
            return;
          }
          if (code < 200 || code >= 300) {
            res.resume();
            reject(new Error(`Stažení selhalo (HTTP ${code}).`));
            return;
          }
          try {
            assertAllowedUrl(urlString, 'final', extraHosts);
          } catch (err) {
            res.resume();
            reject(err);
            return;
          }
          const out = fs.createWriteStream(destPath);
          res.pipe(out);
          out.on('finish', () => resolve({ path: destPath, finalUrl: urlString }));
          out.on('error', reject);
        },
      );
      req.on('error', reject);
    };
    start(rawUrl, MAX_HOPS, false);
  });
}

async function fetchSHA256Sums(repoFull, tag, assets = []) {
  const sumsUrl = releaseDownloadUrl(repoFull, tag, 'SHA256SUMS');
  try {
    const tmp = path.join(
      require('os').tmpdir(),
      `launcher-sha256sums-${Date.now()}-${Math.random().toString(16).slice(2)}.txt`,
    );
    try {
      await downloadToFile(sumsUrl, tmp);
      const text = fs.readFileSync(tmp, 'utf8');
      const parsed = parseSHA256Sums(text);
      if (!Object.keys(parsed).length) {
        throw new Error('SHA256SUMS je prázdný nebo ve špatném formátu.');
      }
      return parsed;
    } finally {
      try {
        fs.unlinkSync(tmp);
      } catch {
        /* ignore */
      }
    }
  } catch (primary) {
    const sidecar = (assets || []).find((a) =>
      String(a.name || '')
        .toLowerCase()
        .endsWith('.sha256'),
    );
    if (!sidecar?.browser_download_url && !sidecar?.name) {
      throw new Error(
        `Release postrádá soubor SHA256SUMS. Bez něj instalaci odmítám. (${primary.message})`,
      );
    }
    const name = sidecar.name;
    const url = sidecar.browser_download_url || releaseDownloadUrl(repoFull, tag, name);
    const tmp = path.join(
      require('os').tmpdir(),
      `launcher-sha-${Date.now()}-${Math.random().toString(16).slice(2)}.txt`,
    );
    try {
      await downloadToFile(url, tmp);
      const text = fs.readFileSync(tmp, 'utf8');
      const assetName = name.replace(/\.sha256$/i, '');
      const parsed = {
        ...parseSHA256Sums(text),
        ...parseSingleSha256File(text, assetName),
      };
      if (!Object.keys(parsed).length) {
        throw new Error('Soubor .sha256 je prázdný nebo ve špatném formátu.');
      }
      return parsed;
    } finally {
      try {
        fs.unlinkSync(tmp);
      } catch {
        /* ignore */
      }
    }
  }
}

async function resolveLatestTagViaHtml(repoFull = UPDATE_REPO_FULL) {
  const latest = `https://github.com/${repoFull}/releases/latest`;
  let current = latest;
  for (let i = 0; i < MAX_HOPS; i += 1) {
    assertAllowedUrl(current, 'releases/latest');
    let res = await requestOnce(current, { method: 'HEAD', accept: 'text/html' });
    let next = resolveRedirectLocation(res.statusCode, res.headers, current);
    if (
      !next &&
      (res.statusCode === 405 ||
        res.statusCode === 403 ||
        res.statusCode === 302 ||
        res.statusCode === 301)
    ) {
      res = await requestOnce(current, { method: 'GET', accept: 'text/html' });
      next = resolveRedirectLocation(res.statusCode, res.headers, current);
    }
    if (next) {
      assertAllowedUrl(next, 'redirect');
      try {
        return tagFromReleasesUrl(next);
      } catch {
        current = next;
        continue;
      }
    }
    if (res.statusCode === 200) {
      return tagFromReleasesUrl(current);
    }
    throw new Error(`Nelze načíst releases/latest (HTTP ${res.statusCode}).`);
  }
  throw new Error('Příliš mnoho redirectů při zjišťování latest tagu.');
}

function offerFromHashes(repoFull, tag, hashes, arch, currentVersion) {
  const tagVersion = stripVersion(tag);
  if (currentVersion && compareVersions(currentVersion, tagVersion) >= 0) {
    return { upToDate: true, version: tagVersion, tag };
  }
  const assets = Object.keys(hashes)
    .filter((name, i, arr) => arr.indexOf(name) === i)
    .filter((name) => name.toUpperCase() !== 'SHA256SUMS')
    .filter((name) => name === path.basename(name))
    .map((name) => ({
      name,
      browser_download_url: releaseDownloadUrl(repoFull, tag, name),
    }));
  const asset = pickWindowsAsset(assets, arch);
  if (!asset) {
    return {
      upToDate: false,
      version: tagVersion,
      tag,
      assetURL: null,
      assetName: null,
      sha256: null,
      macOnly: macOnly(Object.keys(hashes)),
    };
  }
  assertSafeAssetName(asset.name);
  const expected = hashForAsset(hashes, asset.name);
  if (!expected) {
    throw new Error(`Je dostupná verze ${tagVersion}, ale chybí SHA256SUMS pro ${asset.name}.`);
  }
  assertAllowedUrl(asset.browser_download_url, 'asset');
  return {
    upToDate: false,
    version: tagVersion,
    tag: String(tag).startsWith('v') ? String(tag) : `v${tag}`,
    assetName: asset.name,
    assetURL: asset.browser_download_url,
    sha256: expected,
    macOnly: false,
  };
}

async function lookupViaHtml(repoFull, arch, currentVersion) {
  const tag = await resolveLatestTagViaHtml(repoFull);
  const hashes = await fetchSHA256Sums(repoFull, tag, []);
  return offerFromHashes(repoFull, tag, hashes, arch, currentVersion);
}

async function lookupViaApi(repoFull, arch, currentVersion) {
  const api = `https://api.github.com/repos/${repoFull}/releases/latest`;
  const { body } = await githubData(api, 'application/vnd.github+json');
  const release = JSON.parse(body.toString('utf8'));
  if (release.draft || release.prerelease) {
    throw new Error('Nejnovější GitHub release je draft nebo prerelease.');
  }
  const tag = release.tag_name;
  const tagVersion = stripVersion(tag);
  const published = release.published_at || null;
  if (currentVersion && compareVersions(currentVersion, tagVersion) >= 0) {
    return { upToDate: true, version: tagVersion, tag, published };
  }
  const hashes = await fetchSHA256Sums(repoFull, tag, release.assets || []);
  const offer = offerFromHashes(repoFull, tag, hashes, arch, currentVersion);
  offer.published = published;
  const picked = pickWindowsAsset(release.assets || [], arch);
  if (picked?.name && offer.assetName === picked.name) {
    offer.assetURL = releaseDownloadUrl(repoFull, tag, picked.name);
  }
  return offer;
}

async function lookupRelease(repoFull, { arch = currentArch(), currentVersion = null } = {}) {
  let htmlError = null;
  try {
    return await lookupViaHtml(repoFull, arch, currentVersion);
  } catch (err) {
    htmlError = err;
  }
  try {
    return await lookupViaApi(repoFull, arch, currentVersion);
  } catch (apiErr) {
    throw new Error(
      `Kontrola aktualizace selhala.\nBez API: ${htmlError?.message || htmlError}\nAPI: ${apiErr.message || apiErr}`,
    );
  }
}

module.exports = {
  requestOnce,
  githubData,
  downloadToFile,
  fetchSHA256Sums,
  resolveLatestTagViaHtml,
  offerFromHashes,
  lookupViaHtml,
  lookupViaApi,
  lookupRelease,
  RELEASES_API,
  RELEASES_LATEST_HTML,
  UPDATE_REPO_FULL,
  USER_AGENT,
};
