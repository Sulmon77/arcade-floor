// Prove 0002 applies on top of the schema already running in production.
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { readFileSync } from 'node:fs';

let passed = 0, failed = 0;
const check = (name, ok) => { ok ? passed++ : failed++; console.log(ok ? 'ok  ' : 'FAIL', name); };

const db = new PGlite({ extensions: { pgcrypto } });
await db.exec('create role anon; create role authenticated; grant usage on schema public to anon;');
await db.exec(readFileSync(new URL('./fixtures/initial_schema.sql', import.meta.url), 'utf8'));
await db.exec(`insert into app.people(name,role,secret) values ('sulmon','admin', extensions.crypt('admin-password-1', extensions.gen_salt('bf')))`);

const rpc = async (fn, args = {}) => {
  const keys = Object.keys(args);
  await db.exec('set role anon');
  try {
    const r = await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(',')}) as out`, keys.map(k => args[k]));
    return r.rows[0].out;
  } finally { await db.exec('reset role'); }
};

let missing = false;
try { await rpc('live', { p_token: 'x' }); } catch (e) { missing = /live|function|does not exist/i.test(e.message); }
check('production starting schema has no live function yet', missing);

await db.exec(readFileSync(new URL('../db/migrations/0002_owner_live.sql', import.meta.url), 'utf8'));
await db.exec(readFileSync(new URL('../db/migrations/0002_owner_live.sql', import.meta.url), 'utf8'));
check('0002 can be applied twice', true);

const admin = (await rpc('login', { p_arcade: '', p_name: 'sulmon', p_secret: 'admin-password-1' })).token;
await rpc('admin_add', { p_token: admin, p_code: 'alpha', p_name: 'alpha', p_consoles: 3, p_owner: 'amina', p_password: 'owner-password-1' });
const owner = (await rpc('login', { p_arcade: 'alpha', p_name: 'amina', p_secret: 'owner-password-1' })).token;
const live = await rpc('live', { p_token: owner });
check('after 0002 the owner can read live status', live.arcade === 'alpha' && live.consoles === 3 && live.idle === 3 && live.today.cash === 0);
check('after 0002 floor returns round_to', (await rpc('floor', { p_token: owner })).round_to === 10);

await db.exec('set role anon');
try { await db.query('select * from app.plays'); check('tables stay private after 0002', false); }
catch { check('tables stay private after 0002', true); }
await db.exec('reset role');

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
