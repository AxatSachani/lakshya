<script lang="ts">
  // Subtle ⓘ help icon that reveals a multi-line rich tooltip on hover.
  // CSS-only, matches the legacy /history.html `.tip-hint` + `[data-tooltip]`
  // pattern — no JS state, no libraries.
  //
  // Usage:
  //   <HelpTip text={`Line one.\n\nLine two with detail.`} />
  //   <HelpTip pos="bottom" text="..." />

  let {
    text,
    pos = 'top',
  }: {
    text: string;
    pos?: 'top' | 'bottom';
  } = $props();
</script>

<span class="tip" data-tip={text} data-pos={pos}>ⓘ</span>

<style>
  .tip {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 12px;
    height: 12px;
    margin-left: 5px;
    font-size: 10px;
    line-height: 1;
    color: #8b949e;
    cursor: help;
    opacity: 0.6;
    transition: opacity 0.15s ease, color 0.15s ease;
    vertical-align: middle;
    user-select: none;
  }
  .tip:hover { opacity: 1; color: #58a6ff; }

  /* Tooltip bubble (::after) + arrow (::before) — appears on hover. */
  .tip::after {
    content: attr(data-tip);
    position: absolute;
    left: 50%;
    transform: translateX(-50%) translateY(-6px) scale(0.97);
    background: #0a0d12;
    color: #c9d1d9;
    font-size: 11px;
    font-weight: 400;
    line-height: 1.55;
    padding: 10px 14px;
    border-radius: 6px;
    border: 1px solid #30363d;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.6), 0 0 0 1px rgba(255, 255, 255, 0.04) inset;
    white-space: pre-line;
    max-width: 340px;
    min-width: 240px;
    width: max-content;
    pointer-events: none;
    opacity: 0;
    text-align: left;
    letter-spacing: 0.1px;
    text-transform: none;
    z-index: 200;
    transition: opacity 0.12s ease, transform 0.12s ease;
    font-family: ui-monospace, 'SF Mono', Menlo, monospace;
  }
  .tip::before {
    content: '';
    position: absolute;
    left: 50%;
    transform: translateX(-50%);
    border: 5px solid transparent;
    pointer-events: none;
    opacity: 0;
    z-index: 201;
    transition: opacity 0.12s ease;
  }

  /* Positioning — top (default) puts bubble above, bottom puts it below. */
  .tip[data-pos='top']::after    { bottom: 100%; }
  .tip[data-pos='top']::before   { bottom: 100%; border-top-color: #30363d; }
  .tip[data-pos='bottom']::after {
    top: 100%;
    transform: translateX(-50%) translateY(6px) scale(0.97);
  }
  .tip[data-pos='bottom']::before { top: 100%; border-bottom-color: #30363d; }

  .tip:hover::after,
  .tip:hover::before { opacity: 1; }
  .tip[data-pos='top']:hover::after     { transform: translateX(-50%) translateY(-2px) scale(1); }
  .tip[data-pos='bottom']:hover::after  { transform: translateX(-50%) translateY(2px)  scale(1); }
</style>
