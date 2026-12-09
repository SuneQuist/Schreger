<script lang="ts">
  import { onMount } from 'svelte';
  import { PPQ } from '../core/project';
  import type { SectionPlacement } from '../core/arrangement';
  import { formatNumber } from '../ui/numbers';

  let { name, at, continuation, canContinue, onChoose, onClose }: {
    name: string;
    at: number;
    continuation: number;
    canContinue: boolean;
    onChoose: (mode: SectionPlacement) => void;
    onClose: () => void;
  } = $props();
  let dialog!: HTMLDialogElement;
  let preferred = $state<HTMLButtonElement>();
  onMount(() => { dialog.showModal(); preferred?.focus(); });
</script>

<dialog class="section-placement" aria-labelledby="section-placement-title" bind:this={dialog} onclose={onClose}>
  <h2 id="section-placement-title">Place {name}</h2>
  <p>Add a section at arrangement beat {formatNumber(at / PPQ + 1)}.</p>
  {#if canContinue}
    <p>Continue the previous section from source beat {formatNumber(continuation / PPQ + 1)}, or repeat the instrument from its beginning.</p>
  {:else}
    <p>The previous section reaches the end of the source notes. Start from the beginning to repeat the instrument.</p>
  {/if}
  <div class="placement-choices">
    {#if canContinue}
      <button class="primary" bind:this={preferred} onclick={() => onChoose('continue')}>Continue from beat {formatNumber(continuation / PPQ + 1)}</button>
      <button onclick={() => onChoose('restart')}>Start from beginning</button>
    {:else}
      <button class="primary" bind:this={preferred} onclick={() => onChoose('restart')}>Start from beginning</button>
    {/if}
    <button onclick={() => dialog.close()}>Cancel</button>
  </div>
</dialog>

<style>
  .section-placement { width: min(460px, calc(100vw - 32px)); padding: 22px; }
  h2 { margin-top: 0; }
  p { line-height: 1.5; }
  .placement-choices { display: flex; flex-wrap: wrap; gap: 8px; }
</style>
