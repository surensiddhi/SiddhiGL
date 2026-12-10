-- =============================================================================
-- 2026-12-10_01_locations_undo.sql — takes 2026-12-10_01_locations.sql back out
--
-- WARNING: transfers and counts are deleted. Count bills stay as normal sales
-- bills (their stock rows then count against the whole company again).
-- Take a backup first. Run the blocks one at a time, in order.
-- =============================================================================

-- BLOCK U1 — menu rows and new functions
delete from public.menus where code in ('78','79','7A');

drop function if exists public.location_type_list(text, text, boolean);
drop function if exists public.location_type_save(text, text, text, text, boolean, boolean, boolean, boolean, boolean, integer, boolean);
drop function if exists public.location_list(text, text, boolean);
drop function if exists public.location_save(text, text, text, text, text, text, text, boolean, boolean, text, text, text, text, boolean);
drop function if exists public.location_stock(text, text, text, date, text, text);
drop function if exists public.stock_transfer_save(jsonb);
drop function if exists public.stock_transfer_list(text, text, date, date);
drop function if exists public.stock_transfer_lines_get(text, text, bigint);
drop function if exists public.stock_transfer_void(text, text, bigint);
drop function if exists public.stock_count_save(jsonb);
drop function if exists public.stock_count_list(text, text, date, date, text);
drop function if exists public.stock_count_lines_get(text, text, bigint);
drop function if exists public.stock_count_void(text, text, bigint);

-- BLOCK U2 — old report functions exactly as they were before 2026-12-10
create or replace function public.item_stock_balance_range(p_tenant text, p_caller text, p_from date, p_to date, p_term text default null::text)
 returns table(item_code text, item_name text, unit text, opening_qty numeric, qty_in numeric, qty_out numeric, balance_qty numeric, avg_rate numeric, balance_value numeric)
 language plpgsql
 security definer
as $function$
begin
  perform _set_tenant(p_tenant, p_caller);

  return query
  with t as (
    select it.item_code,
           sum(case when it.trans_date <  p_from then coalesce(it.qty_in,0) - coalesce(it.qty_out,0) else 0 end) as op,
           sum(case when it.trans_date >= p_from then coalesce(it.qty_in,0)  else 0 end) as qin,
           sum(case when it.trans_date >= p_from then coalesce(it.qty_out,0) else 0 end) as qout,
           sum(coalesce(it.qty_in,0))                    as all_in,
           sum(coalesce(it.qty_in,0) * coalesce(it.rate,0)) as all_in_val
    from item_trans it
    where it.tenant_id = p_tenant
      and it.trans_date <= p_to
    group by it.item_code
  )
  select im.item_code, im.item_name, im.unit,
         t.op, t.qin, t.qout,
         t.op + t.qin - t.qout,
         case when t.all_in > 0 then round(t.all_in_val / t.all_in, 2) else 0 end,
         round((t.op + t.qin - t.qout) *
               case when t.all_in > 0 then t.all_in_val / t.all_in else 0 end, 2)
  from item_master im
  join t on t.item_code = im.item_code
  where im.tenant_id = p_tenant
    and im.tracking_mode = 'QTY'
    and (p_term is null or p_term = '' or im.item_code ilike '%'||p_term||'%' or im.item_name ilike '%'||p_term||'%')
  order by im.item_name;
end $function$;

create or replace function public.item_stock_balance(p_tenant text, p_caller text, p_term text default null::text)
 returns table(item_code text, item_name text, unit text, qty_in numeric, qty_out numeric, balance_qty numeric, avg_rate numeric, balance_value numeric)
 language plpgsql
 security definer
as $function$
begin
  perform _set_tenant(p_tenant, p_caller);
  return query
    select im.item_code, im.item_name, im.unit,
           coalesce(sum(t.qty_in), 0) as qty_in,
           coalesce(sum(t.qty_out), 0) as qty_out,
           coalesce(sum(t.qty_in), 0) - coalesce(sum(t.qty_out), 0) as balance_qty,
           case when coalesce(sum(t.qty_in), 0) > 0
                then round(sum(t.qty_in * t.rate) / sum(t.qty_in), 2)
                else 0 end as avg_rate,
           round((coalesce(sum(t.qty_in), 0) - coalesce(sum(t.qty_out), 0)) *
                 case when coalesce(sum(t.qty_in), 0) > 0
                      then sum(t.qty_in * t.rate) / sum(t.qty_in) else 0 end, 2) as balance_value
    from item_master im
    join item_trans t on t.tenant_id = im.tenant_id and t.item_code = im.item_code
    where im.tenant_id = p_tenant and im.tracking_mode = 'QTY'
      and (p_term is null or p_term = '' or im.item_code ilike '%'||p_term||'%' or im.item_name ilike '%'||p_term||'%')
    group by im.item_code, im.item_name, im.unit
    order by im.item_name;
end $function$;

create or replace function public.item_expiry_report(p_tenant text, p_caller text, p_days_ahead integer default 30)
 returns table(item_code text, item_name text, batch_no text, expiry_date date, qty_in numeric, qty_out numeric, balance_qty numeric)
 language plpgsql
 security definer
as $function$
begin
  perform _set_tenant(p_tenant, p_caller);
  return query
    select im.item_code, im.item_name, t.batch_no, t.expiry_date,
           coalesce(sum(t.qty_in), 0) as qty_in,
           coalesce(sum(t.qty_out), 0) as qty_out,
           coalesce(sum(t.qty_in), 0) - coalesce(sum(t.qty_out), 0) as balance_qty
    from item_trans t
    join item_master im on im.tenant_id = t.tenant_id and im.item_code = t.item_code
    where t.tenant_id = p_tenant and t.expiry_date is not null
      and t.expiry_date <= current_date + (p_days_ahead || ' days')::interval
    group by im.item_code, im.item_name, t.batch_no, t.expiry_date
    having coalesce(sum(t.qty_in), 0) - coalesce(sum(t.qty_out), 0) > 0
    order by t.expiry_date;
end $function$;

create or replace function public.item_trans_list(p_tenant text, p_caller text, p_item_code text, p_from date default null::date, p_to date default null::date)
 returns table(seq bigint, trans_date date, trans_type text, ref_type text, ref_id bigint, ref_no text, party_name text, qty_in numeric, qty_out numeric, balance numeric, rate numeric, value numeric, remarks text)
 language plpgsql
 security definer
as $function$
-- Item Ledger (24 Nov 2026): opening balance before p_from, then each movement
-- in the date range with a running balance. ref_type/ref_id let the screen open
-- the source document (BILL → bill detail). Read-only.
declare
  v_open numeric := 0;
begin
  perform _set_tenant(p_tenant, p_caller);

  if p_from is not null then
    select coalesce(sum(coalesce(t.qty_in,0) - coalesce(t.qty_out,0)), 0) into v_open
    from item_trans t
    where t.tenant_id = p_tenant and t.item_code = p_item_code and t.trans_date < p_from;
  end if;

  return query
  select 0::bigint, p_from, 'OPEN'::text, null::text, null::bigint, null::text, 'Opening balance'::text,
         null::numeric, null::numeric, v_open, null::numeric, null::numeric, null::text
  union all
  select x.rn, x.trans_date, x.trans_type, x.ref_type, x.ref_id, x.ref_no, x.party_name, x.qty_in, x.qty_out,
         v_open + sum(coalesce(x.qty_in,0) - coalesce(x.qty_out,0)) over (order by x.rn),
         x.rate, x.value, x.remarks
  from (
    select row_number() over (order by t.trans_date, t.id) as rn,
           t.trans_date, t.trans_type, t.ref_type, t.ref_id,
           case t.ref_type
             when 'BILL'   then b.bill_no
             when 'ADJ'    then a.adj_no
             when 'IMPORT' then s.shipment_no
             else null end as ref_no,
           case t.ref_type
             when 'BILL'   then (select p.party_name from parties p
                                  where p.tenant_id = b.tenant_id and p.party_type = b.party_type and p.party_code = b.party_code)
             when 'IMPORT' then s.supplier_name
             when 'ADJ'    then a.reason
             else null end as party_name,
           nullif(t.qty_in, 0) as qty_in, nullif(t.qty_out, 0) as qty_out,
           t.rate, t.value, t.remarks
    from item_trans t
    left join bill_head b        on t.ref_type = 'BILL'   and b.id = t.ref_id and b.tenant_id = t.tenant_id
    left join stock_adjustment a on t.ref_type = 'ADJ'    and a.id = t.ref_id and a.tenant_id = t.tenant_id
    left join import_shipment s  on t.ref_type = 'IMPORT' and s.id = t.ref_id and s.tenant_id = t.tenant_id
    where t.tenant_id = p_tenant and t.item_code = p_item_code
      and (p_from is null or t.trans_date >= p_from)
      and (p_to   is null or t.trans_date <= p_to)
  ) x
  order by 1;
end $function$;

drop function if exists public.item_stock_balance_loc(text, text, date, date, text, text);
drop function if exists public.item_trans_list_loc(text, text, text, date, date, text);

-- BLOCK U3 — stock ledger back to one pool
drop trigger if exists trg_item_trans_location on public.item_trans;
drop function if exists public._item_trans_set_location();

delete from public.item_trans where trans_type in ('TRF_IN','TRF_OUT');
alter table public.item_trans drop constraint if exists fk_item_trans_location;
drop index if exists public.ix_item_trans_location;
alter table public.item_trans drop column if exists location_code;
alter table public.item_trans drop constraint if exists item_trans_trans_type_check;
alter table public.item_trans add constraint item_trans_trans_type_check
  check (trans_type = any (array['SB','PB','SR','PR','ADJ_LOSS','ADJ_DAMAGE','OPEN','IMP']));

alter table public.bill_head drop constraint if exists fk_bill_head_location;
alter table public.bill_head drop column if exists location_code;

-- BLOCK U4 — tables and helpers
drop table if exists public.stock_count_line;
drop table if exists public.stock_count;
drop table if exists public.stock_transfer_line;
drop table if exists public.stock_transfer;
drop table if exists public.location;
drop table if exists public.location_type;

drop function if exists public._loc_item_qty(text, text, text, date, text);
drop function if exists public._item_avg_rate(text, text, date);
drop function if exists public._check_lock_date(text, date);
drop function if exists public._location_seed(text);

notify pgrst, 'reload schema';
