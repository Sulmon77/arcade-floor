# AGENTS.md

Arcade floor is a Kenya arcade operations app. Staff run consoles. Owners watch the floor live and read reports. A platform admin manages many arcades. Money is Kenyan shillings. Payment is Cash or M-Pesa (staff type the 10-character code; nothing checks Safaricom automatically).

This file is the map for coding agents. Keep it accurate when you change the product.

## Architecture

- **Frontend:** static files in `web/`. No build step. Upload that folder to Cloudflare Pages as-is.
- **Backend:** Supabase Postgres. The browser calls PostgREST RPC: `POST {CONFIG.url}/rest/v1/rpc/{fn}` with header `apikey: {CONFIG.key}` and a JSON body of named arguments (`p_token`, `p_console`, …).
- **Auth:** custom. `login` returns a random token. The browser stores `{token, role, name}` in `localStorage` key `arcade-me`. There is no Supabase Auth and no JWT user. Every later RPC takes `p_token`. Tokens are stored hashed (`sha256`) in `app.tokens`. Staff tokens last 14 hours; owner and admin last 7 days.
- **Practice server:** `test/dev-server.mjs` serves `web/` and runs the same RPCs against PGlite. Practice `config.js` is `{url:'', key:'practice'}` so calls stay on localhost.

Do not add a bundler, framework, or service worker unless the product owner asks. Do not put secrets in `web/`.

## File map

| Path | Role |
|---|---|
| `web/index.html` | Page shell: header, nav, view, dialog, toast |
| `web/styles.css` | Dark arcade UI |
| `web/app.js` | All UI logic, RPC calls, 3s polling on Live and Floor |
| `web/favicon.svg` | Tab icon |
| `web/config.js` | **Only** place for Supabase URL and publishable key |
| `db/schema.sql` | Full current schema for a **fresh** install |
| `db/migrations/0002_owner_live.sql` | Forward migration for production (already has `initial_schema`) |
| `db/migrations/README.md` | Migration naming and apply order |
| `test/db.mjs` | PGlite helper; calls RPCs as role `anon` |
| `test/db.test.mjs` | Safety, money, roles, live monitor |
| `test/migrate.test.mjs` | Applies `0002` on top of the original schema fixture |
| `test/fixtures/initial_schema.sql` | Copy of the schema already applied in production |
| `test/dev-server.mjs` | Local practice server on `127.0.0.1:8790` |
| `README.md` | Human setup and deploy notes |

## Data model (`app` schema, private)

Tables are in schema `app`. RLS is on. `anon` / `authenticated` have no table grants. The internet cannot `SELECT` these tables.

- **arcades** — `id`, `code` (`^[a-z0-9-]{3,20}$`), `name`, `consoles` (1–40), `round_to` (1, 5, or 10), `paused`
- **people** — `arcade_id` (null only for admin), `name`, `role` (`admin`/`owner`/`staff`), `secret` (bcrypt), `active`, `fails`, `locked_until`. Unique `(coalesce(arcade_id,0), lower(name))`
- **tokens** — `hash`, `person_id`, `expires`
- **prices** — per arcade: `name`, `game` (KSh per game), `hour` (KSh per hour). At least one of game/hour must be > 0. `active` false retires a price
- **plays** — one session. Snapshot of price and `round_to` at start. `games` / `removed`. `started`, `stopped` (waiting for payment), `closed` (paid or cancelled). `amount`, `pay`, `code`, `cancel_reason`, `corrected`. `started_by`, `closed_by`. Unique open play per `(arcade_id, console)`. Unique M-Pesa `code` per arcade
- **closings** — cash drawer counts: `counted`, `expected`
- **events** — append-only action log

Bill: `ceil((hour * seconds/3600 + game * games) / round_to) * round_to`, never negative. Hourly time uses `stopped` if set, else `now()`.

## Security invariants

1. Records cannot be erased. Triggers on `plays` (delete), `events` (delete/update), `closings` (delete/update) raise `Records cannot be erased`.
2. All app access is through `public` security-definer RPCs that call `app.who(token, roles)`.
3. Helpers and tables stay in `app`. `revoke all` from `public`. Only listed RPCs are granted to `anon` and `authenticated`.
4. Never put the Supabase **service_role** or **secret** key in `web/config.js` or any frontend file. The publishable/anon key is public by design; safety is the RPC checks.
5. A token only works for an **active** person. Blocking staff, changing a PIN, or resetting an owner password deletes that person's tokens.
6. Five wrong secrets lock the account for 15 minutes. `login` returns `{error}` instead of raising, so the fail counter can commit.
7. An owner or staff member only sees and mutates their own `arcade_id`. Cross-arcade ids must fail.
8. Staff cannot read reports, live totals, prices admin, or staff admin. Admin cannot call arcade floor RPCs.
9. Paused arcades cannot start new plays.
10. Corrections keep the original `amount` and write `corrected`. Cancels keep the bill on the row and log the reason.

If you add a table, enable RLS, revoke grants, add a no-erase trigger if the row is a business record, and expose only a checked RPC.

## RPC reference

PostgREST argument names must match. Void functions return empty. JSON functions return objects/arrays as below.

### Anyone

**`login(p_arcade text, p_name text, p_secret text) → jsonb`**
Empty `p_arcade` means platform admin. Returns `{token, role, name}` or `{error}`.

**`logout(p_token text) → void`**
Deletes that token hash.

### Owner and staff

**`floor(p_token) → jsonb`**
`{arcade, consoles, paused, round_to, prices:[{id,name,game,hour}], open:[{id,console,name,per_game,games,stopped,bill,seconds,by}]}`

**`start_play(p_token, p_console int, p_price bigint) → void`**
Fails if paused, bad console, inactive/foreign price, or console already open.

**`add_game(p_token, p_play bigint, p_step int) → void`**
`p_step` is `1` or `-1`. Only while playing a per-game price. Removing a game writes an event.

**`stop_play(p_token, p_play bigint, p_stop boolean) → void`**
`true` sets `stopped`. `false` resumes and shifts `started` forward by the pause.

**`pay_play(p_token, p_play bigint, p_how text, p_code text) → void`**
Must be stopped first. `p_how` is `Cash` or `M-Pesa`. M-Pesa code: 10 alphanumeric chars, unique per arcade.

**`cancel_play(p_token, p_play bigint, p_reason text) → void`**
Reason at least 3 characters. Logs the cancel.

**`close_cash(p_token, p_counted int) → void`**
Staff are not shown `expected`. Expected is cash sales since the last closing, using `corrected` when set.

### Owner only

**`live(p_token) → jsonb`**
Watch snapshot for the owner home screen:
`{arcade, consoles, paused, round_to, playing, waiting, busy, idle, pending, today:{cash,mpesa,sessions}, open:[same as floor], recent:[{closed,console,name,amount,pay,cancelled,staff}]}`
Today is the Africa/Nairobi calendar day. `pending` is the sum of open bills. `recent` is up to 8 closed sessions today.

**`report(p_token, p_days int) → jsonb`**
`p_days` clamped 1–366. Window starts at Nairobi midnight. Returns cash, mpesa, by_console, by_price, by_hour, by_staff, plays (limit 200), closings, events (limit 200), people (staff id/name/active). Play `flag` is true when a per-game session ran longer than `games*12+15` minutes.

**`correct_play(p_token, p_play bigint, p_amount int, p_reason text) → void`**
Closed, not cancelled. Sets `corrected`.

**`set_shop(p_token, p_consoles int, p_round int) → void`**

**`save_price(p_token, p_id bigint, p_name text, p_game int, p_hour int, p_active boolean) → void`**
`p_id` null inserts. `p_active` false retires.

**`save_staff(p_token, p_id bigint, p_name text, p_pin text, p_active boolean) → void`**
`p_id` null inserts (PIN required). Blank PIN keeps the old one. Any update signs that staff member out.

### Admin only

**`admin_list(p_token) → jsonb`**
Array of `{id, code, name, consoles, paused, last_play}`

**`admin_add(p_token, p_code, p_name, p_consoles, p_owner, p_password) → void`**
Creates arcade + owner. Owner password ≥ 10 chars.

**`admin_pause(p_token, p_arcade bigint, p_paused boolean) → void`**

**`admin_reset_owner(p_token, p_arcade bigint, p_password text) → void`**
Signs the owner out.

## UI roles

- **Admin:** Arcades list, pause, reset owner password, add arcade.
- **Owner home is Live:** watch-only. Polls `live` every 3s. Shows playing / waiting / idle, running time and bill, who started the session, today cash vs M-Pesa, open pending value.
- **Owner Floor:** same operational controls as staff, for when the owner is at the counter.
- **Owner Report / Staff / Prices:** unchanged jobs, restyled.
- **Staff:** Floor only. Large tap targets. Start, add/remove game, stop, pay, cancel, close cash drawer.

Live updates use RPC polling. Supabase Realtime is a poor fit: tables are private and there is no Supabase Auth session.

## Run locally and test

Needs Node 18+.

```
cd test
npm install
node db.test.mjs
node migrate.test.mjs
node dev-server.mjs
```

Open http://localhost:8790. Admin: empty shop code, name `sulmon`, password `admin-password-1`. Add an arcade, sign out, sign in as its owner.

`test/db.mjs` loads `db/schema.sql` (fresh install). `test/migrate.test.mjs` loads the original fixture, then `0002_owner_live.sql`.

After any schema or RPC change, both test files must pass. Add checks for new refusals and new return fields.

## Deploy database changes

Production Supabase project ref: `agalvdfpxdbbixgfvwiy`.
Migration `initial_schema` is **already applied**. Do **not** paste `db/schema.sql` again on that project.

1. Add `db/migrations/NNNN_short_name.sql` (next number). Forward-only. Prefer `create or replace` and `if not exists`.
2. Copy the same end state into `db/schema.sql` so a new project still installs in one run.
3. Update `test/fixtures` only when you intentionally freeze a new baseline. Until then, keep the original fixture and add a migrate test that applies every file after `initial_schema`.
4. In the Supabase SQL editor, run the new migration file.
5. Re-run the safety tests locally first.

Current production follow-up: apply `db/migrations/0002_owner_live.sql`.

Fresh install (new Supabase project): run `db/schema.sql` once, then the two commented admin-insert lines at the bottom with a real password.

## Deploy the web folder

Cloudflare Pages project: upload the `web/` directory as-is (no build command, output = that folder). Live site: https://arcade-floor.pages.dev

`web/config.js` already has the production URL and publishable key. Leave those values unless the Supabase project changes. Never commit a service key.

The practice server replaces `config.js` at runtime; it does not edit the file.

## Conventions

- Vanilla HTML/CSS/JS. Escape text with the existing `esc()` helper before putting it in HTML.
- RPC names and `p_*` arguments stay snake_case to match Postgres.
- User-facing money is `KSh` with `en-KE` grouping.
- Keep `web/config.js` as the only config file.
- UI copy stays plain English, short enough for a busy counter.
- Do not weaken lockout, token checks, arcade isolation, or no-erase triggers to make a feature easier.

## Known gaps / roadmap

From the product README, still not built:

- Working without internet
- Automatic M-Pesa checking
- Weekly earning tip
- Collecting the platform monthly fee

Also true today:

- No password-reset email; admin resets owner passwords; owner resets staff PINs
- M-Pesa codes are typed by staff and only checked for shape and reuse
- Practice data lives in memory and vanishes when the dev server stops
- Owner live view is poll-based (about 3 seconds), not push
