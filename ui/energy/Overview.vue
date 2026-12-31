<script setup lang="ts">
import type { ChartBar } from '@bwp91/plugin-ui-kit'

import type { Status } from './energy.js'

import { BarChart, ChartCard, StatTiles, useConfig } from '@bwp91/plugin-ui-kit'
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
      label: 'Using now',
      value: orNothing(formatWatts(monitors.value.reduce((sum, { watts }) => sum + (watts || 0), 0))),
    },
    {
      label: 'Today',
      value: orNothing(formatKwh(kwhOf(today))),
    },
    {
      label: 'This month',
      value: orNothing(formatKwh(month)),
    },
    { label: 'Est. cost this month', value: formatCost(month, config.value) || 'Set a rate in Devices' },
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

  <section v-if="monitors.length" class="uk-card">
    <div v-for="monitor in monitors" :key="monitor.key" class="d-flex justify-content-between align-items-center py-2">
      <div class="pe-2">
        <div>
          {{ monitor.name }}
          <span v-if="monitor.tileName && monitor.tileName !== monitor.name" class="uk-small uk-muted">({{ monitor.tileName }})</span>
        </div>
        <div class="uk-small uk-muted">
          {{ monitor.description || (monitor.alwaysOn ? 'Always on' : monitor.active ? 'Running' : 'Idle') }}
          <template v-if="monitor.cycle">
            - {{ formatKwh(monitor.cycle.kwh) }} so far
          </template>
        </div>
      </div>
      <div class="text-end text-nowrap">
        <strong>{{ formatWatts(monitor.watts || 0) }}</strong>
        <div><ProtocolBadge :monitor="monitor" /></div>
      </div>
    </div>
  </section>

  <ChartCard title="Last 14 days" :text="series.length ? 'kWh per day' : undefined" :legend="series">
    <template v-if="series.length">
      <BarChart :bars="bars" bucket="day" :hours="DAYS * 24" :tip-text="formatKwh" />
      <details class="uk-small my-2">
        <summary>Show as a table</summary>
        <div class="table-responsive">
          <table class="uk-small-table">
            <thead>
              <tr>
                <th scope="col">
                  Day
                </th>
                <th v-for="{ label, color } in series" :key="color" scope="col">
                  {{ label }}
                </th>
                <th scope="col">
                  Total
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="bar in bars" :key="bar.t">
                <th scope="row" class="text-nowrap">
                  {{ dayKey(bar.t) }}
                </th>
                <td v-for="part in bar.parts" :key="part.color">
                  {{ part.value.toFixed(2) }}
                </td>
                <td>{{ bar.value.toFixed(2) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </details>
    </template>
    <p v-else class="uk-small text-muted">
      Daily totals appear here after the first day of readings.
    </p>
  </ChartCard>

  <section class="uk-card">
    <h6>Recent cycles</h6>
    <div v-for="cycle in cycles" :key="`${cycle.key} ${cycle.start}`" class="d-flex justify-content-between align-items-center py-2">
      <div class="pe-2">
        <div>{{ cycle.name }}{{ cycle.cycle ? `, ${cycle.cycle}` : '' }}</div>
        <div class="uk-small uk-muted">
          {{ describeCycle(cycle) }}
        </div>
      </div>
      <div class="text-end text-nowrap">
        <strong>{{ formatKwh(cycle.kwh) }}</strong>
        <div class="uk-small uk-muted">
          {{ formatCost(cycle.kwh, config) }}
        </div>
      </div>
    </div>
    <p v-if="!cycles.length" class="uk-small text-muted">
      Each wash, dry or other cycle is listed here when it finishes.
    </p>
  </section>

  <p class="uk-small text-muted">
    All figures are estimates: SmartHQ reports no power readings, so they are worked out from what each appliance reports. Use Calibrate to match them to a real meter.
  </p>
</template>
