// Firebase web app config (Project settings → Your apps). These values are public identifiers,
// not secrets; access is controlled by firestore.rules. Set to null to run in local test mode.
export const firebaseConfig = {
  apiKey: 'AIzaSyAGH5MFHXyR7DhHfcNNWX7MV1lz3u50WVA',
  authDomain: 'lesson-book-yoman.firebaseapp.com',
  projectId: 'lesson-book-yoman',
  storageBucket: 'lesson-book-yoman.firebasestorage.app',
  messagingSenderId: '270067578481',
  appId: '1:270067578481:web:c88683bbe449454c60cdd0',
};

// Public OAuth configuration. Clear both values to disable Drive.
// The client secret belongs only in the Cloudflare Worker.
export const driveConfig = {
  clientId: '270067578481-idn4d421aev4a333qc630l6slgve3k57.apps.googleusercontent.com',
  endpoint: 'https://lesson-book-drive.dylanyair.workers.dev/access',
};
