import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

/**
 * http-cookie-agent 8.0.1 ships module syntax in a package marked as
 * CommonJS, so nothing that imports it can load and the plugin never starts
 * (#162). The pin keeps installs on 8.0.0, which axios-cookiejar-support's
 * `^8.0.0` range then shares rather than pulling in its own copy.
 */
describe('dependencies', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

  it('pins http-cookie-agent to a version that loads', () => {
    expect(pkg.dependencies['http-cookie-agent']).toBe('8.0.0')
  })

  it('loads the cookie support the login needs', async () => {
    const module = await import('axios-cookiejar-support')

    expect(typeof module.wrapper).toBe('function')
  })
})
