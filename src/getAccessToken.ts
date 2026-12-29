import type { HtmlElement } from './htmlPage.js'

import axios from 'axios'
import { wrapper } from 'axios-cookiejar-support'
import { custom, Issuer } from 'openid-client'
import { CookieJar } from 'tough-cookie'

import { parseHtml } from './htmlPage.js'
import { LOGIN_URL, OAUTH2_CLIENT_ID, OAUTH2_CLIENT_SECRET, OAUTH2_REDIRECT_URI } from './settings.js'

// The openid-client default timeout of 3500ms is too tight for slower networks
// and DNS setups, causing 'outgoing request timed out after 3500ms' login
// failures (#7, #73)
custom.setHttpOptionsDefaults({ timeout: 15000 })

async function discoverClient() {
  const geData = await Issuer.discover('https://accounts.brillion.geappliances.com/')
  return new geData.Client({
    client_id: OAUTH2_CLIENT_ID,
    client_secret: OAUTH2_CLIENT_SECRET,
    response_types: ['code'],
  })
}

let oidcClient: ReturnType<typeof discoverClient> | undefined

/**
 * Looked up at the first login, not when this file is loaded: that asked GE even
 * without a login in the config, and a failure there could end the process. A
 * lookup which failed is not kept, so the next login asks again.
 */
function getClient() {
  oidcClient ??= discoverClient().catch((e) => {
    oidcClient = undefined
    throw e
  })
  return oidcClient
}

export async function refreshAccessToken(refresh_token: string) {
  const client = await getClient()
  return client.grant({ refresh_token, grant_type: 'refresh_token' })
}

function isTermsPage(html: unknown): html is string {
  return typeof html === 'string' && html.includes('Almost Finished') && html.includes('/oauth2/terms/accept')
}

/**
 * The links to the terms which the page of GE gives, if any.
 *
 * ⚠️ They go in the log, so a link with more than a plain address is left out: it
 * can hold something of the account or of the login.
 */
function termsLinks(html: string): string[] {
  const page = parseHtml(html)
  // A short value, such as "on" or "false", says nothing and can be in any address
  const formValues = page.all('input').map(input => input.value()).filter(value => value.length > 5)
  const links = page.all('a').flatMap((link) => {
    const href = link.attr('href')
    if (!href || !/terms/i.test(`${href} ${link.text()}`) || !URL.canParse(href, LOGIN_URL)) {
      return []
    }
    const { hash, origin, password, pathname, protocol, search, username } = new URL(href, LOGIN_URL)
    const isPlain = protocol === 'https:' && !search && !hash && !username && !password && /^[\w./-]+$/.test(pathname) && !formValues.some(value => pathname.includes(value))
    return isPlain
      ? [origin + pathname]
      : []
  })
  return [
    ...new Set(links),
  ]
}

/**
 * @param username - of the SmartHQ account
 * @param password - of the SmartHQ account
 * @param region - of the account, when GE would guess the wrong one
 * @param mfaCode - the code which GE sent by email
 * @param onTermsAccepted - gets the line to log when new terms of GE were accepted for the user
 */
export default async function getAccessToken(username: string, password: string, region?: string, mfaCode?: string, onTermsAccepted?: (message: string) => void) {
  const client = await getClient()

  // Guards the 2FA challenge handler below: a code is submitted at most once
  // per login attempt, so a wrong/expired code cannot loop forever
  let mfaAttempted = false

  // Once per login, also when GE shows its terms more than once
  let termsReported = false
  const reportTerms = (termsHtml: string, answer: { status: number, data?: unknown }) => {
    // GE refused it, or asks for it again
    if (termsReported || answer.status >= 400 || isTermsPage(answer.data)) {
      return
    }
    termsReported = true
    const links = termsLinks(termsHtml)
    onTermsAccepted?.(`GE has new terms for your SmartHQ account, and the plugin accepted them for you during the login. You can read them in the SmartHQ app or on GE's site${links.length > 0
      ? `: ${links.join(' , ')}`
      : ''}`)
  }

  const oauthUrl = client.authorizationUrl()

  const jar = new CookieJar()
  const aclient = wrapper(axios.create({ jar }))

  // The accounts site guesses the account region from the request origin,
  // which mismatches when for example a US user routes DNS through Europe.
  // Visiting the site with an explicit region first stores the choice in a
  // cookie which the login flow then honours (#30)
  if (region) {
    await aclient.get(new URL(`/?region=${region}`, LOGIN_URL).toString()).catch(() => {})
  }

  const htmlPageResponse = await aclient.get(oauthUrl)

  const carryInputs = parseHtml(htmlPageResponse.data).byId('frmsignin')?.submittedValues() ?? {}

  const body = new URLSearchParams({ ...carryInputs, username, password })

  const res = await aclient({
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'origin': 'https://accounts.brillion.geappliances.com',
    },
    url: 'https://accounts.brillion.geappliances.com/oauth2/g_authenticate',
    data: body,
    maxRedirects: 0,
    validateStatus: () => true,
  })

  // If the initial POST did not return a redirect with the code, the login
  // flow may have hit an intermediate page (MFA enrollment or Terms acceptance).
  // Attempt to handle those pages automatically; fall back to an error with
  // guidance if not possible.
  const tryExtractCodeFromLocation = (location?: string | null) => {
    if (!location) {
      return null
    }
    try {
      return new URL(location).searchParams.get('code')
    } catch (e) {
      // Handle relative URLs
      try {
        const full = new URL(location, LOGIN_URL).toString()
        return new URL(full).searchParams.get('code')
      } catch (e) {
        return null
      }
    }
  }

  const followRedirectsForCode = async (initialLocation: string, maxHops = 10) => {
    let location: string | undefined | null = initialLocation

    for (let hop = 0; hop < maxHops && location; hop++) {
      const codeFromLocation = tryExtractCodeFromLocation(location)
      if (codeFromLocation) {
        return { code: codeFromLocation, response: null }
      }

      const resolved = new URL(location, LOGIN_URL).toString()
      const redirectResponse = await aclient.get(resolved, {
        maxRedirects: 0,
        validateStatus: () => true,
      })

      location = redirectResponse.headers.location
      if (!location) {
        return { code: null, response: redirectResponse }
      }
    }

    return { code: null, response: null }
  }

  let code = tryExtractCodeFromLocation(res.headers.location)
  let finalAuthResponse = res

  if (!code && res.headers.location) {
    const redirectResult = await followRedirectsForCode(res.headers.location)
    code = redirectResult.code

    if (redirectResult.response) {
      finalAuthResponse = redirectResult.response
    }
  }

  if (!code) {
    // Try to handle HTML response pages (MFA or Terms)
    const asyncHandleOkResponse = async (respText: string): Promise<string> => {
      // MFA enrollment page
      if (respText.includes('Add Multi-Factor Authentication') || respText.includes('addMfaForm')) {
        try {
          const page = parseHtml(respText)
          const mfaForm = page.byId('addMfaForm')
          if (!mfaForm) {
            throw new Error('MFA form not found')
          }

          const formData = mfaForm.inputValues()

          // Try meta tag for CSRF if not present
          if (!formData._csrf) {
            const csrfMeta = page.all('meta', { name: '_csrf' })[0]?.attr('content')
            if (csrfMeta) {
              formData._csrf = csrfMeta
            }
          }

          const postData = new URLSearchParams(formData)
          const skipResp = await aclient({
            method: 'POST',
            url: new URL('/account/active/redirect', LOGIN_URL).toString(),
            data: postData,
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            maxRedirects: 0,
            validateStatus: () => true,
          })

          const loc = skipResp.headers.location
          const gotCode = tryExtractCodeFromLocation(loc)
          if (gotCode) {
            return gotCode
          }

          // Follow redirect manually if provided
          if (loc) {
            const resolved = new URL(loc, LOGIN_URL).toString()
            const redirectResp = await aclient.get(resolved, {
              maxRedirects: 0,
              validateStatus: () => true,
            })
            const finalLoc = redirectResp.headers.location
            const finalCode = tryExtractCodeFromLocation(finalLoc)
            if (finalCode) {
              return finalCode
            }
            if (redirectResp.status === 200) {
              return await asyncHandleOkResponse(await redirectResp.data)
            }
          }

          if (skipResp.status === 200) {
            return await asyncHandleOkResponse(await skipResp.data)
          }
          throw new Error('MFA skip failed')
        } catch (e) {
          throw new Error(`MFA handling failed: ${(e as Error).message}`, { cause: e })
        }
      }

      // Terms acceptance page
      if (isTermsPage(respText)) {
        try {
          const page = parseHtml(respText)
          const termsForm = page.byId('termsform') ?? page.all('form', { name: 'termsform' })[0]
          if (!termsForm) {
            // Fallback: try to extract required fields with regex
            const formData: Record<string, string> = {}
            const sigMatch = respText.match(/name="signature"\s+value="([^"]+)"/)
            if (sigMatch) {
              formData.signature = sigMatch[1]
            }
            const lasMatch = respText.match(/name="login_actions_signature"[^>]*value="?([^">\s]+)/)
            if (lasMatch) {
              formData.login_actions_signature = lasMatch[1]
            }
            const devMatch = respText.match(/name="isDeveloper"\s+value="([^"]+)"/)
            if (devMatch) {
              formData.isDeveloper = devMatch[1]
            }
            const csrfMatch = respText.match(/name="_csrf"\s+value="([^"]+)"/)
            if (csrfMatch) {
              formData._csrf = csrfMatch[1]
            }
            formData.developerTerms = 'on'
            formData.connected_terms = 'on'

            const headers: Record<string, string> = {}
            if (formData._csrf) {
              headers['X-CSRF-TOKEN'] = formData._csrf
            }

            const termsResp = await aclient({
              method: 'POST',
              url: new URL('/oauth2/terms/accept', LOGIN_URL).toString(),
              data: new URLSearchParams(formData),
              headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
              maxRedirects: 0,
              validateStatus: () => true,
            })

            reportTerms(respText, termsResp)
            const loc = termsResp.headers.location
            const gotCode = tryExtractCodeFromLocation(loc)
            if (gotCode) {
              return gotCode
            }
            if (loc) {
              const resolved = new URL(loc, LOGIN_URL).toString()
              const redirectResp = await aclient.get(resolved, {
                maxRedirects: 0,
                validateStatus: () => true,
              })
              const finalCode = tryExtractCodeFromLocation(redirectResp.headers.location)
              if (finalCode) {
                return finalCode
              }
              if (redirectResp.status === 200) {
                return await asyncHandleOkResponse(await redirectResp.data)
              }
            }
            if (termsResp.status === 200) {
              return await asyncHandleOkResponse(await termsResp.data)
            }
            throw new Error('Terms acceptance failed')
          }

          // Collect inputs from the form
          const formData = termsForm.inputValues()
          // Set checkboxes to accepted
          formData.developerTerms = 'on'
          formData.connected_terms = 'on'

          if (!formData._csrf) {
            const csrfMeta = page.all('meta', { name: '_csrf' })[0]?.attr('content')
            if (csrfMeta) {
              formData._csrf = csrfMeta
            }
          }

          const headers: Record<string, string> = {}
          if (formData._csrf) {
            headers['X-CSRF-TOKEN'] = formData._csrf
          }

          const termsResp = await aclient({
            method: 'POST',
            url: new URL('/oauth2/terms/accept', LOGIN_URL).toString(),
            data: new URLSearchParams(formData),
            headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
            maxRedirects: 0,
            validateStatus: () => true,
          })

          reportTerms(respText, termsResp)
          const loc = termsResp.headers.location
          const gotCode = tryExtractCodeFromLocation(loc)
          if (gotCode) {
            return gotCode
          }
          if (loc) {
            const resolved = new URL(loc, LOGIN_URL).toString()
            const redirectResp = await aclient.get(resolved, {
              maxRedirects: 0,
              validateStatus: () => true,
            })
            const finalCode = tryExtractCodeFromLocation(redirectResp.headers.location)
            if (finalCode) {
              return finalCode
            }
            if (redirectResp.status === 200) {
              return await asyncHandleOkResponse(await redirectResp.data)
            }
          }
          if (termsResp.status === 200) {
            return await asyncHandleOkResponse(await termsResp.data)
          }
          throw new Error('Terms acceptance failed')
        } catch (e) {
          throw new Error(`Terms handling failed: ${(e as Error).message}`, { cause: e })
        }
      }

      // SmartHQ's email 2FA, captured from a real account. Three pages:
      // choose a method (#verifyOptionForm), ask for the email (#verifyTotp),
      // then enter the code (#verifyTotp with #totpCode). Their forms have no
      // action attribute because the page script sets it, so the targets are
      // fixed here. A code emailed during one login is accepted by a later
      // one, which lets the user restart with the code in the config.
      const verifyPage = parseHtml(respText)
      const verifyOptionForm = verifyPage.byId('verifyOptionForm')
      if (verifyOptionForm || verifyPage.byId('verifyTotp')) {
        const csrf = verifyPage.all('input', { name: '_csrf' })[0]?.attr('value') ?? verifyPage.all('meta', { name: '_csrf' })[0]?.attr('content')
        const postVerify = async (path: string, fields: Record<string, string>) => {
          const resp = await aclient({
            method: 'POST',
            url: new URL(path, LOGIN_URL).toString(),
            data: new URLSearchParams(csrf
              ? { ...fields, _csrf: csrf }
              : fields),
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            maxRedirects: 0,
            validateStatus: () => true,
          })
          let page = resp
          if (resp.headers.location) {
            const redirectResult = await followRedirectsForCode(resp.headers.location)
            if (redirectResult.code) {
              return { code: redirectResult.code, page: '' }
            }
            if (!redirectResult.response) {
              throw new Error(`2FA verification failed: too many redirects after ${path}`)
            }
            page = redirectResult.response
          }
          if (page.status !== 200 || typeof page.data !== 'string') {
            throw new Error(`2FA verification failed: unexpected status ${page.status} after ${path}`)
          }
          return { code: null, page: page.data as string }
        }
        const continueWith = async (result: { code: string | null, page: string }) => result.code ?? await asyncHandleOkResponse(result.page)
        const codeEmailedError = () => new Error('Your SmartHQ account has two-factor authentication (2FA) turned on, and a verification code has been emailed to you. Enter it in the plugin\'s "2FA Verification Code" setting, then restart Homebridge. After one successful login the plugin saves a token and the setting can be cleared.')
        const submitCode = async (code: string) => {
          mfaAttempted = true
          return continueWith(await postVerify('/account/active/security/verify/totpcode/process', { mfaType: 'email', totpCode: code }))
        }

        if (verifyOptionForm) {
          if (!verifyPage.byId('email_btn')) {
            throw new Error('2FA verification failed: email is not offered as a verification method, which is the only one this plugin supports')
          }
          return continueWith(await postVerify('/account/active/security/verify/sendtotp', { mfaType: 'email' }))
        }

        const onCodeEntryPage = verifyPage.byId('totpCode') !== undefined
        if (mfaAttempted) {
          // The code entry page came back, so the code was rejected. Ask for a
          // fresh one so the next restart does not resubmit the stale code
          // without a new email ever being sent.
          await postVerify('/account/active/security/send/email?emailType=MFA_VERIFICATION', { mfaType: 'email', resendFlag: 'true' })
          throw new Error('2FA verification failed: the code in the "2FA Verification Code" setting was not accepted (wrong or expired). A new code has been emailed to you. Enter it in the setting, then restart Homebridge.')
        }
        if (mfaCode) {
          return submitCode(mfaCode.trim())
        }
        if (!onCodeEntryPage) {
          await postVerify('/account/active/security/verify/sendtotp/process?emailType=MFA_VERIFICATION', { mfaType: 'email' })
        }
        throw codeEmailedError()
      }

      // 2FA verification challenge page: the account already has multi-factor
      // authentication turned on (distinct from the enrollment page above,
      // which offers to add it). Fallback for challenge pages other than the
      // SmartHQ email flow above, detected generically: a page that talks about
      // a verification code, containing a form whose visible input looks like a
      // code field. Debug details are included in the errors so a failed guess
      // is reportable.
      if (/verification code|security code|multi-?factor|two-?factor|one-?time (?:pass)?code|enter (?:the |your )?code/i.test(respText)) {
        const page = parseHtml(respText)
        const isCodeInput = (input: HtmlElement) => {
          const type = (input.attr('type') ?? 'text').toLowerCase()
          return ![
            'hidden',
            'submit',
            'checkbox',
            'password',
            'email',
          ].includes(type)
          && /code|otp|pin|mfa|token/i.test(`${input.attr('name') ?? ''} ${input.attr('id') ?? ''}`)
        }
        const challengeForm = page.all('form').find(form => form.all('input').some(isCodeInput))
        const codeInputName = challengeForm?.all('input').find(input => isCodeInput(input) && input.attr('name'))?.attr('name')

        if (challengeForm && codeInputName) {
          if (mfaAttempted) {
            throw new Error('2FA verification failed: the code was not accepted (wrong or expired). Restart Homebridge to trigger a fresh code, update the "2FA Verification Code" setting with the new code, then restart once more.')
          }
          if (!mfaCode) {
            throw new Error('Your SmartHQ account has two-factor authentication (2FA) turned on. Check your email or phone for a verification code, paste it into the plugin\'s "2FA Verification Code" setting, then restart Homebridge. After one successful login the plugin saves a token and will not ask again. Alternatively, turn off 2FA on your SmartHQ account.')
          }
          mfaAttempted = true

          const formData = challengeForm.inputValues()
          formData[codeInputName] = mfaCode
          if (!formData._csrf) {
            const csrfMeta = page.all('meta', { name: '_csrf' })[0]?.attr('content')
            if (csrfMeta) {
              formData._csrf = csrfMeta
            }
          }

          const submitUrl = new URL(challengeForm.attr('action') || '/oauth2/g_authenticate', LOGIN_URL).toString()
          const mfaResp = await aclient({
            method: 'POST',
            url: submitUrl,
            data: new URLSearchParams(formData),
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            maxRedirects: 0,
            validateStatus: () => true,
          })

          const loc = mfaResp.headers.location
          const gotCode = tryExtractCodeFromLocation(loc)
          if (gotCode) {
            return gotCode
          }
          if (loc) {
            const redirectResult = await followRedirectsForCode(loc)
            if (redirectResult.code) {
              return redirectResult.code
            }
            if (redirectResult.response?.status === 200 && typeof redirectResult.response.data === 'string') {
              // A successful code entry may still land on another interstitial
              // (for example Terms); the mfaAttempted guard stops a loop if it
              // is the challenge page again
              return await asyncHandleOkResponse(redirectResult.response.data)
            }
          }
          if (mfaResp.status === 200 && typeof mfaResp.data === 'string') {
            return await asyncHandleOkResponse(mfaResp.data)
          }
          throw new Error('2FA verification failed: the code was not accepted (wrong or expired). Restart Homebridge to trigger a fresh code, update the "2FA Verification Code" setting with the new code, then restart once more.')
        }
      }

      // Include what the page looked like so unknown interstitials can be
      // reported and added to the handlers above
      const unknownPage = parseHtml(respText)
      const pageTitle = unknownPage.all('title').map(title => title.text()).join('').trim()
      const pageForms = unknownPage.all('form').map(form => form.attr('id') || form.attr('name') || form.attr('action') || 'unnamed').join(', ')
      const pageDetails = [
        pageTitle
          ? `page title: "${pageTitle}"`
          : '',
        pageForms
          ? `forms: ${pageForms}`
          : '',
      ].filter(Boolean).join('; ')
      throw new Error(`Authentication failed: No authorization code received and no known intermediate page detected${pageDetails
        ? ` (${pageDetails})`
        : ''}`)
    }

    // Not a no, but a problem at GE, so the platform may try again
    if (finalAuthResponse.status >= 500) {
      throw Object.assign(new Error(`Authentication failed: GE answered with status ${finalAuthResponse.status}`), {
        response: { status: finalAuthResponse.status },
      })
    }

    // If we have HTML in the response, try to handle it
    if (finalAuthResponse.data && typeof finalAuthResponse.data === 'string') {
      code = await asyncHandleOkResponse(finalAuthResponse.data)
    }
  }

  if (!code) {
    throw new Error('Authentication failed: No authorization code received')
  }

  return client.grant({ grant_type: 'authorization_code', code, redirect_uri: OAUTH2_REDIRECT_URI })
}
