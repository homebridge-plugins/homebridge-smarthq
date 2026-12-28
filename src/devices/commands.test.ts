/* eslint-disable antfu/no-import-dist, antfu/no-import-node-modules-by-path --
   Homebridge does not export the class which gives a plugin its accessories, and
   these tests need the real ones. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { HomebridgeAPI } from '../../node_modules/homebridge/dist/api.js'
import { geApi } from '../geApi.js'
import { ERD_TYPES } from '../settings.js'
import { SmartHQCoffeeMaker } from './coffeeMaker.js'
import { SmartHQDehumidifier } from './dehumidifier.js'
import { SmartHQHood } from './hood.js'
import { SmartHQKeurig } from './keurig.js'
import { SmartHQIceMaker } from './OpalIceMaker/index.js'
import { SmartHQOven } from './oven.js'
import { SmartHQRefrigerator } from './refrigerator.js'
import { SmartHQWaterHeater } from './waterHeater.js'

vi.mock('../geApi.js', () => ({
  geApi: {
    get: vi.fn(),
    post: vi.fn(),
  },
}))

const NO_RESPONSE = -70402

/** What the appliances answer. Everything else is not supported by them. */
const erds: Record<string, string> = {
  [ERD_TYPES.UPPER_OVEN_LIGHT]: '01',
  [ERD_TYPES.UPPER_OVEN_COOK_MODE]: '01015E00000000000000000000',
  [ERD_TYPES.LOWER_OVEN_LIGHT]: '01',
  [ERD_TYPES.LOWER_OVEN_COOK_MODE]: '01015E00000000000000000000',
  [ERD_TYPES.OVEN_CONFIGURATION]: '0888',
  [ERD_TYPES.TEMPERATURE_SETTING]: '2500',
  [ERD_TYPES.CCM_BREW_SETTINGS]: '03C304',
  [ERD_TYPES.OIM_LIGHT_LEVEL]: '02',
}

/**
 * A command which failed was only written to the log, and HomeKit was told it
 * worked. An oven which could not be turned off then showed off.
 */
describe('a command which does not reach the appliance', () => {
  const running: any[] = []

  beforeEach(() => {
    vi.useFakeTimers()
    vi.mocked(geApi.get).mockReset().mockImplementation(async (url: string) => {
      const value = erds[url.split('/').at(-1)!]
      if (value === undefined) {
        throw Object.assign(new Error('Bad Request'), {
          response: { status: 400 },
        })
      }
      return {
        data: { value },
      }
    })
    vi.mocked(geApi.post).mockReset()
  })

  afterEach(() => {
    running.splice(0).forEach(control => control.shutdown?.())
    vi.useRealTimers()
  })

  async function characteristicOf(Device: any, serviceName: string, characteristicName: string, options = {}) {
    const api: any = new HomebridgeAPI()
    const accessory = new api.platformAccessory('Appliance', api.hap.uuid.generate('appliance'))
    const device = { applianceId: 'appliance', nickname: 'Appliance', ...options }
    accessory.context = { device, userId: 'user' }
    const control = new Device({
      api,
      log: {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
        success: vi.fn(),
      },
      config: {},
      Service: api.hap.Service,
      Characteristic: api.hap.Characteristic,
      accessories: [],
      getLiveErd: () => undefined,
      debugLog: vi.fn(),
      debugSuccessLog: vi.fn(),
    }, accessory, device)
    running.push(control)
    await vi.advanceTimersByTimeAsync(10)
    return accessory.getService(serviceName).getCharacteristic(api.hap.Characteristic[characteristicName])
  }

  it.each([
    [
      SmartHQOven,
      'Oven',
      'TargetHeatingCoolingState',
      0,
    ],
    [
      SmartHQOven,
      'Oven',
      'TargetTemperature',
      200,
    ],
    [SmartHQOven, 'Oven Light', 'On', false],
    [
      SmartHQOven,
      'Lower Oven Light',
      'On',
      false,
    ],
    [
      SmartHQOven,
      'Lower Oven Bake',
      'On',
      false,
    ],
    [
      SmartHQOven,
      'OvenCookMode_BAKE',
      'On',
      false,
    ],
    [
      SmartHQWaterHeater,
      'Water Heater',
      'TargetHeatingCoolingState',
      0,
    ],
    [
      SmartHQWaterHeater,
      'Water Heater',
      'TargetTemperature',
      50,
    ],
    [
      SmartHQRefrigerator,
      'Fridge',
      'TargetTemperature',
      3,
    ],
    [
      SmartHQRefrigerator,
      'Ice Maker',
      'On',
      false,
    ],
    [
      SmartHQDehumidifier,
      'Dehumidifier',
      'Active',
      0,
    ],
    [SmartHQHood, 'Appliance Fan', 'Active', 0],
    [
      SmartHQKeurig,
      'K-Cup Hot Water',
      'On',
      false,
    ],
    [
      SmartHQCoffeeMaker,
      'Brew',
      'On',
      false,
    ],
    [
      SmartHQIceMaker,
      'Opal Power',
      'On',
      false,
    ],
    [
      SmartHQIceMaker,
      'Opal Nightlight',
      'On',
      true,
    ],
  ])('is reported as failed by %o for %s %s', async (Device, service, characteristicName, value) => {
    const characteristic = await characteristicOf(Device, service, characteristicName, { showBakeSwitch: true })

    vi.mocked(geApi.post).mockRejectedValue(new Error('GE is down'))
    await expect(characteristic.handleSetRequest(value)).rejects.toBe(NO_RESPONSE)

    vi.mocked(geApi.post).mockResolvedValue({})
    await expect(characteristic.handleSetRequest(value)).resolves.toBeUndefined()
    expect(geApi.post).toHaveBeenCalled()
  })
})
