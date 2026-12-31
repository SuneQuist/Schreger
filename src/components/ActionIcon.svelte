<script lang="ts">
  let { name }: {
    name: 'play' | 'pause' | 'stop' | 'loop' | 'record' | 'voice' | 'add' | 'remove' | 'previous' | 'next';
  } = $props();
</script>

<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" focusable="false">
  {#if name === 'pause'}
    <path d="M3.5 2.5h3v11h-3zM9.5 2.5h3v11h-3z"/>
  {:else if name === 'stop'}
    <rect x="3" y="3" width="10" height="10" rx="1"/>
  {:else if name === 'record' || name === 'voice'}
    <circle cx="8" cy="8" r="4.5" fill={name === 'voice' ? '#e26060' : 'currentColor'}/>
  {:else if name === 'loop'}
    <path d="M13 5a5.8 5.8 0 1 0 .4 5.2M13.5 1.8v4h-4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
  {:else if name === 'add' || name === 'remove'}
    <path d={name === 'add' ? 'M8 3v10M3 8h10' : 'M3 8h10'} stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>
  {:else}
    <path d={name === 'previous' ? 'M12 2.5 2.5 8 12 13.5z' : 'M4 2.5 13.5 8 4 13.5z'}/>
  {/if}
</svg>
