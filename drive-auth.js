import { driveConfig } from './firebase-config.js';

// Keep the verifier in this isolated popup across the Google redirect.
const encode = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const key = 'lesson-book-drive-auth';
const query = new URLSearchParams(location.search);
const id = location.hash.slice(1);
const notice = document.querySelector('p');
history.replaceState(null, '', location.pathname);

async function authorize() {
  if (window.opener || !driveConfig.clientId) throw Error();
  if (/^[a-f0-9-]{36}$/.test(id)) {
    const verifier = encode(crypto.getRandomValues(new Uint8Array(32)));
    const state = crypto.randomUUID();
    sessionStorage.setItem(key, JSON.stringify({ id, state, verifier }));
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    const params = new URLSearchParams({
      client_id: driveConfig.clientId, redirect_uri: location.href,
      response_type: 'code', scope: 'https://www.googleapis.com/auth/drive.file',
      access_type: 'offline', prompt: 'select_account consent', include_granted_scopes: 'false',
      code_challenge: encode(new Uint8Array(digest)), code_challenge_method: 'S256', state,
    });
    location.replace('https://accounts.google.com/o/oauth2/v2/auth?' + params);
    return;
  }
  const saved = JSON.parse(sessionStorage.getItem(key));
  sessionStorage.removeItem(key);
  if (!saved?.state || saved.state !== query.get('state')) throw Error();
  const channel = new BroadcastChannel(key + saved.id);
  channel.postMessage({ code: query.get('code'), verifier: saved.verifier });
  channel.close();
  notice.textContent = 'אפשר לחזור ליומן השיעורים.';
  window.close();
}
authorize().catch(() => { notice.textContent = 'סגרו את החלון ונסו להתחבר שוב דרך הגדרות היומן.'; });
