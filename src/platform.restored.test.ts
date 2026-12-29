/* eslint-disable antfu/no-import-dist, antfu/no-import-node-modules-by-path --
   Homebridge does not export the class which gives a plugin its accessories, and
   these tests need the real ones. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { HomebridgeAPI } from '../node_modules/homebridge/dist/api.js'
import { geApi } from './geApi.js'
import { SmartHQPlatform } from './platform.js'

vi.mock('./getAccessToken.js', () => ({
  default: vi.fn(async () => ({ access_token: 'token', refresh_token: 'refresh', expires_in: 86400 })),
  refreshAccessToken: vi.fn(async () => ({ access_token: 'token', refresh_token: 'refresh', expires_in: 86400 })),
}))

vi.mock('./geApi.js', () => ({
  geApi: {
    get: vi.fn(),
  },
  setGeToken: vi.fn(),
}))

const NO_RESPONSE = -70402

/**
 * A restored tile has the values of the last run and no connection to its
 * appliance. While GE could not be reached it said the oven was off, and
 * answered a command as done without sending anything.
 */
describe('a restored tile', () => {
  let api: any
  let platform: any
  let answers: Map<string, unknown>

  const restore = (seed: string) => {
    const accessory = new api.platformAccessory(seed, api.hap.uuid.generate(seed))
    accessory.context = {
      device: {
        applianceId: seed.replace('-keurig', ''),
      },
    }
    accessory.addService(api.hap.Service.Switch, seed)
    platform.configureAccessory(accessory)
    return accessory
  }
  const power = (accessory: any) => accessory.getService(api.hap.Service.Switch).getCharacteristic(api.hap.Characteristic.On)

  beforeEach(() => {
    vi.useFakeTimers()
    answers = new Map()
    vi.mocked(geApi.get).mockReset().mockImplementation(async (url: string) => {
      const data = answers.get(url) ?? {}
      if (data instanceof Error) {
        throw data
      }
      return { data }
    })
    api = new HomebridgeAPI()
    const log = {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    }
    platform = new SmartHQPlatform(log as any, {
      platform: 'SmartHQ',
      name: 'SmartHQ',
      credentials: { username: 'u', password: 'p' },
    } as any, api)
    platform.connectWebSocket = vi.fn(async () => {})
    platform.saveTokenSet = vi.fn(async () => {})
    platform.loadCachedRefreshToken = () => undefined
    platform.createSmartHQOven = vi.fn(async () => {})
    platform.createSmartHQRefrigerator = vi.fn(async () => {})
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('says No Response and refuses commands until its appliance is found', async () => {
    const oven = restore('oven')
    answers.set('/appliance', new Error('GE is down'))
    await platform.findDevices()

    await expect(power(oven).handleGetRequest()).rejects.toBe(NO_RESPONSE)
    await expect(power(oven).handleSetRequest(false)).rejects.toBe(NO_RESPONSE)
    // Its name and information stay readable
    const information = oven.getService(api.hap.Service.AccessoryInformation)
    await expect(information.getCharacteristic(api.hap.Characteristic.Name).handleGetRequest()).resolves.toBe('oven')

    answers.set('/appliance', {
      items: [
        { applianceId: 'oven', type: 'Oven' },
      ],
    })
    await vi.advanceTimersByTimeAsync(30 * 1000)

    expect(platform.createSmartHQOven).toHaveBeenCalledTimes(1)
    await expect(power(oven).handleGetRequest()).resolves.toBe(false)
  })

  it('keeps a Keurig when GE answers the check with nothing', async () => {
    const keurig = restore('fridge-keurig')
    platform.unregisterPlatformAccessories = vi.fn()
    answers.set('/appliance', {
      items: [
        { applianceId: 'fridge', type: 'Refrigerator' },
      ],
    })
    answers.set('/appliance/fridge/erd/0x1010', { value: '' })
    await platform.findDevices()

    expect(platform.unregisterPlatformAccessories).not.toHaveBeenCalled()
    await expect(power(keurig).handleGetRequest()).rejects.toBe(NO_RESPONSE)
  })

  it('keeps saying No Response for a Keurig whose check was not answered', async () => {
    const keurig = restore('fridge-keurig')
    answers.set('/appliance', {
      items: [
        { applianceId: 'fridge', type: 'Refrigerator' },
      ],
    })
    answers.set('/appliance/fridge/erd/0x1010', new Error('GE is down'))
    await platform.findDevices()

    await expect(power(keurig).handleGetRequest()).rejects.toBe(NO_RESPONSE)
  })

  it('says No Response and refuses commands again when its appliance could not be set up', async () => {
    const oven = restore('oven')
    answers.set('/appliance', {
      items: [
        { applianceId: 'oven', type: 'Oven' },
      ],
    })
    platform.createSmartHQOven.mockRejectedValue(new Error('unexpected answer'))
    await platform.findDevices()

    await expect(power(oven).handleGetRequest()).rejects.toBe(NO_RESPONSE)
    await expect(power(oven).handleSetRequest(true)).rejects.toBe(NO_RESPONSE)
  })

  it('of a water heater remembers that HomeKit has it off', async () => {
    const heater = restore('heater')
    const off = { keepOff: true, vacationEndsAt: Date.now() + 1000 * 60 * 60 * 24 * 7 }
    heater.context.WaterHeater = off
    answers.set('/appliance', {
      items: [
        { applianceId: 'heater', type: 'Water Heater', nickname: 'Heater' },
      ],
      userId: 'new-user',
    })
    answers.set('/appliance/heater/erd/0x4020', { value: '04' })
    await platform.findDevices()

    expect(heater.context.userId).toBe('new-user')
    expect(heater.context.WaterHeater).toEqual(off)
  })

  it('stays in HomeKit when an old config still asks for Matter', async () => {
    const oven = restore('A1')
    platform.matterAvailable = true
    platform.matterEnabled = true
    platform.unregisterPlatformAccessories = vi.fn()
    const deviceData = { applianceId: 'A1', nickname: 'Oven', useMatter: true }
    const useMatter = platform.shouldUseMatter(deviceData)

    expect(useMatter).toBe(false)
    expect(platform.shouldUnregisterForMatter(oven, { ...deviceData, useMatter })).toBe(false)
    expect(platform.unregisterPlatformAccessories).not.toHaveBeenCalled()
  })
})
