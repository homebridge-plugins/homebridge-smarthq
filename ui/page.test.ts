import type { Status } from './energy/energy.js'

import { flushPromises, openPage } from '@bwp91/plugin-ui-kit/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { dayKey, dayStart } from './energy/energy.js'
import ui from './main.js'
import sample, { models, status } from './sample.js'

const readStatus = vi.fn<() => Status>()
const before = { platform: 'SmartHQ', ...sample.config }
const [washer, oldDryer] = sample.config.devices

beforeEach(() => {
  readStatus.mockReset()
  readStatus.mockImplementation(status)
})

afterEach(() => {
  document.body.innerHTML = ''
  vi.useRealTimers()
})

async function open(...path: string[]) {
  return await openWith({}, ...path)
}

async function openWith(data: Record<string, unknown>, ...path: string[]) {
  const opened = await openPage(ui, {
    ...sample,
    requests: {
      '/energy/models': () => models,
      '/energy/status': readStatus,
    },
    ...data,
  }, 'SmartHQ')
  const { click, page } = opened
  for (const label of path) {
    await click(label)
  }
  const input = (label: string) => page.find<HTMLInputElement>(`[aria-label="${label}"]`)
  /** A check box in the settings of one appliance. */
  const switchOf = (appliance: string, label: string) => page.find(`section[aria-label="${appliance}"]`)
    .findAll('label')
    .find(each => each.text() === label)!
    .find('input')
  return { ...opened, input, switchOf }
}

describe('the settings page', () => {
  it('keeps all settings as they were when a user looks around and saves', async () => {
    const { click, host } = await open('My Devices', 'Energy', 'Devices', 'Calibrate', 'Diagnostics', 'Overview', 'Support')
    await click('Settings')
    expect(host.save()).toEqual([before])
  })

  it('tells a new user about the terms, and opens the settings', async () => {
    const { click, host, text } = await openWith({ config: undefined })
    expect(text()).toContain('accept new terms')
    await click('Continue →')
    expect(host.isFormShown).toBe(true)
    expect(host.save()).toEqual([
      { platform: 'SmartHQ', name: 'SmartHQ' },
    ])
  })
})

describe('the devices', () => {
  it('show their details', async () => {
    const { choose, text } = await open('My Devices')
    await choose('Device', 'Washer')
    for (const row of [
      'ManufacturerGE',
      'Modelwasher-1',
      'Serial NumberS-WASHER',
      'Appliance IDWASHER',
      'Firmware Version1.0.5',
    ]) {
      expect(text()).toContain(row)
    }
    expect(text()).toContain('Devices that you add to the Home app one by one (external accessories) are not listed here.')
    expect(text()).not.toContain('Production Duration Minutes')
  })

  it('are found when the id is written in another way, and added once', async () => {
    const { click, host } = await open('My Devices')
    await click('Add all devices to the config')
    expect(host.save()[0].devices.map(({ applianceId }: any) => applianceId)).toEqual([
      'washer',
      'OLD',
      'OPAL',
      'FRIDGE',
    ])
  })
})

describe('the options of the ice maker', () => {
  const openIceMaker = async () => {
    const opened = await open('My Devices')
    await opened.choose('Device', 'Kitchen Fridge')
    await opened.click('Hide this device from Apple Home')
    await opened.choose('Device', 'Ice Maker')
    return opened
  }
  const hidden = { applianceId: 'FRIDGE', configDeviceName: 'Kitchen Fridge', hide_device: true }

  it.each([
    [
      'a switch',
      'Auto Shutoff on Blocking Event',
      true,
      { oplAutoShutoffOnBlockingEvent: true },
    ],
    [
      'a number',
      'Production Duration Minutes',
      '5',
      { opalProductionLimit: 5 },
    ],
    [
      'a text',
      'HKC Add Water Notification Path',
      '/abc',
      { oplHKCAddWaterNotificationPath: '/abc' },
    ],
  ])('are saved right away, with all other changes of this visit: %s', async (_name, label, value, option) => {
    const { box, host } = await openIceMaker()
    await box(label).setValue(value)
    await flushPromises()
    expect(host.saved).toEqual([
      {
        ...before,
        deviceOptions: {
          opal: {
            ...sample.config.deviceOptions.opal,
            ...option,
          },
        },
        devices: [washer, oldDryer, hidden],
      },
    ])
  })

  it('show what was saved when the device is opened again', async () => {
    const { box, choose } = await openIceMaker()
    const limit = () => box('Production Duration Minutes').element.value
    expect(limit()).toBe('30')
    await box('Production Duration Minutes').setValue('5')
    await flushPromises()
    await choose('Device', 'Washer')
    await choose('Device', 'Ice Maker')
    expect(limit()).toBe('5')
  })

  it('have a start time for each day', async () => {
    const { box, click, host, input, page } = await openIceMaker()
    await click('Configure Schedule')
    expect(input('Monday start time').element.disabled).toBe(true)
    await box('Monday').setValue(true)
    await input('Monday start time').setValue('09:15')
    await click('Save Schedule')
    const { oplIceProductionSchedule, ...others } = host.saved[0].deviceOptions.opal
    expect(others).toEqual(sample.config.deviceOptions.opal)
    expect(Object.keys(oplIceProductionSchedule)).toHaveLength(7)
    expect(oplIceProductionSchedule).toMatchObject({
      Monday: { enabled: true, time: '09:15' },
      Sunday: { enabled: false, time: '08:00' },
    })
    expect(host.saved[0].devices).toContainEqual(hidden)
    expect(page.find('form').exists()).toBe(false)

    await click('Configure Schedule')
    expect(input('Monday start time').element.value).toBe('09:15')
    await box('Monday').setValue(false)
    await click('Cancel')
    expect(host.saved[0].deviceOptions.opal.oplIceProductionSchedule.Monday.enabled).toBe(true)
  })
})

describe('the energy overview', () => {
  it('adds up the figures', async () => {
    // A day in the middle of a month, so that all days are in one month
    vi.useFakeTimers({
      now: new Date(2026, 4, 20, 12),
      toFake: ['Date'],
    })
    const { page, text } = await open('Energy')
    const tiles = page.findAll('.uk-tile').map(tile => tile.findAll('div').map(line => line.text()).join(' '))
    expect(tiles).toEqual([
      '2.00 kW Using Now',
      '0.75 kWh Today',
      '9.74 kWh This Month',
      '$3.02 Est. Cost This Month',
    ])
    expect(text()).toMatch(/Wash, 40 °C · 0\.25 kWh so far/)
    expect(text()).toContain('Always on')
    expect(text()).toContain('HAP fallback')
    expect(text()).toMatch(/Washer, Cottons\s*Yesterday .*, 1 h 35 min, peak 1\.95 kW/)
    expect(text()).toContain('$0.25')

    const bars = page.findAll('.uk-chart [role="img"]').map(bar => bar.attributes('aria-label'))
    expect(bars).toHaveLength(14)
    expect(bars.at(-2)).toMatch(/: 1\.88 kWh, Washer 0\.80 kWh, Kitchen Fridge 1\.08 kWh$/)
    expect(bars[0]).toMatch(/: 0\.00 kWh$/)
  })

  it('has one colour for each appliance, and puts the rest together', async () => {
    const many = status()
    many.status!.history!.days = Object.fromEntries(Array.from({ length: 10 }, (_, index) => [
      `A${index}`,
      { [dayKey(dayStart(0))]: 1 },
    ]))
    readStatus.mockReturnValue(many)
    const { page } = await open('Energy')
    expect(page.findAll('.uk-legend span').map(name => name.text())).toEqual([
      'A0',
      'A1',
      'A2',
      'A3',
      'A4',
      'A5',
      'A6',
      'Other',
    ])
    expect(page.findAll('.uk-chart [role="img"]').at(-1)!.attributes('aria-label')).toMatch(/: 10\.0 kWh, Other 3\.00 kWh, A6 1\.00 kWh/)
  })

  it.each<[string, Status, string]>([
    [
      'there is no data',
      { found: false },
      'No energy data yet.',
    ],
    [
      'the file cannot be read',
      { found: false, error: 'Could not read the energy status file: x' },
      'Could not read the energy status file: x',
    ],
    [
      'the figures are old',
      {
        ...status(),
        readAt: Date.now() + 10 * 60 * 1000,
      },
      'These figures are from 10 min ago.',
    ],
  ])('says so when %s', async (_name, answer, words) => {
    readStatus.mockReturnValue(answer)
    const { text } = await open('Energy')
    expect(text()).toContain(words)
  })

  it('asks for new figures every 15 seconds, and only while it is open', async () => {
    vi.useFakeTimers({
      toFake: ['clearInterval', 'setInterval'],
    })
    const { click, page, text } = await open('Energy')
    expect(readStatus).toHaveBeenCalledTimes(1)
    const next = status()
    next.status!.monitors![0].watts = 500
    readStatus.mockReturnValue(next)
    vi.advanceTimersByTime(15000)
    await flushPromises()
    expect(readStatus).toHaveBeenCalledTimes(2)
    expect(text()).toContain('500 W')

    await click('Support')
    vi.advanceTimersByTime(60000)
    expect(readStatus).toHaveBeenCalledTimes(2)
    await click('Energy')
    expect(readStatus).toHaveBeenCalledTimes(3)
    page.unmount()
    vi.advanceTimersByTime(60000)
    expect(readStatus).toHaveBeenCalledTimes(3)
  })
})

describe('the energy devices', () => {
  it('are each there once, with the name of the fridge and not of its Keurig', async () => {
    const { input, page, switchOf } = await open('Energy', 'Devices')
    const rows = page.findAll('form .uk-card').slice(1).map(card => `${card.find('h6').text()} ${card.find('.uk-hint').text()}`)
    expect(rows).toEqual([
      'Ice Maker opal',
      'Kitchen Fridge Refrigerator, also Keurig',
      'Old Dryer Unknown type',
      'Washer Washer',
    ])
    expect(switchOf('Washer', 'Show Energy').element.checked).toBe(true)
    expect(input('Washer protocol').element.value).toBe('matter')
    expect(input('Washer Heater watts').element.value).toBe('2000')
    expect(input('Washer Motor watts').element.placeholder).toBe('150')
    expect(input('Washer Spin watts').element.disabled).toBe(false)
    expect(input('Kitchen Fridge Spin watts').element.disabled).toBe(true)
  })

  it('change nothing when they are saved as they are', async () => {
    const { click, host } = await open('Energy', 'Devices')
    await click('Save Energy Settings')
    expect(host.saved).toEqual([before])
  })

  it('are saved right away, with all other changes of this visit, and without default values', async () => {
    const { box, choose, click, host, input, switchOf } = await open('My Devices')
    await choose('Device', 'Ice Maker')
    await click('Hide this device from Apple Home')
    await click('Energy')
    await click('Devices')
    await switchOf('Kitchen Fridge', 'Show Energy').setValue(true)
    await input('Kitchen Fridge Standby watts').setValue('50')
    await input('Washer protocol').setValue('hap')
    await switchOf('Washer', 'Show Watts as Lux').setValue(true)
    await input('Washer Heater watts').setValue('')
    await box('Electricity Rate per kWh').setValue('0.4')
    await box('Currency Symbol').setValue('£')
    await click('Save Energy Settings')
    expect(host.saved).toEqual([
      {
        ...before,
        devices: [
          {
            applianceId: 'washer',
            configDeviceName: 'Washer',
            showEnergy: true,
            showEnergyInHome: true,
          },
          oldDryer,
          { applianceId: 'OPAL', configDeviceName: 'Ice Maker', hide_device: true },
          {
            applianceId: 'FRIDGE',
            configDeviceName: 'Kitchen Fridge',
            showEnergy: true,
            energyStandbyWatts: 50,
          },
        ],
        options: { energyCostPerKwh: 0.4, energyCurrency: '£', refreshRate: 60 },
      },
    ])
  })

  it('can take the rate away, also when it was the only option', async () => {
    const { box, click, host } = await openWith({
      config: {
        ...sample.config,
        options: { energyCostPerKwh: 0.31 },
      },
    }, 'Energy', 'Devices')
    await box('Electricity Rate per kWh').setValue('')
    await click('Save Energy Settings')
    expect(host.saved[0]).not.toHaveProperty('options')
    await click('Overview')
    expect(host.saved[0].devices).toEqual(sample.config.devices)
  })

  it.each([
    [
      'Washer Heater watts',
      '10001',
      'Washer: wattages must be between 0 and 10000.',
    ],
    [
      'Washer Heater watts',
      '-1',
      'Washer: wattages must be between 0 and 10000.',
    ],
  ])('are not saved with a wrong number: %s %s', async (label, value, message) => {
    const { click, host, input } = await open('Energy', 'Devices')
    await input(label).setValue(value)
    await click('Save Energy Settings')
    expect(host.toasts).toEqual([
      { type: 'error', message, title: 'Not saved' },
    ])
    expect(host.saved).toEqual([before])
  })

  it('show the newest settings when the tab is opened again', async () => {
    const { choose, click, host, switchOf } = await open('Energy', 'Devices')
    await click('My Devices')
    await choose('Device', 'Washer')
    await click('Remove this device from the config')
    await click('Confirm: Remove this device from the config')
    await click('Energy')
    expect(switchOf('Washer', 'Show Energy').element.checked).toBe(false)
    await click('Save Energy Settings')
    expect(host.saved[0].devices).toEqual([oldDryer])
  })
})

describe('calibrate', () => {
  it('works out wattages that fit a real meter, and saves them', async () => {
    const { box, click, host, text } = await open('Energy', 'Calibrate')
    expect(box('Estimated kWh').element.value).toBe('0.8')
    await box('Measured kWh').setValue('0.4')
    expect(text()).toContain('50% of the estimate')
    expect(text()).toMatch(/Standby\s*2 W\s*2 W/)
    expect(text()).toMatch(/Motor\s*150 W\s*75 W/)
    expect(text()).toMatch(/Heater\s*2000 W\s*1000 W/)
    expect(text()).not.toContain('times the estimate')
    await click('Apply These Wattages')
    expect(host.saved).toEqual([
      {
        ...before,
        devices: [
          {
            ...washer,
            energyStandbyWatts: 2,
            energyMotorWatts: 75,
            energySpinWatts: 200,
            energyHeaterWatts: 1000,
          },
          oldDryer,
        ],
      },
    ])
    expect(text()).not.toContain('Apply These Wattages')
  })

  it('compares whole days of an appliance that is always on, and changes its average', async () => {
    const { box, choose, click, host, page, text } = await open('Energy', 'Calibrate')
    await choose('Appliance', 'Kitchen Fridge (Refrigerator)')
    await box('Measured kWh').setValue('2.16')
    expect(text()).toContain('Enter the estimated kWh, or pick a cycle that has one.')
    // Today is not over, so it cannot be compared
    expect(page.find('[aria-label="Cycle to compare"]').text()).not.toContain(dayKey(dayStart(0)))
    await choose('Cycle to compare', `${dayKey(dayStart(1))}: 1.08 kWh`)
    expect(text()).toMatch(/Standby\s*45 W\s*90 W/)
    expect(text()).toMatch(/Motor\s*60 W\s*60 W/)
    expect(text()).not.toMatch(/Spin\s*0 W/)
    expect(text()).toContain('share one set of wattages')
    await click('Apply These Wattages')
    expect(host.saved[0].devices[2]).toEqual({
      applianceId: 'FRIDGE',
      energyStandbyWatts: 90,
      energyMotorWatts: 60,
      energySpinWatts: 0,
      energyHeaterWatts: 0,
    })
  })

  it('has the newest cycles when the tab is opened again', async () => {
    const { box, click } = await open('Energy', 'Calibrate')
    await click('Support')
    const next = status()
    next.status!.history!.cycles![0].kwh = 0.9
    readStatus.mockReturnValue(next)
    await click('Energy')
    expect(box('Estimated kWh').element.value).toBe('0.9')
  })

  it.each([
    ['0', 'Enter the measured kWh as a number above 0.'],
    ['8', 'That is 10.0 times the estimate.'],
  ])('warns about a measurement of %s kWh', async (value, words) => {
    const { box, text } = await open('Energy', 'Calibrate')
    await box('Measured kWh').setValue(value)
    expect(text()).toContain(words)
  })
})

describe('diagnostics', () => {
  it('show the readings, and can be copied for a bug report', async () => {
    const reports: string[] = []
    document.execCommand = () => {
      reports.push(document.querySelector('textarea')!.value)
      return true
    }
    const { click, host, text } = await open('Energy', 'Diagnostics')
    expect(text()).toContain('Plugin 1.2.3, status updated 10 s ago')
    expect(text()).toContain('Matter unavailable: Matter is not enabled for this bridge')
    expect(text()).toContain('heater 2000 (default 1800)')
    expect(text()).toContain('Last reading 20 s ago.')
    expect(text()).toContain('0x9999=01')

    await click('Copy for a Bug Report')
    expect(host.toasts.at(-1)!.title).toBe('Copied')
    expect(reports[0]).toContain('[washer] Washer - Washer Running\nprotocol: wanted matter, using hap (fallback: Matter is not enabled for this bridge), matter registered false\nnow: 1952 W, active true, Wash, 40 °C, total 12.3 kWh\nlast reading: 20 s ago')
    expect(reports[0]).toContain('readings: 0x2000=02\nraw power readings: none')
  })
})
