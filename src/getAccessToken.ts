import axios from 'axios'
import { wrapper } from 'axios-cookiejar-support'
import * as cheerio from 'cheerio'
import pkg from 'lodash'
import { custom, Issuer } from 'openid-client'
import { CookieJar } from 'tough-cookie'

import { LOGIN_URL, OAUTH2_CLIENT_ID, OAUTH2_CLIENT_SECRET, OAUTH2_REDIRECT_URI } from './settings.js'

const { keyBy, mapValues } = pkg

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

export default async function getAccessToken(username: string, password: string, region?: string, mfaCode?: string) {
  const client = await getClient()

  // Guards the 2FA challenge handler below: a code is submitted at most once
  // per login attempt, so a wrong/expired code cannot loop forever
  let mfaAttempted = false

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

  const page = cheerio.load(htmlPageResponse.data)
  const carryInputs = mapValues(
    keyBy(page('#frmsignin').serializeArray(), o => o.name),
    t => t.value,
  )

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
          const $ = cheerio.load(respText)
          const mfaForm = $('#addMfaForm')
          if (!mfaForm || mfaForm.length === 0) {
            throw new Error('MFA form not found')
          }

          const formData: Record<string, string> = {}
          mfaForm.find('input').each((i, el) => {
            const name = $(el).attr('name')
            if (!name) {
              return
            }
            formData[name] = $(el).val() as string || ''
          })

          // Try meta tag for CSRF if not present
          if (!formData._csrf) {
            const csrfMeta = $('meta[name="_csrf"]').attr('content')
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
      if (respText.includes('Almost Finished') && respText.includes('/oauth2/terms/accept')) {
        try {
          const $ = cheerio.load(respText)
          let termsForm = $('#termsform')
          if (!termsForm || termsForm.length === 0) {
            termsForm = $('form[name=\'termsform\']')
          }
          if (!termsForm || termsForm.length === 0) {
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
          const formData: Record<string, string> = {}
          termsForm.find('input').each((i, el) => {
            const name = $(el).attr('name')
            if (!name) {
              return
            }
            formData[name] = $(el).val() as string || ''
          })
          // Set checkboxes to accepted
          formData.developerTerms = 'on'
          formData.connected_terms = 'on'

          if (!formData._csrf) {
            const csrfMeta = $('meta[name="_csrf"]').attr('content')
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
      const $verify = cheerio.load(respText)
      const verifyOptionForm = $verify('#verifyOptionForm')
      const verifyTotpForm = $verify('#verifyTotp')
      if (verifyOptionForm.length > 0 || verifyTotpForm.length > 0) {
        const csrf = ($verify('input[name="_csrf"]').first().val() as string | undefined) ?? $verify('meta[name="_csrf"]').attr('content')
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

        if (verifyOptionForm.length > 0) {
          if ($verify('#email_btn').length === 0) {
            throw new Error('2FA verification failed: email is not offered as a verification method, which is the only one this plugin supports')
          }
          return continueWith(await postVerify('/account/active/security/verify/sendtotp', { mfaType: 'email' }))
        }

        const onCodeEntryPage = $verify('#totpCode').length > 0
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
        const $ = cheerio.load(respText)
        let challengeFormEl: any = null
        let codeInputName: string | undefined

        $('form').each((_, formEl) => {
          if (challengeFormEl) {
            return
          }
          $(formEl).find('input').each((__, inputEl) => {
            if (codeInputName) {
              return
            }
            const input = $(inputEl)
            const type = (input.attr('type') ?? 'text').toLowerCase()
            if ([
              'hidden',
              'submit',
              'checkbox',
              'password',
              'email',
            ].includes(type)) {
              return
            }
            const nameAndId = `${input.attr('name') ?? ''} ${input.attr('id') ?? ''}`
            if (/code|otp|pin|mfa|token/i.test(nameAndId)) {
              challengeFormEl = formEl
              codeInputName = input.attr('name')
            }
          })
        })

        if (challengeFormEl && codeInputName) {
          if (mfaAttempted) {
            throw new Error('2FA verification failed: the code was not accepted (wrong or expired). Restart Homebridge to trigger a fresh code, update the "2FA Verification Code" setting with the new code, then restart once more.')
          }
          if (!mfaCode) {
            throw new Error('Your SmartHQ account has two-factor authentication (2FA) turned on. Check your email or phone for a verification code, paste it into the plugin\'s "2FA Verification Code" setting, then restart Homebridge. After one successful login the plugin saves a token and will not ask again. Alternatively, turn off 2FA on your SmartHQ account.')
          }
          mfaAttempted = true

          const challengeForm = $(challengeFormEl)
          const formData: Record<string, string> = {}
          challengeForm.find('input').each((i, el) => {
            const name = $(el).attr('name')
            if (!name) {
              return
            }
            formData[name] = $(el).val() as string || ''
          })
          formData[codeInputName] = mfaCode
          if (!formData._csrf) {
            const csrfMeta = $('meta[name="_csrf"]').attr('content')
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
      const $unknown = cheerio.load(respText)
      const pageTitle = $unknown('title').text().trim()
      const pageForms = $unknown('form').map((i, el) => $unknown(el).attr('id') || $unknown(el).attr('name') || $unknown(el).attr('action') || 'unnamed').get().join(', ')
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
