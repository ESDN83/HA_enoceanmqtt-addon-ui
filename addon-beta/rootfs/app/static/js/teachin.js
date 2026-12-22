// Extracted from templates/index.html. Classic script, no modules:
// the inline onclick handlers call these by bare name, so they must stay global.

// Teach-in state. It lives here with its only readers: the websocket and
// its timeout belong to startTeachIn/cancelTeachIn, the busy flag to
// testActuator.
let teachInSocket = null;
let teachInTimer = null;
let _testActuatorBusy = false;
// The last successful actuator teach-in, for "Save device".
let _lastActuatorTeachIn = null;

function showActuatorTeachIn() {
    // Cancel any running automatic teach-in first
    cancelTeachIn();
    hideManualEntry();
    hideRecomAdd();
    document.getElementById('actuator-teach-in-panel').style.display = 'block';
    syncTeachGuide();
    readBaseId();
}
function hideActuatorTeachIn() {
    document.getElementById('actuator-teach-in-panel').style.display = 'none';
    syncTeachGuide();
}
// The gateway chosen at the top of Add Device; "" = gateway 1 (ADR-0057).
function teachGateway() {
    const sel = document.getElementById('add-gateway');
    return sel ? sel.value : '';
}
// The choice is kept in a hidden input (teachGateway reads it); the radios
// show name, state and Base ID. A gateway that is not working cannot be picked.
async function loadTeachGateways() {
    const gws = await loadGatewayList();
    const sel = document.getElementById('add-gateway');
    const works = g => gatewayState(g) === 'ok';
    const keepOk = gws.some(g => g.name === sel.value && works(g));
    sel.value = keepOk ? sel.value : ((gws.find(works) || {}).name || '');
    document.getElementById('add-gateway-opts').innerHTML = gws.map(g => {
        const s = gatewayState(g), on = g.name === sel.value;
        return `<label class="u-opt${on ? ' u-on' : ''}${s === 'ok' ? '' : ' u-off'}">
            <input type="radio" name="add-gw" value="${escapeHtml(g.name)}"${on ? ' checked' : ''}${s === 'ok' ? '' : ' disabled'} onchange="setTeachGateway(this.value)">
            <span><b>${escapeHtml(g.name)}</b><small class="u-mut">${escapeHtml(stateWord(s))}${g.base_id ? ` <span class="u-mono">${escapeHtml(g.base_id)}</span>` : ''}</small></span></label>`;
    }).join('');
    syncTeachGuide();
}
function setTeachGateway(name) {
    document.getElementById('add-gateway').value = name;
    document.querySelectorAll('#add-gateway-opts .u-opt').forEach(l =>
        l.classList.toggle('u-on', l.querySelector('input').value === name));
    addGatewayChanged();
}
// Back to the start page: closes every way and the form, drops what was typed.
function teachHome() {
    cancelTeachIn();
    hideRecomAdd();
    document.getElementById('actuator-teach-in-panel').style.display = 'none';
    resetWizard();
}
// From the found-device page: teach it in again through the gateway that hears it best.
function teachRelearn(name) {
    teachHome();
    if (name) setTeachGateway(name);
    startTeachIn();
}
function addGatewayChanged() {
    // A running automatic teach-in answers through the gateway chosen at its start
    if (teachInSocket) startTeachIn();
    // An open manual entry follows, with a free sender ID of the new gateway
    if (document.getElementById('step-1').classList.contains('active') &&
        document.getElementById('step-2').classList.contains('active')) {
        presetDeviceGateway();
        if (document.querySelector('#device-form [name="sender_id"]').value.trim()) deviceGatewayChanged();
    }
    if (document.getElementById('actuator-teach-in-panel').style.display !== 'none') readBaseId();
}
async function readBaseId() {
    const input = document.getElementById('gateway-base-id');
    input.value = 'Reading...';
    try {
        const resp = await fetch(getApiUrl('/api/gateway/read-base-id?gateway=' + encodeURIComponent(teachGateway())), { method: 'POST' });
        const data = await resp.json();
        if (resp.ok && data.base_id) {
            input.value = data.base_id;
            await suggestNextSenderOffset();
            updateDerivedSenderId();
        } else {
            input.value = 'Error: ' + (data.detail || 'unknown');
        }
    } catch (e) {
        input.value = 'Error: ' + e.message;
    }
}
// Each actuator needs its OWN sender offset, reusing one offset for
// several actuators makes them respond to each other's commands. The
// field used to always start at 1, so every teach-in got the same
// Sender ID (#23). Pick the lowest offset not already used by a
// configured device instead.
async function suggestNextSenderOffset() {
    const offsetField = document.getElementById('sender-offset');
    const baseIdRaw = document.getElementById('gateway-base-id')?.value || '';
    if (!offsetField || !baseIdRaw.startsWith('0x')) return;
    const off = await freeSenderOffset(parseInt(baseIdRaw, 16));
    if (off !== null) offsetField.value = off;  // else keep the field
}
// Lowest offset 1..127 above `base` no configured device sends from; null
// when the device list cannot be read or the range is full.
async function freeSenderOffset(base) {
    const used = new Set();
    try {
        const resp = await fetch(getApiUrl('/api/devices'));
        if (!resp.ok) return null;
        const devices = await resp.json();
        (Array.isArray(devices) ? devices : Object.values(devices || {})).forEach(dev => {
            const sid = dev && dev.sender_id;
            if (!sid) return;
            const val = parseInt(String(sid).replace(/^0x/i, ''), 16);
            if (!isNaN(val)) {
                const off = val - base;
                if (off >= 1 && off <= 127) used.add(off);
            }
        });
    } catch (e) {
        return null;
    }
    for (let off = 1; off <= 127; off++) {
        if (!used.has(off)) return off;
    }
    return null;
}
// The GFVS teach-in is the only one with a repeat count, and the only one
// that locks the actuator's learn mode, so both the input and the warning
// belong to that option alone (#40). "Repeat Teach-In (30s)" is hidden for
// it: that button sends a sequence every two seconds for half a minute, and
// repeated GFVS rounds are what bricked an FJ62 for an hour in the field.
function toggleGfvsOptions(select) {
    const gfvs = select.value === 'cover_gfvs';
    const rounds = document.getElementById('gfvs-rounds-group');
    if (rounds) rounds.style.display = gfvs ? '' : 'none';
    const hint = document.getElementById('gfvs-hint');
    if (hint) hint.style.display = gfvs ? '' : 'none';
    // A room controller is one telegram per channel: a repeat would be learned
    // into the next channel once the dial moves on (ADR-0059).
    const climate = select.value === 'climate';
    const climateHint = document.getElementById('climate-hint');
    if (climateHint) climateHint.style.display = climate ? '' : 'none';
    const repeat = document.getElementById('btn-repeat-teach-in');
    if (repeat) repeat.style.display = gfvs || climate ? 'none' : '';
}
function teachInProtocol(actuatorType) {
    if (actuatorType === 'light') return 'A5-38-08 (Central Command)';
    if (actuatorType === 'cover_gfvs') return 'A5-3F-7F (Eltako GFVS)';
    if (actuatorType === 'climate') return 'A5-10-06';
    return 'F6 (Rocker)';
}
function teachInRounds() {
    const field = document.getElementById('gfvs-rounds');
    return Math.max(1, Math.min(10, parseInt(field && field.value, 10) || 1));
}
async function sendActuatorTeachIn() {
    const address = document.getElementById('actuator-address').value.trim();
    const offset = parseInt(document.getElementById('sender-offset').value) || 1;
    const actuatorType = document.getElementById('actuator-type-teach-in').value;
    const resultDiv = document.getElementById('actuator-teach-in-result');

    // An F4H12 has no radio address of its own, its sender ID stands in
    if (!address && actuatorType !== 'climate') {
        resultDiv.innerHTML = '<div class="alert alert-danger">Enter the actuator address</div>';
        resultDiv.style.display = 'block';
        return;
    }

    const proto = teachInProtocol(actuatorType);
    resultDiv.innerHTML = `<div class="alert alert-info"><i class="bi bi-hourglass-split"></i> ${t('teach_in.sending', 'Sending')} ${proto} teach-in...</div>`;
    resultDiv.style.display = 'block';

    try {
        const resp = await fetch(getApiUrl('/api/gateway/teach-in-actuator'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                destination: address || '0xFFFFFFFF', sender_offset: offset, gateway: teachGateway(),
                actuator_type: actuatorType, repeats: teachInRounds()
            })
        });
        const data = await resp.json();

        if (resp.ok) {
            resultDiv.innerHTML = `<div class="alert alert-success">
                <i class="bi bi-check-circle"></i> <strong>${t('teach_in.teach_in_sent', 'Teach-in sent!')}</strong> (${data.teach_type || proto})<br>
                ${t('teach_in.sender_id', 'Sender ID')}: <code>${data.sender_id}</code> → ${t('teach_in.destination', 'Destination')}: <code>${data.destination}</code><br>
                <small class="text-muted">${data.message}</small><br><br>
                <strong>${t('teach_in.next_step', 'Next')}:</strong> ${t('teach_in.next_step_desc', 'Use "Manual Entry" to add this device with sender ID')} <code>${data.sender_id}</code>
                ${t('teach_in.and_actuator_type', 'and actuator type')} <code>${actuatorType === 'cover_gfvs' ? 'cover' : actuatorType}</code>
                ${teachInSaveHtml(address || data.sender_id, data.sender_id, actuatorType)}
            </div>`;
        } else {
            resultDiv.innerHTML = `<div class="alert alert-danger"><i class="bi bi-x-circle"></i> ${data.detail || t('common.unknown_error', 'Unknown error')}</div>`;
        }
    } catch (e) {
        resultDiv.innerHTML = `<div class="alert alert-danger"><i class="bi bi-x-circle"></i> ${e.message}</div>`;
    }
}
// Remember a successful teach-in and offer to save it as a device. A GFVS
// teach-in is the second one of an existing cover: that cover gets Position
// control, no new device.
function teachInSaveHtml(address, senderId, actuatorType) {
    _lastActuatorTeachIn = { address, sender_id: senderId, actuator_type: actuatorType };
    if (actuatorType === 'cover_gfvs') {
        return `<br><small>${t('teach_in.gfvs_after', 'Now tick Position control on the existing cover device.')}</small>`;
    }
    return `<br><button class="btn btn-success btn-sm mt-2" onclick="saveActuatorAsDevice()"><i class="bi bi-plus-circle"></i> ${t('teach_in.save_device', 'Save device')}</button>`;
}
// Step 2, pre-filled from the teach-in just sent: the actuator learned
// this sender ID, and the address links its confirmations (forum post 82).
function saveActuatorAsDevice() {
    const a = _lastActuatorTeachIn;
    if (!a) return;
    const picked = (_catalogDevice && _catalogDevice.method === 'actuator') ? _catalogDevice : null;
    showManualEntry();
    prefillDeviceForm({
        address: a.address,
        sender_id: a.sender_id,
        actuator_type: a.actuator_type,
        eep: picked ? picked.eep : ({ light: 'A5-38-08', climate: 'A5-10-06' }[a.actuator_type] || 'F6-02-01'),
        manufacturer: picked ? picked.manufacturer : 'Eltako',
        model: picked ? (picked.models || [])[0] : '',
    });
}
async function sendRepeatTeachIn() {
    const address = document.getElementById('actuator-address').value.trim();
    const offset = parseInt(document.getElementById('sender-offset').value) || 1;
    const actuatorType = document.getElementById('actuator-type-teach-in').value;
    const resultDiv = document.getElementById('actuator-teach-in-result');
    const btn = document.getElementById('btn-repeat-teach-in');

    if (!address) {
        resultDiv.innerHTML = '<div class="alert alert-danger">Enter the actuator address</div>';
        resultDiv.style.display = 'block';
        return;
    }

    btn.disabled = true;
    btn.innerHTML = '<i class="bi bi-arrow-repeat spin"></i> Sending... (30s)';
    const proto = teachInProtocol(actuatorType);
    resultDiv.innerHTML = `<div class="alert alert-warning">
        <i class="bi bi-broadcast"></i> <strong>Sending ${proto} teach-in repeatedly for 30 seconds...</strong><br>
        Put the actuator in learn mode NOW! (Place it next to the USB300)
    </div>`;
    resultDiv.style.display = 'block';

    try {
        const resp = await fetch(getApiUrl('/api/gateway/teach-in-repeat'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                destination: address, sender_offset: offset, gateway: teachGateway(),
                actuator_type: actuatorType,
                duration_seconds: 30, interval_seconds: 5
            })
        });
        const data = await resp.json();

        if (resp.ok) {
            resultDiv.innerHTML = `<div class="alert alert-success">
                <i class="bi bi-check-circle"></i> <strong>${data.rounds_sent} teach-in rounds sent!</strong> (${data.teach_type})<br>
                Sender ID: <code>${data.sender_id}</code><br>
                <small>${data.message}</small>
                ${teachInSaveHtml(address, data.sender_id, actuatorType)}
            </div>`;
        } else {
            resultDiv.innerHTML = `<div class="alert alert-danger"><i class="bi bi-x-circle"></i> ${data.detail || 'Error'}</div>`;
        }
    } catch (e) {
        resultDiv.innerHTML = `<div class="alert alert-danger"><i class="bi bi-x-circle"></i> ${e.message}</div>`;
    } finally {
        btn.disabled = false;
        btn.innerHTML = '<i class="bi bi-arrow-repeat"></i> Repeat Teach-In (30s)';
    }
}
async function testActuator(deviceName, command) {
    // Debounce: prevent double-send from rapid clicks
    if (_testActuatorBusy) return;
    _testActuatorBusy = true;
    setTimeout(() => { _testActuatorBusy = false; }, 1500);

    const resultSpan = document.getElementById('test-actuator-result');
    resultSpan.innerHTML = '<span class="text-info"><i class="bi bi-hourglass-split"></i> Sending...</span>';

    try {
        const resp = await fetch(getApiUrl('/api/gateway/test-actuator'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ device_name: deviceName, command: command })
        });
        const data = await resp.json();

        if (resp.ok) {
            resultSpan.innerHTML = `<span class="text-success"><i class="bi bi-check-circle"></i> ${command} sent to ${escapeHtml(deviceName)}</span>`;
        } else {
            resultSpan.innerHTML = `<span class="text-danger"><i class="bi bi-x-circle"></i> ${data.detail || 'Error'}</span>`;
        }
    } catch (e) {
        resultSpan.innerHTML = `<span class="text-danger"><i class="bi bi-x-circle"></i> ${e.message}</span>`;
    }

    // Clear result after 5 seconds
    setTimeout(() => { resultSpan.innerHTML = ''; }, 5000);
}
function startTeachIn() {
    // Cancel any previous session first, otherwise a second start
    // orphans the old setInterval (its handle is overwritten and can no
    // longer be cleared). The orphan keeps firing every second once
    // `remaining` goes negative, spamming the timeout toast unstoppably.
    cancelTeachIn();
    hideManualEntry();

    // Start from a clean form. Previously the role dropdown kept
    // whatever was picked in an earlier session, so devices were
    // silently registered as the wrong type (#23).
    resetTeachInForm();

    // Auto-close actuator panel if open
    document.getElementById('actuator-teach-in-panel').style.display = 'none';

    const status = document.getElementById('teach-in-status');
    status.style.display = 'block';
    status.querySelector('.teach-in-indicator').style.display = '';
    document.getElementById('teach-in-error').style.display = 'none';
    syncTeachGuide();

    // Start 60-second countdown
    let remaining = 60;
    const countdownEl = document.getElementById('teach-in-countdown');
    countdownEl.textContent = `${remaining} s`;
    const via = document.getElementById('teach-in-via');
    via.textContent = multiGateway()
        ? t('teach.wait_via', 'All gateways listen, the answer goes through {name}.').replace('{name}', teachGateway()) : '';
    const timer = setInterval(() => {
        remaining--;
        countdownEl.textContent = `${remaining} s`;
        if (remaining <= 0) {
            // Stop THIS interval no matter what the shared handle points
            // at, so it can never keep firing.
            clearInterval(timer);
            if (teachInTimer === timer) teachInTimer = null;
            cancelTeachIn();
            showToast(t('teach_in.timeout', 'Teach-in timed out, no device detected'), 'warning');
        }
    }, 1000);
    teachInTimer = timer;

    // Connect to WebSocket
    teachInSocket = new WebSocket(getWsUrl('/api/gateway/teach-in?gateway=' + encodeURIComponent(teachGateway())));

    teachInSocket.onmessage = function(event) {
        const data = JSON.parse(event.data);
        if (data.type !== 'teach_in') return;

        applyTeachInData(data.data);

        // A UTE teach-in carries the NUMBER of channels (DB5), never a
        // channel index, so a 2-channel module cannot tell us "this
        // pairing is for output 2", and waiting for a follow-up
        // telegram would be pointless (#24). One teach-in binds the
        // whole module; the individual outputs are addressed by the
        // channel (IO) field in the commands. Tell the user that.
        const channels = parseInt(data.data.channels || 1, 10) || 1;
        finalizeTeachIn(channels, data.data.gateway);
        const heard = data.data.gateway, chosen = teachGateway();
        if (heard && chosen && heard !== chosen && data.data.response_sender) {
            showToast(t('teach_in.heard_elsewhere', 'Heard by {heard}, answered through {name}. If the device does not confirm, choose {heard} and teach it in again.')
                .replaceAll('{heard}', heard).replace('{name}', chosen), 'warning');
        }
    };

    teachInSocket.onerror = function() {
        cancelTeachIn();
        status.style.display = 'block';
        syncTeachGuide();
        // Its own element: writing the error into the waiting indicator
        // deleted the countdown, and the next Start Teach-In then failed.
        document.querySelector('#teach-in-status .teach-in-indicator').style.display = 'none';
        document.getElementById('teach-in-error').style.display = '';
    };
}
// Backwards-compatible alias (old name, same behaviour)
function resetTeachInForm() { resetDeviceForm(); }

// Pick a sensible role from the EEP instead of always guessing "cover".
// A NodOn SIN-2-2-01 (D2-01-12) is a relay, not a blind, defaulting
// every UTE device to cover silently mis-registered them (#23).
function roleFromEep(rorg, func) {
    const r = String(rorg || '').toUpperCase().replace('0X', '');
    const f = String(func || '').toUpperCase().padStart(2, '0');
    if (r === 'D2' && f === '05') return 'cover';   // blinds
    if (r === 'D2' && f === '01') return 'switch';  // relays / dimmers
    if (r === 'A5' && f === '38') return 'light';   // Eltako dimmers
    return '';                                      // sensor
}
// After saving channel 1 of a 2-channel module, actively offer to add
// the second channel with everything pre-filled, the passive hint in
// step 2 was easy to miss (#24).
function offerSecondChannel(saved) {
    showConfirmDialog(
        t('teach_in.second_channel_title', 'Add channel 2 now?'),
        t('teach_in.second_channel_body', 'This module has two outputs. Add a second device for channel 2 with the same address and sender ID? Everything will be pre-filled, you only confirm the name.'),
        t('teach_in.second_channel_btn', 'Add channel 2'),
        'btn-primary',
        () => {
            resetDeviceForm();
            // Back to the configure step
            const steps = document.querySelectorAll('.wizard-step');
            steps.forEach(s => s.classList.remove('active'));
            steps[1]?.classList.add('active');
            _teachFound = false;
            syncTeachGuide();
            const form = document.getElementById('device-form');
            const set = (name, value) => {
                const el = form.querySelector(`[name="${name}"]`);
                if (el) el.value = value ?? '';
            };
            set('name', (saved.name || '') + '-ch2');
            set('address', saved.address);
            set('rorg', saved.rorg);
            set('func', saved.func);
            set('type', saved.type);
            set('description', saved.description || '');
            set('room', saved.room || '');
            set('manufacturer', saved.manufacturer || '');
            set('model', saved.model || '');
            const roleField = form.querySelector('[name="actuator_type"]');
            if (roleField) {
                roleField.value = saved.actuator_type || 'switch';
                toggleSenderIdField(roleField);
            }
            // Same sender ID on purpose: D2 commands are addressed and
            // the module is bound to exactly this controller ID.
            set('sender_id', saved.sender_id || '');
            toggleChannelField(saved.rorg, saved.func);
            set('channel', '1');
        }
    );
}
// The result card above the form: what the teach-in found and, with several
// gateways, who heard it and how well (only what the data holds).
function renderFoundCard(d) {
    const el = document.getElementById('teach-found');
    if (!el) return;
    const eep = [d.rorg, d.func, d.type].filter(Boolean).join('-');
    const multi = multiGateway();
    const heard = multi ? heardList({ _heard: d._heard || d.heard || (d.gateway ? { [d.gateway]: [0, d.dbm] } : {}) }) : [];
    const chosen = teachGateway();
    const best = heard.length ? heard[0][0] : null;
    const row = (k, v) => `<dt>${escapeHtml(k)}</dt><dd>${v}</dd>`;
    const relearn = multi && d.response_sender && best && chosen && best !== chosen;
    el.innerHTML = `<div class="u-pad u-col" style="padding-top: 16px;">
        <dl class="u-dl">
            ${row(t('help.profile', 'Profile'), `<span class="u-mono">${escapeHtml(eep)}</span>`)}
            ${row(t('teach.found_addr', 'Address'), `<span class="u-mono">${escapeHtml(d.sender_id || '')}</span>`)}
            ${heard.length ? row(t('teach.found_heard', 'Heard by'), `<span class="u-bar" style="gap: 6px 20px;">${heard.map(([n, , dbm]) =>
                `<span class="u-sig"><i class="bi bi-reception-4" aria-hidden="true"></i><span>${escapeHtml(n)}</span><span class="u-num u-mut">${escapeHtml(_dbmText(dbm))}</span></span>`).join('')}</span>`) : ''}
            ${multi && d.response_sender && chosen ? row(t('teach.found_via', 'Taught in through'), escapeHtml(chosen)) : ''}
        </dl>
        ${relearn ? `<div class="u-note"><i class="bi bi-exclamation-triangle" aria-hidden="true"></i><div class="u-b">
            <p class="m-0">${escapeHtml(t('teach.found_relearn_note', '{best} hears the device better than {name}. If it does not react later, teach it in again through {best}.').replaceAll('{best}', best).replaceAll('{name}', chosen))}</p>
            <div class="u-bar"><button type="button" class="u-btn" data-gw="${escapeHtml(best)}" onclick="teachRelearn(this.dataset.gw)">${escapeHtml(t('teach.found_relearn', 'Teach in again through {best}').replaceAll('{best}', best))}</button></div>
        </div></div>` : ''}
    </div>`;
}
function applyTeachInData(d) {
    renderFoundCard(d);
    const set = (name, value, detected) => {
        const el = document.querySelector(`#device-form [name="${name}"]`);
        if (!el) return;
        el.value = value ?? '';
        markDetected(el, detected && value != null && value !== '');
    };

    set('address', d.sender_id, true);
    set('rorg', d.rorg, true);
    set('func', d.func, true);
    set('type', d.type, true);

    toggleChannelField(d.rorg, d.func);

    // Channel: 2-channel modules report which output to drive.
    const chField = document.querySelector('#device-form [name="channel"]');
    if (chField) {
        const ch = (d.channel !== undefined && d.channel !== null) ? d.channel : 0;
        chField.value = ch;
        markDetected(chField, d.channel !== undefined && d.channel !== null);
    }

    // Role derived from the EEP (not carried over from a previous run).
    const roleField = document.querySelector('#device-form [name="actuator_type"]');
    if (roleField) {
        const role = roleFromEep(d.rorg, d.func);
        roleField.value = role;
        toggleSenderIdField(roleField);
        markDetected(roleField, !!role);
    }

    // UTE and a valve's 4BS teach-in bind a specific Sender ID, the device
    // must use exactly it.
    if ((d.teach_method === 'UTE' || d.teach_method === '4BS') && d.response_sender) {
        const senderField = document.querySelector('#device-form [name="sender_id"]');
        if (senderField) {
            senderField.value = d.response_sender;
            markDetected(senderField, true);
            syncGatewayFromSender();
        }
    }
}
function finalizeTeachIn(channels, gateway) {
    cancelTeachIn();
    _teachFound = true;
    wizardNext();
    // With several gateways: which one heard it (ADR-0057)
    showToast(t('teach_in.detected', 'Device detected!') +
        (gateway ? ' ' + t('teach_in.heard_by', 'Heard by {name}.').replace('{name}', gateway) : ''), 'success');

    // Multi-channel module: one teach-in covers the whole module, so
    // point out that each output needs its own device entry.
    if ((parseInt(channels, 10) || 1) >= 2) {
        const banner = document.getElementById('multichannel-note');
        if (banner) banner.style.display = '';
    }
}
function cancelTeachIn() {
    if (teachInTimer) {
        clearInterval(teachInTimer);
        teachInTimer = null;
    }
    if (teachInSocket) {
        // A socket closed while still connecting fires onerror afterwards,
        // which showed a connection error for a teach-in already ended.
        teachInSocket.onerror = null;
        teachInSocket.onmessage = null;
        teachInSocket.close();
        teachInSocket = null;
    }
    document.getElementById('teach-in-status').style.display = 'none';
    syncTeachGuide();
}
function resetTeachInPage() {
    cancelTeachIn();
    hideRecomAdd();
    document.getElementById('actuator-teach-in-panel').style.display = 'none';
    _teachFound = false;
    document.getElementById('teach-found').innerHTML = '';
    // Editing shows this help folded, whatever the last visit left open
    document.querySelector('#teach-help-manual details')?.removeAttribute('open');
    // A device picked on an earlier visit would put its profile on the next actuator,
    // and the last actuator's address would end up on it
    _catalogDevice = null;
    document.getElementById('actuator-address').value = '';
    const search = document.getElementById('catalog-search');  // built by initTeachHelp on the first visit
    if (search) {
        search.value = '';
        document.getElementById('catalog-detail').innerHTML = '';
    }
    renderCatalogResults();
    initTeachHelp();
    loadTeachGateways();
    // Reset wizard to step 1
    document.querySelectorAll('.wizard-step').forEach((step, i) => {
        step.classList.toggle('active', i === 0);
    });
    syncTeachGuide();
}
// Mark a field as auto-detected so it's obvious which values came from
// the telegram and which were typed by hand (#23).
function markDetected(field, on) {
    if (!field) return;
    field.classList.toggle('field-detected', !!on);
    if (on) field.title = t('teach_in.detected_field', 'Detected from the teach-in telegram');
}
// Manual entry: show the channel picker as soon as the typed EEP is a
// D2-01 (teach-in and edit call toggleChannelField directly).
function onEepFieldInput() {
    const form = document.getElementById('device-form');
    if (!form) return;
    toggleChannelField(form.querySelector('[name="rorg"]')?.value,
                       form.querySelector('[name="func"]')?.value);
}
function showManualEntry() {
    // Start from a clean slate. Without this, a canceled edit left the
    // previous device's locked name and sender ID in the form (#29/#30).
    cancelTeachIn();
    hideActuatorTeachIn();
    hideRecomAdd();
    resetDeviceForm();
    presetDeviceGateway();
    // Below step 1, not instead of it: the gateway choice and the other
    // ways stay in view (ADR-0057)
    const form = document.getElementById('step-2');
    _teachFound = false;
    form.classList.add('active');
    syncTeachGuide();
    form.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
// Close a manual entry opened below step 1.
function hideManualEntry() {
    if (document.getElementById('step-1').classList.contains('active')) {
        document.getElementById('step-2').classList.remove('active');
        syncTeachGuide();
    }
}
// A new device's sender gateway starts as the one chosen on top.
function presetDeviceGateway() {
    const sel = document.getElementById('device-gateway');
    if (!sel) return;
    _fillGatewaySelect(sel);
    if (teachGateway()) sel.value = teachGateway();
    updateSenderGatewayHint();
}
// The last active step counts: manual entry shows step 2 below step 1.
function wizardNext() {
    const steps = document.querySelectorAll('.wizard-step');
    let currentIndex = -1;
    steps.forEach((step, index) => {
        if (step.classList.contains('active')) currentIndex = index;
    });
    if (currentIndex < steps.length - 1) {
        steps.forEach(step => step.classList.remove('active'));
        steps[currentIndex + 1].classList.add('active');
    }
    syncTeachGuide();
}
function wizardBack() {
    const steps = document.querySelectorAll('.wizard-step');
    let currentIndex = -1;
    steps.forEach((step, index) => {
        if (step.classList.contains('active')) currentIndex = index;
    });
    if (currentIndex > 0) {
        steps.forEach(step => step.classList.remove('active'));
        steps[currentIndex - 1].classList.add('active');
    }
    syncTeachGuide();
}
function resetWizard() {
    document.querySelectorAll('.wizard-step').forEach((step, index) => {
        step.classList.toggle('active', index === 0);
    });
    resetDeviceForm();
    _teachFound = false;
    syncTeachGuide();
}

// Add Device by QR code (Remote Commissioning, #67, ADR-0053). The label's
// security code goes to the app once and is cleared from the field at once.
function showRecomAdd() {
    cancelTeachIn();
    hideManualEntry();
    document.getElementById('actuator-teach-in-panel').style.display = 'none';
    document.getElementById('recom-add-result').textContent = '';
    document.getElementById('recom-add-panel').style.display = 'block';
    document.getElementById('recom-add-name').focus();
    syncTeachGuide();
}
function hideRecomAdd() {
    const panel = document.getElementById('recom-add-panel');
    if (panel) panel.style.display = 'none';
    const qr = document.getElementById('recom-add-qr');
    if (qr) qr.value = '';
    syncTeachGuide();
}
async function recomAdd() {
    const field = document.getElementById('recom-add-qr');
    const out = document.getElementById('recom-add-result');
    const btn = document.getElementById('recom-add-btn');
    const name = document.getElementById('recom-add-name').value.trim();
    const qr = (field.value || '').trim();
    field.value = '';
    if (!name || !qr) {
        out.textContent = t('recom_add.missing', 'Enter a name and the QR code text.');
        return;
    }
    out.textContent = t('recom.running', 'Pairing, this takes a few seconds...');
    btn.disabled = true;
    try {
        const resp = await fetch(getApiUrl('/api/gateway/recom-add'), {
            method: 'POST', headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({
                name, qr,
                actuator_type: document.getElementById('recom-add-role').value,
                room: document.getElementById('recom-add-room').value.trim(),
                gateway: teachGateway(),
            })
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) throw new Error(data.detail || resp.statusText);
        out.textContent = t('recom_add.done', 'Paired and added.') + ' ' + (data.steps || []).join(', ');
        showToast(t('recom_add.done', 'Paired and added.') + ' ' + name, 'success');
        document.getElementById('recom-add-name').value = '';
        document.getElementById('recom-add-room').value = '';
        if (typeof loadDevices === 'function') loadDevices();
    } catch (e) {
        out.textContent = t('recom.failed', 'Pairing failed') + ': ' + e.message;
    } finally {
        btn.disabled = false;
    }
}
