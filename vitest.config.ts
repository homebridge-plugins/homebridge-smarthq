import path from 'node:path'

import { uiKitTests } from '@bwp91/plugin-ui-kit/vitest'

export default uiKitTests({
  alias: {
    '@opal': path.resolve(import.meta.dirname, 'src/devices/OpalIceMaker'),
    '@root': path.resolve(import.meta.dirname, 'src'),
  },
})
