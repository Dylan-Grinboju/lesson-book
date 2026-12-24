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

test('a changed weekly time waits a week when today\'s lesson was already recorded', () => {
  const ended = { id: 'old', weekday: 4, time: '15:00', from: '2026-10-04', to: TODAY };
  const added = { id: 'new', weekday: 4, time: '16:00', from: null };
  const lesson = { slotDate: TODAY, slotTime: '15:00' };
  assert.equal(slotStart(added, [ended, added], [lesson], TODAY), '2026-12-25');
  assert.equal(slotStart(added, [ended, added], [], TODAY), TODAY, 'nothing recorded: today gets the new time');
  assert.equal(slotStart(added, [{ ...ended, to: null }, added], [lesson], TODAY), TODAY, 'a second weekly lesson');
  assert.equal(slotStart({ ...added, weekday: 5 }, [ended, added], [lesson], TODAY), TODAY);
});

test('only the slot that replaces a recorded lesson waits a week', () => {
  const at = (time, more = {}) => ({ id: time, weekday: 4, time, from: null, to: null, ...more });
  const ended = (time) => at(time, { from: '2026-10-04', to: TODAY });
  const recorded = [{ slotDate: TODAY, slotTime: '15:00' }];
  const starts = (added, slots) => added.map((s) => slotStart(s, [...slots, ...added], recorded, TODAY));
  assert.deepEqual(starts([at('15:30'), at('19:30')], [ended('15:00'), ended('19:00')]), ['2026-12-25', TODAY]);
  assert.deepEqual(starts([at('19:30')], [ended('15:00'), ended('19:00')]), [TODAY], '15:00 was only removed');
  assert.deepEqual(starts([at('20:00')], [ended('15:00'), at('15:30', { from: '2026-12-25' })]), [TODAY], '15:00 was already replaced');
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
