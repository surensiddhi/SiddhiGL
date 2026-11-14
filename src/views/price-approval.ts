/**
 * price-approval.ts — Sales → Price Approvals (18 Oct 2026).
 *
 * The approval stack for Sales Bills whose rate was changed from the Price
 * List (Company Settings → Discount → Rate edit tolerance). Each row is a
 * request, not a bill: no bill number, nothing posted yet.
 *
 *   Manager / admin : Approve, or Disapprove with a reason. Nobody approves
 *                     their own request, except an admin.
 *   Who entered it  : after approval, "Open & Post" opens it in the Sales
 *                     Bill screen (locked) to post and print it. Can Cancel
 *                     a request that is not posted yet.
 *
 * Managers and admins see all requests; other users see only their own.
 * Every rule is checked again in the database (bill_request_* functions).
 */

import {
  priceRequestList, priceRequestDecide, priceRequestCancel,
  type PriceRequestRow, type RequestStatus,
} from '../services/price-approval';
import { getSession } from '../lib/session';
import { fmt, escHtml, escAttr, q } from '../lib/ui-helpers';

const STATUS_STYLE: Record<RequestStatus, string> = {
  pending:   'background:#FEF3C7;color:#92400E',
  approved:  'background:#D1FAE5;color:#065F46',
  rejected:  'background:#FEE2E2;color:#991B1B',
  posted:    'background:#DBEAFE;color:#1E40AF',
  cancelled: 'background:var(--border);color:var(--muted)',
};
const STATUS_LABEL: Record<RequestStatus, string> = {
  pending: 'Waiting', approved: 'Approved', rejected: 'Disapproved', posted: 'Posted', cancelled: 'Cancelled',
};

export async function init(el: HTMLElement): Promise<void> {
  const me = getSession()?.username ?? '';

  el.innerHTML = `
    <div class="page-header">
      <span class="page-title">Price Approvals</span>
      <a href="#sale-bill-form" class="btn btn-secondary" style="font-size:.85rem">New Sale Bill</a>
    </div>

    <div style="font-size:.8rem;color:var(--muted);margin-bottom:12px;line-height:1.5">
      Sales bills with a changed rate wait here. They are <strong>not bills yet</strong> — no bill number, nothing posted.
      After approval, the person who entered it opens it and posts it.
    </div>

    <div class="toolbar" style="gap:8px;margin-bottom:12px;display:flex;align-items:center;flex-wrap:wrap">
      <select id="pa-status" class="at-select">
        <option value="pending">Waiting for approval</option>
        <option value="approved">Approved (to post)</option>
        <option value="rejected">Disapproved</option>
        <option value="posted">Posted</option>
        <option value="cancelled">Cancelled</option>
        <option value="">All</option>
      </select>
      <button id="pa-fetch" class="btn btn-primary" style="font-size:.85rem">Refresh</button>
    </div>

    <div id="pa-msg" hidden style="padding:8px 12px;border-radius:6px;margin-bottom:10px;font-size:.875rem"></div>

    <div style="overflow-x:auto">
      <table class="data-table" style="min-width:1000px">
        <thead>
          <tr>
            <th>Request</th>
            <th>Entered</th>
            <th>Customer</th>
            <th style="text-align:right">Amount<div style="font-weight:400;font-size:.68rem;text-transform:none">before discount/VAT</div></th>
            <th>Changed rates</th>
            <th style="text-align:center">Status</th>
            <th style="text-align:right;padding-right:12px">Actions</th>
          </tr>
        </thead>
        <tbody id="pa-body"><tr><td colspan="7" class="loading-msg">Loading…</td></tr></tbody>
      </table>
    </div>
  `;

  const statusSel = q<HTMLSelectElement>(el, '#pa-status');
  q(el, '#pa-fetch').addEventListener('click', () => load());
  statusSel.addEventListener('change', () => load());

  async function load(): Promise<void> {
    const body = q<HTMLElement>(el, '#pa-body');
    body.innerHTML = `<tr><td colspan="7" class="loading-msg">Loading…</td></tr>`;
    try {
      const rows = await priceRequestList((statusSel.value || null) as RequestStatus | null);
      if (!rows.length) {
        body.innerHTML = `<tr><td colspan="7" class="loading-msg">Nothing here</td></tr>`;
        return;
      }
      body.innerHTML = rows.map(r => rowHtml(r, me)).join('');
      wire(rows);
    } catch (err) {
      body.innerHTML = `<tr><td colspan="7" class="loading-msg">Load failed: ${escHtml(err instanceof Error ? err.message : String(err))}</td></tr>`;
    }
  }

  function wire(rows: PriceRequestRow[]): void {
    const byId = new Map(rows.map(r => [r.req_id, r]));
    el.querySelectorAll<HTMLButtonElement>('.pa-act').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset['id']);
        const act = btn.dataset['act'];
        const r = byId.get(id);
        if (!r) return;
        try {
          if (act === 'approve') {
            if (!confirm(`Approve request #${id}?`)) return;
            await priceRequestDecide(id, true, null);
            showMsg(`Request #${id} approved. ${r.created_by} can now post it.`, 'success');
          } else if (act === 'reject') {
            const note = prompt(`Reason for disapproving request #${id}:`) ?? '';
            if (!note.trim()) { showMsg('Disapprove needs a reason.', 'error'); return; }
            await priceRequestDecide(id, false, note.trim());
            showMsg(`Request #${id} disapproved.`, 'success');
          } else if (act === 'cancel') {
            if (!confirm(`Cancel request #${id}? It cannot be posted after this.`)) return;
            await priceRequestCancel(id);
            showMsg(`Request #${id} cancelled.`, 'success');
          } else if (act === 'post') {
            window.location.hash = `#sale-bill-form?req=${id}`;
            return;
          } else if (act === 'lines') {
            const d = el.querySelector<HTMLElement>(`#pa-lines-${id}`);
            if (d) d.hidden = !d.hidden;
            return;
          }
          await load();
        } catch (err) {
          showMsg(err instanceof Error ? err.message : String(err), 'error');
        }
      });
    });
  }

  function showMsg(text: string, type: 'success' | 'error'): void {
    const m = q<HTMLElement>(el, '#pa-msg');
    m.textContent = text;
    m.style.background = type === 'success' ? '#ECFDF5' : '#FEF2F2';
    m.style.color      = type === 'success' ? '#059669' : '#DC2626';
    m.style.border     = `1px solid ${type === 'success' ? '#A7F3D0' : '#FECACA'}`;
    m.hidden = false;
  }

  await load();
}

function rowHtml(r: PriceRequestRow, me: string): string {
  const created = new Date(r.created_at);
  const changes = (r.edits ?? []).map(e => {
    const sign = e.diff_pct > 0 ? '+' : '';
    const col = e.diff_pct < 0 ? '#B45309' : '#059669';
    return `<div style="white-space:nowrap"><span style="font-family:monospace">${escHtml(e.item_code)}</span> × ${e.qty}:
      ${fmt(Number(e.list_rate))} → <strong>${fmt(Number(e.rate))}</strong>
      <span style="color:${col};font-weight:600">(${sign}${e.diff_pct}%)</span></div>`;
  }).join('');

  const decided = r.decided_by
    ? `<div style="font-size:.7rem;color:var(--muted);margin-top:3px">by ${escHtml(r.decided_by)}</div>` : '';
  const note = r.decision_note
    ? `<div style="font-size:.7rem;color:var(--muted);margin-top:2px;max-width:180px;white-space:normal">“${escHtml(r.decision_note)}”</div>` : '';
  const billNo = r.posted_bill_no
    ? `<div style="font-family:monospace;font-size:.75rem;margin-top:3px">${escHtml(r.posted_bill_no)}</div>` : '';

  const btn = (act: string, label: string, primary = false) =>
    `<button class="pa-act btn ${primary ? 'btn-primary' : 'btn-secondary'}" data-id="${r.req_id}" data-act="${escAttr(act)}"
       style="font-size:.75rem;padding:3px 8px">${label}</button>`;
  const canCancel = r.created_by === me && ['pending', 'approved', 'rejected'].includes(r.status);
  const actions = [
    r.can_decide ? btn('approve', 'Approve', true) : '',
    r.can_decide ? btn('reject', 'Disapprove') : '',
    r.can_post   ? btn('post', 'Open &amp; Post', true) : '',
    canCancel    ? btn('cancel', 'Cancel') : '',
    btn('lines', 'Lines'),
  ].filter(Boolean).join(' ');

  const lines = (r.payload?.lines ?? []).map(l => `
    <tr>
      <td style="font-family:monospace">${escHtml(l.item_code ?? '')}</td>
      <td>${escHtml(l.description ?? '')}</td>
      <td style="text-align:right">${l.qty}</td>
      <td style="text-align:right">${fmt(Number(l.rate))}</td>
      <td style="text-align:right">${fmt(Number(l.amount))}</td>
    </tr>`).join('');

  return `
    <tr>
      <td style="font-family:monospace;font-weight:600">#${r.req_id}<div style="font-size:.7rem;color:var(--muted);font-family:inherit;font-weight:400">${escHtml(r.payment_mode)}</div></td>
      <td style="font-size:.82rem">${escHtml(r.created_by)}<div style="font-size:.7rem;color:var(--muted)">${escHtml(created.toLocaleString())}</div></td>
      <td>${escHtml(r.party_name ?? r.party_code ?? '—')}</td>
      <td style="text-align:right;font-family:monospace">${fmt(Number(r.gross_amount ?? 0))}</td>
      <td style="font-size:.78rem">${changes}</td>
      <td style="text-align:center">
        <span style="display:inline-block;padding:2px 8px;border-radius:10px;font-size:.72rem;font-weight:600;${STATUS_STYLE[r.status]}">${STATUS_LABEL[r.status]}</span>
        ${decided}${note}${billNo}
      </td>
      <td style="text-align:right;padding-right:8px;white-space:nowrap">${actions}</td>
    </tr>
    <tr id="pa-lines-${r.req_id}" hidden>
      <td colspan="7" style="background:var(--bg, transparent);padding:6px 12px 12px">
        <table class="data-table" style="width:auto;min-width:600px">
          <thead><tr><th>Item</th><th>Description</th><th style="text-align:right">Qty</th>
            <th style="text-align:right">Rate</th><th style="text-align:right">Amount</th></tr></thead>
          <tbody>${lines}</tbody>
        </table>
        ${r.payload?.narration ? `<div style="font-size:.78rem;color:var(--muted);margin-top:6px">Narration: ${escHtml(r.payload.narration)}</div>` : ''}
      </td>
    </tr>`;
}
