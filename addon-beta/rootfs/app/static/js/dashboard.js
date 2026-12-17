// Extracted from templates/index.html. Classic script, no modules:
// the inline onclick handlers call these by bare name, so they must stay global.

// Render the decoded payload of a telegram as a compact second line:
// prefers the human-readable *_text enum values over raw numbers and
// hides transport/meta fields. Falls back to the raw hex data.
const TELEGRAM_META_FIELDS = new Set(['sender_id', 'rssi', 'last_seen', 'raw', '_last_update', '_restored']);

// A gateway counts as working when it is connected and its transceiver
// answered with a Base ID. Connected without one: something listens on that
// address, but it is no transceiver (ADR-0057).
function gatewayState(g) { return !g.connected ? 'bad' : g.base_id ? 'ok' : 'warn'; }
function stateIcon(s) {
    const icon = { ok: 'check-circle-fill', warn: 'exclamation-triangle-fill', bad: 'x-circle-fill' }[s];
    return `<i class="bi bi-${icon} u-${s}" aria-hidden="true"></i>`;
}
function stateWord(s) {
    return { ok: t('status.connected', 'Connected'), warn: t('status.no_answer', 'No answer'),
             bad: t('status.disconnected', 'Disconnected') }[s];
}

// Connection state in the sidebar and, summed up, in the phone bar.
function renderConnections(data) {
    const gws = data.enocean.gateways || [];
    const links = gws.length > 1
        ? gws.map(g => [g.name, gatewayState(g)])
        : [['EnOcean', data.enocean.connected ? 'ok' : 'bad']];
    const mqtt = data.mqtt.connected ? 'ok' : 'bad';
    document.getElementById('conn-list').innerHTML = [['MQTT', mqtt], ...links].map(([n, s]) =>
        `<div class="u-r">${stateIcon(s)}<span class="text-truncate">${escapeHtml(n)}</span><small class="text-muted">${escapeHtml(stateWord(s))}</small></div>`).join('');
    const up = links.filter(l => l[1] === 'ok').length;
    const worst = mqtt === 'bad' || !up ? 'bad' : up < links.length ? 'warn' : 'ok';
    const top = document.getElementById('top-conn');
    top.innerHTML = stateIcon(worst) + (links.length > 1 ? `<span>${up}/${links.length}</span>` : '');
    top.setAttribute('aria-label', `MQTT ${stateWord(mqtt)}, EnOcean ${up}/${links.length}`);
}

// "vor 4 Sekunden": coarse relative time from epoch seconds or an ISO string.
function agoText(when) {
    const ms = typeof when === 'number' ? when * 1000 : Date.parse(when);
    if (!ms) return t('dashboard.never', 'never');
    const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
    const [n, unit] = s < 60 ? [s, 'second'] : s < 3600 ? [Math.round(s / 60), 'minute']
        : s < 86400 ? [Math.round(s / 3600), 'hour'] : [Math.round(s / 86400), 'day'];
    return t(`dashboard.ago_${unit}${n === 1 ? '' : 's'}`, `${n} ${unit}${n === 1 ? '' : 's'} ago`).replace('{n}', n);
}

function dashNote(kind, title, text) {
    const icon = kind === 'bad' ? 'x-circle-fill u-bad' : 'exclamation-triangle-fill u-warn';
    return `<div class="u-note ${kind === 'bad' ? 'u-bad' : ''}" role="alert"><i class="bi bi-${icon}" aria-hidden="true"></i>
        <div class="u-b"><strong>${escapeHtml(title)}</strong><p class="m-0">${text}</p></div></div>`;
}

// Names of the devices whose commands go through a gateway, as the backend routes them.
function dashDevicesVia(devices, gatewayName) {
    const names = devices.filter(d => sendGatewayOf(d) === gatewayName).map(d => escapeHtml(d.name));
    const shown = names.slice(0, 4).join(', ');
    const more = names.length > 4 ? ' ' + t('dashboard.and_more', 'and {n} more').replace('{n}', names.length - 4) : '';
    return { count: names.length, text: shown + more };
}

async function renderDashboardStatus(data) {
    renderSettingsStatus(data);
    document.getElementById('device-count').textContent = data.devices.count;
    document.getElementById('profile-count').textContent = data.profiles.count;
    if (_gatewayList === null) await loadGatewayList();
    const multi = multiGateway();
    const gws = data.enocean.gateways || [];
    let devices = [];
    // Devices name what a failed gateway cuts off and fill the per-gateway count
    if (multi || gws.some(g => gatewayState(g) !== 'ok') || !data.enocean.connected) {
        try { devices = await (await fetch(getApiUrl('/api/devices'))).json(); } catch (e) { devices = []; }
        if (!Array.isArray(devices)) devices = [];
    }
    const actuators = devices.filter(d => d.sender_id);
    const notes = [];
    if (!data.mqtt.connected) {
        notes.push(dashNote('bad', t('dashboard.note_mqtt', 'MQTT broker is not connected'),
            t('dashboard.note_mqtt_text', 'Telegrams are not passed on to Home Assistant and commands do not arrive. The connection is retried continuously.')));
    }
    const links = multi ? gws.map(g => ({ g, name: g.name, state: gatewayState(g), addr: g.port }))
        : [{ g: gws[0] || {}, name: 'EnOcean', state: gws[0] ? gatewayState(gws[0]) : (data.enocean.connected ? 'ok' : 'bad'), addr: data.enocean.port }];
    for (const l of links) {
        if (l.state === 'bad') {
            const via = multi ? dashDevicesVia(actuators, l.name) : { count: actuators.length, text: '' };
            const cut = via.count ? t('dashboard.note_cut', 'Commands to {devices} do not arrive.').replace('{devices}', via.text || t('dashboard.all_actuators', 'all actuators'))
                : t('dashboard.note_no_cut', 'Telegrams from here are missing.');
            notes.push(dashNote('bad', multi ? t('dashboard.note_gw_down', 'Gateway {name} is offline').replace('{name}', l.name) : t('dashboard.note_enocean_down', 'EnOcean gateway is offline'),
                cut + ' ' + t('dashboard.retrying', 'The connection is retried continuously.')));
        } else if (l.state === 'warn') {
            notes.push(dashNote('warn', multi ? t('dashboard.note_gw_silent', 'Gateway {name} does not answer').replace('{name}', l.name) : t('dashboard.note_enocean_silent', 'EnOcean gateway does not answer'),
                t('dashboard.note_silent_text', 'The connection is up, but no transceiver answers. Check the address in the app options.')));
        }
    }
    document.getElementById('dash-notes').innerHTML = notes.join('');

    const ready = links.filter(l => l.state === 'ok').length;
    document.getElementById('dash-conn-sum').textContent = multi
        ? t('dashboard.n_of_m_ready', '{n} of {m} ready').replace('{n}', ready).replace('{m}', links.length) : '';
    const mqttState = data.mqtt.connected ? 'ok' : 'bad';
    const row = (name, addr, state, baseId, lastRx, count) => `<tr>
        <th scope="row">${escapeHtml(name)}${addr ? `<br><small class="u-mut u-mono" style="overflow-wrap:anywhere">${escapeHtml(String(addr))}</small>` : ''}</th>
        <td><span class="u-st">${stateIcon(state)}<span>${escapeHtml(stateWord(state))}</span></span>${state === 'warn' ? `<br><small class="u-mut">${escapeHtml(t('status.no_base_id', 'no answer from the transceiver'))}</small>` : ''}</td>
        <td class="u-dt u-mono">${escapeHtml(baseId || '')}</td>
        <td class="u-dt">${escapeHtml(lastRx || '')}</td>
        <td class="u-num" style="text-align:right">${count}</td></tr>`;
    const actCount = l => multi ? dashDevicesVia(actuators, l.name).count : (data.devices.count || 0);
    document.getElementById('dash-conn').innerHTML = `<table class="u-t"><thead><tr>
        <th scope="col" style="width:32%">${t('dashboard.col_name', 'Name')}</th>
        <th scope="col" style="width:24%">${t('dashboard.col_state', 'State')}</th>
        <th scope="col" class="u-dt" style="width:17%">${t('dashboard.col_base_id', 'Base ID')}</th>
        <th scope="col" class="u-dt" style="width:17%">${t('dashboard.col_last_telegram', 'Last telegram')}</th>
        <th scope="col" style="width:10%;text-align:right">${t('dashboard.col_devices', 'Devices')}</th></tr></thead><tbody>
        ${row('MQTT', data.mqtt.host, mqttState, '', '', '')}
        ${links.map(l => row(l.name, l.addr, l.state, l.g.base_id, l.g.last_rx ? agoText(l.g.last_rx) : (multi ? t('dashboard.never', 'never') : ''), actCount(l))).join('')}
        </tbody></table>`;
}

async function loadStatus() {
    try {
        const response = await fetch(getApiUrl('/api/system/status'));
        const data = await response.json();
        noteServerVersion(data.version);

        renderConnections(data);
        renderDashboardStatus(data);

        // Update counts
        document.getElementById('nav-device-count').textContent = data.devices.count;
        document.getElementById('nav-profile-count').textContent = data.profiles.count;

    } catch (error) {
        console.error('Failed to load status:', error);
    }
}
async function loadRecentTelegrams() {
    try {
        const response = await fetch(getApiUrl('/api/gateway/recent-telegrams?limit=10'));
        const telegrams = await response.json();

        const container = document.getElementById('recent-activity');

        if (telegrams.length === 0) {
            container.innerHTML = `<p class="u-mut u-pad">${t('dashboard.no_telegrams', 'No telegrams received yet')}</p>`;
            return;
        }

        if (_gatewayList === null) await loadGatewayList();
        const multi = multiGateway();
        container.innerHTML = telegrams.map(tg => {
            const time = new Date(tg.timestamp).toLocaleTimeString();
            const sig = (multi && tg.gateway ? `<span>${escapeHtml(tg.gateway)}</span> ` : '')
                + `<span class="u-num u-mut">${tg.dbm ? escapeHtml(String(tg.dbm)) + ' dBm' : 'N/A'}</span>`;
            return `<div class="u-tg">
                <span class="u-ti u-mut u-num">${escapeHtml(time)}</span>
                <span class="u-nm"><b>${escapeHtml(tg.device_name || t('common.unknown', 'Unknown'))}</b>
                    <small class="u-mut u-mono">${escapeHtml(tg.sender_id)}</small>
                    ${tg.is_teach_in ? `<span class="u-tag">${t('teach_in.teach_in_badge', 'Teach-In')}</span>` : ''}</span>
                <span class="u-va">${formatTelegramDetails(tg)}</span>
                <span class="u-re"><span class="u-sig">${sig}</span> <span class="u-tag">${escapeHtml(tg.rorg)}</span></span>
            </div>`;
        }).join('');
    } catch (error) {
        console.error('Failed to load recent telegrams:', error);
    }
}
function formatTelegramDetails(tg) {
    const parts = [];
    const d = tg.decoded || {};
    for (const [key, value] of Object.entries(d)) {
        if (TELEGRAM_META_FIELDS.has(key) || key.endsWith('_text')) continue;
        const text = d[key + '_text'];
        const shown = (text !== undefined && text !== '') ? text : value;
        parts.push(`${escapeHtml(key)}: <strong>${escapeHtml(String(shown))}</strong>`);
    }
    const hex = tg.data ? `<code class="text-muted">0x${escapeHtml(tg.data)}</code>` : '';
    if (!parts.length && !hex) return '';
    return `<div class="small text-muted mt-1">${parts.join(' &middot; ')}${parts.length && hex ? ' &nbsp;' : ''}${hex}</div>`;
}
async function clearTelegrams() {
    try {
        await fetch(getApiUrl('/api/gateway/clear-telegrams'), { method: 'POST' });
        loadRecentTelegrams();
        loadUnknownDevices();
        showToast(t('toast.telegrams_cleared', 'Telegrams cleared'), 'success');
    } catch (error) {
        showToast(t('toast.telegrams_clear_failed', 'Failed to clear telegrams'), 'danger');
    }
}
async function loadUnknownDevices() {
    try {
        const response = await fetch(getApiUrl('/api/gateway/unknown-devices'));
        const devices = await response.json();

        const container = document.getElementById('unknown-devices-list');

        if (devices.length === 0) {
            container.innerHTML = `<p class="u-mut u-pad">${t('dashboard.no_unknown', 'No unknown devices detected')}</p>`;
            return;
        }

        container.innerHTML = `<table class="u-t"><thead><tr>
            <th scope="col" style="width:40%">${t('table.address', 'Address')}</th>
            <th scope="col" class="u-dt">${t('table.signal', 'Signal')}</th>
            <th scope="col" class="u-dt">${t('table.last_seen', 'Last Seen')}</th>
            <th scope="col" style="text-align:right"><span class="visually-hidden">${t('table.action', 'Action')}</span></th></tr></thead><tbody>
            ${devices.map(d => `<tr>
                <th scope="row"><span class="u-mono">${escapeHtml(d.sender_id)}</span><br>
                    <small class="u-mut">${escapeHtml(d.rorg)}, ${t('table.count', 'Count')} ${escapeHtml(String(d.count))}<span class="u-ph">${d.dbm ? ', ' + escapeHtml(String(d.dbm)) + ' dBm' : ''}</span></small></th>
                <td class="u-dt u-num">${d.dbm ? escapeHtml(String(d.dbm)) + ' dBm' : '<span class="u-mut">N/A</span>'}</td>
                <td class="u-dt"><small>${escapeHtml(new Date(d.last_seen).toLocaleTimeString())}</small></td>
                <td style="text-align:right"><button class="u-btn u-q" type="button" onclick="addUnknownDevice('${escapeHtml(d.sender_id)}', '${escapeHtml(d.rorg)}')"><i class="bi bi-plus"></i> ${t('table.add', 'Add')}</button></td>
            </tr>`).join('')}</tbody></table>`;
    } catch (error) {
        console.error('Failed to load unknown devices:', error);
    }
}
function addUnknownDevice(senderId, rorg) {
    // Navigate to teach-in page and pre-fill the form
    navigateTo('teach-in');
    showManualEntry();
    document.querySelector('#device-form [name="address"]').value = senderId;
    document.querySelector('#device-form [name="rorg"]').value = rorg;
}
