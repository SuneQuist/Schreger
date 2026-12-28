<script lang="ts">
  import type { Snippet } from 'svelte';
  let { label, children }: { label: string; children: Snippet } = $props();
</script>

<details>
  <summary>{label}</summary>
  <div>{@render children()}</div>
</details>

<style>
  details { margin-top:10px; min-width:0; }
  summary { padding:10px 12px; font-size:13px; border:1px solid #414141; border-radius:0; }
  details[open] summary { background:#273338; border-color:#4c636c; color:#c8ecf5; }
  div { min-width:0; padding:10px 0 2px; }
</style>
