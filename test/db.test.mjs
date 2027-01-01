import { makeDb } from './db.mjs';
const { db, rpc } = await makeDb();
let passed = 0, failed = 0;
const check = (name, ok) => { ok ? passed++ : failed++; console.log(ok ? 'ok  ' : 'FAIL', name); };
const refused = async (name, fn, text) => {
  try { await fn(); check(name, false); } catch (e) { check(name, !text || e.message.includes(text)); if (text && !e.message.includes(text)) console.log('     got:', e.message); }
};
const login = (a, n, s) => rpc('login', { p_arcade: a, p_name: n, p_secret: s });

const admin = (await login('', 'sulmon', 'admin-password-1')).token;
for (const [code, owner] of [['alpha', 'amina'], ['bravo', 'brian']])
  await rpc('admin_add', { p_token: admin, p_code: code, p_name: code, p_consoles: 3, p_owner: owner, p_password: 'owner-password-1' });
const A = (await login('alpha', 'Amina', 'owner-password-1')).token;
const B = (await login('bravo', 'brian', 'owner-password-1')).token;
await rpc('save_staff', { p_token: A, p_id: null, p_name: 'joe', p_pin: '4821', p_active: true });
const S = (await login('alpha', 'joe', '4821')).token;
for (const t of [A, B]) await rpc('save_price', { p_token: t, p_id: null, p_name: 'FC', p_game: 50, p_hour: 0, p_active: true });
const priceA = (await rpc('floor', { p_token: A })).prices[0].id;
const priceB = (await rpc('floor', { p_token: B })).prices[0].id;

// one full sale
await rpc('start_play', { p_token: S, p_console: 1, p_price: priceA });
await refused('a busy console cannot start twice', () => rpc('start_play', { p_token: S, p_console: 1, p_price: priceA }), 'busy');
let play = (await rpc('floor', { p_token: S })).open[0].id;
await rpc('add_game', { p_token: S, p_play: play, p_step: 1 });
await rpc('add_game', { p_token: S, p_play: play, p_step: 1 });
await refused('cannot pay before stopping', () => rpc('pay_play', { p_token: S, p_play: play, p_how: 'Cash', p_code: '' }), 'Stop');
await rpc('stop_play', { p_token: S, p_play: play, p_stop: true });
await rpc('pay_play', { p_token: S, p_play: play, p_how: 'Cash', p_code: '' });

// owner live monitor
let live = await rpc('live', { p_token: A });
check('owner live sees today cash after a sale', live.today.cash === 100 && live.today.mpesa === 0 && live.today.sessions === 1);
check('owner live sees idle consoles after the sale closed', live.busy === 0 && live.idle === 3 && live.playing === 0 && live.waiting === 0);
check('owner live pending is zero when nothing is open', live.pending === 0);
check('floor now returns the shop rounding', (await rpc('floor', { p_token: A })).round_to === 10);
await refused('staff cannot open the live monitor', () => rpc('live', { p_token: S }), 'not allowed');
await refused('admin cannot open an arcade live monitor', () => rpc('live', { p_token: admin }), 'not allowed');
check('other owner live sees no money', (await rpc('live', { p_token: B })).today.cash === 0);

// another arcade cannot see or touch it
check('other owner sees no money', (await rpc('report', { p_token: B, p_days: 1 })).cash === 0);
check('other owner sees no records', (await rpc('report', { p_token: B, p_days: 1 })).plays.length === 0);
await refused('other owner cannot correct it', () => rpc('correct_play', { p_token: B, p_play: play, p_amount: 0, p_reason: 'steal' }));
await rpc('start_play', { p_token: S, p_console: 2, p_price: priceA });
const openA = (await rpc('floor', { p_token: S })).open[0].id;
live = await rpc('live', { p_token: A });
check('owner live sees the busy console, who started it, and a running bill', live.playing === 1 && live.busy === 1 && live.idle === 2 && live.open[0].console === 2 && live.open[0].by === 'joe' && live.open[0].bill >= 0 && live.pending === live.open[0].bill);
await rpc('stop_play', { p_token: S, p_play: openA, p_stop: true });
live = await rpc('live', { p_token: A });
check('owner live sees a console waiting for payment', live.waiting === 1 && live.playing === 0 && live.open[0].stopped === true);
await rpc('stop_play', { p_token: S, p_play: openA, p_stop: false });
await refused('other arcade cannot cancel our session', () => rpc('cancel_play', { p_token: B, p_play: openA, p_reason: 'mischief' }));
await refused('cannot use another arcade price', () => rpc('start_play', { p_token: S, p_console: 3, p_price: priceB }), 'price');
await refused('other owner cannot change our price', () => rpc('save_price', { p_token: B, p_id: priceA, p_name: 'x', p_game: 1, p_hour: 0, p_active: true }));
const joe = (await rpc('report', { p_token: A, p_days: 1 })).people[0].id;
await refused('other owner cannot change our staff', () => rpc('save_staff', { p_token: B, p_id: joe, p_name: '', p_pin: '9999', p_active: false }));

// roles
await refused('staff cannot read reports', () => rpc('report', { p_token: S, p_days: 1 }), 'not allowed');
await refused('staff cannot change prices', () => rpc('save_price', { p_token: S, p_id: priceA, p_name: 'FC', p_game: 1, p_hour: 0, p_active: true }), 'not allowed');
await refused('owner cannot use admin screen', () => rpc('admin_list', { p_token: A }), 'not allowed');
await refused('made-up token is refused', () => rpc('floor', { p_token: 'abc' }), 'sign in');

// the internet cannot reach the tables or helpers
await db.exec('set role anon');
for (const q of ['select * from app.people', 'select * from app.plays', "select app.who('x','{owner}')"]) {
  try { await db.query(q); check('blocked: ' + q, false); } catch { check('blocked: ' + q, true); }
}
await db.exec('reset role');

// money checks
await rpc('close_cash', { p_token: S, p_counted: 80 });
let r = await rpc('report', { p_token: A, p_days: 1 });
check('shortage shows: counted 80, expected 100', r.closings[0].counted === 80 && r.closings[0].expected === 100);
await rpc('cancel_play', { p_token: S, p_play: openA, p_reason: 'Started by mistake' });
await rpc('correct_play', { p_token: A, p_play: play, p_amount: 80, p_reason: 'gave discount' });
r = await rpc('report', { p_token: A, p_days: 1 });
const row = r.plays.find(p => p.id === play);
check('correction keeps both amounts', row.amount === 100 && row.corrected === 80 && r.cash === 80);
live = await rpc('live', { p_token: A });
check('owner live today cash uses the corrected amount', live.today.cash === 80);
check('owner sees cancel and correction in the log', r.events.some(e => e.what.startsWith('Cancelled')) && r.events.some(e => e.what.startsWith('Corrected')));
for (const q of ['delete from app.plays', 'delete from app.events', 'update app.closings set counted = 100']) {
  try { await db.query(q); check('cannot erase: ' + q, false); } catch { check('cannot erase: ' + q, true); }
}

// M-Pesa codes
const sale = async (con, code) => {
  await rpc('start_play', { p_token: S, p_console: con, p_price: priceA });
  const id = (await rpc('floor', { p_token: S })).open.find(o => o.console === con).id;
  await rpc('stop_play', { p_token: S, p_play: id, p_stop: true });
  await rpc('pay_play', { p_token: S, p_play: id, p_how: 'M-Pesa', p_code: code });
};
await sale(1, 'QWE1234567');
await refused('same M-Pesa code twice', () => sale(2, 'qwe1234567'), 'already used');

// pause, lockout, blocking staff
const alpha = (await rpc('admin_list', { p_token: admin })).find(a => a.code === 'alpha').id;
await rpc('admin_pause', { p_token: admin, p_arcade: alpha, p_paused: true });
await refused('paused arcade cannot start', () => rpc('start_play', { p_token: S, p_console: 3, p_price: priceA }), 'paused');
for (let i = 0; i < 5; i++) await login('alpha', 'joe', '0000');
check('locked after 5 wrong PINs, even with the right one', !!(await login('alpha', 'joe', '4821')).error);
await rpc('save_staff', { p_token: A, p_id: joe, p_name: '', p_pin: '', p_active: false });
await refused('blocked staff is signed out', () => rpc('floor', { p_token: S }), 'sign in');

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
