import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash, randomUUID, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { COLLECTIONS, changes, expired, pack, unpack, snapshotStore } from './snapshots.js';
import { addDays, billId, yearByMonth } from './logic.js';
import { driveStore, firestoreBackend } from './store.js';
import worker from './_worker/index.js';
import { setTimeout as delay } from 'node:timers/promises';

function notebook() {
  return {
    students: [{ id: 'a', name: 'בדיקה', price: 180, slots: [] }],
    lessons: [{ id: 'l', studentId: 'a', date: '2026-03-10', status: 'held', price: 150, pay: 'month' }],
    bills: [{ id: '2026-03_a', studentId: 'a', month: '2026-03', paid: true, paidAmount: 150, receipt: true }],
    extraIncome: [{ id: 'e', month: '2026-03', amount: 120, note: 'ניסוי' }],
  };
}

test('parent names round trip in one student record and require no changes on retry', async () => {
  const original = notebook();
  const edited = notebook();
  Object.assign(edited.students[0], { parent1Name: 'דנה', parent2Name: 'יובל' });
  const { parts, hash } = await pack('owner', edited);
  assert.equal(parts.length, 1);
  const restored = await unpack('owner', { count: 1, hash }, parts);
  assert.deepEqual(changes(original, restored), [
    { col: 'students', id: 'a', before: original.students[0], after: edited.students[0] },
  ]);
  assert.deepEqual(changes(edited, restored), []);
});

test('compressed snapshots round trip ten years and reject missing, corrupt and foreign data', async t => {
  const data = { students: [], lessons: [], bills: [], extraIncome: [] };
  for (let n = 0; n < 40; n++) {
    const studentId = randomUUID();
    data.students.push({ id: studentId, name: 'בדיקה ' + n, price: 180, slots: [] });
    for (let i = 0; i < 120; i++) {
      const month = (2016 + Math.floor(i / 12)) + '-' + String(i % 12 + 1).padStart(2, '0');
      if (n < 2) data.extraIncome.push({ id: randomUUID(), month, amount: 130 });
      for (const day of ['01', '08', '15', '22']) {
        data.lessons.push({ id: randomUUID(), studentId, date: month + '-' + day,
          time: '15:00', status: 'held', pay: 'month', price: 150 });
      }
      data.bills.push({ id: billId(month, studentId), studentId, month, paidAmount: 600, receipt: true, paid: true });
    }
  }
  const normal = await pack('owner', data);
  t.diagnostic(`24280 records, ${normal.parts.reduce((n,p) => n + p.length, 0)} bytes, ${normal.parts.length} part(s)`);
  assert.ok(normal.parts.length <= 2);
  data.students[0].notes = randomBytes(300000).toString('base64');
  const { parts, hash } = await pack('owner', data);
  assert.ok(parts.length > 1);
  const meta = { count: parts.length, hash };
  const copy = await unpack('owner', meta, parts);
  assert.deepEqual(copy, data);
  assert.deepEqual(changes(data, copy), []);
  assert.deepEqual(yearByMonth(copy.lessons, copy.bills, 2020, copy.extraIncome), Array(12).fill(24260));
  await assert.rejects(unpack('other', meta, parts));
  await assert.rejects(unpack('owner', meta, parts.slice(1)));
  parts[0][0] ^= 1;
  await assert.rejects(unpack('owner', meta, parts));
});

test('retention keeps 30 active days, 12 first-of-month copies and three safety copies', () => {
  const history = [];
  for (let i = 0; i < 460; i++) {
    const day = addDays('2024-01-01', i);
    history.unshift({ day, kind: day.endsWith('-01') ? 'monthly' : 'daily' });
  }
  const recent = history.slice(0, 30);
  const monthly = history.filter(d => d.kind === 'monthly').slice(0, 12);
  for (let i = 0; i < 5; i++) history.unshift({ kind: 'safety' });
  const keep = new Set([...recent, ...monthly, ...history.slice(0, 3)]);
  assert.deepEqual(expired(history), history.filter(m => !keep.has(m)));
});

test('restore adds missing, updates changed, removes later records and ignores key order', () => {
  const current = notebook();
  current.students = [{ name: 'בדיקה', slots: [], price: 180, id: 'a' }];
  current.bills[0].receipt = false;
  current.lessons = [];
  current.extraIncome.push({ id: 'later', amount: 5 });
  assert.deepEqual(changes(current, notebook()).map(d => [d.id, !!d.before, !!d.after]),
    [['l', false, true], ['2026-03_a', true, true], ['later', true, false]]);
  current.students.push(current.students[0]);
  assert.throws(() => changes(current, notebook()));
});

// Run only against an explicitly selected local emulator. Never load the app config.
test('Firestore emulator: permissions, concurrent saves, budgets and safe rollback', {
  skip: !process.env.LESSON_BOOK_EMULATOR_PORT,
}, async t => {
  const require = createRequire(import.meta.url);
  const { initializeApp, deleteApp } = require('firebase/app');
  const fs = require('firebase/firestore');
  fs.setLogLevel('silent');
  const port = Number(process.env.LESSON_BOOK_EMULATOR_PORT);
  const uid = randomUUID(), other = randomUUID();
  const email = id => `${id}@example.test`;
  const fingerprint = id => createHash('sha256').update(id + ':' + email(id)).digest('hex');
  // Only the local emulator receives the two synthetic identities.
  const source = readFileSync(new URL('firestore.rules', import.meta.url), 'utf8');
  const install = async content => {
    const res = await fetch(`http://127.0.0.1:${port}/emulator/v1/projects/demo-lesson-book:securityRules`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rules: { files: [{ name: 'firestore.rules', content }] } }),
    });
    assert.ok(res.ok, await res.text());
  };
  await install(source.replace(/'[0-9a-f]{64}'/, `'${fingerprint(uid)}', '${fingerprint(other)}'`));
  t.after(() => install(source));
  const connect = (user, claims = {}) => {
    const app = initializeApp({ projectId: 'demo-lesson-book' }, randomUUID());
    t.after(() => deleteApp(app));
    const db = fs.getFirestore(app);
    fs.connectFirestoreEmulator(db, '127.0.0.1', port, {
      mockUserToken: {
        sub: user, email: email(user), email_verified: true,
        firebase: { sign_in_provider: 'google.com' }, ...claims,
      },
    });
    return db;
  };
  const db = connect(uid), stranger = connect(other, { email: email(other).toUpperCase() });
  const denied = e => e.code === 'permission-denied';
  const drive = driveStore(fs, db, uid, () => true);
  const peer = driveStore(fs, connect(uid), uid, () => true);
  const foreign = driveStore(fs, stranger, uid, () => true);
  await assert.rejects(foreign.read(), denied);
  await assert.rejects(foreign.change(() => ({ grant: 'wrong' })), denied);
  // Exercise the Worker's actual REST request against the same emulator rules.
  const originalFetch = globalThis.fetch;
  const local = t.mock.method(globalThis, 'fetch', (url, init) => {
    if (url === 'https://oauth2.googleapis.com/token') return Response.json({
      access_token: 'test', refresh_token: 'fake', scope: 'https://www.googleapis.com/auth/drive.file',
    });
    if (url.startsWith('http://127.0.0.1:')) return originalFetch(url, init);
    assert.ok(url.startsWith('https://firestore.googleapis.com/'));
    // The emulator uses an unsigned JWT, unlike production Firebase.
    init.headers.authorization = init.headers.authorization.replace(/\.test$/, '.');
    return originalFetch(url.replace('https://firestore.googleapis.com', 'http://127.0.0.1:' + port), init);
  });
  const exchange = async (sub, params) => {
    const token = require('@firebase/util').createMockUserToken({
      sub, email: email(sub), email_verified: true, firebase: { sign_in_provider: 'google.com' },
    }, 'demo-lesson-book');
    const body = JSON.stringify({ uid, ...params });
    return worker.fetch(new Request('https://worker.test/access', {
      method: 'POST', body, headers: { Origin: 'https://app.test', Authorization: 'Bearer ' + token + 'test',
        'Content-Type': 'application/json', 'Content-Length': String(body.length) },
    }), { APP_URL: 'https://app.test/', PROJECT_ID: 'demo-lesson-book', DRIVE_PRODUCTION: true,
      DRIVE_CLIENT_ID: 'test', DRIVE_CLIENT_SECRET: 'test' });
  };
  const params = { code: 'test', verifier: 'x'.repeat(43) };
  assert.notEqual((await exchange(other, params)).status, 200);
  const { grant } = await (await exchange(uid, params)).json();
  assert.ok(grant);
  const lease = randomUUID();
  await drive.change(() => ({ grant, lease }));
  assert.equal((await (await exchange(uid, { lease })).json()).token, 'test');
  local.mock.restore();
  await drive.change(() => ({ grant: 'sealed' }));
  const claim = old => old.lease ? undefined : { ...old, lease: randomUUID() };
  const winners = await Promise.all([drive.change(claim), peer.change(claim)]);
  assert.equal(winners.filter(Boolean).length, 1);
  assert.deepEqual(await peer.read(), winners.find(Boolean));
  await peer.change(() => null);
  assert.equal(await drive.read(), undefined);
  const student = (client, id) => fs.doc(client, 'users', id, 'students', 'test');
  await fs.getDocFromServer(student(stranger, other));
  await assert.rejects(fs.setDoc(student(stranger, uid), {}), denied);
  const outsider = randomUUID();
  for (const [id, claims] of [
    [outsider, {}], [outsider, { email: email(uid) }], [uid, { email: email(other) }],
    [uid, { email_verified: false }], [uid, { firebase: { sign_in_provider: 'password' } }],
  ]) {
    const client = connect(id, claims);
    await assert.rejects(fs.getDocFromServer(student(client, id)), denied);
    await assert.rejects(fs.setDoc(student(client, id), {}), denied);
    const entry = fs.doc(client, 'snapshots', id, 'entries', '2026-03-12');
    const part = fs.doc(entry, 'parts', '0');
    const meta = { kind: 'daily', created: fs.serverTimestamp() };
    await assert.rejects(fs.getDocFromServer(entry), denied);
    await assert.rejects(fs.getDocFromServer(part), denied);
    await assert.rejects(fs.setDoc(entry, { ...meta, day: entry.id, count: 1, hash: 'a'.repeat(64) }), denied);
    await assert.rejects(fs.setDoc(part, { ...meta, bytes: fs.Bytes.fromUint8Array(new Uint8Array([1])) }), denied);
  }
  const budget = { reads: 0, writes: 0, deletes: 0 };
  const counted = {
    ...fs,
    async getDocFromServer(r) { budget.reads++; return fs.getDocFromServer(r); },
    async getDocsFromServer(q) {
      const docs = await fs.getDocsFromServer(q);
      budget.reads += Math.max(1, docs.size);
      return docs;
    },
    writeBatch(db) {
      const batch = fs.writeBatch(db);
      return {
        set(...args) { budget.writes++; batch.set(...args); },
        delete(r) { budget.deletes++; batch.delete(r); },
        commit() { return batch.commit(); },
      };
    },
    runTransaction(db, fn, opts) {
      return fs.runTransaction(db, tx => fn({
        get(r) { budget.reads++; return tx.get(r); },
        set(...args) { budget.writes++; tx.set(...args); },
        delete(r) { budget.deletes++; tx.delete(r); },
      }), opts);
    },
  };
  const store = snapshotStore(counted, db, uid, () => true);
  const day = '2026-03-12', original = notebook();
  const saved = await store.save(day, original);
  assert.equal(saved.kind, 'monthly');
  assert.deepEqual(budget, { reads: 3, writes: 2, deletes: 0 });
  await store.save(day, original);
  const current = notebook();
  current.bills[0].receipt = false;
  await store.save(day, current);
  assert.deepEqual(budget, { reads: 5, writes: 2, deletes: 0 });
  assert.deepEqual(await store.load(saved), original);
  const path = ['snapshots', uid, 'entries', day];
  for (const location of [path, [...path, 'parts', '0']]) {
    await assert.rejects(fs.getDocFromServer(fs.doc(stranger, ...location)), denied);
    await assert.rejects(fs.updateDoc(fs.doc(db, ...location), { kind: 'daily' }), denied);
    await assert.rejects(fs.deleteDoc(fs.doc(db, ...location)), denied);
  }
  const second = snapshotStore(fs, connect(uid), uid, () => true);
  const race = await Promise.all([store.save('2026-03-13', original), second.save('2026-03-13', current)]);
  assert.equal(race[0].hash, race[1].hash);
  assert.equal(race[0].kind, 'daily');
  assert.equal((await store.list()).length, 2);
  const ref = (c, d) => fs.doc(db, 'users', uid, c, d.id);
  for (const c of COLLECTIONS) await fs.setDoc(ref(c, current[c][0]), current[c][0]);
  const bill = ref('bills', current.bills[0]);
  const diff = changes(current, original);
  const before = { ...budget };
  await store.restore(day, current, diff, n => assert.equal(n, 1));
  assert.equal(budget.writes - before.writes, 3); // safety metadata + part + one edit
  assert.equal(budget.reads - before.reads, 5); // history, safety metadata + readback, conflict check
  assert.deepEqual((await fs.getDocFromServer(bill)).data(), original.bills[0]);
  const safety = (await store.list()).find(m => m.kind === 'safety');
  assert.deepEqual(await store.load(safety), current);
  await fs.updateDoc(bill, { paidAmount: 500 });
  await assert.rejects(store.restore(day, current, diff, () => assert.fail()));
  assert.equal((await fs.getDocFromServer(bill)).data().paidAmount, 500);

  // Fail the second transaction and resume from the records the first one committed.
  const live = notebook();
  live.bills[0].paidAmount = 500;
  const bulk = structuredClone(live);
  bulk.students[0].notes = randomBytes(820000).toString('base64');
  const split = await store.save('2026-04-01', bulk);
  assert.equal(split.count, 2);
  assert.deepEqual(await store.load(split), bulk);
  bulk.students[0].notes = 'test';
  for (let i = 0; i < 200; i++) bulk.extraIncome.push({ id: 'item' + i, month: '2026-03', amount: i + 1 });
  const interrupt = snapshotStore(fs, db, uid, () => true);
  const conflict = ref('extraIncome', bulk.extraIncome.at(-1));
  await fs.setDoc(conflict, { id: 'item199', month: '2026-03', amount: 5 });
  let completed = 0;
  await assert.rejects(interrupt.restore(day, live, changes(live, bulk), n => { completed = n; }));
  assert.equal(completed, 200);
  const readBack = async () => Object.fromEntries(await Promise.all(COLLECTIONS.map(async col => {
    const docs = await fs.getDocsFromServer(fs.collection(db, 'users', uid, col));
    return [col, docs.docs.map(d => d.data())];
  })));
  const partial = await readBack();
  const remaining = changes(partial, bulk);
  assert.equal(remaining.length, 1);
  await store.restore(day, partial, remaining, n => assert.equal(n, 1));
  assert.deepEqual(changes(await readBack(), bulk), []);
  await store.restore(day, bulk, changes(bulk, live), () => {});
  assert.deepEqual(changes(await readBack(), live), []);

  // Warm cache, no connection. The application must never label this synced.
  const client = firestoreBackend(fs, db, null, { currentUser: { uid } });
  let state, book;
  const waitFor = async condition => {
    for (let i = 0; i < 200 && !condition(); i++) await delay(20);
    assert.ok(condition());
  };
  client.onStatus(s => { state = s.state; });
  await fs.disableNetwork(db);
  const stop = client.subscribe(uid, data => { book = data; });
  await waitFor(() => book?.bills.length === 1);
  assert.equal(state, 'pending');
  await fs.enableNetwork(db);
  await waitFor(() => state === 'synced');
  assert.ok(COLLECTIONS.every(c => book[c].length === 1));
  await fs.disableNetwork(db);
  client.del('lessons', 'l');
  await waitFor(() => book.lessons.length === 0);
  assert.equal(state, 'pending');
  await fs.enableNetwork(db);
  await waitFor(() => state === 'synced');
  assert.equal((await fs.getDocFromServer(ref('lessons', original.lessons[0]))).exists(), false);
  stop();
  await assert.rejects(client.snapshots.save('2026-03-18', original));
});
