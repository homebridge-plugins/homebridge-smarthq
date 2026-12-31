<script setup lang="ts">
import type { Monitor } from './energy.js'

import { computed } from 'vue'

const props = defineProps<{ monitor: Monitor }>()

const text = computed(() => {
  const { fixed, protocol, protocolWanted } = props.monitor
  if (fixed) {
    return 'Fixed average'
  }
  if (protocolWanted === 'matter' && protocol !== 'matter') {
    return 'HAP fallback'
  }
  return protocol === 'matter'
    ? 'Matter'
    : 'HAP'
})
</script>

<template>
  <span class="protocol" :class="{ 'protocol-warning': text === 'HAP fallback' }" :title="monitor.fallbackReason">{{ text }}</span>
</template>

<style scoped>
.protocol {
  border: 1px solid var(--uk-border);
  border-radius: 4px;
  font-size: 0.7rem;
  padding: 1px 6px;
  white-space: nowrap;
}

.protocol-warning {
  background: rgba(255, 193, 7, 0.2);
}
</style>
