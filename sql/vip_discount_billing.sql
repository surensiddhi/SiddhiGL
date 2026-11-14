-- =====================================================================
-- SiddhiGL — VIP discount and government-format VAT bill (13 Oct 2026)
--
-- Agreed rules:
--  * Prices are entered BEFORE VAT (wholesale). SUPER switched to this.
--  * Bill: rate before VAT, amount = qty x rate, total, less discount,
--    VAT 13% on taxable lines only. Exempt lines are non-taxable.
--  * VIP discount % lives on the item; VIP yes/no lives on the party.
--    It applies only within the item's first price level: from 1 up to
--    just before the first quantity break. No breaks = every quantity.
--  * The discount is worked out here, in the database, never trusted
--    from the screen. Sales bills and sales returns only.
--  * Discount reduces sales (the sales line posts the net amount).
--  * bill_head.taxable_amount now means the TAXABLE part only (before it
--    held all lines). No bill had been saved yet in any tenant.
-- Safe to run more than once.
-- =====================================================================

-- 1. Columns ----------------------------------------------------------
alter table item_master add column if not exists vip_disc_pct numeric(5,2) not null default 0;
alter table item_master drop constraint if exists item_master_vip_disc_pct_chk;
alter table item_master add constraint item_master_vip_disc_pct_chk check (vip_disc_pct between 0 and 100);

alter table parties add column if not exists is_vip boolean not null default false;

alter table bill_detail add column if not exists discount_amount numeric(14,2) not null default 0;

alter table bill_head add column if not exists gross_amount       numeric(14,2);
alter table bill_head add column if not exists discount_amount    numeric(14,2) not null default 0;
alter table bill_head add column if not exists non_taxable_amount numeric(14,2) not null default 0;

-- 2. VIP discount % for an item at a quantity ------------------------
create or replace function _item_vip_pct(p_tenant text, p_item_code text, p_qty numeric)
returns numeric
language plpgsql stable security definer
as $$
declare
  v_pct   numeric;
  v_first numeric;
begin
  select coalesce(im.vip_disc_pct, 0) into v_pct
    from item_master im
   where im.tenant_id = p_tenant and im.item_code = p_item_code;
  if coalesce(v_pct, 0) <= 0 then return 0; end if;

  -- first quantity break; VIP only below it
  select min(ip.qty) into v_first
    from item_price ip
   where ip.tenant_id = p_tenant and ip.item_code = p_item_code;

  if v_first is not null and coalesce(p_qty, 0) >= v_first then return 0; end if;
  return v_pct;
end $$;
revoke all on function _item_vip_pct(text, text, numeric) from public, anon, authenticated;

-- 3. bill_save ----------------------------------------------------------
create or replace function public.bill_save(payload jsonb)
 returns table(id bigint, bill_no text)
 language plpgsql
 security definer
as $function$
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
         coalesce(cc.prices_include_vat, false)
    into v_vat_pct, v_vat_payable_acct, v_vat_receivable_acct, v_incl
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
    v_amt  := coalesce((v_line->>'amount')::numeric, 0);
    v_disc := 0;
    if v_is_vip and coalesce(v_line->>'item_code', '') <> '' then
      v_pct  := _item_vip_pct(v_tenant, v_line->>'item_code', coalesce((v_line->>'qty')::numeric, 1));
      v_disc := round(v_amt * v_pct / 100, 2);
    end if;
    v_gross_total := v_gross_total + v_amt;
    v_disc_total  := v_disc_total + v_disc;
    v_out := v_out || jsonb_build_array(
      v_line || jsonb_build_object('amount', v_amt - v_disc, 'discount_amount', v_disc));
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
                  coalesce((v_line->>'qty')::numeric, 1), coalesce((v_line->>'rate')::numeric, 0),
                  coalesce((v_line->>'amount')::numeric, 0), v_caller);
        else
          insert into item_trans (tenant_id, item_code, trans_date, trans_type, ref_type, ref_id,
                                   qty_in, rate, value, batch_no, expiry_date, created_by)
          values (v_tenant, v_line->>'item_code', v_bill_date, v_bill_type, 'BILL', v_head_id,
                  coalesce((v_line->>'qty')::numeric, 1), coalesce((v_line->>'rate')::numeric, 0),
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
              coalesce(v_line->>'description', v_desc_label), 0, coalesce((v_line->>'amount')::numeric, 0),
              v_line->>'cost_centre_code', v_tenant);
    end loop;

    if v_vat_total > 0 then
      insert into tran_detail (head_id, line_no, account_no, description, debit, credit, tenant_id)
      values (v_tran_head_id, v_line_no + 1, v_vat_acct,
              case when v_is_sales_side then 'VAT Payable' else 'VAT Receivable' end, 0, v_vat_total, v_tenant);
    end if;

  else
    v_line_no := 0;
    for v_line in select * from jsonb_array_elements(v_lines)
    loop
      v_line_no := v_line_no + 1;
      insert into tran_detail (head_id, line_no, account_no, description, debit, credit,
                                cost_centre_code, tenant_id)
      values (v_tran_head_id, v_line_no, v_line->>'account_no',
              coalesce(v_line->>'description', v_desc_label), coalesce((v_line->>'amount')::numeric, 0), 0,
              v_line->>'cost_centre_code', v_tenant);
    end loop;

    if v_vat_total > 0 then
      v_line_no := v_line_no + 1;
      insert into tran_detail (head_id, line_no, account_no, description, debit, credit, tenant_id)
      values (v_tran_head_id, v_line_no, v_vat_acct,
              case when v_is_sales_side then 'VAT Payable' else 'VAT Receivable' end, v_vat_total, 0, v_tenant);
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

-- 4. Read functions: return the new fields -----------------------------
drop function if exists bill_get(text, text, bigint);
create function bill_get(p_tenant text, p_caller text, p_id bigint)
 returns table(id bigint, bill_type text, bill_no text, bill_date date, bill_date_nep text,
               party_type text, party_code text, payment_mode text, bank_account_no text,
               due_date date, taxable_amount numeric, vat_amount numeric, total_amount numeric,
               narration text, footer_note text, status text,
               gross_amount numeric, discount_amount numeric, non_taxable_amount numeric)
 language plpgsql security definer
as $$
begin
  perform _set_tenant(p_tenant, p_caller);
  return query
    select b.id, b.bill_type, b.bill_no, b.bill_date, b.bill_date_nep, b.party_type, b.party_code,
           b.payment_mode, b.bank_account_no, b.due_date, b.taxable_amount, b.vat_amount,
           b.total_amount, b.narration, b.footer_note, b.status,
           b.gross_amount, b.discount_amount, b.non_taxable_amount
    from bill_head b where b.tenant_id = p_tenant and b.id = p_id;
end $$;

drop function if exists bill_lines_get(text, text, bigint);
create function bill_lines_get(p_tenant text, p_caller text, p_head_id bigint)
 returns table(line_no integer, item_code text, description text, qty numeric, rate numeric,
               amount numeric, taxable boolean, account_no text, cost_centre_code text,
               hs_code text, discount_amount numeric)
 language plpgsql security definer
as $$
begin
  perform _set_tenant(p_tenant, p_caller);
  return query
    select d.line_no, d.item_code, d.description, d.qty, d.rate, d.amount, d.taxable,
           d.account_no, d.cost_centre_code, d.hs_code, d.discount_amount
    from bill_detail d
    join bill_head b on b.id = d.head_id
    where b.tenant_id = p_tenant and d.head_id = p_head_id
    order by d.line_no;
end $$;

-- VAT register: exempt and taxable now read straight from the bill
create or replace function bill_vat_register(p_tenant text, p_caller text, p_bill_type text,
                                             p_from date default null, p_to date default null)
 returns table(bill_id bigint, bill_date date, bill_date_nep text, bill_no text, party_name text,
               party_pan text, item_desc text, qty numeric, unit text, total_amount numeric,
               exempt_amount numeric, taxable_amount numeric, vat_amount numeric)
 language plpgsql security definer
as $$
begin
  perform _set_tenant(p_tenant, p_caller);
  if p_bill_type not in ('SB','PB','SR','PR') then
    raise exception 'Invalid bill_type: %', p_bill_type;
  end if;
  return query
  select bh.id, bh.bill_date, bh.bill_date_nep, bh.bill_no,
    coalesce(p.party_name, case when bh.bill_type in ('SB','SR') then 'Cash Sale' else 'Cash Purchase' end),
    p.tax_number,
    case when lc.n = 1 then lc.only_desc end,
    case when lc.n = 1 then lc.only_qty end,
    case when lc.n = 1 then im.unit end,
    bh.total_amount,
    coalesce(bh.non_taxable_amount, 0),
    bh.taxable_amount,
    bh.vat_amount
  from bill_head bh
  left join parties p on p.tenant_id = bh.tenant_id and p.party_type = bh.party_type and p.party_code = bh.party_code
  left join lateral (
    select count(*) as n, min(bd.description) as only_desc, min(bd.qty) as only_qty, min(bd.item_code) as only_item
    from bill_detail bd where bd.head_id = bh.id
  ) lc on true
  left join item_master im on im.tenant_id = bh.tenant_id and im.item_code = lc.only_item
  where bh.tenant_id = p_tenant and bh.bill_type = p_bill_type and bh.status = 'posted'
    and (p_from is null or bh.bill_date >= p_from)
    and (p_to   is null or bh.bill_date <= p_to)
  order by bh.bill_date, bh.bill_no;
end $$;

-- 5. Items: VIP discount % ---------------------------------------------
drop function if exists lk_items(text, text, text);
create function lk_items(p_tenant text, p_caller text, p_term text default null)
 returns table(value text, label text, default_rate numeric, taxable boolean, sales_account_no text,
               purchase_account_no text, tracking_mode text, hs_code text, breaks jsonb,
               vip_disc_pct numeric)
 language plpgsql security definer
as $$
begin
  perform _set_tenant(p_tenant, p_caller);
  return query
    select i.item_code, i.item_name, i.default_rate, i.taxable, i.sales_account_no,
           i.purchase_account_no, i.tracking_mode, i.hs_code,
           coalesce((select jsonb_agg(jsonb_build_object('qty', ip.qty, 'price', ip.price) order by ip.qty)
                       from item_price ip
                      where ip.tenant_id = i.tenant_id and ip.item_code = i.item_code), '[]'::jsonb),
           i.vip_disc_pct
    from item_master i
    where i.tenant_id = p_tenant and i.active = true
      and (p_term is null or p_term='' or i.item_code ilike '%'||p_term||'%' or i.item_name ilike '%'||p_term||'%')
    order by i.item_name limit 50;
end $$;

drop function if exists item_list(text, text, boolean, text);
create function item_list(p_tenant text, p_caller text, p_include_inactive boolean default true, p_term text default null)
 returns table(item_code text, item_name text, unit text, sales_account_no text, purchase_account_no text,
               default_rate numeric, taxable boolean, active boolean, tracking_mode text,
               item_group_code text, item_group_name text, hs_code text, hs_description text,
               vip_disc_pct numeric)
 language plpgsql security definer
as $$
begin
  perform _set_tenant(p_tenant, p_caller);
  return query
    select i.item_code, i.item_name, i.unit, i.sales_account_no, i.purchase_account_no,
           i.default_rate, i.taxable, i.active, i.tracking_mode, i.item_group_code, g.name,
           i.hs_code, h.description, i.vip_disc_pct
    from item_master i
    left join item_group g on g.tenant_id = i.tenant_id and g.code = i.item_group_code
    left join hs_code    h on h.tenant_id = i.tenant_id and h.code = i.hs_code
    where i.tenant_id = p_tenant
      and (p_include_inactive or i.active = true)
      and (p_term is null
           or i.item_code ilike '%'||p_term||'%'
           or i.item_name ilike '%'||p_term||'%'
           or i.hs_code   ilike '%'||p_term||'%')
    order by i.item_name;
end $$;

-- item_save: new last parameter p_vip_disc_pct. Null = keep what is there
-- (so older callers, e.g. the import, never wipe it).
drop function if exists item_save(text, text, text, text, text, text, text, numeric, boolean, boolean, text, text, text, text);
create function item_save(p_tenant text, p_caller text, p_item_code text, p_item_name text, p_unit text,
                          p_sales_account_no text, p_purchase_account_no text, p_default_rate numeric,
                          p_taxable boolean, p_active boolean, p_tracking_mode text default 'QTY',
                          p_item_group_code text default null, p_orig_code text default null,
                          p_hs_code text default null, p_vip_disc_pct numeric default null)
 returns void
 language plpgsql security definer
as $$
declare
  v_hs        text := nullif(regexp_replace(coalesce(p_hs_code, ''), '[.\s]', '', 'g'), '');
  v_hs_active boolean;
  v_hs_old    text;
begin
  perform _set_tenant(p_tenant, p_caller);
  if not user_has_rank(p_caller, 'manager') then
    raise exception 'Insufficient permission to save items';
  end if;
  if p_tracking_mode not in ('NONE','QTY') then
    raise exception 'Invalid tracking mode: %', p_tracking_mode;
  end if;
  if p_vip_disc_pct is not null and (p_vip_disc_pct < 0 or p_vip_disc_pct > 100) then
    raise exception 'VIP discount must be between 0 and 100 percent';
  end if;

  if v_hs is not null then
    select h.active into v_hs_active from hs_code h where h.tenant_id = p_tenant and h.code = v_hs;
    if not found then
      raise exception 'HS code % is not in the HS Code list', v_hs;
    end if;
    if not v_hs_active then
      select i.hs_code into v_hs_old from item_master i
       where i.tenant_id = p_tenant and i.item_code = coalesce(p_orig_code, p_item_code);
      if v_hs_old is distinct from v_hs then
        raise exception 'HS code % is inactive and cannot be selected', v_hs;
      end if;
    end if;
  end if;

  if p_orig_code is not null and p_orig_code <> p_item_code then
    update item_master set item_code = p_item_code where tenant_id = p_tenant and item_code = p_orig_code;
  end if;

  insert into item_master (tenant_id, item_code, item_name, unit, sales_account_no,
                            purchase_account_no, default_rate, taxable, active, tracking_mode,
                            item_group_code, hs_code, vip_disc_pct)
  values (p_tenant, p_item_code, p_item_name, p_unit, p_sales_account_no,
          p_purchase_account_no, p_default_rate, p_taxable, p_active, p_tracking_mode,
          p_item_group_code, v_hs, coalesce(p_vip_disc_pct, 0))
  on conflict (tenant_id, item_code) do update
    set item_name = excluded.item_name, unit = excluded.unit,
        sales_account_no = excluded.sales_account_no, purchase_account_no = excluded.purchase_account_no,
        default_rate = excluded.default_rate, taxable = excluded.taxable, active = excluded.active,
        tracking_mode = excluded.tracking_mode, item_group_code = excluded.item_group_code,
        hs_code = excluded.hs_code,
        vip_disc_pct = coalesce(p_vip_disc_pct, item_master.vip_disc_pct);
end $$;

-- 6. Parties: VIP flag ---------------------------------------------------
drop function if exists list_parties(text, text, text, text, text);
create function list_parties(p_tenant text, p_caller text, p_party_type text default null,
                             p_status text default 'active', p_term text default null)
 returns table(party_type text, party_type_desc text, party_code text, party_name text, address text,
               mobile text, email text, tax_number text, tax_type text, control_account_no text,
               control_account_name text, active boolean, due_days integer, credit_limit numeric,
               account_officer text, account_officer_name text, is_vip boolean)
 language plpgsql
as $$
begin
  perform _set_tenant(p_tenant, p_caller);
  return query
    select p.party_type, pt.description, p.party_code, p.party_name, p.address,
           p.mobile, p.email, p.tax_number, p.tax_type::text, p.control_account_no, c.name, p.active,
           p.due_days, p.credit_limit, p.account_officer, u.full_name, p.is_vip
    from parties p
    join party_types pt on pt.party_type=p.party_type and pt.tenant_id=p.tenant_id
    left join chart_of_accounts c on c.account_no=p.control_account_no and c.tenant_id=p.tenant_id
    left join users u on u.tenant_id=p.tenant_id and u.username=p.account_officer
    where p.tenant_id = p_tenant
      and (p_party_type is null or p.party_type=p_party_type)
      and (p_status='all' or (p_status='active' and p.active=true) or (p_status='inactive' and p.active=false))
      and (p_term is null or p_term=''
        or p.party_code ilike '%'||p_term||'%'
        or p.party_name ilike '%'||p_term||'%'
        or p.mobile     ilike '%'||p_term||'%')
    order by p.party_type, p.party_code;
end $$;

drop function if exists lk_parties(text, text, text);
create function lk_parties(p_tenant text, p_caller text, p_term text default null)
 returns table(value text, label text, party_type text, control_account_no text, is_vip boolean)
 language plpgsql
as $$
begin
  perform _set_tenant(p_tenant, p_caller);
  return query
    select p.party_code, p.party_code || ' — ' || p.party_name, p.party_type, p.control_account_no, p.is_vip
    from parties p
    where p.tenant_id = p_tenant and p.active = true
      and (p_term is null or p_term = ''
           or p.party_name ilike '%' || p_term || '%'
           or p.party_code ilike '%' || p_term || '%')
    order by p.party_name
    limit 50;
end $$;

-- save_party: new last parameter p_is_vip. Null = keep what is there.
drop function if exists save_party(text, text, text, text, text, text, text, text, text, text, text, boolean, integer, numeric, text, text);
create function save_party(p_tenant text, p_caller text, p_party_type text, p_party_code text,
                           p_party_name text, p_control_account_no text, p_address text default null,
                           p_mobile text default null, p_email text default null,
                           p_tax_number text default null, p_tax_type text default null,
                           p_active boolean default true, p_due_days integer default null,
                           p_credit_limit numeric default null, p_orig_code text default null,
                           p_account_officer text default null, p_is_vip boolean default null)
 returns text
 language plpgsql security definer
as $$
declare v_code text := nullif(trim(coalesce(p_party_code,'')),'');
        v_orig text := nullif(trim(coalesce(p_orig_code,'')),''); v_req boolean;
        v_officer text := nullif(trim(coalesce(p_account_officer,'')),'');
begin
  perform _set_tenant(p_tenant, p_caller);
  if p_party_name is null or trim(p_party_name)='' then raise exception 'Party name is required'; end if;
  if p_party_type is null or trim(p_party_type)='' then raise exception 'Party type is required'; end if;
  if p_control_account_no is null or trim(p_control_account_no)='' then raise exception 'Control account is required'; end if;
  if p_credit_limit is not null and p_credit_limit < 0 then raise exception 'Credit limit cannot be negative'; end if;

  select requires_party into v_req from chart_of_accounts
   where account_no=p_control_account_no and tenant_id=p_tenant;
  if not found then raise exception 'Control account % does not exist', p_control_account_no; end if;
  if v_req is not true then raise exception 'Account % is not a control account', p_control_account_no; end if;

  if v_officer is not null and not exists (select 1 from users where tenant_id=p_tenant and username=v_officer) then
    raise exception 'Account officer % does not exist', v_officer;
  end if;

  if v_orig is null then
    if v_code is null then v_code := next_party_code(p_tenant, p_caller, p_party_type); end if;
    insert into parties
      (tenant_id, party_type, party_code, party_name, address, mobile, email,
       tax_number, tax_type, control_account_no, active, due_days, credit_limit, account_officer, is_vip)
    values
      (p_tenant, p_party_type, v_code, trim(p_party_name), p_address, p_mobile, p_email,
       p_tax_number, p_tax_type, p_control_account_no, coalesce(p_active,true), p_due_days, p_credit_limit,
       v_officer, coalesce(p_is_vip, false));
  else
    update parties set
      party_name=trim(p_party_name), address=p_address, mobile=p_mobile, email=p_email,
      tax_number=p_tax_number, tax_type=p_tax_type, control_account_no=p_control_account_no,
      active=coalesce(p_active,true), due_days=p_due_days, credit_limit=p_credit_limit,
      account_officer=v_officer, is_vip=coalesce(p_is_vip, is_vip)
    where tenant_id=p_tenant and party_type=p_party_type and party_code=v_orig;
    if not found then raise exception 'Party %/% not found', p_party_type, v_orig; end if;
    v_code := v_orig;
  end if;
  return v_code;
end $$;

notify pgrst, 'reload schema';
