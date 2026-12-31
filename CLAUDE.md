# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

- `npm run build` — `rimraf ./dist && tsc && tsc-alias && npm run plugin-ui`. `tsc-alias` rewrites the `@root` / `@opal/*` path aliases in the emitted JS; the `plugin-ui` step makes the settings page out of the `ui` folder with `@bwp91/plugin-ui-kit`, and puts it into `dist/` (the UI server itself is TypeScript and compiled by `tsc`). Skipping either step produces a broken published package.
- `npm run lint` — ESLint over the whole repo with `--max-warnings=0`. CI fails on any warning. `npm run lint:fix` to autofix.
- `npm test` — vitest, colocated `src/*.test.ts` files. `npm run test:watch` and `npm run test-coverage` also available.
- `npm run watch` — build, `npm link`, then `nodemon`: recompiles and restarts `homebridge -U ./test/hbConfig -D` on `src/**/*.ts` changes. `./test/hbConfig` is gitignored; create it locally with a `config.json` containing SmartHQ credentials.
- `npm run docs` — typedoc into `docs/` (gitignored — generated output is never committed).
- `npm run prepublishOnly` — lint then build; runs automatically on publish.

CI (`.github/workflows/build.yml`) runs install + lint on Node 22.x/24.x. Releases publish via `.github/workflows/release.yml`: a GitHub release (tag `vX.Y.Z`) publishes to npm's `latest` tag; pushes to `beta-X.Y.Z` / `alpha-X.Y.Z` branches publish incrementing prerelease versions to the `beta` / `alpha` tags.

Supported Node: `^22.12.0 || ^24.0.0`. Homebridge: `^2.0.0` (required for the Matter support).

## Architecture

Homebridge dynamic platform plugin (`platform: "SmartHQ"`, package `@homebridge-plugins/homebridge-smarthq`) bridging GE SmartHQ cloud appliances into HomeKit.

### Authentication (`src/getAccessToken.ts`)

Logs in to `accounts.brillion.geappliances.com` by scraping the OAuth login form with cheerio and posting credentials over an axios + cookiejar session, then exchanges the authorization code for tokens. Handles intermediate MFA-enrollment and Terms-acceptance pages automatically. Redirect URLs must be resolved with `new URL(location, LOGIN_URL)` — string concatenation produced double-slash URLs that broke login (see PR #100). Token refresh lives in `platform.ts > startRefreshTokenLogic`; on `invalid_grant` it falls back to a full username/password re-authentication. The optional `options.region` config ('us'/'eu') pins the accounts site's region cookie before login for users whose DNS resolves to the wrong region.

Requests to the GE API go through `geApi` (`src/geApi.ts`), which is the only thing that carries the access token. Use plain `axios` for any other service, and never put the token in the axios defaults.

### Device discovery and live updates (`src/platform.ts > discoverDevices`)

Fetches the appliance list from `api.brillion.geappliances.com/v1/`, then `connectWebSocket()` opens a websocket (`/websocket` endpoint) with a `websocket#subscribe` message and a `websocket#ping` keepalive every `KEEPALIVE_TIMEOUT` (30s). Appliance state arrives as ERD updates over this socket. The connection self-heals: socket errors are caught (an unhandled 'error' event would crash the bridge), the keepalive is cleared on close, and the socket reopens with a freshly fetched endpoint after a short delay.

`discoverDevices` gives whether everything is found. If not, `findDevices` calls it again with growing waits (30 seconds to 5 minutes), so everything in it must be safe to run twice: `setUpOnce` keeps an appliance from being set up again. One failing appliance does not stop the others. A login that GE refuses is not repeated until the next restart, also not by the token refresh, because each one can send a verification code or lock the account.

### ERDs (`src/settings.ts`)

Appliance state is addressed by ERD codes — hex identifiers like `'0x7003'` mapped in `ERD_TYPES` (name → code) and `ERD_CODES` (inverted). Device classes read/write state through `readErd` / `writeErd` helpers with these codes. When adding appliance features, find the ERD code and add it to `ERD_TYPES` rather than hard-coding hex strings.

`writeErd` throws when a write fails. Do not catch that in a handler (or throw it again), as it is what makes HomeKit and Matter show the command as failed.

Use `readErdOrFail` for everything a tile shows. It throws for a failed read, which HomeKit shows as No Response: an oven must not look off because GE had a problem. `undefined` from it means that the appliance does not report the value. For a value that a model pushes but never answers, it gives the last pushed one (`getLastErd`), and throws when that one is too old: once the websocket is down for more than two minutes, and then until the next push (`isLastErdOutdated`). Do not catch its error in an `onGet`.

The temperature of an oven has one exception (`readTempToShow` in `oven.ts`): some ovens give none while they are off. An oven that says it is off then shows the last known temperature, or 0. One that is on, does not give its state or cannot be read says No Response, as a hot oven must not look cold.

No temperature at the start is also no proof that a lower oven has none (`initializeLowerCavity` in `oven.ts`). A missing answer never removes its tiles: HomeKit drops a removed tile from its room, scenes and automations. So the `Lower Oven Bake` switch stays when the oven later gives its temperature and gets the `Lower Oven` thermostat too. The one exception is a single oven with tiles from v0.6.0 (#109).

`readErd` never throws and gives `undefined` in all these cases, so it is only for the plugin's own work, such as timers. Code outside a HomeKit or Matter handler that calls `readErdOrFail` or `writeErd` must catch the error, as an unhandled rejection stops Homebridge.

### Device classes (`src/devices/`)

One file per appliance type (oven, dishwasher, airConditioner, hood, refrigerator, …), each extending `deviceBase` (`src/devices/device.ts`), created by the matching `createSmartHQ*` method in the `discoverDevices` switch on the appliance's type string and stored on the accessory as `accessory.control` (a module augmentation in `device.ts` types this). `deviceBase` wires platform config (per-device logging, refresh/update/push rates) onto the instance, and supports both HAP and Matter modes — per-device `useMatter`/`matterOnly` config selects the protocol, and the platform implements `configureMatterAccessory` for Matter cache restores.

Refrigerators with a built-in Keurig K-Cup brewer additionally get a separate Keurig accessory (`src/devices/keurig.ts`), auto-detected from the `HOT_WATER_STATUS` ERD with `keurig`/`keurigOnly` config overrides.

`src/devices/OpalIceMaker/` is the exception to the one-file pattern: a composed device split into service managers (`Managers/*SvcManager.ts` — power, nightlight, descale, filter, scheduling, progress) and status managers (`Managers/StatusManagers/`) extending `OpalStatusBase`. It has its own README.md. Imported via the `@opal/*` path alias.

### Path aliases

`@root` → `src/index.js`, `@opal/*` → `src/devices/OpalIceMaker/*` (defined in `tsconfig.json`, rewritten at build by `tsc-alias`). Use them in imports; don't add deep relative paths across those boundaries.

### Logging

The platform exposes leveled log helpers (`infoLog`, `warnLog`, `errorLog`, `debugLog`, plus `debug*` variants) gated by `config.options.logging`: `''` (default), `'standard'`, `'none'`, `'debug'`. Devices can override per-device via `deviceLogging`. Use these helpers instead of `this.log` directly so user log settings are respected.

## Conventions

- TypeScript ESM (`"type": "module"`): relative imports use `.js` extensions even from `.ts` source.
- ESLint is `@antfu/eslint-config` (flat config in `eslint.config.js`): single quotes, 1tbs braces, `curly` multi-line only, sorted exports. Run `npm run lint:fix` before committing.
- `config.schema.json` defines the Homebridge UI form and must stay in sync with the interfaces in `src/settings.ts` (`SmartHQPlatformConfig`, `devicesConfig`, `options`).
- Copyright headers in `src/` credit @donavanbecker, the original plugin author — leave them in place.
