import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('./sw.js', import.meta.url), 'utf8');

test('updating the app preserves other GitHub Pages caches and only reads its own', async () => {
  const listeners = {};
  const location = { origin: 'https://example.github.io' };
  const self = {
    location, clients: { claim() {} }, skipWaiting() {},
    addEventListener(type, fn) { listeners[type] = fn; },
  };
  const other = ['score-keeper-v1', 'lesson-book-videos', 'unrelated'];
  const names = new Set([...other, 'lesson-book-v0']);
  let current;
  const caches = {
    async open(name) {
      names.add(name);
      return { addAll() { current = name; }, delete() {} };
    },
    async keys() { return [...names]; },
    async delete(name) { return names.delete(name); },
    async match(req, options) {
      // An earlier cache could have a different response for this URL.
      return options?.cacheName === current ? 'own' : 'foreign';
    },
  };
  runInNewContext(source, {
    self, location, caches, URL, setTimeout() {},
    fetch: async () => { throw new Error('offline'); },
  });
  await new Promise(resolve => listeners.install({ waitUntil: resolve }));
  await new Promise(resolve => listeners.activate({ waitUntil: resolve }));
  assert.deepEqual(names, new Set([...other, current]));

  const request = { url: location.origin + '/lesson-book/app.js', method: 'GET' };
  const response = await new Promise(resolve => listeners.fetch({ request, respondWith: resolve }));
  assert.equal(response, 'own');
  listeners.fetch({
    request: { url: location.origin + '/lesson-book/drive.html?code=sensitive', method: 'GET' },
    respondWith() { assert.fail('never cache an OAuth callback'); },
  });
});
