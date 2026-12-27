// Two interchangeable backends with the same shape:
//   onUser(cb)          -> cb(user | null); the local backend always reports a local "user"
//   subscribe(uid, cb, refresh) -> cb({ students, lessons, bills, extraIncome }) on every change;
//                          refresh re-attaches the current user's listeners and keeps tracking queued writes
//   onStatus(cb)        -> cb({ state: 'local' | 'synced' | 'pending' | 'error' | 'denied', at?, message? })
//   put(col, doc), del(col, id), putMany([[col, doc], ...])
// The cloud backend keeps an offline copy on the phone (Firestore persistent cache), so writes
// work without internet and are uploaded when the connection returns.

import { snapshotStore, COLLECTIONS } from './snapshots.js';
export { COLLECTIONS };
const FIREBASE_VERSION = '13.4.0';

// Firestore rejects `undefined` fields; JSON round-trip drops them.
const clean = (doc) => JSON.parse(JSON.stringify(doc));

export function localBackend(key = 'lesson-book-v1') {
  const subs = new Set();
  const empty = () => Object.fromEntries(COLLECTIONS.map((c) => [c, {}]));
  const load = () => {
    try {
      const raw = JSON.parse(localStorage.getItem(key));
      if (raw) return { ...empty(), ...raw };
    } catch { /* corrupted: start empty */ }
    return empty();
  };
  let db = load();
  const snapshot = () => Object.fromEntries(COLLECTIONS.map((c) => [c, Object.values(db[c])]));
  const emit = () => subs.forEach((cb) => cb(snapshot()));
  const save = () => {
    localStorage.setItem(key, JSON.stringify(db));
    emit();
  };
  addEventListener('storage', (e) => {
    if (e.key === key) {
      db = load();
      emit();
    }
  });
  navigator.storage?.persist?.();

  return {
    mode: 'local',
    onUser(cb) { cb({ uid: 'local', displayName: null, email: null }); },
    signIn() {},
    signOut() {},
    subscribe(_uid, cb) {
      subs.add(cb);
      cb(snapshot());
      return () => subs.delete(cb);
    },
    onStatus(cb) { cb({ state: 'local' }); },
    put(col, doc) {
      db[col][doc.id] = clean(doc);
      save();
    },
    del(col, id) {
      delete db[col][id];
      save();
    },
    putMany(items) {
      for (const [col, doc] of items) db[col][doc.id] = clean(doc);
      save();
    },
  };
}

export async function cloudBackend(config) {
  const base = `https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}`;
  const [appMod, authMod, fs] = await Promise.all([
    import(`${base}/firebase-app.js`),
    import(`${base}/firebase-auth.js`),
    import(`${base}/firebase-firestore.js`),
  ]);
  const app = appMod.initializeApp(config);
  const auth = authMod.getAuth(app);
  const db = fs.initializeFirestore(app, {
    localCache: fs.persistentLocalCache({ tabManager: fs.persistentMultipleTabManager() }),
  });
  return firestoreBackend(fs, db, authMod, auth);
}

// Independent of the four notebook listeners. Never include the encrypted
// permission in an export or let an offline write resurrect a disconnected grant.
export function driveStore(fs, db, uid, active) {
  const ref = fs.doc(db, 'users', uid, 'private', 'drive');
  function check() {
    if (!active()) throw Error('Account changed');
  }
  return {
    watch(next, fail) {
      check();
      return fs.onSnapshot(ref, { includeMetadataChanges: true }, snap => {
        if (active() && !snap.metadata.fromCache && !snap.metadata.hasPendingWrites) next(snap.data() ?? null);
      }, fail);
    },
    async read() {
      check();
      const snap = await fs.getDocFromServer(ref);
      check();
      return snap.data();
    },
    change(update) {
      check();
      return fs.runTransaction(db, async tx => {
        const snap = await tx.get(ref);
        check();
        const next = update(snap.data() ?? null);
        if (next === null) tx.delete(ref);
        else if (next !== undefined) tx.set(ref, next);
        return next;
      }, { maxAttempts: 3 });
    },
  };
}

export function firestoreBackend(fs, db, authMod, auth) {
  let uid = null;
  let unsubs = [];
  const statusSubs = new Set();
  let account = {}; // replaced when the signed-in user changes
  let meta = {}; // replaced whenever the listeners are
  let pending = 0;
  let status = { state: 'pending' };
  let lastError = null;
  let listenerError = null; // a failed listener never recovers, so a later write must not hide it

  const setStatus = (s) => {
    status = s;
    statusSubs.forEach((cb) => cb(status));
  };
  const recompute = () => {
    const message = listenerError || lastError;
    if (message) return setStatus({ state: 'error', message });
    const values = Object.values(meta);
    if (values.length < COLLECTIONS.length) return setStatus({ state: 'pending' });
    if (pending || values.some((m) => m.pending || m.cache)) setStatus({ state: 'pending' });
    else if (status.state !== 'synced') setStatus({ state: 'synced', at: new Date() });
  };

  // A pending deletion can disappear from the query before the server
  // acknowledges it. Track write promises as well as listener metadata.
  async function write(operation) {
    const session = account;
    pending++;
    lastError = null;
    recompute();
    try {
      await operation();
    } catch (err) {
      if (session === account) fail(err);
      throw err;
    } finally {
      if (session === account) {
        pending--;
        recompute();
      }
    }
  }
  const fail = (err) => {
    console.error(err);
    lastError = err?.code === 'permission-denied' ? 'אין הרשאה לשמור בענן' : (err?.message || String(err));
    recompute();
  };
  const stop = () => {
    account = {};
    meta = {};
    unsubs.forEach((u) => u());
    unsubs = [];
  };
  const listenerFail = (err) => {
    if (err?.code === 'permission-denied') {
      // A cached notebook can arrive before the server checks the account.
      stop();
      setStatus({ state: 'denied' });
      return;
    }
    console.error(err);
    listenerError = `${err?.message || String(err)}. סגרו את היומן ופתחו אותו מחדש`;
    recompute();
  };

  return {
    mode: 'cloud',
    drive() {
      const owner = account;
      const id = uid;
      return driveStore(fs, db, id, () => owner === account && auth.currentUser?.uid === id);
    },
    onUser(cb) { authMod.onAuthStateChanged(auth, cb); },
    signIn() {
      const provider = new authMod.GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      return authMod.signInWithPopup(auth, provider);
    },
    async signOut() {
      stop();
      await authMod.signOut(auth);
    },
    subscribe(userId, cb, refresh = false) {
      unsubs.forEach((u) => u());
      uid = userId;
      meta = {};
      listenerError = null;
      if (!refresh) {
        account = {};
        pending = 0;
        lastError = null;
      }
      setStatus({ state: 'pending' });
      const session = meta;
      const owner = account;
      this.snapshots = snapshotStore(fs, db, uid, () => owner === account && auth.currentUser?.uid === userId);
      const data = {};
      let dirty = false;
      unsubs = COLLECTIONS.map((c) =>
        fs.onSnapshot(
          fs.collection(db, 'users', uid, c),
          { includeMetadataChanges: true },
          (snap) => {
            if (session !== meta) return;
            dirty = true;
            data[c] = snap.docs.map((d) => ({ ...d.data(), id: d.id }));
            meta[c] = { pending: snap.metadata.hasPendingWrites, cache: snap.metadata.fromCache };
            if (snap.metadata.fromCache || snap.metadata.hasPendingWrites) recompute();
          },
          err => { if (session === meta) listenerFail(err); },
        ),
      );
      unsubs.push(fs.onSnapshotsInSync(db, () => {
        if (!dirty || session !== meta || !COLLECTIONS.every(k => data[k])) return;
        dirty = false;
        cb({ ...data });
        recompute();
      }));
      return stop;
    },
    onStatus(cb) {
      statusSubs.add(cb);
      cb(status);
    },
    put(col, doc) {
      write(() => fs.setDoc(fs.doc(db, 'users', uid, col, doc.id), clean(doc))).catch(() => {});
    },
    del(col, id) {
      write(() => fs.deleteDoc(fs.doc(db, 'users', uid, col, id))).catch(() => {});
    },
    putMany(items) {
      const session = account;
      return write(async () => {
        for (let i = 0; i < items.length; i += 400) {
          if (session !== account) throw new Error('Account changed');
          const batch = fs.writeBatch(db);
          for (const [col, doc] of items.slice(i, i + 400)) {
            batch.set(fs.doc(db, 'users', uid, col, doc.id), clean(doc));
          }
          await batch.commit();
        }
      });
    },
  };
}
