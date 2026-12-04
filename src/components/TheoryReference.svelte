<script lang="ts">
  import { onMount } from 'svelte';
  import { parseTheory, searchTheory } from '../ui/theory';
  import fundamentals from '../theory/fundamentals.md?raw';
  import rhythm from '../theory/rhythm.md?raw';
  import scales from '../theory/scales.md?raw';
  import keys from '../theory/keys.md?raw';
  import chords from '../theory/chords.md?raw';
  import progressions from '../theory/progressions.md?raw';
  import melody from '../theory/melody.md?raw';
  import harmony from '../theory/harmony.md?raw';
  import composition from '../theory/composition.md?raw';
  import instrumentation from '../theory/instrumentation.md?raw';
  import notation from '../theory/notation.md?raw';

  let { onClose }: { onClose: () => void } = $props();

  const topics = [
    parseTheory('fundamentals', fundamentals, ['scales', 'chords', 'notation']),
    parseTheory('rhythm', rhythm, ['notation', 'composition']),
    parseTheory('scales', scales, ['fundamentals', 'keys', 'chords']),
    parseTheory('keys', keys, ['scales', 'progressions', 'notation']),
    parseTheory('chords', chords, ['fundamentals', 'scales', 'progressions', 'harmony']),
    parseTheory('progressions', progressions, ['keys', 'chords', 'melody', 'composition']),
    parseTheory('melody', melody, ['rhythm', 'scales', 'harmony']),
    parseTheory('harmony', harmony, ['chords', 'progressions', 'instrumentation']),
    parseTheory('composition', composition, ['rhythm', 'progressions', 'instrumentation']),
    parseTheory('instrumentation', instrumentation, ['fundamentals', 'chords', 'harmony']),
    parseTheory('notation', notation, ['fundamentals', 'rhythm', 'keys'])
  ];

  let dialog: HTMLDialogElement;
  let article: HTMLElement;
  let query = $state('');
  let selectedId = $state('fundamentals');
  let matches = $derived(searchTheory(topics, query));
  let selected = $derived(matches.find(topic => topic.id === selectedId) ?? matches[0]);

  onMount(() => dialog.showModal());

  function openTopic(id: string) {
    selectedId = id;
    if (!matches.some(topic => topic.id === id))
      query = '';

    if (article)
      article.scrollTop = 0;
  }
</script>

<dialog class="theory-reference" aria-labelledby="theory-title" bind:this={dialog} onclose={onClose}>
  <header class="theory-heading">
    <div class="panel-heading">
      <h2 id="theory-title">Music theory</h2>
      <button onclick={() => dialog.close()}>Close</button>
    </div>
    <p>A practical reference for composing, arranging and reading music.</p>
    <input type="search" bind:value={query} aria-label="Search music theory"
      placeholder="Search topics, terms or examples…" oninput={() => { if (article) article.scrollTop = 0; }} />
  </header>

  <div class="theory-body">
    <nav aria-label="Theory topics" class="theory-topics">
      {#each matches as topic (topic.id)}
        <button class:engaged={selected?.id === topic.id} aria-current={selected?.id === topic.id ? 'page' : undefined}
          onclick={() => openTopic(topic.id)}>{topic.title}</button>
      {:else}
        <p>No matching topics.</p>
      {/each}
    </nav>
    <article class="theory-article" bind:this={article} aria-label="Theory explanation">
      {#if selected}
        <h2>{selected.title}</h2>
        {#each selected.sections as section}
          <h3>{section.title}</h3>
          {#each section.paragraphs as paragraph}
            <p>{paragraph}</p>
          {/each}
        {/each}
        <h3>Related topics</h3>
        <div class="theory-related">
          {#each topics.filter(topic => selected.related.includes(topic.id)) as topic}
            <button onclick={() => openTopic(topic.id)}>{topic.title}</button>
          {/each}
        </div>
      {:else}
        <p>Try a broader search such as “chord”, “tempo” or “guitar”.</p>
      {/if}
    </article>
  </div>
</dialog>

<style>
  .theory-reference {
    width: min(940px, calc(100vw - 24px));
    max-height: min(800px, calc(100dvh - 24px));
    padding: 0;
    overflow: hidden;
    color: var(--text);
    background: var(--panel);
    border: 1px solid var(--control-line);
    border-radius: 3px;
  }

  .theory-reference[open] { display: flex; flex-direction: column; }
  .theory-reference::backdrop { background: #0008; }
  .theory-heading { padding: 12px 16px; border-bottom: 1px solid var(--line); }
  .theory-heading h2 { font-size: 16px; margin: 0; }
  .theory-heading p { color: var(--secondary-text); font-size: 12px; margin: 4px 0 10px; }
  .theory-heading input { width: 100%; }
  .theory-body { display: grid; grid-template-columns: 205px minmax(0, 1fr); min-height: 0; }
  .theory-topics { display: flex; flex-direction: column; gap: 4px; padding: 10px; overflow: auto; border-right: 1px solid var(--line); }
  .theory-topics button { text-align: left; white-space: normal; }
  .theory-topics p { font-size: 12px; color: var(--muted); }
  .theory-article { padding: 16px 22px 24px; overflow: auto; overscroll-behavior: contain; }
  .theory-article h2 { font-size: 20px; margin: 0 0 16px; }
  .theory-article h3 { font-size: 15px; color: var(--accent); margin: 18px 0 6px; }
  .theory-article p { color: var(--text); font-weight: 400; line-height: 1.65; white-space: pre-line; margin: 0 0 10px; }
  .theory-related { display: flex; flex-wrap: wrap; gap: 6px; }

  @media (max-width: 600px) and (orientation: portrait) {
    .theory-body { grid-template-columns: 1fr; grid-template-rows: auto minmax(0, 1fr); }
    .theory-topics { flex-direction: row; overflow-x: auto; border-right: 0; border-bottom: 1px solid var(--line); }
    .theory-topics button { flex: none; }
    .theory-article { padding: 12px; }
  }

  @media (max-height: 500px) {
    .theory-heading { padding: 6px 12px; }
    .theory-heading p { display: none; }
    .theory-article { padding: 10px 14px; }
  }
</style>
