import { describe, expect, it } from 'vitest'

/**
 * http-cookie-agent 8.0.1 could not be loaded at all, so the plugin never
 * started (#162). axios-cookiejar-support brings that package in, so loading
 * it for real here catches a broken version before it is released.
 */
describe('dependencies', () => {
  it('loads the cookie support the login needs', async () => {
    const module = await import('axios-cookiejar-support')

    expect(typeof module.wrapper).toBe('function')
  })
})
