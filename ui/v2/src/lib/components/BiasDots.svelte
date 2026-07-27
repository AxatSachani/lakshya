<script lang="ts">
  import type { BiasTF } from '$lib/api/types';
  import { biasTone } from '$lib/format';

  // Compact multi-TF bias visualizer. Each TF renders as a dot colored by bias.
  let { tfs, label = true }: { tfs: Record<string, BiasTF>; label?: boolean } = $props();

  const order = ['5m', '15m', '1H'] as const;
</script>

<div class="flex items-center gap-1.5">
  {#each order as tf}
    {@const r = tfs[tf]}
    {@const tone = biasTone(r?.bias)}
    {@const cls = tone === 'bull' ? 'bg-accent-bull' : tone === 'bear' ? 'bg-accent-bear' : 'bg-accent-neutral'}
    {@const err = r?.error}
    <div class="flex items-center gap-1" title={err ? `${tf}: ${err}` : `${tf}: ${r?.bias ?? '—'}`}>
      {#if label}<span class="text-[10px] text-ink-dim uppercase">{tf}</span>{/if}
      <span class={`h-2 w-2 rounded-full ${err ? 'bg-bg-600' : cls} ${err ? 'opacity-40' : ''}`}></span>
    </div>
  {/each}
</div>
