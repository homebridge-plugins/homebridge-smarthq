import { readdirSync, readFileSync } from 'node:fs'

import { expect, it } from 'vitest'

const { schema } = JSON.parse(readFileSync(new URL('../config.schema.json', import.meta.url), 'utf8'))
const folder = new URL('./devices/OpalIceMaker/Managers/', import.meta.url)

// The settings form throws away every setting that the schema does not name, as soon as the user saves
it('names every option of the ice maker, so that the form keeps it', () => {
  const source = readdirSync(folder, { recursive: true, encoding: 'utf8' })
    .filter(file => file.endsWith('.ts'))
    .map(file => readFileSync(new URL(file, folder), 'utf8'))
    .join('\n')
  const shown = [
    ...source.matchAll(/indicator=(\w+)/g),
  ]
  const read = [
    ...source.matchAll(/deviceOptions\??\.opal\??\.(\w+)/g),
  ]
  const names = new Set([
    ...shown,
    ...read,
  ].map(([, name]) => name))
  expect(names.size).toBeGreaterThan(5)

  const { properties } = schema.properties.deviceOptions.properties.opal
  expect(Object.keys(properties)).toEqual(expect.arrayContaining([...names]))
  expect(Object.keys(properties.oplIceProductionSchedule.properties)).toHaveLength(7)
})
