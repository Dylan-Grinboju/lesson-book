import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays, addMonths, weekStart, weekday, defaultBillMonth, money, monthExtras, noticeLabel,
  weekEntries, weekTotals, weekAgenda, lessonTone, monthSummary, monthIncome, yearByMonth, billId, slotsSummary, cancelledLesson, toggleBillStep, withPaidDate, moveLabel, slotLessonId, findSlotLesson, lessonPrice, hasSlot,
} from './logic.js';

const noa = { id: 'noa', name: 'נועה', price: 150, defaultPay: 'cash', slots: [{ id: 'a', weekday: 0, time: '16:00', from: '2026-11-01' }] };
const itay = { id: 'itay', name: 'איתי', price: 120, defaultPay: 'month', slots: [{ id: 'b', weekday: 3, time: '17:00', from: '2026-11-01' }] };
const WEEK = '2026-11-29'; // Sunday

test('daily colors switch at 14:00 and moved destinations override the schedule colors', () => {
  assert.equal(lessonTone({ kind: 'slot', time: '13:59' }, false), 'morning');
  assert.equal(lessonTone({ kind: 'slot', time: '14:00' }, false), 'afternoon');
  assert.equal(lessonTone({ kind: 'slot', time: '14:00' }, true), '');
  for (const [date, time] of [[WEEK, '09:00'], ['2026-12-02', '16:00']]) {
    const lesson = { id: 'm', studentId: noa.id, slotDate: WEEK, slotTime: '16:00', date, time, status: 'scheduled' };
    const entries = weekEntries([noa], [lesson], WEEK);
    for (const fullWeek of [false, true]) {
      assert.equal(lessonTone(entries.find(e => e.kind === 'movedAway'), fullWeek), 'faded');
      assert.equal(lessonTone(entries.find(e => e.kind === 'lesson'), fullWeek), 'rescheduled');
    }
  }
});

test('cancellations fade like moved slots in both views, even after rescheduling', () => {
  const slot = { slotDate: WEEK, slotTime: '16:00', date: WEEK, time: '16:00' };
  for (const details of [slot, { ...slot, time: '09:00' }, { date: WEEK, time: '11:00' }]) {
    for (const charge of [false, true]) {
      const lesson = cancelledLesson(details, { charge });
      const entry = { kind: 'lesson', time: lesson.time, lesson };
      assert.equal(lessonTone(entry, false), 'faded');
      assert.equal(lessonTone(entry, true), 'faded');
    }
  }
});

test('agenda spans a month boundary and keeps moved placeholders out of lesson counts', () => {
  const moved = { id: 'm', studentId: 'noa', slotDate: WEEK, slotTime: '16:00',
    date: '2026-12-02', time: '14:30', status: 'scheduled', price: 150 };
  const { days, totals } = weekAgenda([noa, itay], [moved], '2026-12-03');
  assert.equal(days[0].date, WEEK);
  assert.equal(days[0].entries[0].kind, 'movedAway');
  assert.equal(days[0].next, null);
  assert.deepEqual(days.map(d => d.count), [0, 0, 0, 2, 0, 0, 0]);
  assert.equal(days[3].next.lesson, moved);
  assert.equal(days[6].date, '2026-12-05');
  assert.deepEqual(totals, { count: 0, total: 0 });
});

test('attendance advances past held and cancelled lessons and keeps whole-week totals', () => {
  const extra = { id: 'a', studentId: 'noa', date: WEEK, time: '13:00', status: 'held', price: 150 };
  const cancelled = { ...extra, id: 'b', time: '15:00', status: 'absent', pay: 'month' };
  const { days, totals } = weekAgenda([noa, itay], [extra, cancelled], '2026-12-02');
  assert.equal(days[0].count, 3);
  assert.equal(days[0].next.time, '16:00');
  assert.equal(days[3].next.student, itay);
  assert.deepEqual(totals, { count: 1, total: 300 });
});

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

test('cancellation fee is explicit and independent of notice and usual payment method', () => {
  const lesson = { id: '1', studentId: noa.id, date: WEEK, time: '16:00', status: 'held', price: 135, pay: 'cash' };
  for (const notice of [null, { amount: 1, unit: 'hours' }, { amount: 3, unit: 'hours' }, { amount: 1, unit: 'days' }]) {
    const charged = cancelledLesson(lesson, { notice, note: '  מבחן מחר  ', charge: true });
    assert.equal(charged.status, 'absent');
    assert.equal(charged.pay, 'month');
    assert.equal(charged.cancellationNote, 'מבחן מחר');
    assert.deepEqual(charged.notice, notice);
    assert.equal(monthSummary([noa], [charged], [], '2026-11').totals.open, 135);
    const waived = cancelledLesson(charged, { notice, note: '', charge: false });
    assert.equal(waived.pay, null);
    assert.equal(waived.cancellationNote, '');
    assert.equal(monthSummary([noa], [waived], [], '2026-11').totals.open, 0);
    assert.equal(monthSummary([noa], [charged], [], '2026-11').totals.open, 135, 'editing does not mutate undo history');
  }
});

test('fees are due at month end and count as income once paid without adding attendance', () => {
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
  assert.equal(yearByMonth(lessons, [], 2026)[11], 0, 'not paid yet');
  const paid = toggleBillStep(rows[0], '2026-12', 'paid', '2026-12-31');
  assert.equal(yearByMonth(lessons, [paid], 2026)[11], 135);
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

test('a slot has one lesson id per date, and an older record with another id is still found', () => {
  const id = slotLessonId('noa', WEEK, '16:00');
  assert.equal(id, slotLessonId('noa', WEEK, '16:00'));
  assert.notEqual(id, slotLessonId('noa', '2026-12-06', '16:00'));
  assert.equal(id.includes('/'), false, 'valid as a Firestore id');
  const old = { id: 'random', studentId: 'noa', slotDate: WEEK, slotTime: '16:00', date: '2026-12-02', time: '10:00' };
  assert.equal(findSlotLesson([old], 'noa', WEEK, '16:00'), old);
  assert.equal(findSlotLesson([old], 'noa', '2026-12-02', '10:00'), undefined);
});

test('the current price applies until a lesson is recorded, then the recorded price stays', () => {
  assert.equal(lessonPrice(null, noa), 150);
  assert.equal(lessonPrice({ status: 'scheduled', price: 100 }, noa), 150);
  assert.equal(lessonPrice({ status: 'held', price: 100 }, noa), 100);
  assert.equal(lessonPrice({ status: 'absent', price: 100 }, noa), 100);
});

test('a lesson can only fall back to a slot that is still active on that date', () => {
  assert.equal(hasSlot(noa, WEEK, '16:00'), true);
  assert.equal(hasSlot(noa, WEEK, '17:00'), false);
  assert.equal(hasSlot({ ...noa, slots: [{ ...noa.slots[0], to: WEEK }] }, WEEK, '16:00'), false);
  assert.equal(hasSlot({ ...noa, archivedAt: WEEK }, WEEK, '16:00'), false);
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

test('request, payment and receipt have separate, reversible monthly state', () => {
  const month = '2026-11';
  const lesson = { studentId: itay.id, date: WEEK, time: '17:00', status: 'held', pay: 'month', price: 120 };
  const row = bill => monthSummary([itay], [lesson], bill ? [bill] : [], month).rows[0];
  const change = (bill, step) => toggleBillStep(row(bill), month, step, WEEK);
  assert.equal(row().requestSent, false);
  const sent = change(null, 'requestSent');
  assert.equal(sent.requestSentAt, WEEK);
  assert.equal(row(sent).requestSent, true);
  assert.equal(row(sent).paid, false);
  assert.equal(change(sent, 'receipt'), null);
  const paid = change(sent, 'paid');
  assert.equal(paid.paidAmount, 120);
  assert.equal(paid.requestSent, true);
  const receipted = change(paid, 'receipt');
  assert.equal(receipted.receiptAt, WEEK);
  const reopened = change(receipted, 'paid');
  assert.equal(reopened.paid, false);
  assert.equal(reopened.receipt, false);
  assert.equal(reopened.requestSent, true);
  assert.equal(change(reopened, 'requestSent').requestSentAt, null);
  assert.equal(row(change(null, 'paid')).requestSent, false, 'payment does not invent a request');
  assert.equal(row({ ...sent, id: billId('2026-10', itay.id) }).requestSent, false);
  const legacy = { id: paid.id, paid: true, paidAmount: 120, receipt: true };
  assert.equal(row(legacy).requestSent, false);
  assert.equal(change(legacy, 'requestSent').receipt, true);
});

test('a payment date can be corrected without touching the rest of the bill', () => {
  const bill = { id: billId('2026-11', 'itay'), studentId: 'itay', month: '2026-11', requestSent: true, requestSentAt: '2026-11-30',
    paid: true, paidAt: '2026-12-05', paidAmount: 120, receipt: true, receiptAt: '2026-12-05' };
  const today = '2026-12-06';
  assert.deepEqual(withPaidDate(bill, '2026-12-02', today), { ...bill, paidAt: '2026-12-02' });
  assert.equal(withPaidDate(bill, today, today).paidAt, today);
  assert.equal(withPaidDate(bill, '2026-11-20', today).paidAt, '2026-11-20', 'paid before the request');
  assert.equal(withPaidDate({ ...bill, paidAt: undefined }, today, today).paidAt, today, 'an old record without a date');
  // Nothing to save means no database write.
  for (const date of [bill.paidAt, '', '2026-12-07', '0202-12-02']) assert.equal(withPaidDate(bill, date, today), null, date);
  assert.equal(withPaidDate({ ...bill, paid: false }, today, today), null);
  assert.equal(withPaidDate(null, today, today), null);
});

test('cash-only rows skip request and payment and allow a receipt', () => {
  const lesson = { studentId: noa.id, date: WEEK, time: '16:00', status: 'held', pay: 'cash', price: 150 };
  const row = monthSummary([noa], [lesson], [], '2026-11').rows[0];
  assert.equal(toggleBillStep(row, '2026-11', 'requestSent', WEEK), null);
  assert.equal(toggleBillStep(row, '2026-11', 'paid', WEEK), null);
  const receipt = toggleBillStep(row, '2026-11', 'receipt', WEEK);
  assert.equal(receipt.receipt, true);
  assert.equal(receipt.paid, false, 'no monthly payment recorded');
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

test('paying the month end does not tick a receipt recorded earlier for cash', () => {
  const cash = { id: '1', studentId: noa.id, date: WEEK, time: '16:00', status: 'held', pay: 'cash', price: 150 };
  const row = (lessons, bill) => monthSummary([noa], lessons, bill ? [bill] : [], '2026-11').rows[0];
  const receipted = toggleBillStep(row([cash]), '2026-11', 'receipt', WEEK);
  const both = [cash, { ...cash, id: '2', time: '17:00', pay: 'month' }];
  assert.equal(row(both, receipted).receipt, false);
  const paid = toggleBillStep(row(both, receipted), '2026-11', 'paid', WEEK);
  assert.equal(paid.paid, true);
  assert.equal(paid.receipt, false);
  assert.equal(monthSummary([noa], both, [paid], '2026-11').totals.missingReceipts, 1);
});

test('a recorded payment stays visible when nothing is left to bill', () => {
  const bill = { id: billId('2026-11', 'itay'), paid: true, paidAmount: 120, receipt: false };
  const summary = (lessons, b = bill) => monthSummary([itay], lessons, [b], '2026-11');
  const free = { id: '1', studentId: 'itay', date: WEEK, time: '17:00', status: 'absent', pay: null, price: 120 };
  const { rows, totals } = summary([free]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].paidChanged, true);
  assert.equal(rows[0].lessons.length, 0);
  assert.deepEqual(totals, { count: 0, total: 0, cash: 0, monthly: 0, open: 0, missingReceipts: 0 });
  const [cash] = summary([{ ...free, status: 'held', pay: 'cash' }]).rows;
  assert.equal(cash.paidChanged, true);
  assert.equal(toggleBillStep(cash, '2026-11', 'receipt', WEEK).paid, true, 'the receipt step keeps the warning');
  for (const old of [{ ...bill, paidAmount: null }, { ...bill, paid: false }]) assert.equal(summary([free], old).rows.length, 0);
});

test('a free month needs no receipt', () => {
  const lesson = { id: '1', studentId: 'itay', date: WEEK, time: '17:00', status: 'held', pay: 'month', price: 0 };
  assert.equal(monthSummary([itay], [lesson], [], '2026-11').totals.missingReceipts, 0);
});

test('decimal prices add up and never look like a changed amount', () => {
  assert.equal(money(99.5), '₪99.50');
  assert.equal(money(1234.56), '₪1,234.56');
  assert.equal(money(0.1 + 0.2), '₪0.30');
  const prices = [99.9, 120.5, 85.3];
  const lessons = prices.map((price, i) => ({ id: `${i}`, studentId: 'itay', date: WEEK, time: `1${i}:00`, status: 'held', pay: 'month', price }));
  const paidAmount = prices[1] + prices[2] + prices[0];
  const { rows, totals } = monthSummary([itay], lessons, [{ id: billId('2026-11', 'itay'), paid: true, paidAmount }], '2026-11');
  assert.notEqual(rows[0].monthly, paidAmount, 'float sums differ by order');
  assert.equal(rows[0].paidChanged, false);
  assert.equal(totals.open, 0);
});

test('income counts in the month the money arrived', () => {
  const lesson = { studentId: 'itay', date: '2026-12-09', time: '17:00', status: 'held', pay: 'month', price: 120 };
  const cash = { ...lesson, studentId: 'noa', pay: 'cash', price: 150 };
  const lessons = [lesson, cash];
  const at = (bills, month) => {
    const { byStudent, ...sums } = monthIncome(lessons, bills, month);
    assert.equal(yearByMonth(lessons, bills, Number(month.slice(0, 4)))[Number(month.slice(5)) - 1], sums.total, 'the bar matches the total');
    return { ...sums, ...Object.fromEntries(byStudent) };
  };
  const none = { cash: 0, monthly: 0, total: 0 };
  const cashOnly = { cash: 150, monthly: 0, total: 150, noa: 150 };
  assert.deepEqual(at([], '2026-12'), cashOnly, 'an unpaid bill is not income yet');
  const row = monthSummary([itay], lessons, [], '2026-12').rows[0];
  const paid = toggleBillStep(row, '2026-12', 'paid', '2027-01-01');
  assert.deepEqual(at([paid], '2026-12'), cashOnly);
  assert.deepEqual(at([paid], '2027-01'), { cash: 0, monthly: 120, total: 120, itay: 120 });
  const moved = withPaidDate(paid, '2026-12-31', '2027-01-01');
  assert.deepEqual(at([moved], '2026-12'), { cash: 150, monthly: 120, total: 270, noa: 150, itay: 120 }, 'a corrected date moves the money');
  assert.deepEqual(at([moved], '2027-01'), none);
  assert.equal(at([{ ...paid, paidAt: undefined }], '2026-12').monthly, 120, 'without a date it stays in the billed month');
  assert.equal(at([{ ...paid, paidAmount: 100 }], '2027-01').total, 100, 'what was paid, not what is billed now');
  assert.deepEqual(at([{ ...paid, paid: false }], '2027-01'), none);
});

test('year totals and slot summary', () => {
  const lessons = [
    { studentId: 'noa', date: '2026-01-05', status: 'held', pay: 'cash', price: 100 },
    { studentId: 'noa', date: '2026-01-12', status: 'held', pay: 'cash', price: 100 },
    { studentId: 'noa', date: '2026-03-01', status: 'absent', price: 100 },
    { studentId: 'noa', date: '2025-12-01', status: 'held', pay: 'cash', price: 100 },
  ];
  const y = yearByMonth(lessons, [], 2026);
  assert.equal(y[0], 200);
  assert.equal(y[2], 0);
  assert.equal(y.reduce((a, b) => a + b), 200);
  const extras = [
    { id: 'e2', month: '2026-01', amount: 50, createdAt: '2026-01-20T10:00:00Z' },
    { id: 'e1', month: '2026-01', amount: '30', createdAt: '2026-01-02T10:00:00Z' },
    { id: 'e3', month: '2025-01', amount: 999 },
  ];
  assert.equal(yearByMonth(lessons, [], 2026, extras)[0], 280);
  const jan = monthExtras(extras, '2026-01');
  assert.deepEqual(jan.list.map((e) => e.id), ['e1', 'e2']);
  assert.equal(jan.total, 80);
  const s = { slots: [{ weekday: 3, time: '17:30' }, { weekday: 0, time: '16:00' }, { weekday: 1, time: '09:00', to: '2026-01-01' }] };
  assert.equal(slotsSummary(s, '2026-12-04'), 'א׳ 16:00 · ד׳ 17:30');
});
