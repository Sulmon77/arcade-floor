const $ = id => document.getElementById(id);
const esc = t => String(t ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ksh = n => 'KSh ' + Number(n || 0).toLocaleString('en-KE');
const when = t => new Date(t).toLocaleString('en-KE', { timeZone: 'Africa/Nairobi', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const clock = s => {
  s = Math.max(0, Math.floor(s));
  const p = n => String(n).padStart(2, '0');
  return (s >= 3600 ? Math.floor(s / 3600) + ':' : '') + p(Math.floor(s / 60) % 60) + ':' + p(s % 60);
};
const TABS = { staff: ['Floor'], owner: ['Live', 'Floor', 'Report', 'Staff', 'Prices'], admin: ['Arcades'] };
const POLL_MS = 3000;

let me = null, tab = '', data = null, days = 1, got = 0, turn = 0, busy = false, stale = '';
try { me = JSON.parse(localStorage.getItem('arcade-me')); } catch (e) {}

function toast(text) {
  const t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(t.timer);
  t.timer = setTimeout(() => t.hidden = true, 4000);
}
function setBanner(text, bad) {
  const b = $('banner');
  b.hidden = !text;
  b.textContent = text || '';
  b.classList.toggle('bad', !!bad);
}
function setLivePill(on) { $('livepill').hidden = !on; }

async function call(fn, args = {}) {
  let res;
  try {
    res = await fetch(CONFIG.url + '/rest/v1/rpc/' + fn, {
      method: 'POST',
      headers: { apikey: CONFIG.key, 'Content-Type': 'application/json' },
      body: JSON.stringify(me ? { p_token: me.token, ...args } : args)
    });
  } catch (e) {
    throw new Error('No internet. Nothing was saved. Try again.');
  }
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch (e) { throw new Error('Something went wrong'); }
  if (!res.ok) {
    const m = body && body.message || 'Something went wrong';
    if (m === 'Please sign in again') signOut(false);
    throw new Error(m);
  }
  return body;
}

async function act(fn, args) {
  if (busy) return false;
  busy = true;
  try {
    await call(fn, args);
    await load();
    return true;
  } catch (e) {
    toast(e.message);
    await load().catch(() => {});
    return false;
  } finally {
    busy = false;
  }
}

function signOut(tell) {
  if (tell && me) call('logout').catch(() => {});
  me = null; data = null; stale = '';
  try { localStorage.removeItem('arcade-me'); } catch (e) {}
  $('dlg').close();
  start();
}

function start() {
  turn++;
  $('out').hidden = !me;
  $('who').textContent = me ? me.name + ' · ' + me.role : '';
  $('nav').hidden = true;
  $('nav').innerHTML = '';
  $('title').textContent = 'Arcade floor';
  $('subtitle').textContent = 'Staff run consoles. Owners watch live.';
  setLivePill(false);
  setBanner('');
  if (!me) {
    $('view').innerHTML = `<div class="login-wrap"><form id="login" class="login">
      <h2>Sign in</h2>
      <p class="mute">Leave the shop code empty if you manage the platform. Staff use a PIN.</p>
      <label>Shop code<input name="arcade" autocapitalize="none" autocomplete="organization" placeholder="e.g. westlands"></label>
      <label>Your name<input name="name" required autocomplete="username"></label>
      <label>PIN or password<input name="secret" type="password" required autocomplete="current-password"></label>
      <button class="go">Sign in</button>
    </form></div>`;
    return;
  }
  tab = TABS[me.role][0];
  go(tab);
}

function go(t) {
  tab = t; data = null; turn++; stale = '';
  const tabs = TABS[me.role];
  $('nav').hidden = tabs.length < 2;
  $('nav').innerHTML = tabs.length > 1 ? tabs.map(x => `<button data-tab="${x}" aria-pressed="${x === tab}">${x}</button>`).join('') : '';
  $('view').innerHTML = `<div class="grid">${'<div class="skel"></div>'.repeat(tab === 'Live' || tab === 'Floor' ? 4 : 2)}</div>`;
  setLivePill(tab === 'Live' || tab === 'Floor');
  load().catch(e => showLoadError(e.message));
}

function showLoadError(message) {
  $('view').innerHTML = `<div class="error"><p>${esc(message)}</p><p style="margin-top:12px"><button class="go" data-refresh="1">Try again</button></p></div>`;
}

function rpcForTab() {
  if (tab === 'Arcades') return call('admin_list');
  if (tab === 'Report' || tab === 'Staff') return call('report', { p_days: days });
  if (tab === 'Live') return call('live');
  return call('floor');
}

async function load() {
  if (!me) return;
  const mine = ++turn;
  try {
    const d = await rpcForTab();
    if (mine !== turn) return;
    data = d; got = Date.now(); stale = '';
    setBanner('');
    render();
  } catch (e) {
    if (mine !== turn) return;
    if (data) {
      stale = e.message;
      setBanner('Could not refresh. Showing the last live picture. ' + e.message, true);
    } else {
      showLoadError(e.message);
    }
    throw e;
  }
}

const table = (head, rows, empty) => rows.length
  ? `<div class="scroll"><table><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr>${rows.join('')}</table></div>`
  : `<div class="empty">${empty}</div>`;

function slots(d) {
  return Math.max(d.consoles, ...(d.open || []).map(o => o.console), 0);
}
function openOn(d, i) { return (d.open || []).find(x => x.console === i); }
function statusOf(o) { return !o ? 'idle' : o.stopped ? 'wait' : 'play'; }
function statusLabel(o) { return !o ? 'Idle' : o.stopped ? 'Waiting for payment' : 'Playing'; }

function consoleCard(d, i, operate) {
  const o = openOn(d, i);
  const kind = statusOf(o);
  if (!o) {
    const starts = operate
      ? ((d.prices || []).map(p => `<button class="go" data-start="${i}" data-price="${p.id}">Start ${esc(p.name)}</button>`).join('')
        || '<p class="mute">The owner has not added prices yet.</p>')
      : '<p class="mute">Ready for the next player.</p>';
    return `<article class="card idle"><div class="row between"><h2>Console ${i}</h2><span class="badge idle">Idle</span></div>${operate ? `<div class="stack">${starts}</div>` : starts}</article>`;
  }
  const games = o.per_game
    ? `<div class="games"><span class="label">Games: <b>${o.games}</b></span>${operate && !o.stopped ? `<span class="controls"><button data-less="${o.id}" aria-label="Remove a game">−</button><button data-more="${o.id}">+ Game</button></span>` : ''}</div>`
    : '';
  const actions = operate
    ? `<div class="actions"><button class="go" data-stop="${o.id}">${o.stopped ? 'Take payment' : 'Stop'}</button><button class="danger" data-cancel="${o.id}">Cancel</button></div>`
    : '';
  return `<article class="card ${kind}">
    <div class="row between"><h2>Console ${i}</h2><span class="badge ${kind}">${statusLabel(o)}</span></div>
    <p class="mute">${esc(o.name)} · started by ${esc(o.by)}</p>
    <div class="row between"><span class="big">${ksh(o.bill)}</span><span class="clock" data-sec="${o.seconds}" data-run="${o.stopped ? 0 : 1}">${clock(o.seconds)}</span></div>
    ${games}${actions}
  </article>`;
}

function renderLive(d) {
  $('title').textContent = d.arcade;
  $('subtitle').textContent = 'Live floor · updates on its own';
  const today = d.today || { cash: 0, mpesa: 0, sessions: 0 };
  let cards = '';
  for (let i = 1; i <= slots(d); i++) cards += consoleCard(d, i, false);
  const recent = (d.recent || []).length
    ? `<div class="recent">${d.recent.map(r => `<div><span>Console ${r.console} · ${esc(r.name)} · ${esc(r.staff)}<br><span class="mute">${when(r.closed)}</span></span><b>${r.cancelled ? `<span class="warn">Cancelled</span>` : ksh(r.amount) + ' · ' + esc(r.pay || '')}</b></div>`).join('')}</div>`
    : '<div class="empty">No payments yet today.</div>';
  $('view').innerHTML = `${d.paused ? '<p class="banner bad">This account is paused. No new sessions can start.</p>' : ''}
    <p class="hint">Watch only. Staff run the floor. Open the Floor tab if you need to start or stop a console yourself.</p>
    <div class="kpis">
      <div class="kpi play"><span>Playing</span><b>${d.playing}</b></div>
      <div class="kpi wait"><span>Waiting to pay</span><b>${d.waiting}</b></div>
      <div class="kpi"><span>Idle</span><b>${d.idle}</b></div>
      <div class="kpi"><span>Today so far</span><b>${ksh((today.cash || 0) + (today.mpesa || 0))}</b></div>
      <div class="kpi"><span>Cash today</span><b>${ksh(today.cash)}</b></div>
      <div class="kpi"><span>M-Pesa today</span><b>${ksh(today.mpesa)}</b></div>
      <div class="kpi"><span>Open bills</span><b>${ksh(d.pending)}</b></div>
      <div class="kpi"><span>Paid sessions</span><b>${today.sessions}</b></div>
    </div>
    <div class="grid">${cards}</div>
    <section class="section card"><h2>Latest today</h2>${recent}</section>`;
}

function renderFloor(d) {
  $('title').textContent = d.arcade;
  $('subtitle').textContent = me.role === 'owner' ? 'You can run the floor if staff need help' : 'Start, stop, and take payment';
  let cards = '';
  for (let i = 1; i <= slots(d); i++) cards += consoleCard(d, i, true);
  const emptyPrices = !(d.prices || []).length && !(d.open || []).length;
  $('view').innerHTML = `${d.paused ? '<p class="banner bad">This account is paused. No new sessions can start.</p>' : ''}
    ${emptyPrices ? '<div class="empty" style="margin-bottom:12px">No prices yet. The owner adds them on the Prices tab before play can start.</div>' : ''}
    <div class="grid">${cards}</div>
    <p class="section"><button data-close="1">Close the cash drawer</button></p>`;
}

function renderReport(d) {
  $('title').textContent = 'Report';
  $('subtitle').textContent = 'Money, drawer checks, and the action log';
  const part = (title, rows, first) => `<div class="card"><h2>${title}</h2>${table([first, 'Sessions', 'Money'], (rows || []).map(r => `<tr><td>${esc(r.label)}</td><td>${r.n}</td><td>${ksh(r.total)}</td></tr>`), 'Nothing yet.')}</div>`;
  $('view').innerHTML = `<div class="row">${[[1, 'Today'], [7, '7 days'], [30, '30 days']].map(([n, l]) => `<button data-days="${n}" aria-pressed="${days === n}">${l}</button>`).join('')}<button data-refresh="1">Refresh</button></div>
    <div class="kpis" style="margin-top:12px"><div class="kpi"><span>Cash</span><b>${ksh(d.cash)}</b></div><div class="kpi"><span>M-Pesa</span><b>${ksh(d.mpesa)}</b></div><div class="kpi"><span>Total</span><b>${ksh((d.cash || 0) + (d.mpesa || 0))}</b></div></div>
    <div class="card"><h2>Cash drawer checks</h2>${table(['When', 'By', 'Counted', 'Should be', 'Difference'], (d.closings || []).map(c => `<tr><td>${when(c.at)}</td><td>${esc(c.staff)}</td><td>${ksh(c.counted)}</td><td>${ksh(c.expected)}</td><td class="${c.counted < c.expected ? 'warn' : ''}">${c.counted - c.expected}</td></tr>`), 'No drawer has been closed yet.')}</div>
    <div class="grid section">${part('By console', d.by_console, 'Console')}${part('By price', d.by_price, 'Price')}${part('By hour started', d.by_hour, 'Hour')}${part('By staff', d.by_staff, 'Staff')}</div>
    <div class="card section"><h2>Sessions</h2>${table(['When', 'Play', 'Money'], (d.plays || []).map(p => `<tr><td>${when(p.closed)}</td><td>Console ${p.console} · ${esc(p.name)}${p.games ? ' · games: ' + p.games : ''}<br><span class="mute">${esc(p.staff)}</span>${p.removed ? `<br><span class="warn">Games removed: ${p.removed}</span>` : ''}${p.flag ? '<br><span class="warn">Long time, few games</span>' : ''}</td><td>${p.cancelled ? `<span class="warn">Cancelled: ${esc(p.cancelled)}<br>was ${ksh(p.amount)}</span>` : `${ksh(p.corrected ?? p.amount)}<br><span class="mute">${p.pay} ${esc(p.code)}${p.corrected != null ? ' · was ' + ksh(p.amount) : ''}</span><br><button data-fix="${p.id}">Correct</button>`}</td></tr>`), 'No sessions yet.')}</div>
    <div class="card section"><h2>Action log</h2>${table(['When', 'Who', 'What'], (d.events || []).map(e => `<tr><td>${when(e.at)}</td><td>${esc(e.who)}</td><td>${esc(e.what)}</td></tr>`), 'Nothing unusual.')}</div>`;
}

function renderStaff(d) {
  $('title').textContent = 'Staff';
  $('subtitle').textContent = 'PINs, blocking, and new people';
  const people = d.people || [];
  $('view').innerHTML = (people.length ? people.map(p => `<form class="card" data-staff="${p.id}" data-active="${p.active}" style="margin-bottom:10px"><div class="row between"><h2>${esc(p.name)}</h2><span class="badge ${p.active ? 'play' : 'off'}">${p.active ? 'Can sign in' : 'Blocked'}</span></div><div class="line"><label>New PIN<input name="pin" inputmode="numeric" autocomplete="off" placeholder="leave blank to keep"></label><button class="go">Save PIN</button><button type="button" data-block="${p.id}">${p.active ? 'Block' : 'Unblock'}</button></div></form>`).join('')
    : '<div class="empty" style="margin-bottom:12px">No staff yet. Add the first person below.</div>') +
    `<form class="card" data-staff="new"><h2>Add staff</h2><div class="line"><label>Name<input name="name" required maxlength="30"></label><label>PIN (4 to 8 digits)<input name="pin" required inputmode="numeric" autocomplete="off"></label><button class="go">Add</button></div></form>`;
}

function renderPrices(d) {
  $('title').textContent = 'Prices';
  $('subtitle').textContent = 'What a game or an hour costs';
  const prices = d.prices || [];
  const round = d.round_to || 10;
  $('view').innerHTML = (prices.length ? '' : '<div class="empty" style="margin-bottom:12px">No prices yet. Add the first one so staff can start a console.</div>') +
    [...prices, { id: 'new', name: '', game: '', hour: '' }].map(p => `<form class="card" data-price-form="${p.id}" style="margin-bottom:10px"><div class="line"><label>${p.id === 'new' ? 'New price name' : 'Name'}<input name="name" required value="${esc(p.name)}" maxlength="30"></label><label>KSh per game<input name="game" type="number" min="0" value="${p.game || ''}"></label><label>KSh per hour<input name="hour" type="number" min="0" value="${p.hour || ''}"></label><button class="go">${p.id === 'new' ? 'Add' : 'Save'}</button>${p.id === 'new' ? '' : `<button type="button" data-retire="${p.id}">Remove</button>`}</div></form>`).join('') +
    `<form class="card" id="shop"><h2>Shop</h2><div class="line"><label>Consoles<input name="consoles" type="number" min="1" max="40" required value="${d.consoles}"></label><label>Round bills up to<select name="round"><option value="10"${round === 10 ? ' selected' : ''}>KSh 10</option><option value="5"${round === 5 ? ' selected' : ''}>KSh 5</option><option value="1"${round === 1 ? ' selected' : ''}>KSh 1</option></select></label><button class="go">Save shop</button></div></form>`;
}

function renderAdmin(d) {
  $('title').textContent = 'Arcades';
  $('subtitle').textContent = 'Add shops, pause them, reset owner passwords';
  const list = d || [];
  $('view').innerHTML = (list.length ? list.map(a => `<div class="card" style="margin-bottom:10px"><div class="row between"><h2>${esc(a.name)}</h2><span class="badge ${a.paused ? 'off' : 'play'}">${a.paused ? 'Paused' : 'Active'}</span></div><p class="mute">Shop code ${esc(a.code)} · consoles: ${a.consoles} · last session: ${a.last_play ? when(a.last_play) : 'never'}</p><div class="row"><button data-pause="${a.id}" data-to="${!a.paused}">${a.paused ? 'Turn back on' : 'Pause'}</button><button data-reset="${a.id}">Reset owner password</button></div></div>`).join('')
    : '<div class="empty" style="margin-bottom:12px">No arcades yet. Add the first shop below.</div>') +
    `<form class="card" id="newshop"><h2>Add an arcade</h2><div class="line"><label>Arcade name<input name="name" required></label><label>Shop code<input name="code" required autocapitalize="none"></label><label>Consoles<input name="consoles" type="number" min="1" max="40" value="4" required></label><label>Owner name<input name="owner" required></label><label>Owner password<input name="password" required minlength="10" autocomplete="off"></label><button class="go">Add arcade</button></div></form>`;
}

function render() {
  if (!data && tab !== 'Arcades') return;
  if (tab === 'Live') renderLive(data);
  else if (tab === 'Floor') renderFloor(data);
  else if (tab === 'Report') renderReport(data);
  else if (tab === 'Staff') renderStaff(data);
  else if (tab === 'Prices') renderPrices(data);
  else renderAdmin(data);
}

function ask(html, ok) {
  const d = $('dlg');
  d.innerHTML = `<form>${html}<button type="button" data-shut="1">Go back</button></form>`;
  d.firstChild.onsubmit = async e => { e.preventDefault(); if (await ok(e.target)) d.close(); };
  d.showModal();
}
function payBox(id) {
  const o = data.open.find(x => x.id === id);
  if (!o) return;
  ask(`<h2>Console ${o.console}: collect ${ksh(o.bill)}</h2><label>Paid by<select name="how"><option>Cash</option><option>M-Pesa</option></select></label><label>M-Pesa code (only for M-Pesa)<input name="code" maxlength="10" autocomplete="off"></label><button class="go">Record payment</button><button type="button" data-resume="${id}">Keep playing</button>`,
    f => act('pay_play', { p_play: id, p_how: f.how.value, p_code: f.code.value }));
}

document.addEventListener('click', async e => {
  const b = e.target.closest('button');
  if (!b) return;
  const x = b.dataset;
  if (b.id === 'out') signOut(true);
  else if (x.shut) $('dlg').close();
  else if (x.tab) go(x.tab);
  else if (x.days) { days = +x.days; load().catch(err => toast(err.message)); }
  else if (x.refresh) load().catch(err => toast(err.message));
  else if (x.start) act('start_play', { p_console: +x.start, p_price: +x.price });
  else if (x.more) act('add_game', { p_play: +x.more, p_step: 1 });
  else if (x.less) act('add_game', { p_play: +x.less, p_step: -1 });
  else if (x.stop) { if (await act('stop_play', { p_play: +x.stop, p_stop: true })) payBox(+x.stop); }
  else if (x.resume) { if (await act('stop_play', { p_play: +x.resume, p_stop: false })) $('dlg').close(); }
  else if (x.cancel) ask(`<h2>Cancel this session?</h2><p class="mute">The owner will see this.</p><label>Reason<select name="why"><option>Started by mistake</option><option>Power or console problem</option><option>Customer left without paying</option></select></label><button class="go">Cancel session</button>`, f => act('cancel_play', { p_play: +x.cancel, p_reason: f.why.value }));
  else if (x.close) ask(`<h2>Close the cash drawer</h2><p class="mute">Count the cash from sales since the last closing. Leave out any starting change.</p><label>Cash counted (KSh)<input name="cash" type="number" min="0" required></label><button class="go">Save count</button>`, async f => { const ok = await act('close_cash', { p_counted: +f.cash.value }); if (ok) toast('Saved. The owner can see it.'); return ok; });
  else if (x.fix) ask(`<h2>Correct the amount</h2><p class="mute">The first amount stays on record.</p><label>Right amount (KSh)<input name="amount" type="number" min="0" required></label><label>Reason<input name="why" required minlength="3"></label><button class="go">Save correction</button>`, f => act('correct_play', { p_play: +x.fix, p_amount: +f.amount.value, p_reason: f.why.value }));
  else if (x.block) act('save_staff', { p_id: +x.block, p_name: '', p_pin: '', p_active: b.closest('form').dataset.active !== 'true' });
  else if (x.retire) { const p = data.prices.find(p => p.id === +x.retire); act('save_price', { p_id: p.id, p_name: p.name, p_game: p.game, p_hour: p.hour, p_active: false }); }
  else if (x.pause) act('admin_pause', { p_arcade: +x.pause, p_paused: x.to === 'true' });
  else if (x.reset) ask(`<h2>New owner password</h2><label>Password (10 or more characters)<input name="pw" required minlength="10" autocomplete="off"></label><button class="go">Save</button>`, f => act('admin_reset_owner', { p_arcade: +x.reset, p_password: f.pw.value }));
});

document.addEventListener('submit', async e => {
  const f = e.target;
  if (f.closest('dialog')) return;
  e.preventDefault();
  const v = n => f.elements[n].value;
  if (f.id === 'login') {
    try {
      const r = await call('login', { p_arcade: v('arcade'), p_name: v('name'), p_secret: v('secret') });
      if (r.error) return toast(r.error);
      me = r;
      try { localStorage.setItem('arcade-me', JSON.stringify(me)); } catch (err) {}
      start();
    } catch (err) { toast(err.message); }
  } else if (f.dataset.staff) {
    const id = f.dataset.staff;
    if (id === 'new') act('save_staff', { p_id: null, p_name: v('name'), p_pin: v('pin'), p_active: true });
    else if (v('pin') && await act('save_staff', { p_id: +id, p_name: '', p_pin: v('pin'), p_active: f.dataset.active === 'true' })) toast('PIN changed');
  } else if (f.dataset.priceForm) {
    const id = f.dataset.priceForm;
    if (await act('save_price', { p_id: id === 'new' ? null : +id, p_name: v('name'), p_game: +v('game') || 0, p_hour: +v('hour') || 0, p_active: true })) toast('Saved');
  } else if (f.id === 'shop') {
    if (await act('set_shop', { p_consoles: +v('consoles'), p_round: +v('round') })) toast('Saved');
  } else if (f.id === 'newshop') {
    if (await act('admin_add', { p_code: v('code'), p_name: v('name'), p_consoles: +v('consoles'), p_owner: v('owner'), p_password: v('password') })) toast('Arcade added');
  }
});

setInterval(() => {
  for (const s of document.querySelectorAll('[data-run="1"]')) s.textContent = clock(+s.dataset.sec + (Date.now() - got) / 1000);
}, 1000);
setInterval(() => {
  if (me && (tab === 'Floor' || tab === 'Live') && !$('dlg').open && !document.hidden && !busy) load().catch(() => {});
}, POLL_MS);
start();
