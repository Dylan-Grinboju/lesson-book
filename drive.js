import { driveClient, DriveError, saveMonth } from './drive-files.js';

function consent(signal) {
  return new Promise((resolve, reject) => {
    const id = crypto.randomUUID();
    const channel = new BroadcastChannel('lesson-book-drive-auth' + id);
    const timer = setTimeout(cancel, 180000);
    function finish() {
      clearTimeout(timer);
      channel.close();
      signal.removeEventListener('abort', cancel);
    }
    function cancel() {
      finish();
      reject(new DriveError('cancel'));
    }
    signal.addEventListener('abort', cancel);
    channel.onmessage = ({ data }) => {
      if (!data?.code) return cancel();
      finish();
      resolve(data);
    };
    window.open('drive.html#' + id, '_blank', 'popup,noopener,noreferrer');
  });
}

async function access(endpoint, user, params) {
  const response = await fetch(endpoint, {
    method: 'POST', cache: 'no-store', credentials: 'omit', redirect: 'error',
    referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(30000),
    headers: { Authorization: 'Bearer ' + await user.getIdToken(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ uid: user.uid, ...params }),
  });
  if (!response.ok) throw Error();
  const { token, grant, error } = await response.json();
  if (error === 'temporary' || error === 'reconnect') throw new DriveError(error);
  if (!token || !grant) throw Error();
  return { grant, request: await driveClient(token, user.email) };
}

const blocked = error => ['account', 'temporary', 'reconnect', 'file'].includes(error);
const errorCode = e => e instanceof DriveError ? e.message : 'network';
const minute = 60000;

// A single Firestore transaction arbitrates all devices and tabs. If a tab
// closes mid-upload another device can recover its reservation after five minutes.
export function due(state, day, now, manual = false) {
  if (!state?.grant || state.day >= day) return Infinity;
  if (state.lease && state.until > now) return state.until;
  if (manual) return 0;
  if (blocked(state.error)) return Infinity;
  if (state.attemptDay !== day) return 0;
  if (state.attempts >= 3) return Infinity;
  return state.retry || 0;
}

export function driveBackup({ store, user, endpoint, today, ready, changed, prompt = consent }) {
  let state, unsubscribe, timer, pause = 0;
  let failureDay, failures = 0;
  let stopped = false, busy = '', error = '', popup;
  const notify = () => { if (!stopped) changed(); };
  const source = () => !stopped && ready();
  const eligible = day => today() === day && !!source();
  function watch() {
    unsubscribe = store.watch(value => {
      state = value;
      error = '';
      notify();
      wake();
    }, () => {
      clearTimeout(timer);
      unsubscribe = null;
      error = 'status';
      notify();
    });
  }

  function wake() {
    clearTimeout(timer);
    if (stopped || busy || !unsubscribe || !state || !source()) return;
    if (failureDay === today() && failures >= 3) return;
    const now = Date.now();
    const when = Math.max(pause, due(state, today(), now));
    if (Number.isFinite(when)) timer = setTimeout(() => run(false), Math.min(5 * minute, Math.max(0, when - now)));
  }

  async function operation(label, work) {
    if (stopped || busy) return;
    busy = label;
    error = '';
    notify();
    try {
      await work();
    } catch (e) {
      error = errorCode(e);
      // A failed Firestore transaction can't record its own retry budget.
      if (label === 'save') {
        const day = today();
        failures = failureDay === day ? failures + 1 : 1;
        failureDay = day;
        pause = Date.now() + (failures === 1 ? 5 : 60) * minute;
      }
    } finally {
      busy = '';
      notify();
      wake();
    }
  }

  function run(manual) {
    const day = today();
    if (!eligible(day)) return;
    return operation('save', async () => {
      const lease = crypto.randomUUID();
      const claimed = await store.change(old => {
        const now = Date.now();
        if (!eligible(day) || due(old, day, now, manual) > now) return;
        const attempts = old.attemptDay === day ? old.attempts + 1 : 1;
        return { ...old, attemptDay: day, attempts, lease, until: now + 5 * minute, retry: 0, error: '' };
      });
      if (!claimed) {
        // The listener may still have a stale view of another device's win.
        pause = Date.now() + minute;
        return;
      }
      const update = patch => store.change(old => {
        if (stopped || old?.lease !== lease) return;
        return { ...old, ...patch };
      });
      let result;
      try {
        const { request, grant } = await access(endpoint, user, { lease });
        if (grant !== claimed.grant && !await update({ grant })) throw Error();
        const data = source();
        if (!data || today() !== day) throw Error();
        result = await saveMonth(request, {
          uid: user.uid, day, data, state: claimed,
          reserve: async patch => { if (!await update(patch)) throw Error(); },
          current: async () => {
            const latest = await store.read();
            if (latest?.lease !== lease || latest.until <= Date.now() || !eligible(day)) throw Error();
          },
        });
      } catch (e) {
        result = { error: errorCode(e), retry: Date.now() + (claimed.attempts === 1 ? 5 : 60) * minute };
      }
      await update({ ...result, lease: '', until: 0 });
      failures = 0;
    });
  }

  watch();
  return {
    wake,
    status: () => ({ state, busy, error: error || state?.error, blocked: blocked(state?.error) }),
    connect: () => operation('connect', async () => {
      const prior = state?.grant;
      popup = new AbortController();
      const params = await prompt(popup.signal);
      if (stopped) return;
      const { grant } = await access(endpoint, user, params);
      if (popup.signal.aborted) throw new DriveError('cancel');
      busy = 'enable';
      notify();
      await store.change(old => {
        if (stopped || old?.grant !== prior) throw Error();
        // Rediscover the monthly file by its private Drive marker on reconnect.
        return { grant };
      });
      pause = 0;
      failures = 0;
    }),
    cancel: () => popup?.abort(),
    disconnect: () => operation('disconnect', async () => {
      const prior = state?.grant;
      await store.change(old => {
        if (stopped || old?.grant !== prior) throw Error();
        return null;
      });
    }),
    retry() {
      if (!unsubscribe) { watch(); return; }
      pause = 0;
      failures = 0;
      return run(true);
    },
    stop() {
      stopped = true;
      popup?.abort();
      clearTimeout(timer);
      unsubscribe?.();
    },
  };
}
