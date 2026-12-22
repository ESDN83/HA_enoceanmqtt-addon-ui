"""
EnOcean MQTT - All-in-One Home Assistant Add-on
Main application entry point

Compatible with ChristopheHD/HA_enoceanmqtt-addon MQTT patterns.
"""

import json
import os
import time
import asyncio
import logging
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from typing import Dict, Optional

from fastapi import FastAPI, Request
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates
from fastapi.responses import HTMLResponse, PlainTextResponse

# Import API routers
from api import devices, eep, mappings, system, gateway

# Import core components
from core.mqtt_handler import MQTTHandler
from core.serial_handler import SerialHandler, RPS_HOLD_SECONDS, keep_level_when_off, gateway_key
from core.device_manager import DeviceManager
from core.eep_manager import EEPManager
from core.mapping_manager import MappingManager
from core.room_control import RoomControl, is_room_control
from core.valve_control import ValveControl, is_valve
from core.pilot_wire import PilotWire, is_pilot, ENTITY_MODE as PILOT_ENTITY_MODE
from core.ventilation import Ventilation, is_ventilation
from core.rocker_events import RockerEvents
from core.button_events import ButtonEvents
from core.secure import SecureDevices
from core.recom import Recom
from core.telegram_buffer import TelegramBuffer
from core.command_queue import CommandQueue

# Configure logging
LOG_LEVEL = os.getenv("LOG_LEVEL", "info").upper()
_log_level = getattr(logging, LOG_LEVEL, logging.INFO)
logging.basicConfig(
    level=_log_level,
    format='%(asctime)s - %(levelname)s - %(message)s'
)
# Apply log level to root and all third-party loggers
logging.getLogger().setLevel(_log_level)
for _name in ("uvicorn", "uvicorn.access", "uvicorn.error", "paho.mqtt", "paho.mqtt.client"):
    logging.getLogger(_name).setLevel(_log_level)
logger = logging.getLogger(__name__)

# Configuration
# /data/ is the correct persistent storage for HA addons (survives updates)
CONFIG_PATH = os.getenv("CONFIG_PATH", "/data")
ENOCEAN_PORT = os.getenv("ENOCEAN_PORT", "")


def _extra_gateways(path: str = "/data/options.json") -> list:
    """(name, port) of the gateways in the `gateways` option (ADR-0057).
    Gateway 1 stays serial_port/tcp_port, read by run.sh."""
    try:
        with open(path) as f:
            entries = json.load(f).get("gateways") or []
    except (OSError, ValueError):
        return []
    out = []
    for i, g in enumerate(entries, start=2):
        port = str(g.get("tcp_port") or g.get("serial_port") or "").strip()
        name = str(g.get("name") or "").strip() or f"Gateway {i}"
        if g.get("tcp_port") and not port.startswith("tcp:"):
            logger.error(f"Gateway '{name}': TCP port '{port}' is not in the form tcp:host:port, "
                         f"e.g. tcp:192.168.1.118:8638")
        if port:
            out.append((name, port))
        else:
            logger.warning(f"Gateway '{name}' has neither a serial port nor a TCP port, skipped")
    return out
CACHE_DEVICE_STATES = os.getenv("CACHE_DEVICE_STATES", "true").lower() == "true"
# Gateway diagnostics entities are opt-in (#38). Off means the discovery
# configs are never published, so an installation that does not want them never
# sees the device at all, and the diagnostics topic stays quiet.
GATEWAY_DIAGNOSTICS = os.getenv("GATEWAY_DIAGNOSTICS", "false").lower() == "true"
# How often the availability watchdog looks at the clock (#37). The shortest
# timeout a user can set is a minute, so checking once a minute is enough; the
# cost of being late is at most one interval of delay on a device coming back.
AVAILABILITY_CHECK_SECONDS = 60
# One-off settling window after a start, before the first verdict is formed.
# Long enough for MQTT to connect and the cached states to be republished, short
# enough that a dead device is not covered up for another interval (#37).
AVAILABILITY_STARTUP_GRACE_SECONDS = 120
# Last rocker direction sent to each F6 cover. An Eltako shutter is stopped by
# repeating that direction as a short tap, so the command handler has to
# remember it (issue #39). In memory on purpose: after a restart nothing is
# moving that we started, and the fallback direction is harmless.
_last_cover_rocker: dict = {}
from app_version import VERSION  # single source of truth (reads config.yaml)


def _asset_tag() -> str:
    """Version plus a hash of the static files' mtimes: a changed file under
    an unchanged version (beta rebuild, dev deploy) still loads fresh."""
    import hashlib
    h = hashlib.md5()
    root = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")
    for d, _, files in sorted(os.walk(root)):
        for f in sorted(files):
            h.update(f"{f}{os.stat(os.path.join(d, f)).st_mtime_ns}".encode())
    return f"{VERSION}.{h.hexdigest()[:8]}"


ASSET_TAG = _asset_tag()

# Global instances
mqtt_handler: MQTTHandler = None
serial_handler: SerialHandler = None
device_manager: DeviceManager = None
eep_manager: EEPManager = None
mapping_manager: MappingManager = None
telegram_buffer: TelegramBuffer = None
command_queue: CommandQueue = None
valve_control: "ValveControl" = None
room_control: "RoomControl" = None
pilot_wire: "PilotWire" = None
ventilation: "Ventilation" = None
availability_task: asyncio.Task = None
# Last availability the watchdog published per device, so the retained topic is
# only rewritten on a change, plus the moment the add-on came up (#37).
_availability_known: Dict[str, bool] = {}
_availability_started_at: Optional[datetime] = None
# Throttle for the diagnostics topic. Busy/idle transitions are always
# published; everything else (pending count, last telegram time) at most every
# 5 s, the latest state going out when the 5 s are up. At 0.5 s it was written
# after nearly every telegram, 837 times a quiet night (#38, #51).
QUEUE_PUBLISH_MIN_INTERVAL = 5.0
_queue_last_published_at: float = 0.0
_queue_last_busy: Optional[bool] = None
_queue_trailing: Optional[asyncio.Task] = None


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Application lifespan - startup and shutdown"""
    global mqtt_handler, serial_handler, device_manager, eep_manager, mapping_manager, telegram_buffer
    global availability_task, command_queue, valve_control, room_control, pilot_wire, ventilation

    logger.info("Starting EnOcean MQTT Add-on...")

    # Initialize Telegram Buffer
    telegram_buffer = TelegramBuffer(max_size=200)

    # Initialize EEP Manager
    eep_manager = EEPManager(CONFIG_PATH)
    await eep_manager.initialize()
    logger.info(f"Loaded {eep_manager.profile_count} EEP profiles")

    # Initialize Mapping Manager (with eep_manager for ha_mapping lookup)
    mapping_manager = MappingManager(CONFIG_PATH, eep_manager=eep_manager)
    await mapping_manager.initialize()

    # Initialize Device Manager
    device_manager = DeviceManager(CONFIG_PATH, eep_manager)
    await device_manager.load_devices()
    logger.info(f"Loaded {device_manager.device_count} devices")

    # Initialize MQTT Handler
    mqtt_host = os.getenv("MQTT_HOST", "")
    mqtt_port = int(os.getenv("MQTT_PORT", "1883"))
    mqtt_user = os.getenv("MQTT_USER", "")
    mqtt_password = os.getenv("MQTT_PASSWORD", "")
    mqtt_prefix = os.getenv("MQTT_PREFIX", "enoceanmqtt")
    mqtt_discovery_prefix = os.getenv("MQTT_DISCOVERY_PREFIX", "homeassistant")

    if mqtt_host:
        mqtt_handler = MQTTHandler(
            host=mqtt_host,
            port=mqtt_port,
            username=mqtt_user,
            password=mqtt_password,
            prefix=mqtt_prefix,
            discovery_prefix=mqtt_discovery_prefix,
            device_manager=device_manager,
            config_path=CONFIG_PATH,
            cache_states=CACHE_DEVICE_STATES
        )
        # No success log here. The broker's connect callback already logs it,
        # and only when it really happened: connect() returns after a timeout
        # too, so a second line here claimed a connection that might not exist.
        # Two identical "Connected to MQTT broker" lines also read like two
        # connections, which sent one debugging session down the wrong path.
        await mqtt_handler.connect()

        # Load persisted states into memory (published AFTER discoveries below)
        if CACHE_DEVICE_STATES:
            await mqtt_handler.load_persisted_states()
            logger.info("Device state caching enabled")
    else:
        logger.warning("MQTT not configured - running in UI-only mode")

    # Initialize Serial Handler (EnOcean communication).
    # A failing initial connect (gateway offline at startup) must NOT crash
    # the whole addon, otherwise the supervisor restarts us in a loop and
    # the UI is never reachable for reconfiguration. On failure we start a
    # background task that retries until the gateway comes up.
    extra_gateways = _extra_gateways()
    primary_port = ENOCEAN_PORT
    primary_name = "Gateway 1"
    if not primary_port and extra_gateways:
        # serial_port and tcp_port empty: the first list entry is gateway 1
        primary_name, primary_port = extra_gateways.pop(0)
    if primary_port:
        serial_handler = SerialHandler(
            port=primary_port,
            name=primary_name,
            device_manager=device_manager,
            mqtt_handler=mqtt_handler,
            eep_manager=eep_manager,
            telegram_buffer=telegram_buffer
        )
        # Refresh the gateway diagnostics on every telegram, so "Last telegram
        # received" is current instead of up to a minute stale (the watchdog
        # pass would otherwise be its only source). The publish is throttled,
        # so a chatty installation cannot turn this into MQTT traffic.
        if GATEWAY_DIAGNOSTICS:
            serial_handler.register_telegram_callback(_on_telegram_for_diagnostics)

        # Valves that only listen right after they transmit (ADR-0029).
        valve_control = ValveControl(CONFIG_PATH, serial_handler, device_manager, mqtt_handler)
        await valve_control.load()
        serial_handler.valve_control = valve_control

        async def _valve_discovery(device):
            from api.devices import _publish_discovery
            await _publish_discovery(device, mqtt_handler, mapping_manager, device_manager)
        valve_control.on_sender_assigned = _valve_discovery

        # Room controller for heating actuators (ADR-0059). Its loop starts
        # after the discovery is published.
        room_control = RoomControl(CONFIG_PATH, serial_handler, device_manager, mqtt_handler)
        await room_control.load()
        serial_handler.room_control = room_control

        # Pilot wire modules: mode commands and measurement queries (ADR-0032).
        pilot_wire = PilotWire(serial_handler, device_manager, mqtt_handler, eep_manager)
        serial_handler.pilot_wire = pilot_wire
        pilot_wire.start()
        ventilation = Ventilation(serial_handler, mqtt_handler)

        # Rocker button events and device triggers (#56, ADR-0042).
        serial_handler.rocker_events = RockerEvents(mqtt_handler)
        serial_handler.button_events = ButtonEvents(mqtt_handler)
        serial_handler.secure = SecureDevices(CONFIG_PATH)
        serial_handler.recom = Recom(serial_handler)

        for name, port in extra_gateways:
            serial_handler.add_peer(SerialHandler(port=port, name=name, primary=serial_handler))
            logger.info(f"Gateway '{name}' at {port}")
        # Each gateway's last Base ID, so commands find their gateway while it
        # is offline (ADR-0057). Hardware data: not part of a backup.
        serial_handler.load_known_base_ids(os.path.join(CONFIG_PATH, "gateway_base_ids.json"))
        if serial_handler.peers:
            serial_handler.heard = _load_json(HEARD_FILE) or {}
            for per_gw in serial_handler.heard.values():
                for gw, (epoch, _) in per_gw.items():
                    serial_handler.last_rx[gw] = max(epoch, serial_handler.last_rx.get(gw, 0))

        try:
            # connect() logs the same sentence itself. Logging it twice from
            # two places reads like two connections, which is exactly the
            # confusion the duplicate MQTT connect message once caused.
            await serial_handler.connect()
        except Exception as e:
            logger.error(f"Initial EnOcean connect failed: {e}, will retry in background")
            asyncio.create_task(_serial_background_connect(serial_handler, primary_port))
        # In the background: an unreachable second gateway must not hold up
        # the start of the app.
        for peer in serial_handler.peers:
            asyncio.create_task(_connect_peer(peer))
    else:
        logger.warning("EnOcean port not configured - running without EnOcean communication")

    # Publish HA discovery for all devices
    if mqtt_handler and device_manager and mapping_manager:
        await _publish_all_discoveries()

        # Set birth message callback - re-publishes discoveries when HA restarts
        # or when MQTT broker reconnects
        mqtt_handler.set_ha_birth_callback(_publish_all_discoveries)

        # Set command callback - routes MQTT commands to EnOcean telegrams.
        # Through the queue, never straight to the handler: a burst of MQTT
        # commands must be sent one at a time or the transceiver drops
        # telegrams without telling anyone (ADR-0012).
        command_queue = CommandQueue(
            _handle_device_command,
            extra_time=_command_extra_time,
            # No publisher when the entities do not exist: nothing would read
            # the topic and every command would write to it twice.
            on_change=_publish_gateway_state if GATEWAY_DIAGNOSTICS else None,
        )
        await command_queue.start()
        mqtt_handler.set_device_command_callback(command_queue.submit)
        await _publish_gateway_state(force=True)

    if room_control is not None:
        room_control.start()

    # Store instances in app state for access in routes
    app.state.mqtt_handler = mqtt_handler
    app.state.serial_handler = serial_handler
    app.state.valve_control = valve_control
    app.state.room_control = room_control
    app.state.device_manager = device_manager
    app.state.eep_manager = eep_manager
    app.state.mapping_manager = mapping_manager
    app.state.telegram_buffer = telegram_buffer
    # The watchdog's verdict per device, read by the device list (#54).
    app.state.device_availability = _availability_known
    app.state.config_path = CONFIG_PATH
    # Handles for the API routers. They must NOT do 'from main import ...':
    # run.sh starts this file as 'python3 main.py', so the live module is
    # __main__ and importing 'main' builds a second, empty copy whose
    # globals are all None. Such a call then fails silently.
    app.state.publish_all_discoveries = _publish_all_discoveries
    app.state.echo_light_state = _echo_light_state
    # The UI's test buttons send through the same queue as an MQTT command, so
    # there is one command path and not two that drift apart (#39). The direct
    # handler is the fallback for a setup without a broker, where no queue
    # exists to submit to.
    app.state.submit_command = command_queue.submit if command_queue else None
    app.state.handle_device_command = _handle_device_command
    app.state.availability_after_edit = _availability_after_edit

    # Started here, after the initial discovery and availability publish, so its
    # first pass cannot contradict what was just announced (#37).
    if mqtt_handler and device_manager:
        availability_task = asyncio.create_task(
            _availability_watchdog(datetime.now(timezone.utc))
        )

    logger.info("EnOcean MQTT Add-on started successfully, Web UI running on port 8099")

    yield

    # Shutdown
    logger.info("Shutting down EnOcean MQTT Add-on...")
    _save_heard()

    if availability_task:
        availability_task.cancel()
        try:
            await availability_task
        except asyncio.CancelledError:
            pass

    if command_queue:
        await command_queue.stop()

    if serial_handler:
        for g in serial_handler.gateways:
            await g.disconnect()

    if mqtt_handler:
        # disconnect() publishes offline status for all devices and gateway
        await mqtt_handler.disconnect()

    logger.info("EnOcean MQTT Add-on stopped")


async def _availability_watchdog(started_at: datetime):
    """Report devices unavailable once they have been silent for too long (#37).

    Opt-in per device: `availability_timeout` is minutes, 0 means never, which
    is the default and the behaviour of every earlier version. An actuator only
    transmits when it is switched, so a blanket watchdog would declare healthy
    hardware dead.

    The deadline is measured from the device's last telegram, which survives a
    restart in the state cache. beta5 measured from the LATER of that and the
    add-on's own start, and field data on #37 showed what that costs: an A5-30-03
    that had been silent for 47 hours was reported unavailable exactly one full
    interval after the restart, not immediately. Every restart therefore cleared
    a genuinely dead device and threw away up to one interval of detection time.

    The add-on being down does not shorten a device's own reporting interval, so
    booting is no reason to grant an extra one. What boot does need is a settling
    window: MQTT has to connect and the cached states have to be republished
    before any verdict means anything. That is what the startup grace below is,
    a one-off pause of a couple of minutes, not a second interval.

    The remaining case is a device nothing has ever been heard from, where there
    is no timestamp at all. That one is counted from boot, so it gets one full
    interval to introduce itself before anything is claimed about it.

    Availability is published only when it changes, so the retained topic is
    not rewritten every minute.
    """
    global _availability_started_at
    _availability_started_at = started_at
    _availability_known.clear()
    _availability_known.update({d: True for d in device_manager.devices})

    while True:
        try:
            await asyncio.sleep(AVAILABILITY_CHECK_SECONDS)
            if not mqtt_handler or not device_manager:
                continue

            for name in list(device_manager.devices):
                await _evaluate_availability(name)
            _save_heard()

            for gone in set(_availability_known) - set(device_manager.devices):
                _availability_known.pop(gone, None)

            # Refresh the gateway diagnostics here too. The command queue only
            # notifies when it has work, so without this pass the transceiver
            # state and the last-telegram time would stand still on an
            # installation that never sends anything.
            await _publish_gateway_state()

        except asyncio.CancelledError:
            raise
        except Exception as e:
            logger.error(f"Availability watchdog failed: {e}")


async def _availability_after_edit(name: str):
    """Re-decide a device's availability right after it was saved.

    Saving republishes discovery, and `_publish_discovery` writes
    `availability=online` unconditionally. The watchdog's memory has to be
    aligned to that first, otherwise its next pass compares its own stale
    verdict against the unchanged truth, finds no difference, and never
    corrects the `online` the edit just wrote (#37).
    """
    _availability_known[name] = True
    await _evaluate_availability(name)


async def _evaluate_availability(name: str):
    """Decide whether one device counts as alive and publish only on a change.

    Also called straight after a device is edited. That matters: saving a device
    republishes its discovery and with it `availability=online` unconditionally,
    which would otherwise contradict a verdict this watchdog had already
    published. Worse, the watchdog would then see no change against its own
    memory and stay quiet, leaving a long-dead device reading "online" forever
    after an unrelated edit. Re-deciding right after the edit closes that.
    """
    if not mqtt_handler or not device_manager or _availability_started_at is None:
        return
    device = device_manager.get_device(name)
    if not device:
        return

    timeout = int(getattr(device, "availability_timeout", 0) or 0)
    now = datetime.now(timezone.utc)

    # Settling window, one-off per start. MQTT connects and the cached states
    # are republished in the first seconds, so a verdict formed before that
    # would be based on data that has not arrived yet. Skipping costs nothing:
    # the next pass is a minute later.
    if (now - _availability_started_at).total_seconds() < AVAILABILITY_STARTUP_GRACE_SECONDS:
        return

    if timeout <= 0:
        # Watchdog switched off for this device. If it had been marked
        # unavailable earlier, undo that once rather than leaving it stuck.
        if _availability_known.get(name) is False:
            await mqtt_handler.publish_device_availability(name, available=True)
            _availability_known[name] = True
            logger.info(f"{name} availability watch is off, reported available again")
        else:
            _availability_known[name] = True
        return

    state = mqtt_handler.get_last_state(name) or {}
    last_seen = _parse_last_seen(state.get("last_seen"))
    # The device's own timestamp decides. Boot is the reference only when there
    # is no timestamp at all, see the watchdog docstring.
    reference = last_seen or _availability_started_at
    alive = (now - reference) < timedelta(minutes=timeout)

    if _availability_known.get(name) != alive:
        await mqtt_handler.publish_device_availability(name, available=alive)
        _availability_known[name] = alive
        silent = int((now - reference).total_seconds() // 60)
        logger.info(
            f"{name} is {'available again' if alive else 'unavailable'} "
            f"(silent for {silent} min, limit {timeout} min)"
        )


def _parse_last_seen(value) -> Optional[datetime]:
    """Read the cached `last_seen` timestamp, or None if it is missing or bad.

    Written by the serial handler as a UTC isoformat string. Anything without a
    timezone is read as UTC, so a comparison never raises on naive input.
    """
    if not value:
        return None
    try:
        ts = datetime.fromisoformat(str(value))
    except (TypeError, ValueError):
        return None
    return ts if ts.tzinfo else ts.replace(tzinfo=timezone.utc)


HEARD_FILE = os.path.join(CONFIG_PATH, "gateway_heard.json")


def _iso(epoch):
    return datetime.fromtimestamp(epoch, timezone.utc).isoformat() if epoch else None


def _load_json(path):
    try:
        with open(path) as f:
            return json.load(f)
    except (OSError, ValueError, TypeError):
        return None


def _save_heard():
    """Which gateway heard each device last, and how well: kept over a
    restart, written at most once a minute (ADR-0057)."""
    if not serial_handler or not serial_handler._heard_dirty:
        return
    serial_handler._heard_dirty = False
    try:
        with open(HEARD_FILE + ".tmp", "w") as f:
            json.dump(serial_handler.heard, f)
        os.replace(HEARD_FILE + ".tmp", HEARD_FILE)
    except OSError as e:
        logger.warning(f"Gateway reception not saved: {e}")


def _known_gateway_names():
    try:
        with open(os.path.join(CONFIG_PATH, "gateway_base_ids.json")) as f:
            return list(json.load(f))
    except (OSError, ValueError, TypeError):
        return []


async def _connect_peer(peer):
    try:
        await peer.connect()
    except Exception as e:
        logger.error(f"Gateway '{peer.name}': initial connect failed: {e}, will retry in background")
        await _serial_background_connect(peer, peer.port)
        return
    _warn_shared_base_ids(peer)


def _warn_shared_base_ids(handler):
    """Two gateways with one Base ID cannot be told apart when sending."""
    seen = {}
    for g in handler.gateways:
        if g.base_id:
            if g.base_id in seen:
                logger.warning(f"Gateways '{seen[g.base_id]}' and '{g.name}' share Base ID {g.base_id}: "
                               f"commands for it go through '{seen[g.base_id]}'")
            seen.setdefault(g.base_id, g.name)


async def _serial_background_connect(handler, port: str):
    """Keep retrying serial_handler.connect() until the gateway comes up.

    Used when the gateway is unreachable at startup. Once connected, the
    SerialHandler's own read loop takes over reconnect duties on later
    drops. Backoff 5s -> 60s.
    """
    backoff = 5.0
    while True:
        try:
            await asyncio.sleep(backoff)
        except asyncio.CancelledError:
            return
        try:
            await handler.connect()
            logger.info(f"EnOcean transceiver connected at {port} (was offline at startup)")
            return
        except Exception as e:
            logger.warning(f"Retry connect to {port} failed: {e}, next attempt in {min(backoff * 2, 60.0):.0f}s")
            backoff = min(backoff * 2, 60.0)



async def _clear_stale_discovery(published: set):
    """Clear this app's retained discovery configs that it no longer makes.

    A retained config outlives whatever produced it: a mapping field removed
    in the mapping editor, or a field a corrected default mapping no longer
    has, stayed in Home Assistant as an entity that never updates (forum post
    59). Only configs in this app's own format for a configured device's
    address are touched (`enocean_<eep6>_<addr8>_...` under `.../enocean/`),
    so another app's entities, the gateway diagnostics and devices that are
    not configured here are left alone. ADR-0026.
    """
    import re
    from api.system import _scan_retained_discovery
    from core.mapping_manager import _normalize_address

    addresses = {_normalize_address(d.address) for d in device_manager.devices.values() if d.address}
    if not addresses:
        return
    messages = await asyncio.get_running_loop().run_in_executor(
        None, _scan_retained_discovery, mqtt_handler)
    prefix = mqtt_handler.discovery_prefix + "/"
    stale = []
    for topic, payload in messages:
        if not payload or not topic.startswith(prefix):
            continue
        parts = topic[len(prefix):].split("/")
        if len(parts) != 4 or parts[1] != "enocean" or parts[3] != "config":
            continue
        component, uid = parts[0], parts[2]
        tokens = uid.lower().split("_")
        if (len(tokens) < 4 or tokens[0] != "enocean"
                or not re.fullmatch(r"[0-9a-f]{6}", tokens[1]) or tokens[2] not in addresses):
            continue
        if (component, uid) not in published:
            stale.append((component, uid))
    for component, uid in stale:
        await mqtt_handler.remove_discovery_config(component, uid)
    if stale:
        logger.info(f"Cleared {len(stale)} stale discovery configs: "
                    + ", ".join(f"{c}/{u}" for c, u in stale))

async def _publish_all_discoveries():
    """Publish HA MQTT discovery and availability for all configured devices,
    then re-publish cached states.

    Called on startup, on HA birth message (HA restart), and on MQTT reconnect.

    IMPORTANT: States are published AFTER discoveries so that HA evaluates
    state values with the correct entity configuration (e.g., binary_sensor
    payload_on/payload_off). Publishing states before discoveries causes
    binary_sensors to show 'Unknown' because HA evaluates them with default
    payload_on="ON"/payload_off="OFF" before the custom config arrives.
    """
    global mqtt_handler, device_manager, mapping_manager

    if not mqtt_handler or not device_manager or not mapping_manager:
        return

    logger.info("Publishing HA discovery for all devices...")

    # Every config published now, to tell stale ones apart afterwards.
    published = set()
    publish_failed = False

    for device in device_manager.devices.values():
        try:
            # Build device info for HA
            # Naming for multi-channel modules lives in mapping_manager so this
            # startup republish and the create/update path in api/devices.py
            # cannot disagree. They did in beta7: this path republished channel
            # entities under their device name and the module under one
            # channel's description, silently undoing the edit path's naming on
            # every restart (ADR-0007).
            configs = mapping_manager.build_discovery_for_device(
                device, mqtt_handler.prefix,
                device_manager.get_devices_by_address(device.address)
            )

            # Publish each entity discovery config
            for item in configs:
                await mqtt_handler.publish_discovery_config(
                    component=item["component"],
                    unique_id=item["unique_id"],
                    config=item["config"]
                )
                published.add((item["component"], item["unique_id"]))

            # Publish device availability (online)
            await mqtt_handler.publish_device_availability(device.name, available=True)

            logger.debug(f"Published discovery for {device.name}")

        except Exception as e:
            publish_failed = True
            logger.error(f"Failed to publish discovery for {device.name}: {e}")

    logger.info(f"Published HA discovery for {device_manager.device_count} devices")

    if publish_failed:
        # A device whose configs were not built would look entirely stale.
        logger.warning("Skipping stale discovery cleanup, a device failed to publish")
    else:
        try:
            await _clear_stale_discovery(published)
        except Exception as e:
            logger.error(f"Stale discovery cleanup failed: {e}")

    # The add-on's own gateway device, opt-in via the gateway_diagnostics
    # option (#38). When it is switched off the configs are actively removed,
    # otherwise the entities would linger as unavailable forever: a retained
    # discovery config outlives the add-on that published it.
    try:
        peers = serial_handler.peers if serial_handler else []
        configs = mapping_manager.get_gateway_diagnostic_configs(
            mqtt_handler.prefix, sw_version=VERSION,
            extra_gateways=[(g.key, g.name) for g in peers])
        # Gateways no longer in the options lose their entities: the names
        # published before, and those with a remembered Base ID.
        current = {g.key for g in serial_handler.gateways} if serial_handler else set()
        entities_file = os.path.join(CONFIG_PATH, "gateway_entities.json")
        earlier = set(_load_json(entities_file) or []) | set(_known_gateway_names())
        gone = {gateway_key(n): n for n in earlier}
        gone = [(k, n) for k, n in gone.items() if k not in current]
        keep = {c["unique_id"] for c in configs}
        for item in mapping_manager.get_gateway_diagnostic_configs(
                mqtt_handler.prefix, extra_gateways=gone):
            if item["unique_id"] in keep:
                continue
            await mqtt_handler.remove_discovery_config(
                component=item["component"], unique_id=item["unique_id"])
        for item in configs:
            if GATEWAY_DIAGNOSTICS:
                await mqtt_handler.publish_discovery_config(
                    component=item["component"],
                    unique_id=item["unique_id"],
                    config=item["config"]
                )
            else:
                await mqtt_handler.remove_discovery_config(
                    component=item["component"],
                    unique_id=item["unique_id"]
                )
        try:
            with open(entities_file, "w") as f:
                json.dump([g.name for g in peers] if GATEWAY_DIAGNOSTICS else [], f)
        except OSError as e:
            logger.warning(f"Gateway entity list not saved: {e}")
        if GATEWAY_DIAGNOSTICS:
            logger.info(f"Gateway diagnostics on: published {len(configs)} entities")
            await _publish_gateway_state(force=True)
    except Exception as e:
        logger.error(f"Failed to publish gateway diagnostics discovery: {e}")

    # Re-publish cached states AFTER all discoveries are sent
    # Give HA time to process discovery configs before sending states
    if mqtt_handler.cache_states:
        # Drop cached states of devices that are gone before anything is sent.
        # Deletes and renames made before 1.7.2 left their entries behind, and
        # every start republished them as retained state under a name nothing
        # points at, which a later device reusing that name would inherit (#36).
        await mqtt_handler.prune_cached_states(device_manager.devices.keys())
        await asyncio.sleep(2)
        await mqtt_handler.republish_cached_states()


def _last_telegram_from_cache() -> Optional[str]:
    """Newest `last_seen` across the cached device states, or None.

    The telegram buffer lives in memory only, so right after a restart it is
    empty and the gateway would report "no telegram yet" even when the radio
    has been working for weeks. The per-device state cache survives the
    restart and carries the timestamp, so the newest one stands in until a
    real telegram arrives. It is not a placeholder: a telegram did arrive,
    just before this process started.
    """
    if not (mqtt_handler and device_manager):
        return None
    newest = None
    for name in device_manager.devices:
        seen = _parse_last_seen((mqtt_handler.get_last_state(name) or {}).get("last_seen"))
        if seen and (newest is None or seen > newest):
            newest = seen
    return newest.isoformat() if newest else None


def _gateway_diagnostics_state() -> Dict:
    """The gateway's own state: transceiver, device count, command queue."""
    state = {
        "transceiver_connected": bool(serial_handler and serial_handler.is_connected),
        "base_id": serial_handler.base_id if serial_handler else None,
        "device_count": device_manager.device_count if device_manager else 0,
        **{f"gw_{g.key}_{k}": v for g in (serial_handler.peers if serial_handler else [])
           for k, v in (("connected", g.is_connected and g.base_id is not None), ("base_id", g.base_id),
                        ("last_telegram", _iso(serial_handler.last_rx.get(g.name))))},
        "last_telegram": None,
        "version": VERSION,
    }
    if telegram_buffer:
        recent = telegram_buffer.get_recent(1)
        if recent:
            state["last_telegram"] = recent[0].get("timestamp")
    if serial_handler and serial_handler.peers:
        # Several gateways: this device is gateway 1, the others have their own
        state["last_telegram"] = _iso(serial_handler.last_rx.get(serial_handler.name))
    if state["last_telegram"] is None:
        state["last_telegram"] = _last_telegram_from_cache()
    # The queue's counters belong to this payload whether or not the queue
    # exists yet. It is created only once MQTT is up, and a telegram or the
    # watchdog can publish before that: the templates then render against a
    # missing key, which Home Assistant 2026.10 reports as a template variable
    # warning on every publish. Zeroes are also simply true at that point.
    state.update({"busy": False, "pending": 0, "in_flight": 0,
                  "busy_since": None, "last_busy_seconds": 0.0,
                  "dropped": 0, "timed_out": 0})
    if command_queue:
        state.update(command_queue.stats())
    return state


async def _on_telegram_for_diagnostics(telegram):
    """Telegram callback: only there to refresh the diagnostics topic."""
    await _publish_gateway_state()


async def _publish_gateway_state(force: bool = False):
    """Publish the gateway diagnostics topic, if the option is switched on.

    Every busy/idle transition of the command queue goes out immediately, that
    is the edge an automation waits for. Anything in between is throttled,
    since a burst would otherwise write one message per command start and end.
    """
    global _queue_last_published_at, _queue_last_busy

    if not GATEWAY_DIAGNOSTICS or not mqtt_handler:
        return

    state = _gateway_diagnostics_state()
    now = time.monotonic()
    changed = state.get("busy") != _queue_last_busy
    wait = QUEUE_PUBLISH_MIN_INTERVAL - (now - _queue_last_published_at)
    if not (force or changed) and wait > 0:
        global _queue_trailing
        if _queue_trailing is None or _queue_trailing.done():
            _queue_trailing = asyncio.create_task(_publish_gateway_state_later(wait))
        return

    _queue_last_busy = state.get("busy")
    _queue_last_published_at = now
    await mqtt_handler.publish(mqtt_handler.diagnostics_topic, state, retain=True)


async def _publish_gateway_state_later(delay: float):
    await asyncio.sleep(delay)
    await _publish_gateway_state()


async def _echo_switch_state(device_name: str, command: str):
    """Echo a commanded switch state to the device's state topic.

    Switch entities are not published as optimistic, because that makes Home
    Assistant mark them assumed_state and render two buttons instead of a
    toggle (ADR-0008). The toggle therefore needs a state to react to, and
    actuators without status reporting never send one. The echo is merged into
    the last known payload so the other fields (RSSI, Last Seen) survive; a
    status confirmation from the actuator later overwrites it with the real
    value.
    """
    if command not in ("ON", "OFF") or not mqtt_handler:
        return
    state = dict(mqtt_handler.get_last_state(device_name) or {})
    state["state"] = command
    _echo_raw_output(state, command == "ON", None)
    await mqtt_handler.publish_state(device_name, state)


def _echo_raw_output(state: Dict, on: bool, level):
    """Bring the actuator's own output fields in line with the echo.

    The echo is built on the last payload, so it carried the old SW / EDIM
    next to the new state until the actuator answered: "ON" with SW 0 (#52).
    They are set to what was commanded rather than dropped, since entities
    can read them from this topic and a missing field leaves them blank. The
    actuator's status overwrites them when it arrives. D2-01 OV stays as it
    is: on a two-channel module it is shared between the channels.
    """
    if "SW" in state:
        state["SW"] = 1 if on else 0
        if "SW_text" in state:
            state["SW_text"] = "On" if on else "Off"  # EEP.xml item text
    if "EDIM" in state and level is not None:
        state["EDIM"] = float(level) if on else 0.0


async def _echo_light_state(device_name: str, command: str, brightness: int = None):
    """Same idea as _echo_switch_state, for dimmers.

    A light entity is not optimistic either, so until the actuator reports
    back, Home Assistant keeps showing the previous value, the lamp obeys the
    command while the entity still reads 18%. Eltako dimmers do report, but
    only after a moment, and a lost telegram leaves the stale value standing
    forever. Echoing the commanded state closes that window; the actuator's
    own status overwrites it as soon as it arrives.

    brightness is 0-100 to match brightness_scale in the discovery config.
    """
    if not mqtt_handler:
        return
    previous = mqtt_handler.get_last_state(device_name) or {}
    state = dict(previous)
    state["state"] = command
    if command == "OFF":
        # The last level stays in the state, see keep_level_when_off (#52).
        state["brightness"] = 0
        keep_level_when_off(state, previous)
    elif brightness is not None:
        state["brightness"] = brightness
    _echo_raw_output(state, command == "ON", state.get("brightness") if command == "ON" else 0)
    await mqtt_handler.publish_state(device_name, state)


def _cover_press_hold(device) -> float:
    """Seconds an F6 cover's Open/Close press is held. ADR-0019."""
    if device.press_time and device.press_time > 0:
        return device.press_time / 1000.0
    return RPS_HOLD_SECONDS


def _command_extra_time(device_name: str) -> float:
    """Time a command may need beyond the queue's normal deadline.

    A long press is held in full before the release goes out, so the
    command legitimately takes that long. Without this the queue would
    report every Open/Close of such a cover as timed out. A device that
    shares its sender ID with such a cover waits for that press to be
    released first (ADR-0019), so it gets the same allowance.
    """
    device = device_manager.get_device(device_name) if device_manager else None
    if not device:
        return 0.0
    own = device.press_time if device.actuator_type == "cover" else 0
    own = max(own or 0, 0)
    sender = (device.sender_id or "").lower().replace("0x", "")
    waited = 0
    if sender:
        for other in device_manager.devices.values():
            if (other is not device and other.actuator_type == "cover"
                    and (other.press_time or 0) > 0
                    and (other.sender_id or "").lower().replace("0x", "") == sender):
                waited = max(waited, other.press_time)
    return (own + waited) / 1000.0


async def _handle_device_command(device_name: str, payload: str, entity: str = None):
    """Handle MQTT command for an actuator device, send F6 telegram.

    For Eltako actuators (FD62NPN, FSR61, FSB61, etc.):
    - ON: F6 rocker BI (0x50) press + release
    - OFF: F6 rocker BO (0x70) press + release

    Note that an actuator's own confirmation telegram uses the opposite
    convention (0x70 = ON), see the switch branch in serial_handler.
    """
    global serial_handler, device_manager, mqtt_handler

    # A valve (A5-20-01) is not commanded now: the value is stored and goes
    # out in the reply to its next telegram, the only moment it listens
    # (ADR-0029). So no transceiver is needed here.
    if valve_control is not None and device_manager is not None:
        valve = device_manager.get_device(device_name)
        if is_valve(valve):
            await valve_control.handle_command(valve, payload, entity)
            return

    # A room controller sends set point and room temperature (ADR-0059).
    if room_control is not None and device_manager is not None:
        controller = device_manager.get_device(device_name)
        if is_room_control(controller):
            await room_control.handle_command(controller, payload, entity)
            return

    # A ventilation unit (D2-50) takes a mode or a status request (ADR-0046).
    if ventilation is not None and device_manager is not None:
        unit = device_manager.get_device(device_name)
        if is_ventilation(unit) and await ventilation.handle_command(unit, payload, entity):
            return

    # A pilot wire module's mode is its own command (CMD 8), whatever role
    # the device has for its output (ADR-0032).
    if pilot_wire is not None and entity == PILOT_ENTITY_MODE and device_manager is not None:
        module = device_manager.get_device(device_name)
        if is_pilot(module):
            await pilot_wire.set_mode(module, payload)
            return

    # A command that arrives while the transport reconnects (about a second
    # after a gateway closed the connection) waits for it instead of being
    # dropped (issue #51).
    if not device_manager:
        return

    device = device_manager.get_device(device_name)
    # The gateway the device's sender belongs to (ADR-0057).
    gw = serial_handler.gateway_for(device.sender_id if device else None) if serial_handler else None
    if gw and not gw.is_connected:
        await gw.wait_connected(5)
    if not gw or not gw.is_connected:
        logger.warning(f"Command for {device_name} not sent: transceiver not connected")
        return
    if not device:
        logger.warning(f"Command for unknown device: {device_name}")
        return

    if not device.actuator_type:
        logger.debug(f"Ignoring command for sensor-only device: {device_name}")
        return

    if not device.sender_id:
        logger.warning(f"Cannot send command for {device_name}: no sender_id configured")
        return

    # Parse sender ID to integer
    try:
        sender_id = int(device.sender_id.replace("0x", "").replace("0X", ""), 16)
        destination = int(device.address.replace("0x", "").replace("0X", ""), 16)
    except ValueError as e:
        logger.error(f"Invalid address for {device_name}: {e}")
        return

    command = payload.strip().upper()
    logger.info(f"Actuator command: {device_name} ({device.actuator_type}) = {command}")

    # F6 rocker commands use BROADCAST like real EnOcean pushbuttons.
    # Eltako actuators match by sender ID, not by destination address.
    broadcast = 0xFFFFFFFF

    # --- EEP first, role second -------------------------------------------
    # D2-01-xx modules (NodOn SIN-2-x, in-wall relays/dimmers) are VLD devices
    # and only react to addressed "Actuator Set Output" telegrams. Branch on
    # the EEP BEFORE the role, otherwise a D2-01 registered as "light" fell
    # into the Eltako A5-38-08 path and nothing happened physically (#23).
    is_d2_01 = device.rorg.upper() == "D2" and str(device.func).zfill(2) == "01"
    if is_d2_01:
        channel = int(getattr(device, "channel", 0) or 0)
        # ON/OFF from a switch role, brightness 0-100 from a light role.
        # send_d2_01_command maps all of them to the output value.
        sent = await serial_handler.send_d2_01_command(
            sender_id, destination, command, channel=channel
        )
        if not sent:
            logger.warning(f"D2-01 {command} for {device_name} not sent, no state echo")
            return
        logger.info(f"Sent D2-01 {command} (channel {channel}) to {device_name}")
        if device.actuator_type == "switch":
            await _echo_switch_state(device_name, command)
        return

    # An RPS light actuator (Eltako FL62, FSR61 wired to a lamp) is taught in
    # as a rocker and cannot be dimmed: it ignores A5-38-08 entirely. Users
    # pick the "Light / Dimmer" role for those modules because that is what
    # they are, so route by EEP first here too (ADR-0003) and drive them with
    # the same rocker press+release the switch role uses.
    if device.actuator_type == "light" and device.rorg.upper() == "F6":
        rocker = {"ON": 0x50, "OFF": 0x70}.get(command)
        if rocker is None:
            # HA can still send a brightness number if the entity was
            # discovered before this version. Anything above 0 means "on".
            try:
                rocker = 0x70 if int(command) == 0 else 0x50
                command = "OFF" if int(command) == 0 else "ON"
            except ValueError:
                logger.warning(f"Unknown command '{command}' for RPS light {device_name}")
                return

        sent = await serial_handler.send_rps_press_release(
            sender_id=sender_id, press_data=rocker,
            destination=broadcast, label=device_name
        )
        if not sent:
            logger.warning(f"{command} for {device_name} not sent, no state echo")
            return

        logger.info(f"Sent {command} (F6 rocker press+release) to RPS light {device_name}")
        await _echo_light_state(device_name, command, brightness=100 if command == "ON" else None)

    elif device.actuator_type == "light":
        # Dimmers use A5-38-08 Central Command Dimming
        # With on_command_type=brightness, HA sends brightness (0-100) for ON,
        # "OFF" for off. "ON" text only from manual MQTT publish.
        # Every branch echoes only when the transceiver acknowledged the
        # telegram, an echo for a dropped command shows a lamp as on that
        # never got the message. See ADR-0012.
        if command == "ON":
            # Turn on at stored brightness (dim_mode=0)
            if await serial_handler.send_a5_dimmer_command(sender_id, "ON"):
                logger.info(f"Sent ON (A5-38-08 stored brightness) to {device_name}")
                await _echo_light_state(device_name, "ON")
            else:
                logger.warning(f"ON for {device_name} not sent, no state echo")
        elif command == "OFF":
            if await serial_handler.send_a5_dimmer_command(sender_id, "OFF"):
                logger.info(f"Sent OFF (A5-38-08) to {device_name}")
                await _echo_light_state(device_name, "OFF")
            else:
                logger.warning(f"OFF for {device_name} not sent, no state echo")
        else:
            # Brightness value from HA (0-100), send as 0-100 directly
            # Eltako dimmers use 0-100 range (not standard 0-255)
            try:
                val = int(command)
                dim = max(0, min(100, val))
                if dim == 0:
                    if await serial_handler.send_a5_dimmer_command(sender_id, "OFF"):
                        logger.info(f"Sent OFF (A5-38-08 brightness=0) to {device_name}")
                        await _echo_light_state(device_name, "OFF")
                    else:
                        logger.warning(f"OFF for {device_name} not sent, no state echo")
                else:
                    # DIM mode: dim_mode=1 (use DB2 value), actually sets brightness
                    if await serial_handler.send_a5_dimmer_command(sender_id, "DIM", dim_value=dim):
                        logger.info(f"Sent DIM (A5-38-08 dim={dim}, {val}%) to {device_name}")
                        await _echo_light_state(device_name, "ON", brightness=dim)
                    else:
                        logger.warning(f"DIM for {device_name} not sent, no state echo")
            except ValueError:
                logger.warning(f"Unknown command '{command}' for dimmer {device_name}")

    elif device.actuator_type == "switch":
        # D2-01 switches are handled above (EEP branch). Everything left here
        # is an Eltako-style actuator driven by simulated F6 rocker presses:
        # BI (0x50) switches on, B0 (0x70) off. send_rps_press_release keeps
        # press and release in one transmit slot, see ADR-0012.
        rocker = {"ON": 0x50, "OFF": 0x70}.get(command)
        if rocker is None:
            logger.warning(f"Unknown command '{command}' for {device_name}")
            return

        sent = await serial_handler.send_rps_press_release(
            sender_id=sender_id, press_data=rocker,
            destination=broadcast, label=device_name
        )
        if not sent:
            # No echo for a command the transceiver did not take. Echoing it
            # anyway is what made a dropped command look successful in HA.
            logger.warning(f"{command} for {device_name} not sent, no state echo")
            return

        logger.info(f"Sent {command} (F6 rocker press+release) to {device_name}")
        await _echo_switch_state(device_name, command)

    elif device.actuator_type == "cover":
        # D2-05-xx blind actuators (e.g. NodOn SIN-2-RS-01) speak structured
        # VLD (RORG D2) commands, NOT F6 rocker presses. Branch on the
        # configured EEP so Eltako/RPS covers keep the rocker-simulation path.
        is_d2_05 = device.rorg.upper() == "D2" and str(device.func).zfill(2) == "05"

        if is_d2_05:
            # Position slider: entity == "position", payload is 0..100 (HA)
            if entity == "position":
                try:
                    ha_pos = int(float(command))
                except ValueError:
                    logger.warning(f"Invalid position '{command}' for {device_name}")
                    return
                sent = await serial_handler.send_d2_05_command(
                    sender_id, destination, "POSITION", ha_position=ha_pos,
                    invert=device.invert
                )
                inv = " (inverted)" if device.invert else ""
                if sent:
                    logger.info(f"Sent D2-05 position={ha_pos}% to {device_name}{inv}")
                else:
                    logger.warning(f"D2-05 position={ha_pos}% for {device_name} was not sent")
            elif command in ("OPEN", "CLOSE", "STOP"):
                sent = await serial_handler.send_d2_05_command(
                    sender_id, destination, command, invert=device.invert
                )
                inv = " (inverted)" if device.invert else ""
                if sent:
                    logger.info(f"Sent D2-05 {command} to {device_name}{inv}")
                else:
                    logger.warning(f"D2-05 {command} for {device_name} was not sent")
            else:
                logger.warning(f"Unknown cover command '{command}' for {device_name}")
            return

        # An Eltako shutter can also be driven over EEP A5-3F-7F, which is
        # the only way to send it to a position: a rocker tap carries a
        # direction and nothing else (#40, ADR-0015). That path needs its own
        # teach-in (GFVS) in the actuator, so it stays off until the user has
        # done it and ticked "position control", and it needs the travel time
        # to turn a percentage into a runtime.
        travel_time = int(getattr(device, "travel_time", 0) or 0)
        if getattr(device, "position_control", False) and travel_time > 0:
            if command == "STOP":
                sent = await serial_handler.send_a5_eltako_cover_command(
                    sender_id, "STOP", label=device_name
                )
                if sent:
                    # The travel in flight will not reach what it was sent to,
                    # so its fallback must not fire. The actuator answers a
                    # stop with the time it actually ran, and that report is
                    # still measured against the position it started from.
                    serial_handler.cancel_cover_fallback(device_name)
                    logger.info(f"Sent A5-3F-7F STOP to {device_name}")
                else:
                    logger.warning(f"STOP for {device_name} was not sent")
                return

            if entity == "position":
                try:
                    target = max(0, min(100, int(float(command))))
                except ValueError:
                    logger.warning(f"Invalid position '{command}' for {device_name}")
                    return
            elif command in ("OPEN", "CLOSE"):
                target = 100 if command == "OPEN" else 0
            else:
                logger.warning(f"Unknown cover command '{command}' for {device_name}")
                return

            state = mqtt_handler.get_last_state(device_name) if mqtt_handler else None
            current = (state or {}).get("POS")

            if target >= 100 or target <= 0:
                # A full travel reaches the end from anywhere, so open and
                # close send the whole travel time and land on an end
                # position, which is where the position resynchronises
                # (ADR-0014). openHAB sends the configured travel time here
                # too, no margin on top: the actuator stops itself.
                direction = "OPEN" if target >= 100 else "CLOSE"
                seconds = float(travel_time)
                if current is None:
                    current = 0 if target >= 100 else 100
            else:
                if current is None:
                    # Nothing known yet. Assume the end furthest from the
                    # target: the run is then at most one full travel, and a
                    # shutter that stood somewhere else reaches its end
                    # position and reports it, which synchronises every
                    # command after this one.
                    current = 100 if target < 50 else 0
                    logger.info(f"{device_name}: position unknown, assuming {current}%")
                    # Write the assumption down before sending. The actuator
                    # answers a travel with the time it ran, and that report
                    # only becomes a position when there is a previous one to
                    # measure it against. Without this the first partial run
                    # left the position unknown again, so the slider only ever
                    # moved when an end stop was hit (#40). What goes out here
                    # is the position *before* the command, not the target, so
                    # the report is still not counted twice (ADR-0015).
                    if mqtt_handler:
                        baseline = dict(state or {})
                        baseline["POS"] = current
                        baseline.setdefault("state", "open" if current > 0 else "closed")
                        await mqtt_handler.publish_state(device_name, baseline)
                current = float(current)
                if current == target:
                    logger.info(f"{device_name} already at {target}%, nothing sent")
                    return
                direction = "OPEN" if target > current else "CLOSE"
                seconds = abs(target - current) / 100 * travel_time

            sent = await serial_handler.send_a5_eltako_cover_command(
                sender_id, direction, seconds=seconds,
                invert=device.invert, label=device_name
            )
            # No optimistic position echo: the actuator answers a travel with
            # the time it actually ran, and that report is measured against
            # the position the shutter had *before* the command. Writing the
            # target in first would make the report count the same move twice.
            # openHAB drives an FSB from the same reports for the same reason.
            if sent:
                logger.info(
                    f"Sent A5-3F-7F {direction} {seconds:.1f}s (to {target}%) "
                    f"to {device_name}"
                )
                # Remember what this travel was measured against. An actuator
                # that reports its run time settles it; one that stays mute
                # leaves the commanded target as the position instead of
                # freezing the slider and the entity on "closing" (#40).
                asyncio.create_task(serial_handler.track_cover_travel(
                    device, float(current), target, seconds
                ))
            else:
                logger.warning(f"Position {target}% for {device_name} was not sent")
            return

        # An Eltako shutter actuator reads the press duration as the command:
        # a short press runs the full travel, a long one moves only while
        # held. The pair must therefore stay atomic, see ADR-0012.
        # Up is the top half of the rocker (BO, 0x70) and down the bottom one
        # (BI, 0x50), which is how a directional pushbutton is wired and how
        # Eltako describes it: "Richtungstaster oben 'Auf' und unten 'Ab'".
        # This was the other way round until 1.8.1-beta2, so close opened the
        # shutter and open closed it (#39). "invert" flips it back for a
        # shutter that is mounted or wired the other way, and it now reaches
        # this path at all: it used to apply to D2-05 covers only, which is
        # why ticking it changed nothing here.
        rocker = {"OPEN": 0x70, "CLOSE": 0x50}.get(command)
        if rocker is not None and device.invert:
            rocker = 0x50 if rocker == 0x70 else 0x70
        if rocker is not None:
            _last_cover_rocker[device_name] = rocker
            # Forget the last report before sending: the actuator answers
            # about 200 ms later, possibly before this send returns.
            serial_handler.cover_command_sent(device_name)
            # A configured press time is for actuators that only travel on a
            # long press (Flextron ALADIN, ADR-0019). Stop below stays a tap,
            # which halts a running shutter on those as well.
            sent = await serial_handler.send_rps_press_release(
                sender_id=sender_id, press_data=rocker,
                destination=broadcast, label=device_name,
                hold=_cover_press_hold(device)
            )
        elif command == "STOP":
            # A short tap stops a running shutter: "Kurzes Tippen unterbricht
            # die Bewegung sofort" (FJ62 manual), "Mit eingelernten Tastern
            # kann jederzeit unterbrochen werden!" (Eltako telegram
            # documentation). What used to be sent here was a bare release,
            # which no real rocker ever sends without a press, and the actuator
            # ignored it (issue #39). The last direction is repeated on
            # purpose: the opposite one is a reversal command on Eltako
            # actuators, not a stop.
            # Nothing to repeat before the first command of a session. Up is
            # the safer guess for a tap that starts a run instead of ending
            # one, a shutter going down can trap something.
            # Only a tap stops it, and the same tap starts a shutter that
            # stands still (issue #49). When the actuator's last report since
            # the last command says it stopped, nothing is sent. Without such
            # a report the tap goes out as before: stopping a moving shutter
            # matters more than an occasional restart. A second Stop before
            # the first is answered is not sent either: the actuator takes it
            # as a new tap. ADR-0037.
            blocked = serial_handler.cover_stop_blocked(device_name)
            if blocked:
                logger.info(f"STOP for {device_name} not sent: {blocked}")
                return
            rocker = _last_cover_rocker.get(device_name, 0x70)
            # Before sending, the report can come before this send returns.
            serial_handler.cover_stop_sent(device_name)
            sent = await serial_handler.send_rps_press_release(
                sender_id=sender_id, press_data=rocker,
                destination=broadcast, label=device_name
            )
        else:
            logger.warning(f"Unknown cover command '{command}' for {device_name}")
            return

        # Covers were the one path that said nothing about the outcome, which
        # left a field log with nine cover commands and no way to tell whether
        # they went out. Covers carry no state echo, so this line is all there
        # is to go on.
        if sent:
            logger.info(f"Sent {command} (F6 rocker) to {device_name}")
        else:
            logger.warning(f"{command} for {device_name} was not sent")


# Create FastAPI app
app = FastAPI(
    title="EnOcean MQTT UI",
    # An AI assistant that reads this schema through an MCP server lands
    # here first, so it points to the guide (ADR-0033).
    description=(
        "EnOcean to MQTT bridge for Home Assistant with a web UI. "
        "AI assistants: read GET /api/ai/guide first. It explains how to add "
        "and teach in devices and lists device-specific pitfalls. Ask the "
        "user before any write."
    ),
    version=VERSION,
    lifespan=lifespan
)

# Mount static files
app.mount("/static", StaticFiles(directory="static"), name="static")

# Templates
templates = Jinja2Templates(directory="templates")

# Include API routers
app.include_router(devices.router, prefix="/api/devices", tags=["devices"])
app.include_router(eep.router, prefix="/api/eep", tags=["eep"])
app.include_router(mappings.router, prefix="/api/mappings", tags=["mappings"])
app.include_router(system.router, prefix="/api/system", tags=["system"])
app.include_router(gateway.router, prefix="/api/gateway", tags=["gateway"])


@app.get("/", response_class=HTMLResponse)
async def root(request: Request):
    """Serve the main UI"""
    # Never cache the page: it names the script versions to load, and a
    # cached copy kept a browser on the previous version's scripts.
    return templates.TemplateResponse(request, "index.html", {
        "version": VERSION, "asset_tag": ASSET_TAG
    }, headers={"Cache-Control": "no-store"})


AI_GUIDE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "ai_guide.md")


@app.get("/api/ai/guide", response_class=PlainTextResponse, tags=["ai"],
         summary="Setup guide for AI assistants (Markdown)")
async def ai_guide():
    """How to add, teach in and diagnose devices, with the pitfalls of
    specific devices (Eltako, radiator valves, pilot wire, D2 modules) and
    the migration from other EnOcean apps. Read this before configuring
    anything. ADR-0033."""
    with open(AI_GUIDE, encoding="utf-8") as f:
        return PlainTextResponse(f.read(), media_type="text/markdown; charset=utf-8")


DEVICE_CATALOG = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "device_catalog.json")


@app.get("/api/help/devices", tags=["ai"],
         summary="Catalogue of verified devices with setup steps")
async def device_catalog():
    """Devices whose setup was verified by users or in tests: profile,
    which way to add them (auto, actuator, manual), teach-in steps, where
    the ID is, and pitfalls. Used by the Add Device page. ADR-0034."""
    with open(DEVICE_CATALOG, encoding="utf-8") as f:
        return json.load(f)


@app.get("/health")
async def health():
    """Health check endpoint"""
    return {
        "status": "ok",
        "mqtt_connected": mqtt_handler.is_connected if mqtt_handler else False,
        "enocean_connected": serial_handler.is_connected if serial_handler else False,
        "device_count": device_manager.device_count if device_manager else 0,
        "profile_count": eep_manager.profile_count if eep_manager else 0,
        # Command queue counters, so a burst problem can be diagnosed without
        # reading a debug log (ADR-0012).
        "commands_pending": command_queue.pending if command_queue else 0,
        "commands_dropped": command_queue.dropped if command_queue else 0,
        "commands_timed_out": command_queue.timed_out if command_queue else 0
    }


if __name__ == "__main__":
    import uvicorn
    # Suppress uvicorn's own startup messages ("Uvicorn running on http://0.0.0.0:8099",
    # "Application startup complete") which confuse users.
    # Our own "started successfully" message in the lifespan is clearer.
    uvicorn.run(
        app,
        host="0.0.0.0",
        port=8099,
        log_level="warning",
        log_config=None
    )
