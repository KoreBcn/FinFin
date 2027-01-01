// =====================================================
//  FinanceHome — app.js
// =====================================================

// Date helpers, EUR_RATE and AppCurrency (the display currency) live in date-utils.js

// ── State ──────────────────────────────────────────
let rawData      = [];
let filteredData = [];

// empty years = "all"; the currency always follows the app-wide setting
let globalFilters   = { years: [], get currency() { return AppCurrency.code; } };

// Dashboard KPI scope (derived from the selected overview category)
let chartFilters = { monthKey: null, typeKey: null, typeLevel: null, kind: null };

// Spending overview state. month: 1-12, or null for the whole-year view.
let overviewKind = 'expense';
let overview = { month: null, monthYear: null, category: null, sub: null, level: 1, scoped: false, sort: null };
let _ovTree = [];
let _ovCtx = null;
let _ovCategoryNodes = [];
let _ovSubNodes = [];

// Legend visibility persists across re-renders
let legendVisible = {
    expenses: { Planned: false, Real: true },
    savings:  { Planned: false, Real: true },
    monthly:  {
        'Expenses Planned': false, 'Expenses Real': true,
        'Savings Planned':  false, 'Savings Real':  true
    }
};

let charts = {};

// Drawer
let drawerData     = [];
let drawerFiltered = [];
let drawerPage     = 1;
let drawerDirtyRows = new Set();
let drawerSaving    = false;
let drawerSort     = { key: 'Date', dir: 'asc' };
let monthlyViewData = [];
let monthlyViewFiltered = [];
let monthlyViewPage = 1;
let monthlyRowsPerPage = 12;
let monthlyPageSizeFrame = null;
let monthlyViewDirtyRows = new Set();
let monthlyViewSaving = false;
let monthlyViewSort = { key: 'Date', dir: 'desc' };
let monthlyViewScope = 'all';
let monthlyViewReviewOnly = false;
let transactionDeletesInProgress = new Set();
const ROWS_PER_PAGE = 12;   // shared by every paginated table

let activeTab = 'dashboard';
let homeSubtab = 'dashboard';
let supabaseClient = null;
let activeAuthUserId = null;
let authGeneration = 0;
let transactionInsertRequest = 0;

// Highlights tab state
let highlightsCategoryKind = 'expense';

// Year colour palette for YoY charts
const YEAR_PALETTE = [
    { border: '#2563eb', bg: 'rgba(37,99,235,0.78)'  },
    { border: '#f59e0b', bg: 'rgba(245,158,11,0.78)' },
    { border: '#10b981', bg: 'rgba(16,185,129,0.78)' },
    { border: '#8b5cf6', bg: 'rgba(139,92,246,0.78)' },
    { border: '#ec4899', bg: 'rgba(236,72,153,0.78)' },
    { border: '#14b8a6', bg: 'rgba(20,184,166,0.78)' },
];
function yearColor(i) { return YEAR_PALETTE[i % YEAR_PALETTE.length]; }

function chartGridColor() {
    return document.documentElement.getAttribute('data-theme') === 'dark'
        ? 'rgba(148,163,184,0.2)'
        : '#e2e8f0';
}

function chartTextColor() {
    return getComputedStyle(document.documentElement).getPropertyValue('--text').trim();
}

function applyChartTheme() {
    const textColor = chartTextColor();
    const gridColor = chartGridColor();
    Chart.defaults.color = textColor;
    Chart.defaults.borderColor = gridColor;

    Object.values(charts).forEach(chart => {
        chart.options.color = textColor;
        Object.values(chart.options.scales || {}).forEach(scale => {
            if (scale.ticks) scale.ticks.color = textColor;
            if (scale.grid) scale.grid.color = gridColor;
            if (scale.title) scale.title.color = textColor;
        });
        const legendLabels = chart.options.plugins?.legend?.labels;
        if (legendLabels) legendLabels.color = textColor;
        chart.update('none');
    });
}


// =====================================================
//  DATE HELPERS (top-level, shared across features)
// =====================================================
function parseDateSortKey(raw) {
    if (!raw) return 0;
    const dmy = raw.match(/^(\d{2})\/(\d{2})\/(\d{2,4})$/);
    if (dmy) {
        const d = dmy[1], m = dmy[2];
        let y = parseInt(dmy[3]);
        if (y < 100) y += 2000;
        return y * 10000 + parseInt(m) * 100 + parseInt(d);
    }
    const ymd = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (ymd) return parseInt(ymd[1]) * 10000 + parseInt(ymd[2]) * 100 + parseInt(ymd[3]);
    return 0;
}
// =====================================================
//  TAB SWITCHING
// =====================================================
function switchTab(tab) {
    closeTabMenu();
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
    document.querySelector(`.tab-btn[onclick="switchTab('${tab}')"]`).classList.add('active');
    document.getElementById('tabHome').style.display = tab === 'home' ? 'flex' : 'none';
    document.getElementById('tabInvestments').style.display = tab === 'investments' ? 'flex' : 'none';
    document.getElementById('investmentHouse').style.display = tab === 'mortgage' ? 'flex' : 'none';
    if (tab === 'home') switchHomeSubtab(homeSubtab);
    if (tab === 'investments') {
        activeTab = tab;
        renderInvestments();
        openInvestments();
    }
    if (tab === 'mortgage') {
        activeTab = tab;
        openHouse();
    }
}

function switchHomeSubtab(tab) {
    homeSubtab = tab;
    activeTab = tab;
    for (const [name, suffix] of [['monthly', 'Monthly'], ['dashboard', 'Dashboard'], ['highlights', 'Highlights'], ['categories', 'Categories']]) {
        const selected = name === tab;
        const button = document.getElementById(`home${suffix}Tab`);
        button.classList.toggle('active', selected);
        button.setAttribute('aria-selected', String(selected));
        document.getElementById(`tab${suffix}`).style.display = selected ? 'flex' : 'none';
    }
    if (tab === 'monthly') {
        if (typeof window !== 'undefined' && window.scrollY) window.scrollTo(0, 0);
        renderMonthlyView();
    }
    if (tab === 'highlights') renderHighlightsTab();
    if (tab === 'categories') loadCategoryRules();
}

function toggleTabMenu() {
    const menu = document.getElementById('tabSwitcher');
    const toggle = document.getElementById('tabMenuToggle');
    const isOpen = menu.classList.toggle('mobile-open');
    toggle.setAttribute('aria-expanded', String(isOpen));
}

function closeTabMenu() {
    const menu = document.getElementById('tabSwitcher');
    const toggle = document.getElementById('tabMenuToggle');
    if (!menu || !toggle) return;
    menu.classList.remove('mobile-open');
    toggle.setAttribute('aria-expanded', 'false');
}

document.addEventListener('click', event => {
    const nav = document.querySelector('header nav');
    if (nav && !nav.contains(event.target)) closeTabMenu();
});


// =====================================================
//  API HELPERS
// =====================================================
function rowToSupabaseData(row) {
    if (!isValidIsoDate(row.Date)) throw new Error(`Invalid transaction date (use YYYY-MM-DD): ${row.Date || '(empty)'}`);

    const amount = Number(row.Amount);
    if (!Number.isFinite(amount)) throw new Error(`Invalid transaction amount: ${row.Amount}`);

    const data = {
        id: row.id || crypto.randomUUID(),
        expense: row.Expense,
        transaction_status: row.PlannedReal === 'Planned' ? 'Planned' : 'REA',
        category: row.Type,
        transaction_date: row.Date,
        amount,
        comments: row.Comments || null,
        account: row.Account || '',
        is_excluded: Boolean(row.excluded),
        source_system: row.sourceSystem || null,
        source_entry_reference: row.sourceEntryReference || null,
    };
    if (row.insertedAt) data.inserted_at = row.insertedAt;
    return data;
}

function transactionKind(amount, type, expense) {
    const subcategory = String(expense || '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (subcategory === 'anna skat return' || subcategory === 'carlos skat return') return 'saving';
    return amount < 0 || !type.startsWith('💰') ? 'expense' : 'saving';
}

function supabaseDataToRow(d) {
    if (!isValidIsoDate(d.transaction_date)) throw new Error(`Invalid date returned by Supabase: ${d.transaction_date}`);
    const [year, month] = d.transaction_date.split('-').map(Number);
    const amount = Number(d.amount);
    const typeField = d.category || '';
    let account = d.account || '';
    const typeLower = typeField.toLowerCase();
    if (typeLower === 'anna')   account = 'anna';
    else if (typeLower === 'carlos') account = 'carlos';
    return {
        id:          d.id || '',
        Expense:     d.expense || '',
        PlannedReal: (d.transaction_status || '').toLowerCase().startsWith('plan') ? 'Planned' : 'Real',
        Type:        typeField,
        Date:        d.transaction_date,
        DateSortKey: parseDateSortKey(d.transaction_date),
        Month:       month,
        Year:        year,
        Amount:      amount,
        Comments:    d.comments || '',
        Account:     account,
        sourceSystem: d.source_system || '',
        sourceEntryReference: d.source_entry_reference || '',
        insertedAt:  d.inserted_at || null,
        kind:        transactionKind(amount, typeField, d.expense),
        excluded:    Boolean(d.is_excluded),
    };
}

async function loadData(userId, email, generation) {
    try {
        const data = [];
        const pageSize = 1000;
        for (let offset = 0; ; offset += pageSize) {
            const { data: page, error } = await supabaseClient
                .from('transactions')
                .select('id, expense, transaction_status, category, transaction_date, amount, comments, account, is_excluded, source_system, source_entry_reference, inserted_at')
                .order('transaction_date', { ascending: false })
                .range(offset, offset + pageSize - 1);
            if (error) throw new Error(error.message);
            data.push(...page);
            if (page.length < pageSize) break;
        }
        if (activeAuthUserId !== userId || authGeneration !== generation) return;
        rawData = data.filter(d => Number(d.amount) !== 0).map(supabaseDataToRow);
        bootstrapApp(email);
        showToast(`✅ Loaded ${rawData.length} transactions`, 'success');
    } catch (e) {
        if (activeAuthUserId === userId && authGeneration === generation) showToast('❌ Failed to load data from Supabase: ' + e.message, 'error');
    }
}

async function apiSaveRow(row) {
    const { data, error } = await supabaseClient
        .from('transactions')
        .upsert(rowToSupabaseData(row))
        .select()
        .single();
    if (error) throw new Error(error.message);
    void refreshTransactionInsertDate();
    return data;
}

async function apiDeleteRow(id) {
    const { error } = await supabaseClient.from('transactions').delete().eq('id', id);
    if (error) throw new Error(error.message);
    void refreshTransactionInsertDate();
}

async function refreshTransactionInsertDate() {
    const userId = activeAuthUserId;
    if (!userId) return;
    const request = ++transactionInsertRequest;
    const label = document.getElementById('transactionInsertDate');
    label.textContent = 'Last updated: loading…';
    try {
        const { data, error } = await supabaseClient.from('transactions')
            .select('inserted_at').not('inserted_at', 'is', null)
            .order('inserted_at', { ascending: false }).limit(1).maybeSingle();
        if (error) throw new Error(error.message);
        if (request !== transactionInsertRequest || userId !== activeAuthUserId) return;
        if (!data) {
            label.textContent = 'Last updated: —';
            return;
        }
        const date = new Date(data.inserted_at);
        if (typeof data.inserted_at !== 'string' || !Number.isFinite(date.getTime())) throw new Error('Invalid insert date');
        label.textContent = `Last updated: ${formatLocalDateTime(date)}`;
    } catch (error) {
        if (request === transactionInsertRequest && userId === activeAuthUserId) {
            label.textContent = `Last updated unavailable: ${error.message}`;
        }
    }
}

function setAuthMessage(message) {
    document.getElementById('authMessage').textContent = message;
}

async function applyAuthSession(session) {
    const user = session?.user || null;
    const userId = user?.id || null;
    if (userId === activeAuthUserId) return;

    activeAuthUserId = userId;
    const generation = ++authGeneration;
    transactionInsertRequest++;
    document.getElementById('transactionInsertDate').textContent = 'Last updated: —';
    clearInvestments();
    clearHouse();
    if (!user) {
        document.body.classList.remove('is-authenticated');
        document.getElementById('signedInEmail').textContent = '';
        document.getElementById('signedInEmail').title = '';
        rawData = [];
        return;
    }

    document.getElementById('signedInEmail').textContent = user.email || '';
    document.getElementById('signedInEmail').title = user.email || '';
    document.body.classList.add('is-authenticated');
    void refreshTransactionInsertDate();
    await loadData(userId, user.email, generation);
    if (activeAuthUserId === userId && authGeneration === generation) await openInvestments();
}

async function initializeSupabaseAuth() {
    const config = window.SUPABASE_CONFIG;
    const loginButton = document.getElementById('loginButton');
    const loginForm = document.getElementById('loginForm');

    loginForm.addEventListener('submit', async event => {
        event.preventDefault();
        if (!supabaseClient) return;
        loginButton.disabled = true;
        loginButton.textContent = 'Signing in…';
        setAuthMessage('');
        try {
            const { data, error } = await supabaseClient.auth.signInWithPassword({
                email: document.getElementById('loginEmail').value.trim(),
                password: document.getElementById('loginPassword').value,
            });
            if (error) throw error;
            await applyAuthSession(data.session);
        } catch (error) {
            setAuthMessage(error.message || 'Unable to sign in.');
        } finally {
            loginButton.disabled = false;
            loginButton.textContent = 'Sign in';
        }
    });

    document.getElementById('signOutButton').addEventListener('click', async () => {
        try {
            const { error } = await supabaseClient.auth.signOut();
            if (error) throw error;
        } catch (error) {
            showToast('❌ Sign out failed: ' + error.message, 'error');
        }
    });

    if (!config?.url?.trim() || !config?.anonKey?.trim()) {
        setAuthMessage('Set the Supabase project URL and public anon key in supabase-config.js.');
        loginButton.disabled = true;
        return;
    }
    if (!window.supabase?.createClient) {
        setAuthMessage('Could not load the Supabase client. Check the network and reload.');
        loginButton.disabled = true;
        return;
    }

    supabaseClient = window.supabase.createClient(config.url.trim(), config.anonKey.trim());
    supabaseClient.auth.onAuthStateChange((_event, session) => {
        queueMicrotask(() => {
            applyAuthSession(session).catch(error => {
                showToast('❌ Authentication error: ' + error.message, 'error');
            });
        });
    });

    const { data, error } = await supabaseClient.auth.getSession();
    if (error) throw error;
    await applyAuthSession(data.session);
}


// =====================================================
//  ADD / EDIT TRANSACTION MODAL
// =====================================================
let _txEditId = null;   // null = adding, string = editing

function openTxModal(row, defaultAccount = '') {
    _txEditId = row ? row.id : null;
    document.getElementById('txModalTitle').textContent   = row ? 'Edit Transaction' : 'Add Transaction';
    document.getElementById('txSubmitBtn').textContent    = row ? 'Save Changes' : 'Add Transaction';
    document.getElementById('txExpense').value            = row ? row.Expense      : '';
    document.getElementById('txType').value               = row ? row.Type         : '';
    document.getElementById('txDate').value               = row ? row.Date          : '';
    document.getElementById('txAmount').value             = row ? row.Amount        : '';
    const accountSelect = document.getElementById('txAccount');
    accountSelect.innerHTML = accountOptionsHtml(row ? row.Account : defaultAccount);
    document.getElementById('txComments').value           = row ? row.Comments      : '';
    document.getElementById('txExcluded').value           = row ? (row.excluded ? 'true' : 'false') : 'false';
    document.getElementById('txModal').classList.add('open');
}
function closeTxModal() { document.getElementById('txModal').classList.remove('open'); }
function handleTxModalClick(e) {
    if (e.target === document.getElementById('txModal')) closeTxModal();
}
document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
        closeTabMenu();
        closeTxModal();
        closeExpensesTrendModal();
        closeIncomeTrendModal();
        closeHighlightsQuickFacts();
        closeDrawer();
        // Close any open multi-select panels
        document.querySelectorAll('.ms-panel').forEach(p => p.style.display = 'none');
    }
});

function handleTrendModalClick(e) {
    if (e.target === document.getElementById('trendModal')) closeExpensesTrendModal();
}

async function submitTxForm(e) {
    e.preventDefault();
    const dateRaw = document.getElementById('txDate').value.trim();
    const amount  = parseFloat(document.getElementById('txAmount').value);
    const account = document.getElementById('txAccount').value;
    if (!account) {
        showToast('❌ Select an account before saving', 'error');
        return;
    }
    const row = {
        id:           _txEditId || '',
        Expense:      document.getElementById('txExpense').value.trim(),
        PlannedReal:  'Real',
        Type:         document.getElementById('txType').value.trim(),
        Date:         dateRaw,
        Amount:       amount,
        Comments:     document.getElementById('txComments').value.trim(),
        Account:      account,
        excluded:     document.getElementById('txExcluded').value === 'true',
    };
    try {
        const saved = await apiSaveRow(row);
        const newRow = supabaseDataToRow(saved);
        if (_txEditId) {
            const idx = rawData.findIndex(r => r.id === _txEditId);
            if (idx !== -1) rawData[idx] = newRow;
        } else {
            rawData.push(newRow);
            monthlyViewPage = 1;
        }
        closeTxModal();
        applyGlobalFilters();
        populateYearFilter();
        renderDashboard();
        if (activeTab === 'monthly') renderMonthlyView();
        if (activeTab === 'highlights') renderHighlightsTab();
        renderDrawerTable();
        showToast(_txEditId ? '✅ Transaction saved' : '✅ Transaction added', 'success');
    } catch (err) {
        showToast('❌ Error: ' + err.message, 'error');
    }
}


// =====================================================
//  BOOTSTRAP
// =====================================================
function bootstrapApp(email) {
    const currentYear = new Date().getFullYear();
    const availableYears = [...new Set(rawData.map(row => Number(row.Year)))];
    globalFilters.years = availableYears.includes(currentYear) ? [currentYear] : [];

    populateYearFilter();
    document.getElementById('emptyState').style.display      = 'none';
    const scopes = String(email || '').trim().toLowerCase() === 'anna.k.mikkelsen@gmail.com'
        ? ['anna', 'joint', 'carlos'] : ['joint', 'carlos'];
    const reviewScope = scopes.find(scope => getMonthlyViewScopeRows(scope)
        .some(row => Number(row.Year) === currentYear && isMonthlyReviewRow(row)));
    monthlyViewReviewOnly = false;
    setMonthlyScope(reviewScope || 'all', false);
    homeSubtab = reviewScope ? 'monthly' : 'dashboard';
    switchTab('home');
    document.getElementById('tabSwitcher').style.display     = 'flex';
    applyGlobalFilters();
}

function populateYearFilter() {
    const years = [...new Set(rawData.map(d => Number(d.Year)))].sort((a, b) => a - b);
    ['yearMs', 'hlYearMs'].forEach(id => {
        const panel = document.getElementById(id + 'Panel');
        if (!panel) return;
        panel.innerHTML = years.map(year => `<label class="ms-item">
            <input type="checkbox" value="${year}" ${globalFilters.years.includes(year) ? 'checked' : ''} onchange="onYearCheckbox(this)">
            <span>${year}</span></label>`).join('');
        updateMsTriggerLabel(id, globalFilters.years.map(String), 'All Years');
    });
}

function isReviewCategory(value) {
    const normalized = String(value || '').trim().toLowerCase().replace(/^⚠️\s*/, '');
    return normalized === 'review' || normalized === 'to review';
}

// ── Multi-select helpers ──────────────────────────
function updateMsTriggerLabel(id, selectedVals, allLabel) {
    const trigger = document.getElementById(id + 'Trigger');
    if (!trigger) return;
    const label = !selectedVals.length ? allLabel
        : selectedVals.length === 1 ? selectedVals[0] : selectedVals.length + ' selected';
    trigger.textContent = (id === 'yearMs' && !selectedVals.length ? 'All'
        : id === 'yearMs' && selectedVals.length > 1 ? `${selectedVals.length} yrs`
        : label) + ' ▾';
    if (id === 'yearMs') {
        const description = selectedVals.length ? selectedVals.join(', ') : allLabel;
        trigger.setAttribute('aria-label', `Year: ${description}`);
        trigger.title = `Year: ${description}`;
    }
}

function toggleMs(id) {
    document.querySelectorAll('.ms-panel').forEach(p => {
        if (p.id !== id + 'Panel') p.style.display = 'none';
    });
    const panel = document.getElementById(id + 'Panel');
    if (panel) panel.style.display = panel.style.display === 'none' ? 'block' : 'none';
}

document.addEventListener('click', e => {
    if (!e.target.closest('.ms-wrap')) {
        document.querySelectorAll('.ms-panel').forEach(p => p.style.display = 'none');
    }
});

function onYearCheckbox(cb) {
    const yr = parseInt(cb.value);
    if (cb.checked) { if (!globalFilters.years.includes(yr)) globalFilters.years.push(yr); }
    else            { globalFilters.years = globalFilters.years.filter(y => y !== yr); }
    updateMsTriggerLabel('yearMs', globalFilters.years.map(String), 'All Years');
    updateMsTriggerLabel('hlYearMs', globalFilters.years.map(String), 'All Years');
    applyGlobalFilters();
    if (activeTab === 'highlights') renderHighlightsTab();
}

// =====================================================
//  DASHBOARD GLOBAL FILTERS
// =====================================================
// =====================================================
//  SETTINGS (display currency, applied app-wide)
// =====================================================
function openSettings() {
    closeTabMenu();
    const dialog = document.getElementById('settingsDialog');
    document.querySelectorAll('#settingsCurrency input').forEach(input => { input.checked = input.value === AppCurrency.code; });
    if (!dialog.open) dialog.showModal();
}

function closeSettings() {
    const dialog = document.getElementById('settingsDialog');
    if (dialog.open) dialog.close();
}

function setAppCurrency(code) {
    if (code === AppCurrency.code) return;
    AppCurrency.set(code);
    applyCurrency();
}

// Re-renders every view that shows amounts in the selected currency.
function applyCurrency() {
    document.querySelectorAll?.('.cur-code').forEach(el => { el.textContent = AppCurrency.code; });
    if (typeof renderDashboard === 'function' && filteredData.length) renderDashboard();
    if (activeTab === 'highlights') renderHighlightsTab();
    if (typeof renderInvestments === 'function') renderInvestments();
    if (typeof renderPortfolioTransactions === 'function') renderPortfolioTransactions();
    if (typeof renderHouse === 'function') renderHouse();
    if (globalThis.MortgageSimulatorUI && typeof houseSimulatorVisible !== 'undefined' && houseSimulatorVisible) globalThis.MortgageSimulatorUI.render();
    if (charts.expTrend) renderExpensesTrendChart();
    if (charts.incTrend) renderIncomeTrendChart();
}

function applyGlobalFilters() {
    filteredData = rawData.filter(row => {
        if (row.excluded) return false;
        return !globalFilters.years.length || globalFilters.years.includes(row.Year);
    });
    chartFilters  = { monthKey: null, typeKey: null, typeLevel: null, kind: null };
    renderDashboard();
}

function renderDashboard() {
    syncOverview();
    updateStats();
    renderOverview();
    // Keep open trend modals in sync with current filters
    if (document.getElementById('trendModal')?.classList.contains('open'))    renderExpensesTrendChart();
    if (document.getElementById('incTrendModal')?.classList.contains('open')) renderIncomeTrendChart();
}


// =====================================================
//  CURRENCY HELPERS
// =====================================================
function iDisp(v, currency) { return currency === 'EUR' ? v / EUR_RATE : v; }
function iFormatMoney(v, currency) {
    return currency === 'EUR'
        ? new Intl.NumberFormat('de-DE', { style:'currency', currency:'EUR', maximumFractionDigits:0 }).format(v)
        : new Intl.NumberFormat('da-DK', { style:'currency', currency:'DKK', maximumFractionDigits:0 }).format(v);
}
function iFormatShort(v, currency) {
    const val = currency === 'EUR' ? v / EUR_RATE : v;
    return Math.abs(val) >= 1000 ? `${(val/1000).toFixed(1)}k` : Math.round(val).toString();
}
function toDisplay(v) { return globalFilters.currency === 'EUR' ? v / EUR_RATE : v; }
function currSymbol() { return globalFilters.currency === 'EUR' ? '€' : 'kr'; }
function formatMoney(v) {
    return globalFilters.currency === 'EUR'
        ? new Intl.NumberFormat('de-DE', { style:'currency', currency:'EUR', maximumFractionDigits:0 }).format(v)
        : new Intl.NumberFormat('da-DK', { style:'currency', currency:'DKK', maximumFractionDigits:0 }).format(v);
}


// =====================================================
//  KPI
// =====================================================
function updateStats() {
    // Respect active chart filters (type / category selection) so KPIs reflect selection
    const data = (chartFilters.typeKey || chartFilters.monthKey)
        ? getChartData(false, false)
        : filteredData;

    const totalExp = data.filter(d => d.kind === 'expense')
        .reduce((s, d) => s - d.Amount, 0);
    const totalInc = data.filter(d => d.kind === 'saving')
        .reduce((s, d) => s + d.Amount, 0);
    const totalSav = totalInc - totalExp;

    const selectionYears = globalFilters.years.length
        ? new Set(globalFilters.years)
        : new Set(filteredData.map(d => d.Year));
    const selectedCalendarMonths = chartFilters.monthKey
        ? 1
        : (selectionYears.size || 1) * 12;
    const expMonths = chartFilters.typeKey
        ? selectedCalendarMonths
        : new Set(data.filter(d => d.kind === 'expense').map(d => `${d.Year}-${d.Month}`)).size || 1;
    const incMonths = chartFilters.typeKey
        ? selectedCalendarMonths
        : new Set(data.filter(d => d.kind === 'saving').map(d => `${d.Year}-${d.Month}`)).size || 1;
    const allMonths = new Set(data.map(d => `${d.Year}-${d.Month}`)).size || 1;

    setKpiAmount('kpiExpTotal',   toDisplay(totalExp));
    setKpiAmount('kpiExpMonthly', toDisplay(totalExp / expMonths));
    setKpiAmount('kpiIncTotal',   toDisplay(totalInc));
    setKpiAmount('kpiIncMonthly', toDisplay(totalInc / incMonths));
    setKpiAmount('kpiSavTotal',   toDisplay(totalSav));
    setKpiAmount('kpiSavMonthly', toDisplay(totalSav / allMonths));
}

// The currency sits in a data attribute so narrow screens can show the bare number.
function setKpiAmount(id, value) {
    const text = formatMoney(value);
    const match = text.match(/^(.*?)(?:[\s\u00a0]+(kr\.|€))$/);
    const el = document.getElementById(id);
    el.textContent = match ? match[1] : text;
    el.setAttribute('data-currency', match ? ` ${match[2]}` : '');
}

function sumRows(data, kind, pr, useAbs) {
    return data.filter(d => d.kind === kind && d.PlannedReal === pr)
        .reduce((s,d) => s + (useAbs ? Math.abs(d.Amount) : d.Amount), 0);
}

// =====================================================
//  EXPENSES TREND MODAL
// =====================================================
function currentChartSelectionLabel() {
    return chartFilters.typeKey ? ` — ${chartFilters.typeKey}` : '';
}

function openExpensesTrendModal() {
    document.getElementById('trendModalTitle').textContent =
        `📈 Monthly Expenses Trend${currentChartSelectionLabel()}`;
    document.getElementById('trendModal').classList.add('open');
    renderExpensesTrendChart();
}

function closeExpensesTrendModal() {
    document.getElementById('trendModal').classList.remove('open');
    if (charts.expTrend) { charts.expTrend.destroy(); charts.expTrend = null; }
}

function renderExpensesTrendChart() {
    const canvas = document.getElementById('expTrendChart');
    if (!canvas) return;
    if (charts.expTrend) { charts.expTrend.destroy(); charts.expTrend = null; }

    // Respect active chart cross-filters (pie / heatmap selection)
    const base = getChartData(false, false).filter(d => d.kind === 'expense' && d.PlannedReal === 'Real');
    if (!base.length) { if (charts.expTrend) { charts.expTrend.destroy(); charts.expTrend = null; } return; }

    const MNAMES = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    const years = globalFilters.years.length
        ? [...globalFilters.years].sort((a, b) => a - b)
        : [...new Set(base.map(d => d.Year))].sort((a, b) => a - b);
    const ymKeys = years.flatMap(year =>
        Array.from({ length: 12 }, (_, index) => `${year}-${String(index + 1).padStart(2, '0')}`)
    );
    const labels = ymKeys.map(ym => {
        const [y, m] = ym.split('-');
        return `${MNAMES[parseInt(m) - 1]} '${y.slice(2)}`;
    });
    const values = ymKeys.map(ym => {
        const [y, m] = ym.split('-');
        const yr = parseInt(y), mo = parseInt(m);
        return iDisp(base.filter(d => d.Year === yr && d.Month === mo)
            .reduce((s, d) => s - d.Amount, 0), globalFilters.currency);
    });

    charts.expTrend = new Chart(canvas, {
        type: 'line',
        data: {
            labels,
            datasets: [{
                label: chartFilters.typeKey || 'Expenses',
                data: values,
                borderColor: '#ef4444',
                backgroundColor: 'rgba(239,68,68,0.1)',
                pointBackgroundColor: '#ef4444',
                pointRadius: 4,
                borderWidth: 2,
                tension: 0.35,
                fill: true,
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { display: false },
                tooltip: { callbacks: { label: ctx => ` Expenses: ${formatMoney(ctx.parsed.y)}` } }
            },
            scales: {
                y: {
                    beginAtZero: true,
                    ticks: { callback: v => `${(v / 1000).toFixed(0)}k ${currSymbol()}` },
                    grid: { color: chartGridColor() }
                },
                x: { grid: { display: false }, ticks: { maxRotation: 45, font: { size: 10 } } }
            }
        }
    });
}

// =====================================================
//  INCOME TREND MODAL
// =====================================================
function openIncomeTrendModal() {
    document.getElementById('incTrendModalTitle').textContent =
        `📊 Monthly Income Trend${currentChartSelectionLabel()}`;
    document.getElementById('incTrendModal').classList.add('open');
    renderIncomeTrendChart();
}

function closeIncomeTrendModal() {
    const modal = document.getElementById('incTrendModal');
    if (modal) modal.classList.remove('open');
    if (charts.incTrend) { charts.incTrend.destroy(); charts.incTrend = null; }
}

function handleIncTrendModalClick(e) {
    if (e.target === document.getElementById('incTrendModal')) closeIncomeTrendModal();
}

function openHighlightsQuickFacts() {
    document.getElementById('highlightsQuickFactsModal').classList.add('open');
}
function closeHighlightsQuickFacts() {
    document.getElementById('highlightsQuickFactsModal').classList.remove('open');
}
function handleHighlightsQuickFactsModalClick(e) {
    if (e.target === document.getElementById('highlightsQuickFactsModal')) {
        closeHighlightsQuickFacts();
    }
}

function renderIncomeTrendChart() {
    const canvas = document.getElementById('incTrendChart');
    if (!canvas) return;
    if (charts.incTrend) { charts.incTrend.destroy(); charts.incTrend = null; }

    // Respect active chart cross-filters (pie / heatmap selection)
    const base = getChartData(false, false).filter(d => d.kind === 'saving' && d.PlannedReal === 'Real');
    if (!base.length) { if (charts.incTrend) { charts.incTrend.destroy(); charts.incTrend = null; } return; }

    const MNAMES = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    const years = globalFilters.years.length
        ? [...globalFilters.years].sort((a, b) => a - b)
        : [...new Set(base.map(d => d.Year))].sort((a, b) => a - b);
    const ymKeys = years.flatMap(year =>
        Array.from({ length: 12 }, (_, index) => `${year}-${String(index + 1).padStart(2, '0')}`)
    );
    const labels = ymKeys.map(ym => {
        const [y, m] = ym.split('-');
        return `${MNAMES[parseInt(m) - 1]} '${y.slice(2)}`;
    });
    const values = ymKeys.map(ym => {
        const [y, m] = ym.split('-');
        const yr = parseInt(y), mo = parseInt(m);
        return iDisp(base.filter(d => d.Year === yr && d.Month === mo)
            .reduce((s, d) => s + d.Amount, 0), globalFilters.currency);
    });

    charts.incTrend = new Chart(canvas, {
        type: 'line',
        data: {
            labels,
            datasets: [{
                label: chartFilters.typeKey || 'Income',
                data: values,
                borderColor: '#10b981',
                backgroundColor: 'rgba(16,185,129,0.1)',
                pointBackgroundColor: '#10b981',
                pointRadius: 4,
                borderWidth: 2,
                tension: 0.35,
                fill: true,
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { display: false },
                tooltip: { callbacks: { label: ctx => ` Income: ${formatMoney(ctx.parsed.y)}` } }
            },
            scales: {
                y: {
                    beginAtZero: true,
                    ticks: { callback: v => `${(v / 1000).toFixed(0)}k ${currSymbol()}` },
                    grid: { color: chartGridColor() }
                },
                x: { grid: { display: false }, ticks: { maxRotation: 45, font: { size: 10 } } }
            }
        }
    });
}



function setKpiBadge(id, real, planned, kind) {
    const el = document.getElementById(id);
    if (!planned) { el.textContent = ''; return; }
    const diff = ((real - planned) / Math.abs(planned)) * 100;
    const T = 2;
    let label, cls;
    if (Math.abs(diff) <= T) { label = '✓ On Target'; cls = 'badge-on-target'; }
    else if (kind === 'expense') {
        label = diff > 0 ? `▲ ${diff.toFixed(1)}% Over` : `▼ ${Math.abs(diff).toFixed(1)}% Under`;
        cls   = diff > 0 ? 'badge-over' : 'badge-under';
    } else {
        label = diff > 0 ? `▲ ${diff.toFixed(1)}% Ahead` : `▼ ${Math.abs(diff).toFixed(1)}% Behind`;
        cls   = diff > 0 ? 'badge-on-target' : 'badge-over';
    }
    el.textContent = label;
    el.className   = `kpi-badge ${cls}`;
}


// =====================================================
//  SPENDING OVERVIEW (two-level category view)
// =====================================================
const OVERVIEW_PALETTE = [
    '#ef4444','#f59e0b','#10b981','#3b82f6','#8b5cf6','#ec4899',
    '#14b8a6','#f97316','#84cc16','#06b6d4','#a855f7','#eab308',
];
const OVERVIEW_INCOME_COLOR = '#86efac';
const OV_MONTH_NAMES = ['January','February','March','April','May','June',
    'July','August','September','October','November','December'];
const OV_MOBILE_QUERY = '(max-width: 900px)';

function toggleChartsKind(kind) {
    overviewKind = kind;
    overview.category = null;
    overview.sub = null;
    overview.scoped = false;
    overview.level = 1;
    closeDrawer();
    document.querySelectorAll('.charts-kind-btn').forEach(b => {
        const selected = b.dataset.kind === kind;
        b.classList.toggle('active', selected);
        b.setAttribute('aria-pressed', String(selected));
    });
    renderDashboard();
}

function overviewContext(now = new Date()) {
    const years = globalFilters.years.length
        ? globalFilters.years.map(Number)
        : [...new Set(filteredData.map(d => Number(d.Year)))];
    const currentYear = now.getFullYear();
    const year = years.length ? Math.max(...years) : currentYear;
    const inProgress = year === currentYear;
    return {
        year,
        inProgress,
        lastMonth: inProgress ? now.getMonth() + 1 : 12,
    };
}

function buildOverviewTree(ctx) {
    const sign = overviewKind === 'expense' ? -1 : 1;
    const categories = new Map();
    const node = (name) => ({ name, key: name, months: new Array(12).fill(0), total: 0 });
    filteredData.forEach(d => {
        if (d.kind !== overviewKind || Number(d.Year) !== ctx.year || isReviewCategory(d.Type)) return;
        const month = Number(d.Month) - 1;
        const value = sign * d.Amount;
        const typeKey = d.Type || '';
        let category = categories.get(typeKey);
        if (!category) {
            category = { ...node(typeKey || '(no category)'), key: typeKey, subs: new Map() };
            categories.set(typeKey, category);
        }
        const subKey = d.Expense || '';
        let sub = category.subs.get(subKey);
        if (!sub) {
            sub = { ...node(subKey || '(no sub-category)'), key: subKey };
            category.subs.set(subKey, sub);
        }
        category.months[month] += value;
        sub.months[month] += value;
    });

    const byTotalDesc = (a, b) => b.total - a.total || a.name.localeCompare(b.name);
    const finish = list => {
        list.forEach(n => { n.total = n.months.reduce((s, v) => s + v, 0); });
        return list.sort(byTotalDesc);
    };
    const tree = finish([...categories.values()]);
    tree.forEach((category, i) => {
        category.color = overviewKind === 'saving' ? OVERVIEW_INCOME_COLOR : OVERVIEW_PALETTE[i % OVERVIEW_PALETTE.length];
        const subs = finish([...category.subs.values()]);
        subs.forEach(sub => { sub.color = category.color; });
        // A single sub-category with the category's own name adds no level.
        const redundant = subs.length === 1 && subs[0].key === category.key;
        category.subs = redundant ? [] : subs;
    });
    return tree;
}

// Keeps overview state valid for the current data and derives the KPI scope from it.
function syncOverview() {
    const ctx = overviewContext();
    if (overview.monthYear !== ctx.year) {
        overview.monthYear = ctx.year;
        overview.month = null;
    } else if (overview.month !== null) {
        overview.month = Math.min(Math.max(overview.month, 1), 12);
    }
    _ovCtx = ctx;
    _ovTree = buildOverviewTree(ctx);
    if (!_ovTree.some(c => c.key === overview.category)) {
        overview.category = _ovTree.length ? _ovTree[0].key : null;
        overview.scoped = false;
        overview.level = 1;
        overview.sub = null;
    }
    const activeCategory = _ovTree.find(c => c.key === overview.category);
    if (overview.sub !== null && !activeCategory?.subs.some(s => s.key === overview.sub)) overview.sub = null;
    chartFilters = overview.scoped
        ? (overview.sub !== null && overview.sub !== ''
            ? { monthKey: null, typeKey: overview.sub, typeLevel: 'Expense', typeParent: overview.category, kind: overviewKind }
            : { monthKey: null, typeKey: overview.category, typeLevel: 'Type', kind: overviewKind })
        : { monthKey: null, typeKey: null, typeLevel: null, kind: null };
}

function overviewPeriodValue(node) {
    return overview.month === null ? node.total : node.months[overview.month - 1];
}

// Rows are ordered by year total unless sorted by their share of the selected period.
function sortOverviewNodes(nodes) {
    if (!overview.sort) return nodes;
    const dir = overview.sort === 'asc' ? 1 : -1;
    return [...nodes].sort((a, b) =>
        dir * (overviewPeriodValue(a) - overviewPeriodValue(b)) || a.name.localeCompare(b.name));
}

function toggleOverviewSort() {
    overview.sort = overview.sort === null ? 'desc' : overview.sort === 'desc' ? 'asc' : null;
    renderOverview();
}

// Compares the selected month with the row's year-to-date average month
// (completed months only, so the month in progress doesn't dilute it).
function overviewDelta(node, month) {
    if (month === null) return null;
    if (_ovCtx.inProgress && month > _ovCtx.lastMonth) return null;
    const months = Math.max(_ovCtx.inProgress ? _ovCtx.lastMonth - 1 : _ovCtx.lastMonth, 1);
    const average = node.months.slice(0, months).reduce((s, v) => s + v, 0) / months;
    if (!(average > 0)) return null;
    const value = node.months[month - 1];
    if (value === 0) return { dir: 'down', text: '↓ no spend' };
    const pct = Math.round((value / average - 1) * 100);
    const up = value > average;
    return { dir: up ? 'up' : 'down', text: `${up ? '↑' : '↓'} ${Math.abs(pct)}%` };
}

function formatOverviewAmount(value) {
    const shown = Number((toDisplay(value) / 1000).toFixed(1));
    return `${shown === 0 ? '0.0' : shown.toFixed(1)}k`;
}

function overviewSparkHtml(node) {
    const maxPos = Math.max(...node.months, 0);
    const maxNeg = Math.max(...node.months.map(v => -v), 0);
    const range = maxPos + maxNeg;
    // Negative months (e.g. tax returns) hang below a baseline; without any the baseline is the bottom edge.
    const scale = range > 0 ? 28 / range : 0;
    const base = maxNeg > 0 ? 1 + maxPos * scale : 30;
    const lit = overview.month;
    const bars = node.months.map((value, i) => {
        const height = value !== 0 && scale > 0 ? Math.max(2, Math.abs(value) * scale) : 1;
        const y = value < 0 ? base : base - height;
        const month = i + 1;
        const cls = `sm${value < 0 ? ' neg' : ''}${month === lit ? ' on' : ''}${month > _ovCtx.lastMonth ? ' future' : ''}`;
        return `<g class="${cls}" data-month="${month}"><rect class="sb" x="${i * 10 + 1.5}" y="${y.toFixed(1)}" width="7" height="${height.toFixed(1)}"/>`
            + `<rect class="sh" x="${i * 10}" y="0" width="10" height="30"/></g>`;
    });
    return `<svg class="ov-spark" viewBox="0 0 120 30" preserveAspectRatio="none" aria-hidden="true" focusable="false">${bars.join('')}</svg>`;
}

function overviewRowHtml(col, index, node, pct, barMax, selected) {
    const delta = overviewDelta(node, overview.month);
    const label = escHtml(node.name);
    // Bars are scaled so the largest share in the column fills the available width.
    const fill = barMax > 0 ? Math.min(Math.max(pct / barMax, 0), 1) * 100 : 0;
    return `<button type="button" class="ov-row" data-col="${col}" data-index="${index}" style="--c:${node.color}"${selected ? ' aria-current="true"' : ''}>`
        + `<span class="ov-dot" aria-hidden="true"></span>`
        + `<span class="ov-name"><span class="ov-label" title="${label}">${label}</span>`
        + `<span class="ov-share"><span class="ov-bar"><i style="width:${fill.toFixed(1)}%"></i></span>`
        + `<span class="ov-pct">${pct.toFixed(1)}%</span></span></span>`
        + overviewSparkHtml(node)
        + `<span class="ov-delta ${delta ? delta.dir : ''}">${delta ? delta.text : ''}</span>`
        + `<span class="ov-amt">${formatOverviewAmount(overviewPeriodValue(node))}</span></button>`;
}

function overviewPeriodLabel() {
    return overview.month === null ? String(_ovCtx.year) : `${OV_MONTH_NAMES[overview.month - 1]} ${_ovCtx.year}`;
}

function renderOverview() {
    if (!_ovCtx) return;
    const ctx = _ovCtx;
    const month = overview.month;
    const monthButton = document.getElementById('ovMonth');
    const monthName = month === null ? 'Year' : OV_MONTH_NAMES[month - 1];
    monthButton.textContent = month === null ? monthName : monthName.slice(0, 3);
    monthButton.setAttribute('aria-label', monthName);
    monthButton.title = `Select ${OV_MONTH_NAMES[ctx.lastMonth - 1]}`;
    document.getElementById('ovPrev').disabled = month === 1;
    document.getElementById('ovNext').disabled = month === null;

    const periodTotal = _ovTree.reduce((s, c) => s + overviewPeriodValue(c), 0);
    const shareOf = (node, total) => (total ? (overviewPeriodValue(node) / total) * 100 : 0);
    const left = document.getElementById('ovLeftRows');
    document.getElementById('ovPanel').setAttribute('data-level', String(overview.level));
    _ovCategoryNodes = sortOverviewNodes(_ovTree);
    const sortLabel = overview.sort === 'asc' ? '% ↑' : overview.sort === 'desc' ? '% ↓' : '%';
    ['ovSortLeft', 'ovSortRight'].forEach(id => {
        const button = document.getElementById(id);
        button.textContent = sortLabel;
        button.setAttribute('aria-pressed', String(overview.sort !== null));
    });
    const leftMax = Math.max(..._ovTree.map(c => shareOf(c, periodTotal)), 0);
    left.innerHTML = _ovTree.length
        ? _ovCategoryNodes.map((c, i) => overviewRowHtml('left', i, c, shareOf(c, periodTotal), leftMax, c.key === overview.category)).join('')
        : '<p class="ov-empty">No data</p>';

    const selected = _ovTree.find(c => c.key === overview.category) || null;
    _ovSubNodes = selected ? sortOverviewNodes(selected.subs) : [];
    document.getElementById('ovRightName').textContent = selected ? selected.name : '';
    const allTx = document.getElementById('ovAllTx');
    allTx.textContent = selected ? `All ${selected.name} transactions` : '';
    allTx.style.display = selected ? '' : 'none';
    const parentValue = selected ? overviewPeriodValue(selected) : 0;
    const right = document.getElementById('ovRightRows');
    if (!selected) right.innerHTML = '';
    else if (!_ovSubNodes.length) {
        right.innerHTML = `<p class="ov-empty">No sub-categories. Use “All ${escHtml(selected.name)} transactions” to see the transactions.</p>`;
    } else {
        const rightMax = Math.max(..._ovSubNodes.map(s => shareOf(s, parentValue)), 0);
        right.innerHTML = _ovSubNodes.map((s, i) =>
            overviewRowHtml('right', i, s, shareOf(s, parentValue), rightMax, s.key === overview.sub)).join('');
    }
}

function isOverviewMobile() {
    return typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia(OV_MOBILE_QUERY).matches;
}

function selectOverviewMonth(month) {
    if (!_ovCtx) return;
    overview.month = month === null ? _ovCtx.lastMonth : month;
    closeDrawer();
    renderOverview();
}

function selectOverviewYear() {
    overview.month = null;
    closeDrawer();
    renderOverview();
}

function stepOverviewMonth(delta) {
    if (!_ovCtx) return;
    if (overview.month === null) {
        if (delta === -1) selectOverviewMonth(12);
        return;
    }
    const next = overview.month + delta;
    if (next === 13) { selectOverviewYear(); return; }
    if (next < 1 || next > 12) return;
    selectOverviewMonth(next);
}

// Clicking a sparkline bar selects its month; clicking the selected month again returns to Year.
// Returns false when the month is not selectable (it lies after the current month).
function toggleOverviewBarMonth(month) {
    if (!_ovCtx || month < 1 || month > _ovCtx.lastMonth) return false;
    if (overview.month === month) selectOverviewYear();
    else selectOverviewMonth(month);
    return true;
}

function selectOverviewCategory(index) {
    const category = _ovCategoryNodes[index];
    if (!category) return;
    overview.category = category.key;
    overview.sub = null;
    overview.scoped = true;
    overview.level = 2;
    closeDrawer();
    renderDashboard();
    if (isOverviewMobile()) document.getElementById('ovPanel').scrollIntoView?.({ block: 'start' });
}

function showOverviewLevel(level) {
    overview.level = level;
    renderOverview();
    if (isOverviewMobile()) document.getElementById('ovPanel').scrollIntoView?.({ block: 'start' });
}

function openOverviewDrawer(category, sub = null) {
    if (!category || !_ovCtx) return;
    const sign = overviewKind === 'expense' ? -1 : 1;
    const rows = filteredData.filter(d =>
        d.kind === overviewKind
        && Number(d.Year) === _ovCtx.year
        && (overview.month === null || Number(d.Month) === overview.month)
        && d.Type === category.key
        && (!sub || d.Expense === sub.key));
    const total = rows.reduce((s, d) => s + sign * d.Amount, 0);
    const parts = [sub ? category.name : null, overviewPeriodLabel(),
        `${rows.length} transactions`, formatMoney(toDisplay(total))];
    openDrawerWith(rows, (sub || category).name, parts.filter(Boolean).join(' · '));
}

function openOverviewCategoryDrawer() {
    if (overview.sub !== null) {
        overview.sub = null;
        renderDashboard();
    }
    openOverviewDrawer(_ovTree.find(c => c.key === overview.category));
}

function overviewTooltipHtml(node, month) {
    const value = node.months[month - 1];
    const delta = overviewDelta(node, month);
    const so = _ovCtx.inProgress && month === _ovCtx.lastMonth ? ' (so far)' : '';
    return `<div class="ov-tt-month">${OV_MONTH_NAMES[month - 1]}${so}</div>`
        + `<div class="ov-tt-amount">${value === 0 ? 'No spending' : formatMoney(toDisplay(value))}</div>`
        + (delta ? `<div class="ov-delta ${delta.dir}">${delta.text}</div>` : '');
}

function overviewNodeForRow(row) {
    const list = row.dataset.col === 'left' ? _ovCategoryNodes : _ovSubNodes;
    return list[Number(row.dataset.index)];
}

function hideOverviewTooltip() {
    document.getElementById('ovTooltip').classList.remove('show');
}

function showOverviewTooltip(e) {
    if (e.pointerType && e.pointerType !== 'mouse') return;
    if (!window.matchMedia('(hover: hover)').matches) return;
    const bar = e.target.closest?.('.sm');
    const row = bar && bar.closest('.ov-row');
    const node = row && overviewNodeForRow(row);
    const month = bar ? Number(bar.dataset.month) : 0;
    if (!node || month > _ovCtx.lastMonth) { hideOverviewTooltip(); return; }
    const tip = document.getElementById('ovTooltip');
    tip.innerHTML = overviewTooltipHtml(node, month);
    tip.classList.add('show');
    const gap = 14, edge = 8;
    const { width, height } = tip.getBoundingClientRect();
    let x = e.clientX + gap;
    let y = e.clientY + gap;
    if (x + width > window.innerWidth - edge) x = e.clientX - width - gap;
    if (y + height > window.innerHeight - edge) y = e.clientY - height - gap;
    tip.style.left = `${Math.max(edge, x)}px`;
    tip.style.top = `${Math.max(edge, y)}px`;
}

function onOverviewPanelClick(e) {
    const bar = e.target.closest('.sm');
    const row = e.target.closest('.ov-row');
    const node = row && overviewNodeForRow(row);
    if (bar) {
        // The month changes and the drawer opens for the clicked row's transactions.
        if (toggleOverviewBarMonth(Number(bar.dataset.month)) && node) {
            if (row.dataset.col === 'left') openOverviewDrawer(node);
            else openOverviewDrawer(_ovTree.find(c => c.key === overview.category), node);
        }
        return;
    }
    if (!node) return;
    if (row.dataset.col === 'left') selectOverviewCategory(Number(row.dataset.index));
    else selectOverviewSub(node);
}

function selectOverviewSub(sub) {
    overview.sub = sub.key;
    overview.scoped = true;
    renderDashboard();
    openOverviewDrawer(_ovTree.find(c => c.key === overview.category), sub);
}

// Switching between the mobile and desktop layouts starts over at level 1.
function onOverviewLayoutChange() {
    overview.level = 1;
    closeDrawer();
    hideOverviewTooltip();
    renderOverview();
}

function initOverview() {
    const panel = document.getElementById('ovPanel');
    panel.addEventListener('click', onOverviewPanelClick);
    panel.addEventListener('pointermove', showOverviewTooltip);
    panel.addEventListener('pointerleave', hideOverviewTooltip);
    window.addEventListener('scroll', hideOverviewTooltip, { passive: true, capture: true });
    document.addEventListener('mouseleave', hideOverviewTooltip);
    window.matchMedia(OV_MOBILE_QUERY).addEventListener('change', onOverviewLayoutChange);
}

// =====================================================
//  DASHBOARD CROSS-FILTER
// =====================================================
function getChartData(skipMonth = false, skipType = false) {
    return filteredData.filter(row => {
        if (!skipMonth && chartFilters.monthKey) {
            const key = `${row.Year}-${String(row.Month).padStart(2,'0')}`;
            if (key !== chartFilters.monthKey) return false;
        }
        if (!skipType && chartFilters.typeKey && chartFilters.kind) {
            if (row.kind === chartFilters.kind) {
                const val = chartFilters.typeLevel === 'Expense' ? row.Expense : row.Type;
                if (val !== chartFilters.typeKey) return false;
                if (chartFilters.typeParent && row.Type !== chartFilters.typeParent) return false;
            }
        }
        return true;
    });
}


// =====================================================
//  SHARED DASHBOARD BAR OPTIONS
// =====================================================
function makeBarOptions(onBarClick, onLegendClick, horizontal = false) {
    return {
        indexAxis: horizontal ? 'y' : 'x',
        responsive: true,
        maintainAspectRatio: false,
        onClick(evt, elements) {
            if (elements.length > 0 && onBarClick)
                onBarClick(elements[0].index, elements[0].datasetIndex);
        },
        onHover(e) { e.native.target.style.cursor = 'pointer'; },
        plugins: {
            legend: {
                position: 'top',
                labels: { font: { size: 11 }, padding: 12 },
                onClick(e, legendItem, legend) {
                    const ci   = legend.chart;
                    const meta = ci.getDatasetMeta(legendItem.datasetIndex);
                    meta.hidden = meta.hidden === null
                        ? !ci.data.datasets[legendItem.datasetIndex].hidden : null;
                    ci.update();
                    if (onLegendClick) onLegendClick(legendItem.text, meta.hidden === true);
                }
            },
            tooltip: {
                callbacks: { label: ctx => ` ${ctx.dataset.label}: ${formatMoney(horizontal ? ctx.parsed.x : ctx.parsed.y)}` }
            }
        },
        scales: horizontal ? {
            x: {
                beginAtZero: true,
                ticks: { callback: v => `${(v/1000).toFixed(0)}k ${currSymbol()}` },
                grid:  { color: chartGridColor() }
            },
            y: { grid: { display: false } }
        } : {
            y: {
                beginAtZero: true,
                ticks: { callback: v => `${(v/1000).toFixed(0)}k ${currSymbol()}` },
                grid:  { color: chartGridColor() }
            },
            x: { grid: { display: false } }
        }
    };
}


// =====================================================
//  DRAWER
// =====================================================
function openDrawerWith(rows, title, subtitle) {
    drawerData     = rows;
    drawerFiltered = [...rows];
    drawerPage     = 1;
    drawerSort     = { key: 'Date', dir: 'asc' };
    document.getElementById('drawerTitle').textContent    = title;
    document.getElementById('drawerSubtitle').textContent = subtitle;
    document.getElementById('drawerSearch').value         = '';
    renderDrawerTable();
    document.getElementById('drawerOverlay').classList.add('open');
    document.getElementById('transactionDrawer').classList.add('open');
}

function closeDrawer() {
    document.getElementById('drawerOverlay').classList.remove('open');
    document.getElementById('transactionDrawer').classList.remove('open');
}

function getTransactionEditorState(view) {
    if (view === 'monthly') {
        return {
            data: monthlyViewData,
            filtered: monthlyViewFiltered,
            page: monthlyViewPage,
            dirtyRows: monthlyViewDirtyRows,
            saving: monthlyViewSaving,
            sort: monthlyViewSort,
            searchId: 'monthlySearch',
            bodyId: 'monthlyTableBody',
            paginationId: 'monthlyPagination',
            summaryId: 'monthlySummary',
            saveButtonId: 'monthlySaveButton',
        };
    }
    return {
        data: drawerData,
        filtered: drawerFiltered,
        page: drawerPage,
        dirtyRows: drawerDirtyRows,
        saving: drawerSaving,
        sort: drawerSort,
        searchId: 'drawerSearch',
        bodyId: 'drawerTableBody',
        paginationId: 'drawerPagination',
        summaryId: 'drawerSummary',
        saveButtonId: 'drawerSaveButton',
    };
}

function transactionRowsPerPage(view = 'drawer') {
    return view === 'monthly' ? monthlyRowsPerPage : ROWS_PER_PAGE;
}

function scheduleMonthlyPageSize() {
    if (typeof window === 'undefined' || activeTab !== 'monthly' || monthlyPageSizeFrame !== null) return;
    monthlyPageSizeFrame = window.requestAnimationFrame(() => {
        monthlyPageSizeFrame = null;
        if (activeTab !== 'monthly') return;
        const body = document.getElementById('monthlyTableBody');
        if (body.contains(document.activeElement)) return;
        const rows = [...body.querySelectorAll('tr')];
        if (!monthlyViewFiltered.length || !rows.length) return;
        const tallestRow = rows.reduce((tallest, row) =>
            row.getBoundingClientRect().height > tallest.getBoundingClientRect().height ? row : tallest);
        const rowHeight = tallestRow.getBoundingClientRect().height;
        if (!rowHeight) return;
        const measurement = tallestRow.cloneNode(true);
        measurement.classList.add('monthly-row-measure');
        measurement.style.visibility = 'hidden';
        body.appendChild(measurement);
        const previousRowHeight = measurement.getBoundingClientRect().height;
        measurement.remove();
        if (!previousRowHeight) return;
        const maximum = Math.max(1, Math.floor(ROWS_PER_PAGE * previousRowHeight / rowHeight));
        const homeBottom = document.getElementById('tabHome').getBoundingClientRect().bottom + window.scrollY;
        const padding = parseFloat(getComputedStyle(document.querySelector('main')).paddingBottom);
        const space = window.innerHeight - homeBottom - padding;
        const size = Math.max(1, Math.min(maximum, rows.length + Math.floor(space / rowHeight)));
        if (size === monthlyRowsPerPage) return;
        // A partial page (e.g. the last one) gives a misleading measurement; never shrink from it.
        if (size < monthlyRowsPerPage && rows.length < monthlyRowsPerPage) return;
        monthlyViewPage = Math.floor((monthlyViewPage - 1) * monthlyRowsPerPage / size) + 1;
        monthlyRowsPerPage = size;
        renderDrawerTable('monthly');
    });
}

function setTransactionEditorFiltered(view, rows) {
    if (view === 'monthly') monthlyViewFiltered = rows;
    else drawerFiltered = rows;
}

function updateDrawerSaveButton(view = 'drawer') {
    const state = getTransactionEditorState(view);
    const button = document.getElementById(state.saveButtonId);
    if (!button) return;
    const count = state.dirtyRows.size;
    button.disabled = state.saving || count === 0;
    const label = state.saving
        ? 'Saving changes…'
        : count ? `Save changes (${count})` : 'Save changes';
    button.setAttribute('aria-label', label);
    button.title = label;
}

function markDrawerRowDirty(row, view = 'drawer') {
    getTransactionEditorState(view).dirtyRows.add(row);
    updateDrawerSaveButton(view);
}

function updateDrawerRowDate(row, value) {
    if (!isValidIsoDate(value)) return false;
    const [year, month] = value.split('-').map(Number);
    row.Date = value;
    row.DateSortKey = parseDateSortKey(row.Date);
    row.Month = month;
    row.Year = year;
    return true;
}

async function saveDrawerChanges(view = 'drawer') {
    const state = getTransactionEditorState(view);
    if (state.saving || !state.dirtyRows.size) return;
    if (transactionDeletesInProgress.size) {
        showToast('❌ Wait for transaction deletion to finish', 'error');
        return;
    }
    if (view === 'monthly') monthlyViewSaving = true;
    else drawerSaving = true;
    updateDrawerSaveButton(view);

    let saved = 0;
    const failed = [];
    for (const row of [...state.dirtyRows]) {
        const snapshot = JSON.stringify(rowToSupabaseData(row));
        try {
            await apiSaveRow(row);
            saved++;
            if (JSON.stringify(rowToSupabaseData(row)) === snapshot) state.dirtyRows.delete(row);
        } catch (err) {
            failed.push(err.message);
        }
    }

    if (view === 'monthly') monthlyViewSaving = false;
    else drawerSaving = false;
    updateDrawerSaveButton(view);
    if (failed.length) {
        const message = `❌ Saved ${saved}; ${failed.length} failed: ${failed[0]}`;
        showToast(message, 'error');
    } else {
        showToast(`✅ Saved ${saved} transaction${saved === 1 ? '' : 's'}`, 'success');
    }
    if (view === 'monthly') renderMonthlyView();
}

function renderDrawerTable(view = 'drawer') {
    const state = getTransactionEditorState(view);
    const search = (document.getElementById(state.searchId)?.value || '').toLowerCase();
    const filtered = state.data.filter(row => {
        const okSr = !search ||
            row.Type.toLowerCase().includes(search)    ||
            row.Expense.toLowerCase().includes(search) ||
            row.Date.includes(search)                  ||
            row.Comments.toLowerCase().includes(search) ||
            (view === 'monthly' && [row.Account, String(row.Amount)]
                .some(value => String(value || '').toLowerCase().includes(search)));
        return okSr;
    });

    filtered.sort((a, b) => {
        let A = state.sort.key === 'Date' ? a.DateSortKey : a[state.sort.key];
        let B = state.sort.key === 'Date' ? b.DateSortKey : b[state.sort.key];
        if (state.sort.key === 'Amount') { A = Math.abs(a.Amount); B = Math.abs(b.Amount); }
        if (A < B) return state.sort.dir === 'asc' ? -1 : 1;
        if (A > B) return state.sort.dir === 'asc' ?  1 : -1;
        return 0;
    });
    setTransactionEditorFiltered(view, filtered);

    if (view === 'monthly') {
        monthlyViewPage = Math.min(monthlyViewPage, Math.max(
            1, Math.ceil(filtered.length / transactionRowsPerPage(view))
        ));
    }
    const pageIndex = view === 'monthly' ? monthlyViewPage : drawerPage;
    const rowsPerPage = transactionRowsPerPage(view);
    const start = (pageIndex - 1) * rowsPerPage;
    const page  = filtered.slice(start, start + rowsPerPage);
    const tbody = document.getElementById(state.bodyId);

    const fmtFn = v => formatMoney(toDisplay(v));

    // Ensure datalists are populated for autocomplete
    updateTxDataLists();

    tbody.innerHTML = '';

    if (!page.length) {
        const empty = document.createElement('tr');
        empty.innerHTML = `<td colspan="7" style="text-align:center;padding:1.5rem;color:var(--text-light)">No transactions found.</td>`;
        tbody.appendChild(empty);
    } else {
        page.forEach(row => {
            const tr = document.createElement('tr');
            if (row.excluded) tr.classList.add('tx-row-dimmed');

            // ── Date ──────────────────────────────────
            const tdDate = document.createElement('td');
            const inpDate = document.createElement('input');
            inpDate.className = 'tx-date-input drawer-date-input';
            inpDate.type = 'text';
            inpDate.value = row.Date;
            inpDate.placeholder = 'YYYY-MM-DD';
            inpDate.setAttribute('aria-label', 'Transaction date (YYYY-MM-DD)');
            inpDate.addEventListener('change', () => {
                if (!updateDrawerRowDate(row, inpDate.value.trim())) {
                    inpDate.value = row.Date;
                    showToast('❌ Enter a valid date in YYYY-MM-DD format', 'error');
                    return;
                }
                markDrawerRowDirty(row, view);
                applyGlobalFilters();
                renderDashboard();
                if (activeTab === 'highlights') renderHighlightsTab();
                if (view === 'monthly') renderMonthlyView();
            });
            tdDate.dataset.label = 'Date';
            tdDate.appendChild(inpDate);
            tr.appendChild(tdDate);

            // ── Amount ────────────────────────────────
            const tdAmt = document.createElement('td');
            tdAmt.className = `${row.Amount >= 0 ? 'amount-saving' : 'amount-expense'} tx-amount`;
            tdAmt.dataset.label = 'Amount';
            if (view === 'monthly') {
                const inpAmount = document.createElement('input');
                inpAmount.className = `tx-amount-input ${row.Amount < 0 ? 'amount-expense' : 'amount-saving'}`;
                inpAmount.type = 'number';
                inpAmount.step = '0.0001';
                inpAmount.value = row.Amount;
                inpAmount.setAttribute('aria-label', 'Transaction amount');
                inpAmount.addEventListener('change', () => {
                    const value = inpAmount.value.trim() === '' ? NaN : Number(inpAmount.value);
                    if (!Number.isFinite(value)) {
                        inpAmount.value = row.Amount;
                        showToast('❌ Enter a valid amount', 'error');
                        return;
                    }
                    row.Amount = value;
                    inpAmount.className = `tx-amount-input ${value < 0 ? 'amount-expense' : 'amount-saving'}`;
                    row.kind = transactionKind(value, row.Type, row.Expense);
                    markDrawerRowDirty(row, view);
                    applyGlobalFilters();
                    renderDashboard();
                    renderMonthlyView();
                });
                tdAmt.appendChild(inpAmount);
            } else {
                tdAmt.textContent = (row.Amount >= 0 ? '+' : '−') +
                    new Intl.NumberFormat('da-DK', { maximumFractionDigits: 2 }).format(Math.abs(row.Amount));
            }
            tr.appendChild(tdAmt);

            // ── Sub-category (Expense) — editable ────
            const tdExp  = document.createElement('td');
            tdExp.dataset.label = 'Sub-category';
            const inpExp = document.createElement('input');
            inpExp.className   = 'drawer-cat-input';
            inpExp.setAttribute('list', 'expenseOptions');
            inpExp.value       = row.Expense;
            inpExp.placeholder = 'Sub-category…';
            inpExp.addEventListener('change', () => {
                row.Expense = inpExp.value.trim();
                row.kind = transactionKind(row.Amount, row.Type, row.Expense);
                markDrawerRowDirty(row, view);
                updateTxDataLists();
                applyGlobalFilters();
                renderDashboard();
                if (activeTab === 'highlights') renderHighlightsTab();
                if (view === 'monthly') renderMonthlyView();
            });
            tdExp.appendChild(inpExp);
            tr.appendChild(tdExp);

            // ── Category (Type) — editable ────────────
            const tdType  = document.createElement('td');
            tdType.dataset.label = 'Category';
            const inpType = document.createElement('input');
            inpType.className   = 'drawer-cat-input';
            inpType.setAttribute('list', 'typeOptions');
            inpType.value       = row.Type;
            inpType.placeholder = 'Category…';
            inpType.addEventListener('change', () => {
                row.Type = inpType.value.trim();
                row.kind = transactionKind(row.Amount, row.Type, row.Expense);
                markDrawerRowDirty(row, view);
                updateTxDataLists();
                applyGlobalFilters();
                renderDashboard();
                if (activeTab === 'highlights') renderHighlightsTab();
                if (view === 'monthly') renderMonthlyView();
            });
            tdType.appendChild(inpType);
            tr.appendChild(tdType);

            // ── Description (editable comment) ────────
            const tdDesc   = document.createElement('td');
            tdDesc.dataset.label = 'Description';
            const inpDesc  = document.createElement('input');
            inpDesc.className   = 'drawer-cat-input';
            inpDesc.value       = row.Comments || '';
            inpDesc.placeholder = 'Add comment…';
            inpDesc.title       = row.Comments || '';
            inpDesc.addEventListener('change', () => {
                row.Comments     = inpDesc.value;
                inpDesc.title    = inpDesc.value;
                markDrawerRowDirty(row, view);
            });
            tdDesc.appendChild(inpDesc);
            if (view === 'monthly') tr.insertBefore(tdDesc, tdExp);
            else tr.appendChild(tdDesc);

            // ── Account ───────────────────────────────
            if (view !== 'monthly') {
                const tdAcct = document.createElement('td');
                tdAcct.dataset.label = 'Account';
                const acct = String(row.Account || '').toLowerCase();
                const acctSel = document.createElement('select');
                acctSel.className = `tx-acct-select tx-acct-${acct}`;
                acctSel.innerHTML = accountOptionsHtml(acct);
                acctSel.addEventListener('change', () => {
                    row.Account = acctSel.value;
                    acctSel.className = `tx-acct-select tx-acct-${acctSel.value}`;
                    markDrawerRowDirty(row, view);
                });
                tdAcct.appendChild(acctSel);
                tr.appendChild(tdAcct);
            }

            // ── Analytics toggle ──────────────────────
            const tdExcl = document.createElement('td');
            tdExcl.dataset.label = 'Analytics';
            const btn    = document.createElement('button');
            const setBtn = () => {
                btn.className = `tx-excl-btn ${row.excluded ? 'tx-excluded' : 'tx-included'}`;
                btn.textContent = row.excluded ? '🚫 Off' : '✅ On';
                btn.title = row.excluded
                    ? 'Excluded from analytics — click to include'
                    : 'Included in analytics — click to exclude';
                tr.classList.toggle('tx-row-dimmed', !!row.excluded);
            };
            setBtn();
            btn.addEventListener('click', () => {
                row.excluded = !row.excluded;
                setBtn();
                markDrawerRowDirty(row, view);
                applyGlobalFilters();
                renderDashboard();
                if (activeTab === 'highlights') renderHighlightsTab();
                if (view === 'monthly') renderMonthlyView();
            });
            tdExcl.appendChild(btn);
            tr.appendChild(tdExcl);

            if (view === 'monthly') {
                const tdActions = document.createElement('td');
                tdActions.dataset.label = 'Actions';
                tdActions.className = 'tx-actions-cell';
                const duplicate = document.createElement('button');
                duplicate.type = 'button';
                duplicate.className = 'tx-action-btn tx-duplicate-btn';
                duplicate.title = 'Duplicate transaction';
                duplicate.setAttribute('aria-label', 'Duplicate transaction');
                duplicate.textContent = '📋';
                duplicate.addEventListener('click', () => duplicateTransaction(row));
                const remove = document.createElement('button');
                remove.type = 'button';
                remove.className = 'btn-tx-delete tx-action-btn tx-delete-btn';
                remove.title = 'Delete transaction';
                remove.setAttribute('aria-label', 'Delete transaction');
                remove.textContent = '🗑';
                remove.addEventListener('click', () => deleteTransaction(row));
                tdActions.appendChild(duplicate);
                tdActions.appendChild(remove);
                tr.appendChild(tdActions);
            }
            tbody.appendChild(tr);
        });
    }

    const totExp = filtered.filter(d => d.kind === 'expense').reduce((s, d) => s - d.Amount, 0);
    const totSav = filtered.filter(d => d.kind === 'saving').reduce((s, d) => s + d.Amount, 0);

    if (view !== 'monthly') {
        document.getElementById(state.summaryId).innerHTML = `
            <div class="drawer-summary-item">Records: <strong>${filtered.length}</strong></div>
            ${totExp ? `<div class="drawer-summary-item">Expenses: <strong class="amount-expense">${fmtFn(totExp)}</strong></div>` : ''}
            ${totSav ? `<div class="drawer-summary-item">Savings: <strong class="amount-saving">${fmtFn(totSav)}</strong></div>` : ''}`;
    }

    renderDrawerPagination(view);
    updateDrawerSaveButton(view);
    if (view === 'monthly') scheduleMonthlyPageSize();
}

function renderDrawerPagination(view = 'drawer') {
    const state = getTransactionEditorState(view);
    if (view === 'monthly') {
        document.getElementById(state.paginationId).innerHTML = paginationHtml(
            monthlyViewPage, state.filtered.length, transactionRowsPerPage(view), 'changeMonthlyPage'
        );
        return;
    }
    const total = Math.ceil(
        state.filtered.length / transactionRowsPerPage(view)
    );
    const el    = document.getElementById(state.paginationId);
    const currentPage = view === 'monthly' ? monthlyViewPage : drawerPage;
    if (total <= 1) { el.innerHTML = ''; return; }
    let html = `<button class="page-btn pagination-arrow" aria-label="Previous page"
        onclick="changeDrawerPage(${currentPage-1}, '${view}')"
        ${currentPage===1?'disabled':''}>‹</button>`;
    for (let i=1; i<=total; i++) {
        if (i===1||i===total||(i>=currentPage-2&&i<=currentPage+2))
            html += `<button class="page-btn ${i===currentPage?'active':''}"
                onclick="changeDrawerPage(${i}, '${view}')">${i}</button>`;
        else if (i===currentPage-3||i===currentPage+3)
            html += `<span style="padding:.35rem .5rem;color:var(--text-light)">…</span>`;
    }
    html += `<button class="page-btn pagination-arrow" aria-label="Next page"
        onclick="changeDrawerPage(${currentPage+1}, '${view}')"
        ${currentPage===total?'disabled':''}>›</button>`;
    el.innerHTML = html;
}

function changeMonthlyPage(page) {
    changeDrawerPage(page, 'monthly');
}

function changeDrawerPage(p, view = 'drawer') {
    const total = Math.ceil(
        getTransactionEditorState(view).filtered.length
        / transactionRowsPerPage(view)
    );
    if (p<1||p>total) return;
    if (view === 'monthly') monthlyViewPage = p;
    else drawerPage = p;
    renderDrawerTable(view);
}

function sortDrawer(key, view = 'drawer') {
    const state = getTransactionEditorState(view);
    state.sort.dir = state.sort.key===key ? (state.sort.dir==='asc'?'desc':'asc') : 'asc';
    state.sort.key = key;
    if (view === 'monthly') monthlyViewPage = 1;
    else drawerPage = 1;
    renderDrawerTable(view);
}

// =====================================================
//  MONTHLY VIEW
// =====================================================
function monthlyViewScopeMatches(row, scope = monthlyViewScope) {
    const account = String(row.Account || '').trim().toLowerCase();
    return scope === 'all' || account === scope;
}

function getMonthlyViewScopeRows(scope = monthlyViewScope) {
    return rawData.filter(row => monthlyViewScopeMatches(row, scope));
}

function isMonthlyReviewRow(row) {
    return row.excluded !== true
        && (isReviewCategory(row.Expense) || isReviewCategory(row.Type));
}

function renderMonthlyView() {
    const scopeRows = getMonthlyViewScopeRows();
    const reviewRows = scopeRows.filter(isMonthlyReviewRow);

    document.getElementById('monthlyReviewCount').textContent = String(reviewRows.length);
    const reviewKpi = document.getElementById('monthlyReviewKpi');
    reviewKpi.classList.toggle('active', monthlyViewReviewOnly);
    reviewKpi.setAttribute('aria-pressed', String(monthlyViewReviewOnly));
    monthlyViewData = monthlyViewReviewOnly ? [...reviewRows] : scopeRows;
    monthlyViewPage = Math.min(monthlyViewPage, Math.max(
        1,
        Math.ceil(monthlyViewData.length / transactionRowsPerPage('monthly'))
    ));
    renderDrawerTable('monthly');
}

function setMonthlyScope(scope, render = true) {
    if (!['all', 'anna', 'carlos', 'joint'].includes(scope)) return;
    monthlyViewScope = scope;
    monthlyViewPage = 1;
    document.getElementById('monthlyScopeSelect').value = scope;
    ['all', 'anna', 'carlos', 'joint'].forEach(name => {
        const active = name === scope;
        const button = document.getElementById(
            `monthlyScope${name.charAt(0).toUpperCase()}${name.slice(1)}`
        );
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', String(active));
    });
    if (render) renderMonthlyView();
}

function toggleMonthlyReviewFilter() {
    monthlyViewReviewOnly = !monthlyViewReviewOnly;
    monthlyViewPage = 1;
    renderMonthlyView();
}

function filterMonthlyTransactions() {
    monthlyViewPage = 1;
    renderDrawerTable('monthly');
}


// =====================================================
//  CHART DATA HELPERS
// =====================================================
function buildGrouped(rows, groupKey) {
    const map = {};
    rows.forEach(r => {
        const k = r[groupKey];
        if (!map[k]) map[k] = { p:0, r:0 };
        if (r.PlannedReal==='Planned') map[k].p += Math.abs(r.Amount);
        else                           map[k].r += Math.abs(r.Amount);
    });
    const labels      = Object.keys(map);
    const plannedVals = labels.map(l => map[l].p);
    const realVals    = labels.map(l => map[l].r);
    return { labels, plannedVals, realVals };
}

function sortByTotal(labels, plannedVals, realVals) {
    const idx = labels.map((_,i)=>i)
        .sort((a,b)=>(plannedVals[b]+realVals[b])-(plannedVals[a]+realVals[a]));
    const lc=[...labels],pc=[...plannedVals],rc=[...realVals];
    idx.forEach((si,di)=>{ labels[di]=lc[si]; plannedVals[di]=pc[si]; realVals[di]=rc[si]; });
}


// =====================================================
//  TRANSACTIONS TAB
// =====================================================
function escHtml(s) {
    return String(s ?? '')
        .replace(/&/g,'&amp;').replace(/</g,'&lt;')
        .replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

const FRONTEND_ACCOUNT_OPTIONS = {
    joint: 'Joint',
    anna: 'Anna',
    carlos: 'Carlos',
};

function accountOptionsHtml(currentValue) {
    const selected = String(currentValue || '').trim().toLowerCase();
    const options = [];

    if (!selected) {
        options.push('<option value="" disabled selected>Select account</option>');
    } else if (!Object.prototype.hasOwnProperty.call(FRONTEND_ACCOUNT_OPTIONS, selected)) {
        const label = selected === 'personal'
            ? 'Personal (existing)'
            : `${selected.charAt(0).toUpperCase()}${selected.slice(1)} (existing)`;
        options.push(`<option value="${escHtml(selected)}" disabled selected>${escHtml(label)}</option>`);
    }

    Object.entries(FRONTEND_ACCOUNT_OPTIONS).forEach(([value, label]) => {
        options.push(`<option value="${value}" ${selected === value ? 'selected' : ''}>${label}</option>`);
    });
    return options.join('');
}

function updateTxDataLists() {
    const exEl = document.getElementById('expenseOptions');
    const tyEl = document.getElementById('typeOptions');
    if (!exEl || !tyEl) return;
    const expenses = [...new Set(rawData.map(r => r.Expense).filter(value => value && !isReviewCategory(value)))].sort();
    const types    = [...new Set(rawData.map(r => r.Type).filter(value => value && !isReviewCategory(value)))].sort();
    exEl.innerHTML = expenses.map(e => `<option value="${escHtml(e)}">`).join('');
    tyEl.innerHTML = types.map(t => `<option value="${escHtml(t)}">`).join('');
}

async function deleteTransaction(row) {
    if (transactionDeletesInProgress.has(row)) return;
    if (monthlyViewSaving || drawerSaving) {
        showToast('❌ Wait for changes to finish saving', 'error');
        return;
    }
    if (!confirm('Delete this transaction?')) return;
    transactionDeletesInProgress.add(row);
    try {
        await apiDeleteRow(row.id);
        const index = rawData.indexOf(row);
        if (index !== -1) rawData.splice(index, 1);
        drawerData = drawerData.filter(r => r !== row);
        drawerDirtyRows.delete(row);
        monthlyViewDirtyRows.delete(row);
        applyGlobalFilters();
        if (activeTab === 'monthly') renderMonthlyView();
        renderDrawerTable();
        showToast('✅ Transaction deleted', 'success');
    } catch (err) {
        showToast('❌ Delete failed: ' + err.message, 'error');
    } finally {
        transactionDeletesInProgress.delete(row);
    }
}

function showDuplicatedRow(row) {
    const views = activeTab === 'monthly' ? ['monthly', 'drawer'] : ['drawer'];
    views.forEach(view => {
        const index = getTransactionEditorState(view).filtered.indexOf(row);
        if (index === -1) return;
        const page = Math.floor(index / transactionRowsPerPage(view)) + 1;
        if (view === 'monthly') monthlyViewPage = page;
        else drawerPage = page;
        renderDrawerTable(view);
    });
}

async function duplicateTransaction(source) {
    const duplicate = {
        ...source,
        id: '',
        sourceSystem: '',
        sourceEntryReference: '',
        insertedAt: null,
    };
    try {
        const saved = await apiSaveRow(duplicate);
        const newRow = supabaseDataToRow(saved);
        const sourceIndex = rawData.indexOf(source);
        if (sourceIndex === -1) rawData.push(newRow);
        else rawData.splice(sourceIndex + 1, 0, newRow);
        const drawerSourceIndex = drawerData.indexOf(source);
        if (drawerSourceIndex !== -1) drawerData.splice(drawerSourceIndex + 1, 0, newRow);
        applyGlobalFilters();
        renderDashboard();
        if (activeTab === 'highlights') renderHighlightsTab();
        if (activeTab === 'monthly') renderMonthlyView();
        renderDrawerTable();
        showDuplicatedRow(newRow);
        showToast('✅ Transaction duplicated', 'success');
    } catch (err) {
        showToast('❌ Duplicate failed: ' + err.message, 'error');
    }
}

// =====================================================
//  CATEGORY RULES
// =====================================================
let categoryRules = [];   // ordered by position; unsaved drafts have id ''
let rulePage = 1;

function parseRuleKeywords(text) {
    return text.split('|').filter(keyword => keyword.trim() !== '');
}

async function loadCategoryRules() {
    try {
        const { data, error } = await supabaseClient
            .from('category_rules')
            .select('id, position, category, subcategory, keywords, is_excluded, from_account')
            .order('position', { ascending: true });
        if (error) throw new Error(error.message);
        categoryRules = data || [];
        renderCategoriesTab();
    } catch (err) {
        showToast('❌ Failed to load category rules: ' + err.message, 'error');
    }
}

function openRulesHelp() {
    document.getElementById('rulesHelpModal').classList.add('open');
}
function closeRulesHelp() {
    document.getElementById('rulesHelpModal').classList.remove('open');
}

function addCategoryRule() {
    if (categoryRules.some(rule => !rule.id)) return;
    categoryRules.unshift({ id: '', position: null, category: '', subcategory: '', keywords: [], is_excluded: false, from_account: '' });
    const search = document.getElementById('ruleSearch');
    if (search) search.value = '';
    rulePage = 1;
    renderCategoriesTab();
}

function renderCategoriesTab() {
    const tbody = document.getElementById('ruleTableBody');
    if (!tbody) return;
    const search = (document.getElementById('ruleSearch')?.value || '').toLowerCase();

    const shown = categoryRules
        .map((rule, i) => ({ rule, i }))
        .filter(({ rule }) => !rule.id || !search
            || [rule.category, rule.subcategory, (rule.keywords || []).join('|')]
                .join(' ').toLowerCase().includes(search));
    const totalPages = Math.max(Math.ceil(shown.length / ROWS_PER_PAGE), 1);
    rulePage = Math.min(Math.max(rulePage, 1), totalPages);

    tbody.innerHTML = '';
    shown.slice((rulePage - 1) * ROWS_PER_PAGE, rulePage * ROWS_PER_PAGE).forEach(({ rule, i }) => {
        const keywords = (rule.keywords || []).join('|');
        const tr = document.createElement('tr');
        tr.dataset.idx = i;
        tr.innerHTML = `
            <td data-label="Category"><input class="tx-cat-input" data-field="category" value="${escHtml(rule.category)}" placeholder="Category…" aria-label="Category"></td>
            <td data-label="Sub-category"><input class="tx-cat-input" data-field="subcategory" value="${escHtml(rule.subcategory)}" placeholder="Sub-category…" aria-label="Sub-category"></td>
            <td data-label="Key words"><input class="tx-comment-input" data-field="keywords" value="${escHtml(keywords)}" placeholder="word|another word" title="${escHtml(keywords)}" aria-label="Key words"></td>
            <td data-label="From account"><select class="tx-acct-select" data-field="from_account" aria-label="From account">
                ${['', 'all', 'joint', 'anna', 'carlos'].map(a => `<option value="${a}" ${a === (rule.from_account || '') ? 'selected' : ''}>${a || '—'}</option>`).join('')}
            </select></td>
            <td data-label="Analytics"><button class="${rule.is_excluded ? 'tx-excl-btn tx-excluded' : 'tx-excl-btn tx-included'}" title="Off = matching transactions are excluded from analytics">${rule.is_excluded ? '🚫 Off' : '✅ On'}</button></td>
            <td data-label="Actions" class="tx-actions-cell">
                <button class="tx-action-btn tx-save-btn rule-save-btn" title="Save rule" aria-label="Save rule">\ud83d\udcbe</button>
                <button class="tx-action-btn tx-duplicate-btn rule-duplicate-btn" title="Duplicate rule below" aria-label="Duplicate rule">\ud83d\udccb</button>
                <button class="btn-tx-delete tx-action-btn tx-delete-btn rule-delete-btn" title="Delete rule" aria-label="Delete rule">\ud83d\uddd1</button>
            </td>
        `;
        tbody.appendChild(tr);
    });
    const pagination = document.getElementById('rulePagination');
    if (pagination) pagination.innerHTML = paginationHtml(rulePage, shown.length, ROWS_PER_PAGE, 'changeRulesPage');

    const ruleFromRow = tr => {
        const value = field => tr.querySelector(`[data-field="${field}"]`).value;
        return {
            category: value('category').trim(),
            subcategory: value('subcategory').trim(),
            keywords: parseRuleKeywords(value('keywords')),
            from_account: value('from_account'),
        };
    };
    const rowIndex = el => parseInt(el.closest('tr').dataset.idx, 10);

    // Keep unsaved edits in the model so re-rendering after a save doesn't discard them.
    const syncEdit = e => {
        const input = e.target.closest('[data-field]');
        if (!input) return;
        const rule = categoryRules[rowIndex(input)];
        if (!rule) return;
        const field = input.dataset.field;
        if (field === 'keywords') rule.keywords = parseRuleKeywords(input.value);
        else if (field === 'from_account') rule.from_account = input.value;
        else rule[field] = input.value;
    };
    tbody.oninput = syncEdit;
    tbody.onchange = syncEdit;

    tbody.querySelectorAll('.tx-excl-btn').forEach(btn => {
        btn.addEventListener('click', e => {
            const rule = categoryRules[rowIndex(e.currentTarget)];
            rule.is_excluded = !rule.is_excluded;
            e.currentTarget.className = rule.is_excluded ? 'tx-excl-btn tx-excluded' : 'tx-excl-btn tx-included';
            e.currentTarget.textContent = rule.is_excluded ? '🚫 Off' : '✅ On';
            showToast('Press 💾 to save this change', 'info');
        });
    });

    tbody.querySelectorAll('.rule-save-btn').forEach(btn => {
        btn.addEventListener('click', async e => {
            const tr = e.currentTarget.closest('tr');
            const idx = rowIndex(e.currentTarget);
            const rule = categoryRules[idx];
            const fields = ruleFromRow(tr);
            if (!fields.category || !fields.subcategory || !fields.keywords.length) {
                showToast('❌ Category, sub-category and at least one key word are required', 'error');
                return;
            }
            try {
                const position = rule.id
                    ? rule.position
                    : (categoryRules.find(r => r.id)?.position ?? 1) - 1;
                const row = { ...fields, is_excluded: Boolean(rule.is_excluded), position };
                if (rule.id) row.id = rule.id;
                const { data, error } = await supabaseClient
                    .from('category_rules').upsert(row).select().single();
                if (error) throw new Error(error.message);
                categoryRules[idx] = data;
                renderCategoriesTab();
                showToast('✅ Rule saved', 'success');
            } catch (err) {
                showToast('❌ Save failed: ' + err.message, 'error');
            }
        });
    });

    tbody.querySelectorAll('.rule-duplicate-btn').forEach(btn => {
        btn.addEventListener('click', async e => {
            const idx = rowIndex(e.currentTarget);
            const source = categoryRules[idx];
            if (!source.id) return;
            const next = categoryRules.slice(idx + 1).find(r => r.id);
            const position = next ? (source.position + next.position) / 2 : source.position + 1;
            try {
                const { data, error } = await supabaseClient
                    .from('category_rules')
                    .insert({ category: source.category, subcategory: source.subcategory, keywords: source.keywords, is_excluded: source.is_excluded, from_account: source.from_account, position })
                    .select().single();
                if (error) throw new Error(error.message);
                categoryRules.splice(idx + 1, 0, data);
                renderCategoriesTab();
                showToast('✅ Rule duplicated', 'success');
            } catch (err) {
                showToast('❌ Duplicate failed: ' + err.message, 'error');
            }
        });
    });

    tbody.querySelectorAll('.rule-delete-btn').forEach(btn => {
        btn.addEventListener('click', async e => {
            const idx = rowIndex(e.currentTarget);
            const rule = categoryRules[idx];
            if (rule.id) {
                if (!confirm('Delete this rule?')) return;
                try {
                    const { error } = await supabaseClient.from('category_rules').delete().eq('id', rule.id);
                    if (error) throw new Error(error.message);
                } catch (err) {
                    showToast('❌ Delete failed: ' + err.message, 'error');
                    return;
                }
                showToast('✅ Rule deleted', 'success');
            }
            categoryRules.splice(idx, 1);
            renderCategoriesTab();
        });
    });
}

function paginationHtml(page, totalCount, rowsPerPage, handler) {
    const pageCount = Math.max(Math.ceil(totalCount / rowsPerPage), 1);
    const firstItem = totalCount ? (page - 1) * rowsPerPage + 1 : 0;
    const lastItem = Math.min(page * rowsPerPage, totalCount);
    const pages = [...new Set([
        1, pageCount, page - 2, page - 1, page, page + 1, page + 2,
    ].filter(p => p >= 1 && p <= pageCount))].sort((a, b) => a - b);
    const pageButtons = [];

    pages.forEach((p, index) => {
        if (index && p - pages[index - 1] > 1) {
            pageButtons.push('<span class="tx-pagination-ellipsis">…</span>');
        }
        pageButtons.push(`<button type="button" class="page-btn ${p === page ? 'active' : ''}"
            onclick="${handler}(${p})" ${p === page ? 'aria-current="page"' : ''}>${p}</button>`);
    });

    return `
        <span class="tx-pagination-summary">Showing ${firstItem}–${lastItem} of ${totalCount}</span>
        ${pageCount > 1 ? `<div class="tx-pagination-controls">
            <button type="button" class="page-btn pagination-arrow" aria-label="Previous page"
                onclick="${handler}(${page - 1})"
                ${page === 1 ? 'disabled' : ''}>‹</button>
            ${pageButtons.join('')}
            <button type="button" class="page-btn pagination-arrow" aria-label="Next page"
                onclick="${handler}(${page + 1})"
                ${page === pageCount ? 'disabled' : ''}>›</button>
        </div>` : ''}`;
}

function changeRulesPage(page) {
    if (!Number.isInteger(page) || page < 1) return;
    rulePage = page;
    renderCategoriesTab();
}

// =====================================================
//  TOAST
// =====================================================
function showToast(msg, type='info') {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.className   = `toast ${type} show`;
    setTimeout(() => el.classList.remove('show'), 4000);
}


// =====================================================
//  HIGHLIGHTS TAB
// =====================================================
function setHighlightsCategoryKind(kind) {
    highlightsCategoryKind = kind;
    renderHighlightsTab();
}

function getHighlightsAnalyticsRows() {
    const now = new Date();
    const currentMonthIndex = now.getFullYear() * 12 + now.getMonth();

    return rawData.filter(row => {
        if (row.excluded || row.PlannedReal !== 'Real') return false;
        const year = Number(row.Year);
        const month = Number(row.Month);
        return Number.isInteger(year)
            && Number.isInteger(month)
            && month >= 1
            && month <= 12
            && year * 12 + month - 1 <= currentMonthIndex;
    });
}

function renderHighlightsTab() {
    const content = document.getElementById('highlightsContent');
    if (!content) return;
    const highlightYearFilterOpen = document.getElementById('hlYearMsPanel')?.style.display === 'block';
    if (charts.highlightsSavings) {
        charts.highlightsSavings.destroy();
        charts.highlightsSavings = null;
    }
    if (charts.highlightsCategories) {
        charts.highlightsCategories.destroy();
        charts.highlightsCategories = null;
    }

    const cur = AppCurrency.code;
    const fmt = v => iFormatMoney(iDisp(v, cur), cur);

    const analyticsReal = getHighlightsAnalyticsRows();
    const allYears = [...new Set(analyticsReal.map(d => d.Year))]
        .sort((a, b) => Number(a) - Number(b));
    const selectedYears = globalFilters.years.map(Number).sort((a, b) => a - b);
    const realAll = analyticsReal.filter(d => {
        return !selectedYears.length || selectedYears.includes(Number(d.Year));
    });
    const realExp = realAll.filter(d => d.kind === 'expense');
    const realInc = realAll.filter(d => d.kind === 'saving');
    const filterHtml = `
    <section class="filters-bar hl-filter-bar">
        <div class="filter-group">
            <div class="ms-wrap" id="hlYearMsWrap">
                <button class="ms-trigger" id="hlYearMsTrigger" type="button" onclick="toggleMs('hlYearMs')">All Years ▾</button>
                <div class="ms-panel" id="hlYearMsPanel"></div>
            </div>
        </div>
        <div class="filter-group hl-quick-facts-filter">
            <button type="button" class="hl-quick-facts-button" onclick="openHighlightsQuickFacts()"
                aria-label="Open Quick Facts" title="Quick Facts">
                <span class="hl-quick-facts-label">💡 Quick Facts</span>
                <span class="hl-quick-facts-icon" aria-hidden="true">💡</span>
            </button>
        </div>
    </section>`;

    if (!realAll.length) {
        const quickFactsBody = document.getElementById('highlightsQuickFactsBody');
        if (quickFactsBody) quickFactsBody.innerHTML = '<p class="hl-note">No real data for the selected years.</p>';
        content.innerHTML = filterHtml + `
            <div class="hl-empty">
                <div style="font-size:3rem;margin-bottom:1rem">💡</div>
                <h3>No real data available yet</h3>
                <p>Upload transactions marked as <em>Real</em> to see your financial highlights.</p>
            </div>`;
        populateYearFilter();
        if (highlightYearFilterOpen) {
            document.getElementById('hlYearMsPanel').style.display = 'block';
        }
        return;
    }

    // === Core metrics ===
    const totalExpenses = realExp.reduce((s, d) => s - d.Amount, 0);
    const totalIncome   = realInc.reduce((s, d) => s + d.Amount, 0);
    const netSavings    = totalIncome - totalExpenses;
    const savingsRate   = totalIncome > 0 ? (netSavings / totalIncome * 100) : 0;

    const activeMonths  = new Set(realExp.map(d => `${d.Year}-${String(d.Month).padStart(2,'0')}`));
    const monthCount       = activeMonths.size || 1;
    const avgMonthly       = totalExpenses / monthCount;
    const avgMonthlyIncome = totalIncome / monthCount;

    // Biggest single expense
    const biggestTx = [...realExp].sort((a, b) => a.Amount - b.Amount)[0];

    // Best / worst months
    const monthMap = {};
    realExp.forEach(d => {
        const key = `${d.Year}-${String(d.Month).padStart(2,'0')}`;
        monthMap[key] = (monthMap[key] || 0) + (-d.Amount);
    });
    const monthEntries = Object.entries(monthMap);
    const bestMonth    = monthEntries.length ? [...monthEntries].sort((a, b) => a[1] - b[1])[0] : null;
    const worstMonth   = monthEntries.length ? [...monthEntries].sort((a, b) => b[1] - a[1])[0] : null;

    // Food & dining
    const foodAmt = realExp.filter(d => d.Type === '🛒 Groceries' || d.Expense === 'Bars & Restaurants')
        .reduce((s, d) => s - d.Amount, 0);
    const foodPct = totalExpenses > 0 ? (foodAmt / totalExpenses * 100) : 0;

    // Subscriptions
    const subAmt      = realExp.filter(d => d.Expense === 'Subscriptions').reduce((s, d) => s - d.Amount, 0);
    const subPerMonth = subAmt / monthCount;

    // Helpers
    const MNAMES = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    const fmtMonth = key => {
        if (!key) return '—';
        const [y, m] = key.split('-');
        return `${MNAMES[parseInt(m, 10) - 1]} ${y}`;
    };

    // Savings rate colour
    const srColor = savingsRate >= 20 ? '#10b981' : savingsRate >= 10 ? '#f59e0b' : '#ef4444';
    const srLabel = savingsRate >= 20 ? '🟢 Excellent' : savingsRate >= 10 ? '🟡 Moderate' : '🔴 Needs attention';

    // === Build HTML ===

    // Filter bar
    // KPI row
    const kpiHtml = `
    <section class="kpi-section hl-kpi-row">
        <div class="kpi-card hl-kpi-card">
            <div class="kpi-top"><span class="kpi-icon">💰</span><span class="kpi-label">Savings Rate</span></div>
            <div class="kpi-real" style="color:${srColor}">${savingsRate.toFixed(1)}%</div>
            <div class="kpi-planned-label">${srLabel}</div>
        </div>
        <div class="kpi-card hl-kpi-card">
            <div class="kpi-top"><span class="kpi-icon">📅</span><span class="kpi-label">Avg Monthly Spend</span></div>
            <div class="kpi-real">${fmt(avgMonthly)}</div>
            <div class="kpi-planned-label">Over ${monthCount} month${monthCount !== 1 ? 's' : ''}</div>
        </div>
        <div class="kpi-card hl-kpi-card">
            <div class="kpi-top"><span class="kpi-icon">📈</span><span class="kpi-label">Avg Monthly Income</span></div>
            <div class="kpi-real">${fmt(avgMonthlyIncome)}</div>
            <div class="kpi-planned-label">Over ${monthCount} month${monthCount !== 1 ? 's' : ''}</div>
        </div>
    </section>`;

    // Top categories
    const topCatsHtml = `
    <div class="hl-panel">
        <div class="hl-panel-header">
            <h3>🔥 Top 10 ${highlightsCategoryKind === 'expense' ? 'Expense Categories' : 'Income Sources'}</h3>
            <div class="toggle-group" role="group" aria-label="Category chart data">
                <button class="toggle-btn ${highlightsCategoryKind === 'expense' ? 'active' : ''}"
                    aria-pressed="${highlightsCategoryKind === 'expense'}"
                    onclick="setHighlightsCategoryKind('expense')">Expenses</button>
                <button class="toggle-btn ${highlightsCategoryKind === 'saving' ? 'active' : ''}"
                    aria-pressed="${highlightsCategoryKind === 'saving'}"
                    onclick="setHighlightsCategoryKind('saving')">Income</button>
            </div>
        </div>
        <div class="hl-category-chart-wrap"><canvas id="hlTopCategoriesChart"></canvas></div>
    </div>`;

    const savingsTrendHtml = `
    <div class="hl-panel">
        <div class="hl-panel-header">
            <h3>📈 12-Month Rolling Savings Ratio</h3>
            <span class="chart-hint">Monthly costs and income with rolling ratio</span>
        </div>
        <div class="hl-savings-chart-wrap"><canvas id="hlSavingsTrendChart"></canvas></div>
        <p class="hl-note">The line uses the previous 12 calendar months, including the displayed month. Months without transactions are treated as zero.</p>
    </div>`;

    // Fun facts
    const netColor = netSavings >= 0 ? '#10b981' : '#ef4444';
    const facts = [
        biggestTx
            ? `💸 Biggest single transaction: <strong>${fmt(Math.abs(biggestTx.Amount))}</strong> — ${biggestTx.Expense} on ${biggestTx.Date}`
            : null,
        worstMonth
            ? `🌋 Most expensive month: <strong>${fmtMonth(worstMonth[0])}</strong> at ${fmt(worstMonth[1])}`
            : null,
        bestMonth
            ? `🧊 Cheapest month: <strong>${fmtMonth(bestMonth[0])}</strong> at ${fmt(bestMonth[1])}`
            : null,
        subAmt > 0
            ? `📱 Subscriptions drain <strong>${fmt(subPerMonth)}/month</strong> (${fmt(subAmt)} total)`
            : null,
        foodAmt > 0
            ? `🍔 Food & dining: <strong>${fmt(foodAmt)}</strong> — ${foodPct.toFixed(0)}% of all spending`
            : null,
        `📊 Money in vs out: <strong>${fmt(totalIncome)}</strong> earned, <strong>${fmt(totalExpenses)}</strong> spent → net <strong style="color:${netColor}">${fmt(Math.abs(netSavings))}</strong> ${netSavings >= 0 ? 'saved ✅' : 'deficit ❌'}`,
    ].filter(Boolean);

    const quickFactsBody = document.getElementById('highlightsQuickFactsBody');
    if (quickFactsBody) {
        quickFactsBody.innerHTML = facts.map(f => `<div class="hl-fact">${f}</div>`).join('');
    }

    content.innerHTML = filterHtml + kpiHtml +
        `<div class="hl-two-col">${topCatsHtml}${savingsTrendHtml}</div>`;
    populateYearFilter();
    if (highlightYearFilterOpen) {
        document.getElementById('hlYearMsPanel').style.display = 'block';
    }
    renderHighlightsCategoriesChart(realAll, allYears, cur, selectedYears);
    renderHighlightsSavingsChart(analyticsReal, selectedYears, cur);
}

function renderHighlightsCategoriesChart(rows, allYears, currency, selectedYears) {
    const canvas = document.getElementById('hlTopCategoriesChart');
    if (!canvas) return;

    const categoryKind = highlightsCategoryKind;
    const categoryField = categoryKind === 'expense' ? 'Type' : 'Expense';
    const categoryRows = rows.filter(row => row.kind === categoryKind);
    if (!categoryRows.length) {
        canvas.parentElement.innerHTML = `<p class="hl-note">No ${categoryKind === 'expense' ? 'expense' : 'income'} data for this selection.</p>`;
        return;
    }

    const totalsByCategory = new Map();
    for (const row of categoryRows) {
        const category = row[categoryField] || 'Uncategorized';
        const year = Number(row.Year);
        const yearTotals = totalsByCategory.get(category) || new Map();
        const amount = categoryKind === 'expense' ? -row.Amount : row.Amount;
        yearTotals.set(year, (yearTotals.get(year) || 0) + amount);
        totalsByCategory.set(category, yearTotals);
    }

    const topCategories = [...totalsByCategory.entries()]
        .sort((a, b) =>
            [...b[1].values()].reduce((sum, value) => sum + value, 0)
            - [...a[1].values()].reduce((sum, value) => sum + value, 0)
        )
        .slice(0, 10)
        .map(([category]) => category);
    const years = selectedYears.length ? selectedYears : allYears.map(Number);
    const datasets = years.map(year => {
        const yearIndex = allYears.findIndex(y => Number(y) === year);
        const color = yearColor(yearIndex >= 0 ? yearIndex : 0);
        return {
            label: String(year),
            data: topCategories.map(category =>
                iDisp(totalsByCategory.get(category)?.get(year) || 0, currency)
            ),
            backgroundColor: color.bg,
            borderColor: color.border,
            borderWidth: 1,
            borderRadius: 3,
        };
    });

    const ctx = canvas.getContext('2d');
    ctx.save();
    ctx.font = '11px system-ui, sans-serif';
    const labelWidth = Math.max(0, ...datasets.flatMap(dataset =>
        dataset.data.filter(value => value !== 0)
            .map(value => ctx.measureText(iFormatMoney(value, currency)).width)
    ));
    ctx.restore();

    charts.highlightsCategories = new Chart(canvas, {
        type: 'bar',
        data: {
            labels: topCategories,
            datasets,
        },
        plugins: [{
            id: 'categoryBarValues',
            afterDatasetsDraw(chart) {
                const { ctx } = chart;
                ctx.save();
                ctx.font = '11px system-ui, sans-serif';
                ctx.fillStyle = chartTextColor();
                ctx.textAlign = 'left';
                ctx.textBaseline = 'middle';
                chart.data.datasets.forEach((dataset, datasetIndex) => {
                    if (!chart.isDatasetVisible(datasetIndex)) return;
                    chart.getDatasetMeta(datasetIndex).data.forEach((bar, index) => {
                        const value = dataset.data[index];
                        if (value) ctx.fillText(iFormatMoney(value, currency), bar.x + 6, bar.y);
                    });
                });
                ctx.restore();
            },
        }],
        options: {
            indexAxis: 'y',
            responsive: true,
            maintainAspectRatio: false,
            layout: { padding: { right: labelWidth + 8 } },
            interaction: { mode: 'index', intersect: false },
            plugins: {
                legend: { position: 'top' },
                tooltip: {
                    callbacks: {
                        label: context =>
                            ` ${context.dataset.label}: ${iFormatMoney(context.parsed.x, currency)}`,
                    },
                },
            },
            scales: {
                x: { beginAtZero: true, display: false },
                y: {
                    grid: { display: false },
                    border: { display: false },
                },
            },
        },
    });
}

function renderHighlightsSavingsChart(rows, selectedYears, currency) {
    const canvas = document.getElementById('hlSavingsTrendChart');
    if (!canvas) return;

    const monthlyTotals = new Map();
    for (const row of rows) {
        const year = Number(row.Year);
        const month = Number(row.Month);
        if (
            !Number.isInteger(year)
            || !Number.isInteger(month)
            || month < 1
            || month > 12
        ) {
            continue;
        }
        const monthIndex = year * 12 + month - 1;
        const totals = monthlyTotals.get(monthIndex) || { income: 0, costs: 0 };
        if (row.kind === 'saving') totals.income += row.Amount;
        else totals.costs -= row.Amount;
        monthlyTotals.set(monthIndex, totals);
    }

    if (!monthlyTotals.size) return;

    let firstDataMonth = Infinity;
    for (const monthIndex of monthlyTotals.keys()) {
        firstDataMonth = Math.min(firstDataMonth, monthIndex);
    }

    const now = new Date();
    const currentMonth = now.getFullYear() * 12 + now.getMonth();
    const selectedYearSet = selectedYears.length ? new Set(selectedYears) : null;
    const firstMonth = selectedYears.length
        ? Math.min(...selectedYears) * 12
        : firstDataMonth;
    const lastMonth = selectedYears.length
        ? Math.min(Math.max(...selectedYears) * 12 + 11, currentMonth)
        : currentMonth;

    const labels = [];
    const costs = [];
    const income = [];
    const savingsRatios = [];
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
        'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

    for (let monthIndex = firstMonth; monthIndex <= lastMonth; monthIndex++) {
        const year = Math.floor(monthIndex / 12);
        if (selectedYearSet && !selectedYearSet.has(year)) continue;
        const month = monthIndex % 12;
        const totals = monthlyTotals.get(monthIndex) || { income: 0, costs: 0 };
        labels.push(selectedYears.length === 1 ? monthNames[month] : `${monthNames[month]} ${year}`);
        costs.push(iDisp(totals.costs, currency));
        income.push(iDisp(totals.income, currency));

        let rollingIncome = 0;
        let rollingCosts = 0;
        for (let offset = 0; offset < 12; offset++) {
            const rollingTotals = monthlyTotals.get(monthIndex - offset);
            if (!rollingTotals) continue;
            rollingIncome += rollingTotals.income;
            rollingCosts += rollingTotals.costs;
        }

        const hasFullWindow = monthIndex - 11 >= firstDataMonth;
        savingsRatios.push(
            hasFullWindow && rollingIncome > 0
                ? (rollingIncome - rollingCosts) / rollingIncome * 100
                : null
        );
    }

    const symbol = currency === 'EUR' ? '€' : 'kr';
    charts.highlightsSavings = new Chart(canvas, {
        type: 'bar',
        data: {
            labels,
            datasets: [
                {
                    label: `Costs (${symbol})`,
                    data: costs,
                    backgroundColor: 'rgba(239, 68, 68, 0.68)',
                    borderColor: '#ef4444',
                    borderWidth: 1,
                    borderRadius: 3,
                    yAxisID: 'yAmount',
                },
                {
                    label: `Income (${symbol})`,
                    data: income,
                    backgroundColor: 'rgba(16, 185, 129, 0.68)',
                    borderColor: '#10b981',
                    borderWidth: 1,
                    borderRadius: 3,
                    yAxisID: 'yAmount',
                },
                {
                    type: 'line',
                    label: '12-month savings ratio',
                    data: savingsRatios,
                    borderColor: '#2563eb',
                    backgroundColor: '#2563eb',
                    borderWidth: 3,
                    pointRadius: 2,
                    pointHoverRadius: 4,
                    tension: 0.25,
                    spanGaps: false,
                    yAxisID: 'yRatio',
                },
            ],
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            interaction: { mode: 'index', intersect: false },
            plugins: {
                legend: { position: 'top' },
                tooltip: {
                    callbacks: {
                        label: context => {
                            const value = context.parsed.y;
                            if (value === null || value === undefined) return null;
                            return context.dataset.yAxisID === 'yRatio'
                                ? ` ${context.dataset.label}: ${value.toFixed(1)}%`
                                : ` ${context.dataset.label}: ${iFormatMoney(value, currency)}`;
                        },
                    },
                },
            },
            scales: {
                x: {
                    grid: { display: false },
                    ticks: { autoSkip: true, maxTicksLimit: 18, maxRotation: 45 },
                },
                yAmount: {
                    position: 'left',
                    grid: { color: chartGridColor() },
                    ticks: { callback: value => iFormatMoney(value, currency) },
                },
                yRatio: {
                    position: 'right',
                    grid: { drawOnChartArea: false },
                    ticks: { callback: value => `${Number(value).toFixed(0)}%` },
                },
            },
        },
    });
}


// Initialize the fixed dark theme and authentication on load.
(function () {
    document.documentElement.setAttribute('data-theme', 'dark');
    document.addEventListener('DOMContentLoaded', () => {
        const header = document.querySelector('#appShell > header');
        const updateHeaderHeight = () => {
            document.documentElement.style.setProperty('--navigation-header-height', `${header.getBoundingClientRect().height}px`);
        };
        new ResizeObserver(updateHeaderHeight).observe(header);
        updateHeaderHeight();
        const subtabBar = document.querySelector('.home-subtab-bar');
        const updateSubtabHeight = () => {
            const bar = getComputedStyle(subtabBar).display === 'contents'
                ? subtabBar.querySelector('.investment-subtabs') : subtabBar;
            document.documentElement.style.setProperty('--home-subtab-height', `${bar.getBoundingClientRect().height}px`);
        };
        new ResizeObserver(updateSubtabHeight).observe(subtabBar);
        window.addEventListener('resize', updateSubtabHeight);
        updateSubtabHeight();
        initOverview();
        document.querySelectorAll('.cur-code').forEach(el => { el.textContent = AppCurrency.code; });
        const monthlyLayoutObserver = new ResizeObserver(scheduleMonthlyPageSize);
        for (const selector of ['.home-subtab-bar', '.monthly-view-kpis', '.monthly-view-toolbar', '#monthlyPagination', '#transactionInsertDate']) {
            monthlyLayoutObserver.observe(document.querySelector(selector));
        }
        window.addEventListener('resize', scheduleMonthlyPageSize);
        document.getElementById('monthlyTableBody').addEventListener('focusout', scheduleMonthlyPageSize);
        applyChartTheme();
        initializeSupabaseAuth().catch(error => {
            setAuthMessage('Could not initialize Supabase: ' + error.message);
        });
    });
})();