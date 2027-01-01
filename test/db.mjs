// A real Postgres running inside Node, loaded with schema.sql.
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { readFileSync } from 'node:fs';

export async function makeDb() {
  const db = new PGlite({ extensions: { pgcrypto } });
  await db.exec('create role anon; create role authenticated; grant usage on schema public to anon;');
  await db.exec(readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8'));
  await db.exec(`insert into app.people(name,role,secret) values ('sulmon','admin', extensions.crypt('admin-password-1', extensions.gen_salt('bf')))`);
  // Call a function exactly as a stranger on the internet would: as role "anon".
  let queue = Promise.resolve();
  const rpc = (fn, args = {}) => {
    const run = async () => {
      if (!/^[a-z_]+$/.test(fn) || Object.keys(args).some(k => !/^p_[a-z_]+$/.test(k))) throw new Error('bad call');
      const keys = Object.keys(args);
      await db.exec('set role anon');
      try {
        const r = await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(',')}) as out`, keys.map(k => args[k]));
        return r.rows[0].out;
      } finally { await db.exec('reset role'); }
    };
    const result = queue.then(run, run);
    queue = result.catch(() => {});
    return result;
  };
  return { db, rpc };
}
