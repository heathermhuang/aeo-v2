// Loaded only by the loopback browser test. The built app uses its normal
// routes, database, verifier, pinned probe and parser with synthetic DNS/HTTPS.
const dns = require('node:dns/promises');
const https = require('node:https');
const { EventEmitter } = require('node:events');
const { readFileSync } = require('node:fs');
const { syncBuiltinESMExports } = require('node:module');
const assert = require('node:assert/strict');

const host = 'docs.agent-search-fixture.example.com';
const state = () => JSON.parse(readFileSync(process.env.AEO_BROWSER_FIXTURE_FILE, 'utf8'));
for (const [method, target, result] of [
  ['resolve4', host, () => ['93.184.216.34']],
  ['resolve6', host, () => []],
  ['resolveTxt', '_liekan-verify.' + host, () => (state().txt ? [[state().txt]] : [])],
]) {
  const original = dns.Resolver.prototype[method];
  dns.Resolver.prototype[method] = function (name, ...options) {
    if (name === target) return Promise.resolve(result());
    return original.call(this, name, ...options);
  };
}
const request = https.request;
https.request = function (url, options, callback) {
  if (!(url instanceof URL) || url.hostname !== host) return request.apply(this, arguments);
  assert.equal(url.pathname, '/.well-known/search');
  const query = url.searchParams.get('q');
  assert.ok(
    query === 'Which formats does the fixture API accept?' ||
      /^Which formats does fixture example (?:[1-9]|10) accept\?$/.test(query),
  );
  assert.equal(options.headers.accept, 'text/markdown');
  assert.equal(options.servername, host);
  assert.equal(options.rejectUnauthorized, true);
  const req = new EventEmitter();
  req.destroy = error => {
    if (error) req.emit('error', error);
    req.emit('close');
  };
  req.end = () =>
    queueMicrotask(() => {
      const response = new EventEmitter();
      response.statusCode = 200;
      response.headers = { 'content-type': 'text/markdown; charset=utf-8' };
      response.destroy = () => req.emit('close');
      callback(response);
      const { published } = state();
      const excerpt = published
        ? 'The fixture API accepts text or JSON.'
        : 'The fixture API accepts JSON only.';
      response.emit(
        'data',
        Buffer.from(
          '# Search results for: "Fixture formats"\n\n' +
            '## docs/api/index.formats.md (score: 0.990)\n\n' +
            excerpt,
        ),
      );
      response.emit('end');
      req.emit('close');
    });
  return req;
};
syncBuiltinESMExports();

// Only the isolated server process sees this Google transport.
const fetchOriginal = global.fetch;
global.fetch = async (input, init) => {
  const req = new Request(input, init);
  const url = new URL(req.url);
  if (url.hostname === 'oauth2.googleapis.com') {
    const form = new URLSearchParams(await req.text());
    assert.equal(form.get('client_id'), 'fixture-google');
    if (form.get('grant_type') === 'authorization_code') {
      assert.equal(form.get('code'), 'only-browser-test');
      assert.ok(form.get('code_verifier'));
      return Response.json({ access_token: 'fixture-access', refresh_token: 'private-test-value' });
    }
    assert.equal(form.get('refresh_token'), 'private-test-value');
    return Response.json({ access_token: 'fixture-access' });
  }
  if (url.hostname === 'www.googleapis.com') {
    assert.equal(req.headers.get('authorization'), 'Bearer fixture-access');
    if (req.method === 'GET')
      return Response.json({
        siteEntry: [{ siteUrl: 'https://' + host + '/', permissionLevel: 'siteOwner' }],
      });
    const query = await req.json();
    assert.equal(query.scope, 'generativeAi');
    if (query.type === 'discover') return Response.json({ responseAggregationType: 'byPage' });
    const rows = [];
    if (query.dimensions[0] === 'date') {
      for (let d = Date.parse(query.startDate); d <= Date.parse(query.endDate); d += 86400000)
        rows.push({ keys: [new Date(d).toISOString().slice(0, 10)], clicks: 2, impressions: 40 });
    } else
      rows.push({
        keys: ['https://' + host + '/docs/guide?private=hidden'],
        clicks: 8,
        impressions: 97,
      });
    return Response.json({ rows });
  }
  return fetchOriginal(input, init);
};
