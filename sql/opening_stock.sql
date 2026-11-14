-- =============================================================================
-- Opening Stock (9 Oct 2026)
-- Run in the Supabase SQL editor, ONE BLOCK AT A TIME, in this order.
--   Blocks 1-3: the three functions. Safe to run any time; nothing calls them yet.
--   Block 4:    reload the API schema.
--   Block 5:    the menu row. Run it LAST, after the Worker and the web app are
--               deployed, or the menu will show a screen that is not there yet.
-- No table changes: item_trans already allows trans_type 'OPEN'.
-- =============================================================================

-- ---------------------------------------------------------------- BLOCK 1 ----
-- Opening Stock: the quantity of each item on the day a customer starts.
-- Writes the stock ledger only (item_trans, trans_type 'OPEN'). It posts NO
-- ledger entry: the value of opening stock is already in the opening Journal
-- Voucher (Dr Inventory), so posting here would count it twice.
-- item_trans has row security with no policy, so these run as SECURITY DEFINER
-- like adj_save / item_stock_balance.

create or replace function public.open_stock_list(p_tenant text, p_caller text)
returns table(id bigint, item_code text, item_name text, unit text, open_date date,
              qty numeric, rate numeric, value numeric, batch_no text, expiry_date date,
              created_by text, can_remove boolean)
language plpgsql
security definer
as $function$
begin
  perform _set_tenant(p_tenant, p_caller);
  return query
    select t.id, t.item_code, im.item_name, im.unit, t.trans_date,
           t.qty_in, t.rate, t.value, t.batch_no, t.expiry_date, t.created_by,
           not exists (select 1 from item_trans o
                        where o.tenant_id = t.tenant_id and o.item_code = t.item_code
                          and o.trans_type <> 'OPEN') as can_remove
      from item_trans t
      join item_master im on im.tenant_id = t.tenant_id and im.item_code = t.item_code
     where t.tenant_id = p_tenant and t.trans_type = 'OPEN'
     order by im.item_name, t.batch_no nulls first, t.id;
end $function$;

-- ---------------------------------------------------------------- BLOCK 2 ----
create or replace function public.open_stock_save(
  p_tenant text, p_caller text, p_item_code text, p_open_date date,
  p_qty numeric, p_rate numeric,
  p_batch_no text default null, p_expiry_date date default null)
returns bigint
language plpgsql
security definer
as $function$
declare
  v_code   text := nullif(trim(coalesce(p_item_code, '')), '');
  v_batch  text := nullif(trim(coalesce(p_batch_no, '')), '');
  v_name   text; v_mode text; v_active boolean;
  v_lock   date;
  v_value  numeric;
  v_id     bigint;
begin
  perform _set_tenant(p_tenant, p_caller);
  if not user_has_rank(p_caller, 'manager') then
    raise exception 'Insufficient permission to enter opening stock (requires manager or admin)';
  end if;
  if v_code is null then raise exception 'Item is required'; end if;
  if p_open_date is null then raise exception 'Opening date is required'; end if;
  if p_qty is null or p_qty <= 0 then raise exception 'Quantity must be greater than zero'; end if;
  if p_rate is null or p_rate < 0 then raise exception 'Cost rate cannot be less than zero'; end if;

  select i.item_name, i.tracking_mode, i.active into v_name, v_mode, v_active
    from item_master i
   where i.tenant_id = p_tenant and i.item_code = v_code;
  if not found then raise exception 'Item % not found', v_code; end if;
  if not v_active then raise exception 'Item % (%) is inactive', v_code, v_name; end if;
  if v_mode <> 'QTY' then
    raise exception 'Item % (%) is not quantity tracked, so it has no opening stock. Change its Tracking in Item Master first.', v_code, v_name;
  end if;

  select c.lock_date into v_lock from company_config c where c.tenant_id = p_tenant;
  if v_lock is not null and p_open_date <= v_lock then
    raise exception 'Period is locked: opening date % is on or before the lock date %.', p_open_date, v_lock;
  end if;

  if exists (select 1 from item_trans t
              where t.tenant_id = p_tenant and t.item_code = v_code and t.trans_type = 'OPEN'
                and coalesce(t.batch_no, '') = coalesce(v_batch, '')) then
    raise exception 'Opening stock for item % (%)% is already entered. Remove it first to change it.',
      v_code, v_name, case when v_batch is null then '' else ', batch ' || v_batch end;
  end if;

  v_value := round(p_qty * p_rate, 2);

  insert into item_trans (tenant_id, item_code, trans_date, trans_type, ref_type, ref_id,
                          qty_in, qty_out, rate, value, batch_no, expiry_date, remarks, created_by)
  values (p_tenant, v_code, p_open_date, 'OPEN', 'OPEN', null,
          p_qty, 0, p_rate, v_value, v_batch, p_expiry_date, 'Opening stock', p_caller)
  returning item_trans.id into v_id;

  insert into audit_log (changed_by, tenant_id, table_name, action, row_key, old_row, new_row)
  values (p_caller, p_tenant, 'item_trans', 'INSERT', v_id::text, null,
          jsonb_build_object('trans_type', 'OPEN', 'item_code', v_code, 'open_date', p_open_date,
                             'qty', p_qty, 'rate', p_rate, 'value', v_value,
                             'batch_no', v_batch, 'expiry_date', p_expiry_date));
  return v_id;
end $function$;

-- ---------------------------------------------------------------- BLOCK 3 ----
create or replace function public.open_stock_remove(p_tenant text, p_caller text, p_id bigint)
returns void
language plpgsql
security definer
as $function$
declare
  r item_trans%rowtype;
begin
  perform _set_tenant(p_tenant, p_caller);
  if not user_has_rank(p_caller, 'manager') then
    raise exception 'Insufficient permission to remove opening stock (requires manager or admin)';
  end if;

  select t.* into r from item_trans t
   where t.id = p_id and t.tenant_id = p_tenant and t.trans_type = 'OPEN';
  if not found then raise exception 'Opening stock line not found. Reload the list and try again.'; end if;

  if exists (select 1 from item_trans o
              where o.tenant_id = p_tenant and o.item_code = r.item_code and o.trans_type <> 'OPEN') then
    raise exception 'Item % already has bills or other stock movements, so its opening stock cannot be removed.', r.item_code;
  end if;

  delete from item_trans t where t.id = p_id and t.tenant_id = p_tenant;

  insert into audit_log (changed_by, tenant_id, table_name, action, row_key, old_row, new_row)
  values (p_caller, p_tenant, 'item_trans', 'DELETE', p_id::text,
          jsonb_build_object('trans_type', 'OPEN', 'item_code', r.item_code, 'open_date', r.trans_date,
                             'qty', r.qty_in, 'rate', r.rate, 'value', r.value,
                             'batch_no', r.batch_no, 'expiry_date', r.expiry_date),
          null);
end $function$;

-- ---------------------------------------------------------------- BLOCK 4 ----
notify pgrst, 'reload schema';

-- ---------------------------------------------------------------- BLOCK 5 ----
-- Run LAST, after `wrangler deploy` (worker) and the web app deploy.
insert into menus (code, parent_code, menu_item, node_type, form_name, sort_order, hidden, min_role)
values ('77', '7', 'Opening Stock', 'F', 'vOpenStock', 15, false, 'manager');
