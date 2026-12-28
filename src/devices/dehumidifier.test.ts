import { describe, expect, it, vi } from 'vitest'

import {
  bucketFull,
  currentHumidity,
  fanToSpeed,
  hasMediumFan,
  hasSmartDry,
  isSmartDry,
  SmartHQDehumidifier,
  speedToFan,
  targetHumidity,
  targetHumidityValue,
} from './dehumidifier.js'
import { dehumidifierModel, ENERGY_MODELS_BY_APPLIANCE_TYPE } from './energy/models.js'

describe('dehumidifier erd values', () => {
  it('reads the current humidity from the low byte', () => {
    // 0x7B01 = 013C on both logged units (#124)
    expect(currentHumidity('013C')).toBe(60)
    expect(currentHumidity('3C')).toBe(60)
    expect(currentHumidity(undefined)).toBeUndefined()
  })

  it('reads and writes the target humidity in 5 % steps from 35 to 80', () => {
    // 23 ... 50 as the app went 35 % ... 80 % on an AWHL50LD (#124)
    expect(targetHumidity('23')).toBe(35)
    expect(targetHumidity('50')).toBe(80)
    expect(targetHumidityValue(35)).toBe('23')
    expect(targetHumidityValue(62)).toBe('3C')
    expect(targetHumidityValue(10)).toBe('23')
    expect(targetHumidityValue(100)).toBe('50')
  })

  it('maps the fan bytes logged for low, medium and high', () => {
    expect(fanToSpeed('02', true)).toBe(33)
    expect(fanToSpeed('04', true)).toBe(66)
    expect(fanToSpeed('08', true)).toBe(100)
    expect(fanToSpeed('02', false)).toBe(50)
    // smart dry is not settled (gehome 00, an ADSE50WWT 10)
    expect(fanToSpeed('00', true)).toBeUndefined()
    expect(fanToSpeed('10', true)).toBeUndefined()
    expect(speedToFan(0, true)).toBeUndefined()
    expect(speedToFan(20, true)).toBe('02')
    expect(speedToFan(60, true)).toBe('04')
    expect(speedToFan(60, false)).toBe('08')
  })

  it('knows when a unit has no medium fan', () => {
    expect(hasMediumFan(undefined)).toBe(true)
    expect(hasMediumFan('1E')).toBe(true)
    expect(hasMediumFan('1A')).toBe(false)
  })

  it('estimates the energy of a Dehumidifier', () => {
    expect(ENERGY_MODELS_BY_APPLIANCE_TYPE.Dehumidifier).toEqual(['dehumidifier'])
    const erds: Record<string, string> = {
      '0x7A0F': '01',
      '0x7A00': '08',
      '0x7b01': '013C',
      '0x7b02': '32',
    }
    const on = dehumidifierModel.estimate({
      erd: (code: string) => erds[code],
    } as any, dehumidifierModel.defaults)
    // 60 % room above a 50 % target: compressor full, fan high, about the 0xD005 reading (#124)
    expect(on.watts).toBe(511)
    erds['0x7A0F'] = '00'
    expect(dehumidifierModel.estimate({
      erd: (code: string) => erds[code],
    } as any, dehumidifierModel.defaults).watts).toBe(1)
  })

  it('reads smart dry as the fan byte 10 both logged units sent (#124)', () => {
    expect(isSmartDry('10')).toBe(true)
    expect(isSmartDry('08')).toBe(false)
    expect(isSmartDry('00')).toBe(false)
    expect(isSmartDry(undefined)).toBe(false)
    // 0x7B0B: smart dry is bit 16; unreadable means offer it
    expect(hasSmartDry(undefined)).toBe(true)
    expect(hasSmartDry('1E')).toBe(true)
    expect(hasSmartDry('0E')).toBe(false)
  })

  it('reads the bucket full bit', () => {
    expect(bucketFull('01')).toBe(true)
    expect(bucketFull('02')).toBe(false)
    expect(bucketFull(undefined)).toBeUndefined()
  })
})

describe('dehumidifier accessory', () => {
  const occupancy = { OCCUPANCY_DETECTED: 1, OCCUPANCY_NOT_DETECTED: 0 }
  const constants: Record<string, any> = {
    OccupancyDetected: occupancy,
    Active: { ACTIVE: 1, INACTIVE: 0 },
    CurrentHumidifierDehumidifierState: {
      INACTIVE: 0,
      IDLE: 1,
      HUMIDIFYING: 2,
      DEHUMIDIFYING: 3,
    },
    TargetHumidifierDehumidifierState: { HUMIDIFIER_OR_DEHUMIDIFIER: 0, HUMIDIFIER: 1, DEHUMIDIFIER: 2 },
  }
  const Characteristic = new Proxy({}, {
    get: (_target, prop) => (typeof prop === 'string' && prop in constants)
      ? constants[prop]
      : prop,
  }) as any

  function makeService() {
    const values = new Map<unknown, unknown>()
    const handlers = new Map<unknown, { get?: () => unknown, set?: (value: unknown) => unknown }>()
    const characteristic = (key: unknown) => ({
      value: values.get(key),
      onGet(handler: () => unknown) {
        handlers.set(key, {
          ...handlers.get(key),
          get: handler,
        })
        return this
      },
      setProps() {
        return this
      },
      onSet(handler: (value: unknown) => unknown) {
        handlers.set(key, {
          ...handlers.get(key),
          set: handler,
        })
        return this
      },
      updateValue(next: unknown) {
        values.set(key, next)
        return this
      },
    })
    return {
      values,
      handlers,
      getCharacteristic: (key: unknown) => characteristic(key),
      setCharacteristic(key: unknown, value: unknown) {
        values.set(key, value)
        return this
      },
      updateCharacteristic(key: unknown, value: unknown) {
        values.set(key, value)
        return this
      },
      setPrimaryService: vi.fn(),
      testCharacteristic: () => false,
      addOptionalCharacteristic: (key: unknown) => characteristic(key),
    }
  }

  function build(available?: string, options: Record<string, unknown> = {}, existing: string[] = []) {
    const services = new Map<string, ReturnType<typeof makeService>>()
    services.set('AccessoryInformation', makeService())
    for (const name of existing) {
      services.set(name, makeService())
    }
    const accessory = {
      UUID: 'dhum-uuid',
      displayName: 'Dehumidifier',
      context: {
        device: { features: [] },
      },
      getService: (name: string) => services.get(name),
      addService(_type: unknown, name: string) {
        const service = makeService()
        services.set(name, service)
        return service
      },
      removeService: vi.fn((service: unknown) => {
        for (const [name, s] of services) {
          if (s === service) {
            services.delete(name)
          }
        }
      }),
    }
    const device = { applianceId: 'D1', ...options } as any
    const platform = {
      api: {
        hap: { Characteristic, Service: Characteristic },
      },
      log: Object.assign(vi.fn(), {
        warn: vi.fn(),
        error: vi.fn(),
        info: vi.fn(),
        debug: vi.fn(),
        success: vi.fn(),
      }),
      config: {
        devices: [device],
      },
      Characteristic,
      Service: Characteristic,
    } as any
    const erds: Record<string, string | undefined> = { '0x7b0b': available }
    vi.spyOn(SmartHQDehumidifier.prototype, 'readErd').mockImplementation(async erd => erds[erd])
    vi.spyOn(SmartHQDehumidifier.prototype, 'readErdOrFail').mockImplementation(async erd => erds[erd])
    const dhum = new SmartHQDehumidifier(platform, accessory as any, device)
    const writeErd = vi.spyOn(dhum, 'writeErd').mockResolvedValue(undefined)
    return {
      dhum,
      services,
      accessory,
      erds,
      writeErd,
    }
  }

  it('turns the unit on and off', async () => {
    const { services, writeErd } = build()
    await services.get('Dehumidifier')!.handlers.get(constants.Active)!.set!(1)
    expect(writeErd).toHaveBeenCalledWith('0x7A0F', true)
    await services.get('Dehumidifier')!.handlers.get(constants.Active)!.set!(0)
    expect(writeErd).toHaveBeenCalledWith('0x7A0F', false)
  })

  it('writes the target humidity in the app\'s 5 % steps', async () => {
    const { services, writeErd } = build()
    await services.get('Dehumidifier')!.handlers.get('RelativeHumidityDehumidifierThreshold')!.set!(50)
    expect(writeErd).toHaveBeenCalledWith('0x7b02', '32')
  })

  it('sets the fan speed, and only offers medium when the unit has it', async () => {
    const withMedium = build()
    await new Promise(resolve => setTimeout(resolve, 0))
    await withMedium.services.get('Dehumidifier')!.handlers.get('RotationSpeed')!.set!(50)
    expect(withMedium.writeErd).toHaveBeenCalledWith('0x7A00', '04')

    // low (8) + high (2) + smart dry (16), no medium
    const noMedium = build('1A')
    await new Promise(resolve => setTimeout(resolve, 0))
    await noMedium.dhum.readFanSpeeds()
    await noMedium.services.get('Dehumidifier')!.handlers.get('RotationSpeed')!.set!(50)
    expect(noMedium.writeErd).toHaveBeenCalledWith('0x7A00', '02')
  })

  it('reads power, humidity, target and fan from the unit', async () => {
    const { services, erds } = build()
    Object.assign(erds, {
      '0x7A0F': '01',
      '0x7b01': '013C',
      '0x7b02': '37',
      '0x7A00': '08',
      '0x7832': '01',
    })
    const dhum = services.get('Dehumidifier')!
    expect(await dhum.handlers.get(constants.Active)!.get!()).toBe(1)
    expect(await dhum.handlers.get(constants.CurrentHumidifierDehumidifierState)!.get!()).toBe(3)
    expect(await dhum.handlers.get('CurrentRelativeHumidity')!.get!()).toBe(60)
    expect(await dhum.handlers.get('RelativeHumidityDehumidifierThreshold')!.get!()).toBe(55)
    expect(await dhum.handlers.get('RotationSpeed')!.get!()).toBe(100)
    expect(await services.get('Bucket Full')!.handlers.get(occupancy)!.get!()).toBe(1)
  })

  it('follows pushed updates, as logged on an AWHL50LD (#124)', () => {
    const { dhum, services } = build()
    dhum.onErdUpdate('0x7a0f', '00')
    dhum.onErdUpdate('0x7b02', '50')
    dhum.onErdUpdate('0x7a00', '02')
    dhum.onErdUpdate('0x7b01', '013C')
    const service = services.get('Dehumidifier')!
    expect(service.values.get(constants.Active)).toBe(0)
    expect(service.values.get(constants.CurrentHumidifierDehumidifierState)).toBe(0)
    expect(service.values.get('RelativeHumidityDehumidifierThreshold')).toBe(80)
    expect(service.values.get('RotationSpeed')).toBe(33)
    expect(service.values.get('CurrentRelativeHumidity')).toBe(60)
  })

  it('leaves the fan speed alone on a smart dry reading', () => {
    const { dhum, services } = build()
    dhum.onErdUpdate('0x7a00', '08')
    dhum.onErdUpdate('0x7a00', '10')
    dhum.onErdUpdate('0x7a00', '00')
    expect(services.get('Dehumidifier')!.values.get('RotationSpeed')).toBe(100)
  })

  describe('smart dry switch', () => {
    it('is only added when showSmartDrySwitch is on, and removed again when it is turned off', () => {
      expect(build().services.has('Smart Dry')).toBe(false)
      expect(build(undefined, { showSmartDrySwitch: true }).services.has('Smart Dry')).toBe(true)
      const turnedOff = build(undefined, {}, ['Smart Dry'])
      expect(turnedOff.accessory.removeService).toHaveBeenCalled()
      expect(turnedOff.services.has('Smart Dry')).toBe(false)
    })

    it('is removed on a unit whose fan list has no smart dry', async () => {
      const without = build('0E', { showSmartDrySwitch: true })
      await without.dhum.readFanSpeeds()
      expect(without.services.has('Smart Dry')).toBe(false)
      const withIt = build('1E', { showSmartDrySwitch: true })
      await withIt.dhum.readFanSpeeds()
      expect(withIt.services.has('Smart Dry')).toBe(true)
    })

    it('turns smart dry on, and off back to the last manual speed', async () => {
      const { dhum, services, writeErd } = build(undefined, { showSmartDrySwitch: true })
      const on = services.get('Smart Dry')!.handlers.get('On')!
      await on.set!(true)
      expect(writeErd).toHaveBeenLastCalledWith('0x7A00', '10')
      dhum.onErdUpdate('0x7a00', '04')
      await on.set!(false)
      expect(writeErd).toHaveBeenLastCalledWith('0x7A00', '04')
    })

    it('goes back to low when no manual speed is known', async () => {
      const { services, writeErd } = build(undefined, { showSmartDrySwitch: true })
      await services.get('Smart Dry')!.handlers.get('On')!.set!(false)
      expect(writeErd).toHaveBeenLastCalledWith('0x7A00', '02')
    })

    it('reads and follows smart dry from the unit, as logged on an AWHL50LD (#124)', async () => {
      const { dhum, services, erds } = build(undefined, { showSmartDrySwitch: true })
      const smartDry = services.get('Smart Dry')!
      erds['0x7A00'] = '10'
      expect(await smartDry.handlers.get('On')!.get!()).toBe(true)
      dhum.onErdUpdate('0x7a00', '08')
      expect(smartDry.values.get('On')).toBe(false)
      expect(services.get('Dehumidifier')!.values.get('RotationSpeed')).toBe(100)
      dhum.onErdUpdate('0x7a00', '10')
      expect(smartDry.values.get('On')).toBe(true)
      // the speed tile stays where it was
      expect(services.get('Dehumidifier')!.values.get('RotationSpeed')).toBe(100)
    })

    it('turns off when a fan speed is chosen in HomeKit', async () => {
      const { dhum, services } = build(undefined, { showSmartDrySwitch: true })
      dhum.onErdUpdate('0x7a00', '10')
      await services.get('Dehumidifier')!.handlers.get('RotationSpeed')!.set!(100)
      expect(services.get('Smart Dry')!.values.get('On')).toBe(false)
    })
  })
})
