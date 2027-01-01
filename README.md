![Logo](admin/aqara-cloud.png)
# ioBroker.aqara-cloud

## Aqara Cloud adapter for ioBroker

**[Deutsche Anleitung](docs/de/README.md)**

This adapter connects ioBroker to the cloud of [Aqara](https://www.aqara.com) through the Aqara Open API v3. It

- shows the devices of your account with the values of their resources, and writes those that can be written,
- starts scenes,
- switches automations on and off.

Creating or editing scenes and automations is not possible; this stays in the Aqara app.

The adapter is a private project. It is not connected with Aqara and not an official product of Aqara.

### Requirements

- An Aqara account with devices in the Aqara app
- Access to the [Aqara developer console](https://developer.aqara.com/console)
- Internet access for the ioBroker server

### Get App ID, Key ID and App Key

Three values are needed. All of them come from the developer console.

1. Sign in at the [Aqara developer console](https://developer.aqara.com/console) and open **Manage Project**. The
   column **appId** shows the App ID of every project.

   ![List of the projects with their App ID](docs/img/console-projects.png)

2. Open a project with **Details** at the end of its row. The project "DEMO APPLICATION" that already exists in the console works and is approved. A project
   of your own has to pass a review first, which can take several weeks; until then its keys are rejected.

   ![A project with the tabs Overview and Key management](docs/img/console-project.png)

3. Open the tab **Key management** and choose the **Server** of your Aqara account, for example Europe. The table below
   shows the **Key Id** (starts with `K.`) and the **Key**, which is the App Key. The keys are only valid at the server
   chosen here; choose the same region in the adapter.

   ![Key management with the choice of the server](docs/img/console-keys.png)

### Set up the adapter

1. Add an instance and make sure it is running; the buttons of the settings only work then.
2. Choose the server region and enter App ID, Key ID, App Key and your Aqara account (e-mail address or phone number).
3. Press **Check credentials**.
4. Press **Request code**. Aqara sends a code to your account.
5. Enter the code and press **Connect**.
6. Save the settings.

The cloud reports success even if the account does not exist. If no code arrives, check the account.

| Error | Meaning |
| --- | --- |
| 106 | The keys are not valid at this server: wrong value, wrong region, or the project is not approved. |
| 108 | The keys are valid, but the access token is missing, wrong or expired. Sign in again with a new code. |

### Settings

| Setting | Meaning |
| --- | --- |
| Poll interval | Seconds between two reads of the values, 10 to 86400. Default: 300. `0` switches polling off: the adapter reads everything once at the start and when `refresh` is pressed, and renews the login every 29 days, well before it would expire. That is enough to start scenes and to use buttons. |
| Create all resources | Also create states for resources for which the cloud has not delivered a value yet. |

### States

| State | Meaning |
| --- | --- |
| `info.connection` | The adapter is connected to the Aqara cloud. |
| `info.tokenExpires` | When the current access token expires. |
| `refresh` | Button: read devices, scenes and automations again. |
| `devices.<did>` | The device, named as in the Aqara app. You can rename it; the adapter keeps your name, and only a device you did not rename follows a new name from the app. |
| `devices.<did>.unreach` | The device is not reachable (offline). |
| `devices.<did>.model` | Model of the device. |
| `devices.<did>.firmware` | Firmware version of the device. |
| `devices.<did>.localConnected` | The local connection to the coupled FP2 is established. |
| `devices.<did>.<resource id>` | Value of a resource, writable if the resource allows it. Dots of the resource ID are replaced by `_`. Settings of a device have a role with `.setting`; a resource that only triggers something is a button. You can rename these states, the adapter keeps your name. |
| `scenes.<sceneId>` | Button: start the scene. The name of the state is the name of the scene. |
| `automations.<linkageId>.enabled` | Switch the automation on or off. |

### FP2: local connection

The presence sensor Aqara FP2 has a local interface in the Wi-Fi. The adapter can couple with it. Presence, zones and
illuminance then come straight from the sensor: immediately, without the cloud and without using up the request limit.
Writing, including the reset of the presence, still goes through the cloud. With a local coupling you can set the poll
interval to `0` if you need nothing else from the cloud regularly.

> [!IMPORTANT]
> **Uncouple the sensor before you delete the instance or the adapter** (or otherwise remove the objects of the
> instance). The sensor hands its token out again only after it was uncoupled or reset to factory settings, and the
> adapter keeps the token in its objects. Without uncoupling you have to reset the sensor and set it up again in the
> Aqara app, including its zones, before it can be coupled again. That is a nuisance, but it does no harm to the sensor.
> The same applies to a coupling with SmartThings.

Requirements:

- An FP2 (model `lumi.motion.agl001`). Coupling is not offered for other devices.
- ioBroker and the sensor are in the same network.
- The automatic search needs mDNS (multicast). In Docker it is often not available; then enter the IP address by hand.

Steps (the instance has to be running):

1. In the settings, under **Couple an FP2 locally**, choose the sensor or enter its IP address, for example
   `192.168.1.50`.
2. Press **Couple** and confirm.

Leave the field **Token** empty, unless the sensor has been coupled before and you kept its token.

**Uncouple** releases the token properly: the sensor hands out a new one again, and the local values no longer arrive.
If the sensor is not reachable, the token stays stored; try again later.

Aqara does not document this interface. A firmware update of the sensor can change it.

### Notes

- The adapter only polls the cloud. The cloud does not push changes to it, so a new value shows up after the next poll
  at the latest. A locally coupled FP2 delivers its values immediately.
- Devices, scenes and automations are read again every 30 minutes and when `refresh` is pressed. New scenes and the
  state of an automation that was switched in the Aqara app show up then.
- Aqara limits the number of requests of an account. Every poll costs one request per 20 devices, so do not choose
  the interval shorter than you need.
- The access token is valid for 7 days and is renewed automatically. If the renewal fails, sign in again with a new code.
- Scenes and writable resources have real effects in your home.

## Changelog
<!--
    Placeholder for the next version (at the beginning of the line):
    ### **WORK IN PROGRESS**
-->
### **WORK IN PROGRESS**
- (ticaki) Fixed: a name you give a device is no longer overwritten with the name from the cloud

### 0.2.1 (2026-12-31)
- (ticaki) Fixed: a name you give the state of a resource, for example a zone of an FP2, is no longer overwritten when the adapter starts

### 0.2.0 (2026-12-29)
- (ticaki) Added: an FP2 can be coupled locally in the settings: presence, zones and illuminance then come straight from the sensor
- (ticaki) Added: poll interval 0 switches polling off; everything is read once at the start, the login is renewed every 29 days
- (ticaki) Changed: new instances poll every 300 seconds instead of every 60, as Aqara limits the number of requests of an account

### 0.1.0 (2026-12-29)
- (ticaki) Added: the devices of the Aqara account with the values of their resources, writable where Aqara allows it
- (ticaki) Added: scenes as buttons, automations as switches to enable and disable them
- (ticaki) Added: sign-in by the code Aqara sends to the account, the tokens are stored encrypted and renewed
- (ticaki) Fixed: `info.connection` is reset when the adapter stops

### 0.0.1 (2026-12-29)
* (ticaki) initial release

## License

MIT License

Copyright (c) 2026-2027 ticaki <github@renopoint.de>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
