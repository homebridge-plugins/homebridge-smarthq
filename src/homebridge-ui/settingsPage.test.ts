/**
 * Runs the script of the settings page with a page and a Homebridge that only do
 * what it needs. The page kept a copy of the settings from when it opened, and
 * saving an ice maker option put that copy back over newer changes.
 */
import { readFileSync } from 'node:fs'

import { beforeEach, describe, expect, it, vi } from 'vitest'

const html = readFileSync(new URL('./public/index.html', import.meta.url), 'utf8')
const script = html.match(/<script>([\s\S]*?)<\/script>/)![1]

class FakeElement {
  style: Record<string, string> = {}
  dataset: Record<string, string> = {}
  classList = {
    add: () => {},
    remove: () => {},
  }

  children: FakeElement[] = []
  listeners: Record<string, Array<(event: unknown) => unknown>> = {}
  elements: Record<string, any> = {}
  innerHTML = ''
  value = ''
  defaultValue: unknown
  checked = false
  type = ''
  setAttribute() {}
  add() {}
  appendChild(child: FakeElement) {
    this.children.push(child)
  }

  closest() {
    return {
      querySelector: () => new FakeElement(),
    }
  }

  addEventListener(name: string, listener: (event: unknown) => unknown) {
    (this.listeners[name] ??= []).push(listener)
  }
}

const opal = {
  UUID: 'opal',
  displayName: 'Ice Maker',
  context: {
    device: { applianceId: 'OPAL' },
  },
  services: [
    {
      characteristics: [
        {
          displayName: 'Product Data',
          value: [
            'type=boolean&device=opal&indicator=sound',
            'type=number&device=opal&indicator=minutes',
            'type=text&device=opal&indicator=path',
            'type=scheduler&device=opal&indicator=schedule',
          ].join(','),
        },
      ],
    },
  ],
}

describe('the settings page', () => {
  let saved: any[]
  let created: FakeElement[]
  let byId: Map<string, FakeElement>
  let event: { target?: FakeElement }

  const element = (id: string) => {
    if (!byId.has(id)) {
      byId.set(id, new FakeElement())
    }
    return byId.get(id)!
  }
  const fire = async (target: FakeElement, name: string) => {
    event.target = target
    for (const listener of target.listeners[name] ?? []) {
      await listener({ target })
    }
    await vi.waitFor(() => {})
  }

  async function open(config: any[]) {
    saved = structuredClone(config)
    created = []
    byId = new Map()
    event = {}
    const homebridge = {
      getPluginConfig: async () => structuredClone(saved),
      updatePluginConfig: async (blocks: any[]) => {
        saved = structuredClone(blocks)
      },
      savePluginConfig: vi.fn(async () => {}),
      getCachedAccessories: async () => [opal],
      showSpinner: () => {},
      hideSpinner: () => {},
      showSchemaForm: () => {},
      hideSchemaForm: () => {},
      toast: {
        success: vi.fn(),
        error: vi.fn(),
        info: vi.fn(),
      },
    }
    const page = {
      getElementById: element,
      createElement: () => {
        const made = new FakeElement()
        created.push(made)
        return made
      },
      body: new FakeElement(),
    }
    // The browser gives the script these by their id
    const buttons = [
      'menuHome',
      'menuDevices',
      'menuSettings',
      'disabledEnable',
    ]
    // eslint-disable-next-line no-new-func
    new Function('homebridge', 'document', 'event', ...buttons, script)(homebridge, page, event, ...buttons.map(element))
    await new Promise(resolve => setTimeout(resolve))
    return homebridge
  }

  const showDevices = async () => {
    await fire(element('menuDevices'), 'click')
    await new Promise(resolve => setTimeout(resolve))
  }
  const inputOf = (type: string) => created.find(made => made.type === type)!

  describe('keeps a change from the same visit', () => {
    beforeEach(async () => {
      await open([
        {
          name: 'SmartHQ',
          devices: [
            { applianceId: 'DRYER' },
          ],
          deviceOptions: {
            opal: { other: 1 },
          },
        },
      ])
      await showDevices()
      // What the device buttons and the Energy tab do
      saved[0].devices[0].hide_device = true
    })

    it.each([
      [
        'a switch',
        async () => {
          const box = element('enable-opal-sound')
          box.checked = true
          await fire(box, 'change')
        },
        { sound: true },
      ],
      [
        'a number',
        async () => {
          const input = inputOf('number')
          input.value = '5'
          await fire(input, 'change')
        },
        { minutes: 5 },
      ],
      [
        'a text',
        async () => {
          const input = inputOf('text')
          input.value = 'abc'
          await fire(input, 'change')
        },
        { path: 'abc' },
      ],
      [
        'a schedule',
        async () => {
          const day = { checked: true, value: '09:00' }
          element('scheduler-form-scheduler-dialog-opal-schedule').elements = new Proxy({}, {
            get: () => day,
          })
          await fire(element('save-scheduler-dialog-opal-schedule'), 'click')
        },
        {
          schedule: expect.objectContaining({
            Monday: { time: '09:00', enabled: true },
          }),
        },
      ],
    ])('when %s of the ice maker is changed', async (_name, change, option) => {
      await change()

      expect(saved[0].devices).toEqual([
        { applianceId: 'DRYER', hide_device: true },
      ])
      expect(saved[0].deviceOptions.opal).toEqual({ other: 1, ...option })
    })

    it('and shows a saved ice maker option when the device is opened again', async () => {
      inputOf('number').value = '5'
      await fire(inputOf('number'), 'change')
      created = []
      await showDevices()

      expect(inputOf('number').defaultValue).toBe(5)
    })
  })

  it('keeps a change from the same visit when the plugin is enabled', async () => {
    await open([
      { name: 'SmartHQ', disablePlugin: true },
    ])
    saved[0].devices = [
      { applianceId: 'DRYER', hide_device: true },
    ]
    await fire(element('disabledEnable'), 'click')

    expect(saved).toEqual([
      {
        name: 'SmartHQ',
        disablePlugin: false,
        devices: [
          { applianceId: 'DRYER', hide_device: true },
        ],
      },
    ])
  })
})
