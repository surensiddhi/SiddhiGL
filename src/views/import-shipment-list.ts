/** import-shipment-list.ts — Import Goods Module: shipment list. */

import { toBS, fmt, escHtml, q } from '../lib/ui-helpers';
import {
  importShipmentList, importShipmentDelete, importLandingPreview, importLandingPost,
  type ImportShipment,
} from '../services/import-shipment';
import { postingPreviewDialog } from '../components/posting-preview-dialog';

/**
 * Small popup collecting the settled FX rate before Land & Post, when posting
 * straight from the list instead of opening the shipment. The settlement
 * account itself is NOT editable here — import_landing_preview/post always
 * read whatever bank_account_no is already saved on the shipment, so if it's
 * missing the user is told to open the shipment and set it there first,
 * rather than letting this popup silently disagree with what actually posts.
 * Resolves null if the user cancels.
 */
function landAndPostPrompt(row: ImportShipment): Promise<{ fxRateSettled: number } | null> {
  return new Promise(resolve => {
    if (!row.bank_account_no) {
      alert(`"${row.shipment_no}" has no Settlement Account saved yet. Open the shipment and set one before Land & Post.`);
      resolve(null);
      return;
    }

    const overlay = document.createElement('div');
    overlay.style.cssText = `
      position:fixed;inset:0;background:rgba(0,0,0,.4);
      display:flex;align-items:center;justify-content:center;z-index:9999;padding:16px
    `;
    overlay.innerHTML = `
      <div style="background:#fff;border-radius:10px;padding:24px 28px;max-width:380px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.2)">
        <h3 style="margin-bottom:4px;font-size:1rem">Land &amp; Post — ${escHtml(row.shipment_no)}</h3>
        <p style="color:#78716C;margin-bottom:16px;font-size:.8rem">
          Settlement account: <strong>${escHtml(row.bank_account_no)}</strong> (set on the shipment).
          Enter the settled FX rate to preview the posting.
        </p>
        <div class="field" style="margin-bottom:16px">
          <label>Settled FX Rate (${escHtml(row.currency)} → NPR) <span style="color:red">*</span></label>
          <input id="lp-fx" type="number" step="0.0001" min="0" />
        </div>
        <div id="lp-err" hidden style="margin-bottom:12px;padding:8px 10px;border-radius:6px;font-size:.8rem;
             background:#FEF2F2;color:#DC2626;border:1px solid #FECACA"></div>
        <div style="display:flex;gap:10px;justify-content:flex-end">
          <button id="lp-cancel" class="btn btn-secondary">Cancel</button>
          <button id="lp-ok" class="btn btn-primary">Preview</button>
        </div>
      </div>
    `;

    const close = (result: { fxRateSettled: number } | null) => { overlay.remove(); resolve(result); };

    overlay.querySelector('#lp-cancel')!.addEventListener('click', () => close(null));
    overlay.addEventListener('click', e => { if (e.target === overlay) close(null); });
    overlay.querySelector('#lp-ok')!.addEventListener('click', () => {
      const errBox = overlay.querySelector<HTMLElement>('#lp-err')!;
      const fxRateSettled = Number((overlay.querySelector<HTMLInputElement>('#lp-fx')!).value);
      if (!fxRateSettled) { errBox.textContent = 'Settled FX Rate is required'; errBox.hidden = false; return; }
      close({ fxRateSettled });
    });

    document.body.appendChild(overlay);
  });
}

export async function init(el: HTMLElement): Promise<void> {
  el.innerHTML = `
    <div class="page-header">
      <span class="page-title">Import Shipments</span>
      <div style="display:flex;gap:8px">
        <a href="#cost-calculation-sheet" class="btn btn-secondary" style="font-size:.85rem">Cost Calculation Sheet</a>
        <a href="#itemwise-landing-cost" class="btn btn-secondary" style="font-size:.85rem">Itemwise Landing Cost</a>
        <a href="#import-shipment-form" class="btn btn-primary" style="font-size:.85rem">+ New Shipment</a>
      </div>
    </div>

    <div class="toolbar" style="gap:8px;margin-bottom:12px;display:flex;align-items:center;flex-wrap:wrap">
      <label style="font-size:.8rem;color:var(--muted)">From</label>
      <input id="isl-from" type="date" />
      <label style="font-size:.8rem;color:var(--muted)">To</label>
      <input id="isl-to" type="date" />
      <select id="isl-status" class="at-select">
        <option value="">All Status</option>
        <option value="draft">Draft</option>
        <option value="landed">Landed</option>
        <option value="voided">Voided</option>
      </select>
      <button id="isl-fetch" class="btn btn-primary" style="font-size:.85rem">Fetch</button>
    </div>

    <div id="isl-msg" hidden style="padding:8px 12px;border-radius:6px;margin-bottom:10px;font-size:.875rem"></div>

    <div style="overflow-x:auto">
      <table class="data-table" style="min-width:1000px">
        <thead>
          <tr>
            <th>Shipment No</th>
            <th>LC No</th>
            <th>LC Type</th>
            <th>Supplier</th>
            <th>Shipment Date</th>
            <th style="text-align:right">Invoice Value (FC)</th>
            <th style="text-align:center">LC Status</th>
            <th style="text-align:center">Status</th>
            <th style="text-align:right;padding-right:12px">Actions</th>
          </tr>
        </thead>
        <tbody id="isl-body"><tr><td colspan="9" class="loading-msg">Loading…</td></tr></tbody>
      </table>
    </div>
  `;

  q(el, '#isl-fetch').addEventListener('click', load);
  await load();

  async function load(): Promise<void> {
    const from = q<HTMLInputElement>(el, '#isl-from').value || undefined;
    const to = q<HTMLInputElement>(el, '#isl-to').value || undefined;
    const status = q<HTMLSelectElement>(el, '#isl-status').value || undefined;

    const body = q<HTMLElement>(el, '#isl-body');
    body.innerHTML = `<tr><td colspan="7" class="loading-msg">Loading…</td></tr>`;

    try {
      const rows = await importShipmentList(from, to, status);
      if (!rows.length) {
        body.innerHTML = `<tr><td colspan="9" class="loading-msg">No shipments found</td></tr>`;
        return;
      }
      body.innerHTML = rows.map(r => `
        <tr>
          <td style="font-family:monospace;font-weight:600;font-size:.85rem">
            <a href="#import-shipment-form?id=${r.id}">${escHtml(r.shipment_no)}</a>
          </td>
          <td>${escHtml(r.lc_no ?? '—')}</td>
          <td style="font-size:.8rem">${escHtml(r.lc_type ?? '—')}</td>
          <td>${escHtml(r.supplier_name ?? '—')}</td>
          <td style="font-size:.85rem">${r.shipment_date ? `${r.shipment_date}<div style="font-size:.7rem;color:var(--muted)">${toBS(r.shipment_date)}</div>` : '—'}</td>
          <td style="text-align:right;font-family:monospace">${fmt(r.lc_amount_fc)} ${escHtml(r.currency)}</td>
          <td style="text-align:center;font-size:.8rem">${escHtml(r.lc_status)}</td>
          <td style="text-align:center">
            <span class="badge ${r.status === 'landed' ? 'badge-approved' : r.status === 'voided' ? 'badge-pending' : ''}">${escHtml(r.status)}</span>
          </td>
          <td style="text-align:right;padding-right:8px">
            <div style="display:flex;gap:4px;justify-content:flex-end">
              ${r.status === 'draft' ? `
                <button class="isl-land btn btn-primary" data-id="${r.id}" style="font-size:.75rem;padding:3px 8px;background:#065F46">Land &amp; Post</button>
                <button class="isl-del btn btn-secondary" data-id="${r.id}" data-no="${escHtml(r.shipment_no)}"
                     style="font-size:.75rem;padding:3px 8px">Delete</button>
              ` : ''}
            </div>
          </td>
        </tr>
      `).join('');

      body.querySelectorAll<HTMLElement>('.isl-del').forEach(btn => {
        btn.addEventListener('click', async () => {
          const idAttr = btn.dataset['id'];
          const no = btn.dataset['no'];
          if (!idAttr) return;
          if (!confirm(`Delete draft shipment ${no}? This cannot be undone.`)) return;
          try {
            await importShipmentDelete(Number(idAttr));
            showMsg('Deleted', 'success');
            await load();
          } catch (err) {
            showMsg(`Delete failed: ${err instanceof Error ? err.message : err}`, 'error');
          }
        });
      });

      body.querySelectorAll<HTMLButtonElement>('.isl-land').forEach(btn => {
        btn.addEventListener('click', async () => {
          const idAttr = btn.dataset['id'];
          if (!idAttr) return;
          const row = rows.find(r => r.id === Number(idAttr));
          if (!row) return;

          const input = await landAndPostPrompt(row);
          if (!input) return;

          btn.disabled = true;
          try {
            const previewRows = await importLandingPreview(row.id, input.fxRateSettled);
            const confirmed = await postingPreviewDialog(previewRows, `Confirm Landing Voucher — ${row.shipment_no}`);
            if (!confirmed) return;

            const posted = await importLandingPost(row.id, input.fxRateSettled);
            const voucherNo = posted?.[0]?.voucher_no ?? null;
            showMsg(`Landed and posted${voucherNo ? ` — voucher ${voucherNo}` : ''}.`, 'success');
            await load();
          } catch (err) {
            showMsg(err instanceof Error ? err.message : String(err), 'error');
          } finally {
            btn.disabled = false;
          }
        });
      });
    } catch (err) {
      body.innerHTML = `<tr><td colspan="9" class="loading-msg">Load failed: ${err instanceof Error ? err.message : err}</td></tr>`;
    }
  }

  function showMsg(text: string, type: 'success' | 'error'): void {
    const msg = el.querySelector<HTMLElement>('#isl-msg');
    if (!msg) return;
    msg.textContent = text;
    msg.style.background = type === 'success' ? '#ECFDF5' : '#FEF2F2';
    msg.style.color      = type === 'success' ? '#059669' : '#DC2626';
    msg.style.border     = `1px solid ${type === 'success' ? '#A7F3D0' : '#FECACA'}`;
    msg.hidden = false;
    setTimeout(() => { msg.hidden = true; }, 3500);
  }
}
