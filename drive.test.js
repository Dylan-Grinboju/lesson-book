import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { driveBackup, due } from './drive.js';
import { changes, digest } from './snapshots.js';

const user = { uid: 'owner', email: 'teacher@example.test', getIdToken: async () => 'firebase-token' };
const book = () => ({ students: [{ id: 's', name: 'בדיקה', slots: [] }],
  lessons: [{ id: 'l', studentId: 's', price: 200 }], bills: [{ id: 'b' }], extraIncome: [{ id: 'e' }] });

function setup(t) {
  const files = new Map(), watchers = new Set();
  const counts = { reads: 0, writes: 0, deletes: 0, worker: 0, google: 0, uploads: 0 };
  const sim = { day: '2026-12-27', data: book(), email: user.email, state: null, files, counts };
  const store = {
    watch(fn) {
      watchers.add(fn);
      counts.reads++;
      queueMicrotask(() => fn(sim.state));
      return () => watchers.delete(fn);
    },
    async read() { counts.reads++; return sim.state; },
    async change(update) {
      counts.reads++;
      const result = update(sim.state);
      if (result !== undefined) {
        if (result === null) counts.deletes++;
        else counts.writes++;
        sim.state = result;
        for (const fn of watchers) fn(result);
      }
      return result;
    },
  };
  sim.device = () => {
    const d = driveBackup({
      store, user, endpoint: 'https://worker.test/access', today: () => sim.day, ready: () => sim.data,
      changed() {}, prompt: async () => ({ code: 'consent', verifier: 'example' }),
    });
    t.after(() => d.stop());
    return d;
  };
  let pending;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url === 'https://worker.test/access') {
      counts.worker++;
      counts.reads++; // Worker's Firestore authorization
      assert.equal(init.headers.Authorization, 'Bearer firebase-token');
      const params = JSON.parse(init.body);
      assert.deepEqual(Object.keys(params).sort(), params.code ? ['code', 'uid', 'verifier'] : ['lease', 'uid']);
      assert.ok(params.code || params.lease === sim.state.lease);
      return Response.json(sim.revoked ? { error: 'reconnect' } : { token: 'short', grant: 'sealed' });
    }
    const { origin, pathname, searchParams } = new URL(url);
    assert.equal(origin, 'https://www.googleapis.com');
    assert.equal(init.headers.Authorization, 'Bearer short');
    counts.google++;
    if (pathname.endsWith('/about')) return Response.json({ user: { emailAddress: sim.email } });
    if (pathname.endsWith('/generateIds')) return Response.json({ ids: ['id' + files.size] });
    if (init.method === 'PUT') {
      counts.uploads++;
      const hash = await digest(init.body);
      const item = { ...pending, modifiedTime: sim.day + 'T10:00:00Z', shared: false, ownedByMe: true,
        trashed: false, sha256Checksum: sim.corrupt ? 'wrong' : hash };
      files.set(item.id, { item, json: new TextDecoder().decode(init.body) });
      if (sim.lost) throw Error('lost response');
      return Response.json(item);
    }
    if (init.method) {
      const id = pathname.split('/').at(-1);
      pending = { ...files.get(id)?.item, ...JSON.parse(init.body) };
      if (sim.beforePut) await sim.beforePut();
      const location = (sim.host || origin) + pathname + '?upload_id=x';
      return new Response(null, { headers: { Location: location } });
    }
    if (searchParams.has('q')) {
      const results = [...files.values()].map(x => x.item)
        .filter(x => searchParams.get('q').includes(x.appProperties.lessonBook));
      return Response.json({ files: results });
    }
    return Response.json(files.get(pathname.split('/').at(-1)).item);
  });
  return sim;
}

async function waitFor(fn) {
  for (let n = 0; n < 150 && !fn(); n++) await delay(10);
  assert.ok(fn());
}

test('daily one-way JSON, account-wide resume, monthly rollover, disconnect and bounded Firestore work', async t => {
  const s = setup(t);
  const first = s.device();
  await delay(5);
  assert.deepEqual(s.counts, { reads: 1, writes: 0, deletes: 0, worker: 0, google: 0, uploads: 0 });
  await first.connect();
  await waitFor(() => s.state?.day === s.day);
  assert.deepEqual(s.counts, { reads: 8, writes: 4, deletes: 0, worker: 2, google: 6, uploads: 1 });
  const exported = JSON.parse(s.files.get('id0').json);
  assert.equal(exported.app, 'lesson-book');
  assert.equal(exported.version, 1);
  assert.deepEqual(changes(s.data, exported), []);
  assert.equal('grant' in exported, false);
  first.stop();
  const second = s.device();
  await delay(5);
  s.data.students[0].name = 'עדכון';
  second.wake();
  await delay(10);
  assert.equal(s.counts.reads, 9);
  assert.equal(s.counts.uploads, 1);
  s.day = '2026-12-28';
  second.wake();
  await waitFor(() => s.state.day === s.day);
  assert.deepEqual(s.counts, { reads: 13, writes: 6, deletes: 0, worker: 3, google: 10, uploads: 2 });
  assert.equal(s.files.size, 1);
  const old = s.files.get('id0').json;
  assert.deepEqual(changes(s.data, JSON.parse(old)), []);
  s.day = '2027-01-01';
  second.wake();
  await waitFor(() => s.state.day === s.day);
  assert.equal(s.files.size, 2);
  assert.equal(s.files.get('id0').json, old);
  await second.disconnect();
  assert.equal(s.state, null);
  assert.equal(s.counts.deletes, 1);
  assert.equal(s.files.size, 2);
  await second.connect();
  await waitFor(() => s.state.day === s.day);
  assert.equal(s.counts.uploads, 3);
});

test('two devices, ten years of data, lost response and retry without a duplicate upload', async t => {
  const s = setup(t);
  s.data.lessons = Array.from({ length: 24277 }, (_, i) => ({ id: crypto.randomUUID(), studentId: 's',
    date: '2026-12-01', time: '15:00', status: 'held', pay: 'month', price: 150, note: 'בדיקה ' + i }));
  s.state = { grant: 'sealed' };
  s.lost = true;
  const a = s.device(), b = s.device();
  await waitFor(() => s.state.error === 'network');
  assert.equal(s.counts.uploads, 1);
  assert.equal(s.state.last, undefined);
  assert.ok(s.state.creating);
  assert.deepEqual(s.counts, { reads: 7, writes: 3, deletes: 0, worker: 1, google: 5, uploads: 1 });
  const json = s.files.get('id0').json;
  t.diagnostic('24280 records, ' + Buffer.byteLength(json) + ' JSON bytes');
  assert.deepEqual(changes(s.data, JSON.parse(json)), []);
  s.lost = false;
  await Promise.all([a.retry(), b.retry()]);
  assert.equal(s.state.day, s.day);
  assert.equal(s.counts.uploads, 1);
  assert.equal(s.counts.writes, 5);
  assert.equal(s.counts.reads, 11);
  assert.equal(s.counts.google, 7);
});

test('wrong account, revoked access, unsafe upload URL, sync loss or disconnect prevent sending records', async t => {
  for (const mode of ['account', 'reconnect', 'host', 'sync', 'disconnect']) await t.test(mode, async t => {
    const s = setup(t);
    s.state = { grant: 'sealed' };
    if (mode === 'account') s.email = 'other@example.test';
    if (mode === 'reconnect') s.revoked = true;
    if (mode === 'host') s.host = 'https://other.test';
    if (mode === 'sync') s.beforePut = () => { s.data = null; };
    if (mode === 'disconnect') s.beforePut = () => { s.state = null; };
    const device = s.device();
    await waitFor(() => !s.state || s.state.error);
    device.stop();
    assert.equal(s.counts.uploads, 0);
    assert.ok(!s.state?.last);
    if (mode === 'account' || mode === 'reconnect') assert.equal(s.state.error, mode);
  });
});

test('checksum mismatch is not success and shared files cannot be overwritten', async t => {
  const s = setup(t);
  s.state = { grant: 'sealed' };
  s.corrupt = true;
  const device = s.device();
  await waitFor(() => s.state.error);
  assert.ok(!s.state.last);
  s.files.get('id0').item.shared = true;
  s.day = '2026-12-28';
  await device.retry();
  assert.equal(s.state.error, 'file');
  assert.equal(s.counts.uploads, 1);
});

test('bounded retries, interrupted reservations and reconnect requirements', () => {
  const day = '2026-12-27', initial = { grant: 'sealed', attempts: 3, attemptDay: day, retry: 100 };
  assert.equal(due(initial, day, 0), Infinity);
  assert.equal(due(initial, '2026-12-28', 0), 0);
  assert.equal(due({ ...initial, attempts: 2 }, day, 0), 100);
  assert.equal(due({ ...initial, lease: 'held', until: 200 }, day, 0, true), 200);
  assert.equal(due({ ...initial, error: 'reconnect' }, '2026-12-28', 0), Infinity);
});

test('an unready notebook waits, then a foreign Google account cannot enable Drive', async t => {
  const s = setup(t);
  s.email = 'other@example.test';
  const device = s.device();
  await delay(5);
  await device.connect();
  assert.equal(device.status().error, 'account');
  assert.equal(s.state, null);
  assert.equal(s.counts.writes, 0);
  s.data = null;
  s.email = user.email;
  await device.connect();
  await delay(5);
  assert.equal(s.counts.writes, 1);
  assert.equal(s.counts.uploads, 0);
  s.data = book();
  device.wake();
  await waitFor(() => s.state.day === s.day);
  assert.equal(s.counts.uploads, 1);
});
