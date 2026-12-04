# יומן שיעורים (Lesson Book)

A Hebrew phone app that replaces a private teacher's notebooks. It tracks which lessons happened, whether each was paid in cash or goes on the month-end bill, month-end payments and receipts, moved lessons and income.

## Using it

- **השבוע (this week):** every student's fixed time slot is listed. Tap **מזומן** or **סוף חודש** once the lesson happened; the student's usual way of paying is highlighted. **⋯** marks a lesson as not held or moves it to another day/time. A moved lesson stays faded on its original day and appears on the new one. **+ שיעור נוסף** adds a one-off lesson. Every action can be undone from the message at the bottom.
- **סוף חודש (month end):** one row per student who had lessons that month. **שולם** (paid) comes first; **קבלה** (receipt) only unlocks once the month is paid, and turning *paid* off also clears the receipt. Cash-only students are already paid, so only the receipt is left. If lessons are added after a month was marked paid, the row shows the difference. Tap a name to see the lesson dates.
- **הכנסות (income):** month total, cash vs month-end (and what is still unpaid), a bar per month of the year, and a per-student table.
- **תלמידים (students):** name, price per lesson, usual way of paying, fixed weekly slots, phone and notes. A student who stops is archived, so past lessons and income stay. ⚙ has the backup download and restore.

Nothing is stored for a slot until it is marked. A lesson keeps the price it had when it was marked, so raising a student's price does not change past months.

## Data and backup

With Firebase configured, she signs in with Google once. Every change is written to the phone first (works offline) and synced to Firestore automatically; the screen shows ☁ when everything is backed up. Each Google account only sees its own data (`firestore.rules`).

Without a config (`firebase-config.js` is `null`) the app runs in a test mode that keeps data in the browser's localStorage only, with a yellow warning.

### Firebase setup (once, about 10 minutes, free Spark plan)

1. <https://console.firebase.google.com> → **Add project** (Analytics not needed).
2. **Build → Authentication → Get started → Sign-in method → Google → Enable.**
3. **Authentication → Settings → Authorized domains → Add domain:** `dylan-grinboju.github.io`.
4. **Build → Firestore Database → Create database**, production mode, location `me-west1` (Tel Aviv).
5. **Firestore → Rules:** paste `firestore.rules` and **Publish**.
6. **Project settings → General → Your apps → Web (`</>`)**: register an app (no Hosting) and copy the `firebaseConfig` object into `firebase-config.js`.
7. Commit and push. Installed copies pick it up the next time they open online.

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
| `firestore.rules` | Firestore security rules |
| `sw.js`, `manifest.webmanifest`, `icons/` | Install to home screen and offline loading |

```bash
npm test                          # logic tests (node --test)
python -m http.server 8000        # then open http://localhost:8000
```

Deployed with GitHub Pages from `main` at <https://dylan-grinboju.github.io/lesson-book/>. The service worker loads app files network-first, so a push reaches the phone the next time the app opens online. Add any new file to `SHELL` in `sw.js`.
