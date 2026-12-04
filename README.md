# Kava Grove Rewards

A kava-bar community and rewards app built with Expo and TypeScript, backed by
a TypeScript REST API and PostgreSQL. Members can explore kava, tea, and
island-inspired bites, join community events, and earn rewards.

## Run locally

Requirements: Node.js 26.13.1 LTS (pinned in `.node-version`), npm, and Docker
Desktop (or another PostgreSQL 16+ instance). For fnm in PowerShell, initialize
its shell integration once in `$PROFILE`:

```powershell
fnm env --use-on-cd --shell powershell | Out-String | Invoke-Expression
```

Restart the terminal, then run `fnm install` and `fnm use` from the repository
root. Verify the selected runtime with `node --version`.

1. Start PostgreSQL from the repository root:

   ```sh
   docker compose -f server/compose.yaml up -d
   ```

2. Configure and start the API:

   ```sh
   Copy-Item server/.env.example server/.env
   npm ci --prefix server
   npm run migrate --prefix server
   npm run dev --prefix server
   ```

   The API listens on port 3000. In development, verification and password-reset
   codes are printed in the API console. Configure SMTP for delivery by email.

3. Configure the app's API URL by copying `.env.example` to `.env`. For a physical
   phone, replace `localhost` with the development computer's LAN IP address.
   The phone and computer must be on the same network.

4. Start the app:

   ```sh
   npm ci
   npm start
   ```

   Open the app with Expo Go, or run `npm run android`, `npm run ios` (requires
   macOS), or `npm run web`.

To stop the local database, run
`docker compose -f server/compose.yaml down`. Its data remains in a named Docker
volume.

## Configure native social sign-in

Google sign-in is available on iOS and Android. Apple sign-in is available on
iOS only. Provider sign-in requires a development or release native build; the
configured callback and provider app identifiers are not supported by the
current Expo Go setup. Use `npx expo run:android` for a local Android build or
an EAS development build; local iOS builds require macOS.

1. Register the configured iOS bundle identifier and Android application ID
   (`com.greenfork.rewards` by default) in the Google and Apple developer
   consoles. For Android Google OAuth, also register the signing certificate
   fingerprints used by your development and release builds.
   Google AuthSession returns to the native URI
   `com.greenfork.rewards:/oauthredirect` with the default identifiers.
2. Set `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID` and
   `EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID` in the app `.env` to the corresponding
   Google OAuth client IDs. Set `GOOGLE_CLIENT_IDS` in `server/.env` to the
   comma-separated same IDs so the API can validate the token audience.
3. Enable Sign in with Apple for the iOS app identifier and set
   `APPLE_BUNDLE_ID` in `server/.env` to that exact identifier. The Expo config
   enables the iOS capability and native callback scheme.
4. Rebuild the native app after changing identifiers or provider capabilities.
   Never place a provider client secret in the app. The API validates provider
   signatures, issuer, audience, expiry, and one-time nonce before creating or
   linking a member account; provider tokens are not stored.

## Notifications

- Members have a persisted in-app inbox, unread/read state, category controls,
  push-delivery preferences, and configurable RSVP reminders. Categories are on
  by default; reminders default to 24 hours before an event. Options are Off,
  24 hours, 1 hour, or 24 hours plus 1 hour.
- General event, RSVP, reward, and announcement notifications use the inbox and
  Expo push only; verification and password-reset emails remain separate.
  Push permission is requested after an RSVP or from Settings. The inbox works
  on web, but remote push registration is limited to iOS and Android.
- For native push, configure an EAS project ID and its APNs/FCM credentials,
  then build and test with a development or release build. Expo Go/web should
  not be used to validate production push delivery. The client obtains an Expo
  push token and registers it with the authenticated API. Optionally set
  `EXPO_ACCESS_TOKEN` in `server/.env` to authenticate requests to Expo; keep
  this server-only secret out of the app.
- The server stores feed entries and push work in PostgreSQL. A database-backed
  worker processes RSVP reminders, retries failed push submissions, checks
  Expo receipts, and deactivates invalid tokens. Feed entries expire after 90
  days. Staff and admins can publish announcements to all members or attendees
  of a selected event occurrence from Staff → Announcements.
- Apply the new database migration with `npm run migrate --prefix server`.

## Event ideas and voting

- Signed-in members, staff, and admins can submit ideas from Events → Ideas.
  Staff and admins review submissions and can publish or reject them. Only
  published ideas appear on the voting board.
- Each account can cast one vote per idea and may remove or recast it while
  voting is open. The board shows aggregate counts only; voter identities are
  private. Staff can close voting, after which the final count remains visible.
- Voting does not create an event automatically. Staff schedule selected ideas
  separately through the existing event-management tools.
- Run `npm run migrate --prefix server` to apply migration `008_event_ideas.sql`.

## Event check-ins and badges

- Staff and admins can issue a short-lived check-in QR from Staff → Check-ins.
  The code is valid for two minutes and can be issued from 30 minutes before an
  event until six hours after it starts. Refreshing a code revokes the previous
  one for that event occurrence.
- Members scan the code from Rewards. A member can check in once per event
  occurrence, without needing an RSVP. The event's configured attendance-point
  award (10 by default, from 0 to 10,000) is recorded in the points ledger.
- The badge collection includes first attendance, 5 and 10 check-ins, attending
  three distinct event types, having an idea published for voting, check-ins in
  three consecutive Monday-start weeks or calendar months (Eastern time), and
  voting on five distinct ideas that have been published. Streak progress is
  based on the latest consecutive check-in periods.
- Apply migrations `010_event_checkins_badges.sql` and
  `011_continuous_engagement_badges.sql` with
  `npm run migrate --prefix server` before using check-ins and badges.

## Validate

```sh
npx tsc --noEmit
npx expo export --platform web
npm run typecheck --prefix server
npm test --prefix server
npm run test:postgres --prefix server
npm run build --prefix server
```

The backend unit tests use an in-memory store. To run the PostgreSQL integration
test, set `TEST_DATABASE_URL` to the local database connection string and run the
migration first with `npm run migrate --prefix server`.

## Architecture and production notes

- Appearance follows the device setting by default. Users can choose System,
  Light, or Dark in the Settings tab; manual choices persist on the device. The
  shared brand green is `#07702D`, sampled from the provided reference.
- Settings displays the signed-in account name and email, notification
  preferences, and the System/Light/Dark appearance control. Profile editing
  and sign-in method management are not available yet.
- The app sends registration, email/password and social sign-in, email
  verification, password reset, session, reward-list, and redemption requests
  to the API.
- PostgreSQL stores account records, optional Argon2id password hashes,
  Google/Apple identity mappings, hashed session and OAuth nonce values, email
  action-token hashes, redemptions, and the points ledger.
- Native refresh tokens are stored with Expo SecureStore. Web refresh tokens are
  sent in an HTTP-only cookie; serve the production app and API over HTTPS.
- Reward balances and redemption eligibility are calculated by the server.
  New accounts begin with zero points. Purchase and administrative point-credit
  workflows are not implemented yet.
- Staff and admin access is assigned to existing accounts only. Members can
  browse upcoming events in a list paginated five at a time or in a monthly
  calendar. The list shows only the next upcoming occurrence of each recurring
  series; the calendar continues to show every occurrence in the selected month.
  Past events remain viewable from the calendar, but RSVPs close when an
  occurrence starts. Members RSVP separately to each one-time or recurring
  event occurrence. Staff and admins can create, edit, and archive events,
  including weekly and monthly series with an optional end date; event times
  use America/New_York and follow
  daylight-saving changes. The start time and recurrence can be changed before
  participants register. After RSVPs or bracket guests exist, archive the
  series and create a replacement to reschedule it. Staff can also search
  accounts, view attendee names and RSVP times, and review points reports.
  Admins additionally manage rewards and assign roles. Point adjustment and
  account suspension are not available.
- Staff and admins can enable tournament brackets per event series; the setting
  defaults off, except Pool-tagged events, which always have a bracket. For
  enabled series, each occurrence accepts member RSVPs and staff-entered
  guest players until its scheduled start, regardless of the series-wide RSVP
  toggle. Guests count toward capacity and the bracket roster. A server-side
  sweep, with request-time catch-up, freezes the roster and randomizes the
  single-elimination bracket at that cutoff. Finalization is transaction-locked
  and idempotent, so restarts and concurrent requests do not create duplicate
  draws.
- Apply migration `012_pool_event_brackets.sql` with
  `npm run migrate --prefix server` to enable brackets for existing Pool-tagged
  event series.
- Members open a tournament bracket from its event card; no dedicated Bracket
  tab is shown. Before the cutoff, the preview uses the registered participant
  count to show the expected single-elimination shape with generic entry labels;
  entrant names and matchups remain hidden. Staff and admins can add or remove
  guest names before the cutoff. The actual draw randomizes the entrants when
  RSVPs close at the event start. Once drawn, the active bracket remains visible
  until 2:00 AM Eastern on the following calendar day. Staff can correct a result
  during that window by selecting the other player; dependent later matches are
  reset as needed. Guest players use stable entrant IDs and can advance through
  matches without app accounts.
- To provision the first admin, connect to PostgreSQL with an authorized
  database administrator and promote a verified account:

  ```sql
  UPDATE users
  SET role = 'admin'
  WHERE email = lower('admin@example.com')
    AND email_verified_at IS NOT NULL
  RETURNING id, email, role;
  ```

  Confirm that exactly one intended account was updated, then provision at
  least one additional admin to avoid lockout. Do not expose role assignment
  through public registration.   Event-management changes by staff or admins, role changes, and other
  privileged writes are recorded in `admin_audit_log`.
- Local prototype accounts are not migrated; users register through the API.
- Development Compose credentials and the development token-hash secret are for
  local use only. Production must use managed PostgreSQL, HTTPS, a strong
  randomly generated `TOKEN_HASH_SECRET`, configured SMTP credentials, and
  deployment-specific `API_ORIGINS` and `EXPO_PUBLIC_API_URL`. Do not expose
  development codes or secrets in production logs.

See [server/.env.example](./server/.env.example) for API configuration and
[.env.example](./.env.example) for the app API URL.
