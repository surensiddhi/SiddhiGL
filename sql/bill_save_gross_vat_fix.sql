-- ============================================================
-- SiddhiGL: bill_save fix batch (2026-10-13)
--   1. Per-line gross amount (qty x rate, before discount) now saved
--      in bill_detail.gross_amount (was saving as blank).
--   2. VAT / no-VAT on each line now always follows the item's own
--      setting in Item Master, whatever the screen sends.
--      (Lines without an item code keep the value sent.)
-- Safe to run once. It patches the live function in place and stops
-- with an error, changing nothing, if the function is not as expected.
-- Run the whole file in the Supabase SQL editor.
-- ============================================================
do $patch$
declare
  v_def text;
  n int;
begin
  select pg_get_functiondef('public.bill_save(jsonb)'::regprocedure) into v_def;
  v_def := replace(v_def, chr(13) || chr(10), chr(10));

  if position('v_item_tx' in v_def) > 0 then
    raise exception 'Already applied - nothing changed.';
  end if;

  -- (a) declare the new variable
  n := (length(v_def) - length(replace(v_def, '  v_non_taxable numeric := 0;' || chr(10) || 'begin', ''))) 
       / length('  v_non_taxable numeric := 0;' || chr(10) || 'begin');
  if n <> 1 then raise exception 'Patch a: expected 1 match, found %', n; end if;
  v_def := replace(v_def,
    '  v_non_taxable numeric := 0;' || chr(10) || 'begin',
    '  v_non_taxable numeric := 0;' || chr(10) ||
    '  v_item_tx boolean;' || chr(10) || 'begin');

  -- (b) VAT flag from Item Master, at the top of the line loop
  n := (length(v_def) - length(replace(v_def, '    v_amt  := coalesce((v_line->>''amount'')::numeric, 0);', '')))
       / length('    v_amt  := coalesce((v_line->>''amount'')::numeric, 0);');
  if n <> 1 then raise exception 'Patch b: expected 1 match, found %', n; end if;
  v_def := replace(v_def,
    '    v_amt  := coalesce((v_line->>''amount'')::numeric, 0);',
    '    if coalesce(v_line->>''item_code'', '''') <> '''' then' || chr(10) ||
    '      select im.taxable into v_item_tx from item_master im' || chr(10) ||
    '       where im.tenant_id = v_tenant and im.item_code = v_line->>''item_code'';' || chr(10) ||
    '      if found then' || chr(10) ||
    '        v_line := v_line || jsonb_build_object(''taxable'', coalesce(v_item_tx, true));' || chr(10) ||
    '      end if;' || chr(10) ||
    '    end if;' || chr(10) ||
    '    v_amt  := coalesce((v_line->>''amount'')::numeric, 0);');

  -- (c) keep the before-discount amount on the line
  n := (length(v_def) - length(replace(v_def, 'jsonb_build_object(''amount'', v_amt - v_disc, ''discount_amount'', v_disc)', '')))
       / length('jsonb_build_object(''amount'', v_amt - v_disc, ''discount_amount'', v_disc)');
  if n <> 1 then raise exception 'Patch c: expected 1 match, found %', n; end if;
  v_def := replace(v_def,
    'jsonb_build_object(''amount'', v_amt - v_disc, ''discount_amount'', v_disc)',
    'jsonb_build_object(''amount'', v_amt - v_disc, ''discount_amount'', v_disc, ''gross_amount'', v_amt)');

  execute v_def;
  raise notice 'bill_save patched: gross amount saved, VAT follows Item Master.';
end $patch$;
