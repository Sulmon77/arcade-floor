-- 0002_owner_live.sql
-- Apply this on production AFTER initial_schema. Do not re-run db/schema.sql there.
-- Safe to re-run: functions are replaced, grants are repeated.
-- Fresh installs should run db/schema.sql, which already includes these changes.

-- Floor now also returns the shop's rounding so the Prices screen can show the current value.
create or replace function public.floor(p_token text) returns jsonb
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

-- Watch-only snapshot for the owner's live home screen. Staff keep the operational floor.
create or replace function public.live(p_token text) returns jsonb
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

do $$ declare r text; begin
  revoke execute on function public.floor(text) from public;
  revoke execute on function public.live(text) from public;
  for r in select rolname from pg_roles where rolname in ('anon','authenticated') loop
    execute format('grant execute on function public.floor(text) to %I', r);
    execute format('grant execute on function public.live(text) to %I', r);
  end loop;
end $$;
