/**
 * import-wizard.ts — Generic CSV Import Wizard, driven entirely by an
 * ImportConfig object. Every module (Chart of Accounts, Parties, Items,
 * Opening Balance, Sales Bill, Purchase Bill) supplies its own config;
 * this file has zero entity-specific logic.
 *
 * Flow: button click -> openImportWizard(config) ->
 *   [1] Download Template / Choose File
 *   [2] Parse CSV -> loadContext() -> buildRecords() -> Preview table (ok/error per row)
 *   [3] Import (valid rows only) -> saveRecord() one at a time, continue past errors
 *   [4] Result summary (created / failed with reasons)
 *
 * Why preview-before-save: none of account_master / parties / item_master
 * have a delete RPC (only deactivate), so a bad CSV that silently creates
 * wrong records means manually deactivating them after. Validating every
 * row and showing the result before anything is saved catches that first.
 *
 * Grouped imports (Sales/Purchase Bill, where one bill = many CSV rows):
 * set `groupKey` to the CSV column that identifies which rows belong to
 * the same record (e.g. "import_ref"). buildRecords() receives the raw
 * rows ungrouped — grouping, if any, happens inside buildRecords() itself
 * so each config controls its own grouping logic while the wizard stays generic.
 */

export interface ImportRecord<T = any> {
  label:   string;        // shown in the preview table, e.g. "Row 3" or bill_no "INV-1002"
  ok:      boolean;
  error?:  string;
  data?:   T;
  detail?: string;        // short human-readable summary of what will be created (ok rows only)
}

export interface ImportConfig<T = any> {
  entityName:       string;          // "Chart of Accounts"
  templateColumns:  string[];        // CSV header row
  sampleRows:       string[][];      // one or more example rows for the downloadable template
  /** Optional note shown under the upload step (e.g. grouping instructions). */
  helpNote?:        string;
  /**
   * Optional downloadable lookup for a controlled reference column (e.g.
   * "which acc_type codes exist"). Adds a second button next to Download
   * Template. Fetched fresh on click — cheap, so no caching needed.
   */
  reference?: {
    label: string;                                                  // "Account Types"
    fetch: () => Promise<{ columns: string[]; rows: string[][] }>;
    /** Column names (from the fetch's own `columns`) to force as text in Excel — see `textColumns` below. */
    textColumns?: string[];
  };
  /**
   * Column names (from `templateColumns`) that must open as TEXT in Excel,
   * never a number — codes like account_no/acc_type. Plain CSV can't set a
   * cell's type, and Excel auto-detects numeric-looking strings as numbers:
   * that silently drops leading zeros/right-pad-with-zero codes and sorts
   * them numerically instead of alphabetically, which is exactly the
   * "broke the order" complaint. The fix Excel actually honors is the
   * `="value"` formula trick — it forces text display and survives
   * sort/reopen. Values are unwrapped back to plain text automatically on
   * upload (see parseCsv), so this is invisible to the validation/save side.
   */
  textColumns?: string[];
  /** Fetch whatever lookups validation needs (valid account types, existing accounts, etc). Runs once per import. */
  loadContext?:     () => Promise<any>;
  /** Validate + shape every row (or group of rows) into save-ready records. */
  buildRecords:     (rows: Record<string, string>[], ctx: any) => ImportRecord<T>[];
  /** Persist one record. Thrown errors are caught and reported per-record; import continues. */
  saveRecord:       (data: T) => Promise<void>;
}

// ── CSV parsing (RFC4180-ish: handles quoted fields containing commas/newlines) ──

function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else {
        field += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ',') {
      row.push(field); field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some(v => v.trim() !== '')) rows.push(row);
      row = [];
    } else {
      field += c;
    }
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  if (!rows.length) return [];

  const header = rows[0]!.map(h => h.trim());
  return rows.slice(1).map(r => {
    const obj: Record<string, string> = {};
    header.forEach((h, idx) => { obj[h] = unwrapExcelText((r[idx] ?? '').trim()); });
    return obj;
  });
}

/** Strips the `="value"` Excel-forced-text wrapper (see `textColumns`) back to a plain value on upload. */
function unwrapExcelText(v: string): string {
  const m = /^="([\s\S]*)"$/.exec(v);
  return m ? m[1]!.replace(/""/g, '"') : v;
}

function csvEscape(v: string): string {
  return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/** Wraps a value so Excel opens it as text, not a number — see `textColumns` on ImportConfig. */
function forceExcelText(v: string): string {
  return v === '' ? '' : `="${v.replace(/"/g, '""')}"`;
}

function downloadCsv(filename: string, columns: string[], rows: string[][], textColumns: string[] = []): void {
  const textIdx = new Set(columns.map((c, i) => (textColumns.includes(c) ? i : -1)).filter(i => i >= 0));
  const lines = [
    columns.join(','),
    ...rows.map(r => r.map((v, i) => csvEscape(textIdx.has(i) ? forceExcelText(v) : v)).join(',')),
  ];
  const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function downloadTemplate(config: ImportConfig): void {
  downloadCsv(`${config.entityName.replace(/\s+/g, '_')}_template.csv`, config.templateColumns, config.sampleRows, config.textColumns);
}

// ── modal shell ──────────────────────────────────────────────────────────────

function buildOverlay(): { overlay: HTMLDivElement; box: HTMLDivElement } {
  const overlay = document.createElement('div');
  overlay.style.cssText = `
    position:fixed;inset:0;background:rgba(0,0,0,.45);
    display:flex;align-items:center;justify-content:center;z-index:9999;padding:20px
  `;
  const box = document.createElement('div');
  box.style.cssText = `
    background:var(--surface,#fff);border-radius:10px;padding:28px 32px;
    max-width:720px;width:100%;max-height:85vh;overflow-y:auto;
    box-shadow:0 20px 60px rgba(0,0,0,.25);color:var(--text,#111)
  `;
  overlay.appendChild(box);
  document.body.appendChild(overlay);
  return { overlay, box };
}

/**
 * Open the wizard. `onImported` fires once, after the user closes the final
 * result screen, but only if at least one record was actually saved — pass
 * your view's own list-reload function so the underlying table refreshes.
 */
export function openImportWizard(config: ImportConfig, onImported?: () => void): void {
  const { overlay, box } = buildOverlay();
  renderStep1(box, overlay, config, onImported);
}

// ── step 1: download template / upload file ─────────────────────────────────

function renderStep1(box: HTMLDivElement, overlay: HTMLDivElement, config: ImportConfig, onImported?: () => void): void {
  box.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px">
      <strong style="font-size:1.05rem">Import ${config.entityName}</strong>
      <button id="iw-close" style="background:none;border:none;cursor:pointer;font-size:1.3rem;color:var(--muted);line-height:1">&times;</button>
    </div>

    <div style="display:flex;flex-direction:column;gap:14px">
      <div style="border:1px solid var(--border);border-radius:8px;padding:16px">
        <div style="font-weight:600;font-size:.9rem;margin-bottom:6px">1. Download the CSV template</div>
        <div style="font-size:.8rem;color:var(--muted);margin-bottom:10px">Fill it in following the sample row, then upload it below. Don't rename or remove columns.</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button id="iw-template" class="btn btn-secondary" style="font-size:.85rem">Download Template</button>
          ${config.reference ? `<button id="iw-reference" class="btn btn-secondary" style="font-size:.85rem">Download ${escHtml(config.reference.label)}</button>` : ''}
        </div>
        <div id="iw-ref-err" hidden style="margin-top:8px;font-size:.78rem;color:#DC2626"></div>
      </div>

      <div style="border:1px solid var(--border);border-radius:8px;padding:16px">
        <div style="font-weight:600;font-size:.9rem;margin-bottom:6px">2. Upload your filled CSV</div>
        ${config.helpNote ? `<div style="font-size:.8rem;color:var(--muted);margin-bottom:10px">${config.helpNote}</div>` : ''}
        <input id="iw-file" type="file" accept=".csv,text/csv" />
      </div>

      <div id="iw-step1-err" hidden style="padding:8px 12px;border-radius:6px;font-size:.85rem;background:#FEF2F2;color:#DC2626;border:1px solid #FECACA"></div>
    </div>
  `;

  box.querySelector('#iw-close')!.addEventListener('click', () => overlay.remove());
  box.querySelector('#iw-template')!.addEventListener('click', () => downloadTemplate(config));

  if (config.reference) {
    box.querySelector('#iw-reference')!.addEventListener('click', async () => {
      const refErr = box.querySelector<HTMLElement>('#iw-ref-err')!;
      refErr.hidden = true;
      try {
        const { columns, rows } = await config.reference!.fetch();
        downloadCsv(`${config.reference!.label.replace(/\s+/g, '_')}.csv`, columns, rows, config.reference!.textColumns);
      } catch (err) {
        refErr.textContent = err instanceof Error ? err.message : 'Could not load the reference list';
        refErr.hidden = false;
      }
    });
  }

  const fileInput = box.querySelector<HTMLInputElement>('#iw-file')!;
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    const errEl = box.querySelector<HTMLElement>('#iw-step1-err')!;
    errEl.hidden = true;
    try {
      const text = await file.text();
      const rows = parseCsv(text);
      if (!rows.length) throw new Error('No data rows found in the CSV');
      renderStep2(box, overlay, config, rows, onImported);
    } catch (err) {
      errEl.textContent = err instanceof Error ? err.message : 'Could not read that file';
      errEl.hidden = false;
    }
  });
}

// ── step 2: validate + preview ───────────────────────────────────────────────

async function renderStep2(
  box: HTMLDivElement, overlay: HTMLDivElement, config: ImportConfig, rows: Record<string, string>[], onImported?: () => void
): Promise<void> {
  box.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px">
      <strong style="font-size:1.05rem">Import ${config.entityName} — Preview</strong>
      <button id="iw-close" style="background:none;border:none;cursor:pointer;font-size:1.3rem;color:var(--muted);line-height:1">&times;</button>
    </div>
    <div id="iw-loading" style="font-size:.875rem;color:var(--muted)">Validating…</div>
  `;
  box.querySelector('#iw-close')!.addEventListener('click', () => overlay.remove());

  let records: ImportRecord[];
  try {
    const ctx = config.loadContext ? await config.loadContext() : null;
    records = config.buildRecords(rows, ctx);
  } catch (err) {
    box.querySelector('#iw-loading')!.outerHTML = `
      <div style="padding:8px 12px;border-radius:6px;font-size:.85rem;background:#FEF2F2;color:#DC2626;border:1px solid #FECACA">
        Validation failed: ${err instanceof Error ? err.message : String(err)}
      </div>`;
    return;
  }

  const okCount  = records.filter(r => r.ok).length;
  const badCount = records.length - okCount;

  const rowsHtml = records.map(r => `
    <tr>
      <td style="font-size:.8rem;white-space:nowrap">${escHtml(r.label)}</td>
      <td style="text-align:center">
        ${r.ok
          ? `<span style="color:#059669;font-weight:600">✓ OK</span>`
          : `<span style="color:#DC2626;font-weight:600">✗ Error</span>`}
      </td>
      <td style="font-size:.8rem;color:${r.ok ? 'var(--muted)' : '#DC2626'}">${escHtml(r.ok ? (r.detail ?? '') : (r.error ?? 'Invalid'))}</td>
    </tr>
  `).join('');

  box.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
      <strong style="font-size:1.05rem">Import ${config.entityName} — Preview</strong>
      <button id="iw-close" style="background:none;border:none;cursor:pointer;font-size:1.3rem;color:var(--muted);line-height:1">&times;</button>
    </div>

    <div style="display:flex;gap:16px;margin-bottom:12px;font-size:.85rem">
      <span style="color:#059669;font-weight:600">${okCount} valid</span>
      ${badCount ? `<span style="color:#DC2626;font-weight:600">${badCount} will be skipped</span>` : ''}
      <span style="color:var(--muted)">${records.length} total rows</span>
    </div>

    <div style="max-height:360px;overflow-y:auto;border:1px solid var(--border);border-radius:8px;margin-bottom:16px">
      <table class="data-table" style="font-size:.85rem;width:100%">
        <thead><tr><th>Row</th><th style="text-align:center">Status</th><th>Detail</th></tr></thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>

    <div style="display:flex;gap:10px;justify-content:flex-end">
      <button id="iw-back" class="btn btn-secondary">Back</button>
      <button id="iw-import" class="btn btn-primary" ${okCount === 0 ? 'disabled' : ''}>
        Import ${okCount} row${okCount === 1 ? '' : 's'}
      </button>
    </div>
  `;

  box.querySelector('#iw-close')!.addEventListener('click', () => overlay.remove());
  box.querySelector('#iw-back')!.addEventListener('click', () => renderStep1(box, overlay, config, onImported));
  box.querySelector('#iw-import')!.addEventListener('click', () => renderStep3(box, overlay, config, records.filter(r => r.ok), onImported));
}

// ── step 3: commit + result ──────────────────────────────────────────────────

async function renderStep3(
  box: HTMLDivElement, overlay: HTMLDivElement, config: ImportConfig, valid: ImportRecord[], onImported?: () => void
): Promise<void> {
  box.innerHTML = `
    <div style="margin-bottom:16px"><strong style="font-size:1.05rem">Importing…</strong></div>
    <div id="iw-progress" style="font-size:.85rem;color:var(--muted)">0 / ${valid.length}</div>
  `;

  const failed: { label: string; error: string }[] = [];
  let success = 0;

  for (const rec of valid) {
    try {
      await config.saveRecord(rec.data);
      success++;
    } catch (err) {
      failed.push({ label: rec.label, error: err instanceof Error ? err.message : String(err) });
    }
    box.querySelector('#iw-progress')!.textContent = `${success + failed.length} / ${valid.length}`;
  }

  box.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px">
      <strong style="font-size:1.05rem">Import Complete</strong>
      <button id="iw-close" style="background:none;border:none;cursor:pointer;font-size:1.3rem;color:var(--muted);line-height:1">&times;</button>
    </div>

    <div style="display:flex;gap:16px;margin-bottom:14px;font-size:.9rem">
      <span style="color:#059669;font-weight:600">${success} created</span>
      ${failed.length ? `<span style="color:#DC2626;font-weight:600">${failed.length} failed</span>` : ''}
    </div>

    ${failed.length ? `
      <div style="max-height:260px;overflow-y:auto;border:1px solid var(--border);border-radius:8px;margin-bottom:16px">
        <table class="data-table" style="font-size:.85rem;width:100%">
          <thead><tr><th>Row</th><th>Error</th></tr></thead>
          <tbody>${failed.map(f => `<tr><td>${escHtml(f.label)}</td><td style="color:#DC2626">${escHtml(f.error)}</td></tr>`).join('')}</tbody>
        </table>
      </div>` : ''}

    <div style="display:flex;justify-content:flex-end">
      <button id="iw-done" class="btn btn-primary">Done</button>
    </div>
  `;

  const done = () => { overlay.remove(); if (success > 0) onImported?.(); };
  box.querySelector('#iw-close')!.addEventListener('click', done);
  box.querySelector('#iw-done')!.addEventListener('click', done);
}

function escHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
