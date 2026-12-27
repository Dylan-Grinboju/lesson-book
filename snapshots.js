export const COLLECTIONS = ['students', 'lessons', 'bills', 'extraIncome'];

// Keep binary documents below 1 MiB and each atomic upload below 10 MiB.
const PART = 768 * 1024;
const MAX_PARTS = 10;
export const RESTORE_LIMIT = 10000;

function check(ok) {
  if (!ok) throw new Error('Invalid or incomplete snapshot');
}

function validate(data) {
  for (const key of COLLECTIONS) {
    check(Array.isArray(data[key]));
    const ids = new Set();
    for (const doc of data[key]) {
      check(typeof doc.id === 'string' && doc.id && !doc.id.includes('/') && !ids.has(doc.id));
      ids.add(doc.id);
    }
  }
}

export async function digest(bytes) {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
}

export function backupJSON(data, now = new Date()) {
  validate(data);
  const records = Object.fromEntries(COLLECTIONS.map(c => [c, data[c]]));
  return JSON.stringify({ app: 'lesson-book', version: 1, exportedAt: now.toISOString(), ...records }, null, 2);
}

export async function pack(uid, data) {
  validate(data);
  const source = new Blob([JSON.stringify({ version: 1, uid, data })]);
  const compressed = source.stream().pipeThrough(new CompressionStream('gzip'));
  const bytes = new Uint8Array(await new Response(compressed).arrayBuffer());
  check(bytes.length <= MAX_PARTS * PART);
  const parts = [];
  for (let i = 0; i < bytes.length; i += PART) parts.push(bytes.slice(i, i + PART));
  return { parts, hash: await digest(bytes) };
}

export async function unpack(uid, meta, parts) {
  check(parts.length === meta.count && parts.length > 0 && parts.length <= MAX_PARTS);
  const blob = new Blob(parts);
  check(await digest(await blob.arrayBuffer()) === meta.hash);
  const stream = blob.stream().pipeThrough(new DecompressionStream('gzip'));
  const payload = await new Response(stream).json();
  check(payload.version === 1 && payload.uid === uid);
  validate(payload.data);
  return payload.data;
}

// A monthly entry also serves as that day's snapshot. Never expire a copy
// just because the teacher didn't open the app for a long time.
export function expired(history) {
  let days = 0, months = 0, safety = 0;
  return history.filter(entry => {
    if (entry.kind === 'safety') return ++safety > 3;
    days++;
    if (entry.kind === 'monthly' && ++months <= 12) return false;
    return days > 30;
  });
}

export function equal(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const keys = Object.keys(a);
  return Array.isArray(a) === Array.isArray(b) && keys.length === Object.keys(b).length &&
    keys.every(k => Object.hasOwn(b, k) && equal(a[k], b[k]));
}

export function changes(current, target) {
  validate(current);
  validate(target);
  const result = [];
  for (const col of COLLECTIONS) {
    const old = new Map(current[col].map(d => [d.id, d]));
    for (const after of target[col]) {
      const before = old.get(after.id);
      old.delete(after.id);
      if (!equal(before, after)) result.push({ col, id: after.id, before, after });
    }
    for (const [id, before] of old) result.push({ col, id, before });
  }
  return result;
}

// Keep snapshots outside the normal, writable users/{uid} subtree.
export function snapshotStore(fs, db, uid, active) {
  const entries = fs.collection(db, 'snapshots', uid, 'entries');
  const ref = id => fs.doc(entries, id);
  const part = (id, i) => fs.doc(ref(id), 'parts', String(i));
  function readMeta(doc) {
    const meta = doc.data();
    check(!doc.metadata.hasPendingWrites && meta?.created && Number.isInteger(meta.count) &&
      meta.count >= 1 && meta.count <= MAX_PARTS);
    return { ...meta, id: doc.id };
  }

  async function list() {
    const result = await fs.getDocsFromServer(fs.query(entries, fs.orderBy('created', 'desc'), fs.limit(64)));
    return result.docs.filter(doc => !doc.metadata.hasPendingWrites).map(readMeta);
  }

  async function save(day, data, safety = false) {
    const id = safety ? crypto.randomUUID() : day;
    if (!safety) {
      const existing = await fs.getDocFromServer(ref(id));
      if (existing.exists()) return readMeta(existing);
    }
    const history = await list();
    const month = day.slice(0, 7);
    const first = !history.some(m => m.kind === 'monthly' && m.day.startsWith(month));
    const kind = safety ? 'safety' : first ? 'monthly' : 'daily';
    const { parts, hash } = await pack(uid, data);
    const meta = { day, kind, hash, count: parts.length };
    check(active());
    const upload = fs.writeBatch(db);
    upload.set(ref(id), { ...meta, created: fs.serverTimestamp() });
    parts.forEach((bytes, i) => upload.set(part(id, i), {
      bytes: fs.Bytes.fromUint8Array(bytes), kind, created: fs.serverTimestamp(),
    }));
    try {
      await upload.commit();
    } catch (err) {
      // A concurrent device may have won the create-only race.
      if (!safety && err.code === 'permission-denied' && active()) {
        const winner = await fs.getDocFromServer(ref(id));
        if (winner.exists()) return readMeta(winner);
      }
      throw err;
    }
    // Prune only after the new copy is acknowledged. Server rules also
    // impose a minimum age, even for a buggy client or an incorrect clock.
    const saved = readMeta(await fs.getDocFromServer(ref(id)));
    const stale = expired([saved, ...history]).filter(m => {
      const days = { daily: 28, monthly: 300, safety: 1 }[m.kind];
      return m.created.toMillis() + days * 86400000 <= saved.created.toMillis();
    }).slice(0, 6);
    for (const m of stale) {
      const batch = fs.writeBatch(db);
      for (let i = 0; i < m.count; i++) batch.delete(part(m.id, i));
      batch.delete(ref(m.id));
      check(active());
      await batch.commit();
    }
    return saved;
  }

  async function load(meta) {
    check(Number.isInteger(meta.count) && meta.count >= 1 && meta.count <= MAX_PARTS);
    const parts = await Promise.all(Array.from({ length: meta.count }, async (_, i) => {
      const doc = await fs.getDocFromServer(part(meta.id, i));
      return doc.data().bytes.toUint8Array();
    }));
    return unpack(uid, meta, parts);
  }

  async function preserve(day, current) {
    const safety = await save(day, current, true);
    const copy = await load(safety);
    check(active() && !changes(current, copy).length);
  }

  async function restore(day, current, diff, progress) {
    check(active());
    await preserve(day, current);
    const limit = Math.min(RESTORE_LIMIT, diff.length);
    for (let i = 0; i < limit; i += 200) {
      const group = diff.slice(i, Math.min(i + 200, limit));
      const refs = group.map(d => fs.doc(db, 'users', uid, d.col, d.id));
      await fs.runTransaction(db, async tx => {
        check(active());
        const docs = await Promise.all(refs.map(r => tx.get(r)));
        check(active() && docs.every((doc, j) => equal(doc.data(), group[j].before)));
        group.forEach((d, j) => d.after ? tx.set(refs[j], d.after) : tx.delete(refs[j]));
      }, { maxAttempts: 1 });
      progress(i + group.length);
    }
  }

  return { list, save, load, preserve, restore };
}
