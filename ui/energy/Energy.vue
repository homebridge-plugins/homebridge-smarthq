<script setup lang="ts">
/** The Energy tab. It reads what the plugin writes down every 30 seconds, and changes the same settings as the Settings tab. */
import type { Models, Status } from './energy.js'

import { ButtonChoice, ButtonRow, errorText, NoticeBox, request, showError, withSpinner } from '@bwp91/plugin-ui-kit'
import { computed, onBeforeUnmount, ref, watch } from 'vue'

import Calibrate from './Calibrate.vue'
import Diagnostics from './Diagnostics.vue'
import { formatAgo, nowOf } from './energy.js'
import EnergyDevices from './EnergyDevices.vue'
import Overview from './Overview.vue'

const props = defineProps<{ active: boolean }>()

const POLL_MS = 15 * 1000
const STALE_MS = 2 * 60 * 1000
const PAGES = {
  overview: Overview,
  devices: EnergyDevices,
  calibrate: Calibrate,
  diagnostics: Diagnostics,
}
type Page = keyof typeof PAGES

const chosen = ref<Page>('overview')
/** The page on the screen. It changes a moment after `chosen`, when the newest figures are there. */
const shown = ref<Page>()
const models = ref<Models>()
const status = ref<Status>({ found: false })
let timer: ReturnType<typeof setInterval> | undefined

async function loadStatus(): Promise<void> {
  try {
    status.value = await request('/energy/status')
  } catch (error) {
    status.value = {
      found: false,
      error: errorText(error),
    }
  }
}

async function open(): Promise<void> {
  try {
    await withSpinner(async () => {
      const [, newModels] = await Promise.all([
        loadStatus(),
        models.value ?? request('/energy/models'),
      ])
      models.value = newModels
    })
    shown.value = chosen.value
  } catch (error) {
    showError(error)
  }
}

function close(): void {
  clearInterval(timer)
  // The next visit starts with the newest settings
  shown.value = undefined
}

watch(chosen, open)
watch(() => props.active, (active) => {
  close()
  if (active) {
    timer = setInterval(loadStatus, POLL_MS)
    void open()
  }
}, { immediate: true })
onBeforeUnmount(close)

const notice = computed<{ kind: 'info' | 'warning', text: string } | null>(() => {
  const { error, found, status: written } = status.value
  if (!found || !written) {
    return {
      kind: 'info',
      text: error ?? 'No energy data yet. Turn on energy for an appliance in the Devices tab, save, and restart Homebridge. Readings appear here within a minute.',
    }
  }
  const age = nowOf(status.value) - written.writtenAt
  return age > STALE_MS
    ? {
        kind: 'warning',
        text: `These figures are from ${formatAgo(age)}. Homebridge may not be running, or the plugin has restarted without energy turned on.`,
      }
    : null
})
</script>

<template>
  <div>
    <ButtonRow>
      <ButtonChoice
        v-model="chosen"
        label="Energy sections"
        :options="[
          { text: 'Overview', value: 'overview' },
          { text: 'Devices', value: 'devices' },
          { text: 'Calibrate', value: 'calibrate' },
          { text: 'Diagnostics', value: 'diagnostics' },
        ]"
      />
    </ButtonRow>
    <template v-if="active && shown">
      <NoticeBox v-if="notice" :kind="notice.kind">
        {{ notice.text }}
      </NoticeBox>
      <component :is="PAGES[shown]" :status="status" :models="models" />
    </template>
  </div>
</template>
