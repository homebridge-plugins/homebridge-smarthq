<script setup lang="ts">
/** The energy settings of all appliances in one table. */
import type { Models } from './energy.js'

import { ButtonRow, changeConfig, CheckBox, EmptyText, FormField, getHost, looseId, readConfig, readDevices, saveConfig, SelectBox, showError, UiCard } from '@bwp91/plugin-ui-kit'
import { onMounted, ref } from 'vue'

import { canSpin, findAppliance, WATTS } from './energy.js'

interface Row {
  applianceId: string
  name: string
  about: string
  model?: string
  defaults?: Record<string, number>
  showEnergy: boolean
  energyProtocol: 'hap' | 'matter'
  showEnergyInHome: boolean
  /** What is in the boxes. Vue makes a number of it, and an empty box is an empty text. */
  watts: Record<string, number | string>
}

const props = defineProps<{ models?: Models }>()

const PROTOCOLS = [
  { text: 'HAP', value: 'hap' },
  { text: 'Matter', value: 'matter' },
]

const rows = ref<Row[]>([])
const rate = ref<number | string>('')
const currency = ref('')
const isLoaded = ref(false)
const { toast } = getHost()

/** All appliances that Homebridge or the settings know, each one once. */
async function readAppliances(): Promise<{ applianceId: string, name: string, type?: string }[]> {
  const found = new Map<string, { applianceId: string, name: string, type?: string }>()
  // A fridge with a Keurig has two accessories with one appliance id. They are in the order of their names, so "Fridge" comes
  // before "Fridge Keurig", and the appliance gets the name of the fridge
  for (const { context, displayName } of await readDevices()) {
    const { applianceId, configDeviceName, type } = context.device ?? {}
    if (applianceId && !found.has(looseId(applianceId))) {
      found.set(looseId(applianceId), { applianceId, name: configDeviceName || displayName, type })
    }
  }
  for (const entry of (await readConfig())?.devices ?? []) {
    if (entry?.applianceId && !found.has(looseId(entry.applianceId))) {
      found.set(looseId(entry.applianceId), { applianceId: entry.applianceId, name: entry.configDeviceName || entry.applianceId })
    }
  }
  return [
    ...found.values(),
  ].sort((a, b) => a.name.localeCompare(b.name))
}

function aboutOf(type: string | undefined, keys: string[]): string {
  const [first, ...others] = keys.map(key => props.models!.models[key])
  return [
    first?.label ?? type ?? 'Unknown type',
    ...(others.length
      ? [`also ${others.map(({ label }) => label).join(', ')}`]
      : []),
    ...(first?.fixed
      ? ['fixed average']
      : []),
  ].join(', ')
}

onMounted(async () => {
  try {
    const config = await readConfig()
    rows.value = (await readAppliances()).map(({ applianceId, name, type }) => {
      const keys = props.models?.byApplianceType[type ?? ''] ?? []
      const entry = findAppliance(config, applianceId)
      return {
        about: aboutOf(type, keys),
        applianceId,
        defaults: props.models?.models[keys[0]]?.defaults,
        energyProtocol: entry?.energyProtocol === 'matter'
          ? 'matter'
          : 'hap',
        model: keys[0],
        name,
        showEnergy: !!entry?.showEnergy,
        showEnergyInHome: !!entry?.showEnergyInHome,
        watts: Object.fromEntries(WATTS.map(({ field }) => [
          field,
          typeof entry?.[field] === 'number'
            ? entry[field]
            : '',
        ])),
      }
    })
    rate.value = config?.options?.energyCostPerKwh ?? ''
    currency.value = config?.options?.energyCurrency ?? ''
    isLoaded.value = true
  } catch (error) {
    showError(error)
  }
})

/** Sets a value, or takes it away when it is the default, to keep the settings short. */
function set(target: Record<string, any>, key: string, value: unknown): void {
  if (value === '' || value === false || value === 'hap') {
    delete target[key]
  } else {
    target[key] = value
  }
}

function problem(): string | undefined {
  if (rate.value !== '' && !(Number(rate.value) >= 0)) {
    return 'Enter the rate as a number, like 0.31.'
  }
  const wrong = rows.value.find(({ watts }) => Object.values(watts).some(value => value !== '' && !(Number(value) >= 0 && Number(value) <= 10000)))
  return wrong && `${wrong.name}: wattages must be between 0 and 10000.`
}

async function save(): Promise<void> {
  const text = problem()
  if (text) {
    toast.error(text, 'Not saved')
    return
  }
  try {
    await changeConfig((config) => {
      const options = { ...config.options }
      set(options, 'energyCostPerKwh', rate.value)
      set(options, 'energyCurrency', currency.value.trim())
      if (Object.keys(options).length) {
        config.options = options
      } else {
        delete config.options
      }
      for (const { applianceId, energyProtocol, name, showEnergy, showEnergyInHome, watts } of rows.value) {
        let entry = findAppliance(config, applianceId)
        if (!entry) {
          if (!showEnergy && !showEnergyInHome && energyProtocol === 'hap' && Object.values(watts).every(value => value === '')) {
            continue
          }
          entry = { applianceId, configDeviceName: name }
          config.devices = [
            ...(config.devices ?? []),
            entry,
          ]
        }
        set(entry, 'showEnergy', showEnergy)
        set(entry, 'energyProtocol', energyProtocol)
        set(entry, 'showEnergyInHome', showEnergyInHome)
        for (const { field } of WATTS) {
          set(entry, field, watts[field])
        }
      }
    })
    await saveConfig()
    toast.success('Restart Homebridge to apply the changes.', 'Energy settings saved')
  } catch (error) {
    showError(error)
  }
}
</script>

<template>
  <form v-if="isLoaded" novalidate @submit.prevent="save">
    <UiCard title="Energy Settings" text="Turn on estimated energy per appliance and adjust its wattages. Leave a wattage blank to use the default shown. Changes apply after Homebridge restarts.">
      <div class="uk-fields">
        <FormField v-slot="{ id }" label="Electricity Rate per kWh">
          <input :id="id" v-model="rate" type="number" class="form-control" min="0" step="0.001" placeholder="0.31">
        </FormField>
        <FormField v-slot="{ id }" label="Currency Symbol">
          <input :id="id" v-model="currency" type="text" class="form-control" maxlength="4" placeholder="$">
        </FormField>
      </div>
      <EmptyText v-if="!rows.length">
        No appliances found yet. Restart Homebridge once your SmartHQ login is set, so the plugin can discover them.
      </EmptyText>
    </UiCard>
    <UiCard v-for="row in rows" :key="row.applianceId" :title="row.name" :text="row.about">
      <div class="uk-fields">
        <CheckBox v-model="row.showEnergy" label="Show Energy" />
        <CheckBox v-model="row.showEnergyInHome" label="Show Watts as Lux" />
      </div>
      <div class="uk-fields energy-fields">
        <FormField v-slot="{ id }" label="Protocol">
          <SelectBox :id="id" v-model="row.energyProtocol" :label="`${row.name} protocol`" :options="PROTOCOLS" />
        </FormField>
        <FormField v-for="{ field, label, name } in WATTS" :key="field" v-slot="{ id }" :label="`${label} Watts`">
          <input
            :id="id"
            v-model="row.watts[field]"
            type="number"
            class="form-control"
            min="0"
            max="10000"
            step="1"
            :placeholder="String(row.defaults?.[name] ?? '')"
            :disabled="name === 'spinWatts' && !canSpin(row.model)"
            :title="name === 'spinWatts' && !canSpin(row.model) ? 'Washers only' : undefined"
            :aria-label="`${row.name} ${label} watts`"
          >
        </FormField>
      </div>
    </UiCard>
    <ButtonRow>
      <button type="submit" class="btn btn-primary">
        Save Energy Settings
      </button>
    </ButtonRow>
  </form>
</template>

<style scoped>
.energy-fields {
  gap: 12px;
  grid-template-columns: repeat(auto-fit, minmax(110px, 1fr));
}
</style>
