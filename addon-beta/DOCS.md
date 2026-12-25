# EnOcean MQTT UI

![EnOcean MQTT Dashboard](https://github.com/user-attachments/assets/6cc73258-3848-4ee0-9aef-250efa3b9080)

## About

All-in-One EnOcean to MQTT bridge with a modern web UI for Home Assistant.
This app replaces the need for separate EnOcean bridges and YAML configuration.
Add your EnOcean devices visually, browse EEP profiles, and manage MQTT mappings,
all from within Home Assistant.

### Key Features

- **Visual Device Wizard**: Add, edit and remove EnOcean devices through a web UI
- **Teach-In Mode**: Automatic device detection when pressing the learn button
- **96+ EEP Profiles**: Built-in EnOcean Equipment Profile browser
- **Custom Profiles**: Create profiles for non-standard devices
- **EEP.xml Upload**: Upload your own EEP.xml profile database or use the bundled one
- **MQTT Discovery**: Devices appear automatically in Home Assistant
- **Live Telegram Monitor**: Debug incoming EnOcean telegrams in real-time
- **Unknown Device Detection**: Detect and quick-add unconfigured devices
- **State Persistence**: Restore device states after restart
- **Actuator Control**: Control Eltako dimmers, switches, and blinds with teach-in support
- **HA Entity Mapping Overrides**: Customize HA mappings per EEP profile with inline editor and auto-fill
- **Advanced Mapping Fields**: state_class, entity_category, expire_after, force_update, display precision, value_template
- **Visual & Text Mode Editor**: Toggle between visual form and YAML text editor for mapping overrides
- **Fork Standard Profiles**: Create custom copies of standard EEP profiles to edit fields and mappings
- **YAML-Based Config**: All configuration files (devices, mappings, overrides) stored as YAML
- **Export/Import YAML**: Full configuration export/import as YAML files
- **Local Backups**: Create, list, restore, and delete local backups (devices, mappings, custom profiles, overrides)
- **Dark Mode**: Automatic light/dark theme based on your Home Assistant settings
- **Multi-Language UI**: Auto-detects browser language (11 languages supported)
- **Mobile Friendly**: Responsive UI with sidebar navigation

## Supported Hardware

- **EnOcean USB300** USB transceiver
- **EnOcean TCM515** USB transceiver
- Any serial-based EnOcean transceiver module

The app runs on 64-bit systems (amd64, aarch64). Home Assistant ended
32-bit support with release 2025.12
([announcement](https://www.home-assistant.io/blog/2025/05/22/deprecating-core-and-supervised-installation-methods-and-32-bit-systems/)); 1.8.4 is
the last version for 32-bit systems.

## Supported EnOcean Profiles

| RORG | Type | Examples |
|------|------|----------|
| **RPS (F6)** | Rocker switches | Wall switches, window handles |
| **1BS (D5)** | Single contacts | Door/window contacts |
| **4BS (A5)** | Sensors & actuators | Temperature, humidity, occupancy, light, dimmers (A5-38-08) |
| **VLD (D2)** | Variable length | Electronic switches, blinds, metering |
| **MSC (D1)** | Manufacturer-specific | Custom devices |

## Quick Start

1. **Configure** your EnOcean USB serial port in the app settings
2. **Start** the app and open the Web UI via the sidebar
3. **Add a device**: Click "Add Device", choose Teach-In, and press the learn button on your EnOcean device
4. **Done**: The device appears automatically in Home Assistant via MQTT Discovery

> **MQTT:** The app automatically connects to Home Assistant's MQTT broker, so make sure a broker (e.g. the Mosquitto app) and the MQTT integration are set up. An external broker can be configured in the Web UI under Settings.

## Web UI

The screenshots below still show the previous design.

The sidebar shows whether the gateways and MQTT are connected, on a phone the
bar at the bottom does. A tap opens the menu there.

![Devices](https://github.com/user-attachments/assets/0e7981a0-9db0-4e63-9bd1-2bd4d20c5c85)

### Dashboard
What does not work comes first, for example a gateway that is offline and the
devices that no longer get commands because of it. Below: connections, device
counts, recent telegrams and unknown devices.

### Devices
List and manage all configured EnOcean devices. Add, edit, or remove devices.
- Search by name, address, profile, room or description.
- Sort by name (A-Z, Z-A), last seen, status (offline devices first) or room
  (grouped under room headings, "No room" last).
- *Problems* shows only the devices that need attention.
- Each row shows the last value and how the device is reached. The sort order
  is remembered in the browser.
- A click opens the device: state and test, telegrams, properties. *Edit
  Device* and *Delete* are there.

### EEP Profiles
Browse the complete EnOcean Equipment Profile tree with dedicated sections for
Custom Profiles, Customized Mappings, and the standard EEP tree. Search across
all profiles and view field definitions.

![EEP Profiles](https://github.com/user-attachments/assets/fa4d4142-b873-4862-823e-815bec9fc7ac)

### Entity Mappings
Define how EEP profile fields map to Home Assistant entities (sensor, binary_sensor,
switch, light, cover, etc.). Each EEP profile detail view includes a "Customize" button
to override the default mapping, with auto-fill from EEP.xml field definitions and
per-profile save/reset. Advanced fields like `state_class`, `entity_category`,
`expire_after`, `force_update`, and `value_template` are supported.

Toggle between Visual and Text (YAML) editing modes for full control:

![Text Mode](https://github.com/user-attachments/assets/d6b188da-a61e-4ec1-aae3-c01bb805b45e)

### Custom & Forked Profiles
Create fully custom EEP profiles for non-standard devices, or "fork" a standard
profile to customize its Telegram Fields and HA mappings together.

Some profiles ship with the app (marked *bundled*, e.g. A5-3F-7F for Eltako
shutters). Editing one keeps your version across updates; *Reset to bundled
version* brings the shipped one back (your edit is kept as a `.bak` file).
*Remove* hides a bundled profile for good; it is listed under *Removed bundled
profiles* with a *Restore* button.

The profile editor is a page of its own. RORG, FUNC and TYPE, the fields as
JSON and the mapping (by selection or as text) work as before, and older
profiles and snippets from the forum still fit. New:

- *Paste whole profile* takes a complete profile as YAML or JSON and spreads it
  over the fields. Nothing is saved until you click *Save Profile*.
- A picture of the telegram shows which bits each field uses, and overlaps.
- *Help* explains bits and field types and inserts ready examples.

Saving, resetting or removing a profile or a mapping updates the entities of
all devices that use it right away. An entity that no longer exists is removed
from Home Assistant.

![Custom Profile](https://github.com/user-attachments/assets/8da98b5c-14cf-4e4e-a26a-cc31aac98e67)

### Add Device
Wizard for adding new devices: Teach-In (the device announces itself),
Actuator Teach-In (the app teaches an Eltako actuator) or Manual Entry. The
page starts with a short guide: which way fits your device, where the ID is,
what the profile is, and a searchable list of known devices with their
steps. The search looks at every field, source and notes included, and each
device names who confirmed it or where its data comes from. Rocker switches send no teach-in: press one, take its ID from the
Dashboard and use Manual Entry.

### Settings
Export/import full configuration as YAML, upload custom EEP.xml, local backups
(create/list/restore/delete, includes devices, mappings, custom profiles, and overrides),
view system information, restart services.

A restore or import **replaces** the device list with the one in the backup.
Devices added or renamed after that backup are gone afterwards, also from Home
Assistant, so take a fresh backup first. If the backup holds two devices with the same address,
profile, sender and channel, a warning names them: both claim the same Home
Assistant entities, delete all but one.

**Device names in Home Assistant.** The device name is the key and the MQTT
topic, so it must be unique and often carries the room. New entity IDs are
built from it. Fill in *Description* to show a different name in Home
Assistant: name `woonkamer_spots`, description `Spots` gives
`light.woonkamer_spots`, shown as Spots. *Room* is the suggested area of a new
device; the field suggests the existing Home Assistant areas, and a new name
creates a new area. Existing entity IDs and areas never change. A name set in
Home Assistant wins over Description; use "reset to default name" there to get
Description back. *Model* holds the hardware type, such as FUD14, and shows as
"FUD14 (A5-38-08)" in Home Assistant; empty shows the profile. A two-channel
module shows as one device named after the manufacturer and its Model, for
example "NodOn SIN-2-2-01", or the profile when Model is empty. Picking a device
from the catalog fills in Model, no longer Description.

**Two-channel modules with one channel missing.** A two-channel module
(D2-01-11, D2-01-12) needs one device per output. When only one of the two is
configured, for example after a manual entry, an import or a change from
sensor to light, the device list and the device page show an *Add channel*
button. It creates the other channel with the same address, profile, sender
ID, role, room and settings, named after the device with ` CH1` or ` CH2` at
the end. A channel suffix the name already has is replaced, and a name longer
than 64 characters is cut so the suffix fits. Device names are limited to 64
characters in the form. The description is not copied: it names the
channel's switch in Home Assistant, so give the new channel its own.

![Settings](https://github.com/user-attachments/assets/370072b1-7219-4566-a733-2c9e58b018fa)

## Configuration

### Serial Port

Select your EnOcean USB transceiver from the list of detected serial devices
(e.g. `/dev/ttyUSB0` for a USB300, `/dev/ttyAMA0` for a Raspberry Pi GPIO). A
plugged-in USB gateway usually appears with a recognizable name (e.g. something
containing "USB 300"). Not needed if you connect via TCP, which takes priority;
a device picked here earlier is then ignored.

### TCP Port (Remote Connection)

Connect to a remote EnOcean transceiver over the network. Use this when your
EnOcean USB stick is connected to a USB-over-IP device (e.g., SMLIGHT SLZB-MR5U
USB-Passthrough, Silex DS-700, or any ser2net-based setup).

Format: `tcp:HOST:PORT` (e.g., `tcp:192.168.1.118:8638`)

When both serial and TCP are configured, **TCP takes priority**.

### Additional Gateways

More transceivers in one app, for example one per floor instead of
repeaters. Each entry has a name and either a serial port or a TCP address
(`tcp:HOST:PORT`, takes priority). The serial port and TCP port above stay
the first gateway; with both empty, the first entry is.

- **Receiving:** every gateway listens, nothing to set. A telegram heard by
  several gateways is processed once. For every device the app keeps when
  and how strongly (dBm) each gateway last heard it: device list (cards and
  table), device details, and the gateway column of its recent telegrams.
- **Sending:** an actuator only listens to the sender ID it was taught, and
  each transceiver sends from its own Base ID range. So the app sends through
  the gateway whose range holds the device's sender ID. Only a sender in no
  range (a chip ID, say) goes through the gateway chosen in the device's
  *Sends through* field (default: the first gateway).
- **Add Device:** the *Gateway* choice on top applies to every way.
  *Automatic* answers a device through it (and says which gateway heard
  the device), *Actuator Teach-In* and *QR Code* pair through it, *Manual
  Entry* (shown below step 1) offers a free sender ID of it.
- **Moving an actuator:** pick the other gateway under *Sends through*,
  click *New sender ID of ...*, save, and teach the actuator in again.
- **Device page:** *Pair with QR code*, *Secure teach-in* and *Test* go
  through the device's gateway.
- Each gateway's Base ID is remembered, so a gateway that is offline when
  the app starts keeps its devices: their commands wait for it. A gateway
  that connects but gives no Base ID is shown in yellow on the dashboard
  (*no transceiver answer*): the address is wrong.
- **Home Assistant:** with *Gateway diagnostics* on, each further gateway
  is a device of its own (*EnOcean Gateway name*: connected, Base ID, last
  telegram). Removing a gateway from the options removes it.
- *Restart services* and *Test connection* cover every gateway.
- **Backups:** gateways are hardware and stay in the app options. A
  device's *Sends through* is saved with it; routing by sender ID works
  after a restore even when the gateways were renamed or reordered.

- After 60 s without sending, the app asks the transceiver for its version.
  This keeps gateways connected that close idle connections, and shows the
  transceiver still answers. Two unanswered requests in a row make the app
  reconnect.
- **`Transport lost ... FIN received` every few minutes:** the gateway closes
  idle connections. The keepalive above should prevent it; if it still
  happens, raise the gateway's idle or inactivity timeout (Symcon EnOcean LAN
  gateway: "Inactivity Timer", 300 s by default).
- A command or energy poll that arrives during a reconnect waits up to 5 s
  for it instead of being dropped.

### MQTT Settings

By default the app automatically connects to the MQTT broker provided by
Home Assistant (the Mosquitto broker app): leave **Host** empty for this.

To use an **external MQTT broker** (e.g. a standalone Mosquitto container on
UNRAID, Synology, or another server), fill in the **Host** field. When a host is
set, the app connects there directly instead of using the HA broker, and the
Port/Username/Password below apply. This also works when you have no MQTT broker
app installed in Home Assistant at all.

| Option | Default | Description |
|--------|---------|-------------|
| **Host** | *(empty)* | External broker hostname/IP. Leave empty to use Home Assistant's MQTT broker |
| **Port** | `1883` | Broker port (used only when Host is set) |
| **Username** | *(empty)* | Broker username (used only when Host is set; leave empty for anonymous) |
| **Password** | *(empty)* | Broker password (used only when Host is set) |
| **Discovery Prefix** | `homeassistant` | MQTT discovery prefix for HA auto-detection |
| **Topic Prefix** | `enoceanmqtt` | Topics are created as `enoceanmqtt/{device}/state` |
| **Client ID** | `enocean_gateway` | Unique MQTT client identifier |

> **Note:** When using an external broker, make sure Home Assistant's own MQTT
> integration points at the **same** broker, otherwise HA won't see the
> discovery messages and no entities will appear.

### Cache Device States

When enabled (default), the app persists the last known state of all devices.
After a restart, these states are republished so that infrequent sensors (like a
Kessel Staufix that only reports every 8-10 hours) don't show as "unavailable".
While the app runs it always keeps the last state in memory, whatever this
option says (a dimmer's last level, a shutter's position); the option only
decides whether it survives a restart.

## Switching from EnOcean MQTT Slim or ChristopheHD enocean-mqtt

Settings → *Switch from another EnOcean app*. The **How it works** button there
shows the same steps. No warranty: make a full Home Assistant backup first.

### Steps

1. Leave the old app running for now.
2. **Add devices.** ChristopheHD is read from `/config/enoceanmqtt.devices`,
   Slim from the running Slim app; either can also be uploaded as a file.
   Check the names and add the ticked devices. Sections marked `ignore` or
   defined only by `model =` are listed as skipped; add those by hand.
3. Stop the old app and turn off *Start on boot*. Only one app can use the
   transceiver.
4. **Find old entities.** The table lists the old app's entities, but only
   for devices that now exist in this app, each with the new entity that
   takes over its entity ID (same device, same value, same type). While Slim
   is still running this step is refused, since Slim would publish them
   again.
5. **Remove.** This clears the old entities' MQTT discovery messages, so Home
   Assistant drops exactly those entities; the Home Assistant device and the
   new entities stay. With *Give the new entities the old entity IDs* ticked
   (the default), the new entities are renamed right after, so automations,
   dashboards and the history carry on.
6. Check actuators (light, switch, cover): type and sender ID may need
   setting.

### Notes in the table

| Note | Meaning | What to do |
|---|---|---|
| *(new entity shown)* | Paired, gets the old ID. | Nothing. |
| no matching new entity | This app has no entity for that value. | Remove it, or keep it if you still need it. |
| new entity has another type, rename by hand | Same value, different type, e.g. a sensor became a binary sensor. Home Assistant cannot rename across types. | Rename by hand (below), then check automations. |
| several candidates, rename by hand | More than one old entity fits. | Rename by hand. |
| the new entity already has this ID | Done in an earlier run. | Remove the old one. |

### Renaming by hand

1. Remove the old entity first, so its ID is free.
2. Settings → Entities, open the new entity, gear icon, *Entity ID*, enter
   the old ID, save.

### Type changes to check

- **Slim door/window contacts (D5-00-01)** were sensors with `0`/`1`. Here
  they are binary sensors with `on` (open) / `off` (closed). Automations that
  compare with `0` or `1` need updating.
- **Contacts and motion sensors** can be flipped per device: open the device,
  tick *Invert binary sensors*. Use it for a contact mounted the other way
  round.

## Troubleshooting

### EnOcean Gateway Not Connecting
- Verify the correct serial port is selected in the app settings
- Check that no other app is using the same serial port
- Try unplugging and reconnecting the USB transceiver

### Devices Not Appearing in Home Assistant
- Check that MQTT is connected (green badge in the Web UI)
- Verify the MQTT discovery prefix matches your HA config (default: `homeassistant`)
- Check the app log for errors

### Dimmer Turns On at 100 %
- A dimmer that is off keeps reporting the level it was last on at, so a
  plain "turn on" (dashboard toggle, voice, automation without brightness)
  returns to that level, also after a Home Assistant restart. Up to 1.8.4
  a dimmer that was off during the restart came back at 100 %.
- A dimmer that was already off when you updated has no level stored yet.
  Switch it on and off once; from then on it keeps its level.

### Teach-In Not Working
- Make sure the EnOcean gateway shows "connected" (green status)
- Press the teach-in button firmly on your device
- Some devices require multiple presses or holding the button

### Eltako 61 Series (FSR61, FUD61, FSB61, OPUS 561.164)
- Teach-in: upper rotary switch to **LRN**, not CLR. On CLR the actuator
  deletes every sensor it hears.
- In LRN it learns the next telegram it hears, from any sender. Pause
  automations that switch other Eltako devices while teaching in.
- No state in Home Assistant: the confirmation telegrams are off from the
  factory. Upper switch to CLR, then within 10 s the lower switch 3 times to
  the **left** stop and back; this toggles them. 3 times to the right
  deletes every learned sensor.
- FSB61: use GS2 or GS3 on the lower switch. GS4 and GR are static (the
  motor runs only while the button is held), so a tap from the app moves the
  shutter only briefly. The OPUS 561.164 is a rebranded FSB61NP.

### Eltako 62 Series (FJ62, FSB62, FL62)
These actuators have no learn positions, only learn mode on and off. The number
of telegrams they receive decides which kind of sender is learned, so "Send
Teach-In" has to be clicked several times in a row:

| Sender type | Clicks |
|---|---|
| Universal pushbutton | 3 |
| Directional pushbutton (use this for a cover) | 4 |
| Central control up | 5 |
| Central control down | 6 |

### Eltako Series 14 (FSR14, FSB14 on a FAM14)
- One device in this app per channel, each with its own sender offset: an
  FSR14-4x is four devices.
- The channels have no printed radio ID. Connect PCT14 to the FAM14,
  refresh the device list: it shows each channel's ID. Use it as *Actuator
  Address*. Disconnect PCT14 afterwards.
- No state in Home Assistant: the FAM14 sends confirmation telegrams only
  with its top rotary switch on 2, 4 or 5.

### Eltako Shutter Actuators (FJ62, FSB)
- Open and close are short rocker taps, and so is stop: a tap while the shutter
  runs interrupts it. The same tap on a shutter that stands still starts it,
  as on a wall switch, so the app does not send Stop when the actuator's last
  report (end position or run time) says it has stopped. Without such a report
  Stop is sent, because stopping a moving shutter matters more. A second
  Stop within 2 s of the first is not sent until the actuator has answered
  the first, since it would be taken as a new tap and restart the shutter.
- With **Position control** (GFVS teach-in, see below) Stop is a real stop
  command and never starts the shutter. The newer FSB61NP (manual
  30200430) takes the same GFVS teach-in telegram (`0xFFF80D80`); the older
  one (manual 30200420) has no GFVS and stays on the rocker path.
- Up is the top half of the rocker, down the bottom one, the way Eltako wires a
  directional pushbutton. If your shutter runs the wrong way, tick **Reverse
  direction** on the device. Covers that existed before 1.8.1 have that box
  ticked automatically, so the update leaves them running exactly as they were;
  untick it if the shutter has been running the wrong way round.
- These actuators report themselves: an end position, the start of a run, and
  the time they actually ran. The add-on turns that into open/closed without
  any further configuration.
- Set **Travel time (s)** on the device to get a position as well. It is the
  number of seconds for a full run, and the position is synchronised whenever
  the shutter reaches an end position. The position is read-only for now.


### Rocker Switches in Automations (F6-02-01, F6-02-02)

- Each rocker gets a *Button* event entity and device triggers (from 1.8.6)
- Per button (AI, AO, BI, BO): pressed, released, long pressed (held 0.6 s), released after long press
- Automation: trigger *Device*, pick the rocker, pick e.g. *"Button AO" pressed*
- Topic `enoceanmqtt/<device>/event`, not retained, so a restart fires nothing
- Not for an actuator taught in as F6 (light/switch/cover), its rocker telegrams are confirmations

### Smoke Detectors (F6-05-02)

- Entities *Smoke* and *Battery Low* (from 1.8.6)
- A battery-low telegram leaves *Smoke* as it was
- Not yet confirmed on real hardware: please report in issue #58

### Heating Actuators (Eltako F4H12, A5-10-06)

Confirmed on a real F4H12 behind a FAM12: teach-in, opening and closing the
valve, and recovery from the fault operation.

- The actuator compares set point and room temperature itself. The app takes
  the place of the room temperature controller and sends both.
- One device in this app per channel, each with its own sender offset.
- Teach-in: choose the channel with the actuator's lower rotary switch, turn
  the middle one to LRN, then **Add Device > Teach In Actuator**, type
  *Heating*, address empty, **Send Teach-In**. The actuator's LED goes out. A
  controller already learned on that channel is replaced.
- **Save device**, then choose any Home Assistant temperature sensor under
  *Room temperature from*.
- In Home Assistant it is a thermostat (climate) with heat and off, 8 to
  30 °C. Off sends 8 °C, the actuator's frost protection.
- The app sends on every change and at least every 10 minutes. *Last Sent*
  shows when.
- Without a room temperature nothing is sent. After one hour without a
  telegram the actuator switches to its fault operation and heats in fixed
  intervals.
- A sensor that dies but keeps its last value is not noticed. For an EnOcean
  sensor tick *Report as unavailable when the device goes silent* on that
  device.
- By hand: `mqtt.publish` to `enoceanmqtt/<device>/set` with a temperature,
  `heat` or `off`.

### Radiator Valves (A5-20-01, e.g. Micropelt MVA004 / SAM)
- The valve only listens for about a second after it transmits, so the app
  answers every telegram from it at once. A value you set in Home Assistant is
  stored and goes out with the next answer, after at most one radio interval
  (10 s in the first minutes after a reset, then every few minutes).
- Pairing: start **Teach-In** in the app, then press the valve's button for
  5 s. The app answers the valve's request (green flash) and fills in the
  Sender ID; save the device with it. A valve that is already set up is
  answered too, with the Sender ID it has.
- Entities: **Valve Setpoint** (0-100 %), **Target Temperature** (0-40 °C),
  **Control Mode** (valve / temperature) and **Summer Mode**. Setting the
  setpoint or the temperature switches the mode to match. Until you set
  anything the valve regulates itself to 21 °C.
- **Command Pending** is on while a value you set waits for the valve's next
  telegram, and goes off once the valve has been answered with it. **Last
  Answer** shows when the valve was last answered.
- The valve uses its own temperature sensor. Summer mode makes it report only
  every few hours.


### Radiator Valves A5-20-04 and A5-20-06

Paired and controlled like A5-20-01 above. A5-20-04 is confirmed with the
HORA SmartDrive MX; A5-20-06 is not yet confirmed on a real valve. Leave the
type at Sensor: a valve has no light, switch or cover role, and the app
ignores one.

- **A5-20-04**: Target Temperature 10-30 °C, Valve Setpoint, Control Mode;
  no Summer Mode. Feed temperature, local set point, failure code, battery
  and button lock as sensors.
- **A5-20-06** (e.g. Micropelt MVA-005): Target Temperature 0-40 °C in
  0.5 °C steps, Summer Mode. Window open, actuator obstructed, battery and
  radio status as sensors.

### Multi-Sensors D2-14-30 and D2-14-41

Added with Manual Entry. D2-14-30 reports smoke, temperature, humidity,
comfort and air analysis plus maintenance flags; D2-14-41 temperature,
humidity, illuminance, a contact and acceleration. Not yet confirmed on real
hardware.

### Ventilation Units D2-50 (Heat Recovery)

Paired with interactive teach-in. The unit gets a **Ventilation Mode** select
(off, level 1-4, automatic, on demand, supply air only, exhaust air only)
and a **Request Status** button; temperatures, air flows, fan speeds, filter
maintenance, heaters and bypass as sensors. A temperature the unit has no
sensor for (sent as -64 °C) shows as unknown. Not yet confirmed on a real unit.

### Secure Devices (Encrypted Telegrams)

Devices that send encrypted telegrams (VAES with CMAC and rolling code) work
after their secure teach-in: create the device with its profile, or start
Teach-In, then trigger the secure teach-in on the device. The key stays in
the app's data folder and is deleted with the device. Backups and exports
include the keys, so a restored secure device works without a new teach-in:
keep backups private. No pre-shared key. Secure PTM
210/215 rocker switches are added as F6-02-01 (or F6-02-02) and then report
their buttons like an unencrypted rocker.

**Encrypted sending** (on the device page, needs a sender ID) is for devices
that require encrypted commands. Put the device into pairing mode and press
*Send key*; from then on every command addressed to it is encrypted. The
device does not confirm the key: if it ignores commands afterwards, press
*Stop*. After restoring an old backup, send the key again. Commands longer
than 5 data bytes cannot be encrypted. Tested with simulated telegrams only.

### More Sensor Profiles

Since 1.8.7 these profiles have entities in Home Assistant: A5-04-04,
A5-06-02, A5-09-0C (VOC), A5-10-03/05/10/12 (room units), A5-12-00 (counter),
A5-13-01 to 06 (weather stations, use A5-13-01), A5-30-04, D2-03-0A (push
button), D2-06-01 (window sensor), F6-04-01 (key card), F6-05-01 (water leak).
The buttons of D2-03-0A and D2-06-01 are events and device triggers.

### OPUS BRiDGE and Other QR Code Pairing

**Add Device, QR Code** is the quickest way: enter a name and the text of the
QR label, optionally the type and room. The app reads the address from the
label, uses the transceiver's Base ID as sender, pairs the device and adds it
with the profile the device reports. If pairing fails, nothing is added.


Some actuators, such as OPUS BRiDGE, are not paired with a button but through
the security code on their QR label (Remote Commissioning). Create the device
with its address, profile (e.g. D2-01-03), role and a free sender ID, then
open it and use **Pair with QR code**: enter the text of the QR code. The app
writes its sender ID into the device's link table next to the wall switches
it already has, which stay. The commands are handed to the transceiver as
remote management packets, so a USB300 or TCM310 builds the radio telegrams
itself; a transceiver or gateway that cannot do that gets telegrams built by
the app. The entry uses the profile the device reports about itself; if it
differs from the one you configured, the result shows it and you can change
the profile. Use the transceiver's Base ID as the sender ID. Confirmed on an
OPUS 563.010; other devices are still experimental. Never post the QR code or
its security code publicly, it unlocks the device.

### Automation Blueprints

Under **Settings, Automation Blueprints** the app offers ready-made
automations for devices you have: a rocker controls a light (tap on/off, hold
to dim), a smoke alarm notification, a window that pauses heating. A
blueprint is installed in Home Assistant only when you press Install, so no
unused blueprints pile up. Create an automation from it in Home Assistant
under Settings, Automations, Blueprints.

### Relays and Dimmers on D2-01 as a Light
- Set up as **Light**, a D2-01 module shows a brightness slider only if its
  type can dim: D2-01-02, 03, 04, 05, 09 and 16. A relay such as the NodOn
  SIN-2-2-01 (D2-01-12) is an on/off light.

### Pilot Wire Heating Modules (D2-01-0C, e.g. NodOn SIN-2-FP-21)
- Pair the module with **Teach-In**; it needs a Sender ID, which the teach-in
  fills in.
- **Pilot Wire Mode** sets Off, Comfort, Eco, Anti-freeze, Comfort-1 or
  Comfort-2. A mode chosen at the module's own button is shown as well.
- **Power** (W) and **Energy** (kWh) are read from the module after every
  mode change and every five minutes; the module does not send them by
  itself. Energy works with the Home Assistant energy dashboard.

### Metering Modules (D2-01-08, 09, 0B, 0C, 0E, e.g. NodOn Micro Smart Plug)
- **Power** (W) and **Energy** (kWh) appear next to the switch.
- Power arrives whenever the module reports it. Energy is asked for every
  five minutes, which needs the device's Sender ID (filled in by the
  teach-in).
- A reading that cannot be right (energy lower than before or rising faster
  than 4 kW allows, power above 4000 W) is held back and asked for again.
  It is published only when a second reading confirms it, so a corrupted
  radio telegram never reaches the energy dashboard, while a reset or a
  replaced plug still shows its new count. The log says "implausible, held
  back" or "confirmed by a second reading".

## AI Assistants

An AI assistant connected to Home Assistant through an MCP server that can
call app APIs (e.g. ha-mcp) can read a setup guide from the running app at
`/api/ai/guide`: the steps to add and teach in devices and the pitfalls of
specific devices. It is told to ask you before changing anything.

## Support

- Report issues on [GitHub](https://github.com/ESDN83/HA_enoceanmqtt-addon-ui/issues)
- Check logs in Home Assistant: Settings > Apps > EnOcean MQTT UI > Log
