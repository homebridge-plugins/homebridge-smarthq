/* eslint-disable antfu/no-import-dist, antfu/no-import-node-modules-by-path --
   Homebridge does not export the class which gives a plugin its hap. */
/** What the platform tells the energy tile about an appliance. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { HomebridgeAPI } from '../node_modules/homebridge/dist/api.js'
import { EnergyHistory, EnergyStore } from './devices/energy/index.js'
import { SmartHQOven } from './devices/oven.js'
import { SmartHQSmoker } from './devices/smoker.js'
import { SmartHQPlatform } from './platform.js'

const device = { applianceId: 'ABC', showEnergy: true, energyProtocol: 'matter' }

describe('the energy tile of an appliance', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  async function attach(Device: any, fields: Record<string, unknown>) {
    const control = Object.assign(Object.create(Device.prototype), {
      infoLog: vi.fn(),
      debugLog: vi.fn(),
      warnLog: vi.fn(),
      deviceRefreshRate: 360,
      ...fields,
    })
    const host: any = Object.create(SmartHQPlatform.prototype)
    host.accessories = [
      {
        control,
        displayName: 'Appliance',
        context: { device },
        getServiceById: () => undefined,
      },
    ]
    host.api = {
      hap: new HomebridgeAPI().hap,
      matter: {
        uuid: {
          generate: (id: string) => id,
        },
        deviceTypes: { OnOffOutlet: {} },
        registerPlatformAccessories: async () => {},
        updateAccessoryState: async () => {},
      },
    }
    host.energyStore = new EnergyStore()
    host.energyHistory = new EnergyHistory()
    host.startEnergyStatus = vi.fn()
    host.warnLog = vi.fn()
    host.attachEnergy(device)
    expect(host.warnLog).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(30_000)
    const status = control.energy.status()
    control.energy.shutdown()
    return status.description
  }

  it.each([
    [
      'before its first reading',
      false,
      false,
      'State not known',
    ],
    ['when it is off', true, false, 'Idle'],
    ['when it is on', true, true, 'Cooking'],
  ])('knows the state of a smoker %s', async (_name, stateKnown, cooking, expected) => {
    expect(await attach(SmartHQSmoker, { stateKnown, cooking })).toBe(expected)
  })

  it('hears that a value of an oven could not be read', async () => {
    const readErd = async (erd: string) => erd === '0x5101'
      ? '00'
      : undefined
    const readErdOrFail = async (erd: string) => {
      if (erd === '0x5201') {
        throw new Error('GE does not answer')
      }
      return readErd(erd)
    }
    expect(await attach(SmartHQOven, { readErd, readErdOrFail })).toBe('State not known')
    expect(await attach(SmartHQOven, { readErd, readErdOrFail: readErd })).toBe('Off')
  })
})
