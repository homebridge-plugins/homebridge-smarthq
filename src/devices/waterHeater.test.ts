import { afterEach, describe, expect, it, vi } from 'vitest'

import { celsiusToWaterHeaterTenths, modeHoursRemaining, SmartHQWaterHeater, vacationRanOut, WATER_HEATER_MODES, waterHeaterTenthsToCelsius } from './waterHeater.js'

/**
 * #117: the water heater was a placeholder. Every reading returned a literal
 * 50°C - which HomeKit showed as 122°F - so the tile read 122 whatever the tank
 * was doing, and the controls logged a line and sent nothing.
 *
 * The values below are the ones a GE50S10BLM01 published while its owner
 * changed the panel from 120 to 125 and back, which is what identified the two
 * ERDs in the first place.
 */
describe('reading a water heater temperature', () => {
  it.each([
    ['04E2', 125], // the owner set 125 on the panel
    ['04B0', 120], // and then set it back to 120
  ])('reads %s as %i°F', (raw, fahrenheit) => {
    const celsius = waterHeaterTenthsToCelsius(raw)
    expect(celsius).toBeDefined()
    expect(Math.round((celsius! * 9) / 5 + 32)).toBe(fahrenheit)
  })

  it('reads the tank drifting between setpoints', () => {
    // 0481 and 0480 are 115.3°F and 115.2°F - a real tank losing heat, which is
    // how the current temperature was told apart from the setpoint
    expect(waterHeaterTenthsToCelsius('0481')).toBeCloseTo(46.3, 1)
    expect(waterHeaterTenthsToCelsius('0480')).toBeCloseTo(46.2, 1)
  })

  /**
   * A missing or unreadable value must be distinguishable from a real one, so
   * the caller can hold its last reading instead of publishing a temperature
   * nobody measured. Returning a number here is what produced the 122.
   */
  it.each([undefined, '', 'zz'])('says nothing rather than guessing for %s', (raw) => {
    expect(waterHeaterTenthsToCelsius(raw)).toBeUndefined()
  })

  it('round-trips a setpoint back to what the appliance sent', () => {
    const celsius = waterHeaterTenthsToCelsius('04B0')
    expect(celsiusToWaterHeaterTenths(celsius!)).toBe('04B0')
  })

  /**
   * HomeKit works in celsius and steps its setpoint by one, so the value it
   * sends rarely lands on a whole fahrenheit degree. Writing the exact
   * conversion made the heater's own panel read a degree below the one asked
   * for - 51°C is 123.8°F, and the panel shows whole degrees (#117).
   */
  it('writes a whole fahrenheit degree, which is what the panel shows', () => {
    // 51°C is 123.8°F - the appliance should be asked for 124, not 123.8
    expect(celsiusToWaterHeaterTenths(51)).toBe('04D8')
    expect(Number.parseInt('04D8', 16) / 10).toBe(124)
  })

  it('is stable when a setpoint is read back and written again', () => {
    // A value the appliance sent must survive a round trip unchanged, or the
    // two would walk apart a degree at a time
    for (const raw of ['04B0', '04D8', '0546']) {
      const celsius = waterHeaterTenthsToCelsius(raw)
      expect(celsiusToWaterHeaterTenths(celsius!)).toBe(raw)
    }
  })
})

/**
 * The heater has no off. Its panel offers Normal and Vacation and nothing
 * else, which its owner confirmed with a screenshot and then captured: 0x4020
 * read `01` on Normal and `04` on Vacation (#117).
 *
 * Getting these the wrong way round would put someone's hot water on a
 * fortnight's holiday, so they are pinned rather than left to a comment.
 */
describe('water heater modes', () => {
  it('uses the values the appliance actually reported', () => {
    expect(WATER_HEATER_MODES.NORMAL).toBe('01')
    expect(WATER_HEATER_MODES.VACATION).toBe('04')
  })

  it('keeps the two distinct', () => {
    expect(WATER_HEATER_MODES.NORMAL).not.toBe(WATER_HEATER_MODES.VACATION)
  })
})

/**
 * #161: HomeKit's off puts the heater on vacation, and a vacation ends by
 * itself (14 days by default), so the heater came back on with nobody asking.
 * A vacation that runs out while HomeKit still has it off is now renewed; one
 * ended early at the panel or in the app is left alone.
 */
describe('water heater kept off', () => {
  const states = { OFF: 0, HEAT: 1, COOL: 2, AUTO: 3 }
  const targetState = { ...states }
  const currentState = { ...states }
  const Characteristic = new Proxy({}, {
    get: (_target, prop) => prop === 'TargetHeatingCoolingState'
      ? targetState
      : prop === 'CurrentHeatingCoolingState'
        ? currentState
        : prop,
  }) as any

  function makeService() {
    const values = new Map<unknown, unknown>()
    const handlers = new Map<unknown, { get?: () => unknown, set?: (value: unknown) => unknown }>()
    const characteristic = (key: unknown) => ({
      setProps() {
        return this
      },
      onGet(handler: () => unknown) {
        handlers.set(key, {
          ...handlers.get(key),
          get: handler,
        })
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

  function build(remembered?: object) {
    const services = new Map<string, ReturnType<typeof makeService>>()
    services.set('AccessoryInformation', makeService())
    const accessory = {
      UUID: 'heater-uuid',
      displayName: 'Water Heater',
      context: {
        device: { features: [] },
        WaterHeater: remembered,
      } as any,
      getService: (name: string) => services.get(name),
      addService(_type: unknown, name: string) {
        const service = makeService()
        services.set(name, service)
        return service
      },
      removeService: vi.fn(),
    }
    const device = { applianceId: 'W1' } as any
    const platform = {
      api: {
        hap: { Characteristic, Service: Characteristic },
        updatePlatformAccessories: vi.fn(),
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
    const heater = new SmartHQWaterHeater(platform, accessory as any, device)
    const erds: Record<string, string | undefined> = {}
    vi.spyOn(heater, 'readErd').mockImplementation(async erd => erds[erd])
    vi.spyOn(heater, 'readErdOrFail').mockImplementation(async erd => erds[erd])
    const writeErd = vi.spyOn(heater, 'writeErd').mockImplementation(async (erd, value) => {
      erds[erd] = value as string
    })
    const live = (erd: string) => (heater as any).applyLiveUpdate(erd) as Promise<void>
    const setTarget = (value: number) => services.get('Water Heater')!.handlers.get(targetState)!.set!(value)
    return {
      services,
      erds,
      writeErd,
      live,
      accessory,
      setTarget,
      save: platform.api.updatePlatformAccessories,
      checkAtStart: () => (heater as any).checkVacationAtStart() as Promise<void>,
    }
  }

  afterEach(() => {
    vi.useRealTimers()
  })

  function expectVacationStarted(t: ReturnType<typeof build>) {
    // the mode, then how long it lasts: 0x0150 = 336 hours, a fortnight
    expect(t.writeErd.mock.calls.slice(-2)).toEqual([
      ['0x4020', '04'],
      ['0x4028', '0150'],
    ])
  }

  async function turnOff(t: ReturnType<typeof build>) {
    vi.useFakeTimers({
      now: new Date('2026-12-12T22:55:43Z'),
    })
    await t.setTarget(states.OFF)
    expectVacationStarted(t)
    // the appliance then publishes its countdown: 312 hours = 13 days (#117)
    t.erds['0x4028'] = '0138'
    await t.live('0x4028')
  }

  it('sends how long the vacation lasts, as the SmartHQ app does', async () => {
    // the owner's #161 logs: the app sent 0x4020 = 04 then 0x4028 = 0060. The
    // plugin sent the mode alone, the countdown read 0000, and the heater ended
    // the vacation at its next hourly check
    const t = build()
    await turnOff(t)
    expect(t.writeErd).toHaveBeenCalledTimes(2)
  })

  it('renews the vacation when it runs out while HomeKit has the heater off', async () => {
    const t = build()
    await turnOff(t)
    vi.setSystemTime(new Date('2026-12-25T22:30:00Z'))
    t.erds['0x4020'] = '01'
    await t.live('0x4020')
    expectVacationStarted(t)
    expect(t.writeErd).toHaveBeenCalledTimes(4)
    // HomeKit is not told the heater came on
    expect(t.services.get('Water Heater')!.values.get(targetState)).toBeUndefined()
  })

  it('renews on time even when the heater never publishes its countdown', async () => {
    // the owner's #161 log: 0x4020 = 04 was pushed, but no 0x4028 followed
    const t = build()
    vi.useFakeTimers({
      now: new Date('2026-12-12T23:41:03Z'),
    })
    await t.setTarget(states.OFF)
    await t.live('0x4020')
    vi.setSystemTime(new Date('2026-12-26T22:00:00Z'))
    t.erds['0x4020'] = '01'
    await t.live('0x4020')
    expectVacationStarted(t)
    expect(t.writeErd).toHaveBeenCalledTimes(4)
  })

  it('waits for the countdown when SmartHQ answers 0000 just after the vacation starts', async () => {
    // the owner's beta.10 log (#161): the countdown read 0000 two seconds after
    // 0x4020 = 04. Taken as "ends now", turning the heater on at the panel was
    // undone straight away.
    const t = build()
    vi.useFakeTimers({
      now: new Date('2026-12-13T15:26:01Z'),
    })
    await t.setTarget(states.OFF)
    t.erds['0x4028'] = '0000'
    await t.live('0x4028')
    await t.live('0x4020')

    // turned back on at the panel a day later: that wins
    vi.setSystemTime(new Date('2026-12-14T15:00:00Z'))
    t.erds['0x4020'] = '01'
    await t.live('0x4020')
    expect(t.writeErd).toHaveBeenCalledTimes(2)
    expect(t.accessory.context.WaterHeater.keepOff).toBe(false)
  })

  it('renews when the countdown arrives after a 0000 answer', async () => {
    const t = build()
    vi.useFakeTimers({
      now: new Date('2026-12-13T15:26:01Z'),
    })
    await t.setTarget(states.OFF)
    t.erds['0x4028'] = '0000'
    await t.live('0x4020')
    // the heater publishes its countdown within the hour
    vi.setSystemTime(new Date('2026-12-13T16:00:00Z'))
    t.erds['0x4028'] = '014F' // 335 hours
    await t.live('0x4028')
    vi.setSystemTime(new Date('2026-12-27T14:30:00Z'))
    t.erds['0x4020'] = '01'
    await t.live('0x4020')
    expectVacationStarted(t)
    expect(t.writeErd).toHaveBeenCalledTimes(4)
  })

  it('leaves the heater on when someone ends the vacation early', async () => {
    const t = build()
    await turnOff(t)
    vi.setSystemTime(new Date('2026-12-15T10:00:00Z'))
    t.erds['0x4020'] = '01'
    await t.live('0x4020')
    expect(t.writeErd).toHaveBeenCalledTimes(2)
    expect(t.accessory.context.WaterHeater.keepOff).toBe(false)
  })

  it('does nothing once HomeKit has turned the heater back on', async () => {
    const t = build()
    await turnOff(t)
    await t.setTarget(states.HEAT)
    vi.setSystemTime(new Date('2026-12-25T22:30:00Z'))
    t.erds['0x4020'] = '01'
    await t.live('0x4020')
    expect(t.writeErd).toHaveBeenLastCalledWith('0x4020', '01')
    expect(t.writeErd).toHaveBeenCalledTimes(3)
  })

  describe('after a restart', () => {
    const endsAt = new Date('2026-12-26T22:00:00Z').getTime()

    /** What the heater says, and at what time Homebridge starts */
    async function restart(mode: string | undefined, now: string) {
      vi.useFakeTimers({
        now: new Date(now),
      })
      const t = build({ keepOff: true, vacationEndsAt: endsAt })
      t.erds['0x4020'] = mode
      await t.checkAtStart()
      return t
    }

    it('still renews the vacation when it runs out later', async () => {
      const t = await restart('04', '2026-12-20T10:00:00Z')
      expect(t.writeErd).not.toHaveBeenCalled()

      vi.setSystemTime(endsAt)
      t.erds['0x4020'] = '01'
      await t.live('0x4020')
      expectVacationStarted(t)
    })

    it('renews a vacation that ran out while Homebridge was off', async () => {
      const t = await restart('01', '2026-12-27T01:00:00Z')
      expectVacationStarted(t)
      expect(t.accessory.context.WaterHeater.vacationEndsAt).toBe(Date.now() + 336 * 60 * 60 * 1000)
    })

    it.each([
      ['early', '2026-12-20T10:00:00Z'],
      ['long ago', '2026-12-29T10:00:00Z'],
    ])('leaves the heater on when the vacation ended %s', async (_when, now) => {
      const t = await restart('01', now)
      expect(t.writeErd).not.toHaveBeenCalled()
      expect(t.accessory.context.WaterHeater.keepOff).toBe(false)
    })

    it('decides nothing when the heater cannot be read', async () => {
      const t = await restart(undefined, '2026-12-27T01:00:00Z')
      expect(t.writeErd).not.toHaveBeenCalled()
      expect(t.accessory.context.WaterHeater.keepOff).toBe(true)
    })
  })

  it('saves at once that HomeKit has the heater off', async () => {
    const t = build()
    await t.setTarget(states.OFF)
    expect(t.save).toHaveBeenCalledWith([t.accessory])
  })

  it('reads the countdown, with FFFF as no limit and 0000 as not known yet', () => {
    expect(modeHoursRemaining('0138')).toBe(312)
    expect(modeHoursRemaining('FFFF')).toBeUndefined()
    expect(modeHoursRemaining('0000')).toBeUndefined()
    expect(modeHoursRemaining(undefined)).toBeUndefined()
    expect(vacationRanOut(undefined, Date.now())).toBe(false)
  })
})
