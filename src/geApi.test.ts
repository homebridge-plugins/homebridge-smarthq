import axios from 'axios'
import { beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('./getAccessToken.js', () => ({
  default: vi.fn(),
  refreshAccessToken: vi.fn(async () => ({ access_token: 'ge-token', refresh_token: 'refresh', expires_in: 3600 })),
}))

const sent: { url: string, authorization: unknown }[] = []

/**
 * The token of the GE account must reach GE and nobody else. The ice maker can
 * also send a notification to a service which is not from GE.
 */
describe('the token of the GE account', () => {
  beforeAll(async () => {
    vi.useFakeTimers()
    // Before the plugin is loaded, so that every connection it makes ends here
    axios.defaults.adapter = async (config) => {
      sent.push({
        url: axios.getUri(config),
        authorization: config.headers.Authorization,
      })
      return {
        data: { value: '01' },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      }
    }
    const { SmartHQPlatform } = await import('./platform.js')
    const platform: any = Object.create(SmartHQPlatform.prototype)
    platform.tokenSet = { refresh_token: 'refresh' }
    platform.saveTokenSet = async () => {}
    await platform.startRefreshTokenLogic()
  })

  it('goes to GE', async () => {
    const { deviceBase } = await import('./devices/device.js')
    const device: any = Object.create(deviceBase.prototype)
    Object.assign(device, {
      unsupportedErds: new Set(),
      accessory: {
        context: {
          device: { applianceId: 'A1' },
        },
      },
      platform: {
        getLiveErd: () => undefined,
        getLastErd: () => undefined,
      },
      debugLog: async () => {},
      warnLog: async () => {},
    })

    await device.readErd('0x1000')

    expect(sent.at(-1)).toEqual({
      url: 'https://api.brillion.geappliances.com/v1/appliance/A1/erd/0x1000',
      authorization: 'Bearer ge-token',
    })
  })

  it('does not go to the notification service', async () => {
    const { OpalDeviceBase } = await import('./devices/OpalIceMaker/OpalDeviceBase.js')
    const opal: any = Object.create(OpalDeviceBase.prototype)
    opal.hkcControllerNotificationsSecret = 'secret'

    await opal.sendHomeKitControllerNotification('descale')

    expect(sent.at(-1)).toEqual({
      url: 'https://api.controllerforhomekit.com/notify/secret/descale',
      authorization: undefined,
    })
  })
})
