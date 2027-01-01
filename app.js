import { firebaseConfig, driveConfig } from './firebase-config.js';
import { localBackend, cloudBackend, COLLECTIONS } from './store.js';
import { backupJSON, changes, equal, RESTORE_LIMIT } from './snapshots.js';
import { driveBackup } from './drive.js';
import {
  DAYS, DAYS_SHORT, toISO, addDays, weekday, weekStart, monthOf, addMonths, shortDate, monthLabel,
  slotStart, restoreStudent, mergeEdits,
  defaultBillMonth, money, monthExtras, noticeLabel, cancelledLesson, isBillable, moveLabel,
  weekAgenda, monthSummary, monthIncome, yearByMonth, toggleBillStep, withPaidDate, firstPaidDate, slotsSummary, isMoved, lessonTone, lessonPrice, findSlotLesson, slotLessonId, hasSlot,
} from './logic.js';

const root = document.getElementById('app');
const today = () => toISO(new Date());
const newId = () => crypto.randomUUID();

const S = {
  backend: null,
  user: undefined, // undefined = still checking, null = signed out
  status: { state: 'pending' },
  backup: {},
  drive: null,
  data: { students: [], lessons: [], bills: [], extraIncome: [] },
  extraDraft: { note: '', amount: '' },
  loaded: false,
  view: 'week',
  day: today(),
  fullWeek: false,
  settingsFrom: 'students',
  billMonth: defaultBillMonth(today()),
  incomeMonth: monthOf(today()),
  expanded: new Set(),
  showArchived: false,
  draft: null, // student being edited
  sheet: null,
  toast: null,
  entries: new Map(),
};

// ---------- helpers ----------

const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const num = (s) => `<bdi class="num">${esc(s)}</bdi>`;
const m = (n) => num(money(n));
const studentById = (id) => S.data.students.find((s) => s.id === id);
const activeStudents = () =>
  S.data.students.filter((s) => !s.archivedAt).sort((a, b) => a.name.localeCompare(b.name, 'he'));
const dayLabel = (iso) => `${DAYS[weekday(iso)]} ${shortDate(iso)}`;
const lessonsCount = (n) => (n === 1 ? 'שיעור אחד' : `${n} שיעורים`);
const studentsCount = (n) => (n === 1 ? 'תלמיד אחד' : `${n} תלמידים`);
const payLabel = (pay) => (pay === 'cash' ? 'מזומן' : 'סוף חודש');
const NOTICE_PICKS = [
  { amount: 1, unit: 'hours' },
  { amount: 3, unit: 'hours' },
  { amount: 1, unit: 'days' },
];

// ---------- writes with one-step undo ----------

function apply(changes) {
  for (const { col, id, after } of changes) {
    if (after) S.backend.put(col, after);
    else S.backend.del(col, id);
  }
}

function commit(changes, message, previousDay) {
  apply(changes);
  if (!message) return;
  const undo = changes.map(({ col, id, before }) => ({ col, id, after: before }));
  const changedDay = S.day;
  showToast(message, () => {
    if (previousDay && S.view === 'week' && S.day === changedDay) S.day = previousDay;
    apply(undo);
  });
}

function lessonChange(before, after) {
  return { col: 'lessons', id: (after || before).id, before: before || null, after: after || null };
}

let toastTimer;
let toastOrigin; // the control that led to the message; undo returns the focus there
function showToast(text, undo) {
  clearTimeout(toastTimer);
  S.toast = { text, undo };
  toastOrigin = sheetOpener || document.activeElement;
  renderToast();
  toastTimer = setTimeout(hideToast, 5000);
}
function hideToast() {
  if (root.querySelector('.toast :focus')) {
    toastTimer = setTimeout(hideToast, 1000);
    return;
  }
  S.toast = null;
  renderToast();
}

// ---------- lesson actions ----------

/** What is stored for this entry now. An open sheet can be older than a change synced from another device. */
function storedLesson(e) {
  return (e.lesson
    ? S.data.lessons.find((l) => l.id === e.lesson.id)
    : findSlotLesson(S.data.lessons, e.student.id, e.slotDate, e.slotTime)) || null;
}

function entryLesson(e) {
  const l = storedLesson(e) || e.lesson;
  if (l) return { ...l };
  return {
    id: slotLessonId(e.student.id, e.slotDate, e.slotTime), studentId: e.student.id, slotDate: e.slotDate, slotTime: e.slotTime,
    date: e.date, time: e.time, status: 'scheduled', pay: null, price: e.student.price,
  };
}

function markHeld(e, pay) {
  const l = entryLesson(e);
  l.price = lessonPrice(l, e.student);
  l.status = 'held';
  l.pay = pay;
  l.notice = null;
  delete l.cancellationNote;
  commit([lessonChange(storedLesson(e), l)], `${e.student.name}: הגיע · ${payLabel(pay)}`);
}

const defaultPay = (student) => (student.defaultPay === 'cash' ? 'cash' : 'month');

function markAbsent(chargeFee) {
  const { target: e, notice, note } = S.sheet;
  S.sheet = null;
  const lesson = entryLesson(e);
  lesson.price = lessonPrice(lesson, e.student);
  const l = cancelledLesson(lesson, { notice, note, charge: chargeFee });
  const charge = l.pay ? 'לחיוב בסוף החודש' : 'ללא חיוב';
  const details = ['בוטל', noticeLabel(notice)].filter(Boolean).join(' ');
  commit([lessonChange(storedLesson(e), l)], `${e.student.name}: ${details} · ${charge}`);
}

function openCancellation(target) {
  S.sheet = {
    type: 'absent', target, notice: target.lesson?.notice ?? null,
    note: target.lesson?.cancellationNote ?? '',
  };
}

/** Whether a lesson can go back to being an unrecorded weekly one. Without an active slot, deleting its record would lose it. */
const backToSlot = (l, student) => !!l.slotDate && !isMoved(l) && hasSlot(studentById(l.studentId) || student, l.slotDate, l.slotTime);

function clearMark(e) {
  if (!e.lesson) return;
  const l = { ...entryLesson(e), status: 'scheduled', pay: null, notice: null };
  delete l.cancellationNote;
  commit([lessonChange(storedLesson(e) || e.lesson, backToSlot(l, e.student) ? null : l)], 'הסימון בוטל');
}

function moveLesson(e, date, time) {
  if (date === e.date && time === e.time) return;
  const l = entryLesson(e);
  l.date = date;
  l.time = time;
  if (l.status === 'absent') {
    l.status = 'scheduled';
    l.notice = null;
    delete l.cancellationNote;
    l.pay = null;
  }
  const back = l.status === 'scheduled' && backToSlot(l, e.student);
  const previousDay = S.day;
  S.day = date;
  const verb = l.slotDate && !isMoved(l) ? 'הוחזר' : moveLabel(e.date, e.time, date, time);
  commit([lessonChange(storedLesson(e) || e.lesson, back ? null : l)], `${e.student.name}: השיעור ${verb} ליום ${dayLabel(date)} בשעה ${time}`, previousDay);
}

function deleteLesson(e) {
  commit([lessonChange(storedLesson(e) || e.lesson, null)], 'השיעור נמחק');
}

function addExtra(studentId, date, time) {
  const s = studentById(studentId);
  const l = { id: newId(), studentId, slotDate: null, slotTime: null, date, time, status: 'scheduled', pay: null, price: s.price };
  const previousDay = S.day;
  S.day = date;
  commit([lessonChange(null, l)], `נוסף שיעור ל${/^[א-ת]/.test(s.name) ? '' : '־'}${s.name}`, previousDay);
}

// ---------- month-end actions ----------

function toggleBill(studentId, field) {
  const month = S.billMonth;
  const row = monthSummary(S.data.students, S.data.lessons, S.data.bills, month).rows.find((r) => r.student.id === studentId);
  if (!row) return;
  const bill = toggleBillStep(row, month, field, today());
  if (bill) commit([{ col: 'bills', id: bill.id, before: row.bill, after: bill }]);
}

/** Saves the picked date. The field stays in place, so an open calendar is not interrupted. */
function changePaidDate(el) {
  const before = S.data.bills.find((b) => b.id === el.dataset.paidDate);
  const after = withPaidDate(before, el.value, today());
  if (!after) return;
  el.defaultValue = after.paidAt;
  el.previousElementSibling.querySelector('.num').textContent = shortDate(after.paidAt);
  commit([{ col: 'bills', id: after.id, before, after }]);
}

function confirmPaidAmount(studentId) {
  const month = S.billMonth;
  const row = monthSummary(S.data.students, S.data.lessons, S.data.bills, month).rows.find((r) => r.student.id === studentId);
  if (!row?.bill) return;
  const cleared = !row.monthly;
  const after = { ...row.bill, paidAmount: row.monthly };
  if (cleared) Object.assign(after, { paid: false, paidAt: null, paidAmount: null });
  if (!row.total) Object.assign(after, { receipt: false, receiptAt: null });
  commit([{ col: 'bills', id: row.bill.id, before: row.bill, after }], cleared && `${row.student.name}: סימון התשלום בוטל`);
}

// ---------- extra income ----------

let incomeToast; // the message about the income just added

function addExtraIncome() {
  const amount = Number(S.extraDraft.amount);
  // Enter held or pressed again right after adding must not replace the undo message.
  const untouched = !S.extraDraft.amount && !S.extraDraft.note && !root.querySelector('[data-extra="amount"]')?.validity.badInput;
  if (untouched && S.toast && S.toast === incomeToast) return;
  if (!S.extraDraft.amount || !(amount > 0)) return showToast('צריך למלא סכום');
  const doc = {
    id: newId(),
    month: S.incomeMonth,
    amount,
    note: S.extraDraft.note.trim(),
    createdAt: new Date().toISOString(),
  };
  S.extraDraft = { note: '', amount: '' };
  commit([{ col: 'extraIncome', id: doc.id, before: null, after: doc }], `נוספה הכנסה של ${money(amount)}`);
  incomeToast = S.toast;
}

function deleteExtraIncome(id) {
  const before = S.data.extraIncome.find((e) => e.id === id);
  if (!before) return;
  commit([{ col: 'extraIncome', id, before, after: null }], 'ההכנסה נמחקה');
}

// ---------- students ----------

function openStudent(id) {
  const s = id ? studentById(id) : null;
  S.draft = s
    ? JSON.parse(JSON.stringify(s))
    : { id: null, name: '', phone: '', price: '', defaultPay: 'month', notes: '', slots: [] };
  S.draft.base = studentFields(S.draft); // what the form opened with
  S.draft.newSlot = { weekday: weekday(today()), time: '' };
  S.view = 'student';
  render();
  if (!s) root.querySelector('[data-field="name"]')?.focus();
}

/** Returns the reason when there is nothing to add. */
function addDraftSlot() {
  const { weekday: wd, time } = S.draft.newSlot;
  if (!time) return 'צריך לבחור שעה';
  S.draft.newSlot.touched = false;
  if (S.draft.slots.some((s) => s.weekday === wd && s.time === time && (!s.to || s.to > today()))) return 'השעה הזו כבר ברשימה';
  S.draft.slots.push({ id: newId(), weekday: wd, time, from: null });
}

function studentFields(d) {
  const t = today();
  const lessons = S.data.lessons.filter((l) => l.studentId === d.id);
  const start = (slot) => (d.id ? slotStart(slot, d.slots, lessons, t) : weekStart(t));
  const doc = {
    name: d.name.trim(),
    phone: (d.phone || '').trim(),
    price: Number(d.price),
    defaultPay: d.defaultPay,
    notes: (d.notes || '').trim(),
    archivedAt: d.archivedAt || null,
    slots: d.slots.map((s) => ({ id: s.id, weekday: s.weekday, time: s.time, from: s.from || start(s), to: s.to || null })).filter((s) => !(s.to && s.to <= s.from)),
  };
  const parent1Name = d.parent1Name?.trim();
  const parent2Name = d.parent2Name?.trim();
  if (parent1Name) doc.parent1Name = parent1Name;
  if (parent2Name) doc.parent2Name = parent2Name;
  return doc;
}

/** The student to store. Fields left alone in the form keep edits synced from another device. */
function draftStudent() {
  const d = S.draft;
  if (d.newSlot.touched) addDraftSlot();
  return mergeEdits(studentById(d.id), d.base, { id: d.id || newId(), ...studentFields(d) });
}

function leaveStudent() {
  const d = S.draft;
  const changed = d && ((d.newSlot.touched && d.newSlot.time) || !equal(d.base, studentFields(d)));
  return !changed || confirm('לצאת בלי לשמור את השינויים?');
}

function draftProblem() {
  if (!S.draft.name.trim()) return 'צריך למלא שם';
  if (!(Number(S.draft.price) >= 0) || S.draft.price === '') return 'צריך למלא מחיר לשיעור';
}

/** A weekday picked without a time is not a slot yet, so saving must not drop it silently. */
function confirmNoSlot() {
  const { touched, time, weekday: wd } = S.draft.newSlot;
  return !touched || !!time || confirm(`לא נבחרה שעה לשיעור הקבוע ביום ${DAYS[wd]}.\nלשמור בלי השיעור הזה?`);
}

function saveStudent() {
  const problem = draftProblem();
  if (problem) return showToast(problem);
  if (!confirmNoSlot()) return;
  const before = studentById(S.draft.id) || null;
  const doc = draftStudent();
  if (!equal(before, doc)) commit([{ col: 'students', id: doc.id, before, after: doc }]);
  S.draft = null;
  S.view = 'students';
  render();
}

function archiveStudent(on) {
  const s = studentById(S.draft.id);
  if (!s) return;
  if (on) {
    if (!confirm(`להעביר את ${s.name} לארכיון?\nהשיעורים וההכנסות שכבר נרשמו יישמרו.`)) return;
    // An invalid name or price never blocks archiving.
    if (!S.draft.name.trim()) S.draft.name = S.draft.base.name;
    if (draftProblem()) S.draft.price = S.draft.base.price;
  } else {
    const problem = draftProblem();
    if (problem) return showToast(problem);
    if (!confirmNoSlot()) return;
  }
  const doc = draftStudent();
  const after = on ? { ...doc, archivedAt: today() } : restoreStudent(doc, today(), newId);
  commit([{ col: 'students', id: s.id, before: s, after }], on ? `${after.name} הועבר/ה לארכיון` : `${after.name} חזר/ה לרשימה`);
  S.draft = null;
  S.view = 'students';
  render();
}

function deleteStudent() {
  const s = studentById(S.draft.id);
  if (!s) return;
  if (S.data.lessons.some((l) => l.studentId === s.id)) return;
  if (!confirm(`למחוק את ${s.name}?`)) return;
  commit([{ col: 'students', id: s.id, before: s, after: null }], `${s.name} נמחק/ה`);
  S.draft = null;
  S.view = 'students';
  render();
}

// ---------- backup ----------

function driveReady() {
  if (S.loaded && S.status.state === 'synced' && !S.refreshDue && !S.backup.busy &&
      !document.hidden && navigator.onLine && COLLECTIONS.some(c => S.data[c].length)) return S.data;
}

function driveControls() {
  if (!driveConfig.clientId || !driveConfig.endpoint || S.backup.busy) return '';
  const { state, busy, error, blocked } = S.drive?.status() || {};
  const messages = {
    cancel: 'החיבור לא הושלם. אפשרו חלונות קופצים ונסו שוב.',
    account: 'בחרו את אותו חשבון Google שבו נכנסתם ליומן.',
    temporary: 'התקבלה הרשאה זמנית בלבד. פנו למנהל היומן.',
    reconnect: 'ההרשאה אינה בתוקף. התחברו מחדש כדי להמשיך בגיבוי.',
    file: 'הגיבוי נעצר. ודאו שהקובץ המקורי קיים, פרטי ובשמו המקורי, או התחברו מחדש.',
    storage: 'בדקו שיש מקום פנוי והרשאת כתיבה ב־Google Drive.',
    status: 'לא ניתן לבדוק את מצב הגיבוי.',
    network: 'הפעולה נכשלה. בדקו את החיבור ונסו שוב.',
  };
  const connected = !!state?.grant;
  const online = S.status.state === 'synced' && navigator.onLine;
  const status = busy === 'connect' ? 'ממתין לאישור ב־Google…' : busy === 'enable' ? 'שומר את החיבור…' :
    busy === 'disconnect' ? 'מנתק…' :
    busy || state?.lease && state.until > Date.now() ? 'שומר גיבוי…' :
    !online ? 'ממתין לסנכרון עם הענן' : state === undefined ? 'בודק את החיבור…' :
    !connected ? 'לא מחובר' : !state.last && !error ? 'הגיבוי הראשון יישמר כשיהיו רשומות ביומן.' : '';
  const button = (action, label, enabled = online) =>
    `<button class="secondary wide" data-act="drive-${action}" ${enabled ? '' : 'disabled'}>${label}</button>`;
  let html = `<div class="field"><strong>גיבוי נוסף ב־Google Drive</strong>
    <p class="muted small">אחרי הסנכרון הראשון בכל יום, מכל מכשיר, היומן מעדכן קובץ אחד לחודש. קבצים מחודשים קודמים נשמרים. שינויים ב־Drive לא עוברים ליומן.</p>
    <p class="muted small">הקובץ כולל פרטי תלמידים ותשלומים. כל מי שיש לו גישה לקובץ יכול לקרוא אותו. בחרו בחשבון שמופיע למעלה.</p>
    ${state?.last ? `<p class="small">גיבוי אחרון ב־Drive: <bdi>${esc(new Date(state.last).toLocaleString('he-IL'))}</bdi></p>` : ''}
    ${status ? `<p class="small" role="status">${status}</p>` : ''}
    ${error ? `<p class="small" role="alert">${esc(messages[error] || messages.network)}</p>` : ''}</div>`;
  if (busy) return html + (busy === 'connect' ? button('cancel', 'ביטול', true) : '');
  if (error === 'status') return html + button('retry', 'בדיקה חוזרת');
  if (state === undefined) return html;
  if (!connected || blocked) html += button('connect', connected ? 'חיבור מחדש ל־Google Drive' : 'חיבור ל־Google Drive');
  if (connected && error && !blocked) html += button('retry', 'ניסיון גיבוי נוסף', !!driveReady());
  if (connected) html += button('disconnect', 'ניתוק הגיבוי ב־Drive בכל המכשירים');
  return html;
}

function snapshotDate(entry) {
  return entry.created.toDate().toLocaleString('he-IL', { dateStyle: 'medium', timeStyle: 'medium' });
}

async function dailyBackup() {
  const b = S.backup;
  const day = today();
  if (!S.loaded || S.status.state !== 'synced' || S.refreshDue || b.busy || b.saving || b.attempt === day ||
      !COLLECTIONS.some(c => S.data[c].length)) return;
  b.attempt = day;
  b.saving = true;
  b.failed = false;
  try {
    b.latest = await S.backend.snapshots.save(day, S.data);
    b.history = null;
  } catch {
    b.failed = true;
  } finally {
    b.saving = false;
    if (b === S.backup) renderIfIdle();
  }
}

async function openHistory() {
  const b = S.backup;
  b.message = '';
  b.loading = true;
  render();
  try {
    b.history = await S.backend.snapshots.list();
    b.selected = b.history[0]?.id;
  } catch {
    b.message = 'לא ניתן לטעון את הגיבויים. בדקו את החיבור ונסו שוב.';
  } finally {
    b.loading = false;
  }
}

async function rollback() {
  const b = S.backup;
  const entry = b.history?.find(m => m.id === b.selected);
  if (!entry || b.saving || b.busy || S.status.state !== 'synced') return;
  b.busy = true;
  b.message = 'בודק את הגיבוי…';
  render();
  try {
    const target = await S.backend.snapshots.load(entry);
    if (b !== S.backup || S.status.state !== 'synced') throw new Error();
    const current = S.data;
    const diff = changes(current, target);
    if (!diff.length) {
      b.message = 'היומן כבר תואם לגיבוי הזה.';
      return;
    }
    const additions = diff.filter(d => !d.before).length;
    const removals = diff.filter(d => !d.after).length;
    const large = diff.length > RESTORE_LIMIT ? '\nהשחזור יבוצע בשלבים. יש לחזור לאותו גיבוי ביום הבא כדי להמשיך.' : '';
    b.message = '';
    if (!confirm(`להחזיר את היומן למצבו בתאריך ${snapshotDate(entry)}?\n` +
      `רשומות שיתווספו: ${additions} · שיתעדכנו: ${diff.length - additions - removals} · שיימחקו: ${removals}\n` +
      'שינויים מאוחרים יותר יבוטלו. יישמר גיבוי לפני השחזור. סגרו את היומן במכשירים אחרים והשאירו מסך זה פתוח.' + large)) return;
    S.toast = null;
    b.message = 'שומר גיבוי לפני השחזור…';
    render();
    await S.backend.snapshots.restore(today(), current, diff, n => {
      b.message = `שוחזרו ${n} מתוך ${diff.length} רשומות…`;
      if (b === S.backup) render();
    });
    b.message = diff.length > RESTORE_LIMIT
      ? 'השחזור חלקי. למחרת בחרו שוב באותו גיבוי כדי להמשיך.'
      : 'השחזור הושלם. הגיבוי מלפני השחזור זמין ברשימה.';
  } catch {
    b.message = 'השחזור לא הושלם. ייתכן שחלק מהשינויים נשמרו. בדקו את הסנכרון ובחרו שוב בגיבוי להמשך.';
  } finally {
    b.busy = false;
    b.history = null;
  }
}

function snapshotControls() {
  const b = S.backup;
  const synced = S.status.state === 'synced';
  const status = b.saving ? 'שומר גיבוי…' : b.failed ? 'הגיבוי האוטומטי נכשל.' :
    b.latest ? `גיבוי יומי אחרון: <bdi>${snapshotDate(b.latest)}</bdi>` :
    synced ? 'הגיבוי יישמר כשיהיו רשומות ביומן.' : 'ממתין לסנכרון עם הענן';
  const labels = { daily: 'יומי', monthly: 'חודשי', safety: 'לפני שחזור' };
  let html = `<div class="field"><strong>גיבויים אוטומטיים</strong>
    <p class="muted small">גיבוי נשמר בפתיחה הראשונה בכל יום לאחר הסנכרון. נשמרים עד 30 גיבויים יומיים ו־12 חודשיים.</p>
    <p class="small" role="status">${status}</p></div>`;
  if (b.message) html += `<p role="status">${esc(b.message)}</p>`;
  if (b.busy) return html;
  if (b.failed && synced) html += '<button class="secondary wide" data-act="retry-backup">ניסיון גיבוי נוסף</button>';
  if (!b.history) return html + `<button class="secondary wide" data-act="history" ${!synced || b.loading || b.saving ? 'disabled' : ''}>
    ${b.loading ? 'טוען…' : 'שחזור לפי תאריך'}</button>`;
  if (!b.history.length) return html + '<p class="muted small">אין עדיין גיבויים בענן.</p>';
  return html + `<label class="field"><span>בחירת גיבוי</span><select data-snapshot>
    ${b.history.map(m => `<option value="${esc(m.id)}" ${m.id === b.selected ? 'selected' : ''}>${snapshotDate(m)} · ${labels[m.kind]}</option>`).join('')}
    </select></label><button class="secondary wide" data-act="rollback" ${!synced || b.saving ? 'disabled' : ''}>בדיקת שינויים לפני שחזור</button>`;
}

function exportBackup() {
  const blob = new Blob([backupJSON(S.data)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `גיבוי-שיעורים-${today()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function importBackup(file) {
  const b = S.backup;
  if (b.busy || b.saving) return;
  b.busy = true;
  b.message = 'בודק את הקובץ…';
  render();
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== 'lesson-book' || data.version !== 1 || b !== S.backup) throw new Error('not a backup');
    data.extraIncome ??= []; // older version 1 files predate extra income
    const items = changes(S.data, data).filter(d => d.after).map(d => [d.col, d.after]);
    if (!items.length) return showToast('הרשומות בקובץ כבר קיימות ביומן');
    const counts = COLLECTIONS.map(c => data[c].length);
    const staged = S.backend.mode === 'cloud' && items.length > RESTORE_LIMIT;
    b.message = '';
    const bills = counts[2] === 1 ? 'חיוב אחד' : `${counts[2]} חיובים`;
    const extras = counts[3] === 1 ? 'והכנסה נוספת אחת' : `ו־${counts[3]} הכנסות נוספות`;
    if (!confirm(`לשחזר ${studentsCount(counts[0])}, ${lessonsCount(counts[1])}, ${bills} ${extras}? רשומות קיימות עם אותו מזהה יוחלפו.` +
      (staged ? '\nהשחזור יבוצע בשלבים. בחרו שוב באותו קובץ למחרת כדי להמשיך.' : ''))) return;
    b.message = 'משחזר מהקובץ…';
    render();
    if (S.backend.mode === 'cloud') {
      if (S.status.state !== 'synced') throw new Error();
      await S.backend.snapshots.preserve(today(), S.data);
      if (b !== S.backup) return;
      b.history = null;
    }
    await S.backend.putMany(staged ? items.slice(0, RESTORE_LIMIT) : items);
    if (b === S.backup) showToast(staged ? 'שחזור חלקי. בחרו שוב באותו קובץ למחרת.' : 'הגיבוי שוחזר');
  } catch {
    if (b === S.backup) showToast('השחזור לא הושלם. בדקו את הקובץ ואת החיבור.');
  } finally {
    b.busy = false;
    b.message = '';
    if (b === S.backup) {
      render();
      dailyBackup();
      S.drive?.wake();
    }
  }
}

// ---------- rendering ----------

const iconPaths = {
  week: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M6 3v4m12-4v4M3 10h18M8 14h.2m3.7 0h.2m3.7 0h.2M8 17.5h.2m3.7 0h.2"/>',
  month: '<path d="M5 21V4q0-1 1-1h12q1 0 1 1v17l-3.5-2-3.5 2-3.5-2L5 21ZM9 8h6m-6 4h4"/>',
  income: '<path d="M4 20V10m8 10V4m8 16v-6"/>',
  students: '<circle cx="9" cy="8" r="4"/><path d="M2 20c0-7 14-7 14 0M16 4.5a3.6 3.6 0 0 1 0 7M18 15c2.7.6 4 2.5 4 5"/>',
  right: '<path d="m9 5 7 7-7 7"/>',
  left: '<path d="m15 5-7 7 7 7"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  settings: '<path d="M10 2h4l.7 2.6 2.2 1.2 2.6-.6 2 3.5-1.9 2v2.6l1.9 2-2 3.5-2.6-.6-2.2 1.2L14 22h-4l-.7-2.6-2.2-1.2-2.6.6-2-3.5 1.9-2v-2.6l-1.9-2 2-3.5 2.6.6 2.2-1.2L10 2Z"/><circle cx="12" cy="12" r="3.3"/>',
  plus: '<path d="M12 4v16M4 12h16"/>',
  cloud: '<path d="M7 18a5 5 0 1 1 0-10 6 6 0 0 1 11.5 2A4 4 0 0 1 18 18z"/><path d="m9 13 2 2 4-4"/>',
  tick: '<path d="m4.5 12.5 5 5 10-11"/>',
  close: '<path d="M6 6l12 12M6 18 18 6"/>',
  edit: '<path d="m15.5 5.5 3 3M4 20l4.5-1L20 7.5a2.4 2.4 0 0 0-3.5-3.5L5 15.5 4 20Z"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="3"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
  undo: '<path d="M9 5l-6 6 6 6m-6-6h12q6 0 6 7"/>',
};
function icon(name) {
  return `<svg class="glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${iconPaths[name]}</svg>`;
}

function brand() {
  return '<div class="brand"><img src="icons/icon.svg" width="30" height="30" alt=""><span>יומן שיעורים</span></div>';
}

function statusLine() {
  const s = S.status;
  if (s.state === 'local') return '<div class="status warn">מצב בדיקה: הנתונים נשמרים רק בדפדפן הזה, בלי גיבוי</div>';
  if (s.state === 'error') return `<div class="status bad" role="alert">הסנכרון נכשל: ${esc(s.message)}</div>`;
  if (s.state === 'pending') return '<div class="status pending">ממתין לסנכרון עם הענן</div>';
  if (S.backup.failed) return '<div class="status warn" role="alert">מסונכרן · הגיבוי נכשל, נסו שוב בהגדרות</div>';
  const drive = S.drive?.status();
  if (drive?.error && (drive.state || drive.error === 'status'))
    return '<div class="status warn" role="alert">מסונכרן · בדקו את גיבוי Drive בהגדרות</div>';
  return `<div class="status ok">${icon('cloud')} מסונכרן</div>`;
}

function header(title, period, prevAct, nextAct) {
  return `<header class="bar">
    <div class="title"><h1>${title}</h1>${period ? `<p class="period">${period}</p>` : ''}</div>
    <div class="pager"><button class="nav" data-act="${prevAct}" aria-label="הקודם">${icon('right')}</button>
    <button class="nav" data-act="${nextAct}" aria-label="הבא">${icon('left')}</button></div>
  </header>`;
}

function renderWeek() {
  const t = today();
  const { days, totals } = weekAgenda(S.data.students, S.data.lessons, S.day);
  S.entries = new Map();
  const calendar = days.map(({ date, entries, count }, i) => {
    const dots = '<i></i>'.repeat(Math.min(3, count)) || (entries.length ? '<i class="moved-dot"></i>' : '');
    return `<button data-act="day" data-date="${date}" aria-pressed="${!S.fullWeek && date === S.day}"
      ${date === t ? 'aria-current="date"' : ''} aria-label="${dayLabel(date)}, ${lessonsCount(count)}">
      ${DAYS_SHORT[i]}<b>${Number(date.slice(-2))}</b><span class="dots" aria-hidden="true">${dots}</span></button>`;
  }).join('');
  const add = S.data.students.some(s => !s.archivedAt)
    ? `<button class="primary add-lesson" data-act="extra-open">${icon('plus')} שיעור נוסף</button>` : '';
  const month = monthLabel(monthOf(S.day));
  const picker = `<div class="planner">
    <section class="calendar">${header(month, '', 'week-prev', 'week-next')}
      <div class="dates" aria-label="ימי השבוע">${calendar}</div>
    </section>
    <div class="summary"><span><b>${num(totals.count)}</b> ${totals.count === 1 ? 'שיעור התקיים' : 'שיעורים התקיימו'}</span>
      <span>הכנסה השבוע <b>${m(totals.total)}</b></span></div>${add}
  </div>`;
  if (!S.data.students.length) {
    return picker + `<section class="first-lesson"><h2>עוד אין תלמידים ביומן</h2><p>אחרי הוספת תלמיד ושעה קבועה, השיעורים יופיעו כאן בכל שבוע.</p><button class="primary" data-act="student-new">${icon('plus')} הוספת תלמיד ראשון</button></section>`;
  }

  const selected = days[weekday(S.day)];
  const shown = S.fullWeek ? days.filter(d => d.entries.length || d.date === t) : [selected];
  const back = S.day === t && !S.fullWeek ? '<span class="today">היום</span>' : '<button class="link" data-act="week-today">חזרה להיום</button>';
  const heading = S.fullWeek ? 'כל השבוע' : `יום ${DAYS[weekday(S.day)]}`;
  const timeline = shown.map(({ date, entries, count, next }) => {
    let upcoming = 0;
    const rows = entries.map(e => {
      const color = e === next ? 'next' : (upcoming % 2 ? 'aqua' : 'lavender');
      if (e !== next && e.kind !== 'movedAway' && (!e.lesson || e.lesson.status === 'scheduled')) upcoming++;
      return renderEntry(e, color);
    });
    return `${S.fullWeek ? `<h3 class="day-label">יום ${dayLabel(date)} ${date === t ? '<span class="today">היום</span>' : ''}<small>${lessonsCount(count)}</small></h3>` : ''}
      <div class="timeline">${rows.join('') || '<p class="empty muted">אין שיעורים ביום הזה</p>'}</div>`;
  }).join('');
  return picker + `<section class="agenda">
    <div class="day-heading">
      <h2><button data-act="all-days" aria-expanded="${S.fullWeek}" aria-label="${heading}, ${S.fullWeek ? 'הצגת יום אחד' : 'הצגת כל השבוע'}">${heading} ${icon('down')}</button></h2>
      ${back}
      <small>${lessonsCount(S.fullWeek ? days.reduce((n, d) => n + d.count, 0) : selected.count)}</small>
    </div>
    ${timeline || '<p class="empty muted">אין שיעורים בשבוע הזה</p>'}
  </section>`;
}

function cancellationNote(lesson) {
  return lesson?.status === 'absent' && lesson.cancellationNote
    ? `<span class="cancel-note" dir="auto">${esc(lesson.cancellationNote)}</span>` : '';
}

function renderEntry(e, color) {
  const s = e.student;
  const l = e.lesson;
  const tone = lessonTone(e, S.fullWeek);
  const moved = e.kind === 'movedAway';
  // Stable across the first attendance mark, when a slot acquires a stored lesson.
  let key = l && !l.slotDate ? `extra|${l.id}` : `${moved ? 'from' : 'slot'}|${s.id}|${l?.slotDate ?? e.slotDate}|${l?.slotTime ?? e.slotTime}`;
  if (S.entries.has(key)) key += `|${S.entries.size}`; // two lessons stored for one slot by an older version
  S.entries.set(key, e);
  const attrs = `data-key="${esc(key)}"`;
  const pending = !moved && (!l || l.status === 'scheduled');
  let tag = '';
  if (l && isMoved(l)) {
    const verb = moveLabel(l.slotDate, l.slotTime, l.date, l.time);
    const from = l.slotDate === l.date ? `משעה ${num(l.slotTime)}` : `מיום ${dayLabel(l.slotDate)}`;
    tag = `<span class="tag">${verb} ${from}</span>`;
  } else if (l && !l.slotDate) {
    tag = '<span class="tag">שיעור נוסף</span>';
  }

  let note = pending ? payLabel(defaultPay(s)) + tag : tag;
  let chip = '';
  let marker = '<i></i>';
  let type = tone ? (color === 'next' ? 'outlined-next' : '') : color;
  if (moved) {
    note = `${moveLabel(l.slotDate, l.slotTime, l.date, l.time)} ליום ${dayLabel(l.date)} בשעה ${num(l.time)}`;
    marker = icon('undo');
  } else if (l?.status === 'held') {
    type = 'done';
    marker = icon('tick');
    chip = `<span class="chip">${payLabel(l.pay)}</span>`;
  } else if (l?.status === 'absent') {
    type = 'absent';
    marker = icon('close');
    chip = '<span class="chip">בוטל</span>';
    const notice = l.notice ? noticeLabel(l.notice) : '';
    const charge = isBillable(l) ? 'עם חיוב' : 'ללא חיוב';
    const preview = l.cancellationNote ? `<bdi>${esc(l.cancellationNote)}</bdi>` : '';
    note = `<span>${[charge, esc(notice), tag].filter(Boolean).join(' · ')}${preview && ' ·'}</span> ${preview}`;
  }
  const who = `<span class="who"><b><bdi>${esc(s.name)}</bdi></b>${note && `<small>${note}</small>`}</span>`;
  const ticket = pending
    ? `<div class="entry">
        <div class="line">${who}</div>
        <div class="pay">
          <button class="attend yes" data-act="arrived" ${attrs} aria-label="הגיע · ${esc(s.name)}">${icon('tick')} הגיע</button>
          <button class="attend change" data-act="entry-menu" ${attrs} aria-label="שינוי · ${esc(s.name)}">${icon('edit')} שינוי</button>
          <button class="attend no" data-act="cancel-lesson" ${attrs} aria-label="ביטול · ${esc(s.name)}">${icon('close')} ביטול</button>
        </div>
      </div>`
    : `<button class="entry line" data-act="entry-menu" ${attrs}>${l.status === 'held' ? '<span class="sr-only">הגיע</span>' : ''}${who}${chip}</button>`;
  return `<article class="session ${[tone, type].filter(Boolean).join(' ')}" data-row="${esc(key)}">
    <span class="time">${num(e.time)}</span><span class="rail">${marker}</span>${ticket}
  </article>`;
}

function billSteps(row) {
  const { student, requestSent, paid, receipt } = row;
  if (!row.total) return '<div class="bill-steps muted small">ללא תשלום</div>';
  const step = (action, label, checked, current, disabled = false) =>
    `<button class="bill-step${current ? ' current' : ''}" aria-pressed="${checked}" data-act="bill-${action}"
      data-id="${esc(student.id)}" ${disabled ? 'disabled title="ניתן לסמן קבלה לאחר התשלום"' : ''}
      ${action === 'request' ? 'aria-label="נשלחה בקשת תשלום" title="סימון בקשת תשלום שנשלחה"' : ''}>
      <span class="step-dot">${checked ? icon('tick') : disabled ? icon('lock') : ''}</span>${label}
    </button>`;
  const collection = row.monthly > 0
    ? step('request', 'נשלחה בקשה', requestSent, !requestSent && !paid)
      + step('paid', 'שולם', paid, requestSent && !paid)
    : `<span class="cashnote">${icon('tick')} שולם במזומן</span>`;
  // The payment step is the middle one, so a centered row puts its date right below it.
  const paidDate = row.monthly > 0 && paid
    ? `<div class="paid-date"><label><span>${num(row.bill.paidAt ? shortDate(row.bill.paidAt) : 'תאריך')} ${icon('edit')}</span>
      <input type="date" data-paid-date="${esc(row.bill.id)}" aria-label="תאריך התשלום · ${esc(student.name)}"
        min="${firstPaidDate(row.bill.month)}" max="${today()}" value="${esc(row.bill.paidAt)}"></label></div>` : '';
  return `<div class="bill-steps" role="group" aria-label="מעקב תשלום · ${esc(student.name)}">
    ${collection}${step('receipt', 'הופקה קבלה', receipt, paid && !receipt, !paid)}${paidDate}
  </div>`;
}

function renderMonth() {
  const month = S.billMonth;
  const { rows, totals } = monthSummary(S.data.students, S.data.lessons, S.data.bills, month);
  let html = header('סוף חודש', monthLabel(month), 'bill-prev', 'bill-next');
  html += `<div class="cards">
    <div class="card"><small>נשאר לגבות</small><b>${m(totals.open)}</b></div>
    <div class="card"><small>קבלות חסרות</small><b>${num(totals.missingReceipts)}</b></div>
  </div>`;
  if (!rows.length) return html + `<p class="empty muted">אין שיעורים שהתקיימו בחודש הזה</p>`;

  for (const r of rows) {
    const id = r.student.id;
    const open = S.expanded.has(id);
    const mixed = r.cash > 0 && r.monthly > 0
      ? `<small>מזומן ${m(r.cash)} · סוף חודש ${m(r.monthly)}</small>` : '';
    const cancellations = r.lessons.length - r.count;
    const items = [];
    if (r.count) items.push(lessonsCount(r.count));
    if (cancellations) items.push(`דמי ביטול (${num(cancellations)})`);
    if (!items.length) items.push('אין שיעורים לחיוב');
    html += `<div class="bill${r.receipt || (!r.total && !r.paidChanged) ? ' complete' : ''}">
      <div class="bill-line">
        <button class="bill-title" data-act="bill-expand" aria-expanded="${open}" data-id="${esc(id)}">
          <span class="who"><b><bdi>${esc(r.student.name)}</bdi> ${icon('down')}</b>
            <small>${items.join(' · ')}</small>${mixed}</span>
          <strong>${m(r.total)}</strong>
        </button>
        ${billSteps(r)}
      </div>`;
    if (r.paidChanged) {
      html += `<div class="warnline">הסכום השתנה אחרי הסימון: שולמו ${m(r.bill.paidAmount)}, עכשיו ${m(r.monthly)}
        <button class="link" data-act="bill-ack" data-id="${esc(id)}">${r.monthly ? 'הסכום החדש שולם' : 'ביטול סימון התשלום'}</button></div>`;
    }
    if (open) {
      html += `<ul class="lessons">${r.lessons
        .map((l) => `<li><span>${dayLabel(l.date)}</span><span>${l.status === 'absent' ? 'דמי ביטול' : payLabel(l.pay)}</span>${m(l.price)}${cancellationNote(l)}</li>`)
        .join('')}</ul>`;
    }
    html += `</div>`;
  }
  return html;
}

function renderIncome() {
  const month = S.incomeMonth;
  const year = Number(month.slice(0, 4));
  const summary = monthSummary(S.data.students, S.data.lessons, S.data.bills, month);
  const { totals } = summary;
  const income = monthIncome(S.data.lessons, S.data.bills, month);
  const counts = new Map(summary.rows.map((r) => [r.student.id, r.count]));
  const rows = S.data.students
    .map((student) => ({ student, count: counts.get(student.id) || 0, amount: income.byStudent.get(student.id) || 0 }))
    .filter((r) => r.count || r.amount)
    .sort((a, b) => b.amount - a.amount || a.student.name.localeCompare(b.student.name, 'he'));
  const extras = monthExtras(S.data.extraIncome, month);
  const months = yearByMonth(S.data.lessons, S.data.bills, year, S.data.extraIncome);
  const yearTotal = months.reduce((a, b) => a + b, 0);
  const max = Math.max(...months, 1);
  const cur = Number(month.slice(5, 7)) - 1;

  let html = header('הכנסות', monthLabel(month), 'income-prev', 'income-next');
  html += `<div class="cards">
    <div class="card"><small>סה״כ החודש</small><b>${m(income.total + extras.total)}</b>${extras.total ? `<small>שיעורים ${m(income.total)}</small><small>נוספות ${m(extras.total)}</small>` : ''}</div>
    <div class="card"><small>שיעורים</small><b>${num(totals.count)}</b></div>
  </div>
  <div class="cards breakdown">
    <div class="card"><small>מזומן</small><b>${m(income.cash)}</b></div>
    <div class="card"><small>סוף חודש</small><b>${m(income.monthly)}</b>${totals.open ? `<small class="warntext">${m(totals.open)} על שיעורי החודש עוד לא שולמו</small>` : ''}</div>
  </div>
  <h2 class="chart-title">הכנסות ב־${year} <span>${m(yearTotal)}</span></h2>
  <div class="bars" dir="ltr">${months
    .map((v, i) => `<button class="bar-col${i === cur ? ' cur' : ''}" data-act="income-month" data-month="${year}-${String(i + 1).padStart(2, '0')}" aria-pressed="${i === cur}" aria-label="${monthLabel(`${year}-${String(i + 1).padStart(2, '0')}`)}: ${money(v)}">
      <span class="bar-fill" style="height:${Math.round((v / max) * 100)}%"></span><span class="bar-label">${i + 1}</span></button>`)
    .join('')}</div>
  <details class="extras" ${S.extraDraft.amount || S.extraDraft.note ? 'open' : ''}>
    <summary>${icon('plus')} הכנסות נוספות <span>${m(extras.total)}</span></summary>
    ${extras.list.map((e) => `<div class="extra-row"><span><bdi>${esc(e.note || 'הכנסה נוספת')}</bdi></span>${m(e.amount)}
      <button class="icon" data-act="income-del" data-id="${esc(e.id)}" aria-label="מחיקת ${esc(e.note || 'הכנסה נוספת')}, ${money(e.amount)}">${icon('close')}</button></div>`).join('')}
    <div class="extra-add">
      <input data-extra="note" aria-label="תיאור ההכנסה (לא חובה)" placeholder="תיאור (לא חובה)" value="${esc(S.extraDraft.note)}" autocomplete="off">
      <input data-extra="amount" aria-label="סכום בשקלים" type="number" inputmode="numeric" min="0" placeholder="סכום ₪" value="${esc(S.extraDraft.amount)}">
      <button data-act="income-add">הוספה</button>
    </div>
  </details>`;

  if (rows.length) {
    html += `<table class="table"><thead><tr><th>תלמיד</th><th>שיעורים</th><th>סכום</th></tr></thead><tbody>${rows
      .map((r) => `<tr><td><bdi>${esc(r.student.name)}</bdi></td><td>${num(r.count)}</td><td>${m(r.amount)}</td></tr>`)
      .join('')}</tbody></table>`;
  } else {
    html += `<p class="muted empty">אין שיעורים או תשלומים בחודש הזה</p>`;
  }
  return html;
}

function renderStudents() {
  const t = today();
  const active = activeStudents();
  const archived = S.data.students.filter((s) => s.archivedAt).sort((a, b) => a.name.localeCompare(b.name, 'he'));
  let html = `<header class="bar"><div class="title"><h1>תלמידים</h1><p class="period">${active.length === 1 ? 'תלמיד פעיל אחד' : `${active.length} תלמידים פעילים`}</p></div>
    <button class="link" data-act="student-new">${icon('plus')} הוספת תלמיד</button></header>`;
  const row = (s) => `<button class="srow" data-act="student-open" data-id="${esc(s.id)}">
      <span class="initial" aria-hidden="true">${esc(Array.from(s.name.trim())[0])}</span><span class="who"><b><bdi>${esc(s.name)}</bdi></b><small>${esc(slotsSummary(s, t)) || 'אין שעה קבועה'}</small></span>
      <small class="meta">${payLabel(s.defaultPay)}</small>${icon('left')}</button>`;
  html += active.map(row).join('') || `<p class="muted empty">עוד אין תלמידים</p>`;
  if (archived.length) {
    html += `<button class="link archived-toggle" data-act="toggle-archived" aria-expanded="${S.showArchived}">${icon('down')} הפסיקו ללמוד (${archived.length})</button>`;
    if (S.showArchived) html += archived.map(row).join('');
  }
  return html;
}

function renderStudentEdit() {
  const d = S.draft;
  const hasLessons = d.id && S.data.lessons.some((l) => l.studentId === d.id);
  const t = today();
  const slots = d.slots
    .map((s, i) => ({ s, i }))
    .filter(({ s }) => !s.to || s.to > t)
    .sort((a, b) => a.s.weekday - b.s.weekday || a.s.time.localeCompare(b.s.time));
  let html = `<header class="bar"><button class="nav" data-act="student-back" aria-label="חזרה">${icon('right')}</button>
    <div class="title"><h1>${d.id ? `<bdi>${esc(d.name || 'תלמיד')}</bdi>` : 'תלמיד חדש'}</h1></div></header>
  <div class="form">
    <label class="field"><span>שם</span><input data-field="name" value="${esc(d.name)}" autocomplete="off"></label>
    <label class="field"><span>מחיר לשיעור (₪)</span><input data-field="price" type="number" inputmode="numeric" min="0" value="${esc(d.price)}"></label>
    <div class="field"><span>אופן תשלום רגיל</span>
      <div class="seg">
        <button data-act="draft-pay" aria-pressed="${d.defaultPay === 'cash'}" data-pay="cash" class="${d.defaultPay === 'cash' ? 'sel' : ''}">מזומן</button>
        <button data-act="draft-pay" aria-pressed="${d.defaultPay === 'month'}" data-pay="month" class="${d.defaultPay === 'month' ? 'sel' : ''}">סוף חודש</button>
      </div>
    </div>
    <div class="field"><span>שעות קבועות</span>
      ${slots.map(({ s, i }) => `<div class="slot-row"><span>${DAYS[s.weekday]} ${num(s.time)}</span>
        <button class="icon" data-act="slot-remove" data-i="${i}" aria-label="הסרת יום ${DAYS[s.weekday]} בשעה ${esc(s.time)}">${icon('close')}</button></div>`).join('') || '<p class="muted small">אין עדיין</p>'}
      <div class="slot-add">
        <select data-field="newSlot.weekday" aria-label="יום קבוע">${DAYS.map((name, i) => `<option value="${i}" ${d.newSlot.weekday === i ? 'selected' : ''}>${name}</option>`).join('')}</select>
        <input type="time" data-field="newSlot.time" aria-label="שעה קבועה" value="${esc(d.newSlot.time)}" step="300">
        <button data-act="slot-add">הוספה</button>
      </div>
    </div>
    <div class="row2">
      <label class="field"><span>שם הורה 1 (לא חובה)</span><input data-field="parent1Name" value="${esc(d.parent1Name)}" autocomplete="off"></label>
      <label class="field"><span>שם הורה 2 (לא חובה)</span><input data-field="parent2Name" value="${esc(d.parent2Name)}" autocomplete="off"></label>
    </div>
    <label class="field"><span>טלפון (לא חובה)</span><input data-field="phone" type="tel" inputmode="tel" dir="ltr" value="${esc(d.phone)}"></label>
    <label class="field"><span>הערות</span><textarea data-field="notes" rows="2">${esc(d.notes)}</textarea></label>
    <button class="primary wide" data-act="student-save">שמירה</button>`;
  if (d.id) {
    html += d.archivedAt
      ? `<button class="secondary wide" data-act="student-unarchive">החזרה לרשימת התלמידים</button>`
      : `<button class="danger wide" data-act="student-archive">הפסיק/ה ללמוד (העברה לארכיון)</button>`;
    if (!hasLessons) html += `<button class="danger wide" data-act="student-delete">מחיקה</button>`;
  }
  return html + `</div>`;
}

function renderSettings() {
  const u = S.user;
  const counts = `${studentsCount(S.data.students.length)} · ${lessonsCount(S.data.lessons.length)}`;
  let html = `<header class="bar"><button class="nav" data-act="settings-back" aria-label="חזרה">${icon('right')}</button>
    <div class="title"><h1>הגדרות וגיבוי</h1></div></header><div class="form">`;
  if (S.backend.mode === 'cloud') {
    html += `<div class="field"><span>מחובר/ת בתור</span><p>${esc(u?.displayName || '')} ${u?.email ? `<bdi>${esc(u.email)}</bdi>` : ''}</p></div>
      ${snapshotControls()}${driveControls()}`;
  } else {
    html += `<p class="muted small">האפליקציה עדיין לא מחוברת לענן. הנתונים נשמרים רק בדפדפן הזה.</p>`;
  }
  if (S.backup.busy) return html + '</div>';
  html += `<p class="muted small">${counts}</p>
    <button class="secondary wide" data-act="export">הורדת קובץ גיבוי</button>
    <label class="secondary wide filebtn">שחזור מקובץ גיבוי<input type="file" accept="application/json,.json" data-act-change="import" ${S.backup.saving ? 'disabled' : ''}></label>`;
  if (S.backend.mode === 'cloud') html += `<button class="danger wide" data-act="signout">יציאה מהחשבון</button>`;
  return html + `</div>`;
}

function renderSignIn() {
  return `<header class="mast"><div class="mast-inner">${brand()}</div></header>
    <main class="cover">
      <h1>הכניסה ליומן</h1>
      <p>הכניסה זמינה רק לחשבונות Google שאושרו מראש.</p>
      <button class="primary wide" data-act="signin">כניסה עם Google ${icon('left')}</button>
      <small>${icon('cloud')} השינויים ביומן מגובים אוטומטית בענן.</small>
      ${S.signInError ? `<p role="alert" class="bad small">${esc(S.signInError)}</p>` : ''}
    </main>`;
}

function renderSheet() {
  const sh = S.sheet;
  if (!sh) return '';
  let body = '';
  if (sh.type === 'entry') {
    const e = sh.entry;
    const l = e.lesson;
    const title = `<bdi>${esc(e.student.name)}</bdi> · ${dayLabel(e.kind === 'movedAway' ? l.date : e.date)} ${num(e.kind === 'movedAway' ? l.time : e.time)}`;
    const target = e.kind === 'movedAway' ? { ...e, kind: 'lesson', date: l.date, time: l.time } : e;
    const btns = ['<button class="secondary" data-act="sheet-move">שינוי מועד השיעור</button>'];
    const held = l?.status === 'held';
    const hasQuickActions = e.kind !== 'movedAway' && (!l || l.status === 'scheduled');
    for (const pay of ['cash', 'month']) {
      if (held && l.pay === pay) continue;
      if (hasQuickActions && pay === defaultPay(e.student)) continue;
      btns.push(`<button class="paybtn ${pay}" data-act="sheet-mark" data-pay="${pay}">${held ? `שינוי ל${payLabel(pay)}` : `הגיע · ${payLabel(pay)}`}</button>`);
    }
    if (!hasQuickActions) {
      btns.push(`<button class="secondary" data-act="sheet-absent">${l.status === 'absent' ? 'עריכת פרטי הביטול' : 'ביטול שיעור'}</button>`);
    }
    if (l && isMoved(l)) btns.push(`<button class="secondary" data-act="sheet-move-back">החזרת השיעור ליום ${dayLabel(l.slotDate)} בשעה ${num(l.slotTime)}</button>`);
    if (l && (l.status === 'held' || l.status === 'absent')) btns.push(`<button class="secondary" data-act="sheet-clear">ביטול הסימון</button>`);
    const noSlotLeft = l?.status === 'scheduled' && !isMoved(l) && !backToSlot(l, e.student);
    if (l && (!l.slotDate || noSlotLeft)) btns.push(`<button class="danger" data-act="sheet-delete">מחיקת השיעור</button>`);
    sh.target = target;
    body = `<h3>${title}</h3>${cancellationNote(l)}<div class="sheet-actions">${btns.join('')}</div>`;
  } else if (sh.type === 'move') {
    const e = sh.target;
    const start = weekStart(e.date);
    const week = (from) => {
      const chips = [];
      for (let i = 0; i < 7; i++) {
        const d = addDays(from, i);
        const cls = [sh.date === d ? 'sel' : '', d === e.date ? 'orig' : ''].join(' ').trim();
        chips.push(`<button class="${cls}" data-act="move-date" data-date="${d}" aria-pressed="${sh.date === d}"><b>${DAYS_SHORT[i]}</b>${num(shortDate(d))}</button>`);
      }
      return `<div class="days">${chips.join('')}</div>`;
    };
    body = `<h3><bdi>${esc(e.student.name)}</bdi>: לאיזה מועד?</h3>
      <p class="sub">במקום ${dayLabel(e.date)} · ${num(e.time)}</p>
      <div class="wk">${start === weekStart(today()) ? 'השבוע' : `שבוע ${num(shortDate(start))}`}</div>${week(start)}
      <div class="wk">${start === weekStart(today()) ? 'שבוע הבא' : `שבוע ${num(shortDate(addDays(start, 7)))}`}</div>${week(addDays(start, 7))}
      <div class="row2">
        <label class="field"><span>תאריך</span><input type="date" data-sheet="date" value="${sh.date}"></label>
        <label class="field"><span>שעה</span><input type="time" data-sheet="time" value="${sh.time}" step="300"></label>
      </div>
      <button class="primary wide" data-act="move-save">שמירה</button>`;
  } else if (sh.type === 'absent') {
    const { student, lesson, date, time } = sh.target;
    const selected = NOTICE_PICKS.findIndex(p => p.amount === sh.notice?.amount && p.unit === sh.notice?.unit);
    const quick = NOTICE_PICKS.map((pick, i) =>
      `<button data-act="absent-notice" data-index="${i}" aria-pressed="${selected === i}">${noticeLabel(pick)}</button>`).join('');
    const legacy = sh.notice && selected < 0
      ? `<button class="link" data-act="absent-notice" aria-label="הסרת זמן ההודעה הקודם">${esc(noticeLabel(sh.notice))} ${icon('close')}</button>` : '';
    body = `<h3>${lesson?.status === 'absent' ? 'עריכת ביטול' : 'ביטול שיעור'}</h3>
      <p class="sub"><bdi>${esc(student.name)}</bdi> · ${dayLabel(date)} · ${num(time)}</p>
      ${lesson?.status === 'absent' ? `<p class="muted small">הביטול נשמר ${isBillable(lesson) ? 'עם חיוב' : 'ללא חיוב'}</p>` : ''}
      <fieldset class="notice-time">
        <legend>כמה זמן מראש נמסרה הודעה?</legend>
        <div class="quick">${quick}</div>${legacy}
      </fieldset>
      <label class="field"><span>הערה לביטול (לא חובה)</span>
        <textarea rows="3" data-sheet="note" placeholder="סיבת הביטול או פרטים נוספים">${esc(sh.note)}</textarea>
      </label>
      <div class="charge-choice">
        <button class="primary" data-act="absent-charge">ביטול עם חיוב<small>בסוף החודש</small></button>
        <button class="secondary" data-act="absent-free">ביטול ללא חיוב</button>
      </div>`;
  } else if (sh.type === 'extra') {
    const students = activeStudents();
    body = `<h3>שיעור נוסף</h3>
      <label class="field"><span>תלמיד</span><select data-sheet="studentId">${students
        .map((s) => `<option value="${esc(s.id)}" ${sh.studentId === s.id ? 'selected' : ''}>${esc(s.name)}</option>`)
        .join('')}</select></label>
      <div class="row2">
        <label class="field"><span>תאריך</span><input type="date" data-sheet="date" value="${sh.date}"></label>
        <label class="field"><span>שעה</span><input type="time" data-sheet="time" value="${sh.time}" step="300"></label>
      </div>
      <button class="primary wide" data-act="extra-save" ${students.length ? '' : 'disabled'}>הוספה</button>`;
  }
  return `<div class="scrim" data-act="sheet-close"></div>
    <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-heading"><button class="sheet-x" data-act="sheet-close" aria-label="סגירה">${icon('close')}</button>${body.replace('<h3>', '<h3 id="sheet-heading">')}</div>`;
}

const TABS = [
  ['week', 'השבוע'],
  ['month', 'סוף חודש'],
  ['income', 'הכנסות'],
  ['students', 'תלמידים'],
];

function navigation() {
  const tab = S.view === 'student' ? 'students' : S.view === 'settings' ? S.settingsFrom : S.view;
  const add = {
    week: ['extra-open', 'שיעור נוסף'],
    month: ['extra-open', 'שיעור נוסף'],
    income: ['income-open', 'הכנסה נוספת'],
    students: ['student-new', 'הוספת תלמיד'],
  }[S.view];
  const middle = add?.[0] === 'extra-open' && !S.data.students.some(s => !s.archivedAt) ? ['student-new', 'הוספת תלמיד'] : add;
  const plus = middle ? `<button class="quick-add" data-act="${middle[0]}" aria-label="${middle[1]}" title="${middle[1]}">${icon('plus')}</button>` : '';
  return TABS.map(([id, label], i) => `${i === 2 ? plus : ''}<button data-act="tab" data-tab="${id}" ${tab === id ? 'class="on" aria-current="page"' : ''}>${icon(id)}${label}</button>`).join('');
}

// Keep unchanged regions mounted. Sync notifications should not interrupt
// typing, replay an entrance or reset a scrollable sheet.
const markup = new WeakMap();
function update(el, html) {
  if (markup.get(el) === html) return false;
  el.innerHTML = html;
  markup.set(el, html);
  return true;
}

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
function enter(el, delay = 0, distance = 12, duration = 560) {
  if (!el || reducedMotion.matches) return;
  el.animate([{ transform: `translateY(${distance}px)`, opacity: 0.4 }, { transform: 'none', opacity: 1 }],
    { duration, delay, easing: 'cubic-bezier(.16,.84,.23,1)', fill: 'backwards' });
}

function renderToast() {
  const region = root.querySelector('#notice');
  if (!region) return;
  const text = S.toast ? `<div class="toast"><span>${esc(S.toast.text)}</span>${S.toast.undo ? `<button data-act="undo">${icon('undo')} ביטול</button>` : ''}</div>` : '';
  if (update(region, text)) enter(region.firstElementChild, 0, 16, 240);
}

function renderMain(main) {
  const screens = { week: renderWeek, month: renderMonth, income: renderIncome, students: renderStudents, student: renderStudentEdit, settings: renderSettings };
  const page = S.view === 'week' ? `week:${S.day}:${S.fullWeek}` : S.view;
  const changed = main.dataset.page !== page;
  const html = screens[S.view]();
  if (!changed && markup.get(main) === html) return;

  const y = changed ? 0 : window.scrollY;
  const oldRows = new Map();
  if (!changed && !reducedMotion.matches) {
    for (const row of main.querySelectorAll('.session')) {
      oldRows.set(row.dataset.row, { height: row.querySelector('.entry').offsetHeight, type: row.className });
    }
  }
  const checkedSteps = new Set([...main.querySelectorAll('.bill-step[aria-pressed=true]')].map(btn =>
    btn.dataset.act + btn.dataset.id));
  const extrasOpen = main.querySelector('.extras')?.open;
  main.dataset.page = page;
  main.className = S.view;
  update(main, html);
  if (!changed && extrasOpen) main.querySelector('.extras').open = true;
  window.scrollTo(0, y);

  if (reducedMotion.matches) return;
  if (changed) {
    const rows = main.querySelectorAll('.session, .srow, .bill, .form, .first-lesson, .cards');
    [...rows].slice(0, 10).forEach((row, i) => enter(row, Math.min(i, 5) * 62, 12, 680));
    main.querySelectorAll('.bar-fill').forEach((bar, i) =>
      bar.animate([{ transform: 'scaleY(.04)' }, { transform: 'scaleY(1)' }],
        { duration: 620, delay: i * 32, easing: 'ease-out', fill: 'backwards' }));
    return;
  }
  // Let the rail and the rows below follow one change in height. On undo
  // the returning controls are revealed only as space becomes available.
  for (const row of main.querySelectorAll('.session')) {
    const previous = oldRows.get(row.dataset.row);
    const entry = row.querySelector('.entry');
    if (!previous) {
      enter(entry, 0, 6, 240);
      continue;
    }
    if (previous.type === row.className) continue;
    const height = entry.offsetHeight;
    if (height !== previous.height) {
      entry.animate([previous.height, height].map(h => ({ height: h + 'px', overflow: 'clip' })),
        { duration: 270, easing: 'cubic-bezier(.2,.8,.25,1)' });
    }
    row.querySelector('.rail path')?.animate([{ strokeDasharray: '30', strokeDashoffset: 30 },
      { strokeDasharray: '30', strokeDashoffset: 0 }], { duration: 300, easing: 'ease-out' });
  }
  for (const btn of main.querySelectorAll('.bill-step[aria-pressed=true]')) {
    if (!checkedSteps.has(btn.dataset.act + btn.dataset.id)) {
      btn.querySelector('.step-dot').animate([{ transform: 'scale(.7)' }, { transform: 'none' }],
        { duration: 200, easing: 'ease-out' });
      if (btn.dataset.act === 'bill-paid') enter(btn.parentElement.querySelector('.paid-date'), 0, -5, 260);
    }
  }
}

function render() {
  stale = false;
  if (S.user && S.status.state === 'denied') {
    root.innerHTML = `<header class="mast"><div class="mast-inner">${brand()}</div></header>
      <main class="cover">
        <h1>אין גישה ליומן</h1>
        <p role="alert">לחשבון <bdi>${esc(S.user.email)}</bdi> אין הרשאה. אפשר לצאת ולהיכנס עם חשבון Google שאושר מראש.</p>
        <button class="primary wide" data-act="signout">יציאה מהחשבון</button>
      </main>`;
    return;
  }
  if (S.user && !S.loaded && S.status.state === 'error') {
    root.innerHTML = `<div class="signin"><h1>יומן שיעורים</h1><p role="alert">טעינת היומן נכשלה: ${esc(S.status.message)}</p>
      <button class="primary wide" onclick="location.reload()">נסיון נוסף</button>
      <button class="secondary wide" data-act="signout">יציאה מהחשבון</button></div>`;
    return;
  }
  if (S.user === undefined || (S.user && !S.loaded)) {
    root.innerHTML = `<div class="loading" role="status"><img src="icons/icon.svg" width="44" height="44" alt="">טוען את היומן…</div>`;
    return;
  }
  if (S.user === null) {
    root.innerHTML = renderSignIn();
    return;
  }
  if (!root.querySelector('#screen')) {
    root.innerHTML = `<header class="mast"><div class="mast-inner">${brand()}
      <nav class="tabs" aria-label="ניווט ראשי"></nav>
      <div class="sync"></div>
      <button class="settings-btn" data-act="settings" aria-label="הגדרות וגיבוי">${icon('settings')}</button>
    </div></header><main id="screen"></main><div id="overlay"></div><div id="notice" role="status"></div>`;
  }
  const main = root.querySelector('main');
  const overlay = root.querySelector('#overlay');
  const mast = root.querySelector('.mast');
  const focused = document.activeElement;
  const wasOpen = !!overlay.firstChild;
  update(root.querySelector('.tabs'), navigation());
  update(root.querySelector('.sync'), statusLine());
  root.querySelector('.settings-btn').hidden = ['settings', 'student'].includes(S.view);
  renderMain(main);
  mast.inert = !!S.sheet || !!S.backup.busy;
  main.inert = !!S.sheet;
  const sheetType = S.sheet?.type ?? '';
  const sheetChanged = overlay.dataset.type !== sheetType;
  overlay.dataset.type = sheetType;
  const scroll = overlay.querySelector('.sheet')?.scrollTop ?? 0;
  if (update(overlay, renderSheet()) && S.sheet) {
    const sheet = overlay.querySelector('.sheet');
    if (sheetChanged) {
      enter(sheet, 0, 32, 320);
      sheet.querySelector('.sheet-x').focus({ preventScroll: true });
    } else sheet.scrollTop = scroll;
  }
  renderToast();
  if (wasOpen && !S.sheet) {
    focusAgain(sheetOpener);
    sheetOpener = null;
  } else if (!wasOpen && S.sheet) {
    sheetOpener = focused;
  } else if ((!focused.isConnected || focused.hidden) && focused.matches('button[data-act], h1')) {
    focusAgain(focused.dataset.act === 'undo' ? toastOrigin : focused);
  }
}

/** Focus the same control after a redraw, or another one on the same lesson, or the screen's heading. */
function focusAgain(el) {
  const buttons = [...root.querySelectorAll('button[data-act]:not([hidden], :disabled)')].filter(btn => btn.getClientRects().length);
  const { key } = el?.dataset ?? {};
  let target = el?.dataset?.act && (buttons.find(btn => Object.keys(el.dataset).every(k => btn.dataset[k] === el.dataset[k])) ||
    (key && buttons.find(btn => btn.dataset.key === key)));
  if (!target) {
    target = root.querySelector('main h1');
    target?.setAttribute('tabindex', '-1');
  }
  target?.focus({ preventScroll: true });
}

let sheetOpener;

// Data can change under an open form (sync); don't redraw it while she is typing.
let stale = false; // a redraw was skipped
function renderIfIdle() {
  const sync = root.querySelector('.sync');
  if (sync) update(sync, statusLine());
  const focused = document.activeElement;
  const typing =
    S.view === 'student' ||
    (S.sheet && S.sheet.type !== 'entry') ||
    (root.contains(focused) && focused.matches('input, textarea, select'));
  if (typing) stale = true;
  else render();
}

// Catch up after she leaves the field, but only once the tap that moved the focus has done its work.
let pressing = false;
const catchUp = () => setTimeout(() => { if (stale && !pressing) renderIfIdle(); }, 50);
addEventListener('pointerdown', () => (pressing = true), true);
for (const type of ['pointerup', 'pointercancel']) {
  addEventListener(type, () => {
    pressing = false;
    catchUp();
  }, true);
}
root.addEventListener('focusout', (ev) => {
  const el = ev.target;
  if (el.dataset.paidDate && el.value !== el.defaultValue) {
    if (el.value) showToast('צריך לבחור תאריך תקין, לא יאוחר מהיום');
    el.value = el.defaultValue; // not saved
  }
  catchUp();
});

// ---------- events ----------

const actions = {
  tab: (el) => {
    if (!leaveStudent()) return;
    S.view = el.dataset.tab;
    S.sheet = null;
    S.draft = null;
    window.scrollTo(0, 0);
  },
  day: (el) => {
    S.day = el.dataset.date;
    S.fullWeek = false;
  },
  'all-days': () => (S.fullWeek = !S.fullWeek),
  'week-prev': () => (S.day = addDays(weekStart(S.day), -7)),
  'week-next': () => (S.day = addDays(weekStart(S.day), 7)),
  'week-today': () => {
    S.day = today();
    S.fullWeek = false;
  },
  'bill-prev': () => (S.billMonth = addMonths(S.billMonth, -1)),
  'bill-next': () => (S.billMonth = addMonths(S.billMonth, 1)),
  'income-prev': () => (S.incomeMonth = addMonths(S.incomeMonth, -1)),
  'income-next': () => (S.incomeMonth = addMonths(S.incomeMonth, 1)),
  'income-month': (el) => (S.incomeMonth = el.dataset.month),
  'income-add': addExtraIncome,
  'income-del': (el) => deleteExtraIncome(el.dataset.id),

  arrived: (el) => {
    const e = S.entries.get(el.dataset.key);
    markHeld(e, defaultPay(e.student));
  },
  'cancel-lesson': (el) => openCancellation(S.entries.get(el.dataset.key)),
  'entry-menu': (el) => (S.sheet = { type: 'entry', entry: S.entries.get(el.dataset.key) }),
  'sheet-close': () => (S.sheet = null),
  'sheet-mark': (el) => {
    const t = S.sheet.target;
    S.sheet = null;
    markHeld(t, el.dataset.pay);
  },
  'sheet-absent': () => openCancellation(S.sheet.target),
  'absent-notice': (el) => {
    S.sheet.notice = el.getAttribute('aria-pressed') === 'false' ? NOTICE_PICKS[el.dataset.index] : null;
  },
  'absent-charge': () => markAbsent(true),
  'absent-free': () => markAbsent(false),
  'sheet-clear': () => {
    const t = S.sheet.target;
    S.sheet = null;
    clearMark(t);
  },
  'sheet-delete': () => {
    const t = S.sheet.target;
    S.sheet = null;
    deleteLesson(t);
  },
  'sheet-move': () => {
    const t = S.sheet.target;
    S.sheet = { type: 'move', target: t, date: t.date, time: t.time };
  },
  'sheet-move-back': () => {
    const t = S.sheet.target;
    S.sheet = null;
    moveLesson(t, t.lesson.slotDate, t.lesson.slotTime);
  },
  'move-date': (el) => (S.sheet.date = el.dataset.date),
  'move-save': () => {
    const { target, date, time } = S.sheet;
    if (!date || !time) return showToast('צריך לבחור תאריך ושעה');
    S.sheet = null;
    moveLesson(target, date, time);
  },
  'extra-open': () => {
    const first = activeStudents()[0];
    if (!first) return openStudent(null);
    S.sheet = { type: 'extra', studentId: first.id, date: S.day, time: '16:00' };
  },
  'extra-save': () => {
    const { studentId, date, time } = S.sheet;
    if (!studentId || !date || !time) return showToast('צריך לבחור תאריך ושעה');
    S.sheet = null;
    S.view = 'week';
    addExtra(studentId, date, time);
  },

  'bill-expand': (el) => {
    const id = el.dataset.id;
    if (S.expanded.has(id)) S.expanded.delete(id);
    else S.expanded.add(id);
  },
  'bill-request': (el) => toggleBill(el.dataset.id, 'requestSent'),
  'bill-paid': (el) => toggleBill(el.dataset.id, 'paid'),
  'bill-receipt': (el) => toggleBill(el.dataset.id, 'receipt'),
  'bill-ack': (el) => confirmPaidAmount(el.dataset.id),

  'student-new': () => openStudent(null),
  'student-open': (el) => openStudent(el.dataset.id),
  'student-back': () => {
    if (!leaveStudent()) return;
    S.draft = null;
    S.view = 'students';
  },
  'student-save': saveStudent,
  'student-archive': () => archiveStudent(true),
  'student-unarchive': () => archiveStudent(false),
  'student-delete': deleteStudent,
  'draft-pay': (el) => (S.draft.defaultPay = el.dataset.pay),
  'slot-add': () => {
    const problem = addDraftSlot();
    if (problem) showToast(problem);
  },
  'slot-remove': (el) => {
    const slot = S.draft.slots[Number(el.dataset.i)];
    if (!slot.from) S.draft.slots.splice(Number(el.dataset.i), 1);
    else Object.assign(slot, { to: today(), removed: true }); // `removed` stays in the form
  },
  'toggle-archived': () => (S.showArchived = !S.showArchived),

  'income-open': () => {
    root.querySelector('.extras').open = true;
    root.querySelector('[data-extra="amount"]').focus();
  },
  settings: () => {
    S.settingsFrom = S.view;
    S.view = 'settings';
  },
  'settings-back': () => (S.view = S.settingsFrom),
  export: exportBackup,
  history: openHistory,
  rollback,
  'retry-backup': () => { S.backup.attempt = null; return dailyBackup(); },
  'drive-connect': () => S.drive?.connect(),
  'drive-cancel': () => S.drive?.cancel(),
  'drive-retry': () => S.drive?.retry(),
  'drive-disconnect': () => {
    if (confirm('להפסיק את הגיבוי ב־Google Drive בכל המכשירים? הקבצים שכבר נשמרו יישארו ב־Drive.'))
      return S.drive?.disconnect();
  },
  signin: async () => {
    S.signInError = null;
    try {
      await S.backend.signIn();
    } catch (err) {
      if (err?.code !== 'auth/popup-closed-by-user' && err?.code !== 'auth/cancelled-popup-request') {
        S.signInError = `הכניסה נכשלה (${err?.code || err?.message || err})`;
      }
    }
  },
  signout: async () => {
    if (S.status.state !== 'denied' && !confirm(S.status.state === 'synced'
      ? 'לצאת מהחשבון? הנתונים נשארים שמורים בענן.'
      : 'לצאת מהחשבון? ייתכן שיש שינויים שעוד לא הגיעו לענן. כדאי להתחבר לאינטרנט ולחכות לסימון ״מסונכרן״ לפני היציאה.')) return;
    await S.backend.signOut();
    S.view = 'week';
  },
  undo: () => {
    const u = S.toast?.undo;
    clearTimeout(toastTimer);
    S.toast = null;
    u?.();
  },
};

document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && S.sheet) {
    S.sheet = null;
    render();
  }
  if (ev.key === 'Enter' && ev.target.dataset?.extra && !ev.isComposing && !ev.repeat) {
    ev.preventDefault();
    const draft = S.extraDraft;
    addExtraIncome();
    render();
    // After adding, leaving the field lets the new row appear.
    root.querySelector(S.extraDraft !== draft ? '[data-act="income-add"]' : '[data-extra="amount"]').focus({ preventScroll: true });
  }
});

root.addEventListener('click', async (ev) => {
  const el = ev.target.closest('[data-act]');
  if (!el || el.disabled || S.backup.busy) return;
  const fn = actions[el.dataset.act];
  if (!fn) return;
  ev.preventDefault();
  const done = fn(el);
  const view = S.view;
  await done;
  // She may have moved on to another screen and be typing there.
  if (S.view === view) render();
  else renderIfIdle();
});

root.addEventListener('input', (ev) => {
  const el = ev.target;
  if (el.dataset.field && S.draft) {
    const path = el.dataset.field.split('.');
    const value = path[1] === 'weekday' ? Number(el.value) : el.value;
    if (path.length === 2) Object.assign(S.draft[path[0]], { [path[1]]: value, touched: true });
    else S.draft[path[0]] = value;
  }
  if (el.dataset.extra) S.extraDraft[el.dataset.extra] = el.value;
  if (el.dataset.sheet && S.sheet) {
    S.sheet[el.dataset.sheet] = el.value;
    if (el.dataset.sheet === 'date' && S.sheet.type === 'move') {
      // Keep the day chips in step without replacing the field she is typing in.
      for (const chip of root.querySelectorAll('.days button')) {
        const on = chip.dataset.date === el.value;
        chip.classList.toggle('sel', on);
        chip.setAttribute('aria-pressed', on);
      }
      markup.delete(root.querySelector('#overlay'));
    }
  }
});

root.addEventListener('change', (ev) => {
  const el = ev.target;
  if (el.dataset.paidDate) changePaidDate(el);
  if (el.hasAttribute('data-snapshot')) S.backup.selected = el.value;
  if (el.dataset.actChange === 'import' && el.files[0]) importBackup(el.files[0]);
  if (el.tagName === 'SELECT') el.dispatchEvent(new Event('input', { bubbles: true }));
});

// ---------- start ----------

async function start() {
  try {
    S.backend = firebaseConfig?.apiKey ? await cloudBackend(firebaseConfig) : localBackend();
  } catch (err) {
    console.error(err);
    root.innerHTML = `<div class="signin"><h1>יומן שיעורים</h1><p>לא הצלחתי לטעון את האפליקציה. כדאי לבדוק את החיבור לאינטרנט ולנסות שוב.</p>
      <button class="primary wide" onclick="location.reload()">נסיון נוסף</button></div>`;
    return;
  }
  const clearNotebook = () => {
    S.drive?.stop();
    S.drive = null;
    S.loaded = false;
    S.refreshDue = false;
    S.backup = {};
    S.data = Object.fromEntries(COLLECTIONS.map(c => [c, []]));
    S.entries.clear();
    S.expanded.clear();
    S.extraDraft = { note: '', amount: '' };
    S.toast = S.sheet = S.draft = null;
    S.view = 'week';
  };
  S.backend.onStatus((s) => {
    S.status = s;
    if (s.state === 'denied') {
      clearNotebook();
      render();
      return;
    }
    if (s.state === 'synced') {
      dailyBackup();
      if (driveConfig.clientId && driveConfig.endpoint) {
        S.drive ??= driveBackup({
          store: S.backend.drive(), user: S.user, endpoint: driveConfig.endpoint,
          today, ready: driveReady, changed: renderIfIdle,
        });
        S.drive.wake();
      }
    }
    if (S.loaded) renderIfIdle();
    else if (S.user && s.state === 'error') render();
  });
  const onData = (data) => {
    S.data = data;
    const first = !S.loaded;
    S.loaded = true;
    if (first) render();
    else renderIfIdle();
  };
  let unsub = null;
  S.backend.onUser((user) => {
    unsub?.();
    unsub = null;
    S.user = user || null;
    clearNotebook();
    if (user) unsub = S.backend.subscribe(user.uid, onData);
    render();
  });

  // Follow the calendar when the app stays open or comes back on a new day. Dates she picked herself stay.
  let lastDay = today();
  const followCalendar = () => {
    if (document.visibilityState !== 'visible') return;
    const day = today();
    if (day !== lastDay) {
      // A focused field holds back the redraw, so income typed now belongs to the month still on screen.
      const typing = S.view === 'income' && document.activeElement?.matches('input, textarea, select');
      if (S.day === lastDay) S.day = day;
      if (S.billMonth === defaultBillMonth(lastDay)) S.billMonth = defaultBillMonth(day);
      if (S.incomeMonth === monthOf(lastDay) && !typing && !S.extraDraft.amount && !S.extraDraft.note) S.incomeMonth = monthOf(day);
      lastDay = day;
      S.refreshDue = !!S.user && S.status.state !== 'denied';
      renderIfIdle();
    }
    // Once a day, wait for the server again, so the new day's snapshot never stores yesterday's data.
    // A backup still being written, or stuck without a connection, finishes first.
    if (!S.refreshDue) return S.drive?.wake();
    if (S.backup.busy || S.backup.saving) return;
    S.refreshDue = false;
    unsub = S.backend.subscribe(S.user.uid, onData, true);
  };
  document.addEventListener('visibilitychange', followCalendar);
  addEventListener('online', followCalendar);
  setInterval(followCalendar, 60000);
}

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js');
}
start();
