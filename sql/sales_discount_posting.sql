-- ============================================================
-- SiddhiGL: post VIP discount to its own "Sales Discount" account
-- (2026-10-13)
--
-- Before: Cr Sales 95 (net of discount).
-- After : Cr Sales 100 (gross), Dr Sales Discount 5.
--         Sales Return reverses it: Dr Sales 100, Cr Sales Discount 5.
-- VAT, party balance and the IRD sales book (taxable/exempt after
-- discount) do not change.
--
-- 1. company_config.sales_discount_account_no (per customer).
-- 2. save_sales_discount_account(tenant, caller, account_no):
--    sets it; must be an active Income-class account; null clears it.
-- 3. bill_save: posting change. If a bill has a discount and the
--    account is not set, the bill will not save (same as VAT Payable).
--
-- Run the whole file once in the Supabase SQL editor.
-- It stops with an error, changing nothing, if bill_save is not
-- exactly as expected.
-- ============================================================

-- ---------- 1. setting ----------
alter table company_config add column if not exists sales_discount_account_no text;

-- ---------- 2. save function ----------
create or replace function public.save_sales_discount_account(
  p_tenant text, p_caller text, p_account_no text)
returns text
language plpgsql
security definer
as $function$
declare v_acct text := nullif(trim(p_account_no), '');
begin
  perform _set_tenant(p_tenant, p_caller);
  if not user_has_rank(p_tenant, p_caller, 'admin') then
    raise exception 'Not authorized to change settings (requires admin)';
  end if;
  if v_acct is not null and not exists (
      select 1 from chart_of_accounts c
        join account_types t on t.tenant_id = c.tenant_id and t.acc_type = c.acc_type
       where c.tenant_id = p_tenant and c.account_no = v_acct
         and c.active and t.acc_class = 'I') then
    raise exception 'Account % is not an active Income account', v_acct;
  end if;
  update company_config cc
     set sales_discount_account_no = v_acct, updated_at = now()
   where cc.tenant_id = p_tenant;
  if not found then
    raise exception 'Company settings are not saved yet. Save the company settings first.';
  end if;
  return v_acct;
end $function$;

-- ---------- 3. bill_save posting ----------
create or replace function pg_temp._patch(p_def text, p_old text, p_new text, p_tag text)
returns text language plpgsql as $f$
declare n int;
begin
  n := (length(p_def) - length(replace(p_def, p_old, ''))) / length(p_old);
  if n <> 1 then raise exception 'Patch %: expected 1 match, found %', p_tag, n; end if;
  return replace(p_def, p_old, p_new);
end $f$;

do $patch$
declare
  v_def text;
  nl text := chr(10);
begin
  select pg_get_functiondef('public.bill_save(jsonb)'::regprocedure) into v_def;
  v_def := replace(v_def, chr(13) || nl, nl);

  if position('v_disc_net_total' in v_def) > 0 then
    raise exception 'Already applied - nothing changed.';
  end if;
  if position('v_item_tx' in v_def) = 0 then
    raise exception 'Run bill_save_gross_vat_fix.sql first.';
  end if;

  -- (1) variables
  v_def := pg_temp._patch(v_def,
    '  v_item_tx boolean;' || nl || 'begin',
    '  v_item_tx boolean;' || nl ||
    '  v_disc_acct text;' || nl ||
    '  v_disc_net_total numeric := 0;' || nl ||
    '  v_nd numeric;' || nl || 'begin', '1');

  -- (2) read the discount account from Company Settings
  v_def := pg_temp._patch(v_def,
    '         coalesce(cc.prices_include_vat, false)' || nl ||
    '    into v_vat_pct, v_vat_payable_acct, v_vat_receivable_acct, v_incl',
    '         coalesce(cc.prices_include_vat, false), cc.sales_discount_account_no' || nl ||
    '    into v_vat_pct, v_vat_payable_acct, v_vat_receivable_acct, v_incl, v_disc_acct', '2');

  -- (3) discount per line in ledger terms (before VAT); when prices
  --     include VAT, the VAT part of the discount is taken out
  v_def := pg_temp._patch(v_def,
    '  v_vat_acct := case when v_is_sales_side then v_vat_payable_acct else v_vat_receivable_acct end;',
    '  v_vat_acct := case when v_is_sales_side then v_vat_payable_acct else v_vat_receivable_acct end;' || nl ||
    nl ||
    '  -- discount for the ledger: sales lines are posted gross, discount separately' || nl ||
    '  v_out := ''[]''::jsonb;' || nl ||
    '  for v_line in select * from jsonb_array_elements(coalesce(v_lines, ''[]''::jsonb))' || nl ||
    '  loop' || nl ||
    '    v_nd := coalesce((v_line->>''discount_amount'')::numeric, 0);' || nl ||
    '    if v_incl and coalesce((v_line->>''taxable'')::boolean, true) then' || nl ||
    '      v_nd := round(v_nd / (1 + v_vat_pct / 100), 2);' || nl ||
    '    end if;' || nl ||
    '    v_disc_net_total := v_disc_net_total + v_nd;' || nl ||
    '    v_out := v_out || jsonb_build_array(v_line || jsonb_build_object(''disc_net'', v_nd));' || nl ||
    '  end loop;' || nl ||
    '  v_lines := v_out;', '3');

  -- (4) discount account must be set when there is a discount
  v_def := pg_temp._patch(v_def,
    '      case when v_is_sales_side then ''VAT Payable'' else ''VAT Receivable'' end;' || nl ||
    '  end if;',
    '      case when v_is_sales_side then ''VAT Payable'' else ''VAT Receivable'' end;' || nl ||
    '  end if;' || nl ||
    '  if v_disc_net_total > 0 and v_disc_acct is null then' || nl ||
    '    raise exception ''Sales Discount account is not configured in Company Settings'';' || nl ||
    '  end if;', '4');

  -- (5) SB: sales lines credited gross
  v_def := pg_temp._patch(v_def,
    'coalesce(v_line->>''description'', v_desc_label), 0, coalesce((v_line->>''amount'')::numeric, 0),',
    'coalesce(v_line->>''description'', v_desc_label), 0,' || nl ||
    '              coalesce((v_line->>''amount'')::numeric, 0) + coalesce((v_line->>''disc_net'')::numeric, 0),', '5');

  -- (6) SB: debit Sales Discount
  v_def := pg_temp._patch(v_def,
    '  else' || nl || '    v_line_no := 0;',
    '    if v_disc_net_total > 0 then' || nl ||
    '      insert into tran_detail (head_id, line_no, account_no, description, debit, credit, tenant_id)' || nl ||
    '      values (v_tran_head_id, v_line_no + 2, v_disc_acct, ''Sales Discount'', v_disc_net_total, 0, v_tenant);' || nl ||
    '    end if;' || nl ||
    nl ||
    '  else' || nl || '    v_line_no := 0;', '6');

  -- (7) SR: sales lines debited gross
  v_def := pg_temp._patch(v_def,
    'coalesce(v_line->>''description'', v_desc_label), coalesce((v_line->>''amount'')::numeric, 0), 0,',
    'coalesce(v_line->>''description'', v_desc_label),' || nl ||
    '              coalesce((v_line->>''amount'')::numeric, 0) + coalesce((v_line->>''disc_net'')::numeric, 0), 0,', '7');

  -- (8) SR: credit Sales Discount
  v_def := pg_temp._patch(v_def,
    '    insert into tran_detail (head_id, line_no, account_no, description, debit, credit,' || nl ||
    '                              party_type, party_code, tenant_id)' || nl ||
    '    values (v_tran_head_id, v_line_no + 1, v_control_acct,',
    '    if v_disc_net_total > 0 then' || nl ||
    '      v_line_no := v_line_no + 1;' || nl ||
    '      insert into tran_detail (head_id, line_no, account_no, description, debit, credit, tenant_id)' || nl ||
    '      values (v_tran_head_id, v_line_no, v_disc_acct, ''Sales Discount'', 0, v_disc_net_total, v_tenant);' || nl ||
    '    end if;' || nl ||
    nl ||
    '    insert into tran_detail (head_id, line_no, account_no, description, debit, credit,' || nl ||
    '                              party_type, party_code, tenant_id)' || nl ||
    '    values (v_tran_head_id, v_line_no + 1, v_control_acct,', '8');

  execute v_def;
  raise notice 'Done: discount now posts to the Sales Discount account.';
end $patch$;
