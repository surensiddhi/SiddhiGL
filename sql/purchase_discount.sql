-- =============================================================================
-- SiddhiGL — Purchase bill discount (24 Nov 2026)
--
-- Purchase Bill / Purchase Return only. Sales side unchanged.
--  * The discount printed on the supplier bill is entered per line (the screen
--    spreads a whole-bill discount over the lines before sending).
--  * Cost price = AFTER discount. The line posts NET to the purchase account,
--    payable and stock. No discount account on purchases.
--  * Gross and discount are kept on bill_detail / bill_head for reporting.
--  * Stock entry rate = net amount / qty (6 decimals). The average cost in
--    item_stock_balance() uses item_trans.rate, so this is what makes the
--    stock cost come out net. bill_detail.rate keeps the supplier's rate.
--  * Discount must be 0 .. line amount, else the save is refused.
--
-- Run the WHOLE file at once with "Run without RLS". Safe to run more than once.
--   1. _bill_save_core   — full new version (fingerprint-checked; no text search)
--   2. lk_items          — + unit (last column), for the screen's pack helper
--   3. Report 105 "Purchase Discount Received" for every tenant
-- =============================================================================


-- ── Block 1: _bill_save_core (full new version — no text search) ────────────
-- Safety check first: stops if the live function is not the 24 Nov version
-- this was built from (or already this new one). Line endings don't matter.
do $chk$
declare m text := md5(replace(pg_get_functiondef('public._bill_save_core(jsonb)'::regprocedure), E'\r\n', E'\n'));
begin
  if position('Purchase side (24 Nov 2026)' in pg_get_functiondef('public._bill_save_core(jsonb)'::regprocedure)) > 0 then
    raise notice '_bill_save_core: already the new version';
  elsif m <> 'a8c4b4618f0096bee17c09d765a09444' then
    raise exception '_bill_save_core was changed since 24 Nov (md5 %). Stop and ask Claude to rebuild this block.', m;
  end if;
end $chk$;

CREATE OR REPLACE FUNCTION public._bill_save_core(payload jsonb)
 RETURNS TABLE(id bigint, bill_no text)
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
declare
  v_tenant text := payload->>'tenant';
  v_caller text := payload->>'caller';
  v_bill_type text := payload->>'bill_type';
  v_payment_mode text := payload->>'payment_mode';
  v_bank_acct text := payload->>'bank_account_no';
  v_party_type text := payload->>'party_type';
  v_party_code text := payload->>'party_code';
  v_bill_date date := coalesce((payload->>'bill_date')::date, current_date);
  v_fy_code text;
  v_seq bigint;
  v_bill_no text;
  v_head_id bigint;
  v_tran_head_id bigint;
  v_vat_pct numeric;
  v_vat_payable_acct text;
  v_vat_receivable_acct text;
  v_vat_acct text;
  v_taxable_total numeric := 0;      -- all lines, after discount, before VAT
  v_vat_total numeric := 0;
  v_grand_total numeric := 0;
  v_line jsonb;
  v_line_no int := 0;
  v_control_acct text;
  v_tracking_mode text;
  v_is_sales_side boolean;
  v_debit_control boolean;
  v_desc_label text;
  v_lines jsonb := payload->'lines';
  v_incl boolean := false;
  v_gross_taxable numeric := 0;
  -- discount
  v_is_vip boolean := false;
  v_out jsonb := '[]'::jsonb;
  v_amt numeric;
  v_disc numeric;
  v_pct numeric;
  v_gross_total numeric := 0;        -- before discount
  v_disc_total numeric := 0;
  v_non_taxable numeric := 0;
  v_item_tx boolean;
  v_disc_acct text;
  v_disc_net_total numeric := 0;
  v_nd numeric;
begin
  perform _set_tenant(v_tenant, v_caller);

  if v_bill_type not in ('SB','PB','SR','PR') then
    raise exception 'Invalid bill_type: %', v_bill_type;
  end if;
  if v_payment_mode not in ('Cash','Bank','Digital','Credit') then
    raise exception 'Invalid payment_mode: %', v_payment_mode;
  end if;
  if v_payment_mode <> 'Credit' and v_bank_acct is null then
    raise exception 'Cash/Bank/Digital bills require a cash/bank account';
  end if;
  if v_payment_mode = 'Credit' and (v_party_type is null or v_party_code is null) then
    raise exception 'Credit bills require a party';
  end if;

  v_is_sales_side := v_bill_type in ('SB','SR');
  v_debit_control := v_bill_type in ('SB','PR');
  v_desc_label := case v_bill_type
    when 'SB' then 'Sales' when 'PB' then 'Purchase'
    when 'SR' then 'Sales Return' else 'Purchase Return' end;

  select cc.vat_pct, cc.vat_payable_account_no, cc.vat_receivable_account_no,
         coalesce(cc.prices_include_vat, false), cc.sales_discount_account_no
    into v_vat_pct, v_vat_payable_acct, v_vat_receivable_acct, v_incl, v_disc_acct
  from company_config cc where cc.tenant_id = v_tenant;
  v_vat_pct := coalesce(v_vat_pct, 0);

  -- VIP discount (sales side, VIP party). Worked out here, never taken
  -- from the screen. amount sent = qty x rate; amount kept = after discount.
  if v_is_sales_side and v_party_code is not null then
    select coalesce(p.is_vip, false) into v_is_vip from parties p
     where p.tenant_id = v_tenant and p.party_type = v_party_type and p.party_code = v_party_code;
    v_is_vip := coalesce(v_is_vip, false);
  end if;

  for v_line in select * from jsonb_array_elements(coalesce(v_lines, '[]'::jsonb))
  loop
    if coalesce(v_line->>'item_code', '') <> '' then
      select im.taxable into v_item_tx from item_master im
       where im.tenant_id = v_tenant and im.item_code = v_line->>'item_code';
      if found then
        v_line := v_line || jsonb_build_object('taxable', coalesce(v_item_tx, true));
      end if;
    end if;
    v_amt  := coalesce((v_line->>'amount')::numeric, 0);
    v_disc := 0;
    -- Purchase side (24 Nov 2026): the discount printed on the supplier bill,
    -- sent by the screen. Cost price = after discount.
    if not v_is_sales_side then
      v_disc := round(coalesce(nullif(v_line->>'discount_amount', '')::numeric, 0), 2);
      if v_disc < 0 or v_disc > v_amt then
        raise exception 'Line discount (%) must be between 0 and the line amount (%)', v_disc, v_amt;
      end if;
    end if;
    if v_is_vip and coalesce(v_line->>'item_code', '') <> '' then
      v_pct  := _item_vip_pct(v_tenant, v_line->>'item_code', coalesce((v_line->>'qty')::numeric, 1));
      v_disc := round(v_amt * v_pct / 100, 2);
    end if;
    v_gross_total := v_gross_total + v_amt;
    v_disc_total  := v_disc_total + v_disc;
    v_out := v_out || jsonb_build_array(
      v_line || jsonb_build_object('amount', v_amt - v_disc, 'discount_amount', v_disc, 'gross_amount', v_amt));
  end loop;
  v_lines := v_out;

  -- Prices include VAT (per customer, sales side): VAT is taken out of the
  -- after-discount amounts.
  v_incl := coalesce(v_incl, false) and v_is_sales_side and v_vat_pct > 0;
  if v_incl then
    select coalesce(sum((l->>'amount')::numeric), 0) into v_gross_taxable
      from jsonb_array_elements(v_lines) l
     where coalesce((l->>'taxable')::boolean, true);
    v_lines := _bill_lines_net(v_lines, v_vat_pct);
  end if;
  v_vat_acct := case when v_is_sales_side then v_vat_payable_acct else v_vat_receivable_acct end;

  -- discount for the ledger: sales lines are posted gross, discount separately
  v_out := '[]'::jsonb;
  for v_line in select * from jsonb_array_elements(coalesce(v_lines, '[]'::jsonb))
  loop
    v_nd := coalesce((v_line->>'discount_amount')::numeric, 0);
    if not v_is_sales_side then v_nd := 0; end if;   -- purchase: posted net, no discount account
    if v_incl and coalesce((v_line->>'taxable')::boolean, true) then
      v_nd := round(v_nd / (1 + v_vat_pct / 100), 2);
    end if;
    v_disc_net_total := v_disc_net_total + v_nd;
    v_out := v_out || jsonb_build_array(v_line || jsonb_build_object('disc_net', v_nd));
  end loop;
  v_lines := v_out;

  select fy.fy_code into v_fy_code from fiscal_year fy
    where fy.tenant_id = v_tenant and fy.is_closed = false
      and v_bill_date between fy.start_date and fy.end_date
    limit 1;
  if v_fy_code is null then
    raise exception 'No open fiscal year covers date %', v_bill_date;
  end if;

  if v_bill_type = 'SB' then
    update fiscal_year set last_bill_no = last_bill_no + 1
      where tenant_id = v_tenant and fy_code = v_fy_code
      returning last_bill_no into v_seq;
  elsif v_bill_type = 'PB' then
    update fiscal_year set last_pur_no = last_pur_no + 1
      where tenant_id = v_tenant and fy_code = v_fy_code
      returning last_pur_no into v_seq;
  elsif v_bill_type = 'SR' then
    update fiscal_year set last_sr_no = last_sr_no + 1
      where tenant_id = v_tenant and fy_code = v_fy_code
      returning last_sr_no into v_seq;
  else
    update fiscal_year set last_pr_no = last_pr_no + 1
      where tenant_id = v_tenant and fy_code = v_fy_code
      returning last_pr_no into v_seq;
  end if;
  v_bill_no := v_bill_type || '-' || v_fy_code || '-' || lpad(v_seq::text, 4, '0');

  select coalesce(sum((l->>'amount')::numeric), 0) into v_taxable_total
  from jsonb_array_elements(v_lines) l;

  select coalesce(sum((l->>'amount')::numeric), 0) into v_non_taxable
  from jsonb_array_elements(v_lines) l
  where not coalesce((l->>'taxable')::boolean, true);

  -- VAT on the taxable part, after discount, once on the bill total
  if v_incl then
    v_vat_total := v_gross_taxable - (v_taxable_total - v_non_taxable);
  else
    v_vat_total := round((v_taxable_total - v_non_taxable) * v_vat_pct / 100, 2);
  end if;

  v_grand_total := v_taxable_total + v_vat_total;

  if v_vat_total > 0 and v_vat_acct is null then
    raise exception '% account is not configured in Company Settings',
      case when v_is_sales_side then 'VAT Payable' else 'VAT Receivable' end;
  end if;
  if v_disc_net_total > 0 and v_disc_acct is null then
    raise exception 'Sales Discount account is not configured in Company Settings';
  end if;

  insert into bill_head (tenant_id, bill_type, bill_no, bill_date, bill_date_nep, fy,
                          party_type, party_code, payment_mode, bank_account_no, due_date,
                          gross_amount, discount_amount, non_taxable_amount,
                          taxable_amount, vat_amount, total_amount, narration, footer_note, prices_include_vat,
                          created_by)
  values (v_tenant, v_bill_type, v_bill_no, v_bill_date, payload->>'bill_date_nep', v_fy_code,
          v_party_type, v_party_code, v_payment_mode, v_bank_acct, (payload->>'due_date')::date,
          v_gross_total, v_disc_total, v_non_taxable,
          v_taxable_total - v_non_taxable, v_vat_total, v_grand_total,
          payload->>'narration', payload->>'footer_note', v_incl,
          v_caller)
  returning bill_head.id into v_head_id;

  for v_line in select * from jsonb_array_elements(v_lines)
  loop
    v_line_no := v_line_no + 1;
    insert into bill_detail (head_id, line_no, item_code, description, qty, rate, amount,
                              taxable, account_no, cost_centre_code, tenant_id, batch_no, expiry_date,
                              hs_code, gross_amount, discount_amount)
    values (v_head_id, v_line_no, v_line->>'item_code', v_line->>'description',
            coalesce((v_line->>'qty')::numeric, 1), coalesce((v_line->>'rate')::numeric, 0),
            coalesce((v_line->>'amount')::numeric, 0), coalesce((v_line->>'taxable')::boolean, true),
            v_line->>'account_no', v_line->>'cost_centre_code', v_tenant,
            v_line->>'batch_no', nullif(v_line->>'expiry_date','')::date,
            (select im.hs_code from item_master im
              where im.tenant_id = v_tenant and im.item_code = v_line->>'item_code'),
            (v_line->>'gross_amount')::numeric,
            coalesce((v_line->>'discount_amount')::numeric, 0));

    if v_line->>'item_code' is not null and v_line->>'item_code' <> '' then
      select im.tracking_mode into v_tracking_mode from item_master im
        where im.tenant_id = v_tenant and im.item_code = v_line->>'item_code';

      if v_tracking_mode = 'QTY' then
        if v_bill_type in ('SB','PR') then
          insert into item_trans (tenant_id, item_code, trans_date, trans_type, ref_type, ref_id,
                                   qty_out, rate, value, created_by)
          values (v_tenant, v_line->>'item_code', v_bill_date, v_bill_type, 'BILL', v_head_id,
                  coalesce((v_line->>'qty')::numeric, 1),
                  case when not v_is_sales_side and coalesce((v_line->>'qty')::numeric, 0) <> 0
                       then round(coalesce((v_line->>'amount')::numeric, 0) / (v_line->>'qty')::numeric, 6)
                       else coalesce((v_line->>'rate')::numeric, 0) end,
                  coalesce((v_line->>'amount')::numeric, 0), v_caller);
        else
          insert into item_trans (tenant_id, item_code, trans_date, trans_type, ref_type, ref_id,
                                   qty_in, rate, value, batch_no, expiry_date, created_by)
          values (v_tenant, v_line->>'item_code', v_bill_date, v_bill_type, 'BILL', v_head_id,
                  coalesce((v_line->>'qty')::numeric, 1),
                  case when not v_is_sales_side and coalesce((v_line->>'qty')::numeric, 0) <> 0
                       then round(coalesce((v_line->>'amount')::numeric, 0) / (v_line->>'qty')::numeric, 6)
                       else coalesce((v_line->>'rate')::numeric, 0) end,
                  coalesce((v_line->>'amount')::numeric, 0), v_line->>'batch_no',
                  nullif(v_line->>'expiry_date','')::date, v_caller);
        end if;
      end if;
    end if;
  end loop;

  insert into tran_head (tenant_id, voucher_no, voucher_date, tran_type, description, status,
                          voucher_date_nep, posted_by, posted_at, fy, tran_source, doc_no)
  values (v_tenant, v_bill_no, v_bill_date, v_bill_type,
          coalesce(payload->>'narration', v_bill_type), 'posted',
          payload->>'bill_date_nep', v_caller, now(), v_fy_code, 'bill', v_bill_no)
  returning tran_head.id into v_tran_head_id;

  update bill_head set tran_head_id = v_tran_head_id where bill_head.id = v_head_id;

  if v_payment_mode = 'Credit' then
    select p.control_account_no into v_control_acct from parties p
      where p.tenant_id = v_tenant and p.party_type = v_party_type and p.party_code = v_party_code;
    if v_control_acct is null then raise exception 'Party has no control account'; end if;
  else
    v_control_acct := v_bank_acct;
  end if;

  if v_debit_control then
    insert into tran_detail (head_id, line_no, account_no, description, debit, credit,
                              cost_centre_code, party_type, party_code, tenant_id)
    values (v_tran_head_id, 1, v_control_acct, coalesce(payload->>'narration', v_desc_label),
            v_grand_total, 0, null,
            case when v_payment_mode = 'Credit' then v_party_type end,
            case when v_payment_mode = 'Credit' then v_party_code end, v_tenant);

    v_line_no := 1;
    for v_line in select * from jsonb_array_elements(v_lines)
    loop
      v_line_no := v_line_no + 1;
      insert into tran_detail (head_id, line_no, account_no, description, debit, credit,
                                cost_centre_code, tenant_id)
      values (v_tran_head_id, v_line_no, v_line->>'account_no',
              coalesce(v_line->>'description', v_desc_label), 0,
              coalesce((v_line->>'amount')::numeric, 0) + coalesce((v_line->>'disc_net')::numeric, 0),
              v_line->>'cost_centre_code', v_tenant);
    end loop;

    if v_vat_total > 0 then
      insert into tran_detail (head_id, line_no, account_no, description, debit, credit, tenant_id)
      values (v_tran_head_id, v_line_no + 1, v_vat_acct,
              case when v_is_sales_side then 'VAT Payable' else 'VAT Receivable' end, 0, v_vat_total, v_tenant);
    end if;

    if v_disc_net_total > 0 then
      insert into tran_detail (head_id, line_no, account_no, description, debit, credit, tenant_id)
      values (v_tran_head_id, v_line_no + 2, v_disc_acct, 'Sales Discount', v_disc_net_total, 0, v_tenant);
    end if;

  else
    v_line_no := 0;
    for v_line in select * from jsonb_array_elements(v_lines)
    loop
      v_line_no := v_line_no + 1;
      insert into tran_detail (head_id, line_no, account_no, description, debit, credit,
                                cost_centre_code, tenant_id)
      values (v_tran_head_id, v_line_no, v_line->>'account_no',
              coalesce(v_line->>'description', v_desc_label),
              coalesce((v_line->>'amount')::numeric, 0) + coalesce((v_line->>'disc_net')::numeric, 0), 0,
              v_line->>'cost_centre_code', v_tenant);
    end loop;

    if v_vat_total > 0 then
      v_line_no := v_line_no + 1;
      insert into tran_detail (head_id, line_no, account_no, description, debit, credit, tenant_id)
      values (v_tran_head_id, v_line_no, v_vat_acct,
              case when v_is_sales_side then 'VAT Payable' else 'VAT Receivable' end, v_vat_total, 0, v_tenant);
    end if;

    if v_disc_net_total > 0 then
      v_line_no := v_line_no + 1;
      insert into tran_detail (head_id, line_no, account_no, description, debit, credit, tenant_id)
      values (v_tran_head_id, v_line_no, v_disc_acct, 'Sales Discount', 0, v_disc_net_total, v_tenant);
    end if;

    insert into tran_detail (head_id, line_no, account_no, description, debit, credit,
                              party_type, party_code, tenant_id)
    values (v_tran_head_id, v_line_no + 1, v_control_acct, coalesce(payload->>'narration', v_desc_label),
            0, v_grand_total,
            case when v_payment_mode = 'Credit' then v_party_type end,
            case when v_payment_mode = 'Credit' then v_party_code end, v_tenant);
  end if;

  return query select v_head_id, v_bill_no;
end $function$;


-- ── Block 2: lk_items + unit ────────────────────────────────────────────────
drop function if exists public.lk_items(text, text, text);
create function public.lk_items(p_tenant text, p_caller text, p_term text default null)
returns table(value text, label text, default_rate numeric, taxable boolean, sales_account_no text,
              purchase_account_no text, tracking_mode text, hs_code text, breaks jsonb,
              vip_disc_pct numeric, unit text)
language plpgsql security definer
as $function$
begin
  perform _set_tenant(p_tenant, p_caller);
  return query
    select i.item_code, i.item_name, i.default_rate, i.taxable, i.sales_account_no,
           i.purchase_account_no, i.tracking_mode, i.hs_code,
           coalesce((select jsonb_agg(jsonb_build_object('qty', ip.qty, 'price', ip.price) order by ip.qty)
                       from item_price ip
                      where ip.tenant_id = i.tenant_id and ip.item_code = i.item_code), '[]'::jsonb),
           i.vip_disc_pct,
           i.unit
    from item_master i
    where i.tenant_id = p_tenant and i.active = true
      and (p_term is null or p_term = '' or i.item_code ilike '%'||p_term||'%' or i.item_name ilike '%'||p_term||'%')
    order by i.item_name limit 50;
end $function$;
grant execute on function public.lk_items(text, text, text) to anon, authenticated, service_role;


-- ── Block 3: report 105 "Purchase Discount Received" (every tenant) ──────────
-- Note: the report engine treats any :word as a parameter — no :: casts here.
do $blk$
declare
  t   text;
  src text := $r$select case when grouping(p.party_name) = 1 then 'GRAND TOTAL'
            else coalesce(p.party_name, h.party_code, '(no supplier)') end as supplier,
       case when grouping(p.party_name) = 1 then null
            when grouping(d.item_code) = 1 then 'Supplier total'
            else d.item_code end as item_code,
       case when grouping(d.item_code) = 1 then null
            else coalesce(max(d.description), max(im.item_name)) end as item_name,
       sum(case when h.bill_type = 'PR' then -d.qty else d.qty end) as qty,
       sum(case when h.bill_type = 'PR' then -1 else 1 end
           * coalesce(d.gross_amount, d.amount + d.discount_amount)) as gross_amount,
       sum(case when h.bill_type = 'PR' then -1 else 1 end * d.discount_amount) as discount_received,
       sum(case when h.bill_type = 'PR' then -1 else 1 end * d.amount) as net_cost
  from v_bill_detail d
  join v_bill_head h on h.id = d.head_id
  left join v_parties p on p.party_type = h.party_type and p.party_code = h.party_code
  left join v_item_master im on im.item_code = d.item_code
 where h.bill_type in ('PB', 'PR') and h.status = 'posted'
   and coalesce(d.discount_amount, 0) <> 0
   and (:from_date is null or h.bill_date >= :from_date)
   and (:to_date is null or h.bill_date <= :to_date)
 group by grouping sets ((p.party_name, h.party_code, d.item_code), (p.party_name, h.party_code), ())
having count(*) > 0
 order by grouping(p.party_name), supplier, grouping(d.item_code), discount_received desc$r$;
begin
  for t in select distinct r.tenant_id from udf_reports r where r.report_id = 102 loop
    if exists (select 1 from udf_reports r where r.tenant_id = t and r.report_id = 105) then
      update udf_reports set report_source = src where tenant_id = t and report_id = 105;
    else
      insert into udf_reports (tenant_id, report_id, report_title, report_source, source_type, permission, active, created_by, description)
      values (t, 105, 'Purchase Discount Received', src, 'SQL', 'viewer', true, 'claude',
              'Discount on supplier bills by supplier and item for a date range (purchases less returns). Stock is valued after this discount.');
    end if;
    insert into udf_report_param (tenant_id, report_id, param_name, label, data_type, required, default_value, sort_order)
    select t, 105, x.n, x.l, 'date', false, null, x.s
      from (values ('from_date', 'From date', 1), ('to_date', 'To date', 2)) x(n, l, s)
     where not exists (select 1 from udf_report_param q
                        where q.tenant_id = t and q.report_id = 105 and q.param_name = x.n);
  end loop;
end $blk$;
