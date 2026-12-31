<script setup lang="ts">
/** The readings behind each estimate, to find out why a number is wrong. */
import type { Monitor, Status } from './energy.js'

import { copyText, getHost } from '@bwp91/plugin-ui-kit'
import { computed } from 'vue'

import { formatAgo, formatKwh, formatWatts, nowOf, WATTS } from './energy.js'
import ProtocolBadge from './ProtocolBadge.vue'

const props = defineProps<{ status: Status }>()

const written = computed(() => props.status.status)
const monitors = computed(() => written.value?.monitors ?? [])
const age = computed(() => written.value && formatAgo(nowOf(props.status) - written.value.writtenAt))

function lastReading({ lastValueAt }: Monitor, none: string) {
  return lastValueAt
    ? formatAgo(nowOf(props.status) - lastValueAt)
    : none
}

const pairs = (values: Record<string, string>) => Object.entries(values).map(([name, value]) => `${name}=${value}`)

function wattsText({ defaults, profile }: Monitor) {
  return WATTS.map(({ label, name }) => `${label.toLowerCase()} ${profile[name]}${profile[name] === defaults[name]
    ? ''
    : ` (default ${defaults[name]})`}`).join(', ')
}

function reportText(): string {
  return [
    'SmartHQ energy diagnostics',
    `Plugin version: ${written.value?.pluginVersion ?? 'unknown'}`,
    `Status written: ${written.value
      ? `${new Date(written.value.writtenAt).toISOString()} (${age.value})`
      : 'no status file'}`,
    ...monitors.value.flatMap(monitor => [
      '',
      `[${monitor.model}] ${monitor.name} - ${monitor.tileName}`,
      `protocol: wanted ${monitor.protocolWanted}, using ${monitor.protocol}${monitor.fallbackReason
        ? ` (fallback: ${monitor.fallbackReason})`
        : ''}, matter registered ${monitor.matterRegistered}`,
      `now: ${monitor.watts} W, active ${monitor.active}${monitor.description
        ? `, ${monitor.description}`
        : ''}, total ${monitor.totalKwh} kWh`,
      `last reading: ${lastReading(monitor, 'none yet')}`,
      `wattages: ${JSON.stringify(monitor.profile)} defaults ${JSON.stringify(monitor.defaults)}`,
      `readings: ${pairs(monitor.erds).join(' ') || 'none'}`,
      `raw power readings: ${pairs(monitor.rawPowerErds).join(' ') || 'none'}`,
    ]),
  ].join('\n')
}

async function copy(): Promise<void> {
  if (await copyText(reportText())) {
    getHost().toast.success('Paste it into your bug report or message.', 'Copied')
  } else {
    getHost().toast.error('Your browser blocked copying. Select the text below and copy it instead.', 'Not copied')
  }
}
</script>

<template>
  <div class="d-flex justify-content-between align-items-center mb-2">
    <div class="uk-small">
      {{ written ? `Plugin ${written.pluginVersion ?? ''}, status updated ${age}` : 'No status file yet.' }}
    </div>
    <button type="button" class="btn btn-primary py-1" @click="copy">
      Copy for a bug report
    </button>
  </div>
  <section v-for="monitor in monitors" :key="monitor.key" class="uk-card uk-small">
    <div class="d-flex justify-content-between">
      <h6>{{ monitor.name }} - {{ monitor.label }}</h6>
      <div><ProtocolBadge :monitor="monitor" /></div>
    </div>
    <div v-if="monitor.fallbackReason">
      Matter unavailable: {{ monitor.fallbackReason }}
    </div>
    <div>
      Now {{ formatWatts(monitor.watts) }}{{ monitor.description ? `, ${monitor.description}` : '' }}. Total {{ formatKwh(monitor.totalKwh) }}. Last reading {{ lastReading(monitor, 'not yet') }}.
    </div>
    <div>Wattages {{ wattsText(monitor) }}</div>
    <table class="uk-small-table my-2">
      <thead>
        <tr>
          <th scope="col">
            Reading
          </th>
          <th scope="col">
            Value
          </th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="(value, name) in monitor.erds" :key="name">
          <td><code>{{ name }}</code></td>
          <td><code>{{ value }}</code></td>
        </tr>
        <tr v-if="!Object.keys(monitor.erds).length">
          <td colspan="2" class="uk-muted">
            No readings yet
          </td>
        </tr>
      </tbody>
    </table>
    <div>Possible real power readings: {{ pairs(monitor.rawPowerErds).join(' ') || 'none reported' }}</div>
  </section>
  <p v-if="!monitors.length" class="uk-small text-muted">
    Nothing to show until an appliance has energy turned on.
  </p>
</template>
