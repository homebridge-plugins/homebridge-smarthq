import axios from 'axios'

import { API_TIMEOUT_MS, API_URL } from './settings.js'

/**
 * The connection to the GE API, and the only one which carries the token of the
 * GE account. The token used to be a default of axios itself, so a request to
 * any other service carried it too.
 */
export const geApi = axios.create({ baseURL: API_URL, timeout: API_TIMEOUT_MS })

export function setGeToken(accessToken: string): void {
  geApi.defaults.headers.common.Authorization = `Bearer ${accessToken}`
}
