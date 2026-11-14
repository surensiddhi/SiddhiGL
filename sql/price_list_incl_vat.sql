-- =====================================================================
-- SiddhiGL — Price List (incl. VAT) report   (2026-10-20)
-- Read-only. No change to item prices, Price List screen or billing.
--
--   v_price_list   one row per item per quantity level, with the
--                  selling price incl. VAT (stored price is before VAT
--                  and already includes profit; exempt items unchanged)
--   report 103     "Price List (incl. VAT)" for every tenant
--                  Columns: Item No, HS Code, Item, Qty Level, Selling Price
--
-- Safe to run more than once. Run "without RLS" (like reports_hs_vip.sql).
-- =====================================================================

create or replace view public.v_price_list as
with lv as (
  -- level 1 = price for 1 (item_master.default_rate)
  select im.item_code, 1::numeric as qty, im.default_rate as price
    from item_master im
   where im.tenant_id = current_setting('app.tenant_id', true)
  union all
  -- quantity levels (qty = "this many or more", price = price each)
  select ip.item_code, ip.qty, ip.price
    from item_price ip
   where ip.tenant_id = current_setting('app.tenant_id', true)
     and ip.qty > 1
), x as (
  select lv.item_code, lv.qty, lv.price,
         lead(lv.qty) over (partition by lv.item_code order by lv.qty) as next_qty
    from lv
)
select im.tenant_id,
       im.item_code,
       im.item_name,
       im.hs_code,
       im.unit,
       im.item_group_code,
       im.taxable,
       x.qty                       as qty_from,
       x.next_qty - 1              as qty_to,
       round(x.price, 2)           as price_excl_vat,
       case when im.taxable
            then round(x.price * (1 + coalesce(cc.vat_pct, 0) / 100), 2)
            else round(x.price, 2)
       end                         as selling_price,
       row_number() over (partition by im.item_code order by x.qty) as level_no
  from item_master im
  join x on x.item_code = im.item_code
  left join company_config cc on cc.tenant_id = im.tenant_id
 where im.tenant_id = current_setting('app.tenant_id', true)
   and im.active
   and x.price > 0;

grant select on public.v_price_list to udf_report_reader;

-- ---------------------------------------------------------------------
-- Report 103 for every tenant that already has the standard reports
-- ---------------------------------------------------------------------
insert into udf_reports (tenant_id, report_id, report_title, report_source,
                         source_type, permission, active, created_by, description)
select t.tenant_id, 103, 'Price List (incl. VAT)',
$rpt$select case when p.level_no = 1 then p.item_code end as item_no,
       case when p.level_no = 1 then p.hs_code end as hs_code,
       case when p.level_no = 1
            then p.item_name || case when p.taxable then '' else ' (no VAT)' end
       end as item,
       case when p.qty_to is null and p.level_no = 1 then '1 or more'
            -- CAST(... AS text), never ::text — the report engine reads any ":word" as a parameter
            when p.qty_to is null then cast(trim_scale(p.qty_from) as text) || ' or more'
            when p.qty_to = p.qty_from then cast(trim_scale(p.qty_from) as text)
            else cast(trim_scale(p.qty_from) as text) || ' - ' || cast(trim_scale(p.qty_to) as text)
       end || coalesce(' ' || nullif(trim(p.unit), ''), '') as qty_level,
       p.selling_price
  from v_price_list p
 where (:item_group is null or p.item_group_code = :item_group)
 order by p.item_code, p.qty_from$rpt$,
       'SQL', 'viewer', true, 'claude',
       'Customer price list. All prices include VAT; items marked (no VAT) are VAT-exempt.'
  from (select distinct tenant_id from udf_reports where report_id = 101) t
on conflict (tenant_id, report_id) do update
   set report_title  = excluded.report_title,
       report_source = excluded.report_source,
       description   = excluded.description;

insert into udf_report_param (tenant_id, report_id, param_name, label,
                              data_type, required, default_value, sort_order)
select tenant_id, 103, 'item_group', 'Item group (blank = all)', 'text', false, null, 1
  from udf_reports where report_id = 103
on conflict (tenant_id, report_id, param_name) do nothing;
