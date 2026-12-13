# יומן שיעורים (Lesson Book)

A Hebrew phone app that replaces a private teacher's notebooks. It tracks which lessons happened, whether each was paid in cash or goes on the month-end bill, month-end payments and receipts, moved lessons and income.

## Using it

The journal opens on today's timeline. Pick a date in the Sunday–Saturday strip to switch days, or tap the day heading to see the whole week. The arrows move one week at a time. The lesson count and income under the calendar always cover the entire week. The blue lesson is the first one still awaiting attendance for that day.

On a phone, tap **+** to add a lesson from the schedule or month-end screen, record extra income from the income screen, or add a student from the directory. On a wider screen the controls appear beside the relevant content. The settings button in the header opens backup and account options.

- **השבוע (this week)** shows three actions on each pending lesson. **הגיע** records attendance with the usual payment method. **שינוי** lets you move the lesson or use the other payment method. A moved lesson has a faded entry at the original time. Tap either entry to return it to that slot. Tap a marked lesson to correct it, or undo a change from the message at the bottom.
- **ביטול (cancel)** lets you record an hour, three hours or a day of notice and add a note. Both are optional. Tap a selected time again to clear it. **ביטול עם חיוב** adds the displayed price to the month-end bill. **ביטול ללא חיוב** records a free cancellation. Tap the cancelled lesson to read the full note or edit the cancellation.
- **סוף חודש (month end)** tracks each student's payment. **נשלחה בקשה** records that you already sent a payment request elsewhere. You can mark **שולם** even without a request. **הופקה קבלה** unlocks after payment and clears if you undo payment. Cash-only students need just the receipt step. If the total changes after payment, the row shows the difference. Tap a name for lesson dates and notes on charged cancellations.
- **הכנסות (income):** month total, cash vs month-end (and what is still unpaid), an expandable section for extra income with an optional description, a bar per month of the year (lessons plus extra income), and a per-student table.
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
