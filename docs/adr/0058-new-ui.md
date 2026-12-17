# ADR-0058: New UI on design tokens, still buildless

Status: accepted, in field test (branch `neue-ui`)

## Decision

- `static/css/ui.css` holds tokens and `u-*` components and restyles Bootstrap. Tokens derive from the variables `theme.js` inherits from HA (ADR-0002). No bundler, classic scripts (ADR-0006).
- Connection state lives in the sidebar, on the phone in one 56 px bar (`setTop`, `markNav` in `nav.js`).
- Devices are one list. Editing and deleting sit in the device details.
- The profile editor is a page. Its inputs and the file format are unchanged: RORG/FUNC/TYPE, fields as JSON (a YAML list is accepted too), mapping by selects or as YAML. Pasting a whole profile is an extra way in.
- Mapping rows keep MQTT keys they have no input for (`payload_on`, `options`, ...). Before, saving in visual mode dropped them.
- Saving, deleting or restoring a profile or mapping re-publishes discovery for the devices that use it and retracts entities that are gone. It does not touch availability.
- Without its own mapping a profile shows the app's default entities (`default_mapping` in `GET /api/eep/{eep_id}`).

## Consequences

- The profile form and the device form share field names and are on one document: look fields up inside `#device-form`, never with a bare `[name="..."]`.
