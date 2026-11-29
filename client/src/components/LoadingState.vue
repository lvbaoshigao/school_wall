<script setup>
import LoadingIndicator from './LoadingIndicator.vue'

defineProps({
  label: { type: String, default: '正在加载…' },
  size: { type: Number, default: 36 },
})
</script>

<template>
  <div class="loading-state" role="status" aria-live="polite" aria-busy="true">
    <LoadingIndicator :size="size" decorative />
    <span>{{ label }}</span>
  </div>
</template>

<style scoped>
.loading-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-3);
  min-width: 0;
  padding: var(--space-6) var(--space-4);
  color: var(--text-muted);
  font-size: var(--font-sm);
  line-height: var(--leading-normal);
  text-align: center;
}
.loading-state > .loading-indicator { color: var(--accent-1); }
</style>
