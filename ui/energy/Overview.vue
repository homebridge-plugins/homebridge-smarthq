<script setup lang="ts">
import type { ChartBar } from '@bwp91/plugin-ui-kit'

import type { Status } from './energy.js'

import { BarChart, ChartCard, DataTable, EmptyText, ListRow, StatTiles, UiCard, useConfig } from '@bwp91/plugin-ui-kit'
import { computed } from 'vue'

import { dayKey, dayStart, describeCycle, formatCost, formatKwh, formatWatts } from './energy.js'
import ProtocolBadge from './ProtocolBadge.vue'

const props = defineProps<{ status: Status }>()

const DAYS = 14
/** There are this many colours that everybody can tell apart. */
const COLORS = 8

const config = useConfig()
const monitors = computed(() => props.status.status?.monitors ?? [])
const history = computed(() => props.status.status?.history ?? {})
const cycles = computed(() => (history.value.cycles ?? []).slice(-10).reverse())

function kwhOf(start: string): number {
  return Object.values(history.value.days ?? {})
    .flatMap(days => Object.entries(days))
    .reduce((sum, [day, kwh]) => day.startsWith(start)
      ? sum + kwh
      : sum, 0)
}

const tiles = computed(() => {
  const today = dayKey(Date.now())
  const month = kwhOf(today.slice(0, 7))
  const orNothing = (text: string) => monitors.value.length
    ? text
    : '-'
  return [
    {
      label: 'Using Now',
      value: orNothing(formatWatts(monitors.value.reduce((sum, { watts }) => sum + (watts || 0), 0))),
    },
    {
      label: 'Today',
      value: orNothing(formatKwh(kwhOf(today))),
    },
    {
      label: 'This Month',
      value: orNothing(formatKwh(month)),
    },
    { label: 'Est. Cost This Month', value: formatCost(month, config.value) || 'Set a rate in Devices' },
  ]
})

/** Which appliances have which colour. When there are too many, the last ones share one. */
const series = computed(() => {
  const names = new Map(monitors.value.map(({ key, name }) => [key, name]))
  const all = Object.entries(history.value.days ?? {})
    .filter(([, days]) => Object.keys(days).length)
    .map(([key]) => ({
      keys: [key],
      label: names.get(key) ?? key,
    }))
  const rows = all.length > COLORS
    ? [
        ...all.slice(0, COLORS - 1),
        {
          keys: all.slice(COLORS - 1).flatMap(({ keys }) => keys),
          label: 'Other',
        },
      ]
    : all
  return rows.map((row, index) => ({
    ...row,
    block: true,
    color: `var(--uk-series-${index + 1})`,
  }))
})

const bars = computed<ChartBar[]>(() => Array.from({ length: DAYS }, (_, index) => {
  const day = dayStart(DAYS - 1 - index)
  const parts = series.value.map(({ color, keys, label }) => ({
    color,
    label,
    value: keys.reduce((sum, key) => sum + (history.value.days![key][dayKey(day)] ?? 0), 0),
  }))
  return {
    t: day.getTime(),
    value: parts.reduce((sum, part) => sum + part.value, 0),
    parts,
  }
}))
</script>

<template>
  <StatTiles :tiles="tiles" />

  <UiCard v-if="monitors.length" title="Appliances">
    <ul class="list-group">
      <ListRow
        v-for="monitor in monitors"
        :key="monitor.key"
        :title="monitor.tileName && monitor.tileName !== monitor.name ? `${monitor.name} (${monitor.tileName})` : monitor.name"
        :text="[
          monitor.description || (monitor.alwaysOn ? 'Always on' : monitor.active ? 'Running' : 'Idle'),
          monitor.cycle && `${formatKwh(monitor.cycle.kwh)} so far`,
        ].filter(Boolean).join(' · ')"
      >
        <template #aside>
          <div>{{ formatWatts(monitor.watts || 0) }}</div>
          <ProtocolBadge :monitor="monitor" />
        </template>
      </ListRow>
    </ul>
  </UiCard>

  <ChartCard title="Last 14 Days" :text="series.length ? 'kWh per day' : undefined" :legend="series">
    <template v-if="series.length">
      <BarChart :bars="bars" bucket="day" :hours="DAYS * 24" :tip-text="formatKwh" />
      <details class="my-2">
        <summary>Show as a table</summary>
        <DataTable class="mt-2" :columns="['Day', ...series.map(({ label }) => ({ text: label, end: true })), { text: 'Total', end: true }]">
          <tr v-for="bar in bars" :key="bar.t">
            <td class="text-nowrap">
              {{ dayKey(bar.t) }}
            </td>
            <td v-for="part in bar.parts" :key="part.color" class="text-end">
              {{ part.value.toFixed(2) }}
            </td>
            <td class="text-end">
              {{ bar.value.toFixed(2) }}
            </td>
          </tr>
        </DataTable>
      </details>
    </template>
    <EmptyText v-else>
      Daily totals appear here after the first day of readings.
    </EmptyText>
  </ChartCard>

  <UiCard title="Recent Cycles">
    <ul v-if="cycles.length" class="list-group">
      <ListRow
        v-for="cycle in cycles"
        :key="`${cycle.key} ${cycle.start}`"
        :title="[cycle.name, cycle.cycle].filter(Boolean).join(', ')"
        :text="describeCycle(cycle)"
      >
        <template #aside>
          <div>{{ formatKwh(cycle.kwh) }}</div>
          <div class="uk-hint">
            {{ formatCost(cycle.kwh, config) }}
          </div>
        </template>
      </ListRow>
    </ul>
    <EmptyText v-else>
      Each wash, dry or other cycle is listed here when it finishes.
    </EmptyText>
  </UiCard>

  <p class="uk-hint uk-empty">
    All figures are estimates: SmartHQ reports no power readings, so they are worked out from what each appliance reports. Use Calibrate to match them to a real meter.
  </p>
</template>
