<script setup lang="ts">
/** Compares one cycle with a real meter, and works out the wattages that would have given the same number. */
import type { Status, Watts } from './energy.js'

import { changeConfig, getHost, saveConfig, SelectBox, showError } from '@bwp91/plugin-ui-kit'
import { computed, ref, watch } from 'vue'

import { canSpin, findAppliance, formatKwh, formatStart, WATTS } from './energy.js'

const props = defineProps<{ status: Status }>()

// The figures from when this page opened. New ones would change the lists while the user is choosing
const { monitors: allMonitors = [], history = {} } = props.status.status ?? {}
const monitors = allMonitors.filter(({ fixed }) => !fixed)

const appliance = ref(monitors[0]?.key)
const chosenCycle = ref(0)
const estimated = ref<number | string>('')
const measured = ref<number | string>('')
const isSaved = ref(false)

const monitor = computed(() => monitors.find(({ key }) => key === appliance.value))

const cycles = computed<{ kwh: number | string, text: string }[]>(() => {
  if (!monitor.value) {
    return []
  }
  const { alwaysOn, key } = monitor.value
  if (alwaysOn) {
    // Not today, as that day is not over
    const days = Object.entries(history.days?.[key] ?? {}).sort().reverse().slice(1, 31)
    return [
      { kwh: '', text: 'A whole day (pick one below, or enter your own)' },
      ...days.map(([day, kwh]) => ({ kwh, text: `${day}: ${formatKwh(kwh)}` })),
    ]
  }
  const finished = (history.cycles ?? []).filter(cycle => cycle.key === key).slice(-20).reverse()
  return finished.length
    ? finished.map(({ cycle, kwh, start }) => ({
        kwh,
        text: `${formatStart(start)}${cycle
          ? `, ${cycle}`
          : ''}: ${formatKwh(kwh)}`,
      }))
    : [
        { kwh: '', text: 'No finished cycles yet - enter the estimate yourself' },
      ]
})

watch(appliance, () => chosenCycle.value = 0)
watch([cycles, chosenCycle], () => {
  estimated.value = cycles.value[chosenCycle.value]?.kwh ?? ''
}, { immediate: true })
watch([appliance, estimated, measured], () => isSaved.value = false)

const error = computed(() => {
  if (!monitor.value || measured.value === '') {
    return ''
  }
  if (!(Number(estimated.value) > 0)) {
    return 'Enter the estimated kWh, or pick a cycle that has one.'
  }
  return Number(measured.value) > 0
    ? ''
    : 'Enter the measured kWh as a number above 0.'
})

function roundWatts(watts: number) {
  return watts < 20
    ? Math.round(watts * 10) / 10
    : Math.round(watts / 5) * 5
}

const result = computed(() => {
  if (!monitor.value || measured.value === '' || error.value) {
    return
  }
  const factor = Number(measured.value) / Number(estimated.value)
  // An appliance that is always on has one average. For all others, the loads that change during a cycle are what was wrong
  const scaled = monitor.value.alwaysOn
    ? ['standbyWatts']
    : ['motorWatts', 'spinWatts', 'heaterWatts']
  const { profile } = monitor.value
  return {
    factor,
    watts: Object.fromEntries(WATTS.map(({ name }) => [
      name,
      scaled.includes(name)
        ? roundWatts(profile[name] * factor)
        : profile[name],
    ])) as unknown as Watts,
  }
})

async function apply(): Promise<void> {
  const { applianceId } = monitor.value!
  const { watts } = result.value!
  try {
    await changeConfig((config) => {
      let entry = findAppliance(config, applianceId)
      if (!entry) {
        entry = { applianceId }
        config.devices = [
          ...(config.devices ?? []),
          entry,
        ]
      }
      for (const { field, name } of WATTS) {
        entry[field] = watts[name]
      }
    })
    await saveConfig()
    getHost().toast.success('Restart Homebridge to use the new wattages.', 'Calibration saved')
    isSaved.value = true
  } catch (problem) {
    showError(problem)
  }
}
</script>

<template>
  <p class="uk-small">
    Measure one cycle with a smart plug or your power meter, enter what it read, and the plugin works out wattages that would have matched it.
  </p>
  <div class="mb-3">
    <div class="uk-small">
      Appliance
    </div>
    <SelectBox
      v-model="appliance"
      label="Appliance"
      :options="monitors.map(({ key, label, name, tileName }) => ({ text: tileName !== name ? `${name} (${label})` : name, value: key }))"
      empty="No appliances with energy on"
    />
  </div>
  <div class="mb-3">
    <div class="uk-small">
      Cycle to compare
    </div>
    <SelectBox v-model="chosenCycle" label="Cycle to compare" :options="cycles.map(({ text }, value) => ({ text, value }))" empty="-" />
  </div>
  <div class="d-flex mb-3">
    <label class="flex-fill me-3 uk-small">
      Estimated kWh
      <input v-model="estimated" type="number" class="form-control" min="0" step="0.001">
    </label>
    <label class="flex-fill uk-small">
      Measured kWh
      <input v-model="measured" type="number" class="form-control" min="0" step="0.001" placeholder="0.75">
    </label>
  </div>
  <div class="uk-small text-danger" role="alert">
    {{ error }}
  </div>
  <template v-if="monitor && result">
    <div v-if="result.factor < 0.25 || result.factor > 4" class="alert alert-warning uk-small">
      That is {{ result.factor.toFixed(1) }} times the estimate. Check both figures cover the same cycle before applying.
    </div>
    <p class="uk-small mb-1">
      The measurement is {{ Math.round(result.factor * 100) }}% of the estimate. Suggested wattages:
    </p>
    <table class="uk-small-table">
      <thead>
        <tr>
          <th scope="col" />
          <th scope="col">
            Now
          </th>
          <th scope="col">
            Suggested
          </th>
        </tr>
      </thead>
      <tbody>
        <template v-for="{ label, name } in WATTS" :key="name">
          <tr v-if="name !== 'spinWatts' || canSpin(monitor.model)">
            <th scope="row">
              {{ label }}
            </th>
            <td>{{ monitor.profile[name] }} W</td>
            <td>{{ result.watts[name] }} W</td>
          </tr>
        </template>
      </tbody>
    </table>
    <p v-if="/:(?:keurig|refrigerator)$/.test(monitor.key)" class="uk-small text-muted mt-2">
      A fridge and its Keurig share one set of wattages, so this changes both.
    </p>
    <div v-if="!isSaved" class="text-end mt-2">
      <button type="button" class="btn btn-primary" @click="apply">
        Apply these wattages
      </button>
    </div>
  </template>
</template>
