import type { Sample } from '@bwp91/plugin-ui-kit/testing'

import type { Models, Status } from './energy/energy.js'

import { dayKey, dayStart } from './energy/energy.js'

const MINUTE = 60 * 1000

const washer = {
  standbyWatts: 2,
  motorWatts: 150,
  spinWatts: 400,
  heaterWatts: 1800,
}
const fridge = {
  standbyWatts: 45,
  motorWatts: 60,
  spinWatts: 0,
  heaterWatts: 0,
}

export const models: Models = {
  byApplianceType: {
    refrigerator: ['refrigerator', 'keurig'],
    washer: ['washer'],
  },
  models: {
    keurig: {
      label: 'Keurig',
      defaults: { ...fridge, standbyWatts: 1, heaterWatts: 700 },
      fixed: false,
      alwaysOn: false,
    },
    refrigerator: {
      label: 'Refrigerator',
      defaults: fridge,
      fixed: false,
      alwaysOn: true,
    },
    washer: {
      label: 'Washer',
      defaults: washer,
      fixed: false,
      alwaysOn: false,
    },
  },
}

function days(kwh: number[]) {
  return Object.fromEntries(kwh.map((value, daysAgo) => [
    dayKey(dayStart(daysAgo)),
    value,
  ]))
}

export function status(): Status {
  const now = Date.now()
  const yesterday = dayStart(1).getTime() + 9 * 60 * MINUTE
  return {
    found: true,
    readAt: now,
    status: {
      writtenAt: now - 10 * 1000,
      pluginVersion: '1.2.3',
      history: {
        cycles: [
          {
            key: 'WASHER:washer',
            name: 'Washer',
            cycle: 'Cottons',
            start: yesterday,
            end: yesterday + 95 * MINUTE,
            kwh: 0.8,
            peakWatts: 1950,
          },
        ],
        days: {
          'FRIDGE:refrigerator': days([
            0.5,
            1.08,
            1.1,
            1.05,
            1.2,
            1.08,
            1.08,
          ]),
          'WASHER:washer': days([
            0.25,
            0.8,
            0,
            0,
            1.6,
          ]),
        },
      },
      monitors: [
        {
          key: 'WASHER:washer',
          applianceId: 'WASHER',
          name: 'Washer',
          tileName: 'Washer Running',
          model: 'washer',
          label: 'Washer',
          watts: 1952,
          active: true,
          description: 'Wash, 40 °C',
          cycle: { kwh: 0.25 },
          totalKwh: 12.3,
          alwaysOn: false,
          fixed: false,
          protocol: 'hap',
          protocolWanted: 'matter',
          fallbackReason: 'Matter is not enabled for this bridge',
          matterRegistered: false,
          lastValueAt: now - 20 * 1000,
          profile: { ...washer, heaterWatts: 2000 },
          defaults: washer,
          erds: { '0x2000': '02' },
          rawPowerErds: {},
        },
        {
          key: 'FRIDGE:refrigerator',
          applianceId: 'FRIDGE',
          name: 'Kitchen Fridge',
          tileName: 'Refrigerator Energy',
          model: 'refrigerator',
          label: 'Refrigerator',
          watts: 45,
          active: true,
          totalKwh: 101.5,
          alwaysOn: true,
          fixed: false,
          protocol: 'matter',
          protocolWanted: 'matter',
          matterRegistered: true,
          profile: fridge,
          defaults: fridge,
          erds: {},
          rawPowerErds: { '0x9999': '01' },
        },
      ],
    },
  }
}

function accessory(displayName: string, applianceId: string, type: string, more: Record<string, unknown> = {}) {
  return {
    UUID: `uuid-${displayName}`,
    displayName,
    context: {
      device: {
        applianceId,
        brand: 'GE',
        firmware: '1.0.5',
        model: `${type}-1`,
        serial: `S-${applianceId}`,
        type,
      },
    },
    services: [],
    ...more,
  }
}

/** Made-up data for the tests and for `npm run ui:preview`. */
export default {
  config: {
    name: 'SmartHQ',
    credentials: { username: 'user@example.com', password: 'my-password' },
    deviceOptions: {
      opal: { opalProductionLimit: 30, somethingElse: 1 },
    },
    devices: [
      {
        applianceId: 'washer',
        configDeviceName: 'Washer',
        showEnergy: true,
        energyProtocol: 'matter',
        energyHeaterWatts: 2000,
      },
      { applianceId: 'OLD', configDeviceName: 'Old Dryer', energySpinWatts: 5 },
    ],
    options: { energyCostPerKwh: 0.31, refreshRate: 60 },
  },
  accessories: [
    accessory('Kitchen Fridge Keurig', 'FRIDGE', 'refrigerator'),
    accessory('Kitchen Fridge', 'FRIDGE', 'refrigerator'),
    accessory('Washer', 'WASHER', 'washer'),
    accessory('Ice Maker', 'OPAL', 'opal', {
      services: [
        {
          characteristics: [
            { displayName: 'Name', value: 'Ice Maker' },
          ],
        },
        {
          characteristics: [
            {
              displayName: 'Product Data',
              value: [
                'device=opal&label=Auto_Shutoff_on_Blocking_Event&indicator=oplAutoShutoffOnBlockingEvent&type=boolean&defaultValue=false',
                'device=opal&label=Production_Duration_Minutes&indicator=opalProductionLimit&type=number&defaultValue=0&placeholder=Number._0_for_Infinite',
                'device=opal&label=HKC_Add_Water_Notification_Path&indicator=oplHKCAddWaterNotificationPath',
                'device=opal&label=Opal_Ice_Production_Scheduler&indicator=oplIceProductionSchedule&type=scheduler',
              ].join(','),
            },
          ],
        },
      ],
    }),
  ],
  requests: {
    '/energy/models': () => models,
    '/energy/status': status,
  },
} satisfies Sample
