-- SiddhiGL — sql\mob\11_simple_mode.sql  (14 Nov 2026)
-- Simple mode (no inventory) for small non-VAT shops, step 2: the setting only.
-- Design: project doc claude/mobile-simple-mode-design.md
-- Run each block on its own in the Supabase SQL editor, in order.
-- Nothing changes for existing tenants: simple_mode defaults to false.

-- ── Block 1: two new settings + the "no VAT in Simple mode" rule ─────────────
alter table public.company_config
  add column if not exists simple_mode             boolean not null default false,
  add column if not exists simple_sales_account_no text;

alter table public.company_config
  drop constraint if exists chk_cfg_simple_no_vat;
alter table public.company_config
  add constraint chk_cfg_simple_no_vat check (not simple_mode or coalesce(vat_pct, 0) = 0);


-- ── Block 2: save_simple_mode (admin only, its own small call) ───────────────
create or replace function public.save_simple_mode(
  p_tenant text, p_caller text, p_simple boolean, p_sales_account_no text)
returns jsonb
language plpgsql
security definer
as $function$
declare
  v_acct text := nullif(trim(p_sales_account_no), '');
  v_vat  numeric;
begin
  perform _set_tenant(p_tenant, p_caller);
  if not user_has_rank(p_tenant, p_caller, 'admin') then
    raise exception 'Not authorized to change settings (requires admin)';
  end if;

  select cc.vat_pct into v_vat from company_config cc where cc.tenant_id = p_tenant;
  if not found then
    raise exception 'Company settings are not saved yet. Save the company settings first.';
  end if;

  if coalesce(p_simple, false) then
    if coalesce(v_vat, 0) > 0 then
      raise exception 'Simple mode is only for shops without VAT. Set VAT %% to 0 first, then turn on Simple mode.';
    end if;
    if v_acct is null then
      raise exception 'Choose the Sales account that Simple mode sales are posted to.';
    end if;
  end if;

  if v_acct is not null and not exists (
      select 1 from chart_of_accounts c
        join account_types t on t.tenant_id = c.tenant_id and t.acc_type = c.acc_type
       where c.tenant_id = p_tenant and c.account_no = v_acct
         and c.active and t.acc_class = 'I') then
    raise exception 'Account % is not an active Income account', v_acct;
  end if;

  update company_config cc
     set simple_mode             = coalesce(p_simple, false),
         simple_sales_account_no = v_acct,
         updated_at              = now()
   where cc.tenant_id = p_tenant;

  return jsonb_build_object('simple_mode', coalesce(p_simple, false),
                            'simple_sales_account_no', v_acct);
end $function$;


-- ── Block 3: mob.sync_masters sends the mode to the phones ───────────────────
-- Same as before; only the 'company' object gains simple_mode and
-- simple_sales_account_no, and vat_pct is 0 in Simple mode.
create or replace function mob.sync_masters(p_tenant text, p_caller text, p_device_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'mob', 'public'
as $function$
declare
  v_dev mob.devices; v_role text;
begin
  perform public._set_tenant(p_tenant, p_caller);

  select d.* into v_dev from mob.devices d
   where d.device_id = p_device_id and d.tenant_id = p_tenant and d.username = p_caller;
  if not found then
    raise exception 'This phone is not registered. Please log in with your password.';
  end if;
  if v_dev.revoked then
    raise exception 'This phone has been blocked. Contact your administrator.';
  end if;

  select u.role into v_role from public.users u
   where u.tenant_id = p_tenant and u.username = p_caller;

  update mob.devices d set last_seen = now() where d.device_id = p_device_id;

  return jsonb_build_object(
    'server_time', now(),

    'company', (select jsonb_build_object(
                   'name',                    cc.company_name,
                   'vat_pct',                 case when cc.simple_mode then 0 else coalesce(cc.vat_pct, 13) end,
                   'rate_edit_tolerance_pct', coalesce(cc.rate_edit_tolerance_pct, 0),
                   'simple_mode',             cc.simple_mode,
                   'simple_sales_account_no', cc.simple_sales_account_no)
                  from public.company_config cc where cc.tenant_id = p_tenant),

    'settings', coalesce((select jsonb_object_agg(s.key, s.value)
                            from mob.settings s where s.tenant_id = p_tenant), '{}'::jsonb),

    'menu', coalesce((select jsonb_agg(jsonb_build_object(
                         'code', m.code, 'label_en', m.label_en, 'label_np', m.label_np,
                         'icon', m.icon, 'action', m.action)
                       order by m.sort_order, m.code)
                        from mob.menu m
                       where m.tenant_id = p_tenant and m.active and v_role = any (m.roles)),
                     '[]'::jsonb),

    'expense_heads', coalesce((select jsonb_agg(jsonb_build_object(
                         'code', e.code, 'label_en', e.label_en, 'label_np', e.label_np,
                         'photo_required', e.photo_required)
                       order by e.sort_order, e.code)
                        from mob.expense_heads e
                       where e.tenant_id = p_tenant and e.active),
                     '[]'::jsonb),

    'items', coalesce((select jsonb_agg(to_jsonb(i) - 'tenant_id' order by i.item_name)
                         from mob.v_items i), '[]'::jsonb),

    'prices', coalesce((select jsonb_agg(jsonb_build_object(
                          'item_code', pr.item_code, 'level_no', pr.level_no,
                          'qty_from', pr.qty_from, 'qty_to', pr.qty_to,
                          'price_incl_vat', pr.price_incl_vat)
                        order by pr.item_code, pr.level_no)
                         from mob.v_prices pr), '[]'::jsonb),

    'parties', coalesce((select jsonb_agg(to_jsonb(pt) - 'tenant_id' order by pt.party_name)
                           from mob.v_parties pt), '[]'::jsonb)
  );
end $function$;


-- ── Block 4: reload the API schema ───────────────────────────────────────────
notify pgrst, 'reload schema';
