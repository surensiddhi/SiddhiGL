/**
 * posted-list.ts — Posted vouchers (read-only).
 * DB: lk_posted_list(p_tenant, p_caller)
 *     get_posted_voucher(p_tenant, p_caller, p_head_id)  → jsonb with .lines[]
 *
 * 9 Dec 2026: the Type filter is built from the types actually posted (it was a
 * fixed list that missed SB / PB), and View opens the shared voucher dialog.
 */

import { listPosted } from '../services/voucher';
import { openVoucherDetail, voucherTypeName } from '../components/voucher-detail-dialog';
import type { VoucherRow } from '../services/voucher';
import { isoToBs } from '../lib/bs-calendar';


function bsDisplay(iso: string): string {
  const bs = isoToBs(iso);
  return bs ? bs.replace(/\//g, '-') : iso;
}

function esc(s: string): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function init(el: HTMLElement): void {
  let allRows:    VoucherRow[] = [];
  let searchTerm = '';
  let filterType = '';
  let loading    = false;

  // ── Shell ──────────────────────────────────────────────────────────────────

  el.innerHTML = `
    <div class="page-header">
      <span class="page-title">Posted Vouchers</span>
    </div>

    <div class="card" style="padding:0">

      <!-- Toolbar -->
      <div class="toolbar" style="padding:10px 16px;gap:8px;flex-wrap:wrap">
        <input id="pl-search" type="text" placeholder="Search voucher no or description…"
          style="flex:1;min-width:200px;max-width:320px;border:1px solid var(--border);
                 border-radius:5px;padding:5px 10px;font-size:.875rem;
                 background:var(--surface);color:var(--text)" />
        <button id="pl-search-btn" class="btn btn-secondary">Search</button>
        <button id="pl-clear-btn"  class="btn btn-secondary">Clear</button>
        <select id="pl-type" class="at-select" style="width:180px">
          <option value="">All Types</option>
        </select>
        <span id="pl-count" style="margin-left:auto;color:var(--muted);font-size:0.8rem"></span>
      </div>

      <!-- Table -->
      <div id="pl-body" style="overflow-x:auto">
        <div class="loading-msg">Loading…</div>
      </div>

    </div>

  `;

  // ── Controls ───────────────────────────────────────────────────────────────

  const searchInput = el.querySelector<HTMLInputElement>('#pl-search')!;
  const typeSelect  = el.querySelector<HTMLSelectElement>('#pl-type')!;

  el.querySelector('#pl-search-btn')!.addEventListener('click', () => {
    searchTerm = searchInput.value.trim().toLowerCase();
    renderTable();
  });

  el.querySelector('#pl-clear-btn')!.addEventListener('click', () => {
    searchInput.value = '';
    searchTerm   = '';
    filterType   = '';
    typeSelect.value = '';
    renderTable();
  });

  searchInput.addEventListener('keydown', e => {
    if ((e as KeyboardEvent).key === 'Enter') {
      searchTerm = searchInput.value.trim().toLowerCase();
      renderTable();
    }
  });

  typeSelect.addEventListener('change', () => {
    filterType = typeSelect.value;
    renderTable();
  });

  // ── Load list ──────────────────────────────────────────────────────────────

  async function load(): Promise<void> {
    if (loading) return;
    loading = true;
    el.querySelector('#pl-body')!.innerHTML = '<div class="loading-msg">Loading…</div>';
    try {
      const data = await listPosted() as VoucherRow[];
      allRows = data ?? [];
      fillTypeFilter();
      renderTable();
    } catch (err: unknown) {
      el.querySelector('#pl-body')!.innerHTML =
        `<div class="error-msg">${err instanceof Error ? err.message : 'Failed to load'}</div>`;
    } finally {
      loading = false;
    }
  }

  // Type filter = the voucher types that are actually posted for this tenant.
  function fillTypeFilter(): void {
    const types = [...new Set(allRows.map(r => r.tran_type).filter(Boolean))].sort();
    if (filterType && !types.includes(filterType)) filterType = '';
    typeSelect.innerHTML = `<option value="">All Types</option>` +
      types.map(t => `<option value="${esc(t)}">${esc(t)} — ${esc(voucherTypeName(t))}</option>`).join('');
    typeSelect.value = filterType;
  }

  // ── Render table ───────────────────────────────────────────────────────────

  function filtered(): VoucherRow[] {
    return allRows.filter(r => {
      if (filterType && r.tran_type !== filterType) return false;
      if (searchTerm) {
        const hay = `${r.voucher_no} ${r.description}`.toLowerCase();
        if (!hay.includes(searchTerm)) return false;
      }
      return true;
    });
  }

  function renderTable(): void {
    const tbody = el.querySelector('#pl-body')!;
    const rows  = filtered();

    el.querySelector('#pl-count')!.textContent =
      `${rows.length} of ${allRows.length} voucher${allRows.length !== 1 ? 's' : ''}`;

    if (!rows.length) {
      tbody.innerHTML = `<div class="loading-msg">No posted vouchers found.</div>`;
      return;
    }

    tbody.innerHTML = `
      <table class="data-table">
        <thead>
          <tr>
            <th>Voucher No</th>
            <th>Date (BS)</th>
            <th style="width:60px">Type</th>
            <th>Description</th>
            <th style="width:90px">Status</th>
            <th style="width:80px;text-align:center">Detail</th>
          </tr>
        </thead>
        <tbody>
          ${rows.map(r => `
            <tr>
              <td style="font-family:monospace;font-size:.88rem">${esc(r.voucher_no)}</td>
              <td>${bsDisplay(r.voucher_date)}</td>
              <td>
                <span class="badge badge-posted" style="font-size:.7rem">${esc(r.tran_type)}</span>
              </td>
              <td style="max-width:260px;overflow:hidden;text-overflow:ellipsis;
                         white-space:nowrap;color:var(--text)">
                ${esc(r.description ?? '')}
              </td>
              <td><span class="badge badge-posted">posted</span></td>
              <td style="text-align:center">
                <button class="btn btn-secondary pl-view-btn" data-id="${r.id}"
                  style="padding:3px 10px;font-size:.78rem">View</button>
              </td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `;

    tbody.querySelectorAll<HTMLButtonElement>('.pl-view-btn').forEach(btn => {
      btn.addEventListener('click', () => openVoucherDetail(parseInt(btn.dataset['id']!)));
    });
  }

  // ── Bootstrap ──────────────────────────────────────────────────────────────
  load();
}
