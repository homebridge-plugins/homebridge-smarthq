/** What the plugin tells about energy (it writes it to `smarthq-energy-status.json`), and how the numbers are written. */
import type { ConfigEntry, PluginConfig } from '@bwp91/plugin-ui-kit'

import { formatDuration, looseId } from '@bwp91/plugin-ui-kit'

export type WattName = 'heaterWatts' | 'motorWatts' | 'spinWatts' | 'standbyWatts'
export type Watts = Record<WattName, number>

/** One appliance with energy turned on. */
export interface Monitor {
  key: string
  applianceId: string
  name: string
  tileName?: string
  /** The kind of appliance, such as `washer`, and how users call it. */
  model: string
  label: string
  watts: number
  active: boolean
  description?: string
  cycle?: { kwh: number }
  totalKwh: number
  alwaysOn?: boolean
  fixed?: boolean
  protocol: string
  protocolWanted: string
  fallbackReason?: string
  matterRegistered?: boolean
  lastValueAt?: number
  profile: Watts
  defaults: Watts
  erds: Record<string, string>
  rawPowerErds: Record<string, string>
}

export interface Cycle {
  key: string
  name: string
  cycle?: string
  start: number
  end: number
  kwh: number
  peakWatts: number
}

export interface Status {
  found: boolean
  error?: string
  /** When the server read it, on the clock of the computer with Homebridge. */
  readAt?: number
  status?: {
    writtenAt: number
    pluginVersion?: string
    monitors?: Monitor[]
    history?: { days?: Record<string, Record<string, number>>, cycles?: Cycle[] }
  }
}

export interface Models {
  byApplianceType: Record<string, string[]>
  models: Record<string, { label: string, defaults: Watts, fixed: boolean, alwaysOn: boolean }>
}

/** The names of the wattages in the settings, in the status, and for users. */
export const WATTS: { field: string, name: WattName, label: string }[] = [
  { field: 'energyStandbyWatts', name: 'standbyWatts', label: 'Standby' },
  { field: 'energyMotorWatts', name: 'motorWatts', label: 'Motor' },
  { field: 'energySpinWatts', name: 'spinWatts', label: 'Spin' },
  { field: 'energyHeaterWatts', name: 'heaterWatts', label: 'Heater' },
]

export const canSpin = (model: string | undefined): boolean => model === 'washer' || model === 'washerDryer'

export function findAppliance(config: PluginConfig | undefined, applianceId: string): ConfigEntry | undefined {
  return (config?.devices as ConfigEntry[] | undefined)?.find(entry => entry && looseId(entry.applianceId) === looseId(applianceId))
}

/** When the status was read. The age of a reading is measured with one clock, as the one of the browser can be wrong. */
export const nowOf = (status: Status): number => status.readAt ?? Date.now()

export function formatWatts(watts: number): string {
  return watts >= 1000
    ? `${(watts / 1000).toFixed(2)} kW`
    : `${Math.round(watts)} W`
}

export function formatKwh(kwh: number): string {
  return `${kwh.toFixed(kwh < 10
    ? 2
    : 1)} kWh`
}

/** An empty text when the user did not set a rate. */
export function formatCost(kwh: number, config: PluginConfig | undefined): string {
  const rate = config?.options?.energyCostPerKwh
  return typeof rate === 'number' && rate > 0
    ? `${config!.options.energyCurrency || '$'}${(kwh * rate).toFixed(2)}`
    : ''
}

export function formatAgo(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 90) {
    return `${seconds} s ago`
  }
  if (seconds < 5400) {
    return `${Math.round(seconds / 60)} min ago`
  }
  return seconds < 172800
    ? `${Math.round(seconds / 3600)} h ago`
    : `${Math.round(seconds / 86400)} days ago`
}

/** Midnight at the start of a day, counted back from today. Not in steps of 24 hours: some days have 23 or 25. */
export function dayStart(daysAgo: number): Date {
  const day = new Date()
  day.setHours(0, 0, 0, 0)
  day.setDate(day.getDate() - daysAgo)
  return day
}

/** The plugin writes a day as `2026-01-31`, in local time. */
export function dayKey(time: Date | number): string {
  const day = new Date(time)
  return [
    day.getFullYear(),
    ...[
      day.getMonth() + 1,
      day.getDate(),
    ].map(part => String(part).padStart(2, '0')),
  ].join('-')
}

export function formatStart(time: number): string {
  const day = dayKey(time)
  const date = day === dayKey(dayStart(0))
    ? 'Today'
    : day === dayKey(dayStart(1))
      ? 'Yesterday'
      : new Date(time).toLocaleDateString([], { day: 'numeric', month: 'short' })
  return `${date} ${new Date(time).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
}

export function describeCycle(cycle: Cycle): string {
  return `${formatStart(cycle.start)}, ${formatDuration(cycle.end - cycle.start)}, peak ${formatWatts(cycle.peakWatts)}`
}
