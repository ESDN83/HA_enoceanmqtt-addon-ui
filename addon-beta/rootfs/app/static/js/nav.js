// Extracted from templates/index.html. Classic script, no modules:
// the inline onclick handlers call these by bare name, so they must stay global.

// Which page is showing. Written by navigateTo, read by nobody else.
let currentPage = 'dashboard';

const PAGE_TITLES = {
    'dashboard': 'nav.dashboard', 'devices': 'nav.devices', 'profiles': 'nav.profiles',
    'teach-in': 'nav.add_device', 'settings': 'nav.settings',
};
let _topBack = null;

// Title of the phone bar. `title` is an i18n key, or plain text (a device
// name). With `back` (a function) the menu button becomes a back button.
function setTop(title, back) {
    const el = document.getElementById('top-title');
    if (Object.values(PAGE_TITLES).includes(title)) {
        el.dataset.i18n = title;
        el.textContent = t(title, el.textContent);
    } else {
        delete el.dataset.i18n;
        el.textContent = title;
    }
    _topBack = back || null;
    const btn = document.getElementById('top-lead');
    btn.innerHTML = `<i class="bi bi-${back ? 'arrow-left' : 'list'}"></i>`;
    btn.setAttribute('aria-label', back ? t('common.back', 'Back') : 'Menu');
}
function topLead() { if (_topBack) _topBack(); else toggleSidebar(); }

// Highlight a menu entry without loading its page, for a view that belongs
// to another page than the one it sits in (editing a device).
function markNav(page) {
    document.querySelectorAll('[data-page]').forEach(a => {
        const on = a.dataset.page === page;
        a.classList.toggle('u-on', on);
        if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
}

function toggleSidebar() {
    const sidebar = document.getElementById('sidebar');
    const backdrop = document.getElementById('sidebar-backdrop');
    sidebar.classList.toggle('show');
    backdrop.classList.toggle('show');
}
function closeSidebar() {
    const sidebar = document.getElementById('sidebar');
    const backdrop = document.getElementById('sidebar-backdrop');
    sidebar.classList.remove('show');
    backdrop.classList.remove('show');
}
function navigateTo(page) {
    // A page switch is a safe moment to pick up a new version: no form is
    // half filled in (see noteServerVersion).
    if (_serverVersion && reloadForNewVersion()) return;
    // Hide all pages
    document.querySelectorAll('.page-content').forEach(p => p.style.display = 'none');
    // Show selected page
    document.getElementById('page-' + page).style.display = '';
    setTop(PAGE_TITLES[page]);
    // Update nav
    markNav(page);
    window.scrollTo(0, 0);
    currentPage = page;

    // Close sidebar on mobile after navigation
    closeSidebar();

    // Reset teach-in state when leaving the page
    if (page !== 'teach-in') {
        cancelTeachIn();
        document.getElementById('actuator-teach-in-panel').style.display = 'none';
    }

    // Clear search fields when navigating away
    if (page !== 'devices') {
        const ds = document.getElementById('device-search');
        if (ds) ds.value = '';
    }
    if (page !== 'profiles') {
        const ps = document.getElementById('profile-search');
        if (ps) ps.value = '';
    }

    // Load page-specific data
    if (page === 'devices') loadDevices();
    if (page === 'profiles') loadProfiles();
    if (page === 'settings') { loadBackups(); loadBlueprints(); loadEepInfo(); loadMqttConfig(); loadLegacySources(); }
    if (page === 'teach-in') resetTeachInPage();
}
