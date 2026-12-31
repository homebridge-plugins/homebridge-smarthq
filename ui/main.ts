import { definePluginUi, devicesTab, settingsTab, supportTab } from '@bwp91/plugin-ui-kit'

import logo from '../branding/Homebridge_x_SmartHQ.png'
import Energy from './energy/Energy.vue'
import IceMakerOptions from './IceMakerOptions.vue'
import Intro from './Intro.vue'

export default definePluginUi({
  name: 'homebridge-smarthq',
  logo: { src: logo, width: '60%' },
  firstConfig: { name: 'SmartHQ' },
  intro: Intro,
  tabs: [
    settingsTab(),
    devicesTab({
      fields: [
        {
          label: 'Brand',
          value: device => device.context.device?.brand,
        },
        {
          label: 'Model',
          value: device => device.context.device?.model,
        },
        {
          label: 'Serial',
          value: device => device.context.device?.serial,
        },
        {
          label: 'Appliance ID',
          value: device => device.context.device?.applianceId,
        },
        {
          label: 'Firmware Version',
          value: device => device.context.device?.firmware,
        },
      ],
      config: {
        lists: ['devices'],
        idKey: 'applianceId',
        idOf: device => device.context.device?.applianceId,
        newEntry: ({ context, displayName }) => ({
          applianceId: context.device.applianceId,
          configDeviceName: displayName,
        }),
        hideKey: 'hide_device',
      },
      actions: IceMakerOptions,
      note: 'External Accessories Will Not Display Here.',
    }),
    {
      id: 'energy',
      component: Energy,
      // Remembers which of its pages was open
      keep: true,
      label: 'Energy',
    },
    supportTab(),
  ],
})
