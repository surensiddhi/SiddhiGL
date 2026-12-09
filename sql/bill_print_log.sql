-- bill_print_log.sql — Sales Bill print count (IRD "Copy of Original"), 9 Dec 2026
--
-- Every print of a saved Sales Bill calls bill_print_next(), which logs it and
-- returns the print number: 1 = original, 2 = "COPY OF ORIGINAL - 1", and so on.
--
-- Run in the Supabase SQL editor, one block at a time, top to bottom.

-- ── 1. Table ─────────────────────────────────────────────────────────────────
create table if not exists public.bill_print_log (
  id          bigserial primary key,
  tenant_id   text        not null,
  bill_id     bigint      not null,
  print_no    integer     not null,
  printed_by  text,
  printed_at  timestamptz not null default now(),
  unique (tenant_id, bill_id, print_no)
);

-- Read and written only through bill_print_next (security definer).
alter table public.bill_print_log enable row level security;
revoke all on public.bill_print_log from anon, authenticated;

-- ── 2. Bills posted before today count as already printed once ───────────────
-- so their next print comes out as "COPY OF ORIGINAL - 1", not a second original.
insert into public.bill_print_log (tenant_id, bill_id, print_no, printed_by, printed_at)
select b.tenant_id, b.id, 1, '(before print log)', b.created_at
from public.bill_head b
where b.bill_type = 'SB' and b.status = 'posted'
on conflict (tenant_id, bill_id, print_no) do nothing;

-- ── 3. Function ──────────────────────────────────────────────────────────────
create or replace function public.bill_print_next(p_tenant text, p_caller text, p_bill_id bigint)
returns integer
language plpgsql
security definer
set search_path = public
as $function$
declare v_status text; v_type text; v_no integer;
begin
  perform _set_tenant(p_tenant, p_caller);

  -- lock the bill row so two prints at the same moment get different numbers
  select status, bill_type into v_status, v_type
    from bill_head where id = p_bill_id and tenant_id = p_tenant
    for update;
  if v_status is null then raise exception 'Bill not found'; end if;
  if v_status <> 'posted' then raise exception 'Only a posted bill can be printed (this one is %)', v_status; end if;

  select coalesce(max(print_no), 0) + 1 into v_no
    from bill_print_log where tenant_id = p_tenant and bill_id = p_bill_id;

  insert into bill_print_log (tenant_id, bill_id, print_no, printed_by)
  values (p_tenant, p_bill_id, v_no, p_caller);

  return v_no;
end
$function$;

grant execute on function public.bill_print_next(text, text, bigint) to anon, authenticated;

-- ── 4. Reload the API ────────────────────────────────────────────────────────
notify pgrst, 'reload schema';

-- ── Check (optional) ─────────────────────────────────────────────────────────
-- select b.bill_no, l.print_no, l.printed_by, l.printed_at
-- from bill_print_log l join bill_head b on b.id = l.bill_id and b.tenant_id = l.tenant_id
-- order by l.printed_at desc limit 20;
