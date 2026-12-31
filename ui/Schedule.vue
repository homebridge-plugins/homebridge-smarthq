<script setup lang="ts">
/** A start time for each day of the week. */
import { getHost, withSpinner } from '@bwp91/plugin-ui-kit'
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
  <div class="d-flex justify-content-between align-items-center">
    <span class="pe-2">{{ label }}</span>
    <button
      type="button"
      class="btn btn-primary m-0 py-1"
      :aria-expanded="!!week"
      @click="week ? week = undefined : open()"
    >
      Configure Schedule
    </button>
  </div>
  <form v-if="week" class="mt-3" @submit.prevent="saveWeek">
    <table class="uk-small-table">
      <thead>
        <tr>
          <th scope="col">
            Day
          </th>
          <th scope="col">
            Enabled
          </th>
          <th scope="col">
            Start Time
          </th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="(day, name) in week" :key="name">
          <th scope="row">
            {{ name }}
          </th>
          <td><input v-model="day.enabled" type="checkbox" :aria-label="`${name} enabled`"></td>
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
      </tbody>
    </table>
    <div class="text-end mt-2">
      <button type="button" class="btn btn-secondary" @click="week = undefined">
        Cancel
      </button>
      <button type="submit" class="btn btn-primary ms-2">
        Save Schedule
      </button>
    </div>
  </form>
</template>
