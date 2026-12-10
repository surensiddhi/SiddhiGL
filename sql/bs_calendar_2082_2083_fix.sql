-- bs_calendar_2082_2083_fix.sql  (2026-11-26)
-- Fix wrong month lengths in bs_calendar, then re-stamp stored Nepali dates.
-- 2083: Ashwin 31 (was 30), Mangsir 29 (was 30), Poush 30 (was 29), Magh 29 (was 30)
-- 2082: Kartik 30 (was 29), Mangsir 29 (was 30)
-- Year totals and anchors are unchanged. Run in Supabase SQL editor.

begin;

update bs_calendar set m6 = 31, m8 = 29, m9 = 30, m10 = 29 where bs_year = 2083;
update bs_calendar set m7 = 30, m8 = 29                    where bs_year = 2082;

-- Re-stamp stored Nepali dates that are now different
update bill_head set bill_date_nep = ad_to_bs(bill_date)
 where bill_date between '2025-11-16' and '2027-02-12'
   and bill_date_nep is distinct from ad_to_bs(bill_date);

update tran_head set voucher_date_nep = ad_to_bs(voucher_date)
 where voucher_date between '2025-11-16' and '2027-02-12'
   and voucher_date_nep is distinct from ad_to_bs(voucher_date);

commit;

-- Check: expect 2083/08/10, 2083/08/01, 2083/06/31, 2083/09/01, 2083/10/01, 2082/07/30, 2082/08/01, 0, 0
select ad_to_bs('2026-11-26') nov26,
       ad_to_bs('2026-11-17') mangsir1,
       ad_to_bs('2026-10-17') ashwin31,
       ad_to_bs('2026-12-16') poush1,
       ad_to_bs('2027-01-15') magh1,
       ad_to_bs('2025-11-16') kartik30_2082,
       ad_to_bs('2025-11-17') mangsir1_2082,
       (select count(*) from bill_head where bill_date_nep is not null and bill_date_nep is distinct from ad_to_bs(bill_date))       bad_bills,
       (select count(*) from tran_head where voucher_date_nep is not null and voucher_date_nep is distinct from ad_to_bs(voucher_date)) bad_vouchers;
