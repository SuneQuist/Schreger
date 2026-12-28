<script lang="ts">
  import { PPQ } from '../core/project';
  let { includeLong = false }: { includeLong?: boolean } = $props();
</script>

{#if includeLong}
  <option value={PPQ * 4}>1</option>
  <option value={PPQ * 2}>1/2</option>
{/if}
<option value={PPQ}>1/4</option>
<option value={PPQ / 2}>1/8</option>
<option value={PPQ / 4}>1/16</option>
<option value={PPQ / 8}>1/32</option>
<optgroup label="Triplets">
  <option value={PPQ / 3}>1/8T</option>
  <option value={PPQ / 6}>1/16T</option>
  <option value={PPQ / 12}>1/32T</option>
</optgroup>
