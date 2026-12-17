// Extracted from templates/index.html. Classic script, no modules:
// the inline onclick handlers call these by bare name, so they must stay global.

// Mapping editor state. All of it is read only by the editor functions
// below: the profile being edited, whether each editor is in YAML text
// mode, and the row counters that keep generated input names unique.
let _currentEditorProfile = null;
let _inlineTextMode = false;
let _haTextMode = false;
let _inlineRowCounter = 0;
let _haRowCounter = 0;

// One row of the profile tree: id and description on two lines.
function _treeItem(eepId, text, extraClass, indent) {
    const a = document.createElement('a');
    a.href = '#';
    a.className = `eep-item ${extraClass || ''}`;
    a.dataset.eep = eepId;
    if (indent) a.style.paddingLeft = indent + 'px';
    a.innerHTML = `<span><b class="u-mono" style="font-weight:500">${escapeHtml(eepId)}</b><small class="u-mut">${text}</small></span>`;
    a.onclick = (e) => { e.preventDefault(); e.stopPropagation(); showProfileDetails(eepId); };
    return a;
}
function _treeHead(html, count, cls) {
    const h = document.createElement('div');
    h.className = `u-th ${cls || ''}`;
    h.innerHTML = `${html}${count != null ? `<small class="u-mut u-n">${count}</small>` : ''}`;
    return h;
}
async function loadProfiles() {
    try {
        const response = await fetch(getApiUrl('/api/eep/tree'));
        if (!response.ok) {
            const errorText = await response.text();
            console.error('EEP tree API error:', response.status, errorText);
            throw new Error(`HTTP ${response.status}: ${errorText}`);
        }
        const treeResponse = await response.json();
        const tree = treeResponse.tree || treeResponse;
        const orphanedOverrides = treeResponse.orphaned_overrides || [];
        const hiddenBundled = treeResponse.hidden_bundled || [];

        const container = document.getElementById('eep-tree');
        container.innerHTML = '';

        // Collect custom profiles and overridden profiles for separate sections
        const customProfiles = [];
        const overriddenProfiles = [];

        for (const [rorg, rorgData] of Object.entries(tree)) {
            for (const [func, funcData] of Object.entries(rorgData.funcs)) {
                for (const [type, typeData] of Object.entries(funcData.types)) {
                    if (typeData.is_custom) {
                        customProfiles.push(typeData);
                    } else if (typeData.has_mapping_override) {
                        overriddenProfiles.push(typeData);
                    }
                }
            }
        }

        // Custom profiles first (always expanded)
        if (customProfiles.length > 0) {
            const sec = document.createElement('div');
            sec.appendChild(_treeHead(`<b style="font-weight:500"><i class="bi bi-star-fill text-warning"></i> <span data-i18n="eep.custom_profiles">Custom Profiles</span></b>`, customProfiles.length));
            customProfiles.forEach(typeData => {
                const badge = profileSourceBadge(typeData);
                const item = _treeItem(typeData.eep_id, `${escapeHtml(typeData.description)} ${badge}`, 'custom');
                item.dataset.search = `${typeData.eep_id} ${typeData.description} custom`.toLowerCase();
                sec.appendChild(item);
            });
            container.appendChild(sec);
        }

        // Bundled profiles the user removed: they stay removed, but can be
        // brought back here (ADR-0027).
        if (hiddenBundled.length > 0) {
            const sec = document.createElement('div');
            sec.appendChild(_treeHead(`<b style="font-weight:500"><i class="bi bi-eye-slash"></i> ${escapeHtml(t('profile.hidden_bundled', 'Removed bundled profiles'))}</b>`, hiddenBundled.length));
            hiddenBundled.forEach(h => {
                const row = document.createElement('div');
                row.className = 'u-th eep-item';
                row.dataset.search = `${h.eep_id} ${h.description}`.toLowerCase();
                row.innerHTML = `<span class="u-mut" style="min-width:0;overflow-wrap:anywhere">${escapeHtml(h.eep_id)} - ${escapeHtml(h.description)}</span>
                    <button class="btn btn-sm btn-outline-secondary ms-auto" data-eep="${escapeHtml(h.eep_id)}" onclick="restoreBundledProfile(this.dataset.eep)">
                        <i class="bi bi-arrow-counterclockwise"></i> ${escapeHtml(t('profile.restore', 'Restore'))}
                    </button>`;
                sec.appendChild(row);
            });
            container.appendChild(sec);
        }

        // Customized mappings of standard profiles (always expanded)
        if (overriddenProfiles.length > 0) {
            const sec = document.createElement('div');
            sec.appendChild(_treeHead(`<b style="font-weight:500"><i class="bi bi-pencil-square text-success"></i> <span data-i18n="eep.customized_mappings">Customized Mappings</span></b>`, overriddenProfiles.length));
            overriddenProfiles.forEach(typeData => {
                const item = _treeItem(typeData.eep_id, escapeHtml(typeData.description), 'overridden');
                item.dataset.search = `${typeData.eep_id} ${typeData.description} customized mapping`.toLowerCase();
                sec.appendChild(item);
            });
            container.appendChild(sec);
        }

        // Orphaned overrides (mappings for profiles that no longer exist)
        if (orphanedOverrides.length > 0) {
            const sec = document.createElement('div');
            sec.appendChild(_treeHead(`<b style="font-weight:500;color:var(--u-bad)"><i class="bi bi-exclamation-triangle-fill"></i> <span data-i18n="eep.orphaned_mappings">Orphaned Mappings</span></b>`, orphanedOverrides.length));
            const hint = document.createElement('div');
            hint.className = 'small px-3 py-2';
            hint.style.color = 'var(--u-bad)';
            hint.dataset.i18n = 'eep.orphaned_hint';
            hint.textContent = 'These mapping overrides reference EEP profiles that no longer exist in the current EEP.xml. Consider removing them.';
            sec.appendChild(hint);
            orphanedOverrides.forEach(item => {
                const row = document.createElement('div');
                row.className = 'u-th eep-item orphaned';
                row.dataset.search = `${item.eep_id} orphaned`.toLowerCase();
                row.innerHTML = `<i class="bi bi-file-earmark-x" style="color:var(--u-bad)"></i> ${escapeHtml(item.eep_id)} <span class="small" style="color:var(--u-bad)">(${escapeHtml(t('eep.orphaned_profile_missing', 'profile not found'))})</span>`;
                sec.appendChild(row);
            });
            container.appendChild(sec);
        }

        // Standard profiles (collapsed by default)
        for (const [rorg, rorgData] of Object.entries(tree)) {
            const rorgId = `rorg-${rorg}`;
            const rorgDiv = document.createElement('div');
            const nTypes = Object.values(rorgData.funcs).reduce((n, f) => n + Object.keys(f.types).length, 0);
            const rorgHeader = _treeHead(`<i class="bi bi-folder" id="icon-${rorgId}"></i><b style="font-weight:500">${escapeHtml(rorg)}</b> <span class="u-mut small">${escapeHtml(rorgData.description)}</span>`, nTypes);
            rorgHeader.style.cursor = 'pointer';
            rorgHeader.onclick = () => toggleTreeNode(rorgId);
            rorgDiv.appendChild(rorgHeader);

            const rorgContent = document.createElement('div');
            rorgContent.id = rorgId;
            rorgContent.style.display = 'none'; // collapsed by default

            for (const [func, funcData] of Object.entries(rorgData.funcs)) {
                const funcId = `func-${rorg}-${func}`;
                const funcDiv = document.createElement('div');
                const funcHeader = _treeHead(`<i class="bi bi-folder2" id="icon-${funcId}"></i> FUNC ${escapeHtml(func)}`, null);
                funcHeader.style.cursor = 'pointer';
                funcHeader.style.paddingLeft = '32px';
                funcHeader.onclick = (e) => { e.stopPropagation(); toggleTreeNode(funcId); };
                funcDiv.appendChild(funcHeader);

                const funcContent = document.createElement('div');
                funcContent.id = funcId;
                funcContent.style.display = 'none'; // collapsed by default

                for (const [type, typeData] of Object.entries(funcData.types)) {
                    const itemClass = typeData.is_custom ? 'custom' : typeData.has_mapping_override ? 'overridden' : '';
                    const item = _treeItem(typeData.eep_id, escapeHtml(typeData.description), itemClass, 48);
                    // Include RORG + FUNC + TYPE descriptions for broader search matches
                    item.dataset.search = `${rorg} ${rorgData.description} ${func} ${funcData.description || ''} ${typeData.eep_id} ${typeData.description}`.toLowerCase();
                    funcContent.appendChild(item);
                }

                funcDiv.appendChild(funcContent);
                rorgContent.appendChild(funcDiv);
            }

            rorgDiv.appendChild(rorgContent);
            container.appendChild(rorgDiv);
        }

        // Re-apply translations for dynamically created elements
        applyTranslations();

        // Keep the selection marked after a reload of the tree
        if (_selectedProfile) _markProfile(_selectedProfile);

        // Re-apply search filter if query is active
        const searchQuery = document.getElementById('profile-search').value;
        if (searchQuery) filterProfiles();
    } catch (error) {
        showToast(t('profiles.load_failed', 'Failed to load profiles'), 'danger');
    }
}
function toggleTreeNode(nodeId) {
    const node = document.getElementById(nodeId);
    const icon = document.getElementById('icon-' + nodeId);
    if (node) {
        const isHidden = node.style.display === 'none';
        node.style.display = isHidden ? '' : 'none';
        if (icon) {
            icon.className = isHidden ? 'bi bi-folder2-open' : 'bi bi-folder';
        }
    }
}
// Phone: the profile list and the detail are two screens (tree hidden when a profile is open).
let _selectedProfile = null;
function _markProfile(eepId) {
    document.querySelectorAll('#eep-tree .eep-item').forEach(el => el.classList.toggle('u-on', el.dataset.eep === eepId));
}
function showProfileList() {
    _selectedProfile = null;
    _markProfile(null);
    document.getElementById('profile-split').className = 'u-prof u-lst';
    setTop(PAGE_TITLES.profiles);
}
async function _fetchDevices() {
    try {
        const r = await fetch(getApiUrl('/api/devices'));
        const list = r.ok ? await r.json() : [];
        return Array.isArray(list) ? list : [];
    } catch (e) { return []; }
}
function _devicesOnEep(devices, eepId) {
    const id = (eepId || '').toUpperCase();
    return devices.filter(d => `${d.rorg}-${d.func}-${d.type}`.toUpperCase() === id);
}
function openProfileDevice(name) {
    navigateTo('devices');
    showDeviceDetail(name);
}
// "Telegram" cell: offset, size and what the values mean.
function _fieldTelegram(f) {
    const bits = `${t('profile.field_offset', 'Offset')} ${f.offset ?? '-'}, ${f.size ?? '-'} ${t('profile.bits', 'bits')}`;
    let small = f.type || '';
    if (Array.isArray(f.values) && f.values.length) {
        small += ': ' + f.values.map(v => `${v.value} ${v.description || ''}`.trim()).join(', ');
    } else if (f.scale_min != null && f.scale_max != null) {
        small += `, ${f.scale_min} ${t('profile.to', 'to')} ${f.scale_max}${f.unit ? ' ' + f.unit : ''}`;
    }
    return `${escapeHtml(bits)}<br><small class="u-mut">${escapeHtml(small)}</small>`;
}
// "In Home Assistant" cell, with the advanced settings as before.
function _fieldHa(config, anyMapping) {
    if (!config) {
        return `<span class="u-mut">${escapeHtml(anyMapping ? t('profile.no_entity', 'No entity') : t('profile.default_mapping', 'Default mapping'))}</span>`;
    }
    const sub = [];
    if (config.device_class) sub.push(`${t('label.class', 'Class')} ${config.device_class}`);
    if (config.icon) sub.push(config.icon);
    if (config.unit_of_measurement) sub.push(config.unit_of_measurement);
    if (config.state_class) sub.push(`${t('label.state', 'State')}: ${config.state_class}`);
    if (config.entity_category) sub.push(`${t('label.category', 'Category')}: ${config.entity_category}`);
    if (config.expire_after) sub.push(`${t('label.expire', 'Expire')}: ${config.expire_after}s`);
    if (config.force_update) sub.push(t('label.force_update', 'Force Update'));
    if (config.suggested_display_precision != null) sub.push(`${t('label.precision', 'Precision')}: ${config.suggested_display_precision}`);
    return `${escapeHtml(config.component || 'sensor')}${config.name ? ` „${escapeHtml(config.name)}“` : ''}<br><small class="u-mut">${escapeHtml(sub.join(', '))}</small>`;
}
async function showProfileDetails(eepId) {
    try {
        const [response, devices] = await Promise.all([fetch(getApiUrl(`/api/eep/${eepId}`)), _fetchDevices()]);
        const profile = await response.json();
        if (!response.ok) throw new Error(profile.detail || response.status);
        const pid = escapeHtml(profile.eep_id);

        const container = document.getElementById('profile-details');
        let actionsHtml = '';
        if (profile.is_custom) {
            // What "delete" does depends on where the profile comes from
            // (ADR-0027): a bundled edit is reset, a bundled one is removed.
            const del = profile.source === 'bundled_modified'
                ? {icon: 'bi-arrow-counterclockwise', label: t('profile.reset_bundled', 'Reset to bundled version')}
                : profile.source === 'bundled'
                ? {icon: 'bi-eye-slash', label: t('profile.remove', 'Remove')}
                : {icon: 'bi-trash', label: t('profile.delete', 'Delete')};
            actionsHtml = `
                <div class="d-flex flex-wrap gap-2">
                    <button class="btn btn-outline-secondary" data-eep="${pid}" onclick="editCustomProfile(this.dataset.eep)">
                        <i class="bi bi-pencil"></i> ${escapeHtml(t('profile.edit', 'Edit Profile'))}
                    </button>
                    <button class="btn btn-outline-danger" data-eep="${pid}" data-source="${escapeHtml(profile.source)}" onclick="deleteCustomProfile(this.dataset.eep, this.dataset.source)">
                        <i class="bi ${del.icon}"></i> ${escapeHtml(del.label)}
                    </button>
                </div>
                ${profile.bundled_newer ? `<div class="alert alert-info py-1 px-2 mt-2 small mb-0"><i class="bi bi-info-circle"></i> ${escapeHtml(t('profile.bundled_newer', 'The app ships a newer version of this profile. Your version is kept; reset to the bundled version to use it.'))}</div>` : ''}`;
        } else {
            actionsHtml = `
                <div class="d-flex flex-wrap gap-2">
                    <button class="btn btn-outline-secondary" data-eep="${pid}" onclick="forkStandardProfile(this.dataset.eep)" title="${escapeHtml(t('profile.fork_title', 'Create a custom copy to edit fields and mapping'))}">
                        <i class="bi bi-copy"></i> ${escapeHtml(t('profile.fork', 'Fork as Custom Profile'))}
                    </button>
                </div>`;
        }

        // Determine effective mapping: override > ha_mapping > none
        const effectiveMapping = profile.mapping_override || profile.ha_mapping || {};
        const hasOverride = profile.has_mapping_override === true;
        // Without one of its own the device gets the app's default entities
        const shownMapping = Object.keys(effectiveMapping).length ? effectiveMapping : (profile.default_mapping || {});
        const hasMapping = Object.keys(shownMapping).length > 0;

        // One row per telegram field, plus mapping rows whose shortcut is no field
        const known = new Set();
        let rows = (profile.fields || []).map(f => {
            known.add(f.shortcut);
            return `<tr><th scope="row"><span class="u-mono">${escapeHtml(f.shortcut || '?')}</span><br><small class="u-mut">${escapeHtml(f.description || t('profile.no_description', 'No description'))}</small></th>
                <td>${_fieldTelegram(f)}</td><td>${_fieldHa(shownMapping[f.shortcut], hasMapping)}</td></tr>`;
        });
        Object.entries(shownMapping).forEach(([shortcut, config]) => {
            if (known.has(shortcut)) return;
            rows.push(`<tr><th scope="row"><span class="u-mono">${escapeHtml(shortcut)}</span></th><td class="u-mut">-</td><td>${_fieldHa(config, true)}</td></tr>`);
        });
        const table = rows.length
            ? `<table class="u-t"><thead><tr><th scope="col" style="width:26%">${escapeHtml(t('profile.col_field', 'Field'))}</th><th scope="col" style="width:32%">${escapeHtml(t('profile.col_telegram', 'In the telegram'))}</th><th scope="col" style="width:42%">${escapeHtml(t('profile.col_ha', 'In Home Assistant'))}</th></tr></thead><tbody>${rows.join('')}</tbody></table>`
            : `<p class="text-muted">${escapeHtml(t('profile.no_fields', 'No field definitions'))}</p>`;

        // HA mapping header with customize/reset, then the inline editor (hidden by default)
        let haMappingHtml = `<div class="d-flex justify-content-between align-items-center flex-wrap gap-2">
            <strong><i class="bi bi-house-gear"></i> ${escapeHtml(t('mapping_editor.ha_mapping', 'HA Entity Mapping'))}
                ${hasOverride ? `<span class="u-tag ms-2">${escapeHtml(t('mapping_editor.customized_badge', 'Customized'))}</span>` : ''}
            </strong>
            <div class="d-flex gap-2">
                ${hasOverride && !profile.is_custom ? `<button class="btn btn-outline-warning" data-eep="${pid}" onclick="resetMappingOverride(this.dataset.eep)" title="${escapeHtml(t('mapping_editor.reset', 'Reset'))}">
                    <i class="bi bi-arrow-counterclockwise"></i> ${escapeHtml(t('mapping_editor.reset', 'Reset'))}
                </button>` : ''}
                <button class="btn btn-outline-secondary" data-eep="${pid}" onclick="openMappingEditor(this.dataset.eep)">
                    <i class="bi bi-pencil"></i> ${escapeHtml(t('mapping_editor.customize', 'Customize'))}
                </button>
            </div>
        </div>
        ${hasMapping ? '' : `<p class="text-muted small mt-2 mb-0"><i class="bi bi-info-circle"></i> ${escapeHtml(t('mapping_editor.no_mapping', 'No HA mapping defined. Click "Customize" to create one.'))}</p>`}
        <div id="inline-mapping-editor" style="display:none;" class="mt-3 border rounded p-3 bg-body-tertiary">
            <div class="d-flex justify-content-between align-items-center mb-2">
                <h6 class="mb-0"><i class="bi bi-sliders"></i> ${escapeHtml(t('mapping_editor.title', 'Mapping Editor'))}</h6>
                <button class="btn btn-sm btn-outline-secondary" id="inline-mode-toggle" onclick="toggleInlineMappingMode()">
                    <i class="bi bi-code-slash"></i> ${escapeHtml(t('mapping_editor.text_mode', 'Text Mode'))}
                </button>
            </div>
            <div id="inline-mapping-visual">
                <p class="text-muted small mb-2">${escapeHtml(t('mapping_editor.define_hint', 'Define how EEP fields map to Home Assistant entities. Shortcut must match a telegram field name.'))}</p>
                <div id="inline-mapping-rows"></div>
                <div id="inline-mapping-empty" class="text-muted small mb-2" style="display:none;">${escapeHtml(t('mapping_editor.no_rows', 'No mappings defined. Click "Add Row" to start.'))}</div>
                <div class="d-flex gap-2 mt-2">
                    <button class="btn btn-sm btn-outline-secondary" onclick="addInlineMappingRow()">
                        <i class="bi bi-plus"></i> ${escapeHtml(t('mapping_editor.add_row', 'Add Row'))}
                    </button>
                    <button class="btn btn-sm btn-outline-secondary" data-eep="${pid}" onclick="prefillMappingFromFields(this.dataset.eep)">
                        <i class="bi bi-magic"></i> ${escapeHtml(t('mapping_editor.autofill', 'Auto-fill from Fields'))}
                    </button>
                </div>
            </div>
            <div id="inline-mapping-text" style="display:none;">
                <p class="text-muted small mb-2">${escapeHtml(t('mapping_editor.text_hint', 'Edit mapping as YAML. Any valid MQTT discovery field can be used (state_class, expire_after, etc.).'))}</p>
                <textarea id="inline-mapping-yaml" class="form-control form-control-sm font-monospace" rows="14" spellcheck="false"></textarea>
            </div>
            <div class="d-flex gap-2 mt-2">
                <div class="ms-auto">
                    <button class="btn btn-sm btn-outline-secondary me-1" onclick="closeMappingEditor()">${escapeHtml(t('mapping_editor.cancel', 'Cancel'))}</button>
                    <button class="btn btn-sm btn-primary" data-eep="${pid}" onclick="saveMappingOverride(this.dataset.eep)">
                        <i class="bi bi-check-lg"></i> ${escapeHtml(t('mapping_editor.save', 'Save Mapping'))}
                    </button>
                </div>
            </div>
        </div>`;

        const badges = profile.is_custom
            ? `<span class="u-tag">${escapeHtml(t('profile.custom', 'Custom Profile'))}</span> ${profileSourceBadge(profile)}`
            : `<span class="u-tag">${escapeHtml(t('profile.standard', 'Standard Profile'))}</span>`;
        container.innerHTML = `
            <div class="d-flex flex-column gap-3">
                <div><h2 style="font-size:20px" class="mb-1">${escapeHtml(profile.description)}</h2>
                    <span class="u-mono u-mut">${pid}</span> ${badges}</div>
                ${actionsHtml}
                ${table}
                ${haMappingHtml}
            </div>`;

        // "Used by": devices with this profile
        const users = _devicesOnEep(devices, profile.eep_id);
        const usedBy = document.getElementById('profile-usedby');
        usedBy.style.display = '';
        usedBy.innerHTML = `<div class="u-pad d-flex flex-column gap-2"><strong>${escapeHtml(t('profile.used_by', 'Used by'))}</strong>` + (users.length
            ? users.map(d => `<div><a href="#" data-name="${escapeHtml(d.name)}" onclick="openProfileDevice(this.dataset.name); return false;">${escapeHtml(d.name)}</a>${d.room ? ` <span class="u-mut">${escapeHtml(d.room)}</span>` : ''}</div>`).join('')
            : `<span class="u-mut">${escapeHtml(t('profile.used_by_none', 'No device uses this profile yet.'))}</span>`) + `</div>`;

        _selectedProfile = profile.eep_id;
        _markProfile(profile.eep_id);
        document.getElementById('profile-split').className = 'u-prof u-sel';
        setTop(profile.eep_id, showProfileList);
    } catch (error) {
        showToast(t('profiles.details_failed', 'Failed to load profile details'), 'danger');
    }
}
async function openMappingEditor(eepId) {
    try {
        const resp = await fetch(getApiUrl(`/api/eep/${eepId}/mapping`));
        const data = await resp.json();
        _currentEditorProfile = data;

        // Reset text mode state when opening editor
        _resetInlineTextMode();

        const editor = document.getElementById('inline-mapping-editor');
        const container = document.getElementById('inline-mapping-rows');
        const emptyMsg = document.getElementById('inline-mapping-empty');
        container.innerHTML = '';

        const mapping = data.mapping || {};
        if (Object.keys(mapping).length > 0) {
            emptyMsg.style.display = 'none';
            for (const [shortcut, config] of Object.entries(mapping)) {
                addInlineMappingRow(shortcut, config.component || 'sensor', config.name || '', config.device_class || '', config.icon || '', config.unit_of_measurement || '', {
                    state_class: config.state_class,
                    entity_category: config.entity_category,
                    expire_after: config.expire_after,
                    force_update: config.force_update,
                    suggested_display_precision: config.suggested_display_precision,
                    value_template: config.value_template
                });
                _keepRowExtras(container.lastElementChild, config);
            }
        } else {
            emptyMsg.style.display = '';
        }

        editor.style.display = '';
    } catch (e) {
        showToast(t('toast.failed_load_mapping', 'Failed to load mapping'), 'danger');
    }
}
function closeMappingEditor() {
    document.getElementById('inline-mapping-editor').style.display = 'none';
    _resetInlineTextMode();
}
function _isJsYamlAvailable() {
    return typeof jsyaml !== 'undefined' && jsyaml.dump && jsyaml.load;
}
function _resetInlineTextMode() {
    _inlineTextMode = false;
    const visual = document.getElementById('inline-mapping-visual');
    const text = document.getElementById('inline-mapping-text');
    const btn = document.getElementById('inline-mode-toggle');
    if (visual) visual.style.display = '';
    if (text) text.style.display = 'none';
    if (btn) btn.innerHTML = `<i class="bi bi-code-slash"></i> ${t('mapping_editor.text_mode', 'Text Mode')}`;
}
function _resetHaTextMode() {
    _haTextMode = false;
    const visual = document.getElementById('ha-mapping-visual');
    const text = document.getElementById('ha-mapping-text');
    const btn = document.getElementById('ha-mode-toggle');
    const addBtn = document.getElementById('ha-add-row-btn');
    if (visual) visual.style.display = '';
    if (text) text.style.display = 'none';
    if (btn) btn.innerHTML = `<i class="bi bi-code-slash"></i> ${t('mapping_editor.text_mode', 'Text Mode')}`;
    if (addBtn) addBtn.style.display = '';
}
function toggleInlineMappingMode() {
    if (!_isJsYamlAvailable()) {
        showToast(t('toast.yaml_not_loaded', 'YAML library not loaded. Please reload the page.'), 'warning');
        return;
    }
    const visual = document.getElementById('inline-mapping-visual');
    const text = document.getElementById('inline-mapping-text');
    const btn = document.getElementById('inline-mode-toggle');

    if (!_inlineTextMode) {
        // Visual → Text: collect mapping and serialize to YAML
        const mapping = collectInlineMapping();
        if (mapping === undefined) {
            showToast(t('toast.fix_validation', 'Fix validation errors before switching to text mode'), 'warning');
            return;
        }
        try {
            const yamlStr = (mapping && Object.keys(mapping).length > 0) ? jsyaml.dump(mapping, { lineWidth: -1 }) : '';
            document.getElementById('inline-mapping-yaml').value = yamlStr;
        } catch (e) {
            showToast(t('toast.yaml_serialize_failed', 'Failed to serialize to YAML') + ': ' + e.message, 'danger');
            return;
        }
        visual.style.display = 'none';
        text.style.display = '';
        btn.innerHTML = `<i class="bi bi-ui-checks-grid"></i> ${t('mapping_editor.visual_mode', 'Visual Mode')}`;
        _inlineTextMode = true;
    } else {
        // Text → Visual: parse YAML and rebuild rows
        const yamlStr = document.getElementById('inline-mapping-yaml').value.trim();
        if (yamlStr) {
            try {
                const mapping = jsyaml.load(yamlStr);
                if (mapping && typeof mapping === 'object') {
                    const container = document.getElementById('inline-mapping-rows');
                    container.innerHTML = '';
                    for (const [shortcut, config] of Object.entries(mapping)) {
                        addInlineMappingRow(shortcut, config.component || 'sensor', config.name || '', config.device_class || '', config.icon || '', config.unit_of_measurement || '', {
                            state_class: config.state_class,
                            entity_category: config.entity_category,
                            expire_after: config.expire_after,
                            force_update: config.force_update,
                            suggested_display_precision: config.suggested_display_precision,
                            value_template: config.value_template
                        });
                        _keepRowExtras(container.lastElementChild, config);
                    }
                    document.getElementById('inline-mapping-empty').style.display = 'none';
                }
            } catch (e) {
                showToast(t('toast.yaml_parse_error', 'YAML parse error') + ': ' + e.message, 'danger');
                return; // stay in text mode
            }
        } else {
            document.getElementById('inline-mapping-rows').innerHTML = '';
            document.getElementById('inline-mapping-empty').style.display = '';
        }
        visual.style.display = '';
        text.style.display = 'none';
        btn.innerHTML = `<i class="bi bi-code-slash"></i> ${t('mapping_editor.text_mode', 'Text Mode')}`;
        _inlineTextMode = false;
    }
}
function toggleHaMappingMode() {
    if (!_isJsYamlAvailable()) {
        showToast(t('toast.yaml_not_loaded', 'YAML library not loaded. Please reload the page.'), 'warning');
        return;
    }
    const visual = document.getElementById('ha-mapping-visual');
    const text = document.getElementById('ha-mapping-text');
    const btn = document.getElementById('ha-mode-toggle');
    const addBtn = document.getElementById('ha-add-row-btn');

    if (!_haTextMode) {
        // Visual → Text
        const mapping = collectHaMapping();
        if (mapping === undefined) {
            showToast(t('toast.fix_validation', 'Fix validation errors before switching to text mode'), 'warning');
            return;
        }
        try {
            const yamlStr = (mapping && Object.keys(mapping).length > 0) ? jsyaml.dump(mapping, { lineWidth: -1 }) : '';
            document.getElementById('ha-mapping-yaml').value = yamlStr;
        } catch (e) {
            showToast(t('toast.yaml_serialize_failed', 'Failed to serialize to YAML') + ': ' + e.message, 'danger');
            return;
        }
        visual.style.display = 'none';
        text.style.display = '';
        btn.innerHTML = `<i class="bi bi-ui-checks-grid"></i> ${t('mapping_editor.visual_mode', 'Visual Mode')}`;
        addBtn.style.display = 'none';
        _haTextMode = true;
    } else {
        // Text → Visual
        const yamlStr = document.getElementById('ha-mapping-yaml').value.trim();
        if (yamlStr) {
            try {
                const mapping = jsyaml.load(yamlStr);
                if (mapping && typeof mapping === 'object') {
                    const container = document.getElementById('ha-mapping-rows');
                    container.innerHTML = '';
                    for (const [shortcut, config] of Object.entries(mapping)) {
                        addHaMappingRow(shortcut, config.component || 'binary_sensor', config.name || '', config.device_class || '', config.icon || '', config.unit_of_measurement || '', {
                            state_class: config.state_class,
                            entity_category: config.entity_category,
                            expire_after: config.expire_after,
                            force_update: config.force_update,
                            suggested_display_precision: config.suggested_display_precision,
                            value_template: config.value_template
                        });
                        _keepRowExtras(container.lastElementChild, config);
                    }
                    document.getElementById('ha-mapping-empty').style.display = 'none';
                }
            } catch (e) {
                showToast(t('toast.yaml_parse_error', 'YAML parse error') + ': ' + e.message, 'danger');
                return; // stay in text mode
            }
        } else {
            document.getElementById('ha-mapping-rows').innerHTML = '';
            document.getElementById('ha-mapping-empty').style.display = '';
        }
        visual.style.display = '';
        text.style.display = 'none';
        btn.innerHTML = `<i class="bi bi-code-slash"></i> ${t('mapping_editor.text_mode', 'Text Mode')}`;
        addBtn.style.display = '';
        _haTextMode = false;
    }
}
function getInlineMappingData() {
    /** Get mapping data from either visual or text mode (inline editor) */
    if (_inlineTextMode) {
        if (!_isJsYamlAvailable()) {
            showToast(t('toast.yaml_not_loaded', 'YAML library not loaded. Please reload the page.'), 'warning');
            return undefined;
        }
        const yamlStr = document.getElementById('inline-mapping-yaml').value.trim();
        if (!yamlStr) return {};
        try {
            const mapping = jsyaml.load(yamlStr);
            return (mapping && typeof mapping === 'object') ? mapping : {};
        } catch (e) {
            showToast(t('toast.yaml_parse_error', 'YAML parse error') + ': ' + e.message, 'danger');
            return undefined; // signal error
        }
    }
    return collectInlineMapping();
}
function getHaMappingData() {
    /** Get mapping data from either visual or text mode (HA mapping editor) */
    if (_haTextMode) {
        if (!_isJsYamlAvailable()) {
            showToast(t('toast.yaml_not_loaded', 'YAML library not loaded. Please reload the page.'), 'warning');
            return undefined;
        }
        const yamlStr = document.getElementById('ha-mapping-yaml').value.trim();
        if (!yamlStr) return null;
        try {
            const mapping = jsyaml.load(yamlStr);
            return (mapping && typeof mapping === 'object' && Object.keys(mapping).length > 0) ? mapping : null;
        } catch (e) {
            showToast(t('toast.yaml_parse_error', 'YAML parse error') + ': ' + e.message, 'danger');
            return undefined; // signal error
        }
    }
    return collectHaMapping();
}
function addInlineMappingRow(shortcut = '', component = 'sensor', name = '', deviceClass = '', icon = '', unit = '', opts = {}) {
    const container = document.getElementById('inline-mapping-rows');
    const emptyMsg = document.getElementById('inline-mapping-empty');
    if (emptyMsg) emptyMsg.style.display = 'none';

    const rowId = _inlineRowCounter++;
    const stateClass = opts.state_class || '';
    const entityCategory = opts.entity_category || '';
    const expireAfter = opts.expire_after != null ? opts.expire_after : '';
    const forceUpdate = opts.force_update || false;
    const precision = opts.suggested_display_precision != null ? opts.suggested_display_precision : '';
    const valueTemplate = opts.value_template || '';

    const row = document.createElement('div');
    row.className = 'inline-mapping-row border rounded p-2 mb-2 bg-body-secondary';
    row.innerHTML = `
        <div class="row g-2 align-items-end">
            <div class="col-6 col-xl-2">
                <label class="form-label small">${t('mapping_editor.field_shortcut', 'Shortcut')}</label>
                <input type="text" class="form-control form-control-sm" placeholder="TMP" value="${shortcut}" data-field="shortcut">
            </div>
            <div class="col-6 col-xl-2">
                <label class="form-label small">${t('mapping_editor.field_component', 'Component')}</label>
                <select class="form-select form-select-sm" data-field="component" onchange="onInlineComponentChange(this)">
                    <option value="binary_sensor" ${component === 'binary_sensor' ? 'selected' : ''}>binary_sensor</option>
                    <option value="sensor" ${component === 'sensor' ? 'selected' : ''}>sensor</option>
                    <option value="switch" ${component === 'switch' ? 'selected' : ''}>switch</option>
                    <option value="light" ${component === 'light' ? 'selected' : ''}>light</option>
                    <option value="cover" ${component === 'cover' ? 'selected' : ''}>cover</option>
                    <option value="climate" ${component === 'climate' ? 'selected' : ''}>climate</option>
                    <option value="fan" ${component === 'fan' ? 'selected' : ''}>fan</option>
                </select>
            </div>
            <div class="col-6 col-xl-2">
                <label class="form-label small">${t('mapping_editor.field_name', 'Name')}</label>
                <input type="text" class="form-control form-control-sm" placeholder="Temperature" value="${name}" data-field="name">
            </div>
            <div class="col-6 col-xl-2">
                <label class="form-label small">${t('mapping_editor.field_device_class', 'Device Class')}</label>
                <select class="form-select form-select-sm" data-field="device_class">
                    ${getDeviceClassOptions(component, deviceClass)}
                </select>
            </div>
            <div class="col-6 col-xl-2">
                <label class="form-label small">${t('mapping_editor.field_icon', 'Icon')}</label>
                <input type="text" class="form-control form-control-sm" placeholder="mdi:thermometer" value="${icon}" data-field="icon">
            </div>
            <div class="col-6 col-xl-1">
                <label class="form-label small">${t('mapping_editor.field_unit', 'Unit')}</label>
                <input type="text" class="form-control form-control-sm" placeholder="" value="${unit}" data-field="unit_of_measurement">
            </div>
            <div class="col-6 col-xl-1">
                <button type="button" class="btn btn-sm btn-outline-danger" onclick="removeInlineMappingRow(this)" title="${t('mapping_editor.field_remove', 'Remove')}">
                    <i class="bi bi-trash"></i>
                </button>
            </div>
        </div>
        <div class="mt-1">
            <a class="small text-muted text-decoration-none" data-bs-toggle="collapse" href="#inline-adv-${rowId}" role="button" aria-expanded="false">
                <i class="bi bi-chevron-right"></i> ${t('mapping_editor.advanced', 'Advanced')}
            </a>
            <div class="collapse" id="inline-adv-${rowId}">
                <div class="row g-2 mt-1">
                    <div class="col-6 col-xl-2">
                        <label class="form-label small">${t('mapping_editor.field_state_class', 'State Class')}</label>
                        <select class="form-select form-select-sm" data-field="state_class">
                            <option value="" ${!stateClass ? 'selected' : ''}>${t('mapping_editor.none', '(none)')}</option>
                            <option value="measurement" ${stateClass === 'measurement' ? 'selected' : ''}>measurement</option>
                            <option value="total" ${stateClass === 'total' ? 'selected' : ''}>total</option>
                            <option value="total_increasing" ${stateClass === 'total_increasing' ? 'selected' : ''}>total_increasing</option>
                        </select>
                    </div>
                    <div class="col-6 col-xl-2">
                        <label class="form-label small">${t('mapping_editor.field_entity_category', 'Entity Category')}</label>
                        <select class="form-select form-select-sm" data-field="entity_category">
                            <option value="" ${!entityCategory ? 'selected' : ''}>${t('mapping_editor.none', '(none)')}</option>
                            <option value="diagnostic" ${entityCategory === 'diagnostic' ? 'selected' : ''}>diagnostic</option>
                            <option value="config" ${entityCategory === 'config' ? 'selected' : ''}>config</option>
                        </select>
                    </div>
                    <div class="col-6 col-xl-2">
                        <label class="form-label small">${t('mapping_editor.field_expire_after', 'Expire After (s)')}</label>
                        <input type="number" class="form-control form-control-sm" placeholder="" value="${expireAfter}" data-field="expire_after" min="0">
                    </div>
                    <div class="col-6 col-xl-2">
                        <label class="form-label small">${t('mapping_editor.field_precision', 'Precision')}</label>
                        <input type="number" class="form-control form-control-sm" placeholder="" value="${precision}" data-field="suggested_display_precision" min="0" max="10">
                    </div>
                    <div class="col-6 col-xl-2 d-flex align-items-end">
                        <div class="form-check mb-2">
                            <input class="form-check-input" type="checkbox" data-field="force_update" ${forceUpdate ? 'checked' : ''}>
                            <label class="form-check-label small">${t('mapping_editor.field_force_update', 'Force Update')}</label>
                        </div>
                    </div>
                </div>
                <div class="row g-2 mt-1">
                    <div class="col-12 col-xl-6">
                        <label class="form-label small">${t('mapping_editor.field_value_template', 'Value Template')}</label>
                        <input type="text" class="form-control form-control-sm font-monospace" placeholder="auto-generated" value="${valueTemplate.replace(/"/g, '&quot;')}" data-field="value_template">
                    </div>
                </div>
            </div>
        </div>
    `;

    // Rotate chevron on collapse toggle
    const collapseEl = row.querySelector('.collapse');
    collapseEl.addEventListener('show.bs.collapse', () => {
        row.querySelector('.bi-chevron-right')?.classList.replace('bi-chevron-right', 'bi-chevron-down');
    });
    collapseEl.addEventListener('hide.bs.collapse', () => {
        row.querySelector('.bi-chevron-down')?.classList.replace('bi-chevron-down', 'bi-chevron-right');
    });

    container.appendChild(row);
}
function removeInlineMappingRow(btn) {
    btn.closest('.inline-mapping-row').remove();
    const container = document.getElementById('inline-mapping-rows');
    if (container.children.length === 0) {
        document.getElementById('inline-mapping-empty').style.display = '';
    }
}
function onInlineComponentChange(select) {
    const row = select.closest('.inline-mapping-row');
    const dcSelect = row.querySelector('[data-field="device_class"]');
    dcSelect.innerHTML = getDeviceClassOptions(select.value, '');
}
// A mapping may carry any MQTT discovery key (payload_on, options, ...). The rows
// only have inputs for some: keep the rest on the row, or saving would drop it.
const _ROW_KEYS = ['component', 'name', 'device_class', 'icon', 'unit_of_measurement', 'state_class',
    'entity_category', 'expire_after', 'force_update', 'suggested_display_precision', 'value_template'];
function _keepRowExtras(row, config) {
    if (!row) return;
    row._extra = Object.fromEntries(Object.entries(config).filter(([k]) => !_ROW_KEYS.includes(k)));
    ['component', 'device_class', 'state_class', 'entity_category'].forEach(k => {
        const sel = row.querySelector(`[data-field="${k}"]`);
        if (sel && config[k] && sel.value !== String(config[k])) sel.add(new Option(config[k], config[k], true, true));
    });
}
function collectInlineMapping() {
    const rows = document.querySelectorAll('.inline-mapping-row');
    if (rows.length === 0) return {};

    const mapping = {};
    let valid = true;
    rows.forEach(row => {
        const shortcut = (row.querySelector('[data-field="shortcut"]').value || '').trim();
        if (!shortcut) { valid = false; return; }
        const entry = { component: row.querySelector('[data-field="component"]').value };
        const name = row.querySelector('[data-field="name"]').value.trim();
        if (name) entry.name = name;
        const dc = row.querySelector('[data-field="device_class"]').value;
        if (dc) entry.device_class = dc;
        const icon = row.querySelector('[data-field="icon"]').value.trim();
        if (icon) entry.icon = icon;
        const unit = row.querySelector('[data-field="unit_of_measurement"]').value.trim();
        if (unit) entry.unit_of_measurement = unit;

        // Advanced fields
        const stateClass = row.querySelector('[data-field="state_class"]')?.value || '';
        if (stateClass) entry.state_class = stateClass;
        const entityCat = row.querySelector('[data-field="entity_category"]')?.value || '';
        if (entityCat) entry.entity_category = entityCat;
        const expireStr = row.querySelector('[data-field="expire_after"]')?.value || '';
        if (expireStr !== '') entry.expire_after = parseInt(expireStr);
        const precisionStr = row.querySelector('[data-field="suggested_display_precision"]')?.value || '';
        if (precisionStr !== '') entry.suggested_display_precision = parseInt(precisionStr);
        const forceUpdate = row.querySelector('[data-field="force_update"]')?.checked || false;
        if (forceUpdate) entry.force_update = true;
        const valTpl = row.querySelector('[data-field="value_template"]')?.value?.trim() || '';
        if (valTpl) entry.value_template = valTpl;

        mapping[shortcut] = {...row._extra, ...entry};
    });
    if (!valid) return undefined;
    return mapping;
}
// Guess component, device class and unit of a field from its description.
function _guessMapping(field) {
    // Guess component from field description/type
    let component = 'sensor';
    const desc = (field.description || '').toLowerCase();
    if (desc.includes('switch') || desc.includes('button') || desc.includes('rocker')) component = 'binary_sensor';
    if (desc.includes('alarm') || desc.includes('contact') || desc.includes('occupancy')) component = 'binary_sensor';
    // Guess device class
    let dc = '';
    if (desc.includes('temperature') || desc.includes('temp')) dc = 'temperature';
    else if (desc.includes('humidity')) dc = 'humidity';
    else if (desc.includes('illumina') || desc.includes('lux')) dc = 'illuminance';
    else if (desc.includes('voltage')) dc = 'voltage';
    else if (desc.includes('current') && !desc.includes('currently')) dc = 'current';
    else if (desc.includes('power') || desc.includes('watt')) dc = 'power';
    else if (desc.includes('energy')) dc = 'energy';
    else if (desc.includes('pressure')) dc = 'pressure';
    else if (desc.includes('battery')) dc = 'battery';
    else if (desc.includes('motion')) { dc = 'motion'; component = 'binary_sensor'; }
    else if (desc.includes('window')) { dc = 'window'; component = 'binary_sensor'; }
    else if (desc.includes('door')) { dc = 'door'; component = 'binary_sensor'; }
    // Guess unit
    let unit = '';
    if (dc === 'temperature') unit = '°C';
    else if (dc === 'humidity') unit = '%';
    else if (dc === 'illuminance') unit = 'lx';
    else if (dc === 'voltage') unit = 'V';
    else if (dc === 'current') unit = 'A';
    else if (dc === 'power') unit = 'W';
    else if (dc === 'energy') unit = 'kWh';
    else if (dc === 'pressure') unit = 'hPa';
    else if (dc === 'battery') unit = '%';
    return {component, dc, unit};
}
async function prefillMappingFromFields(eepId) {
    try {
        const resp = await fetch(getApiUrl(`/api/eep/${eepId}`));
        const profile = await resp.json();

        const container = document.getElementById('inline-mapping-rows');
        container.innerHTML = '';
        document.getElementById('inline-mapping-empty').style.display = 'none';

        if (profile.fields && profile.fields.length > 0) {
            for (const field of profile.fields) {
                const shortcut = field.shortcut || '';
                if (!shortcut) continue;
                const {component, dc, unit} = _guessMapping(field);
                addInlineMappingRow(shortcut, component, field.description || '', dc, '', unit);
            }
            showToast(t('mapping_editor.prefilled', 'Fields pre-filled from EEP profile'), 'success');
        } else {
            document.getElementById('inline-mapping-empty').style.display = '';
            showToast(t('mapping_editor.no_fields', 'No fields found in profile'), 'warning');
        }
    } catch (e) {
        showToast(t('mapping_editor.load_fields_failed', 'Failed to load profile fields'), 'danger');
    }
}
async function saveMappingOverride(eepId) {
    const mapping = getInlineMappingData();
    if (mapping === undefined) {
        showToast(t('mapping_editor.need_shortcut', 'All rows must have a shortcut name (or fix YAML errors)'), 'warning');
        return;
    }

    try {
        const resp = await fetch(getApiUrl(`/api/eep/${eepId}/mapping`), {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(mapping)
        });
        if (!resp.ok) {
            const err = await resp.json().catch(() => null);
            throw new Error(err?.detail || t('mapping_editor.save_failed', 'Save failed'));
        }
        showToast(t('mapping_editor.saved', 'Mapping saved'), 'success');
        closeMappingEditor();
        showProfileDetails(eepId);
        // Refresh the profile tree to update "Customized" indicators
        loadProfiles();
    } catch (e) {
        showToast(e.message, 'danger');
    }
}
async function resetMappingOverride(eepId) {
    if (!confirm(t('mapping_editor.reset_confirm', 'Reset mapping to EEP.xml default? Your customization will be removed.'))) return;
    try {
        const resp = await fetch(getApiUrl(`/api/eep/${eepId}/mapping`), { method: 'DELETE' });
        if (!resp.ok) {
            const err = await resp.json().catch(() => null);
            throw new Error(err?.detail || t('mapping_editor.reset_failed', 'Reset failed'));
        }
        showToast(t('mapping_editor.reset_success', 'Mapping reset to default'), 'success');
        showProfileDetails(eepId);
        // Refresh the profile tree to update indicators
        loadProfiles();
    } catch (e) {
        showToast(e.message, 'danger');
    }
}
function profileSourceBadge(p) {
    if (p.source === 'bundled') return `<span class="u-tag">${t('profile.bundled', 'bundled')}</span>`;
    if (p.source === 'bundled_modified') return `<span class="u-tag">${t('profile.bundled_modified', 'bundled, edited')}</span>`;
    return '';
}
async function deleteCustomProfile(eepId, source) {
    const question = source === 'bundled_modified'
        ? t('profile.reset_bundled_confirm', 'Reset {id} to the bundled version? Your version is kept as a .bak file.').replace('{id}', eepId)
        : source === 'bundled'
        ? t('profile.remove_bundled_confirm', 'Remove the bundled profile {id}? It stays removed after updates and can be restored under "Removed bundled profiles".').replace('{id}', eepId)
        : `${t('profile.delete_confirm', 'Delete custom profile')} ${eepId}? ${t('common.cannot_undo', 'This cannot be undone.')}`;
    if (!confirm(question)) return;

    try {
        const response = await fetch(getApiUrl(`/api/eep/custom/${eepId}`), {method: 'DELETE'});
        if (!response.ok) {
            const errData = await response.json().catch(() => null);
            throw new Error(errData?.detail || `Server error (${response.status})`);
        }
        const result = await response.json().catch(() => ({}));
        document.getElementById('profile-details').innerHTML = `<p class="text-muted mb-0">${t('profiles.select_hint', 'Select a profile to view details')}</p>`;
        document.getElementById('profile-usedby').style.display = 'none';
        showProfileList();
        loadProfiles();
        const done = result.status === 'reset' ? t('profile.reset_done', 'Profile reset to the bundled version')
            : result.status === 'hidden' ? t('profile.removed', 'Profile removed')
            : t('profile.deleted', 'Profile deleted');
        showToast(`${done}: ${eepId}`, 'success');
    } catch (error) {
        showToast(error.message, 'danger');
    }
}
async function restoreBundledProfile(eepId) {
    try {
        const response = await fetch(getApiUrl(`/api/eep/custom/${eepId}/restore`), {method: 'POST'});
        if (!response.ok) {
            const errData = await response.json().catch(() => null);
            throw new Error(errData?.detail || `Server error (${response.status})`);
        }
        loadProfiles();
        showToast(`${t('profile.restored', 'Profile restored')}: ${eepId}`, 'success');
    } catch (error) {
        showToast(error.message, 'danger');
    }
}
async function editCustomProfile(eepId) {
    try {
        const response = await fetch(getApiUrl(`/api/eep/${eepId}`));
        const profile = await response.json();

        if (!profile.is_custom) {
            showToast(t('profile.only_custom_editable', 'Only custom profiles can be edited'), 'danger');
            return;
        }

        // Reset text mode before populating
        _resetHaTextMode();

        // Populate the form with existing data
        const form = document.getElementById('custom-profile-form');
        form.querySelector('[name="rorg"]').value = profile.rorg;
        form.querySelector('[name="func"]').value = profile.func;
        form.querySelector('[name="type"]').value = profile.type;
        form.querySelector('[name="description"]').value = profile.description;
        form.querySelector('[name="fields"]').value = profile.fields.length
            ? JSON.stringify(profile.fields, null, 2)
            : '';

        // Populate HA mapping builder
        populateHaMapping(profile.ha_mapping || {});

        // Mark as editing (store original eep_id)
        form.dataset.editEepId = eepId;

        await _openProfileEditor(null, `${t('profile.edit', 'Edit Profile')}: ${eepId}`);
    } catch (error) {
        showToast(t('profile.load_edit_failed', 'Failed to load profile for editing'), 'danger');
    }
}
async function forkStandardProfile(eepId) {
    try {
        const response = await fetch(getApiUrl(`/api/eep/${eepId}`));
        const profile = await response.json();

        // Also fetch mapping override if exists
        const mappingResp = await fetch(getApiUrl(`/api/eep/${eepId}/mapping`));
        const mappingData = await mappingResp.json();

        // Reset text mode before populating
        _resetHaTextMode();

        // Populate the form with standard profile data
        const form = document.getElementById('custom-profile-form');
        form.reset();
        delete form.dataset.editEepId;
        form.querySelector('[name="rorg"]').value = profile.rorg;
        form.querySelector('[name="func"]').value = profile.func;
        form.querySelector('[name="type"]').value = profile.type;
        form.querySelector('[name="description"]').value = profile.description;
        form.querySelector('[name="fields"]').value = profile.fields.length
            ? JSON.stringify(profile.fields, null, 2)
            : '';

        // Populate HA mapping from override or default
        const effectiveMapping = mappingData.mapping || {};
        populateHaMapping(effectiveMapping);

        await _openProfileEditor(null, `${t('modal.fork_title', 'Fork Standard Profile')}: ${eepId}`);
    } catch (error) {
        showToast(t('profile.load_fork_failed', 'Failed to load profile for forking'), 'danger');
    }
}
function addHaMappingRow(shortcut = '', component = 'binary_sensor', name = '', deviceClass = '', icon = '', unit = '', opts = {}) {
    const container = document.getElementById('ha-mapping-rows');
    const emptyMsg = document.getElementById('ha-mapping-empty');
    if (emptyMsg) emptyMsg.style.display = 'none';

    const rowId = _haRowCounter++;
    const stateClass = opts.state_class || '';
    const entityCategory = opts.entity_category || '';
    const expireAfter = opts.expire_after != null ? opts.expire_after : '';
    const forceUpdate = opts.force_update || false;
    const precision = opts.suggested_display_precision != null ? opts.suggested_display_precision : '';
    const valueTemplate = opts.value_template || '';

    const row = document.createElement('div');
    row.className = 'ha-mapping-row border rounded p-2 mb-2';
    row.innerHTML = `
        <div class="row g-2 align-items-end">
            <div class="col-6 col-xl-2">
                <label class="form-label small">${t('mapping_editor.field_shortcut', 'Shortcut')}</label>
                <input type="text" class="form-control form-control-sm" placeholder="AL" value="${shortcut}"
                       data-field="shortcut">
            </div>
            <div class="col-6 col-xl-2">
                <label class="form-label small">${t('mapping_editor.field_component', 'Component')}</label>
                <select class="form-select form-select-sm" data-field="component" onchange="onComponentChange(this)">
                    <option value="binary_sensor" ${component === 'binary_sensor' ? 'selected' : ''}>binary_sensor</option>
                    <option value="sensor" ${component === 'sensor' ? 'selected' : ''}>sensor</option>
                    <option value="switch" ${component === 'switch' ? 'selected' : ''}>switch</option>
                    <option value="light" ${component === 'light' ? 'selected' : ''}>light</option>
                    <option value="cover" ${component === 'cover' ? 'selected' : ''}>cover</option>
                    <option value="climate" ${component === 'climate' ? 'selected' : ''}>climate</option>
                    <option value="fan" ${component === 'fan' ? 'selected' : ''}>fan</option>
                </select>
            </div>
            <div class="col-6 col-xl-2">
                <label class="form-label small">${t('mapping_editor.field_name', 'Name')}</label>
                <input type="text" class="form-control form-control-sm" placeholder="Alarm" value="${name}"
                       data-field="name">
            </div>
            <div class="col-6 col-xl-2">
                <label class="form-label small">${t('mapping_editor.field_device_class', 'Device Class')}</label>
                <select class="form-select form-select-sm" data-field="device_class">
                    ${getDeviceClassOptions(component, deviceClass)}
                </select>
            </div>
            <div class="col-6 col-xl-2">
                <label class="form-label small">${t('mapping_editor.field_icon', 'Icon')}</label>
                <input type="text" class="form-control form-control-sm" placeholder="mdi:alert" value="${icon}"
                       data-field="icon">
            </div>
            <div class="col-6 col-xl-1">
                <label class="form-label small">${t('mapping_editor.field_unit', 'Unit')}</label>
                <input type="text" class="form-control form-control-sm" placeholder="" value="${unit}"
                       data-field="unit_of_measurement">
            </div>
            <div class="col-6 col-xl-1">
                <button type="button" class="btn btn-sm btn-outline-danger" onclick="removeHaMappingRow(this)" title="${t('mapping_editor.field_remove', 'Remove')}">
                    <i class="bi bi-trash"></i>
                </button>
            </div>
        </div>
        <div class="mt-1">
            <a class="small text-muted text-decoration-none" data-bs-toggle="collapse" href="#ha-adv-${rowId}" role="button" aria-expanded="false">
                <i class="bi bi-chevron-right"></i> ${t('mapping_editor.advanced', 'Advanced')}
            </a>
            <div class="collapse" id="ha-adv-${rowId}">
                <div class="row g-2 mt-1">
                    <div class="col-6 col-xl-2">
                        <label class="form-label small">${t('mapping_editor.field_state_class', 'State Class')}</label>
                        <select class="form-select form-select-sm" data-field="state_class">
                            <option value="" ${!stateClass ? 'selected' : ''}>${t('mapping_editor.none', '(none)')}</option>
                            <option value="measurement" ${stateClass === 'measurement' ? 'selected' : ''}>measurement</option>
                            <option value="total" ${stateClass === 'total' ? 'selected' : ''}>total</option>
                            <option value="total_increasing" ${stateClass === 'total_increasing' ? 'selected' : ''}>total_increasing</option>
                        </select>
                    </div>
                    <div class="col-6 col-xl-2">
                        <label class="form-label small">${t('mapping_editor.field_entity_category', 'Entity Category')}</label>
                        <select class="form-select form-select-sm" data-field="entity_category">
                            <option value="" ${!entityCategory ? 'selected' : ''}>${t('mapping_editor.none', '(none)')}</option>
                            <option value="diagnostic" ${entityCategory === 'diagnostic' ? 'selected' : ''}>diagnostic</option>
                            <option value="config" ${entityCategory === 'config' ? 'selected' : ''}>config</option>
                        </select>
                    </div>
                    <div class="col-6 col-xl-2">
                        <label class="form-label small">${t('mapping_editor.field_expire_after', 'Expire After (s)')}</label>
                        <input type="number" class="form-control form-control-sm" placeholder="" value="${expireAfter}" data-field="expire_after" min="0">
                    </div>
                    <div class="col-6 col-xl-2">
                        <label class="form-label small">${t('mapping_editor.field_precision', 'Precision')}</label>
                        <input type="number" class="form-control form-control-sm" placeholder="" value="${precision}" data-field="suggested_display_precision" min="0" max="10">
                    </div>
                    <div class="col-6 col-xl-2 d-flex align-items-end">
                        <div class="form-check mb-2">
                            <input class="form-check-input" type="checkbox" data-field="force_update" ${forceUpdate ? 'checked' : ''}>
                            <label class="form-check-label small">${t('mapping_editor.field_force_update', 'Force Update')}</label>
                        </div>
                    </div>
                </div>
                <div class="row g-2 mt-1">
                    <div class="col-12 col-xl-6">
                        <label class="form-label small">${t('mapping_editor.field_value_template', 'Value Template')}</label>
                        <input type="text" class="form-control form-control-sm font-monospace" placeholder="auto-generated" value="${valueTemplate.replace(/"/g, '&quot;')}" data-field="value_template">
                    </div>
                </div>
            </div>
        </div>
    `;

    // Rotate chevron on collapse toggle
    const collapseEl = row.querySelector('.collapse');
    collapseEl.addEventListener('show.bs.collapse', () => {
        row.querySelector('.bi-chevron-right')?.classList.replace('bi-chevron-right', 'bi-chevron-down');
    });
    collapseEl.addEventListener('hide.bs.collapse', () => {
        row.querySelector('.bi-chevron-down')?.classList.replace('bi-chevron-down', 'bi-chevron-right');
    });

    container.appendChild(row);
}
function removeHaMappingRow(btn) {
    const row = btn.closest('.ha-mapping-row');
    row.remove();
    const container = document.getElementById('ha-mapping-rows');
    if (container.children.length === 0) {
        document.getElementById('ha-mapping-empty').style.display = '';
    }
}
function onComponentChange(select) {
    const row = select.closest('.ha-mapping-row');
    const dcSelect = row.querySelector('[data-field="device_class"]');
    const component = select.value;
    dcSelect.innerHTML = getDeviceClassOptions(component, '');
}
function collectHaMapping() {
    const rows = document.querySelectorAll('.ha-mapping-row');
    if (rows.length === 0) return null;

    const mapping = {};
    let valid = true;

    rows.forEach(row => {
        const shortcut = (row.querySelector('[data-field="shortcut"]').value || '').trim();
        if (!shortcut) {
            valid = false;
            return;
        }

        const entry = {
            component: row.querySelector('[data-field="component"]').value
        };

        const name = row.querySelector('[data-field="name"]').value.trim();
        if (name) entry.name = name;

        const dc = row.querySelector('[data-field="device_class"]').value;
        if (dc) entry.device_class = dc;

        const icon = row.querySelector('[data-field="icon"]').value.trim();
        if (icon) entry.icon = icon;

        const unit = row.querySelector('[data-field="unit_of_measurement"]').value.trim();
        if (unit) entry.unit_of_measurement = unit;

        // Advanced fields
        const stateClass = row.querySelector('[data-field="state_class"]')?.value || '';
        if (stateClass) entry.state_class = stateClass;
        const entityCat = row.querySelector('[data-field="entity_category"]')?.value || '';
        if (entityCat) entry.entity_category = entityCat;
        const expireStr = row.querySelector('[data-field="expire_after"]')?.value || '';
        if (expireStr !== '') entry.expire_after = parseInt(expireStr);
        const precisionStr = row.querySelector('[data-field="suggested_display_precision"]')?.value || '';
        if (precisionStr !== '') entry.suggested_display_precision = parseInt(precisionStr);
        const forceUpdate = row.querySelector('[data-field="force_update"]')?.checked || false;
        if (forceUpdate) entry.force_update = true;
        const valTpl = row.querySelector('[data-field="value_template"]')?.value?.trim() || '';
        if (valTpl) entry.value_template = valTpl;

        mapping[shortcut] = {...row._extra, ...entry};
    });

    if (!valid) return undefined; // signal validation error
    return Object.keys(mapping).length > 0 ? mapping : null;
}
function populateHaMapping(haMapping) {
    const container = document.getElementById('ha-mapping-rows');
    container.innerHTML = '';

    if (!haMapping || Object.keys(haMapping).length === 0) {
        document.getElementById('ha-mapping-empty').style.display = '';
        return;
    }

    document.getElementById('ha-mapping-empty').style.display = 'none';

    for (const [shortcut, config] of Object.entries(haMapping)) {
        addHaMappingRow(
            shortcut,
            config.component || 'binary_sensor',
            config.name || '',
            config.device_class || '',
            config.icon || '',
            config.unit_of_measurement || '',
            {
                state_class: config.state_class,
                entity_category: config.entity_category,
                expire_after: config.expire_after,
                force_update: config.force_update,
                suggested_display_precision: config.suggested_display_precision,
                value_template: config.value_template
            }
        );
        _keepRowExtras(container.lastElementChild, config);
    }
}
async function saveCustomProfile() {
    const form = document.getElementById('custom-profile-form');
    const formData = new FormData(form);

    // Validate required fields (HTML 'required' doesn't work with onclick)
    const rorg = (formData.get('rorg') || '').trim();
    const func = (formData.get('func') || '').trim();
    const type = (formData.get('type') || '').trim();
    const description = (formData.get('description') || '').trim();

    if (!rorg || !func || !type) {
        showToast(t('toast.rorg_func_type_required', 'RORG, FUNC, and TYPE are required'), 'danger');
        return;
    }
    if (!description) {
        showToast(t('toast.description_required', 'Description is required'), 'danger');
        return;
    }

    try {
        // JSON as before; a YAML list is accepted and saved as the same JSON data
        const parsed = parseFieldsText(formData.get('fields'));
        if (parsed.error) {
            showToast(parsed.error, 'danger');
            return;
        }
        const fields = parsed.fields;

        // Collect HA mapping from builder (visual or text mode)
        const haMapping = getHaMappingData();
        if (haMapping === undefined) {
            showToast(t('mapping_editor.ha_need_shortcut', 'HA Mapping: All rows need a Shortcut (or fix YAML errors)'), 'danger');
            return;
        }

        // Check if we're editing or creating
        const editEepId = form.dataset.editEepId;
        const url = editEepId
            ? getApiUrl(`/api/eep/custom/${editEepId}`)
            : getApiUrl('/api/eep/custom');
        const method = editEepId ? 'PUT' : 'POST';

        const payload = {
            rorg: rorg,
            func: func,
            type: type,
            description: description,
            fields: fields
        };
        if (haMapping) {
            payload.ha_mapping = haMapping;
        }

        const response = await fetch(url, {
            method: method,
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify(payload)
        });

        if (!response.ok) {
            const errData = await response.json().catch(() => null);
            const detail = errData?.detail || `Server error (${response.status})`;
            throw new Error(detail);
        }

        closeProfileEditor();
        loadProfiles();
        showToast(editEepId ? t('modal.profile_updated', 'Custom profile updated') : t('modal.profile_saved', 'Custom profile created'), 'success');
        // Show the profile details (use editEepId for updates, compute from form for new)
        const showEepId = editEepId || `${rorg.toUpperCase().replace('0X','')}-${func.toUpperCase().replace('0X','').padStart(2,'0')}-${type.toUpperCase().replace('0X','').padStart(2,'0')}`;
        showProfileDetails(showEepId);
    } catch (error) {
        showToast(error.message, 'danger');
    }
}
function filterProfiles() {
    const query = document.getElementById('profile-search').value.toLowerCase();
    const container = document.getElementById('eep-tree');
    const allItems = container.querySelectorAll('.eep-item');

    if (!query) {
        // Reset: show all elements, then re-collapse standard tree nodes
        container.querySelectorAll('*').forEach(el => el.style.display = '');
        container.querySelectorAll('[id^="rorg-"], [id^="func-"]').forEach(el => {
            el.style.display = 'none';
        });
        return;
    }

    // Hide everything inside the container first
    Array.from(container.children).forEach(child => child.style.display = 'none');
    allItems.forEach(item => item.style.display = 'none');
    // FUNC groups without a match stay hidden too (their header is no item)
    container.querySelectorAll('[id^="rorg-"] > div').forEach(el => el.style.display = 'none');
    container.querySelectorAll('[id^="rorg-"], [id^="func-"]').forEach(el => {
        el.style.display = 'none';
    });

    // Show matching items and expand their parent chain
    let matchCount = 0;
    allItems.forEach(item => {
        const text = item.dataset.search || item.textContent.toLowerCase();
        if (text.includes(query)) {
            matchCount++;
            item.style.display = '';
            // Walk up and show all ancestor nodes up to the container
            let parent = item.parentElement;
            while (parent && parent !== container) {
                parent.style.display = '';
                parent = parent.parentElement;
            }
        }
    });
}

// === Profile editor (a view inside the profiles page, not a modal) ===
let _profileEditorDirty = false;
let _profileDevices = [];

function _profileEditorOpen() {
    const v = document.getElementById('profile-editor-view');
    return !!v && v.style.display !== 'none';
}
function _profileForm() { return document.getElementById('custom-profile-form'); }

async function _openProfileEditor(titleKey, titleText) {
    const el = document.getElementById('profile-editor-title');
    if (titleKey) { el.dataset.i18n = titleKey; titleText = t(titleKey, 'Create Custom EEP Profile'); }
    else delete el.dataset.i18n;
    el.textContent = titleText;
    document.getElementById('profile-list-view').style.display = 'none';
    document.getElementById('profile-editor-view').style.display = '';
    setTop(titleText, leaveProfileEditor);
    window.scrollTo(0, 0);
    _profileDevices = await _fetchDevices();
    updateFieldsCheck();
    updateProfileSaveNote();
    _profileEditorDirty = false;
}
function newCustomProfile() {
    const form = _profileForm();
    form.reset();
    delete form.dataset.editEepId;
    _resetHaTextMode();
    populateHaMapping({});
    _openProfileEditor('modal.custom_profile_title');
}
function closeProfileEditor() {
    const form = _profileForm();
    form.reset();
    delete form.dataset.editEepId;
    document.getElementById('ha-mapping-rows').innerHTML = '';
    document.getElementById('ha-mapping-empty').style.display = '';
    _resetHaTextMode();
    document.getElementById('profile-paste-card').style.display = 'none';
    document.getElementById('profile-paste').value = '';
    document.getElementById('profile-paste-msg').textContent = '';
    _profileEditorDirty = false;
    document.getElementById('profile-editor-view').style.display = 'none';
    document.getElementById('profile-list-view').style.display = '';
    if (_selectedProfile) setTop(_selectedProfile, showProfileList); else setTop(PAGE_TITLES.profiles);
    window.scrollTo(0, 0);
}
// Leave the editor; asks first when there are unsaved changes.
function leaveProfileEditor(after) {
    const go = () => { closeProfileEditor(); if (typeof after === 'function') after(); };
    if (!_profileEditorDirty) return go();
    showConfirmDialog(
        t('editor.discard_title', 'Discard changes?'),
        escapeHtml(t('editor.discard_body', 'Your changes to this profile are not saved.')),
        t('editor.discard', 'Discard'), 'btn-danger', go);
}
function initProfileEditor() {
    const form = _profileForm();
    if (!form) return;
    // Any edit, also inside the generated mapping rows (events bubble)
    form.addEventListener('input', () => { _profileEditorDirty = true; });
    form.addEventListener('change', () => { _profileEditorDirty = true; });
    form.querySelector('[name="fields"]').addEventListener('input', updateFieldsCheck);
    ['rorg', 'func', 'type'].forEach(n => form.querySelector(`[name="${n}"]`).addEventListener('input', updateProfileSaveNote));
    // Menu clicks while editing must not lose work silently
    const orig = window.navigateTo;
    window.navigateTo = function(page) {
        if (!_profileEditorOpen()) return orig(page);
        leaveProfileEditor(() => orig(page));
    };
}

// --- fields text: JSON as before, a YAML list is accepted too ---
function parseFieldsText(text) {
    text = (text || '').trim();
    if (!text) return {fields: []};
    let data, yaml = false;
    try {
        data = JSON.parse(text);
    } catch (je) {
        if (!_isJsYamlAvailable()) return {error: je.message};
        try { data = jsyaml.load(text); yaml = true; } catch (ye) { return {error: je.message}; }
    }
    if (!Array.isArray(data)) return {error: t('toast.fields_json_array', 'Fields must be a JSON array')};
    return {fields: data, yaml};
}

// --- live check under the fields: validity, overlaps, bits per byte ---
function _byteCount(rorg, fields) {
    let need = 1;
    fields.forEach(f => {
        if (Number.isFinite(+f.offset) && Number.isFinite(+f.size)) need = Math.max(need, Math.ceil((+f.offset + +f.size) / 8));
    });
    const base = rorg === 'A5' ? 4 : (rorg === 'F6' || rorg === 'D5') ? 1 : 1;
    return Math.max(base, need);
}
function updateFieldsCheck() {
    const form = _profileForm();
    const check = document.getElementById('fields-check');
    const bitsEl = document.getElementById('fields-bits');
    if (!form || !check) return;
    const rorg = (form.querySelector('[name="rorg"]').value || '').trim().toUpperCase().replace('0X', '');
    const parsed = parseFieldsText(form.querySelector('[name="fields"]').value);
    const icon = (cls, col) => `<i class="bi ${cls}" style="color:${col}"></i>`;
    if (parsed.error) {
        check.innerHTML = `${icon('bi-x-circle-fill', 'var(--u-bad)')}<span>${escapeHtml(t('editor.invalid_json', 'Not valid JSON'))}: ${escapeHtml(parsed.error)}</span>`;
        bitsEl.innerHTML = '';
        return;
    }
    const fields = parsed.fields;
    if (!fields.length) {
        check.innerHTML = `<span class="u-mut">${escapeHtml(t('editor.no_fields_yet', 'No fields yet. Without fields the profile decodes nothing.'))}</span>`;
        bitsEl.innerHTML = '';
        return;
    }
    const warn = [];
    const nBytes = _byteCount(rorg, fields.filter(f => f && typeof f === 'object'));
    const owner = new Array(nBytes * 8).fill(null);
    const overlap = new Set();
    const names = [];
    fields.forEach((f, i) => {
        if (!f || typeof f !== 'object') { warn.push(t('editor.field_not_object', 'Entry {n} is not an object').replace('{n}', i + 1)); return; }
        const sc = f.shortcut ? String(f.shortcut) : `#${i + 1}`;
        const off = +f.offset, size = +f.size;
        if (!f.shortcut) warn.push(t('editor.field_no_shortcut', 'Field {n} has no shortcut').replace('{n}', i + 1));
        if (!Number.isFinite(off) || !Number.isFinite(size) || size < 1 || f.offset == null || f.size == null) {
            warn.push(t('editor.field_no_pos', 'Field {f} needs offset and size').replace('{f}', sc));
            return;
        }
        names.push(`${sc} ${t('editor.at_offset', 'at offset')} ${off}`);
        for (let b = off; b < off + size; b++) {
            if (owner[b] !== null && owner[b] !== sc) overlap.add(`${owner[b]} / ${sc}`);
            else owner[b] = sc;
        }
    });
    overlap.forEach(o => warn.push(t('editor.overlap', 'Overlap: {a}').replace('{a}', o)));
    const n = fields.length;
    const head = `${n} ${n === 1 ? t('editor.field_one', 'field') : t('editor.field_many', 'fields')}: ${names.slice(0, 6).join(', ')}${names.length > 6 ? ', ...' : ''}`;
    check.innerHTML = warn.length
        ? `${icon('bi-exclamation-triangle-fill', 'var(--u-warn)')}<span>${escapeHtml(head)}. ${escapeHtml(warn.join('. '))}</span>`
        : `${icon('bi-check-circle-fill', 'var(--u-ok)')}<span>${escapeHtml(head)}</span>`;

    // Bit bar: one row of 8 per byte; the LRN bit of A5 is offset 28
    let html = '';
    for (let by = 0; by < nBytes; by++) {
        let cells = '';
        for (let bit = 0; bit < 8; bit++) {
            const o = by * 8 + bit;
            const sc = owner[o];
            const lrn = rorg === 'A5' && o === 28;
            const clash = sc && [...overlap].some(x => x.split(' / ').includes(sc));
            const first = sc && owner[o - 1] !== sc;
            const cls = [sc ? 'u-u' : '', lrn ? 'u-l' : '', clash ? 'u-o' : ''].filter(Boolean).join(' ');
            const title = lrn ? `${t('editor.lrn_bit', 'Learn bit')}${sc ? ': ' + sc : ''}` : (sc || '');
            cells += `<i class="${cls}" title="${escapeHtml(title)}">${first ? escapeHtml(String(sc).slice(0, 3)) : (lrn && !sc ? 'L' : '')}</i>`;
        }
        const label = (rorg === 'A5' || rorg === 'F6' || rorg === 'D5') ? `DB${nBytes - 1 - by}` : `${t('editor.byte', 'Byte')} ${by}`;
        html += `<div><div class="u-by">${cells}</div><small class="u-mut u-num">${escapeHtml(label)}, ${escapeHtml(t('editor.offset_range', 'Offset {a} to {b}').replace('{a}', by * 8).replace('{b}', by * 8 + 7))}</small></div>`;
    }
    if (rorg === 'A5') html += `<small class="u-mut" style="grid-column:1/-1">${escapeHtml(t('editor.lrn_note', 'L is the learn bit of the telegram, not a reading (offset 28).'))}</small>`;
    bitsEl.innerHTML = html;
}

// How many devices get fresh entities when this profile is saved.
function updateProfileSaveNote() {
    const form = _profileForm();
    const el = document.getElementById('profile-save-note');
    if (!form || !el) return;
    const z = (v) => (v || '').trim().toUpperCase().replace('0X', '');
    const id = form.dataset.editEepId
        || `${z(form.querySelector('[name="rorg"]').value)}-${z(form.querySelector('[name="func"]').value).padStart(2, '0')}-${z(form.querySelector('[name="type"]').value).padStart(2, '0')}`;
    const n = _devicesOnEep(_profileDevices, id).length;
    el.textContent = n
        ? t(n === 1 ? 'editor.save_note_one' : 'editor.save_note_many', n === 1 ? 'After saving, 1 device gets its entities refreshed right away.' : 'After saving, {n} devices get their entities refreshed right away.').replace('{n}', n)
        : t('editor.save_note_none', 'No device uses this profile yet.');
}

// --- examples (add, never overwrite) ---
const PROFILE_EXAMPLES = {
    // Staufix: copied from the README (offset 31, recorded on a real device)
    staufix: {
        identity: {rorg: 'A5', func: '30', type: '03', description: 'Kessel Staufix'},
        fields: [{shortcut: 'AL', description: 'Alarm', offset: 31, size: 1, type: 'enum',
            values: [{value: '0', description: 'No alarm'}, {value: '1', description: 'Alarm active'}]}],
        mapping: {AL: {component: 'binary_sensor', name: 'Alarm', device_class: 'safety', icon: 'mdi:water-alert'}}
    },
    temp: {
        identity: {rorg: 'A5', func: '04', type: '01', description: 'Temperature and humidity'},
        fields: [
            {shortcut: 'HUM', description: 'Humidity', offset: 8, size: 8, type: 'value', unit: '%', min: 0, max: 250, scale_min: 0, scale_max: 100},
            {shortcut: 'TMP', description: 'Temperature', offset: 16, size: 8, type: 'value', unit: '°C', min: 0, max: 250, scale_min: 0, scale_max: 40}],
        mapping: {
            HUM: {component: 'sensor', name: 'Humidity', device_class: 'humidity', unit_of_measurement: '%', icon: 'mdi:water-percent'},
            TMP: {component: 'sensor', name: 'Temperature', device_class: 'temperature', unit_of_measurement: '°C', icon: 'mdi:thermometer'}}
    },
    contact: {
        identity: {rorg: 'D5', func: '00', type: '01', description: 'Single input contact'},
        fields: [{shortcut: 'CO', description: 'Contact', offset: 7, size: 1, type: 'enum',
            values: [{value: '0', description: 'open'}, {value: '1', description: 'closed'}]}],
        mapping: {CO: {component: 'binary_sensor', name: 'Contact', device_class: 'opening'}}
    }
};
// Current mapping of the editor, in either mode. undefined = invalid input.
function _editorMapping() {
    const m = getHaMappingData();
    return m === undefined ? undefined : (m || {});
}
function _setEditorMapping(mapping) {
    if (_haTextMode) document.getElementById('ha-mapping-yaml').value = Object.keys(mapping).length ? jsyaml.dump(mapping, {lineWidth: -1}) : '';
    else populateHaMapping(mapping);
}
function insertProfileExample(key) {
    const ex = PROFILE_EXAMPLES[key];
    const form = _profileForm();
    const cur = parseFieldsText(form.querySelector('[name="fields"]').value);
    const mapping = _editorMapping();
    if (cur.error || mapping === undefined) {
        showToast(t('editor.fix_first', 'Fix the errors in fields or mapping first'), 'warning');
        return;
    }
    // Identity only fills an empty header; existing values stay.
    const idf = ['rorg', 'func', 'type', 'description'].map(n => form.querySelector(`[name="${n}"]`));
    if (idf.every(el => !el.value.trim())) idf.forEach(el => { el.value = ex.identity[el.name]; });
    const have = new Set(cur.fields.map(f => f && f.shortcut));
    const fields = cur.fields.concat(ex.fields.filter(f => !have.has(f.shortcut)));
    form.querySelector('[name="fields"]').value = JSON.stringify(fields, null, 2);
    const merged = Object.assign({}, ex.mapping, mapping); // the user's entries win
    _setEditorMapping(merged);
    _profileEditorDirty = true;
    updateFieldsCheck();
    updateProfileSaveNote();
    showToast(t('editor.example_added', 'Example added'), 'success');
}

// --- paste a whole profile (does not save) ---
function toggleProfilePaste() {
    const card = document.getElementById('profile-paste-card');
    card.style.display = card.style.display === 'none' ? '' : 'none';
    if (card.style.display !== 'none') document.getElementById('profile-paste').focus();
}
// Understands what custom profiles are saved as ({profile, ha_mapping}), a flat
// profile, a bare fields list, or a bare mapping. Returns {identity, fields, mapping} or {error}.
function parseWholeProfile(text) {
    text = (text || '').trim();
    if (!text) return {error: t('editor.paste_empty', 'Nothing pasted yet')};
    let data;
    try { data = JSON.parse(text); }
    catch (je) {
        if (!_isJsYamlAvailable()) return {error: t('toast.yaml_not_loaded', 'YAML library not loaded. Please reload the page.')};
        try { data = jsyaml.load(text); }
        catch (ye) { return {error: `${t('toast.yaml_parse_error', 'YAML parse error')}: ${ye.message}`}; }
    }
    if (!data || typeof data !== 'object') return {error: t('editor.paste_shape', 'Expected a profile as YAML or JSON (profile and ha_mapping, or a fields list).')};
    let prof = null, fields = null, mapping = null;
    if (Array.isArray(data)) fields = data;
    else if (data.profile && typeof data.profile === 'object') { prof = data.profile; fields = prof.fields; mapping = data.ha_mapping; }
    else if ('rorg' in data || 'fields' in data) { prof = data; fields = data.fields; mapping = data.ha_mapping; }
    else if (Object.values(data).length && Object.values(data).every(v => v && typeof v === 'object' && !Array.isArray(v))) mapping = data;
    else return {error: t('editor.paste_shape', 'Expected a profile as YAML or JSON (profile and ha_mapping, or a fields list).')};
    const errs = [];
    if (fields != null) {
        if (!Array.isArray(fields)) errs.push(t('toast.fields_json_array', 'Fields must be a JSON array'));
        else fields.forEach((f, i) => {
            if (!f || typeof f !== 'object' || Array.isArray(f)) errs.push(t('editor.field_not_object', 'Entry {n} is not an object').replace('{n}', i + 1));
            else if (!f.shortcut) errs.push(t('editor.field_no_shortcut', 'Field {n} has no shortcut').replace('{n}', i + 1));
            else if (!Number.isFinite(+f.offset) || !Number.isFinite(+f.size) || f.offset == null || f.size == null) errs.push(t('editor.field_no_pos', 'Field {f} needs offset and size').replace('{f}', f.shortcut));
        });
    }
    if (mapping != null) {
        if (typeof mapping !== 'object' || Array.isArray(mapping) || Object.values(mapping).some(v => !v || typeof v !== 'object'))
            errs.push(t('editor.paste_bad_mapping', 'ha_mapping must list shortcuts with their settings'));
    }
    if (errs.length) return {error: errs.join('. ')};
    const identity = {};
    if (prof) {
        // YAML turns 03 into the number 3, so pad like the server does
        ['rorg', 'func', 'type'].forEach(n => {
            if (prof[n] != null) identity[n] = String(prof[n]).trim().toUpperCase().replace('0X', '').padStart(n === 'rorg' ? 0 : 2, '0');
        });
        if (prof.description != null) identity.description = String(prof.description);
    }
    if (!Object.keys(identity).length && fields == null && mapping == null) return {error: t('editor.paste_nothing', 'No profile data found in the text')};
    return {identity, fields, mapping};
}
function applyPastedProfile() {
    const msg = document.getElementById('profile-paste-msg');
    const res = parseWholeProfile(document.getElementById('profile-paste').value);
    if (res.error) {
        msg.style.color = 'var(--u-bad)';
        msg.textContent = res.error;
        return;
    }
    const form = _profileForm();
    const idNames = Object.keys(res.identity);
    const hasContent = idNames.some(n => form.querySelector(`[name="${n}"]`).value.trim())
        || (res.fields != null && form.querySelector('[name="fields"]').value.trim())
        || (res.mapping != null && (_haTextMode ? document.getElementById('ha-mapping-yaml').value.trim() : document.querySelectorAll('.ha-mapping-row').length));
    const apply = () => {
        idNames.forEach(n => { form.querySelector(`[name="${n}"]`).value = res.identity[n]; });
        if (res.fields != null) form.querySelector('[name="fields"]').value = res.fields.length ? JSON.stringify(res.fields, null, 2) : '';
        if (res.mapping != null) { _resetHaTextMode(); populateHaMapping(res.mapping); }
        _profileEditorDirty = true;
        updateFieldsCheck();
        updateProfileSaveNote();
        document.getElementById('profile-paste').value = '';
        msg.textContent = '';
        document.getElementById('profile-paste-card').style.display = 'none';
        showToast(t('editor.paste_done', 'Profile applied. Check it and click Save Profile.'), 'success');
    };
    if (!hasContent) return apply();
    showConfirmDialog(t('editor.paste_overwrite_title', 'Replace what is in the editor?'),
        escapeHtml(t('editor.paste_overwrite_body', 'The pasted parts replace the same parts of the editor. Nothing is saved yet.')),
        t('editor.paste_apply', 'Check and apply'), 'btn-primary', apply);
}

// "Auto-fill from Fields" for the editor's mapping: adds missing shortcuts only.
function prefillHaMappingFromFields() {
    if (_haTextMode) {
        showToast(t('editor.autofill_visual', 'Switch to visual mode to auto-fill'), 'warning');
        return;
    }
    const cur = parseFieldsText(_profileForm().querySelector('[name="fields"]').value);
    const mapping = _editorMapping();
    if (cur.error || mapping === undefined) {
        showToast(t('editor.fix_first', 'Fix the errors in fields or mapping first'), 'warning');
        return;
    }
    let added = 0;
    cur.fields.forEach(f => {
        if (!f || !f.shortcut || mapping[f.shortcut]) return;
        const g = _guessMapping(f);
        const e = {component: g.component, name: f.description || ''};
        if (!e.name) delete e.name;
        if (g.dc) e.device_class = g.dc;
        if (g.unit) e.unit_of_measurement = g.unit;
        mapping[f.shortcut] = e;
        added++;
    });
    populateHaMapping(mapping);
    _profileEditorDirty = true;
    showToast(added ? t('mapping_editor.prefilled', 'Fields pre-filled from EEP profile') : t('mapping_editor.no_fields', 'No fields found in profile'), added ? 'success' : 'warning');
}
