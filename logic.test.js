import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays, addMonths, weekStart, weekday, defaultBillMonth, money, monthExtras, noticeLabel,
  weekEntries, weekTotals, monthSummary, yearByMonth, billId, slotsSummary, isLateCancellation, moveLabel,
} from './logic.js';

const noa = { id: 'noa', name: 'נועה', price: 150, defaultPay: 'cash', slots: [{ id: 'a', weekday: 0, time: '16:00', from: '2026-11-01' }] };
const itay = { id: 'itay', name: 'איתי', price: 120, defaultPay: 'month', slots: [{ id: 'b', weekday: 3, time: '17:00', from: '2026-11-01' }] };
const WEEK = '2026-11-29'; // Sunday

test('date helpers', () => {
  assert.equal(weekday('2026-11-29'), 0);
  assert.equal(weekStart('2026-12-03'), '2026-11-29');
  assert.equal(weekStart('2026-11-29'), '2026-11-29');
  assert.equal(addDays('2026-11-30', 1), '2026-12-01');
  assert.equal(addMonths('2026-12', 1), '2027-01');
  assert.equal(addMonths('2026-01', -1), '2025-12');
  assert.equal(defaultBillMonth('2026-12-04'), '2026-11');
  assert.equal(defaultBillMonth('2026-12-20'), '2026-12');
  assert.equal(money(1050), '₪1,050');
  assert.equal(noticeLabel(null), '');
  assert.equal(noticeLabel({ amount: 0, unit: 'hours' }), 'בלי הודעה מראש');
  assert.equal(noticeLabel({ amount: 1, unit: 'hours' }), 'שעה לפני');
  assert.equal(noticeLabel({ amount: 2, unit: 'hours' }), 'שעתיים לפני');
  assert.equal(noticeLabel({ amount: 5, unit: 'hours' }), '5 שעות לפני');
  assert.equal(noticeLabel({ amount: 1, unit: 'days' }), 'יום לפני');
  assert.equal(noticeLabel({ amount: 2, unit: 'days' }), 'יומיים לפני');
  assert.equal(noticeLabel({ amount: 3, unit: 'days' }), '3 ימים לפני');
  assert.equal(noticeLabel({ amount: 7, unit: 'days' }), 'שבוע לפני');
});

test('unmarked slots come from the weekly schedule', () => {
  const e = weekEntries([noa, itay], [], WEEK);
  assert.deepEqual(e.map((x) => [x.kind, x.student.id, x.date, x.time]), [
    ['slot', 'noa', '2026-11-29', '16:00'],
    ['slot', 'itay', '2026-12-02', '17:00'],
  ]);
});

test('one hour of notice or less incurs a cancellation fee, including no notice', () => {
  for (const amount of [0, 0.5, 1]) {
    assert.equal(isLateCancellation({ amount, unit: 'hours' }), true);
  }
  assert.equal(isLateCancellation({ amount: 1.01, unit: 'hours' }), false);
  assert.equal(isLateCancellation({ amount: 1, unit: 'days' }), false);
  assert.equal(isLateCancellation(null), false);
});

test('fees are due at month end and count once as income without adding attendance', () => {
  const fee = {
    id: 'fee', studentId: noa.id, slotDate: WEEK, slotTime: '16:00', date: '2026-12-01', time: '14:00',
    status: 'absent', price: 135, pay: 'month', notice: { amount: 1, unit: 'hours' },
  };
  const legacy = { ...fee, id: 'old', slotDate: null, pay: null };
  const lessons = [fee, legacy];
  assert.deepEqual(weekTotals(weekEntries([noa], lessons, WEEK)), { count: 0, total: 135 });
  const { rows, totals } = monthSummary([noa], lessons, [], '2026-12');
  assert.deepEqual(rows[0].lessons, [fee]);
  assert.deepEqual(totals, { count: 0, total: 135, monthly: 135, cash: 0, open: 135, missingReceipts: 1 });
  assert.equal(monthSummary([noa], lessons, [], '2026-11').rows.length, 0);
  assert.equal(yearByMonth(lessons, 2026)[11], 135);
});

test('rescheduling distinguishes earlier and later times on the same or different days', () => {
  assert.equal(moveLabel(WEEK, '16:00', WEEK, '15:00'), 'הוקדם');
  assert.equal(moveLabel(WEEK, '16:00', WEEK, '17:00'), 'נדחה');
  assert.equal(moveLabel(WEEK, '16:00', '2026-11-28', '18:00'), 'הוקדם');
  assert.equal(moveLabel(WEEK, '16:00', '2026-12-01', '08:00'), 'נדחה');
});

test('slots respect from, to and archive dates', () => {
  const s = { ...noa, slots: [{ weekday: 0, time: '16:00', from: '2026-12-06' }] };
  assert.equal(weekEntries([s], [], WEEK).length, 0);
  assert.equal(weekEntries([s], [], '2026-12-06').length, 1);
  const ended = { ...noa, slots: [{ weekday: 0, time: '16:00', from: '2026-11-01', to: '2026-11-29' }] };
  assert.equal(weekEntries([ended], [], WEEK).length, 0);
  const archived = { ...noa, archivedAt: '2026-11-29' };
  assert.equal(weekEntries([archived], [], WEEK).length, 0);
});

test('a marked lesson replaces its slot', () => {
  const l = { id: 'l1', studentId: 'noa', slotDate: '2026-11-29', slotTime: '16:00', date: '2026-11-29', time: '16:00', status: 'held', pay: 'cash', price: 150 };
  const e = weekEntries([noa], [l], WEEK);
  assert.equal(e.length, 1);
  assert.equal(e[0].kind, 'lesson');
  assert.equal(weekTotals(e).total, 150);
});

test('a moved lesson shows on both days, and across weeks', () => {
  const l = { id: 'l1', studentId: 'noa', slotDate: '2026-11-29', slotTime: '16:00', date: '2026-12-02', time: '19:00', status: 'scheduled', pay: null, price: 150 };
  const e = weekEntries([noa], [l], WEEK);
  assert.deepEqual(e.map((x) => [x.kind, x.date, x.time]), [
    ['movedAway', '2026-11-29', '16:00'],
    ['lesson', '2026-12-02', '19:00'],
  ]);
  const later = { ...l, date: '2026-12-07' };
  assert.deepEqual(weekEntries([noa], [later], WEEK).map((x) => x.kind), ['movedAway']);
  assert.deepEqual(weekEntries([noa], [later], '2026-12-06').map((x) => [x.kind, x.date]), [
    ['slot', '2026-12-06'],
    ['lesson', '2026-12-07'],
  ]);
});

test('extra lessons and lessons whose slot was removed still show', () => {
  const extra = { id: 'x', studentId: 'itay', slotDate: null, slotTime: null, date: '2026-12-01', time: '10:00', status: 'held', pay: 'month', price: 120 };
  const ended = { ...noa, slots: [{ weekday: 0, time: '16:00', from: '2026-11-01', to: '2026-11-30' }] };
  const kept = { id: 'k', studentId: 'noa', slotDate: '2026-11-29', slotTime: '16:00', date: '2026-11-29', time: '16:00', status: 'held', pay: 'cash', price: 150 };
  const e = weekEntries([ended, { ...itay, slots: [] }], [extra, kept], WEEK);
  assert.deepEqual(e.map((x) => [x.kind, x.lesson.id]), [['lesson', 'k'], ['lesson', 'x']]);
});

test('month summary: cash is paid on the spot, receipts need payment first', () => {
  const lessons = [
    { id: '1', studentId: 'noa', date: '2026-11-01', time: '16:00', status: 'held', pay: 'cash', price: 150 },
    { id: '2', studentId: 'itay', date: '2026-11-04', time: '17:00', status: 'held', pay: 'month', price: 120 },
    { id: '3', studentId: 'itay', date: '2026-11-11', time: '17:00', status: 'held', pay: 'month', price: 120 },
    { id: '4', studentId: 'itay', date: '2026-11-18', time: '17:00', status: 'absent', pay: null, price: 120 },
    { id: '5', studentId: 'itay', date: '2026-12-02', time: '17:00', status: 'held', pay: 'month', price: 120 },
    { id: '6', studentId: 'itay', date: '2026-11-25', time: '17:00', status: 'scheduled', pay: null, price: 120 },
  ];
  const bills = [{ id: billId('2026-11', 'itay'), receipt: true, paid: false }];
  const { rows, totals } = monthSummary([noa, itay], lessons, bills, '2026-11');
  const byId = Object.fromEntries(rows.map((r) => [r.student.id, r]));
  assert.equal(byId.noa.paid, true);
  assert.equal(byId.noa.receipt, false);
  assert.equal(byId.itay.count, 2);
  assert.equal(byId.itay.monthly, 240);
  assert.equal(byId.itay.paid, false);
  assert.equal(byId.itay.receipt, false, 'a receipt without payment does not count');
  assert.deepEqual(totals, { count: 3, total: 390, cash: 150, monthly: 240, open: 240, missingReceipts: 2 });
});

test('month summary flags a paid month whose amount changed later', () => {
  const lessons = [
    { id: '2', studentId: 'itay', date: '2026-11-04', time: '17:00', status: 'held', pay: 'month', price: 120 },
    { id: '3', studentId: 'itay', date: '2026-11-11', time: '17:00', status: 'held', pay: 'month', price: 120 },
  ];
  const bills = [{ id: billId('2026-11', 'itay'), paid: true, paidAmount: 120, receipt: true }];
  const { rows, totals } = monthSummary([itay], lessons, bills, '2026-11');
  assert.equal(rows[0].paidChanged, true);
  assert.equal(rows[0].receipt, true);
  assert.equal(totals.open, 120, 'the unpaid difference is still open');
});

test('year totals and slot summary', () => {
  const lessons = [
    { studentId: 'noa', date: '2026-01-05', status: 'held', price: 100 },
    { studentId: 'noa', date: '2026-01-12', status: 'held', price: 100 },
    { studentId: 'noa', date: '2026-03-01', status: 'absent', price: 100 },
    { studentId: 'noa', date: '2025-12-01', status: 'held', price: 100 },
  ];
  const y = yearByMonth(lessons, 2026);
  assert.equal(y[0], 200);
  assert.equal(y[2], 0);
  assert.equal(y.reduce((a, b) => a + b), 200);
  const extras = [
    { id: 'e2', month: '2026-01', amount: 50, createdAt: '2026-01-20T10:00:00Z' },
    { id: 'e1', month: '2026-01', amount: '30', createdAt: '2026-01-02T10:00:00Z' },
    { id: 'e3', month: '2025-01', amount: 999 },
  ];
  assert.equal(yearByMonth(lessons, 2026, extras)[0], 280);
  const jan = monthExtras(extras, '2026-01');
  assert.deepEqual(jan.list.map((e) => e.id), ['e1', 'e2']);
  assert.equal(jan.total, 80);
  const s = { slots: [{ weekday: 3, time: '17:30' }, { weekday: 0, time: '16:00' }, { weekday: 1, time: '09:00', to: '2026-01-01' }] };
  assert.equal(slotsSummary(s, '2026-12-04'), 'א׳ 16:00 · ד׳ 17:30');
});
