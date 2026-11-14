-- 14 Oct 2026 — SUPER tenant only. ALREADY RUN by Claude; kept for the record.
-- 1) Every item's Purchase account = 4010101 (GOODS PURCHASE). 51 were blank, 2 already set.
-- 2) "Cash Customer" party (D / CASH). Sales bills on Cash/Bank/Digital with no
--    customer picked are saved against this party (needed: bill_head has a party FK).
--    For another tenant: run the insert with that tenant_id and its own debtors control account.

update item_master set purchase_account_no = '4010101'
 where tenant_id = 'SUPER' and purchase_account_no is distinct from '4010101';

insert into parties (tenant_id, party_type, party_code, party_name, control_account_no, active, is_vip, is_sample, due_days)
values ('SUPER', 'D', 'CASH', 'Cash Customer', '1041101', true, false, false, 0)
on conflict do nothing;
