import { describe, expect, it, vi } from 'vitest'

import { ERD_TYPES } from '../settings.js'
import { cookModePayload, cookModeSwitchStates, enabledCookModes, hasLowerOvenCavity, matterSupportedModes, OVEN_COOK_MODES, SmartHQOven } from './oven.js'

/**
 * Regression cover for #109: a single oven was given four lower-oven tiles.
 *
 * The old gate accepted either LOWER_OVEN_RAW_TEMPERATURE *or*
 * LOWER_OVEN_CURRENT_STATE being readable. dfinstein's single oven answers
 * LOWER_OVEN_CURRENT_STATE with `CC` — a placeholder, not a real state — so
 * the gate said "double oven". It also made isLowerOvenRunning() parse 0xCC
 * as 204, i.e. permanently cooking.
 */
describe('hasLowerOvenCavity', () => {
  it('says no when the lower cavity reports no temperature (#109, single oven)', () => {
    expect(hasLowerOvenCavity(undefined)).toBe(false)
  })

  it('says yes when the lower cavity reports a temperature (#46, Cafe double oven)', () => {
    expect(hasLowerOvenCavity('015E')).toBe(true)
  })

  it('accepts a cold lower cavity reporting zero', () => {
    // A real second cavity that is simply cold still answers the ERD. The
    // check must be "did it answer", never "is the value non-zero", or a
    // double oven would lose its tiles whenever it was cool.
    expect(hasLowerOvenCavity('0000')).toBe(true)
  })

  it('is not fooled by the placeholder state a single oven returns', () => {
    // `CC` is what #109's oven returns for LOWER_OVEN_CURRENT_STATE. The
    // current state is no longer consulted at all, so no value of it can
    // bring the lower tiles back on a single oven.
    expect(hasLowerOvenCavity(undefined)).toBe(false)
  })

  /**
   * #116: a genuine double oven whose lower cavity returns 400 for
   * LOWER_OVEN_RAW_TEMPERATURE, so the temperature gate alone hid it. Both
   * configuration values below were read off real appliances and are the only
   * two we have, so they are pinned exactly rather than paraphrased.
   */
  describe('falling back to the oven configuration', () => {
    it('finds the second cavity of a double oven that reports no lower temperature (#116)', () => {
      expect(hasLowerOvenCavity(undefined, '0888')).toBe(true)
    })

    it('leaves the single oven single (#109), so the earlier fix cannot regress', () => {
      expect(hasLowerOvenCavity(undefined, '0880')).toBe(false)
    })

    it('accepts a 0x prefix', () => {
      expect(hasLowerOvenCavity(undefined, '0x0888')).toBe(true)
    })

    it.each([
      ['not reported at all', undefined],
      ['an empty string', ''],
      ['non-hex garbage', 'zzzz'],
    ])('says no when the configuration is %s', (_label, configuration) => {
      expect(hasLowerOvenCavity(undefined, configuration)).toBe(false)
    })

    it('never takes a cavity away from an oven that does report a temperature', () => {
      // The two signals are OR'd, so a configuration without the bit cannot
      // remove the tiles from the #46 Cafe double oven
      expect(hasLowerOvenCavity('015E', '0880')).toBe(true)
    })
  })
})

/**
 * Cooking modes (#111).
 *
 * The mode bytes were read off a real JS760SP6SS by switching mode in the
 * SmartHQ app and watching UPPER_OVEN_COOK_MODE. They are pinned here because
 * they are not derivable — an earlier Matter list carried invented values
 * (Convection Bake 2, Broil High 3, Broil Low 4) that no oven would honour.
 */
describe('oven cooking modes', () => {
  it('pins the mode bytes observed on a real oven', () => {
    const byKey = Object.fromEntries(OVEN_COOK_MODES.map(m => [m.key, m.mode]))
    expect(byKey).toEqual({
      BAKE: 0x01,
      CONV_BAKE_MULTI: 0x1B,
      CONV_ROAST: 0x24,
      AIR_FRY: 0x9E,
    })
  })

  it('exposes nothing at all by default, so an existing oven is unchanged', () => {
    expect(enabledCookModes({})).toEqual([])
    expect(matterSupportedModes({})).toEqual([
      { label: 'Off', mode: 0 },
    ])
  })

  it('ignores an option that is present but false', () => {
    expect(enabledCookModes({ showAirFrySwitch: false })).toEqual([])
  })

  it('exposes only the modes switched on', () => {
    const enabled = enabledCookModes({ showAirFrySwitch: true, showConvRoastSwitch: true })
    expect(enabled.map(m => m.label)).toEqual(['Convection Roast', 'Air Fry'])
  })

  it('gives matter the appliance byte as the mode number, not a second numbering', () => {
    // If these ever diverge, a Matter controller would start a different mode
    // from the HomeKit switch of the same name.
    expect(matterSupportedModes({ showAirFrySwitch: true })).toEqual([
      { label: 'Off', mode: 0 },
      { label: 'Air Fry', mode: 0x9E },
    ])
  })

  it('keeps Off first, as Matter requires a defined off mode', () => {
    const all = matterSupportedModes({
      showBakeSwitch: true,
      showConvBakeMultiSwitch: true,
      showConvRoastSwitch: true,
      showAirFrySwitch: true,
    })
    expect(all[0]).toEqual({ label: 'Off', mode: 0 })
    expect(all).toHaveLength(5)
  })

  it('has a unique key, label and byte for every mode', () => {
    expect(new Set(OVEN_COOK_MODES.map(m => m.key)).size).toBe(OVEN_COOK_MODES.length)
    expect(new Set(OVEN_COOK_MODES.map(m => m.label)).size).toBe(OVEN_COOK_MODES.length)
    expect(new Set(OVEN_COOK_MODES.map(m => m.mode)).size).toBe(OVEN_COOK_MODES.length)
  })
})

/**
 * Switch states (#111). These used to be answered only when HomeKit asked, so
 * starting or stopping the oven anywhere else left them showing a stale value.
 */
describe('cookModeSwitchStates', () => {
  const allOn = {
    showBakeSwitch: true,
    showConvBakeMultiSwitch: true,
    showConvRoastSwitch: true,
    showAirFrySwitch: true,
  }

  it('turns every switch off when the oven is off', () => {
    expect(cookModeSwitchStates(allOn, 0).every(s => !s.on)).toBe(true)
  })

  // readCookMode returns undefined if the oven cannot be read. Guessing "still
  // cooking" there would leave a switch on with the oven cold.
  it('turns every switch off when the mode could not be read', () => {
    expect(cookModeSwitchStates(allOn, undefined).every(s => !s.on)).toBe(true)
  })

  it('turns on exactly the switch for the running mode', () => {
    const states = cookModeSwitchStates(allOn, 0x9E)
    expect(states.filter(s => s.on).map(s => s.key)).toEqual(['AIR_FRY'])
  })

  it('reports nothing for a mode the oven is in but the user has not enabled', () => {
    // Bake started from the thermostat, with only the Air Fry switch enabled.
    expect(cookModeSwitchStates({ showAirFrySwitch: true }, 0x01)).toEqual([
      { key: 'AIR_FRY', on: false },
    ])
  })
})

/**
 * #116: the display temperature was used as a stand-in when the raw thermistor
 * reading was missing. ssaisusheel's live bake showed the two are different
 * measurements rather than two sources for one — the display ran 20-30°F above
 * raw throughout, matching the appliance's front panel while raw matched the
 * Home app. On their lower cavity the display ERD is worse still: frozen at
 * 0x0064 (100°F) even mid-bake.
 */
describe('cavity temperature, without the display fallback', () => {
  function ovenReporting(values: Record<string, string | undefined>) {
    const oven = Object.create(SmartHQOven.prototype)
    oven.try_get_erd_value = async (erd: string) => values[erd]
    oven.readErdIfCurrent = oven.try_get_erd_value
    return oven
  }

  it('reads the lower cavity from the raw thermistor', async () => {
    const oven = ovenReporting({ [ERD_TYPES.LOWER_OVEN_RAW_TEMPERATURE]: '00B1' })

    // 0xB1 = 177°F = 80.6°C
    expect(await oven.getLowerCavityTempC()).toBeCloseTo(80.56, 1)
  })

  it('reports nothing for a lower cavity that only has the display placeholder', async () => {
    const oven = ovenReporting({
      [ERD_TYPES.LOWER_OVEN_RAW_TEMPERATURE]: undefined,
      [ERD_TYPES.LOWER_OVEN_DISPLAY_TEMPERATURE]: '0064',
    })

    // Falling back would report a confident, permanent 100°F
    expect(await oven.getLowerCavityTempC()).toBeUndefined()
  })

  it('reports nothing for an upper cavity with only the display reading', async () => {
    const oven = ovenReporting({
      [ERD_TYPES.UPPER_OVEN_RAW_TEMPERATURE]: undefined,
      [ERD_TYPES.UPPER_OVEN_DISPLAY_TEMPERATURE]: '00CC',
    })

    expect(await oven.getCavityTempC()).toBeUndefined()
  })

  it('never substitutes the display value, which reads 20-30F high', async () => {
    const oven = ovenReporting({
      [ERD_TYPES.UPPER_OVEN_RAW_TEMPERATURE]: '00B1', // 177F, what the Home app shows
      [ERD_TYPES.UPPER_OVEN_DISPLAY_TEMPERATURE]: '00CC', // 204F, the front panel
    })

    expect(await oven.getCavityTempC()).toBeCloseTo(80.56, 1)
  })
})

/**
 * The lower cavity's cook control (#116).
 *
 * ⚠️ The write is the dangerous half: both cavities take the same payload at
 * ERDs one 0x100 apart, so a mistake here does not fail — it silently starts
 * the wrong oven. Every case below asserts which ERD was written.
 */
describe('cook mode writes', () => {
  function ovenWriting(values: Record<string, string | undefined> = {}) {
    const writes: Array<{ erd: string, payload: string }> = []
    const oven = Object.create(SmartHQOven.prototype)
    oven.try_get_erd_value = async (erd: string) => values[erd]
    oven.readErdOrFail = oven.try_get_erd_value
    oven.readErdForCommand = oven.try_get_erd_value
    oven.writeErd = async (erd: string, payload: string) => {
      writes.push({ erd, payload })
    }
    oven.pushCookModeSwitchStates = vi.fn()
    return { oven, writes }
  }

  it('builds the payload observed on a real oven', () => {
    // Bake at 350F, read back byte for byte from both cavities
    expect(cookModePayload(1, 350)).toBe('01015e00000000000000000000')
  })

  it('turns a cavity off with an all-zero payload', () => {
    expect(cookModePayload(0, 0)).toBe('00000000000000000000000000')
  })

  it('keeps the payload 13 bytes whatever the temperature', () => {
    expect(cookModePayload(1, 500)).toHaveLength(26)
    expect(cookModePayload(0x1B, 175)).toHaveLength(26)
  })

  it('writes the upper cavity by default', async () => {
    const { oven, writes } = ovenWriting()

    await oven.writeCookMode(1, 350)

    expect(writes).toEqual([
      { erd: ERD_TYPES.UPPER_OVEN_COOK_MODE, payload: '01015e00000000000000000000' },
    ])
  })

  /**
   * On many double ovens the specialty modes only exist in the lower cavity,
   * and a write to the upper is silently ignored (#128). The switches follow a
   * per-device setting for which cavity they drive.
   */
  it('drives the mode switches at the upper cavity unless told otherwise', async () => {
    const { oven, writes } = ovenWriting()
    oven.device = { showAirFrySwitch: true }
    oven.lastTargetTempF = 350
    oven.lastLowerTargetTempF = 375
    oven.infoLog = vi.fn()

    await oven.startCookModeSwitch({ label: 'Air Fry', mode: 0x9E })

    expect(writes).toEqual([
      {
        erd: ERD_TYPES.UPPER_OVEN_COOK_MODE,
        payload: cookModePayload(0x9E, 350),
      },
    ])
  })

  it('drives the mode switches at the lower cavity when the config says so', async () => {
    const { oven, writes } = ovenWriting()
    oven.device = { showAirFrySwitch: true, cookModeCavity: 'lower' }
    oven.lastTargetTempF = 350
    oven.lastLowerTargetTempF = 375
    oven.infoLog = vi.fn()

    await oven.startCookModeSwitch({ label: 'Air Fry', mode: 0x9E })

    // the lower cavity, at the lower cavity's own target temperature
    expect(writes).toEqual([
      {
        erd: ERD_TYPES.LOWER_OVEN_COOK_MODE,
        payload: cookModePayload(0x9E, 375),
      },
    ])
  })

  it('stops the configured cavity only when that mode is the one running', async () => {
    const { oven, writes } = ovenWriting({
      [ERD_TYPES.LOWER_OVEN_COOK_MODE]: cookModePayload(0x9E, 375),
    })
    oven.device = { showAirFrySwitch: true, cookModeCavity: 'lower' }
    oven.infoLog = vi.fn()

    await oven.stopCookModeSwitch({ label: 'Convection Roast', mode: 0x24 })
    expect(writes).toEqual([])

    await oven.stopCookModeSwitch({ label: 'Air Fry', mode: 0x9E })
    expect(writes).toEqual([
      {
        erd: ERD_TYPES.LOWER_OVEN_COOK_MODE,
        payload: cookModePayload(0, 0),
      },
    ])
  })

  it('writes the lower cavity when asked, and never the upper', async () => {
    // The whole point of #116: starting the lower oven must not start the upper
    const { oven, writes } = ovenWriting()

    await oven.writeCookMode(1, 350, ERD_TYPES.LOWER_OVEN_COOK_MODE)

    expect(writes).toEqual([
      { erd: ERD_TYPES.LOWER_OVEN_COOK_MODE, payload: '01015e00000000000000000000' },
    ])
    expect(writes.map(write => write.erd)).not.toContain(ERD_TYPES.UPPER_OVEN_COOK_MODE)
  })

  it('leaves the upper cavity switches alone when the lower one is written', async () => {
    // The mode switches belong to the upper oven, so a lower bake lighting up
    // the upper oven's Bake switch would be a lie on the dashboard
    const { oven } = ovenWriting()

    await oven.writeCookMode(1, 350, ERD_TYPES.LOWER_OVEN_COOK_MODE)

    expect(oven.pushCookModeSwitchStates).not.toHaveBeenCalled()
  })

  it('still updates the switches for an upper cavity write', async () => {
    const { oven } = ovenWriting()

    await oven.writeCookMode(1, 350)

    expect(oven.pushCookModeSwitchStates).toHaveBeenCalledWith(1)
  })

  it('reads each cavity from its own cook mode erd', async () => {
    const { oven } = ovenWriting({
      [ERD_TYPES.UPPER_OVEN_COOK_MODE]: '00000000000000000000000000',
      [ERD_TYPES.LOWER_OVEN_COOK_MODE]: '01015E00000000000000000000',
    })

    expect(await oven.readCookMode()).toEqual({ mode: 0, tempF: 0 })
    expect(await oven.readCookMode(ERD_TYPES.LOWER_OVEN_COOK_MODE)).toEqual({ mode: 1, tempF: 350 })
  })
})

/**
 * Siri turns a Thermostat on with Auto, not Heat (#159). The oven tile allowed
 * only Off and Heat, so HAP refused "turn on the oven" before the plugin saw
 * it. Auto now starts a bake, and the tile is then shown as Heat.
 */
describe('starting the oven from Siri', () => {
  const TargetHeatingCoolingState = { OFF: 0, HEAT: 1, COOL: 2, AUTO: 3 }

  function ovenWithTiles() {
    const writes: Array<{ erd: string, payload: string }> = []
    const oven = Object.create(SmartHQOven.prototype)
    oven.platform = {
      Characteristic: { TargetHeatingCoolingState },
    }
    oven.infoLog = vi.fn()
    oven.try_get_erd_value = async () => undefined
    oven.writeErd = async (erd: string, payload: string) => {
      writes.push({ erd, payload })
    }
    oven.pushCookModeSwitchStates = vi.fn()
    oven.lastTargetTempF = 350
    oven.lastLowerTargetTempF = 400
    oven.ovenThermostat = {
      updateCharacteristic: vi.fn(),
    }
    oven.lowerOvenThermostat = {
      updateCharacteristic: vi.fn(),
    }
    return { oven, writes }
  }

  it('starts a bake on the upper oven for auto, and shows it as heat', async () => {
    vi.useFakeTimers()
    try {
      const { oven, writes } = ovenWithTiles()

      await oven.setUpperTargetState(TargetHeatingCoolingState.AUTO)
      vi.advanceTimersByTime(500)

      expect(writes).toEqual([
        {
          erd: ERD_TYPES.UPPER_OVEN_COOK_MODE,
          payload: cookModePayload(1, 350),
        },
      ])
      expect(oven.ovenThermostat.updateCharacteristic).toHaveBeenCalledWith(TargetHeatingCoolingState, TargetHeatingCoolingState.HEAT)
    } finally {
      vi.useRealTimers()
    }
  })

  it('starts a bake on the lower oven for auto, and never touches the upper one', async () => {
    vi.useFakeTimers()
    try {
      const { oven, writes } = ovenWithTiles()

      await oven.setLowerTargetState(TargetHeatingCoolingState.AUTO)
      vi.advanceTimersByTime(500)

      expect(writes).toEqual([
        {
          erd: ERD_TYPES.LOWER_OVEN_COOK_MODE,
          payload: cookModePayload(1, 400),
        },
      ])
      expect(oven.lowerOvenThermostat.updateCharacteristic).toHaveBeenCalledWith(TargetHeatingCoolingState, TargetHeatingCoolingState.HEAT)
      expect(oven.ovenThermostat.updateCharacteristic).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('leaves the tile alone for heat, and still turns the oven off for off', async () => {
    vi.useFakeTimers()
    try {
      const { oven, writes } = ovenWithTiles()

      await oven.setUpperTargetState(TargetHeatingCoolingState.HEAT)
      await oven.setUpperTargetState(TargetHeatingCoolingState.OFF)
      vi.advanceTimersByTime(500)

      expect(writes).toEqual([
        {
          erd: ERD_TYPES.UPPER_OVEN_COOK_MODE,
          payload: cookModePayload(1, 350),
        },
        {
          erd: ERD_TYPES.UPPER_OVEN_COOK_MODE,
          payload: cookModePayload(0, 0),
        },
      ])
      expect(oven.ovenThermostat.updateCharacteristic).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })
})

/**
 * The front panel's number, for owners who want it (#160). It reads 15-30F
 * above the cavity sensor while the oven heats, so the sensor stays the default.
 */
describe('choosing the oven temperature shown', () => {
  function ovenReporting(values: Record<string, string | undefined>, ovenTemperatureSource?: 'raw' | 'display') {
    const oven = Object.create(SmartHQOven.prototype)
    oven.try_get_erd_value = async (erd: string) => values[erd]
    oven.readCurrentErd = oven.try_get_erd_value
    oven.readErdIfCurrent = oven.try_get_erd_value
    oven.device = { ovenTemperatureSource }
    return oven
  }

  const bake = {
    [ERD_TYPES.UPPER_OVEN_RAW_TEMPERATURE]: '0168', // 360F, the cavity sensor
    [ERD_TYPES.UPPER_OVEN_DISPLAY_TEMPERATURE]: '0177', // 375F, the front panel
  }

  it('shows the front panel number when asked', async () => {
    expect(await ovenReporting(bake, 'display').getCavityTempC()).toBeCloseTo(190.56, 1)
  })

  it('keeps the cavity sensor by default and when asked for it', async () => {
    expect(await ovenReporting(bake).getCavityTempC()).toBeCloseTo(182.22, 1)
    expect(await ovenReporting(bake, 'raw').getCavityTempC()).toBeCloseTo(182.22, 1)
  })

  it('uses the cavity sensor when the front panel gives no reading', async () => {
    const missing = { [ERD_TYPES.UPPER_OVEN_RAW_TEMPERATURE]: '0168' }
    const zero = { ...missing, [ERD_TYPES.UPPER_OVEN_DISPLAY_TEMPERATURE]: '0000' }

    expect(await ovenReporting(missing, 'display').getCavityTempC()).toBeCloseTo(182.22, 1)
    expect(await ovenReporting(zero, 'display').getCavityTempC()).toBeCloseTo(182.22, 1)
  })
})
