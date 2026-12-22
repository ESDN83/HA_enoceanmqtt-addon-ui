# EnOcean MQTT UI: guide for AI assistants

You are helping a user set up EnOcean devices with this Home Assistant app.
This guide is what the maintainers learned from real devices and forum
reports. Prefer it over general EnOcean knowledge: several devices behave
differently from what the EEP specification suggests.

## Ground rules

- Ask the user before every write (create, change or delete a device,
  teach-in, restore, restart). Show what you will send.
- Never delete devices or Home Assistant entities the user did not name.
  Devices of an old EnOcean app that are not configured here are the user's
  to remove (Settings, Devices, the device, menu, Delete).
- One app per transceiver. If another EnOcean app or integration runs on the
  same stick, stop it first.
- Field names are the ones of the API, profiles are written `RORG-FUNC-TYPE`
  in hex, e.g. `A5-20-01`.

## How to reach the app

The app runs behind Home Assistant Ingress. With an MCP server that can call
add-on APIs (e.g. ha-mcp `ha_manage_addon` in proxy mode), use the slug from
the add-on list (`..._enocean-mqtt-ui`, beta `..._enocean-mqtt-ui-beta`):

- `GET /api/ai/guide` this guide
- `GET /api/help/devices` known devices: profile, which way to add them,
  teach-in steps, where the ID is, pitfalls, and `source` (who confirmed it
  or where the data comes from). Check it first for the user's
  device
- `GET /openapi.json` every endpoint with its fields
- `GET /health` MQTT and transceiver connected, device and profile count
- `GET /api/gateway/info` base ID of the transceiver; `gateways` lists every
  gateway (name, port, connected, base ID) when several are configured
- `GET /api/devices` configured devices (`?include=state` adds
  `_last_seen`, `_state`, `_available`), `GET /api/devices/{name}` one
- `GET /api/gateway/unknown-devices` senders heard but not configured
  (address, RORG, signal, count)
- `GET /api/gateway/recent-telegrams?limit=50` raw and decoded telegrams
- `GET /api/eep/{eep_id}` a profile's fields, `GET /api/eep/search/{query}`
- `POST /api/devices`, `PUT /api/devices/{name}`, `DELETE /api/devices/{name}`

Without such access, guide the user through the web UI (sidebar entry
*EnOcean MQTT UI*): Add Device, Teach-In, Devices, Settings.

Home Assistant entities appear through MQTT discovery as soon as a device is
saved. State topic `enoceanmqtt/<device name>/state`, commands on
`enoceanmqtt/<device name>/set`.

## Adding a device

1. Check `/health`: MQTT and the transceiver must be connected.
2. Sensors (temperature, contacts, handles, motion, rocker switches): press
   the device's learn button or the rocker, then read
   `/api/gateway/unknown-devices`. Its address is the sender ID there, the
   RORG narrows the profile. A 4BS teach-in (`is_teach_in` in recent
   telegrams) names FUNC and TYPE; the web UI's Teach-In shows them. For
   anything else ask the user for the product and look the profile up
   (`/api/eep/search/...`); do not guess.
3. Create it: `POST /api/devices` with `name`, `address` (`0x` + 8 hex),
   `rorg`, `func`, `type` (hex, e.g. `A5`, `20`, `01`), optional `room`,
   `manufacturer`, `model` (hardware type), `description`.
4. Actuators (something that is switched or moved) also need
   `actuator_type` (`switch`, `light`, `cover`, `climate`) and a `sender_id`: the
   gateway base ID plus an offset, one offset per actuator. The actuator has
   to learn that sender, see teach-in below.
5. Device names are a key and an MQTT topic, and the base of the entity ID
   of a new entity (`default_entity_id`). No `/`, `#`, `+`. The name has to be
   unique, so it often carries the room. `description`, if set, is the name
   shown in Home Assistant: name `woonkamer_spots`, description `Spots` gives
   `light.woonkamer_spots`, shown as Spots. `room` is sent as
   `suggested_area`, which Home Assistant only uses when it creates the
   device, and it creates the area if there is none of that name:
   `GET /api/system/ha-areas` lists the existing ones. An entity ID never
   changes after creation, not on a rename in the app either: rename it in
   Home Assistant if the old one is unwanted. `model` is shown as the model in
   Home Assistant, then with the profile as `model_id`; empty shows the profile.
   The address is the serial number.
6. One address, sender, profile and channel is one device. A second device
   with the same four is refused (400): both would claim the same entities.

Interactive teach-in (web UI, Start Teach-In) detects 4BS and 1BS teach-in
telegrams and D2 modules (UTE). Rocker switches and F6 window handles send no
teach-in and are never detected there: they are added with Manual Entry, the
ID taken from the telegram list after one press.

A backup restore or a config import replaces the device list with the one in
the file; devices that are not in it are gone. The response lists devices that
share address, sender, profile and channel under `details.duplicates`, and the
log warns at every start while they exist: delete all but one of each group.
Devices the restore or import removed also leave Home Assistant: their discovery
configs are cleared, unless a remaining device publishes the same unique ID.

## Teach-in of actuators

- **Interactive teach-in** (web UI, Teach-In): the app listens and answers
  bidirectional requests itself (radiator valves, D2 modules with UTE). It
  fills in the sender ID: the device's own if it has one, else the lowest
  gateway offset no device uses. This is the reliable path; point users to
  it.
- **Sending a teach-in** to an actuator in learn mode:
  `POST /api/gateway/teach-in-actuator` with `destination`, `sender_offset`,
  `actuator_type` (`switch`/`cover` send a rocker, `light` sends A5-38-08,
  `cover_gfvs` the Eltako position path, `climate` one A5-10-06 telegram as
  a room controller). The actuator must be in learn mode
  first; the user does that at the device. With several gateways add
  `gateway` (its name, empty = the first): the sender comes from that
  gateway's Base ID range and the actuator then belongs to it.
- **Several gateways** (option `gateways`, ADR-0057): every gateway
  receives. Commands go through the gateway whose Base ID range holds the
  device's sender ID; only a sender in no range uses the device field
  `gateway` (gateway name, empty = first). To move an actuator: new sender
  ID from the other gateway's range, then teach it in again. The same
  telegram heard twice within 300 ms is processed once.
  `GET /api/devices?include=state` and `GET /api/devices/<name>` carry
  `_heard: {gateway: [epoch, dBm]}` (last telegram per gateway, kept in
  `/data/gateway_heard.json`); recent telegrams carry `gateway`. The teach-in
  websocket takes `?gateway=<name>` (the answer goes through it; without it,
  through the gateway that heard the device) and its messages carry
  `gateway` (which one heard it). `recom-add` takes `gateway`; recom-pair,
  secure teach-in and test-actuator use the device's gateway. With
  `gateway_diagnostics` each further gateway is its own HA device
  (`enocean_gateway_connected_<name>`, `..._base_id_<name>`,
  `..._last_telegram_<name>`). Base IDs are remembered in
  `/data/gateway_base_ids.json`, so an offline gateway keeps its devices.
  A gateway shown connected without a Base ID is a wrong address. Never
  tell users to remove `serial_port` or `tcp_port`: they remain the first
  gateway.
- **Eltako 61 series (FSR61, FUD61, FSB61, OPUS 561.164)**: upper dial to
  LRN, never CLR (on CLR the actuator deletes every sensor it hears). In LRN
  it learns the next telegram it hears, from any sender: tell the user to
  pause automations that switch other Eltako devices during the teach-in.
- **No state from an Eltako 61 actuator**: confirmation telegrams are off
  from the factory. Upper dial to CLR, then within 10 s the lower dial 3
  times to the left stop and back toggles them. 3 times to the right
  deletes every learned sensor: say the direction explicitly.
- **FSB61 lower dial**: GS2 or GS3. GS4 and GR are static (the motor runs
  only while the button is held), so a tap moves the shutter a fraction of
  a second; a `press_time` on the device helps if static mode is wanted.
- **Eltako 62 series (FJ62, FSB62, FL62)** have no learn positions. The
  number of teach-in telegrams decides what is learned: 3 universal
  pushbutton, 4 directional pushbutton (use for covers), 5 central up, 6
  central down. Send them in a row within the learn window.
- After a successful send the web UI offers *Save device*, with address,
  sender ID, actuator type and profile filled in. Over the API: create the
  device with `POST /api/devices` and the `sender_id` from the teach-in
  response.
- The actuator address is the ID the actuator sends its state from. The
  teach-in itself works with any address; the address links the actuator's
  confirmations to its entity.
- **Eltako Series 14 (FSR14, FSB14) behind a FAM14**: one device per
  channel, each with its own sender offset. The channel IDs have no label:
  PCT14 shows the base ID and every channel's ID (device list, refresh). No
  state in Home Assistant means the FAM14's top rotary switch is not on 2, 4
  or 5 (only those send confirmation telegrams). Disconnect PCT14 afterwards;
  while connected, the FAM14 executes no radio commands.
- Eltako actuators react to a sender ID whatever the destination, so two
  actuators must never share one sender offset. D2 two-channel modules are
  the exception (below).

## Device families and their pitfalls

### Rocker switches and window handles (F6)
- Rocker: `F6-02-01`. Window handles: `F6-10-00` (Window Handle) or
  `A5-14-09` / `A5-14-0A` (entity *Handle*: closed, tilted, open).
- A rocker (`F6-02-01` / `F6-02-02`, no `actuator_type`) has a *Button*
  event entity and device triggers: per button (AI, AO, BI, BO) `press`,
  `release`, `long_press` (held 0.6 s, fires while held) and `long_release`.
  Build automations on these, not on the *Button AI..BO* binary sensors.
  Events go to `enoceanmqtt/<device>/event` (not retained), payload
  `{"event_type": "AO_press", "button": "AO", "action": "press"}`.
- An F6 actuator (Eltako relay) confirms its state with a rocker telegram:
  BO/AO on, BI/AI off. If the state shows the opposite, tick *Invert
  reported state* on the device, do not change the profile.

### Smoke detectors (F6-05-02)
- Entities *Smoke* (on = alarm) and *Battery Low*. A battery-low telegram
  leaves *Smoke* unchanged. Not yet confirmed on real hardware (#58).

### Contacts and motion (D5, A5-07, A5-08)
- `D5-00-01` binary sensor: on = open. A contact mounted the other way
  round: tick *Invert* on the device.
- Motion sensors show occupancy from PIRS.

### Switches and dimmers
- Relay on F6: `actuator_type: switch` or `light` (no brightness).
- Dimmer: `A5-38-08` with `actuator_type: light` (brightness works).
- D2-01 with `actuator_type: light`: brightness only for the types that
  can dim (02, 03, 04, 05, 09, 16). Any other type (e.g. D2-01-12 relay)
  is an on/off light without a slider. ADR-0050.
  Eltako dimmers behind a FAM14 (FUD14) confirm with a rocker telegram
  without the level; the app keeps the last brightness.
- A light that is off keeps its last level in `brightness` (SW / EDIM show
  the real output). Home Assistant then turns it back on at that level,
  also after a Home Assistant restart. A dimmer that was already off
  before the update to 1.8.5 needs one on/off cycle to store its level.
- The commanded state is shown at once; the actuator's confirmation
  overwrites it.

### Covers
- **Eltako FJ62 / FSB**: profile `A5-3F-7F` or `F6-02-01`,
  `actuator_type: cover`. Open, close and stop are short taps; a tap on a
  shutter that stands still starts it, so the app skips Stop when the
  actuator's last report since the last command says it stopped (and sends
  it otherwise). A second Stop within 2 s of an unanswered one is skipped
  too (a double tap restarts the shutter). With `position_control` (GFVS, `0xFFF80D80`) Stop is a
  real stop command. Only the newer FSB61NP (manual 30200430) takes GFVS;
  the older one (manual 30200420) has none: ask which manual the user has
  before suggesting it. They report end
  positions and run times; set `travel_time` (seconds for a full run) to get
  a position. Wrong direction: tick *Reverse direction* (`invert`).
- Driving to a position needs a second teach-in (`cover_gfvs`) and
  `position_control: true`. Without it only open, close, stop work.
- Covers that only move on a long press (e.g. Flextron ALADIN): set
  `press_time` in ms, about 2500.
- **D2-05** blinds (e.g. NodOn roller shutter module): paired with
  interactive teach-in (UTE), position by VLD command.

### D2-01 switch and metering modules (e.g. NodOn)
- Paired with interactive teach-in (UTE). Use the exact type the module
  announces (e.g. `D2-01-12`).
- **Two-channel modules** (`D2-01-11`, `D2-01-12`): one device per output,
  same `address` and `sender_id`, `channel` 0 and 1. The wizard offers the
  second channel after saving the first. When only one channel exists, the
  device list and the device page offer *Add channel 1/2*: it POSTs a copy of
  the device to `/api/devices` with the other `channel` and the name plus
  ` CH1`/` CH2` (cut to 64 characters), without the description, which names
  the channel's entity. In Home Assistant they are one
  device, named manufacturer plus `model` (or the profile when `model` is
  empty), with one entity per channel named after its `description`.
- Rocker telegrams are not used as state for D2 devices; they report state
  in their own telegram.

### Metering D2-01 modules (08, 09, 0B, 0C, 0E, e.g. NodOn Micro Smart Plug)
- They get *Power* (W) and *Energy* (kWh) next to the switch: from the
  module's own reports and from a query every five minutes (CMD 6).
- The query needs a `sender_id`. A plug that shows power but no energy has
  none: interactive teach-in fills it in.
- They report energy only when asked by default; the app does not change
  that setting (CMD 5).
- Implausible readings (energy falling or rising faster than 4 kW, power
  above 4000 W) are held back and queried again; only a confirmed second
  reading is published. A counter reset or replaced module therefore shows
  up after a second reading, not at once. Log: "implausible, held back",
  "confirmed by a second reading".

### Heating actuators, the app as room controller (Eltako F4H12, not confirmed on hardware)
- Profile `A5-10-06` with `actuator_type: climate`, one device per channel,
  each with its own sender ID. An F4H12 has no radio address: use the sender
  ID as `address` too.
- `temperature_entity` is required: a Home Assistant sensor with the room
  temperature. `GET /api/system/ha-temperature-sensors` lists candidates.
- Teach-in: `actuator_type: climate`, `destination: 0xFFFFFFFF`. One telegram
  per channel; `teach-in-repeat` refuses it on purpose, a repeat could be
  learned into the next channel.
- Home Assistant gets a climate entity (heat, off, 8 to 30 °C) and *Last
  Sent*. Off sends 8 °C, the actuator's frost protection.
- Sent on every command, on a change of 0.3 K and at least every 10 minutes.
  Without a room temperature nothing is sent; after one hour the actuator
  goes into fault operation. *Last Sent* standing still: check the sensor
  and the log lines `Room controller <name>`.
- A sensor stuck at its last value is not detected: give it an availability
  timeout.
- MQTT by hand: `<prefix>/<device>/set` takes a temperature, `heat` or `off`.
- A plain A5-10-06 room panel is a sensor, leave its role empty.

### Radiator valves (A5-20-01, Micropelt MVA004 / SAM)
- The valve listens only about one second after it transmits. The app
  answers every valve telegram at once with the values set in Home
  Assistant. A change goes out with the next answer: 10 s in the first
  minutes after a reset, then every few minutes. This is not a fault.
- Pairing: start interactive teach-in, then hold the valve button for 5 s.
  The app answers and stores the sender ID. Save the device.
- Entities: Valve Setpoint (0-100 %), Target Temperature (0-40 °C),
  Control Mode, Summer Mode, Command Pending, Last Answer. Until something
  is set the valve regulates to 21 °C.
- *Command Pending* on means the valve has not been answered with the new
  value yet. Wait one radio interval before suspecting a problem.

### Radiator valves A5-20-04 and A5-20-06 (since 1.8.7; A5-20-04 confirmed with HORA SmartDrive MX)
- Paired and answered like A5-20-01: interactive teach-in, the valve's
  teach-in query is answered and the sender ID stored.
- A valve has no role: `actuator_type` is stored empty for A5-20-01/04/06
  and ignored in discovery (since 1.8.7; a role set before hid all
  valve entities, #60). Entities missing after teach-in with a version before 1.8.7:
  delete the device and teach it in again.
- A5-20-04: Target Temperature 10-30 °C, no Summer Mode. Entities Valve
  Position, Temperature, Feed Temperature, Local Set Point, Failure, Failure
  Code, Battery Low, Button Lock.
- A5-20-06: Target Temperature 0-40 °C in 0.5 °C steps, Summer Mode.
  Entities Valve Position, Temperature or Feed Temperature (whichever the
  valve reports), Local Offset or Local Set Point, Window Open, Actuator
  Obstructed, Battery Low, Energy Input, Radio Errors, Weak Radio Signal.

### Multi-sensors D2-14-30 and D2-14-41 (since 1.8.7, not confirmed on hardware)
- Sensors only, added with Manual Entry. D2-14-30: Smoke, Temperature,
  Humidity, Comfort, Air Analysis, Battery Low and maintenance flags.
  D2-14-41: Temperature, Humidity, Illuminance, Contact, acceleration.

### Ventilation units D2-50-00/01/10/11 (since 1.8.7, not confirmed on hardware)
- Paired with interactive teach-in (UTE), it needs the sender ID it was
  paired with. *Ventilation Mode* (off, level 1-4, automatic, on demand,
  supply air only, exhaust air only) and *Request Status*; all other values
  as sensors, from the basic and the extended status.
- A temperature sent as -64 °C (raw 0, the unit has no such sensor) is
  unknown in HA, for all four: outdoor, supply, indoor, exhaust (since
  1.8.8-beta1; before, outdoor and supply showed -64 °C).

### Profiles with entities since 1.8.7 (not confirmed on hardware)
- A5-04-04, A5-06-02, A5-09-0C, A5-10-03/05/10/12, A5-12-00, A5-13-01 to 06,
  A5-30-04, D2-03-0A, D2-06-01, F6-04-01, F6-05-01: sensors, Manual Entry.
- A5-13 weather stations send several layouts from one address: configure
  A5-13-01, it has all entities.
- D2-03-0A and D2-06-01 publish button events on `<device>/event` and device
  triggers, as rockers do. ADR-0055.

### Secure devices (VAES, since 1.8.7)
- Create the device with its profile first, or start interactive teach-in,
  then trigger the device's secure teach-in. The key is stored, then every
  secure telegram is verified (CMAC, rolling code) and decrypted. No
  pre-shared key. Telegrams that fail the check are dropped
  with a warning. Deleting the device deletes the key. Two- and
  three-telegram teach-ins are understood. Backups and exports
  carry the keys (`secure_devices.yaml`); a restore keeps a key the app
  already has for that address and drops keys of devices it removed.
- Sending (since 1.8.7, simulated only, no hardware confirmation):
  off until the app has sent the device a key. Device page, *Encrypted
  sending*, or `POST /api/gateway/secure-teach-in/<device name>` with
  `{"telegrams": 3}` (addressed) or 2 (broadcast), while the device is in
  pairing mode. Needs a sender ID. Then every A5/D2 telegram addressed to it
  goes out as RORG 31. `GET` on the same path shows `receives` and `sends`,
  `DELETE` goes back to unencrypted. The teach-in itself is not acknowledged:
  if the device ignores commands afterwards, `DELETE`. Commands over 5 data
  bytes are refused (no chaining), so D2-50 modes and D2-33-00 heaters are
  not supported. Broadcast commands (Eltako dimmers, F6) are never
  encrypted. After restoring an old backup, send the key again. ADR-0056.
- Secure PTM 210/215 rocker switches (configured as F6-02-01/02): their
  decrypted data is a D2-03-00 code, translated to the F6 byte, so buttons
  and rocker events work as with a plain rocker (since 1.8.7, #62,
  ADR-0054). Before, every press decoded as a release.

### Remote Commissioning, QR code pairing (OPUS BRiDGE, since 1.8.7, experimental)
- For actuators that pair through their QR label instead of a button. Create
  the device (address, D2 profile, role, a free sender ID), then on its page
  *Pair with QR code*: `POST /api/gateway/recom-pair/<device name>` with
  `{"qr": "<label text>"}`. The app unlocks the device with the label's
  security code, writes its sender ID at the next free index of the inbound
  link table (learned wall switches stay) and locks it again.
- Since 1.8.7 the commands go to the transceiver as ESP3 remote
  management packets (type 7), which the USB300/TCM310 turns into radio
  telegrams. The log says `ReCom ...: commands sent as ESP3 remote
  management` or `... as SYS_EX telegrams` (fallback when the transceiver or
  gateway answers RET_NOT_SUPPORTED or not at all). `no answer to function
  0x006` with no RX line in between means the device sent nothing back:
  check range (does a telegram from its address arrive?), the full QR text,
  and the transceiver type. ADR-0051.
- The link table entry uses the EEP the device reports in its ping answer,
  not the configured profile (a 563.010 reports D2-01-01 and refuses
  D2-01-00). The result lists it as `device_eep`; a different configured
  profile is logged as a warning. Some devices do not acknowledge the final
  apply step; the pairing still counts. ADR-0052.
- Confirmed on real OPUS 563.010 and 563.076 (USB310, Base ID as sender).
- Add Device, *QR Code* does it in one step: `POST /api/gateway/recom-add`
  with `{"name": "...", "qr": "<label text>", "actuator_type": "", "room": "", "gateway": ""}`.
  Address from the label, sender = Base ID of `gateway` (empty: the first), profile from the ping answer,
  role from the profile when empty (dimming D2-01 light, other D2-01
  switch, D2-05 cover). Nothing is created when pairing fails; an address
  that is already configured is refused (use the device page). ADR-0053.
- Never ask the user to paste the QR code or security code into a chat or a
  public post. It unlocks the device.

### Pilot wire heating modules (D2-01-0C, NodOn SIN-2-FP-21)
- Paired with interactive teach-in, it needs a sender ID.
- Entity *Pilot Wire Mode*: Off, Comfort, Eco, Anti-freeze, Comfort-1,
  Comfort-2. No separate on/off switch.
- Power (W) and Energy (kWh) are queried after every mode change and every
  five minutes; the module does not send them by itself.

## Automation blueprints
- `GET /api/system/blueprints` lists the blueprints that fit configured
  devices (rocker to light, smoke alarm notification, window pauses
  heating); `POST /api/system/blueprints/<id>/install` saves one in Home
  Assistant. Nothing is installed without that call: an unused blueprint is
  a problem report in Spook. An installed blueprint is not overwritten.

## Moving from EnOcean MQTT Slim or ChristopheHD enocean-mqtt

Web UI, Settings, *Switch from another EnOcean app*. Steps: full Home
Assistant backup, add devices from the old list, stop the old app and turn
off its start on boot, find old entities, remove them with *Give the new
entities the old entity IDs* ticked. Automations keep working. Entities whose
type changed (e.g. Slim contacts were sensors with 0/1, now binary sensors
on/off) must be renamed by hand and their automations checked.

## Diagnosing

- Nothing arrives: `/health`, then `/api/gateway/recent-telegrams`. No
  telegrams at all means transceiver, port or another app on the stick.
- Telegrams arrive but no entity: is the address configured, and is the
  profile right (`/api/gateway/unknown-devices` shows unconfigured senders)?
- Wrong values: compare the decoded fields in recent telegrams with
  `GET /api/eep/{eep_id}`. A wrong profile is the usual cause.
- An actuator does not react: sender ID set, actuator taught to that
  sender, no other device on the same offset, then the app log.
- TCP gateway drops (`Transport lost ... FIN received` at a fixed
  interval): the gateway's idle timeout. The app sends CO_RD_VERSION after
  60 s without transmitting; if drops continue, the user raises the
  gateway's timeout (Symcon LAN gateway "Inactivity Timer", default 300 s).
- Senders in the base ID range (base ID + 0..127) of any configured
  gateway are the app's own telegrams repeated back or overheard; they are logged at debug only and
  never listed as unknown devices.
- Always quote what you found to the user before suggesting a change.

## Debugging

1. **Read the app log.** With ha-mcp: `ha_get_logs(source="supervisor",
   slug=<app slug>)`, use `search` to filter by device name or address.
   Without it: Home Assistant, Settings, Apps, EnOcean MQTT UI, Log.
2. **Turn on debug logging** when the log does not show the problem: app
   option `log_level: debug` (Configuration tab, or ha-mcp
   `ha_manage_addon(slug=..., options={"log_level": "debug"})`), then
   restart the app. Ask the user first; set it back to `info` afterwards.
   The debug log shows every telegram received (RX) and sent (TX) with its
   data bytes, and every MQTT message.
3. **Reproduce once** (press the button, send the command, wait for one
   radio interval for valves) and read the log around that time.
4. **Look at the telegrams**: `GET /api/gateway/recent-telegrams` gives
   sender, RORG, raw data, the profile used and the decoded fields.
5. **Gateway state in Home Assistant**: app option `gateway_diagnostics:
   true` adds an *EnOcean Gateway* device (transceiver connected, base ID,
   last telegram, send queue).
6. The web UI shows the same telegrams live (Dashboard) and lets the user
   send a test command to an actuator (Devices).

## Source and reporting issues

- Source code, documentation and decision records:
  https://github.com/ESDN83/HA_enoceanmqtt-addon-ui (DOCS.md is the user
  documentation, `docs/adr/` explains why devices are handled as they are).
- Report bugs and missing devices at
  https://github.com/ESDN83/HA_enoceanmqtt-addon-ui/issues, or in the Home
  Assistant community forum thread of the app.
- A useful report has: the app version (stable or beta), the device's
  manufacturer, product name and profile, what was expected and what
  happened, and the debug log lines around one occurrence (RX/TX telegrams
  with data bytes). For a device that does not decode, the raw telegrams of
  a few known states (e.g. open, closed) are what is needed.
- Help the user write the report, but let the user post it. Do not include
  passwords, tokens or the MQTT password; device addresses are fine.
