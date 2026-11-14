-- 14 Oct 2026 — Bill payment mode shows only the matching accounts.
-- ALREADY RUN by Claude (SUPER data + lk_accounts). Kept for the record / other tenants.

-- ── Part A: lk_accounts gets p_strict (all tenants; default false = old behaviour) ──
-- p_strict = true: never fall back to "all accounts" when nothing is tagged.
-- Bills use it so an untagged tenant sees "not set up" instead of every account.
drop function if exists public.lk_accounts(text, text, text, text[]);

create or replace function public.lk_accounts(
  p_tenant text, p_caller text, p_term text default null,
  p_purpose text[] default null, p_strict boolean default false)
returns table(value text, label text, requires_party boolean, party_type text)
language plpgsql security definer as $function$
declare
  v_has_tagged boolean := false;
  v_want text[] := nullif(p_purpose, '{}'::text[]);
begin
  perform _set_tenant(p_tenant, p_caller);

  if v_want is not null then
    select exists(
      select 1 from chart_of_accounts
       where tenant_id = p_tenant and active = true and purpose && v_want
    ) into v_has_tagged;
  end if;

  return query
    select c.account_no, c.name, c.requires_party, c.party_type from chart_of_accounts c
    where c.tenant_id = p_tenant and c.active = true
      and (p_term is null or p_term = '' or c.account_no ilike '%'||p_term||'%' or c.name ilike '%'||p_term||'%')
      -- Any overlap counts. Fallback (untagged tenant → whole list) only when not strict.
      and (v_want is null or c.purpose && v_want or (not v_has_tagged and not coalesce(p_strict, false)))
    order by c.account_no limit 50;
end $function$;

grant execute on function public.lk_accounts(text, text, text, text[], boolean) to anon, authenticated;
notify pgrst, 'reload schema';

-- ── Part B: SUPER tenant data ──
-- Purpose tags (BANK_CASH kept so other screens like PV/RV keep working).
insert into account_purpose (tenant_id, code, name, active) values
  ('SUPER', 'BANK_CASH', 'Bank and Cash', true),
  ('SUPER', 'CASH',      'Cash (bill payment mode)', true),
  ('SUPER', 'BANK',      'Bank (bill payment mode)', true),
  ('SUPER', 'DIGITAL',   'Digital wallet (bill payment mode)', true)
on conflict do nothing;

update chart_of_accounts set purpose = array['BANK_CASH','CASH']
 where tenant_id = 'SUPER' and account_no = '1010101';
update chart_of_accounts set purpose = array['BANK_CASH','BANK']
 where tenant_id = 'SUPER' and account_no = '1010201';

-- One digital account; rename it (e.g. eSewa) in Account Master.
insert into chart_of_accounts (tenant_id, account_no, name, acc_type, active, purpose, open_balance, requires_party, ask_description)
values ('SUPER', '1010202', 'DIGITAL WALLET', '10102', true, array['BANK_CASH','DIGITAL'], 0, false, false)
on conflict do nothing;
