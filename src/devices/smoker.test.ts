/* eslint-disable antfu/no-import-dist, antfu/no-import-node-modules-by-path --
   Homebridge does not export the class which gives a plugin its accessories, and
   these tests need the real ones. */
import { afterEach, describe, expect, it, vi } from 'vitest'

import { HomebridgeAPI } from '../../node_modules/homebridge/dist/api.js'
import { cavitySetpointCelsius, clampToHomeKitCelsius, clampToHomeKitTarget, readCelsius, SmartHQSmoker } from './smoker.js'

/**
 * The values below were read off a live Profile smoker (P9SBAAS6VBB) part way
 * through a five-hour pork rib cook — the same session that established the
 * appliance publishes nothing usable over v1 ERDs and had to be driven over v2.
 */
describe('reading a smoker temperature', () => {
  it('prefers the celsius the API already converted', () => {
    // the grate, holding its 225°F setpoint's overshoot during the smoke phase
    expect(readCelsius({ celsiusConverted: 126.66666666666667, fahrenheit: 260 })).toBeCloseTo(126.7, 1)
  })

  it('converts fahrenheit when that is all a service sends', () => {
    expect(readCelsius({ fahrenheit: 260 })).toBeCloseTo(126.7, 1)
    expect(readCelsius({ fahrenheit: 32 })).toBe(0)
  })

  /**
   * A missing reading has to stay distinguishable from a real one so the device
   * can hold its previous value rather than publish a temperature nobody
   * measured — 0°C would read as a believable 32°F on the tile.
   */
  it.each([
    ['no state at all', undefined],
    ['an empty state', {}],
    [
      'a non-numeric reading',
      { fahrenheit: 'hot' },
    ],
    [
      'a null reading',
      { celsiusConverted: null },
    ],
  ])('says nothing rather than guessing for %s', (_label, state) => {
    expect(readCelsius(state as any)).toBeUndefined()
  })

  it('reads the probe climbing through a cook', () => {
    // captured a minute apart while the ribs came up to temperature
    const series = [113, 114, 116, 120, 123].map(fahrenheit => readCelsius({ fahrenheit })!)
    for (let i = 1; i < series.length; i++) {
      expect(series[i]).toBeGreaterThan(series[i - 1])
    }
  })
})

/**
 * HomeKit's CurrentTemperature defaults to 0-100°C, which a smoker sits above
 * for most of a cook: a 225°F grate is 107°C, so under the stock range every
 * reading pinned to 100 and the tile showed a constant 212°F. The device widens
 * the characteristic with setProps instead, and this clamp only guards the
 * widened bounds — so it should be reached by nonsense, not by real cooking.
 */
describe('fitting a smoker temperature into HomeKit', () => {
  it('passes through anything already in range', () => {
    expect(clampToHomeKitCelsius(45)).toBe(45)
    expect(clampToHomeKitCelsius(0)).toBe(0)
    expect(clampToHomeKitCelsius(100)).toBe(100)
    // 150°F probe reading, taken off the panel mid-cook
    expect(clampToHomeKitCelsius(65.55555555555556)).toBeCloseTo(65.6, 1)
  })

  it('reports a real grate temperature instead of pinning it', () => {
    // A 225°F setpoint sits at 107.2°C. Under HomeKit's stock 0-100°C range
    // this pinned to 100 and the tile read a constant 212°F all cook; the
    // widened range is the whole point of setProps on the characteristic.
    expect(clampToHomeKitCelsius(107.22222222222223)).toBeCloseTo(107.2, 1)
    // 260°F, seen during the smoke phase
    expect(clampToHomeKitCelsius(126.66666666666667)).toBeCloseTo(126.7, 1)
  })

  it('still clamps past what the appliance can physically report', () => {
    // the smoker maxes out at 300°F (149°C); anything beyond is not a reading
    expect(clampToHomeKitCelsius(999)).toBe(200)
  })

  it('clamps a probe target that would also overflow', () => {
    // the porkrib preset finishes at 190°F
    expect(clampToHomeKitCelsius(87.77777777777777)).toBeCloseTo(87.8, 1)
    // brisket and custom both target 195°F, still inside the ceiling
    expect(clampToHomeKitCelsius(90.55555555555556)).toBeCloseTo(90.6, 1)
  })

  it('keeps a below-freezing placeholder rather than flattening it to zero', () => {
    // the warm preset reports a 0°F probe default when no probe is in use;
    // -17.8°C is inside the widened range and stays distinguishable from 0
    expect(clampToHomeKitCelsius(-17.77777777777778)).toBeCloseTo(-17.8, 1)
    expect(clampToHomeKitCelsius(-999)).toBe(-50)
  })
})

/**
 * The thermostat's target is the cavity setpoint the running preset asked for,
 * read off the matching `cooking.mode.v1` service. Values below are the ones a
 * live P9SBAAS6VBB published while smoking ribs.
 */
describe('the setpoint behind the thermostat target', () => {
  const modes = new Map<string, Record<string, any>>([
    [
      'cloud.smarthq.domain.cooking.food.porkrib',
      {
        cavityTemperatureCelsiusConverted: 107.22222222222223,
        cavityTemperatureFahrenheit: 225,
      },
    ],
    [
      'cloud.smarthq.domain.cooking.food.wings',
      {
        cavityTemperatureCelsiusConverted: 148.88888888888889,
        cavityTemperatureFahrenheit: 300,
      },
    ],
    [
      'cloud.smarthq.domain.cooking.warm',
      {
        cavityTemperatureFahrenheit: 150, // this preset ships no converted celsius
      },
    ],
  ])

  it('reads the setpoint of whichever preset is running', () => {
    expect(cavitySetpointCelsius('cloud.smarthq.domain.cooking.food.porkrib', modes)).toBeCloseTo(107.2, 1)
    expect(cavitySetpointCelsius('cloud.smarthq.domain.cooking.food.wings', modes)).toBeCloseTo(148.9, 1)
  })

  it('falls back to converting when a preset omits celsius', () => {
    expect(cavitySetpointCelsius('cloud.smarthq.domain.cooking.warm', modes)).toBeCloseTo(65.6, 1)
  })

  it.each([
    ['no mode is running', undefined],
    ['a mode nothing was published for', 'cloud.smarthq.domain.cooking.food.brisket'],
  ])('says nothing rather than guessing when %s', (_label, mode) => {
    expect(cavitySetpointCelsius(mode, modes)).toBeUndefined()
  })
})

/**
 * TargetTemperature is a dial rather than a readout, and the appliance only
 * accepts 170-300°F, so its range is deliberately tighter than the grate's.
 */
describe('fitting a setpoint into the thermostat dial', () => {
  it('passes through a real cooking setpoint', () => {
    expect(clampToHomeKitTarget(107.22222222222223)).toBeCloseTo(107.2, 1) // 225°F, ribs
    expect(clampToHomeKitTarget(148.88888888888889)).toBeCloseTo(148.9, 1) // 300°F, the ceiling
  })

  it('clamps anything the appliance could not have asked for', () => {
    expect(clampToHomeKitTarget(0)).toBe(70)
    expect(clampToHomeKitTarget(999)).toBe(150)
  })
})

/**
 * ⚠️ The platform tears accessories down with `control?.shutdown?.()`. This
 * cleanup was originally called `stop()`, so nothing ever called it — the push
 * subscription stayed live and the shared websocket was never released.
 */
describe('shutting a smoker down', () => {
  function makeSmoker() {
    const smoker: any = Object.create(SmartHQSmoker.prototype)
    smoker.debugLog = async () => {}
    return smoker
  }

  it('is reachable under the name the platform actually calls', () => {
    expect(typeof SmartHQSmoker.prototype.shutdown).toBe('function')
  })

  it('drops the push subscription', () => {
    const smoker = makeSmoker()
    let unsubscribed = false
    smoker.unsubscribe = () => {
      unsubscribed = true
    }

    smoker.shutdown()

    expect(unsubscribed).toBe(true)
    expect(smoker.unsubscribe).toBeUndefined()
  })

  it('does not fall over when there was never a subscription', () => {
    expect(() => makeSmoker().shutdown()).not.toThrow()
  })
})

/**
 * The smoker started once. When GE could not be reached at that moment it had no
 * live data until Homebridge was restarted, and showed off while it was on.
 */
describe('starting a smoker', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  function makeSmoker(v2: Record<string, unknown>) {
    vi.useFakeTimers()
    const api: any = new HomebridgeAPI()
    const accessory = new api.platformAccessory('Smoker', api.hap.uuid.generate('smoker'))
    const device: any = { applianceId: 'smoker', nickname: 'Smoker' }
    accessory.context = { device }
    const smoker = new SmartHQSmoker({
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
      v2: {
        resolveDeviceId: vi.fn(async () => 'v2-smoker'),
        getServices: vi.fn(async () => [
          {
            serviceId: '1',
            serviceType: 'cloud.smarthq.service.cooking.state.v1',
            domainType: 'cloud.smarthq.domain.cooking',
            state: { runStatus: 'cloud.smarthq.type.runstatus.active' },
          },
        ]),
        connect: vi.fn(async () => {}),
        onServiceUpdate: vi.fn(() => () => {}),
        onConnectionChange: vi.fn(() => () => {}),
        ...v2,
      },
    } as any, accessory, device)
    const state = accessory.getService(api.hap.Service.Thermostat).getCharacteristic(api.hap.Characteristic.CurrentHeatingCoolingState)
    return { smoker, state }
  }

  it.each([
    'resolveDeviceId',
    'getServices',
    'connect',
  ])('tries again when %s fails', async (step) => {
    const failing = vi.fn().mockRejectedValue(new Error('GE is down'))
    const { smoker } = makeSmoker({ [step]: failing })
    const onServiceUpdate = (smoker.platform.v2 as any).onServiceUpdate
    await vi.advanceTimersByTimeAsync(89 * 1000)
    expect(failing).toHaveBeenCalledTimes(2)
    expect(onServiceUpdate).not.toHaveBeenCalled()

    failing.mockResolvedValue(step === 'getServices'
      ? []
      : 'v2-smoker')
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000)

    expect(failing).toHaveBeenCalledTimes(3)
    expect(onServiceUpdate).toHaveBeenCalledTimes(1)
  })

  it('shows No Response instead of off until its state is known', async () => {
    const { state } = makeSmoker({
      resolveDeviceId: vi.fn(async () => 'v2-smoker').mockRejectedValueOnce(new Error('GE is down')),
    })
    await vi.advanceTimersByTimeAsync(0)
    await expect(state.handleGetRequest()).rejects.toBe(-70402)

    await vi.advanceTimersByTimeAsync(30 * 1000)
    await expect(state.handleGetRequest()).resolves.toBe(1)
  })

  /** It was accepted without an error, so Siri said that the smoker was off. */
  it('refuses commands, as it can only be viewed', async () => {
    const { smoker, state } = makeSmoker({})
    await vi.advanceTimersByTimeAsync(0)
    const { TargetHeatingCoolingState, TargetTemperature } = smoker.api.hap.Characteristic
    for (const [type, value] of [
      [TargetHeatingCoolingState, 0],
      [TargetTemperature, 120],
    ] as any) {
      const control = (smoker as any).thermostatService.getCharacteristic(type)
      const before = control.value
      await expect(control.handleSetRequest(value)).rejects.toBe(-70402)
      expect(control.value).toBe(before)
    }
    await expect(state.handleGetRequest()).resolves.toBe(1)
  })

  it('does not try again after a shutdown', async () => {
    const resolveDeviceId = vi.fn().mockRejectedValue(new Error('GE is down'))
    const { smoker } = makeSmoker({ resolveDeviceId })
    await vi.advanceTimersByTimeAsync(0)
    smoker.shutdown()
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000)

    expect(resolveDeviceId).toHaveBeenCalledTimes(1)
  })

  /**
   * Nothing is pushed while the live connection is gone. The tile kept the values
   * from before, also after the connection was back.
   */
  describe('whose live connection drops', () => {
    const reading = (runStatus: string) => [
      {
        serviceId: '1',
        serviceType: 'cloud.smarthq.service.cooking.state.v1',
        domainType: 'cloud.smarthq.domain.cooking',
        state: { runStatus: `cloud.smarthq.type.runstatus.${runStatus}` },
      },
    ]

    async function startConnected() {
      const getServices = vi.fn(async () => reading('active'))
      const { smoker, state } = makeSmoker({ getServices })
      await vi.advanceTimersByTimeAsync(0)
      const v2 = smoker.platform.v2 as any
      const connection = v2.onConnectionChange.mock.calls[0]?.[0] ?? (() => {})
      const push = v2.onServiceUpdate.mock.calls[0][1]
      return {
        smoker,
        state,
        getServices,
        connection,
        push,
      }
    }

    it('shows No Response until it is back, and then what it is now', async () => {
      const { state, getServices, connection, push } = await startConnected()
      connection(false)
      await vi.advanceTimersByTimeAsync(31 * 1000)
      await expect(state.handleGetRequest()).rejects.toBe(-70402)

      getServices.mockResolvedValue(reading('idle'))
      connection(true)
      await vi.advanceTimersByTimeAsync(0)
      await expect(state.handleGetRequest()).resolves.toBe(0)

      push(reading('active')[0])
      await expect(state.handleGetRequest()).resolves.toBe(1)
    })

    it('does not flicker for a short drop, but reads what was missed', async () => {
      const { state, getServices, connection } = await startConnected()
      connection(false)
      await vi.advanceTimersByTimeAsync(5 * 1000)
      await expect(state.handleGetRequest()).resolves.toBe(1)

      getServices.mockResolvedValue(reading('idle'))
      connection(true)
      await vi.advanceTimersByTimeAsync(60 * 1000)
      await expect(state.handleGetRequest()).resolves.toBe(0)
      expect(getServices).toHaveBeenCalledTimes(2)
    })

    it('keeps saying No Response until the new read works', async () => {
      const { state, getServices, connection } = await startConnected()
      connection(false)
      getServices.mockRejectedValueOnce(new Error('GE is down')).mockRejectedValueOnce(new Error('GE is down'))
      connection(true)
      await vi.advanceTimersByTimeAsync(31 * 1000)
      await expect(state.handleGetRequest()).rejects.toBe(-70402)

      await vi.advanceTimersByTimeAsync(60 * 1000)
      await expect(state.handleGetRequest()).resolves.toBe(1)
    })

    it('does not trust a read when the connection dropped again during it', async () => {
      const { state, getServices, connection } = await startConnected()
      connection(false)
      let answer: (services: any) => void = () => {}
      getServices.mockImplementationOnce(() => new Promise((resolve) => {
        answer = resolve
      }))
      connection(true)
      connection(false)
      answer(reading('active'))
      await vi.advanceTimersByTimeAsync(31 * 1000)

      await expect(state.handleGetRequest()).rejects.toBe(-70402)
    })

    it('leaves nothing running after a shutdown', async () => {
      const { smoker, connection } = await startConnected()
      const before = vi.getTimerCount()
      connection(false)
      expect(vi.getTimerCount()).toBe(before + 1)
      smoker.shutdown()

      expect(vi.getTimerCount()).toBe(before)
    })
  })
})
