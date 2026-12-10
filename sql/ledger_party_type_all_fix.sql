-- Fix: General Ledger, Party mode, Party Type = "All types"
-- The UI sends party_type = '' for All, and get_ledger looked for a party with type ''
-- ("Party /D0001 not found"). Now an empty type is resolved from the party code.
-- If the same code exists under more than one type, the user is asked to pick a type.
CREATE OR REPLACE FUNCTION public.get_ledger(p_tenant text, p_caller text, p_mode text, p_from date, p_to date, p_account_no text DEFAULT NULL::text, p_party_type text DEFAULT NULL::text, p_party_code text DEFAULT NULL::text, p_status text DEFAULT 'posted'::text)
 RETURNS TABLE(line_kind text, voucher_date date, voucher_date_nep text, voucher_no text, tran_type text, particulars text, debit numeric, credit numeric, running_balance numeric)
 LANGUAGE plpgsql
AS $function$
declare v_sign int := 1; v_class char(1); v_opening numeric := 0; v_run numeric; r record; v_cnt int;
begin
  perform _set_tenant(p_tenant, p_caller);
  if p_mode not in ('account','party') then raise exception 'mode must be account or party'; end if;

  if p_mode = 'account' then
    if p_account_no is null then raise exception 'account_no required'; end if;
    select t.acc_class, coalesce(c.open_balance,0) into v_class, v_opening
    from chart_of_accounts c
    join account_types t on t.acc_type=c.acc_type and t.tenant_id=c.tenant_id
    where c.account_no=p_account_no and c.tenant_id=p_tenant;
    if v_class is null then raise exception 'Account % not found', p_account_no; end if;
  else
    p_party_type := nullif(trim(p_party_type), '');
    p_party_code := nullif(trim(p_party_code), '');
    if p_party_code is null then raise exception 'party_code required'; end if;

    -- "All types": work out the party type from the code
    if p_party_type is null then
      select count(*), min(pa.party_type) into v_cnt, p_party_type
      from parties pa where pa.tenant_id=p_tenant and pa.party_code=p_party_code;
      if v_cnt = 0 then raise exception 'Party % not found', p_party_code; end if;
      if v_cnt > 1 then raise exception 'Party code % exists under more than one party type. Please select the Party Type.', p_party_code; end if;
    end if;

    select t.acc_class into v_class
    from parties pa
    join chart_of_accounts c on c.account_no=pa.control_account_no and c.tenant_id=pa.tenant_id
    join account_types t on t.acc_type=c.acc_type and t.tenant_id=c.tenant_id
    where pa.party_type=p_party_type and pa.party_code=p_party_code and pa.tenant_id=p_tenant;
    if v_class is null then raise exception 'Party %/% not found', p_party_type, p_party_code; end if;
    v_opening := 0;
  end if;
  v_sign := case when v_class in ('A','O') then 1 else -1 end;

  select v_opening + v_sign * coalesce(sum(d.debit - d.credit),0) into v_opening
  from tran_detail d
  join tran_head h on h.id=d.head_id and h.tenant_id=d.tenant_id
  where d.tenant_id=p_tenant and h.voucher_date < p_from
    and ((p_mode='account' and d.account_no=p_account_no)
      or (p_mode='party' and d.party_type=p_party_type and d.party_code=p_party_code))
    and (p_status='all' or (p_status='posted' and h.status='posted')
      or (p_status='pending' and h.status in ('unapproved','approved')));

  line_kind:='opening'; voucher_date:=null; voucher_date_nep:=null; voucher_no:=null;
  tran_type:=null; particulars:='Opening balance'; debit:=null; credit:=null; running_balance:=v_opening;
  return next;

  v_run := v_opening;
  for r in
    select h.voucher_date, h.voucher_date_nep, h.voucher_no, h.tran_type,
           d.description as particulars, d.debit, d.credit
    from tran_detail d
    join tran_head h on h.id=d.head_id and h.tenant_id=d.tenant_id
    where d.tenant_id=p_tenant and h.voucher_date >= p_from and h.voucher_date <= p_to
      and ((p_mode='account' and d.account_no=p_account_no)
        or (p_mode='party' and d.party_type=p_party_type and d.party_code=p_party_code))
      and (p_status='all' or (p_status='posted' and h.status='posted')
        or (p_status='pending' and h.status in ('unapproved','approved')))
    order by h.voucher_date, h.voucher_no, d.line_no
  loop
    v_run := v_run + v_sign * (coalesce(r.debit,0) - coalesce(r.credit,0));
    line_kind:='txn'; voucher_date:=r.voucher_date; voucher_date_nep:=r.voucher_date_nep;
    voucher_no:=r.voucher_no; tran_type:=r.tran_type; particulars:=r.particulars;
    debit:=r.debit; credit:=r.credit; running_balance:=v_run;
    return next;
  end loop;
  return;
end $function$;
