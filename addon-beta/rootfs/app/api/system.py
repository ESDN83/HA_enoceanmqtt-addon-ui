"""
System API - System status and configuration
"""

import os
import logging
from fastapi import APIRouter, HTTPException, Request, UploadFile, File, Form
from fastapi.responses import FileResponse, StreamingResponse
from typing import Dict, Any, List, Optional, Tuple
import json
import re
import yaml
import aiofiles
import zipfile
import io
from datetime import datetime
from lxml import etree

router = APIRouter()

# Single source of truth (reads config.yaml), no manual bumping needed here.
from app_version import VERSION

logger = logging.getLogger(__name__)


def _restore_secure_keys(request, data) -> int:
    """Secure device keys from a backup or import (#62). Also drops keys of
    devices the restore removed."""
    serial_handler = getattr(request.app.state, "serial_handler", None)
    secure = getattr(serial_handler, "secure", None)
    dm = request.app.state.device_manager
    if secure is None or dm is None:
        return 0
    configured = [d.address for d in dm.devices.values() if d.address]
    if data is None:
        secure.prune(configured)
        return 0
    return secure.restore(data, configured)


def _discovery_snapshot(request) -> Dict[str, List[tuple]]:
    """(component, unique_id) of every configured device, by device name."""
    state = request.app.state
    dm, mqtt, mm = state.device_manager, state.mqtt_handler, state.mapping_manager
    snapshot: Dict[str, List[tuple]] = {}
    if not (dm and mqtt and mm):
        return snapshot
    for name, device in dm.devices.items():
        try:
            configs = mm.build_discovery_for_device(device, mqtt.prefix, dm.get_devices_by_address(device.address))
            snapshot[name] = [(c["component"], c["unique_id"]) for c in configs]
        except Exception as e:
            logger.error(f"Discovery snapshot failed for {name}: {e}")
    return snapshot


async def _retract_removed_devices(request, before: Dict[str, List[tuple]]):
    """Take devices the restore or import removed out of Home Assistant.

    Their retained discovery configs would keep them there as dead entities
    (#63). The startup cleanup cannot do it: it only touches configs of
    addresses that are configured, on purpose (ADR-0026). A unique_id a current
    device also publishes stays, which is what keeps a renamed device's
    entities.
    """
    current = _discovery_snapshot(request)
    removed = set(before) - set(current)
    if not removed:
        return
    keep = {item for items in current.values() for item in items}
    mqtt = request.app.state.mqtt_handler
    for name in removed:
        try:
            for component, uid in before[name]:
                if (component, uid) not in keep:
                    await mqtt.remove_discovery_config(component=component, unique_id=uid)
            await mqtt.clear_device_topics(name)
        except Exception as e:
            logger.error(f"Removing {name} after restore failed: {e}")
    logger.info(f"Removed from Home Assistant after restore: {', '.join(sorted(removed))}")


async def _republish_after_restore(request):
    """Re-announce every device to Home Assistant after devices were replaced.

    Import and restore rewrite devices.yaml and reload the device manager, but
    nothing was published afterwards, so Home Assistant kept knowing only the
    devices it had seen before: a restored device produced no discovery config
    and no state until it was opened and saved one by one, or the add-on was
    restarted. Reuses the startup path, which publishes discovery, then
    availability, then the cached states in that order for a reason (see
    _publish_all_discoveries).
    """
    publish = getattr(request.app.state, "publish_all_discoveries", None)
    if not publish:
        logger.warning("Re-publish after restore skipped: app state not initialised")
        return
    try:
        await publish()
        logger.info("Re-published discovery and states after restore")
    except Exception as e:
        logger.error(f"Re-publish after restore failed: {e}")


@router.get("/blueprints")
async def list_blueprints(request: Request) -> Dict[str, Any]:
    """Blueprints that fit a configured device, and whether Home Assistant
    already has them (#57). Only these are offered in the UI."""
    from core import blueprints as bps
    dm = request.app.state.device_manager
    mm = request.app.state.mapping_manager
    devices = list(dm.devices.values()) if dm else []
    installed = None
    try:
        (existing,) = await _ha_ws([{"type": "blueprint/list", "domain": "automation"}])
        installed = set(existing or {})
    except Exception as e:
        logger.debug(f"Could not list Home Assistant blueprints: {e}")
    out = []
    for bp in bps.BLUEPRINTS:
        names = bps.matching_devices(bp, devices, mm)
        if not names:
            continue
        out.append({"id": bp["id"], "name": bp["name"], "devices": names,
                    "installed": None if installed is None else bps.ha_path(bp) in installed})
    return {"blueprints": out, "ha_reachable": installed is not None}


@router.post("/blueprints/{bp_id}/install")
async def install_blueprint(bp_id: str, request: Request) -> Dict[str, Any]:
    """Save one blueprint in Home Assistant, on the user's button press. An
    existing one is left as it is (#57, ADR-0046)."""
    from core import blueprints as bps
    bp = bps.find(bp_id)
    if bp is None:
        raise HTTPException(status_code=404, detail="Unknown blueprint")
    dm = request.app.state.device_manager
    if not bps.matching_devices(bp, list(dm.devices.values()) if dm else [], request.app.state.mapping_manager):
        raise HTTPException(status_code=400, detail="No matching device is configured")
    try:
        await _ha_ws([{"type": "blueprint/save", "domain": "automation",
                       "path": bps.ha_path(bp), "yaml": bps.read_yaml(bp)}])
    except Exception as e:
        if "already" in str(e).lower():
            return {"status": "exists", "path": bps.ha_path(bp)}
        raise HTTPException(status_code=502, detail=f"Home Assistant refused the blueprint: {e}")
    logger.info(f"Blueprint installed in Home Assistant: {bps.ha_path(bp)}")
    return {"status": "installed", "path": bps.ha_path(bp)}


@router.get("/ha-areas")
async def get_ha_areas() -> Dict[str, Any]:
    """Area names in Home Assistant, to suggest for a device's room. Only a
    convenience: without Home Assistant the list is empty and Room stays free
    text."""
    try:
        (areas,) = await _ha_ws([{"type": "config/area_registry/list"}])
        return {"areas": sorted((a["name"] for a in areas if a.get("name")), key=str.lower)}
    except Exception as e:
        logger.debug(f"Could not read Home Assistant areas: {e}")
        return {"areas": []}


@router.get("/ha-temperature-sensors")
async def get_ha_temperature_sensors() -> Dict[str, Any]:
    """Temperature sensors in Home Assistant, to suggest for a room
    controller (ADR-0059). Empty when Home Assistant is not reachable."""
    try:
        (states,) = await _ha_ws([{"type": "get_states"}])
        found = [{"entity_id": s["entity_id"],
                  "name": (s.get("attributes") or {}).get("friendly_name") or s["entity_id"]}
                 for s in states if s["entity_id"].startswith("sensor.")
                 and (s.get("attributes") or {}).get("device_class") == "temperature"]
        return {"sensors": sorted(found, key=lambda s: s["name"].lower())}
    except Exception as e:
        logger.debug(f"Could not read Home Assistant sensors: {e}")
        return {"sensors": []}


@router.get("/status")
async def get_status(request: Request) -> Dict[str, Any]:
    """Get system status"""
    mqtt_handler = request.app.state.mqtt_handler
    serial_handler = request.app.state.serial_handler
    device_manager = request.app.state.device_manager
    eep_manager = request.app.state.eep_manager

    return {
        "mqtt": {
            "connected": mqtt_handler.is_connected if mqtt_handler else False,
            "host": os.getenv("MQTT_HOST", "not configured"),
            "prefix": os.getenv("MQTT_PREFIX", "enocean")
        },
        "enocean": {
            "connected": serial_handler.is_connected if serial_handler else False,
            "port": serial_handler.port if serial_handler else os.getenv("ENOCEAN_PORT", "not configured"),
            # Every gateway (ADR-0057), gateway 1 first
            "gateways": [{"name": g.name, "port": g.port, "connected": g.is_connected,
                          "base_id": g.base_id,
                          # epoch of the last telegram, only tracked with several gateways
                          "last_rx": serial_handler.last_rx.get(g.name)} for g in serial_handler.gateways] if serial_handler else [],
        },
        "devices": {
            "count": device_manager.device_count if device_manager else 0
        },
        "profiles": {
            "count": eep_manager.profile_count if eep_manager else 0
        },
        "version": VERSION
    }


@router.get("/config")
async def get_config(request: Request) -> Dict[str, Any]:
    """Get current configuration"""
    return {
        "mqtt": {
            "host": os.getenv("MQTT_HOST", ""),
            "port": os.getenv("MQTT_PORT", "1883"),
            "prefix": os.getenv("MQTT_PREFIX", "enocean"),
            "discovery_prefix": os.getenv("MQTT_DISCOVERY_PREFIX", "homeassistant"),
            "client_id": os.getenv("MQTT_CLIENT_ID", "enocean_gateway")
        },
        "enocean": {
            "port": os.getenv("ENOCEAN_PORT", "")
        },
        "logging": {
            "level": os.getenv("LOG_LEVEL", "info")
        },
        "paths": {
            "config": request.app.state.config_path
        }
    }


@router.get("/logs")
async def get_logs(lines: int = 100, request: Request = None) -> Dict[str, Any]:
    """Get recent log entries"""
    # In a real implementation, this would read from a log file
    # For now, return placeholder
    return {
        "logs": [],
        "message": "Log streaming not yet implemented"
    }


@router.post("/export")
async def export_all(request: Request):
    """Export all configuration as ZIP file"""
    config_path = request.app.state.config_path

    # Create in-memory ZIP file
    zip_buffer = io.BytesIO()

    with zipfile.ZipFile(zip_buffer, 'w', zipfile.ZIP_DEFLATED) as zf:
        # Export devices
        devices_file = os.path.join(config_path, "devices.yaml")
        if os.path.exists(devices_file):
            zf.write(devices_file, "devices.yaml")

        # Export legacy devices format
        legacy_devices = os.path.join(config_path, "enoceanmqtt.devices")
        if os.path.exists(legacy_devices):
            zf.write(legacy_devices, "enoceanmqtt.devices")

        # Export mappings
        mappings_file = os.path.join(config_path, "mapping.yaml")
        if os.path.exists(mappings_file):
            zf.write(mappings_file, "mapping.yaml")

        # Export custom EEP profiles
        custom_eep_path = os.path.join(config_path, "custom_eep")
        if os.path.exists(custom_eep_path):
            for filename in os.listdir(custom_eep_path):
                if filename.endswith(".yaml"):
                    filepath = os.path.join(custom_eep_path, filename)
                    zf.write(filepath, f"custom_eep/{filename}")

        # Export user EEP.xml if exists
        user_eep = os.path.join(config_path, "EEP.xml")
        if os.path.exists(user_eep):
            zf.write(user_eep, "EEP.xml")

        # Export mapping overrides
        overrides_file = os.path.join(config_path, "mapping_overrides.yaml")
        if os.path.exists(overrides_file):
            zf.write(overrides_file, "mapping_overrides.yaml")

        # Keys of secure devices (#62)
        secure_file = os.path.join(config_path, "secure_devices.yaml")
        if os.path.exists(secure_file):
            zf.write(secure_file, "secure_devices.yaml")

        # Add export metadata
        metadata = {
            "exported_at": datetime.now().isoformat(),
            "version": VERSION,
            "device_manager": request.app.state.device_manager.device_count if request.app.state.device_manager else 0,
            "eep_manager": request.app.state.eep_manager.profile_count if request.app.state.eep_manager else 0
        }
        zf.writestr("export_info.yaml", yaml.dump(metadata, default_flow_style=False, allow_unicode=True))

    zip_buffer.seek(0)

    filename = f"enocean_config_{datetime.now().strftime('%Y%m%d_%H%M%S')}.zip"
    return StreamingResponse(
        zip_buffer,
        media_type="application/zip",
        headers={"Content-Disposition": f"attachment; filename={filename}"}
    )


@router.post("/import")
async def import_all(file: UploadFile = File(...), request: Request = None) -> Dict[str, Any]:
    """Import configuration from ZIP file"""
    if not request:
        raise HTTPException(status_code=500, detail="Request context required")

    config_path = request.app.state.config_path
    device_manager = request.app.state.device_manager

    try:
        content = await file.read()
        zip_buffer = io.BytesIO(content)

        imported = {
            "devices": False,
            "mappings": False,
            "mapping_overrides": False,
            "custom_profiles": 0,
            "eep_xml": False
        }

        secure_data = None
        with zipfile.ZipFile(zip_buffer, 'r') as zf:
            for filename in zf.namelist():
                if filename in ("devices.json", "devices.yaml"):
                    # Import devices (support both old JSON and new YAML)
                    raw = zf.read(filename)
                    if filename.endswith(".json"):
                        devices_data = json.loads(raw)
                    else:
                        devices_data = yaml.safe_load(raw) or {}
                    before = _discovery_snapshot(request)
                    devices_file = os.path.join(config_path, "devices.yaml")
                    os.makedirs(config_path, exist_ok=True)
                    async with aiofiles.open(devices_file, 'w') as f:
                        await f.write(yaml.dump(devices_data, default_flow_style=False, allow_unicode=True))
                    imported["devices"] = True

                    # Reload devices
                    if device_manager:
                        await device_manager.load_devices()
                        imported["duplicates"] = device_manager.identity_clashes()
                        await _republish_after_restore(request)
                        await _retract_removed_devices(request, before)

                elif filename == "mapping.yaml":
                    # Import mappings
                    mappings_data = zf.read(filename)
                    mappings_file = os.path.join(config_path, "mapping.yaml")
                    os.makedirs(config_path, exist_ok=True)
                    async with aiofiles.open(mappings_file, 'wb') as f:
                        await f.write(mappings_data)
                    imported["mappings"] = True

                elif filename.startswith("custom_eep/") and filename.endswith(".yaml"):
                    # Import custom profiles
                    profile_data = zf.read(filename)
                    profile_name = os.path.basename(filename)
                    custom_path = os.path.join(config_path, "custom_eep")
                    os.makedirs(custom_path, exist_ok=True)
                    async with aiofiles.open(os.path.join(custom_path, profile_name), 'wb') as f:
                        await f.write(profile_data)
                    imported["custom_profiles"] += 1

                elif filename == "EEP.xml":
                    # Import user EEP.xml
                    eep_data = zf.read(filename)
                    eep_path = os.path.join(config_path, "EEP.xml")
                    os.makedirs(config_path, exist_ok=True)
                    async with aiofiles.open(eep_path, 'wb') as f:
                        await f.write(eep_data)
                    imported["eep_xml"] = True

                elif filename in ("mapping_overrides.json", "mapping_overrides.yaml"):
                    # Import mapping overrides (support both old JSON and new YAML)
                    raw = zf.read(filename)
                    if filename.endswith(".json"):
                        overrides_data = json.loads(raw)
                    else:
                        overrides_data = yaml.safe_load(raw) or {}
                    overrides_path = os.path.join(config_path, "mapping_overrides.yaml")
                    os.makedirs(config_path, exist_ok=True)
                    async with aiofiles.open(overrides_path, 'w') as f:
                        await f.write(yaml.dump(overrides_data, default_flow_style=False, allow_unicode=True))
                    imported["mapping_overrides"] = True

                elif filename == "secure_devices.yaml":
                    secure_data = yaml.safe_load(zf.read(filename)) or {}

        imported["secure_keys"] = _restore_secure_keys(request, secure_data)

        # Reinitialize EEP manager if any EEP-related data was imported
        eep_manager = request.app.state.eep_manager
        if eep_manager and (imported.get("eep_xml") or imported.get("custom_profiles", 0) > 0):
            eep_manager.profiles.clear()
            await eep_manager.initialize()

        # Reload mapping overrides into cache after import
        if imported.get("mapping_overrides") and eep_manager:
            await eep_manager._load_overrides()

        return {"status": "imported", "details": imported}

    except zipfile.BadZipFile:
        raise HTTPException(status_code=400, detail="Invalid ZIP file")
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Import failed: {e}")


@router.get("/eep-info")
async def get_eep_info(request: Request) -> Dict[str, Any]:
    """Get EEP.xml status information"""
    eep_manager = request.app.state.eep_manager
    if not eep_manager:
        raise HTTPException(status_code=500, detail="EEP Manager not initialized")
    return eep_manager.get_eep_info()


@router.post("/upload-eep")
async def upload_eep(file: UploadFile = File(...), request: Request = None) -> Dict[str, Any]:
    """Upload custom EEP.xml file"""
    if not request:
        raise HTTPException(status_code=500, detail="Request context required")

    config_path = request.app.state.config_path
    eep_manager = request.app.state.eep_manager

    try:
        content = await file.read()

        # Validate XML
        try:
            root = etree.fromstring(content)
            # Basic structure check - should have telegram elements
            telegrams = root.findall(".//telegram")
            if not telegrams:
                raise HTTPException(status_code=400, detail="Invalid EEP.xml: no telegram elements found")
        except etree.XMLSyntaxError as e:
            raise HTTPException(status_code=400, detail=f"Invalid XML: {e}")

        # Save to config path
        eep_path = os.path.join(config_path, "EEP.xml")
        os.makedirs(config_path, exist_ok=True)
        async with aiofiles.open(eep_path, 'wb') as f:
            await f.write(content)

        # Reload EEP profiles
        if eep_manager:
            eep_manager.profiles.clear()
            await eep_manager.initialize()

        return {
            "status": "uploaded",
            "info": eep_manager.get_eep_info() if eep_manager else {}
        }

    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Upload failed: {e}")


@router.delete("/delete-eep")
async def delete_eep(request: Request) -> Dict[str, Any]:
    """Delete custom EEP.xml and revert to bundled"""
    config_path = request.app.state.config_path
    eep_manager = request.app.state.eep_manager

    eep_path = os.path.join(config_path, "EEP.xml")

    if not os.path.exists(eep_path):
        raise HTTPException(status_code=404, detail="No custom EEP.xml found")

    try:
        os.remove(eep_path)

        # Reload EEP profiles (will fall back to bundled)
        if eep_manager:
            eep_manager.profiles.clear()
            await eep_manager.initialize()

        return {
            "status": "deleted",
            "info": eep_manager.get_eep_info() if eep_manager else {}
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Delete failed: {e}")


BACKUP_DIR = "backups"


def _get_backup_dir(config_path: str) -> str:
    """Get backup directory path, creating it if needed"""
    backup_dir = os.path.join(config_path, BACKUP_DIR)
    os.makedirs(backup_dir, exist_ok=True)
    return backup_dir


@router.get("/backups")
async def list_backups(request: Request):
    """List all local backups"""
    config_path = request.app.state.config_path
    backup_dir = _get_backup_dir(config_path)
    backups = []

    for filename in sorted(os.listdir(backup_dir), reverse=True):
        if not filename.endswith(".zip"):
            continue
        filepath = os.path.join(backup_dir, filename)
        stat = os.stat(filepath)

        # Try to read metadata from ZIP
        devices = 0
        version = "?"
        try:
            with zipfile.ZipFile(filepath, 'r') as zf:
                if "export_info.yaml" in zf.namelist():
                    meta = yaml.safe_load(zf.read("export_info.yaml"))
                    devices = meta.get("device_manager", 0)
                    version = meta.get("version", "?")
                elif "export_info.json" in zf.namelist():
                    meta = json.loads(zf.read("export_info.json"))
                    devices = meta.get("device_manager", 0)
                    version = meta.get("version", "?")
        except Exception:
            pass

        backups.append({
            "filename": filename,
            "created_at": datetime.fromtimestamp(stat.st_mtime).isoformat(),
            "size": stat.st_size,
            "devices": devices,
            "version": version,
        })

    return backups


@router.post("/backup")
async def create_backup(request: Request) -> Dict[str, Any]:
    """Create a local backup ZIP"""
    config_path = request.app.state.config_path
    backup_dir = _get_backup_dir(config_path)

    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    filename = f"backup_{timestamp}.zip"
    filepath = os.path.join(backup_dir, filename)

    device_manager = request.app.state.device_manager
    eep_manager = request.app.state.eep_manager

    with zipfile.ZipFile(filepath, 'w', zipfile.ZIP_DEFLATED) as zf:
        # Devices
        devices_file = os.path.join(config_path, "devices.yaml")
        if os.path.exists(devices_file):
            zf.write(devices_file, "devices.yaml")

        # Legacy devices
        legacy_devices = os.path.join(config_path, "enoceanmqtt.devices")
        if os.path.exists(legacy_devices):
            zf.write(legacy_devices, "enoceanmqtt.devices")

        # Mappings
        mappings_file = os.path.join(config_path, "mapping.yaml")
        if os.path.exists(mappings_file):
            zf.write(mappings_file, "mapping.yaml")

        # Custom EEP profiles
        custom_eep_path = os.path.join(config_path, "custom_eep")
        if os.path.exists(custom_eep_path):
            for fname in os.listdir(custom_eep_path):
                if fname.endswith(".yaml"):
                    zf.write(os.path.join(custom_eep_path, fname), f"custom_eep/{fname}")

        # User EEP.xml
        user_eep = os.path.join(config_path, "EEP.xml")
        if os.path.exists(user_eep):
            zf.write(user_eep, "EEP.xml")

        # Mapping overrides
        overrides_file = os.path.join(config_path, "mapping_overrides.yaml")
        if os.path.exists(overrides_file):
            zf.write(overrides_file, "mapping_overrides.yaml")

        # Keys of secure devices (#62): without them a restore needs a new teach-in
        secure_file = os.path.join(config_path, "secure_devices.yaml")
        if os.path.exists(secure_file):
            zf.write(secure_file, "secure_devices.yaml")

        # Metadata
        metadata = {
            "exported_at": datetime.now().isoformat(),
            "version": VERSION,
            "device_manager": device_manager.device_count if device_manager else 0,
            "eep_manager": eep_manager.profile_count if eep_manager else 0
        }
        zf.writestr("export_info.yaml", yaml.dump(metadata, default_flow_style=False, allow_unicode=True))

    return {"filename": filename, "status": "created"}


@router.get("/backup/download/{filename}")
async def download_backup(filename: str, request: Request):
    """Download a backup file"""
    config_path = request.app.state.config_path
    filepath = os.path.join(_get_backup_dir(config_path), filename)

    if not os.path.exists(filepath) or not filename.endswith(".zip"):
        raise HTTPException(status_code=404, detail="Backup not found")

    return FileResponse(filepath, filename=filename, media_type="application/zip")


def _set_aside_custom_profiles(config_path: str) -> int:
    """Move the user's profile files (and the removed-bundled marks) into
    custom_eep/.pre_restore/, replacing what an earlier restore left there.
    Returns how many files were moved."""
    import shutil
    custom_path = os.path.join(config_path, "custom_eep")
    if not os.path.isdir(custom_path):
        return 0
    aside = os.path.join(custom_path, ".pre_restore")
    shutil.rmtree(aside, ignore_errors=True)
    moved = 0
    for fname in os.listdir(custom_path):
        if fname.endswith((".yaml", ".yml")):
            os.makedirs(aside, exist_ok=True)
            shutil.move(os.path.join(custom_path, fname), os.path.join(aside, fname))
            moved += 1
    return moved


@router.post("/backup/restore/{filename}")
async def restore_backup(filename: str, request: Request) -> Dict[str, Any]:
    """Restore from a backup file"""
    config_path = request.app.state.config_path
    filepath = os.path.join(_get_backup_dir(config_path), filename)

    if not os.path.exists(filepath) or not filename.endswith(".zip"):
        raise HTTPException(status_code=404, detail="Backup not found")

    device_manager = request.app.state.device_manager
    eep_manager = request.app.state.eep_manager

    imported = {
        "devices": False,
        "mappings": False,
        "mapping_overrides": False,
        "custom_profiles": 0,
        "eep_xml": False,
    }

    try:
        secure_data = None
        with zipfile.ZipFile(filepath, 'r') as zf:
            # A backup holds the complete set of the user's profiles and the
            # removed-bundled marks, so a restore replaces them rather than
            # adding to them: a profile created after the backup, or a mark
            # an older backup does not have, would otherwise survive it
            # (ADR-0027). The replaced files are kept in .pre_restore/.
            profiles_replaced = _set_aside_custom_profiles(config_path)

            for name in zf.namelist():
                if name in ("devices.json", "devices.yaml"):
                    # Restore devices (support both old JSON and new YAML backups)
                    raw = zf.read(name)
                    if name.endswith(".json"):
                        devices_data = json.loads(raw)
                    else:
                        devices_data = yaml.safe_load(raw) or {}
                    before = _discovery_snapshot(request)
                    devices_file = os.path.join(config_path, "devices.yaml")
                    async with aiofiles.open(devices_file, 'w') as f:
                        await f.write(yaml.dump(devices_data, default_flow_style=False, allow_unicode=True))
                    imported["devices"] = True
                    if device_manager:
                        await device_manager.load_devices()
                        imported["duplicates"] = device_manager.identity_clashes()
                        await _republish_after_restore(request)
                        await _retract_removed_devices(request, before)

                elif name == "mapping.yaml":
                    data = zf.read(name)
                    async with aiofiles.open(os.path.join(config_path, "mapping.yaml"), 'wb') as f:
                        await f.write(data)
                    imported["mappings"] = True

                elif name.startswith("custom_eep/") and name.endswith(".yaml"):
                    data = zf.read(name)
                    custom_path = os.path.join(config_path, "custom_eep")
                    os.makedirs(custom_path, exist_ok=True)
                    async with aiofiles.open(os.path.join(custom_path, os.path.basename(name)), 'wb') as f:
                        await f.write(data)
                    imported["custom_profiles"] += 1

                elif name == "EEP.xml":
                    data = zf.read(name)
                    async with aiofiles.open(os.path.join(config_path, "EEP.xml"), 'wb') as f:
                        await f.write(data)
                    imported["eep_xml"] = True

                elif name in ("mapping_overrides.json", "mapping_overrides.yaml"):
                    # Restore overrides (support both old JSON and new YAML backups)
                    raw = zf.read(name)
                    if name.endswith(".json"):
                        overrides_data = json.loads(raw)
                    else:
                        overrides_data = yaml.safe_load(raw) or {}
                    overrides_path = os.path.join(config_path, "mapping_overrides.yaml")
                    async with aiofiles.open(overrides_path, 'w') as f:
                        await f.write(yaml.dump(overrides_data, default_flow_style=False, allow_unicode=True))
                    imported["mapping_overrides"] = True

                elif name == "secure_devices.yaml":
                    secure_data = yaml.safe_load(zf.read(name)) or {}

        imported["secure_keys"] = _restore_secure_keys(request, secure_data)

        # Reinitialize EEP manager if any EEP-related data was restored
        if eep_manager and (imported.get("eep_xml") or imported.get("custom_profiles", 0) > 0
                            or profiles_replaced):
            eep_manager.profiles.clear()
            await eep_manager.initialize()

        # Reload mapping overrides into cache after restore
        if imported.get("mapping_overrides") and eep_manager:
            await eep_manager._load_overrides()

        return {"status": "restored", "details": imported}

    except zipfile.BadZipFile:
        raise HTTPException(status_code=400, detail="Corrupt backup file")
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Restore failed: {e}")


@router.delete("/backup/{filename}")
async def delete_backup(filename: str, request: Request) -> Dict[str, str]:
    """Delete a backup file"""
    config_path = request.app.state.config_path
    filepath = os.path.join(_get_backup_dir(config_path), filename)

    if not os.path.exists(filepath) or not filename.endswith(".zip"):
        raise HTTPException(status_code=404, detail="Backup not found")

    os.remove(filepath)
    return {"status": "deleted"}


@router.post("/restart")
async def restart_services(request: Request) -> Dict[str, str]:
    """Restart EnOcean and MQTT services"""
    mqtt_handler = request.app.state.mqtt_handler
    serial_handler = request.app.state.serial_handler

    try:
        # Disconnect unconditionally. is_connected is False while the read
        # loop is between reconnect attempts, and skipping the teardown there
        # left that loop running next to the one connect() starts: two readers
        # split the byte stream and reception dies silently (#41).
        gateways = serial_handler.gateways if serial_handler else []
        for g in gateways:
            await g.disconnect()

        if mqtt_handler and mqtt_handler.is_connected:
            await mqtt_handler.disconnect()

        # Reconnect
        if mqtt_handler:
            await mqtt_handler.connect()

        # Every gateway gets its try; one that stays down fails the restart
        failed = []
        for g in gateways:
            try:
                await g.connect()
            except Exception as e:
                failed.append(f"{g.name}: {e}")
        if failed:
            raise RuntimeError("; ".join(failed))

        return {"status": "restarted"}

    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Restart failed: {e}")


@router.get("/download-eep")
async def download_eep(request: Request):
    """Download the currently active EEP.xml (user-uploaded or bundled).

    Companion to /upload-eep: lets users grab the active profile database
    to inspect or edit it before re-uploading.
    """
    config_path = request.app.state.config_path

    user_eep = os.path.join(config_path, "EEP.xml")
    bundled_eep = os.path.join(
        os.path.dirname(os.path.abspath(__file__)), "..", "data", "EEP.xml"
    )

    if os.path.exists(user_eep):
        return FileResponse(user_eep, filename="EEP.xml", media_type="application/xml")
    if os.path.exists(bundled_eep):
        return FileResponse(bundled_eep, filename="EEP.xml", media_type="application/xml")
    raise HTTPException(status_code=404, detail="No EEP.xml found")


# === MQTT configuration via Web UI ===
# The HA add-on Configuration tab renders these options too, but offers no
# per-section reset. These endpoints read/write the same /data/options.json
# the Supervisor uses, so both editors stay in sync. Changes take effect on
# the next add-on restart (run.sh re-reads the options with priority
# mqtt.host set -> external broker, empty -> Supervisor auto-discovery).
# Idea from arno0392's fork, adapted to our option key names.

MQTT_DEFAULTS = {
    "host": "",
    "port": 1883,
    "username": "",
    "password": "",
    "discovery_prefix": "homeassistant",
    "prefix": "enoceanmqtt",
    "client_id": "enocean_gateway",
}

_PASSWORD_MASK = "********"


def _options_file() -> str:
    return "/data/options.json"


def _read_options() -> Dict[str, Any]:
    path = _options_file()
    if not os.path.exists(path):
        return {}
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f) or {}
    except Exception:
        return {}


def _write_options(data: Dict[str, Any]) -> None:
    """Atomically write options.json, keeping a .bak of the previous file."""
    path = _options_file()
    tmp = path + ".tmp"
    # Validate serializability before touching anything
    payload = json.dumps(data, indent=2)
    if os.path.exists(path):
        try:
            with open(path, "r", encoding="utf-8") as f:
                prev = f.read()
            with open(path + ".bak", "w", encoding="utf-8") as f:
                f.write(prev)
        except Exception:
            pass  # backup is best-effort
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(payload)
    os.replace(tmp, path)


@router.get("/mqtt-config")
async def get_mqtt_config() -> Dict[str, Any]:
    """Get MQTT options as saved in /data/options.json (password masked)."""
    options = _read_options()
    mqtt = options.get("mqtt") or {}

    merged = dict(MQTT_DEFAULTS)
    for key in MQTT_DEFAULTS:
        if key in mqtt and mqtt[key] is not None:
            merged[key] = mqtt[key]

    password_set = bool(merged.get("password"))
    merged["password"] = _PASSWORD_MASK if password_set else ""

    return {
        "mqtt": merged,
        "password_set": password_set,
        "defaults": {**MQTT_DEFAULTS, "password": ""},
        "note": "Changes apply after the add-on restarts. Empty host = "
                "use Home Assistant's MQTT broker (auto-discovery).",
    }


@router.post("/mqtt-config")
async def save_mqtt_config(payload: Dict[str, Any], request: Request) -> Dict[str, Any]:
    """Save MQTT options to /data/options.json.

    Body: {mqtt: {host, port, username, password, discovery_prefix, prefix,
    client_id}, reset: bool, restart: bool}
    - reset=true ignores mqtt and restores MQTT_DEFAULTS.
    - password equal to the mask sentinel keeps the stored password.
    - restart=true asks the Supervisor to restart this add-on so the new
      settings take effect immediately.
    """
    reset = bool(payload.get("reset"))
    incoming = payload.get("mqtt") or {}

    options = _read_options()
    current = options.get("mqtt") or {}

    if reset:
        new_mqtt = dict(MQTT_DEFAULTS)
    else:
        new_mqtt = dict(MQTT_DEFAULTS)
        new_mqtt.update({k: v for k, v in current.items() if k in MQTT_DEFAULTS})
        for key in MQTT_DEFAULTS:
            if key in incoming and incoming[key] is not None:
                new_mqtt[key] = incoming[key]
        # Mask sentinel means "keep existing password"
        if new_mqtt.get("password") == _PASSWORD_MASK:
            new_mqtt["password"] = current.get("password", "")

    # Basic validation
    try:
        new_mqtt["port"] = int(new_mqtt.get("port") or 1883)
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="port must be a number")
    if not (1 <= new_mqtt["port"] <= 65535):
        raise HTTPException(status_code=400, detail="port must be 1-65535")
    for key in ("host", "username", "password", "discovery_prefix", "prefix", "client_id"):
        if not isinstance(new_mqtt.get(key), str):
            raise HTTPException(status_code=400, detail=f"{key} must be a string")
    if not new_mqtt["discovery_prefix"] or not new_mqtt["prefix"] or not new_mqtt["client_id"]:
        raise HTTPException(
            status_code=400,
            detail="discovery_prefix, prefix and client_id must not be empty"
        )

    options["mqtt"] = new_mqtt
    try:
        _write_options(options)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to write options: {e}")

    restarting = False
    if payload.get("restart"):
        restarting = await _supervisor_self_restart()

    return {
        "status": "reset" if reset else "saved",
        "restarting": restarting,
        "restart_required": not restarting,
    }


async def _supervisor_self_restart() -> bool:
    """Ask the Supervisor to restart this add-on (needs hassio_api: true)."""
    import asyncio
    import urllib.request

    token = os.getenv("SUPERVISOR_TOKEN", "")
    if not token:
        return False

    def _call():
        req = urllib.request.Request(
            "http://supervisor/addons/self/restart",
            method="POST",
            headers={"Authorization": f"Bearer {token}"},
            data=b"",
        )
        with urllib.request.urlopen(req, timeout=10) as resp:
            return 200 <= resp.status < 300

    try:
        loop = asyncio.get_running_loop()
        return await loop.run_in_executor(None, _call)
    except Exception:
        return False


# === Import from another EnOcean add-on (ADR-0020) ===

def _supervisor_get_json(path_or_url: str, timeout: float = 10):
    """GET JSON from the Supervisor (a path) or from another add-on (a URL)."""
    import urllib.request
    url = path_or_url if path_or_url.startswith("http") else f"http://supervisor{path_or_url}"
    headers = {}
    if not path_or_url.startswith("http"):
        headers["Authorization"] = f"Bearer {os.getenv('SUPERVISOR_TOKEN', '')}"
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read())


async def _find_slim_addon() -> Dict[str, Any]:
    """The installed Slim add-on, or {} if there is none or no Supervisor."""
    import asyncio
    import urllib.error
    from core.legacy_import import SLIM_SLUGS
    if not os.getenv("SUPERVISOR_TOKEN"):
        return {}

    def _call():
        for slug in SLIM_SLUGS:
            try:
                info = _supervisor_get_json(f"/addons/{slug}/info").get("data", {})
            except urllib.error.HTTPError:
                continue  # not installed under this slug
            return {"slug": slug, "state": info.get("state", ""),
                    "ip": info.get("ip_address", ""), "port": info.get("ingress_port") or 8099}
        return {}

    try:
        return await asyncio.get_running_loop().run_in_executor(None, _call)
    except Exception as e:
        logger.warning(f"Slim lookup via Supervisor failed: {e}")
        return {}


@router.get("/legacy-import/sources")
async def legacy_import_sources() -> Dict[str, Any]:
    """Which old add-on configurations can be read without an upload."""
    from core.legacy_import import CHRISTOPHEHD_DEFAULT_FILE
    slim = await _find_slim_addon()
    return {
        "christophehd": {"available": os.path.isfile(CHRISTOPHEHD_DEFAULT_FILE),
                         "path": CHRISTOPHEHD_DEFAULT_FILE},
        "slim": {"installed": bool(slim), "available": slim.get("state") == "started",
                 "slug": slim.get("slug", "")},
    }


@router.post("/legacy-import/preview")
async def legacy_import_preview(request: Request, source: str = Form(""),
                                file: Optional[UploadFile] = File(None)) -> Dict[str, Any]:
    """Read an old device list and return the candidates; creates nothing.

    source = christophehd: /config/enoceanmqtt.devices
    source = slim: fetched from the running Slim add-on
    or an uploaded file (enoceanmqtt.devices, Slim devices.json or /api/devices)
    """
    import asyncio
    from core import legacy_import as li

    try:
        if file is not None:
            fmt, devices, skipped = li.detect_and_parse(await file.read())
        elif source == "christophehd":
            async with aiofiles.open(li.CHRISTOPHEHD_DEFAULT_FILE, "r") as f:
                text = await f.read()
            fmt = "christophehd"
            devices, skipped = li.parse_christophehd(text)
        elif source == "slim":
            slim = await _find_slim_addon()
            if slim.get("state") != "started" or not slim.get("ip"):
                raise HTTPException(status_code=409, detail="The Slim app is not running. Start it, then try again.")
            url = f"http://{slim['ip']}:{slim['port']}/api/devices"
            data = await asyncio.get_running_loop().run_in_executor(None, _supervisor_get_json, url)
            fmt = "slim"
            devices, skipped = li.parse_slim(data)
        else:
            raise HTTPException(status_code=400, detail="Choose a source or upload a file")
    except HTTPException:
        raise
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="File not found")
    except Exception as e:
        logger.warning(f"Legacy import preview failed: {e}")
        raise HTTPException(status_code=400, detail=f"Could not read the device list: {e}")

    li.annotate(devices, request.app.state.device_manager, getattr(request.app.state, "eep_manager", None))
    logger.info(f"Legacy import preview ({fmt}): {len(devices)} devices, {len(skipped)} skipped")
    return {"format": fmt, "devices": devices, "skipped": skipped}


def _scan_retained_discovery(mqtt_handler, seconds: float = 3.0) -> list:
    """The retained discovery configs of the old apps (`<prefix>/+/+/config`)
    and of this one (`<prefix>/+/enocean/+/config`), read with a short-lived
    client of its own so the main connection's subscriptions stay untouched."""
    import time
    import uuid
    import paho.mqtt.client as mqtt

    found = []
    dp = mqtt_handler.discovery_prefix
    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2,
                         client_id=f"enocean_legacy_scan_{uuid.uuid4().hex[:6]}")
    if mqtt_handler.username:
        client.username_pw_set(mqtt_handler.username, mqtt_handler.password)
    client.on_connect = lambda c, u, f, rc, props: c.subscribe(
        [(f"{dp}/+/+/config", 0), (f"{dp}/+/enocean/+/config", 0)])
    client.on_message = lambda c, u, m: found.append((m.topic, m.payload)) if m.retain else None
    client.connect(mqtt_handler.host, mqtt_handler.port, keepalive=30)
    client.loop_start()
    try:
        time.sleep(seconds)
    finally:
        client.loop_stop()
        client.disconnect()
    return found


async def _ha_ws(messages: list) -> list:
    """Send each message to Home Assistant's WebSocket API (through the
    Supervisor, needs homeassistant_api) and return the results in order.
    Raises if Home Assistant cannot be reached or a call fails."""
    import websockets
    token = os.getenv("SUPERVISOR_TOKEN", "")
    if not token:
        raise RuntimeError("no Supervisor token")
    results = []
    async with websockets.connect("ws://supervisor/core/websocket", max_size=None,
                                  open_timeout=10) as ws:
        await ws.recv()  # auth_required
        await ws.send(json.dumps({"type": "auth", "access_token": token}))
        if json.loads(await ws.recv()).get("type") != "auth_ok":
            raise RuntimeError("Home Assistant refused the Supervisor token")
        for i, msg in enumerate(messages, start=1):
            await ws.send(json.dumps(dict(msg, id=i)))
            while True:
                reply = json.loads(await ws.recv())
                if reply.get("id") == i and reply.get("type") == "result":
                    break
            if not reply.get("success"):
                raise RuntimeError(str((reply.get("error") or {}).get("message") or reply))
            results.append(reply.get("result"))
    return results


async def _mqtt_entity_ids() -> Dict[Tuple[str, str], str]:
    """(domain, unique_id) -> entity_id of every MQTT entity in Home Assistant.

    A unique_id is only unique within one domain: an entity that was once
    published as a sensor and later as a binary_sensor leaves two registry
    entries with the same unique_id, and only the one in the component the
    discovery config names is the live one.
    """
    (entries,) = await _ha_ws([{"type": "config/entity_registry/list"}])
    return {(e["entity_id"].split(".", 1)[0], e["unique_id"]): e["entity_id"]
            for e in entries
            if e.get("platform") == "mqtt" and e.get("unique_id") and e.get("entity_id")}


async def _find_old_entities(request: Request) -> Dict[str, Any]:
    import asyncio
    from core.legacy_import import match_old_entity, match_own_entity, pair_entities
    mqtt_handler = request.app.state.mqtt_handler
    device_manager = request.app.state.device_manager
    if not mqtt_handler or not mqtt_handler.is_connected:
        raise HTTPException(status_code=503, detail="MQTT not connected")
    # Only devices configured here: an old entity is removed only once its
    # device exists in this app.
    addresses = {d.address.strip().lower().replace("0x", "").zfill(8)
                 for d in device_manager.devices.values() if d.address}
    messages = await asyncio.get_running_loop().run_in_executor(
        None, _scan_retained_discovery, mqtt_handler)
    dp = mqtt_handler.discovery_prefix
    old = [h for h in (match_old_entity(t, p, dp, addresses) for t, p in messages) if h]
    own = [h for h in (match_own_entity(t, p, dp, addresses) for t, p in messages) if h]
    pair_entities(old, own)

    # Entity IDs live only in Home Assistant's registry. Without it the old
    # entities can still be removed, the IDs then have to be renamed by hand.
    registry = True
    try:
        ids = await _mqtt_entity_ids()
    except Exception as e:
        logger.warning(f"Legacy cleanup: entity registry not readable: {e}")
        ids, registry = {}, False
    for o in old:
        # A pair always shares the component (pair_entities), so both IDs
        # are looked up in the old entity's domain.
        o["old_entity_id"] = ids.get((o["component"], o["unique_id"]), "")
        o["new_entity_id"] = (ids.get((o["component"], o["new_unique_id"]), "")
                              if o["new_unique_id"] else "")
        # The new entity already took the ID in an earlier run, and the old
        # app came back as `<id>_2`. Renaming now would hand ours the suffix.
        if (o["new_entity_id"] and o["old_entity_id"]
                and re.fullmatch(re.escape(o["new_entity_id"]) + r"_\d+", o["old_entity_id"])):
            o["new_entity_id"], o["pair_note"] = "", "already"
    old.sort(key=lambda h: (h["address"], h["topic"]))
    return {"entities": old, "registry": registry}


@router.post("/legacy-import/old-entities")
async def legacy_old_entities(request: Request) -> Dict[str, Any]:
    """List the old add-ons' entities of devices that are configured here,
    each with the new entity that would take over its entity ID."""
    slim = await _find_slim_addon()
    found = await _find_old_entities(request)
    return dict(found, slim_running=slim.get("state") == "started")


@router.post("/legacy-import/old-entities/remove")
async def legacy_old_entities_remove(request: Request) -> Dict[str, Any]:
    """Clear the retained discovery config of the chosen old entities, then
    (`keep_ids`) give each paired new entity the old entity ID.

    Home Assistant removes an entity whose config is cleared; the device keeps
    every other entity. Only topics that still pass the same check as the
    listing are cleared, whatever the client sends. The old ID is free only
    once Home Assistant has dropped the old entity, so the rename waits for
    that.
    """
    import asyncio
    body = await request.json()
    wanted = set(body.get("topics") or [])
    keep_ids = bool(body.get("keep_ids"))
    slim = await _find_slim_addon()
    if slim.get("state") == "started":
        raise HTTPException(status_code=409, detail="Stop the Slim app first, it would publish its entities again.")
    found = await _find_old_entities(request)
    chosen = [o for o in found["entities"] if o["topic"] in wanted]
    allowed = {o["topic"] for o in found["entities"]}
    mqtt_handler = request.app.state.mqtt_handler
    for o in chosen:
        await mqtt_handler.publish(o["topic"], "", retain=True)
    logger.info(f"Legacy cleanup: cleared {len(chosen)} old discovery configs")

    renamed, rename_failed = [], []
    pairs = [o for o in chosen if keep_ids and o["old_entity_id"] and o["new_entity_id"]
             and o["old_entity_id"] != o["new_entity_id"]]
    if pairs:
        gone = {(o["component"], o["unique_id"]) for o in pairs}
        for _ in range(30):  # up to 15 s for Home Assistant to drop them
            try:
                ids = await _mqtt_entity_ids()
            except Exception as e:
                ids = {}
                logger.warning(f"Legacy cleanup: registry not readable: {e}")
            if ids and not gone & ids.keys():
                break
            await asyncio.sleep(0.5)
        for o in pairs:
            try:
                await _ha_ws([{"type": "config/entity_registry/update",
                               "entity_id": o["new_entity_id"],
                               "new_entity_id": o["old_entity_id"]}])
                renamed.append({"from": o["new_entity_id"], "to": o["old_entity_id"]})
            except Exception as e:
                rename_failed.append({"from": o["new_entity_id"], "to": o["old_entity_id"],
                                      "error": str(e)})
        logger.info(f"Legacy cleanup: renamed {len(renamed)} entities, {len(rename_failed)} failed")
    return {"removed": [o["topic"] for o in chosen], "refused": sorted(wanted - allowed),
            "renamed": renamed, "rename_failed": rename_failed}
