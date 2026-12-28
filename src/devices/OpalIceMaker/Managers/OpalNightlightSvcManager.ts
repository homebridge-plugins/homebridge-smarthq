import type { devicesConfig, SmartHqContext, SmartHQPlatform } from '@root'
import type { PlatformAccessory, Service } from 'homebridge'

import { OpalDeviceBase } from '@opal/OpalDeviceBase.js'
import { ERD_TYPES } from '@root'

export class OpalNightlightSvcManager extends OpalDeviceBase {
  private service: Service
  private serviceName = 'Opal Nightlight'
  private configuredName = 'Nightlight'

  constructor(
    platform: SmartHQPlatform,
    accessory: PlatformAccessory<SmartHqContext>,
    device: SmartHqContext['device'] & devicesConfig,
  ) {
    super(platform, accessory, device)

    this.service = this.createService()
  }

  private createService(): Service {
    // Check if service already exists
    const existingService = this.accessory.getService(this.serviceName)

    // Remove existing service if it exists
    if (existingService) {
      this.accessory.removeService(existingService)
    }

    const service = this.accessory.addService(this.platform.Service.Lightbulb, this.serviceName)

    service
      .getCharacteristic(this.platform.Characteristic.ConfiguredName)
      .onGet(() => this.configuredName)
      .setValue(this.configuredName)

    service
      .getCharacteristic(this.platform.Characteristic.On)
      .onGet(async () => {
        const currentLevel = await this.readErdOrFail(ERD_TYPES.OIM_LIGHT_LEVEL)
        return currentLevel !== '00' // If the level is not OFF (00), return true (ON)
      })
      .onSet(async (value) => {
        let newState: any
        const currentLevel = await this.readErd(ERD_TYPES.OIM_LIGHT_LEVEL)

        if (value) {
          // If turning the light ON, cycle through states
          if (currentLevel === '01') {
            return // Already at its highest
          }
          newState = currentLevel === '02'
            ? '01' // HIGH
            : '02' // LOW
        } else {
          newState = '00' // OFF
        }

        await this.writeErd(ERD_TYPES.OIM_LIGHT_LEVEL, newState)
      })

    service.getCharacteristic(this.platform.Characteristic.Brightness)
      .setProps({
        minValue: 0, // Minimum value for brightness (OFF)
        maxValue: 100, // Maximum value for brightness (HIGH)
        minStep: 50, // Step value (only allow OFF, LOW, and HIGH)
      })
      .onGet(async () => {
        const currentLevel = await this.readErdOrFail(ERD_TYPES.OIM_LIGHT_LEVEL)

        // Map the light level to brightness values
        if (currentLevel === '02') { // HIGH
          return 50 // Dim Brightness
        } else if (currentLevel === '01') { // LOW
          return 100 // Full Brightness
        } else {
          return 0 // OFF
        }
      })
      .onSet(async (value) => {
        let newState
        if (value === 50) {
          newState = '02' // LOW (for dim brightness)
        } else if (value === 100) {
          newState = '01' // HIGH (for full brightness)
        } else {
          newState = '00' // OFF
        }

        await this.writeErd(ERD_TYPES.OIM_LIGHT_LEVEL, newState)
      })

    return service
  }

  getService(): Service {
    return this.service
  }
}
