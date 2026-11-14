-- ============================================================
-- SiddhiGL: discount-account guard + safe bill void (2026-10-13)
--
-- 1. save_sales_discount_account: refuses an account that any item
--    uses as its sales account (the discount would vanish into Sales).
-- 2. bill_void: now also removes the bill's stock movement, so a
--    voided bill no longer changes stock. (Before: ledger reversed,
--    stock left as if the bill still stood.) The voided bill itself
--    stays on file, marked voided, with who/when.
--    Permission check is now tied to the user's own tenant.
--
-- Run the whole file once in the Supabase SQL editor
-- (choose "Run without RLS" if asked).
-- ============================================================

-- ---------- 1. guard ----------
create or replace function public.save_sales_discount_account(
  p_tenant text, p_caller text, p_account_no text)
returns text
language plpgsql
security definer
as $function$
declare
  v_acct  text := nullif(trim(p_account_no), '');
  v_items int;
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
  if v_acct is not null then
    select count(*) into v_items from item_master im
     where im.tenant_id = p_tenant and im.sales_account_no = v_acct;
    if v_items > 0 then
      raise exception 'Account % is the sales account of % item(s), so the discount would be hidden inside Sales. Create a separate "Sales Discount" account and pick that.', v_acct, v_items;
    end if;
  end if;
  update company_config cc
     set sales_discount_account_no = v_acct, updated_at = now()
   where cc.tenant_id = p_tenant;
  if not found then
    raise exception 'Company settings are not saved yet. Save the company settings first.';
  end if;
  return v_acct;
end $function$;

-- ---------- 2. safe void ----------
create or replace function public.bill_void(p_head_id bigint, p_tenant text, p_caller text)
returns void
language plpgsql
security definer
as $function$
declare v_tran_head_id bigint; v_status text;
begin
  perform _set_tenant(p_tenant, p_caller);
  if not user_has_rank(p_tenant, p_caller, 'manager') then
    raise exception 'Insufficient permission to void bills';
  end if;

  select tran_head_id, status into v_tran_head_id, v_status
    from bill_head where id = p_head_id and tenant_id = p_tenant;
  if v_status is null then raise exception 'Bill not found'; end if;
  if v_status = 'voided' then raise exception 'Bill is already voided'; end if;

  update bill_head set status = 'voided', voided_at = now(), voided_by = p_caller
    where id = p_head_id and tenant_id = p_tenant;
  if v_tran_head_id is not null then
    update tran_head set status = 'voided' where id = v_tran_head_id and tenant_id = p_tenant;
  end if;

  -- stock: the bill no longer happened
  delete from item_trans it
   where it.tenant_id = p_tenant and it.ref_type = 'BILL' and it.ref_id = p_head_id;
end $function$;
