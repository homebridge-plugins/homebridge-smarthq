/* eslint-disable antfu/no-import-dist, antfu/no-import-node-modules-by-path --
   Homebridge does not export the class which gives a plugin its accessories, and
   these tests need the real ones. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { HomebridgeAPI } from '../../node_modules/homebridge/dist/api.js'
import { geApi } from '../geApi.js'
import { endNoResponse } from '../no-response.js'
import { ERD_TYPES } from '../settings.js'
import { SmartHQAdvantium } from './advantium.js'
import { SmartHQBeverageCenter } from './beverageCenter.js'
import { SmartHQClothesDryer } from './clothesDryer.js'
import { SmartHQClothesWasher } from './clothesWasher.js'
import { SmartHQCombinationWasherDryer } from './combinationWasherDryer.js'
import { SmartHQDehumidifier } from './dehumidifier.js'
import { SmartHQDishDrawer } from './dishDrawer.js'
import { SmartHQDishWasher } from './dishwasher.js'
import { SmartHQMicrowave } from './microwave.js'
import { SmartHQOven } from './oven.js'
import { SmartHQWaterFilter } from './waterFilter.js'
import { SmartHQWaterSoftener } from './waterSoftener.js'

vi.mock('../geApi.js', () => ({
  geApi: {
    get: vi.fn(),
    post: vi.fn(),
  },
}))

const doubleOven: Record<string, string> = {
  [ERD_TYPES.UPPER_OVEN_LIGHT]: '01',
  [ERD_TYPES.UPPER_OVEN_REMOTE_ENABLED]: '01',
  [ERD_TYPES.UPPER_OVEN_PROBE_PRESENT]: '01',
  [ERD_TYPES.COOKTOP_STATUS]: '01',
  [ERD_TYPES.OVEN_CONFIGURATION]: '0888',
  [ERD_TYPES.LOWER_OVEN_LIGHT]: '01',
  [ERD_TYPES.LOWER_OVEN_RAW_TEMPERATURE]: '0168',
  [ERD_TYPES.LOWER_OVEN_COOK_MODE]: '01015E00000000000000000000',
  [ERD_TYPES.LOWER_OVEN_PROBE_PRESENT]: '01',
}
const withoutLowerTemperature = Object.fromEntries(Object.entries(doubleOven).filter(([erd]) => erd !== ERD_TYPES.LOWER_OVEN_RAW_TEMPERATURE))

const OPTIONAL_TILES = [
  'Cooktop',
  'Lower Cook Time',
  'Lower Oven Light',
  'Lower Probe Temperature',
  'Oven Light',
  'Probe Temperature',
  'Remote Enabled',
]

/**
 * A read which failed was taken for "this appliance does not have it", and the
 * tile was removed. HomeKit then drops it from scenes and automations, also when
 * it is back after the next restart.
 */
describe('the tiles of an appliance after a restart', () => {
  let api: any
  let accessory: any
  let erds: Record<string, string>
  let failing: (erd: string) => boolean
  let lastControl: any
  /** What was pushed, and what of it is from before a long time without the live connection */
  let pushed: Record<string, string>
  let outdated: Set<string>
  let log: any

  beforeEach(() => {
    vi.useFakeTimers()
    api = new HomebridgeAPI()
    accessory = new api.platformAccessory('Appliance', api.hap.uuid.generate('appliance'))
    failing = () => false
    pushed = {}
    outdated = new Set()
    log = {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    }
    vi.mocked(geApi.get).mockReset().mockImplementation(async (url: string) => {
      const erd = url.split('/').at(-1)!
      if (failing(erd) || erds[erd] === undefined) {
        throw Object.assign(new Error('no value'), {
          response: {
            status: failing(erd)
              ? 503
              : 400,
          },
        })
      }
      return {
        data: { value: erds[erd] },
      }
    })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  async function start(Device: any, options = {}): Promise<string[]> {
    const device = { applianceId: 'appliance', nickname: 'Appliance', ...options }
    accessory.context = { device }
    // As the platform does for a restored accessory
    endNoResponse(api.hap, accessory)
    const control = new Device({
      api,
      log,
      config: {},
      Service: api.hap.Service,
      Characteristic: api.hap.Characteristic,
      accessories: [],
      getLiveErd: () => undefined,
      getLastErd: (_id: string, erd: string) => pushed[erd],
      isLastErdOutdated: (_id: string, erd: string) => outdated.has(erd),
    }, accessory, device)
    await vi.advanceTimersByTimeAsync(10)
    control.shutdown?.()
    lastControl = control
    return accessory.services.map((service: any) => service.displayName).sort()
  }

  describe.each([
    [
      'a lower oven thermostat',
      doubleOven,
      ['Lower Oven', 'Lower Oven Temperature'],
    ],
    [
      'a lower oven switch',
      withoutLowerTemperature,
      ['Lower Oven Bake'],
    ],
  ])('of an oven with %s', (_name, values, lowerTiles) => {
    it.each([
      [
        'every read',
        () => true,
      ],
      ...Object.keys(doubleOven).map((failed): [string, (erd: string) => boolean] => [
        `the read of ${failed}`,
        erd => erd === failed,
      ]),
    ])('stay when %s fails', async (_read, fails) => {
      erds = values
      const before = await start(SmartHQOven)
      expect(before).toEqual(expect.arrayContaining([
        ...OPTIONAL_TILES,
        ...lowerTiles,
      ]))

      failing = fails
      expect(await start(SmartHQOven)).toEqual(before)
    })
  })

  it('are only removed after the oven answered that it does not have them', async () => {
    erds = doubleOven
    await start(SmartHQOven)

    erds = {}
    const after = await start(SmartHQOven)
    expect(after).not.toContain('Oven Light')
    expect(after).not.toContain('Remote Enabled')
  })

  it('are not added while it is not known whether the oven has them', async () => {
    erds = doubleOven
    failing = () => true
    const tiles = await start(SmartHQOven)

    for (const tile of [
      ...OPTIONAL_TILES,
      'Lower Oven',
      'Lower Oven Bake',
      'Lower Oven Temperature',
    ]) {
      expect(tiles).not.toContain(tile)
    }
  })

  it('follow the oven again when they were kept without an answer', async () => {
    erds = doubleOven
    await start(SmartHQOven)
    failing = () => true
    await start(SmartHQOven)
    const light = accessory.getService('Oven Light').getCharacteristic(api.hap.Characteristic.On)
    await expect(light.handleGetRequest()).rejects.toBe(-70402)

    failing = () => false
    await expect(light.handleGetRequest()).resolves.toBe(true)
  })

  it.each([
    ['an Advantium oven', SmartHQAdvantium],
    ['a beverage center', SmartHQBeverageCenter],
    ['a microwave', SmartHQMicrowave],
    ['a water softener', SmartHQWaterSoftener],
  ])('say No Response for %s, as it does not work yet', async (_name, Device) => {
    erds = {}
    await start(Device)

    const { AccessoryInformation } = api.hap.Service
    const { ConfiguredName, Name } = api.hap.Characteristic
    const tiles = accessory.services
      .filter((service: any) => service.UUID !== AccessoryInformation.UUID)
      .flatMap((service: any) => service.characteristics)
      .filter((characteristic: any) => ![ConfiguredName.UUID, Name.UUID].includes(characteristic.UUID))
    expect(tiles.length).toBeGreaterThan(0)
    for (const tile of tiles) {
      await expect(tile.handleGetRequest()).rejects.toBe(-70402)
      if (tile.props.perms.includes('pw')) {
        await expect(tile.handleSetRequest(tile.value)).rejects.toBe(-70402)
      }
    }
  })

  /**
   * The tile was removed when the probe was unplugged, and got a new id when it was
   * back. HomeKit had then dropped it from its room, scenes and automations.
   */
  describe.each([
    [
      'the probe',
      'Probe Temperature',
      ERD_TYPES.UPPER_OVEN_PROBE_PRESENT,
      ERD_TYPES.UPPER_OVEN_PROBE_DISPLAY_TEMP,
    ],
    [
      'the probe of the lower oven',
      'Lower Probe Temperature',
      ERD_TYPES.LOWER_OVEN_PROBE_PRESENT,
      ERD_TYPES.LOWER_OVEN_PROBE_DISPLAY_TEMP,
    ],
  ])('include the one of %s', (_name, tile, present, temperature) => {
    const temperatureOf = (service: any) => service.getCharacteristic(api.hap.Characteristic.CurrentTemperature)
    const push = async (erd: string, value: string) => {
      erds[erd] = value
      lastControl.onErdUpdate(erd)
      await vi.advanceTimersByTimeAsync(10)
    }

    beforeEach(() => {
      erds = { ...doubleOven, [present]: '01', [temperature]: '008C' } // 140F
    })

    it('while it is unplugged, and then say No Response', async () => {
      await start(SmartHQOven)
      const service = accessory.getService(tile)
      await expect(temperatureOf(service).handleGetRequest()).resolves.toBe(60)

      await push(present, '00')
      expect(accessory.getService(tile)).toBe(service)
      expect(temperatureOf(service).statusCode).toBe(-70402)
      await expect(temperatureOf(service).handleGetRequest()).rejects.toBe(-70402)

      // The oven says 0 without a probe, which is no temperature
      await push(temperature, '0000')
      expect(temperatureOf(service).statusCode).toBe(-70402)

      await push(temperature, '0095')
      await push(present, '01')
      expect(accessory.getService(tile)).toBe(service)
      expect(temperatureOf(service).statusCode).toBe(0)
      expect(temperatureOf(service).value).toBe(65)
    })

    it('after a restart without a probe, and follow it again later', async () => {
      await start(SmartHQOven)
      const service = accessory.getService(tile)
      erds[present] = '00'
      await start(SmartHQOven)
      expect(accessory.getService(tile)).toBe(service)
      await expect(temperatureOf(service).handleGetRequest()).rejects.toBe(-70402)

      await push(present, '01')
      expect(temperatureOf(service).value).toBe(60)
    })

    it('only from the first time that a probe is plugged in, and saved at once', async () => {
      erds[present] = '00'
      expect(await start(SmartHQOven)).not.toContain(tile)
      const saved = vi.spyOn(api, 'updatePlatformAccessories')

      await push(present, '01')
      expect(accessory.getService(tile)).toBeDefined()
      expect(saved).toHaveBeenCalledWith([accessory])
    })

    it('until the user turns it off in the settings', async () => {
      await start(SmartHQOven)
      expect(await start(SmartHQOven, { showProbeTemperature: true })).toContain(tile)

      expect(await start(SmartHQOven, { showProbeTemperature: false })).not.toContain(tile)
      await push(present, '01')
      await push(temperature, '0095')
      expect(accessory.getService(tile)).toBeUndefined()

      expect(await start(SmartHQOven)).toContain(tile)
    })

    it('without a made-up 0 when it cannot be read', async () => {
      await start(SmartHQOven)
      failing = erd => erd === temperature
      await expect(temperatureOf(accessory.getService(tile)).handleGetRequest()).rejects.toBe(-70402)
    })
  })

  /**
   * The plugin has no command for these. Some put the old value back, and some even
   * kept the new one, but Home and Siri said for all of them that it worked.
   */
  it.each([
    ['Cook Time', SmartHQOven],
    ['Lower Cook Time', SmartHQOven],
    ['Dishwasher', SmartHQDishWasher],
    ['Top Drawer', SmartHQDishDrawer],
    ['Bottom Drawer', SmartHQDishDrawer],
    ['Washer', SmartHQClothesWasher],
    ['Washer Running', SmartHQClothesWasher],
    ['Washer Door Lock', SmartHQClothesWasher],
    ['Dryer', SmartHQClothesDryer],
    ['Dryer Running', SmartHQClothesDryer],
    ['Dryer Door Lock', SmartHQClothesDryer],
    ['Washer/Dryer', SmartHQCombinationWasherDryer],
    ['Washer/Dryer Running', SmartHQCombinationWasherDryer],
    ['Washer/Dryer Door Lock', SmartHQCombinationWasherDryer],
    ['Water Flow', SmartHQWaterFilter],
  ])('refuse a command to %s', async (tile, Device) => {
    erds = {
      ...doubleOven,
      [ERD_TYPES.UPPER_OVEN_CURRENT_STATE]: '01',
      [ERD_TYPES.LOWER_OVEN_CURRENT_STATE]: '01',
    }
    await start(Device, { showRunningSwitch: true })
    const { Active, LockTargetState, On } = api.hap.Characteristic
    const service = accessory.getService(tile)
    const control = [Active, On, LockTargetState]
      .filter(type => service.testCharacteristic(type))
      .map(type => service.getCharacteristic(type))[0]
    const before = control.value

    for (const value of [0, 1]) {
      await expect(control.handleSetRequest(value)).rejects.toBe(-70402)
    }
    expect(control.value).toBe(before)
  })

  it('add the Cooktop tile once when a live update comes during the check', async () => {
    erds = doubleOven
    failing = erd => erd === ERD_TYPES.COOKTOP_STATUS
    await start(SmartHQOven)
    failing = () => false
    await Promise.all([
      lastControl.syncCooktopSensor(),
      lastControl.syncCooktopSensor(),
    ])

    expect(accessory.services.filter((service: any) => service.displayName === 'Cooktop')).toHaveLength(1)
  })

  /**
   * Some ovens refuse to have their state read, and only send its changes. One that
   * was on at the start of Homebridge then looked off.
   */
  describe('of an oven that does not give its state', () => {
    const states = () => {
      const { Active, CurrentHeatingCoolingState, InUse, On, TargetHeatingCoolingState } = api.hap.Characteristic
      return [
        ['Oven', TargetHeatingCoolingState],
        ['Oven', CurrentHeatingCoolingState],
        ['Cook Time', Active],
        ['Cook Time', InUse],
        ['Appliance Bake', On],
        ['Lower Oven', TargetHeatingCoolingState],
        ['Lower Oven', CurrentHeatingCoolingState],
        ['Lower Oven Bake', On],
        ['Lower Cook Time', Active],
        ['Lower Cook Time', InUse],
      ]
        .filter(([tile]) => accessory.getService(tile))
        .map(([tile, type]): [string, any] => [
          tile,
          accessory.getService(tile).getCharacteristic(type),
        ])
    }
    const running = {
      [ERD_TYPES.UPPER_OVEN_COOK_MODE]: '01015E00000000000000000000',
      [ERD_TYPES.UPPER_OVEN_CURRENT_STATE]: '01',
      [ERD_TYPES.LOWER_OVEN_CURRENT_STATE]: '01',
    }

    it.each([
      ['a lower oven thermostat', doubleOven],
      ['a lower oven switch', withoutLowerTemperature],
    ])('say No Response with %s, and not off', async (_name, values) => {
      erds = {
        ...values,
        ...running,
      }
      await start(SmartHQOven, { showBakeSwitch: true })
      expect(states().length).toBeGreaterThanOrEqual(8)
      for (const [, state] of states()) {
        expect(Number(await state.handleGetRequest())).toBe(1)
      }

      for (const erd of [
        ERD_TYPES.LOWER_OVEN_COOK_MODE,
        ...Object.keys(running),
      ]) {
        delete erds[erd]
      }
      for (const [tile, state] of states()) {
        await expect(state.handleGetRequest(), `${tile} ${state.displayName}`).rejects.toBe(-70402)
      }
    })

    it.each([
      ['Lower Oven', 'TargetHeatingCoolingState', doubleOven],
      ['Lower Oven Bake', 'On', withoutLowerTemperature],
    ])('say No Response for %s after a restart, and still turn it off', async (tile, type, values) => {
      erds = {
        ...values,
        ...running,
      }
      const before = await start(SmartHQOven)
      vi.mocked(geApi.post).mockClear()

      erds = {
        ...values,
        ...running,
      }
      delete erds[ERD_TYPES.LOWER_OVEN_COOK_MODE]
      delete erds[ERD_TYPES.LOWER_OVEN_RAW_TEMPERATURE]
      expect(await start(SmartHQOven)).toEqual(before)
      const control = accessory.getService(tile).getCharacteristic(api.hap.Characteristic[type])
      await expect(control.handleGetRequest()).rejects.toBe(-70402)
      await control.handleSetRequest(type === 'On'
        ? false
        : 0)
      expect(geApi.post).toHaveBeenCalledWith(
        `/appliance/appliance/erd/${ERD_TYPES.LOWER_OVEN_COOK_MODE}`,
        expect.objectContaining({ value: '00000000000000000000000000' }),
      )
    })

    it('leave a mode switch as it was at the start', async () => {
      erds = {
        ...doubleOven,
        ...running,
      }
      await start(SmartHQOven, { showBakeSwitch: true })
      const bake = accessory.getService('Appliance Bake').getCharacteristic(api.hap.Characteristic.On)
      expect(bake.value).toBe(true)

      erds = doubleOven
      await start(SmartHQOven, { showBakeSwitch: true })
      expect(bake.value).toBe(true)
      await expect(bake.handleGetRequest()).rejects.toBe(-70402)
    })
  })

  /** A hot oven looked cold: the tile said 0, or the temperature from before. */
  it.each([
    [
      'Oven',
      ERD_TYPES.UPPER_OVEN_RAW_TEMPERATURE,
    ],
    [
      'Lower Oven',
      ERD_TYPES.LOWER_OVEN_RAW_TEMPERATURE,
    ],
    [
      'Lower Oven Temperature',
      ERD_TYPES.LOWER_OVEN_RAW_TEMPERATURE,
    ],
  ])('say No Response for the temperature of %s when there is none', async (tile, erd) => {
    erds = { ...doubleOven, [erd]: '0168' } // 360F
    await start(SmartHQOven)
    const read = () => accessory.getService(tile).getCharacteristic(api.hap.Characteristic.CurrentTemperature).handleGetRequest()
    await expect(read()).resolves.toBeCloseTo(182.2, 0)

    failing = failed => failed === erd
    await expect(read()).rejects.toBe(-70402)
    failing = () => false
    await expect(read()).resolves.toBeCloseTo(182.2, 0)

    // Some ovens refuse it until they heat
    delete erds[erd]
    await expect(read()).rejects.toBe(-70402)
  })

  /**
   * Some ovens give no temperature while they are off, which is normal (#170). Only
   * an oven that says it is off may show the last known one: a hot oven must not look
   * cold, so all others say No Response.
   */
  describe.each([
    [
      'Oven',
      ERD_TYPES.UPPER_OVEN_RAW_TEMPERATURE,
      ERD_TYPES.UPPER_OVEN_CURRENT_STATE,
    ],
    [
      'Lower Oven',
      ERD_TYPES.LOWER_OVEN_RAW_TEMPERATURE,
      ERD_TYPES.LOWER_OVEN_CURRENT_STATE,
    ],
    [
      'Lower Oven Temperature',
      ERD_TYPES.LOWER_OVEN_RAW_TEMPERATURE,
      ERD_TYPES.LOWER_OVEN_CURRENT_STATE,
    ],
  ])('show for the temperature of %s', (tile, raw, state) => {
    const temperature = () => accessory.getService(tile).getCharacteristic(api.hap.Characteristic.CurrentTemperature)
    const read = () => temperature().handleGetRequest()
    const push = async (erd: string, value: string) => {
      erds[erd] = value
      pushed[erd] = value
      outdated.delete(erd)
      lastControl.onErdUpdate(erd)
      await vi.advanceTimersByTimeAsync(10)
    }
    /** GE refuses the temperature, and a pushed one is too old */
    const refuse = () => {
      delete erds[raw]
      outdated.add(raw)
    }

    beforeEach(async () => {
      erds = { ...doubleOven, [raw]: '0168', [state]: '00' } // 360F
      await start(SmartHQOven)
    })

    it('the last known one while it is off and gives none', async () => {
      await expect(read()).resolves.toBeCloseTo(182.2, 0)
      refuse()
      await expect(read()).resolves.toBeCloseTo(182.2, 0)
      expect(temperature().statusCode).toBe(0)
      expect(log.warn).not.toHaveBeenCalled()
    })

    it('the last known one while it is off, also when that was before a lost live connection', async () => {
      await push(raw, '00D4') // 212F
      refuse()
      await expect(read()).resolves.toBe(100)

      erds[state] = '01'
      await expect(read()).rejects.toBe(-70402)
    })

    it('the last known one after a restart', async () => {
      await push(raw, '00D4')
      const before = temperature()
      refuse()
      pushed = {}
      await start(SmartHQOven)
      expect(temperature()).toBe(before)
      await expect(read()).resolves.toBe(100)
    })

    it('an error while it is on and gives none', async () => {
      await read()
      refuse()
      erds[state] = '01'
      await expect(read()).rejects.toBe(-70402)
    })

    it('an error while it does not say whether it is on', async () => {
      await read()
      refuse()
      delete erds[state]
      await expect(read()).rejects.toBe(-70402)
    })

    it.each([
      [
        'its temperature',
        () => (erd: string) => erd === raw,
      ],
      [
        'its state',
        () => (erd: string) => erd === state,
      ],
      [
        'everything',
        () => () => true,
      ],
    ])('an error while the read of %s fails', async (_read, fails) => {
      await read()
      refuse()
      failing = fails()
      await expect(read()).rejects.toBe(-70402)
    })

    it('an error from the moment that it starts to heat, until it gives one', async () => {
      await read()
      refuse()
      await expect(read()).resolves.toBeCloseTo(182.2, 0)

      await push(state, '01')
      expect(temperature().statusCode).toBe(-70402)

      await push(raw, '00D4')
      expect(temperature().statusCode).toBe(0)
      expect(temperature().value).toBe(100)

      // Just turned off, so still hot
      refuse()
      await push(state, '00')
      expect(temperature().statusCode).toBe(0)
      expect(temperature().value).toBe(100)
      await expect(read()).resolves.toBe(100)
    })

    it('the newest one, also when an older answer comes later', async () => {
      refuse()
      const readState = lastControl.readErdOrFail.bind(lastControl)
      let answer = () => {}
      let reads = 0
      lastControl.readErdOrFail = async (erd: string) => {
        const current = await readState(erd)
        // The second read of the state is the one for the temperature
        if (erd === state && ++reads === 2) {
          await new Promise<void>((resolve) => {
            answer = resolve
          })
        }
        return current
      }
      await push(state, '01')
      await push(raw, '00D4')
      answer()
      await vi.advanceTimersByTimeAsync(10)
      expect(temperature().statusCode).toBe(0)
      expect(temperature().value).toBe(100)
    })

    it('a warning in the log only when that is a problem, and then once', async () => {
      const warnings = () => log.warn.mock.calls.map(([, text]: string[]) => text)
      refuse()
      await read()
      expect(warnings()).toEqual([])

      erds[state] = '01'
      await expect(read()).rejects.toBe(-70402)
      await expect(read()).rejects.toBe(-70402)
      expect(warnings()).toEqual([
        expect.stringContaining('oven is on but does not report its temperature'),
      ])

      delete erds[state]
      await expect(read()).rejects.toBe(-70402)
      await expect(read()).rejects.toBe(-70402)
      expect(warnings()).toHaveLength(2)
      expect(warnings()[1]).toContain('oven does not say whether it is on')
    })
  })

  describe('show the temperature of an oven that is off', () => {
    const temperatureOf = (tile: string) => accessory.getService(tile).getCharacteristic(api.hap.Characteristic.CurrentTemperature)
    const off = {
      [ERD_TYPES.UPPER_OVEN_CURRENT_STATE]: '00',
      [ERD_TYPES.LOWER_OVEN_CURRENT_STATE]: '00',
    }

    it('as 0 when it never gave one', async () => {
      erds = { ...off }
      await start(SmartHQOven)
      await expect(temperatureOf('Oven').handleGetRequest()).resolves.toBe(0)
    })

    it('as 0 on the lower thermostat when it never gave one', async () => {
      erds = {
        ...doubleOven,
        ...off,
      }
      await start(SmartHQOven)
      delete erds[ERD_TYPES.LOWER_OVEN_COOK_MODE]
      delete erds[ERD_TYPES.LOWER_OVEN_RAW_TEMPERATURE]
      await start(SmartHQOven)
      await expect(temperatureOf('Lower Oven').handleGetRequest()).resolves.toBe(0)
    })

    it('as the one that was pushed before the oven was set up', async () => {
      erds = { ...off }
      pushed[ERD_TYPES.UPPER_OVEN_RAW_TEMPERATURE] = '00D4'
      await start(SmartHQOven)
      outdated.add(ERD_TYPES.UPPER_OVEN_RAW_TEMPERATURE)
      await expect(temperatureOf('Oven').handleGetRequest()).resolves.toBe(100)
    })

    it('as the one of the lower oven at the start', async () => {
      erds = {
        ...doubleOven,
        ...off,
      }
      await start(SmartHQOven)
      delete erds[ERD_TYPES.LOWER_OVEN_RAW_TEMPERATURE]
      await expect(temperatureOf('Lower Oven').handleGetRequest()).resolves.toBeCloseTo(182.2, 0)
    })

    it('the same on both tiles of the lower oven, also when only one was read before', async () => {
      erds = {
        ...doubleOven,
        ...off,
      }
      await start(SmartHQOven)
      erds[ERD_TYPES.LOWER_OVEN_RAW_TEMPERATURE] = '00D4'
      await temperatureOf('Lower Oven').handleGetRequest()
      delete erds[ERD_TYPES.LOWER_OVEN_RAW_TEMPERATURE]
      await expect(temperatureOf('Lower Oven').handleGetRequest()).resolves.toBe(100)
      await expect(temperatureOf('Lower Oven Temperature').handleGetRequest()).resolves.toBe(100)
    })

    describe('with the number of the front panel', () => {
      beforeEach(async () => {
        erds = { ...off, [ERD_TYPES.UPPER_OVEN_DISPLAY_TEMPERATURE]: '00D4' }
        await start(SmartHQOven, { ovenTemperatureSource: 'display' })
        await expect(temperatureOf('Oven').handleGetRequest()).resolves.toBe(100)
      })

      it.each([
        ['nothing', undefined],
        ['0', '0000'],
      ])('as the last known one when the panel gives %s', async (_name, value) => {
        delete erds[ERD_TYPES.UPPER_OVEN_DISPLAY_TEMPERATURE]
        if (value) {
          erds[ERD_TYPES.UPPER_OVEN_DISPLAY_TEMPERATURE] = value
        }
        await expect(temperatureOf('Oven').handleGetRequest()).resolves.toBe(100)

        erds[ERD_TYPES.UPPER_OVEN_CURRENT_STATE] = '01'
        await expect(temperatureOf('Oven').handleGetRequest()).rejects.toBe(-70402)
      })

      it('as No Response when the panel cannot be read', async () => {
        failing = erd => erd === ERD_TYPES.UPPER_OVEN_DISPLAY_TEMPERATURE
        await expect(temperatureOf('Oven').handleGetRequest()).rejects.toBe(-70402)

        // The sensor of the oven is then still good enough
        erds[ERD_TYPES.UPPER_OVEN_RAW_TEMPERATURE] = '0168'
        lastControl.unsupportedErds.clear()
        await expect(temperatureOf('Oven').handleGetRequest()).resolves.toBeCloseTo(182.2, 0)
      })
    })
  })

  /**
   * A lower oven that gave no temperature at the start was taken for one that has none
   * (#116). Some ovens only give it while they heat (#8, #109), so a restart while the
   * oven was off removed tiles, and HomeKit dropped them from scenes and automations.
   */
  describe('of a lower oven that gives no temperature while it is off', () => {
    const { LOWER_OVEN_COOK_MODE, LOWER_OVEN_CURRENT_STATE, LOWER_OVEN_LIGHT, LOWER_OVEN_RAW_TEMPERATURE, OVEN_CONFIGURATION } = ERD_TYPES
    const NO_MODE = '00000000000000000000000000'
    const BAKE = '01015E00000000000000000000'
    const on = {
      ...doubleOven,
      [LOWER_OVEN_CURRENT_STATE]: '01',
    }
    const off = {
      ...withoutLowerTemperature,
      [LOWER_OVEN_COOK_MODE]: NO_MODE,
      [LOWER_OVEN_CURRENT_STATE]: '00',
    }
    /** What a single oven answers (#109) */
    const single = {
      [ERD_TYPES.UPPER_OVEN_CURRENT_STATE]: '00',
      [OVEN_CONFIGURATION]: '0880',
      [LOWER_OVEN_CURRENT_STATE]: 'CC',
      [ERD_TYPES.LOWER_OVEN_DISPLAY_TEMPERATURE]: '0000',
    }
    const characteristic = (tile: string, type: string) => accessory.getService(tile).getCharacteristic(api.hap.Characteristic[type])
    const read = (tile: string, type: string) => characteristic(tile, type).handleGetRequest()
    const lowerTiles = (tiles: string[]) => tiles.filter(name => name.startsWith('Lower'))
    const push = async (erd: string, value: string) => {
      erds[erd] = value
      pushed[erd] = value
      lastControl.onErdUpdate(erd)
      await vi.advanceTimersByTimeAsync(10)
    }
    /** The live updates of an oven that starts to heat, in the order seen in #8 */
    const heat = async () => {
      await push(LOWER_OVEN_COOK_MODE, BAKE)
      await push(LOWER_OVEN_CURRENT_STATE, '01')
      await push(LOWER_OVEN_RAW_TEMPERATURE, '00D4') // 212F
    }
    const without = (values: Record<string, string>, ...codes: string[]) =>
      Object.fromEntries(Object.entries(values).filter(([erd]) => !codes.includes(erd)))
    const configured = (values: Record<string, string>, configuration?: string) => ({
      ...without(values, OVEN_CONFIGURATION),
      ...(configuration && { [OVEN_CONFIGURATION]: configuration }),
    })
    /** The very same ones: HomeKit does not have a new one in its room any more */
    const expectSameTiles = (services: any[]) => {
      expect(accessory.services).toHaveLength(services.length)
      services.forEach((service, i) => expect(accessory.services[i]).toBe(service))
    }
    const expectOffIsSent = async (tile: string, type: string, value: unknown, erd: string, sent: string) => {
      vi.mocked(geApi.post).mockClear()
      await characteristic(tile, type).handleSetRequest(value)
      expect(geApi.post).toHaveBeenCalledWith(`/appliance/appliance/erd/${erd}`, expect.objectContaining({ value: sent }))
    }

    describe.each([
      ['shows a second oven', '0888'],
      ['shows no second oven', '0880'],
      ['is not reported', undefined],
    ])('and whose configuration %s', (_name, configuration) => {
      it('all stay and work after a restart while it is off', async () => {
        erds = configured(on, configuration)
        const before = await start(SmartHQOven)
        expect(lowerTiles(before)).toEqual([
          'Lower Cook Time',
          'Lower Oven',
          'Lower Oven Light',
          'Lower Oven Temperature',
          'Lower Probe Temperature',
        ])
        await read('Lower Oven', 'CurrentTemperature')
        const services = [...accessory.services]

        erds = configured(off, configuration)
        await start(SmartHQOven)
        expectSameTiles(services)

        await expect(read('Lower Oven', 'TargetHeatingCoolingState')).resolves.toBe(0)
        await expect(read('Lower Cook Time', 'Active')).resolves.toBe(0)
        await expect(read('Lower Oven Light', 'On')).resolves.toBe(true)
        for (const tile of ['Lower Oven', 'Lower Oven Temperature']) {
          await expect(read(tile, 'CurrentTemperature')).resolves.toBeCloseTo(182.2, 0)
        }
        await expectOffIsSent('Lower Oven', 'TargetHeatingCoolingState', 0, LOWER_OVEN_COOK_MODE, NO_MODE)

        await heat()
        expect(characteristic('Lower Oven', 'TargetHeatingCoolingState').value).toBe(1)
        expect(characteristic('Lower Oven Temperature', 'CurrentTemperature').value).toBe(100)

        erds = configured(on, configuration)
        await start(SmartHQOven)
        expectSameTiles(services)
      })
    })

    it('stay and work when it answers nothing at all while it is off', async () => {
      erds = { ...on }
      const before = await start(SmartHQOven)

      erds = {}
      expect(lowerTiles(await start(SmartHQOven))).toEqual(lowerTiles(before))
      await expect(read('Lower Oven', 'CurrentTemperature')).rejects.toBe(-70402)
      await expectOffIsSent('Lower Oven', 'TargetHeatingCoolingState', 0, LOWER_OVEN_COOK_MODE, NO_MODE)
      await expectOffIsSent('Lower Oven Light', 'On', false, LOWER_OVEN_LIGHT, '00')
    })

    it('stay when it has no cook control', async () => {
      erds = without(configured(on), LOWER_OVEN_COOK_MODE)
      const before = await start(SmartHQOven)
      expect(before).not.toContain('Lower Oven')

      erds = without(configured(off), LOWER_OVEN_COOK_MODE)
      expect(await start(SmartHQOven)).toEqual(before)
    })

    it('say No Response for a kept temperature while it is on and gives none', async () => {
      erds = { ...on }
      await start(SmartHQOven)
      erds = { ...off, [LOWER_OVEN_CURRENT_STATE]: '01' }
      await start(SmartHQOven)
      for (const tile of ['Lower Oven', 'Lower Oven Temperature']) {
        await expect(read(tile, 'CurrentTemperature')).rejects.toBe(-70402)
      }
    })

    it('are a switch at a first installation, and get the temperature once it heats', async () => {
      erds = { ...off }
      const first = lowerTiles(await start(SmartHQOven))
      expect(first).toEqual([
        'Lower Cook Time',
        'Lower Oven Bake',
        'Lower Oven Light',
        'Lower Probe Temperature',
      ])
      const bakeSwitch = accessory.getService('Lower Oven Bake')
      const saved = vi.spyOn(api, 'updatePlatformAccessories')

      await heat()
      const after = accessory.services.map((service: any) => service.displayName)
      expect(lowerTiles(after).sort()).toEqual([...first, 'Lower Oven', 'Lower Oven Temperature'].sort())
      expect(accessory.getService('Lower Oven Bake')).toBe(bakeSwitch)
      expect(saved).toHaveBeenCalledExactlyOnceWith([accessory])
      // Before anybody opens the Home app
      expect(characteristic('Lower Oven', 'TargetHeatingCoolingState').value).toBe(1)
      expect(characteristic('Lower Oven', 'CurrentHeatingCoolingState').value).toBe(1)
      expect(characteristic('Lower Oven', 'CurrentTemperature').value).toBe(100)
      expect(characteristic('Lower Oven Temperature', 'CurrentTemperature').value).toBe(100)

      await push(LOWER_OVEN_RAW_TEMPERATURE, '00E6') // 230F
      expect(characteristic('Lower Oven', 'CurrentTemperature').value).toBe(110)
      expect(saved).toHaveBeenCalledOnce()

      pushed = {}
      erds = { ...off }
      expect(lowerTiles(await start(SmartHQOven))).toEqual(lowerTiles(after).sort())
    })

    it('come once it heats when nothing showed a second oven before', async () => {
      erds = configured(off, '0880')
      expect(lowerTiles(await start(SmartHQOven))).toEqual([])

      await heat()
      const after = accessory.services.map((service: any) => service.displayName)
      expect(lowerTiles(after).sort()).toEqual([
        'Lower Cook Time',
        'Lower Oven',
        'Lower Oven Light',
        'Lower Oven Temperature',
        'Lower Probe Temperature',
      ])
      expect(characteristic('Lower Cook Time', 'Active').value).toBe(1)
    })

    it('get no switch while the read of the temperature fails, and the thermostat when it works', async () => {
      erds = { ...on }
      failing = erd => erd === LOWER_OVEN_RAW_TEMPERATURE
      const tiles = await start(SmartHQOven)
      expect(tiles).toContain('Lower Cook Time')
      expect(tiles).not.toContain('Lower Oven Bake')
      expect(tiles).not.toContain('Lower Oven')

      failing = () => false
      await heat()
      expect(accessory.getService('Lower Oven')).toBeDefined()
      expect(accessory.getService('Lower Oven Bake')).toBeUndefined()
    })

    it('come only once when two live updates arrive together', async () => {
      erds = configured(off, '0880')
      await start(SmartHQOven)
      pushed[LOWER_OVEN_RAW_TEMPERATURE] = '00D4'
      lastControl.onErdUpdate(LOWER_OVEN_RAW_TEMPERATURE)
      lastControl.onErdUpdate(LOWER_OVEN_RAW_TEMPERATURE)
      await vi.advanceTimersByTimeAsync(10)

      const tiles = lowerTiles(accessory.services.map((service: any) => service.displayName))
      expect(tiles).toContain('Lower Oven')
      expect(new Set(tiles).size).toBe(tiles.length)
    })

    it('get the thermostat back next to a switch that replaced it, and both work', async () => {
      erds = { ...off }
      await start(SmartHQOven)
      const bakeSwitch = accessory.getService('Lower Oven Bake')

      erds = { ...on }
      const tiles = await start(SmartHQOven)
      expect(tiles).toEqual(expect.arrayContaining(['Lower Oven', 'Lower Oven Temperature']))
      expect(accessory.getService('Lower Oven Bake')).toBe(bakeSwitch)
      expect(log.info).toHaveBeenCalledWith('Appliance', expect.stringContaining('The Lower Oven Bake switch stays'))

      await push(LOWER_OVEN_COOK_MODE, NO_MODE)
      expect(characteristic('Lower Oven Bake', 'On').value).toBe(false)
      expect(characteristic('Lower Oven', 'TargetHeatingCoolingState').value).toBe(0)
      await push(LOWER_OVEN_COOK_MODE, BAKE)
      expect(characteristic('Lower Oven Bake', 'On').value).toBe(true)
      expect(characteristic('Lower Oven', 'TargetHeatingCoolingState').value).toBe(1)
      await expectOffIsSent('Lower Oven Bake', 'On', false, LOWER_OVEN_COOK_MODE, NO_MODE)
      await expectOffIsSent('Lower Oven', 'TargetHeatingCoolingState', 0, LOWER_OVEN_COOK_MODE, NO_MODE)
    })

    it('work again when only the thermostat was left', async () => {
      const { Thermostat } = api.hap.Service
      const thermostat = accessory.addService(Thermostat, 'Lower Oven', 'LowerOvenThermostat')
      erds = configured(off, '0880')
      expect(lowerTiles(await start(SmartHQOven))).toEqual(expect.arrayContaining([
        'Lower Cook Time',
        'Lower Oven',
        'Lower Oven Light',
      ]))
      expect(accessory.getService('Lower Oven')).toBe(thermostat)
      await expectOffIsSent('Lower Oven', 'TargetHeatingCoolingState', 0, LOWER_OVEN_COOK_MODE, NO_MODE)
    })

    it('never show a temperature for an oven that never gives one (#116)', async () => {
      const never = { ...off, [ERD_TYPES.LOWER_OVEN_DISPLAY_TEMPERATURE]: '0064' }
      erds = { ...never }
      const before = await start(SmartHQOven)
      expect(before).toContain('Lower Oven Bake')
      const services = [...accessory.services]

      await push(LOWER_OVEN_COOK_MODE, BAKE)
      await push(LOWER_OVEN_CURRENT_STATE, '01')
      await push(ERD_TYPES.LOWER_OVEN_DISPLAY_TEMPERATURE, '0064')
      expectSameTiles(services)

      for (const state of ['01', '00']) {
        erds = { ...never, [LOWER_OVEN_CURRENT_STATE]: state }
        await start(SmartHQOven)
        expectSameTiles(services)
      }
      expect(before).not.toContain('Lower Oven')
      expect(before).not.toContain('Lower Oven Temperature')
    })

    describe('and is not there at all (#109)', () => {
      const addOldTiles = () => {
        const { TemperatureSensor, Valve } = api.hap.Service
        accessory.addService(TemperatureSensor, 'Lower Oven Temperature', 'LowerOvenTemp')
        accessory.addService(Valve, 'Lower Cook Time', 'LowerCookTime')
      }

      it('are not added, also not when the single oven heats', async () => {
        erds = { ...single }
        expect(lowerTiles(await start(SmartHQOven))).toEqual([])
        await push(ERD_TYPES.UPPER_OVEN_CURRENT_STATE, '01')
        await push(ERD_TYPES.UPPER_OVEN_RAW_TEMPERATURE, '00D4')
        await push(LOWER_OVEN_CURRENT_STATE, 'CC')
        expect(lowerTiles(accessory.services.map((service: any) => service.displayName))).toEqual([])
      })

      it('are removed when v0.6.0 added them', async () => {
        addOldTiles()
        erds = { ...single }
        expect(lowerTiles(await start(SmartHQOven))).toEqual([])
      })

      it.each([
        LOWER_OVEN_RAW_TEMPERATURE,
        OVEN_CONFIGURATION,
        LOWER_OVEN_CURRENT_STATE,
      ])('are not removed while the read of %s fails', async (failed) => {
        addOldTiles()
        erds = { ...single }
        failing = erd => erd === failed
        expect(lowerTiles(await start(SmartHQOven))).toEqual(expect.arrayContaining(['Lower Cook Time', 'Lower Oven Temperature']))
      })
    })
  })

  /** Only its light, temperature sensor, probe and cook time followed the lower oven. */
  describe('of the lower oven follow what is done at its panel', () => {
    const off = {
      ...doubleOven,
      [ERD_TYPES.LOWER_OVEN_COOK_MODE]: '00000000000000000000000000',
      [ERD_TYPES.LOWER_OVEN_CURRENT_STATE]: '00',
    }
    const push = async (erd: string, value: string) => {
      erds[erd] = value
      lastControl.onErdUpdate(erd)
      await vi.advanceTimersByTimeAsync(10)
    }

    it('with a thermostat', async () => {
      erds = { ...off }
      await start(SmartHQOven)
      const { CurrentHeatingCoolingState, CurrentTemperature, TargetHeatingCoolingState, TargetTemperature } = api.hap.Characteristic
      const value = (type: any) => accessory.getService('Lower Oven').getCharacteristic(type).value
      expect(value(TargetHeatingCoolingState)).toBe(0)

      await push(ERD_TYPES.LOWER_OVEN_COOK_MODE, '01017700000000000000000000') // 375F
      expect(value(TargetHeatingCoolingState)).toBe(1)
      expect(value(TargetTemperature)).toBeCloseTo(190.5, 0)
      await push(ERD_TYPES.LOWER_OVEN_CURRENT_STATE, '01')
      expect(value(CurrentHeatingCoolingState)).toBe(1)
      await push(ERD_TYPES.LOWER_OVEN_RAW_TEMPERATURE, '00D4') // 212F
      expect(value(CurrentTemperature)).toBe(100)

      await push(ERD_TYPES.LOWER_OVEN_COOK_MODE, off[ERD_TYPES.LOWER_OVEN_COOK_MODE])
      await push(ERD_TYPES.LOWER_OVEN_CURRENT_STATE, '00')
      expect(value(TargetHeatingCoolingState)).toBe(0)
      expect(value(CurrentHeatingCoolingState)).toBe(0)
      // The next bake from HomeKit starts at the last temperature
      expect(value(TargetTemperature)).toBeCloseTo(190.5, 0)
    })

    it('with a bake switch', async () => {
      erds = Object.fromEntries(Object.entries(off).filter(([erd]) => erd !== ERD_TYPES.LOWER_OVEN_RAW_TEMPERATURE))
      await start(SmartHQOven)
      const bake = accessory.getService('Lower Oven Bake').getCharacteristic(api.hap.Characteristic.On)

      await push(ERD_TYPES.LOWER_OVEN_COOK_MODE, '01015E00000000000000000000')
      expect(bake.value).toBe(true)
      await push(ERD_TYPES.LOWER_OVEN_COOK_MODE, off[ERD_TYPES.LOWER_OVEN_COOK_MODE])
      expect(bake.value).toBe(false)
    })
  })

  /** They only changed when somebody opened the Home app, so no automation ran. */
  describe.each([
    ['a washer', 'Washer', SmartHQClothesWasher],
    ['a dryer', 'Dryer', SmartHQClothesDryer],
    ['a washer dryer', 'Washer/Dryer', SmartHQCombinationWasherDryer],
  ])('of %s follow the machine', (_name, label, Device) => {
    const idle = {
      [ERD_TYPES.LAUNDRY_MACHINE_STATE]: '00',
      [ERD_TYPES.LAUNDRY_CYCLE]: '08',
      [ERD_TYPES.LAUNDRY_TIME_REMAINING]: '0000',
      [ERD_TYPES.LAUNDRY_DOOR]: '01',
      [ERD_TYPES.LAUNDRY_DOOR_LOCK]: '00',
    }
    const push = async (erd: string, value: string) => {
      erds[erd] = value
      lastControl.onErdUpdate(erd, value)
      await vi.advanceTimersByTimeAsync(10)
    }
    const value = (tile: string, type: string) => accessory.getService(tile).getCharacteristic(api.hap.Characteristic[type]).value
    const shown = () => ({
      runs: value(`${label} Running`, 'On'),
      active: value(label, 'Active'),
      inUse: value(label, 'InUse'),
      seconds: value(label, 'RemainingDuration'),
      cycle: value('Cycle Status', 'MotionDetected'),
    })
    const stopped = {
      runs: false,
      active: 0,
      inUse: 0,
      seconds: 0,
      cycle: false,
    }

    beforeEach(async () => {
      erds = { ...idle }
      await start(Device, { showRunningSwitch: true })
    })

    it('when it starts and stops', async () => {
      erds[ERD_TYPES.LAUNDRY_TIME_REMAINING] = '0E10'
      await push(ERD_TYPES.LAUNDRY_MACHINE_STATE, '02')
      expect(shown()).toEqual({
        runs: true,
        active: 1,
        inUse: 1,
        seconds: 3600,
        cycle: true,
      })
      await push(ERD_TYPES.LAUNDRY_TIME_REMAINING, '0DD4')
      expect(shown().seconds).toBe(3540)

      await push(ERD_TYPES.LAUNDRY_MACHINE_STATE, '04') // the cycle is complete
      expect(shown()).toEqual(stopped)
    })

    it('when its door opens and locks', async () => {
      const door = () => value(`${label} Door`, 'ContactSensorState')
      const lock = () => [
        value(`${label} Door Lock`, 'LockCurrentState'),
        value(`${label} Door Lock`, 'LockTargetState'),
      ]
      await push(ERD_TYPES.LAUNDRY_DOOR, '00')
      expect(door()).toBe(1)
      await push(ERD_TYPES.LAUNDRY_DOOR, '01')
      expect(door()).toBe(0)
      await push(ERD_TYPES.LAUNDRY_DOOR_LOCK, '01')
      expect(lock()).toEqual([1, 1])
      await push(ERD_TYPES.LAUNDRY_DOOR_LOCK, '00')
      expect(lock()).toEqual([0, 0])
    })

    it('also when a slow answer comes after a newer update', async () => {
      const read = lastControl.readErdOrFail.bind(lastControl)
      let answer = () => {}
      lastControl.readErdOrFail = async (erd: string) => {
        const current = await read(erd)
        if (erd === ERD_TYPES.LAUNDRY_TIME_REMAINING && current === '0E10') {
          await new Promise<void>((resolve) => {
            answer = resolve
          })
        }
        return current
      }
      erds[ERD_TYPES.LAUNDRY_TIME_REMAINING] = '0E10'
      await push(ERD_TYPES.LAUNDRY_MACHINE_STATE, '02')
      await push(ERD_TYPES.LAUNDRY_MACHINE_STATE, '04')
      answer()
      await vi.advanceTimersByTimeAsync(10)
      expect(shown()).toEqual(stopped)
    })

    it.each([
      ['machine state', ERD_TYPES.LAUNDRY_MACHINE_STATE],
      ['cycle', ERD_TYPES.LAUNDRY_CYCLE],
    ])('with its cycle, also when the time left is pushed during a slow answer for the %s', async (_slow, slow) => {
      const read = lastControl.readErdOrFail.bind(lastControl)
      lastControl.readErdOrFail = async (erd: string) => {
        const current = await read(erd)
        if (erd === slow) {
          await new Promise(resolve => setTimeout(resolve, 1000))
        }
        return current
      }
      await push(ERD_TYPES.LAUNDRY_MACHINE_STATE, '02')
      await push(ERD_TYPES.LAUNDRY_TIME_REMAINING, '0DD4')
      await vi.advanceTimersByTimeAsync(1000)
      expect(shown()).toEqual({
        runs: true,
        active: 1,
        inUse: 1,
        seconds: 3540,
        cycle: true,
      })
    })
  })

  /** The sensor said "no leak" for a filter that reports nothing about leaks. */
  it.each([
    ['No Response when it reports nothing about leaks', {}, undefined],
    [
      'no leak when it only reports no flow alert',
      { [ERD_TYPES.WATER_FILTER_FLOW_ALERT]: '00' },
      0,
    ],
    [
      'no leak when it only reports no leak',
      { [ERD_TYPES.WATER_FILTER_LEAK_VALIDITY]: '00' },
      0,
    ],
    [
      'a leak when it only reports a flow alert',
      { [ERD_TYPES.WATER_FILTER_FLOW_ALERT]: '01' },
      1,
    ],
  ])('say for the leak sensor of a water filter %s', async (_name, values, expected) => {
    erds = values
    await start(SmartHQWaterFilter)
    const answer = accessory.getService('Water Leak').getCharacteristic(api.hap.Characteristic.LeakDetected).handleGetRequest()

    await (expected === undefined
      ? expect(answer).rejects.toBe(-70402)
      : expect(answer).resolves.toBe(expected))
  })

  it('include Smart Dry on a dehumidifier when its read fails', async () => {
    erds = { [ERD_TYPES.AC_AVAILABLE_FAN_SPEEDS]: '17' }
    await start(SmartHQDehumidifier, { showSmartDrySwitch: true })
    failing = () => true

    expect(await start(SmartHQDehumidifier, { showSmartDrySwitch: true })).toContain('Smart Dry')
  })
})
