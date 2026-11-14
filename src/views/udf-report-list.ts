/**
 * views/udf-report-list.ts — "User Defined Reports" catalog screen.
 * Lists reports from udf_reports the caller is permitted to run —
 * permission filtering happens server-side in udf_report_list().
 * Clicking a report opens the generic grid at #udf-report-view?id=X.
 */

import { udfReportList, type UdfReportListRow } from '../services/udf-report';
import { escHtml, q } from '../lib/ui-helpers';

export async function init(el: HTMLElement): Promise<void> {
  el.innerHTML = `
    <div class="page-header">
      <span class="page-title">User Defined Reports</span>
    </div>

    <div class="toolbar" style="gap:8px;margin-bottom:12px">
      <input id="udfl-search" type="text" placeholder="Search reports…"
        style="flex:1;max-width:280px;border:1px solid var(--border);border-radius:5px;
               padding:5px 10px;font-size:.875rem;background:var(--surface);color:var(--text)" />
    </div>

    <div style="overflow-x:auto">
      <table class="data-table" style="min-width:500px">
        <thead><tr><th>Report</th><th>Description</th></tr></thead>
        <tbody id="udfl-body"><tr><td colspan="2" class="loading-msg">Loading…</td></tr></tbody>
      </table>
    </div>
  `;

  let rows: UdfReportListRow[] = [];

  const render = () => {
    const term = q<HTMLInputElement>(el, '#udfl-search').value.trim().toLowerCase();
    const filtered = !term ? rows : rows.filter(r =>
      r.report_title.toLowerCase().includes(term) || (r.description ?? '').toLowerCase().includes(term));
    const body = q<HTMLElement>(el, '#udfl-body');
    if (!filtered.length) {
      body.innerHTML = `<tr><td colspan="2" class="loading-msg">No reports available</td></tr>`;
      return;
    }
    body.innerHTML = filtered.map(r => `
      <tr>
        <td><a href="#udf-report-view?id=${r.report_id}">${escHtml(r.report_title)}</a></td>
        <td style="color:var(--muted);font-size:.82rem">${escHtml(r.description ?? '—')}</td>
      </tr>
    `).join('');
  };

  q(el, '#udfl-search').addEventListener('input', render);

  try {
    rows = await udfReportList();
    render();
  } catch (err) {
    q<HTMLElement>(el, '#udfl-body').innerHTML =
      `<tr><td colspan="2" class="loading-msg">Load failed: ${err instanceof Error ? err.message : err}</td></tr>`;
  }
}
