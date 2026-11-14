<script>
  // Day Close: count the cash, compare with what the app expects, check the
  // digital total against the Fonepay / bank statement, and save.
  // Needs internet (the server works out the app's figures itself).
  // One close per shop per day; closing again replaces it.
  import { onMount } from 'svelte';
  import { loadDay, saveDayClose } from '../lib/day.js';
  import { today, money } from '../lib/entries.js';
  import Icon from '../components/Icon.svelte';

  let { onBack } = $props();

  const date = today();
  let d = $state(null);
  let opening = $state('');
  let counted = $state('');
  let statement = $state('');
  let note = $state('');
  let loading = $state(true);
  let busy = $state(false);
  let error = $state('');
  let done = $state(null);

  const num = (v) => (String(v).trim() === '' ? null : Number(v));
  const expected = $derived(d ? (num(opening) ?? 0) + Number(d.cash_in) - Number(d.cash_out) : 0);
  const cashDiff = $derived(num(counted) == null ? null : Math.round((num(counted) - expected) * 100) / 100);
  const digDiff  = $derived(num(statement) == null || !d ? null
                           : Math.round((num(statement) - Number(d.digital_in)) * 100) / 100);
  const mismatch = $derived((cashDiff != null && Math.abs(cashDiff) >= 0.005)
                            || (digDiff != null && Math.abs(digDiff) >= 0.005));

  onMount(async () => {
    try {
      d = await loadDay(date);
      if (d.localOnly) {
        error = 'Day Close needs internet. Connect and open it again.';
      } else {
        const c = d.close;
        opening = String(Number(c?.opening_cash ?? d.opening_suggested ?? 0));
        if (c) {
          counted = String(Number(c.counted_cash));
          statement = c.digital_statement != null ? String(Number(c.digital_statement)) : '';
          note = c.note ?? '';
        }
      }
    } catch (e) {
      error = e.message;
    } finally {
      loading = false;
    }
  });

  const diffText = (v) => v == null ? '' : Math.abs(v) < 0.005 ? 'Matches' : (v < 0 ? 'Short Rs ' : 'Extra Rs ') + money(Math.abs(v));

  async function save() {
    error = '';
    if (num(counted) == null || num(counted) < 0) return (error = 'Enter the cash you counted.');
    if (mismatch && !note.trim()) return (error = 'The figures do not match. Write a short note saying why.');
    busy = true;
    try {
      done = await saveDayClose({
        close_date: date,
        opening_cash: num(opening) ?? 0,
        counted_cash: num(counted),
        digital_statement: num(statement),
        note: note.trim() || null
      });
    } catch (e) {
      error = e.message;
    } finally {
      busy = false;
    }
  }
</script>

<main class="screen with-footer">
  <header class="topbar">
    <button class="icon-btn" type="button" onclick={onBack} aria-label="Back"><Icon name="back" size={24} /></button>
    <h2>Day Close</h2>
    <span style="width:44px"></span>
  </header>

  {#if loading}<p class="empty">Loading...</p>{/if}
  {#if error}<p class="msg error">{error}</p>{/if}

  {#if done}
    <section class="card">
      <p class="msg ok">Day closed. {done.times_closed > 1 ? `(closed ${done.times_closed} times today; this one counts)` : ''}</p>
      <div class="row"><span>Expected cash</span><strong>Rs {money(done.expected_cash)}</strong></div>
      <div class="row"><span>Counted cash</span><strong>Rs {money(done.counted_cash)}</strong></div>
      <div class="row"><span>Cash</span><strong class:neg={Number(done.cash_diff) < 0}>{diffText(Number(done.cash_diff))}</strong></div>
      {#if done.digital_statement != null}
        <div class="row"><span>Digital</span><strong class:neg={Number(done.digital_diff) < 0}>{diffText(Number(done.digital_diff))}</strong></div>
      {/if}
      <button class="primary wide" type="button" onclick={onBack}>Done</button>
    </section>
  {:else if d && !d.localOnly}
    {#if d.close}
      <p class="msg warn">Already closed today by {d.close.closed_by}. Saving again replaces it.</p>
    {/if}

    <section class="card">
      <h3>Cash</h3>
      <label>Opening cash (in the drawer this morning)
        <input inputmode="decimal" bind:value={opening} />
      </label>
      <div class="row"><span>+ Cash in (sales, receipts)</span><strong>Rs {money(d.cash_in)}</strong></div>
      <div class="row"><span>− Cash out (expenses, payments)</span><strong>Rs {money(d.cash_out)}</strong></div>
      <div class="row total"><span>Expected in drawer</span><strong>Rs {money(expected)}</strong></div>
      <label>Cash counted now
        <input inputmode="decimal" bind:value={counted} placeholder="Count the notes" />
      </label>
      {#if cashDiff != null}
        <p class="diff" class:ok={Math.abs(cashDiff) < 0.005} class:bad={Math.abs(cashDiff) >= 0.005}>{diffText(cashDiff)}</p>
      {/if}
    </section>

    <section class="card">
      <h3>Digital (Fonepay / QR)</h3>
      <div class="row"><span>Received in the app</span><strong>Rs {money(d.digital_in)}</strong></div>
      <label>Total on Fonepay / bank statement <small class="muted">(optional)</small>
        <input inputmode="decimal" bind:value={statement} placeholder="From the Fonepay app" />
      </label>
      {#if digDiff != null}
        <p class="diff" class:ok={Math.abs(digDiff) < 0.005} class:bad={Math.abs(digDiff) >= 0.005}>{diffText(digDiff)}</p>
      {/if}
    </section>

    {#if d.waiting}
      <p class="msg warn">{d.waiting} entr{d.waiting === 1 ? 'y is' : 'ies are'} still waiting for review in SiddhiGL Online.</p>
    {/if}

    <label class="note">Note {#if mismatch}<small class="muted">(required: say why it does not match)</small>{/if}
      <input bind:value={note} maxlength="300" placeholder="e.g. Rs 50 given as change from own pocket" />
    </label>

    <footer class="footer">
      <div>
        <div class="muted small">Cash difference</div>
        <div class="total" class:neg={cashDiff != null && cashDiff < 0}>{cashDiff == null ? '—' : 'Rs ' + money(cashDiff)}</div>
      </div>
      <button class="primary" type="button" onclick={save} disabled={busy}>{d.close ? 'Close again' : 'Close day'}</button>
    </footer>
  {/if}
</main>

<style>
  .card { background: var(--card); border: 1px solid var(--line); border-radius: 14px; padding: 12px 14px; margin-bottom: 12px; display: flex; flex-direction: column; gap: 8px; }
  h3 { margin: 0; font-size: 16px; }
  .row { display: flex; justify-content: space-between; gap: 10px; font-size: 15px; }
  .row.total { border-top: 1px solid var(--line); padding-top: 8px; }
  .diff { margin: 0; font-weight: 700; font-size: 16px; }
  .diff.ok { color: var(--brand); }
  .diff.bad, .neg { color: var(--error); }
  .note { margin-bottom: 12px; }
  .wide { width: 100%; }
</style>
