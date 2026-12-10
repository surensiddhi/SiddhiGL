# SiddhiGL Release Checklist

From 27 Nov 2026, SUPER is a live tenant.
**Rule: nothing is changed on live until it has worked on test.**

---

## 1. The two environments

| | TEST | LIVE |
|---|---|---|
| Database | Supabase project `SiddhiGL-TEST` | Supabase project `SiddhiGL` (gxejyhandboeqyeswcba) |
| Data | Structure + copy of SUPER masters, dummy bills | Real customer data |
| Git branch | `dev` | `main` |
| Website | Cloudflare Pages preview link of `dev` | Live Pages site |
| Worker | Test Worker -> TEST database | Live Worker -> LIVE database |

Test bills are entered in TEST only. Never in SUPER or any other live tenant.

---

## 2. One-time setup

- [ ] Create Supabase project `SiddhiGL-TEST` (after moving to the paid plan, or pause SiteBuilder; the free plan allows 2 active projects)
- [ ] Copy the live structure (tables, functions, views, RLS policies) to TEST
- [ ] Copy SUPER masters (accounts, account types, parties, items, prices, HS codes, company settings, users) to TEST
- [ ] Compare TEST and LIVE (same tables, same functions)
- [ ] Create git branch `dev` and push it, so Cloudflare Pages makes the preview link
- [ ] Create the test Worker with TEST database keys (wrangler environment `test`)
- [ ] Set the `dev` preview build to use the test Worker URL
- [ ] Make sure a TEST page is clearly marked (e.g. a red "TEST" band in the sidebar) so nobody enters real data there by mistake

---

## 3. Every change: five steps

### Step 1: Write the change as files
- Database change goes in `sql\migrations\` with a date and number:
  - `2026-11-27_01_customer_advance.sql` (the change)
  - `2026-11-27_01_customer_advance_undo.sql` (how to reverse it)
- UI change is committed on the `dev` branch.
- Only **add** things on the database side (new column, new function, new version). Remove old things later (see section 5).

### Step 2: Apply on TEST
- [ ] Run the SQL file on the TEST database
- [ ] Push the UI to `dev`, wait for the preview link to build

### Step 3: Test on TEST
- [ ] Try the new feature with realistic bills/vouchers
- [ ] Check reports that are affected: Trial Balance, Ledger, Stock, VAT reports
- [ ] Check that old screens still work (sales bill, purchase bill, voucher)
- [ ] Try the undo file on TEST once, then re-apply the change, so you know the undo works

### Step 4: Back up LIVE
- [ ] Run `tools\siddhigl_backup.bat` (asks for the database password; saves to `D:\SiddhiGL\Backups`)
- [ ] Check `full_<date>.dump` exists and is not 0 KB (this one has the DATA; `schema_<date>.sql` is structure only)
- [ ] Note the current live Cloudflare deployment (date/time), in case UI rollback is needed

### Step 5: Release to LIVE
- [ ] Run the **same** SQL file on LIVE (database first)
- [ ] Merge `dev` into `main` (UI second)
- [ ] Deploy the Worker only if it changed
- [ ] Open the live site, log in to SUPER, do a quick check (open a bill, run Trial Balance)
- [ ] Write one line in the Release Log below

---

## 4. Rollback: if something goes wrong on live

| Problem | What to do |
|---|---|
| UI broken | Cloudflare Pages -> Deployments -> previous deployment -> "Rollback". About 1 minute, no rebuild. |
| Database function wrong, data fine | Run the matching `_undo.sql` file on LIVE |
| Data damaged | Restore from `full_<date>.dump` taken in Step 4 with `pg_restore` (ask Claude for help before restoring) |
| Not sure what broke | Roll back the UI first (safe and quick), then investigate on TEST |

Since database changes only add things, the old UI still works with the new database. That is why a UI rollback alone is usually enough.

---

## 5. Cleaning up old things

Some weeks after a release, when the new version is stable:
- [ ] Remove old function versions / old columns that are no longer used
- [ ] Do this as a normal change too: TEST first, backup, then LIVE

---

## 6. Rules for working with Claude

- Claude makes database changes on **TEST only**.
- Claude touches LIVE only when Suren says **"apply to live"**, and only by running the same tested file.
- Claude does not enter test bills in any live tenant.
- Every change Claude makes comes with an undo file.

---

## 7. Release Log

| Date (BS / AD) | Change | SQL file | UI deployed | Checked by | Rolled back? |
|---|---|---|---|---|---|
| 2083/08/11 / 2026-11-27 | SUPER reset to start live; 6 new accounts; sample parties deactivated | (done directly before this process) | No | Suren | No |
| 2083/08/11 / 2026-11-27 | New item_stock_balance_range (Stock Balance From/To, Opening); Item Ledger pick fix. Applied to LIVE directly (no TEST project yet) | sql\migrations\2026-11-27_01_stock_balance_range.sql | Pending | | No |
| | | | | | |
