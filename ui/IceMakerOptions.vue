<script setup lang="ts">
/** The options of the Opal ice maker. The plugin tells which ones there are, in a value of the accessory named "Product Data". */
import type { Device } from '@bwp91/plugin-ui-kit'

import { changeConfig, saveConfig, showError, useConfig } from '@bwp91/plugin-ui-kit'
import { computed } from 'vue'

import Schedule from './Schedule.vue'

interface Option {
  device: string
  indicator: string
  label: string
  placeholder: string
  type: string
}

const props = defineProps<{ device: Device }>()
const config = useConfig()

const words = (text: string | null) => text?.replaceAll('_', ' ') ?? ''

const options = computed<Option[]>(() => {
  const services: any[] = props.device.services ?? []
  const data = services
    .flatMap(service => service.characteristics ?? [])
    .find(characteristic => characteristic.displayName === 'Product Data')
    ?.value
  return typeof data === 'string'
    ? data.split(',').map(text => new URLSearchParams(text)).filter(fields => fields.get('indicator')).map(fields => ({
        device: fields.get('device') ?? '',
        indicator: fields.get('indicator')!,
        label: words(fields.get('label')),
        placeholder: words(fields.get('placeholder')),
        type: fields.get('type') ?? 'text',
      }))
    : []
})

const saved = ({ device, indicator }: Option) => config.value?.deviceOptions?.[device]?.[indicator]

/** These are saved right away, and not when the user presses Save. */
async function save({ device, indicator }: Option, value: unknown): Promise<boolean> {
  try {
    await changeConfig((newest) => {
      newest.deviceOptions = {
        ...newest.deviceOptions,
        [device]: { ...newest.deviceOptions?.[device], [indicator]: value },
      }
    })
    await saveConfig()
    return true
  } catch (error) {
    showError(error)
    return false
  }
}

const inputOf = (event: Event) => event.target as HTMLInputElement
</script>

<template>
  <li v-for="option in options" :key="option.indicator" class="list-group-item">
    <Schedule
      v-if="option.type === 'scheduler'"
      :label="option.label || 'Weekly Schedule'"
      :saved="saved(option)"
      :save="value => save(option, value)"
    />
    <label v-else class="d-flex justify-content-between align-items-center mb-0">
      <span class="pe-2">{{ option.label }}</span>
      <input
        v-if="option.type === 'boolean'"
        type="checkbox"
        :checked="!!saved(option)"
        @change="save(option, inputOf($event).checked)"
      >
      <input
        v-else-if="option.type === 'number'"
        type="number"
        class="form-control w-50"
        :placeholder="option.placeholder"
        :value="Number(saved(option) ?? 0)"
        @change="save(option, Number(inputOf($event).value))"
      >
      <input
        v-else
        type="text"
        class="form-control w-50"
        :placeholder="option.placeholder"
        :value="saved(option) ?? ''"
        @change="save(option, inputOf($event).value)"
      >
    </label>
  </li>
</template>
