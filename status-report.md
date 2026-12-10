# SiddhiGL — Session Status Report
*Last updated: 2026-09-15 (Account/Party Add-vs-Edit fixes, Party address bug, self-service Account Purpose system, multi-value purpose filter, BANK_CASH wiring, and a silent data-loss fix in PV/RV and Bill Form typeaheads)*

---

## Stack
- Vite + Vanilla TypeScript SPA, hash-based router
- Cloudflare Worker proxy (`siddhigl-proxy`) — browser → Worker → Supabase RPC
- Cloudflare Pages (`siddhigl-web`) — frontend hosting
- Supabase project `gxejyhandboeqyeswcba` (ap-southeast-1), shared with mGL Lite
- Custom Postgres auth: `login_verify` / `change_password` RPCs
- Nepal Bikram Sambat calendar support via `lib/bs-calendar.ts` (`isoToBs` / `bsToIso`)
- Device folder: `D:\Projects\SiddhiGL\`
- GitHub repo: `https://github.com/surensiddhi/SiddhiGL` (private)
- PWA: `vite-plugin-pwa`, `registerType: 'autoUpdate'` — precaches all JS. **Testing note:** after any deploy, test in an incognito window or via DevTools → Application → Service Workers → "Update on reload", otherwise you'll be looking at a stale cached bundle.

## Security Rules (non-negotiable)
- `lite_` prefixed DB functions must NEVER be modified
- `siddhigl-proxy` Worker must NOT conflict with `mgl-proxy`
- Supabase `service_role` key lives ONLY in Cloudflare Worker secrets, never in browser

## Open security item (flagged, not yet fixed)
- Supabase advisor reports RLS (row-level security) disabled on 6 tables: `tenants`, `tenant_modules`, `bs_calendar`, `profit_methods`, `category_profit`, `backlog`. Also new as of a recent session: `item_group`, `item_trans`, `stock_adjustment` were created with `ENABLE ROW LEVEL SECURITY` but **no policies** — same "deny-all except SECURITY DEFINER RPCs" posture as `item_master`/`bill_head`/`bill_detail`, which is safe by default (nothing bypasses RLS without an explicit policy), but worth a deliberate pass alongside the other 6 before go-live. `import_shipment`/`import_shipment_line`/`import_shipment_pp_line`/`import_shipment_freight_line` DO have an explicit tenant policy (`tenant_all`), matching `chart_of_accounts`'s pattern. `udf_reports` (new — see UDF Reports section) follows the same deny-all posture.

---

## Completed Views

| View | File | Notes |
|---|---|---|
| Login | `views/login.ts` | Custom Postgres auth |
| Dashboard | `views/dashboard.ts` | Branding-only landing screen (not yet a real KPI dashboard — see Roadmap) |
| Account Type | `views/account-type.ts` | Tree, collapsible, +Child, filter |
| Account Master | `views/account-master.ts` | CRUD, posting-level types only, single open balance, CSV import |
| Cost Centre | `views/cost-centre.ts` | No delete (DB has no delete fn), activate/deactivate toggle |
| Party Master | `views/party-master.ts` | Composite key (code+type), control account lookup, Credit Due Days field, CSV import |
| Item Master | `views/item-master.ts` | `tracking_mode` (Qty-tracked vs Hash/bucket) and optional Item Group, alongside code/name/unit/default rate/taxable/linked GL accounts. Manager+ to edit. CSV import. |
| Item Group | `views/item-group.ts` | Flat list + one optional parent level. Manager+ to edit. |
| Stock Adjustment | `views/stock-adjustment.ts` | Lost/Damaged entry, posts its own GL entry. Manager+ only. |
| Stock Balance (report) | `views/reports/stock-balance.ts` | Qty in/out/balance + weighted-avg valuation for QTY-tracked items. |
| Near-Expiry Report | `views/reports/expiry-report.ts` | Batches expiring within a selectable window, highlights ≤15 days. |
| Transaction List | `views/voucher-list.ts` | 3 tabs (New/Approved/All), search, 3-stage status flow |
| Voucher Entry | `views/voucher-form.ts` | JV/PV/RV/CV/SV/PUR entry, edit mode via `#voucher-form?head_id=X` |
| Payment Voucher | `views/pv-rv.ts` (`initPV`) | JV-style UI: locked party line (Dr) + free mid-lines + locked/computed bank line (Cr). |
| Receipt Voucher | `views/pv-rv.ts` (`initRV`) | Same shared implementation as PV, mirrored (party line Cr, bank line Dr). |
| Posted Vouchers | `views/posted-list.ts` | Posted voucher list |
| Sales Bill (New) | `views/bill-form.ts` (`initSaleBill`) | Credit due-date auto-calc. |
| Sale Bill List | `views/bill-list.ts` (`initSaleBillList`) | List + Void action (manager+), CSV import. |
| Purchase Bill (New) | `views/bill-form.ts` (`initPurchaseBill`) | Credit due-date auto-calc + Batch No/Expiry Date columns for QTY-tracked lines. |
| Purchase Bill List | `views/bill-list.ts` (`initPurchaseBillList`) | Shared implementation with Sale Bill List, CSV import. |
| General Ledger | `views/reports/ledger.ts` | Account/party mode, GL-style filter, find-in-page |
| Day Book | `views/reports/day-book.ts` | Voucher header/detail/footer grouping, matches GAS layout |
| Trial Balance | `views/reports/trial-balance.ts` | |
| Balance Sheet | `views/reports/balance-sheet.ts` | Section/group/account grouping, Balanced check row, provisional note |
| Profit & Loss | `views/reports/profit-loss.ts` | Auto-detects Service vs Trading mode, Gross/Net Profit, provisional note |
| Aging Report | `views/reports/aging.ts` | Receivables/Payables, bucketed columns, live party filter |
| Audit Log | `views/audit-log.ts` | Tenant-scoped, filters by date/user/table/action, formatted diffs |
| Users & Roles | `views/users.ts` | List + Add/Edit modal + Reset Password + Activate/Deactivate |
| Company Settings | `views/company-config.ts` | Company identity, business type, VAT, Import Goods (FX Gain/Loss account), Credit Terms, aging buckets, transaction lock date |
| Import Shipment (New/Edit) | `views/import-shipment-form.ts` | LC → Freight → Customs → Settlement, one page, draft-editable / read-only once landed. **v2 (2026-09-12):** LC Type/Status, conditional Usance/Confirming Bank fields, repeatable PP lines and Freight lines (Capitalize checkbox per freight line), live Landed Rate/Amount preview per item line. |
| Import Shipment List | `views/import-shipment-list.ts` | Filterable list, Delete for drafts only. LC Type/LC Status columns added 2026-09-12. |
| User Defined Reports (list) | `views/udf-report-list.ts` | Catalog of reports the caller may run, permission-filtered server-side. Shows each report's plain-English **description** (new 2026-09-07) instead of its SQL/source type. |
| User Defined Reports (grid) | `views/udf-report-view.ts` | Generic, column-agnostic grid for one report — search, CSV, print. |
| New Sales Return | `views/bill-form.ts` (`initSalesReturn`) | **New 2026-09-07.** Same shared bill-form implementation as SB/PB, `bill_type: 'SR'`, reverses a Sales Bill's GL entries. |
| Sales Return List | `views/bill-list.ts` (`initSalesReturnList`) | **New 2026-09-07.** No bulk CSV import for returns (deliberate). |
| New Purchase Return | `views/bill-form.ts` (`initPurchaseReturn`) | **New 2026-09-07.** `bill_type: 'PR'`, reverses a Purchase Bill's GL entries. |
| Purchase Return List | `views/bill-list.ts` (`initPurchaseReturnList`) | **New 2026-09-07.** |
| Bikri Khata (Sales Register) | `views/reports/bikri-khata.ts` | **New 2026-09-07.** IRD VAT annex — Excel export matches the real upload template exactly. Dual BS/AD dates throughout (see VAT/IRD Reports section). |
| Kharid Khata (Purchase Register) | `views/reports/kharid-khata.ts` | **New 2026-09-07.** Merges Purchase Bills + landed Import Shipments into one register; Excel export matches the real IRD template. Dual BS/AD dates. **Updated 2026-09-12:** reads the Import side from the new `import_shipment_vat_register` RPC instead of the old (now-removed) header fields — see Import Goods Module v2 section. |
| Sales Return Register | `views/reports/return-register.ts` (`initSalesReturnRegister`) | **New 2026-09-07.** On-screen grid + CSV only — IRD's exact return-annex Excel format not yet supplied by the client (see Still to do). |
| Purchase Return Register | `views/reports/return-register.ts` (`initPurchaseReturnRegister`) | **New 2026-09-07.** Same as Sales Return Register, `bill_type: 'PR'`. |

## Completed Infrastructure

| File | Notes |
|---|---|
| `lib/perm.ts` | `hasRank` uses `roleLevel(s)` correctly |
| `lib/session.ts` | Session, ctx(), login, logout, changePassword |
| `lib/rpc.ts` | Browser → Worker proxy |
| `lib/bs-calendar.ts` | ISO ↔ BS date conversion, used across all report filters |
| `lib/ui-helpers.ts` | `todayIso`, `toBS`, `fmt`, `escHtml`, `escAttr`, `q`. Shared across all views. |
| `lib/import-wizard.ts` | Generic CSV import wizard — see CSV Import Wizard section. |
| `lib/excel-export.ts` | **New 2026-09-07.** `exportAoaToXlsx(filename, sheetName, aoa, merges, colWidths)` — thin wrapper over the `xlsx` (SheetJS) package for building real `.xlsx` files with merged cells, used by Bikri/Kharid Khata to reproduce the exact IRD template layout. |
| `services/voucher.ts` | Corrected to `lk_voucher_list`, real DB signatures |
| `services/party.ts` | **Orphaned/legacy — not imported anywhere.** `views/party-master.ts` calls `rpc('save_party'/'list_parties', ...)` directly instead. |
| `services/cost-centre.ts` | ccList, ccSave, ccSetActive |
| `services/report.ts` | trialBalance, ledger, dayBook, profitLoss, balanceSheet, aging |
| `services/user-mgmt.ts` | Fixed prior session — was calling DB functions with wrong param names entirely |
| `services/audit.ts` | Fixed prior session — was calling a nonexistent function name/params |
| `services/config.ts` | `saveCompanyConfig` sends `p_default_sales_due_days`/`p_default_purchase_due_days`/`p_fx_gain_loss_account_no`. |
| `services/menu.ts` | `menuList()`, wraps the `menu_list` RPC. **Updated 2026-09-07:** `MenuRow` gained `icon` (top-level group icon key). |
| `services/dashboard.ts` | **New 2026-09-07.** `dashboardSummary()` wraps `dashboard_summary` — role-based KPI cards, server decides which cards a role sees. |
| `services/bill.ts` | `BillLinePayload` carries optional `batch_no`/`expiry_date` for Purchase Bill lines. **Updated 2026-09-07:** `BillType` widened to `'SB'|'PB'|'SR'|'PR'`. |
| `services/vat-report.ts` | **New 2026-09-07.** `billVatRegister(billType, from?, to?)` wraps `bill_vat_register` — the shared query backing Bikri Khata, Kharid Khata, and both Return Registers. |
| `services/lookup.ts` | `items` lookup config (`lk_items` RPC) rows carry `tracking_mode`. |
| `services/import-shipment.ts` | Payload/row types + RPC wrappers for the Import Goods Module. **Rewritten 2026-09-12:** `LC_TYPES`/`LC_STATUSES`/`NON_LC_TYPES`/`FREIGHT_LINE_SUGGESTIONS` constants; `ImportShipmentPpLine(Payload)`/`ImportShipmentFreightLine(Payload)` types; `importShipmentPpLinesGet`/`importShipmentFreightLinesGet`/`importShipmentVatRegister` — see Import Goods Module v2 section. |
| `services/udf-report.ts` | `udfReportList()` / `udfReportRun(reportId)` wrappers for User Defined Reports. **Updated 2026-09-07:** `UdfReportListRow` swapped `source_type` for `description` (plain-English text shown in the UI instead of the raw SQL/function type). |
| `import-configs/*.ts` | CSV import configs for all 6 modules — see CSV Import Wizard section. |
| `components/confirm-dialog.ts` | Reusable confirm modal |
| `components/sidebar.ts` | Builds nav from live DB menu tree. `FORM_ROUTE` extended for `vItemGroup`/`vStockAdj`/`rptStockBal`/`rptExpiry`/`vImportForm`/`vImportList`/`vUdfReportList`, and (2026-09-07) `vSalesReturnForm`/`vSalesReturnList`/`vPurchaseReturnForm`/`vPurchaseReturnList`/`rptBikriKhata`/`rptKharidKhata`/`rptSalesReturnReg`/`rptPurchaseReturnReg`. See "Dashboard, Menu UX & UDF Reports Polish" section for the icon/divider/search/expand-collapse/home-link additions. |

### UI conventions established
- Report filters: GL-style grid (`auto 1fr auto 1fr`), Nep↔Eng date sync, `at-select` class for dropdowns
- Primary actions (Fetch/Save/Add): amber `#D97706`, matching the app's existing `btn-primary`
- Report section headers: sky blue `#0369a1` (Balance Sheet, P&L) or dark `#111827` (flat-grid reports: Ledger, Day Book, Aging, Audit Log)
- `table-layout:fixed` + `<colgroup>` to stop column widths reflowing between Pending/Posted/All data
- Modals: centered overlay with dark backdrop (Users & Roles Add/Edit), reusing global `.field`/`.btn` classes elsewhere (Company Settings)
- **PV/RV line-item pattern:** header has a party picker; JV-style lines with locked party row + locked computed bank row; middle lines optional, empty on open.
- **Master list + side panel pattern** (Cost Centre, Item Master, Item Group): table on the left, sticky add/edit panel on the right (`#xx-panel`), never a modal. Code field locked once created, uppercased on input where relevant.
- **Bill entry pattern:** no locked accounting line in the UI — only business-shaped fields. `bill_save()` builds the Dr/Cr entry server-side. Extended 2026-09-07 to SR/PR: same pattern, `cfg.isSalesSide` picks the correct item account (sales vs purchase) and `cfg.docTitle` drives the print heading.
- **Entry-form-plus-history-table pattern** (Stock Adjustment): a single page with a compact entry form (manager+ only) above a read-only recent-activity table below it.
- **Draft-then-post document pattern** (Import Shipment): unlike Bills (post immediately on save), a shipment is freely editable while `status='draft'` and only becomes an immutable GL posting on an explicit separate "Land & Post" action — used because the real posting numbers (settled FX rate, actual duty/VAT) usually aren't known at data-entry time, only once the shipment actually clears customs.
- **Column-agnostic grid pattern (UDF Reports):** a report's shape isn't known ahead of time (`setof jsonb`), so `udf-report-view.ts` derives columns from `Object.keys(rows[0])` at render time rather than a typed interface — search/CSV/print all work generically off that column list.
- **Dual BS/AD date pattern (new 2026-09-07, formalized):** any screen showing a Nepali date now shows the English one alongside it, and any date-range filter offers both, synced both ways (type either, the other fills in). Row/grid display uses the shared `.date-bs`/`.date-ad` CSS classes (BS bold, AD muted in parens) — one definition in `style.css`, not per-file scoped styles. See the VAT/IRD Reports section for the fixes this closed.
- **Repeatable-line-table pattern (Import Shipment v2, new 2026-09-12):** PP lines and Freight lines follow the same uid-keyed-array + `renderLines()`/`wireRow()` structure the Items lines table already used, so the UI pattern for "start with one row, + Add Line to grow" is now used identically in three places on the same screen. **Gotcha formalized from this build:** a per-cell input's own `input`/`change` handler must never call the row-rebuilding `renderLines()` — only a non-destructive in-place update (`updateTotals()`-style, via `textContent`, not `innerHTML`) — otherwise typing into that cell destroys and recreates the very input the user is typing into, dropping focus after every keystroke (symptom: "only the first digit sticks"). See Import Goods Module v2 section for where this actually bit.

---

## Party/Account onboarding fixes, Account Purpose system, and lookup data-loss fix (2026-09-15)

A single long session covering four related threads: fixing two Add-vs-Edit bugs and a Party address bug reported live, building a full self-service "Account Purpose" system to narrow account dropdowns, wiring the first four fields to it, and finding/fixing a silent data-loss bug in the older PV/RV and Bill Form typeahead fields. Full technical detail for each sub-thread lives in its own project doc (named below); this section is the timeline.

### 1. Account / Party Add-vs-Edit bug (reported live, both fixed)
- **Account Master:** `save_account` decided ADD vs EDIT by checking whether `p_account_no` was blank — broken once auto-suggest started pre-filling that field even on Add, so a new account tried to "edit" a similarly-numbered existing one and failed with "Account not found". Fixed the same way the rest of the app already does this: added `p_orig_account_no`, sent as the raw tracking variable (`_editNo`), never falling back to the visible input.
- **Party Master:** identical bug, `party-master.ts` was sending `p_orig_code: _editCode ?? codeIn.value.trim()` — the `??` fallback defeated the whole point on Add. Fixed to `p_orig_code: _editCode` only.
- Audited every other master screen (`account-type.ts`, `item-group.ts`, `item-master.ts`, `setup-wizard.ts`) for the same mistake — none had it.
- Doc: `claude/account-add-vs-edit-fix.md`

### 2. Party address silently wiped on edit (reported live, plus the same bug found in Account Master)
- `list_parties` never selected `address`/`tax_type` from the `parties` table, so the edit form always opened with them blank — and re-saving silently wrote the blanks back over the real values. Fixed by adding both columns to `list_parties`'s return.
- While fixing, checked for the same "list function drops a column save writes" pattern elsewhere and found it in Account Master too: `list_accounts` was missing `open_date`/`ask_description`. Fixed the same way.
- Doc: `claude/purpose-tag-and-list-fixes.md` (address/list-gap section)

### 3. "Account officer admin does not exist" when saving a Party
- `save_party` wasn't `SECURITY DEFINER`, and `users` has RLS enabled with zero policies — so the function's own existence-check for the selected Account Officer couldn't see the row it was checking. Fixed with `alter function save_party(...) security definer`.
- Audited `prosecdef` across every function touching `users`/`departments` (both have this same RLS-with-no-policies shape) — everything else was already correct.
- Doc: `claude/save-party-account-officer-rls-fix.md`

### 4. Account Purpose system — self-service dropdown narrowing (built in two rounds)
**The ask:** account lookups across the app (Freight Lines, bank/cash fields, etc.) showed the entire Chart of Accounts, when only a handful of accounts are ever valid in a given field. Wanted a way to narrow specific dropdowns without touching `acc_group` (which stays reserved for system automation — Trading-account setup, VAT posting — and must never double as a UI filter).

**Round 1 (hardcoded):** `chart_of_accounts.purpose text[]` + a single hardcoded `FREIGHT_EXPENSE` checkbox in Account Master, wired to the Import Shipment Freight Lines picker.

**Round 2 (self-service, per Suren's explicit call — "every time code change is not viable... add a map table"):** replaced the hardcoded checkbox with a full admin-manageable system:
- New `account_purpose` master table (mirrors `departments` exactly) + `ap_list`/`ap_save`/`ap_set_active` RPCs + `lk_account_purposes` lookup.
- New **Account Purposes** admin screen (`views/account-purpose.ts`, cloned from `department.ts`'s pattern) — admins can create as many purpose codes as they want (e.g. `FREIGHT_EXPENSE`, `BANK_CASH`) with no code change.
- Account Master now renders one checkbox per active purpose dynamically, instead of one hardcoded field.
- `lk_accounts` gained a `p_purpose` filter with a safety fallback: if nothing in the tenant is tagged yet, the filter is ignored and the full list shows — so no screen ever goes blank just because tagging hasn't happened.
- **Menu gotcha (self-fixed by Suren):** the new "Account Purposes" menu row's insert omitted `node_type`, defaulting to the wrong value and hiding the menu entry entirely. Suren caught it and corrected it directly in Supabase. **Any future menu-row insert must set `node_type` explicitly** (leaf/form items are `'F'`).
- Doc: `claude/account-purpose-self-service.md`

### 5. Multi-purpose filtering — widened from one code to a list (approved after a design walkthrough)
A single field sometimes needs to accept more than one purpose at once (e.g. a bank/cash field wanting both `BANK` and `PETTY_CASH` tagged accounts). Widened `lk_accounts`'s `p_purpose` from `text` to `text[]`, matched with Postgres's array-overlap operator (`&&`) — OR semantics, any one matching tag qualifies. `lookup.ts` gained a `runtimeIsArray` flag so a comma-separated filter string (`'purpose=eq.BANK_CASH,PETTY_CASH'`) is parsed into an array before the RPC call. Verified against 4 SQL test cases (single code, multi-code with one fake, untagged fallback, no filter) before touching the frontend.
Doc: `claude/account-purpose-multi-value-filter.md`

### 6. BANK_CASH wired to the four candidate fields (Suren tagged CASH/BANK accounts, then reported it wasn't filtering)
Tagging an account with a purpose only makes it *eligible* — each individual field still needs one line of code pointing it at that purpose. That distinction caused a real "why is it still showing everything" report once Suren had tagged accounts but before any field referenced `BANK_CASH`. Wired all four identified candidates:
- Receipt/Payment Voucher (`pv-rv.ts`) — the header Cash/Bank A/c field
- Bill Form (`bill-form.ts`) — the settlement/bank account field
- Import Shipment (`import-shipment-form.ts`) — all three header bank fields (freight bank, customs bank, settlement bank)

Left deliberately unfiltered, per Suren's own reasoning: the JV/general voucher screen and each Bill line's manual account override — both need to accept any account for ad hoc adjustments.

### 7. Data-loss bug found and fixed: typed-but-not-clicked values were silently dropped
**Reported as:** "the account number and party codes are not activated" in Receipt/Payment Voucher, further narrowed through testing to: *type the correct code, tab to the next field without clicking the dropdown row → the row comes up blank.*

**Root cause:** `pv-rv.ts`'s and `bill-form.ts`'s hand-rolled typeahead dropdowns (predating the newer `attachLookup`/`lookup-overlay.ts` component, which already guards against this) only committed a selection on the dropdown item's `mousedown` — the `blur` handler just hid the dropdown, it never checked whether the typed text was actually a valid, exact match. So the input *looked* filled in, but the underlying line/header state was never updated, and the row rendered as blank once the screen re-rendered.

**Fix, applied everywhere this pattern existed:**
- `pv-rv.ts` — header Party field, header Cash/Bank A/c field, mid-line Account field, mid-line Party field (4 spots)
- `bill-form.ts` — settlement Bank field, header Party field (2 spots; the per-line Account field and Cost Centre field already committed on every keystroke, so they were never at risk)

Each spot now accepts an exact typed match (case-insensitive, by code or by name) on blur, same as `attachLookup` already does elsewhere — and if the typed text matches nothing real, it's cleared back to whatever was actually selected, rather than leaving stray text that looks chosen but isn't.

### Verified
`npx tsc --noEmit` and `npm run build` both clean after every change, against a full mirror of the project. All DB migrations applied and spot-checked live against the `gxejyhandboeqyeswcba` project. Every file commit to the linked device folder was re-staged and byte-diffed afterward per this project's standing discipline — **two more silent `device_commit_files` failures were caught this session** (`lookup.ts` once, `pv-rv.ts` once), both fixed by retrying with `force: true` and re-verifying. **Suren confirmed live in the browser** that the blur-commit fix resolved the original complaint ("Yes now it worked as desired").

### Still to do
- [ ] `npm run build` + deploy — none of this session's frontend or DB work has been deployed yet; DB changes are already live on Supabase (they take effect immediately), but the frontend fixes need a real build + Pages deploy before users see them.
- [ ] Consider whether the same typed-but-not-clicked blur gap exists in any other hand-rolled dropdown outside PV/RV and Bill Form (the newer `attachLookup`-based screens are already safe by construction) — not audited beyond these two files this session.
- [ ] Any future menu-row insert must explicitly set `node_type` (see item 4 above) — no code fix needed, just a discipline reminder.

---

## Import Goods Module v2 — LC Type/Status, Multi-line Freight & Customs (2026-09-12)

Extends the original Import Goods Module (2026-09-06) per explicit request, after a scoping conversation covering domain-expert suggestions (Insurance, Usance details, Confirming Bank) that were folded in, and LC Margin that was deliberately left out. Finished with a distributable, plain-language user guide for staff with no accounting background.

### Locked design decisions
1. **1 LC = 1 shipment stays locked**, even for Revolving/Transferable/Back-to-Back LC types. A real multi-shipment revolving LC would mean restructuring the core model (one LC, many shipments) — bigger than this round; deliberate trade-off for simplicity, flagged as a clean follow-up if it's ever actually needed.
2. **`lc_status` is a separate field from the workflow `status`.** `status` (`draft`/`landed`/`voided`) still gates editability and drives `import_landing_post`. `lc_status` (`ISSUED`/`SHIPPED`/`RECEIVED`/`SETTLED`/`CLOSED`) is purely informational, set by hand, no side effects.
3. **TT and Advance Payment aren't real LCs.** LC No / Issuing Bank / LC Expiry Date hide in the UI when `lc_type` is `TT` or `ADV_PAYMENT` (`NON_LC_TYPES` in `services/import-shipment.ts`).
4. **Freight Forwarding is now flexible GL-account lines, not a fixed enum.** Each line: description (free text, autocompleted from `FREIGHT_LINE_SUGGESTIONS` — Freight/Insurance/Demurrage/Clearing and Forwarding/Bank Charges/Interest/Other), account (typeahead against Chart of Accounts), amount, invoice no/date, and a **Capitalize** checkbox (default true). Capitalized lines join the landed-cost pool and get allocated pro-rata across item lines, same as freight/duty used to. Unchecked lines post as a direct Dr to their own chosen account instead — this is what replaced the old hardcoded "duty + clearing always capitalized" rule; the user decides per line, per shipment. `clearing_agent_charges` (old header field) is gone — it's just a Clearing and Forwarding freight line now. Insurance and Interest are free too — just other lines, no schema change needed. (Interest capitalization is a real IAS 23 judgment call — made it a per-line choice rather than a hardcoded rule for this reason.)
5. **Pragyapan Patra is now repeatable lines**, not one set of header fields — a shipment can clear customs across more than one PP declaration. Duty stays always-capitalized (via the same pool as capitalized freight, no per-line choice); import VAT always posts straight to VAT Receivable, never capitalized.
6. **Usance fields** (`usance_days`, `usance_maturity_date`) show only when `lc_type = USANCE`. **Confirming Bank** shows only when `lc_type = CONFIRMED`.
7. **LC Margin was explicitly skipped** — real accounting nicety, but adds a field + account + posting rule most users won't touch day one. Backlog item if it comes up again.
8. **All three line sections (Items, PP lines, Freight lines) default to one row, "+ Add Line" to grow** — matching the existing Bill/PV/RV pattern so the UI feels familiar rather than new.
9. **Live "Landed Rate (NPR)"/"Landed Amount (NPR)" preview columns added to the item Lines table.** While a shipment is still a draft, these recompute on every keystroke from the current PP/Freight line totals (duty + capitalized freight, pro-rata by each item line's invoice-value share) so the user can see roughly what each item will actually cost before posting — clearly labeled as an estimate. Once landed, they show the real posted `landed_rate`/`landed_amount` instead and stop recalculating.

### Schema changes
```
import_shipment — added: lc_type, lc_status (default 'ISSUED'),
  usance_days, usance_maturity_date, confirming_bank
import_shipment — dropped: freight_amount, freight_invoice_no,
  freight_invoice_date, pp_no, pp_date, customs_office,
  assessable_value_npr, customs_duty_pct, customs_duty_amount,
  import_vat_amount, clearing_agent_charges
  (table had 0 rows at migration time — no data migration needed)
import_shipment kept: freight_bank_account_no, customs_bank_account_no,
  bank_account_no — single payment accounts per section; only the
  Dr/expense classification moved to flexible per-line accounts, not the
  Cr/payment side, to keep the model from ballooning.

import_shipment_pp_line (new) — head_id, tenant_id, line_no, pp_no, pp_date,
  customs_office, assessable_value_npr, customs_duty_pct,
  customs_duty_amount, import_vat_amount

import_shipment_freight_line (new) — head_id, tenant_id, line_no,
  description, account_no (FK -> chart_of_accounts, nullable — required
  only when capitalize=false), amount, invoice_no, invoice_date,
  capitalize (boolean, default true)

Both new tables: RLS enabled, tenant_all policy (same pattern as
import_shipment_line).
```

### DB functions changed/added
- `import_shipment_save` — signature changed (old overload explicitly dropped first, per project discipline): drops the removed header params, adds `p_lc_type`/`p_lc_status`/`p_usance_days`/`p_usance_maturity_date`/`p_confirming_bank`, and two new jsonb array params `p_pp_lines`/`p_freight_lines` alongside the existing `p_lines`. Full delete-and-reinsert per save, same as item lines. Validates `lc_type` against the allowed list, and validates each freight line's account exists+active (required when `capitalize=false`, optional otherwise).
- `import_shipment_pp_lines_get(p_tenant, p_caller, p_head_id)`, `import_shipment_freight_lines_get(p_tenant, p_caller, p_head_id)` — new, mirror `import_shipment_lines_get`.
- `import_landing_post` — rewritten. Sums duty/VAT across all PP lines; sums capitalized freight lines into the same pool as duty for pro-rata allocation; posts each non-capitalized freight line as its own direct Dr to its chosen account; credits `freight_bank_account_no` once for ALL freight (capitalized + direct combined — the cash still leaves the same account regardless of Dr treatment); credits `customs_bank_account_no` for duty+VAT only (clearing no longer lives there).
- `import_shipment_vat_register(p_tenant, p_caller, p_from?, p_to?)` — new. One row per **landed** shipment with duty/VAT/freight pre-aggregated from the line tables (`string_agg` for pp_no since a shipment can have several now). Added specifically to fix `kharid-khata.ts` (Purchase Register / IRD report), which read the old header fields directly and would have broken (both compile-time and at runtime) — this avoids an N+1 per-shipment line fetch in that report.

### Frontend changes
- `services/import-shipment.ts` — new types/payloads for the two line arrays and the new header fields; `LC_TYPES`, `LC_STATUSES`, `NON_LC_TYPES`, `FREIGHT_LINE_SUGGESTIONS` exported as shared constants; new `importShipmentPpLinesGet`/`importShipmentFreightLinesGet`/`importShipmentVatRegister` wrappers.
- `views/import-shipment-form.ts` — LC Type/Status selects; conditional field groups (`#is-lc-fields`, `#is-lc-expiry-field`, `#is-usance-fields`, `#is-confirming-field`) toggled via `el.style.display` (not the `hidden` attribute — matches this codebase's established rule around the `[hidden]` CSS override gotcha) driven by an LC Type change listener, so switching LC Type never wipes other in-progress field values; two new repeatable line tables (PP lines, Freight lines) following the same uid-keyed array + render/wire pattern as the existing Items lines; new `refreshLandedPreview()` computing the live Landed Rate/Amount preview columns (see decision #9).
- `views/import-shipment-list.ts` — added LC Type and LC Status columns.
- `views/reports/kharid-khata.ts` — switched from `importShipmentList` to `importShipmentVatRegister` for the Import side of the register (see DB section above).

### Bug found and fixed: Rate (FC) / Qty fields only accepting one digit
Root cause: the `.is-qty`/`.is-rate` input handlers in `import-shipment-form.ts` called the item lines table's `renderLines()` (a full `innerHTML` rebuild) on every keystroke, which destroyed and recreated the very input being typed into — the DOM node the user's focus was on no longer existed after the first character, so only that first digit ever landed. This was a pre-existing pattern in the original 2026-09-06 build (the same failure mode the "Repeatable-line-table pattern" note above now formalizes), not something introduced by the v2 changes, but only surfaced once real typing was tested. Fixed by removing the `renderLines()` call from those two handlers and keeping only `updateTotals()`, which updates the computed cells via `textContent` in place. **Not yet re-confirmed against real typing on the actual dev machine** — fixed and build-verified, but the user's own "testing is not done" note (below) covers this.

### Landed-cost worked example (for the user's own reference)
For 100 units of an item @ USD 500, booked FX 1.50: goods value = 100 × 500 × 1.50 = NPR 75,000. With duty NPR 50,000 and capitalized freight NPR 10,000, the pooled add-on is NPR 60,000, giving a total landed cost of NPR 135,000, or NPR 1,350 per unit — this is the exact example now reproduced in the new user guide (see below) and is the same math `refreshLandedPreview()`/`import_landing_post` compute per line, pro-rata by each line's share of total invoice value when a shipment has more than one item.

### Import LC Module — User Guide (new, 2026-09-12)
A plain-language, distributable Word document (`doc/Import-LC-Module-User-Guide.docx` in the project folder) covering every field on the Import Shipment screen with its meaning and valid values, written for staff with no assumed accounting background (12th-grade reading level). 11 pages: what the module is for, a glossary, the recommended fill-in order (LC → Shipment → Freight → Customs/PP → Lines → Land & Post), a full field-reference table per section, a "what does Capitalize mean" explainer, the landed-cost worked example above, the two different "status" fields explained side by side (system `status` vs `lc_status`), a pre-Land&Post checklist, and a quick-reference valid-values table. Required fields are flagged in red directly in the field tables. Built with the `docx` npm package; visually verified page-by-page (PDF render + image inspection) before delivery, which caught the "Required" column not actually rendering in red on the first pass — fixed and reverified.

### Operational note: `device_commit_files` reported success but silently didn't write, twice this session
Committing `services/import-shipment.ts` (once) and `views/import-shipment-form.ts` (once, after the digit-bug fix) both returned `{"written":[...],"rejected":[]}` but the device file was unchanged — caught the first time via the user's own real `tsc` error showing a missing export, the second time by re-staging and diffing byte count/content proactively. Both times fixed by re-committing with `force: true` and then explicitly re-verifying (re-stage + byte count + grep for a distinctive marker) rather than trusting the tool's reported success. **New standing discipline, added to Pattern Reminders below: always re-verify every `device_commit_files` call this way, not just for this module.**

### Verified
`npx tsc --noEmit` and `npm run build` both clean (67 modules transformed) against a full mirror of the project assembled this session. DB migrations applied directly to the live Supabase project in three steps (schema, RPC rewrite, landing-post rewrite) plus a follow-up for the register RPC. Confirmed only one `import_shipment_save` overload exists after the rewrite (no stale overload left behind). User guide visually verified (PDF render + page images). **Not yet tested end-to-end with real data** — no shipments existed in any tenant before this change, so there was nothing to migrate, but there's also nothing yet posted against the new shape. User has explicitly flagged that UI testing (including the digit-fix and landed-cost-preview) has not yet been done on the actual dev machine.

### Still to do
- [ ] End-to-end test in `SANDBOX`: a shipment with 2+ PP lines and a mix of capitalized/direct freight lines, through Land & Post, confirm the voucher balances and each freight line's Dr lands on the right account.
- [ ] Confirm the Rate (FC)/Qty digit-typing fix actually works on the real dev machine (fixed and build-verified here, not yet confirmed by the user).
- [ ] Confirm Kharid Khata renders correctly for a landed shipment with multiple PP lines (the `pp_no` column will show a comma-joined list).
- [ ] Distribute the new User Guide to staff (delivered to the user and committed to `doc/` in the project folder this session).
- [ ] Deploy: `npm run build` → `wrangler pages deploy dist --project-name=siddhigl-web` → re-login. Not yet deployed — this change was committed to the linked device folder only.

---

## Sales & Purchase Returns + VAT / IRD Reports (2026-09-07)

Built to let users generate IRD's VAT annexes (Kharid Khata, Bikri Khata, Purchase/Sales Return registers) directly from SiddhiGL's own data, as real `.xlsx` files matching IRD's actual upload template — rather than users re-keying everything by hand.

### Locked design decisions
1. **Real SR/PR transaction types, not void/credit-note workarounds.** Sales Return and Purchase Return are first-class bill types alongside SB/PB, sharing the same `bill_head`/`bill_detail` tables and the same `bill-form.ts`/`bill-list.ts` frontend implementation.
2. **PAN comes from the Party master via `party_code`**, no new field on the bill itself.
3. **Four dedicated report screens with Excel export**, not routed through the generic User Defined Reports engine — these need an exact, fixed government template layout (merged header cells, precise column order) that a generic column-agnostic grid can't produce.
4. **One row per bill**, not per line item, in all four reports. `bill_vat_register()` only populates Item/Qty/Unit when a bill has exactly one detail line (via a lateral join counting lines).
5. **Kharid Khata merges in landed Import Shipments** alongside regular Purchase Bills, per the real IRD form's structure (separate "करयोग्य खरिद" vs "करयोग्य पैठारी" column groups).
6. **SR/PR menu entries live under the existing Sales/Purchase sidebar groups**, not a new group — explicit instruction, since a return is conceptually part of that same workflow.
7. **The exact IRD return-annex Excel format is deliberately deferred** — client doesn't have the template yet. Sales/Purchase Return Registers ship as on-screen grid + CSV only; everything else (transaction types, posting, query layer) is built now so wiring in the real Excel export later needs no data-layer rework.

### GL posting — generalized, not duplicated
`bill_save()` was rewritten around two booleans instead of a per-type branch:
```
v_is_sales_side := v_bill_type in ('SB','SR');
v_debit_control  := v_bill_type in ('SB','PR');
```
This makes SR mechanically reverse SB's entries and PR mechanically reverse PB's — no separate "return posting" code path to keep in sync. Item ledger direction (`item_trans` qty_in/qty_out) similarly flips on `v_bill_type in ('SB','PR')`, using the actual `bill_type` as `trans_type` rather than a hardcoded value.

### New/changed DB objects
- `tran_type` — added `'SR'`, `'PR'`.
- `bill_head_bill_type_check`, `item_trans_trans_type_check` — widened to include `'SR'`, `'PR'`.
- `fiscal_year` — added `last_sr_no`, `last_pr_no` (bigint, default 0) — separate numbering sequences from `last_bill_no`/`last_pur_no`, so `SR-<fy>-0001` and `PR-<fy>-0001` number independently.
- `bill_save(payload jsonb)` — rewritten per the two-boolean generalization above; numbering picks the right `last_*_no` column per `bill_type`.
- `bill_vat_register(p_tenant, p_caller, p_bill_type, p_from?, p_to?)` → `{bill_id, bill_date, bill_date_nep, bill_no, party_name, party_pan, item_desc, qty, unit, total_amount, exempt_amount, taxable_amount, vat_amount}` — the one query all four report screens read from, parameterized by `bill_type` (`'SB'|'PB'|'SR'|'PR'`).

### Frontend build notes
- `services/vat-report.ts`, `lib/excel-export.ts` — see Completed Infrastructure.
- `views/bill-form.ts` / `views/bill-list.ts` — extended with `SR_CFG`/`PR_CFG` (`BConfig`/`LConfig` gained `listRoute`, `isSalesSide`/`importable`, `docTitle`); `initSalesReturn`/`initPurchaseReturn`/`initSalesReturnList`/`initPurchaseReturnList` exported alongside the existing SB/PB inits.
- `views/reports/bikri-khata.ts` — Sales Register. Excel export reproduces the real template's title/rule/PAN-declaration rows, grouped headers, and exact 15-column order via merged cells.
- `views/reports/kharid-khata.ts` — Purchase Register. Fetches Purchase Bills and landed Import Shipments in parallel, maps both into one row shape, sorts by date; 16-column Excel export. **Updated 2026-09-12** — see Import Goods Module v2 section.
- `views/reports/return-register.ts` — shared `RConfig`-driven component for both Return Registers; amber warning banner explaining the Excel format is pending; CSV export only.
- `main.ts` — 8 new routes registered (SR/PR form+list, 4 report screens).
- `components/sidebar.ts` — `FORM_ROUTE` extended; menu rows added under the existing Sales (5)/Purchase (6) groups plus a new top-level "VAT / IRD Reports" group.

### Menu rows added
```
code 53   New Sales Return       → form_name vSalesReturnForm,    min_role 'user',  under Sales (5)
code 54   Sales Return List      → form_name vSalesReturnList,    min_role null,    under Sales (5)
code 63   New Purchase Return    → form_name vPurchaseReturnForm, min_role 'user',  under Purchase (6)
code 64   Purchase Return List   → form_name vPurchaseReturnList, min_role null,    under Purchase (6)
code 20   VAT / IRD Reports (group)                                                sort_order 36
code 201  Bikri Khata (Sales Register)      → form_name rptBikriKhata
code 202  Kharid Khata (Purchase Register)  → form_name rptKharidKhata
code 203  Sales Return Register             → form_name rptSalesReturnReg
code 204  Purchase Return Register          → form_name rptPurchaseReturnReg
```

### Bug found and fixed this session: menu group invisible
The first migration used code `'11'` for the new "VAT / IRD Reports" group — but `'11'` was already taken by an existing leaf item ("Account Type"). The `on conflict (code) do nothing` clause silently skipped inserting the group row, while children 111–114 WERE inserted, attaching them to the wrong (non-group) parent — so `sidebar.ts`'s tree builder never rendered them. Root-caused by querying the full `menus` table for genuinely unused codes, fixed by deleting the misattached rows and re-inserting under code `20`/`201`-`204`, verified via direct SQL query. **Lesson applied:** always check the full `menus` table for a free code before reusing one, not just eyeball a range.

### Bug found and fixed this session: dual-date handling
The on-screen grids and the exported sheets originally used `bill_date_nep ?? bill_date` — when a bill had no pre-computed Nepali date, this silently fell back to showing the **English** date in the Nepali-date slot (in the actual IRD-format Excel file, not just on screen). Fixed by falling back to `toBS(bill_date)` (a real BS conversion) everywhere this pattern appeared, and by adding a proper dual-date filter row (BS text input + AD date input, synced both ways — the same pattern Trial Balance/Day Book already used) to all three report screens, which previously had English-only date filters. The exported sheet's साल/कर अवधि declaration line was also switched from the AD date range to the BS date range, since that's what actually goes on an IRD filing; the "मिति" data column itself stays pure BS text with no AD suffix, to avoid corrupting the real government upload format.

### Verified
`npx tsc --noEmit` and `npm run build` clean against a full mirror of the project, several times across the session (once after catching a stale-mirror testing mistake mid-session — see Pattern Reminders). DB migrations applied directly to Supabase. **Not yet tested with a real posted bill of each type** (SB/PB/SR/PR) or a real import shipment — see Still to do.

### Still to do
- [ ] Get the actual IRD Sales/Purchase Return annex Excel template from the client, then wire in the real Excel export for `return-register.ts` (currently CSV-only by design — no data-layer rework needed, purely a UI change).
- [ ] Post a real SB, PB, SR, and PR in NDS, and confirm Bikri Khata / Kharid Khata / both Return Registers / dashboard KPIs all show correct figures end-to-end.
- [ ] `npm run build` + `wrangler pages deploy dist --project-name=siddhigl-web` + re-login — not yet deployed (see Deployment section).

---

## Dashboard, Menu UX & UDF Reports Polish (2026-09-07)

A batch of UI/UX fixes and additions, mostly user-reported.

### Role-based Dashboard
`dashboard_summary(p_tenant, p_caller)` → `{card_key, card_label, card_value, value_type, card_hint}` — the DB decides which KPI cards a role sees (viewer: today's posted count; user: adds pending-approval count; manager/admin: adds Sales/Purchase/Sales-Returns/Purchase-Returns month-to-date). `views/dashboard.ts` just renders whatever rows come back, in order — no client-side role branching, consistent with every other permission check in the app. Deliberately excludes Receivables Due, Payables Due, and Cash & Bank Balance for now (flagged as a future enhancement once aging/GL-balance logic is wanted for this screen, not yet requested).

### Bug found and fixed: Dashboard was unreachable after the first click
Dashboard was never actually a menu item — it only appeared automatically on login (the router's default empty-hash route), and nothing in the sidebar linked back to it once you navigated anywhere else (the "SiddhiGL" wordmark opens the About popup, not Home). Fixed by adding a permanent "Dashboard" link pinned above the menu tree, with its own home icon — kept out of the DB `menus` table on purpose, since it's the landing screen for every role rather than a permission-gated business function (one less row for support staff to maintain).

### Menu icons
One icon per **top-level group only** (`menus.icon`, a short text key like `sales`/`tax`, mapped to an inline SVG via `ICON_PATHS` in `sidebar.ts`) — deliberately not one per leaf item, which would mean dozens of rows to keep in sync every time a menu item is added. An unrecognized/blank icon key falls back to a neutral dot rather than breaking rendering.

### Menu group divider
A thin CSS border between top-level groups (`.sidebar-group-divided`, applied to every group after the first) — pure CSS, nothing for support staff to configure.

### Menu search + Expand All / Collapse All
A search box above the menu tree filters both group labels and individual items by substring match; a matching group force-expands while searching, and clearing the box restores whatever groups were open/closed beforehand (tracked in a `Map`, not lost). Two small icon buttons (Expand All / Collapse All) sit next to the search box for tenants with enough modules enabled that manual scanning gets tedious.

### UDF Reports: description instead of raw SQL/type
`udf_reports` gained a `description` column (plain-English text); `udf_report_list()` now returns `description` instead of `source_type`, and the report list screen shows that instead of exposing implementation detail (SQL vs FUNCTION) to end users. Existing reports backfilled with real descriptions; a generic fallback string covers anything not yet described. No admin UI yet for authoring these — still a direct DB edit (pre-existing backlog item).

### Bug found and fixed: brand color inconsistency
The "GL" in the SiddhiGL wordmark was hardcoded to a leftover blue (`#0284C7`) on both the Dashboard screen and the Login screen, while every other place it appears (sidebar, About popup) used the app's actual brand amber via the shared `.brand-accent` CSS class. Both screens switched to `.brand-accent` so the wordmark reads the same everywhere.

### Verified
`npx tsc --noEmit` and `npm run build` clean, several passes (one caught and fixed a stale local build-mirror during verification — see Pattern Reminders). All files committed directly to the linked device folder via the device bridge.

### Still to do
- [ ] Confirm whether "splitter" meant the CSS divider built here, or an actual draggable/resizable sidebar width — built the divider interpretation, flagged for confirmation.
- [ ] Consider adding Receivables Due / Payables Due / Cash & Bank Balance to the manager+ dashboard cards later.
- [ ] `npm run build` + `wrangler pages deploy dist --project-name=siddhigl-web` + re-login — not yet deployed (see Deployment section).

---

## User Defined Reports (new 2026-09-06)

A report builder where each report is a row in a catalog table (`udf_reports`), not a hand-coded view. Scoped after weighing the user's own design (report catalog + raw SQL text per report) against the security implications of storing executable SQL in a data row inside a multi-tenant system.

### Locked design decisions
1. **Every report goes through one RPC, `udf_report_run`, never straight to a view/table.** Consistent with every other data-access path in the app (all SECURITY DEFINER, `p_tenant`/`p_caller` explicit) — no new class of access pattern to reason about.
2. **Two source types.** `SQL` — ad hoc SELECT/CTE/join text, for anything a join can express (Chart of Accounts, party lists, etc). `FUNCTION` — the report_source is a function name; used when a report needs real logic (running totals, parameters, business rules) — same trust level as every other report function in the app (Trial Balance, Ledger, etc. are already built this way).
3. **Tenant isolation lives in a view library, not in ad hoc SQL text.** A set of `v_*` views (`v_chart_of_accounts`, `v_account_types`, `v_parties`, `v_item_master`, `v_cost_centre`, `v_bill_head`, `v_bill_detail`, `v_tran_head`, `v_tran_detail`) each wrap a real table with `where tenant_id = current_setting('app.tenant_id', true)` baked in, plus `security_barrier = true` to stop a report's own WHERE clause from being planner-pushed ahead of the tenant filter. `udf_report_run` sets `app.tenant_id` via `set_config` before running a SQL-type report. SQL-type reports may only join/CTE across these views — never raw tables — so tenant-safety is enforced once, in the view definitions, no matter what a report author writes on top.
4. **A locked-down sandbox role is the real security boundary for SQL-type reports, not the text validation.** `udf_report_run` validates report_source is a single read-only `SELECT`/`WITH` statement (no semicolon, no write keywords) as a sanity check, then executes it via `udf_report_exec_sandboxed()` — a second SECURITY DEFINER function *owned by* `udf_report_reader`, a NOLOGIN role with `SELECT` only on the `v_*` views and nothing else. (`SET ROLE` inside a SECURITY DEFINER function is disallowed by Postgres itself — ownership-based privilege switching is the correct pattern here.) Verified live: a raw-table read (`select * from users`) fails with `permission denied for table users` even though it passes the text check — proving the sandbox, not the regex, is what actually blocks it. A write attempt is caught earlier by the text check.
5. **A locked-down sandbox role is real least-privilege, not "trust the user."** `udf_report_reader` has no grants on any base table, no BYPASSRLS, no login capability.
6. **`permission` gates who can run a report, mirroring the menu system's `min_role`.** `udf_report_list`/`udf_report_run` call the existing `user_has_rank(p_tenant, p_caller, permission)`.
7. **Query timeout (8s)** on every `udf_report_run` call, so one bad report can't hang the connection.
8. **Named parameters, Delphi/FireDAC-style.** Report SQL can use `:param_name` placeholders (e.g. `where bill_date between :from_date and :to_date`). Postgres has no native support for this — `udf_report_run` plays the role Delphi's data-access layer plays: it scans the SQL text itself and substitutes each `:param_name` with a `CAST(<quoted literal> AS <type>)` expression, using `format('%L', ...)` (the same escaping `quote_literal()` uses) — never string concatenation. Substitution happens on the *original* template, before the write/single-statement checks run, so a parameter's text content (e.g. a party name containing the word "update") can never trip the keyword check; a final check afterward catches any stray `:placeholder` left over (an undeclared parameter, typically a typo) or a semicolon that snuck through. A missing optional parameter substitutes to a bare `NULL`, which is why `(:party_code is null or party_code = :party_code)` is the idiom for an optional filter. `CAST(... AS type)` was used instead of `::type` deliberately — a `::` cast would itself contain a colon-letter sequence and falsely trip the leftover-placeholder check.

### New tables
```
udf_reports (tenant_id, report_id) PK, report_id generated by default as identity
  report_title, report_source (SQL text or a function name, per source_type),
  source_type ('SQL'|'FUNCTION' default 'SQL'), permission ('viewer'|'user'|'manager'|'admin' default 'viewer'),
  description (text, new 2026-09-07 — plain-English text shown in the UI instead of source_type),
  active, created_by, created_at
  RLS enabled, no policies — deny-all except udf_report_list/udf_report_run
```

### New views (tenant-safe library, SQL-type reports may only touch these)
```
v_chart_of_accounts, v_account_types, v_parties, v_item_master, v_cost_centre,
v_bill_head, v_bill_detail, v_tran_head, v_tran_detail
  — each: select * from <table> where tenant_id = current_setting('app.tenant_id', true)
  — security_barrier = true on all of them
```

### New role
```
udf_report_reader — NOLOGIN, NOINHERIT, no BYPASSRLS
  grants: USAGE on schema public; SELECT on the v_* views above only
  owns: udf_report_exec_sandboxed(text) — the only thing that runs as this role
```

### New tables (parameters)
```
udf_report_param (tenant_id, report_id, param_name) PK, FK → udf_reports(tenant_id, report_id) on delete cascade
  label, data_type ('text'|'date'|'number'|'boolean' default 'text'), required, default_value, sort_order
  RLS enabled, no policies — same deny-all posture as udf_reports
```

### New/changed DB functions
- `udf_report_list(p_tenant, p_caller)` → `{report_id, report_title, description}` — permission-filtered via `user_has_rank`. **Signature changed 2026-09-07:** `source_type` swapped for `description` (dropped and recreated).
- `udf_report_params(p_tenant, p_caller, p_report_id)` → `{param_name, label, data_type, required, default_value}` — lets the frontend draw the right filter bar before running; same permission check as `udf_report_run`.
- `udf_report_run(p_tenant, p_caller, p_report_id, p_params jsonb default '{}')` → `setof jsonb` — looks up the report, checks permission, then either calls the named function (`FUNCTION` type, bare-identifier-validated) or does structure validation + parameter substitution + runs the SQL under the sandbox (`SQL` type). Returns `jsonb` rows (not a fixed column list) since a report's shape varies — the frontend renders whatever columns come back. **Note:** `create or replace function` with a new parameter list creates a second overload rather than replacing — hit this again here (had to explicitly `drop function udf_report_run(text,text,bigint)` after adding `p_params`); same discipline the project already knows from `save_company_config`/`import_landing_post`.
- `udf_report_exec_sandboxed(p_sql text)` → `setof jsonb` — owned by `udf_report_reader`; not callable by anyone except `udf_report_run`'s definer (`revoke all ... from public`).

### Frontend build notes
- `services/udf-report.ts` — `udfReportList()`, `udfReportParams(reportId)`, `udfReportRun(reportId, params?)`.
- `views/udf-report-list.ts` — Catalog list with client-side search, links to `#udf-report-view?id=X`. **Updated 2026-09-07:** shows `description` instead of `source_type`; search also matches description text.
- `views/udf-report-view.ts` — Column-agnostic grid: derives columns from the first returned row, client-side search across all columns, CSV export, print — same UX pattern as `ledger.ts`'s CSV/print, generalized. Fetches `udf_report_params` on open; a report with declared parameters renders a filter bar (date/number/text input, or a 3-state Any/Yes/No select for boolean) and waits for an explicit "Run" click, matching the Aging/Ledger pattern; a report with none auto-loads immediately, unchanged from before.
- `main.ts` — registered `udf-report-list` / `udf-report-view` routes.
- `components/sidebar.ts` — `FORM_ROUTE` extended for `vUdfReportList`.

### Menu rows added
```
code 10   User Defined Reports (group)          sort_order 35
code 101  Report List → form_name vUdfReportList, min_role null (per-report permission enforced inside udf_report_list)
```

### Verified
`npx tsc --noEmit` and `npm run build` both clean (60 modules transformed) against a full mirror of the project assembled this session — not yet run on the actual dev machine, see Still to do. DB side verified live against Supabase directly (not just build-checked):
- A real cross-view join (Chart of Accounts joined to Account Types) runs correctly, tenant-scoped, for both `SANDBOX` and `NDS`.
- A write attempt (`update chart_of_accounts set active=false`) is rejected by the text validation before it ever reaches the sandbox role.
- A raw-table read (`select * from users`, bypassing the view library) is rejected by Postgres itself (`permission denied for table users`) — confirms the sandbox role, not just the regex, is the real boundary.
- Permission gating confirmed: a `viewer` at NDS is rejected for a `manager`-permission report; a `manager` succeeds.
- Seeded one real report for each of `SANDBOX` and `NDS`: "Chart of Accounts" (`report_id` 1 and 5 respectively) — account_no/title/type/open_balance/active via the join above.
- Seeded a second, parameterized report on `SANDBOX` ("Chart of Accounts (filtered)", `report_id` 6) with two params (`acc_type` text, `active_only` boolean) to verify the parameter feature specifically: filtering by `acc_type='305'` correctly returned only the 6 Sales accounts; a classic injection payload (`305' or '1'='1`) passed as the parameter *value* was treated as inert literal text and correctly matched nothing (proving it wasn't executed as SQL); an invalid boolean value was rejected with a clear "Invalid boolean value" message rather than a confusing DB error. One real bug found and fixed live: the `CAST(...AS...)` substitution originally used `::type` syntax, which itself contains a colon-letter sequence and falsely tripped the "leftover placeholder" check — switched to `CAST(x AS type)` to avoid the ambiguity.
- Seeded two example reports directly on `NDS` (Suren's real tenant, for after deploy):
  - **"Chart of Accounts (filtered)"** (`report_id` 8) — same `acc_type`/`active_only` params as the SANDBOX example. Verified against real NDS data: filtering `acc_type='305'` correctly returns just NDS's one Sales account.
  - **"Bill Register"** (`report_id` 7) — `from_date`/`to_date`/`bill_type` params, joins `v_bill_head` to `v_parties`. Runs cleanly but returns zero rows — confirmed this is correct, not a bug: `select count(*) from bill_head where tenant_id in ('NDS','SANDBOX')` is 0 for both; no Sales/Purchase bills have been posted in either tenant yet (matches the existing "Sales/Purchase — still to verify" backlog item). Only tenant `101` (Wholesale Traders) has any `tran_head` activity (8 vouchers) — NDS and SANDBOX are both essentially still empty of real transactions.

### Key architectural property: adding a report needs NO frontend deploy
This is the actual payoff of the generic-grid design (see "Column-agnostic grid pattern" above). The list/grid screens don't reference any report by name — they render whatever columns/params a report declares at query time. So once the UDF Reports feature itself is deployed (one time), everything after that — a brand new report, or new filters on an existing one — is pure SQL: an `insert into udf_reports` (+ `udf_report_param` rows for filters). No `npm run build`, no `wrangler deploy`, not even a re-login: `udf_report_list()` re-queries on every visit to the report list page, unlike the `menus` table's "takes effect next login" trade-off. Confirmed this is understood and is the expected behavior going forward.

### Still to do
- [ ] Run `npm run build` on the actual dev machine and `wrangler pages deploy dist --project-name=siddhigl-web` — this is the ONE remaining deploy needed (see Deployment section — this now also carries every change through 2026-09-12).
- [ ] Browser smoke-test after deploy: log in to NDS, confirm "User Defined Reports" appears in the sidebar, both "Chart of Accounts (filtered)" and "Bill Register" render with their filter bars, search/CSV/print work, and a viewer-level user is correctly blocked from a manager-only report end-to-end through the UI (DB-level permission gating is already verified directly against the DB).
- [ ] Post a real Sales or Purchase bill in NDS at some point, then re-check "Bill Register" — it's mechanically correct now but has nothing to show yet.
- [ ] Add more reports as needed — Party Balances, a Tran Head/Detail-based custom ledger, etc. Each is just one `insert into udf_reports` (+ `udf_report_param` rows for any filters) referencing the existing `v_*` views (or a new view, added to the library and granted to `udf_report_reader`, for anything not yet covered) — see the architectural note above, no code change needed.
- [ ] No UI yet for authoring/editing reports (`udf_reports`/`udf_report_param` rows are managed directly in the DB for now) — worth a simple admin screen once there are enough reports to make hand-editing SQL rows annoying.
- [ ] `v_*` view library currently covers Chart of Accounts, Account Types, Parties, Item Master, Cost Centre, Bill Head/Detail, Tran Head/Detail — extend as new report needs come up (each addition is a reviewed, deliberate step, by design — see decision #3).

---

## Import Goods Module (original build, 2026-09-06)

LC → Freight Forwarding → Pragyapan Patra → landed-cost posting, built end-to-end per explicit go-ahead after a scoping conversation (three-way priority call between Dashboard v2 / Import Goods / User-Defined Reporting — Import Goods picked first that session; User Defined Reports followed later the same day). **Extended significantly 2026-09-12 — see the "Import Goods Module v2" section above, which supersedes several of the decisions/fields recorded here (clearing charges, freight, and Pragyapan Patra are no longer the fixed header fields described below).**

### Locked design decisions (original)
1. **1 LC = 1 shipment.** No LC-splits-into-multiple-shipments or multiple-LCs-per-shipment support — kept the model simple for a first pass. (Still true after v2.)
2. **VAT creditable, duty + clearing charges capitalized.** *(Superseded 2026-09-12: clearing charges are now a Freight line with a per-line Capitalize choice, not an automatic rule; duty itself is still always capitalized.)*
3. **One consolidated voucher at "landing".** No multi-stage posting across LC-open → shipped → customs-cleared — all of it lands in a single `tran_head`/`tran_detail` entry when the user clicks "Land & Post", once real numbers (settled FX rate, actual duty/VAT/freight) are known. Before that the shipment is a freely-editable `draft`. (Still true after v2.)
4. **Full FX gain/loss accounting.** One "FX Gain/Loss" account in Company Settings handles both directions — the sign of the entry (Dr loss / Cr gain) tells them apart, rather than maintaining separate gain and loss accounts. Computed as `settled_npr - booked_npr` where both are derived from the sum of line invoice amounts (not the LC header amount directly) so the voucher always balances even if the LC amount and the sum of line invoices differ slightly. (Still true after v2.)
5. **Allocation is pro-rata by line invoice value.** Freight + duty (+ clearing, pre-v2) are summed into one pool and allocated to each line by `line.invoice_amount_npr / total_invoice_npr`, with the last line taking the rounding remainder so the allocated total matches exactly (no cent drift). (Still true after v2, now driven by PP-line duty + capitalized freight-line amounts.)
6. **Freight forwarder is a plain text field, not a Party.** No running payable balance, aging, or multi-invoice history is needed for a name that appears once per shipment — promote it to a real Party later only if that need shows up. (Still true after v2.)
7. **FX Gain/Loss needs exactly one new Company Settings field** (`fx_gain_loss_account_no`). (Still true after v2.)

### Original schema (superseded fields noted — see v2 section for the current shape)
```
import_shipment (id) PK, unique(tenant_id, shipment_no)
  tenant_id, shipment_no, status ('draft'|'landed'|'voided'), fy,
  -- LC: lc_no, lc_date, issuing_bank, supplier_name, supplier_country,
  --     currency, lc_amount_fc, fx_rate_booked, incoterm, goods_description, lc_expiry_date
  -- Shipment: bl_no, awb_no, shipment_date, port_of_loading, port_of_discharge,
  --           vessel_flight, package_count
  -- Freight (pre-v2, now removed): forwarder_name (text, kept), freight_amount (removed),
  --          freight_invoice_no (removed), freight_invoice_date (removed), freight_bank_account_no (kept)
  -- Customs/PP (pre-v2, now removed): pp_no, pp_date, customs_office, assessable_value_npr,
  --             customs_duty_pct, customs_duty_amount, import_vat_amount, clearing_agent_charges
  -- Settlement: bank_account_no, fx_rate_settled, fx_gain_loss (+ve=loss/Dr, -ve=gain/Cr)
  narration, tran_head_id (FK → tran_head), created_by, created_at,
  landed_at, landed_by, voided_at, voided_by

import_shipment_line (id) PK
  head_id (FK → import_shipment, cascade delete), tenant_id, line_no,
  item_code (FK → item_master), description, qty, invoice_rate_fc,
  invoice_amount_fc, invoice_amount_npr (= invoice_amount_fc * header.fx_rate_booked),
  allocated_freight, allocated_duty (includes clearing_agent_charges share, pre-v2),
  landed_rate, landed_amount, batch_no, expiry_date
```

### Original/changed DB functions (see v2 section for current signatures)
- `save_company_config` — **signature changed** (DROP-old-overload discipline continued): added trailing `p_fx_gain_loss_account_no`.
- `import_shipment_save(...)` → `{id, shipment_no}` — **signature superseded 2026-09-12, see v2 section.**
- `import_shipment_list(p_tenant, p_caller, p_from?, p_to?, p_status?)`, `import_shipment_get(..., p_id)`, `import_shipment_lines_get(..., p_head_id)`, `import_shipment_delete(..., p_id)` (draft only) — unchanged by v2.
- `import_landing_post(...)` → `{tran_head_id, voucher_no}` — **rewritten 2026-09-12, see v2 section** for the current allocation/posting logic.

### Frontend build notes (original; see v2 section for what changed)
- `services/import-shipment.ts`, `views/import-shipment-form.ts`, `views/import-shipment-list.ts`, `views/company-config.ts` (Import Goods card), `main.ts` routes, `components/sidebar.ts` `FORM_ROUTE` — all as originally built 2026-09-06, extended 2026-09-12.

### Menu rows added (original, unchanged by v2)
```
code 9   Import Goods (group)                     sort_order 27
code 91  New Import Shipment  → form_name vImportForm, min_role 'user'
code 92  Import Shipment List → form_name vImportList,  min_role null
```

### Verified (original build)
`npx tsc --noEmit` and `npm run build` both clean against the full project (57 modules transformed, no TypeScript errors, PWA precache regenerated). DB migration applied directly to the live Supabase project (`import_goods_module`, then a follow-up `import_landing_post_settled_rate_param` fix once it became clear the settled FX rate has to be an `import_landing_post` parameter, not something pre-saved on the draft). Supabase security advisor shows only the same generic "mutable search_path" lint every other function in this project already carries — not a new class of issue, left alone.

### Still to do (original items; largely re-stated in the v2 section's Still to do, which is now the current list)
- [ ] No void/reversal flow for a landed shipment — same "void and re-enter" gap as Sales/Purchase bills.

---

## Inventory Control Module (2026-09-05)

Built end-to-end on top of the locked design decisions worked through in a prior conversation turn. Three independent pieces landed together: (1) credit due-days, (2) the Item Group / tracking-mode extension to Item Master, (3) the stock ledger + adjustments + reports.

### Locked design decisions (recap)
1. **Due days:** `parties.due_days` (nullable, per-party override) with company-wide fallback `company_config.default_sales_due_days` / `default_purchase_due_days`. Sales/Purchase bill forms auto-calculate the due date as `bill_date + due_days` when Credit mode + a party are selected, using the party's own `due_days` if set, else the company default for that bill type. Still manually editable afterward.
2. **Tracking mode is per-item, not global.** `item_master.tracking_mode` ∈ `{'NONE','QTY'}`. `'NONE'` = hash/bucket item (no quantity ledger). `'QTY'` = quantity tracked in a dedicated ledger with weighted-average valuation. Both kinds coexist in the same tenant.
3. **`item_trans` is a dedicated subsidiary ledger, not derived by joining bill tables.** Mirrors `tran_detail`'s role but for quantity: `qty_in`/`qty_out`/`rate`/`value` per movement, with `trans_type` (`SB`,`PB`,`ADJ_LOSS`,`ADJ_DAMAGE`,`OPEN`,`IMP`), `ref_type`/`ref_id` back to the source document, and `batch_no`/`expiry_date`.
4. **⚠ No perpetual COGS.** `bill_save()` (and `import_landing_post()`) write `item_trans` rows for QTY-tracked lines but do **NOT** post any Dr COGS / Cr Inventory journal entry. The business's Trading P&L is periodic. **This is a load-bearing boundary — do not add automatic COGS postings on sale of QTY items without an explicit ask.**
5. **Loss/damage via `stock_adjustment`.** Records qty/rate/value/reason (`LOST`/`DAMAGED`), posts its own `tran_head`/`tran_detail`, writes an `item_trans` row only when the item is QTY-tracked.
6. **Expiry tracking is report-only.** No auto-FEFO costing logic on sales.
7. **`item_group` is a flat list with one optional parent level.**

### New tables
```
item_group (tenant_id, code) PK
  name, parent_code (FK → item_group, same tenant), active

item_trans (id) PK
  tenant_id, item_code (FK → item_master), trans_date,
  trans_type ('SB'|'PB'|'ADJ_LOSS'|'ADJ_DAMAGE'|'OPEN'|'IMP'),
  ref_type, ref_id, qty_in, qty_out, rate, value,
  batch_no, expiry_date, remarks, created_by, created_at
  indexes: (tenant_id, item_code, trans_date), (tenant_id, expiry_date) where expiry_date is not null

stock_adjustment (id) PK, unique(tenant_id, adj_no)
  tenant_id, adj_no, adj_date, item_code (FK → item_master), qty, rate, value,
  reason ('LOST'|'DAMAGED'), expense_account_no, inventory_account_no (both FK → chart_of_accounts),
  remarks, status ('posted'|'voided'), tran_head_id (FK → tran_head), created_by, created_at
```
`item_master` gained: `tracking_mode` (default `'QTY'`, checked), `item_group_code` (FK → item_group).
`bill_detail` gained: `batch_no`, `expiry_date` (both nullable — only meaningful for PB lines on QTY items).
`parties` gained: `due_days` (nullable integer).
`company_config` gained: `default_sales_due_days`, `default_purchase_due_days` (both `not null default 0`).
`tran_type` gained: `'ADJ'` (Stock Adjustment), `'IMP'` (Import Goods) — same FK-registration gotcha as `'SB'`/`'PB'` before them.

### New/changed DB functions
- `item_group_list(p_tenant, p_caller, p_include_inactive?, p_term?)`, `item_group_save(..., p_code, p_name, p_parent_code?, p_active?, p_orig_code?)` (manager+), `item_group_set_active` (manager+)
- `item_save` — added `p_tracking_mode` (default `'QTY'`, validated) and `p_item_group_code` trailing params
- `lk_items` — returns `tracking_mode`
- `item_list` — returns `tracking_mode`, `item_group_code`, `item_group_name` (joined)
- `bill_save(payload jsonb)` — accepts `batch_no`/`expiry_date` per line; writes `item_trans` for QTY-tracked lines — no GL entry from this
- `adj_save(payload jsonb)` → `{id, adj_no}` — manager+
- `adj_list(p_tenant, p_caller, p_from?, p_to?)`
- `item_stock_balance(p_tenant, p_caller, p_term?)`, `item_expiry_report(p_tenant, p_caller, p_days_ahead? default 30)`
- `list_parties` (5-arg overload) — added `due_days`
- `save_party` (14-arg overload) — added trailing `p_due_days`
- `save_company_config` — extended for due-days, then VAT (earlier), then `fx_gain_loss_account_no`

### Frontend build notes
- `views/item-group.ts`, extended `views/item-master.ts`, `views/stock-adjustment.ts`, `views/reports/stock-balance.ts`, `views/reports/expiry-report.ts`
- `views/bill-form.ts` — due-date auto-calc + Batch/Expiry columns for QTY items
- `views/party-master.ts` — Credit Due Days field
- `views/company-config.ts` — Credit Terms card

### Menu rows added
```
code 7   Inventory (group)                        sort_order 26
code 71  Item Group          → form_name vItemGroup, min_role 'manager'
code 72  Stock Adjustment    → form_name vStockAdj,  min_role 'manager'
code 73  Stock Balance       → form_name rptStockBal, min_role null
code 74  Near-Expiry Report  → form_name rptExpiry,   min_role null
```

### Still to do for Inventory Control
- [ ] End-to-end UI test: create an Item Group, mark an item QTY-tracked, do a Cash sale + a Credit purchase with batch/expiry, confirm Stock Balance and Near-Expiry Report reflect it, then a Stock Adjustment and confirm it hits the GL and the stock ledger correctly.
- [ ] Set real per-party `due_days` or company defaults for NDS.
- [ ] Consider whether Stock Adjustment should be listed in a real filterable List view once volume grows.
- [ ] No stock-adjustment void/reversal flow yet.
- [ ] `services/party.ts` is confirmed orphaned — worth deleting in a future cleanup pass.

---

## Sales & Purchase Modules (2026-09-05)

Two transaction types, **SB** (Sales Bill) and **PB** (Purchase Bill), built as one shared frontend implementation (`bill-form.ts` / `bill-list.ts`) the same way PV/RV share `pv-rv.ts`. **Extended 2026-09-07 with SR/PR (Sales/Purchase Return) — see that section above; this section covers the original SB/PB build.**

### Locked design decisions
1. Item linking (extended by Inventory Control) — a bill line can pick an item (auto-fills description/rate/account) or skip items and post straight to a GL account (like a JV line).
2. **Bills post immediately on save** — no unapproved→approved→posted workflow. Still voidable.
3. **VAT on both sides.** Output VAT on Sales (credits `company_config.vat_payable_account_no`), input VAT on Purchase (debits `company_config.vat_receivable_account_no`).

Tagging is handled via the existing `cost_centre_code` dimension on each bill line.

### Tables
```
item_master (tenant_id, item_code) PK
bill_head (id) PK, unique(tenant_id, bill_type, bill_no)
bill_detail (id) PK
```
`company_config` gained `vat_payable_account_no`, `vat_receivable_account_no`.

### DB functions
- `item_list`, `item_save` (manager+), `item_set_active` (manager+), `lk_items`
- `bill_save(payload jsonb)` — validates payment mode/party/bank account, resolves VAT config, generates `bill_no` via `fiscal_year.last_bill_no`/`last_pur_no`, posts `tran_head`/`tran_detail`. **Rewritten 2026-09-07** around the `v_is_sales_side`/`v_debit_control` generalization to also handle SR/PR — see that section above.
- `bill_list`, `bill_get`, `bill_lines_get`, `bill_void` (manager+)
- Registered `'SB'`/`'PB'` in `tran_type` (`'SR'`/`'PR'` added 2026-09-07)

### Frontend build notes
- `bill-form.ts` mirrors `pv-rv.ts`'s shared-`BConfig` structure; line table is business-shaped, no locked accounting row in the UI.
- **Known gap:** no interactive BS calendar popup — Date BS auto-syncs from Date AD only. (VAT report screens gained a synced BS text input 2026-09-07 — same pattern could be brought to `bill-form.ts` later.)

### Menu rows
```
code 15  Item Master        → Masters group, form_name vItems,    min_role null
code 5   Sales (group)                        sort_order 22
code 51  New Sale Bill      → form_name vSaleForm, min_role 'user'
code 52  Sale Bill List     → form_name vSaleList,  min_role null
code 6   Purchase (group)                       sort_order 24
code 61  New Purchase Bill  → form_name vPurForm,  min_role 'user'
code 62  Purchase Bill List → form_name vPurList,   min_role null
```
(SR/PR menu rows under these same groups added 2026-09-07 — see that section.)

### Still to do for Sales/Purchase
- [ ] End-to-end UI test incl. a Credit sale/purchase, and now SR/PR too
- [ ] Set `vat_pct`/`vat_receivable_account_no` for NDS if applicable
- [ ] BS calendar popup for `bill-form.ts`
- [ ] Bill print layout, bill edit/correction flow

---

## CSV Import Wizard (2026-09-06)

Generalized import wizard used by every module — one reusable component, driven entirely by a per-module config object (no wizard code is entity-specific).

### Design
- `lib/import-wizard.ts` — `openImportWizard(config, onImported?)` opens a modal: (1) Download Template / Upload CSV, (2) validate every row and show a preview table (OK/Error per row), (3) commit valid rows one at a time via the config's `saveRecord`, continuing past per-row failures, (4) result summary. `onImported` fires once, after Done, only if at least one row succeeded.
- Preview-before-save is deliberate: `account_master`/`parties`/`item_master` have no delete RPC (only deactivate).
- `import-configs/shared.ts` — shared helpers: `fetchAccountTypes()`/`fetchAccounts()`, `isPostableAccount()`, `parseBool`/`parseNum`.
- **Controlled-reference rule:** the importer never creates the thing a column references — it only validates against what already exists.
- **Excel text-forcing:** `textColumns` config wraps a cell as `=\"value\"` on export (Excel reads it as literal text, not a number — critical for numeric-looking `acc_type`/`account_no` codes) and auto-unwraps it on re-upload.
- **Reference download:** a config can offer a second, read-only "Download <X>" button next to the template (Chart of Accounts uses this for a live, sorted Account Types list — `acc_type`, `acc_type_desc`, `acc_class`, `bal_type`, `active`, filtered to `tran_level = TRUE` postable codes only).

### Configs shipped (`import-configs/*.ts`)
| Config | Entity | Notes |
|---|---|---|
| `chart-of-accounts.ts` | Account Master | Validates `acc_type` exists + is posting-level. `account_no` optional — blank auto-generates via `next_account_no` (`rpad(acc_type,5,'0') + 2-digit seq`, the same rule "+ New Account" uses). Ships a "Download Account Types" reference button since `acc_type` codes aren't guessable labels. `acc_type`/`account_no` are Excel-text-forced. |
| `parties.ts` | Party Master | Validates `party_type` and `control_account_no` (postable). |
| `opening-balance.ts` | Account Master (update only) | Updates `open_balance`/`open_date` on accounts that already exist — does not create new ones. |
| `items.ts` | Item Master | Validates `sales_account_no`/`purchase_account_no` (postable) and `item_group_code`. |
| `bills.ts` | Sales Bill / Purchase Bill | Rows grouped by an `import_ref` CSV column into one bill per group. Calls the existing `billSave()` — same `bill_save` RPC a hand-entered bill uses. |

### Wired into the UI
- Account Master, Party Master, Item Master, Bill List (SB/PB) each got an Import button next to their "+ New" action.

### Verified
`npm run build` clean. Not yet tested end-to-end with a real filled-in CSV for 5 of 6 modules — **Chart of Accounts import was tested against real data and refined based on that test** (see decisions above); Parties, Opening Balance, Items, Sales Bill, Purchase Bill remain build-verified only.

### Still to do
- [ ] Test the remaining 5 configs against real data.
- [ ] Add a "reference download" button to Parties (valid `party_type`/`control_account_no`) and Items (valid `item_group_code`), matching what Chart of Accounts got.
- [ ] Consider surfacing *which* missing referenced codes came up, deduplicated, in the preview.

---

## Menu System — DB-driven

**Design decision:** menus are a **global catalog**, not per-tenant. The `menus` table has no `tenant_id` column and carries an RLS policy (`"menus readable"`, qual `true`). Per-tenant differences are handled by `tenant_modules` (tenant_id, module_code, active, valid_until).

**DB function:** `menu_list(p_tenant, p_caller)` — `SECURITY DEFINER`, excludes `hidden=true`, role-gates via `role_rank`, module-gates via `menus.module_id` + `tenant_modules`. **Updated 2026-09-07:** also returns `icon` (top-level group icon key — see Dashboard/Menu UX Polish section).

**Frontend:** `services/menu.ts` (`menuList()`) → `components/sidebar.ts` (`initSidebar()`, async, fetches once, builds groups from `node_type`/`parent_code`, hides empty groups) → `main.ts` (`await`ed, once per login). **2026-09-07:** sidebar also gained a pinned Dashboard/Home link, per-group icons, a group divider, and a search box with Expand All/Collapse All — see that section.

**Trade-off, by design:** menu fetched once per login — DB changes need a re-login to show up.

**To add/rename/reorder/hide a menu item:** edit the `menus` table directly — no code change needed. **When adding a new top-level group code, first query the full `menus` table for genuinely unused codes** — a silent `on conflict do nothing` bit this project once already (see VAT/IRD Reports section's menu bug).

---

## PV / Payment Voucher & RV / Receipt Voucher — build notes

Shared implementation, `views/pv-rv.ts`, `initPV`/`initRV`, `VConfig`-driven. Saves through `save_voucher` with `tran_type: 'PV'|'RV'`.

### Bugs found and fixed
1. **"+ Add Line" did nothing.** `IN_STYLE` const was declared after the first `renderLines()` call — TDZ error silently aborted `buildView()`. Fixed by moving the declaration above the call. (Re-applied the same discipline when adding `showBatch` to `bill-form.ts`.)
2. Extracted shared helpers into `lib/ui-helpers.ts`.
3. `main.ts` router: `mod.init(contentEl)` now `await`ed.
4. Delete-row restriction removed — a voucher with zero middle lines is valid.
5. **Phantom middle line on open.** `midLines` was `[makeLine()]` instead of `[]`.

### Deploy workflow
```bash
npm run build
wrangler pages deploy dist --project-name=siddhigl-web
```
Then test in incognito (or force-update the service worker).

---

## Critical DB Fixes Made 2026-09-03/04

1. User management wasn't tenant-scoped (`users_list` etc. matched on `username` alone) — fixed.
2. `user_has_rank` 2-arg overload was accidentally dropped, breaking ~15 functions — restored.
3. `get_audit_log` had a silent cross-tenant bypass for `is_super_admin` — locked down, opt-in `p_all_tenants` added.
4. `get_audit_log` ambiguous column bug from fix #3 — fixed.

**Not yet fixed:** `trading_setup_status()`/`setup_trading_accounts()` aren't tenant-scoped. Not wired into any UI yet.

---

## Deployment

| Item | Status | Detail |
|---|---|---|
| GitHub repo | Done | `github.com/surensiddhi/SiddhiGL` (private) |
| Cloudflare Pages | Done | `siddhigl-web.pages.dev` |
| CORS fix | Done | Worker `pickOrigin` allows `*.siddhigl-web.pages.dev` and `gl.siddhi.cc` |
| ALLOW_ORIGIN secret | Done | `https://siddhigl-web.pages.dev` |
| Custom domain `gl.siddhi.cc` | Pending | |
| `.env.production` | Done | `VITE_WORKER_URL=https://siddhigl-proxy.surensiddhi-nep.workers.dev` |

### Deploy workflow (every release)
```bash
npm run build
wrangler pages deploy dist --project-name=siddhigl-web
```
**Has NOT been run since Sales/Purchase, Inventory Control, CSV Import Wizard, Import Goods Module, or User Defined Reports were added, NOR since any of the 2026-09-07 work (Sales/Purchase Returns, VAT/IRD Reports with dual BS/AD dates, role-based Dashboard, menu icons/divider/search/expand-collapse, UDF Reports description, brand-color consistency fix), NOR since the 2026-09-12 Import Goods Module v2 work (LC Type/Status, multi-line Freight/Customs, digit-typing bug fix, live landed-cost preview, User Guide).** Every change since 2026-09-06 was made directly on the linked device folder (`D:\Projects\SiddhiGL\`) via the device bridge and build-verified in an isolated mirror each time (multiple clean `tsc --noEmit` + `vite build` passes) — but none of it is live yet. **The single remaining step for everything in this report is: `npm run build` → `wrangler pages deploy dist --project-name=siddhigl-web` → re-login (menus/icons need a fresh login; a hard-refresh or incognito window clears the PWA's cached bundle).**

---

## Backlog

### Cleanup
- [x] ~~Delete stray duplicate file `views/reports/aging-report.ts`~~ — confirmed gone
- [ ] `services/party.ts` is orphaned — delete once confirmed nothing else references it
- [ ] Confirm `#voucher-form?head_id=X` query param parsing in the router
- [ ] Decide `min_role` for PV/RV menu rows (`code 25`, `26`) — currently `null`

### Security
- [ ] Enable RLS + policies on `tenants`, `tenant_modules`, `bs_calendar`, `profit_methods`, `category_profit`, `backlog`
- [ ] Deliberate RLS policy pass on `item_group`, `item_trans`, `stock_adjustment`, `udf_reports` (currently RLS-enabled, no policies — safe default, but should get real policies alongside the others)

### Known gaps / not yet tenant-safe
- [ ] Tenant-scope `trading_setup_status()` and `setup_trading_accounts()` before any UI calls them

### PV/RV — still to verify/finish
- [ ] End-to-end test: save a PV and an RV for real
- [ ] Print stylesheet
- [ ] Edit mode for PV/RV

### Sales/Purchase/Inventory/Import Goods — combined next steps
- [ ] Full end-to-end UI test of all modules together, including a real Import Shipment landing (now with multiple PP lines and a mix of capitalized/direct freight lines), and now SR/PR too
- [ ] Configure `vat_pct`, `vat_receivable_account_no`, due-days defaults, and `fx_gain_loss_account_no` for NDS
- [ ] BS calendar popup for `bill-form.ts`
- [ ] Bill print layout, bill/adjustment/shipment edit-correction flow (void-and-reenter only, for all three)

### User Defined Reports — next steps
- [ ] Deploy + browser smoke-test (see UDF Reports section above)
- [ ] Add more reports as real reporting needs come up
- [ ] Consider a simple admin screen for managing `udf_reports` rows once there are enough to make hand-editing SQL annoying

### VAT / IRD Reports & Returns — next steps
- [ ] Get the real IRD return-annex Excel template from the client; wire it into `return-register.ts`
- [ ] Post a real SB/PB/SR/PR in NDS and verify Bikri Khata, Kharid Khata, both Return Registers, and the dashboard KPIs against real figures

### Dashboard / Menu UX — next steps
- [ ] Confirm whether "splitter" meant the divider built, or an actual resizable sidebar
- [ ] Consider Receivables Due / Payables Due / Cash & Bank Balance dashboard cards
- [ ] Simple admin UI for `udf_reports.description` (and the rest of that table) — currently a direct DB edit

### Import Goods Module v2 — next steps (2026-09-12)
- [ ] End-to-end test in SANDBOX: 2+ PP lines, mix of capitalized/direct freight lines, through Land & Post
- [ ] Confirm the Rate (FC)/Qty digit-typing fix on the real dev machine
- [ ] Confirm Kharid Khata with multiple PP lines per shipment (comma-joined `pp_no`)
- [ ] Distribute the new Import LC Module User Guide to staff (delivered this session, in `doc/`)
- [ ] Consider a real "Charge Type" master table for Freight line descriptions later, if the free-text + datalist suggestions prove insufficient (offered, not requested)

### Medium priority — features not yet built
- [ ] Wire "Switch to Trading mode" action into Company Settings
- [ ] CSV export polish (thousands separators) — Nep dates now handled for VAT reports, worth extending the dual-date convention to other CSV exports
- [ ] Print/PDF styling across the app
- [ ] Admin UI for the `menus` table itself

---

## Roadmap (near-term)

1. **Build + deploy + test everything together** — Sales/Purchase, Inventory Control, CSV Import Wizard, Import Goods Module (v1 + v2), User Defined Reports, Sales/Purchase Returns + VAT/IRD Reports + Dashboard/Menu UX polish have all landed since the last real deploy. First thing next session — this single deploy is what's blocking everything else being visible/testable.
2. **Browser smoke-test User Defined Reports** post-deploy — log into NDS, run "Chart of Accounts (filtered)" and "Bill Register", confirm filter bars/search/CSV/print all work (DB side already verified live for both).
3. **End-to-end test the Import Goods Module v2** against SANDBOX — draft → edit → land & post with multiple PP lines and a mix of capitalized/direct freight lines, both an FX-gain and FX-loss case, and confirm the Rate(FC)/Qty typing fix.
4. **Test the CSV Import Wizard end-to-end** with real filled CSVs for the 5 remaining configs.
5. **PV/RV end-to-end verification** (still outstanding).
6. **Post a real Sales/Purchase bill (and now SR/PR) in NDS** so "Bill Register", the VAT/IRD reports, and the dashboard KPIs all have something real to show.
7. **Get the real IRD return-annex template** and finish the Excel export for the Return Registers.
8. **Distribute the Import LC Module User Guide** to the staff who will use the module.
9. **SaaS System Console** — cross-tenant admin panel, uses `get_audit_log(..., p_all_tenants: true)`.
10. **Trading-mode UI** — expose `trading_setup_status`/`setup_trading_accounts` once tenant-scoped.
11. **Report polish pass** — CSV formatting parity, print stylesheets.
12. **Custom domain go-live** — finish `gl.siddhi.cc`.
13. **RLS lockdown** — policies for the flagged tables.

---

## Verified DB Function Signatures (key ones)

```
lk_voucher_list(p_tenant, p_caller, p_status?)
  → {id, voucher_no, voucher_date, tran_type, description, status}

approve_voucher(p_head_id, p_tenant, p_caller)
unapprove_voucher(p_head_id, p_tenant, p_caller)
post_voucher(p_head_id, p_tenant, p_posted_by)
save_voucher(payload jsonb) → {id, voucher_no}

list_parties(p_tenant, p_caller, p_party_type?, p_status?, p_term?)
  → ..., control_account_no, control_account_name, active, due_days
save_party(p_tenant, p_caller, p_party_type, p_party_code, p_party_name,
           p_control_account_no, p_address?, p_mobile?, p_email?,
           p_tax_number?, p_tax_type?, p_active?, p_due_days?, p_orig_code?)

cc_list(p_include_inactive, p_tenant, p_caller)
cc_save(p_tenant, p_caller, p_code, p_name, p_active)
cc_set_active(p_tenant, p_caller, p_code, p_active)

item_group_list(p_tenant, p_caller, p_include_inactive?, p_term?)
  → {code, name, parent_code, parent_name, active}
item_group_save(p_tenant, p_caller, p_code, p_name, p_parent_code?, p_active?, p_orig_code?)
item_group_set_active(p_tenant, p_caller, p_code, p_active)

item_list(p_tenant, p_caller, p_include_inactive?, p_term?)
  → {item_code, item_name, unit, sales_account_no, purchase_account_no,
     default_rate, taxable, active, tracking_mode, item_group_code, item_group_name}
item_save(p_tenant, p_caller, p_item_code, p_item_name, p_unit,
          p_sales_account_no, p_purchase_account_no, p_default_rate,
          p_taxable, p_active, p_tracking_mode? default 'QTY',
          p_item_group_code?, p_orig_code?)
item_set_active(p_tenant, p_caller, p_item_code, p_active)
lk_items(p_tenant, p_caller, p_term?)
  → {value, label, default_rate, taxable, sales_account_no, purchase_account_no, tracking_mode}

bill_save(payload jsonb) → {id, bill_no}
  payload keys: tenant, caller, bill_type ('SB'|'PB'|'SR'|'PR'), bill_date, bill_date_nep,
                party_type?, party_code?, payment_mode, bank_account_no?,
                due_date?, narration?, footer_note?,
                lines: [{item_code?, description, qty, rate, amount, taxable,
                         account_no, cost_centre_code?, batch_no?, expiry_date?}]
bill_list(p_tenant, p_caller, p_bill_type, p_from?, p_to?, p_status?)
bill_get(p_tenant, p_caller, p_id)
bill_lines_get(p_tenant, p_caller, p_head_id)
bill_void(p_head_id, p_tenant, p_caller) -- manager+

bill_vat_register(p_tenant, p_caller, p_bill_type, p_from?, p_to?)                 -- 2026-09-07
  → {bill_id, bill_date, bill_date_nep, bill_no, party_name, party_pan, item_desc,
     qty, unit, total_amount, exempt_amount, taxable_amount, vat_amount}
  -- p_bill_type: 'SB'|'PB'|'SR'|'PR'. One row per bill; item/qty/unit only populated
  -- when the bill has exactly one detail line.

adj_save(payload jsonb) → {id, adj_no}                                            -- manager+
  payload keys: tenant, caller, item_code, qty, rate, reason ('LOST'|'DAMAGED'),
                expense_account_no, inventory_account_no, remarks?, adj_date?
adj_list(p_tenant, p_caller, p_from?, p_to?)
  → {id, adj_no, adj_date, item_code, item_name, qty, rate, value, reason, status}
item_stock_balance(p_tenant, p_caller, p_term?)
  → {item_code, item_name, unit, qty_in, qty_out, balance_qty, avg_rate, balance_value}
item_expiry_report(p_tenant, p_caller, p_days_ahead? default 30)
  → {item_code, item_name, batch_no, expiry_date, qty_in, qty_out, balance_qty}

import_shipment_save(p_tenant, p_caller, p_id?,                                   -- CURRENT signature, 2026-09-12
  p_lc_no?, p_lc_date?, p_issuing_bank?, p_supplier_name?, p_supplier_country?,
  p_currency, p_lc_amount_fc?, p_fx_rate_booked, p_incoterm?, p_goods_description?,
  p_lc_expiry_date?, p_lc_type?, p_lc_status? default 'ISSUED', p_usance_days?,
  p_usance_maturity_date?, p_confirming_bank?,
  p_bl_no?, p_awb_no?, p_shipment_date?, p_port_of_loading?, p_port_of_discharge?,
  p_vessel_flight?, p_package_count?, p_forwarder_name?,
  p_freight_bank_account_no?, p_customs_bank_account_no?,
  p_bank_account_no?, p_narration?,
  p_lines jsonb, p_pp_lines jsonb, p_freight_lines jsonb)
  → {id, shipment_no}                                                             -- draft only
import_shipment_list(p_tenant, p_caller, p_from?, p_to?, p_status?) → setof import_shipment
import_shipment_get(p_tenant, p_caller, p_id) → setof import_shipment
import_shipment_lines_get(p_tenant, p_caller, p_head_id) → setof import_shipment_line
import_shipment_pp_lines_get(p_tenant, p_caller, p_head_id) → setof import_shipment_pp_line       -- new 2026-09-12
import_shipment_freight_lines_get(p_tenant, p_caller, p_head_id) → setof import_shipment_freight_line -- new 2026-09-12
import_shipment_delete(p_tenant, p_caller, p_id)  -- draft only
import_landing_post(p_tenant, p_caller, p_id, p_fx_rate_settled)
  → {tran_head_id, voucher_no}                                                    -- rewritten 2026-09-12, see v2 section
import_shipment_vat_register(p_tenant, p_caller, p_from?, p_to?)                  -- new 2026-09-12
  → {shipment_id, shipment_no, pp_no, pp_date, supplier_name, goods_description,
     assessable_value_npr, customs_duty_amount, import_vat_amount, freight_total, total}
  -- one row per LANDED shipment, duty/VAT aggregated from import_shipment_pp_line,
  -- freight aggregated from import_shipment_freight_line; used by Kharid Khata

udf_report_list(p_tenant, p_caller) → {report_id, report_title, description}       -- description replaces source_type 2026-09-07
udf_report_params(p_tenant, p_caller, p_report_id)
  → {param_name, label, data_type, required, default_value}
udf_report_run(p_tenant, p_caller, p_report_id, p_params jsonb default '{}') → setof jsonb
udf_report_exec_sandboxed(p_sql text) → setof jsonb  -- internal only, owned by udf_report_reader

dashboard_summary(p_tenant, p_caller)                                              -- NEW 2026-09-07
  → {card_key, card_label, card_value, value_type ('count'|'currency'), card_hint}
  -- role-gated server-side: viewer gets posted_today only; user adds pending_vouchers;
  -- manager/admin add sales_mtd/purchase_mtd/sales_returns_mtd/purchase_returns_mtd

get_day_book(p_tenant, p_caller, p_from, p_to, p_status, p_tran_type)
get_balance_sheet(p_tenant, p_caller, p_as_of, p_fy_start?, p_status)
get_profit_loss(p_tenant, p_caller, p_from, p_to, p_status, p_branch?, p_business_type?)
get_aging(p_tenant, p_caller, p_as_of, p_mode, p_status)

users_list(p_tenant, p_caller)
user_create(p_tenant, p_caller, p_username, p_full_name, p_email, p_role, p_temp_password)
user_update(p_tenant, p_caller, p_username, p_full_name, p_email, p_role)
user_set_active(p_tenant, p_caller, p_username, p_active)
user_reset_password(p_tenant, p_caller, p_username, p_temp_password)
user_has_rank(p_tenant, p_username, p_min_role)   -- 3-arg, tenant-explicit
user_has_rank(p_username, p_min_role)             -- 2-arg, uses current_setting('app.tenant_id')
role_rank(p_role text) → integer                  -- admin=4, manager=3, user=2, viewer=1, else 0

get_audit_log(p_tenant, p_caller, p_from?, p_to?, p_user?, p_table?, p_action?, p_limit?,
              p_all_tenants? default false, p_filter_tenant? default null)

get_company_config(p_tenant, p_caller) → company_config row
  (now includes vat_pct, vat_payable_account_no, vat_receivable_account_no,
   default_sales_due_days, default_purchase_due_days, fx_gain_loss_account_no)
save_company_config(p_tenant, p_caller, p_company_name, p_address, p_pan_no, p_phone, p_email,
                     p_fiscal_year_start, p_business_type, p_age_b1..p_age_b4?, p_lock_date?,
                     p_vat_pct?, p_vat_payable_account_no?, p_vat_receivable_account_no?,
                     p_default_sales_due_days?, p_default_purchase_due_days?,
                     p_fx_gain_loss_account_no?)
  -- extended three times now (VAT, due-days, FX Gain/Loss); each time the OLD overload was explicitly DROPPED
trading_setup_status()       -- ⚠ no tenant param — see backlog
setup_trading_accounts()     -- ⚠ no tenant param — see backlog

menu_list(p_tenant, p_caller)
  → {code, parent_code, menu_item, node_type, form_name, sort_order, min_role, icon}
```

---

## Menu table schema (for reference)

```
menus (global, no tenant_id, RLS policy "menus readable" qual=true)
  code, parent_code, menu_item, node_type ('B'|'F'), module_id, form_name,
  sort_order, image_index, hint_msg, hidden, min_role,
  icon (text, new 2026-09-07 — top-level group icon key, e.g. 'sales'/'tax'; see sidebar.ts's ICON_PATHS)

tenant_modules (per-tenant module entitlement)
  tenant_id, module_code, active, valid_until
```

## Sales/Purchase/Inventory/Import Goods schema (for reference)

```
item_master (tenant_id, item_code) PK
  item_name, unit, sales_account_no, purchase_account_no, default_rate, taxable, active,
  tracking_mode ('NONE'|'QTY' default 'QTY'), item_group_code (FK → item_group)

item_group (tenant_id, code) PK
  name, parent_code (FK → item_group), active

item_trans (id) PK
  tenant_id, item_code (FK → item_master), trans_date,
  trans_type ('SB'|'PB'|'ADJ_LOSS'|'ADJ_DAMAGE'|'OPEN'|'IMP'), ref_type, ref_id,
  qty_in, qty_out, rate, value, batch_no, expiry_date, remarks, created_by, created_at

stock_adjustment (id) PK, unique(tenant_id, adj_no)
  tenant_id, adj_no, adj_date, item_code (FK → item_master), qty, rate, value,
  reason ('LOST'|'DAMAGED'), expense_account_no, inventory_account_no,
  remarks, status, tran_head_id (FK → tran_head), created_by, created_at

bill_head (id) PK, unique(tenant_id, bill_type, bill_no)
  tenant_id, bill_type ('SB'|'PB'|'SR'|'PR'), bill_no, bill_date, bill_date_nep, fy, party_type, party_code,
  payment_mode, bank_account_no, due_date, taxable_amount, vat_amount, total_amount,
  narration, footer_note, status, tran_head_id, created_by, created_at, voided_at, voided_by

bill_detail (id) PK
  head_id, line_no, item_code, description, qty, rate, amount, taxable,
  account_no, cost_centre_code, tenant_id, batch_no, expiry_date

import_shipment (id) PK, unique(tenant_id, shipment_no)                           -- CURRENT shape, 2026-09-12
  tenant_id, shipment_no, status ('draft'|'landed'|'voided'), fy,
  lc_no, lc_date, issuing_bank, supplier_name, supplier_country, currency,
  lc_amount_fc, fx_rate_booked, incoterm, goods_description, lc_expiry_date,
  lc_type, lc_status (default 'ISSUED'), usance_days, usance_maturity_date, confirming_bank,
  bl_no, awb_no, shipment_date, port_of_loading, port_of_discharge, vessel_flight, package_count,
  forwarder_name, freight_bank_account_no, customs_bank_account_no,
  bank_account_no, fx_rate_settled, fx_gain_loss,
  narration, tran_head_id (FK → tran_head), created_by, created_at,
  landed_at, landed_by, voided_at, voided_by

import_shipment_line (id) PK
  head_id (FK → import_shipment), tenant_id, line_no, item_code (FK → item_master),
  description, qty, invoice_rate_fc, invoice_amount_fc, invoice_amount_npr,
  allocated_freight, allocated_duty, landed_rate, landed_amount, batch_no, expiry_date

import_shipment_pp_line (id) PK                                                   -- new 2026-09-12
  head_id (FK → import_shipment, cascade), tenant_id, line_no,
  pp_no, pp_date, customs_office, assessable_value_npr, customs_duty_pct,
  customs_duty_amount, import_vat_amount

import_shipment_freight_line (id) PK                                              -- new 2026-09-12
  head_id (FK → import_shipment, cascade), tenant_id, line_no,
  description, account_no (FK → chart_of_accounts, nullable), amount,
  invoice_no, invoice_date, capitalize (boolean, default true)

udf_reports (tenant_id, report_id) PK
  report_title, report_source, source_type ('SQL'|'FUNCTION'),
  permission ('viewer'|'user'|'manager'|'admin'), description (new 2026-09-07),
  active, created_by, created_at

parties additions: due_days (nullable integer)
company_config additions: vat_payable_account_no, vat_receivable_account_no,
  default_sales_due_days, default_purchase_due_days (both not null default 0),
  fx_gain_loss_account_no
tran_type additions: 'SB' (Sales Bill), 'PB' (Purchase Bill), 'ADJ' (Stock Adjustment),
  'IMP' (Import Goods), 'SR' (Sales Return, 2026-09-07), 'PR' (Purchase Return, 2026-09-07)
fiscal_year additions: last_imp_no, last_sr_no, last_pr_no (all bigint not null default 0)
```

---

## Pattern Reminders for Next Session
- Always query DB for actual function signatures before coding (`pg_get_functiondef`/`pg_get_function_arguments`)
- Before dropping/replacing a DB function, check ALL callers
- In hand-built views with a `render...()` function called eagerly on load: any `const`/`let` that render function reads must be declared *before* that first call **in execution order** — JS TDZ throws otherwise, silently if the caller isn't `await`ed. Bit PV/RV once (`IN_STYLE`); repeated care taken with `bill-form.ts`'s `showBatch` and `import-shipment-form.ts`'s header/line state variables.
- **A per-cell input's own `input`/`change` handler must never call a row-rebuilding `renderLines()`-style `innerHTML` refresh** — only a non-destructive in-place update (`updateTotals()`-style, via `textContent`). Rebuilding the table inside the very input's own handler destroys and recreates that input mid-keystroke, dropping focus (symptom: "only the first character sticks"). This was a latent bug in the original Import Shipment Lines table (pre-dating 2026-09-12), only caught once real typing was tested — see Import Goods Module v2 section. Check any other repeatable-line-table screen for the same pattern if a similar report comes in.
- Default collections to empty (`[]`) unless there's a specific reason for a pre-populated placeholder
- Shared small helpers live in `lib/ui-helpers.ts` — import from there, don't redeclare locally
- Deploy flow: `npm run build` → `wrangler pages deploy dist --project-name=siddhigl-web` → test in incognito
- `ctx()` returns `{ p_tenant, p_caller }` — spread into every RPC call
- Role levels: viewer=1, user=2, manager=3, admin=4 — centralized in DB as `role_rank()`, mirrored client-side in `session.ts`'s `ROLE_NUM`
- Worker CORS allows: localhost:5173/4173, `*.siddhigl-web.pages.dev`, `gl.siddhi.cc`
- **`CREATE OR REPLACE FUNCTION` does NOT safely add/change params or return columns in place** — any signature change creates a second overload (params) or is outright rejected (return columns, needs explicit `DROP FUNCTION` first). Applied this discipline again for `save_company_config` (FX Gain/Loss field), `import_landing_post` (had to add `p_fx_rate_settled` as a parameter after first getting the design wrong), 2026-09-07 for `udf_report_list` (description replacing source_type) and `menu_list` (adding icon), and again 2026-09-12 for `import_shipment_save` (dropped and rebuilt for LC Type/Status/Usance/Confirming Bank + the two new line arrays) — always verify afterward with `select oid::regprocedure from pg_proc where proname='x'` and drop stale overloads.
- Registering a new `tran_type` value is required before `tran_head` will accept it (`'SB'`/`'PB'`, `'ADJ'`, `'IMP'`, `'SR'`/`'PR'`) — the FK rejects unregistered codes with a clear error.
- Menu changes are DB edits now, not code edits — remember the "takes effect next login" trade-off. **Also check the full `menus` table for a genuinely unused code before reusing one** — `on conflict (code) do nothing` fails silently and orphans child rows under the wrong parent (see VAT/IRD Reports section).
- New DB objects that need PostgREST to see them need `notify pgrst, 'reload schema';` after — easy to forget.
- **Device-sync discipline:** re-staging a file from the device AFTER editing the local staged copy but BEFORE committing overwrites your local edits with the device's (older) content. Rule: finish ALL edits to a file, verify locally, THEN commit — never re-stage a file you've already started editing locally. **Corollary found 2026-09-07:** the reverse also bites — a local build-verification mirror can itself go stale if only some of a batch's files get re-staged into it; always confirm the mirror actually contains every file in the current batch (grep for a distinctive new symbol) before trusting a "clean build" result against it.
- **`device_commit_files` can report success (`{"written":[...],"rejected":[]}`) while silently NOT writing the file** — hit this twice on 2026-09-12 (once caught by the user's own `tsc` error, once caught proactively). **New standing rule: after every `device_commit_files` call, re-verify with `device_stage_files` (or `device_list_dir` + byte-size check) and confirm the content actually changed — never trust the tool's reported success alone.** Retry with `force: true` if the re-check shows stale content.
- **Allocation math with rounding:** when splitting a pooled amount (freight+duty, or freight+duty+clearing pre-2026-09-12) pro-rata across N lines, give every line but the last its rounded share, then give the last line the exact remainder — guarantees the allocated total matches the pool exactly with no cent drift, and the resulting GL voucher balances to the cent. Used in `import_landing_post`; worth reusing anywhere else a pooled cost gets allocated.
- **`SET ROLE` is disallowed inside a `SECURITY DEFINER` function body** (Postgres blocks it outright, error 42501). To sandbox dynamic SQL to a restricted role's privileges, create a second `SECURITY DEFINER` function *owned by* that restricted role instead — ownership-based privilege switching works where `SET ROLE` doesn't. Used for `udf_report_exec_sandboxed`, owned by `udf_report_reader`.
- **`ALTER FUNCTION ... OWNER TO <role>` requires the current role to be able to `SET ROLE` to the target** (i.e. be a member of it) **and requires the target role to have `CREATE` on the containing schema** at the moment of transfer. Grant membership/`CREATE` briefly, transfer ownership, then revoke `CREATE` again if the role shouldn't keep it — used when setting up `udf_report_reader`.
- **The browser's default `[hidden]{display:none}` UA rule loses to any author CSS that sets `display` on the same element** (e.g. `.sidebar-link{display:block}`) — author styles beat the UA stylesheet regardless of selector specificity. Toggle visibility with `el.style.display = 'none'/''` in a codebase like this one, not the `hidden` attribute, unless a matching `[hidden]` override is added to that element's own stylesheet. Hit this while building the sidebar's menu-search filter (2026-09-07), and applied consistently again for `import-shipment-form.ts`'s conditional LC field groups (2026-09-12).
- **One CSS/JS source of truth for a value shown in multiple places** (e.g. the brand amber color) — the `.brand-accent` class already existed and was used correctly almost everywhere; two screens (Dashboard, Login) had a hardcoded hex duplicate that drifted. When something visual should be identical everywhere, grep for its hardcoded value across the codebase before considering a fix "done," not just the one place reported.
- **Repeatable-line-table UX pattern**: default to one row, "+ Add Line" to grow, uid-keyed array + `renderLines()`/`wireRow()` — now used identically for Items, PP lines, and Freight lines on the Import Shipment screen. Reuse this exact shape for any future multi-line section rather than inventing a new one.
</content>
