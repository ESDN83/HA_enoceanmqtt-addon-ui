"""
Mapping Manager - Handles EEP to MQTT/HA entity mappings

Generates Home Assistant MQTT discovery configurations compatible with
ChristopheHD/HA_enoceanmqtt-addon discovery format.

Discovery UID format: enocean_{EEP}_{ADDR}_{SHORTCUT}
  e.g., enocean_A53003_05834FA4_DI0
With sender: enocean_{EEP}_{ADDR}_{SENDER}_{SHORTCUT}
  e.g., enocean_A53003_05834FA4_AABBCCDD_DI0
"""

import os
import logging
from typing import Dict, List, Optional, Any
import yaml
import aiofiles
from core.room_control import ROLE as ROOM_ROLE, TEMP_MIN as ROOM_MIN, TEMP_MAX as ROOM_MAX
from core.valve_control import is_valve_eep, TEMP_RANGE as VALVE_TEMP_RANGE, SUMMER_EEPS as VALVE_SUMMER_EEPS

logger = logging.getLogger(__name__)

# D2-01 types with the dimming function, from the "Supported function ... of
# Type" table of the D2-01 specification (EEP 2.6.8, page 3). Every other
# type only switches, although the telegram carries a dim value. Issue #73.
DIMMABLE_D2_01 = {"D2-01-02", "D2-01-03", "D2-01-04", "D2-01-05", "D2-01-09", "D2-01-16"}


def _rocker_button_binary_sensors() -> Dict[str, Any]:
    """Build the four per-button binary_sensor mappings for an RPS rocker
    switch (F6-02-01 / F6-02-02).

    Each button is ON while it is physically held (Energy Bow EB == 1 and the
    rocker field points at that button) and OFF on release (EB == 0). Both the
    first action (R1) and the optional second action (R2 when SA == 1) are
    checked, so a two-button press lights up both sensors.

    R1/R2 button encoding per EEP F6-02-0x:
        0 = AI (Rocker A, bottom)   1 = AO (Rocker A, top)
        2 = BI (Rocker B, bottom)   3 = BO (Rocker B, top)
    """
    buttons = {"AI": 0, "AO": 1, "BI": 2, "BO": 3}
    mapping: Dict[str, Any] = {}
    for shortcut, code in buttons.items():
        mapping[shortcut] = {
            "component": "binary_sensor",
            "name": f"Button {shortcut}",
            "icon": "mdi:gesture-tap-button",
            "value_template": (
                "{{ 1 if value_json.EB == 1 and "
                f"(value_json.R1 == {code} or "
                f"(value_json.SA == 1 and value_json.R2 == {code})) else 0 }}}}"
            ),
        }
    return mapping


# Default mappings for common EEP profiles

# Occupancy: EEP.xml calls the field PIRS in every A5-07/A5-08 profile, and
# its meaning differs per profile. The mapping key stays PIR so the entity
# keeps its unique_id (ADR-0022). An empty render skips telegrams that carry
# no PIRS (teach-in), the way the plain template did.
_PIRS_A5_07_01 = "{{ ('1' if value_json.PIRS >= 128 else '0') if value_json.PIRS is defined else '' }}"
_PIRS_A5_07_0X = "{{ value_json.PIRS if value_json.PIRS is defined else '' }}"
_PIRS_A5_08 = "{{ (1 - value_json.PIRS) if value_json.PIRS is defined else '' }}"

# D5-00-01: EEP.xml says CO 0 = open, 1 = closed; a door binary_sensor is on
# when open. Under the old CO key, so the entity keeps its unique_id.
_CO_OPEN = "{{ (1 - value_json.CO) if value_json.CO is defined else '' }}"

# A5-14-09/0A window handle: CT 0 closed, 1 tilt, 3 open (2 reserved). The
# window counts as open when tilted too.
_CT_OPEN = "{{ ('0' if value_json.CT == 0 else '1') if value_json.CT is defined else '' }}"
_CT_STATE = ("{{ {0: 'closed', 1: 'tilted', 3: 'open'}.get(value_json.CT, '') "
             "if value_json.CT is defined else '' }}")

# Mappings below that once read fields their profile does not have were
# corrected against EEP.xml in beta10 (ADR-0025). The keys stay, so each
# entity keeps its unique_id; the value_template reads the real field.
# Profiles without a definition in EEP.xml are left alone: nothing decodes
# them without a custom profile.

# A5-06-01: RS picks which of the two ranges the telegram uses.
_ILL_A5_06_01 = ("{{ (value_json.ILL2 if value_json.RS == 1 else value_json.ILL1) "
                 "if value_json.RS is defined else '' }}")
# A5-09-04: the sensor flags whether temperature and humidity are fitted.
_TMP_A5_09_04 = "{{ value_json.TMP if value_json.TSN == 1 else '' }}"
_HUM_A5_09_04 = "{{ value_json.HUM if value_json.HSN == 1 else '' }}"
# A5-12-01: MR is either the cumulative kWh (DT 0) or the current W (DT 1),
# divided by 1/10/100/1000 (DIV). The other kind renders empty, which keeps
# the entity's last value.
_MR_DIV = "[1, 10, 100, 1000][value_json.DIV | int]"
_ENERGY_A5_12_01 = ("{{ (value_json.MR / " + _MR_DIV + ") | round(3) "
                    "if value_json.DT == 0 else '' }}")
_POWER_A5_12_01 = ("{{ (value_json.MR / " + _MR_DIV + ") | round(3) "
                   "if value_json.DT == 1 else '' }}")
# D2-01 in sensor mode: OV is 0-100 %, 127 means not valid. Any level counts
# as on, so a dimmer at 40 % is on, not "no matching payload".
_OV_ON = ("{% set v = value_json.OV | int(-1) %}"
          "{{ '' if v < 0 or v == 127 else ('1' if v > 0 else '0') }}")
_OV_CH1_ON = ("{% set v = value_json.OV_CH1 | int(-1) %}"
              "{{ '' if v < 0 or v == 127 else ('1' if v > 0 else '0') }}")

DEFAULT_MAPPINGS = {
    # 4BS Temperature Sensors (A5-02-xx)
    "A5-02-05": {
        "TMP": {
            "component": "sensor",
            "name": "Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C",
            "value_template": "{{ value_json.TMP }}"
        }
    },
    # 4BS Temperature and Humidity (A5-04-01)
    "A5-04-01": {
        "TMP": {
            "component": "sensor",
            "name": "Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C"
        },
        "HUM": {
            "component": "sensor",
            "name": "Humidity",
            "device_class": "humidity",
            "unit_of_measurement": "%"
        }
    },
    # 4BS Occupancy Sensor (A5-07-01)
    "A5-07-01": {
        "PIR": {
            "component": "binary_sensor",
            "name": "Occupancy",
            "device_class": "occupancy",
            # PIRS 0-255, 128 and up means motion
            "value_template": _PIRS_A5_07_01
        },
        "SVC": {
            "component": "sensor",
            "name": "Supply Voltage",
            "device_class": "voltage",
            "unit_of_measurement": "V"
        }
    },
    # 4BS Digital Input (A5-30-03)
    "A5-30-03": {
        "DI0": {
            "component": "binary_sensor",
            "name": "Input 0",
            "device_class": "power"
        },
        "DI1": {
            "component": "binary_sensor",
            "name": "Input 1",
            "device_class": "power"
        },
        "DI2": {
            "component": "binary_sensor",
            "name": "Input 2",
            "device_class": "power"
        },
        "DI3": {
            "component": "binary_sensor",
            "name": "Input 3",
            "device_class": "power"
        }
    },
    # 1BS Contact Sensor (D5-00-01)
    "D5-00-01": {
        "CO": {
            "component": "binary_sensor",
            "name": "Contact",
            "device_class": "door",
            # CO 1 means closed, and HA's door class reads on as open (ADR-0023)
            "value_template": _CO_OPEN
        }
    },
    # RPS Rocker Switch, 2 Rockers (F6-02-01)
    # Keeps the existing Rocker A/B text sensors + Energy Bow (backwards
    # compatible) and adds one momentary binary_sensor per button (AI/AO/BI/BO).
    "F6-02-01": {
        "R1": {
            "component": "sensor",
            "name": "Rocker A",
            "icon": "mdi:gesture-tap-button",
            "value_template": "{{ value_json.R1_text }}"
        },
        "R2": {
            "component": "sensor",
            "name": "Rocker B",
            "icon": "mdi:gesture-tap-button",
            "value_template": "{{ value_json.R2_text }}"
        },
        "EB": {
            "component": "binary_sensor",
            "name": "Energy Bow",
            "device_class": "power"
        },
        **_rocker_button_binary_sensors()
    },
    # RPS Rocker Switch, 2 Rockers, Light and Blind Control (F6-02-02)
    # e.g. Eltako FT55. One momentary binary_sensor per button (AI/AO/BI/BO)
    # plus Rocker A/B text sensors for the last-pressed button.
    "F6-02-02": {
        "R1": {
            "component": "sensor",
            "name": "Rocker A",
            "icon": "mdi:gesture-tap-button",
            "value_template": "{{ value_json.R1_text }}"
        },
        "R2": {
            "component": "sensor",
            "name": "Rocker B",
            "icon": "mdi:gesture-tap-button",
            "value_template": "{{ value_json.R2_text }}"
        },
        **_rocker_button_binary_sensors()
    },
    # RPS Smoke Detector (F6-05-02). SMO per EEP.xml: 0 alarm off, 16 alarm
    # on, 48 energy low. An energy-low telegram says nothing about smoke, so
    # Smoke renders empty (no update) for it (#58).
    "F6-05-02": {
        "SMO": {
            "component": "binary_sensor",
            "name": "Smoke",
            "device_class": "smoke",
            "value_template": "{{ {0: '0', 16: '1'}.get(value_json.SMO, '') if value_json.SMO is defined else '' }}"
        },
        "BAT": {
            "component": "binary_sensor",
            "name": "Battery Low",
            "device_class": "battery",
            "entity_category": "diagnostic",
            "value_template": "{{ ('1' if value_json.SMO == 48 else '0') if value_json.SMO is defined else '' }}"
        }
    },
    # VLD Electronic Switch (D2-01-0F)
    "D2-01-0F": {
        "CMD": {
            "component": "switch",
            "name": "Switch",
            "icon": "mdi:power"
        },
        "OV": {
            "component": "sensor",
            "name": "Output Value",
            "unit_of_measurement": "%"
        }
    },
    # VLD Blinds Control (D2-05-00)
    "D2-05-00": {
        "POS": {
            "component": "cover",
            "name": "Position",
            "device_class": "blind"
        },
        "ANG": {
            "component": "sensor",
            "name": "Angle",
            "unit_of_measurement": "°"
        }
    },
    # 4BS Temperature Sensors (A5-02 family), from arno0392 fork
    "A5-02-01": {
        "TMP": {
            "component": "sensor",
            "name": "Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C"
        }
    },
    "A5-02-02": {
        "TMP": {
            "component": "sensor",
            "name": "Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C"
        }
    },
    "A5-02-03": {
        "TMP": {
            "component": "sensor",
            "name": "Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C"
        }
    },
    "A5-02-04": {
        "TMP": {
            "component": "sensor",
            "name": "Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C"
        }
    },
    "A5-02-06": {
        "TMP": {
            "component": "sensor",
            "name": "Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C"
        }
    },
    "A5-02-07": {
        "TMP": {
            "component": "sensor",
            "name": "Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C"
        }
    },
    "A5-02-08": {
        "TMP": {
            "component": "sensor",
            "name": "Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C"
        }
    },
    "A5-02-09": {
        "TMP": {
            "component": "sensor",
            "name": "Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C"
        }
    },
    "A5-02-0A": {
        "TMP": {
            "component": "sensor",
            "name": "Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C"
        }
    },
    "A5-02-0B": {
        "TMP": {
            "component": "sensor",
            "name": "Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C"
        }
    },
    "A5-02-10": {
        "TMP": {
            "component": "sensor",
            "name": "Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C"
        }
    },
    "A5-02-11": {
        "TMP": {
            "component": "sensor",
            "name": "Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C"
        }
    },
    "A5-02-12": {
        "TMP": {
            "component": "sensor",
            "name": "Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C"
        }
    },
    "A5-02-13": {
        "TMP": {
            "component": "sensor",
            "name": "Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C"
        }
    },
    "A5-02-14": {
        "TMP": {
            "component": "sensor",
            "name": "Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C"
        }
    },
    "A5-02-15": {
        "TMP": {
            "component": "sensor",
            "name": "Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C"
        }
    },
    "A5-02-16": {
        "TMP": {
            "component": "sensor",
            "name": "Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C"
        }
    },
    "A5-02-17": {
        "TMP": {
            "component": "sensor",
            "name": "Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C"
        }
    },
    "A5-02-18": {
        "TMP": {
            "component": "sensor",
            "name": "Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C"
        }
    },
    "A5-02-19": {
        "TMP": {
            "component": "sensor",
            "name": "Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C"
        }
    },
    "A5-02-1A": {
        "TMP": {
            "component": "sensor",
            "name": "Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C"
        }
    },
    "A5-02-1B": {
        "TMP": {
            "component": "sensor",
            "name": "Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C"
        }
    },
    "A5-02-20": {
        "TMP": {
            "component": "sensor",
            "name": "Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C"
        }
    },
    "A5-02-30": {
        "TMP": {
            "component": "sensor",
            "name": "Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C"
        }
    },
    # 4BS Temperature and Humidity (A5-04), from arno0392 fork
    "A5-04-02": {
        "TMP": {
            "component": "sensor",
            "name": "Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C"
        },
        "HUM": {
            "component": "sensor",
            "name": "Humidity",
            "device_class": "humidity",
            "unit_of_measurement": "%"
        }
    },
    "A5-04-03": {
        "TMP": {
            "component": "sensor",
            "name": "Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C"
        },
        "HUM": {
            "component": "sensor",
            "name": "Humidity",
            "device_class": "humidity",
            "unit_of_measurement": "%"
        }
    },
    # 4BS Light Sensors (A5-06), from arno0392 fork
    "A5-06-01": {
        "ILL": {
            "component": "sensor",
            "name": "Illuminance",
            "device_class": "illuminance",
            "unit_of_measurement": "lx",
            "value_template": _ILL_A5_06_01
        },
        "SVC": {
            "component": "sensor",
            "name": "Supply Voltage",
            "device_class": "voltage",
            "unit_of_measurement": "V"
        }
    },
    # 4BS Occupancy Sensors (A5-07), from arno0392 fork
    "A5-07-02": {
        "PIR": {
            "component": "binary_sensor",
            "name": "Occupancy",
            "device_class": "occupancy",
            # PIRS 1 means motion
            "value_template": _PIRS_A5_07_0X
        },
        "SVC": {
            "component": "sensor",
            "name": "Supply Voltage",
            "device_class": "voltage",
            "unit_of_measurement": "V"
        }
    },
    "A5-07-03": {
        "PIR": {
            "component": "binary_sensor",
            "name": "Occupancy",
            "device_class": "occupancy",
            # PIRS 1 means motion
            "value_template": _PIRS_A5_07_0X
        },
        "ILL": {
            "component": "sensor",
            "name": "Illuminance",
            "device_class": "illuminance",
            "unit_of_measurement": "lx"
        },
        "SVC": {
            "component": "sensor",
            "name": "Supply Voltage",
            "device_class": "voltage",
            "unit_of_measurement": "V"
        }
    },
    # 4BS Light/Temp/Occupancy combos (A5-08), from arno0392 fork
    "A5-08-01": {
        "ILL": {
            "component": "sensor",
            "name": "Illuminance",
            "device_class": "illuminance",
            "unit_of_measurement": "lx"
        },
        "TMP": {
            "component": "sensor",
            "name": "Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C"
        },
        "PIR": {
            "component": "binary_sensor",
            "name": "Occupancy",
            "device_class": "occupancy",
            # PIRS 0 means PIR on
            "value_template": _PIRS_A5_08
        },
        "SVC": {
            "component": "sensor",
            "name": "Supply Voltage",
            "device_class": "voltage",
            "unit_of_measurement": "V"
        }
    },
    "A5-08-02": {
        "ILL": {
            "component": "sensor",
            "name": "Illuminance",
            "device_class": "illuminance",
            "unit_of_measurement": "lx"
        },
        "TMP": {
            "component": "sensor",
            "name": "Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C"
        },
        "PIR": {
            "component": "binary_sensor",
            "name": "Occupancy",
            "device_class": "occupancy",
            # PIRS 0 means PIR on
            "value_template": _PIRS_A5_08
        },
        "SVC": {
            "component": "sensor",
            "name": "Supply Voltage",
            "device_class": "voltage",
            "unit_of_measurement": "V"
        }
    },
    "A5-08-03": {
        "ILL": {
            "component": "sensor",
            "name": "Illuminance",
            "device_class": "illuminance",
            "unit_of_measurement": "lx"
        },
        "TMP": {
            "component": "sensor",
            "name": "Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C"
        },
        "PIR": {
            "component": "binary_sensor",
            "name": "Occupancy",
            "device_class": "occupancy",
            # PIRS 0 means PIR on
            "value_template": _PIRS_A5_08
        },
        "SVC": {
            "component": "sensor",
            "name": "Supply Voltage",
            "device_class": "voltage",
            "unit_of_measurement": "V"
        }
    },
    # 4BS Air Quality: CO2 / VOC (A5-09), from arno0392 fork
    "A5-09-02": {
        "CO2": {
            "component": "sensor",
            "name": "CO2",
            "device_class": "carbon_dioxide",
            "unit_of_measurement": "ppm"
        },
        "TMP": {
            "component": "sensor",
            "name": "Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C"
        }
    },
    "A5-09-04": {
        "CO2": {
            "component": "sensor",
            "name": "CO2",
            "device_class": "carbon_dioxide",
            "unit_of_measurement": "ppm",
            "value_template": "{{ value_json.Conc }}"
        },
        "TMP": {
            "component": "sensor",
            "name": "Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C",
            "value_template": _TMP_A5_09_04
        },
        "HUM": {
            "component": "sensor",
            "name": "Humidity",
            "device_class": "humidity",
            "unit_of_measurement": "%",
            "value_template": _HUM_A5_09_04
        }
    },
    "A5-09-05": {
        # ppb is the "_parts" class; the plain one is µg/m³ only.
        "VOC": {
            "component": "sensor",
            "name": "VOC",
            "device_class": "volatile_organic_compounds_parts",
            "unit_of_measurement": "ppb",
            "value_template": "{{ value_json.Conc }}"
        },
        "VOC_ID": {
            "component": "sensor",
            "name": "VOC Type",
            "icon": "mdi:molecule",
            "value_template": "{{ value_json.VOC_ID_text }}"
        }
    },
    # 4BS HVAC / Room Panels (A5-10), from arno0392 fork
    "A5-10-01": {
        "TMP": {
            "component": "sensor",
            "name": "Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C"
        },
        "SP": {
            "component": "sensor",
            "name": "Set Point",
            "icon": "mdi:thermometer-auto",
            "unit_of_measurement": "°C"
        },
        "FAN": {
            "component": "sensor",
            "name": "Fan Speed",
            "icon": "mdi:fan"
        }
    },
    "A5-10-06": {
        "TMP": {
            "component": "sensor",
            "name": "Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C"
        },
        "SP": {
            "component": "sensor",
            "name": "Set Point",
            "icon": "mdi:thermometer-auto",
            "unit_of_measurement": "°C"
        }
    },
    # 4BS Meters: electricity/gas/water (A5-12), from arno0392 fork
    "A5-12-01": {
        "MR": {
            "component": "sensor",
            "name": "Energy",
            "device_class": "energy",
            "unit_of_measurement": "kWh",
            "state_class": "total_increasing",
            "value_template": _ENERGY_A5_12_01
        },
        "TMP": {
            "component": "sensor",
            "name": "Current Power",
            "device_class": "power",
            "unit_of_measurement": "W",
            "state_class": "measurement",
            "value_template": _POWER_A5_12_01
        }
    },
    "A5-12-02": {
        "MR": {
            "component": "sensor",
            "name": "Gas Volume",
            "unit_of_measurement": "m³",
            "icon": "mdi:meter-gas",
            "state_class": "total_increasing"
        }
    },
    "A5-12-03": {
        "MR": {
            "component": "sensor",
            "name": "Water Volume",
            "unit_of_measurement": "L",
            "icon": "mdi:water",
            "state_class": "total_increasing"
        }
    },
    # 4BS Multi-sensors: vibration/window/lux (A5-14), from arno0392 fork
    "A5-14-01": {
        # EEP.xml: CT 1 open, 0 closed; there is no VIB.
        "CT": {
            "component": "binary_sensor",
            "name": "Contact",
            "device_class": "window"
        },
        "SVC": {
            "component": "sensor",
            "name": "Supply Voltage",
            "device_class": "voltage",
            "unit_of_measurement": "V"
        }
    },
    "A5-14-05": {
        "OC": {
            "component": "binary_sensor",
            "name": "Contact",
            "device_class": "door"
        },
        "VIB": {
            "component": "binary_sensor",
            "name": "Vibration",
            "device_class": "vibration"
        },
        "SVC": {
            "component": "sensor",
            "name": "Supply Voltage",
            "device_class": "voltage",
            "unit_of_measurement": "V"
        }
    },
    "A5-14-09": {
        # Window handle: EEP.xml has CT (0 closed, 1 tilt, 3 open) and SVC,
        # no OC and no ILL. OC stays the key of the window entity so it keeps
        # its unique_id; ILL is gone; its old entity is cleared at startup (ADR-0026).
        "OC": {
            "component": "binary_sensor",
            "name": "Contact",
            "device_class": "window",
            "value_template": _CT_OPEN
        },
        "CT": {
            "component": "sensor",
            "name": "Handle",
            "icon": "mdi:window-open-variant",
            "value_template": _CT_STATE
        },
        "SVC": {
            "component": "sensor",
            "name": "Supply Voltage",
            "device_class": "voltage",
            "unit_of_measurement": "V"
        }
    },
    "A5-14-0A": {
        "OC": {
            "component": "binary_sensor",
            "name": "Contact",
            "device_class": "window",
            "value_template": _CT_OPEN
        },
        "CT": {
            "component": "sensor",
            "name": "Handle",
            "icon": "mdi:window-open-variant",
            "value_template": _CT_STATE
        },
        "VIB": {
            "component": "binary_sensor",
            "name": "Vibration",
            "device_class": "vibration"
        },
        "SVC": {
            "component": "sensor",
            "name": "Supply Voltage",
            "device_class": "voltage",
            "unit_of_measurement": "V"
        }
    },
    # HVAC radiator valve (A5-20-01, e.g. Micropelt MVA004), what it reports
    # (EEP.xml direction 1). Status bits as EEP.xml names them; BCAP's meaning
    # differs between the EEP text and device datasheets, so it gets no
    # battery class. Forum post 71.
    "A5-20-01": {
        "CV": {
            "component": "sensor",
            "name": "Valve Position",
            "unit_of_measurement": "%",
            "state_class": "measurement",
            "icon": "mdi:valve"
        },
        "TMP": {
            "component": "sensor",
            "name": "Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C",
            "state_class": "measurement"
        },
        "DWO": {
            "component": "binary_sensor",
            "name": "Window Open",
            "device_class": "window"
        },
        "ACO": {
            "component": "binary_sensor",
            "name": "Actuator Obstructed",
            "device_class": "problem"
        },
        "FTS": {
            "component": "binary_sensor",
            "name": "Temperature Sensor Failure",
            "device_class": "problem",
            "entity_category": "diagnostic"
        },
        "CCO": {
            "component": "binary_sensor",
            "name": "Cover Open",
            "device_class": "opening",
            "entity_category": "diagnostic"
        },
        "ES": {
            "component": "binary_sensor",
            "name": "Energy Storage Charged",
            "entity_category": "diagnostic"
        },
        "ENIE": {
            "component": "binary_sensor",
            "name": "Energy Input",
            "entity_category": "diagnostic"
        },
        "BCAP": {
            "component": "binary_sensor",
            "name": "Battery Capacity",
            "entity_category": "diagnostic"
        },
        "SO": {
            "component": "binary_sensor",
            "name": "Service On",
            "entity_category": "diagnostic"
        }
    },
    # Radiator valves A5-20-04 and A5-20-06 (issue #60, ADR-0046). EEP.xml
    # gives these fields raw (0..255), so the scaling is done here, as in
    # FHEM and openHAB. A shortcut that is not an EEP field (LSP, FAIL, BAT,
    # FEED) is a second view of a field whose meaning a status bit selects.
    "A5-20-04": {
        "CP": {
            "component": "sensor",
            "name": "Valve Position",
            "unit_of_measurement": "%",
            "state_class": "measurement",
            "icon": "mdi:valve"
        },
        "TMPFC": {
            "component": "sensor",
            "name": "Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C",
            "state_class": "measurement",
            "value_template": "{{ (value_json.TMPFC * 20 / 255 + 10) | round(1) if value_json.FL == 0 and value_json.MST == 0 else None }}"
        },
        "FTS": {
            "component": "sensor",
            "name": "Feed Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C",
            "state_class": "measurement",
            "value_template": "{{ (value_json.FTS * 60 / 255 + 20) | round(1) if value_json.TS == 0 and value_json.MST == 0 else None }}"
        },
        "LSP": {
            "component": "sensor",
            "name": "Local Set Point",
            "device_class": "temperature",
            "unit_of_measurement": "°C",
            "value_template": "{{ ((value_json.FTS * 20 / 255 + 10) * 2) | round / 2 if value_json.TS == 1 else None }}"
        },
        "FL": {
            "component": "binary_sensor",
            "name": "Failure",
            "device_class": "problem"
        },
        "FAIL": {
            "component": "sensor",
            "name": "Failure Code",
            "entity_category": "diagnostic",
            "icon": "mdi:alert-circle-outline",
            "value_template": "{% set c = {17: 'measurement error', 18: 'battery empty', 20: 'frost protection', 33: 'blocked valve', 36: 'end point detection error', 40: 'no valve', 49: 'not taught in', 53: 'no response from controller', 54: 'teach-in error'} %}{{ (c.get(value_json.TMPFC | int, 'code ' ~ (value_json.TMPFC | int))) if value_json.FL == 1 else 'none' }}"
        },
        "BAT": {
            "component": "binary_sensor",
            "name": "Battery Low",
            "device_class": "battery",
            "entity_category": "diagnostic",
            "value_template": "{{ '1' if value_json.FL == 1 and (value_json.TMPFC | int) == 18 else '0' }}"
        },
        "BLS": {
            "component": "binary_sensor",
            "name": "Button Lock",
            "device_class": "lock",
            "entity_category": "diagnostic",
            "value_template": "{{ '0' if value_json.BLS == 1 else '1' }}"
        }
    },
    "A5-20-06": {
        "CV": {
            "component": "sensor",
            "name": "Valve Position",
            "unit_of_measurement": "%",
            "state_class": "measurement",
            "icon": "mdi:valve"
        },
        "TMP": {
            "component": "sensor",
            "name": "Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C",
            "state_class": "measurement",
            "value_template": "{{ (value_json.TMP / 2) | round(1) if value_json.TSL == 0 else None }}"
        },
        "FEED": {
            "component": "sensor",
            "name": "Feed Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C",
            "state_class": "measurement",
            "value_template": "{{ (value_json.TMP / 2) | round(1) if value_json.TSL == 1 else None }}"
        },
        "LO": {
            "component": "sensor",
            "name": "Local Offset",
            "unit_of_measurement": "K",
            "icon": "mdi:thermometer-plus",
            "value_template": "{% set v = value_json.LO | int %}{{ (v - 128 if v > 63 else v) if value_json.LOM == 0 else None }}"
        },
        "LSP": {
            "component": "sensor",
            "name": "Local Set Point",
            "device_class": "temperature",
            "unit_of_measurement": "°C",
            "value_template": "{{ (value_json.LO / 2) | round(1) if value_json.LOM == 1 else None }}"
        },
        "DWO": {
            "component": "binary_sensor",
            "name": "Window Open",
            "device_class": "window"
        },
        "ACO": {
            "component": "binary_sensor",
            "name": "Actuator Obstructed",
            "device_class": "problem"
        },
        "ES": {
            "component": "binary_sensor",
            "name": "Battery Low",
            "device_class": "battery",
            "entity_category": "diagnostic",
            "value_template": "{{ '1' if value_json.ES == 0 else '0' }}"
        },
        "ENIE": {
            "component": "binary_sensor",
            "name": "Energy Input",
            "entity_category": "diagnostic"
        },
        "RCE": {
            "component": "binary_sensor",
            "name": "Radio Errors",
            "device_class": "problem",
            "entity_category": "diagnostic"
        },
        "RSS": {
            "component": "binary_sensor",
            "name": "Weak Radio Signal",
            "device_class": "problem",
            "entity_category": "diagnostic"
        }
    },
    # Multi-sensors D2-14-30 and D2-14-41 (issue #59, ADR-0046). EEP.xml
    # scales the measured values already; this gives them device classes and
    # turns status codes into readable or boolean entities.
    "D2-14-30": {
        "SMA0": {
            "component": "binary_sensor",
            "name": "Smoke",
            "device_class": "smoke"
        },
        "TMP8": {
            "component": "sensor",
            "name": "Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C",
            "state_class": "measurement"
        },
        "HUM": {
            "component": "sensor",
            "name": "Humidity",
            "device_class": "humidity",
            "unit_of_measurement": "%",
            "state_class": "measurement"
        },
        "HCI": {
            "component": "sensor",
            "name": "Comfort",
            "icon": "mdi:sofa-outline",
            "value_template": "{{ value_json.HCI_text if value_json.HCI is defined else None }}"
        },
        "IAQTH": {
            "component": "sensor",
            "name": "Air Analysis",
            "icon": "mdi:air-filter",
            "value_template": "{{ value_json.IAQTH_text if value_json.IAQTH is defined else None }}"
        },
        "ES": {
            "component": "binary_sensor",
            "name": "Battery Low",
            "device_class": "battery",
            "entity_category": "diagnostic",
            "value_template": "{{ '1' if (value_json.ES | int) >= 2 else '0' }}"
        },
        "SMA1": {
            "component": "binary_sensor",
            "name": "Sensor Fault",
            "device_class": "problem",
            "entity_category": "diagnostic"
        },
        "SMA2": {
            "component": "binary_sensor",
            "name": "Maintenance Due",
            "device_class": "problem",
            "entity_category": "diagnostic"
        },
        "SMA3": {
            "component": "binary_sensor",
            "name": "Humidity Out of Range",
            "device_class": "problem",
            "entity_category": "diagnostic"
        },
        "SMA4": {
            "component": "binary_sensor",
            "name": "Temperature Out of Range",
            "device_class": "problem",
            "entity_category": "diagnostic"
        },
        "SMA5": {
            "component": "sensor",
            "name": "Time Since Maintenance",
            "entity_category": "diagnostic",
            "icon": "mdi:wrench-clock",
            "value_template": "{{ value_json.SMA5 if value_json.SMA5 is defined and (value_json.SMA5 | int) != 255 else None }}"
        },
        "RPLT": {
            "component": "sensor",
            "name": "Remaining Lifetime",
            "entity_category": "diagnostic",
            "icon": "mdi:timer-sand",
            "value_template": "{{ value_json.RPLT if value_json.RPLT is defined and (value_json.RPLT | int) != 255 else None }}"
        }
    },
    "D2-14-41": {
        "TMP": {
            "component": "sensor",
            "name": "Temperature",
            "device_class": "temperature",
            "unit_of_measurement": "°C",
            "state_class": "measurement"
        },
        "HUM": {
            "component": "sensor",
            "name": "Humidity",
            "device_class": "humidity",
            "unit_of_measurement": "%",
            "state_class": "measurement"
        },
        "ILL": {
            "component": "sensor",
            "name": "Illuminance",
            "device_class": "illuminance",
            "unit_of_measurement": "lx",
            "state_class": "measurement"
        },
        "CO": {
            "component": "binary_sensor",
            "name": "Contact",
            "device_class": "opening",
            "value_template": "{{ '1' if value_json.CO == 0 else '0' }}"
        },
        "ACC": {
            "component": "sensor",
            "name": "Acceleration Status",
            "entity_category": "diagnostic",
            "icon": "mdi:axis-arrow",
            "value_template": "{{ value_json.ACC_text if value_json.ACC is defined else None }}"
        },
        "ACX": {
            "component": "sensor",
            "name": "Acceleration X",
            "unit_of_measurement": "g",
            "state_class": "measurement",
            "entity_category": "diagnostic"
        },
        "ACY": {
            "component": "sensor",
            "name": "Acceleration Y",
            "unit_of_measurement": "g",
            "state_class": "measurement",
            "entity_category": "diagnostic"
        },
        "ACZ": {
            "component": "sensor",
            "name": "Acceleration Z",
            "unit_of_measurement": "g",
            "state_class": "measurement",
            "entity_category": "diagnostic"
        }
    },
    # 4BS Digital Input (A5-30), from arno0392 fork
    "A5-30-01": {
        "DI0": {
            "component": "binary_sensor",
            "name": "Input 0",
            "device_class": "power"
        },
        "SVC": {
            "component": "sensor",
            "name": "Supply Voltage",
            "device_class": "voltage",
            "unit_of_measurement": "V"
        }
    },
    "A5-30-02": {
        # EEP.xml: a single IPS bit, 1 = contact open.
        "DI0": {
            "component": "binary_sensor",
            "name": "Input 0",
            "device_class": "power",
            "value_template": "{{ value_json.IPS }}"
        }
    },
    # VLD Electronic Switches and Dimmers (D2-01), from arno0392 fork
    "D2-01-01": {
        "OV": {
            "component": "binary_sensor",
            "name": "Output",
            "device_class": "power",
            "value_template": _OV_ON
        }
    },
    "D2-01-02": {
        "OV": {
            "component": "binary_sensor",
            "name": "Output",
            "device_class": "power",
            "value_template": _OV_ON
        }
    },
    "D2-01-06": {
        "OV": {
            "component": "binary_sensor",
            "name": "Output",
            "device_class": "power",
            "value_template": _OV_ON
        }
    },
    "D2-01-08": {
        "OV": {
            "component": "sensor",
            "name": "Brightness",
            "unit_of_measurement": "%",
            "icon": "mdi:brightness-6",
            "value_template": "{{ value_json.OV }}"
        }
    },
    "D2-01-09": {
        "OV": {
            "component": "sensor",
            "name": "Brightness",
            "unit_of_measurement": "%",
            "icon": "mdi:brightness-6",
            "value_template": "{{ value_json.OV }}"
        }
    },
    "D2-01-0A": {
        "OV": {
            "component": "sensor",
            "name": "Brightness",
            "unit_of_measurement": "%",
            "icon": "mdi:brightness-6",
            "value_template": "{{ value_json.OV }}"
        }
    },
    "D2-01-0B": {
        "OV": {
            "component": "sensor",
            "name": "Brightness",
            "unit_of_measurement": "%",
            "icon": "mdi:brightness-6",
            "value_template": "{{ value_json.OV }}"
        }
    },
    "D2-01-0C": {
        "OV": {
            "component": "sensor",
            "name": "Brightness",
            "unit_of_measurement": "%",
            "icon": "mdi:brightness-6",
            "value_template": "{{ value_json.OV }}"
        }
    },
    "D2-01-0D": {
        "OV": {
            "component": "binary_sensor",
            "name": "Output",
            "device_class": "power",
            "value_template": _OV_ON
        }
    },
    "D2-01-0E": {
        "OV": {
            "component": "binary_sensor",
            "name": "Output",
            "device_class": "power",
            "value_template": _OV_ON
        }
    },
    "D2-01-11": {
        "OV": {
            "component": "sensor",
            "name": "Channel 0 Brightness",
            "unit_of_measurement": "%",
            "icon": "mdi:brightness-6",
            "value_template": "{{ value_json.OV | string }}"
        },
        "OV_CH1": {
            "component": "sensor",
            "name": "Channel 1 Brightness",
            "unit_of_measurement": "%",
            "icon": "mdi:brightness-6",
            "value_template": "{{ value_json.OV_CH1 | string }}"
        }
    },
    "D2-01-12": {
        "OV": {
            "component": "binary_sensor",
            "name": "Channel 0",
            "device_class": "light",
            "value_template": _OV_ON
        },
        "OV_CH1": {
            "component": "binary_sensor",
            "name": "Channel 1",
            "device_class": "light",
            "value_template": _OV_CH1_ON
        }
    },
    # VLD Blinds Control variants (D2-05), from arno0392 fork
    "D2-05-01": {
        "POS": {
            "component": "cover",
            "name": "Position",
            "device_class": "blind"
        },
        "ANG": {
            "component": "sensor",
            "name": "Angle",
            "unit_of_measurement": "°"
        }
    },
    # RPS Rocker Switch, 4 Rockers (F6-03), from arno0392 fork
    "F6-03-01": {
        "R1": {
            "component": "sensor",
            "name": "Rocker A",
            "icon": "mdi:gesture-tap-button",
            "value_template": "{{ value_json.R1_text }}"
        },
        "R2": {
            "component": "sensor",
            "name": "Rocker B",
            "icon": "mdi:gesture-tap-button",
            "value_template": "{{ value_json.R2_text }}"
        },
        "EB": {
            "component": "binary_sensor",
            "name": "Energy Bow",
            "device_class": "power"
        }
    },
    "F6-03-02": {
        "R1": {
            "component": "sensor",
            "name": "Rocker A",
            "icon": "mdi:gesture-tap-button",
            "value_template": "{{ value_json.R1_text }}"
        },
        "R2": {
            "component": "sensor",
            "name": "Rocker B",
            "icon": "mdi:gesture-tap-button",
            "value_template": "{{ value_json.R2_text }}"
        },
        "EB": {
            "component": "binary_sensor",
            "name": "Energy Bow",
            "device_class": "power"
        }
    },
    # RPS Window Handle (F6-10), from arno0392 fork
    "F6-10-00": {
        "WIN": {
            "component": "sensor",
            "name": "Window Handle",
            "icon": "mdi:window-open",
            "value_template": "{{ value_json.WIN_text }}"
        }
    },
}

def _set_default_entity_id(item: Dict[str, Any]):
    """Newer Home Assistant ignores object_id and only reads default_entity_id
    for the entity ID of a new entity. object_id stays for older versions. An
    existing entity keeps its ID whatever is sent here (#64, ADR-0044)."""
    object_id = item["config"].get("object_id")
    if object_id:
        item["config"]["default_entity_id"] = f"{item['component']}.{object_id}"


def _normalize_address(address: str) -> str:
    """Normalize address to 8-char lowercase hex without 0x prefix.
    e.g., '0x05834FA4' -> '05834fa4'
    Lowercase to match ChristopheHD/Slim addon identifier format.
    """
    addr = address.strip().lower()
    if addr.startswith("0x"):
        addr = addr[2:]
    return addr.zfill(8)


def _normalize_eep(eep_id: str) -> str:
    """Normalize EEP to 6-char lowercase format without dashes.
    e.g., 'A5-30-03' -> 'a53003'
    """
    return eep_id.lower().replace("-", "")



# Ventilation units D2-50 (issue #61, ADR-0046). The four types share most
# fields; each gets only the ones its EEP.xml layout has. Guarded templates:
# a basic and an extended status carry different fields (MT 2 / MT 3).
def _guard(field, expr=None):
    expr = expr or f"value_json.{field}"
    return f"{{{{ {expr} if value_json.{field} is defined else None }}}}"


def _vent_temp(field, name):
    # -64 °C is raw 0: the unit has no such sensor, shown as unknown
    return {"component": "sensor", "name": name, "device_class": "temperature",
            "unit_of_measurement": "°C", "state_class": "measurement",
            "value_template": _guard(field, f"(value_json.{field} if value_json.{field} > -64 else None)")}


def _vent_flag(name, device_class=None, diagnostic=True):
    d = {"component": "binary_sensor", "name": name}
    if device_class:
        d["device_class"] = device_class
    if diagnostic:
        d["entity_category"] = "diagnostic"
    return d


_VENT_FIELDS = {
    "OMS": {"component": "sensor", "name": "Operation Mode", "icon": "mdi:fan",
            "value_template": _guard("OMS", "value_json.OMS_text")},
    "OUTT": _vent_temp("OUTT", "Outdoor Air Temperature"),
    "SPLYT": _vent_temp("SPLYT", "Supply Air Temperature"),
    "INT": _vent_temp("INT", "Indoor Air Temperature"),
    "EXHT": _vent_temp("EXHT", "Exhaust Air Temperature"),
    "SPLYFF": {"component": "sensor", "name": "Supply Air Flow", "unit_of_measurement": "m³/h",
               "device_class": "volume_flow_rate", "state_class": "measurement"},
    "EXHFF": {"component": "sensor", "name": "Exhaust Air Flow", "unit_of_measurement": "m³/h",
              "device_class": "volume_flow_rate", "state_class": "measurement"},
    "SPLYFS": {"component": "sensor", "name": "Supply Fan Speed", "unit_of_measurement": "rpm",
               "state_class": "measurement", "icon": "mdi:fan"},
    "EXHFS": {"component": "sensor", "name": "Exhaust Fan Speed", "unit_of_measurement": "rpm",
              "state_class": "measurement", "icon": "mdi:fan"},
    "AQS1": {"component": "sensor", "name": "Air Quality 1", "unit_of_measurement": "%",
             "state_class": "measurement", "icon": "mdi:air-filter",
             "value_template": "{{ value_json.AQS1 if value_json.AQS1 is defined and (value_json.AQS1 | int) != 127 else None }}"},
    "AQS2": {"component": "sensor", "name": "Air Quality 2", "unit_of_measurement": "%",
             "state_class": "measurement", "icon": "mdi:air-filter",
             "value_template": "{{ value_json.AQS2 if value_json.AQS2 is defined and (value_json.AQS2 | int) != 127 else None }}"},
    "FMS": _vent_flag("Filter Maintenance", "problem", diagnostic=False),
    "DMS": _vent_flag("Defrost"),
    "CPS": _vent_flag("Cooling Protection"),
    "OHS": _vent_flag("Outdoor Air Heater"),
    "SHS": _vent_flag("Supply Air Heater"),
    "DHS": _vent_flag("Drain Heater"),
    "TOMS": _vent_flag("Timer Mode"),
    "WTPS": _vent_flag("Weekly Timer"),
    "RTCS": _vent_flag("Room Temperature Control"),
    "SFP": _vent_flag("Supply Air Flap", "opening"),
    "EFP": _vent_flag("Exhaust Air Flap", "opening"),
    "HBS": _vent_flag("Heat Exchanger Bypass", "opening", diagnostic=False),
    "SMS": _vent_flag("Summer Bypass"),
    "MSS": {"component": "sensor", "name": "Master/Slave", "entity_category": "diagnostic",
            "value_template": _guard("MSS", "value_json.MSS_text")},
    "SVI": {"component": "sensor", "name": "Software Version", "entity_category": "diagnostic",
            "value_template": _guard("SVI", "value_json.SVI | int")},
    "OHC": {"component": "sensor", "name": "Operating Hours", "unit_of_measurement": "h",
            "device_class": "duration", "state_class": "total_increasing",
            "entity_category": "diagnostic", "value_template": _guard("OHC", "value_json.OHC | int")},
    "FS": {"component": "sensor", "name": "Fault Bits", "entity_category": "diagnostic",
           "icon": "mdi:alert-circle-outline", "value_template": _guard("FS", "value_json.FS | int")},
    "IMS": {"component": "sensor", "name": "Info Bits", "entity_category": "diagnostic",
            "value_template": _guard("IMS", "value_json.IMS | int")},
}
_VENT_TYPES = {
    "D2-50-00": ["OMS", "HBS", "SFP", "EFP", "DMS", "CPS", "DHS", "TOMS", "FMS", "AQS1", "MSS",
                 "OUTT", "SPLYT", "INT", "EXHT", "SPLYFF", "EXHFF", "SPLYFS", "EXHFS", "SVI", "OHC", "IMS", "FS"],
    "D2-50-01": ["OMS", "SFP", "EFP", "DMS", "CPS", "OHS", "DHS", "TOMS", "FMS", "AQS1", "MSS",
                 "OUTT", "SPLYT", "SPLYFF", "EXHFF", "SPLYFS", "EXHFS", "SVI", "OHC", "IMS", "FS"],
    "D2-50-10": ["OMS", "DMS", "CPS", "OHS", "SHS", "TOMS", "FMS", "WTPS", "RTCS", "AQS1", "AQS2",
                 "OUTT", "SPLYT", "INT", "EXHT", "SPLYFF", "EXHFF", "SPLYFS", "EXHFS",
                 "SVI", "OHC", "IMS", "FS"],
    "D2-50-11": ["OMS", "SMS", "HBS", "DMS", "CPS", "OHS", "SHS", "TOMS", "FMS", "WTPS", "RTCS",
                 "AQS1", "AQS2", "OUTT", "SPLYT", "INT", "EXHT", "SPLYFF", "EXHFF", "SPLYFS",
                 "EXHFS", "SVI", "OHC", "IMS", "FS"],
}
for _eep, _fields in _VENT_TYPES.items():
    _m = {}
    for _f in _fields:
        _d = dict(_VENT_FIELDS[_f])
        _d.setdefault("value_template", _guard(_f))
        _m[_f] = _d
    DEFAULT_MAPPINGS[_eep] = _m

# Profiles without entities before 1.8.7-beta13 (ADR-0055)
from core.profile_mappings import MAPPINGS as _PROFILE_MAPPINGS
DEFAULT_MAPPINGS.update(_PROFILE_MAPPINGS)

class MappingManager:
    """Manages EEP to MQTT/HA entity mappings"""

    def __init__(self, config_path: str, eep_manager=None):
        self.config_path = config_path
        self.eep_manager = eep_manager
        self.mappings_file = os.path.join(config_path, "mapping.yaml")
        self.custom_mappings: Dict[str, Dict[str, Any]] = {}

    async def initialize(self):
        """Initialize mapping manager - load custom mappings"""
        await self._load_custom_mappings()
        logger.info(f"Mapping Manager initialized with {len(self.custom_mappings)} custom mappings")

    async def _load_custom_mappings(self):
        """Load custom mappings from file"""
        if not os.path.exists(self.mappings_file):
            return

        try:
            async with aiofiles.open(self.mappings_file, 'r') as f:
                content = await f.read()
                data = yaml.safe_load(content)
                if data and isinstance(data, dict):
                    self.custom_mappings = data
                    logger.info(f"Loaded {len(self.custom_mappings)} custom mappings")
        except Exception as e:
            logger.error(f"Failed to load custom mappings: {e}")

    async def save_mappings(self):
        """Save custom mappings to file"""
        try:
            os.makedirs(self.config_path, exist_ok=True)
            async with aiofiles.open(self.mappings_file, 'w') as f:
                await f.write(yaml.dump(
                    self.custom_mappings,
                    default_flow_style=False,
                    allow_unicode=True
                ))
            logger.info("Saved custom mappings")
        except Exception as e:
            logger.error(f"Failed to save mappings: {e}")

    def get_mapping(self, eep_id: str) -> Dict[str, Any]:
        """Get mapping for a device

        Priority:
        1. Custom EEP profile ha_mapping (from custom_eep YAML)
        2. Mapping overrides (from inline mapping editor)
        3. Custom EEP mapping (from mapping.yaml)
        4. Default EEP mapping
        5. Empty dict
        """
        eep_id = eep_id.upper()

        # 1. Check custom EEP profile ha_mapping
        if self.eep_manager:
            profile = self.eep_manager.get_profile(eep_id)
            if profile and profile.ha_mapping:
                logger.debug(f"Using ha_mapping from custom EEP profile {eep_id}")
                return profile.ha_mapping

        # 2. Check mapping overrides (from inline editor, cached in memory)
        if self.eep_manager:
            override = self.eep_manager.get_mapping_override_sync(eep_id)
            if override:
                logger.debug(f"Using mapping override for {eep_id}")
                return override

        # 3. Custom mappings from mapping.yaml
        if eep_id in self.custom_mappings:
            return self.custom_mappings[eep_id]

        # 4. Default mappings
        if eep_id in DEFAULT_MAPPINGS:
            return DEFAULT_MAPPINGS[eep_id]

        return {}

    async def set_mapping(self, eep_id: str, mapping: Dict[str, Any]):
        """Set custom mapping for an EEP profile"""
        eep_id = eep_id.upper()
        self.custom_mappings[eep_id] = mapping
        await self.save_mappings()
        logger.info(f"Set mapping for {eep_id}")

    async def delete_mapping(self, eep_id: str) -> bool:
        """Delete custom mapping for an EEP profile"""
        eep_id = eep_id.upper()
        if eep_id in self.custom_mappings:
            del self.custom_mappings[eep_id]
            await self.save_mappings()
            logger.info(f"Deleted mapping for {eep_id}")
            return True
        return False

    def get_all_mappings(self) -> Dict[str, Dict[str, Any]]:
        """Get all mappings (merged default + custom)"""
        result = dict(DEFAULT_MAPPINGS)
        result.update(self.custom_mappings)
        return result

    def build_unique_id(self, eep_id: str, address: str, sender: str, shortcut: str) -> str:
        """Build ChristopheHD-compatible unique ID for HA discovery.

        Format: enocean_{EEP6}_{ADDR8}_{SHORTCUT}
        With sender: enocean_{EEP6}_{ADDR8}_{SENDER8}_{SHORTCUT}
        """
        eep = _normalize_eep(eep_id)
        addr = _normalize_address(address)

        if sender:
            sndr = _normalize_address(sender)
            return f"enocean_{eep}_{addr}_{sndr}_{shortcut}"
        else:
            return f"enocean_{eep}_{addr}_{shortcut}"

    def get_ha_discovery_configs(
        self,
        device_name: str,
        eep_id: str,
        device_address: str,
        device_sender: str,
        mqtt_prefix: str,
        device_info: Dict[str, Any],
        actuator_type: str = "",
        invert: bool = False,
        channel: int = 0,
        entity_name: str = None,
        travel_time: int = 0,
        position_control: bool = False
    ) -> List[Dict[str, Any]]:
        """Generate Home Assistant MQTT discovery configurations.

        Returns a list of discovery configs for all entities defined in the mapping.
        Uses ChristopheHD-compatible UID format and per-device availability.

        If actuator_type is set (light/switch/cover), generates a controllable entity
        instead of sensor entities from the EEP profile.
        """
        # A valve (A5-20-01) gets its sender ID only at teach-in, and that ID
        # is the gateway's, not the valve's. Keeping it out of the unique_id
        # keeps the entities when it is assigned (ADR-0029).
        # A valve has no light/switch/cover role: its entities come from the
        # profile. A role left over from the form hid them all (#60).
        if is_valve_eep(eep_id):
            actuator_type = ""
        is_valve = is_valve_eep(eep_id)
        valve_controllable = is_valve and bool(device_sender)
        if is_valve:
            device_sender = ""

        configs = []

        avail_config = {
            "topic": f"{mqtt_prefix}/{device_name}/availability",
            "payload_available": "online",
            "payload_not_available": "offline"
        }

        # Actuator mode: create a controllable entity (light/switch/cover)
        if actuator_type in ("light", "switch", "cover"):
            # Two channels of one module share address+sender, so the channel
            # has to be part of the UID or HA would merge them into one entity.
            uid_suffix = f"{actuator_type}_ch{channel}" if channel else actuator_type
            unique_id = self.build_unique_id(eep_id, device_address, device_sender, uid_suffix)

            if actuator_type == "light":
                config = {
                    "name": entity_name,  # None = use device name; set when devices share an address (#24)
                    "unique_id": unique_id,
                    "object_id": f"{device_name}".lower().replace(" ", "_"),
                    "command_topic": f"{mqtt_prefix}/{device_name}/set",
                    "state_topic": f"{mqtt_prefix}/{device_name}/state",
                    "state_value_template": "{{ value_json.state }}",
                    "payload_on": "ON",
                    "payload_off": "OFF",
                    # Brightness support for dimmers (A5-38-08)
                    "brightness_command_topic": f"{mqtt_prefix}/{device_name}/set",
                    "brightness_state_topic": f"{mqtt_prefix}/{device_name}/state",
                    "brightness_value_template": "{{ value_json.brightness }}",
                    "brightness_scale": 100,
                    "on_command_type": "brightness",
                    "optimistic": False,
                    "icon": "mdi:lightbulb",
                    "device": device_info,
                    "availability": avail_config
                }
                eep_upper = eep_id.upper()
                if eep_upper.startswith("F6") or (
                        eep_upper.startswith("D2-01-") and eep_upper not in DIMMABLE_D2_01):
                    # A light actuator taught in as a rocker switches, it
                    # cannot dim, and neither can a D2-01 type without the
                    # dimming function (#73). Advertising brightness gives
                    # Home Assistant a slider that does nothing, and
                    # on_command_type "brightness" makes it send numbers
                    # instead of ON/OFF.
                    for key in ("brightness_command_topic", "brightness_state_topic",
                                "brightness_value_template", "brightness_scale",
                                "on_command_type"):
                        config.pop(key, None)

            elif actuator_type == "switch":
                config = {
                    "name": entity_name,
                    "unique_id": unique_id,
                    "object_id": f"{device_name}".lower().replace(" ", "_"),
                    "command_topic": f"{mqtt_prefix}/{device_name}/set",
                    "state_topic": f"{mqtt_prefix}/{device_name}/state",
                    "value_template": "{{ value_json.state }}",
                    "payload_on": "ON",
                    "payload_off": "OFF",
                    # Not optimistic: optimistic makes HA mark the entity
                    # assumed_state, which renders two buttons instead of a
                    # real toggle (community forum report). The command handler
                    # echoes the commanded state to the state topic, so the
                    # toggle still reacts immediately even for actuators
                    # without status reporting.
                    "optimistic": False,
                    "icon": "mdi:power",
                    "device": device_info,
                    "availability": avail_config
                }
            elif actuator_type == "cover":
                config = {
                    "name": entity_name,
                    "unique_id": unique_id,
                    "object_id": f"{device_name}".lower().replace(" ", "_"),
                    "command_topic": f"{mqtt_prefix}/{device_name}/set",
                    "state_topic": f"{mqtt_prefix}/{device_name}/state",
                    "value_template": "{{ value_json.state }}",
                    "device_class": "blind",
                    "optimistic": True,
                    "icon": "mdi:blinds",
                    "device": device_info,
                    "availability": avail_config
                }

                # D2-05-xx blind actuators (e.g. NodOn) support a real position
                # command. Add a position slider driven via {device}/set/position
                # (fits the existing {prefix}/+/set/# subscription). Position is
                # reported back as POS if the actuator replies. Normally EnOcean
                # 0 % = open, HA 100 = open, so POS is inverted here; `invert`
                # (reverse-wired shutter) keeps POS as-is. This must match the
                # command-side inversion in send_d2_05_command.
                if eep_id.upper().startswith("D2-05"):
                    config["set_position_topic"] = f"{mqtt_prefix}/{device_name}/set/position"
                    config["position_topic"] = f"{mqtt_prefix}/{device_name}/state"
                    pos_expr = "value_json.POS" if invert else "(100 - value_json.POS)"
                    # Empty, not none: Jinja renders none as the string "None",
                    # which Home Assistant answers with "Payload 'None' is not
                    # numeric" on every state that carries no position. An
                    # empty render is the documented way to say "no update".
                    config["position_template"] = (
                        f"{{{{ {pos_expr} if value_json.POS is defined else '' }}}}"
                    )
                    config["position_open"] = 100
                    config["position_closed"] = 0
                elif int(travel_time or 0) > 0:
                    # Eltako shutter actuators report how long they actually
                    # ran, which becomes a position once the full travel time
                    # is known (ADR-0014). POS is published in HA terms
                    # already, so unlike D2-05 it needs no inversion here.
                    # Read-only unless the actuator was also taught in as
                    # GFVS: driving it to a position is an A5-3F-7F travel
                    # command, which an actuator that only knows this gateway
                    # as a pushbutton ignores (#40, ADR-0015).
                    config["position_topic"] = f"{mqtt_prefix}/{device_name}/state"
                    config["position_template"] = (
                        "{{ value_json.POS if value_json.POS is defined else '' }}"
                    )
                    config["position_open"] = 100
                    config["position_closed"] = 0
                    if position_control:
                        config["set_position_topic"] = (
                            f"{mqtt_prefix}/{device_name}/set/position"
                        )
                        # This cover has real feedback and a real target, so
                        # it stops assuming. Left optimistic, Home Assistant
                        # keeps its own idea of the position while the add-on
                        # measures the next move against the reported one, and
                        # the two drift apart silently. It also renders the
                        # entity as assumed_state, which hides whether the
                        # actuator reports at all (ADR-0015).
                        config["optimistic"] = False

            # A pilot wire module (D2-01-0C) is driven by its Pilot Wire Mode
            # select. The generic D2-01 output switch teach-in gives it only
            # meant Off / Comfort next to it, and read as a leftover (forum
            # post 80). ADR-0032.
            if str(eep_id).upper() != "D2-01-0C":
                configs.append({
                    "component": actuator_type,
                    "unique_id": unique_id,
                    "config": config
                })

            # Return early, actuators don't need sensor entities from EEP profile
            # Still add diagnostic entities below
        elif actuator_type == ROOM_ROLE:
            configs.extend(self._room_control_configs(
                eep_id, device_address, device_sender, device_name, mqtt_prefix,
                device_info, avail_config, entity_name))
        else:
            # Sensor mode: create entities from EEP mapping
            mapping = self.get_mapping(eep_id)

            for field_name, field_config in mapping.items():
                component = field_config.get("component", "sensor")

                # Build unique ID (ChristopheHD compatible)
                unique_id = self.build_unique_id(eep_id, device_address, device_sender, field_name)

                # Build discovery config
                config = {
                    "name": field_config.get("name", field_name),
                    "unique_id": unique_id,
                    "object_id": f"{device_name}_{field_name}".lower().replace(" ", "_"),
                    "state_topic": f"{mqtt_prefix}/{device_name}/state",
                    "value_template": field_config.get(
                        "value_template",
                        f"{{{{ value_json.{field_name} }}}}"
                    )
                }

                # Pass through all mapping fields to discovery config
                # Internal keys are already handled above or are not HA discovery fields
                _INTERNAL_KEYS = {"component", "name", "value_template"}
                for key, value in field_config.items():
                    if key not in _INTERNAL_KEYS and key not in config:
                        config[key] = value

                # Binary sensor: HA expects "ON"/"OFF" by default, but EEP values are 0/1.
                # `invert` swaps them for one device, for a contact mounted the
                # other way or a profile whose meaning we got wrong (ADR-0023).
                if component == "binary_sensor":
                    config["payload_on"] = "0" if invert else "1"
                    config["payload_off"] = "1" if invert else "0"

                # Add device info
                config["device"] = device_info

                # Add command topic for controllable entities
                if component in ["switch", "light", "cover", "climate", "fan"]:
                    config["command_topic"] = f"{mqtt_prefix}/{device_name}/set"

                    if component == "cover":
                        config["position_topic"] = f"{mqtt_prefix}/{device_name}/state"
                        config["position_template"] = f"{{{{ value_json.{field_name} }}}}"
                        config["set_position_topic"] = f"{mqtt_prefix}/{device_name}/position/set"

                # Per-device availability (not global gateway status)
                config["availability"] = avail_config

                configs.append({
                    "component": component,
                    "unique_id": unique_id,
                    "config": config
                })

        # A rocker's presses as events and device triggers (#56, ADR-0042).
        from core.rocker_events import is_rocker_eep, discovery_configs as rocker_configs
        if not actuator_type and is_rocker_eep(eep_id):
            configs.extend(rocker_configs(self.build_unique_id, eep_id, device_address,
                                          device_sender, device_name, mqtt_prefix, device_info))

        from core.button_events import has_button_events, discovery_configs as button_configs
        if not actuator_type and has_button_events(eep_id):
            configs.extend(button_configs(self.build_unique_id, eep_id, device_address,
                                          device_sender, device_name, mqtt_prefix, device_info))

        if valve_controllable:
            configs.extend(self._valve_control_configs(
                eep_id, device_address, device_name, mqtt_prefix, device_info, avail_config))

        # A pilot wire module (D2-01-0C) takes a mode (needs a sender ID to
        # be addressed, ADR-0032). Every metering D2-01 module reports power
        # and energy, by itself or when asked (ADR-0035).
        from core.pilot_wire import profile_meters
        meters = bool(self.eep_manager) and profile_meters(self.eep_manager.get_profile(str(eep_id).upper()))
        pilot_mode = str(eep_id).upper() == "D2-01-0C" and bool(device_sender)
        if meters or pilot_mode:
            configs.extend(self._pilot_wire_configs(
                eep_id, device_address, device_sender, device_name, mqtt_prefix,
                device_info, avail_config, pilot_mode=pilot_mode, meters=meters))

        # A ventilation unit takes a mode and a status request once paired
        # (needs its sender ID, ADR-0046).
        from core.ventilation import is_ventilation_eep, discovery_configs as vent_configs
        if not actuator_type and is_ventilation_eep(eep_id) and device_sender:
            configs.extend(vent_configs(self.build_unique_id, eep_id, device_address, device_sender,
                                        device_name, mqtt_prefix, device_info, avail_config))

        # Auto-add diagnostic entities for every device: RSSI + Last Seen
        state_topic = f"{mqtt_prefix}/{device_name}/state"

        # RSSI sensor
        rssi_uid = self.build_unique_id(eep_id, device_address, device_sender, "rssi")
        configs.append({
            "component": "sensor",
            "unique_id": rssi_uid,
            "config": {
                "name": "RSSI",
                "unique_id": rssi_uid,
                "object_id": f"{device_name}_rssi".lower().replace(" ", "_"),
                "state_topic": state_topic,
                # 0 means the transceiver sent no level; "None" makes HA
                # show unknown instead of a misleading 0 dBm.
                "value_template": "{{ value_json.rssi if value_json.rssi else None }}",
                "device_class": "signal_strength",
                "unit_of_measurement": "dBm",
                "icon": "mdi:wifi",
                "entity_category": "diagnostic",
                "device": device_info,
                "availability": avail_config
            }
        })

        # Last Seen sensor
        last_seen_uid = self.build_unique_id(eep_id, device_address, device_sender, "last_seen")
        configs.append({
            "component": "sensor",
            "unique_id": last_seen_uid,
            "config": {
                "name": "Last Seen",
                "unique_id": last_seen_uid,
                "object_id": f"{device_name}_last_seen".lower().replace(" ", "_"),
                "state_topic": state_topic,
                "value_template": "{{ value_json.last_seen }}",
                "device_class": "timestamp",
                "icon": "mdi:clock-outline",
                "entity_category": "diagnostic",
                "device": device_info,
                "availability": avail_config
            }
        })

        # Every entity depends on two things being alive: the device itself and
        # the add-on relaying for it. Until now only the per-device topic was
        # referenced, so a hard kill of the add-on left every entity reading
        # "online" while nothing was listening to the radio. The graceful
        # shutdown path writes offline per device, but a crash never gets there,
        # and that is exactly when the LWT matters. Applied here, in one place,
        # rather than at each of the eight config sites, so none can be missed.
        # availability_mode "all" means both have to be up (#37).
        gateway_avail = {
            "topic": f"{mqtt_prefix}/__system/status",
            "payload_available": "online",
            "payload_not_available": "offline",
        }
        for item in configs:
            if item["component"] == "device_automation":
                continue  # a device trigger has no availability
            item["config"]["availability"] = [avail_config, gateway_avail]
            item["config"]["availability_mode"] = "all"
            _set_default_entity_id(item)

        return configs

    def discovery_naming(self, device, devices_on_address) -> tuple:
        """Return (entity_name, module_name) for a device's discovery configs.

        When several devices share one address they are the channels of one
        multi-channel module (ADR-0005): they collapse to a single HA device
        (identifiers = address). Each channel entity must therefore carry its
        own name while the shared HA device carries a stable module label, or
        both channels show the same name (issue #34). Single-address devices
        keep the previous behaviour (entity name None, so HA uses the device
        name).

        This is the single source of truth for discovery naming. Every publish
        path must use it, otherwise one path silently renames what the other
        published (that is exactly what happened between the edit path and the
        startup republish in beta7).
        """
        if len(devices_on_address) > 1:
            entity_name = device.description or device.name
            label = device.model or device.eep_id
            module_name = (f"{device.manufacturer} {label}".strip()
                           or f"EnOcean {label}")
            return entity_name, module_name
        return None, None

    def get_gateway_diagnostic_configs(self, mqtt_prefix: str, sw_version: str = None,
                                      extra_gateways=()) -> List[Dict[str, Any]]:
        """Discovery configs for the add-on's own gateway device.

        Two groups, both read from one state topic:

        - The transceiver: connected, base ID, how many devices are configured.
        - The command queue: busy, pending, and how long the last burst took.
          Home Assistant cannot otherwise tell when the radio has caught up. A
          script returns once its MQTT commands are published, which says
          nothing about the queue behind them, so an automation that wants to
          act on the physical outcome could only guess a delay. Waiting for
          `off` on the busy sensor is exact (#38).

        The whole device is gated by the `gateway_diagnostics` add-on option,
        off by default. That is a deliberate split of concerns: the option
        decides whether these entities exist at all, so an installation that
        does not want them never sees them, and the ones that do get them
        switched on without visiting each entity. Individual entities can still
        be disabled in Home Assistant.
        """
        state_topic = f"{mqtt_prefix}/__system/diagnostics"
        device_info = {
            "identifiers": ["enocean_gateway"],
            "name": "EnOcean Gateway",
            "manufacturer": "EnOcean MQTT UI",
            "model": "Add-on",
        }
        if sw_version:
            device_info["sw_version"] = sw_version

        availability = [{
            "topic": f"{mqtt_prefix}/__system/status",
            "payload_available": "online",
            "payload_not_available": "offline",
        }]

        def base(name: str, suffix: str, component: str, device=device_info) -> Dict[str, Any]:
            uid = f"enocean_gateway_{suffix}"
            return {
                "component": component,
                "unique_id": uid,
                "config": {
                    "name": name,
                    "unique_id": uid,
                    "object_id": f"enocean_gateway_{suffix}",
                    "default_entity_id": f"{component}.enocean_gateway_{suffix}",
                    "state_topic": state_topic,
                    "entity_category": "diagnostic",
                    # Enabled: the add-on option already decided that this
                    # installation wants them. Making the user switch on three
                    # entities after ticking the box would be a second gate for
                    # the same decision.
                    "enabled_by_default": True,
                    "device": device,
                    "availability": availability,
                },
            }

        connected = base("Transceiver connected", "connected", "binary_sensor")
        connected["config"].update({
            "value_template": "{{ 'ON' if value_json.transceiver_connected else 'OFF' }}",
            "device_class": "connectivity",
        })

        base_id = base("Transceiver base ID", "base_id", "sensor")
        base_id["config"].update({
            # 'None' is the MQTT integration's own payload for "no value": it
            # clears the state instead of writing one, so the entity goes to
            # Unknown without the value ever being validated. The literal
            # string 'unknown' does not do that. It survives here, where the
            # sensor has no device_class, but the same trick on a typed sensor
            # is rejected once per publish, see "Last telegram received" below
            # and the duration sensor in #38.
            "value_template": ("{{ value_json.base_id "
                               "if value_json.base_id is not none else 'None' }}"),
            "icon": "mdi:identifier",
        })

        devices = base("Devices configured", "device_count", "sensor")
        devices["config"].update({
            "value_template": "{{ value_json.device_count }}",
            "state_class": "measurement",
            "icon": "mdi:format-list-bulleted",
        })

        last_telegram = base("Last telegram received", "last_telegram", "sensor")
        last_telegram["config"].update({
            # See base_id: 'None' clears the state, 'unknown' would be parsed
            # as a datetime and rejected, one warning per publish forever
            # until the first telegram. Null itself is rare now, the state is
            # seeded from the cached device timestamps after a restart.
            "value_template": ("{{ value_json.last_telegram "
                               "if value_json.last_telegram is not none else 'None' }}"),
            "device_class": "timestamp",
            "icon": "mdi:radio-tower",
        })

        busy = base("Command queue busy", "queue_busy", "binary_sensor")
        busy["config"].update({
            "value_template": "{{ 'ON' if value_json.busy else 'OFF' }}",
            # The counters ride along as attributes rather than as four more
            # entities nobody asked for.
            "json_attributes_topic": state_topic,
            "icon": "mdi:radio-tower",
        })

        pending = base("Commands pending", "queue_pending", "sensor")
        pending["config"].update({
            "value_template": "{{ value_json.pending }}",
            "state_class": "measurement",
            "icon": "mdi:tray-full",
        })

        duration = base("Last queue busy time", "queue_busy_seconds", "sensor")
        duration["config"].update({
            # Written once per burst, when the queue falls idle, so it does not
            # churn the recorder while commands are running. Always a number,
            # 0 before the first burst: this sensor is numeric by declaration
            # and rejects "unknown" with a warning and an error per publish.
            "value_template": "{{ value_json.last_busy_seconds }}",
            "unit_of_measurement": "s",
            "device_class": "duration",
            "state_class": "measurement",
            "icon": "mdi:timer-outline",
        })

        configs = [connected, base_id, devices, last_telegram, busy, pending, duration]
        # Gateway 2 and on (ADR-0057), (key, name): a device of their own,
        # linked to the app's. Gateway 1 keeps the ids above.
        for key, name in extra_gateways:
            dev = {"identifiers": [f"enocean_gateway_{key}"], "name": f"EnOcean Gateway {name}",
                   "manufacturer": "EnOcean MQTT UI", "model": "Gateway",
                   "via_device": "enocean_gateway"}
            if sw_version:
                dev["sw_version"] = sw_version
            c = base("Transceiver connected", f"connected_{key}", "binary_sensor", dev)
            c["config"].update({
                "value_template": f"{{{{ 'ON' if value_json.get('gw_{key}_connected') else 'OFF' }}}}",
                "device_class": "connectivity",
            })
            b = base("Transceiver base ID", f"base_id_{key}", "sensor", dev)
            b["config"].update({
                "value_template": f"{{{{ value_json.get('gw_{key}_base_id') or 'None' }}}}",
                "icon": "mdi:identifier",
            })
            t = base("Last telegram received", f"last_telegram_{key}", "sensor", dev)
            t["config"].update({
                "value_template": f"{{{{ value_json.get('gw_{key}_last_telegram') or 'None' }}}}",
                "device_class": "timestamp",
                "icon": "mdi:radio-tower",
            })
            configs += [c, b, t]
        return configs

    def _pilot_wire_configs(self, eep_id, device_address, device_sender, device_name,
                            mqtt_prefix, device_info, avail_config, pilot_mode=True,
                            meters=True) -> List[Dict[str, Any]]:
        """Pilot wire mode of a D2-01-0C module, power and energy of every
        metering D2-01 module."""
        from core.pilot_wire import MODES, ENTITY_MODE
        state_topic = f"{mqtt_prefix}/{device_name}/state"

        def guarded(field):
            return f"{{{{ value_json.{field} if value_json.{field} is defined else None }}}}"

        entities = []
        if pilot_mode:
            entities.append(("select", "PILOT_MODE", "pilot_wire_mode", {
                "name": "Pilot Wire Mode", "options": MODES, "icon": "mdi:radiator",
                "command_topic": f"{mqtt_prefix}/{device_name}/set/{ENTITY_MODE}"}))
        if meters:
            entities += [
            ("sensor", "POWER_W", "power", {
                "name": "Power", "unit_of_measurement": "W", "device_class": "power",
                "state_class": "measurement"}),
            ("sensor", "ENERGY_KWH", "energy", {
                "name": "Energy", "unit_of_measurement": "kWh", "device_class": "energy",
                "state_class": "total_increasing"}),
            ]
        out = []
        for component, field, suffix, extra in entities:
            uid = self.build_unique_id(eep_id, device_address, device_sender, field)
            config = {
                "unique_id": uid,
                "object_id": f"{device_name}_{suffix}".lower().replace(" ", "_"),
                "state_topic": state_topic,
                "value_template": guarded(field),
                "device": device_info,
                "availability": avail_config,
            }
            config.update(extra)
            out.append({"component": component, "unique_id": uid, "config": config})
        return out

    def _room_control_configs(self, eep_id, device_address, device_sender, device_name,
                              mqtt_prefix, device_info, avail_config, entity_name) -> List[Dict[str, Any]]:
        """The thermostat of a heating actuator the app is the room
        controller for (ADR-0059), and when it last sent to it."""
        topic = f"{mqtt_prefix}/{device_name}"
        common = {"device": device_info, "availability": avail_config}
        climate_uid = self.build_unique_id(eep_id, device_address, device_sender, ROOM_ROLE)
        sent_uid = self.build_unique_id(eep_id, device_address, device_sender, "LAST_SENT")
        object_id = f"{device_name}".lower().replace(" ", "_")
        return [
            {"component": "climate", "unique_id": climate_uid, "config": {
                "name": entity_name,
                "unique_id": climate_uid,
                "object_id": object_id,
                "modes": ["heat", "off"],
                "mode_command_topic": f"{topic}/set/mode",
                "mode_state_topic": f"{topic}/state",
                "mode_state_template": "{{ value_json.SET_MODE }}",
                "temperature_command_topic": f"{topic}/set/target_temperature",
                "temperature_state_topic": f"{topic}/state",
                "temperature_state_template": "{{ value_json.SET_TEMP }}",
                "current_temperature_topic": f"{topic}/state",
                "current_temperature_template": "{{ value_json.ROOM_TEMP }}",
                "min_temp": ROOM_MIN, "max_temp": ROOM_MAX, "temp_step": 0.5,
                "precision": 0.1, "temperature_unit": "C", **common}},
            {"component": "sensor", "unique_id": sent_uid, "config": {
                "name": "Last Sent",
                "unique_id": sent_uid,
                "object_id": f"{object_id}_last_sent",
                "state_topic": f"{topic}/state",
                "value_template": "{{ value_json.LAST_SENT if value_json.LAST_SENT else None }}",
                "device_class": "timestamp", "entity_category": "diagnostic", **common}},
        ]

    def _valve_control_configs(self, eep_id, device_address, device_name, mqtt_prefix,
                               device_info, avail_config) -> List[Dict[str, Any]]:
        """Setpoint, target temperature, mode and summer mode of a valve.

        A command is stored and goes out in the reply to the valve's next
        telegram (ADR-0029), so the state shows what was set, not what the
        valve has already taken.
        """
        state_topic = f"{mqtt_prefix}/{device_name}/state"
        t_min, t_max = VALVE_TEMP_RANGE.get(str(eep_id).upper(), (0.0, 40.0))
        entities = [
            ("number", "SET_VALVE", "valve_setpoint", {
                "name": "Valve Setpoint", "min": 0, "max": 100, "step": 1,
                "unit_of_measurement": "%", "mode": "slider", "icon": "mdi:valve"}),
            ("number", "SET_TEMP", "target_temperature", {
                "name": "Target Temperature", "min": t_min, "max": t_max, "step": 0.5,
                "unit_of_measurement": "°C", "device_class": "temperature", "mode": "box"}),
            ("select", "SET_MODE", "mode", {
                "name": "Control Mode", "options": ["valve", "temperature"],
                "icon": "mdi:tune-variant"}),
            ("switch", "SET_SUMMER", "summer_mode", {
                "name": "Summer Mode", "payload_on": "ON", "payload_off": "OFF",
                "icon": "mdi:white-balance-sunny", "entity_category": "config"}),
        ]
        if str(eep_id).upper() not in VALVE_SUMMER_EEPS:
            entities = [e for e in entities if e[1] != "SET_SUMMER"]
        # Read-only: whether a set value still waits for the valve's next
        # telegram, and when the valve last got an answer (forum post 75).
        status = [
            ("binary_sensor", "SET_PENDING", "command_pending", {
                "name": "Command Pending", "payload_on": "ON", "payload_off": "OFF",
                "icon": "mdi:timer-sand"}),
            ("sensor", "LAST_ANSWER", "last_answer", {
                "name": "Last Answer", "device_class": "timestamp",
                "entity_category": "diagnostic",
                "value_template": "{{ value_json.LAST_ANSWER if value_json.LAST_ANSWER else None }}"}),
        ]
        out = []
        for component, field, object_suffix, extra in status:
            uid = self.build_unique_id(eep_id, device_address, "", field)
            config = {
                "unique_id": uid,
                "object_id": f"{device_name}_{object_suffix}".lower().replace(" ", "_"),
                "state_topic": state_topic,
                "value_template": f"{{{{ value_json.{field} }}}}",
                "device": device_info,
                "availability": avail_config,
            }
            config.update(extra)
            out.append({"component": component, "unique_id": uid, "config": config})
        for component, field, command, extra in entities:
            uid = self.build_unique_id(eep_id, device_address, "", field)
            config = {
                "unique_id": uid,
                "object_id": f"{device_name}_{command}".lower().replace(" ", "_"),
                "state_topic": state_topic,
                "value_template": f"{{{{ value_json.{field} }}}}",
                "command_topic": f"{mqtt_prefix}/{device_name}/set/{command}",
                "device": device_info,
                "availability": avail_config,
            }
            config.update(extra)
            out.append({"component": component, "unique_id": uid, "config": config})
        return out

    def build_discovery_for_device(self, device, mqtt_prefix: str,
                                   devices_on_address) -> List[Dict[str, Any]]:
        """Build the HA discovery configs for one device, multi-channel aware."""
        entity_name, module_name = self.discovery_naming(device, devices_on_address)
        return self.get_ha_discovery_configs(
            device_name=device.name,
            eep_id=device.eep_id,
            device_address=device.address,
            device_sender=device.sender_id,
            mqtt_prefix=mqtt_prefix,
            device_info=self.build_device_info(device, module_name=module_name),
            actuator_type=device.actuator_type,
            invert=device.invert,
            channel=int(getattr(device, "channel", 0) or 0),
            entity_name=entity_name,
            travel_time=int(getattr(device, "travel_time", 0) or 0),
            position_control=bool(getattr(device, "position_control", False)),
        )

    def build_device_info(self, device, module_name: str = None) -> Dict[str, Any]:
        """Build HA device info from device object.

        For a multi-channel module several devices share one address and thus
        one HA device (identifiers = address). Pass module_name so the shared
        HA device carries a stable module label while each channel entity keeps
        its own name (see ADR-0005 and issue #34). module_name=None keeps the
        single-device behaviour (device name = its description/name).
        """
        addr = _normalize_address(device.address)
        info = {
            "identifiers": [f"enocean_{addr}"],
            "name": module_name or device.description or device.name,
            "manufacturer": device.manufacturer or "EnOcean",
            "model": device.model or device.eep_id,
            "serial_number": device.address,
        }
        # Only next to a Model: without one the profile already is the model,
        # and Home Assistant would show it twice, "A5-38-08 (A5-38-08)".
        if device.model:
            info["model_id"] = device.eep_id
        # Home Assistant only uses this when it creates the device, so an area
        # chosen there is never overwritten (#64).
        if device.room:
            info["suggested_area"] = device.room
        return info
