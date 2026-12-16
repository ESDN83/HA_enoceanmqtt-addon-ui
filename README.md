# EnOcean MQTT UI - All-in-One Home Assistant App

[![Add to Home Assistant](https://my.home-assistant.io/badges/supervisor_add_addon_repository.svg)](https://my.home-assistant.io/redirect/supervisor_add_addon_repository/?repository_url=https://github.com/ESDN83/HA_enoceanmqtt-addon-ui)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Home Assistant](https://img.shields.io/badge/Home%20Assistant-App-41BDF5.svg)](https://www.home-assistant.io/)
[![GitHub Release](https://img.shields.io/github/v/release/ESDN83/HA_enoceanmqtt-addon-ui)](https://github.com/ESDN83/HA_enoceanmqtt-addon-ui/releases)
[![EnOcean](https://img.shields.io/badge/EnOcean-MQTT%20Bridge-green.svg)](https://www.enocean.com/)

Modern web-based EnOcean to MQTT bridge for Home Assistant with visual device configuration.

**This is an All-in-One solution**: No separate app required!

Questions or feedback? Join the discussion in the [Home Assistant Community forum](https://community.home-assistant.io/t/enocean-mqtt-ui-enocean-app-with-web-based-device-configuration/1017264).

<img width="1492" height="874" alt="EnOcean MQTT Dashboard" src="https://github.com/user-attachments/assets/6cc73258-3848-4ee0-9aef-250efa3b9080" />

## Features

- **Visual Device Wizard**: Add EnOcean devices via teach-in or manual entry
- **EEP Profile Browser**: Browse 96+ EnOcean Equipment Profiles with detailed field information
- **Custom EEP Profiles**: Create and edit custom profiles for non-standard devices, with built-in HA Entity Mapping
- **HA Entity Mapping Editor**: Visual editor with advanced MQTT discovery fields (state_class, expire_after, entity_category, force_update, etc.) plus YAML text mode for power users
- **EEP.xml Upload**: Upload your own EEP.xml profile database or use the bundled one
- **Home Assistant MQTT Discovery**: Automatic entity creation in Home Assistant
- **Live Telegram Monitor**: Debug incoming EnOcean telegrams in real-time
- **Unknown Device Detection**: Automatically detect and list unconfigured devices
- **Fork Standard Profiles**: Create custom copies of standard EEP profiles to edit fields and mappings
- **Configuration Export/Import**: Backup and restore your full configuration as YAML ZIP files
- **Local Backup System**: Create, list, restore, and delete local backups (devices, mappings, custom profiles, overrides)
- **Device State Caching**: Persist sensor states across restarts (essential for infrequent senders)
- **Actuator Control**: Control Eltako dimmers, switches, and blinds via F6 rocker telegrams with teach-in support
- **Dark Mode**: Automatically adapts to Home Assistant theme (dark/light) and OS preference
- **Multi-Language UI**: Auto-detects browser language, supports 11 languages (EN, DE, ZH, HI, ES, FR, AR, BN, PT, RU, JA)

## Getting Started

### Prerequisites

- Home Assistant OS or a Supervised installation (apps require the Supervisor)
- An **EnOcean transceiver**: a USB stick (e.g. USB300 / EnOcean Pi) plugged into the HA host, or one reachable over the network via TCP (e.g. through [esp-ha-usb-gateway](https://github.com/ESDN83/esp-ha-usb-gateway) or ser2net)
- An **MQTT broker** connected to Home Assistant, and if you don't have one yet, install the official *Mosquitto broker* app first and set up the MQTT integration (Settings → Devices & Services)

### Step 1: Add the repository

Click the blue **"Add to Home Assistant"** button at the top of this page, or add it manually: go to **Settings → Apps → App Store**, open the **⋮ menu** (top right) → **Repositories**, and paste:

```
https://github.com/ESDN83/HA_enoceanmqtt-addon-ui
```

*(On Home Assistant versions before 2026.2 the App Store is called "Add-on Store".)*

### Step 2: Install and configure

1. Find **EnOcean MQTT UI** in the store (reload the page if it doesn't appear) and click **Install**
2. Open the app's **Configuration** tab and point it at your transceiver:
   - **USB stick**: pick your transceiver under **Serial Port** (a device must be selected, a plugged-in stick shows with a recognizable name, e.g. "USB 300")
   - **Network transceiver**: set **TCP Port** in the form `tcp:HOST:PORT`, e.g. `tcp:192.168.1.100:9637`. TCP takes priority, so just pick any device under Serial Port; it's ignored
3. MQTT needs no configuration, the app automatically uses Home Assistant's broker. Only if you run an external broker, set host and credentials later in the Web UI under *Settings → MQTT*

### Step 3: Start and add your first device

1. **Start** the app, then open the **Web UI** from the Home Assistant sidebar
2. Click **Add Device** and choose **Automatic (Teach-In)**, then press the learn/pairing button on your EnOcean device, or enter the device address and EEP profile manually
3. That's it, the device's entities appear in Home Assistant automatically via MQTT Discovery

## Configuration

### App Options

| Option | Description |
|--------|-------------|
| `serial_port` | EnOcean USB transceiver, selected from the list of detected serial devices; a device must be selected, with TCP it takes priority and this is ignored |
| `tcp_port` | Remote EnOcean transceiver via TCP, format `tcp:HOST:PORT` (e.g., `tcp:192.168.1.100:9637`); takes priority over serial |
| `log_level` | Logging level (debug, info, warning, error) |
| `cache_device_states` | Persist device states across restarts (default: true) |
| `mqtt.discovery_prefix` | Home Assistant MQTT discovery prefix (default: `homeassistant`) |
| `mqtt.prefix` | MQTT topic prefix for EnOcean devices (default: `enoceanmqtt`) |
| `mqtt.client_id` | MQTT client identifier |

### Supported EnOcean Profiles

This app bundles the EnOcean EEP.xml (sourced from [ChristopheHD's enocean library](https://github.com/ChristopheHD/enocean)) containing 96+ standard profiles including:

- **RPS (F6)**: Rocker switches, window handles
- **1BS (D5)**: Single input contacts
- **4BS (A5)**: Temperature, humidity, occupancy, light sensors
- **VLD (D2)**: Electronic switches, dimmers, blinds
- **MSC (D1)**: Manufacturer-specific devices

You can also upload your own EEP.xml via the Settings page.

### Custom EEP Profiles

Create custom EEP profiles for devices not covered by the official specification:

1. Go to "EEP Profiles" in the web UI
2. Click "Create Custom Profile"
3. Enter RORG, FUNC, TYPE and define data fields (shortcut, offset, size)
4. Add HA Entity Mappings to control how fields appear in Home Assistant
5. Save and assign the profile to your devices

## Custom EEP Profile Guide

This guide explains how to create Custom EEP Profiles with real-world examples.

### Understanding EnOcean Telegram Data

EnOcean 4BS (A5) telegrams carry 4 data bytes (DB3, DB2, DB1, DB0 = 32 bits). The **offset** is the bit position counted from the MSB of DB3:

```
Byte:    DB3 (byte 0)     DB2 (byte 1)     DB1 (byte 2)     DB0 (byte 3)
Bits:    7 6 5 4 3 2 1 0  7 6 5 4 3 2 1 0  7 6 5 4 3 2 1 0  7 6 5 4 3 2 1 0
Offset:  0 1 2 3 4 5 6 7  8 9 ...                             ... 29 30 31
```

So **offset 31** = DB0, bit 0. **Offset 0** = DB3, bit 7.

### Field Types

| Type | Use Case | Example |
|------|----------|---------|
| `enum` | On/off, states, named values | Alarm (0=off, 1=on) |
| `value` | Scaled numbers (temperature, humidity) | Temperature 0-40°C from raw 255-0 |
| `command` | Multi-value commands | Operating mode selection |

### Example 1: Binary Alarm Sensor (Kessel Staufix A5-30-03)

The Kessel Staufix backwater valve sets DB0 bit 0 (offset 31) for as long as the alarm lasts. Recorded on a real device: `01000009` and `00000001` when the alarm starts, `0100000D` and `00000000` when it ends.

> **Correction (2026-12-16):** this example used to say offset 29. That bit is only set in one telegram when the alarm **ends**, so Home Assistant showed no alarm while it was active. If you copied the example, change the offset of `AL` from 29 to 31 and test the alarm.

**Telegram Fields (JSON):**
```json
[
  {
    "shortcut": "AL",
    "description": "Alarm",
    "offset": 31,
    "size": 1,
    "type": "enum",
    "values": [
      {"value": "0", "description": "No alarm"},
      {"value": "1", "description": "Alarm active"}
    ]
  }
]
```

**HA Entity Mapping:**

| Shortcut | Component | Name | Device Class | Icon |
|----------|-----------|------|-------------|------|
| AL | binary_sensor | Alarm | safety | mdi:water-alert |

**Add Device:** Name `Staufix`, Address `0x05834FA4`, EEP `A5-30-03`

Result: A binary sensor in HA that shows alarm status.

### Example 2: Temperature & Humidity Sensor (A5-04-01)

A sensor sending temperature (0-40°C) and humidity (0-100%) in 4 bytes.

**Telegram Fields (JSON):**
```json
[
  {
    "shortcut": "HUM",
    "description": "Humidity",
    "offset": 8,
    "size": 8,
    "type": "value",
    "unit": "%",
    "min": 0, "max": 250,
    "scale_min": 0, "scale_max": 100
  },
  {
    "shortcut": "TMP",
    "description": "Temperature",
    "offset": 16,
    "size": 8,
    "type": "value",
    "unit": "°C",
    "min": 0, "max": 250,
    "scale_min": 0, "scale_max": 40
  }
]
```

- `min`/`max` = raw value range from the telegram bits
- `scale_min`/`scale_max` = real-world unit range

**HA Entity Mapping:**

| Shortcut | Component | Name | Device Class | Unit | Icon |
|----------|-----------|------|-------------|------|------|
| HUM | sensor | Humidity | humidity | % | mdi:water-percent |
| TMP | sensor | Temperature | temperature | °C | mdi:thermometer |

### Example 3: Rocker Switch with Multiple States (F6-02-01)

A rocker switch sends button press events as enum values.

**Telegram Fields (JSON):**
```json
[
  {
    "shortcut": "R1",
    "description": "Rocker 1st action",
    "offset": 0,
    "size": 3,
    "type": "enum",
    "values": [
      {"value": "0", "description": "Button AI"},
      {"value": "1", "description": "Button A0"},
      {"value": "2", "description": "Button BI"},
      {"value": "3", "description": "Button B0"}
    ]
  },
  {
    "shortcut": "EB",
    "description": "Energy Bow",
    "offset": 4,
    "size": 1,
    "type": "enum",
    "values": [
      {"value": "0", "description": "Released"},
      {"value": "1", "description": "Pressed"}
    ]
  }
]
```

### HA Entity Mapping: Advanced Fields

The mapping editor supports all MQTT discovery fields for Home Assistant. In addition to the basic fields (Component, Name, Device Class, Icon, Unit), each mapping row has a collapsible **Advanced** section:

| Field | Description | Example |
|-------|-------------|---------|
| `state_class` | HA statistics classification | `measurement`, `total`, `total_increasing` |
| `entity_category` | HA entity category | `diagnostic`, `config` |
| `expire_after` | Seconds after which the sensor value expires | `3600` (1 hour) |
| `force_update` | Fire state update even if value unchanged | `true` |
| `suggested_display_precision` | Decimal places in HA UI | `1` |
| `value_template` | Custom Jinja2 template for value extraction | `{{ value_json.TMP }}` |

**Text Mode:** Click the "Text Mode" button to switch to a YAML editor where you can set any MQTT discovery field, including fields not available in the visual editor. The YAML text mode supports round-trip editing (Visual → Text → Visual).

### Tips

- **Find bit offsets**: Check the [EnOcean EEP Viewer](https://www.enocean-alliance.org/eep/) or the manufacturer documentation
- **Test with Live Telegrams**: Use the Dashboard > Recent Telegrams view to see raw data bytes, then map bits to fields
- **Enum values**: For binary fields (size=1), use values `"0"` and `"1"`
- **HA Device Classes**: Common classes: `temperature`, `humidity`, `safety`, `problem`, `motion`, `door`, `window`, `battery`
- **Override standard profiles**: Create a custom profile with the same RORG-FUNC-TYPE as a built-in profile to override it
- **Override standard mappings**: Use the inline mapping editor on any standard EEP profile to customize how fields map to HA entities

## Usage Examples

### Backup & Restore

**Export (download):**
1. Go to "Settings" in the web UI
2. Click "Export All", downloads a ZIP file containing devices, mappings, and custom profiles

**Local Backup:**
1. Go to "Settings" > "Local Backups"
2. Click "Create Backup", saves a ZIP to the app's data directory
3. The backup list shows all local backups with date, size, and device count
4. Use the download, restore, or delete buttons per backup
5. Restore and delete actions require confirmation via popup dialog

**Import:**
1. Go to "Settings" > click "Import"
2. Upload a ZIP file (from Export or Local Backup download)
3. Devices, mappings, custom profiles, and custom EEP.xml are restored automatically

### Controlling Actuators (Eltako Dimmers/Switches/Blinds)

1. **Read Base ID**: Go to Teach-In and click "Read" to get the gateway's base address
2. **Put actuator in learn mode**: Short press the learn button on the Eltako device (LED blinks). For FD62NPN dimmers: press rotary knob 4x short + 1x long (>2s), the lamp flickers to confirm
3. **Send teach-in**: Enter actuator address, choose a unique sender offset (1-127), click "Send Teach-In"
4. **Add the device**: Use "Manual Entry" with the sender ID, set Device Role to light/switch/cover
5. **Test from UI**: Open device detail and use the Test ON/OFF buttons
6. **Control from HA**: The device appears as a light/switch/cover entity in Home Assistant

**Tip:** To clear all learned senders from an Eltako actuator, press the learn button 5 times quickly.

### EEP.xml Management

You can upload a custom EEP.xml file to replace the bundled profile database:

1. Go to "Settings" > "EEP.xml Profile Database"
2. Click "Upload EEP.xml" and select your XML file
3. The file is validated and profiles are reloaded immediately
4. To revert, click "Delete Custom" to fall back to the bundled EEP.xml

Custom EEP.xml files are included in backup exports and restored on import.

### MQTT Topics

With the default prefix `enoceanmqtt`, each device publishes to:

```
enoceanmqtt/<device_name>/state         - device state (JSON, retained)
enoceanmqtt/<device_name>/set           - commands (for actuators)
enoceanmqtt/<device_name>/availability  - online/offline
```

Discovery configs are published to:
```
homeassistant/<component>/enocean/<uid>/config
```

## Web UI

Access the web UI via Home Assistant sidebar (EnOcean icon).

### Dashboard
- Connection status (MQTT & EnOcean)
- Device and profile counts
- Recent telegram activity
- Unknown device detection with quick-add buttons

<img width="1492" height="874" alt="Dashboard" src="https://github.com/user-attachments/assets/6cc73258-3848-4ee0-9aef-250efa3b9080" />

### Devices
- List all configured devices with EEP info
- Add, edit, delete devices
- View device detail with recent telegrams and MQTT topics

<img width="1492" height="874" alt="Devices" src="https://github.com/user-attachments/assets/0e7981a0-9db0-4e63-9bd1-2bd4d20c5c85" />

### EEP Profiles
- Browse profile tree with dedicated sections for Custom Profiles, Customized Mappings, and standard EEP tree
- View field definitions with bit offsets
- Create custom profiles or fork standard profiles to edit fields and mappings

<img width="1034" height="782" alt="EEP Profiles" src="https://github.com/user-attachments/assets/fa4d4142-b873-4862-823e-815bec9fc7ac" />

### Entity Mapping Editor
- Visual editor with advanced MQTT discovery fields
- Toggle between Visual and YAML Text Mode for full control
- Inline editor on profile detail view and modal editor for custom profiles

<img width="1025" height="785" alt="Text Mode" src="https://github.com/user-attachments/assets/d6b188da-a61e-4ec1-aae3-c01bb805b45e" />

### Custom & Forked Profiles
- Create fully custom EEP profiles for non-standard devices
- Fork standard profiles to customize Telegram Fields and HA mappings together

<img width="1040" height="683" alt="Custom Profile" src="https://github.com/user-attachments/assets/8da98b5c-14cf-4e4e-a26a-cc31aac98e67" />

### Teach-In
- Automatic device detection via teach-in mode
- Manual entry option
- Profile suggestion based on detected EEP

### Settings
- Export/Import full configuration as YAML ZIP files
- Local Backup: create, list, restore, delete (devices, mappings, custom profiles, overrides)
- EEP.xml management: upload custom, view source info, delete to revert
- Restart services

<img width="2242" height="1498" alt="grafik" src="https://github.com/user-attachments/assets/c67e0174-783f-4122-b487-103244cd08cb" />


## API Reference

The app provides a REST API for automation:

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/api/devices` | GET | List all devices |
| `/api/devices` | POST | Create device |
| `/api/devices/{name}` | PUT | Update device |
| `/api/devices/{name}` | DELETE | Delete device |
| `/api/eep` | GET | List all EEP profiles |
| `/api/eep/{eep_id}` | GET | Get profile details |
| `/api/eep/tree` | GET | Get profiles as tree |
| `/api/eep/custom` | POST | Create custom profile |
| `/api/eep/custom/{eep_id}` | PUT | Update custom profile |
| `/api/eep/custom/{eep_id}` | DELETE | Delete custom profile |
| `/api/eep/{eep_id}/mapping` | GET | Get mapping (with override) |
| `/api/eep/{eep_id}/mapping` | PUT | Save mapping override |
| `/api/eep/{eep_id}/mapping` | DELETE | Reset mapping override |
| `/api/gateway/recent-telegrams` | GET | Get recent telegrams |
| `/api/gateway/unknown-devices` | GET | List unknown devices |
| `/api/gateway/teach-in` | WebSocket | Teach-in mode |
| `/api/gateway/teach-in-actuator` | POST | Send teach-in to actuator |
| `/api/gateway/test-actuator` | POST | Test actuator ON/OFF/Open/Close |
| `/api/gateway/info` | GET | Gateway info (base ID, port) |
| `/api/mappings` | GET | Get all mappings |
| `/api/mappings/{eep_id}` | PUT | Update mapping |
| `/api/system/status` | GET | System status |
| `/api/system/eep-info` | GET | EEP.xml source info |
| `/api/system/upload-eep` | POST | Upload custom EEP.xml |
| `/api/system/delete-eep` | DELETE | Delete custom EEP.xml |
| `/api/system/export` | POST | Export config (ZIP download) |
| `/api/system/import` | POST | Import config (ZIP upload) |
| `/api/system/backup` | POST | Create local backup |
| `/api/system/backups` | GET | List local backups |
| `/api/system/backup/restore/{filename}` | POST | Restore from backup |
| `/api/system/backup/{filename}` | DELETE | Delete backup |
| `/api/system/backup/download/{filename}` | GET | Download backup |
| `/api/system/restart` | POST | Restart services |

## Configuration Files

All configuration files are stored in YAML format in the app's `/data` directory:

| File | Description |
|------|-------------|
| `devices.yaml` | Device list with addresses, EEP profiles, and settings |
| `mapping.yaml` | Custom EEP-to-HA entity mappings |
| `mapping_overrides.yaml` | Per-profile mapping overrides from the inline editor |
| `last_states.yaml` | Cached device states for persistence across restarts |
| `custom_eep/*.yaml` | Custom EEP profile definitions |
| `enoceanmqtt.devices` | Legacy INI format (auto-generated for enocean-mqtt compatibility) |
| `EEP.xml` | Optional user-uploaded EEP profile database |

The `mapping_overrides.yaml` and `mapping.yaml` files can be edited manually if needed. Changes take effect after restarting the app.

**Backup format:** Export and backup ZIP files contain YAML files. Old backups with JSON files (from versions before 1.2.0) are automatically converted on import/restore.

## Architecture

```
+---------------------------------------------------------+
|                   Web UI (Bootstrap 5)                   |
+---------------------------------------------------------+
|                  FastAPI REST API                        |
+---------------------------------------------------------+
|  EEPManager | DeviceManager | MappingManager            |
|  MQTTHandler | SerialHandler | TelegramBuffer           |
+---------------------------------------------------------+
|        EnOcean USB300/TCM515     |     MQTT Broker       |
+---------------------------------------------------------+
```

## Switching from Slim or ChristopheHD enocean-mqtt

The app imports the device list of EnOcean MQTT Slim or ChristopheHD
enocean-mqtt and replaces their entities, keeping the entity IDs where it can
(Settings → *Switch from another EnOcean app*). The steps, the notes in the
table and the type changes to check are in the app's documentation
([DOCS.md](addon-beta/DOCS.md#switching-from-enocean-mqtt-slim-or-christophehd-enocean-mqtt)).
Make a full Home Assistant backup first.

## Development

### Local Development

```bash
cd addon/rootfs/app
pip install -r requirements.txt
export CONFIG_PATH=./test_config
python main.py
```

Access at `http://localhost:8099`

### Building the App

```bash
cd addon
docker build --build-arg BUILD_FROM=ghcr.io/home-assistant/amd64-base-python:3.11-alpine3.18 -t enocean-mqtt .
```

## Troubleshooting

### EnOcean Gateway Not Connecting
- Verify the correct serial port is selected
- Check USB device permissions
- Try unplugging and reconnecting the USB transceiver

### MQTT Not Connected
- Ensure MQTT broker is running
- Check MQTT credentials in Home Assistant
- Verify mosquitto or similar MQTT broker app is installed

### Devices Not Appearing in Home Assistant
- Check MQTT Discovery is enabled in HA
- Verify the `homeassistant` prefix matches your MQTT configuration
- Check the app logs for errors

### Sensors Show Wrong Values
- The EEP profile may not match your device, try creating a Custom EEP Profile
- Check bit offsets and field sizes match your device documentation

### Teach-In Not Working
- Ensure EnOcean gateway is connected (green status)
- Press the teach-in button firmly on the device
- Some devices require multiple presses

## Support

- Report issues on [GitHub Issues](https://github.com/ESDN83/HA_enoceanmqtt-addon-ui/issues)
- Check logs in Home Assistant: Settings > Apps > EnOcean MQTT UI > Log

## Credits

- [ChristopheHD](https://github.com/ChristopheHD/enocean): EEP.xml profile database and MQTT compatibility patterns
- EnOcean Alliance for the EEP specification
- Home Assistant community

## License

MIT License - see LICENSE file

---

**Note**: This app is not affiliated with EnOcean Alliance or Home Assistant. It is a community project to improve the EnOcean integration experience.

---

## 🔗 More Projects by ESDN83

| Project | Description |
|---------|-------------|
| [esp-ha-usb-gateway](https://github.com/ESDN83/esp-ha-usb-gateway) | ESP32-S3 USB-to-TCP bridge for Home Assistant, use Zigbee/EnOcean USB sticks over the network (ESPHome) |
| [esp-cyberpower-ups](https://github.com/ESDN83/esp-cyberpower-ups) | ESP32-S3 CyberPower UPS monitor via USB HID, native ESPHome component, direct Home Assistant integration |
| [heizung-vitoconnect](https://github.com/ESDN83/heizung-vitoconnect) | ESPHome Vitoconnect replacement for Viessmann heating (WT32-ETH01 + Optolink) with Home Assistant integration |
| [Home-Solar-Portable-emergency-charger](https://github.com/ESDN83/Home-Solar-Portable-emergency-charger) | DIY portable emergency charger for PV home battery systems (E3DC / Victron compatible) |
| [HA-Blueprints](https://github.com/ESDN83/HA-Blueprints) | Home Assistant automation blueprints, EnOcean PTM 215Z dimming & color scenes via Zigbee2MQTT |
