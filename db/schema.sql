-- Arcade floor database. Fresh installs: paste this whole file into the Supabase SQL editor and run once.
-- Existing production already applied this file as migration "initial_schema".
-- Later changes go in db/migrations/NNNN_name.sql and must also be copied into this file
-- so a new project still gets the full current schema in one run.
-- Rule of safety: tables live in the private schema "app", which the internet cannot reach.
-- The web app can only call the functions in "public", and each one checks who is asking.

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
create schema app;

create table app.arcades(
  id bigint generated always as identity primary key,
  code text not null unique check (code ~ '^[a-z0-9-]{3,20}$'),
  name text not null,
  consoles int not null default 4 check (consoles between 1 and 40),
  round_to int not null default 10 check (round_to in (1,5,10)),
  paused boolean not null default false);

create table app.people(
  id bigint generated always as identity primary key,
  arcade_id bigint references app.arcades,          -- empty only for the platform admin
  name text not null,
  role text not null check (role in ('admin','owner','staff')),
  secret text not null,                             -- scrambled password or PIN
  active boolean not null default true,
  fails int not null default 0,
  locked_until timestamptz,
  check ((role='admin') = (arcade_id is null)));
create unique index on app.people(coalesce(arcade_id,0), lower(name));

create table app.tokens(hash bytea primary key, person_id bigint not null references app.people, expires timestamptz not null);

create table app.prices(
  id bigint generated always as identity primary key,
  arcade_id bigint not null references app.arcades,
  name text not null,
  game int not null default 0 check (game >= 0),
  hour int not null default 0 check (hour >= 0),
  active boolean not null default true,
  check (game > 0 or hour > 0));

create table app.plays(
  id bigint generated always as identity primary key,
  arcade_id bigint not null references app.arcades,
  console int not null,
  price_name text not null, game int not null, hour int not null, round_to int not null,
  games int not null default 0, removed int not null default 0,
  started timestamptz not null default now(),
  stopped timestamptz,                              -- waiting for payment
  closed timestamptz,                               -- paid or cancelled
  amount int, pay text check (pay in ('Cash','M-Pesa')), code text,
  cancel_reason text, corrected int,
  started_by bigint not null references app.people,
  closed_by bigint references app.people);
create unique index on app.plays(arcade_id, console) where closed is null;
create unique index on app.plays(arcade_id, code) where code is not null;
create index on app.plays(arcade_id, closed);

create table app.closings(
  id bigint generated always as identity primary key,
  arcade_id bigint not null references app.arcades,
  person_id bigint not null references app.people,
  at timestamptz not null default clock_timestamp(),
  counted int not null check (counted >= 0),
  expected int not null);

create table app.events(
  id bigint generated always as identity primary key,
  arcade_id bigint references app.arcades,
  person_id bigint references app.people,
  at timestamptz not null default now(),
  what text not null);

-- Records can never be erased, even by our own functions.
create function app.no_erase() returns trigger language plpgsql as $$
begin raise exception 'Records cannot be erased'; end $$;
create trigger keep before delete on app.plays for each row execute function app.no_erase();
create trigger keep before delete or update on app.events for each row execute function app.no_erase();
create trigger keep before delete or update on app.closings for each row execute function app.no_erase();

alter table app.arcades enable row level security;
alter table app.people enable row level security;
alter table app.tokens enable row level security;
alter table app.prices enable row level security;
alter table app.plays enable row level security;
alter table app.closings enable row level security;
alter table app.events enable row level security;

-- ---------- helpers (private) ----------
create function app.who(p_token text, p_roles text[]) returns app.people
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare p app.people;
begin
  select pe.* into p from tokens t join people pe on pe.id = t.person_id
   where t.hash = digest(p_token,'sha256') and t.expires > now() and pe.active;
  if p.id is null then raise exception 'Please sign in again'; end if;
  if not (p.role = any(p_roles)) then raise exception 'You are not allowed to do that'; end if;
  return p;
end $$;

create function app.log(p app.people, p_what text) returns void
language sql security definer set search_path = app, pg_temp as
$$ insert into events(arcade_id, person_id, what) values (p.arcade_id, p.id, p_what) $$;

create function app.bill(x app.plays) returns int language sql stable as $$
  select greatest(0, ceil((x.hour * greatest(0, extract(epoch from coalesce(x.stopped, now()) - x.started)) / 3600.0
         + x.game * x.games) / x.round_to - 0.000001) * x.round_to)::int $$;

create function app.open_play(p app.people, p_play bigint) returns app.plays
language plpgsql security definer set search_path = app, pg_temp as $$
declare x plays;
begin
  select * into x from plays where id = p_play and arcade_id = p.arcade_id and closed is null for update;
  if x.id is null then raise exception 'That session is already finished'; end if;
  return x;
end $$;

create function app.check_secret(p_role text, p_secret text) returns void language plpgsql as $$
begin
  if p_role = 'staff' and coalesce(p_secret,'') !~ '^[0-9]{4,8}$' then raise exception 'A staff PIN is 4 to 8 digits'; end if;
  if p_role <> 'staff' and length(coalesce(p_secret,'')) < 10 then raise exception 'A password needs at least 10 characters'; end if;
end $$;

-- ---------- signing in ----------
-- Returns an error instead of raising, so that wrong tries are counted.
create function public.login(p_arcade text, p_name text, p_secret text) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare p people; a arcades; v_token text; bad jsonb := jsonb_build_object('error','Wrong details, or locked for 15 minutes after 5 wrong tries');
begin
  select * into a from arcades where code = lower(trim(p_arcade));
  if coalesce(trim(p_arcade),'') <> '' and a.id is null then return bad; end if;
  select * into p from people where arcade_id is not distinct from a.id and lower(name) = lower(trim(p_name)) and active for update;
  if p.id is null or p.locked_until > now() then return bad; end if;
  if p.secret <> crypt(p_secret, p.secret) then
    update people set fails = case when fails >= 4 then 0 else fails + 1 end,
      locked_until = case when fails >= 4 then now() + interval '15 minutes' end where id = p.id;
    if p.fails >= 4 then perform app.log(p, p.name || ' was locked after 5 wrong tries'); end if;
    return bad;
  end if;
  update people set fails = 0, locked_until = null where id = p.id;
  v_token := encode(gen_random_bytes(32),'hex');
  delete from tokens where expires < now();
  insert into tokens values (digest(v_token,'sha256'), p.id, now() + case p.role when 'staff' then interval '14 hours' else interval '7 days' end);
  return jsonb_build_object('token', v_token, 'role', p.role, 'name', p.name);
end $$;

create function public.logout(p_token text) returns void
language sql security definer set search_path = app, extensions, pg_temp as
$$ delete from tokens where hash = digest(p_token,'sha256') $$;

-- ---------- the floor (staff and owner) ----------
create function public.floor(p_token text) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare p people := app.who(p_token, '{owner,staff}'); a arcades;
begin
  select * into a from arcades where id = p.arcade_id;
  return jsonb_build_object('arcade', a.name, 'consoles', a.consoles, 'paused', a.paused, 'round_to', a.round_to,
    'prices', (select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,'game',game,'hour',hour) order by id),'[]') from prices where arcade_id = a.id and active),
    'open', (select coalesce(jsonb_agg(jsonb_build_object('id',x.id,'console',x.console,'name',x.price_name,'per_game',x.game>0,'games',x.games,
               'stopped',x.stopped is not null,'bill',app.bill(x),'seconds',floor(extract(epoch from coalesce(x.stopped,now()) - x.started)),
               'by',pe.name) order by x.console),'[]')
             from plays x join people pe on pe.id = x.started_by where x.arcade_id = a.id and x.closed is null));
end $$;

create function public.start_play(p_token text, p_console int, p_price bigint) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
declare p people := app.who(p_token, '{owner,staff}'); a arcades; r prices;
begin
  select * into a from arcades where id = p.arcade_id;
  if a.paused then raise exception 'This account is paused. Contact your provider.'; end if;
  if p_console is null or p_console < 1 or p_console > a.consoles then raise exception 'No such console'; end if;
  select * into r from prices where id = p_price and arcade_id = a.id and active;
  if r.id is null then raise exception 'That price no longer exists'; end if;
  if exists(select 1 from plays where arcade_id = a.id and console = p_console and closed is null) then raise exception 'That console is already busy'; end if;
  insert into plays(arcade_id,console,price_name,game,hour,round_to,started_by) values (a.id,p_console,r.name,r.game,r.hour,a.round_to,p.id);
end $$;

create function public.add_game(p_token text, p_play bigint, p_step int) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
declare p people := app.who(p_token, '{owner,staff}'); x plays := app.open_play(p, p_play);
begin
  if x.game = 0 or x.stopped is not null or p_step not in (1,-1) or x.games + p_step < 0 then raise exception 'Cannot change games now'; end if;
  update plays set games = games + p_step, removed = removed + (p_step = -1)::int where id = x.id;
  if p_step = -1 then perform app.log(p, 'Removed a game on console ' || x.console); end if;
end $$;

create function public.stop_play(p_token text, p_play bigint, p_stop boolean) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
declare p people := app.who(p_token, '{owner,staff}'); x plays := app.open_play(p, p_play);
begin
  if p_stop then update plays set stopped = coalesce(stopped, now()) where id = x.id;
  elsif x.stopped is not null then
    update plays set started = started + (now() - stopped), stopped = null where id = x.id;
    perform app.log(p, 'Resumed console ' || x.console || ' after stopping it');
  end if;
end $$;

create function public.pay_play(p_token text, p_play bigint, p_how text, p_code text) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
declare p people := app.who(p_token, '{owner,staff}'); x plays := app.open_play(p, p_play); v_code text;
begin
  if x.stopped is null then raise exception 'Stop the session first'; end if;
  if p_how not in ('Cash','M-Pesa') or p_how is null then raise exception 'Choose Cash or M-Pesa'; end if;
  if p_how = 'M-Pesa' then
    v_code := upper(trim(coalesce(p_code,'')));
    if v_code !~ '^[A-Z0-9]{10}$' then raise exception 'Type the 10-character code from the M-Pesa message'; end if;
    if exists(select 1 from plays where arcade_id = p.arcade_id and code = v_code) then raise exception 'This code was already used'; end if;
  end if;
  update plays set closed = clock_timestamp(), closed_by = p.id, amount = app.bill(x), pay = p_how, code = v_code where id = x.id;
end $$;

create function public.cancel_play(p_token text, p_play bigint, p_reason text) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
declare p people := app.who(p_token, '{owner,staff}'); x plays := app.open_play(p, p_play);
begin
  if length(trim(coalesce(p_reason,''))) < 3 then raise exception 'Give a reason'; end if;
  update plays set closed = clock_timestamp(), closed_by = p.id, stopped = coalesce(stopped, now()), amount = app.bill(x), cancel_reason = left(trim(p_reason),100) where id = x.id;
  perform app.log(p, 'Cancelled console ' || x.console || ' (KSh ' || app.bill(x) || '): ' || left(trim(p_reason),100));
end $$;

-- Staff count the drawer without being told what should be in it.
create function public.close_cash(p_token text, p_counted int) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
declare p people := app.who(p_token, '{owner,staff}'); v_since timestamptz; v_expected int;
begin
  if p_counted is null or p_counted < 0 then raise exception 'Type the cash you counted'; end if;
  perform 1 from arcades where id = p.arcade_id for update;
  select coalesce(max(at),'-infinity') into v_since from closings where arcade_id = p.arcade_id;
  select coalesce(sum(coalesce(corrected,amount)),0) into v_expected from plays
    where arcade_id = p.arcade_id and pay = 'Cash' and closed > v_since;
  insert into closings(arcade_id,person_id,counted,expected) values (p.arcade_id,p.id,p_counted,v_expected);
end $$;

-- ---------- the owner ----------
-- Watch-only snapshot for the owner's live home screen. Staff keep the operational floor.
create function public.live(p_token text) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare p people := app.who(p_token, '{owner}'); a arcades; v_from timestamptz; v_slots int; v_busy int;
begin
  select * into a from arcades where id = p.arcade_id;
  v_from := date_trunc('day', now() at time zone 'Africa/Nairobi') at time zone 'Africa/Nairobi';
  select greatest(a.consoles, coalesce((select max(console) from plays where arcade_id = a.id and closed is null), 0)) into v_slots;
  select count(*) into v_busy from plays where arcade_id = a.id and closed is null;
  return jsonb_build_object(
    'arcade', a.name, 'consoles', v_slots, 'paused', a.paused, 'round_to', a.round_to,
    'playing', (select count(*) from plays where arcade_id = a.id and closed is null and stopped is null),
    'waiting', (select count(*) from plays where arcade_id = a.id and closed is null and stopped is not null),
    'busy', v_busy, 'idle', v_slots - v_busy,
    'pending', (select coalesce(sum(app.bill(x)),0) from plays x where x.arcade_id = a.id and x.closed is null),
    'today', jsonb_build_object(
      'cash', (select coalesce(sum(coalesce(corrected,amount)),0) from plays where arcade_id = a.id and closed >= v_from and cancel_reason is null and pay = 'Cash'),
      'mpesa', (select coalesce(sum(coalesce(corrected,amount)),0) from plays where arcade_id = a.id and closed >= v_from and cancel_reason is null and pay = 'M-Pesa'),
      'sessions', (select count(*) from plays where arcade_id = a.id and closed >= v_from and cancel_reason is null)),
    'open', (select coalesce(jsonb_agg(jsonb_build_object('id',x.id,'console',x.console,'name',x.price_name,'per_game',x.game>0,'games',x.games,
               'stopped',x.stopped is not null,'bill',app.bill(x),'seconds',floor(extract(epoch from coalesce(x.stopped,now()) - x.started)),
               'by',pe.name) order by x.console),'[]')
             from plays x join people pe on pe.id = x.started_by where x.arcade_id = a.id and x.closed is null),
    'recent', (select coalesce(jsonb_agg(t order by t.closed desc),'[]') from (
        select x.closed, x.console, x.price_name as name, coalesce(x.corrected, x.amount) as amount, x.pay,
               x.cancel_reason as cancelled, pe.name as staff
        from plays x join people pe on pe.id = x.closed_by
        where x.arcade_id = a.id and x.closed >= v_from
        order by x.closed desc limit 8) t));
end $$;

create function public.report(p_token text, p_days int) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare p people := app.who(p_token, '{owner}'); v_from timestamptz; r jsonb;
begin
  v_from := (date_trunc('day', now() at time zone 'Africa/Nairobi') - make_interval(days => least(greatest(coalesce(p_days,1),1),366) - 1)) at time zone 'Africa/Nairobi';
  with d as (select x.*, coalesce(x.corrected,x.amount) as paid, pe.name as staff from plays x join people pe on pe.id = x.closed_by
             where x.arcade_id = p.arcade_id and x.closed >= v_from),
       ok as (select * from d where cancel_reason is null)
  select jsonb_build_object(
    'cash', (select coalesce(sum(paid),0) from ok where pay='Cash'),
    'mpesa', (select coalesce(sum(paid),0) from ok where pay='M-Pesa'),
    'by_console', (select coalesce(jsonb_agg(t order by t.total desc),'[]') from (select console as label, count(*) as n, sum(paid) as total from ok group by 1) t),
    'by_price', (select coalesce(jsonb_agg(t order by t.total desc),'[]') from (select price_name as label, count(*) as n, sum(paid) as total from ok group by 1) t),
    'by_hour', (select coalesce(jsonb_agg(t order by t.label),'[]') from (select to_char(started at time zone 'Africa/Nairobi','HH24":00"') as label, count(*) as n, sum(paid) as total from ok group by 1) t),
    'by_staff', (select coalesce(jsonb_agg(t order by t.total desc),'[]') from (select staff as label, count(*) as n, sum(paid) as total from ok group by 1) t),
    'plays', (select coalesce(jsonb_agg(t order by t.closed desc),'[]') from (
        select id, closed, console, price_name as name, games, removed, amount, corrected, pay, code, cancel_reason as cancelled, staff,
          (hour = 0 and game > 0 and cancel_reason is null and extract(epoch from stopped - started) > (games * 12 + 15) * 60) as flag
        from d order by closed desc limit 200) t),
    'closings', (select coalesce(jsonb_agg(t order by t.at desc),'[]') from (
        select c.at, pe.name as staff, c.counted, c.expected from closings c join people pe on pe.id = c.person_id
        where c.arcade_id = p.arcade_id and c.at >= v_from) t),
    'events', (select coalesce(jsonb_agg(t order by t.at desc),'[]') from (
        select e.at, pe.name as who, e.what from events e join people pe on pe.id = e.person_id
        where e.arcade_id = p.arcade_id and e.at >= v_from order by e.at desc limit 200) t),
    'people', (select jsonb_agg(jsonb_build_object('id',id,'name',name,'active',active) order by name) from people where arcade_id = p.arcade_id and role='staff')
  ) into r;
  return r;
end $$;

-- A correction keeps the first amount and writes who changed it and why.
create function public.correct_play(p_token text, p_play bigint, p_amount int, p_reason text) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
declare p people := app.who(p_token, '{owner}'); x plays;
begin
  select * into x from plays where id = p_play and arcade_id = p.arcade_id and closed is not null and cancel_reason is null;
  if x.id is null then raise exception 'Cannot correct that record'; end if;
  if p_amount is null or p_amount < 0 or length(trim(coalesce(p_reason,''))) < 3 then raise exception 'Give an amount and a reason'; end if;
  update plays set corrected = p_amount where id = x.id;
  perform app.log(p, 'Corrected console ' || x.console || ' from KSh ' || coalesce(x.corrected,x.amount) || ' to KSh ' || p_amount || ': ' || left(trim(p_reason),100));
end $$;

create function public.set_shop(p_token text, p_consoles int, p_round int) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
declare p people := app.who(p_token, '{owner}');
begin
  update arcades set consoles = p_consoles, round_to = p_round where id = p.arcade_id;
  perform app.log(p, 'Set ' || p_consoles || ' consoles, rounding KSh ' || p_round);
end $$;

-- p_id empty adds a price. p_active false retires it.
create function public.save_price(p_token text, p_id bigint, p_name text, p_game int, p_hour int, p_active boolean) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
declare p people := app.who(p_token, '{owner}');
begin
  if length(trim(coalesce(p_name,''))) = 0 then raise exception 'Give the price a name'; end if;
  if p_id is null then insert into prices(arcade_id,name,game,hour) values (p.arcade_id,left(trim(p_name),30),p_game,p_hour);
  else update prices set name = left(trim(p_name),30), game = p_game, hour = p_hour, active = p_active where id = p_id and arcade_id = p.arcade_id;
       if not found then raise exception 'No such price'; end if;
  end if;
  perform app.log(p, case when p_active then 'Saved price ' else 'Removed price ' end || trim(p_name) || ' (game ' || p_game || ', hour ' || p_hour || ')');
end $$;

-- p_id empty adds staff. A blank PIN keeps the old one. Any change signs that person out.
create function public.save_staff(p_token text, p_id bigint, p_name text, p_pin text, p_active boolean) returns void
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare p people := app.who(p_token, '{owner}');
begin
  if p_id is null then
    perform app.check_secret('staff', p_pin);
    if length(trim(coalesce(p_name,''))) = 0 then raise exception 'Give a name'; end if;
    if exists(select 1 from people where arcade_id = p.arcade_id and lower(name) = lower(trim(p_name))) then raise exception 'That name is taken'; end if;
    insert into people(arcade_id,name,role,secret) values (p.arcade_id,trim(p_name),'staff',crypt(p_pin,gen_salt('bf')));
    perform app.log(p, 'Added staff ' || trim(p_name));
  else
    if coalesce(p_pin,'') <> '' then perform app.check_secret('staff', p_pin); end if;
    update people set active = p_active, fails = 0, locked_until = null,
      secret = case when coalesce(p_pin,'') <> '' then crypt(p_pin,gen_salt('bf')) else secret end
      where id = p_id and arcade_id = p.arcade_id and role = 'staff';
    if not found then raise exception 'No such staff'; end if;
    delete from tokens where person_id = p_id;
    perform app.log(p, 'Changed staff ' || (select name from people where id = p_id) || case when p_active then '' else ' (blocked)' end);
  end if;
end $$;

-- ---------- the platform admin (you) ----------
create function public.admin_list(p_token text) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare p people := app.who(p_token, '{admin}');
begin
  return (select coalesce(jsonb_agg(jsonb_build_object('id',a.id,'code',a.code,'name',a.name,'consoles',a.consoles,'paused',a.paused,
    'last_play',(select max(started) from plays where arcade_id = a.id)) order by a.name),'[]') from arcades a);
end $$;

create function public.admin_add(p_token text, p_code text, p_name text, p_consoles int, p_owner text, p_password text) returns void
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare p people := app.who(p_token, '{admin}'); v_id bigint;
begin
  perform app.check_secret('owner', p_password);
  if length(trim(coalesce(p_name,''))) = 0 or length(trim(coalesce(p_owner,''))) = 0 then raise exception 'Fill in every box'; end if;
  if lower(trim(p_code)) !~ '^[a-z0-9-]{3,20}$' then raise exception 'Shop code: 3 to 20 letters, numbers or dashes'; end if;
  if exists(select 1 from arcades where code = lower(trim(p_code))) then raise exception 'That shop code is taken'; end if;
  insert into arcades(code,name,consoles) values (lower(trim(p_code)),trim(p_name),p_consoles) returning id into v_id;
  insert into people(arcade_id,name,role,secret) values (v_id,trim(p_owner),'owner',crypt(p_password,gen_salt('bf')));
end $$;

create function public.admin_pause(p_token text, p_arcade bigint, p_paused boolean) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
declare p people := app.who(p_token, '{admin}');
begin update arcades set paused = p_paused where id = p_arcade; end $$;

create function public.admin_reset_owner(p_token text, p_arcade bigint, p_password text) returns void
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare p people := app.who(p_token, '{admin}');
begin
  perform app.check_secret('owner', p_password);
  delete from tokens where person_id in (select id from people where arcade_id = p_arcade and role='owner');
  update people set secret = crypt(p_password,gen_salt('bf')), fails = 0, locked_until = null where arcade_id = p_arcade and role='owner';
  insert into events(arcade_id, person_id, what) values (p_arcade, p.id, 'Provider reset the owner password');
end $$;

-- ---------- who may call what ----------
revoke all on schema app from public;
revoke all on all tables in schema app from public;
revoke execute on all functions in schema app from public;
do $$ declare f record; r text; begin
  for f in select p.oid::regprocedure as sig from pg_proc p where p.pronamespace = 'public'::regnamespace
    and p.proname in ('login','logout','floor','start_play','add_game','stop_play','pay_play','cancel_play','close_cash',
      'live','report','correct_play','set_shop','save_price','save_staff','admin_list','admin_add','admin_pause','admin_reset_owner')
  loop
    execute format('revoke execute on function %s from public', f.sig);
    for r in select rolname from pg_roles where rolname in ('anon','authenticated') loop
      execute format('grant execute on function %s to %I', f.sig, r);
    end loop;
  end loop;
end $$;

-- ---------- make yourself the platform admin: run once, with your own password ----------
-- insert into app.people(name, role, secret)
-- values ('sulmon', 'admin', extensions.crypt('PUT-A-LONG-PASSWORD-HERE', extensions.gen_salt('bf')));
