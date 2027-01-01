<script lang="ts">
  import { interpretation } from '../core/intelligence';
  import type { Track } from '../core/project';

  let { track, onBalance, disabled, enhancement, onReview, onCompare, onInterpret, onEnhance }: {
    track: Track;
    onBalance: () => void;
    disabled: boolean;
    enhancement?: { disabled: boolean; status: string };
    onReview: () => void;
    onCompare: () => void;
    onInterpret: () => void;
    onEnhance: () => void;
  } = $props();

  const mode = $derived(interpretation(track));
  const style = $derived(mode[0].toUpperCase()+mode.slice(1));
  const id = $props.id();
</script>

<details class="composition-tools">
  <summary>Advanced tools</summary>
  <div class="tools">
    {@render tool('review','Reevaluate performance','Preview changes to dynamics, timing and touch.',onReview,disabled)}
    {@render tool('compare','Compare SoundFonts','Listen to this part on other presets.',onCompare,disabled)}
    {@render tool('style','Interpretation','Choose how Schreger plays the phrase.',onInterpret,disabled,style,'Interpretation · '+style)}
    {#if !track.instrument.isDrum}
      {@render tool('enhance','Enhance','Adjust the tone and response of this preset.',onEnhance,enhancement?.disabled??true,enhancement?.status,'Automatic SoundFont Enhancement')}
    {/if}
    {@render tool('balance','Balance arrangement','Measure and adjust individual faders.',onBalance,disabled)}
  </div>
</details>

{#snippet tool(kind:string,label:string,hint:string,action:()=>void,locked:boolean,status='',name=label)}
  <button type="button" aria-label={name} aria-describedby={id+kind} aria-haspopup="dialog" disabled={locked}
    onclick={action}>
    <svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor"
      stroke-linecap="round" stroke-linejoin="round" stroke-width="1.6">
      {#if kind==='review'||kind==='balance'}
        <path d="M3 16v-5m4.5 5V7m5 9V3m4.5 13V9"/>
      {:else if kind==='compare'}
        <path d="M2 5h10l-3-3m3 3L9 8m9 7H8l3 3m-3-3 3-3M2 12v5m3-7v7m10-7V3m3 4V3"/>
      {:else if kind==='style'}
        <path d="M2 9v2m4-6v10m4-13v16m4-12v8m4-6v4"/>
      {:else}
        <path d="M2 6h3m5 0h8M2 14h8m5 0h3"/><circle cx="7.5" cy="6" r="2.5"/><circle cx="12.5" cy="14" r="2.5"/>
      {/if}
    </svg>
    <span>
      <span class="label"><span>{label}</span>{#if status}<span class="tool-status">{status}</span>{/if}</span>
      <small id={id+kind}>{hint}</small>
    </span>
    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor"
      stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="m5 3 4 4-4 4"/></svg>
  </button>
{/snippet}

<style>
  details{border-top:1px solid var(--line);padding-top:5px}
  summary{cursor:pointer;line-height:36px;font-weight:600}
  small{display:block;color:var(--secondary-text);font-size:12px;line-height:1.35;margin-top:3px}
  .tools{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(258px,100%),1fr));gap:6px;padding:3px 0}
  .tools button{display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:10px;padding:10px;
    text-align:left;white-space:normal;overflow-wrap:anywhere;border-radius:4px;touch-action:manipulation}
  .tools button>svg{color:var(--secondary-text)}
  .label{display:flex;flex-wrap:wrap;align-items:center;gap:3px 8px;font-size:14px}
  .tool-status{border-inline-start:1px solid var(--control-line);padding-inline-start:8px;font-size:12px;font-weight:500;color:var(--secondary-text)}
  @media(max-height:400px){
    .tools{padding:6px;gap:4px}
    .tools button{padding-block:5px}
    small{margin-top:1px}
  }
</style>
