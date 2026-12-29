/* eslint-disable antfu/no-import-dist, antfu/no-import-node-modules-by-path --
   Homebridge does not export the class which gives a plugin its accessories, and
   these tests need the real ones. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { HomebridgeAPI } from '../../node_modules/homebridge/dist/api.js'
import { geApi } from '../geApi.js'
import { ERD_TYPES } from '../settings.js'
import { SmartHQAdvantium } from './advantium.js'
import { SmartHQBeverageCenter } from './beverageCenter.js'
import { SmartHQDehumidifier } from './dehumidifier.js'
import { SmartHQMicrowave } from './microwave.js'
import { SmartHQOven } from './oven.js'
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

  beforeEach(() => {
    vi.useFakeTimers()
    api = new HomebridgeAPI()
    accessory = new api.platformAccessory('Appliance', api.hap.uuid.generate('appliance'))
    failing = () => false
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
    const control = new Device({
      api,
      log: {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
      },
      config: {},
      Service: api.hap.Service,
      Characteristic: api.hap.Characteristic,
      accessories: [],
      getLiveErd: () => undefined,
      getLastErd: () => undefined,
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
    expect(after).not.toContain('Lower Oven Light')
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

  it('include Smart Dry on a dehumidifier when its read fails', async () => {
    erds = { [ERD_TYPES.AC_AVAILABLE_FAN_SPEEDS]: '17' }
    await start(SmartHQDehumidifier, { showSmartDrySwitch: true })
    failing = () => true

    expect(await start(SmartHQDehumidifier, { showSmartDrySwitch: true })).toContain('Smart Dry')
  })
})
