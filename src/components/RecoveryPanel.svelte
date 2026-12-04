<script lang="ts">
  import type { Backup } from '../core/recovery';

  let { backups, disabled, busy, canBackup, onRefresh, onBackup, onRestore }: {
    backups: Backup[];
    disabled: boolean;
    busy: boolean;
    canBackup: boolean;
    onRefresh: () => void;
    onBackup: () => void;
    onRestore: (backup: Backup) => void;
  } = $props();
</script>

<details class="recovery-menu" name="toolbar-menu" ontoggle={(event) => {
  if (event.currentTarget.open)
    onRefresh();
}}>
  <summary>Recovery</summary>
  <div class="recovery-options">
    <button onclick={onBackup} disabled={disabled || busy || !canBackup}>Create checkpoint</button>
    <small>Up to ten local snapshots. Download a project file for a separate backup.</small>

    {#each backups as backup (backup.id)}
      <div class="recovery-item">
        <span>{backup.name}<small>{new Date(backup.createdAt).toLocaleString()}</small></span>
        <button onclick={() => onRestore(backup)} disabled={disabled || busy}>Restore</button>
      </div>
    {:else}
      <small>No checkpoints yet.</small>
    {/each}
  </div>
</details>
