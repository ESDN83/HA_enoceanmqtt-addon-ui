# ADR-0059: The app as a room controller for heating actuators

Status: accepted, confirmed on a real F4H12 behind a FAM12 (HS1255, forum post 95)

## Context

An Eltako F4H12 (forum post 91) takes no on/off command. It compares set point and room temperature itself and expects both in A5-10-06 telegrams from a room controller or from Eltako's FVS software (manual 30 400 132). It learns one controller per channel. After one hour without a telegram it goes into fault operation, so a single `mqtt.publish` could not work either.

## Decision

- New role `climate`, only with profile A5-10-06 (`core/room_control.py`). In Home Assistant it is a climate entity with heat and off, 8 to 30 °C.
- Telegram: DB3 night reduction (always 0), DB2 set point 0..40 °C, DB1 room temperature 40..0 °C, DB0 `0x0F`. Teach-in `40 30 0D 87`. Source: Eltako, "Inhalte der Eltako-Funktelegramme"; FHEM encodes the data the same way (its teach-in ends in `85`, Eltako's own list says `87`).
- The room temperature comes from any Home Assistant sensor (`temperature_entity`), read once a minute. EnOcean sensors are Home Assistant sensors too, so one field covers both.
- Sent on every command, when the room temperature moved by 0.3 K, and at least every 10 minutes.
- No room temperature, no telegram. The actuator's own fault operation is safer than an invented value.
- Off sends 8 °C, the actuator's frost protection. The profile has no off.
- The teach-in is one single telegram: the actuator learns the next signal it hears, so no pre-teach, no rocker fallback, no repeat button.
- An F4H12 has no radio address. The sender ID stands in as the address.

## Consequences

- A sensor that stops reporting but keeps its last state is not noticed. The sensor needs an availability timeout.
- Night reduction and window contacts stay with the actuator or with Home Assistant automations.
