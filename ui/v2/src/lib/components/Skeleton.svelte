<script lang="ts">
  // Pulsing placeholder for cards / tables / rows while data loads.
  // Usage:
  //   <Skeleton />                       — default full-width, 20px tall
  //   <Skeleton h="80px" w="60%" />      — custom dimensions
  //   <Skeleton lines={5} />             — stacked rows (mimics a list)
  //   <Skeleton variant="table" rows={8} cols={5} />  — table shell
  //   <Skeleton variant="card" h="220px" />           — card-shaped block
  //
  // Uses Tailwind's animate-pulse + neutral bg. Automatically respects dark mode.
  let {
    h = '18px',
    w = '100%',
    lines = 1,
    variant = 'line',
    rows = 6,
    cols = 4,
    className = '',
  }: {
    h?: string;
    w?: string;
    lines?: number;
    variant?: 'line' | 'card' | 'table';
    rows?: number;
    cols?: number;
    className?: string;
  } = $props();
</script>

{#if variant === 'card'}
  <div class="animate-pulse rounded-lg bg-bg-700/40 border border-line/50 {className}" style="height: {h}; width: {w}"></div>
{:else if variant === 'table'}
  <div class="animate-pulse space-y-1.5 {className}">
    <div class="flex gap-2 pb-1 border-b border-line/40">
      {#each Array(cols) as _, i}
        <div class="h-3 rounded bg-bg-700/60" style="width: {100 / cols}%"></div>
      {/each}
    </div>
    {#each Array(rows) as _, r}
      <div class="flex gap-2">
        {#each Array(cols) as _, c}
          <div class="h-4 rounded bg-bg-700/40" style="width: {100 / cols}%; opacity: {1 - (r * 0.06)}"></div>
        {/each}
      </div>
    {/each}
  </div>
{:else if lines > 1}
  <div class="animate-pulse space-y-1.5 {className}">
    {#each Array(lines) as _, i}
      <div class="rounded bg-bg-700/50" style="height: {h}; width: {i === lines - 1 ? '70%' : w}"></div>
    {/each}
  </div>
{:else}
  <div class="animate-pulse rounded bg-bg-700/50 {className}" style="height: {h}; width: {w}"></div>
{/if}
