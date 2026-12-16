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
            container.innerHTML = `<p class="text-muted">${t('dashboard.no_telegrams', 'No telegrams received yet')}</p>`;
            return;
        }

        container.innerHTML = telegrams.map(tg => `
            <div class="border-bottom py-2">
                <div class="d-flex justify-content-between align-items-center">
                    <div>
                        <strong>${tg.device_name || t('common.unknown', 'Unknown')}</strong>
                        <small class="text-muted ms-2">${tg.sender_id}</small>
                        ${tg.is_teach_in ? `<span class="badge bg-warning ms-2">${t('teach_in.teach_in_badge', 'Teach-In')}</span>` : ''}
                    </div>
                    <div>
                        <span class="badge bg-secondary">${tg.rorg}</span>
                        <small class="text-muted">${tg.dbm ? tg.dbm + ' dBm' : 'N/A'}</small>
                    </div>
                </div>
                ${formatTelegramDetails(tg)}
            </div>
        `).join('');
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
            container.innerHTML = `<p class="text-muted">${t('dashboard.no_unknown', 'No unknown devices detected')}</p>`;
            return;
        }

        container.innerHTML = `
            <div class="table-responsive">
                <table class="table table-sm">
                    <thead>
                        <tr>
                            <th>${t('table.address', 'Address')}</th>
                            <th>${t('table.rorg', 'RORG')}</th>
                            <th>${t('table.signal', 'Signal')}</th>
                            <th>${t('table.count', 'Count')}</th>
                            <th>${t('table.last_seen', 'Last Seen')}</th>
                            <th>${t('table.action', 'Action')}</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${devices.map(d => `
                            <tr>
                                <td><code>${d.sender_id}</code></td>
                                <td><span class="badge bg-primary">${d.rorg}</span></td>
                                <td>${d.dbm ? d.dbm + ' dBm' : '<span class="text-muted">N/A</span>'}</td>
                                <td>${d.count}</td>
                                <td><small>${new Date(d.last_seen).toLocaleTimeString()}</small></td>
                                <td>
                                    <button class="btn btn-sm btn-outline-primary" onclick="addUnknownDevice('${d.sender_id}', '${d.rorg}')">
                                        <i class="bi bi-plus"></i> ${t('table.add', 'Add')}
                                    </button>
                                </td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            </div>
        `;
    } catch (error) {
        console.error('Failed to load unknown devices:', error);
    }
}
function addUnknownDevice(senderId, rorg) {
    // Navigate to teach-in page and pre-fill the form
    navigateTo('teach-in');
    showManualEntry();
    document.querySelector('[name="address"]').value = senderId;
    document.querySelector('[name="rorg"]').value = rorg;
}
