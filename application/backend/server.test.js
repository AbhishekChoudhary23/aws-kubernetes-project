const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { app } = require('./server');

let server;
let baseUrl;

before(async () => {
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((resolve) => server.close(resolve)));

test('health and readiness probes return 200', async () => {
  assert.equal((await fetch(`${baseUrl}/healthz`)).status, 200);
  assert.equal((await fetch(`${baseUrl}/readyz`)).status, 200);
});

test('status endpoint returns the requested code', async () => {
  for (const code of [200, 204, 403, 503]) {
    assert.equal((await fetch(`${baseUrl}/api/status/${code}`)).status, code);
  }
});

test('unsupported status codes are rejected with 400', async () => {
  assert.equal((await fetch(`${baseUrl}/api/status/418`)).status, 400);
  assert.equal((await fetch(`${baseUrl}/api/status/abc`)).status, 400);
});

test('metrics expose request counter and latency histogram, excluding probes', async () => {
  await fetch(`${baseUrl}/api/status/500`);
  const body = await (await fetch(`${baseUrl}/metrics`)).text();

  assert.match(body, /http_requests_total\{method="GET",route="\/api\/status\/:code",status="500"\} \d+/);
  assert.match(body, /http_request_duration_seconds_bucket\{/);
  assert.doesNotMatch(body, /http_requests_total\{[^}]*route="\/healthz"/);
});
