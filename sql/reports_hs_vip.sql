-- ============================================================
-- SiddhiGL: two saved reports (2026-10-13), for every tenant
--   101  Missing HS Codes     - active items with no HS code,
--                               most recently sold first
--   102  VIP Discount Given   - discount by party and item,
--                               sales less returns, with subtotals
-- Uses the existing report engine (Reports menu); no deploy needed.
--
-- The report engine may only read the v_ views, so the newer
-- columns (HS code, VIP, discount) are added to the END of four
-- views. Existing columns, order and grants are unchanged.
--
-- Run the whole file once in the Supabase SQL editor.
-- Safe to re-run: reports 101/102 are replaced.
-- ============================================================

-- ---------- 1. views: add newer columns at the end ----------
create or replace view public.v_item_master as
 select tenant_id, item_code, item_name, unit, sales_account_no, purchase_account_no,
        default_rate, taxable, active, created_at, tracking_mode, item_group_code,
        hs_code, vip_disc_pct
   from item_master
  where tenant_id = current_setting('app.tenant_id', true);

create or replace view public.v_bill_detail as
 select id, head_id, line_no, item_code, description, qty, rate, amount, taxable,
        account_no, cost_centre_code, tenant_id, batch_no, expiry_date,
        hs_code, gross_amount, discount_amount
   from bill_detail
  where tenant_id = current_setting('app.tenant_id', true);

create or replace view public.v_bill_head as
 select id, tenant_id, bill_type, bill_no, bill_date, bill_date_nep, fy, party_type, party_code,
        payment_mode, bank_account_no, due_date, taxable_amount, vat_amount, total_amount,
        narration, footer_note, status, tran_head_id, created_by, created_at, voided_at, voided_by,
        gross_amount, discount_amount, non_taxable_amount
   from bill_head
  where tenant_id = current_setting('app.tenant_id', true);

create or replace view public.v_parties as
 select party_type, party_code, party_name, address, mobile, email, tax_number, tax_type,
        control_account_no, active, tenant_id, due_days,
        is_vip
   from parties
  where tenant_id = current_setting('app.tenant_id', true);

-- ---------- 2. the two reports, every tenant ----------
with src as (
  select 101::bigint as report_id,
         'Missing HS Codes'::text as title,
         'Active items with no HS code, most recently sold first. Local goods may rightly stay blank; imported goods need a code.'::text as descr,
$r101$select im.item_code, im.item_name, im.unit, im.item_group_code as item_group,
       case when im.taxable then 'Yes' else 'No' end as vat,
       ls.last_sold
  from v_item_master im
  left join lateral (
    select max(h.bill_date) as last_sold
      from v_bill_detail d
      join v_bill_head h on h.id = d.head_id
     where d.item_code = im.item_code
       and h.bill_type = 'SB' and h.status = 'posted'
  ) ls on true
 where im.active
   and coalesce(trim(im.hs_code), '') = ''
 order by ls.last_sold desc nulls last, im.item_code$r101$::text as sql
  union all
  select 102, 'VIP Discount Given',
         'VIP discount by party and item for a date range (sales less returns), with party subtotals and a grand total.',
$r102$select case when grouping(p.party_name) = 1 then 'GRAND TOTAL'
            else coalesce(p.party_name, h.party_code) end as party,
       case when grouping(p.party_name) = 1 then null
            when grouping(d.item_code) = 1 then 'Party total'
            else d.item_code end as item_code,
       case when grouping(d.item_code) = 1 then null
            else coalesce(max(d.description), max(im.item_name)) end as item_name,
       sum(case when h.bill_type = 'SR' then -d.qty else d.qty end) as qty,
       sum(case when h.bill_type = 'SR' then -1 else 1 end
           * coalesce(d.gross_amount, d.amount + d.discount_amount)) as gross_amount,
       sum(case when h.bill_type = 'SR' then -1 else 1 end * d.discount_amount) as discount_given
  from v_bill_detail d
  join v_bill_head h on h.id = d.head_id
  left join v_parties p on p.party_type = h.party_type and p.party_code = h.party_code
  left join v_item_master im on im.item_code = d.item_code
 where h.bill_type in ('SB', 'SR') and h.status = 'posted'
   and coalesce(d.discount_amount, 0) <> 0
   and (:from_date is null or h.bill_date >= :from_date)
   and (:to_date is null or h.bill_date <= :to_date)
 group by grouping sets ((p.party_name, h.party_code, d.item_code), (p.party_name, h.party_code), ())
having count(*) > 0
 order by grouping(p.party_name), party, grouping(d.item_code), discount_given desc$r102$
), ins as (
  insert into udf_reports (tenant_id, report_id, report_title, report_source, source_type, permission, active, created_by, description)
  select t.tenant_id, s.report_id, s.title, s.sql, 'SQL', 'viewer', true, 'claude', s.descr
    from tenants t cross join src s
  on conflict (tenant_id, report_id) do update
     set report_title = excluded.report_title, report_source = excluded.report_source,
         description = excluded.description, active = true
  returning tenant_id, report_id
)
select count(*) as reports_saved from ins;

insert into udf_report_param (tenant_id, report_id, param_name, label, data_type, required, default_value, sort_order)
select t.tenant_id, 102, v.param_name, v.label, 'date', false, null, v.sort_order
  from tenants t
  cross join (values ('from_date', 'From date', 1), ('to_date', 'To date', 2)) as v(param_name, label, sort_order)
on conflict (tenant_id, report_id, param_name) do update
   set label = excluded.label, data_type = excluded.data_type, sort_order = excluded.sort_order;
