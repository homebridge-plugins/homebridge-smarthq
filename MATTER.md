# Matter in homebridge-smarthq

What this plugin does with Matter today, and what to know before changing it.

## What works

| | HomeKit (HAP) | Matter |
| --- | --- | --- |
| The appliances and their controls | Yes | No |
| The estimated energy tile | Yes (default) | Yes, when `energyProtocol` is `matter` |

- The appliances themselves are always published over HAP.
- The only thing that this plugin publishes over Matter is the estimated energy tile.

## The energy tile

The code is in [src/devices/energy/monitor.ts](src/devices/energy/monitor.ts).

It needs:

- Homebridge 2.2.1 or later
- Matter enabled for the bridge that the plugin runs on (the main bridge, or its child bridge)
- the Matter code of that bridge added to Apple Home, as well as the HomeKit code
- iOS or iPadOS 27 or later, for Apple Home to show the watts

Turn it on for an appliance, in the plugin settings or in the config:

```json
{
  "platform": "SmartHQ",
  "name": "SmartHQ",
  "credentials": {
    "username": "your-email@example.com",
    "password": "your-password"
  },
  "devices": [
    {
      "applianceId": "ABC123",
      "showEnergy": true,
      "energyProtocol": "matter"
    }
  ]
}
```

How it is built:

- It is an `OnOffOutlet` which declares `electricalPowerMeasurement` and `electricalEnergyMeasurement` state. Homebridge adds the clusters for these.
- Power is in milliwatts and energy in milliwatt-hours.
- It has a UUID of its own, so it does not collide with the HAP accessory of the appliance. Never change how that UUID is made: people would lose the room and automations of the tile.
- It is read-only. Turning it on or off goes back after a second.
- It is registered on every start. While the Matter server is still starting this is tried again, up to six times.
- When Matter cannot be used, the plugin logs a warning with the reason and publishes the tile over HAP.

## The `useMatter` and `matterOnly` settings

They do nothing, and are not shown in the plugin settings. They are still accepted, so that old config files stay valid.

- `shouldUseMatter()` in [src/platform.ts](src/platform.ts) always gives `false`. For an appliance with `useMatter` it logs that the setting is not used.
- Before, `useMatter` removed the appliance from HomeKit, with its room and automations, and put nothing that works in its place.

## Why the appliances are not on Matter

Homebridge has no Matter device type of their own for most of them. The names below are those in `api.matter.deviceTypes` of Homebridge 2.6.0.

| Appliance | Device type in Homebridge |
| --- | --- |
| Oven, cooktop, microwave, hood | None |
| Dishwasher, washer, dryer | None |
| Refrigerator, ice maker | None |
| Coffee maker, smoker | None |
| Water filter, water softener | None |
| Dehumidifier | None |
| Water heater | `WaterHeater` |
| Air conditioner | `RoomAirConditioner` |

- For a water heater and an air conditioner a Matter version is possible, but this plugin has none that works. Homebridge notes that it is not known yet how Apple Home shows a `WaterHeater`.
- Some files in `src/devices/` still have an `initializeMatter()` from the first try. It is never reached. Do not copy it: most of it asks for device types that Homebridge does not have, such as `OvenDevice`.

## Adding a Matter version of an appliance

1. Check that `api.matter.deviceTypes` has a type for it, and that Apple Home shows that type.
2. Test `api.matter`, or `api.isMatterEnabled()`. Do not use `api.isMatterAvailable()` for this: it only compares the version of Homebridge, and is also true when Matter is off.
3. Register it with `api.matter.registerPlatformAccessories()` after `didFinishLaunching`, on every start. Homebridge caches the state, but not the handlers: a restored accessory refuses every command until it is registered again.
4. Always catch the errors of the Matter methods. They return promises, and a rejection that nobody handles stops Homebridge.
5. After registering, send the current state with `updateAccessoryState()`. Homebridge keeps its own copy of the accessory, so changing your object does nothing. For a restored accessory the cached state is kept, and not the one in `clusters`.
6. Throw in a handler when the command did not reach the appliance (`writeErd` does that), so that the controller shows it as failed.
7. Keep the HAP accessory until the Matter one is registered. Removing it loses its room and automations.
8. Do not add `@matter/*` packages. Use what `api.matter` has.

The types come with the `homebridge` package, so no type declarations of our own are needed.

## Troubleshooting

- **The energy tile is not on Matter.** Look in the log for `Matter energy tile unavailable`. The reason is in that line, and in the Diagnostics part of the Energy tab in the plugin settings.
- **`Matter is available but not enabled`.** Matter is off for this bridge. That is only a problem if you want the energy tile on Matter.
- **`Matter support: ENABLED`.** This only says that the bridge can use Matter. The appliances still use HAP.

## More

- [Matter in the Homebridge developer documentation](https://developers.homebridge.io/)
- [homebridge-matter](https://github.com/homebridge-plugins/homebridge-matter), a plugin with an example of each device type
