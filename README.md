# Arcade floor

Staff run consoles. Owners watch from anywhere. You manage many arcades.

## Try it on your computer
Needs Node 18 or newer.

    cd test
    npm install
    node dev-server.mjs

Open http://localhost:8790. Leave shop code empty, name `sulmon`, password `admin-password-1`. Add an arcade, then sign out and sign in as its owner.
Practice records vanish when you stop the server.

## Put it online
1. Make a Supabase account (the database). New project, region closest to Kenya.
2. Open SQL Editor, paste all of `db/schema.sql`, press Run.
3. Run the two commented lines at the bottom of that file, with your own long password.
4. In Project Settings, API, copy the project URL and the publishable (anon) key into `web/config.js`.
   Never put the service_role or secret key there.
5. Make a Cloudflare account. Workers & Pages, create, upload the `web` folder.
6. Open the address Cloudflare gives you. Sign in as admin and add your first arcade.

## Before a paying arcade relies on it
- Move Supabase to the paid plan, for daily backups and no pausing.
- Do one full practice day on the real site.

## Check the safety rules after any change
    cd test && node db.test.mjs

## Not built yet
Working without internet, automatic M-Pesa checking, weekly earning tip, collecting your monthly fee.
