# Google Drive operator guide

The public configuration points to the Lesson Book Worker. Each user must opt in after this version is published on GitHub Pages. Firebase sync, automatic snapshots and manual JSON work independently. No scheduled PC task, GitHub data backup, Cloudflare database or server-side notebook export is involved.

## Setup and redeployment

1. In [Google Cloud](https://console.cloud.google.com/apis/library/drive.googleapis.com?project=lesson-book-yoman), select the Lesson Book project and enable the Drive API. Use the no-cost Standard tier. In Google Auth Platform, configure the app's branding, support contact and audience, and add only the [drive.file scope](https://developers.google.com/workspace/drive/api/guides/api-specific-auth) for backups. This scope covers files created with the app or specifically opened/shared with it. Leave the Firebase sign-in client unchanged.
2. Create a separate **Web application** OAuth client for Lesson Book Drive. The JavaScript origin is `https://dylan-grinboju.github.io`. Register the exact redirect `https://dylan-grinboju.github.io/lesson-book/drive.html`. Confirm that this callback is published on Pages before connecting. Complete any domain or branding verification Google requests. For an External project confirm **Audience → In production** with the owner. [Testing expires Drive access after seven days](https://support.google.com/cloud/answer/15549945). Production still allows revocation and [expiration](https://developers.google.com/identity/protocols/oauth2#expiration).
3. In `_worker/wrangler.jsonc` set the public `DRIVE_CLIENT_ID` and, only after the production check, `DRIVE_PRODUCTION` to true. Check `APP_URL` including its trailing slash and the Firebase `PROJECT_ID`. With the intended free Cloudflare account selected, run the following from the repository root. Enter the secret only into Wrangler's hidden prompt. The first deployment rejects exchanges until the secret exists.

```sh
npx wrangler deploy --dry-run --config _worker/wrangler.jsonc
npx wrangler deploy --config _worker/wrangler.jsonc
npx wrangler secret put DRIVE_CLIENT_SECRET --config _worker/wrangler.jsonc
```

4. Verify the Worker URL and ownership. In `firebase-config.js`, set `driveConfig.clientId` to the same public ID and `driveConfig.endpoint` to the deployed HTTPS Worker URL ending in `/access`. Publish the public config via PR. The endpoint receives Firebase ID tokens. Never use a third-party endpoint. Keep secrets, tokens, real exports and OAuth callback URLs containing codes out of logs, chat and Git.
5. Each approved user opts in through [settings](README.md#optional-google-drive-backup). Check the date, file privacy and restore format. Test reopening on a second device and verify a changed file on another active day and again after day seven. A simulated Google response cannot confirm the production consent setup or renewal.

## Operation and recovery

- The browser uses an isolated popup with state and PKCE. The Worker sends the caller's Firebase ID token to [Firestore's REST API](https://firebase.google.com/docs/firestore/use-rest-api) for one owner-authorized document at `users/{uid}/private/drive`. Existing rules enforce the same UID, Google provider, verified email and allowlist. No rules change or service account is needed. Keep that document outside the four notebook collections.
- The Worker exchanges the code or renews the stored permission. Firestore holds an AES-GCM encrypted refresh token bound to the app URL, project, OAuth client and UID, plus file and scheduling state. The Worker derives the key from the client secret. Rotating it requires reconnecting. The browser checks the Drive email against the signed-in user before saving the permission and on renewal. Only the browser sends JSON to Drive. The file itself is readable by anyone granted access.
- One device claims a five-minute reservation. The app [pre-generates the file ID](https://developers.google.com/workspace/drive/api/guides/create-file) before creation, checks ownership, name and sharing, rechecks the reservation before sending bytes and verifies the returned SHA-256. An interrupted upload can be retried safely. Transient errors allow three automatic attempts per active day with five-minute and one-hour delays. An expired grant requires reconnecting. Check settings if the header warns about Drive. No notifications run while all devices are closed.
- Restore a missing file from trash or correct its sharing or name before reconnecting. A missing file can be recreated on reconnect. Ambiguous matches stop the upload. Avoid editing files in Drive. A new day can overwrite changes in the current month's file. The app never prunes older months. Download a copy before troubleshooting.
- Disconnect removes the shared permission from Firestore. A request already sent may finish. To revoke Google's grant too, use [Google account connections](https://myaccount.google.com/connections) and check any impact on sign-in. To suspend the integration globally, disable the Worker and clear both public config values. Check existing Drive files separately. Rollback does not delete them.

## Incremental usage

Measured with synthetic data in `drive.test.js`. These are application-level document operations, including the Worker's authorization read. Add server listener delivery and transaction contention separately. With the feature disabled all entries are zero. With it enabled the single document listener costs one initial read per synced browser, even before opt-in.

| Action | Reads | Writes | Worker POSTs | Drive requests |
| --- | ---: | ---: | ---: | ---: |
| First open, connect and create the first copy | 8 | 4 | 2 | 6 |
| Same-day reopen on another device | 1 | 0 | 0 | 0 |
| Same-session repeat, edit or import after success | 0 | 0 | 0 | 0 |
| Next active day, existing monthly file | 4 | 2 | 1 | 4 |
| First copy of another month | 5 | 3 | 1 | 5 |
| Retry after lost create response, one device | 3 | 2 | 1 | 2 |

The two-device lost-response test used 11 reads and 5 writes total including two listener starts and one losing claim. Only one 5,791,392-byte file was sent for 24,280 synthetic records. At that size 12 monthly files total about 70 MB before Drive revision storage. Real sizes vary. Each upload uses one [resumable session](https://developers.google.com/workspace/drive/api/guides/manage-uploads) and a single PUT. Interrupted transfers restart. No notebook reread, collection scan, custom index, trigger, counter or telemetry write is added. The one small state document per connected user uses default Firestore indexing. Each transaction reads one document and commits at most one mutation. Each uses up to three attempts. A rotated Google refresh token adds one transaction.

For two accounts with one open device each, an ordinary update day budgets 14 reads including cold opens and one listener delivery per write, four writes and two Worker POSTs. A conservative busy-day scenario uses three devices per account, ten cold opens per device, three attempts per account, two losing devices per attempt and token rotation every attempt. Allow 60 initial reads, up to 20 reads per attempt (four winning transactions and two losing claims with three tries each, authorization and final check), and up to 72 listener deliveries for 24 writes. Reserve 300 reads and 24 writes for that scenario. Manual retries, connection changes and repeated outages add work. Watch for reconnects after 30 minutes offline. Existing notebook reads and imports dominate shared usage. Two full 24,280-record cold loads alone use 48,560 reads. Avoid concurrent large restores and repeated cold loads near the quota.

[Firestore's free quota](https://firebase.google.com/docs/firestore/pricing) includes 50,000 reads and 20,000 writes per day with 1 GiB stored. [Workers Free](https://developers.cloudflare.com/workers/platform/limits/) shares 100,000 requests per day and allows 10 ms of CPU per request. Include browser preflights. Six attempted backups mean at most twelve Worker requests and thirty Drive calls, plus token exchanges and any separate user actions. Check [Drive quotas](https://developers.google.com/workspace/drive/api/guides/limits) and each user's available storage. Actual production CPU, quota headroom, index storage, listener billing and provider retries were not measured.
