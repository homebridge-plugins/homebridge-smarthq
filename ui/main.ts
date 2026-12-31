import { definePluginUi, deviceFields, devicesTab, EXTERNAL_NOTE, settingsTab, supportTab } from '@bwp91/plugin-ui-kit'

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
    {
      id: 'energy',
      component: Energy,
      // Remembers which of its pages was open
      keep: true,
      label: 'Energy',
    },
    devicesTab({
      fields: deviceFields({
        id: device => device.context.device?.applianceId,
        // The name that SmartHQ has for it
        idLabel: 'Appliance ID',
        serialNumber: device => device.context.device?.serial,
        manufacturer: device => device.context.device?.brand,
        model: device => device.context.device?.model,
        firmware: device => device.context.device?.firmware,
      }),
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
      note: EXTERNAL_NOTE,
    }),
    supportTab(),
  ],
})
