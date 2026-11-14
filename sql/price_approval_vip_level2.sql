-- =============================================================================
-- price_approval_vip_level2.sql   (18 Oct 2026)
--
-- Two features, both OFF until set in Company Settings -> Discount card, so
-- every tenant keeps working exactly as today after this file is run:
--
--   1. Rate edit with approval (Sales Bills only)
--      company_config.rate_edit_tolerance_pct
--        null  = off (today's behaviour: any rate may be typed, bill posts)
--        0     = rate cannot be changed at all
--        5     = rate may be changed by up to +/-5%, and then the bill must
--                be approved before it is created
--      A bill with a changed rate is NOT created. It goes to the approval
--      stack (bill_price_request). A manager/admin approves or disapproves.
--      Once approved, the creator posts it; only then the bill number is
--      taken, the ledger and stock are posted and it can be printed.
--
--   2. VIP discount on the 2nd quantity level
--      company_config.vip_level2_adj_pct
--        null  = off (today: VIP only on level 1)
--        -3    = level 2 VIP = item VIP % - 3   (never below 0)
--      Level 2 = from the item's first quantity price up to just before
--      the second. Level 3 and above: no VIP.
--
-- What is NOT changed: the body of bill_save. It is renamed to
-- _bill_save_core unchanged, and a thin bill_save in front of it adds the
-- rate check. Purchase bills, returns, VAT, discount posting, stock, void
-- and reports are untouched.
--
-- Run in the Supabase SQL editor, one block at a time (each block ends with
-- a "-- ===== end block N" line), "Run without RLS". Safe to run again.
-- =============================================================================


-- ===== block 1: settings columns ==============================================
alter table company_config
  add column if not exists rate_edit_tolerance_pct numeric(5,2),
  add column if not exists vip_level2_adj_pct      numeric(6,2);

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'chk_cfg_rate_tol') then
    alter table company_config add constraint chk_cfg_rate_tol
      check (rate_edit_tolerance_pct is null or rate_edit_tolerance_pct between 0 and 100);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'chk_cfg_vip_l2') then
    alter table company_config add constraint chk_cfg_vip_l2
      check (vip_level2_adj_pct is null or vip_level2_adj_pct between -100 and 100);
  end if;
end $$;
-- ===== end block 1


-- ===== block 2: save the two settings (admin only) ============================
create or replace function save_billing_controls(
  p_tenant text, p_caller text, p_rate_tolerance numeric, p_vip_level2_adj numeric)
returns jsonb
language plpgsql security definer
as $function$
begin
  perform _set_tenant(p_tenant, p_caller);
  if not user_has_rank(p_tenant, p_caller, 'admin') then
    raise exception 'Not authorized to change settings (requires admin)';
  end if;
  if p_rate_tolerance is not null and (p_rate_tolerance < 0 or p_rate_tolerance > 100) then
    raise exception 'Rate edit tolerance must be between 0 and 100 %%, or blank (off)';
  end if;
  if p_vip_level2_adj is not null and (p_vip_level2_adj < -100 or p_vip_level2_adj > 100) then
    raise exception 'Level 2 VIP adjustment must be between -100 and 100 %%, or blank (off)';
  end if;
  update company_config cc
     set rate_edit_tolerance_pct = p_rate_tolerance,
         vip_level2_adj_pct      = p_vip_level2_adj,
         updated_at              = now()
   where cc.tenant_id = p_tenant;
  if not found then
    raise exception 'Company settings are not saved yet. Save the company settings first.';
  end if;
  return jsonb_build_object('rate_edit_tolerance_pct', p_rate_tolerance,
                            'vip_level2_adj_pct',      p_vip_level2_adj);
end $function$;
-- ===== end block 2


-- ===== block 3: VIP % by quantity level (same signature, same level-1 rule) ===
create or replace function _item_vip_pct(p_tenant text, p_item_code text, p_qty numeric)
returns numeric
language plpgsql stable security definer
as $function$
declare
  v_pct    numeric;
  v_first  numeric;
  v_second numeric;
  v_adj    numeric;
begin
  select coalesce(im.vip_disc_pct, 0) into v_pct
    from item_master im
   where im.tenant_id = p_tenant and im.item_code = p_item_code;
  if coalesce(v_pct, 0) <= 0 then return 0; end if;          -- no VIP % on the item: no VIP at any level

  select min(ip.qty) into v_first
    from item_price ip
   where ip.tenant_id = p_tenant and ip.item_code = p_item_code;

  -- level 1: no quantity prices, or below the first one (unchanged rule)
  if v_first is null or coalesce(p_qty, 0) < v_first then return v_pct; end if;

  -- level 2: from the first quantity price up to just before the second
  select min(ip.qty) into v_second
    from item_price ip
   where ip.tenant_id = p_tenant and ip.item_code = p_item_code and ip.qty > v_first;
  if v_second is not null and coalesce(p_qty, 0) >= v_second then return 0; end if;   -- level 3+

  select cc.vip_level2_adj_pct into v_adj from company_config cc where cc.tenant_id = p_tenant;
  if v_adj is null then return 0; end if;                    -- setting off: as before
  return least(greatest(v_pct + v_adj, 0), 100);
end $function$;
-- ===== end block 3


-- ===== block 4: approval stack table ==========================================
create table if not exists bill_price_request (
  id              bigserial primary key,
  tenant_id       text        not null,
  bill_type       text        not null default 'SB',
  payload         jsonb       not null,           -- the bill exactly as entered (no tenant/caller)
  edits           jsonb       not null,           -- the changed lines: list rate, entered rate, % difference
  party_type      text,
  party_code      text,
  payment_mode    text,
  gross_amount    numeric(14,2),
  status          text        not null default 'pending'
                  check (status in ('pending','approved','rejected','posted','cancelled')),
  created_by      text        not null,
  created_at      timestamptz not null default now(),
  decided_by      text,
  decided_at      timestamptz,
  decision_note   text,
  posted_bill_id  bigint,
  posted_bill_no  text,
  posted_at       timestamptz
);
create index if not exists ix_bpr_tenant_status on bill_price_request (tenant_id, status, created_at desc);

-- Reached only through the functions below (security definer), never directly.
alter table bill_price_request enable row level security;
revoke all on bill_price_request from anon, authenticated;
revoke all on sequence bill_price_request_id_seq from anon, authenticated;
-- ===== end block 4


-- ===== block 5: which lines have a changed rate ===============================
-- Sales bills only, and only when the tolerance setting is on. A line counts
-- as changed when its amount (or rate) is not the price-list figure for that
-- quantity. Checking the amount too closes the "type a different Amount" gap.
-- Untracked (NONE) items and items without a price are skipped: they have no
-- list rate to compare with.
create or replace function _bill_price_edits(p_tenant text, p_bill_type text, p_lines jsonb)
returns jsonb
language plpgsql stable security definer
as $function$
declare
  v_tol   numeric;
  v_out   jsonb := '[]'::jsonb;
  l       jsonb;
  n       int := 0;
  v_item  text;
  v_track text;
  v_qty   numeric;
  v_amt   numeric;
  v_rate  numeric;
  v_list  numeric;
  v_eff   numeric;
  v_pct   numeric;
begin
  if coalesce(p_bill_type, '') <> 'SB' then return v_out; end if;
  select cc.rate_edit_tolerance_pct into v_tol from company_config cc where cc.tenant_id = p_tenant;
  if v_tol is null then return v_out; end if;

  for l in select * from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb))
  loop
    n := n + 1;
    v_item := nullif(l->>'item_code', '');
    continue when v_item is null;
    select im.tracking_mode into v_track from item_master im
     where im.tenant_id = p_tenant and im.item_code = v_item;
    continue when not found or coalesce(v_track, 'QTY') = 'NONE';
    v_qty := coalesce((l->>'qty')::numeric, 1);
    continue when v_qty <= 0;
    v_amt  := coalesce((l->>'amount')::numeric, 0);
    v_rate := coalesce((l->>'rate')::numeric, 0);
    v_list := _item_price_rate(p_tenant, v_item, v_qty);
    continue when coalesce(v_list, 0) <= 0;
    continue when abs(v_amt - round(v_qty * v_list, 2)) <= 0.005 and abs(v_rate - v_list) < 0.005;

    v_eff := round(v_amt / v_qty, 4);
    v_pct := round((v_eff - v_list) / v_list * 100, 2);
    v_out := v_out || jsonb_build_array(jsonb_build_object(
      'line_no',   n,
      'item_code', v_item,
      'qty',       v_qty,
      'list_rate', v_list,
      'rate',      round(v_eff, 2),
      'diff_pct',  v_pct,
      'within',    abs(v_pct) <= v_tol));
  end loop;
  return v_out;
end $function$;

-- Plain message for lines outside the tolerance; null when all are inside.
create or replace function _bill_price_too_far(p_tenant text, p_edits jsonb)
returns text
language plpgsql stable security definer
as $function$
declare v_tol numeric; v_msg text;
begin
  select cc.rate_edit_tolerance_pct into v_tol from company_config cc where cc.tenant_id = p_tenant;
  select string_agg(format('%s (list %s, entered %s, %s%%)', e->>'item_code', e->>'list_rate',
                           e->>'rate', e->>'diff_pct'), '; ')
    into v_msg
    from jsonb_array_elements(coalesce(p_edits, '[]'::jsonb)) e
   where not coalesce((e->>'within')::boolean, false);
  if v_msg is null then return null; end if;
  return format('Rate change is more than the allowed %s%%: %s', v_tol, v_msg);
end $function$;
-- ===== end block 5


-- ===== block 6: put the rate check in front of bill_save ======================
-- The existing bill_save is renamed, body untouched. Run once; re-running skips.
do $$ begin
  if not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                  where n.nspname = 'public' and p.proname = '_bill_save_core') then
    alter function public.bill_save(jsonb) rename to _bill_save_core;
  end if;
end $$;

create or replace function bill_save(payload jsonb)
returns table(id bigint, bill_no text)
language plpgsql security definer
as $function$
declare
  v_tenant text := payload->>'tenant';
  v_caller text := payload->>'caller';
  v_edits  jsonb;
  v_far    text;
  v_req    text;
begin
  perform _set_tenant(v_tenant, v_caller);

  v_edits := _bill_price_edits(v_tenant, payload->>'bill_type', payload->'lines');
  if jsonb_array_length(v_edits) > 0 then
    -- allowed only when posting an approved request (set by bill_request_post)
    v_req := nullif(current_setting('app.price_request_id', true), '');
    if v_req is null or not exists (
         select 1 from bill_price_request r
          where r.tenant_id = v_tenant and r.id = v_req::bigint and r.status = 'approved') then
      v_far := _bill_price_too_far(v_tenant, v_edits);
      if v_far is not null then raise exception '%', v_far; end if;
      raise exception 'PRICE_APPROVAL_NEEDED: % line(s) have a changed rate. The bill must be approved before it is created.',
        jsonb_array_length(v_edits);
    end if;
  end if;

  return query select c.id, c.bill_no from _bill_save_core(payload) c;
end $function$;
-- ===== end block 6


-- ===== block 7: send a bill for approval ======================================
create or replace function bill_request_submit(payload jsonb)
returns table(req_id bigint, req_edits jsonb)
language plpgsql security definer
as $function$
declare
  v_tenant text := payload->>'tenant';
  v_caller text := payload->>'caller';
  v_edits  jsonb;
  v_far    text;
  v_id     bigint;
  v_gross  numeric;
begin
  perform _set_tenant(v_tenant, v_caller);
  if not user_has_rank(v_tenant, v_caller, 'user') then
    raise exception 'Not authorized to enter bills';
  end if;
  if coalesce(payload->>'bill_type', '') <> 'SB' then
    raise exception 'Only Sales Bills go for price approval';
  end if;

  v_edits := _bill_price_edits(v_tenant, 'SB', payload->'lines');
  if jsonb_array_length(v_edits) = 0 then
    raise exception 'No rate was changed. Save the bill normally.';
  end if;
  v_far := _bill_price_too_far(v_tenant, v_edits);
  if v_far is not null then raise exception '%', v_far; end if;

  -- Trial save, always rolled back: catches a missing account, closed year,
  -- missing VAT/discount account now, not days later when the bill is posted.
  -- Nothing is kept: no bill number, no ledger, no stock.
  begin
    perform 1 from _bill_save_core(payload);
    raise exception 'SIDDHI_TRIAL_OK';
  exception when others then
    if sqlerrm <> 'SIDDHI_TRIAL_OK' then
      raise exception 'Cannot send for approval: %', sqlerrm;
    end if;
  end;

  select coalesce(sum((l->>'amount')::numeric), 0) into v_gross
    from jsonb_array_elements(coalesce(payload->'lines', '[]'::jsonb)) l;

  insert into bill_price_request (tenant_id, bill_type, payload, edits, party_type, party_code,
                                  payment_mode, gross_amount, created_by)
  values (v_tenant, 'SB', payload - 'tenant' - 'caller', v_edits, payload->>'party_type',
          payload->>'party_code', payload->>'payment_mode', v_gross, v_caller)
  returning bill_price_request.id into v_id;

  return query select v_id, v_edits;
end $function$;
-- ===== end block 7


-- ===== block 8: the approval stack list =======================================
-- Managers and admins see every request; other users see only their own.
create or replace function bill_request_list(p_tenant text, p_caller text, p_status text default null)
returns table(req_id bigint, bill_type text, status text, created_by text, created_at timestamptz,
              party_code text, party_name text, payment_mode text, gross_amount numeric,
              edits jsonb, payload jsonb, decided_by text, decided_at timestamptz,
              decision_note text, posted_bill_no text, can_decide boolean, can_post boolean)
language plpgsql security definer
as $function$
declare
  v_mgr   boolean;
  v_admin boolean;
begin
  perform _set_tenant(p_tenant, p_caller);
  v_mgr   := user_has_rank(p_tenant, p_caller, 'manager');
  v_admin := user_has_rank(p_tenant, p_caller, 'admin');
  return query
    select r.id, r.bill_type, r.status, r.created_by, r.created_at,
           r.party_code,
           (select pt.party_name from parties pt
             where pt.tenant_id = r.tenant_id and pt.party_type = r.party_type and pt.party_code = r.party_code),
           r.payment_mode, r.gross_amount, r.edits, r.payload,
           r.decided_by, r.decided_at, r.decision_note, r.posted_bill_no,
           (r.status = 'pending' and v_mgr and (r.created_by <> p_caller or v_admin)),
           (r.status = 'approved' and (r.created_by = p_caller or v_admin))
      from bill_price_request r
     where r.tenant_id = p_tenant
       and (v_mgr or r.created_by = p_caller)
       and (p_status is null or r.status = p_status)
     order by (r.status = 'pending') desc, r.created_at desc
     limit 500;
end $function$;
-- ===== end block 8


-- ===== block 9: approve / disapprove ==========================================
-- Manager or admin. Nobody approves their own request, except an admin
-- (a small shop may have only one admin).
create or replace function bill_request_decide(
  p_tenant text, p_caller text, p_id bigint, p_approve boolean, p_note text default null)
returns text
language plpgsql security definer
as $function$
declare r bill_price_request;
begin
  perform _set_tenant(p_tenant, p_caller);
  if not user_has_rank(p_tenant, p_caller, 'manager') then
    raise exception 'Only a manager or admin can approve or disapprove';
  end if;
  select * into r from bill_price_request x where x.tenant_id = p_tenant and x.id = p_id for update;
  if not found then raise exception 'Request % not found', p_id; end if;
  if r.status <> 'pending' then raise exception 'Request % is already %', p_id, r.status; end if;
  if r.created_by = p_caller and not user_has_rank(p_tenant, p_caller, 'admin') then
    raise exception 'You cannot approve your own request. Ask another manager or the admin.';
  end if;
  if not coalesce(p_approve, false) and nullif(trim(coalesce(p_note, '')), '') is null then
    raise exception 'Please give a reason for disapproving';
  end if;

  update bill_price_request x
     set status        = case when p_approve then 'approved' else 'rejected' end,
         decided_by    = p_caller,
         decided_at    = now(),
         decision_note = nullif(trim(coalesce(p_note, '')), '')
   where x.id = p_id;
  return case when p_approve then 'approved' else 'rejected' end;
end $function$;
-- ===== end block 9


-- ===== block 10: post an approved request (creates the real bill) =============
-- Only the creator (or an admin). The approved bill is posted exactly as
-- approved; only the date becomes the posting date (VAT bill date = the day
-- it is issued). A credit due date moves by the same number of days.
create or replace function bill_request_post(
  p_tenant text, p_caller text, p_id bigint, p_bill_date date default null, p_bill_date_nep text default null)
returns table(new_bill_id bigint, new_bill_no text)
language plpgsql security definer
as $function$
declare
  r         bill_price_request;
  v_payload jsonb;
  v_date    date := coalesce(p_bill_date, current_date);
  v_old     date;
  v_due     date;
  v_bid     bigint;
  v_bno     text;
begin
  perform _set_tenant(p_tenant, p_caller);
  select * into r from bill_price_request x where x.tenant_id = p_tenant and x.id = p_id for update;
  if not found then raise exception 'Request % not found', p_id; end if;
  if r.status <> 'approved' then
    raise exception 'Request % is %, not approved', p_id, r.status;
  end if;
  if r.created_by <> p_caller and not user_has_rank(p_tenant, p_caller, 'admin') then
    raise exception 'Only % (who entered it) or the admin can post this bill', r.created_by;
  end if;

  v_payload := r.payload;
  v_old := nullif(v_payload->>'bill_date', '')::date;
  v_due := nullif(v_payload->>'due_date', '')::date;
  v_payload := v_payload || jsonb_build_object(
    'tenant', p_tenant, 'caller', p_caller,
    'bill_date', v_date,
    'bill_date_nep', coalesce(p_bill_date_nep, v_payload->>'bill_date_nep'),
    'due_date', case when v_due is null then null
                     else v_due + (v_date - coalesce(v_old, v_date)) end);

  perform set_config('app.price_request_id', p_id::text, true);
  select b.id, b.bill_no into v_bid, v_bno from bill_save(v_payload) b;
  perform set_config('app.price_request_id', '', true);

  update bill_price_request x
     set status = 'posted', posted_bill_id = v_bid, posted_bill_no = v_bno, posted_at = now()
   where x.id = p_id;

  return query select v_bid, v_bno;
end $function$;
-- ===== end block 10


-- ===== block 11: cancel a request =============================================
create or replace function bill_request_cancel(p_tenant text, p_caller text, p_id bigint)
returns text
language plpgsql security definer
as $function$
declare r bill_price_request;
begin
  perform _set_tenant(p_tenant, p_caller);
  select * into r from bill_price_request x where x.tenant_id = p_tenant and x.id = p_id for update;
  if not found then raise exception 'Request % not found', p_id; end if;
  if r.status not in ('pending', 'approved', 'rejected') then
    raise exception 'Request % is already %', p_id, r.status;
  end if;
  if r.created_by <> p_caller and not user_has_rank(p_tenant, p_caller, 'admin') then
    raise exception 'Only % (who entered it) or the admin can cancel this request', r.created_by;
  end if;
  update bill_price_request x set status = 'cancelled' where x.id = p_id;
  return 'cancelled';
end $function$;
-- ===== end block 11


-- ===== block 12: menu "Sales -> Price Approvals" (all tenants) ================
insert into menus (code, parent_code, menu_item, node_type, form_name, sort_order, min_role, hidden)
select '55', '5', 'Price Approvals', 'F', 'vPriceApproval', 25, 'user', false
 where not exists (select 1 from menus m where m.code = '55');

notify pgrst, 'reload schema';
-- ===== end block 12
