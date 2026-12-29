/**
 * An "off" which looks unnecessary.
 *
 * The plugin only sent one when the last value GE pushed said that the appliance
 * was on. Just after a start, or when a push was missed, that value still said
 * "off": the oven kept heating while HomeKit showed it as off.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { geApi } from '../geApi.js'
import { ERD_TYPES } from '../settings.js'
import { SmartHQAirConditioner } from './airConditioner.js'
import { cookModePayload, SmartHQOven } from './oven.js'
import { encodeCompartmentBytes, SmartHQRefrigerator } from './refrigerator.js'

const COOK_MODE = ERD_TYPES.UPPER_OVEN_COOK_MODE
const POWER = ERD_TYPES.AIR_CONDITIONER_POWER_STATUS
const OFF = cookModePayload(0, 0)
const bake = { label: 'Bake', mode: 1 }
const airFry = { label: 'Air Fry', mode: 0x9E }

/** `held` is what GE pushed last, `cloud` is what it answers when asked */
function make(kind: any, held: Record<string, string>, cloud: Record<string, string>) {
  const live = new Map(Object.entries(held))
  const sent: string[] = []
  vi.spyOn(geApi, 'get').mockImplementation(async (url: string) => {
    const value = cloud[url.split('/').pop()!]
    if (value === undefined) {
      throw new Error('no answer')
    }
    return {
      data: { value },
    } as any
  })
  vi.spyOn(geApi, 'post').mockImplementation(async (_url: string, body: any) => {
    sent.push(body.value)
    return {} as any
  })

  const service = {
    updateCharacteristic: vi.fn(),
  }
  const device = Object.create(kind.prototype)
  Object.assign(device, {
    unsupportedErds: new Set(),
    optionalErds: new Set(),
    sentErds: new Map(),
    device: {},
    lastTargetTempF: 350,
    lastLowerTargetTempF: 350,
    heaterCoolerSvc: service,
    modeSwitchSvc: {},
    accessory: {
      displayName: 'Appliance',
      context: {
        device: { applianceId: 'a' },
        userId: 'u',
      },
      getService: () => service,
    },
    hap: { HapStatusError: Error, HAPStatus: {} },
    platform: {
      getLiveErd: (_id: string, erd: string) => live.get(erd),
      getLastErd: (_id: string, erd: string) => live.get(erd),
      storeFreshErd: (_id: string, erd: string, value: string) => live.set(erd, value),
      log: {
        debug: vi.fn(),
        error: vi.fn(),
      },
      Characteristic: new Proxy({}, {
        get: () => ({ ACTIVE: 1, INACTIVE: 0 }),
      }),
      api: {
        hap: { HapStatusError: Error, HAPStatus: {} },
      },
    },
    getSupportedOperationModes: () => [],
    getAmbientTemperature: async () => 20,
    getTemperature: async () => 20,
    debugLog: async () => {},
    warnLog: async () => {},
    infoLog: async () => {},
  })
  return { device, live, sent }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('a scene which sets the fridge and the freezer', () => {
  const PAIR = ERD_TYPES.TEMPERATURE_SETTING

  it('keeps both temperatures', async () => {
    const old = encodeCompartmentBytes(37, 0)
    const { device, sent } = make(SmartHQRefrigerator, { [PAIR]: old }, { [PAIR]: old })
    device.lastSetpointWrite = Promise.resolve()
    device.successLog = async () => {}

    await Promise.all([
      device.writeSetpoint('fridge', 5),
      device.writeSetpoint('freezer', -20),
    ])

    expect(sent).toEqual([
      encodeCompartmentBytes(41, 0),
      encodeCompartmentBytes(41, -4),
    ])
  })
})

describe('an oven mode switch that is turned off', () => {
  it('stops the oven when GE has not pushed the new mode', async () => {
    const { device, sent } = make(SmartHQOven, { [COOK_MODE]: OFF }, { [COOK_MODE]: OFF })

    await device.startCookModeSwitch(bake)
    await device.stopCookModeSwitch(bake)
    expect(sent).toEqual([
      cookModePayload(1, 350),
      OFF,
    ])
  })

  it('asks GE for the mode when the last push is old', async () => {
    const { device, sent } = make(SmartHQOven, { [COOK_MODE]: OFF }, {
      [COOK_MODE]: cookModePayload(1, 350),
    })

    await device.stopCookModeSwitch(bake)
    expect(sent).toEqual([OFF])
  })

  it('stops the oven also when its mode cannot be read', async () => {
    const { device, sent } = make(SmartHQOven, {}, {})
    vi.mocked(geApi.get).mockRejectedValue(new Error('GE is down'))

    await device.stopCookModeSwitch(bake)
    expect(sent).toEqual([OFF])
  })

  it('leaves the oven on when another mode was just started', async () => {
    const { device, sent } = make(SmartHQOven, {
      [COOK_MODE]: cookModePayload(1, 350),
    }, {
      [COOK_MODE]: cookModePayload(1, 350),
    })

    // a scene sends both at the same time
    await Promise.all([
      device.stopCookModeSwitch(bake),
      device.startCookModeSwitch(airFry),
    ])
    expect(sent).toEqual([
      cookModePayload(0x9E, 350),
    ])
  })

  it('believes the oven again once it answers, or after half a minute', async () => {
    const { device, live, sent } = make(SmartHQOven, { [COOK_MODE]: OFF }, {
      [COOK_MODE]: cookModePayload(0x24, 350),
    })

    await device.startCookModeSwitch(bake)
    live.set(COOK_MODE, cookModePayload(0x24, 350)) // changed at the oven itself
    await device.stopCookModeSwitch(bake)

    await device.startCookModeSwitch(bake)
    vi.advanceTimersByTime(31_000)
    await device.stopCookModeSwitch(bake)
    expect(sent).not.toContain(OFF)
  })

  it('does not count a command that failed', async () => {
    const { device, sent } = make(SmartHQOven, { [COOK_MODE]: OFF }, { [COOK_MODE]: OFF })

    vi.mocked(geApi.post).mockRejectedValueOnce(new Error('offline'))
    await expect(device.startCookModeSwitch(bake)).rejects.toThrow()
    await device.stopCookModeSwitch(bake)
    expect(sent).toEqual([])
  })
})

describe('an air conditioner that is turned off', () => {
  it('gets the command also when the last push still says off', async () => {
    const { device, sent } = make(SmartHQAirConditioner, { [POWER]: '00' }, { [POWER]: '01' })

    await device.handleSetActive(0)
    expect(sent).toEqual(['00'])
  })

  it('gets the command also when its temperature cannot be read', async () => {
    const { device, sent } = make(SmartHQAirConditioner, { [POWER]: '01' }, { [POWER]: '01' })
    device.getAmbientTemperature = async () => {
      throw new Error('no value')
    }

    await device.handleSetActive(0)
    expect(sent).toEqual(['00'])
  })
})
