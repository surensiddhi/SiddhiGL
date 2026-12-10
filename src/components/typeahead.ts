/**
 * typeahead.ts — small "type, then pick from the list" box, shared by the
 * Locations, Stock Transfer and Outlet Count screens.
 *
 * Picking works by mouse, or by arrow keys + Enter. Leaving the box with text
 * that exactly matches one code (or a search with one result) picks it too,
 * so typing a code and pressing Tab works (the Item Ledger bug of 27 Nov).
 *
 * Usage:
 *   const ta = attachTypeahead(inputEl, {
 *     search: term => lookupData('items', term).then(r => r.rows),
 *     onPick: row => { ... },
 *   });
 *   ta.clear();
 */

export interface TaRow {
  value: string;
  label: string;
  row?:  Record<string, unknown>;
}

export interface TaOptions {
  search:  (term: string) => Promise<TaRow[]>;
  onPick:  (r: TaRow) => void;
  onClear?: () => void;
  /** text put in the box after a pick; default "value" */
  show?:   (r: TaRow) => string;
}

export interface Typeahead {
  clear(): void;
  set(r: TaRow | null): void;
  picked(): TaRow | null;
}

const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function attachTypeahead(input: HTMLInputElement, opt: TaOptions): Typeahead {
  input.autocomplete = 'off';
  const host = input.parentElement!;
  if (getComputedStyle(host).position === 'static') host.style.position = 'relative';

  const drop = document.createElement('div');
  drop.hidden = true;
  drop.style.cssText = `position:absolute;top:100%;left:0;right:0;z-index:200;background:var(--surface);
    border:1px solid var(--border);border-radius:5px;box-shadow:0 4px 14px rgba(0,0,0,.14);
    max-height:220px;overflow-y:auto`;
  host.appendChild(drop);

  let rows: TaRow[] = [];
  let active = -1;
  let picked: TaRow | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let seq = 0;

  const showText = (r: TaRow) => (opt.show ? opt.show(r) : r.value);

  function pick(r: TaRow): void {
    picked = r;
    input.value = showText(r);
    drop.hidden = true;
    opt.onPick(r);
  }

  function paint(): void {
    if (!rows.length) { drop.hidden = true; return; }
    drop.innerHTML = rows.map((r, i) => `
      <div data-i="${i}" style="padding:6px 10px;cursor:pointer;font-size:.82rem;border-bottom:1px solid var(--border);
           display:flex;gap:8px;align-items:center;${i === active ? 'background:var(--border)' : ''}">
        <span style="font-family:monospace;font-weight:600;flex-shrink:0">${esc(r.value)}</span>
        <span style="color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(r.label)}</span>
      </div>`).join('');
    drop.hidden = false;
    drop.querySelectorAll<HTMLElement>('[data-i]').forEach(d => {
      d.addEventListener('mousedown', (e) => { e.preventDefault(); pick(rows[Number(d.dataset['i'])]!); });
    });
  }

  async function run(term: string): Promise<void> {
    const my = ++seq;
    try {
      const res = await opt.search(term);
      if (my !== seq) return;                     // a newer search has started
      rows = res; active = rows.length ? 0 : -1;
      if (document.activeElement === input && !picked) paint();
    } catch { drop.hidden = true; }
  }

  input.addEventListener('input', () => {
    if (picked) { picked = null; opt.onClear?.(); }
    clearTimeout(timer);
    timer = setTimeout(() => run(input.value.trim()), 250);
  });
  input.addEventListener('focus', () => { if (!picked) run(input.value.trim()); });
  input.addEventListener('keydown', (e) => {
    if (drop.hidden || !rows.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(active + 1, rows.length - 1); paint(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(active - 1, 0); paint(); }
    else if (e.key === 'Enter') { e.preventDefault(); if (active >= 0) pick(rows[active]!); }
    else if (e.key === 'Escape') { drop.hidden = true; }
  });
  input.addEventListener('blur', () => {
    setTimeout(() => {
      drop.hidden = true;
      if (picked) return;
      const t = input.value.trim().toLowerCase();
      if (!t) return;
      const exact = rows.find(r => r.value.toLowerCase() === t);
      if (exact) pick(exact);
      else if (rows.length === 1) pick(rows[0]!);
    }, 150);
  });

  return {
    clear() { picked = null; rows = []; input.value = ''; drop.hidden = true; },
    set(r)  { picked = r; input.value = r ? showText(r) : ''; },
    picked() { return picked; },
  };
}
