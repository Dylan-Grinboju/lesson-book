// Two interchangeable backends with the same shape:
//   onUser(cb)          -> cb(user | null); the local backend always reports a local "user"
//   subscribe(uid, cb)  -> cb({ students, lessons, bills }) on every change
//   onStatus(cb)        -> cb({ state: 'local' | 'synced' | 'pending' | 'error', at?, message? })
//   put(col, doc), del(col, id), putMany([[col, doc], ...])
// The cloud backend keeps an offline copy on the phone (Firestore persistent cache), so writes
// work without internet and are uploaded when the connection returns.

export const COLLECTIONS = ['students', 'lessons', 'bills', 'extraIncome'];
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

  let uid = null;
  let unsubs = [];
  const statusSubs = new Set();
  const meta = {};
  let status = { state: 'pending' };
  let lastError = null;

  const setStatus = (s) => {
    status = s;
    statusSubs.forEach((cb) => cb(status));
  };
  const recompute = () => {
    if (lastError) return setStatus({ state: 'error', message: lastError });
    const values = Object.values(meta);
    if (values.length < COLLECTIONS.length) return setStatus({ state: 'pending' });
    // No pending writes means everything on the phone is already in the cloud,
    // even when this snapshot came from the offline cache.
    if (values.some((m) => m.pending)) setStatus({ state: 'pending' });
    else if (status.state !== 'synced') setStatus({ state: 'synced', at: new Date() });
  };
  const fail = (err) => {
    console.error(err);
    lastError = err?.code === 'permission-denied' ? 'אין הרשאה לשמור בענן' : (err?.message || String(err));
    recompute();
  };

  return {
    mode: 'cloud',
    onUser(cb) { authMod.onAuthStateChanged(auth, cb); },
    signIn() {
      const provider = new authMod.GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      return authMod.signInWithPopup(auth, provider);
    },
    async signOut() {
      unsubs.forEach((u) => u());
      unsubs = [];
      await authMod.signOut(auth);
    },
    subscribe(userId, cb) {
      uid = userId;
      const data = {};
      unsubs = COLLECTIONS.map((c) =>
        fs.onSnapshot(
          fs.collection(db, 'users', uid, c),
          { includeMetadataChanges: true },
          (snap) => {
            data[c] = snap.docs.map((d) => d.data());
            meta[c] = { pending: snap.metadata.hasPendingWrites, cache: snap.metadata.fromCache };
            if (COLLECTIONS.every((k) => data[k])) cb({ ...data });
            recompute();
          },
          fail,
        ),
      );
      return () => unsubs.forEach((u) => u());
    },
    onStatus(cb) {
      statusSubs.add(cb);
      cb(status);
    },
    put(col, doc) {
      lastError = null;
      fs.setDoc(fs.doc(db, 'users', uid, col, doc.id), clean(doc)).catch(fail);
    },
    del(col, id) {
      lastError = null;
      fs.deleteDoc(fs.doc(db, 'users', uid, col, id)).catch(fail);
    },
    putMany(items) {
      lastError = null;
      for (let i = 0; i < items.length; i += 400) {
        const batch = fs.writeBatch(db);
        for (const [col, doc] of items.slice(i, i + 400)) {
          batch.set(fs.doc(db, 'users', uid, col, doc.id), clean(doc));
        }
        batch.commit().catch(fail);
      }
    },
  };
}
