<script lang="ts">
  import type { StringExcitation, ModalFrame } from '../audio/string-probe';
  import { noteName } from '../core/instruments';
  import { formatNumber as fmt } from '../ui/numbers';

  let { attacks }: { attacks: StringExcitation[] } = $props();
  let open = $state(false);
  let attack = $state(0);
  let tracked = $state(1);
  let cursor = $state(0);
  const index = $derived(Math.min(attack, attacks.length - 1));
  const strike = $derived(attacks[index]);
  const modes = $derived(strike.partials);
  const data = $derived(strike.diagnostics);
  const contact = $derived(data?.contact);
  const total = $derived(data?.initialEnergy ?? modes.reduce((sum,m) => sum + m.energy, 0));
  const omitted = $derived.by(() => {
    const gaps: string[] = [];
    let prior = 0;
    for (const {n} of modes) {
      if (n > prior + 1) gaps.push(n === prior + 2 ? String(n - 1) : (prior + 1) + '–' + (n - 1));
      prior = n;
    }
    return gaps;
  });
  const selected = $derived(Math.max(0, modes.findIndex(m => m.n === tracked)));
  const mode = $derived(modes[selected]);
  const frames = $derived(data?.frames ?? []);
  const end = $derived(frames.at(-1)?.ms ?? 0);
  const point = $derived.by(() => {
    // The snapshots are denser near the attack. Keep the time control
    // linear and find the nearest observation instead of interpolating.
    let i = 0;
    while (i+1 < frames.length && (frames[i].ms + frames[i+1].ms) / 2 <= cursor) i++;
    return i;
  });
  const frame = $derived(frames[point]);

  // Keep tiny positive shares visible without suggesting a missing mode.
  function precise(value: number) {
    return value !== 0 && Math.abs(value) < .01 ? value.toExponential(2) : fmt(value);
  }
  function share(energy: number | undefined) {
    return total && energy !== undefined ? precise(100 * energy / total) + '%' : '—';
  }
  function level(energy: number) {
    return total ? (energy > 0 ? fmt(10 * Math.log10(energy / total)) : '−∞') + ' dB' : '—';
  }
  function stepFrame(event: KeyboardEvent) {
    const direction = ['ArrowLeft','ArrowDown'].includes(event.key) ? -1 :
      ['ArrowRight','ArrowUp'].includes(event.key) ? 1 : 0;
    if (!direction) return;
    event.preventDefault();
    cursor = frames[point + direction]?.ms ?? frame.ms;
  }
  function curve(rows: ModalFrame[], channel: 'actual'|'free', i: number) {
    return rows.map((row, k) => {
      const ordinate = -10 * Math.log10(row[channel][i] / total);
      const y = Math.max(0, Math.min(120, ordinate));
      return (k ? 'L' : 'M') + (640 * row.ms / end) + ' ' + y;
    }).join(' ');
  }
</script>

<details bind:open>
  <summary>String excitation · {strike.modes} modes · {strike.impacts} fret contacts</summary>
  {#if open}
    {#if attacks.length > 1}
      <label>String attack
        <select value={index} onchange={event => { attack = +event.currentTarget.value; cursor = 0; }}>
          {#each attacks as a, i}
            <option value={i}>{i+1} · {noteName(a.key)} · {a.gesture} · {noteName(a.open)} string · fret {a.fret}{a.course?' · partner '+a.course:''}</option>
          {/each}
        </select>
      </label>
    {/if}
    <div class="summary">
      <strong>{strike.gesture} · {strike.evolving?'Evolving':'Classic'}{data?.quality?' · '+data.quality:''} · {noteName(strike.open)} string · fret {strike.fret} · velocity {strike.velocity}</strong>
      <small>Strike at {fmt(strike.position*100)}% of the sounding length · rise constant {fmt(strike.riseMs)} ms</small>
      <small>Highest mode {fmt(strike.highestHz)} Hz{data?.bandwidthHz?' · 95% of the initial energy at or below '+fmt(data.bandwidthHz)+' Hz':''}</small>
      {#if data}
        <small>{strike.modes} active at onset · {data.allocated - strike.modes} cut by the {fmt(data.aliasLimitHz)} Hz alias guard ·
          {(modes.at(-1)?.n ?? 0) - modes.length} omitted within the active range{omitted.length?' ('+omitted.join(', ')+')':''}</small>
        {#if omitted.length}<small>Classic spaces the top three modes apart. Enable Evolving harmonics in Strings to fill the gaps.</small>{/if}
      {/if}
    </div>

    <details>
      <summary>Motion and fret contact · {strike.frets ? (strike.impacts ? strike.impacts+' contacts' : 'no contact') : 'off'}</summary>
      <small>Displacement and velocity use relative coordinates × 1,000. Negative displacement points away from the frets. The model has no millimetre calibration.</small>
      <small>First mode at onset · displacement {precise(strike.displacement*1000)} · velocity {precise(strike.speed*1000)}</small>
      {#if data}
        <small>Estimated peak initial displacement {precise(data.peakDisplacement*1000)} · peak speed at the strike point {precise(data.peakVelocity*1000)}</small>
      {/if}
      {#if !strike.frets}
        {#if data?.fretEnabled && data.impact === 0}
          <small>Fret impact is zero. Raise it to allow a reaction.</small>
        {:else}
          <small>Dynamic fret contact is disabled.{strike.evolving ? '' : ' Classic can still add buzz without changing the string motion.'}</small>
        {/if}
      {:else if contact}
        {#if !contact.points.length}
          <small>No higher fret remains on the modelled neck.</small>
        {:else}
          {#if contact.firstMs !== undefined}
            <strong>First contact {fmt(contact.firstMs)} ms after onset · peak impulse {precise(contact.maxImpulse*1000)} in relative units × 1,000</strong>
            <small>Contact totals relative to initial energy · transferred between modes {share(contact.transferred)} · dissipated {share(contact.dissipated)} · still stored {share(contact.stored)}. Repeated transfers can exceed 100%.</small>
          {:else}
            <strong>No contact. Excursion towards the frets stayed within clearance at the tested points.</strong>
          {/if}
          <small>{strike.evolving?'Fret positions are measured from the bridge.':'Classic tests one effective point.'} A negative gap means compression during contact.</small>
          <div class="scroll">
            <table aria-label="Fret clearances">
              <thead><tr><th>Position</th><th>Clearance</th><th>Max travel</th><th>Min gap</th><th>Hits</th></tr></thead>
              <tbody>
                {#each contact.points as p}
                  <tr><th scope="row">{#if strike.evolving}Fret {strike.fret - Math.round(12 * Math.log2(p.position))} · {/if}{fmt(p.position*100)}%</th><td>{precise(p.clearance*1000)}</td><td>{precise(p.maxDisplacement*1000)}</td><td>{precise(p.minGap*1000)}</td><td>{p.impacts}</td></tr>
                {/each}
              </tbody>
            </table>
          </div>
        {/if}
      {/if}
    </details>

    {#if mode && frame && end > 0 && total > 0}
      <section aria-label="Physical mode tracking">
        <label>Track physical mode
          <select value={mode.n} onchange={event => tracked = +event.currentTarget.value}>
            {#each modes as m}<option value={m.n}>Mode {m.n} · {fmt(m.hz)} Hz at onset</option>{/each}
          </select>
        </label>
        <div class="row"><strong>String · {level(frame.actual[selected])}</strong><span>Free · {level(frame.free[selected])}</span></div>
        <svg role="img" aria-label={'Mode '+mode.n+' energy over time'} viewBox="0 0 640 120" preserveAspectRatio="none">
          <path d="M0 30H640M0 60H640M0 90H640" stroke="#424242" />
          <path d={curve(frames,'actual',selected)} fill="none" stroke="#89d9ca" stroke-width="2" vector-effect="non-scaling-stroke" />
          <path d={curve(frames,'free',selected)} fill="none" stroke="#ebbd7a" stroke-dasharray="5 3" stroke-width="1.5" vector-effect="non-scaling-stroke" />
          <path d={'M'+640*frame.ms/end+' 0v120'} stroke="#eee" stroke-dasharray="2" />
        </svg>
        <div class="row"><small>0 ms</small><small>0 to −120 dB</small><small>{fmt(end)} ms</small></div>
        <input type="range" min="0" max={end} step="any" value={frame.ms} aria-label="Physical mode time" aria-valuetext={fmt(frame.ms)+' ms'}
          onkeydown={stepFrame} oninput={event => cursor = event.currentTarget.valueAsNumber} />
        <small>{fmt(frame.ms)} ms · mode {mode.n} · {selected < frame.active ? fmt(mode.hz*frame.fundamental/frames[0].fundamental)+' Hz' : 'above the alias guard'} · ideal {fmt(mode.n*frame.fundamental)} Hz</small>
        <small>Sampled directly from this string before pickup and gain. Levels use the total initial modal energy as 0 dB. The dashed free trace excludes fret and bridge interaction after onset. Track partial below measures audio on an ideal grid.</small>
      </section>
    {/if}

    <small>Mode energy uses squared frequency-scaled displacement and velocity. All shares refer to the total at onset.
      {#if contact?.before.length}Before and after include all changes during the first contact interval.{/if}
      Loss is the initial amplitude decay rate.
      {#if strike.spatial}
        The pickup senses {data?.velocityPickup ? 'velocity' : 'the displacement coordinate'}. Negative weights invert phase.
      {:else}
        Pickup weighting is built into the initial state.
      {/if}</small>
    <div class="scroll">
      <table aria-label="Initial string modes">
        <thead><tr><th>Mode</th><th>Actual Hz</th><th>Ideal Hz</th><th>Initial</th>
          {#if contact?.before.length}<th>Before</th><th>After</th>{/if}
          <th>Loss / s</th><th>Pickup</th></tr></thead>
        <tbody>
          {#each modes as m, i}
            <tr class={i===selected?'chosen':''}>
              <th scope="row">{m.n}</th><td>{fmt(m.hz)}</td><td>{fmt(modes[0].hz*m.n)}</td><td>{share(m.energy)}</td>
              {#if contact?.before.length}<td>{share(contact.before[i])}</td><td>{share(contact.after[i])}</td>{/if}
              <td>{fmt(m.loss)}</td><td>{strike.spatial?precise(m.weight):'—'}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
</details>

<style>
  details,section,label,.summary{display:grid;min-width:0;gap:7px;grid-template-columns:minmax(0,1fr)}
  details{background:#282828;border:1px solid #434343;padding:0 10px 9px;overflow-wrap:anywhere}
  details[open]>*+*{margin-top:8px}
  summary{cursor:pointer;padding-top:10px;color:#ddd}
  section{padding:9px;background:#222;border:1px solid #414141}
  .summary{border-left:2px solid #89d9ca;padding-left:9px;gap:4px}
  strong{color:#89d9ca;font-weight:500}
  small{display:block;color:#c8c8c8;font-size:12px;line-height:1.5}
  .row{display:flex;flex-wrap:wrap;gap:6px;justify-content:space-between;color:#ebbd7a}
  select,input{font-size:13px;width:100%;max-width:100%;min-width:0;min-height:32px}
  input{accent-color:#7ec2b8;margin:0;min-height:20px}
  svg{display:block;width:100%;height:100px;background:#1a1b1b}
  .scroll{overflow:auto;min-width:0;max-height:230px}
  @media(max-width:500px){details,section{padding-inline:6px}th,td{padding-inline:4px}}
  table{width:100%;border-collapse:collapse;font-size:12px;white-space:nowrap}
  th,td{font-weight:400;text-align:right;padding:6px;border-bottom:1px solid #444}
  th{color:#ddd;background:#292929}
  th:first-child{position:sticky;left:0}
  thead{position:sticky;top:0;z-index:1}
  .chosen,.chosen th{background:#354a50;color:#b9f4f3}
</style>
