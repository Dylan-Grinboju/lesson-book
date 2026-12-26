import { test } from 'node:test';
import assert from 'node:assert/strict';
import { firestoreBackend, COLLECTIONS } from './store.js';

/** Just enough Firestore to count listeners and settle writes by hand. */
function setup() {
  const listeners = [];
  const writes = [];
  let attached = 0;
  const attach = (l) => {
    attached++;
    listeners.push(l);
    return () => listeners.splice(listeners.indexOf(l), 1);
  };
  const fs = {
    collection: (_db, ...path) => path.join('/'),
    doc: (_db, ...path) => path.join('/'),
    onSnapshot: (path, _options, next, error) => attach({ path, next, error }),
    onSnapshotsInSync: (_db, sync) => attach({ sync }),
    setDoc: () => new Promise((resolve, reject) => writes.push({ resolve, reject })),
  };
  const backend = firestoreBackend(fs, {}, {}, { currentUser: { uid: 'u' } });
  let status;
  backend.onStatus((s) => (status = s));
  const deliver = (fromCache = false) => {
    for (const l of [...listeners]) l.next?.({ docs: [], metadata: { fromCache, hasPendingWrites: false } });
    for (const l of [...listeners]) l.sync?.();
  };
  return { backend, listeners, writes, deliver, status: () => status, attached: () => attached };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));
const LISTENERS = COLLECTIONS.length + 1;

test('access denied stops all listeners and ignores cached results and late writes until account change', async () => {
  const t = setup();
  let calls = 0;
  t.backend.subscribe('u', () => calls++);
  t.deliver(true);
  assert.equal(calls, 1);
  t.backend.put('lessons', { id: 'offline' });
  const stale = [...t.listeners];
  stale[0].error({ code: 'permission-denied' });
  assert.equal(t.status().state, 'denied');
  assert.equal(t.listeners.length, 0);
  for (const listener of stale) {
    listener.next?.({ docs: [], metadata: {} });
    listener.sync?.();
  }
  t.writes[0].reject({ code: 'permission-denied' });
  await settle();
  assert.equal(t.status().state, 'denied');
  assert.equal(calls, 1);
  assert.equal(t.attached(), LISTENERS, 'no retries or extra access queries');
  assert.equal(t.writes.length, 1);

  t.backend.subscribe('other', () => calls++);
  t.deliver();
  assert.equal(calls, 2);
  assert.equal(t.status().state, 'synced');
});

test('a denied first visit never delivers a notebook or writes data', () => {
  const t = setup();
  t.backend.subscribe('u', () => assert.fail('unexpected notebook'));
  t.listeners[0].error({ code: 'permission-denied' });
  t.deliver();
  assert.equal(t.status().state, 'denied');
  assert.equal(t.listeners.length, 0);
  assert.equal(t.writes.length, 0);
});

test('a day change re-attaches each listener once and waits for the server', () => {
  const t = setup();
  let calls = 0;
  t.backend.subscribe('u', () => calls++);
  t.deliver();
  assert.equal(t.status().state, 'synced');
  assert.equal(t.attached(), LISTENERS);
  t.backend.subscribe('u', () => calls++, true);
  assert.equal(t.attached(), 2 * LISTENERS, 'read budget: one new query per collection');
  assert.equal(t.listeners.length, LISTENERS, 'the old listeners are gone');
  assert.equal(t.status().state, 'pending');
  t.deliver(true);
  assert.equal(t.status().state, 'pending', 'cached data does not count as synced');
  t.deliver();
  assert.equal(t.status().state, 'synced');
  assert.equal(calls, 3);
});

test('a queued write stays pending, and can still fail, across a day change', async (c) => {
  c.mock.method(console, 'error', () => {});
  const t = setup();
  t.backend.subscribe('u', () => {});
  t.backend.put('lessons', { id: 'a' });
  t.backend.put('lessons', { id: 'b' });
  t.backend.subscribe('u', () => {}, true);
  t.deliver();
  assert.equal(t.status().state, 'pending');
  t.writes[0].resolve();
  await settle();
  assert.equal(t.status().state, 'pending');
  t.writes[1].reject(new Error('quota'));
  await settle();
  assert.deepEqual(t.status(), { state: 'error', message: 'quota' });
});

test('writes of a previous user do not affect the next one', async () => {
  const t = setup();
  const stop = t.backend.subscribe('u', () => {});
  t.backend.put('lessons', { id: 'a' });
  stop();
  assert.equal(t.listeners.length, 0);
  t.backend.subscribe('other', () => {});
  t.deliver();
  assert.equal(t.status().state, 'synced');
  t.writes[0].reject(new Error('late'));
  await settle();
  assert.equal(t.status().state, 'synced');
});

test('a later write does not hide a listener that failed', async (c) => {
  c.mock.method(console, 'error', () => {});
  const t = setup();
  t.backend.subscribe('u', () => {});
  t.deliver();
  t.listeners[1].error(new Error('Quota exceeded'));
  assert.match(t.status().message, /Quota exceeded/);
  t.backend.put('lessons', { id: 'a' });
  t.writes[0].resolve();
  await settle();
  assert.equal(t.status().state, 'error');
  t.backend.subscribe('u', () => {}, true);
  t.deliver();
  assert.equal(t.status().state, 'synced');
});
