// Extracted from templates/index.html. Classic script, no modules:
// the inline onclick handlers call these by bare name, so they must stay global.

// Device list: the sort order is remembered per browser (#54). Display only:
// the stored device order, topics and discovery are untouched. Storage can be
// unavailable (private window, blocked site data), so every access is guarded
// and the defaults apply. An old saved cards/list choice is simply ignored.
const DEVICE_VIEW_KEY = 'enoceanmqtt.deviceView';
const DEVICE_SORTS = ['name', 'name_desc', 'last_seen', 'status', 'room'];
let _deviceView = { sort: 'name', problems: false, gateway: '' };
let _deviceListCache = [];
let _detailName = null;      // device whose details are open, null on the list
let _pendingDetail = null;   // open these details once the list is loaded

function _loadDeviceView() {
    try {
        const v = JSON.parse(localStorage.getItem(DEVICE_VIEW_KEY) || '{}');
        if (DEVICE_SORTS.includes(v.sort)) _deviceView.sort = v.sort;
    } catch (e) { /* defaults */ }
}

function _saveDeviceView() {
    try { localStorage.setItem(DEVICE_VIEW_KEY, JSON.stringify({ sort: _deviceView.sort })); } catch (e) { /* not kept */ }
}

function setDeviceSort(sort) {
    if (!DEVICE_SORTS.includes(sort)) return;
    _deviceView.sort = sort;
    _saveDeviceView();
    renderDevices();
}

function toggleDeviceProblems() {
    _deviceView.problems = !_deviceView.problems;
    renderDevices();
}

function setDeviceGatewayFilter(name) {
    _deviceView.gateway = name;
    renderDevices();
}

// Natural, case-insensitive: garage_2 before garage_10.
function _byName(a, b) {
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
}

// Offline first (that is what needs attention), then never heard from, then
// the rest; by name within each.
function _statusRank(d) {
    if (d._available === false) return 0;
    if (!d._last_seen) return 1;
    return 2;
}

function _sortedDevices(devices) {
    const list = devices.slice();
    switch (_deviceView.sort) {
        case 'name_desc':
            return list.sort((a, b) => _byName(b, a));
        case 'last_seen':
            // Most recent first, never seen last.
            return list.sort((a, b) => (b._last_seen || '').localeCompare(a._last_seen || '') || _byName(a, b));
        case 'status':
            return list.sort((a, b) => _statusRank(a) - _statusRank(b) || _byName(a, b));
        default:   // name, and room sorts by name inside each room
            return list.sort(_byName);
    }
}

function _relativeTime(iso) {
    if (!iso) return t('devices.never_seen', 'never');
    const then = new Date(iso);
    if (isNaN(then)) return '';
    const sec = Math.round((then - Date.now()) / 1000);
    const steps = [[60, 'second'], [3600, 'minute'], [86400, 'hour'], [Infinity, 'day']];
    const div = { second: 1, minute: 60, hour: 3600, day: 86400 };
    for (const [limit, unit] of steps) {
        if (Math.abs(sec) < limit) {
            try {
                return new Intl.RelativeTimeFormat(currentLang, { numeric: 'auto' }).format(Math.round(sec / div[unit]), unit);
            } catch (e) {
                return then.toLocaleString();
            }
        }
    }
    return then.toLocaleString();
}

function _statusBadge(d) {
    if (d._available === false) {
        return `<span class="badge bg-danger">${t('devices.status_offline', 'Offline')}</span>`;
    }
    if (d._state) return `<span class="badge bg-success-subtle text-success-emphasis">${escapeHtml(String(d._state))}</span>`;
    return '';
}

function _searchText(device) {
    return [device.name, device.address, `${device.rorg}-${device.func}-${device.type}`,
        device.actuator_type, device.room, device.description, device.model, device.sender_id
    ].filter(Boolean).join(' ').toLowerCase();
}

// The name is user text, so it never goes into an onclick attribute. An
// apostrophe ("Volet d'entrée") used to end the JS string and kill the whole
// handler, which left the device with no way to be edited or deleted at all
// (#36). Handlers are attached with addEventListener and take the name from
// the closure. See ADR-0009.

// Two-channel modules (D2-01-11, D2-01-12) are one device per output with the
// same address, profile and sender ID (ADR-0005). The wizard offers the second
// channel right after a teach-in, but a module that was added by hand, imported
// from another app or converted from a sensor has only one. ADR-0048.
const DEVICE_NAME_MAX = 64;
// Not the description: on a two-channel module it names the channel's entity,
// so a copy gave both switches the same name in Home Assistant. Without one the
// new channel is named after its device name until it is given its own.
const _CHANNEL_CLONE_FIELDS = ['address', 'rorg', 'func', 'type', 'sender_id',
    'room', 'manufacturer', 'model', 'actuator_type', 'invert', 'availability_timeout'];

function _sameEep(a, b) {
    const eep = d => `${d.rorg}-${d.func}-${d.type}`.toUpperCase().replace(/0X/g, '');
    return eep(a) === eep(b);
}

// The channel (0 or 1) that is still missing for this device's module, or null
// when it is not a two-channel module or both channels are configured.
function _missingChannel(device, devices) {
    if (!isTwoChannelEep(device.rorg, device.func, device.type)) return null;
    const addr = String(device.address || '').toUpperCase();
    const used = new Set((devices || [])
        .filter(d => String(d.address || '').toUpperCase() === addr && _sameEep(d, device))
        .map(d => (parseInt(d.channel || 0, 10) === 1 ? 1 : 0)));
    if (used.size !== 1) return null;
    return used.has(0) ? 1 : 0;
}

// "<name> CH1" / "<name> CH2". A channel suffix the source name already has
// (" CH1", "-ch2") is replaced, not stacked. Longer than DEVICE_NAME_MAX: the
// end of the name is cut so the suffix always fits.
function channelCloneName(name, channel) {
    const suffix = ` CH${channel + 1}`;
    const base = Array.from(String(name || '').trim().replace(/[\s_-]*ch\s*[12]$/i, ''));
    const room = DEVICE_NAME_MAX - suffix.length;
    return (base.length > room ? base.slice(0, room).join('').trimEnd() : base.join('')) + suffix;
}

function cloneMissingChannel(device, channel) {
    const name = channelCloneName(device.name, channel);
    const n = channel + 1;
    showConfirmDialog(
        t('device.clone_channel_title', 'Add channel {n}?').replace('{n}', n),
        // Function replacements: a "$&" or "$'" in a device name is text here,
        // not a replacement pattern.
        escapeHtml(t('device.clone_channel_body',
            'A device "{name}" is created for channel {n} of this module, with the same address, profile, sender ID and settings. You can rename it afterwards.'))
            .replace('{name}', () => `<strong>${escapeHtml(name)}</strong>`).replace('{n}', () => n),
        t('device.clone_channel', 'Add channel {n}').replace('{n}', n),
        'btn-primary',
        async () => {
            const payload = { name, channel };
            _CHANNEL_CLONE_FIELDS.forEach(k => { if (device[k] !== undefined && device[k] !== null) payload[k] = device[k]; });
            try {
                const response = await fetch(getApiUrl('/api/devices'), {
                    method: 'POST',
                    headers: {'Content-Type': 'application/json'},
                    body: JSON.stringify(payload)
                });
                if (!response.ok) {
                    let msg = t('device.save_failed', 'Failed to save device');
                    try { msg = apiErrorText((await response.json()).detail, msg); } catch (e) { /* keep */ }
                    throw new Error(msg);
                }
                showToast(t('device.clone_channel_done', 'Channel {n} added').replace('{n}', n), 'success');
                if (_detailName) _pendingDetail = _detailName;   // stay on the details
                loadDevices();
            } catch (error) {
                showToast(error.message, 'danger');
            }
        }
    );
}

function _cloneChannelButton(channel) {
    if (channel === null) return '';
    const label = escapeHtml(t('device.clone_channel', 'Add channel {n}').replace('{n}', channel + 1));
    return `<button type="button" class="u-btn" data-action="clone-channel" data-channel="${channel}"><i class="bi bi-copy" aria-hidden="true"></i> ${label}</button>`;
}

// What is wrong with the way a device sends, or null. Only with several
// gateways: with one, the list shows no gateway at all. 'none' = no gateway
// to send through.
function _sendProblem(d) {
    if (!multiGateway() || !d.sender_id) return null;
    const g = (_gatewayList || []).find(g => g.name === sendGatewayOf(d));
    if (!g) return 'none';
    const s = gatewayState(g);
    return s === 'ok' ? null : s;
}

// A device needs a look when its availability watchdog fired or when it sends
// through a gateway that is down, silent, or missing.
function _hasProblem(d) { return d._available === false || !!_sendProblem(d); }

function _sendProblemText(p) {
    return { none: t('devices.gw_none', 'No gateway'), bad: t('devices.gw_offline', 'Gateway offline'),
             warn: t('devices.gw_no_answer', 'Gateway not answering') }[p];
}

// State column: the problem first, then the last reading or state.
function _stateCellHtml(d) {
    const p = _sendProblem(d);
    if (p) return `<span class="u-st">${stateIcon(p === 'none' ? 'bad' : p)}${escapeHtml(_sendProblemText(p))}</span>`;
    if (d._available === false) return `<span class="u-st">${stateIcon('bad')}${escapeHtml(t('devices.status_offline', 'Offline'))}</span>`;
    const v = d._value || d._state;
    return v ? escapeHtml(String(v)) : '<span class="u-mut">-</span>';
}

function _deviceRow(d, showRoom) {
    const multi = multiGateway();
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'u-dev device-col';
    row.dataset.search = _searchText(d);
    const sub = [[d.manufacturer, d.model].filter(Boolean).join(' '),
        `${d.rorg}-${d.func}-${d.type}`, showRoom ? d.room : ''].filter(Boolean).join(', ');
    const heard = heardList(d);
    const rec = !multi ? escapeHtml(_relativeTime(d._last_seen))
        : heard.length
            ? `<span class="u-sig"><i class="bi bi-reception-4" aria-hidden="true"></i><span>${escapeHtml(heard[0][0])}</span><span class="u-num u-mut">${escapeHtml(_dbmText(heard[0][2]))}</span></span>`
              + (heard.length > 1 ? ` <small class="u-mut u-dt">+${heard.length - 1}</small>` : '')
            : '<span class="u-mut">-</span>';
    const p = _sendProblem(d);
    const snd = !d.sender_id ? `<span class="u-mut">${escapeHtml(t('devices.receive_only', 'receive only'))}</span>`
        : p === 'none' ? '<span class="u-mut">-</span>'
        : p ? `<span class="u-st">${stateIcon(p)}${escapeHtml(sendGatewayOf(d))}</span>`
        : escapeHtml(sendGatewayOf(d) || '');
    row.innerHTML = `
        <span class="u-nm"><b>${escapeHtml(d.name)}</b><small class="u-mut">${escapeHtml(sub)}</small></span>
        <span class="u-sta u-st">${_stateCellHtml(d)}</span>
        ${multi ? `<span class="u-snd">${snd}</span>` : ''}
        <span class="u-rec">${rec}</span>
        ${multi ? `<span class="u-when u-mut u-num">${escapeHtml(_relativeTime(d._last_seen))}</span>` : ''}`;
    row.addEventListener('click', () => showDeviceDetail(d.name));
    return row;
}

function _deviceListHead() {
    const multi = multiGateway();
    const h = document.createElement('div');
    h.className = 'u-dev u-h';
    h.innerHTML = `<span>${t('devices.col_device', 'Device')}</span><span>${t('devices.col_state', 'State')}</span>`
        + (multi ? `<span>${t('device.send_gateway', 'Sends through')}</span>` : '')
        + `<span>${multi ? t('device.reception', 'Reception') : t('devices.col_last_seen', 'Last seen')}</span>`
        + (multi ? `<span class="u-when">${t('devices.col_last_seen', 'Last seen')}</span>` : '');
    return h;
}

function _showDeviceList() {
    _detailName = null;
    document.getElementById('devices-list-view').style.display = '';
    document.getElementById('device-detail').style.display = 'none';
    if (currentPage === 'devices') setTop(PAGE_TITLES.devices);
}

function _passesFilters(d) {
    if (_deviceView.problems && !_hasProblem(d)) return false;
    const gw = _deviceView.gateway;
    return !gw || sendGatewayOf(d) === gw || heardList(d).some(h => h[0] === gw);
}

function renderDevices() {
    const container = document.getElementById('device-list');
    if (!container) return;
    _showDeviceList();
    const multi = multiGateway();
    // The gateway filter exists only with several gateways; a stale choice
    // (gateway removed from the options) is dropped.
    const gwSel = document.getElementById('device-gateway-filter');
    if (!multi || !(_gatewayList || []).some(g => g.name === _deviceView.gateway)) _deviceView.gateway = '';
    gwSel.style.display = multi ? '' : 'none';
    if (multi) {
        gwSel.innerHTML = `<option value="">${escapeHtml(t('teach_in.gateway', 'Gateway'))}</option>`
            + _gatewayList.map(g => `<option value="${escapeHtml(g.name)}">${escapeHtml(g.name)}</option>`).join('');
        gwSel.value = _deviceView.gateway;
    }
    document.getElementById('device-sort').value = _deviceView.sort;
    const problems = _deviceListCache.filter(_hasProblem).length;
    const chip = document.getElementById('device-problems');
    chip.classList.toggle('u-on', _deviceView.problems);
    chip.setAttribute('aria-pressed', String(_deviceView.problems));
    document.getElementById('device-problems-count').textContent = problems || '';
    container.classList.toggle('u-one', !multi);
    container.innerHTML = '';
    if (_deviceListCache.length === 0) {
        container.innerHTML = `<p class="u-mut u-pad pt-3">${t('devices.empty', 'Add your first device')} <a href="#" onclick="navigateTo('teach-in'); return false;">${t('nav.add_device', 'Add Device')}</a></p>`;
        return;
    }
    const devices = _sortedDevices(_deviceListCache).filter(_passesFilters);
    if (devices.length === 0) {
        container.innerHTML = `<p class="u-mut u-pad pt-3">${t('devices.no_match', 'No device matches.')}</p>`;
        return;
    }
    container.appendChild(_deviceListHead());

    // Room: one group per room, by name, devices without a room last (#54).
    let groups = [[null, devices]];
    if (_deviceView.sort === 'room') {
        const byRoom = new Map();
        devices.forEach(d => {
            const room = (d.room || '').trim();
            if (!byRoom.has(room)) byRoom.set(room, []);
            byRoom.get(room).push(d);
        });
        const rooms = [...byRoom.keys()].filter(r => r)
            .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
        if (byRoom.has('')) rooms.push('');
        groups = rooms.map(r => [r, byRoom.get(r)]);
    }
    groups.forEach(([room, members], i) => {
        const g = room === null ? null : String(i);
        if (g !== null) {
            const head = document.createElement('div');
            head.className = 'u-grp device-group';
            head.dataset.group = g;
            head.textContent = room || t('devices.no_room', 'No room');
            container.appendChild(head);
        }
        members.forEach(d => {
            const row = _deviceRow(d, room === null);
            if (g !== null) row.dataset.group = g;
            container.appendChild(row);
        });
    });

    // Re-apply search filter if query is active
    if (document.getElementById('device-search').value) filterDevices();
}

// Several gateways (ADR-0057). Every gateway receives every device; the app
// keeps when and how well each one heard it (_heard). Sending goes through
// the gateway whose Base ID range holds the sender ID; only a sender in no
// range (a chip ID, say) goes through the gateway chosen on the device.
let _gatewayList = null;  // null until loaded
async function loadGatewayList() {
    try {
        const resp = await fetch(getApiUrl('/api/gateway/info'));
        _gatewayList = (await resp.json()).gateways || [];
    } catch (e) { _gatewayList = []; }
    return _gatewayList;
}
function multiGateway() { return (_gatewayList || []).length > 1; }
function gatewayOfSender(senderId) {
    const sid = parseInt(String(senderId || '').replace(/^0x/i, ''), 16);
    if (isNaN(sid)) return null;
    const g = (_gatewayList || []).find(g => g.range_base_id &&
        sid - parseInt(g.range_base_id, 16) >= 0 && sid - parseInt(g.range_base_id, 16) <= 127);
    return g ? g.name : null;
}
// The gateway a device's commands go through, as the backend routes them.
function sendGatewayOf(device) {
    if (!device.sender_id) return null;
    const names = (_gatewayList || []).map(g => g.name);
    return gatewayOfSender(device.sender_id)
        || (names.includes(device.gateway) ? device.gateway : names[0]);
}
// [[name, epoch, dBm]] of the current gateways that heard the device, best first.
function heardList(device) {
    const heard = device._heard || {};
    return (_gatewayList || []).filter(g => heard[g.name])
        .map(g => [g.name, heard[g.name][0], heard[g.name][1]])
        .sort((a, b) => (b[2] || -999) - (a[2] || -999));
}
function _dbmText(dbm) { return dbm ? `${dbm} dBm` : t('device.no_rssi', 'no signal value'); }
// One line for the device card: sending gateway and reception per gateway.
function gatewayLineHtml(device) {
    if (!multiGateway()) return '';
    const line = html => `<p class="card-text mb-0"><small class="text-muted">${html}</small></p>`;
    const send = sendGatewayOf(device);
    const heard = heardList(device);
    return (send ? line(`<i class="bi bi-send"></i> ${escapeHtml(t('device.send_gateway', 'Sends through'))} ${escapeHtml(send)}`) : '') +
        line(`<i class="bi bi-reception-4"></i> ` + (heard.length
            ? heard.map(([n, , dbm]) => `<span class="text-nowrap">${escapeHtml(n)} ${escapeHtml(_dbmText(dbm))}</span>`).join(' · ')
            : escapeHtml(t('device.not_heard', 'reception not known yet'))));
}
// Table cell: sending gateway, then reception per gateway, best first.
function gatewayCellHtml(device) {
    const send = sendGatewayOf(device);
    const heard = heardList(device);
    const icon = '<i class="bi bi-reception-4"></i> ';
    return (send ? `<span class="text-nowrap"><i class="bi bi-send"></i> ${escapeHtml(send)}</span><br>` : '') +
        (heard.length ? heard.map(([n, , dbm], i) => `<span class="text-nowrap">${i ? '' : icon}${escapeHtml(n)} ${escapeHtml(_dbmText(dbm))}</span>`).join('<br>')
                      : icon + escapeHtml(t('device.not_heard', 'reception not known yet')));
}
// Rows for the device details table.
function gatewayRowsHtml(device) {
    if (!multiGateway()) return '';
    const send = sendGatewayOf(device);
    const heard = heardList(device);
    const rows = heard.length
        ? heard.map(([n, ep, dbm]) => `${escapeHtml(n)}: ${escapeHtml(_dbmText(dbm))}, ${escapeHtml(_relativeTime(new Date(ep * 1000).toISOString()))}`).join('<br>')
        : escapeHtml(t('device.not_heard', 'reception not known yet'));
    return (send ? `<tr><th>${t('device.send_gateway', 'Sends through')}</th><td>${escapeHtml(send)}</td></tr>` : '') +
        `<tr><th>${t('device.reception', 'Reception')}</th><td>${rows}</td></tr>`;
}
function _formEditing() { return !!document.getElementById('device-form')?.dataset.editMode; }
function _fillGatewaySelect(sel) {
    if (sel.options.length !== (_gatewayList || []).length) {
        sel.innerHTML = (_gatewayList || []).map(g => `<option value="${escapeHtml(g.name)}">${escapeHtml(g.name)}</option>`).join('');
    }
}
// The form's sender gateway select follows a sender ID in a range: that is
// the gateway the commands take whatever is chosen.
async function syncGatewayFromSender() {
    if (_gatewayList === null) await loadGatewayList();
    const sel = document.getElementById('device-gateway');
    const derived = gatewayOfSender(document.querySelector('#device-form [name="sender_id"]')?.value.trim());
    if (sel && derived) { _fillGatewaySelect(sel); sel.value = derived; }
    updateSenderGatewayHint();
}
async function updateSenderGatewayHint() {
    const hint = document.getElementById('sender-gateway-hint');
    const input = document.querySelector('#device-form [name="sender_id"]');
    const sel = document.getElementById('device-gateway');
    const move = document.getElementById('sender-move-btn');
    if (!hint || !input || !sel) return;
    if (_gatewayList === null) await loadGatewayList();
    const multi = multiGateway();
    document.getElementById('device-gateway-row').style.display = multi ? '' : 'none';
    move.style.display = 'none';
    hint.textContent = '';
    if (!multi) return;
    _fillGatewaySelect(sel);
    if (!sel.value) sel.value = _gatewayList[0].name;
    const sid = input.value.trim();
    const derived = gatewayOfSender(sid);
    if (!sid) {
        move.textContent = t('device.gateway_free_sender', 'Free sender ID of {name}').replace('{name}', sel.value);
        move.style.display = '';
    } else if (derived && derived !== sel.value) {
        hint.textContent = t('device.gateway_mismatch', 'The sender ID belongs to {sender}: commands go through {sender}. To use {name}, give the device a sender ID of {name} and teach it in again.')
            .replaceAll('{sender}', derived).replaceAll('{name}', sel.value);
        move.textContent = t('device.gateway_new_sender', 'New sender ID of {name}').replace('{name}', sel.value);
        move.style.display = '';
    } else if (derived) {
        hint.textContent = t('device.gateway_ok', 'The sender ID lies in the range of this gateway.');
    } else {
        hint.textContent = t('device.gateway_fallback', 'The sender ID lies in no gateway\'s range: commands go through the gateway chosen here.');
    }
}
// New device: a gateway change brings a free sender ID of it. Editing: only
// the hint, since a new sender needs a new teach-in.
async function deviceGatewayChanged() {
    const input = document.querySelector('#device-form [name="sender_id"]');
    const derived = gatewayOfSender(input.value.trim());
    if (!_formEditing() && (!input.value.trim() || derived)) await assignSenderFromGateway();
    updateSenderGatewayHint();
}
async function assignSenderFromGateway() {
    const name = document.getElementById('device-gateway').value;
    const g = (_gatewayList || []).find(g => g.name === name);
    if (!g) return;
    if (!g.range_base_id) {
        showToast(t('device.gateway_no_base', 'The Base ID of {name} is not known yet: connect it once.').replace('{name}', g.name), 'warning');
        return;
    }
    const base = parseInt(g.range_base_id, 16);
    const off = await freeSenderOffset(base);
    if (off === null) return;
    document.querySelector('#device-form [name="sender_id"]').value = '0x' + (base + off).toString(16).toUpperCase().padStart(8, '0');
    updateSenderGatewayHint();
}
async function loadDevices() {
    try {
        await loadGatewayList();
        const response = await fetch(getApiUrl('/api/devices?include=state'));
        _deviceListCache = await response.json();
        renderDevices();
        if (_pendingDetail && currentPage === 'devices') {
            const n = _pendingDetail;
            _pendingDetail = null;
            showDeviceDetail(n);
        }
    } catch (error) {
        showToast(t('devices.load_failed', 'Failed to load devices'), 'danger');
    }
}

_loadDeviceView();

function updateDerivedSenderId() {
    const baseId = document.getElementById('gateway-base-id').value;
    const offset = parseInt(document.getElementById('sender-offset').value) || 1;
    const output = document.getElementById('derived-sender-id');
    if (baseId && baseId.startsWith('0x')) {
        const base = parseInt(baseId, 16);
        const sender = base + offset;
        output.value = '0x' + sender.toString(16).toUpperCase().padStart(8, '0');
    }
}
// Full reset of the device wizard form. MUST clear the edit state too:
// a canceled edit used to leave the previous device's name (locked
// read-only) and sender ID in the form, so the next manual entry
// silently inherited them (#29, #30).
function resetDeviceForm() {
    const note = document.getElementById('multichannel-note');
    if (note) note.style.display = 'none';
    const form = document.getElementById('device-form');
    if (!form) return;
    form.reset();
    delete form.dataset.editMode;
    // The identity snapshot belongs to the edit that is being abandoned. Left
    // behind it would make the next entry compare against a stranger, which is
    // the same class of bug as the name and sender ID that used to survive a
    // canceled edit (#29, #30).
    delete form.dataset.identityBefore;
    const nameField = form.querySelector('[name="name"]');
    if (nameField) nameField.readOnly = false;
    form.querySelectorAll('.field-detected').forEach(el => {
        el.classList.remove('field-detected');
        el.removeAttribute('title');
    });
    const roleField = form.querySelector('[name="actuator_type"]');
    if (roleField) {
        roleField.value = '';
        toggleSenderIdField(roleField);   // back to sensor: hides sender, resets invert
    }
    const channelGroup = document.getElementById('channel-group');
    if (channelGroup) channelGroup.style.display = 'none';
    // form.reset() restores the markup default (1440), so only the visibility
    // of the interval field has to follow the now-unticked checkbox.
    toggleAvailabilityField();
    const submitBtn = form.querySelector('button[type="submit"]');
    if (submitBtn) submitBtn.textContent = t('teach_in.add_device', 'Add Device');
    const heading = document.querySelector('#step-2 h4');
    if (heading) heading.textContent = t('teach_in.step2', 'Step 2: Configure Device');
}
// The interval only means anything once the watchdog is switched on, so it
// stays hidden until then (#37). Deliberately not tied to the device role: an
// actuator is a poor candidate, since it only transmits when it is switched,
// but a D2-01 module does report unsolicited on every physical toggle, so
// hiding the option for actuators would take a legitimate case away.
function toggleAvailabilityField() {
    const cb = document.getElementById('availability-watch');
    const group = document.getElementById('availability-timeout-group');
    const field = document.getElementById('availability-timeout');
    if (!cb || !group || !field) return;
    // Greyed out rather than hidden. The first person to use this asked where
    // the time was entered, because a field that only appears after ticking a
    // box cannot be found by anyone who does not already know it is there.
    // Disabled keeps it visible and explains itself, and a disabled input is
    // left out of FormData anyway, which is harmless here because saveDevice
    // reads the value from the element and decides by the checkbox.
    field.disabled = !cb.checked;
    group.classList.toggle('opacity-50', !cb.checked);
}
// Channel picker only makes sense for multi-channel D2-01 modules.
function toggleChannelField(rorg, func) {
    const group = document.getElementById('channel-group');
    if (!group) return;
    const r = String(rorg || '').toUpperCase().replace('0X', '');
    const f = String(func || '').toUpperCase().padStart(2, '0');
    group.style.display = (r === 'D2' && f === '01') ? '' : 'none';
    syncFormSections();
}
// A form section with no visible field (cover settings on a sensor) hides
// with its heading.
function syncFormSections() {
    document.querySelectorAll('#device-form [data-auto-section]').forEach(sec => {
        sec.style.display = [...sec.querySelectorAll('.u-g > *')].some(c => c.style.display !== 'none') ? '' : 'none';
    });
}
// 2-channel EEPs: one physical module, two independently switchable
// outputs (matches _multichannel_eeps in the backend).
function isTwoChannelEep(rorg, func, type) {
    const r = String(rorg || '').toUpperCase().replace('0X', '');
    const f = String(func || '').toUpperCase().padStart(2, '0');
    const ty = String(type || '').toUpperCase().padStart(2, '0');
    return r === 'D2' && f === '01' && (ty === '11' || ty === '12');
}
// A radiator valve (A5-20-01, -04, -06) stays a sensor in the role dropdown but is
// answered from a sender ID of the gateway, set at teach-in (ADR-0029).
function isValveForm() {
    const v = n => ((document.querySelector(`#device-form [name="${n}"]`) || {}).value || '').toUpperCase().replace('0X', '');
    return v('rorg') === 'A5' && v('func').padStart(2, '0') === '20' && ['01', '04', '06'].includes(v('type').padStart(2, '0'));
}

function toggleSenderIdField(select) {
    const senderGroup = document.getElementById('sender-id-group');
    const valve = isValveForm();
    if (senderGroup) {
        senderGroup.style.display = (select.value || valve) ? '' : 'none';
        updateSenderGatewayHint();
        // Clear sender_id when switching back to sensor
        if (!select.value && !valve) {
            const input = senderGroup.querySelector('input[name="sender_id"]');
            if (input) input.value = '';
        }
    }
    // Invert applies to covers (Open/Close direction), to switches
    // (ON/OFF meaning of Eltako status reports, which rocker side
    // means ON depends on how the actuator was taught in), and to sensors,
    // where it swaps on/off of every binary sensor (ADR-0023).
    const invertGroup = document.getElementById('invert-group');
    if (invertGroup) {
        const showInvert = !select.value || select.value === 'cover' || select.value === 'switch';
        invertGroup.style.display = showInvert ? '' : 'none';
        if (!showInvert) {
            const cb = invertGroup.querySelector('input[name="invert"]');
            if (cb) cb.checked = false;
        }
        const label = invertGroup.querySelector('.form-check-label');
        if (label) {
            label.textContent = !select.value
                ? t('teach_in.invert_label_sensor', 'Invert binary sensors (on/off swapped)')
                : select.value === 'switch'
                ? t('teach_in.invert_label_switch', 'Invert reported state (ON/OFF swapped)')
                : t('teach_in.invert_label', 'Reverse direction (Open/Close inverted)');
        }
    }
    // The travel time only means something for a cover: it is what turns an
    // Eltako shutter's "ran 3.0 s up" report into a position (#39).
    const travelGroup = document.getElementById('travel-time-group');
    if (travelGroup) {
        const showTravel = select.value === 'cover';
        travelGroup.style.display = showTravel ? '' : 'none';
        if (!showTravel) {
            const input = travelGroup.querySelector('input[name="travel_time"]');
            if (input) input.value = '';
        }
    }
    const climateGroup = document.getElementById('temperature-entity-group');
    if (climateGroup) {
        const climate = select.value === 'climate';
        climateGroup.style.display = climate ? '' : 'none';
        const input = climateGroup.querySelector('input');
        input.required = climate;
        if (!climate) input.value = '';
        const eep = ['rorg', 'func', 'type'].map(n => document.querySelector(`#device-form [name="${n}"]`));
        if (climate && eep.every(el => !el.value)) ['A5', '10', '06'].forEach((v, i) => { eep[i].value = v; });
    }
    // The press duration is a cover setting too: some shutter receivers only
    // travel on a long press (Flextron ALADIN, ADR-0019).
    const pressGroup = document.getElementById('press-time-group');
    if (pressGroup) {
        const showPress = select.value === 'cover';
        pressGroup.style.display = showPress ? '' : 'none';
        if (!showPress) {
            const input = pressGroup.querySelector('input[name="press_time"]');
            if (input) input.value = '';
        }
    }
    // Same for driving to a position, which is a cover-only command path and
    // needs the GFVS teach-in behind it (#40).
    const posGroup = document.getElementById('position-control-group');
    if (posGroup) {
        const showPos = select.value === 'cover';
        posGroup.style.display = showPos ? '' : 'none';
        if (!showPos) {
            const cb = posGroup.querySelector('input[name="position_control"]');
            if (cb) cb.checked = false;
        }
    }
    syncFormSections();
}
// The fields that say WHICH physical module this entry is. Changing one does
// not reconfigure anything over the air: the module keeps whatever it was
// taught, and the entry simply stops describing it (#35).
const IDENTITY_FIELDS = [
    ['address', 'device.field_address', 'Address'],
    ['rorg', 'device.field_rorg', 'RORG'],
    ['func', 'device.field_func', 'FUNC'],
    ['type', 'device.field_type', 'TYPE'],
    ['sender_id', 'device.field_sender_id', 'Sender ID'],
];

// Collect every change that deserves a warning before saving an edit: the
// rename (which re-homes the MQTT topics) and any identity field. One list,
// because two stacked Bootstrap modals do not work, and because the user
// wants to see everything they are about to change at once.
function collectRiskyChanges(device, editMode, form) {
    const changes = [];
    if (!editMode) return changes;
    if (device.name && device.name !== editMode) {
        changes.push({ label: t('device.field_name', 'Name'), from: editMode, to: device.name });
    }
    let before;
    try {
        before = JSON.parse(form.dataset.identityBefore || 'null');
    } catch (err) {
        before = null;
    }
    if (!before) return changes;   // opened without a snapshot: warn on the rename only
    for (const [key, i18nKey, fallback] of IDENTITY_FIELDS) {
        const from = String(before[key] ?? '');
        const to = String(device[key] ?? '');
        if (from !== to) changes.push({ label: t(i18nKey, fallback), from, to, identity: true });
    }
    return changes;
}

async function saveDevice(e) {
    e.preventDefault();
    const form = e.target;
    const formData = new FormData(form);
    const device = Object.fromEntries(formData);
    // Checkboxes are absent from FormData when unchecked; send an
    // explicit boolean so unchecking "invert" is persisted too.
    const invertCb = form.querySelector('input[name="invert"]');
    device.invert = !!(invertCb && invertCb.checked);
    // An empty travel time field means "no position", which the backend
    // stores as 0. Sending "" instead would fail validation.
    device.travel_time = Math.max(0, parseInt(device.travel_time, 10) || 0);
    device.press_time = Math.min(5000, Math.max(0, parseInt(device.press_time, 10) || 0));
    const posCb = form.querySelector('input[name="position_control"]');
    device.position_control = !!(posCb && posCb.checked);
    // The watchdog is one number on the wire: minutes, 0 meaning never. The
    // checkbox only decides whether the number is sent at all, so unticking it
    // has to reach the backend as 0 rather than as a missing field (#37).
    const watchCb = form.querySelector('input[name="availability_watch"]');
    const timeoutField = form.querySelector('input[name="availability_timeout"]');
    device.availability_timeout = (watchCb && watchCb.checked)
        ? Math.max(1, parseInt(timeoutField && timeoutField.value, 10) || 1)
        : 0;
    delete device.availability_watch;
    const editMode = form.dataset.editMode;

    // Warn before a rename (the device name is the primary key and the MQTT
    // topic base, so renaming re-homes its topics/object_id; the HA entity
    // survives because its unique_id is name-independent) and before any
    // identity change (#35).
    const changes = collectRiskyChanges(device, editMode, form);
    if (changes.length) {
        const identity = changes.some(c => c.identity);
        const list = '<ul class="mb-2">' + changes.map(c =>
            '<li>' + escapeHtml(c.label) + ': <code>' + escapeHtml(c.from || '(empty)') +
            '</code> → <code>' + escapeHtml(c.to || '(empty)') + '</code></li>').join('') + '</ul>';
        showConfirmDialog(
            identity
                ? t('device.identity_title', 'Change device identity?')
                : t('device.rename_title', 'Rename device?'),
            list + (identity
                ? t('device.identity_body', 'These fields identify the physical module. Changing them does not reconfigure the device over the air. It keeps whatever it was taught in with. The entry will only match again after you teach the module in anew, and existing Home Assistant entities are replaced.')
                : t('device.rename_body', 'This changes the device\'s MQTT topics and entity object_id') + ' ' +
                  t('device.rename_hint', 'The Home Assistant entity is kept; only its topics change. Rename?')),
            identity ? t('device.identity_btn', 'Change anyway') : t('device.rename_btn', 'Rename'),
            'btn-warning',
            () => performSaveDevice(device, editMode, form)
        );
        return;
    }

    // Sender-ID collision check for broadcast-driven (non-D2) actuators:
    // Eltako devices each need their OWN sender ID, otherwise they react
    // to each other's commands (#29). D2 channel devices intentionally
    // share one sender (addressed commands), so they are exempt.
    const isD2 = String(device.rorg || '').toUpperCase().replace('0X', '') === 'D2';
    if (!editMode && device.actuator_type && device.sender_id && !isD2) {
        try {
            const resp = await fetch(getApiUrl('/api/devices'));
            if (resp.ok) {
                const all = await resp.json();
                const list = Array.isArray(all) ? all : Object.values(all || {});
                const clash = list.find(d => d.sender_id && device.sender_id &&
                    d.sender_id.toLowerCase() === device.sender_id.toLowerCase() &&
                    d.name !== device.name);
                if (clash) {
                    showConfirmDialog(
                        t('device.sender_clash_title', 'Sender ID already in use'),
                        t('device.sender_clash_body', 'This Sender ID is already used by') + ' "' + escapeHtml(clash.name) + '". ' +
                        t('device.sender_clash_hint', 'Eltako-style actuators each need their own Sender ID, otherwise both react to the same commands. Save anyway?'),
                        t('device.sender_clash_btn', 'Save anyway'),
                        'btn-warning',
                        () => performSaveDevice(device, editMode, form)
                    );
                    return;
                }
            }
        } catch (err) { /* best effort, fall through to save */ }
    }

    await performSaveDevice(device, editMode, form);
}
async function performSaveDevice(device, editMode, form) {
    try {
        let response;
        if (editMode) {
            // Update existing device
            response = await fetch(getApiUrl(`/api/devices/${encodeURIComponent(editMode)}`), {
                method: 'PUT',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify(device)
            });
        } else {
            // Create new device
            response = await fetch(getApiUrl('/api/devices'), {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify(device)
            });
        }

        if (!response.ok) {
            let errorMsg = t('device.save_failed', 'Failed to save device');
            try {
                const error = await response.json();
                errorMsg = apiErrorText(error.detail, errorMsg);
            } catch (parseError) {
                errorMsg = `Server error: ${response.status} ${response.statusText}`;
            }
            throw new Error(errorMsg);
        }

        // Clear edit mode and reset form state
        delete form.dataset.editMode;
        document.querySelector('#device-form [name="name"]').readOnly = false;
        const submitBtn = form.querySelector('button[type="submit"]');
        if (submitBtn) submitBtn.textContent = t('teach_in.add_device', 'Add Device');
        const heading = document.querySelector('#step-2 h4');
        if (heading) heading.textContent = t('teach_in.step2', 'Step 2: Configure Device');

        if (editMode) {
            // After editing, go back to devices page
            showToast(t('device.updated', 'Device updated successfully'), 'success');
            navigateTo('devices');
        } else {
            // After adding new device, show success screen
            wizardNext();
            showToast(t('device.saved', 'Device saved successfully'), 'success');
            // 2-channel module and this was channel 1? Offer channel 2
            // right away with everything pre-filled (#24).
            if (isTwoChannelEep(device.rorg, device.func, device.type)
                    && parseInt(device.channel || 0, 10) === 0) {
                offerSecondChannel(device);
            }
        }
        loadDevices();
    } catch (error) {
        showToast(error.message, 'danger');
    }
}
// Cancel or back while editing: to the details of the device, which
// navigateTo('devices') opens once the list is loaded.
function cancelDeviceEdit() {
    const name = document.getElementById('device-form')?.dataset.editMode;
    resetDeviceForm();
    if (name) _pendingDetail = name;
    navigateTo('devices');
}

async function editDevice(name) {
    try {
        // encodeURIComponent, or a name containing '/' or '#' produces a URL
        // that never reaches this route and the device becomes uneditable (#36).
        const response = await fetch(getApiUrl(`/api/devices/${encodeURIComponent(name)}`));
        if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
        const device = await response.json();

        // Navigate to teach-in page
        navigateTo('teach-in');

        // The form belongs to the device list here: menu entry, title and back
        // button say so (the rest of the add page is hidden by CSS meanwhile).
        markNav('devices');
        setTop(t('device.edit_title', 'Edit device: {name}').replace('{name}', device.name), cancelDeviceEdit);

        // Go directly to step-2 (form) regardless of current wizard state
        document.querySelectorAll('.wizard-step').forEach((step, index) => {
            step.classList.toggle('active', index === 1);
        });

        // Fill in form fields
        document.querySelector('#device-form [name="name"]').value = device.name;
        document.querySelector('#device-form [name="address"]').value = device.address;
        document.querySelector('#device-form [name="rorg"]').value = device.rorg;
        document.querySelector('#device-form [name="func"]').value = device.func;
        document.querySelector('#device-form [name="type"]').value = device.type;
        document.querySelector('#device-form [name="description"]').value = device.description || '';
        document.querySelector('#device-form [name="room"]').value = device.room || '';
        document.querySelector('#device-form [name="actuator_type"]').value = device.actuator_type || '';
        document.querySelector('#device-form [name="manufacturer"]').value = device.manufacturer || '';
        document.querySelector('#device-form [name="model"]').value = device.model || '';
        // Reuse the role dropdown's own rules for which extra fields
        // are visible. This block used to carry its own copy that only
        // showed "invert" for covers, so editing a switch never
        // offered "Invert reported state".
        toggleSenderIdField(document.querySelector('#device-form [name="actuator_type"]'));
        // Fill the values after the toggle, which clears what it hides.
        document.querySelector('#device-form [name="sender_id"]').value = device.sender_id || '';
        const invertCb = document.querySelector('#device-form [name="invert"]');
        if (invertCb) invertCb.checked = !!device.invert;
        const travelField = document.querySelector('#device-form [name="travel_time"]');
        if (travelField) travelField.value = device.travel_time || '';
        document.querySelector('#device-form [name="temperature_entity"]').value = device.temperature_entity || '';
        const pressField = document.querySelector('#device-form [name="press_time"]');
        if (pressField) pressField.value = device.press_time || '';
        const posCb = document.querySelector('#device-form [name="position_control"]');
        if (posCb) posCb.checked = !!device.position_control;

        // Availability watchdog: a stored 0 means off, anything else is the
        // number of minutes (#37).
        const watchTimeout = parseInt(device.availability_timeout, 10) || 0;
        const watchCb = document.getElementById('availability-watch');
        const timeoutField = document.getElementById('availability-timeout');
        if (watchCb) watchCb.checked = watchTimeout > 0;
        if (timeoutField && watchTimeout > 0) timeoutField.value = watchTimeout;
        toggleAvailabilityField();

        // Channel (2-channel D2-01 modules)
        const chField = document.querySelector('#device-form [name="channel"]');
        if (chField) chField.value = String(device.channel || 0);
        toggleChannelField(device.rorg, device.func);

        // Mark as edit mode
        const form = document.getElementById('device-form');
        form.dataset.editMode = name;
        document.getElementById('device-edit-title').textContent = t('device.edit_title', 'Edit device: {name}').replace('{name}', device.name);
        document.getElementById('device-edit-back').textContent = device.name;
        // After editMode: the gateway as stored, a sender in a range wins
        if (_gatewayList === null) await loadGatewayList();
        const gwSel = document.getElementById('device-gateway');
        _fillGatewaySelect(gwSel);
        gwSel.value = device.gateway || (_gatewayList[0] || {}).name || '';
        syncGatewayFromSender();
        // Snapshot the identity fields as they were loaded, so saveDevice can
        // tell what the user actually changed and warn about it (#35).
        form.dataset.identityBefore = JSON.stringify({
            address: device.address ?? '',
            rorg: device.rorg ?? '',
            func: device.func ?? '',
            type: device.type ?? '',
            sender_id: device.sender_id ?? '',
        });

        // Change button text. The name is editable in edit mode too
        // (rename is supported); saveDevice warns before an actual
        // rename since it changes the MQTT topics.
        const submitBtn = form.querySelector('button[type="submit"]');
        if (submitBtn) submitBtn.textContent = t('device.save', 'Save Device');
        document.querySelector('#device-form [name="name"]').readOnly = false;

        // Update heading
        const heading = document.querySelector('#step-2 h4');
        if (heading) heading.textContent = t('device.edit', 'Edit Device');

    } catch (error) {
        showToast(t('device.load_failed', 'Failed to load device'), 'danger');
    }
}
// The configured MQTT topic prefix, read once and kept. Falls back to the
// add-on default if the call fails, which is still closer than a wrong guess.
let _mqttPrefix = null;
async function getMqttPrefix() {
    if (_mqttPrefix) return _mqttPrefix;
    try {
        const response = await fetch(getApiUrl('/api/system/mqtt-config'));
        if (response.ok) {
            const data = await response.json();
            _mqttPrefix = (data.mqtt && data.mqtt.prefix) || null;
        }
    } catch (error) {
        console.error('getMqttPrefix failed', error);
    }
    return _mqttPrefix || 'enoceanmqtt';
}

// "Funk" card, several gateways only: the gateway the commands go through and
// what each gateway heard of the device.
function _radioCardHtml(device) {
    const send = sendGatewayOf(device);
    const heard = device._heard || {};
    const rows = (_gatewayList || []).map(g => {
        const h = heard[g.name];
        const s = gatewayState(g);
        const note = s === 'ok' ? '' : ` <small class="u-mut">${escapeHtml(s === 'bad' ? t('devices.gw_offline_short', 'offline') : t('devices.gw_no_answer_short', 'no answer'))}</small>`;
        return `<tr>
            <th scope="row"><span class="u-bar" style="gap: 6px;">${escapeHtml(g.name)}${send === g.name ? ` <span class="u-tag">${escapeHtml(t('devices.tag_sends', 'sends'))}</span>` : ''}${note}</span></th>
            <td>${h ? `<span class="u-sig${s === 'ok' ? '' : ' u-old'}"><i class="bi bi-reception-4" aria-hidden="true"></i><span class="u-num">${escapeHtml(_dbmText(h[1]))}</span></span>` : `<span class="u-mut">${escapeHtml(t('devices.never_heard', 'never heard'))}</span>`}</td>
            <td class="u-num" style="text-align: right;">${h ? escapeHtml(_relativeTime(new Date(h[0] * 1000).toISOString())) : ''}</td>
        </tr>`;
    }).join('');
    const intro = device.sender_id && send
        ? `<p><strong style="font-weight: 500;">${escapeHtml(t('device.send_gateway', 'Sends through'))} ${escapeHtml(send)}.</strong> <span class="u-mut">${escapeHtml(gatewayOfSender(device.sender_id)
            ? t('device.gateway_ok', 'The sender ID lies in the range of this gateway.')
            : t('device.gateway_fallback', 'The sender ID lies in no gateway\'s range: commands go through the gateway chosen here.'))}</span></p>`
        : `<p class="u-mut">${escapeHtml(t('devices.receive_only', 'receive only'))}</p>`;
    return `<section class="u-card" style="order: 2;">
        <header><h3 class="h5 m-0">${t('devices.radio', 'Radio')}</h3></header>
        <div class="u-pad" style="padding-bottom: 10px;">${intro}</div>
        <table class="u-t"><thead><tr>
            <th scope="col" style="width: 44%;">${t('device.reception', 'Reception')}</th>
            <th scope="col" style="width: 30%;">${t('devices.signal', 'Signal')}</th>
            <th scope="col" style="width: 26%; text-align: right;">${t('devices.col_last_seen', 'Last seen')}</th>
        </tr></thead><tbody>${rows}</tbody></table>
    </section>`;
}

// Back from the details to the list (desktop link and phone bar).
function showDeviceList() {
    _pendingDetail = null;
    _showDeviceList();
    window.scrollTo(0, 0);
}

async function showDeviceDetail(name) {
    try {
        const response = await fetch(getApiUrl(`/api/devices/${encodeURIComponent(name)}`));
        if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
        const device = await response.json();

        // Fetch recent telegrams for this device
        let telegrams = [];
        try {
            const tRes = await fetch(getApiUrl(`/api/gateway/recent-telegrams?limit=100`));
            const allTelegrams = await tRes.json();
            telegrams = allTelegrams.filter(t =>
                t.device_name === name || t.sender_id === device.address
            ).slice(0, 20);
        } catch (e) { /* ignore */ }

        // The topics shown here used to be hardcoded to "enocean/", while the
        // default prefix is "enoceanmqtt" and it is configurable on top of
        // that. Anyone looking for their state topic was sent to one that does
        // not exist.
        const prefix = await getMqttPrefix();
        if (_gatewayList === null) await loadGatewayList();

        // The full list decides whether the other channel of a two-channel
        // module is still missing (ADR-0048) and has the last state and
        // reading, which the single-device call does not.
        let missingChannel = null;
        let listed = {};
        try {
            const lRes = await fetch(getApiUrl('/api/devices?include=state'));
            if (lRes.ok) {
                const all = await lRes.json();
                listed = all.find(d => d.name === device.name) || {};
                if (isTwoChannelEep(device.rorg, device.func, device.type)) missingChannel = _missingChannel(device, all);
            }
        } catch (e) { /* no button, no state */ }

        const nameJs = escapeHtml(JSON.stringify(device.name));
        const canSend = !!device.sender_id;
        const current = listed._value || listed._state;
        const editLabel = t('device.edit', 'Edit Device');

        const accSummary = (icon, title, note) => `<summary><i class="bi bi-${icon} u-ch" aria-hidden="true"></i><b>${title}</b>${note}</summary>`;
        const mqttAcc = `<details class="u-acc">${accSummary('chevron-right', t('device.mqtt_topics', 'MQTT Topics'), `<span class="u-mut u-mono">${escapeHtml(prefix)}/…</span>`)}
            <div class="u-bd"><small class="u-mono">
                <code>${escapeHtml(prefix)}/${escapeHtml(device.name)}/state</code><br>
                ${canSend ? `<code>${escapeHtml(prefix)}/${escapeHtml(device.name)}/set</code>` : ''}
            </small></div></details>`;
        const recomAcc = device.rorg === 'D2' && canSend ? `<details class="u-acc">${accSummary('chevron-right', t('recom.title', 'Pair with QR code'), '<span></span>')}
            <div class="u-bd">
                <p class="u-hint">${t('recom.hint', 'For actuators paired by their QR label, e.g. OPUS BRiDGE: enter the text of the QR code. The app writes its sender ID into the device; wall switches the device has learned stay. Use the transceiver\'s Base ID as sender ID. Confirmed on OPUS 563.010 and 563.076.')}</p>
                <div class="input-group">
                    <input type="password" class="form-control" id="recom-qr" autocomplete="off" placeholder="30S...+1P...+10Z00+11Z...">
                    <button type="button" class="btn btn-primary" onclick="recomPair(${nameJs})">${t('recom.pair', 'Pair')}</button>
                </div>
                <div id="recom-result" class="small"></div>
            </div></details>` : '';
        const secureAcc = ['D2', 'A5'].includes(device.rorg) && canSend ? `<details class="u-acc">${accSummary('chevron-right', t('secure.title', 'Encrypted sending'), '<span></span>')}
            <div class="u-bd">
                <p class="u-hint">${t('secure.hint', 'Only for devices that require encrypted commands. Put the device into pairing mode, then send the key. From then on every command addressed to it is encrypted, and a device that did not take the key ignores them: then press Stop. Not confirmed on a real device.')}</p>
                <div class="input-group">
                    <select class="form-select" id="secure-parts" aria-label="${escapeHtml(t('secure.title', 'Encrypted sending'))}">
                        <option value="3">${t('secure.three', '3 telegrams, addressed')}</option>
                        <option value="2">${t('secure.two', '2 telegrams, broadcast')}</option>
                    </select>
                    <button type="button" class="btn btn-primary" onclick="secureTeachIn(${nameJs})">${t('secure.send', 'Send key')}</button>
                    <button type="button" class="btn btn-outline-secondary" onclick="secureStop(${nameJs})">${t('secure.stop', 'Stop')}</button>
                </div>
                <div id="secure-result" class="small"></div>
            </div></details>` : '';

        const testButtons = !device.actuator_type ? '' : device.actuator_type === 'climate' ? `
            <button type="button" class="u-btn" data-test-command="SEND"><i class="bi bi-broadcast"></i> ${t('device.send_now', 'Send now')}</button>` : device.actuator_type === 'cover' ? `
            <button type="button" class="u-btn" data-test-command="OPEN"><i class="bi bi-arrow-up"></i> ${t('device.open', 'Open')}</button>
            <button type="button" class="u-btn" data-test-command="STOP"><i class="bi bi-stop-fill"></i> ${t('device.stop', 'Stop')}</button>
            <button type="button" class="u-btn" data-test-command="CLOSE"><i class="bi bi-arrow-down"></i> ${t('device.close', 'Close')}</button>` : `
            <button type="button" class="u-btn" data-test-command="ON"><i class="bi bi-power"></i> ${t('device.test_on', 'Test ON')}</button>
            <button type="button" class="u-btn" data-test-command="OFF"><i class="bi bi-power"></i> ${t('device.test_off', 'Test OFF')}</button>`;

        const prop = (label, value) => value ? `<dt>${label}</dt><dd>${value}</dd>` : '';
        const container = document.getElementById('device-detail');
        container.innerHTML = `
            <div class="u-bar">
                <a href="#" class="u-dt" style="width: 100%;" onclick="showDeviceList(); return false;">${t('device.back', 'Back to Devices')}</a>
                <h2 class="u-title u-dt flex-grow-1">${escapeHtml(device.name)}</h2>
                <span class="flex-grow-1 u-ph"></span>
                <button type="button" class="u-btn u-pri" data-action="edit"><i class="bi bi-pencil"></i> ${editLabel}</button>
                ${_cloneChannelButton(missingChannel)}
                <button type="button" class="u-btn u-del" data-action="delete"><i class="bi bi-trash"></i> ${t('device.delete', 'Delete')}</button>
            </div>
            <div class="u-two u-sw">
                <div class="u-col">
                    ${multiGateway() ? _radioCardHtml(device) : ''}
                    <section class="u-card" style="order: 4;">${mqttAcc}${secureAcc}${recomAcc}</section>
                    <section class="u-card" style="order: 5;">
                        <header>
                            <h3 class="h5 m-0">${t('device.recent_telegrams', 'Recent Telegrams for')} ${escapeHtml(device.name)}</h3>
                            <small class="u-mut u-sp">${telegrams.length} ${t('device.telegrams_count', 'telegram(s)')}</small>
                        </header>
                        <div class="u-pad" style="max-height: 400px; overflow-y: auto;">
                        ${telegrams.length === 0
                            ? `<p class="u-mut">${t('device.no_telegrams', 'No telegrams received from this device yet')}</p>`
                            : `<div class="table-responsive"><table class="table table-sm">
                                <thead><tr><th>${t('telegram.time', 'Time')}</th><th>${t('telegram.rorg', 'RORG')}</th><th>${t('telegram.data', 'Data')}</th><th>${t('telegram.dbm', 'dBm')}</th>${multiGateway() ? `<th>${t('teach_in.gateway', 'Gateway')}</th>` : ''}<th>${t('telegram.teach_in', 'Teach-In')}</th></tr></thead>
                                <tbody>
                                    ${telegrams.map(tg => `
                                        <tr>
                                            <td><small>${new Date(tg.timestamp).toLocaleTimeString()}</small></td>
                                            <td><span class="badge bg-secondary">${escapeHtml(tg.rorg)}</span></td>
                                            <td><code>${escapeHtml(tg.data || '-')}</code></td>
                                            <td class="text-nowrap">${tg.dbm ? escapeHtml(String(tg.dbm)): '-'}</td>
                                            ${multiGateway() ? `<td>${escapeHtml(tg.gateway || '')}</td>` : ''}
                                            <td>${tg.is_teach_in ? '<span class="badge bg-warning">Yes</span>' : '-'}</td>
                                        </tr>
                                    `).join('')}
                                </tbody>
                            </table></div>`
                        }
                        </div>
                    </section>
                </div>
                <div class="u-col">
                    <section class="u-card" style="order: 1;">
                        <header><h3 class="h5 m-0">${t('device.state_test', 'State and test')}</h3></header>
                        <div class="u-pad" style="display: flex; flex-direction: column; gap: 14px;">
                            <p style="font-size: 24px; line-height: 1.2; margin: 0;">${current ? escapeHtml(String(current)) : `<span class="u-mut">${escapeHtml(t('device.no_state', 'No state known yet'))}</span>`}</p>
                            <small class="u-mut">${t('devices.col_last_seen', 'Last seen')}: ${escapeHtml(_relativeTime(listed._last_seen))}</small>
                            ${device.actuator_type ? `
                            <span class="u-lab">${t('device.actuator_test', 'Actuator Test')}</span>
                            <div class="u-bar">${testButtons}<span id="test-actuator-result" class="small"></span></div>
                            <p class="u-hint">${t('device.actuator_hint', 'Send F6 rocker commands directly to test if teach-in was successful.')}</p>` : ''}
                        </div>
                    </section>
                    <section class="u-card" style="order: 3;">
                        <header><h3 class="h5 m-0">${t('device.properties', 'Properties')}</h3></header>
                        <div class="u-pad"><dl class="u-dl">
                            ${prop(t('device.room', 'Room'), escapeHtml(device.room || ''))}
                            ${prop(t('device.description', 'Description'), escapeHtml(device.description || ''))}
                            ${prop(t('device.device_role', 'Device Role'), escapeHtml(device.actuator_type || ''))}
                            ${prop(t('device.eep_profile', 'EEP Profile'), `<span class="u-mono">${escapeHtml(device.rorg)}-${escapeHtml(device.func)}-${escapeHtml(device.type)}</span>`)}
                            ${prop(t('device.address', 'Address'), `<span class="u-mono">${escapeHtml(device.address)}</span>`)}
                            ${prop(t('device.sender_id', 'Sender ID'), device.sender_id ? `<span class="u-mono">${escapeHtml(device.sender_id)}</span>` : '')}
                            ${prop(t('device.manufacturer', 'Manufacturer'), escapeHtml(device.manufacturer || ''))}
                            ${prop(t('device.model', 'Model'), escapeHtml(device.model || ''))}
                        </dl></div>
                    </section>
                </div>
            </div>`;
        // Same reason as the list rows: the name stays out of the markup and
        // is carried by the closure instead (#36).
        container.querySelector('[data-action="edit"]').addEventListener('click', () => editDevice(device.name));
        container.querySelector('[data-action="delete"]').addEventListener('click', () => deleteDevice(device.name));
        container.querySelector('[data-action="clone-channel"]')?.addEventListener('click',
            () => cloneMissingChannel(device, missingChannel));
        container.querySelectorAll('[data-test-command]').forEach(btn =>
            btn.addEventListener('click', () => testActuator(device.name, btn.dataset.testCommand)));

        _detailName = device.name;
        document.getElementById('devices-list-view').style.display = 'none';
        container.style.display = '';
        setTop(device.name, showDeviceList);
        window.scrollTo(0, 0);
    } catch (error) {
        showToast(t('device.details_failed', 'Failed to load device details'), 'danger');
    }
}
async function deleteDevice(name) {
    if (!confirm(`${t('devices.delete_confirm', 'Delete device')} "${name}"?`)) return;

    try {
        // The response was never checked, so a failed delete still reported
        // success while the device stayed in the list. That is what made #36
        // look unfixable from the UI.
        const response = await fetch(getApiUrl(`/api/devices/${encodeURIComponent(name)}`), {method: 'DELETE'});
        if (!response.ok) {
            let detail = `${response.status} ${response.statusText}`;
            try { detail = (await response.json()).detail || detail; } catch (e) { /* keep status */ }
            throw new Error(detail);
        }
        loadDevices();
        showToast(t('devices.deleted', 'Device deleted'), 'success');
    } catch (error) {
        showToast(`${t('devices.delete_failed', 'Failed to delete device')}: ${error.message}`, 'danger');
    }
}
function getDeviceClassOptions(component, selected) {
    const classes = {
        'binary_sensor': ['', 'battery', 'cold', 'door', 'garage_door', 'gas', 'heat', 'moisture', 'motion', 'moving', 'occupancy', 'opening', 'plug', 'power', 'problem', 'safety', 'smoke', 'sound', 'vibration', 'window'],
        'sensor': ['', 'battery', 'current', 'energy', 'humidity', 'illuminance', 'power', 'pressure', 'signal_strength', 'temperature', 'timestamp', 'voltage'],
        'cover': ['', 'awning', 'blind', 'curtain', 'garage', 'gate', 'shade', 'shutter', 'window'],
        'switch': ['', 'outlet', 'switch'],
        'light': [''],
        'climate': [''],
        'fan': ['']
    };
    const options = classes[component] || [''];
    return options.map(c =>
        `<option value="${c}" ${c === selected ? 'selected' : ''}>${c || '(none)'}</option>`
    ).join('');
}
function filterDevices() {
    const query = document.getElementById('device-search').value.toLowerCase();
    // Cards and list rows alike; a room heading hides with its last match.
    const items = document.querySelectorAll('#device-list .device-col');
    const visible = new Set();

    items.forEach(item => {
        const text = item.dataset.search || item.textContent.toLowerCase();
        const show = text.includes(query);
        item.style.display = show ? '' : 'none';
        if (show && item.dataset.group !== undefined) visible.add(item.dataset.group);
    });
    document.querySelectorAll('#device-list .device-group').forEach(head => {
        head.style.display = visible.has(head.dataset.group) ? '' : 'none';
    });
}

// Suggestions for Room from Home Assistant's areas, read once per page load. A
// typo in Room would create a new area (#64); free text stays possible.
let _haAreasLoaded = false;
async function loadHaAreas() {
    if (_haAreasLoaded) return;
    _haAreasLoaded = true;
    try {
        const resp = await fetch(getApiUrl('/api/system/ha-areas'));
        const { areas } = await resp.json();
        const list = document.getElementById('ha-areas');
        list.replaceChildren(...areas.map(name => Object.assign(document.createElement('option'), { value: name })));
    } catch (e) {
        _haAreasLoaded = false;
    }
}

let _haTemperatureSensorsLoaded = false;
async function loadHaTemperatureSensors() {
    if (_haTemperatureSensorsLoaded) return;
    _haTemperatureSensorsLoaded = true;
    try {
        const resp = await fetch(getApiUrl('/api/system/ha-temperature-sensors'));
        const { sensors } = await resp.json();
        document.getElementById('ha-temperature-sensors').replaceChildren(...sensors.map(s =>
            Object.assign(document.createElement('option'), { value: s.entity_id, label: s.name })));
    } catch (e) {
        _haTemperatureSensorsLoaded = false;
    }
}

// Remote Commissioning from the QR label (#67). The code in the label unlocks
// the device; it goes to the app once and is not kept here or there.
async function recomPair(name) {
    const field = document.getElementById('recom-qr');
    const out = document.getElementById('recom-result');
    const qr = (field.value || '').trim();
    field.value = '';
    if (!qr) return;
    out.textContent = t('recom.running', 'Pairing, this takes a few seconds...');
    try {
        const resp = await fetch(getApiUrl(`/api/gateway/recom-pair/${encodeURIComponent(name)}`), {
            method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({qr})
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) throw new Error(data.detail || resp.statusText);
        out.textContent = (data.status === 'already_linked'
            ? t('recom.already', 'Already paired, nothing changed.')
            : t('recom.done', 'Paired.')) + ' ' + (data.steps || []).join(', ');
    } catch (e) {
        out.textContent = t('recom.failed', 'Pairing failed') + ': ' + e.message;
    }
}

// Encrypted sending to a secure device (ADR-0056).
async function secureRequest(name, options, done) {
    const out = document.getElementById('secure-result');
    try {
        const resp = await fetch(getApiUrl(`/api/gateway/secure-teach-in/${encodeURIComponent(name)}`), options);
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) throw new Error(data.detail || resp.statusText);
        out.textContent = done;
    } catch (e) {
        out.textContent = t('secure.failed', 'Failed') + ': ' + e.message;
    }
}
async function secureTeachIn(name) {
    if (!confirm(t('secure.confirm', 'Send a new key to this device and encrypt all commands to it from now on?'))) return;
    await secureRequest(name, {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({telegrams: parseInt(document.getElementById('secure-parts').value, 10)})
    }, t('secure.sent', 'Key sent. Commands are encrypted now.'));
}
async function secureStop(name) {
    await secureRequest(name, {method: 'DELETE'}, t('secure.stopped', 'Commands are sent unencrypted again.'));
}
