# יומן שיעורים (Lesson Book)

A Hebrew phone app that replaces a private teacher's notebooks. It tracks which lessons happened, whether each was paid in cash or goes on the month-end bill, month-end payments and receipts, moved lessons and income.

## Using it

The journal opens on today's timeline. Pick a date in the Sunday–Saturday strip to switch days, or tap the day heading to see the whole week. The arrows select Sunday of the previous or next week. The lesson count and income under the calendar always cover the entire week.

In day view, lessons starting before 14:00 are golden yellow and later lessons are blue. An outline marks the first lesson awaiting attendance. In both views, a moved lesson appears in red at its new time. Cancelled lessons and the original slots of moved lessons appear in grey with the time crossed out. A small red × marks a cancellation. A grey arrow marks the original time of a moved lesson.

The schedule shows payment methods and whether a cancellation is charged. To check or change a student's rate, open their card in **תלמידים**.

On a phone, tap **+** to add a lesson from the schedule or month-end screen, record extra income from the income screen, or add a student from the directory. On a wider screen the controls appear beside the relevant content, and lessons are added from the schedule. The settings button in the header opens backup and account options.

- **השבוע (this week)** shows three actions on each pending lesson. **הגיע** records attendance with the usual payment method. **שינוי** lets you move the lesson or use the other payment method. A moved lesson has a faded entry at the original time. Tap either entry to return it to that slot. Tap a marked lesson to correct it, or undo a change from the message at the bottom.
- **ביטול (cancel)** lets you record an hour, three hours or a day of notice and add a note. Both are optional. Tap a selected time again to clear it. **ביטול עם חיוב** adds the lesson price to the month-end bill. **ביטול ללא חיוב** records a free cancellation. Tap the cancelled lesson to read the full note or edit the cancellation.
- **סוף חודש (month end)** tracks each student's payment. **נשלחה בקשה** records that you already sent a payment request elsewhere. You can mark **שולם** even without a request. The payment is dated today. Tap the date under **שולם** to change it to the day the money arrived. **הופקה קבלה** unlocks after payment and clears if you undo payment. Cash-only students need just the receipt step. If the total changes after payment, even to ₪0, the row shows the difference. Free lessons need no receipt. Tap a name for lesson dates and notes on charged cancellations.
- **הכנסות (income):** money received in the month. Cash counts on the day of the lesson and month-end payments count on their payment date, so December lessons paid in January are January income. The screen shows cash vs month-end payments, what is still unpaid for the month's lessons, an expandable section for extra income with an optional description, a bar per month of the year (lessons plus extra income), and a per-student table.
- **תלמידים (students):** name, price per lesson, usual way of paying, fixed weekly slots, two optional parent names, phone and notes. The red archive button shows the student's name and asks for confirmation. Past lessons and income stay in the journal. You can undo the action immediately or restore the student from the archived list later. Weekly slots continue from the day of the restore, so the break stays empty. ⚙ has the backup download and restore.

Nothing is stored for a slot until it is marked. A lesson keeps the price it had when it was marked, so raising a student's price does not change past months.

## Data and backup

Sign in with an approved Google account. Changes work offline and sync to Firestore. **מסונכרן** means all four listeners have received server data and no local writes are pending. Check **הגדרות וגיבוי** for the separate snapshot status. If a snapshot fails, retry from settings.

When the app first syncs a nonempty notebook on a device-local calendar day, it saves a compressed snapshot of students, lessons, bills and extra income. The first device to finish wins. Changes later that day wait for the next snapshot. Nothing runs while the app is closed. The first snapshot of a month also counts as a monthly copy. The app keeps the latest 30 active days, 12 active months and three pre-restore copies. Cleanup runs after new uploads, with minimum ages of 28, 300 and one day respectively.

To roll back, sync all devices and close the app on the others. Choose **שחזור לפי תאריך**, pick a date and review the counts before confirming. Rollback removes later additions. Importing a downloaded JSON file instead merges by ID and keeps unrelated rows. Both cloud operations first save and read back a safety copy. Keep the app open. If interrupted, review the changes and select the same source again. A large restore can commit partially. Each attempt handles up to 10,000 changes to leave room within the shared daily quota. Continue after the next quota reset. Another device can still send offline edits later.

Snapshots use the same Firebase project and account. Keep a separate export in case the project is lost. Downloaded JSON contains unencrypted personal information.

### Optional Google Drive backup

After [operator setup](DRIVE.md), choose **הגדרות וגיבוי → חיבור ל־Google Drive** and authorize the same Google account you use for Lesson Book. Confirm **גיבוי אחרון ב־Drive** and look for `Lesson Book YYYY-MM.json` in My Drive. Signing out or clearing a browser leaves the connection in place. Any synced device can continue it. To stop future copies on all devices, use **ניתוק הגיבוי ב־Drive בכל המכשירים**. Existing files stay in Drive.

Once per active day a visible, online app updates the current month's JSON directly in Drive. Earlier months stay untouched. A closed app runs nothing. Edits after today's copy wait for the next active day. Keep the files private and under their original names. Anyone with access can read student details and payments. A lost Google account could also mean losing access to that user's Drive.

To recover, download the desired month and use **שחזור מקובץ גיבוי** in the working notebook or an empty replacement. The file works without the old Firestore project, Worker or connection. There is no automatic import from Drive. Keep a separate manual copy until you have checked the first upload.

Without a config (`firebase-config.js` is `null`) the app runs in a test mode that keeps data in the browser's localStorage only, with a yellow warning.

### Who can use the notebook

The page is public. Anyone can complete Google sign-in and create a Firebase Authentication record. Firestore checks the verified Google email and Firebase user ID (UID) against the allowlist in `firestore.rules`. Approved accounts can access only their own notebook and snapshots. The check uses the sign-in token and adds no database reads. Removing an account blocks cloud access once the rules take effect. It cannot erase previously downloaded data from an offline device.

To approve someone, have them sign in once. Confirm the email with them and find its UID in Firebase Authentication → Users. Compute the SHA-256 digest of `UID:lowercase-email` locally, with no trailing newline. This PowerShell example keeps both values out of command history.

```powershell
$accountId = Read-Host 'Firebase UID'
$address = Read-Host 'Verified Google email'
$bytes = [Text.Encoding]::UTF8.GetBytes($accountId.Trim() + ':' + $address.Trim().ToLowerInvariant())
([BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($bytes))).Replace('-', '').ToLowerInvariant()
```

Add the resulting string to the list in `owner(uid)` or remove it to revoke access. Never commit raw emails or UIDs. Deploy the rules as described below, then reopen the app. A new UID or changed email requires a new approval.

### Firebase project

Project `lesson-book-yoman` (free Spark plan), Firestore in `me-west1` (Tel Aviv). It was created with the Firebase CLI:

```bash
npx firebase-tools projects:create lesson-book-yoman
npx firebase-tools apps:create WEB lesson-book
npx firebase-tools deploy --only firestore:rules   # also creates the database from firebase.json
```

Google sign-in has to be turned on in the console (the CLI cannot create the OAuth client): **Authentication → Sign-in method → Google → Enable**, then **Settings → Authorized domains → Add** `dylan-grinboju.github.io`.

**Deploy the new rules before publishing the client.** The GitHub Pages release does not deploy rules. Run `npx firebase-tools deploy --only firestore:rules` against the intended project. Deploying an older rules file can reopen access. No billing change or new service is needed.

Snapshot metadata lives in `snapshots/{uid}/entries/{id}` with gzip bytes in its `parts` subcollection, outside the writable notebook. Rules disallow updates and early deletion. Each atomic upload supports up to ten 768 KiB parts (7.5 MiB compressed). SHA-256 and the embedded owner and version are checked on recovery. This requires a modern browser with Compression Streams and Web Crypto.

The app reuses its existing listeners. When the date changes while it stays open, it re-attaches them once, so the new day's snapshot holds data confirmed by the server. After more than 30 minutes offline that reads each record once, the same as reopening the app. A same-day reopen costs one additional document read. Within the same session, edits do not repeat that check. A new snapshot reads today's key, up to 64 small history records and the saved metadata, and writes one header plus one document per part. Pruning deletes at most six expired snapshots per save. Rollback checks each changed record in transactions of up to 200 before writing. Firestore's [shared free quotas](https://firebase.google.com/docs/firestore/pricing) also cover reconnects, other devices and imports.

The web config values are public identifiers, not secrets; the rules are what protect the data.

## Code

Plain HTML, CSS and JavaScript, no build step. The Firebase SDK loads from Google's CDN.

| File | Purpose |
| --- | --- |
| `index.html`, `style.css` | Page shell and styles (RTL, light and dark) |
| `app.js` | Screens, actions and undo |
| `logic.js` | Dates, week layout, month and income totals (pure, tested) |
| `store.js` | Storage: localStorage test mode or Firestore with offline cache |
| `snapshots.js` | Compressed snapshots, retention, comparison and rollback |
| `drive.js`, `drive-files.js`, `drive.html`, `drive-auth.js`, `_worker/` | Account-wide scheduling, direct Drive uploads, consent and OAuth renewal |
| `firebase-config.js` | Firebase web config, `null` for test mode |
| `firestore.rules`, `firebase.json`, `.firebaserc` | Firestore security rules and CLI project settings |
| `sw.js`, `manifest.webmanifest`, `icons/` | Install to home screen and offline loading |

```bash
npm test                          # logic tests (node --test)
python -m http.server 8000        # then open http://localhost:8000
```

For the optional integration test, start a local Firestore emulator with project ID `demo-lesson-book` and this checkout's rules. Make the Node package `firebase@13.4.0` available locally or via `NODE_PATH`, set `LESSON_BOOK_EMULATOR_PORT` to the emulator port and run `node --test`. The test uses synthetic records and connects only to loopback.

Deployed with GitHub Pages from `main` at <https://dylan-grinboju.github.io/lesson-book/>. The service worker loads app files network-first, so a push reaches the phone the next time the app opens online. Add any new file to `SHELL` in `sw.js`.
