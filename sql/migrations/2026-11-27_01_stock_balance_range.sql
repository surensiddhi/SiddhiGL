-- 2026-11-27_01_stock_balance_range.sql
-- Stock Balance with a date range (From / To).
-- NEW function only; the old item_stock_balance stays as it is (nothing else breaks).
--
--   opening_qty  = all In - Out before p_from
--   qty_in       = In  between p_from and p_to
--   qty_out      = Out between p_from and p_to
--   balance_qty  = opening_qty + qty_in - qty_out   (stock on p_to)
--   avg_rate     = weighted average of all In rates up to p_to (same rule as before)
--   balance_value= balance_qty x avg_rate
--
-- Items shown: QTY-tracked items with any movement on or before p_to.
-- Read-only. Run in the Supabase SQL editor on TEST first.

create or replace function public.item_stock_balance_range(
  p_tenant  text,
  p_caller  text,
  p_from    date,
  p_to      date,
  p_term    text default null
)
returns table(
  item_code     text,
  item_name     text,
  unit          text,
  opening_qty   numeric,
  qty_in        numeric,
  qty_out       numeric,
  balance_qty   numeric,
  avg_rate      numeric,
  balance_value numeric
)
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

grant execute on function public.item_stock_balance_range(text, text, date, date, text) to anon, authenticated;

notify pgrst, 'reload schema';
