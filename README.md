# יומן שיעורים (Lesson Book)

A Hebrew phone app that replaces a private teacher's notebooks. It tracks which lessons happened, whether each was paid in cash or goes on the month-end bill, month-end payments and receipts, moved lessons and income.

## Using it

- **השבוע (this week):** every student's fixed time slot is listed with two buttons. **✓ הגיע/ה** marks the lesson as held with the student's usual way of paying (shown under the name). **✗ לא הגיע/ה** asks whether it was **cancelled** (then how long before: quick picks, a number of hours or days, or "no details"; never charged) or **postponed** (a day this week or next, or any date and time). A postponed lesson stays faded on its original day and appears with its own buttons on the new one. Tapping a marked lesson (or **⋯**) fixes mistakes: switch cash/month-end, change the cancellation time, move it, or clear the mark. **+ שיעור נוסף** adds a one-off lesson. Every action can be undone from the message at the bottom.
- **סוף חודש (month end):** one row per student who had lessons that month. **שולם** (paid) comes first; **קבלה** (receipt) only unlocks once the month is paid, and turning *paid* off also clears the receipt. Cash-only students are already paid, so only the receipt is left. If lessons are added after a month was marked paid, the row shows the difference. Tap a name to see the lesson dates.
- **הכנסות (income):** month total, cash vs month-end (and what is still unpaid), a box for extra (non-lesson) income of that month with an optional description, a bar per month of the year (lessons plus extra income), and a per-student table.
- **תלמידים (students):** name, price per lesson, usual way of paying, fixed weekly slots, phone and notes. A student who stops is archived, so past lessons and income stay. ⚙ has the backup download and restore.

Nothing is stored for a slot until it is marked. A lesson keeps the price it had when it was marked, so raising a student's price does not change past months.

## Data and backup

With Firebase configured, she signs in with Google once. Every change is written to the phone first (works offline) and synced to Firestore automatically; the screen shows ☁ when everything is backed up. Each Google account only sees its own data (`firestore.rules`).

Without a config (`firebase-config.js` is `null`) the app runs in a test mode that keeps data in the browser's localStorage only, with a yellow warning.

### Firebase project

Project `lesson-book-yoman` (free Spark plan), Firestore in `me-west1` (Tel Aviv). It was created with the Firebase CLI:

```bash
npx firebase-tools projects:create lesson-book-yoman
npx firebase-tools apps:create WEB lesson-book
npx firebase-tools deploy --only firestore:rules   # also creates the database from firebase.json
```

Google sign-in has to be turned on in the console (the CLI cannot create the OAuth client): **Authentication → Sign-in method → Google → Enable**, then **Settings → Authorized domains → Add** `dylan-grinboju.github.io`.

To change the rules, edit `firestore.rules` and run `npx firebase-tools deploy --only firestore:rules`.

The web config values are public identifiers, not secrets; the rules are what protect the data.

## Code

Plain HTML, CSS and JavaScript, no build step. The Firebase SDK loads from Google's CDN.

| File | Purpose |
| --- | --- |
| `index.html`, `style.css` | Page shell and styles (RTL, light and dark) |
| `app.js` | Screens, actions and undo |
| `logic.js` | Dates, week layout, month and income totals (pure, tested) |
| `store.js` | Storage: localStorage test mode or Firestore with offline cache |
| `firebase-config.js` | Firebase web config, `null` for test mode |
| `firestore.rules`, `firebase.json`, `.firebaserc` | Firestore security rules and CLI project settings |
| `sw.js`, `manifest.webmanifest`, `icons/` | Install to home screen and offline loading |

```bash
npm test                          # logic tests (node --test)
python -m http.server 8000        # then open http://localhost:8000
```

Deployed with GitHub Pages from `main` at <https://dylan-grinboju.github.io/lesson-book/>. The service worker loads app files network-first, so a push reaches the phone the next time the app opens online. Add any new file to `SHELL` in `sw.js`.
