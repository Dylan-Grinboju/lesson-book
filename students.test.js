import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeEdits, restoreStudent, slotStart, weekEntries } from './logic.js';

const slot = { id: 'a', weekday: 3, time: '14:00', from: '2026-10-04', to: null };
const ron = { id: 'ron', name: 'רון', price: 100, slots: [slot], archivedAt: '2026-11-15' };
const TODAY = '2026-12-24'; // Thursday
const restore = (student) => {
  let n = 0;
  return restoreStudent(student, TODAY, () => `new${++n}`);
};

test('a restored student keeps past weeks, skips the break and continues from today', () => {
  const back = restore(ron);
  const count = (week) => weekEntries([back], [], week).length;
  assert.equal(back.archivedAt, null);
  assert.equal(count('2026-11-08'), 1, 'before the break');
  assert.equal(count('2026-11-15'), 0, 'during the break');
  assert.equal(count('2026-12-20'), 0, 'Wednesday of this week has already passed');
  assert.equal(count('2026-12-27'), 1, 'after returning');
  assert.deepEqual(ron.slots, [slot], 'undo still has the original');
});

test('restoring leaves closed slots closed and never revives an end date that passed', () => {
  const closed = { ...slot, to: '2026-11-01' };
  assert.deepEqual(restore({ ...ron, slots: [closed] }).slots, [closed]);
  assert.deepEqual(restore({ ...ron, slots: [{ ...slot, to: '2026-12-01' }] }).slots, [{ ...slot, to: ron.archivedAt }]);
  const later = restore({ ...ron, slots: [{ ...slot, to: '2027-03-01' }] }).slots;
  assert.deepEqual(later.map((s) => [s.id, s.from, s.to]), [['a', '2026-10-04', '2026-11-15'], ['new1', TODAY, '2027-03-01']]);
});

test('restoring on the archive day changes nothing but the archive date', () => {
  assert.deepEqual(restore({ ...ron, archivedAt: TODAY }), { ...ron, archivedAt: null });
});

const thursday = (time, more = {}) => ({ id: time, weekday: 4, time, from: null, to: null, ...more });
const removed = (time, from = '2026-10-04') => thursday(time, { from, to: TODAY, removed: true });
const TOMORROW = '2026-12-25';

test('a weekly time changed after its lesson was recorded starts the next day', () => {
  const starts = (added, others, ...recorded) => added.map((s) =>
    slotStart(s, [...others, ...added], recorded.map((time) => ({ slotDate: TODAY, slotTime: time })), TODAY));
  const [at15, at16, at18, at1930] = ['15:30', '16:00', '18:00', '19:30'].map((time) => thursday(time));
  assert.deepEqual(starts([at16], [removed('15:00')], '15:00'), [TOMORROW]);
  assert.deepEqual(starts([at16], [removed('15:00')]), [TODAY], 'nothing recorded: today gets the new time');
  assert.deepEqual(starts([at16], [{ ...removed('15:00'), to: null, removed: false }], '15:00'), [TODAY], 'a second weekly lesson');
  assert.deepEqual(starts([{ ...at16, weekday: 5 }], [removed('15:00')], '15:00'), [TODAY], 'another weekday');
  assert.deepEqual(starts([at15, at1930], [removed('15:00'), removed('19:00')], '15:00'), [TOMORROW, TODAY], 'only the recorded one waits');
  assert.deepEqual(starts([at1930], [removed('15:00'), removed('19:00')], '15:00'), [TODAY], '15:00 was only removed');
  // Later edits on the same day.
  assert.deepEqual(starts([at15], [removed('17:00', TODAY)], '17:00'), [TOMORROW], 'changed, recorded, changed back');
  assert.deepEqual(starts([at18], [removed('17:00', TOMORROW)], '15:00'), [TOMORROW], 'changed again before it started');
  assert.deepEqual(starts([at18], [thursday('19:30', { from: TODAY }), removed('15:00')], '15:00'), [TOMORROW], 'another time changed earlier');
  assert.deepEqual(starts([at16], [thursday('17:00', { from: TOMORROW })], '15:00'), [TODAY], 'an added lesson after a replacement');
});

test('saving a form writes only the fields that were edited in it', () => {
  const base = { name: 'רון', price: 100, notes: '', parent1Name: 'דנה' };
  const stored = { id: 'ron', ...base, price: 120, phone: '050' };
  assert.deepEqual(mergeEdits(stored, base, { id: 'ron', ...base, notes: 'חזר' }), { ...stored, notes: 'חזר' });
  const { parent1Name, ...cleared } = base;
  assert.equal('parent1Name' in mergeEdits(stored, base, { id: 'ron', ...cleared }), false);
  const edited = { id: 'ron', ...base };
  assert.equal(mergeEdits(undefined, base, edited), edited, 'deleted elsewhere or new');
});
