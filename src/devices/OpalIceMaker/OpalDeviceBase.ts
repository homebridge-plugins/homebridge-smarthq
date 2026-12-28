import type { devicesConfig, SmartHqContext, SmartHQPlatform } from '@root'
import type { PlatformAccessory } from 'homebridge'

import axios from 'axios'

import { deviceBase } from '../device.js'

export class OpalDeviceBase extends deviceBase {
  private hkcControllerNotificationsSecret?: string
  constructor(
    readonly platform: SmartHQPlatform,
    protected accessory: PlatformAccessory<SmartHqContext>,
    readonly device: SmartHqContext['device'] & devicesConfig,
  ) {
    super(platform, accessory, device)
    this.hkcControllerNotificationsSecret = this.platform.config.options?.homekitControllerNotificationsSecret
  }

  /**
   * For a tile which shows what the monitoring found last. That is only right
   * while the ice maker can be read, so otherwise this throws No Response.
   */
  protected async whileReadable<T>(erd: string, shown: () => T): Promise<T> {
    await this.readErdOrFail(erd)
    return shown()
  }

  async sendHomeKitControllerNotification(hkcNotificationPath: string): Promise<void> {
    if (this.hkcControllerNotificationsSecret) {
      try {
        await axios.get(`https://api.controllerforhomekit.com/notify/${this.hkcControllerNotificationsSecret}/${hkcNotificationPath}`)
      } catch (err) {
        const typedErr = err as { message: string }
        this.platform.debugLog(typedErr.message)
      }
    }
  }
}
