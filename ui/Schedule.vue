<script setup lang="ts">
/** A start time for each day of the week. */
import { ButtonRow, CheckBox, DataTable, getHost, withSpinner } from '@bwp91/plugin-ui-kit'
import { ref } from 'vue'

type Week = Record<string, { enabled: boolean, time: string }>

const props = defineProps<{
  label: string
  saved?: Week
  save: (week: Week) => Promise<boolean>
}>()

const DAYS = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
]

/** The week that the user is changing, or nothing when the schedule is closed. */
const week = ref<Week>()

function open(): void {
  week.value = Object.fromEntries(DAYS.map(day => [
    day,
    { enabled: false, time: '08:00', ...props.saved?.[day] },
  ]))
}

async function saveWeek(): Promise<void> {
  if (await withSpinner(() => props.save(JSON.parse(JSON.stringify(week.value))))) {
    getHost().toast.success('Schedule saved successfully')
  }
  week.value = undefined
}
</script>

<template>
  <div class="uk-row">
    <span>{{ label }}</span>
    <button
      type="button"
      class="btn btn-primary uk-row-button"
      :aria-expanded="!!week"
      @click="week ? week = undefined : open()"
    >
      Configure Schedule
    </button>
  </div>
  <form v-if="week" class="mt-3" @submit.prevent="saveWeek">
    <DataTable :columns="['Day', 'Start Time']">
      <tr v-for="(day, name) in week" :key="name">
        <td>
          <CheckBox v-model="day.enabled" :label="String(name)" />
        </td>
        <td>
          <input
            v-model="day.time"
            type="time"
            class="form-control"
            :disabled="!day.enabled"
            :aria-label="`${name} start time`"
          >
        </td>
      </tr>
    </DataTable>
    <ButtonRow>
      <button type="button" class="btn btn-elegant" @click="week = undefined">
        Cancel
      </button>
      <button type="submit" class="btn btn-primary">
        Save Schedule
      </button>
    </ButtonRow>
  </form>
</template>
