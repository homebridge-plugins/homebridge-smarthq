/* eslint-disable antfu/no-import-dist, antfu/no-import-node-modules-by-path --
   Homebridge does not export the class which gives a plugin its accessories, and
   these tests need the real ones. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { HomebridgeAPI } from '../../node_modules/homebridge/dist/api.js'
import { geApi } from '../geApi.js'
import { ERD_TYPES, normaliseErd } from '../settings.js'
import { SmartHQAirConditioner } from './airConditioner.js'
import { SmartHQClothesDryer } from './clothesDryer.js'
import { SmartHQClothesWasher } from './clothesWasher.js'
import { SmartHQCoffeeMaker } from './coffeeMaker.js'
import { SmartHQCombinationWasherDryer } from './combinationWasherDryer.js'
import { SmartHQCooktop } from './cooktop.js'
import { SmartHQDehumidifier } from './dehumidifier.js'
import { DISH_DRAWER_TUBS, dishDrawerErd, SmartHQDishDrawer } from './dishDrawer.js'
import { SmartHQDishWasher } from './dishwasher.js'
import { SmartHQHood } from './hood.js'
import { SmartHQKeurig } from './keurig.js'
import { SmartHQIceMaker } from './OpalIceMaker/index.js'
import { SmartHQOven } from './oven.js'
import { SmartHQRefrigerator } from './refrigerator.js'
import { SmartHQWaterFilter } from './waterFilter.js'
import { SmartHQWaterHeater } from './waterHeater.js'

vi.mock('../geApi.js', () => ({
  geApi: {
    get: vi.fn(),
    post: vi.fn(),
  },
}))

const NO_RESPONSE = -70402

/** What the appliances answer. Everything else is not supported by them. */
const supported: Record<string, string> = {
  [ERD_TYPES.UPPER_OVEN_LIGHT]: '01',
  [ERD_TYPES.UPPER_OVEN_COOK_MODE]: '01015E00000000000000000000',
  [ERD_TYPES.LOWER_OVEN_LIGHT]: '01',
  [ERD_TYPES.LOWER_OVEN_COOK_MODE]: '01015E00000000000000000000',
  [ERD_TYPES.OVEN_CONFIGURATION]: '0888',
  [ERD_TYPES.TEMPERATURE_SETTING]: '2500',
  [ERD_TYPES.CCM_BREW_SETTINGS]: '03C304',
  [ERD_TYPES.OIM_LIGHT_LEVEL]: '02',
}

let erds: Record<string, string>

async function readable(url: string) {
  const value = erds[url.split('/').at(-1)!]
  if (value === undefined) {
    throw Object.assign(new Error('Bad Request'), {
      response: { status: 400 },
    })
  }
  return {
    data: { value },
  }
}

const running: any[] = []
/** Values the appliance sent by itself, over the websocket */
let pushed: Record<string, string>
/** The same, but not forgotten when the websocket closes */
let lastPushed: Record<string, string>

beforeEach(() => {
  vi.useFakeTimers()
  pushed = {}
  lastPushed = {}
  erds = { ...supported }
  vi.mocked(geApi.get).mockReset().mockImplementation(readable)
  vi.mocked(geApi.post).mockReset()
})

afterEach(() => {
  running.splice(0).forEach(control => control.shutdown?.())
  vi.useRealTimers()
})

async function controlOf(Device: any, options = {}, earlierRun?: (accessory: any, api: any) => void) {
  const api: any = new HomebridgeAPI()
  const accessory = new api.platformAccessory('Appliance', api.hap.uuid.generate('appliance'))
  const device = { applianceId: 'appliance', nickname: 'Appliance', ...options }
  accessory.context = { device, userId: 'user' }
  earlierRun?.(accessory, api)
  const control = new Device({
    api,
    log: {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
      success: vi.fn(),
    },
    config: {
      deviceOptions: {
        opal: { opalProductionLimit: 10 },
      },
    },
    Service: api.hap.Service,
    Characteristic: api.hap.Characteristic,
    accessories: [],
    getLiveErd: (_appliance: string, erd: string) => pushed[erd],
    getLastErd: (_appliance: string, erd: string) => lastPushed[erd],
    debugLog: vi.fn(),
    debugSuccessLog: vi.fn(),
  }, accessory, device)
  running.push(control)
  await vi.advanceTimersByTimeAsync(10)
  return { accessory, api }
}

async function characteristicOf(Device: any, serviceName: string, characteristicName: string, options = {}, earlierRun?: (accessory: any, api: any) => void) {
  const { accessory, api } = await controlOf(Device, options, earlierRun)
  return accessory.getService(serviceName).getCharacteristic(api.hap.Characteristic[characteristicName])
}

/**
 * A command which failed was only written to the log, and HomeKit was told it
 * worked. An oven which could not be turned off then showed off.
 */
describe('a command which does not reach the appliance', () => {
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
    [
      SmartHQHood,
      'Appliance Fan',
      'Active',
      0,
    ],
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

/**
 * A state which could not be read was taken for off. An oven or a cooktop which
 * is on then looked off for as long as GE had a problem.
 */
describe('a state which cannot be read', () => {
  beforeEach(() => {
    Object.assign(erds, {
      [ERD_TYPES.UPPER_OVEN_CURRENT_STATE]: '02',
      [ERD_TYPES.LOWER_OVEN_CURRENT_STATE]: '02',
      [ERD_TYPES.UPPER_OVEN_REMOTE_ENABLED]: '01',
      [ERD_TYPES.COOKTOP_STATUS]: '01',
    })
  })

  it.each([
    [
      SmartHQOven,
      'Oven',
      'CurrentHeatingCoolingState',
      1,
    ],
    [
      SmartHQOven,
      'Oven',
      'TargetHeatingCoolingState',
      1,
    ],
    [SmartHQOven, 'Cook Time', 'Active', 1],
    [SmartHQOven, 'Oven Light', 'On', true],
    [
      SmartHQOven,
      'OvenCookMode_BAKE',
      'On',
      true,
    ],
    [
      SmartHQOven,
      'Remote Enabled',
      'ContactSensorState',
      1,
    ],
    [
      SmartHQOven,
      'Cooktop',
      'ContactSensorState',
      1,
    ],
    [
      SmartHQOven,
      'Lower Oven Light',
      'On',
      true,
    ],
    [
      SmartHQOven,
      'Lower Oven Bake',
      'On',
      true,
    ],
    [
      SmartHQOven,
      'Lower Cook Time',
      'Active',
      1,
    ],
    [
      SmartHQCooktop,
      'Cooktop',
      'ContactSensorState',
      1,
    ],
  ])('is No Response and not off, for %o %s %s', async (Device, service, characteristicName, value) => {
    const characteristic = await characteristicOf(Device, service, characteristicName, { showBakeSwitch: true })
    await expect(characteristic.handleGetRequest()).resolves.toBe(value)

    vi.mocked(geApi.get).mockRejectedValue(new Error('GE is down'))
    await expect(characteristic.handleGetRequest()).rejects.toBe(NO_RESPONSE)
  })

  it('still says off for an oven which does not report it', async () => {
    delete erds[ERD_TYPES.UPPER_OVEN_CURRENT_STATE]
    const characteristic = await characteristicOf(SmartHQOven, 'Oven', 'CurrentHeatingCoolingState')

    await expect(characteristic.handleGetRequest()).resolves.toBe(0)
  })

  it.each([
    [SmartHQOven],
    [SmartHQCooktop],
  ])('keeps the last value of a cooktop which only sends its status by itself, for %o', async (Device) => {
    delete erds[ERD_TYPES.COOKTOP_STATUS]
    pushed[ERD_TYPES.COOKTOP_STATUS] = lastPushed[ERD_TYPES.COOKTOP_STATUS] = '01'
    const characteristic = await characteristicOf(Device, 'Cooktop', 'ContactSensorState')
    await expect(characteristic.handleGetRequest()).resolves.toBe(1)

    // The websocket closed
    pushed = {}
    await expect(characteristic.handleGetRequest()).resolves.toBe(1)
  })

  it('does not say off for a cooktop which never sent its status', async () => {
    delete erds[ERD_TYPES.COOKTOP_STATUS]
    const characteristic = await characteristicOf(SmartHQCooktop, 'Cooktop', 'ContactSensorState')

    await expect(characteristic.handleGetRequest()).rejects.toBe(NO_RESPONSE)
  })

  it('does not take a cook mode switch turned off as done when it cannot tell what runs', async () => {
    const characteristic = await characteristicOf(SmartHQOven, 'OvenCookMode_BAKE', 'On', { showBakeSwitch: true })
    vi.mocked(geApi.get).mockRejectedValue(new Error('GE is down'))

    await expect(characteristic.handleSetRequest(false)).rejects.toBe(NO_RESPONSE)
  })

  it('turns the oven off from a cook mode switch when the oven never says its mode', async () => {
    delete erds[ERD_TYPES.UPPER_OVEN_COOK_MODE]
    const characteristic = await characteristicOf(SmartHQOven, 'OvenCookMode_BAKE', 'On', { showBakeSwitch: true })
    vi.mocked(geApi.post).mockResolvedValue({})

    await characteristic.handleSetRequest(false)

    expect(geApi.post).toHaveBeenCalledWith(
      `/appliance/appliance/erd/${ERD_TYPES.UPPER_OVEN_COOK_MODE}`,
      expect.objectContaining({
        value: '0'.repeat(26),
      }),
    )
  })
})

/** The same for the other appliances: closed, empty, idle or 100 % were shown too */
describe('a tile of another appliance', () => {
  const options = { showRunningSwitch: true, showSmartDrySwitch: true }

  it.each([
    [
      SmartHQDehumidifier,
      'Dehumidifier',
      'Active',
      ERD_TYPES.AIR_CONDITIONER_POWER_STATUS,
      '01',
      1,
    ],
    [
      SmartHQDehumidifier,
      'Dehumidifier',
      'CurrentHumidifierDehumidifierState',
      ERD_TYPES.AIR_CONDITIONER_POWER_STATUS,
      '01',
      3,
    ],
    [
      SmartHQDehumidifier,
      'Dehumidifier',
      'RotationSpeed',
      ERD_TYPES.AIR_CONDITIONER_FAN_SETTING,
      '08',
      100,
    ],
    [
      SmartHQDehumidifier,
      'Bucket Full',
      'OccupancyDetected',
      ERD_TYPES.DHUM_MAINTENANCE,
      '01',
      1,
    ],
    [
      SmartHQDehumidifier,
      'Smart Dry',
      'On',
      ERD_TYPES.AIR_CONDITIONER_FAN_SETTING,
      '10',
      true,
    ],
    [
      SmartHQCoffeeMaker,
      'Brew',
      'On',
      ERD_TYPES.CCM_IS_BREWING,
      '01',
      true,
    ],
    [
      SmartHQCoffeeMaker,
      'Carafe',
      'OccupancyDetected',
      ERD_TYPES.CCM_POT_PRESENT,
      '01',
      1,
    ],
    [
      SmartHQCoffeeMaker,
      'Out of Water',
      'OccupancyDetected',
      ERD_TYPES.CCM_OUT_OF_WATER,
      '01',
      1,
    ],
    [
      SmartHQKeurig,
      'K-Cup Hot Water',
      'On',
      ERD_TYPES.HOT_WATER_SET_TEMP,
      'BE',
      true,
    ],
    [
      SmartHQKeurig,
      'Hot Water Dispensing',
      'OccupancyDetected',
      ERD_TYPES.HOT_WATER_IN_USE,
      '01',
      1,
    ],
    [
      SmartHQClothesWasher,
      'Washer',
      'Active',
      ERD_TYPES.LAUNDRY_MACHINE_STATE,
      '02',
      1,
    ],
    [
      SmartHQClothesWasher,
      'Washer Running',
      'On',
      ERD_TYPES.LAUNDRY_MACHINE_STATE,
      '02',
      true,
    ],
    [
      SmartHQClothesWasher,
      'Washer Door',
      'ContactSensorState',
      ERD_TYPES.LAUNDRY_DOOR,
      '00',
      1,
    ],
    [
      SmartHQClothesWasher,
      'Washer Door Lock',
      'LockCurrentState',
      ERD_TYPES.LAUNDRY_DOOR_LOCK,
      '01',
      1,
    ],
    [
      SmartHQClothesDryer,
      'Dryer',
      'InUse',
      ERD_TYPES.LAUNDRY_MACHINE_STATE,
      '02',
      1,
    ],
    [
      SmartHQClothesDryer,
      'Dryer Door',
      'ContactSensorState',
      ERD_TYPES.LAUNDRY_DOOR,
      '00',
      1,
    ],
    [
      SmartHQCombinationWasherDryer,
      'Washer/Dryer',
      'Active',
      ERD_TYPES.LAUNDRY_MACHINE_STATE,
      '02',
      1,
    ],
    [
      SmartHQCombinationWasherDryer,
      'Washer/Dryer Door',
      'ContactSensorState',
      ERD_TYPES.LAUNDRY_DOOR,
      '00',
      1,
    ],
    [
      SmartHQDishWasher,
      'Dishwasher',
      'Active',
      ERD_TYPES.DISHWASHER_OPERATING_MODE,
      '05',
      1,
    ],
    [
      SmartHQDishWasher,
      'Dishwasher',
      'RemainingDuration',
      ERD_TYPES.DISHWASHER_TIME_REMAINING,
      '000A',
      600,
    ],
    [
      SmartHQDishWasher,
      'Dishwasher Door',
      'ContactSensorState',
      ERD_TYPES.DISHWASHER_DOOR_STATUS,
      '00',
      1,
    ],
    [
      SmartHQRefrigerator,
      'Fridge Right Door',
      'ContactSensorState',
      ERD_TYPES.DOOR_STATUS,
      '010000',
      1,
    ],
    [
      SmartHQRefrigerator,
      'Fridge Ice Bucket',
      'ContactSensorState',
      ERD_TYPES.ICE_MAKER_BUCKET_STATUS,
      '20',
      1,
    ],
    [
      SmartHQRefrigerator,
      'Ice Maker',
      'On',
      ERD_TYPES.ICE_MAKER_CONTROL,
      '01',
      true,
    ],
    [
      SmartHQRefrigerator,
      'Turbo Cool',
      'On',
      ERD_TYPES.TURBO_COOL_STATUS,
      '01',
      true,
    ],
    [
      SmartHQRefrigerator,
      'Turbo Freeze',
      'On',
      ERD_TYPES.TURBO_FREEZE_STATUS,
      '01',
      true,
    ],
    [
      SmartHQRefrigerator,
      'Air Filter',
      'FilterChangeIndication',
      ERD_TYPES.AIR_FILTER_STATUS,
      '01',
      1,
    ],
    [
      SmartHQWaterHeater,
      'Water Heater',
      'TargetHeatingCoolingState',
      ERD_TYPES.WATER_HEATER_MODE,
      '04',
      0,
    ],
    [
      SmartHQWaterFilter,
      'Water Flow',
      'InUse',
      ERD_TYPES.WATER_FILTER_FLOW_RATE,
      '0010',
      1,
    ],
    [
      SmartHQWaterFilter,
      'Water Leak',
      'LeakDetected',
      ERD_TYPES.WATER_FILTER_LEAK_VALIDITY,
      '01',
      1,
    ],
    [
      SmartHQWaterFilter,
      'Water Filter',
      'FilterLifeLevel',
      ERD_TYPES.WATER_FILTER_LIFE_REMAINING,
      '00000032',
      50,
    ],
    [
      SmartHQIceMaker,
      'Opal Power',
      'On',
      ERD_TYPES.OIM_POWER,
      '01',
      true,
    ],
    [
      SmartHQIceMaker,
      'Opal Nightlight',
      'Brightness',
      ERD_TYPES.OIM_LIGHT_LEVEL,
      '02',
      50,
    ],
    [
      SmartHQDishDrawer,
      DISH_DRAWER_TUBS[0].label,
      'Active',
      dishDrawerErd(DISH_DRAWER_TUBS[0].index, 'cycleStatus'),
      '0004',
      1,
    ],
  ])('is No Response when it cannot be read, for %o %s %s', async (Device, service, characteristicName, erd, raw, value) => {
    erds[erd] = raw
    const characteristic = await characteristicOf(Device, service, characteristicName, options)
    await expect(characteristic.handleGetRequest()).resolves.toBe(value)

    vi.mocked(geApi.get).mockRejectedValue(new Error('GE is down'))
    await expect(characteristic.handleGetRequest()).rejects.toBe(NO_RESPONSE)
  })

  it.each([
    [SmartHQDehumidifier, 'Dehumidifier', 'CurrentRelativeHumidity'],
    [SmartHQCoffeeMaker, 'Water Temperature', 'CurrentTemperature'],
    [SmartHQKeurig, 'Hot Water Ready', 'OccupancyDetected'],
    [SmartHQRefrigerator, 'Freezer Ice Bucket', 'ContactSensorState'],
    [SmartHQWaterHeater, 'Water Heater', 'CurrentTemperature'],
    [SmartHQIceMaker, 'Opal Descale', 'FilterChangeIndication'],
    [SmartHQIceMaker, 'Opal Filter Maintenance', 'FilterChangeIndication'],
    [SmartHQIceMaker, 'Opal Ice Bucket Full Sensor', 'ContactSensorState'],
    [SmartHQIceMaker, 'Opal Add Water Sensor', 'ContactSensorState'],
  ])('keeps its usual value only when the appliance does not report it, for %o %s %s', async (Device, service, characteristicName) => {
    const characteristic = await characteristicOf(Device, service, characteristicName)
    await expect(characteristic.handleGetRequest()).resolves.toEqual(expect.any(Number))

    const another = await characteristicOf(Device, service, characteristicName)
    vi.mocked(geApi.get).mockRejectedValue(new Error('GE is down'))
    await expect(another.handleGetRequest()).rejects.toBe(NO_RESPONSE)
  })

  it.each(['CurrentTemperature', 'TargetTemperature'])('is No Response for the %s of a fridge', async (characteristicName) => {
    const characteristic = await characteristicOf(SmartHQRefrigerator, 'Fridge', characteristicName)
    await expect(characteristic.handleGetRequest()).resolves.toBeCloseTo(2.8, 0)

    vi.mocked(geApi.get).mockRejectedValue(new Error('GE is down'))
    await expect(characteristic.handleGetRequest()).rejects.toBe(NO_RESPONSE)
  })

  it('shows no progress of an ice maker which cannot be read', async () => {
    erds[ERD_TYPES.OIM_PRODUCTION] = '05'
    const speed = await characteristicOf(SmartHQIceMaker, 'Opal Progress', 'RotationSpeed')
    await vi.advanceTimersByTimeAsync(2 * 60 * 1000)
    await expect(speed.handleGetRequest()).resolves.toBe(50)

    vi.mocked(geApi.get).mockRejectedValue(new Error('GE is down'))
    await vi.advanceTimersByTimeAsync(2 * 60 * 1000)
    await expect(speed.handleGetRequest()).rejects.toBe(NO_RESPONSE)

    vi.mocked(geApi.get).mockImplementation(readable)
    await vi.advanceTimersByTimeAsync(2 * 60 * 1000)
    await expect(speed.handleGetRequest()).resolves.toBe(50)
  })

  it('keeps the last value which the appliance only sends by itself', async () => {
    const { index, label } = DISH_DRAWER_TUBS[0]
    lastPushed[dishDrawerErd(index, 'cycleStatus')] = '0004'
    const characteristic = await characteristicOf(SmartHQDishDrawer, label, 'Active')

    await expect(characteristic.handleGetRequest()).resolves.toBe(1)
  })
})

/** The doors are looked up at the start. When that failed, an old tile kept the value of the last run. */
describe('the door tile of a fridge from an earlier run', () => {
  const withDoor = (accessory: any, api: any) => {
    accessory.addService(api.hap.Service.ContactSensor, 'Freezer Door', 'FreezerDoor').updateCharacteristic(api.hap.Characteristic.ContactSensorState, 1)
  }

  it('is No Response when the doors could not be looked up, and works again after that', async () => {
    vi.mocked(geApi.get).mockRejectedValue(new Error('GE is down'))
    const door = await characteristicOf(SmartHQRefrigerator, 'Freezer Door', 'ContactSensorState', {}, withDoor)
    await expect(door.handleGetRequest()).rejects.toBe(NO_RESPONSE)

    erds[ERD_TYPES.DOOR_STATUS] = '000000'
    vi.mocked(geApi.get).mockImplementation(readable)
    await expect(door.handleGetRequest()).resolves.toBe(0)
  })

  it('does not say open for a door which the fridge does not have', async () => {
    erds[ERD_TYPES.DOOR_STATUS] = '0000FF'
    const door = await characteristicOf(SmartHQRefrigerator, 'Freezer Door', 'ContactSensorState', {}, withDoor)

    await expect(door.handleGetRequest()).resolves.toBe(0)

    // Neither from the regular refresh
    await vi.advanceTimersByTimeAsync(2 * 60 * 1000)
    expect(door.value).toBe(0)
  })
})

/** Node ends Homebridge when nobody handles an error, for example in a timer */
describe('an appliance which cannot be reached', () => {
  const unhandled = vi.fn()

  beforeEach(() => {
    unhandled.mockReset()
    process.on('unhandledRejection', unhandled)
  })

  afterEach(() => {
    process.off('unhandledRejection', unhandled)
  })

  it.each([
    [SmartHQAirConditioner],
    [SmartHQClothesDryer],
    [SmartHQClothesWasher],
    [SmartHQCoffeeMaker],
    [SmartHQCombinationWasherDryer],
    [SmartHQCooktop],
    [SmartHQDehumidifier],
    [SmartHQDishDrawer],
    [SmartHQDishWasher],
    [SmartHQHood],
    [SmartHQIceMaker],
    [SmartHQKeurig],
    [SmartHQOven],
    [SmartHQRefrigerator],
    [SmartHQWaterFilter],
    [SmartHQWaterHeater],
  ])('does not end Homebridge from a timer or a message, for %o', async (Device) => {
    const down = new Error('GE is down')
    vi.mocked(geApi.post).mockRejectedValue(down)
    const options = { showRunningSwitch: true, showSmartDrySwitch: true, showBakeSwitch: true }

    // Over the limit, so the ice maker is turned off by the plugin
    erds[ERD_TYPES.OIM_PRODUCTION] = '20'

    // Once with an answer at the start, and once without
    for (const reachableAtFirst of [true, false]) {
      vi.mocked(geApi.get).mockImplementation(readable)
      if (!reachableAtFirst) {
        vi.mocked(geApi.get).mockRejectedValue(down)
      }
      await controlOf(Device, options, (accessory: any) => {
        // Off by HomeKit, with a vacation which ran out
        accessory.context.WaterHeater = {
          keepOff: true,
          vacationEndsAt: Date.now(),
        }
      })
      const control = running.at(-1)
      await vi.advanceTimersByTimeAsync(2 * 60 * 1000)
      vi.mocked(geApi.get).mockRejectedValue(down)

      for (const erd of new Set(Object.values(ERD_TYPES))) {
        control.onErdUpdate(normaliseErd(erd), '01')
        // The value is already gone again when it is read
        await vi.advanceTimersByTimeAsync(0)
      }
      await vi.advanceTimersByTimeAsync(10 * 60 * 1000)
    }
    vi.useRealTimers()
    await new Promise(resolve => setTimeout(resolve, 5))

    expect(unhandled).not.toHaveBeenCalled()
    if (Device === SmartHQIceMaker || Device === SmartHQWaterHeater) {
      expect(geApi.post).toHaveBeenCalled()
    }
  })
})
