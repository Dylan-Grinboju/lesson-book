---
name: "Lesson Book"
description: "Tempo · יומן שיעורים"
colors:
  bg: "#f5f7fd"
  card: "#fff"
  text: "#17243e"
  muted: "#596781"
  border: "#dfe5f0"
  primary: "#2e59e8"
  action: "#2e59e8"
  tint: "#e2eaff"
  subtle: "#f2f5fc"
  cash: "#0a7257"
  cash-bg: "#e5f6f0"
  month: "#49347f"
  month-bg: "#ebe5ff"
  aqua: "#175e58"
  aqua-bg: "#d8f3ec"
  bad: "#a32f47"
  bad-bg: "#ffe9ed"
  warn: "#91460c"
  warn-bg: "#ffefde"
  on-action: "#fff"
  bg-dark: "#10182a"
  card-dark: "#192338"
  text-dark: "#f2f6ff"
  primary-dark: "#a7bdff"
  month-bg-dark: "#362d55"
  aqua-bg-dark: "#163f43"
typography:
  body:
    fontFamily: "Rubik, Arial, sans-serif"
    fontSize: "16px"
    fontWeight: 400
    lineHeight: 1.35
  page:
    fontSize: "31px"
    fontWeight: 650
    lineHeight: 1.15
    letterSpacing: "-0.7px"
  day:
    fontSize: "22px"
    fontWeight: 650
    lineHeight: 1.15
    letterSpacing: "-0.45px"
  lesson:
    fontSize: "19px"
    fontWeight: 620
    lineHeight: 1.28
  recorded:
    fontSize: "17px"
    fontWeight: 620
    lineHeight: 1.28
  time:
    fontSize: "15.5px"
    fontWeight: 550
    letterSpacing: "-0.3px"
  chip:
    fontSize: "13px"
    fontWeight: 600
rounded:
  radius: "16px"
  button: "12px"
  input: "11px"
  attend: "10px"
  chip: "7px"
spacing:
  edge: "17px"
  gap: "8px"
  entry: "10px 13px"
  button: "8px 14px"
components:
  button-primary:
    backgroundColor: "{colors.action}"
    textColor: "{colors.on-action}"
    rounded: "{rounded.button}"
    padding: "{spacing.button}"
  button-secondary:
    backgroundColor: "{colors.subtle}"
    textColor: "{colors.text}"
    rounded: "{rounded.button}"
    padding: "{spacing.button}"
  button-danger:
    backgroundColor: "{colors.bad-bg}"
    textColor: "{colors.bad}"
    rounded: "{rounded.button}"
    padding: "{spacing.button}"
  button-cash:
    backgroundColor: "{colors.cash-bg}"
    textColor: "{colors.cash}"
    rounded: "{rounded.button}"
    padding: "{spacing.button}"
  button-month:
    backgroundColor: "{colors.month-bg}"
    textColor: "{colors.month}"
    rounded: "{rounded.button}"
    padding: "{spacing.button}"
  input:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.text}"
    rounded: "{rounded.input}"
    padding: "8px 10px"
  date-selected:
    backgroundColor: "{colors.action}"
    textColor: "{colors.on-action}"
    rounded: "{rounded.radius}"
  lesson-next:
    backgroundColor: "{colors.action}"
    textColor: "{colors.on-action}"
    rounded: "{rounded.radius}"
    padding: "{spacing.entry}"
  chip-held:
    backgroundColor: "{colors.cash-bg}"
    textColor: "{colors.cash}"
    rounded: "{rounded.chip}"
    padding: "4px 8px"
    typography: "{typography.chip}"
---

# Design System: Lesson Book

## Overview

**Tempo**

The teacher scans the right edge for lesson times, follows the markers down the day and taps הגיע to record attendance.

Once marked, the lesson shrinks to a single row. The highlight advances to the next unmarked lesson.

- Sunday first, with Hebrew labels and isolated numbers.
- One continuous timeline per day.
- Quick taps and a slower reveal when changing views.

## Colors

The blue app icon and selected date share the same action color in both themes. Dark mode lightens links, focus rings and time labels. Today gets a blue tint when another day is selected.

**The First Unmarked Lesson Rule.** Highlight the first pending lesson in each day, regardless of the clock. Skip the original slot of a moved lesson.

In day view, use golden yellow before 14:00 and light blue from 14:00 onward. Outline the first pending lesson. In week view, use solid blue for the first pending lesson and alternate lavender and aqua for later lessons. In both views, moved destinations stay red unless cancelled, with an outline when first pending. Use green for attendance, grey for cancellations and amber for warnings.

## Typography

Use bundled Rubik for Hebrew and Latin. The student name leads each row, with the usual payment method beneath pending lessons. Keep rates on the student card and out of the timeline, lesson dialogs, confirmation messages and student list. Wrap long names and isolate times and amounts in left-to-right `bdi` elements with tabular figures.

## Layout

Keep the seven-day picker above the timeline on phones. Reserve room for the fixed tabs and bottom safe area. At 740px, sheets open as centered dialogs. At 900px, move navigation into the header and pin the planner to the right of the timeline. At 1040px, place attendance actions beside the name.

## Elevation & Depth

Use a faint shadow on recorded rows, a blue shadow on the selected day and next lesson, and a dim backdrop behind sheets.

## Shapes

Round the calendar tiles and lesson entries equally. Connect circular markers with a thin line. Use a compact grey entry with a dashed outline and a struck-through time for cancelled lessons and the original slots of moved lessons. Mark cancellations with a small red × and original slots with a grey arrow.

## Components

- **Day picker** shows up to three dots per day. Use `aria-current` for today and `aria-pressed` for the selection.
- **Pending lessons** show הגיע, שינוי and ביטול in a single right-to-left row. Keep each action at least 44px tall.
- **Cancellation** keeps the optional notice and note separate from the final charge decision. Show the month-end charge and free options together without amounts.
- **Month end** uses a three-step checklist. A check marks completed work, a blue outline highlights the next step, and a lock marks a receipt awaiting payment. The payment date sits in a green pill under שולם and opens the native calendar.
- **Forms** use labeled fields and 48px minimum heights for inputs and main buttons. Give keyboard focus a 3px outline, white inside the blue lesson.
- **Motion** gives presses 120ms of feedback. On view changes, reveal up to ten rows over 680ms each, stepping by 62ms up to a 310ms delay. With reduced motion, use instant opacity feedback.

## Do's and Don'ts

### Do

- **Do** keep all three lesson actions visible.
- **Do** pair each result with a marker and a written payment or cancellation label.

### Don't

- **Don't** use the alternating pastels to indicate payment type.
- **Don't** replay the entrance sequence when recording or undoing attendance.
