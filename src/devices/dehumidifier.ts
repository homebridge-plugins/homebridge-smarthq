/* Copyright(C) 2021-2026, donavanbecker (https://github.com/donavanbecker). All rights reserved.
 *
 * dehumidifier.ts: @homebridge-plugins/homebridge-smarthq.
 *
 * GE dehumidifiers (e.g. AWHL50LD, ADSE50WWT, #124). SmartHQ reports them
 * with the type "Dehumidifier". They share the air conditioner's power and
 * fan ERDs; the humidity ERDs are the ones simbaja/gehome names for its
 * dehumidifier. Checked against two real logs (#124):
 * - 0x7A0F power went 01 when turned on and 00 when turned off
 * - 0x7B02 target humidity stepped 23, 28 ... 50 as the app went 35% ... 80%
 * - 0x7A00 fan went 08, 04, 02 for High, Medium, Low
 * - 0x7B01 current humidity read 013C, the low byte being 60 %
 * - 0x7A00 went 10 when the app chose Smart Dry, on both an AWHL50LD and an
 *   ADSE50WWT (gehome writes 00 for it, which no unit has been seen to report)
 *
 * Smart Dry has no place in HomeKit's dehumidifier, so it gets its own switch,
 * off by default (`showSmartDrySwitch`), like the oven's mode switches. A Smart
 * Dry reading leaves the fan speed tile where it was.
 */
import type { CharacteristicValue, PlatformAccessory, Service } from 'homebridge'

import type { SmartHQPlatform } from '../platform.js'
import type { devicesConfig, SmartHqContext } from '../settings.js'

import { ERD_TYPES, normaliseErd } from '../settings.js'
import { deviceBase } from './device.js'

/** The humidity range the GE app offers, in its 5 % steps. */
export const MIN_HUMIDITY = 35
export const MAX_HUMIDITY = 80
const HUMIDITY_STEP = 5

/** Fan bytes read off real units (#124). */
export const FAN_LOW = '02'
export const FAN_MEDIUM = '04'
export const FAN_HIGH = '08'
/** Smart Dry, as both logged units reported it (#124). */
export const FAN_SMART_DRY = '10'

/** Whether a fan byte is Smart Dry. */
export function isSmartDry(value: string | undefined): boolean {
  return value?.toUpperCase() === FAN_SMART_DRY
}

/** The current humidity (0x7B01): gehome keeps only the low byte. */
export function currentHumidity(value: string | undefined): number | undefined {
  if (!value || !/^[0-9a-f]+$/i.test(value)) {
    return undefined
  }
  const percent = Number.parseInt(value, 16) & 0xFF
  return percent <= 100
    ? percent
    : undefined
}

/** The target humidity (0x7B02), one byte, as a percentage. */
export function targetHumidity(value: string | undefined): number | undefined {
  if (!value || !/^[0-9a-f]{2}$/i.test(value)) {
    return undefined
  }
  const percent = Number.parseInt(value, 16)
  return percent <= 100
    ? percent
    : undefined
}

/** A HomeKit threshold as the byte to write: snapped to 5 % and kept in range. */
export function targetHumidityValue(percent: number): string {
  const snapped = Math.round(percent / HUMIDITY_STEP) * HUMIDITY_STEP
  const clamped = Math.min(MAX_HUMIDITY, Math.max(MIN_HUMIDITY, snapped))
  return clamped.toString(16).toUpperCase().padStart(2, '0')
}

/**
 * Whether the unit offers a medium fan speed, from 0x7B0B (gehome's bit
 * layout: auto 1, high 2, medium 4, low 8, smart dry 16). When the ERD
 * cannot be read, medium is offered, as the AWHL50LD has it.
 */
export function hasMediumFan(available: string | undefined): boolean {
  if (!available || !/^[0-9a-f]+$/i.test(available)) {
    return true
  }
  return (Number.parseInt(available, 16) & 4) === 4
}

/**
 * Whether the unit offers Smart Dry, from 0x7B0B (bit 16 in gehome's layout).
 * When the ERD cannot be read, it is offered, as both logged units have it.
 */
export function hasSmartDry(available: string | undefined): boolean {
  if (!available || !/^[0-9a-f]+$/i.test(available)) {
    return true
  }
  return (Number.parseInt(available, 16) & 16) === 16
}

/** A fan byte as a HomeKit speed, or undefined for Smart Dry and anything unknown. */
export function fanToSpeed(value: string | undefined, medium: boolean): number | undefined {
  switch (value?.toUpperCase()) {
    case FAN_LOW:
      return medium ? 33 : 50
    case FAN_MEDIUM:
      return medium ? 66 : undefined
    case FAN_HIGH:
      return 100
    default:
      return undefined
  }
}

/** A HomeKit speed as the fan byte to write, or undefined for 0 (power is the Active switch). */
export function speedToFan(speed: number, medium: boolean): string | undefined {
  if (speed <= 0) {
    return undefined
  }
  if (medium) {
    return speed <= 33
      ? FAN_LOW
      : speed <= 66
        ? FAN_MEDIUM
        : FAN_HIGH
  }
  return speed <= 50
    ? FAN_LOW
    : FAN_HIGH
}

/** The bucket full flag, bit 0 of 0x7832 (gehome; not yet seen in a log). */
export function bucketFull(value: string | undefined): boolean | undefined {
  if (!value || !/^[0-9a-f]{2}/i.test(value)) {
    return undefined
  }
  return (Number.parseInt(value.slice(0, 2), 16) & 1) === 1
}

export class SmartHQDehumidifier extends deviceBase {
  private dehumidifier: Service
  private bucketSensor: Service
  private smartDrySwitch?: Service
  private mediumFan = true
  /** The last manual fan byte, so turning Smart Dry off goes back to it */
  private manualFan?: string

  constructor(
    readonly platform: SmartHQPlatform,
    accessory: PlatformAccessory<SmartHqContext>,
    readonly device: SmartHqContext['device'] & devicesConfig,
  ) {
    super(platform, accessory, device)
    const { Characteristic, Service } = this.platform

    this.dehumidifier = this.accessory!.getService('Dehumidifier')
      ?? this.accessory!.addService(Service.HumidifierDehumidifier, 'Dehumidifier', 'Dehumidifier')
    this.setServiceName(this.dehumidifier, 'Dehumidifier')
    this.dehumidifier.setPrimaryService(true)

    this.dehumidifier
      .getCharacteristic(Characteristic.Active)
      .onGet(async () => this.isOn(await this.readErdOrFail(ERD_TYPES.AIR_CONDITIONER_POWER_STATUS)))
      .onSet(async value => this.writeErd(ERD_TYPES.AIR_CONDITIONER_POWER_STATUS, value === Characteristic.Active.ACTIVE))

    this.dehumidifier
      .getCharacteristic(Characteristic.CurrentHumidifierDehumidifierState)
      .onGet(async () => this.currentState(await this.readErdOrFail(ERD_TYPES.AIR_CONDITIONER_POWER_STATUS)))

    // A dehumidifier can only dehumidify
    this.dehumidifier
      .getCharacteristic(Characteristic.TargetHumidifierDehumidifierState)
      .setProps({
        validValues: [Characteristic.TargetHumidifierDehumidifierState.DEHUMIDIFIER],
      })
      .onGet(() => Characteristic.TargetHumidifierDehumidifierState.DEHUMIDIFIER)
      .onSet(() => undefined)

    this.dehumidifier
      .getCharacteristic(Characteristic.CurrentRelativeHumidity)
      .onGet(async () => currentHumidity(await this.readErdOrFail(ERD_TYPES.DHUM_CURRENT_HUMIDITY))
        ?? this.dehumidifier.getCharacteristic(Characteristic.CurrentRelativeHumidity).value
        ?? 0)

    this.dehumidifier
      .getCharacteristic(Characteristic.RelativeHumidityDehumidifierThreshold)
      .setProps({ minValue: MIN_HUMIDITY, maxValue: MAX_HUMIDITY, minStep: HUMIDITY_STEP })
      .onGet(async () => targetHumidity(await this.readErdOrFail(ERD_TYPES.DHUM_TARGET_HUMIDITY))
        ?? this.dehumidifier.getCharacteristic(Characteristic.RelativeHumidityDehumidifierThreshold).value
        ?? MIN_HUMIDITY)
      .onSet(async value => this.writeErd(ERD_TYPES.DHUM_TARGET_HUMIDITY, targetHumidityValue(Number(value))))

    this.dehumidifier
      .getCharacteristic(Characteristic.RotationSpeed)
      .onGet(async () => fanToSpeed(await this.readErdOrFail(ERD_TYPES.AIR_CONDITIONER_FAN_SETTING), this.mediumFan)
        ?? this.dehumidifier.getCharacteristic(Characteristic.RotationSpeed).value
        ?? 0)
      .onSet(async value => this.setFanSpeed(value))

    // Bucket Full: detected when the water bucket needs emptying
    this.bucketSensor = this.accessory!.getService('Bucket Full')
      ?? this.accessory!.addService(Service.OccupancySensor, 'Bucket Full', 'DehumidifierBucketFull')
    this.setServiceName(this.bucketSensor, 'Bucket Full')
    this.bucketSensor
      .getCharacteristic(Characteristic.OccupancyDetected)
      .onGet(async () => this.occupancy(bucketFull(await this.readErdOrFail(ERD_TYPES.DHUM_MAINTENANCE)) ?? false))

    // Smart Dry: an opt-in switch, as HomeKit's dehumidifier has no place for it
    const smartDry = this.accessory!.getService('Smart Dry')
    if (this.device.showSmartDrySwitch) {
      this.smartDrySwitch = smartDry
        ?? this.accessory!.addService(Service.Switch, 'Smart Dry', 'DehumidifierSmartDry')
      this.setServiceName(this.smartDrySwitch, 'Smart Dry')
      this.smartDrySwitch
        .getCharacteristic(Characteristic.On)
        .onGet(async () => isSmartDry(await this.readErdOrFail(ERD_TYPES.AIR_CONDITIONER_FAN_SETTING)))
        .onSet(async value => this.setSmartDry(value === true))
    } else if (smartDry) {
      this.accessory!.removeService(smartDry)
    }

    void this.readFanSpeeds()
  }

  /** Learn whether the unit has a medium fan, so a speed never asks for one it lacks. */
  async readFanSpeeds(): Promise<void> {
    const available = await this.try_get_erd_value(ERD_TYPES.AC_AVAILABLE_FAN_SPEEDS)
    this.mediumFan = hasMediumFan(available)
    // A unit that says it has no Smart Dry gets no switch for it
    if (this.smartDrySwitch && !hasSmartDry(available)) {
      this.accessory!.removeService(this.smartDrySwitch)
      this.smartDrySwitch = undefined
    }
  }

  /** Smart Dry on, or off back to the last manual speed (low when none is known). */
  async setSmartDry(on: boolean): Promise<void> {
    if (on) {
      await this.writeErd(ERD_TYPES.AIR_CONDITIONER_FAN_SETTING, FAN_SMART_DRY)
      return
    }
    const { Characteristic } = this.platform
    const speed = Number(this.dehumidifier.getCharacteristic(Characteristic.RotationSpeed).value ?? 0)
    const fan = this.manualFan ?? speedToFan(speed, this.mediumFan) ?? FAN_LOW
    await this.writeErd(ERD_TYPES.AIR_CONDITIONER_FAN_SETTING, fan)
  }

  private isOn(value: string | undefined) {
    const { Active } = this.platform.Characteristic
    return value && /^[0-9a-f]+$/i.test(value) && Number.parseInt(value, 16) !== 0
      ? Active.ACTIVE
      : Active.INACTIVE
  }

  private currentState(value: string | undefined) {
    const { Active, CurrentHumidifierDehumidifierState } = this.platform.Characteristic
    return this.isOn(value) === Active.ACTIVE
      ? CurrentHumidifierDehumidifierState.DEHUMIDIFYING
      : CurrentHumidifierDehumidifierState.INACTIVE
  }

  private occupancy(detected: boolean) {
    const { OccupancyDetected } = this.platform.Characteristic
    return detected
      ? OccupancyDetected.OCCUPANCY_DETECTED
      : OccupancyDetected.OCCUPANCY_NOT_DETECTED
  }

  async setFanSpeed(value: CharacteristicValue): Promise<void> {
    const fan = speedToFan(Number(value), this.mediumFan)
    if (fan) {
      await this.writeErd(ERD_TYPES.AIR_CONDITIONER_FAN_SETTING, fan)
      // A manual speed ends Smart Dry
      this.manualFan = fan
      this.smartDrySwitch?.updateCharacteristic(this.platform.Characteristic.On, false)
    }
  }

  /** Reflect pushed ERDs in HomeKit straight away, so automations can use them. */
  onErdUpdate(erd: string, value: string): void {
    const { Characteristic } = this.platform
    switch (erd) {
      case normaliseErd(ERD_TYPES.AIR_CONDITIONER_POWER_STATUS):
        this.dehumidifier.updateCharacteristic(Characteristic.Active, this.isOn(value))
        this.dehumidifier.updateCharacteristic(Characteristic.CurrentHumidifierDehumidifierState, this.currentState(value))
        break
      case normaliseErd(ERD_TYPES.DHUM_CURRENT_HUMIDITY): {
        const percent = currentHumidity(value)
        if (percent !== undefined) {
          this.dehumidifier.updateCharacteristic(Characteristic.CurrentRelativeHumidity, percent)
        }
        break
      }
      case normaliseErd(ERD_TYPES.DHUM_TARGET_HUMIDITY): {
        const percent = targetHumidity(value)
        if (percent !== undefined) {
          this.dehumidifier.updateCharacteristic(Characteristic.RelativeHumidityDehumidifierThreshold, percent)
        }
        break
      }
      case normaliseErd(ERD_TYPES.AIR_CONDITIONER_FAN_SETTING): {
        if (isSmartDry(value)) {
          this.smartDrySwitch?.updateCharacteristic(Characteristic.On, true)
          break
        }
        const speed = fanToSpeed(value, this.mediumFan)
        if (speed !== undefined) {
          this.manualFan = value.toUpperCase()
          this.dehumidifier.updateCharacteristic(Characteristic.RotationSpeed, speed)
          this.smartDrySwitch?.updateCharacteristic(Characteristic.On, false)
        }
        break
      }
      case normaliseErd(ERD_TYPES.DHUM_MAINTENANCE): {
        const full = bucketFull(value)
        if (full !== undefined) {
          this.bucketSensor.updateCharacteristic(Characteristic.OccupancyDetected, this.occupancy(full))
        }
        break
      }
    }
  }
}
