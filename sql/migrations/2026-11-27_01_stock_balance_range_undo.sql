-- Undo for 2026-11-27_01_stock_balance_range.sql
-- The old item_stock_balance is untouched, so the previous screen keeps working.
drop function if exists public.item_stock_balance_range(text, text, date, date, text);
notify pgrst, 'reload schema';
