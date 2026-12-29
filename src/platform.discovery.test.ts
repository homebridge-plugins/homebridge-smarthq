import type { API, Logging, PlatformConfig } from 'homebridge'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { geApi } from './geApi.js'
import getAccessToken, { refreshAccessToken } from './getAccessToken.js'
import { SmartHQPlatform } from './platform.js'

vi.mock('./getAccessToken.js', () => ({
  default: vi.fn(),
  refreshAccessToken: vi.fn(async () => ({ access_token: 'token', refresh_token: 'refresh', expires_in: 86400 })),
}))

vi.mock('./geApi.js', () => ({
  geApi: {
    get: vi.fn(),
  },
  setGeToken: vi.fn(),
}))

const unreachable = () => Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' })
function answer(status: number) {
  return Object.assign(new Error(`status ${status}`), {
    response: { status },
  })
}

/**
 * The search for appliances ran once, at the start. After a power cut, when the
 * internet comes back later than Homebridge, no appliance worked until somebody
 * restarted Homebridge.
 */
describe('looking for the appliances', () => {
  let events: Map<string, () => Promise<void>>
  let log: Logging
  /** The answer to each request: a value, or an error to throw */
  let answers: Map<string, unknown>
  let created: string[]
  let platform: any

  beforeEach(() => {
    vi.useFakeTimers()
    events = new Map()
    log = {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    } as unknown as Logging
    answers = new Map<string, unknown>([
      [
        '/appliance',
        {
          userId: 'user-1',
          items: [
            { applianceId: 'oven', type: 'Oven' },
            { applianceId: 'fridge', type: 'Refrigerator' },
            { applianceId: 'washer', type: 'Clothes Washer' },
          ],
        },
      ],
      [
        '/appliance/fridge/erd/0x1010',
        { value: 'FF0000BEFFFFFF' },
      ],
    ])
    vi.mocked(geApi.get).mockReset().mockImplementation(async (url: string) => {
      const data = answers.get(url) ?? {}
      if (data instanceof Error) {
        throw data
      }
      return { data }
    })
    vi.mocked(getAccessToken).mockReset().mockResolvedValue({ access_token: 'token', refresh_token: 'refresh', expires_in: 86400 } as any)

    platform = new SmartHQPlatform(log, {
      platform: 'SmartHQ',
      name: 'SmartHQ',
      credentials: { username: 'u', password: 'p' },
    } as PlatformConfig, {
      hap: {
        Service: {},
        Characteristic: {},
        uuid: {
          generate: (id: string) => id,
        },
      },
      on: (event: string, handler: () => Promise<void>) => events.set(event, handler),
    } as unknown as API)
    platform.connectWebSocket = vi.fn(async () => {})
    created = []
    for (const [method, name] of [
      ['createSmartHQOven', 'oven'],
      ['createSmartHQRefrigerator', 'fridge'],
      ['createSmartHQClothesWasher', 'washer'],
    ]) {
      platform[method] = async () => {
        created.push(name)
      }
    }
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  const start = () => events.get('didFinishLaunching')!()
  const requests = (url: string) => vi.mocked(geApi.get).mock.calls.filter(([asked]) => asked === url).length

  it('looks once when all goes well', async () => {
    await start()
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000)

    expect(created).toEqual(['oven', 'fridge', 'washer'])
    expect(requests('/appliance')).toBe(1)
  })

  it.each(['standard', 'none'])('warns when the login accepted new terms of GE, with the logging on %s', async (logging) => {
    platform.platformLogging = logging
    vi.mocked(getAccessToken).mockImplementation(async (_username, _password, _region, _mfaCode, onTermsAccepted) => {
      onTermsAccepted?.('GE has new terms')
      return { access_token: 'token', refresh_token: 'refresh', expires_in: 86400 } as any
    })
    await platform.logIn('u', 'p')

    expect(vi.mocked(log.warn).mock.calls).toEqual([
      ['GE has new terms'],
    ])
  })

  it('looks again after GE could not be reached for the login', async () => {
    vi.mocked(getAccessToken).mockRejectedValueOnce(unreachable())

    await start()
    expect(created).toEqual([])

    await vi.advanceTimersByTimeAsync(30 * 1000)
    expect(created).toEqual(['oven', 'fridge', 'washer'])
  })

  it('waits longer each time, up to five minutes, and opens one websocket', async () => {
    answers.set('/appliance', answer(503))

    await start()
    const waits: number[] = []
    for (let tries = 1; tries <= 6; tries++) {
      let waited = 0
      while (requests('/appliance') === tries) {
        await vi.advanceTimersByTimeAsync(10 * 1000)
        waited += 10
      }
      waits.push(waited)
    }

    expect(waits).toEqual([30, 60, 120, 240, 300, 300])
    expect(getAccessToken).toHaveBeenCalledTimes(1)
    expect(platform.connectWebSocket).toHaveBeenCalledTimes(1)
  })

  /** Each login can send another verification code by email, or lock the account */
  it('does not log in again by itself after GE refused the login', async () => {
    vi.mocked(getAccessToken).mockRejectedValue(new Error('Authentication failed: No authorization code received'))

    await start()
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000)

    expect(getAccessToken).toHaveBeenCalledTimes(1)
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('SmartHQ did not accept the login'))
  })

  describe('with a token saved by an earlier login', () => {
    beforeEach(() => {
      platform.loadCachedRefreshToken = () => 'saved'
    })

    /** A login can send a verification code by email, also when the token is still good */
    it.each([
      [
        'GE could not be reached',
        unreachable(),
      ],
      [
        'GE had a problem',
        answer(503),
      ],
    ])('uses it again later, without a new login, when %s', async (_name, problem) => {
      vi.mocked(refreshAccessToken).mockRejectedValueOnce(problem)

      await start()
      expect(created).toEqual([])

      await vi.advanceTimersByTimeAsync(30 * 1000)
      expect(created).toEqual(['oven', 'fridge', 'washer'])
      expect(getAccessToken).not.toHaveBeenCalled()
    })

    it('logs in when GE says the token is no longer valid', async () => {
      vi.mocked(refreshAccessToken).mockRejectedValueOnce(Object.assign(new Error('invalid_grant'), {
        error: 'invalid_grant',
        name: 'OPError',
        response: { statusCode: 400 },
      }))

      await start()
      expect(getAccessToken).toHaveBeenCalledTimes(1)
      expect(created).toEqual(['oven', 'fridge', 'washer'])
    })
  })

  describe('when the saved token ends later on', () => {
    const HOUR = 60 * 60 * 1000
    const told = (text: string) => vi.mocked(log.error).mock.calls.filter(([line]) => String(line).includes(text)).length

    beforeEach(async () => {
      await start()
      vi.mocked(getAccessToken).mockClear()
      vi.mocked(refreshAccessToken).mockRejectedValue(new Error('invalid_grant (Invalid refresh token)'))
    })

    afterEach(() => {
      vi.mocked(refreshAccessToken).mockReset().mockResolvedValue({ access_token: 'token', refresh_token: 'refresh', expires_in: 86400 } as any)
    })

    it('logs in once when GE refuses that, and says once what to do', async () => {
      vi.mocked(getAccessToken).mockRejectedValue(new Error('Authentication failed: No authorization code received'))

      await vi.advanceTimersByTimeAsync(48 * HOUR)

      expect(getAccessToken).toHaveBeenCalledTimes(1)
      expect(told('SmartHQ did not accept the login')).toBe(1)
      expect(told('No authorization code received')).toBe(1)
    })

    it('does not log in again when the search for the appliances was refused before', async () => {
      vi.mocked(getAccessToken).mockRejectedValue(new Error('Authentication failed: No authorization code received'))
      answers.set('/appliance', answer(401))
      platform.loadCachedRefreshToken = () => undefined
      await platform.findDevices()

      await vi.advanceTimersByTimeAsync(48 * HOUR)

      expect(getAccessToken).toHaveBeenCalledTimes(1)
      expect(told('SmartHQ did not accept the login')).toBe(1)
    })

    it('keeps trying while GE cannot be reached', async () => {
      vi.mocked(getAccessToken).mockRejectedValueOnce(unreachable()).mockRejectedValueOnce(unreachable())

      await vi.advanceTimersByTimeAsync(24 * HOUR)

      expect(getAccessToken).toHaveBeenCalledTimes(3)
      expect(told('SmartHQ did not accept the login')).toBe(0)
    })
  })

  it('sets up the other appliances when one fails, and looks again for only that one', async () => {
    answers.set('/appliance/oven', answer(500))

    await start()
    expect(created).toEqual(['fridge', 'washer'])

    answers.delete('/appliance/oven')
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000)
    expect(created).toEqual(['fridge', 'washer', 'oven'])
    expect(requests('/appliance')).toBe(2)
    expect(requests('/appliance/washer')).toBe(1)
  })

  it('checks a fridge for a Keurig again when the check was not answered', async () => {
    answers.set('/appliance/fridge/erd/0x1010', answer(503))

    await start()
    await vi.advanceTimersByTimeAsync(30 * 1000)

    expect(requests('/appliance/fridge/erd/0x1010')).toBe(2)
    expect(created).toEqual(['oven', 'fridge', 'washer'])
  })

  it('does not check again when the fridge answered that it has no Keurig', async () => {
    answers.set('/appliance/fridge/erd/0x1010', answer(400))

    await start()
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000)

    expect(requests('/appliance/fridge/erd/0x1010')).toBe(1)
  })

  it('stops looking when Homebridge shuts down', async () => {
    answers.set('/appliance', answer(503))

    await start()
    events.get('shutdown')!()
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000)

    expect(requests('/appliance')).toBe(1)
  })
})
