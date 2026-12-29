import type { Service } from 'homebridge'

import { ERD_TYPES } from '../settings.js'
import { isLaundryRunningState } from './laundryNames.js'

/** The tiles of a washer, a dryer or a combined washer and dryer. */
export interface LaundryTiles {
  /** Only when the user turned it on */
  runningSwitch?: Service
  valve: Service
  doorLock: Service
  door: Service
  cycle: Service
}

interface LaundryReader {
  Characteristic: any
  read: (erd: string) => Promise<string | undefined>
  /** Whether the cycle tile also needs a cycle, as the combined machines do not all report one */
  cycleNeedsCode: boolean
}

/**
 * Show in HomeKit at once what the machine pushed, so that an automation such as
 * "tell me when the dryer stops" runs. The values are worked out as in the read
 * handlers of the tiles.
 */
export class LaundryLiveUpdates {
  private lastPush = 0
  private lastCyclePush = 0

  constructor(private readonly tiles: LaundryTiles, private readonly reader: LaundryReader) {}

  async show(erd: string, value: string): Promise<void> {
    const { ContactSensorState, LockCurrentState, LockTargetState } = this.reader.Characteristic
    switch (erd) {
      case ERD_TYPES.LAUNDRY_DOOR_LOCK: {
        const locked = Number.parseInt(value) === 1
        this.tiles.doorLock.updateCharacteristic(LockTargetState, locked
          ? LockTargetState.SECURED
          : LockTargetState.UNSECURED)
        this.tiles.doorLock.updateCharacteristic(LockCurrentState, locked
          ? LockCurrentState.SECURED
          : LockCurrentState.UNSECURED)
        break
      }
      case ERD_TYPES.LAUNDRY_DOOR:
        this.tiles.door.updateCharacteristic(ContactSensorState, Number.parseInt(value, 16) === 0
          ? ContactSensorState.CONTACT_NOT_DETECTED
          : ContactSensorState.CONTACT_DETECTED)
        break
      case ERD_TYPES.LAUNDRY_MACHINE_STATE:
      case ERD_TYPES.LAUNDRY_TIME_REMAINING:
      case ERD_TYPES.LAUNDRY_CYCLE:
        await this.showCycle(erd)
        break
    }
  }

  private async showCycle(erd: string): Promise<void> {
    const { Active, InUse, MotionDetected, On, RemainingDuration } = this.reader.Characteristic
    const { cycle, runningSwitch, valve } = this.tiles
    // A read can take longer than the next push, and must not bring the old state back
    const push = ++this.lastPush
    const isNewest = () => push === this.lastPush
    // Counted apart, as a push of the time left does not update the cycle tile
    const cyclePush = erd === ERD_TYPES.LAUNDRY_TIME_REMAINING
      ? undefined
      : ++this.lastCyclePush

    const running = isLaundryRunningState(await this.reader.read(ERD_TYPES.LAUNDRY_MACHINE_STATE))
    if (isNewest()) {
      runningSwitch?.updateCharacteristic(On, running)
      valve.updateCharacteristic(Active, running
        ? Active.ACTIVE
        : Active.INACTIVE)
      valve.updateCharacteristic(InUse, running
        ? InUse.IN_USE
        : InUse.NOT_IN_USE)
    }

    if (cyclePush !== undefined) {
      const hasCycle = running && (!this.reader.cycleNeedsCode || this.isCycle(await this.reader.read(ERD_TYPES.LAUNDRY_CYCLE)))
      if (cyclePush === this.lastCyclePush) {
        cycle.updateCharacteristic(MotionDetected, hasCycle)
      }
    }

    // Already in seconds, see the read handler
    const seconds = running
      ? Number.parseInt(await this.reader.read(ERD_TYPES.LAUNDRY_TIME_REMAINING) ?? '', 16)
      : 0
    if (isNewest()) {
      valve.updateCharacteristic(RemainingDuration, Math.min(seconds || 0, 86400))
    }
  }

  private isCycle(code: string | undefined): boolean {
    return !!code && code !== '00'
  }
}
