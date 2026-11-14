/**
 * views/help.ts — "Help → User Manual" screen.
 * Shows the customer user manual (public/help/operator-manual.html) inside the app.
 *
 * Deep link to one section: #help?t=t6  (t1..t6 are the task anchors in the manual).
 * Later, a "?" button on a screen can simply link to e.g. #help?t=t3.
 *
 * Only customer-facing pages belong in public/help. Internal support docs
 * (doc/2, 3, 4, 9, 10) must never be copied there: anything in public/ can be
 * opened by anyone who knows the address.
 */

const MANUAL = '/help/operator-manual.html';

export async function init(el: HTMLElement): Promise<void> {
  const params  = new URLSearchParams(window.location.hash.split('?')[1] ?? '');
  const section = (params.get('t') ?? '').replace(/[^\w-]/g, '');
  const src     = MANUAL + (section ? `#${section}` : '');

  el.innerHTML = `
    <div class="page-header" style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
      <span class="page-title">User Manual</span>
      <div style="display:flex;gap:8px">
        <button id="help-print" class="btn btn-secondary" style="font-size:.85rem">Print</button>
        <a id="help-open" class="btn btn-secondary" style="font-size:.85rem" href="${src}" target="_blank" rel="noopener">Open in new tab</a>
      </div>
    </div>
    <iframe id="help-frame" src="${src}" title="SiddhiGL user manual"
      style="width:100%;height:calc(100vh - 130px);min-height:420px;border:1px solid var(--border);
             border-radius:8px;background:#fff;display:block"></iframe>
  `;

  const frame = el.querySelector<HTMLIFrameElement>('#help-frame')!;
  el.querySelector<HTMLButtonElement>('#help-print')!.addEventListener('click', () => {
    try { frame.contentWindow?.focus(); frame.contentWindow?.print(); }
    catch { window.open(src, '_blank', 'noopener'); }
  });
}
