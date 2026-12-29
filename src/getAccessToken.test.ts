import { Issuer } from 'openid-client'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { grant, requests, routes } = vi.hoisted(() => ({
  grant: vi.fn(async (params: Record<string, string>) => ({ access_token: 'token', ...params })),
  requests: [] as { method: string, path: string, data: URLSearchParams | undefined }[],
  routes: new Map<string, (data: URLSearchParams | undefined) => { status: number, headers?: Record<string, string>, data?: string }>(),
}))

vi.mock('openid-client', () => ({
  custom: {
    setHttpOptionsDefaults: vi.fn(),
  },
  Issuer: {
    discover: vi.fn(async () => ({
      Client: class {
        authorizationUrl() {
          return 'https://accounts.brillion.geappliances.com/oauth2/auth'
        }

        grant = grant
      },
    })),
  },
}))

vi.mock('axios-cookiejar-support', () => ({
  wrapper: (client: unknown) => client,
}))

vi.mock('axios', () => {
  const handle = async (method: string, url: string, data?: URLSearchParams) => {
    const { pathname, search } = new URL(url)
    const path = pathname + search
    requests.push({ method, path, data })
    const route = routes.get(`${method} ${path}`)
    if (!route) {
      throw new Error(`unexpected request ${method} ${path}`)
    }
    return {
      headers: {},
      ...route(data),
    }
  }
  const client = Object.assign(
    async (config: { method: string, url: string, data?: URLSearchParams }) => handle(config.method, config.url, config.data),
    {
      get: async (url: string) => handle('GET', url),
    },
  )
  return {
    default: {
      create: () => client,
    },
  }
})

// Trimmed copies of the pages accounts.brillion.geappliances.com served in
// November 2026, with tokens and signatures removed
const csrf = '<input type="hidden" name="_csrf" value="csrf-token"/>'
const logoutForm = `<form id="frmlogout" name="frmlogout" method="post"><input type="hidden" name="signature" value="sig"/>${csrf}</form>`
const optionsPage = `<html><head><title>Verify It&#39;s You - Web</title></head><body>
<form id="verifyOptionForm" name="verifyOptionForm" accept-charset="utf-8" method="post">
<input type="hidden" name="mfaType" id="mfaType" value=""/>
<p>Select from the following options:</p>
<button type="button" id="email_btn" name="email_btn" value="email" onclick="javascript:verify_email_btn_onclick()">EMAIL</button>
${csrf}</form>${logoutForm}</body></html>`
const sendPage = `<html><head><title>Verify Send TOTP - Web</title></head><body>
<form id="verifyTotp" name="verifyTotp" accept-charset="utf-8" method="POST">
<input type="hidden" id="mfaType" name="mfaType" value="email"/>
<p>Click the button below to receive a code via email.</p>
<button type="button" onclick="javascript:sendTotp()">SEND EMAIL</button>
${csrf}</form>${logoutForm}</body></html>`
const entryPage = `<html><head><title>Verify Login TOTP - Web</title></head><body>
<p>We have sent a code to your email address. Enter the code to verify your identity.</p>
<form id="verifyTotp" name="verifyTotp" accept-charset="utf-8" method="POST">
<input type="hidden" id="mfaType" name="mfaType" value="email"/>
<input type="text" id="totpCode" name="totpCode" value="" minlength="6" maxlength="6" inputmode="numeric"/>
<button type="button" onclick="javascript:verifyCode()">VERIFY</button>
${csrf}</form>
<form id="frmresend" name="frmresend" method="post"><input type="hidden" name="mfaType" value="email"/><input type="hidden" name="resendFlag" value="true"/>${csrf}</form>
${logoutForm}</body></html>`

const html = (data: string) => () => ({ status: 200, data })

function routeEmail2faAccount(validCode: string) {
  routes.clear()
  routes.set('GET /oauth2/auth', html('<form id="frmsignin"><input name="state" value="s"/></form>'))
  routes.set('POST /oauth2/g_authenticate', () => ({
    status: 302,
    headers: { location: '/account/active/security/verify/options' },
  }))
  routes.set('GET /account/active/security/verify/options', html(optionsPage))
  routes.set('POST /account/active/security/verify/sendtotp', html(sendPage))
  routes.set('POST /account/active/security/verify/sendtotp/process?emailType=MFA_VERIFICATION', html(entryPage))
  routes.set('POST /account/active/security/send/email?emailType=MFA_VERIFICATION', html(entryPage))
  routes.set('POST /account/active/security/verify/totpcode/process', data => data?.get('totpCode') === validCode
    ? {
        status: 302,
        headers: { location: 'brillion.app://oauth/redirect?code=auth-code&expires_in=600' },
      }
    : { status: 200, data: entryPage })
}

const posted = (path: string) => requests.filter(r => r.method === 'POST' && r.path === path)

describe('getAccessToken with SmartHQ email 2FA', () => {
  beforeEach(() => {
    requests.length = 0
    grant.mockClear()
    routeEmail2faAccount('123456')
  })

  it('emails a code and asks for it when no code is configured', async () => {
    const { default: getAccessToken } = await import('./getAccessToken.js')

    await expect(getAccessToken('user@example.com', 'pw')).rejects.toThrow('a verification code has been emailed to you')

    const [choice] = posted('/account/active/security/verify/sendtotp')
    expect(choice.data?.get('mfaType')).toBe('email')
    expect(choice.data?.get('_csrf')).toBe('csrf-token')
    expect(posted('/account/active/security/verify/sendtotp/process?emailType=MFA_VERIFICATION')).toHaveLength(1)
    expect(posted('/account/active/security/verify/totpcode/process')).toHaveLength(0)
  })

  it('logs in with a configured code without emailing another one', async () => {
    const { default: getAccessToken } = await import('./getAccessToken.js')

    await getAccessToken('user@example.com', 'pw', undefined, ' 123456 ')

    expect(posted('/account/active/security/verify/totpcode/process')[0].data?.get('totpCode')).toBe('123456')
    expect(posted('/account/active/security/verify/sendtotp/process?emailType=MFA_VERIFICATION')).toHaveLength(0)
    expect(grant).toHaveBeenCalledWith(expect.objectContaining({ grant_type: 'authorization_code', code: 'auth-code' }))
  })

  it('emails a fresh code when the configured one is rejected', async () => {
    const { default: getAccessToken } = await import('./getAccessToken.js')

    await expect(getAccessToken('user@example.com', 'pw', undefined, '000000')).rejects.toThrow('A new code has been emailed to you')

    expect(posted('/account/active/security/verify/totpcode/process')).toHaveLength(1)
    expect(posted('/account/active/security/send/email?emailType=MFA_VERIFICATION')[0].data?.get('resendFlag')).toBe('true')
    expect(grant).not.toHaveBeenCalled()
  })

  it('reports a method choice without email', async () => {
    routes.set('GET /account/active/security/verify/options', html(optionsPage.replace(/<button[^>]*email_btn[^>]*>EMAIL<\/button>/, '')))
    const { default: getAccessToken } = await import('./getAccessToken.js')

    await expect(getAccessToken('user@example.com', 'pw', undefined, '123456')).rejects.toThrow('email is not offered')
  })
})

describe('getAccessToken with a terms page', () => {
  // The form has neither the id nor the name the login code looks for first, so
  // the fields have to come from the page text
  const termsPage = (actionsSignature: string, links = '', formId = 'acceptTerms') => `<html><head><title>Almost Finished - Web</title></head><body>
${links}<form id="${formId}" accept-charset="utf-8" method="post" action="/oauth2/terms/accept">
<input type="hidden" name="signature" value="session-sig"/>
<input type="hidden" name="login_actions_signature" value=${actionsSignature}>
<input type="hidden" name="isDeveloper"
  value="false"/>
<input type="checkbox" name="connected_terms"/>
${csrf}</form></body></html>`

  beforeEach(() => {
    requests.length = 0
    grant.mockClear()
    routes.clear()
    routes.set('GET /oauth2/auth', html('<form id="frmsignin"><input name="state" value="s"/></form>'))
    routes.set('POST /oauth2/terms/accept', () => ({
      status: 302,
      headers: { location: 'brillion.app://oauth/redirect?code=auth-code' },
    }))
  })

  it.each([
    ['quoted', '"actions-sig"'],
    ['unquoted', 'actions-sig'],
  ])('sends every field of the form, with a value that is %s', async (_name, actionsSignature) => {
    routes.set('POST /oauth2/g_authenticate', html(termsPage(actionsSignature)))
    const { default: getAccessToken } = await import('./getAccessToken.js')

    await getAccessToken('user@example.com', 'pw')

    expect(Object.fromEntries(posted('/oauth2/terms/accept')[0].data!)).toEqual({
      signature: 'session-sig',
      login_actions_signature: 'actions-sig',
      isDeveloper: 'false',
      _csrf: 'csrf-token',
      developerTerms: 'on',
      connected_terms: 'on',
    })
    expect(grant).toHaveBeenCalledWith(expect.objectContaining({ code: 'auth-code' }))
  })

  const message = 'GE has new terms for your SmartHQ account, and the plugin accepted them for you during the login. You can read them in the SmartHQ app or on GE\'s site'
  const logIn = async (page: string) => {
    routes.set('POST /oauth2/g_authenticate', html(page))
    const { default: getAccessToken } = await import('./getAccessToken.js')
    const lines: string[] = []
    const login = getAccessToken('user@example.com', 'secret-pw', undefined, undefined, line => lines.push(line))
    return { lines, result: await login.catch((e: Error) => e) }
  }

  // The second is the id which the login looks for first
  describe.each(['acceptTerms', 'termsform'])('in the form %s', (formId) => {
    it('says that it accepted the terms', async () => {
      const { lines } = await logIn(termsPage('"actions-sig"', '', formId))

      expect(posted('/oauth2/terms/accept')).toHaveLength(1)
      expect(lines).toEqual([message])
    })

    it('says nothing when GE refused it', async () => {
      routes.set('POST /oauth2/terms/accept', () => ({ status: 403, data: 'no' }))
      const { lines, result } = await logIn(termsPage('"actions-sig"', '', formId))

      expect(result).toBeInstanceOf(Error)
      expect(lines).toEqual([])
    })

    it('says it once when GE shows a second page with terms', async () => {
      routes.set('POST /oauth2/terms/accept', () => posted('/oauth2/terms/accept').length > 1
        ? {
            status: 302,
            headers: { location: 'brillion.app://oauth/redirect?code=auth-code' },
          }
        : {
            status: 200,
            data: termsPage('"actions-sig"', '', formId),
          })

      expect((await logIn(termsPage('"actions-sig"', '', formId))).lines).toEqual([message])
    })
  })

  it('names the links to the terms which the page gives, and nothing of the account', async () => {
    const { lines } = await logIn(termsPage('"actions-sig"', `
<a href="https://www.geappliances.com/terms">Terms of Use</a>
<a href="/connected">Connected <b>Terms</b></a>
<a href="https://www.geappliances.com/terms">the terms again</a>
<a href="https://www.geappliances.com/privacy">Privacy</a>
<a href="https://www.geappliances.com/terms?user=user@example.com">Terms</a>
<a href="https://www.geappliances.com/terms#session-sig">Terms</a>
<a href="https://www.geappliances.com/terms;jsessionid=session-sig">Terms</a>
<a href="https://user:secret-pw@www.geappliances.com/terms">Terms</a>
<a href="/oauth2/terms/session-sig">Terms</a>
<a href="https://www.geappliances.com/terms/user@example.com">Terms</a>
<a href="https://www.geappliances.com/terms/user%40example.com">Terms</a>
<a href="javascript:showTerms()">Terms</a>
<a>Terms</a>`))

    expect(lines).toEqual([`${message}: https://www.geappliances.com/terms , https://accounts.brillion.geappliances.com/connected`])
  })

  it('says nothing about terms when GE asks for none', async () => {
    routes.set('POST /oauth2/g_authenticate', () => ({
      status: 302,
      headers: { location: 'brillion.app://oauth/redirect?code=auth-code' },
    }))
    const { default: getAccessToken } = await import('./getAccessToken.js')
    const onTermsAccepted = vi.fn()
    await getAccessToken('user@example.com', 'secret-pw', undefined, undefined, onTermsAccepted)

    expect(onTermsAccepted).not.toHaveBeenCalled()
  })
})

describe('getAccessToken when GE has a problem', () => {
  it('says so, to tell it from a login which is refused', async () => {
    routes.set('GET /oauth2/auth', () => ({ status: 200, data: '' }))
    routes.set('POST /oauth2/g_authenticate', () => ({ status: 503, data: '<html>Service Unavailable</html>' }))
    const { default: getAccessToken } = await import('./getAccessToken.js')

    await expect(getAccessToken('user@example.com', 'pw')).rejects.toMatchObject({
      response: { status: 503 },
    })
  })
})

describe('looking up the GE login service', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.mocked(Issuer.discover).mockClear()
  })

  it('asks nothing until there is a login', async () => {
    await import('./getAccessToken.js')

    expect(Issuer.discover).not.toHaveBeenCalled()
  })

  it('asks once for several logins', async () => {
    const { refreshAccessToken } = await import('./getAccessToken.js')

    await refreshAccessToken('saved')
    await refreshAccessToken('saved')

    expect(Issuer.discover).toHaveBeenCalledTimes(1)
  })

  it('asks again at the next login after a failure', async () => {
    vi.mocked(Issuer.discover).mockRejectedValueOnce(new Error('getaddrinfo ENOTFOUND'))
    const { refreshAccessToken } = await import('./getAccessToken.js')

    await expect(refreshAccessToken('saved')).rejects.toThrow('ENOTFOUND')
    await expect(refreshAccessToken('saved')).resolves.toMatchObject({ access_token: 'token' })
  })
})
