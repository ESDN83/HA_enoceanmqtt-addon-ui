# 0057. Multiple gateways

Status: proposed (beta 1.8.9-beta1).

## Context

Issue #83: larger buildings want several transceivers instead of repeaters.
The PioTek gateways (FAM-515, MGW-ETH, MGW-POE, EUL32) are plain serial to
network bridges, one TCM each, no multiplexing, so the app has to open
several connections itself. IP-Symcon and CUxD already do.

Today the app has exactly one `SerialHandler`, built from `serial_port` or
`tcp_port` in `run.sh`. `serial_port` is a required device selector, so TCP
users pick a dummy device (ADR-0001).

Tested in the devcontainer (Supervisor 2026.12, core 2027.1 dev) with a
throwaway add-on:

- A list option `gateways: [{name, serial_port?, tcp_port?}]` is rendered
  natively: add, edit, delete, reorder; the edit dialog has a name, the
  serial devices as a choice and a TCP field. An entry only needs the field it
  uses. 0, 2 and 10 entries are accepted.
- Labels of list fields need `fields:` under the list key in the
  translations. The flat `mqtt.prefix` form we use today shows raw keys.
- Update from today's schema: keeping `serial_port` (now optional) and
  `tcp_port` keeps every value. **Removing them from the schema drops them
  from the options the app receives: every install would lose its
  transceiver.**

## Decision

- **Options.** `serial_port` and `tcp_port` stay in the schema for good;
  `serial_port` becomes optional. A new optional list `gateways` holds the
  additional ones. Gateway 1 is `tcp_port`, else `serial_port`, exactly as
  today; list entries follow. Nothing changes for an existing install. Each
  gateway has a name (gateway 1: "Gateway 1"). Hardware stays in the add-on
  options, never in the app UI.
- **One `SerialHandler` per gateway**, each with its own read loop,
  reconnect, Base ID and transmit slot.
- **Connecting never blocks the event loop** (1.8.9-beta2). A blocking TCP
  connect to a gateway that was down held up every other gateway for seconds
  on each retry. One connect at a time per gateway, so a retry and *Restart
  services* cannot leave two read loops behind.
- **Receive.** Every gateway feeds one shared processing step. The same
  telegram heard by several gateways is processed once: key sender, RORG and
  data (not the status byte, which carries the repeater count), window
  300 ms. The first copy is processed, the others are dropped (debug log).
  With one gateway nothing is filtered, as before. Two
  identical telegrams from one sender within 300 ms are not a real event (a
  rocker alternates press and release).
- **Own telegrams.** A telegram whose sender lies in the Base ID range of
  *any* gateway is ours, repeated or overheard, and is dropped as today.
- **Send.** The gateway is chosen by the device's sender ID: the gateway
  whose Base ID range (Base ID to Base ID + 127) contains it. An actuator
  taught in through gateway 2 only listens to gateway 2's sender, so this
  always wins. A sender in no range (a chip ID, a gateway never connected)
  goes through the device's new field `gateway` (name; empty = gateway 1).
  The field is the user's decision only where the sender cannot decide.
  Older versions ignore unknown device fields, so backups stay compatible.
- **Base IDs are remembered** in `/data/gateway_base_ids.json` (by gateway
  name) each time one is read. A gateway that is offline at start still owns
  its range, so its devices' commands wait for it instead of going out
  through gateway 1, which would refuse a sender outside its range. Second
  gateways connect in the background and do not hold up the start.
- **Teach-in.** Listening runs on all gateways. Add Device has one gateway
  choice for every way: automatic teach-in answers through it (without a
  choice: through the gateway that heard the device) and reports which
  gateway heard it, warning when that differs; actuator teach-in and QR
  pairing send through it; manual entry, shown below step 1 so the choice
  stays in view, offers a free sender ID of it.
- **Reception per gateway.** Every copy of a telegram, also the duplicate
  that is dropped, records when and how strongly (dBm) that gateway heard
  the sender. Device list, details and recent telegrams show it, so the user
  sees which gateway covers a device without assigning anything. Kept in
  `/data/gateway_heard.json`, written at most once a minute.
- **Every user step was checked** for its gateway: teach-in (automatic,
  actuator, manual, QR, secure), device page actions (test, QR pairing,
  secure teach-in), *Restart services* and *Test connection* (all
  gateways), Home Assistant diagnostics (connected and Base ID per further
  gateway, removed with the gateway), delete, backup and restore,
  migration from the old add-ons (sender IDs carry the gateway).
- **Sensors need no assignment.** A receive-only device is heard by whichever
  gateway is in range; its reception per gateway is shown.
- **UI.** Dashboard: each gateway, yellow when connected without a Base ID
  (a wrong address). Devices: sending gateway and reception per gateway in
  cards, table and details; the edit form's *Sends through* follows a
  sender in a range, warns when another gateway is picked and offers a new
  sender ID of it. All only with more than one gateway.
- **Home Assistant.** Each further gateway is a device of its own (connected,
  Base ID, last telegram), linked to the app's device, which keeps gateway
  1's values and the command queue. A gateway removed from the options
  loses its entities (names kept in `/data/gateway_entities.json`).
- **Backup and migration.** Gateways are hardware and stay out of backups;
  Base IDs are read from the transceivers. Tested: a backup restored with
  gateway 1 and 2 swapped sends every device through the transceiver that
  owns its sender.
- **First gateway.** With `serial_port` and `tcp_port` empty, the first list
  entry is gateway 1.

## Consequences

- Existing installs keep working without any action; a second gateway is an
  entry in the options.
- If two gateways share a Base ID (changed by hand), sending cannot tell them
  apart; the app logs this at start and uses the first.
- Valve answers (ADR-0029), pilot wire and secure sending go through the
  gateway of the device's sender like every other command, QR code pairing
  (ReCom) included; whether a transceiver takes REMOTE_MAN_COMMAND is
  learned per gateway.
- Implementation: one `SerialHandler` per gateway; the others share gateway
  1's devices, MQTT and cover state (`_SHARED`) and hand received telegrams
  to it. Public send methods are routed by sender (`_routed`), so callers
  did not change.
- Diagnostics and the gateway API grow a gateway parameter; with one gateway
  it defaults to it. With one gateway nothing in the UI, the API output or
  Home Assistant changes.
- Labels of the MQTT options are fixed in the same change (`fields:`).
