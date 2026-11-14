/**
 * views/udf-report-view.ts — generic grid runner for one UDF report.
 * Renders whatever columns the report happens to return (setof jsonb),
 * with a client-side search box, CSV export, and print — same pattern
 * as every other report in the app, just column-agnostic since a
 * user-defined report's shape isn't known until it runs.
 *
 * Reports with declared parameters (udf_report_param) get a filter bar
 * built from that metadata — one input per parameter, matched to its
 * data_type — and wait for an explicit "Run" click rather than loading
 * automatically, same as the app's other filterable reports (Aging,
 * Ledger). A report with no parameters still auto-loads on open.
 *
 * Route: #udf-report-view?id=<report_id>
 */

import { udfReportList, udfReportParams, udfReportRun, type UdfReportParam, type UdfReportRow } from '../services/udf-report';
import { escHtml, q, fmt } from '../lib/ui-helpers';

function humanize(key: string): string {
  return key.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

function formatCell(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : fmt(v);
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  return escHtml(String(v));
}

function paramInputHtml(p: UdfReportParam): string {
  const id  = `udfv-param-${p.param_name}`;
  const req = p.required ? 'required' : '';
  const dv  = p.default_value ?? '';

  if (p.data_type === 'boolean') {
    return `
      <select id="${id}" data-param="${p.param_name}" class="at-select">
        <option value="">Any</option>
        <option value="true" ${dv === 'true' ? 'selected' : ''}>Yes</option>
        <option value="false" ${dv === 'false' ? 'selected' : ''}>No</option>
      </select>`;
  }
  if (p.data_type === 'date') {
    return `<input id="${id}" data-param="${p.param_name}" type="date" value="${escHtml(dv)}" ${req} />`;
  }
  if (p.data_type === 'number') {
    return `<input id="${id}" data-param="${p.param_name}" type="number" value="${escHtml(dv)}" ${req} />`;
  }
  return `<input id="${id}" data-param="${p.param_name}" type="text" value="${escHtml(dv)}" ${req} />`;
}

export async function init(el: HTMLElement): Promise<void> {
  const urlParams = new URLSearchParams(window.location.hash.split('?')[1] || '');
  const reportId  = Number(urlParams.get('id'));

  el.innerHTML = `
    <div class="page-header">
      <span class="page-title" id="udfv-title">Report</span>
      <div style="display:flex;gap:8px">
        <button id="udfv-csv" class="btn btn-secondary">CSV</button>
        <button id="udfv-print" class="btn btn-secondary">Print / PDF</button>
      </div>
    </div>

    <div id="udfv-filters" style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end;margin-bottom:12px"></div>

    <div class="toolbar" style="gap:8px;margin-bottom:12px;display:flex;align-items:center">
      <input id="udfv-search" type="text" placeholder="Search…"
        style="flex:1;max-width:280px;border:1px solid var(--border);border-radius:5px;
               padding:5px 10px;font-size:.875rem;background:var(--surface);color:var(--text)" />
      <a href="#udf-report-list" class="btn btn-secondary" style="font-size:.85rem">&larr; All Reports</a>
    </div>

    <div id="udfv-msg" hidden style="padding:8px 12px;border-radius:6px;margin-bottom:10px;font-size:.875rem;background:#FEF2F2;color:#DC2626;border:1px solid #FECACA"></div>

    <div style="overflow-x:auto">
      <table class="data-table" id="udfv-table" style="min-width:600px">
        <thead id="udfv-head"></thead>
        <tbody id="udfv-body"><tr><td class="loading-msg">Loading…</td></tr></tbody>
      </table>
    </div>
  `;

  if (!reportId) {
    q<HTMLElement>(el, '#udfv-body').innerHTML = `<tr><td class="loading-msg">No report specified</td></tr>`;
    return;
  }

  let columns: string[] = [];
  let rows: UdfReportRow[] = [];
  let params: UdfReportParam[] = [];

  const showMsg = (text: string): void => {
    const msg = q<HTMLElement>(el, '#udfv-msg');
    msg.textContent = text;
    msg.hidden = false;
  };
  const hideMsg = (): void => { q<HTMLElement>(el, '#udfv-msg').hidden = true; };

  const filteredRows = (): UdfReportRow[] => {
    const term = q<HTMLInputElement>(el, '#udfv-search').value.trim().toLowerCase();
    if (!term) return rows;
    return rows.filter(r => columns.some(c => String(r[c] ?? '').toLowerCase().includes(term)));
  };

  const render = () => {
    const head = q<HTMLElement>(el, '#udfv-head');
    const body = q<HTMLElement>(el, '#udfv-body');

    if (!columns.length) {
      head.innerHTML = '';
      body.innerHTML = `<tr><td class="loading-msg">No data returned</td></tr>`;
      return;
    }

    head.innerHTML = `<tr>${columns.map(c => `<th>${escHtml(humanize(c))}</th>`).join('')}</tr>`;

    const rs = filteredRows();
    if (!rs.length) {
      body.innerHTML = `<tr><td colspan="${columns.length}" class="loading-msg">No matching rows</td></tr>`;
      return;
    }
    body.innerHTML = rs.map(r => `
      <tr>${columns.map(c => {
        const v = r[c];
        const numeric = typeof v === 'number';
        return `<td style="${numeric ? 'text-align:right;font-family:monospace' : ''}">${formatCell(v)}</td>`;
      }).join('')}</tr>
    `).join('');
  };

  const collectParamValues = (): Record<string, string> => {
    const values: Record<string, string> = {};
    params.forEach(p => {
      const input = el.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-param="${p.param_name}"]`);
      const v = input?.value ?? '';
      if (v !== '') values[p.param_name] = v;
    });
    return values;
  };

  const runReport = async (): Promise<void> => {
    hideMsg();
    q<HTMLElement>(el, '#udfv-body').innerHTML = `<tr><td class="loading-msg">Running…</td></tr>`;
    try {
      rows    = await udfReportRun(reportId, collectParamValues());
      columns = rows.length ? Object.keys(rows[0]) : [];
      render();
    } catch (err) {
      columns = [];
      q<HTMLElement>(el, '#udfv-head').innerHTML = '';
      q<HTMLElement>(el, '#udfv-body').innerHTML = '';
      showMsg(err instanceof Error ? err.message : String(err));
    }
  };

  q(el, '#udfv-search').addEventListener('input', render);
  q(el, '#udfv-csv').addEventListener('click', () => exportCsv(columns, filteredRows()));
  q(el, '#udfv-print').addEventListener('click', () =>
    printReport(q<HTMLElement>(el, '#udfv-title').textContent ?? 'Report', columns, filteredRows()));

  try {
    const [list, paramList] = await Promise.all([udfReportList(), udfReportParams(reportId)]);
    const meta = list.find(r => r.report_id === reportId);
    q<HTMLElement>(el, '#udfv-title').textContent = meta?.report_title ?? `Report #${reportId}`;
    params = paramList;

    if (params.length) {
      const filtersEl = q<HTMLElement>(el, '#udfv-filters');
      filtersEl.innerHTML = params.map(p => `
        <div style="display:flex;flex-direction:column;gap:3px">
          <label style="font-size:.78rem;color:var(--muted)">${escHtml(p.label)}${p.required ? ' *' : ''}</label>
          ${paramInputHtml(p)}
        </div>
      `).join('') + `<button id="udfv-run" class="btn btn-primary" style="font-size:.85rem">Run</button>`;
      q(el, '#udfv-run').addEventListener('click', runReport);
      q<HTMLElement>(el, '#udfv-body').innerHTML = `<tr><td class="loading-msg">Set filters and click Run</td></tr>`;
    } else {
      await runReport();
    }
  } catch (err) {
    q<HTMLElement>(el, '#udfv-body').innerHTML =
      `<tr><td class="loading-msg">Load failed: ${err instanceof Error ? err.message : err}</td></tr>`;
  }
}

function exportCsv(columns: string[], rows: UdfReportRow[]): void {
  if (!rows.length) { alert('No data to export.'); return; }
  const lines = [columns.map(c => `"${humanize(c).replace(/"/g, '""')}"`).join(',')];
  rows.forEach(r => {
    lines.push(columns.map(c => {
      const v = r[c];
      if (v === null || v === undefined) return '';
      return `"${String(v).replace(/"/g, '""')}"`;
    }).join(','));
  });
  const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href = url; a.download = 'report.csv';
  a.click();
  URL.revokeObjectURL(url);
}

function printReport(title: string, columns: string[], rows: UdfReportRow[]): void {
  if (!rows.length) { alert('No data to print.'); return; }
  const head = `<tr>${columns.map(c => `<th>${escHtml(humanize(c))}</th>`).join('')}</tr>`;
  const body = rows.map(r => `<tr>${columns.map(c => `<td>${formatCell(r[c])}</td>`).join('')}</tr>`).join('');

  const html = `<!DOCTYPE html><html><head>
    <title>${escHtml(title)}</title>
    <style>
      body { font-family:Arial,sans-serif;font-size:10pt;margin:20px }
      h2 { margin-bottom:12px }
      table { border-collapse:collapse;width:100% }
      th,td { border:1px solid #ccc;padding:3px 6px;font-size:9pt }
      th { background:#f0f0f0;text-align:left }
    </style>
  </head><body>
    <h2>${escHtml(title)}</h2>
    <table><thead>${head}</thead><tbody>${body}</tbody></table>
  </body></html>`;

  const w = window.open('', '_blank', 'width=1000,height=700');
  if (!w) { alert('Pop-up blocked. Allow pop-ups for this site.'); return; }
  w.document.write(html); w.document.close(); w.focus(); w.print();
}
