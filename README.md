# Arcade floor

Staff run consoles. Owners watch the floor live from anywhere. You manage many arcades.

Money is in Kenyan shillings. Customers pay Cash or M-Pesa.

## What each person sees

- **Staff** open the Floor: start a console, add games, stop, take payment, cancel, close the cash drawer.
- **Owners** land on **Live**: which consoles are playing, waiting for payment, or idle, how long each has run, the running bill, who started it, and today's cash, M-Pesa, and open bills. The picture refreshes on its own. Report, Staff, and Prices stay on the other tabs. Floor is there if the owner needs to help at the counter.
- **Admin** adds arcades, pauses a shop, and resets an owner password.

## Try it on your computer

Needs Node 18 or newer.

    cd test
    npm install
    node dev-server.mjs

Open http://localhost:8790. Leave shop code empty, name `sulmon`, password `admin-password-1`. Add an arcade, then sign out and sign in as its owner.

Practice records vanish when you stop the server.

## Put it online

1. Make a Supabase account. New project, region closest to Kenya.
2. Open SQL Editor, paste all of `db/schema.sql`, press Run.
3. Run the two commented lines at the bottom of that file, with your own long password.
4. In Project Settings, API, copy the project URL and the publishable (anon) key into `web/config.js`.
   Never put the service_role or secret key there.
5. Make a Cloudflare account. Workers & Pages, create, upload the `web` folder. No build step.
6. Open the address Cloudflare gives you. Sign in as admin and add your first arcade.

The current live site is https://arcade-floor.pages.dev and already uses Supabase project `agalvdfpxdbbixgfvwiy`. That database already ran the first schema. For later database changes, apply the next file in `db/migrations/` — do not paste `schema.sql` again. See `AGENTS.md`.

## Before a paying arcade relies on it

- Move Supabase to the paid plan, for daily backups and no pausing.
- Do one full practice day on the real site.

## Check the safety rules after any change

    cd test && node db.test.mjs && node migrate.test.mjs

## Not built yet

Working without internet, automatic M-Pesa checking, weekly earning tip, collecting your monthly fee.

Coding agents should read `AGENTS.md` first.
