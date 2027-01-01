// Pure date and money logic. No DOM, no storage, so it can be tested with `node --test`.
// Dates are local calendar dates stored as 'YYYY-MM-DD' strings; months are 'YYYY-MM'.

export const DAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
export const DAYS_SHORT = ['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳'];
export const MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];

const pad = (n) => String(n).padStart(2, '0');

export function toISO(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function fromISO(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function addDays(iso, n) {
  const d = fromISO(iso);
  d.setDate(d.getDate() + n);
  return toISO(d);
}

export const weekday = (iso) => fromISO(iso).getDay();

/** The Sunday that starts the (Israeli) week containing `iso`. */
export const weekStart = (iso) => addDays(iso, -weekday(iso));

export const monthOf = (iso) => iso.slice(0, 7);

export function addMonths(month, n) {
  let [y, m] = month.split('-').map(Number);
  const total = y * 12 + (m - 1) + n;
  y = Math.floor(total / 12);
  m = (total % 12) + 1;
  return `${y}-${pad(m)}`;
}

export function shortDate(iso) {
  const d = fromISO(iso);
  return `${d.getDate()}.${d.getMonth() + 1}`;
}

export function monthLabel(month) {
  const [y, m] = month.split('-').map(Number);
  return `${MONTHS[m - 1]} ${y}`;
}

/** The month-end screen opens on last month during the first days of a month, when she settles it. */
export function defaultBillMonth(todayIso) {
  const month = monthOf(todayIso);
  return Number(todayIso.slice(8, 10)) <= 10 ? addMonths(month, -1) : month;
}

export function money(n) {
  const v = cents(n) / 100;
  return `₪${v.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(v) ? 0 : 2 })}`;
}

/** Sums of decimal prices depend on their order, so amounts are compared in agorot. */
const cents = (n) => Math.round((Number(n) || 0) * 100);

/** "3 שעות לפני", "יומיים לפני"... for how long before the lesson it was cancelled; amount 0 = no notice. */
export function noticeLabel(notice) {
  if (!notice) return '';
  const n = Number(notice.amount);
  if (!n) return 'בלי הודעה מראש';
  if (notice.unit === 'days') return n === 7 ? 'שבוע לפני' : n === 1 ? 'יום לפני' : n === 2 ? 'יומיים לפני' : `${n} ימים לפני`;
  return n === 1 ? 'שעה לפני' : n === 2 ? 'שעתיים לפני' : `${n} שעות לפני`;
}

// Notice is descriptive. Only the teacher's explicit choice creates a fee.
export function cancelledLesson(lesson, { notice, note, charge }) {
  return {
    ...lesson, status: 'absent', pay: charge ? 'month' : null,
    notice: notice ?? null, cancellationNote: note?.trim() || '',
  };
}

// Older cancellations have no payment recorded and retain their original billing treatment.
export const isBillable = (lesson) =>
  lesson.status === 'held' || (lesson.status === 'absent' && lesson.pay === 'month');

export function moveLabel(fromDate, fromTime, toDate, toTime) {
  return toDate < fromDate || (toDate === fromDate && toTime < fromTime) ? 'הוקדם' : 'נדחה';
}

/** Whether a student's fixed weekly slot produces a lesson on `iso`. */
export function slotActive(student, slot, iso) {
  if (slot.from && iso < slot.from) return false;
  if (slot.to && iso >= slot.to) return false;
  if (student.archivedAt && iso >= student.archivedAt) return false;
  return true;
}

/**
 * First day of a fixed slot added in the student form. A slot that replaces one removed in the same edit
 * starts on `iso`, unless that one's lesson was already recorded that day or it had not started yet. Then
 * it starts the next day, so the day does not get a second lesson. The closest times replace each other.
 */
export function slotStart(slot, slots, lessons, iso) {
  if (weekday(iso) !== slot.weekday) return iso;
  const sameDay = slots.filter((s) => s.weekday === slot.weekday);
  const minutes = ({ time }) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
  const gap = ([a, b]) => Math.abs(minutes(a) - minutes(b));
  const replaced = new Map();
  sameDay.filter((s) => !s.from)
    .flatMap((added) => sameDay.filter((s) => s.removed).map((old) => [added, old]))
    .sort((x, y) => gap(x) - gap(y))
    .forEach(([added, old]) => {
      if (!replaced.has(added) && ![...replaced.values()].includes(old)) replaced.set(added, old);
    });
  const old = replaced.get(slot);
  const waits = old && (old.from > iso || lessons.some((l) => l.slotDate === iso && l.slotTime === old.time));
  return waits ? addDays(iso, 1) : iso;
}

/**
 * An archived student back in the list from `iso`. Open slots end on the archive date and continue as
 * new ones from `iso`, so the weeks in between stay empty.
 */
export function restoreStudent(student, iso, newId) {
  const left = student.archivedAt;
  const restored = { ...student, archivedAt: null };
  if (!left || left >= iso) return restored;
  restored.slots = (student.slots || []).flatMap((slot) => {
    if (slot.to && slot.to <= left) return [slot];
    const continues = !slot.to || slot.to > iso;
    if (slot.from >= left) return continues ? [{ ...slot, from: slot.from > iso ? slot.from : iso }] : [];
    const before = { ...slot, to: left };
    return continues ? [before, { ...slot, id: newId(), from: iso }] : [before];
  });
  return restored;
}

/** The stored document with only the fields that differ between `base` and `edited`. */
export function mergeEdits(stored, base, edited) {
  if (!stored) return edited;
  const doc = { ...stored };
  for (const key of new Set([...Object.keys(base), ...Object.keys(edited)])) {
    if (JSON.stringify(edited[key]) === JSON.stringify(base[key])) continue;
    if (edited[key] === undefined) delete doc[key];
    else doc[key] = edited[key];
  }
  return doc;
}

export const slotKey = (studentId, date, time) => `${studentId}|${date}|${time}`;

/** One id per slot and date, so marking the same lesson twice or on two devices stores one record. */
export const slotLessonId = (studentId, date, time) => `${studentId}_${date}_${time}`;

export const findSlotLesson = (lessons, studentId, date, time) =>
  lessons.find((l) => l.studentId === studentId && l.slotDate === date && l.slotTime === time);

/** Whether the student's weekly schedule still has a lesson at this date and time. */
export const hasSlot = (student, date, time) =>
  (student.slots || []).some((s) => s.weekday === weekday(date) && s.time === time && slotActive(student, s, date));

/** A recorded lesson keeps its price. Until then the student's current price applies. */
export const lessonPrice = (lesson, student) =>
  lesson && lesson.status !== 'scheduled' ? lesson.price : Number(student.price) || 0;

export const isMoved = (lesson) =>
  !!lesson.slotDate && (lesson.slotDate !== lesson.date || lesson.slotTime !== lesson.time);

export function lessonTone(entry, fullWeek) {
  if (entry.kind === 'movedAway' || entry.lesson?.status === 'absent') return 'faded';
  if (entry.lesson && isMoved(entry.lesson)) return 'rescheduled';
  if (fullWeek) return '';
  return entry.time < '14:00' ? 'morning' : 'afternoon';
}

/**
 * Everything to show for the week starting on Sunday `start`:
 * - kind 'slot':      a fixed slot nobody has marked yet (nothing stored)
 * - kind 'lesson':    a stored lesson shown where it actually happens
 * - kind 'movedAway': the original place of a lesson that was moved to another day/time
 */
export function weekEntries(students, lessons, start) {
  const end = addDays(start, 7);
  const byId = new Map(students.map((s) => [s.id, s]));
  const bySlot = new Map();
  for (const l of lessons) {
    if (l.slotDate) bySlot.set(slotKey(l.studentId, l.slotDate, l.slotTime), l);
  }

  const entries = [];
  const placed = new Set();
  for (let i = 0; i < 7; i++) {
    const date = addDays(start, i);
    const wd = weekday(date);
    for (const student of students) {
      for (const slot of student.slots || []) {
        if (slot.weekday !== wd || !slotActive(student, slot, date)) continue;
        const lesson = bySlot.get(slotKey(student.id, date, slot.time));
        if (!lesson) {
          entries.push({ kind: 'slot', student, date, time: slot.time, slotDate: date, slotTime: slot.time });
        } else if (!isMoved(lesson)) {
          entries.push({ kind: 'lesson', student, lesson, date, time: lesson.time });
          placed.add(lesson.id);
        } else {
          entries.push({ kind: 'movedAway', student, lesson, date, time: slot.time });
        }
      }
    }
  }

  for (const lesson of lessons) {
    if (placed.has(lesson.id) || lesson.date < start || lesson.date >= end) continue;
    const student = byId.get(lesson.studentId);
    if (!student) continue;
    entries.push({ kind: 'lesson', student, lesson, date: lesson.date, time: lesson.time });
  }

  entries.sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      a.time.localeCompare(b.time) ||
      a.student.name.localeCompare(b.student.name, 'he'),
  );
  return entries;
}

export function weekTotals(entries) {
  let count = 0;
  let total = 0;
  for (const e of entries) {
    if (e.kind === 'lesson' && isBillable(e.lesson)) {
      if (e.lesson.status === 'held') count++;
      total += Number(e.lesson.price) || 0;
    }
  }
  return { count, total };
}

/** The picker and agenda share this grouping. Moved placeholders stay visible
 * but never count as a second lesson or take the next attendance action. */
export function weekAgenda(students, lessons, selectedDate) {
  const start = weekStart(selectedDate);
  const entries = weekEntries(students, lessons, start);
  const days = DAYS.map((_, i) => ({ date: addDays(start, i), entries: [], count: 0, next: null }));
  for (const e of entries) {
    const day = days[weekday(e.date)];
    day.entries.push(e);
    if (e.kind === 'movedAway') continue;
    day.count++;
    if (!e.lesson || e.lesson.status === 'scheduled') day.next ??= e;
  }
  return { days, totals: weekTotals(entries) };
}

export const billId = (month, studentId) => `${month}_${studentId}`;

/** A request is a record of work already done. Payment can arrive without one. */
export function toggleBillStep(row, month, field, date) {
  const studentId = row.student.id;
  const bill = { id: billId(month, studentId), studentId, month, paid: false, receipt: false, ...row.bill };
  if (field === 'requestSent' && row.monthly > 0) {
    bill.requestSent = !row.requestSent;
    bill.requestSentAt = bill.requestSent ? date : null;
  } else if (field === 'paid' && row.monthly > 0) {
    bill.paid = !row.paid;
    bill.paidAt = bill.paid ? date : null;
    bill.paidAmount = bill.paid ? row.monthly : null;
    // A receipt recorded earlier this month was for cash, not for this payment.
    bill.receipt = false;
    bill.receiptAt = null;
  } else if (field === 'receipt' && row.paid) {
    bill.receipt = !row.receipt;
    bill.receiptAt = bill.receipt ? date : null;
    if (!row.monthly && !row.paidChanged) bill.paid = false;
  } else {
    return null;
  }
  return bill;
}

/** The earliest payment date offered: a year before the billed month. It also rejects a half-typed year. */
export const firstPaidDate = (month) => `${addMonths(month, -12)}-01`;

/** A recorded payment moved to the day it arrived, or null when there is nothing to save. */
export function withPaidDate(bill, date, todayIso) {
  if (!bill?.paid || !date || date === bill.paidAt) return null;
  if (date > todayIso || date < firstPaidDate(bill.month)) return null;
  return { ...bill, paidAt: date };
}

/**
 * Per-student totals for one month, plus the month-end payment state.
 * Cash lessons count as paid on the spot. A receipt only counts once the month is paid.
 * A recorded payment keeps its row when no billable lessons are left, so the money is not forgotten.
 */
export function monthSummary(students, lessons, bills, month) {
  const byId = new Map(students.map((s) => [s.id, s]));
  const billMap = new Map(bills.map((b) => [b.id, b]));
  const rows = new Map();

  for (const l of lessons) {
    if (!isBillable(l) || monthOf(l.date) !== month) continue;
    const student = byId.get(l.studentId);
    if (!student) continue;
    let r = rows.get(student.id);
    if (!r) {
      r = { student, lessons: [], count: 0, cash: 0, monthly: 0, total: 0 };
      rows.set(student.id, r);
    }
    const amount = Number(l.price) || 0;
    r.lessons.push(l);
    if (l.status === 'held') r.count++;
    r.total += amount;
    if (l.pay === 'cash') r.cash += amount;
    else r.monthly += amount;
  }

  for (const student of students) {
    const bill = billMap.get(billId(month, student.id));
    if (!rows.has(student.id) && bill?.paid && bill.paidAmount > 0) {
      rows.set(student.id, { student, lessons: [], count: 0, cash: 0, monthly: 0, total: 0 });
    }
  }

  const list = [...rows.values()]
    .map((r) => {
      const bill = billMap.get(billId(month, r.student.id)) || null;
      const requestSent = r.monthly > 0 && !!bill?.requestSent;
      const paid = r.monthly === 0 || !!bill?.paid;
      const receipt = paid && !!bill?.receipt;
      const paidChanged =
        !!bill?.paid && bill.paidAmount != null && cents(bill.paidAmount) !== cents(r.monthly);
      r.lessons.sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time));
      return { ...r, bill, requestSent, paid, receipt, paidChanged };
    })
    .sort((a, b) => a.student.name.localeCompare(b.student.name, 'he'));

  const totals = { count: 0, total: 0, cash: 0, monthly: 0, open: 0, missingReceipts: 0 };
  for (const r of list) {
    totals.count += r.count;
    totals.total += r.total;
    totals.cash += r.cash;
    totals.monthly += r.monthly;
    if (!r.paid) totals.open += r.monthly;
    else if (r.paidChanged) totals.open += Math.max(0, cents(r.monthly) - cents(r.bill.paidAmount)) / 100;
    if (!r.receipt && r.total > 0) totals.missingReceipts++;
  }
  return { rows: list, totals };
}

/** Extra (non-lesson) income entries of one month, oldest first, and their sum. */
export function monthExtras(extras, month) {
  const list = extras
    .filter((e) => e.month === month)
    .sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''));
  return { list, total: list.reduce((sum, e) => sum + (Number(e.amount) || 0), 0) };
}

/**
 * Money from lessons, in the month it arrived: cash on the day of the lesson, month-end payments
 * on their payment date. A payment without a date stays in the month it was billed for.
 */
function* received(lessons, bills) {
  for (const l of lessons) {
    if (isBillable(l) && l.pay === 'cash') yield { studentId: l.studentId, month: monthOf(l.date), cash: Number(l.price) || 0, monthly: 0 };
  }
  for (const b of bills) {
    if (b.paid) yield { studentId: b.studentId, month: monthOf(b.paidAt || b.month), cash: 0, monthly: Number(b.paidAmount) || 0 };
  }
}

/** Lesson money received in one month, in total and by student. */
export function monthIncome(lessons, bills, month) {
  const income = { cash: 0, monthly: 0, total: 0, byStudent: new Map() };
  for (const r of received(lessons, bills)) {
    if (r.month !== month) continue;
    const amount = r.cash + r.monthly;
    income.cash += r.cash;
    income.monthly += r.monthly;
    income.total += amount;
    income.byStudent.set(r.studentId, (income.byStudent.get(r.studentId) || 0) + amount);
  }
  return income;
}

/** Income received in each month of `year` (index 0 = January): lesson money plus extra income. */
export function yearByMonth(lessons, bills, year, extras = []) {
  const months = Array(12).fill(0);
  const prefix = `${year}-`;
  for (const r of received(lessons, bills)) {
    if (r.month.startsWith(prefix)) months[Number(r.month.slice(5, 7)) - 1] += r.cash + r.monthly;
  }
  for (const e of extras) {
    if (e.month?.startsWith(prefix)) months[Number(e.month.slice(5, 7)) - 1] += Number(e.amount) || 0;
  }
  return months;
}

/** "א׳ 16:00 · ד׳ 17:30" for the slots active on `iso`. */
export function slotsSummary(student, iso) {
  return (student.slots || [])
    .filter((s) => !s.to || s.to > iso)
    .sort((a, b) => a.weekday - b.weekday || a.time.localeCompare(b.time))
    .map((s) => `${DAYS_SHORT[s.weekday]} ${s.time}`)
    .join(' · ');
}
