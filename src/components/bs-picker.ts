/**
 * bs-picker.ts — the ONE shared Bikram Sambat (BS) calendar for SiddhiGL.
 *
 * Every date on every screen goes through this file, so all dates look and
 * work the same. The database still receives the English (AD) date exactly
 * as before — this is a display / entry layer only.
 *
 * ── Three ways to use it ─────────────────────────────────────────────────────
 *
 * 1. Automatic (nothing to do)
 *    Any <input type="date"> on any screen is turned into a BS date field by
 *    main.ts: BS box + calendar button + small AD date. The original AD input
 *    stays in the page (hidden) and keeps its id, value, 'change' events and
 *    disabled state, so existing screen code keeps working unchanged.
 *    Opt out with  data-ad-only  (used for expiry dates, which stay English).
 *
 * 2. Screens that already have their own BS text box next to an AD box
 *    Add  data-bs-for="<id of the AD input>"  on the BS text box. The calendar
 *    button is added to that BS box; the AD box is left as it is.
 *    Add  data-bs-click  too if clicking the BS box should open the calendar.
 *    A BS box with no AD partner uses  data-bs-for=""  (add  data-bs-sep="/"
 *    if that box stores dates as YYYY/MM/DD).
 *
 * 3. Call the calendar yourself from any form
 *      import { openBsCalendar } from '../components/bs-picker';
 *      openBsCalendar(buttonEl, { value: '2026-11-27', onPick: iso => { ... } });
 *    or turn one input into a BS field yourself:
 *      attachBsDate(inputEl);
 */

import {
  isoToBs, bsToIso, todayNep,
  daysInBsMonth, bsMonthStartDow, MONTH_NAMES, bsYearRange,
} from '../lib/bs-calendar';

// ── Small helpers ─────────────────────────────────────────────────────────────

const pad2 = (n: number) => String(n).padStart(2, '0');

/** ISO 'YYYY-MM-DD' → BS display 'YYYY-MM-DD' ('' if not convertible). */
export function isoToBsText(iso: string): string {
  if (!iso) return '';
  const bs = isoToBs(iso);
  return bs ? bs.replace(/\//g, '-') : '';
}

/**
 * BS text typed by a user → ISO. Accepts 2083-08-11, 2083/08/11, 2083.8.11,
 * 2083-8-1. Returns null when it is not a real BS date.
 */
export function bsTextToIso(text: string): string | null {
  const m = text.trim().match(/^(\d{4})\D(\d{1,2})\D(\d{1,2})$/);
  if (!m) return null;
  return bsToIso(`${m[1]}/${pad2(Number(m[2]))}/${pad2(Number(m[3]))}`);
}

// ── The calendar popup (one at a time on the page) ───────────────────────────

export interface BsCalendarOptions {
  /** Currently selected date, ISO 'YYYY-MM-DD' (optional). */
  value?: string;
  /** Called with the picked date as ISO 'YYYY-MM-DD'. */
  onPick: (iso: string) => void;
  /** Called when the popup closes without a pick (optional). */
  onClose?: () => void;
}

let _popup: HTMLElement | null = null;
let _closeCb: (() => void) | null = null;

export function closeBsCalendar(): void {
  if (!_popup) return;
  _popup.remove();
  _popup = null;
  document.removeEventListener('mousedown', onDocDown, true);
  document.removeEventListener('keydown', onDocKey, true);
  window.removeEventListener('resize', closeBsCalendar);
  const cb = _closeCb;
  _closeCb = null;
  cb?.();
}

function onDocDown(e: MouseEvent): void {
  if (_popup && !_popup.contains(e.target as Node)) closeBsCalendar();
}
function onDocKey(e: KeyboardEvent): void {
  if (e.key === 'Escape') { e.stopPropagation(); closeBsCalendar(); }
}

/** Open the BS calendar under `anchor`. Can be called from any form. */
export function openBsCalendar(anchor: HTMLElement, opts: BsCalendarOptions): void {
  closeBsCalendar();

  const selBs = opts.value ? isoToBs(opts.value) : null;
  const start = (selBs ?? todayNep()).split('/').map(Number);
  let viewY = start[0] || 2083;
  let viewM = start[1] || 1;
  const [sy, sm, sd] = (selBs ?? '').split('/').map(Number);
  const [ty, tm, td] = todayNep().split('/').map(Number);
  const range = bsYearRange();

  const pop = document.createElement('div');
  pop.className = 'bsp-popup';
  pop.setAttribute('role', 'dialog');
  _popup = pop;
  _closeCb = opts.onClose ?? null;

  function render(): void {
    const days = daysInBsMonth(viewY, viewM);
    const dow  = bsMonthStartDow(viewY, viewM);
    let cells = '';
    for (let i = 0; i < dow; i++) cells += '<span></span>';
    for (let d = 1; d <= days; d++) {
      const cls = ['bsp-day'];
      if (viewY === sy && viewM === sm && d === sd) cls.push('selected');
      if (viewY === ty && viewM === tm && d === td) cls.push('today');
      cells += `<button type="button" class="${cls.join(' ')}" data-day="${d}">${d}</button>`;
    }
    const years = [];
    for (let y = range.min; y <= range.max; y++) {
      years.push(`<option value="${y}"${y === viewY ? ' selected' : ''}>${y}</option>`);
    }
    pop.innerHTML = `
      <div class="bsp-header">
        <button type="button" class="bsp-nav" data-d="-1" title="Previous month">&#8249;</button>
        <span class="bsp-title">
          <select class="bsp-sel bsp-month">${MONTH_NAMES.map((n, i) =>
            `<option value="${i + 1}"${i + 1 === viewM ? ' selected' : ''}>${n}</option>`).join('')}</select>
          <select class="bsp-sel bsp-year">${years.join('')}</select>
        </span>
        <button type="button" class="bsp-nav" data-d="1" title="Next month">&#8250;</button>
      </div>
      <div class="bsp-dow">${['Su','Mo','Tu','We','Th','Fr','Sa'].map(d => `<span>${d}</span>`).join('')}</div>
      <div class="bsp-grid">${cells}</div>
      <div class="bsp-foot"><button type="button" class="bsp-today">Today</button></div>`;
  }

  function pick(y: number, m: number, d: number): void {
    const iso = bsToIso(`${y}/${pad2(m)}/${pad2(d)}`);
    if (!iso) return;
    _closeCb = null;          // a pick is not a "close without pick"
    closeBsCalendar();
    opts.onPick(iso);
  }

  pop.addEventListener('mousedown', e => e.stopPropagation());
  pop.addEventListener('click', e => {
    const t = e.target as HTMLElement;
    const nav = t.closest<HTMLElement>('.bsp-nav');
    if (nav) {
      viewM += Number(nav.dataset['d']);
      if (viewM < 1)  { viewM = 12; viewY--; }
      if (viewM > 12) { viewM = 1;  viewY++; }
      if (viewY < range.min) { viewY = range.min; viewM = 1; }
      if (viewY > range.max) { viewY = range.max; viewM = 12; }
      render();
      return;
    }
    const day = t.closest<HTMLElement>('.bsp-day');
    if (day) { pick(viewY, viewM, Number(day.dataset['day'])); return; }
    if (t.closest('.bsp-today')) pick(ty!, tm!, td!);
  });
  pop.addEventListener('change', e => {
    const t = e.target as HTMLSelectElement;
    if (t.classList.contains('bsp-month')) viewM = Number(t.value);
    if (t.classList.contains('bsp-year'))  viewY = Number(t.value);
    render();
  });

  render();
  document.body.appendChild(pop);

  // Position under the anchor; flip above / shift left if it would go off-screen.
  const r  = anchor.getBoundingClientRect();
  const pw = pop.offsetWidth, ph = pop.offsetHeight;
  let top  = r.bottom + 4;
  let left = r.left;
  if (top + ph > window.innerHeight - 8) top = Math.max(8, r.top - ph - 4);
  if (left + pw > window.innerWidth - 8) left = Math.max(8, window.innerWidth - pw - 8);
  pop.style.top  = `${top}px`;
  pop.style.left = `${left}px`;

  document.addEventListener('mousedown', onDocDown, true);
  document.addEventListener('keydown', onDocKey, true);
  window.addEventListener('resize', closeBsCalendar);
}

// ── Calendar button ──────────────────────────────────────────────────────────

const CAL_SVG = `<svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor"
  stroke-width="1.6" aria-hidden="true"><rect x="3" y="4.5" width="14" height="12.5" rx="2"/>
  <path d="M3 8.5h14M7 2.5v4M13 2.5v4"/></svg>`;

function makeCalButton(): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'bsd-btn';
  b.title = 'Pick Nepali date (Alt+↓)';
  b.tabIndex = -1;
  b.innerHTML = CAL_SVG;
  return b;
}

function fire(el: HTMLElement, type: string): void {
  el.dispatchEvent(new Event(type, { bubbles: true }));
}

function flashInvalid(inp: HTMLInputElement): void {
  inp.classList.add('bsd-invalid');
  setTimeout(() => inp.classList.remove('bsd-invalid'), 1200);
}

function isCalKey(e: KeyboardEvent): boolean {
  return e.key === 'F4' || (e.altKey && e.key === 'ArrowDown');
}

// ── Mode 2: existing BS text box paired with an AD box ───────────────────────

/** Add the shared calendar button to a screen's own BS text box. */
export function attachBsCalendarButton(bsInput: HTMLInputElement, adInput?: HTMLInputElement | null): void {
  if (bsInput.dataset['bsDone']) return;
  bsInput.dataset['bsDone'] = '1';
  if (adInput) adInput.dataset['bsDone'] = '1';

  const wrap = document.createElement('span');
  wrap.className = 'bsd-wrap bsd-pair';
  const w = bsInput.style.width;
  if (w && w.endsWith('px')) bsInput.style.width = `${parseFloat(w) + 24}px`;   // room for the button
  else if (w) { wrap.style.width = w; bsInput.style.width = '100%'; }
  bsInput.parentNode!.insertBefore(wrap, bsInput);
  wrap.appendChild(bsInput);
  const btn = makeCalButton();
  wrap.appendChild(btn);

  const syncDisabled = () => { btn.disabled = bsInput.disabled || bsInput.readOnly; };
  syncDisabled();
  new MutationObserver(syncDisabled).observe(bsInput, { attributes: true, attributeFilter: ['disabled', 'readonly'] });

  const open = () => {
    if (btn.disabled) return;
    const cur = bsTextToIso(bsInput.value) ?? (adInput?.value || '');
    openBsCalendar(wrap, {
      value: cur,
      onPick: iso => {
        const txt = isoToBsText(iso);
        bsInput.value = bsInput.dataset['bsSep'] === '/' ? txt.replace(/-/g, '/') : txt;
        if (adInput) { adInput.value = iso; fire(adInput, 'input'); fire(adInput, 'change'); }
        fire(bsInput, 'input');
        fire(bsInput, 'change');
        bsInput.focus();
      },
    });
  };
  btn.addEventListener('click', e => { e.preventDefault(); open(); });
  if (bsInput.hasAttribute('data-bs-click')) bsInput.addEventListener('click', open);
  bsInput.addEventListener('keydown', e => { if (isCalKey(e)) { e.preventDefault(); open(); } });
}

// ── Mode 1: an AD <input type="date"> becomes a BS field ─────────────────────

const nativeValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!;

/** Turn an <input type="date"> into a BS date field (BS box + calendar + AD text). */
export function attachBsDate(ad: HTMLInputElement): void {
  if (ad.dataset['bsDone'] || ad.type !== 'date') return;
  ad.dataset['bsDone'] = '1';

  const wrap = document.createElement('span');
  wrap.className = 'bsd-wrap';
  if (ad.style.width) wrap.style.width = ad.style.width;

  const bs = document.createElement('input');
  bs.type = 'text';
  bs.className = 'bsd-bs';   // never copy the AD input's classes: screens query rows by them
  bs.style.cssText = ad.style.cssText;
  bs.style.width = '';
  bs.placeholder = 'YYYY-MM-DD';
  bs.autocomplete = 'off';
  bs.inputMode = 'numeric';
  bs.maxLength = 10;
  bs.setAttribute('aria-label', (ad.getAttribute('aria-label') || 'Date') + ' (BS)');

  const btn = makeCalButton();
  const adTxt = document.createElement('span');
  adTxt.className = 'bsd-ad';

  const box = document.createElement('span');
  box.className = 'bsd-box';
  box.append(bs, btn);
  ad.parentNode!.insertBefore(wrap, ad);
  wrap.append(box, adTxt, ad);
  ad.style.display = 'none';
  ad.tabIndex = -1;

  // Labels that pointed at the AD input now point at the BS box.
  if (ad.id) {
    bs.id = `${ad.id}__bs`;
    document.querySelectorAll<HTMLLabelElement>(`label[for="${CSS.escape(ad.id)}"]`)
      .forEach(l => { l.htmlFor = bs.id; });
  }

  const showFromAd = () => {
    const iso = nativeValue.get!.call(ad) as string;
    bs.value = isoToBsText(iso);
    adTxt.textContent = iso ? `AD ${iso}` : '';
    bs.title = iso ? `AD ${iso}` : 'Type BS date (YYYY-MM-DD) or pick from the calendar';
  };

  // Keep the BS box in step when screen code sets  ad.value = '...'  directly.
  Object.defineProperty(ad, 'value', {
    configurable: true,
    get() { return nativeValue.get!.call(this); },
    set(v: string) { nativeValue.set!.call(this, v); showFromAd(); },
  });
  ad.addEventListener('change', showFromAd);
  ad.addEventListener('input', showFromAd);

  // Screen code that focuses the AD input now focuses the BS box.
  ad.focus = (o?: FocusOptions) => bs.focus(o);

  // Mirror disabled / readonly / required.
  const syncState = () => {
    bs.disabled = ad.disabled;
    bs.readOnly = ad.readOnly;
    bs.required = ad.required;
    btn.disabled = ad.disabled || ad.readOnly;
    wrap.classList.toggle('bsd-disabled', ad.disabled || ad.readOnly);
  };
  syncState();
  new MutationObserver(syncState).observe(ad, { attributes: true, attributeFilter: ['disabled', 'readonly', 'required'] });

  const commit = (iso: string) => {
    nativeValue.set!.call(ad, iso);
    showFromAd();
    fire(ad, 'input');
    fire(ad, 'change');
  };

  bs.addEventListener('change', () => {
    const txt = bs.value.trim();
    if (txt === '') { if (nativeValue.get!.call(ad)) commit(''); return; }
    const iso = bsTextToIso(txt);
    if (iso) { commit(iso); }
    else { flashInvalid(bs); showFromAd(); }
  });

  const open = () => {
    if (btn.disabled) return;
    openBsCalendar(box, {
      value: nativeValue.get!.call(ad) as string,
      onPick: iso => { commit(iso); bs.focus(); },
    });
  };
  btn.addEventListener('click', e => { e.preventDefault(); open(); });
  bs.addEventListener('keydown', e => {
    if (isCalKey(e)) { e.preventDefault(); open(); return; }
    // Screens that react to Enter on the date field still get it.
    if (e.key === 'Enter') {
      bs.dispatchEvent(new Event('change'));
      ad.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    }
  });

  showFromAd();
}

// ── Auto-enhance everything on the page ──────────────────────────────────────

/** Enhance all date fields under `root`. Safe to call repeatedly. */
export function enhanceDateInputs(root: ParentNode = document): void {
  root.querySelectorAll<HTMLInputElement>('input[data-bs-for]:not([data-bs-done])').forEach(bsIn => {
    const ad = document.getElementById(bsIn.dataset['bsFor']!) as HTMLInputElement | null;
    attachBsCalendarButton(bsIn, ad);
  });
  root.querySelectorAll<HTMLInputElement>('input[type="date"]:not([data-bs-done]):not([data-ad-only])')
    .forEach(attachBsDate);
}

let _observing = false;

/** Watch the whole page and enhance date fields as screens / rows / dialogs appear. */
export function startBsDateAutoEnhance(): void {
  if (_observing) return;
  _observing = true;
  let queued = false;
  const run = () => { queued = false; enhanceDateInputs(document); };
  new MutationObserver(() => {
    if (!queued) { queued = true; queueMicrotask(run); }
  }).observe(document.body, { childList: true, subtree: true });
  run();
}
