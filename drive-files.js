import { backupJSON, digest } from './snapshots.js';

const base = 'https://www.googleapis.com';
const files = '/drive/v3/files';
const fields = 'id,name,ownedByMe,shared,trashed,mimeType,appProperties,sha256Checksum,modifiedTime';
const mime = 'application/json';
const encoder = new TextEncoder();

export class DriveError extends Error {}

function identifier(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,256}$/.test(value)) throw Error();
  return value;
}

export async function driveClient(token, email) {
  async function request(path, init = {}) {
    const response = await fetch(base + path, {
      ...init, headers: { ...init.headers, Authorization: 'Bearer ' + token },
      credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
      cache: 'no-store', signal: AbortSignal.timeout(60000),
    });
    if (response.status === 401) throw new DriveError('reconnect');
    if (response.status === 403) throw new DriveError('storage');
    if (response.status === 404) throw new DriveError('file');
    if (!response.ok) throw Error();
    return response;
  }
  // Check the destination on every renewal, before sending any notebook bytes.
  const { user } = await (await request('/drive/v3/about?fields=user(emailAddress)')).json();
  if (!email || user?.emailAddress?.toLowerCase() !== email.toLowerCase()) throw new DriveError('account');
  return request;
}

// Never select by name alone. A reconnect can rediscover this month's file
// without knowing its ID, including after the previous browser was cleared.
export async function saveMonth(request, { uid, day, data, state, reserve, current }) {
  const month = day.slice(0, 7);
  const name = 'Lesson Book ' + month + '.json';
  const marker = await digest(encoder.encode(JSON.stringify(['lesson-book-v1', uid, month])));
  let id = state.month === month ? state.file : null;
  function check(file) {
    if (!file || file.name !== name || file.mimeType !== mime || file.ownedByMe !== true ||
        file.shared !== false || file.trashed !== false || file.appProperties?.lessonBook !== marker ||
        (id && file.id !== id)) throw new DriveError('file');
    identifier(file.id);
  }

  let item;
  if (id && !state.creating) {
    item = await (await request(files + '/' + identifier(id) + '?fields=' + fields)).json();
    check(item);
  } else {
    const params = new URLSearchParams({
      q: "trashed=false and appProperties has { key='lessonBook' and value='" + marker + "' }",
      spaces: 'drive', pageSize: '2', fields: 'nextPageToken,incompleteSearch,files(' + fields + ')',
    });
    const list = await (await request(files + '?' + params)).json();
    if (!Array.isArray(list.files) || list.nextPageToken || list.incompleteSearch || list.files.length > 1)
      throw new DriveError('file');
    item = list.files[0];
    if (item) check(item);
  }

  // Persist a pre-generated ID before creation. A lost response must never
  // create a second file or replace a verified copy from later in the day.
  if (item) id = item.id;
  else if (!id) {
    const { ids } = await (await request(files + '/generateIds?count=1&space=drive')).json();
    id = identifier(ids[0]);
    await reserve({ month, file: id, creating: true });
  }
  identifier(id);
  if (item?.appProperties.day >= day) {
    if (item.appProperties.day !== day || !item.sha256Checksum ||
        item.sha256Checksum !== item.appProperties.checksum) throw new DriveError('file');
  } else {
    const bytes = encoder.encode(backupJSON(data));
    const checksum = await digest(bytes);
    const path = '/upload' + files + (item ? '/' + id : '');
    const init = await request(path + '?uploadType=resumable&fields=' + fields, {
      method: item ? 'PATCH' : 'POST',
      headers: { 'Content-Type': mime, 'X-Upload-Content-Type': mime, 'X-Upload-Content-Length': String(bytes.length) },
      body: JSON.stringify({
        ...(!item && { id, name, mimeType: mime }),
        appProperties: { lessonBook: marker, day, checksum },
      }),
    });
    const url = new URL(init.headers.get('Location'));
    if (url.origin !== base || url.username || url.password || url.hash || !url.searchParams.get('upload_id') ||
        (url.pathname !== path && url.pathname !== '/upload' + files)) throw Error();
    await current();
    item = await (await request(url.pathname + url.search, {
      method: 'PUT', headers: { 'Content-Type': mime }, body: bytes,
    })).json();
    check(item);
    if (item.sha256Checksum !== checksum || item.appProperties.day !== day ||
        item.appProperties.checksum !== checksum) throw Error();
  }
  const last = Date.parse(item.modifiedTime);
  if (!Number.isFinite(last)) throw Error();
  return { file: id, month, creating: false, day, last };
}
