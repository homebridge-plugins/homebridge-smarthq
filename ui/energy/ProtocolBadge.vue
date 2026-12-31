<script setup lang="ts">
import type { Monitor } from './energy.js'

import { StateBadge } from '@bwp91/plugin-ui-kit'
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
  <StateBadge :kind="text === 'HAP fallback' ? 'warning' : 'plain'" :title="monitor.fallbackReason">
    {{ text }}
  </StateBadge>
</template>
