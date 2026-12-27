// Stateless OAuth broker. Only Firestore can authorize a notebook. No Admin SDK
// credentials, database key, notebook records or Drive file contents here.
const scope = 'https://www.googleapis.com/auth/drive.file';
const bytes = s => new TextEncoder().encode(s);
const post = (url, body, headers) => fetch(url, {
  method: 'POST', headers, body, redirect: 'error', signal: AbortSignal.timeout(12000),
});

// Use the caller's Firebase ID token against the exact owner-protected document.
// batchGet distinguishes an authorized missing document from an HTTP 404.
async function authorize(project, uid, authorization) {
  const root = `projects/${project}/databases/(default)/documents`;
  const name = `${root}/users/${uid}/private/drive`;
  const response = await post(`https://firestore.googleapis.com/v1/${root}:batchGet`,
    JSON.stringify({ documents: [name], mask: { fieldPaths: ['grant', 'lease'] } }),
    { authorization, 'Content-Type': 'application/json' });
  if ([401, 403].includes(response.status)) return null;
  if (!response.ok) throw Error();
  const rows = await response.json();
  if (rows.length !== 1) return null;
  const { found, missing } = rows[0];
  if (missing === name) return {};
  if (found?.name !== name) return null;
  return { grant: found.fields?.grant?.stringValue, lease: found.fields?.lease?.stringValue };
}

async function wrappingKey(env, uid) {
  const secret = await crypto.subtle.importKey('raw', bytes(env.DRIVE_CLIENT_SECRET), 'HKDF', false, ['deriveKey']);
  const info = bytes(JSON.stringify([env.APP_URL, env.PROJECT_ID, env.DRIVE_CLIENT_ID, uid]));
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: bytes('lesson-book-drive-v1'), info },
    secret, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

async function seal(key, token) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes(token));
  return btoa(String.fromCharCode(...iv, ...new Uint8Array(encrypted)));
}

async function open(key, grant) {
  if (!grant || grant.length > 8192) throw Error();
  const buf = Uint8Array.from(atob(grant), c => c.charCodeAt(0));
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf.slice(0, 12) }, key, buf.slice(12));
  return new TextDecoder().decode(plain);
}

export default {
  async fetch(request, env) {
    const origin = new URL(env.APP_URL).origin;
    if (request.headers.get('Origin') !== origin || new URL(request.url).pathname !== '/access')
      return new Response(null, { status: 403 });
    const headers = {
      'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'POST',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Cache-Control': 'no-store', Vary: 'Origin',
    };
    const reply = (data, status = 200) => Response.json(data, { headers, status });
    const reconnect = () => reply({ error: 'reconnect' });
    if (request.method === 'OPTIONS') return new Response(null, { headers, status: 204 });
    const authorization = request.headers.get('Authorization');
    if (request.method !== 'POST' || request.headers.get('Content-Type') !== 'application/json' ||
        !/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/.test(authorization) ||
        !(Number(request.headers.get('Content-Length')) > 0 && Number(request.headers.get('Content-Length')) <= 8192))
      return reply({}, 400);
    const { DRIVE_CLIENT_ID: client_id, DRIVE_CLIENT_SECRET: client_secret } = env;
    if (!client_id || !client_secret || env.DRIVE_PRODUCTION !== true) return reply({}, 503);
    try {
      const { uid, code, verifier, lease } = await request.json();
      const connect = typeof code === 'string' && code.length > 0 && code.length <= 4096 &&
        typeof verifier === 'string' && /^[\w-]{43,128}$/.test(verifier);
      if (typeof uid !== 'string' || !/^[\w-]{1,128}$/.test(uid) ||
          (!connect && (typeof lease !== 'string' || !/^[a-f0-9-]{36}$/.test(lease)))) return reply({}, 400);
      const saved = await authorize(env.PROJECT_ID, uid, authorization);
      if (!saved) return reply({}, 403);
      const key = await wrappingKey(env, uid);
      const form = new URLSearchParams({ client_id, client_secret });
      if (connect) {
        form.set('grant_type', 'authorization_code');
        form.set('redirect_uri', env.APP_URL + 'drive.html');
        form.set('code_verifier', verifier);
        form.set('code', code);
      } else {
        if (saved.lease !== lease) return reply({}, 409);
        form.set('grant_type', 'refresh_token');
        try { form.set('refresh_token', await open(key, saved.grant)); }
        catch { return reconnect(); }
      }
      const response = await post('https://oauth2.googleapis.com/token', form);
      const result = await response.json();
      if (!response.ok) return result.error === 'invalid_grant' ? reconnect() : reply({}, 503);
      if (result.refresh_token_expires_in !== undefined) return reply({ error: 'temporary' });
      if ((result.scope !== scope && (connect || result.scope !== undefined)) ||
          typeof result.access_token !== 'string' || !result.access_token) return reconnect();
      const token = result.refresh_token;
      if ((connect || token !== undefined) && (typeof token !== 'string' || !token || token.length > 4096))
        return reconnect();
      return reply({ token: result.access_token, grant: token ? await seal(key, token) : saved.grant });
    } catch {
      return reply({}, 503);
    }
  },
};
