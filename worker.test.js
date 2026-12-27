import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from './_worker/index.js';

const env = { APP_URL: 'https://app.test/lesson-book/', PROJECT_ID: 'demo-lesson-book',
  DRIVE_PRODUCTION: true, DRIVE_CLIENT_ID: 'client', DRIVE_CLIENT_SECRET: 'synthetic-secret' };
const auth = { code: 'example', verifier: 'v'.repeat(43) };
const lease = crypto.randomUUID();

function setup(t) {
  const saved = { lease, exchanges: 0 };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.startsWith('https://firestore.googleapis.com/')) {
      assert.equal(options.headers.authorization, 'Bearer a.b.c');
      const [name] = JSON.parse(options.body).documents;
      assert.match(name, /\/users\/\w+\/private\/drive$/);
      if (saved.deny) return new Response(null, { status: 403 });
      return Response.json([saved.grant ? { found: { name, fields: {
        grant: { stringValue: saved.grant }, lease: { stringValue: saved.lease },
      } } } : { missing: name }]);
    }
    assert.equal(url, 'https://oauth2.googleapis.com/token');
    saved.exchanges++;
    const form = options.body;
    assert.equal(form.get('client_secret'), env.DRIVE_CLIENT_SECRET);
    if (form.has('code')) {
      assert.equal(form.get('redirect_uri'), env.APP_URL + 'drive.html');
      assert.equal(form.get('code_verifier'), auth.verifier);
      return Response.json({ access_token: 'short', refresh_token: 'long-lived',
        scope: 'https://www.googleapis.com/auth/drive.file', ...saved.result });
    }
    assert.equal(form.get('refresh_token'), 'long-lived');
    if (saved.revoked) return Response.json({ error: 'invalid_grant' }, { status: 400 });
    return Response.json({ access_token: 'renewed', ...saved.result });
  });
  const send = (data, config = env, origin = 'https://app.test') => {
    const body = JSON.stringify({ uid: 'owner', ...data });
    return worker.fetch(new Request('https://worker.test/access', {
      method: 'POST', body, headers: { Authorization: 'Bearer a.b.c', Origin: origin,
        'Content-Type': 'application/json', 'Content-Length': String(body.length) },
    }), config);
  };
  return { saved, send };
}

test('the Worker accepts only the configured origin, approved account, permanent grant and narrow scope', async t => {
  const { saved, send } = setup(t);
  assert.equal((await send(auth, env, 'https://other.test')).status, 403);
  assert.equal((await send(auth, { ...env, DRIVE_PRODUCTION: false })).status, 503);
  assert.equal((await send({ ...auth, uid: '../someone' })).status, 400);
  saved.deny = true;
  assert.equal((await send(auth)).status, 403);
  assert.equal(saved.exchanges, 0);
  saved.deny = false;
  for (const result of [{ refresh_token: '' }, { scope: 'https://www.googleapis.com/auth/drive' },
    { refresh_token_expires_in: 604800 }]) {
    saved.result = result;
    const data = await (await send(auth)).json();
    assert.ok(data.error && !data.grant && !data.token);
  }
});

test('only the current owner and reservation can renew, disconnect invalidates the stored permission', async t => {
  const { saved, send } = setup(t);
  const data = await (await send(auth)).json();
  assert.equal(data.token, 'short');
  assert.ok(data.grant && !JSON.stringify(data).includes('long-lived'));
  saved.grant = data.grant;
  assert.deepEqual(await (await send({ lease })).json(), { grant: saved.grant, token: 'renewed' });
  assert.equal((await send({ lease: crypto.randomUUID() })).status, 409);
  assert.deepEqual(await (await send({ lease, uid: 'other' })).json(), { error: 'reconnect' });
  assert.equal(saved.exchanges, 2);
  saved.revoked = true;
  assert.deepEqual(await (await send({ lease })).json(), { error: 'reconnect' });
  saved.grant = null;
  assert.equal((await send({ lease, grant: data.grant })).status, 409);
  assert.equal(saved.exchanges, 3);
});
