'use strict';

const assert = require('assert');
const https = require('https');
const { publicHeaders, assertNoAuthHeaders, cleanProcessEnv } = require('../lib/security');

async function main() {
  process.env.GITHUB_TOKEN = 'ghp_fake_for_header_test';
  process.env.GH_TOKEN = 'gho_fake_for_header_test';

  const headers = publicHeaders('application/vnd.github+json');
  assertNoAuthHeaders(headers);
  assert.ok(!Object.keys(headers).some((k) => k.toLowerCase() === 'authorization'));
  assert.equal(headers['User-Agent'], 'samek-launcher-windows');

  const originalRequest = https.request;
  let captured = null;
  https.request = function mock(options) {
    captured = options;
    const fake = {
      on(ev, cb) {
        if (ev === 'error') {
          process.nextTick(() => cb(new Error('network disabled in test')));
        }
        return fake;
      },
      end() {},
    };
    return fake;
  };

  const { requestOnce } = require('../lib/github');
  await requestOnce('https://api.github.com/repos/shaman12345677/Launcher/releases/latest').then(
    () => {
      throw new Error('requestOnce měl selhat (mock)');
    },
    () => {},
  );
  https.request = originalRequest;

  assert.ok(captured, 'https.request se musel zavolat');
  assertNoAuthHeaders(captured.headers || {});
  assert.ok(!captured.headers?.Authorization);
  assert.ok(!captured.headers?.authorization);

  const env = cleanProcessEnv(process.env);
  assert.equal(env.GITHUB_TOKEN, undefined);
  assert.equal(env.GH_TOKEN, undefined);

  delete process.env.GITHUB_TOKEN;
  delete process.env.GH_TOKEN;
  console.log('test-github-headers: OK');
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
