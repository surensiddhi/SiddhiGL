-- SiddhiGL — sql\mob\12_today_day_close.sql  (14 Nov 2026)
-- Mobile: Today report and Day Close (Price List needs no SQL: it reads the
-- prices the phone already has from sync_masters).
-- Run each block on its own in the Supabase SQL editor, in order.
-- Then add mob_today_summary and mob_day_close_save to the Worker (already in
-- worker\worker.js) and deploy it.

-- ── Block 1: Day Close table (one close per shop per day; a re-close replaces it) ──
create table if not exists mob.day_close (
  tenant_id          text        not null,
  close_date         date        not null,
  opening_cash       numeric     not null default 0,
  cash_in            numeric     not null default 0,   -- cash sales + cash receipts (worked out by the server)
  cash_out           numeric     not null default 0,   -- cash expenses + cash payments
  expected_cash      numeric     not null default 0,   -- opening + in - out
  counted_cash       numeric     not null,
  cash_diff          numeric     not null default 0,   -- counted - expected (minus = short)
  digital_in         numeric     not null default 0,   -- digital sales + digital receipts in the app
  digital_statement  numeric,                          -- Fonepay / bank total typed by the manager; null = not checked
  digital_diff       numeric,                          -- statement - app
  note               text,
  closed_by          text        not null,
  device_id          uuid,
  closed_at          timestamptz not null default now(),
  times_closed       int         not null default 1,
  primary key (tenant_id, close_date)
);
alter table mob.day_close enable row level security;   -- reached only through the functions below


-- ── Block 2: the day's figures (internal) ─────────────────────────────────────
create or replace function mob._day_figures(p_tenant text, p_date date)
returns jsonb
language sql
stable
security definer
set search_path to 'mob', 'public'
as $function$
  with e as (
    select * from mob.entries x
     where x.tenant_id = p_tenant and x.entry_date = p_date and x.status <> 'REJECTED'
  ),
  t as (   -- totals per type and mode
    select e.entry_type, coalesce(e.payment_mode, 'NONE') as mode,
           count(*) as n, coalesce(sum(e.total_incl_vat), 0) as amt
      from e group by 1, 2
  ),
  per_type as (
    select t.entry_type,
           jsonb_build_object('count', sum(t.n), 'total', sum(t.amt),
                              'by_mode', jsonb_object_agg(t.mode, t.amt)) as j
      from t group by t.entry_type
  ),
  amt as (
    select
      coalesce(sum(amt) filter (where entry_type in ('SALE','RECEIPT')   and mode = 'CASH'),    0) as cash_in,
      coalesce(sum(amt) filter (where entry_type in ('EXPENSE','PAYMENT') and mode = 'CASH'),    0) as cash_out,
      coalesce(sum(amt) filter (where entry_type in ('SALE','RECEIPT')   and mode = 'DIGITAL'), 0) as digital_in
      from t
  ),
  items as (
    select l.item_code, max(i.item_name) as item_name, sum(l.qty) as qty, sum(l.amount_incl_vat) as amount
      from e join mob.entry_lines l on l.entry_id = e.entry_id
      left join public.item_master i on i.tenant_id = p_tenant and i.item_code = l.item_code
     where e.entry_type = 'SALE' and l.item_code is not null
     group by l.item_code
     order by sum(l.amount_incl_vat) desc
     limit 10
  ),
  users as (
    select e.username,
           count(*) as entries,
           coalesce(sum(e.total_incl_vat) filter (where e.entry_type = 'SALE'), 0) as sales
      from e group by e.username
  )
  select jsonb_build_object(
    'date',        p_date,
    'types',       coalesce((select jsonb_object_agg(pt.entry_type, pt.j) from per_type pt), '{}'::jsonb),
    'cash_in',     a.cash_in,
    'cash_out',    a.cash_out,
    'digital_in',  a.digital_in,
    'waiting',     (select count(*) from e where e.status = 'SUBMITTED'),
    'price_flags', (select count(*) from e where e.price_flag),
    'top_items',   coalesce((select jsonb_agg(to_jsonb(it)) from items it), '[]'::jsonb),
    'by_user',     coalesce((select jsonb_agg(to_jsonb(u) order by u.sales desc) from users u), '[]'::jsonb)
  )
  from amt a;
$function$;


-- ── Block 3: Today / Day Close screen data (manager and admin) ────────────────
create or replace function mob.today_summary(p_tenant text, p_caller text, p_device_id uuid, p_date date default null)
returns jsonb
language plpgsql
security definer
set search_path to 'mob', 'public'
as $function$
declare
  v_date date := coalesce(p_date, (now() at time zone 'Asia/Kathmandu')::date);
  v_open numeric;
  v_close jsonb;
begin
  perform public._set_tenant(p_tenant, p_caller);
  if not exists (select 1 from mob.devices d
                  where d.device_id = p_device_id and d.tenant_id = p_tenant
                    and d.username = p_caller and not d.revoked) then
    raise exception 'This phone is not registered. Please log in with your password.';
  end if;
  if not public.user_has_rank(p_tenant, p_caller, 'manager') then
    raise exception 'Only a manager or admin can see the day report.';
  end if;

  select to_jsonb(c) - 'tenant_id' into v_close
    from mob.day_close c where c.tenant_id = p_tenant and c.close_date = v_date;

  -- Opening cash: what was counted at the last close before this day
  select c.counted_cash into v_open
    from mob.day_close c
   where c.tenant_id = p_tenant and c.close_date < v_date
   order by c.close_date desc limit 1;

  return mob._day_figures(p_tenant, v_date)
         || jsonb_build_object('close', v_close,
                               'opening_suggested', coalesce(v_open, 0),
                               'server_time', now());
end $function$;


-- ── Block 4: save a Day Close (manager and admin) ─────────────────────────────
-- The phone sends only what a person counted or typed; the server works out
-- the app's own figures again, so they cannot be changed on the phone.
create or replace function mob.day_close_save(p_tenant text, p_caller text, p_device_id uuid, p_close jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'mob', 'public'
as $function$
declare
  v_date    date    := coalesce((p_close ->> 'close_date')::date, (now() at time zone 'Asia/Kathmandu')::date);
  v_open    numeric := round(coalesce((p_close ->> 'opening_cash')::numeric, 0), 2);
  v_count   numeric := round((p_close ->> 'counted_cash')::numeric, 2);
  v_stmt    numeric := round((p_close ->> 'digital_statement')::numeric, 2);
  v_note    text    := left(nullif(trim(p_close ->> 'note'), ''), 300);
  f         jsonb;
  v_in      numeric; v_out numeric; v_dig numeric; v_exp numeric; v_diff numeric; v_ddiff numeric;
  r         mob.day_close;
begin
  perform public._set_tenant(p_tenant, p_caller);
  if not exists (select 1 from mob.devices d
                  where d.device_id = p_device_id and d.tenant_id = p_tenant
                    and d.username = p_caller and not d.revoked) then
    raise exception 'This phone is not registered. Please log in with your password.';
  end if;
  if not public.user_has_rank(p_tenant, p_caller, 'manager') then
    raise exception 'Only a manager or admin can close the day.';
  end if;
  if v_date > (now() at time zone 'Asia/Kathmandu')::date then
    raise exception 'Cannot close a day in the future.';
  end if;
  if v_count is null or v_count < 0 then
    raise exception 'Enter the cash you counted.';
  end if;
  if v_open < 0 then
    raise exception 'Opening cash cannot be negative.';
  end if;
  if v_stmt is not null and v_stmt < 0 then
    raise exception 'Digital statement total cannot be negative.';
  end if;

  f     := mob._day_figures(p_tenant, v_date);
  v_in  := (f ->> 'cash_in')::numeric;
  v_out := (f ->> 'cash_out')::numeric;
  v_dig := (f ->> 'digital_in')::numeric;
  v_exp := v_open + v_in - v_out;
  v_diff  := v_count - v_exp;
  v_ddiff := case when v_stmt is null then null else v_stmt - v_dig end;

  if (abs(v_diff) >= 0.005 or abs(coalesce(v_ddiff, 0)) >= 0.005) and v_note is null then
    raise exception 'The figures do not match. Write a short note saying why.';
  end if;

  insert into mob.day_close as c (tenant_id, close_date, opening_cash, cash_in, cash_out, expected_cash,
                                  counted_cash, cash_diff, digital_in, digital_statement, digital_diff,
                                  note, closed_by, device_id, closed_at, times_closed)
  values (p_tenant, v_date, v_open, v_in, v_out, v_exp, v_count, v_diff, v_dig, v_stmt, v_ddiff,
          v_note, p_caller, p_device_id, now(), 1)
  on conflict (tenant_id, close_date) do update
     set opening_cash = excluded.opening_cash, cash_in = excluded.cash_in, cash_out = excluded.cash_out,
         expected_cash = excluded.expected_cash, counted_cash = excluded.counted_cash,
         cash_diff = excluded.cash_diff, digital_in = excluded.digital_in,
         digital_statement = excluded.digital_statement, digital_diff = excluded.digital_diff,
         note = excluded.note, closed_by = excluded.closed_by, device_id = excluded.device_id,
         closed_at = now(), times_closed = c.times_closed + 1
  returning c.* into r;

  update mob.devices d set last_seen = now() where d.device_id = p_device_id;

  return to_jsonb(r) - 'tenant_id';
end $function$;


-- ── Block 5: reload the API schema ───────────────────────────────────────────
notify pgrst, 'reload schema';
