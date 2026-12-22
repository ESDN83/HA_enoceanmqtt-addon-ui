"""
The app as a room controller (EEP A5-10-06) for heating actuators that expect
one, e.g. Eltako F4H12. ADR-0059, forum post 91.

The actuator compares set point and room temperature itself, so it needs both,
and it needs them regularly: an F4H12 switches to fault operation after one
hour without a telegram (manual 30 400 132). Home Assistant sets the set
point through a climate entity, the room temperature is read from any Home
Assistant sensor.

Format from Eltako, "Inhalte der Eltako-Funktelegramme" (FTR65HS, FTR86B,
FUTH65D, all A5-10-06), cross-checked against FHEM 10_EnOcean.pm:

- teach-in  40 30 0D 87
- data      DB3 night reduction (0 = none), DB2 set point 0..40 C (0..255),
            DB1 room temperature 0..40 C (255..0), DB0 0x0F
"""

import asyncio
import json
import logging
import math
import os
import time
import urllib.request
from datetime import datetime, timezone
from typing import Any, Dict, Optional

import aiofiles
import yaml

logger = logging.getLogger(__name__)

ROLE = "climate"
ROOM_EEP = "A5-10-06"
TEACH_IN = bytes([0x40, 0x30, 0x0D, 0x87])

# 8 C is the frost protection of the actuator, and what "off" sends.
TEMP_MIN, TEMP_MAX = 8.0, 30.0
MODES = ("heat", "off")
DEFAULTS = {"temperature": 20.0, "mode": "heat"}

CHECK_SECONDS = 60     # how often the room temperature is read
REPEAT_SECONDS = 600   # sent at least this often, the actuator's limit is one hour
CHANGE_K = 0.3         # sent at once when the room temperature moved this much

ENTITY_TEMPERATURE = "target_temperature"
ENTITY_MODE = "mode"


def is_room_control(device) -> bool:
    return device is not None and getattr(device, "actuator_type", "") == ROLE


def payload(set_point: float, room: float) -> bytes:
    """The four data bytes of a room controller."""
    def scale(value):
        return round(min(max(value, 0.0), 40.0) * 255 / 40)
    return bytes([0x00, scale(set_point), 255 - scale(room), 0x0F])


def parse_temperature(state: Dict[str, Any]) -> Optional[float]:
    """Celsius from a Home Assistant state, None if it holds no temperature."""
    try:
        value = float(state.get("state"))
    except (TypeError, ValueError):
        return None  # unavailable, unknown
    if (state.get("attributes") or {}).get("unit_of_measurement") == "°F":
        value = (value - 32) * 5 / 9
    return round(value, 2) if math.isfinite(value) else None


def _read_ha_state(entity_id: str) -> Dict[str, Any]:
    req = urllib.request.Request(
        f"http://supervisor/core/api/states/{entity_id}",
        headers={"Authorization": f"Bearer {os.getenv('SUPERVISOR_TOKEN', '')}"})
    with urllib.request.urlopen(req, timeout=10) as resp:
        return json.loads(resp.read())


class RoomControl:
    """Keeps the set points and sends them with the room temperature."""

    def __init__(self, config_path: str, serial_handler, device_manager, mqtt_handler):
        self.serial_handler = serial_handler
        self.device_manager = device_manager
        self.mqtt_handler = mqtt_handler
        self._file = os.path.join(config_path, "room_setpoints.yaml")
        self._values: Dict[str, Dict[str, Any]] = {}
        # Per device: room temperature last read, and what was sent when
        self._room: Dict[str, Optional[float]] = {}
        self._sent: Dict[str, Dict[str, Any]] = {}
        self._task = None

    async def load(self):
        if not os.path.exists(self._file):
            return
        try:
            async with aiofiles.open(self._file, "r") as f:
                self._values = yaml.safe_load(await f.read()) or {}
        except Exception as e:
            logger.error(f"Could not read {self._file}: {e}")

    async def _save(self):
        try:
            async with aiofiles.open(self._file, "w") as f:
                await f.write(yaml.safe_dump(self._values, allow_unicode=True))
        except Exception as e:
            logger.error(f"Could not write {self._file}: {e}")

    def rename(self, old: str, new: str):
        for store in (self._values, self._room, self._sent):
            if old in store:
                store[new] = store.pop(old)
        asyncio.create_task(self._save())

    def forget(self, name: str):
        """A deleted device: a new one with its name must not inherit "off"."""
        for store in (self._values, self._room, self._sent):
            store.pop(name, None)
        asyncio.create_task(self._save())

    def values(self, name: str) -> Dict[str, Any]:
        return dict(DEFAULTS, **self._values.get(name, {}))

    def state_fields(self, name: str) -> Dict[str, Any]:
        v = self.values(name)
        return {
            "SET_TEMP": v["temperature"],
            "SET_MODE": v["mode"],
            "ROOM_TEMP": self._room.get(name),
            "LAST_SENT": self._sent.get(name, {}).get("at"),
        }

    async def _publish(self, name: str):
        if self.mqtt_handler:
            state = dict(self.mqtt_handler.get_last_state(name) or {})
            state.update(self.state_fields(name))
            await self.mqtt_handler.publish_state(name, state)

    def start(self):
        if self._task is None:
            self._task = asyncio.create_task(self._loop())

    async def _loop(self):
        while True:
            for device in list(self.device_manager.devices.values()):
                if not is_room_control(device):
                    continue
                try:
                    await self.update(device)
                except Exception as e:
                    logger.error(f"Room controller {device.name}: {e}")
            await asyncio.sleep(CHECK_SECONDS)

    async def _read_room(self, device) -> Optional[float]:
        entity_id = device.temperature_entity
        if not entity_id:
            logger.warning(f"Room controller {device.name}: no temperature sensor chosen, nothing is sent")
            return None
        try:
            state = await asyncio.get_running_loop().run_in_executor(None, _read_ha_state, entity_id)
        except Exception as e:
            logger.warning(f"Room controller {device.name}: {entity_id} not readable: {e}")
            return None
        value = parse_temperature(state)
        if value is None:
            logger.warning(f"Room controller {device.name}: {entity_id} is "
                           f"{state.get('state')!r}, nothing is sent")
        return value

    async def update(self, device, force: bool = False) -> bool:
        """Read the room temperature and send if something changed or is due.

        Without a room temperature nothing goes out. The actuator then enters
        its own fault operation, which is safer than an invented value.
        """
        name = device.name
        before = self.state_fields(name)
        room = self._room[name] = await self._read_room(device)
        sent = False
        if room is not None and device.sender_id:
            v = self.values(name)
            set_point = TEMP_MIN if v["mode"] == "off" else v["temperature"]
            last = self._sent.get(name)
            if (force or last is None or last["set_point"] != set_point
                    or abs(last["room"] - room) >= CHANGE_K
                    or time.monotonic() - last["time"] >= REPEAT_SECONDS):
                sender = int(device.sender_id.lower().replace("0x", ""), 16)
                sent = bool(await self.serial_handler.send_telegram(
                    sender, 0xA5, payload(set_point, room)))
                if sent:
                    self._sent[name] = {
                        "set_point": set_point, "room": room, "time": time.monotonic(),
                        "at": datetime.now(timezone.utc).isoformat(timespec="seconds")}
                    logger.info(f"Room controller {name}: sent set point {set_point} C, room {room} C")
                else:
                    logger.warning(f"Room controller {name}: not sent, next try in {CHECK_SECONDS} s")
        if self.state_fields(name) != before:
            await self._publish(name)
        return sent

    async def handle_command(self, device, command: str, entity: Optional[str]):
        """From Home Assistant, or by hand: a number is the set point, heat or
        off the mode, SEND repeats the current values."""
        p = (command or "").strip().lower()
        v = self._values.setdefault(device.name, {})
        if p in MODES and entity in (None, ENTITY_MODE):
            v["mode"] = p
        elif not (p == "send" and entity is None):
            try:
                value = float(p)
                if entity not in (None, ENTITY_TEMPERATURE) or not math.isfinite(value):
                    raise ValueError(p)
            except ValueError:
                logger.warning(f"Room controller {device.name}: invalid command {command!r} for {entity}")
                return
            v["temperature"] = round(min(max(value, TEMP_MIN), TEMP_MAX), 1)
        await self._save()
        # Shown at once, also when the telegram cannot go out yet
        await self._publish(device.name)
        await self.update(device, force=True)
