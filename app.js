import { firebaseConfig } from './firebase-config.js';
import { localBackend, cloudBackend, COLLECTIONS } from './store.js';
import {
  DAYS, DAYS_SHORT, toISO, addDays, weekday, weekStart, monthOf, addMonths, shortDate, monthLabel,
  defaultBillMonth, money, monthExtras, noticeLabel, isLateCancellation, isBillable, moveLabel,
  weekEntries, weekTotals, monthSummary, yearByMonth, billId, slotsSummary, isMoved,
} from './logic.js';

const root = document.getElementById('app');
const today = () => toISO(new Date());
const newId = () => crypto.randomUUID();

const S = {
  backend: null,
  user: undefined, // undefined = still checking, null = signed out
  status: { state: 'pending' },
  data: { students: [], lessons: [], bills: [], extraIncome: [] },
  extraDraft: { note: '', amount: '' },
  loaded: false,
  view: 'week',
  week: weekStart(today()),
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
const payLabel = (pay) => (pay === 'cash' ? 'מזומן' : 'סוף חודש');
// One-tap answers for "how long before did they cancel?"; amount 0 = no notice.
const NOTICE_PICKS = [['שעה', 1, 'hours'], ['3 שעות', 3, 'hours'], ['יום', 1, 'days'], ['יומיים', 2, 'days'], ['שבוע', 7, 'days'], ['בלי הודעה', 0, 'hours']];

// ---------- writes with one-step undo ----------

function apply(changes) {
  for (const { col, id, after } of changes) {
    if (after) S.backend.put(col, after);
    else S.backend.del(col, id);
  }
}

function commit(changes, message) {
  apply(changes);
  if (!message) return;
  const undo = changes.map(({ col, id, before }) => ({ col, id, after: before }));
  showToast(message, () => apply(undo));
}

function lessonChange(before, after) {
  return { col: 'lessons', id: (after || before).id, before: before || null, after: after || null };
}

let toastTimer;
function showToast(text, undo) {
  clearTimeout(toastTimer);
  S.toast = { text, undo };
  render();
  toastTimer = setTimeout(() => {
    S.toast = null;
    render();
  }, 5000);
}

// ---------- lesson actions ----------

function entryLesson(e) {
  if (e.lesson) return { ...e.lesson };
  return {
    id: newId(), studentId: e.student.id, slotDate: e.slotDate, slotTime: e.slotTime,
    date: e.date, time: e.time, status: 'scheduled', pay: null, price: e.student.price,
  };
}

function markHeld(e, pay) {
  const l = entryLesson(e);
  if (l.status !== 'held') l.price = Number(e.student.price) || 0;
  l.status = 'held';
  l.pay = pay;
  l.notice = null;
  commit([lessonChange(e.lesson, l)], `${e.student.name}: הגיע/ה · ${payLabel(pay)} ${money(l.price)}`);
}

const defaultPay = (student) => (student.defaultPay === 'cash' ? 'cash' : 'month');

// notice: { amount, unit: 'hours' | 'days' } (amount 0 = no notice), or null when not recorded
function markAbsent(e, notice = null) {
  const l = entryLesson(e);
  l.status = 'absent';
  l.pay = isLateCancellation(notice) ? 'month' : null;
  l.notice = notice;
  const charge = l.pay ? `${money(l.price)} לחיוב בסוף החודש` : 'ללא חיוב';
  const details = ['בוטל', noticeLabel(notice)].filter(Boolean).join(' ');
  commit([lessonChange(e.lesson, l)], `${e.student.name}: ${details} · ${charge}`);
}

function openCancellation(target) {
  const notice = target.lesson?.notice;
  S.sheet = { type: 'absent', target, amount: notice ? String(notice.amount) : '', unit: notice?.unit || 'hours' };
}

function clearMark(e) {
  if (!e.lesson) return;
  const l = { ...e.lesson, status: 'scheduled', pay: null, notice: null };
  const back = l.slotDate && !isMoved(l);
  commit([lessonChange(e.lesson, back ? null : l)], 'הסימון בוטל');
}

function moveLesson(e, date, time) {
  if (date === e.date && time === e.time) return;
  const l = entryLesson(e);
  l.date = date;
  l.time = time;
  if (l.status === 'absent') {
    l.status = 'scheduled';
    l.notice = null;
    l.pay = null;
  }
  const backToSlot = l.slotDate && !isMoved(l) && l.status === 'scheduled';
  const verb = l.slotDate && !isMoved(l) ? 'הוחזר' : moveLabel(e.date, e.time, date, time);
  commit([lessonChange(e.lesson, backToSlot ? null : l)], `${e.student.name}: השיעור ${verb} ליום ${dayLabel(date)} בשעה ${time}`);
}

function deleteLesson(e) {
  commit([lessonChange(e.lesson, null)], 'השיעור נמחק');
}

function addExtra(studentId, date, time) {
  const s = studentById(studentId);
  const l = { id: newId(), studentId, slotDate: null, slotTime: null, date, time, status: 'scheduled', pay: null, price: s.price };
  commit([lessonChange(null, l)], `נוסף שיעור ל${s.name}`);
  S.week = weekStart(date);
}

// ---------- month-end actions ----------

function toggleBill(studentId, field) {
  const month = S.billMonth;
  const row = monthSummary(S.data.students, S.data.lessons, S.data.bills, month).rows.find((r) => r.student.id === studentId);
  if (!row) return;
  const id = billId(month, studentId);
  const before = S.data.bills.find((b) => b.id === id) || null;
  const bill = { id, studentId, month, paid: false, receipt: false, ...before };
  if (field === 'paid') {
    if (row.paid && row.monthly > 0) {
      // Not paid means no receipt either.
      Object.assign(bill, { paid: false, paidAt: null, paidAmount: null, receipt: false, receiptAt: null });
    } else {
      Object.assign(bill, { paid: true, paidAt: today(), paidAmount: row.monthly });
    }
  } else {
    if (!row.paid) return;
    const on = !row.receipt;
    Object.assign(bill, { receipt: on, receiptAt: on ? today() : null });
    if (row.monthly === 0) bill.paid = false; // cash-only months don't need a paid flag
  }
  commit([{ col: 'bills', id, before, after: bill }]);
}

function confirmPaidAmount(studentId) {
  const month = S.billMonth;
  const row = monthSummary(S.data.students, S.data.lessons, S.data.bills, month).rows.find((r) => r.student.id === studentId);
  if (!row?.bill) return;
  commit([{ col: 'bills', id: row.bill.id, before: row.bill, after: { ...row.bill, paidAmount: row.monthly } }]);
}

// ---------- extra income ----------

function addExtraIncome() {
  const amount = Number(S.extraDraft.amount);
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
  S.draft.newSlot = { weekday: weekday(today()), time: '16:00' };
  S.view = 'student';
  render();
  if (!s) root.querySelector('[data-field="name"]')?.focus();
}

function addDraftSlot() {
  const { weekday: wd, time } = S.draft.newSlot;
  S.draft.newSlot.touched = false;
  if (!time) return;
  if (S.draft.slots.some((s) => s.weekday === wd && s.time === time && (!s.to || s.to > today()))) return;
  S.draft.slots.push({ id: newId(), weekday: wd, time, from: null });
}

function saveStudent() {
  const d = S.draft;
  const name = d.name.trim();
  if (!name) return showToast('צריך למלא שם');
  const price = Number(d.price);
  if (!(price >= 0) || d.price === '') return showToast('צריך למלא מחיר לשיעור');
  if (d.newSlot.touched) addDraftSlot();
  const isNew = !d.id;
  const before = isNew ? null : studentById(d.id);
  const start = isNew ? weekStart(today()) : today();
  const doc = {
    id: d.id || newId(),
    name,
    phone: (d.phone || '').trim(),
    price,
    defaultPay: d.defaultPay,
    notes: (d.notes || '').trim(),
    archivedAt: d.archivedAt || null,
    slots: d.slots.map(({ id, weekday: wd, time, from, to }) => ({ id, weekday: wd, time, from: from || start, to: to || null })).filter((s) => !(s.to && s.to <= s.from)),
  };
  commit([{ col: 'students', id: doc.id, before, after: doc }]);
  S.draft = null;
  S.view = 'students';
  render();
}

function archiveStudent(on) {
  const s = studentById(S.draft.id);
  if (!s) return;
  const after = { ...s, archivedAt: on ? today() : null };
  commit([{ col: 'students', id: s.id, before: s, after }], on ? `${s.name} הועבר/ה לארכיון` : `${s.name} חזר/ה לרשימה`);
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

function exportBackup() {
  const payload = { app: 'lesson-book', version: 1, exportedAt: new Date().toISOString(), ...S.data };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `גיבוי-שיעורים-${today()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function importBackup(file) {
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== 'lesson-book') throw new Error('not a backup');
    const items = COLLECTIONS.flatMap((c) => (data[c] || []).map((doc) => [c, doc]));
    const counts = COLLECTIONS.map((c) => (data[c] || []).length);
    if (!confirm(`לשחזר ${counts[0]} תלמידים, ${counts[1]} שיעורים ו־${counts[3]} הכנסות נוספות? רשומות קיימות עם אותו מזהה יוחלפו.`)) return;
    S.backend.putMany(items);
    showToast('הגיבוי שוחזר');
  } catch {
    showToast('הקובץ לא נראה כמו גיבוי של האפליקציה');
  }
}

// ---------- rendering ----------

const iconPaths = {
  week: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18m-13 5h3"/>',
  month: '<path d="M5 3h14v18l-3-2-4 2-4-2-3 2zM8 8h8M8 12h6"/>',
  income: '<path d="M3 4v16h18M7 16v-4m5 4V8m5 8V5"/>',
  students: '<circle cx="9" cy="8" r="3"/><path d="M3 20v-2a6 6 0 0 1 12 0v2m0-15a3 3 0 0 1 0 6m3 3a5 5 0 0 1 3 5"/>',
  right: '<path d="m9 6 6 6-6 6"/>',
  left: '<path d="m15 6-6 6 6 6"/>',
  settings: '<path d="M3 6h4m5 0h9M3 12h10m5 0h3M3 18h3m5 0h10"/><circle cx="9.5" cy="6" r="2.5"/><circle cx="15.5" cy="12" r="2.5"/><circle cx="8.5" cy="18" r="2.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  cloud: '<path d="M7 18a5 5 0 1 1 0-10 6 6 0 0 1 11.5 2A4 4 0 0 1 18 18z"/><path d="m9 13 2 2 4-4"/>',
};
function icon(name) {
  return `<svg class="glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${iconPaths[name]}</svg>`;
}

function brand() {
  return '<div class="brand"><img src="icons/icon.svg" width="38" height="38" alt=""><span>יומן שיעורים</span></div>';
}

function statusLine() {
  const s = S.status;
  if (s.state === 'local') return `<div class="status warn">מצב בדיקה: הנתונים נשמרים רק בדפדפן הזה, בלי גיבוי</div>`;
  if (s.state === 'error') return `<div class="status bad">⚠ הגיבוי נכשל: ${esc(s.message)}</div>`;
  if (s.state === 'pending') return `<div class="status pending">שמור בטלפון, יגובה כשיהיה אינטרנט</div>`;
  const t = s.at ? s.at.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' }) : '';
  return `<div class="status ok">${icon('cloud')} מגובה ${t ? num(t) : ''}</div>`;
}

function header(title, period, prevAct, nextAct, extra = '') {
  return `<header class="bar">
    <div class="title"><h1>${title}</h1><p class="period">${period}</p></div>
    <div class="pager">${extra}<button class="nav" data-act="${prevAct}" aria-label="הקודם">${icon('right')}</button>
    <button class="nav" data-act="${nextAct}" aria-label="הבא">${icon('left')}</button></div>
  </header>`;
}

function renderWeek() {
  const start = S.week;
  const t = today();
  const entries = weekEntries(S.data.students, S.data.lessons, start);
  S.entries = new Map();
  const totals = weekTotals(entries);
  const back = start !== weekStart(t) ? `<button class="link" data-act="week-today">חזרה להיום</button>` : '';
  const dateFormat = new Intl.DateTimeFormat('he-IL', { day: 'numeric', month: 'long', year: 'numeric' });
  const weekLabel = dateFormat.formatRange(new Date(start + 'T12:00'), new Date(addDays(start, 6) + 'T12:00'));
  let html = header('יומן שבועי', weekLabel, 'week-prev', 'week-next', back);

  if (!S.data.students.length) {
    return html + `<section class="first-lesson"><h2>עוד אין תלמידים ביומן</h2><p>אחרי הוספת תלמיד ושעה קבועה, השיעורים יופיעו כאן בכל שבוע.</p><button class="primary" data-act="student-new">${icon('plus')} הוספת תלמיד ראשון</button></section>`;
  }

  html += `<div class="summary"><span>שיעורים שהתקיימו <b>${num(totals.count)}</b></span><span>הכנסה משיעורים <b>${m(totals.total)}</b></span></div>`;
  const days = new Map();
  for (let i = 0; i < 7; i++) {
    const d = addDays(start, i);
    if (d === t) days.set(d, []);
  }
  for (const e of entries) {
    if (!days.has(e.date)) days.set(e.date, []);
    days.get(e.date).push(e);
  }
  if (!days.size) html += '<p class="empty muted">אין שיעורים בשבוע הזה</p>';
  for (const [date, list] of [...days].sort(([a], [b]) => a.localeCompare(b))) {
    html += `<h2 class="day${date === t ? ' today' : ''}">${DAYS[weekday(date)]} <span>${num(shortDate(date))}</span>${date === t ? '<small>היום</small>' : ''}</h2>`;
    if (!list.length) html += `<p class="muted small">אין שיעורים היום</p>`;
    for (const e of list) html += renderEntry(e);
  }
  html += `<button class="add" data-act="extra-open">+ שיעור נוסף</button>`;
  return html;
}

function renderEntry(e) {
  const key = e.lesson ? `${e.kind}|${e.lesson.id}` : `slot|${e.student.id}|${e.date}|${e.time}`;
  S.entries.set(key, e);
  const s = e.student;
  const l = e.lesson;
  const timeCell = `<span class="time">${num(e.time)}</span>`;

  if (e.kind === 'movedAway') {
    const verb = moveLabel(l.slotDate, l.slotTime, l.date, l.time);
    return `<button class="entry faded" data-act="entry-menu" data-key="${esc(key)}">
      <div class="line">${timeCell}<span class="who"><b>${esc(s.name)}</b><small>${verb} ליום ${dayLabel(l.date)} בשעה ${num(l.time)}</small></span><span class="chip">↩</span></div>
    </button>`;
  }

  const def = defaultPay(s);
  const unmarked = !l || l.status === 'scheduled';
  let tags = '';
  if (l && isMoved(l)) {
    const verb = moveLabel(l.slotDate, l.slotTime, l.date, l.time);
    const from = l.slotDate === l.date ? `משעה ${num(l.slotTime)}` : `מיום ${dayLabel(l.slotDate)}`;
    tags = ` <span class="tag">${verb} ${from}</span>`;
  } else if (l && !l.slotDate) {
    tags = ` <span class="tag">שיעור נוסף</span>`;
  }
  // Before marking, show which payment ✓ will use.
  let note = m(l?.price ?? s.price) + (unmarked ? ` · ${payLabel(def)}` : '') + tags;

  if (l && l.status === 'held') {
    return `<button class="entry done" data-act="entry-menu" data-key="${esc(key)}">
      <div class="line">${timeCell}<span class="who"><b>${esc(s.name)}</b><small>${note}</small></span>
      <span class="chip ${l.pay}">✓ ${payLabel(l.pay)}</span></div>
    </button>`;
  }
  if (l && l.status === 'absent') {
    const notice = l.notice ? (Number(l.notice.amount) ? `בוטל ${noticeLabel(l.notice)}` : noticeLabel(l.notice)) : '';
    const charge = isBillable(l) ? `${m(l.price)} לחיוב בסוף החודש` : 'ללא חיוב';
    const absentNote = [esc(notice), charge].filter(Boolean).join(' · ') + tags;
    return `<button class="entry done" data-act="entry-menu" data-key="${esc(key)}">
      <div class="line">${timeCell}<span class="who"><b>${esc(s.name)}</b><small>${absentNote}</small></span>
      <span class="chip absent">✗ בוטל</span></div>
    </button>`;
  }
  return `<div class="entry">
    <div class="line">${timeCell}<span class="who"><b>${esc(s.name)}</b><small>${note}</small></span>
      <button class="more" data-act="entry-menu" data-key="${esc(key)}" aria-label="עריכת שיעור של ${esc(s.name)}">עריכה</button></div>
    <div class="pay">
      <button class="attend yes" data-act="arrived" data-key="${esc(key)}">✓ הגיע/ה</button>
      <button class="attend no" data-act="cancel-lesson" data-key="${esc(key)}">✗ ביטול שיעור</button>
    </div>
  </div>`;
}

function toggle(act, id, on, label, disabled = false) {
  return `<button class="switch-wrap" role="switch" aria-checked="${on}" data-act="${act}" data-id="${esc(id)}" ${disabled ? 'disabled' : ''}>
    <span>${label}</span><span class="switch${on ? ' on' : ''}"></span></button>`;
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
    const payCell = r.monthly > 0
      ? toggle('bill-paid', id, r.paid, 'שולם')
      : `<span class="cashnote">שולם במזומן</span>`;
    const cancellations = r.lessons.length - r.count;
    const items = [];
    if (r.count) items.push(lessonsCount(r.count));
    if (cancellations) items.push(`דמי ביטול (${num(cancellations)})`);
    html += `<div class="bill${r.receipt ? ' complete' : ''}">
      <div class="bill-line">
        <button class="who" data-act="bill-expand" data-id="${esc(id)}">
          <b>${esc(r.student.name)} <span class="caret">${open ? '▴' : '▾'}</span></b>
          <small>${items.join(' · ')} · ${m(r.total)}</small>${mixed}
        </button>
        <div class="toggles">${payCell}${toggle('bill-receipt', id, r.receipt, 'קבלה', !r.paid)}</div>
      </div>`;
    if (r.paidChanged) {
      html += `<div class="warnline">הסכום השתנה אחרי הסימון: שולמו ${m(r.bill.paidAmount)}, עכשיו ${m(r.monthly)}
        <button class="link" data-act="bill-ack" data-id="${esc(id)}">הסכום החדש שולם</button></div>`;
    }
    if (open) {
      html += `<ul class="lessons">${r.lessons
        .map((l) => `<li><span>${dayLabel(l.date)}</span><span>${l.status === 'absent' ? 'דמי ביטול' : payLabel(l.pay)}</span>${m(l.price)}</li>`)
        .join('')}</ul>`;
    }
    html += `</div>`;
  }
  return html;
}

function renderIncome() {
  const month = S.incomeMonth;
  const year = Number(month.slice(0, 4));
  const { rows, totals } = monthSummary(S.data.students, S.data.lessons, S.data.bills, month);
  const extras = monthExtras(S.data.extraIncome, month);
  const months = yearByMonth(S.data.lessons, year, S.data.extraIncome);
  const yearTotal = months.reduce((a, b) => a + b, 0);
  const max = Math.max(...months, 1);
  const cur = Number(month.slice(5, 7)) - 1;

  let html = header('הכנסות', monthLabel(month), 'income-prev', 'income-next');
  html += `<div class="cards">
    <div class="card"><small>סה״כ החודש</small><b>${m(totals.total + extras.total)}</b>${extras.total ? `<small>שיעורים ${m(totals.total)}</small><small>נוספות ${m(extras.total)}</small>` : ''}</div>
    <div class="card"><small>שיעורים</small><b>${num(totals.count)}</b></div>
  </div>
  <div class="cards">
    <div class="card"><small>מזומן</small><b>${m(totals.cash)}</b></div>
    <div class="card"><small>סוף חודש</small><b>${m(totals.monthly)}</b>${totals.open ? `<small class="warntext">מתוכם ${m(totals.open)} עוד לא שולם</small>` : ''}</div>
  </div>
  <section class="extras">
    <h2>הכנסות נוספות</h2>
    ${extras.list.map((e) => `<div class="extra-row"><span>${esc(e.note || 'הכנסה נוספת')}</span>${m(e.amount)}
      <button class="icon" data-act="income-del" data-id="${esc(e.id)}" aria-label="מחיקה">✕</button></div>`).join('')}
    <div class="extra-add">
      <input data-extra="note" aria-label="תיאור ההכנסה (לא חובה)" placeholder="תיאור (לא חובה)" value="${esc(S.extraDraft.note)}" autocomplete="off">
      <input data-extra="amount" aria-label="סכום בשקלים" type="number" inputmode="numeric" min="0" placeholder="סכום ₪" value="${esc(S.extraDraft.amount)}">
      <button data-act="income-add">הוספה</button>
    </div>
  </section>
  <h2 class="day">${year} לפי חודש · סה״כ ${m(yearTotal)}</h2>
  <div class="bars" dir="ltr">${months
    .map((v, i) => `<button class="bar-col${i === cur ? ' cur' : ''}" data-act="income-month" data-month="${year}-${String(i + 1).padStart(2, '0')}" aria-label="${monthLabel(`${year}-${String(i + 1).padStart(2, '0')}`)}: ${money(v)}">
      <span class="bar-fill" style="height:${Math.round((v / max) * 100)}%"></span><span class="bar-label">${i + 1}</span></button>`)
    .join('')}</div>`;

  if (rows.length) {
    html += `<table class="table"><thead><tr><th>תלמיד</th><th>שיעורים</th><th>סכום</th></tr></thead><tbody>${[...rows]
      .sort((a, b) => b.total - a.total)
      .map((r) => `<tr><td>${esc(r.student.name)}</td><td>${num(r.count)}</td><td>${m(r.total)}</td></tr>`)
      .join('')}</tbody></table>`;
  } else {
    html += `<p class="muted empty">אין שיעורים שהתקיימו בחודש הזה</p>`;
  }
  return html;
}

function renderStudents() {
  const t = today();
  const active = activeStudents();
  const archived = S.data.students.filter((s) => s.archivedAt).sort((a, b) => a.name.localeCompare(b.name, 'he'));
  let html = `<header class="bar"><div class="title"><h1>תלמידים</h1></div>
    <button class="nav" data-act="settings" aria-label="הגדרות וגיבוי">${icon('settings')}</button>
    <button class="primary" data-act="student-new">${icon('plus')} תלמיד חדש</button></header>`;
  const row = (s) => `<button class="srow" data-act="student-open" data-id="${esc(s.id)}">
      <span class="initial" aria-hidden="true">${esc(Array.from(s.name.trim())[0])}</span><span class="who"><b>${esc(s.name)}</b><small>${esc(slotsSummary(s, t)) || 'אין שעה קבועה'}</small></span>
      <span class="meta">${m(s.price)}<small>${payLabel(s.defaultPay)}</small></span></button>`;
  html += active.map(row).join('') || `<p class="muted empty">עוד אין תלמידים</p>`;
  if (archived.length) {
    html += `<button class="link archived-toggle" data-act="toggle-archived">${S.showArchived ? '▴' : '▾'} הפסיקו ללמוד (${archived.length})</button>`;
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
  let html = `<header class="bar"><button class="nav" data-act="student-back" aria-label="חזרה">→</button>
    <div class="title"><h1>${d.id ? esc(d.name || 'תלמיד') : 'תלמיד חדש'}</h1></div></header>
  <div class="form">
    <label class="field"><span>שם</span><input data-field="name" value="${esc(d.name)}" autocomplete="off"></label>
    <label class="field"><span>מחיר לשיעור (₪)</span><input data-field="price" type="number" inputmode="numeric" min="0" value="${esc(d.price)}"></label>
    <div class="field"><span>אופן תשלום רגיל</span>
      <div class="seg">
        <button data-act="draft-pay" data-pay="cash" class="${d.defaultPay === 'cash' ? 'sel' : ''}">מזומן</button>
        <button data-act="draft-pay" data-pay="month" class="${d.defaultPay === 'month' ? 'sel' : ''}">סוף חודש</button>
      </div>
    </div>
    <div class="field"><span>שעות קבועות</span>
      ${slots.map(({ s, i }) => `<div class="slot-row"><span>${DAYS[s.weekday]} ${num(s.time)}</span>
        <button class="icon" data-act="slot-remove" data-i="${i}" aria-label="הסרה">✕</button></div>`).join('') || '<p class="muted small">אין עדיין</p>'}
      <div class="slot-add">
        <select data-field="newSlot.weekday">${DAYS.map((name, i) => `<option value="${i}" ${d.newSlot.weekday === i ? 'selected' : ''}>${name}</option>`).join('')}</select>
        <input type="time" data-field="newSlot.time" value="${esc(d.newSlot.time)}" step="300">
        <button data-act="slot-add">הוספה</button>
      </div>
    </div>
    <label class="field"><span>טלפון (לא חובה)</span><input data-field="phone" type="tel" inputmode="tel" dir="ltr" value="${esc(d.phone)}"></label>
    <label class="field"><span>הערות</span><textarea data-field="notes" rows="2">${esc(d.notes)}</textarea></label>
    <button class="primary wide" data-act="student-save">שמירה</button>`;
  if (d.id) {
    html += d.archivedAt
      ? `<button class="secondary wide" data-act="student-unarchive">החזרה לרשימת התלמידים</button>`
      : `<button class="secondary wide" data-act="student-archive">הפסיק/ה ללמוד (העברה לארכיון)</button>`;
    if (!hasLessons) html += `<button class="danger wide" data-act="student-delete">מחיקה</button>`;
  }
  return html + `</div>`;
}

function renderSettings() {
  const u = S.user;
  const counts = `${S.data.students.length} תלמידים · ${S.data.lessons.length} שיעורים`;
  let html = `<header class="bar"><button class="nav" data-act="settings-back" aria-label="חזרה">→</button>
    <div class="title"><h1>הגדרות וגיבוי</h1></div></header><div class="form">`;
  if (S.backend.mode === 'cloud') {
    html += `<div class="field"><span>מחובר/ת בתור</span><p>${esc(u?.displayName || '')} ${u?.email ? `<bdi>${esc(u.email)}</bdi>` : ''}</p></div>
      <p class="muted small">כל שינוי נשמר בטלפון ומגובה אוטומטית בענן של Google. אפשר להיכנס מכל טלפון או מחשב עם אותו חשבון.</p>`;
  } else {
    html += `<p class="muted small">האפליקציה עדיין לא מחוברת לענן. הנתונים נשמרים רק בדפדפן הזה.</p>`;
  }
  html += `<p class="muted small">${counts}</p>
    <button class="secondary wide" data-act="export">הורדת קובץ גיבוי</button>
    <label class="secondary wide filebtn">שחזור מקובץ גיבוי<input type="file" accept="application/json,.json" data-act-change="import" hidden></label>`;
  if (S.backend.mode === 'cloud') html += `<button class="danger wide" data-act="signout">יציאה מהחשבון</button>`;
  return html + `</div>`;
}

function renderSignIn() {
  return `<header class="mast"><div class="mast-inner">${brand()}</div></header>
    <main class="cover">
      <h1>הכניסה ליומן</h1>
      <p>השיעורים, התלמידים והתשלומים שלך במקום אחד.</p>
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
    const title = `${esc(e.student.name)} · ${dayLabel(e.kind === 'movedAway' ? l.date : e.date)} ${num(e.kind === 'movedAway' ? l.time : e.time)}`;
    const target = e.kind === 'movedAway' ? { ...e, kind: 'lesson', date: l.date, time: l.time } : e;
    const btns = [];
    const held = l?.status === 'held';
    const hasQuickActions = e.kind !== 'movedAway' && (!l || l.status === 'scheduled');
    for (const pay of ['cash', 'month']) {
      if (held && l.pay === pay) continue;
      if (hasQuickActions && pay === defaultPay(e.student)) continue;
      btns.push(`<button class="paybtn ${pay}" data-act="sheet-mark" data-pay="${pay}">${held ? `שינוי ל${payLabel(pay)}` : `הגיע/ה · ${payLabel(pay)}`}</button>`);
    }
    if (!hasQuickActions) {
      btns.push(`<button class="secondary" data-act="sheet-absent">${l.status === 'absent' ? 'עריכת פרטי הביטול' : 'ביטול שיעור'}</button>`);
    }
    btns.push(`<button class="secondary" data-act="sheet-move">שינוי מועד השיעור</button>`);
    if (l && isMoved(l)) btns.push(`<button class="secondary" data-act="sheet-move-back">החזרת השיעור ליום ${dayLabel(l.slotDate)} בשעה ${num(l.slotTime)}</button>`);
    if (l && (l.status === 'held' || l.status === 'absent')) btns.push(`<button class="secondary" data-act="sheet-clear">ביטול הסימון</button>`);
    if (l && !l.slotDate) btns.push(`<button class="danger" data-act="sheet-delete">מחיקת השיעור</button>`);
    sh.target = target;
    body = `<h3>${title}</h3><div class="sheet-actions">${btns.join('')}</div>`;
  } else if (sh.type === 'move') {
    const e = sh.target;
    const start = weekStart(e.date);
    const week = (from) => {
      const chips = [];
      for (let i = 0; i < 7; i++) {
        const d = addDays(from, i);
        const cls = [sh.date === d ? 'sel' : '', d === e.date ? 'orig' : ''].join(' ').trim();
        chips.push(`<button class="${cls}" data-act="move-date" data-date="${d}"><b>${DAYS_SHORT[i]}</b>${num(shortDate(d))}</button>`);
      }
      return `<div class="days">${chips.join('')}</div>`;
    };
    body = `<h3>${esc(e.student.name)}: לאיזה מועד?</h3>
      <p class="sub">במקום ${dayLabel(e.date)} · ${num(e.time)}</p>
      <div class="wk">${start === weekStart(today()) ? 'השבוע' : `שבוע ${num(shortDate(start))}`}</div>${week(start)}
      <div class="wk">${start === weekStart(today()) ? 'שבוע הבא' : `שבוע ${num(shortDate(addDays(start, 7)))}`}</div>${week(addDays(start, 7))}
      <div class="row2">
        <label class="field"><span>תאריך</span><input type="date" data-sheet="date" value="${sh.date}"></label>
        <label class="field"><span>שעה</span><input type="time" data-sheet="time" value="${sh.time}" step="300"></label>
      </div>
      <button class="primary wide" data-act="move-save">שמירה</button>`;
  } else if (sh.type === 'absent') {
    const quick = NOTICE_PICKS.map(([label, amount, unit]) =>
      `<button data-act="absent-quick" data-amount="${amount}" data-unit="${unit}">${label}</button>`).join('');
    body = `<h3>${esc(sh.target.student.name)}: בוטל</h3>
      <p class="sub">כמה זמן מראש הודיע/ה? ביטול שעה או פחות לפני השיעור, כולל ביטול בלי הודעה מראש, יחויב במחיר השיעור בסוף החודש.</p>
      <div class="quick">${quick}</div>
      <div class="row2">
        <label class="field"><span>כמה</span><input type="number" inputmode="decimal" min="0" step="any" data-sheet="amount" value="${esc(sh.amount)}"></label>
        <div class="field"><span>יחידה</span><div class="seg">
          <button data-act="absent-unit" data-unit="hours" class="${sh.unit === 'hours' ? 'sel' : ''}">שעות</button>
          <button data-act="absent-unit" data-unit="days" class="${sh.unit === 'days' ? 'sel' : ''}">ימים</button>
        </div></div>
      </div>
      <div class="pair">
        <button class="big primary" data-act="absent-save">שמירה<small>עם הזמן שמולא</small></button>
        <button class="big" data-act="absent-skip">ביטול בלי פירוט<small>ללא חיוב</small></button>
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
    <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-heading"><button class="sheet-x" data-act="sheet-close" aria-label="סגירה">✕</button>${body.replace('<h3>', '<h3 id="sheet-heading">')}</div>`;
}

const TABS = [
  ['week', 'השבוע'],
  ['month', 'סוף חודש'],
  ['income', 'הכנסות'],
  ['students', 'תלמידים'],
];

function render() {
  if (S.user === undefined || (S.user && !S.loaded)) {
    root.innerHTML = `<div class="loading" role="status"><img src="icons/icon.svg" width="44" height="44" alt="">טוען את היומן…</div>`;
    return;
  }
  if (S.user === null) {
    root.innerHTML = renderSignIn();
    return;
  }
  const screens = { week: renderWeek, month: renderMonth, income: renderIncome, students: renderStudents, student: renderStudentEdit, settings: renderSettings };
  const tab = S.view === 'student' || S.view === 'settings' ? 'students' : S.view;
  const scrollY = window.scrollY;
  root.innerHTML = `<header class="mast"><div class="mast-inner">${brand()}
    <nav class="tabs" aria-label="ניווט ראשי">${TABS.map(([id, label]) => `<button data-act="tab" data-tab="${id}" ${tab === id ? 'class="on" aria-current="page"' : ''}>${icon(id)}${label}</button>`).join('')}</nav>
    ${statusLine()}</div></header><main>${screens[S.view]()}</main>
    ${renderSheet()}
    ${S.toast ? `<div class="toast" role="status"><span>${esc(S.toast.text)}</span>${S.toast.undo ? '<button data-act="undo">ביטול</button>' : ''}</div>` : ''}`;
  window.scrollTo(0, scrollY);
}

// Data can change under an open form (sync); don't redraw it while she is typing.
function renderIfIdle() {
  const focused = document.activeElement;
  const typing =
    S.view === 'student' ||
    (S.sheet && S.sheet.type !== 'entry') ||
    (root.contains(focused) && focused.matches('input, textarea, select'));
  if (!typing) render();
}

// ---------- events ----------

const actions = {
  tab: (el) => {
    S.view = el.dataset.tab;
    S.sheet = null;
    S.draft = null;
    window.scrollTo(0, 0);
  },
  'week-prev': () => (S.week = addDays(S.week, -7)),
  'week-next': () => (S.week = addDays(S.week, 7)),
  'week-today': () => (S.week = weekStart(today())),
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
  'absent-unit': (el) => (S.sheet.unit = el.dataset.unit),
  'absent-save': () => {
    const amount = Number(S.sheet.amount);
    if (!S.sheet.amount || !Number.isFinite(amount) || amount < 0) return showToast('צריך למלא כמה שעות או ימים');
    const { target, unit } = S.sheet;
    S.sheet = null;
    markAbsent(target, { amount, unit });
  },
  'absent-quick': (el) => {
    const t = S.sheet.target;
    S.sheet = null;
    markAbsent(t, { amount: Number(el.dataset.amount), unit: el.dataset.unit });
  },
  'absent-skip': () => {
    const t = S.sheet.target;
    S.sheet = null;
    markAbsent(t, null);
  },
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
    if (!date || !time) return;
    S.sheet = null;
    moveLesson(target, date, time);
  },
  'extra-open': () => {
    const t = today();
    const date = weekStart(t) === S.week ? t : S.week;
    S.sheet = { type: 'extra', studentId: activeStudents()[0]?.id, date, time: '16:00' };
  },
  'extra-save': () => {
    const { studentId, date, time } = S.sheet;
    if (!studentId || !date || !time) return;
    S.sheet = null;
    addExtra(studentId, date, time);
  },

  'bill-expand': (el) => {
    const id = el.dataset.id;
    if (S.expanded.has(id)) S.expanded.delete(id);
    else S.expanded.add(id);
  },
  'bill-paid': (el) => toggleBill(el.dataset.id, 'paid'),
  'bill-receipt': (el) => toggleBill(el.dataset.id, 'receipt'),
  'bill-ack': (el) => confirmPaidAmount(el.dataset.id),

  'student-new': () => openStudent(null),
  'student-open': (el) => openStudent(el.dataset.id),
  'student-back': () => {
    S.draft = null;
    S.view = 'students';
  },
  'student-save': saveStudent,
  'student-archive': () => archiveStudent(true),
  'student-unarchive': () => archiveStudent(false),
  'student-delete': deleteStudent,
  'draft-pay': (el) => (S.draft.defaultPay = el.dataset.pay),
  'slot-add': addDraftSlot,
  'slot-remove': (el) => {
    const slot = S.draft.slots[Number(el.dataset.i)];
    if (!slot.from) S.draft.slots.splice(Number(el.dataset.i), 1);
    else slot.to = today();
  },
  'toggle-archived': () => (S.showArchived = !S.showArchived),

  settings: () => (S.view = 'settings'),
  'settings-back': () => (S.view = 'students'),
  export: exportBackup,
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
    if (!confirm('לצאת מהחשבון? הנתונים נשארים שמורים בענן.')) return;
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

root.addEventListener('click', async (ev) => {
  const el = ev.target.closest('[data-act]');
  if (!el || el.disabled) return;
  const fn = actions[el.dataset.act];
  if (!fn) return;
  ev.preventDefault();
  await fn(el);
  render();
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
    if (el.dataset.sheet === 'date' && S.sheet.type === 'move') render(); // keep the day chips in step
  }
});

root.addEventListener('change', (ev) => {
  const el = ev.target;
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
  S.backend.onStatus((s) => {
    S.status = s;
    if (S.loaded) renderIfIdle();
  });
  let unsub = null;
  S.backend.onUser((user) => {
    unsub?.();
    unsub = null;
    S.user = user || null;
    S.loaded = false;
    if (user) {
      unsub = S.backend.subscribe(user.uid, (data) => {
        S.data = data;
        const first = !S.loaded;
        S.loaded = true;
        if (first) render();
        else renderIfIdle();
      });
    }
    render();
  });

  // Refresh "today" when the app comes back to the foreground on a new day.
  let lastDay = today();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || today() === lastDay) return;
    if (S.week === weekStart(lastDay)) S.week = weekStart(today());
    lastDay = today();
    renderIfIdle();
  });
}

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js');
}
start();
