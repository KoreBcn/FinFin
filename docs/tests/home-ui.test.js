const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');

function localTimestamp(value) {
    const date = new Date(value);
    const pad = n => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function setup() {
    const elements = new Map();
    function element(id) {
        if (!elements.has(id)) {
            const classes = new Set();
            elements.set(id, {
                style: {}, attributes: {}, textContent: '',
                classList: {
                    add: name => classes.add(name),
                    remove: name => classes.delete(name),
                    toggle: (name, value) => value ? classes.add(name) : classes.delete(name),
                    contains: name => classes.has(name)
                },
                setAttribute(name, value) { this.attributes[name] = value; },
                addEventListener() {}
            });
        }
        return elements.get(id);
    }
    const document = {
        getElementById: element,
        querySelectorAll: selector => selector === '.tab-btn' ? [element('navHome'), element('navInvestments'), element('navMortgage')] : [],
        querySelector: selector => selector.includes("'home'") ? element('navHome')
            : selector.includes("'mortgage'") ? element('navMortgage') : element('navInvestments'),
        addEventListener() {},
        documentElement: {
            attributes: {},
            setAttribute(name, value) { this.attributes[name] = value; },
            getAttribute(name) { return this.attributes[name] || null; }
        },
        body: element('body')
    };
    const context = vm.createContext({ document, investmentSubtab: 'portfolio' });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'date-utils.js'), 'utf8'), context);
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8'), context);
    vm.runInContext(`
        renderHighlightsTab = () => { highlightsRendered++; };
        renderInvestments = () => {};
        openInvestments = () => {};
        openHouse = () => {};
        clearInvestments = () => {};
        clearHouse = () => {};
        let transactionsRendered = 0, highlightsRendered = 0;
    `, context);
    return { context, elements };
}

test('switches Home subtabs and preserves the selected subtab after visiting Investments', () => {
    const { context, elements } = setup();
    vm.runInContext("renderMonthlyView = () => { transactionsRendered++; }; switchTab('home'); switchHomeSubtab('monthly')", context);
    assert.equal(elements.get('tabHome').style.display, 'flex');
    assert.equal(elements.get('tabMonthly').style.display, 'flex');
    assert.equal(elements.get('tabDashboard').style.display, 'none');
    assert.equal(elements.get('homeMonthlyTab').attributes['aria-selected'], 'true');
    vm.runInContext("switchTab('investments'); switchTab('home')", context);
    assert.equal(elements.get('tabMonthly').style.display, 'flex');
    assert.equal(elements.get('tabInvestments').style.display, 'none');
    assert.equal(vm.runInContext('transactionsRendered', context), 2);
    vm.runInContext("switchHomeSubtab('highlights')", context);
    assert.equal(elements.get('tabHighlights').style.display, 'flex');
    assert.equal(elements.get('homeMonthlyTab').attributes['aria-selected'], 'false');
    assert.equal(vm.runInContext('highlightsRendered', context), 1);
});

test('keeps the mobile account selection in sync with account scope changes', () => {
    const { context, elements } = setup();
    vm.runInContext("renderMonthlyView = () => {}; setMonthlyScope('joint')", context);
    assert.equal(elements.get('monthlyScopeSelect').value, 'joint');
    assert.equal(elements.get('monthlyScopeJoint').attributes['aria-pressed'], 'true');
    vm.runInContext("setMonthlyScope('all')", context);
    assert.equal(elements.get('monthlyScopeSelect').value, 'all');
    assert.equal(elements.get('monthlyScopeAll').attributes['aria-pressed'], 'true');
});

test('opens Monthly view for Anna first and preserves Home selection across main tabs', () => {
    const { context, elements } = setup();
    vm.runInContext(`
        populateYearFilter = () => {};
        applyGlobalFilters = () => {};
        renderDrawerTable = () => {};
        const now = new Date();
        rawData = [{ Year: now.getFullYear(), Month: 1,
            Account: 'anna', Expense: 'Groceries', Type: '⚠️ Review' }];
        rawData.push({ Year: now.getFullYear(), Account: 'joint', Expense: 'Review' });
        bootstrapApp('ANNA.K.MIKKELSEN@gmail.com');
    `, context);
    assert.equal(elements.get('tabMonthly').style.display, 'flex');
    assert.equal(elements.get('homeMonthlyTab').attributes['aria-selected'], 'true');
    assert.equal(elements.get('monthlyReviewCount').textContent, '1');
    assert.equal(elements.get('monthlyScopeAnna').attributes['aria-pressed'], 'true');
    vm.runInContext("switchHomeSubtab('dashboard'); switchTab('investments'); switchTab('home')", context);
    assert.equal(elements.get('tabDashboard').style.display, 'flex');
});

test('chooses Joint then Carlos when eligible and otherwise opens Dashboard', () => {
    const { context, elements } = setup();
    vm.runInContext(`
        populateYearFilter = () => {};
        applyGlobalFilters = () => {};
        renderDrawerTable = () => {};
        const now = new Date();
        rawData = [
            { Year: now.getFullYear(), Month: now.getMonth() + 1, Account: 'carlos', Expense: 'Review' },
            { Year: now.getFullYear() - 1, Month: now.getMonth() + 1, Account: 'anna', Expense: 'Review' },
            { Year: now.getFullYear() + 1, Month: now.getMonth() + 1, Account: 'anna', Expense: 'Review' },
            { Year: now.getFullYear(), Month: now.getMonth() + 1, Account: 'anna', Type: 'Review', excluded: true }
        ];
        bootstrapApp('anna.k.mikkelsen@gmail.com');
    `, context);
    assert.equal(elements.get('tabMonthly').style.display, 'flex');
    assert.equal(elements.get('monthlyScopeCarlos').attributes['aria-pressed'], 'true');
    assert.equal(elements.get('monthlyReviewCount').textContent, '1');
    vm.runInContext(`
        rawData.push({ Year: now.getFullYear(), Account: 'joint', Type: 'Review' });
        rawData.push({ Year: now.getFullYear(), Account: 'anna', Type: 'Review' });
        bootstrapApp('person@example.com');
    `, context);
    assert.equal(elements.get('tabMonthly').style.display, 'flex');
    assert.equal(elements.get('monthlyScopeJoint').attributes['aria-pressed'], 'true');
    assert.equal(elements.get('monthlyReviewCount').textContent, '1');
    vm.runInContext(`
        rawData = rawData.filter(row => row.Account !== 'anna');
        bootstrapApp('anna.k.mikkelsen@gmail.com');
    `, context);
    assert.equal(elements.get('monthlyScopeJoint').attributes['aria-pressed'], 'true');
    vm.runInContext(`
        rawData = rawData.filter(row => row.Account !== 'joint');
        bootstrapApp('person@example.com');
    `, context);
    assert.equal(elements.get('monthlyScopeCarlos').attributes['aria-pressed'], 'true');
    vm.runInContext(`
        rawData = [{Year: now.getFullYear(), Account: 'anna', Type: 'Review'}];
        bootstrapApp('person@example.com');
    `, context);
    assert.equal(elements.get('tabDashboard').style.display, 'flex');
    assert.equal(elements.get('homeDashboardTab').attributes['aria-selected'], 'true');
    vm.runInContext(`
        rawData = rawData.filter(row => row.Year !== now.getFullYear() || row.excluded);
        bootstrapApp('anna.k.mikkelsen@gmail.com');
    `, context);
    assert.equal(elements.get('tabDashboard').style.display, 'flex');
});

test('ignores a transaction load from a previous sign-in, even for the same user', async () => {
    const { context } = setup();
    let resolve;
    context.client = {
        from() {
            return {
                select() { return this; },
                order() { return this; },
                range() { return new Promise(done => { resolve = done; }); }
            };
        }
    };
    vm.runInContext(`
        supabaseClient = client;
        activeAuthUserId = 'user';
        authGeneration = 1;
        bootstrapApp = () => { throw new Error('stale load must not bootstrap'); };
    `, context);
    const pending = vm.runInContext("loadData('user', 'person@example.com', 1)", context);
    vm.runInContext("activeAuthUserId = null; authGeneration++; activeAuthUserId = 'user'; authGeneration++", context);
    resolve({ data: [], error: null });
    await pending;
    assert.equal(vm.runInContext('rawData.length', context), 0);
});

test('opens Mortgage as a main tab and preserves Investment and Home selections', () => {
    const { context, elements } = setup();
    vm.runInContext(`
        let houseOpens = 0;
        renderMonthlyView = () => {};
        openHouse = () => { houseOpens++; };
        switchHomeSubtab('monthly');
        switchTab('mortgage');
    `, context);
    assert.equal(elements.get('investmentHouse').style.display, 'flex');
    assert.equal(elements.get('tabHome').style.display, 'none');
    assert.equal(elements.get('tabInvestments').style.display, 'none');
    assert.equal(vm.runInContext('houseOpens', context), 1);
    vm.runInContext("switchTab('investments'); switchTab('home')", context);
    assert.equal(elements.get('investmentHouse').style.display, 'none');
    assert.equal(elements.get('tabMonthly').style.display, 'flex');
});

test('Transactions editor includes every year in the selected account scope', () => {
    const { context } = setup();
    vm.runInContext(`
        rawData = [
            {Year: 2026, Month: 11, Account: 'anna'},
            {Year: 2026, Month: 10, Account: 'anna'},
            {Year: 2026, Month: 1, Account: 'anna'},
            {Year: 2025, Month: 12, Account: 'anna'},
            {Year: 2026, Month: 12, Account: 'anna'},
            {Year: 2026, Month: 11, Account: 'joint'},
            {Year: 2026, Month: 11, Account: 'carlos'},
            {Year: 2024, Month: 11, Account: 'personal'}
        ];
        monthlyViewScope = 'anna';
    `, context);

    assert.equal(
        vm.runInContext(
            'getMonthlyViewScopeRows().length',
            context
        ),
        5
    );
    vm.runInContext("monthlyViewScope = 'carlos'", context);
    assert.equal(
        vm.runInContext(
            'getMonthlyViewScopeRows().length',
            context
        ),
        1
    );
    vm.runInContext("monthlyViewScope = 'joint'", context);
    assert.equal(
        vm.runInContext(
            'getMonthlyViewScopeRows().length',
            context
        ),
        1
    );
    vm.runInContext("monthlyViewScope = 'all'", context);
    assert.equal(vm.runInContext('getMonthlyViewScopeRows().length', context), 8);
});

test('classifies both Skat return sub-categories as income, including negative adjustments', () => {
    const { context } = setup();
    vm.runInContext(`
        rawData = [
            { expense: 'Anna Skat return', amount: -100, category: '💰 Income', transaction_date: '2025-03-01' },
            { expense: 'carlos  SKAT return', amount: 250, category: '💰 Income', transaction_date: '2025-04-01' },
            { expense: 'Anna Skat payment', amount: -50, category: '💰 Income', transaction_date: '2025-05-01' }
        ].map(supabaseDataToRow);
        globalFilters.years = [2025];
        applyGlobalFilters();
    `, context);
    assert.deepEqual(Array.from(vm.runInContext('rawData.map(row => row.kind)', context)), ['saving', 'saving', 'expense']);
    assert.equal(vm.runInContext("filteredData.filter(row => row.kind === 'saving').reduce((sum, row) => sum + row.Amount, 0)", context), 150);
    assert.equal(vm.runInContext("filteredData.filter(row => row.kind === 'expense').reduce((sum, row) => sum + row.Amount, 0)", context), -50);
    vm.runInContext("toggleChartsKind('saving')", context);
    assert.match(vm.runInContext("document.getElementById('ovLeftRows').innerHTML", context), /Income/);
});

function setupOverview(rows) {
    const { context, elements } = setup();
    context.renderDrawerTable = () => {};
    context.rows = rows;
    vm.runInContext(`
        const realOverviewContext = overviewContext;
        overviewContext = () => realOverviewContext(new Date(2026, 11, 10));
        globalFilters.years = [2026];
        filteredData = rows;
        renderDashboard();
    `, context);
    return { context, elements };
}

const overviewRows = [
    { Year: 2026, Month: 12, Amount: -300, Type: 'Food', Expense: 'Groceries', kind: 'expense', PlannedReal: 'Real' },
    { Year: 2026, Month: 12, Amount: -100, Type: 'Food', Expense: 'Dining', kind: 'expense', PlannedReal: 'Real' },
    { Year: 2026, Month: 12, Amount: -600, Type: 'Home', Expense: 'Rent', kind: 'expense', PlannedReal: 'Real' },
    { Year: 2026, Month: 11, Amount: -600, Type: 'Home', Expense: 'Rent', kind: 'expense', PlannedReal: 'Real' },
    { Year: 2026, Month: 12, Amount: -500, Type: '⚠️ Review', Expense: '⚠️ Review', kind: 'expense', PlannedReal: 'Real' },
    { Year: 2026, Month: 12, Amount: 5000, Type: '💰 Salary', Expense: 'Salary', kind: 'saving', PlannedReal: 'Real' },
];

test('overview shows shares per level and KPIs follow the selected category', () => {
    const { context, elements } = setupOverview(overviewRows);
    assert.equal(vm.runInContext('overview.month', context), null);
    vm.runInContext('selectOverviewMonth(12)', context);

    const left = elements.get('ovLeftRows').innerHTML;
    assert.match(left, /Home[\s\S]*60\.0%/);
    assert.match(left, /Food[\s\S]*40\.0%/);
    assert.match(left, /width:100\.0%/);
    assert.match(left, /width:66\.7%/);
    assert.doesNotMatch(left, /Review/);
    assert.equal(elements.get('ovMonth').textContent, 'Dec');
    assert.equal(elements.get('ovMonth').attributes['aria-label'], 'December');
    assert.equal(elements.get('kpiExpTotal').textContent, vm.runInContext('formatMoney(2100)', context).replace(/\s*kr\.$/, ''));

    vm.runInContext('selectOverviewCategory(1)', context);
    const right = elements.get('ovRightRows').innerHTML;
    assert.match(right, /Groceries[\s\S]*75\.0%/);
    assert.match(right, /Dining[\s\S]*25\.0%/);
    assert.equal(elements.get('ovAllTx').textContent, 'All Food transactions');
    assert.equal(elements.get('kpiExpTotal').textContent, vm.runInContext('formatMoney(400)', context).replace(/\s*kr\.$/, ''));
    assert.equal(elements.get('kpiIncTotal').textContent, vm.runInContext('formatMoney(5000)', context).replace(/\s*kr\.$/, ''));
    assert.equal(elements.get('ovPanel').attributes['data-level'], '2');
});

test('sub-category selection scopes the KPIs and bars open the drawer for their month', () => {
    const { context, elements } = setupOverview(overviewRows);
    vm.runInContext('selectOverviewCategory(1)', context);
    const sub = vm.runInContext('_ovSubNodes.find(s => s.key === "Dining")', context);
    vm.runInContext(`selectOverviewSub(_ovSubNodes.find(s => s.key === "Dining"))`, context);
    assert.equal(sub.total, 100);
    assert.equal(elements.get('kpiExpTotal').textContent, vm.runInContext('formatMoney(100)', context).replace(/\s*kr\.$/, ''));
    assert.equal(elements.get('transactionDrawer').classList.contains('open'), true);

    const row = { dataset: { col: 'left', index: '0' }, closest() { return this; } };
    const bar = { dataset: { month: '11' }, closest(selector) { return selector === '.sm' ? bar : row; } };
    context.__event = { target: bar };
    vm.runInContext('onOverviewPanelClick(__event)', context);
    assert.equal(vm.runInContext('overview.month', context), 11);
    assert.equal(vm.runInContext('drawerData.length', context), 1);
});

test('switching the app currency re-renders the KPIs in EUR', () => {
    const { context, elements } = setupOverview(overviewRows);
    vm.runInContext("setAppCurrency('EUR')", context);
    assert.equal(vm.runInContext('globalFilters.currency', context), 'EUR');
    assert.equal(elements.get('kpiExpTotal').textContent, vm.runInContext('formatMoney(2100 / EUR_RATE)', context).replace(/\s*€$/, ''));
    vm.runInContext("setAppCurrency('DKK')", context);
    assert.equal(vm.runInContext('globalFilters.currency', context), 'DKK');
});

test('sparklines draw negative months below the baseline', () => {
    const { context } = setupOverview(overviewRows);
    const html = vm.runInContext(`overviewSparkHtml({ months: [100, -50, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] })`, context);
    assert.match(html, /class="sm neg"/);
    const [positive, negative] = [...html.matchAll(/class="sb" x="[\d.]+" y="([\d.]+)" width="7" height="([\d.]+)"/g)];
    assert.ok(Number(negative[1]) > 0 && Number(negative[2]) > 0);
    assert.ok(Number(negative[1]) >= Number(positive[1]) + Number(positive[2]) - 0.1);
});

test('overview drawer lists only the selected period and closes on category change', () => {
    const { context, elements } = setupOverview(overviewRows);

    vm.runInContext('selectOverviewMonth(11); openOverviewDrawer(_ovTree[0], _ovTree[0].subs[0])', context);
    assert.equal(vm.runInContext('drawerData.length', context), 1);
    assert.equal(elements.get('drawerTitle').textContent, 'Rent');
    assert.equal(elements.get('transactionDrawer').classList.contains('open'), true);

    vm.runInContext('selectOverviewYear(); openOverviewCategoryDrawer()', context);
    assert.equal(vm.runInContext('drawerData.length', context), 2);

    vm.runInContext('selectOverviewCategory(1)', context);
    assert.equal(elements.get('transactionDrawer').classList.contains('open'), false);
});

test('overview period control steps within the year and bars toggle back to Year', () => {
    const { context, elements } = setupOverview(overviewRows);

    assert.equal(vm.runInContext('overview.month', context), null);
    assert.equal(elements.get('ovMonth').textContent, 'Year');
    vm.runInContext('selectOverviewMonth(null)', context);
    assert.equal(vm.runInContext('overview.month', context), 12);
    vm.runInContext('stepOverviewMonth(1)', context);
    assert.equal(vm.runInContext('overview.month', context), null);
    assert.equal(elements.get('ovMonth').textContent, 'Year');
    assert.equal(elements.get('ovNext').disabled, true);
    assert.equal(elements.get('ovPrev').disabled, false);
    vm.runInContext('stepOverviewMonth(-1)', context);
    assert.equal(vm.runInContext('overview.month', context), 12);
    vm.runInContext('stepOverviewMonth(-1)', context);
    assert.equal(vm.runInContext('overview.month', context), 11);
    assert.equal(elements.get('ovMonth').textContent, 'Nov');
    assert.equal(elements.get('ovMonth').attributes['aria-label'], 'November');
    vm.runInContext('toggleOverviewBarMonth(3)', context);
    assert.equal(vm.runInContext('overview.month', context), 3);
    vm.runInContext('toggleOverviewBarMonth(3)', context);
    assert.equal(vm.runInContext('overview.month', context), null);
    assert.equal(elements.get('ovPrev').disabled, false);
    assert.equal(elements.get('ovMonth').textContent, 'Year');
    vm.runInContext('toggleOverviewBarMonth(1); stepOverviewMonth(-1)', context);
    assert.equal(vm.runInContext('overview.month', context), 1);
    assert.equal(elements.get('ovPrev').disabled, true);
    vm.runInContext('selectOverviewMonth(null)', context);
    assert.equal(vm.runInContext('overview.month', context), 12);
});

test('allows future months through December before the current-year view', () => {
    const { context, elements } = setupOverview(overviewRows);
    vm.runInContext(`
        overviewContext = () => realOverviewContext(new Date(2026, 2, 10));
        overview.monthYear = null;
        renderDashboard();
        selectOverviewMonth(null);
        stepOverviewMonth(1);
        renderDashboard();
    `, context);
    assert.equal(vm.runInContext('overview.month', context), 4);
    assert.equal(elements.get('ovMonth').textContent, 'Apr');
    assert.equal(vm.runInContext('overviewDelta({months: Array(12).fill(100)}, 4)', context), null);
    vm.runInContext('for (let i = 0; i < 9; i++) stepOverviewMonth(1)', context);
    assert.equal(vm.runInContext('overview.month', context), null);
    assert.equal(elements.get('ovMonth').textContent, 'Year');
    vm.runInContext('stepOverviewMonth(-1); renderDashboard()', context);
    assert.equal(vm.runInContext('overview.month', context), 12);
    assert.equal(elements.get('ovMonth').textContent, 'Dec');
    vm.runInContext('selectOverviewMonth(null)', context);
    assert.equal(vm.runInContext('overview.month', context), 3);
});

test('overview year filter keeps compact labels and accessible selection details', () => {
    const { context, elements } = setup();
    vm.runInContext("updateMsTriggerLabel('yearMs', [], 'All Years')", context);
    assert.equal(elements.get('yearMsTrigger').textContent, 'All ▾');
    assert.equal(elements.get('yearMsTrigger').attributes['aria-label'], 'Year: All Years');
    vm.runInContext("updateMsTriggerLabel('yearMs', ['2024', '2025'], 'All Years')", context);
    assert.equal(elements.get('yearMsTrigger').textContent, '2 yrs ▾');
    assert.equal(elements.get('yearMsTrigger').attributes['aria-label'], 'Year: 2024, 2025');
    vm.runInContext("updateMsTriggerLabel('hlYearMs', [], 'All Years')", context);
    assert.equal(elements.get('hlYearMsTrigger').textContent, 'All Years ▾');
});

test('overview rows can be sorted by their share of the period', () => {
    const { context, elements } = setupOverview(overviewRows);
    const order = () => [...elements.get('ovLeftRows').innerHTML.matchAll(/class="ov-label"[^>]*>([^<]+)</g)].map(m => m[1]);

    assert.deepEqual(order(), ['Home', 'Food']);
    vm.runInContext('toggleOverviewSort(); toggleOverviewSort()', context);
    assert.deepEqual(order(), ['Food', 'Home']);
    assert.equal(elements.get('ovSortLeft').textContent, '% ↑');
    vm.runInContext('selectOverviewCategory(0)', context);
    assert.equal(vm.runInContext('overview.category', context), 'Food');
    vm.runInContext('toggleOverviewSort()', context);
    assert.equal(elements.get('ovSortLeft').attributes['aria-pressed'], 'false');
});

test('overview delta compares with the average month, or the pace for the month in progress', () => {
    const { context } = setupOverview(overviewRows);
    const delta = (months, month) => vm.runInContext(`
        (() => {
            const node = { months: ${JSON.stringify(months)}, total: ${months.reduce((a, b) => a + b, 0)} };
            return JSON.stringify(overviewDelta(node, ${month}));
        })()`, context);
    const months = [0, 0, 300, 0, 0, 0, 0, 0, 0, 0, 0, 900];

    assert.deepEqual(JSON.parse(delta(months, 3)), { dir: 'up', text: '↑ 1000%' });
    assert.deepEqual(JSON.parse(delta(months, 4)), { dir: 'down', text: '↓ no spend' });
    // December is in progress, so the average covers January to November only.
    assert.deepEqual(JSON.parse(delta(months, 12)), { dir: 'up', text: '↑ 3200%' });
    assert.equal(delta([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 3), 'null');
    assert.equal(delta(months, 'null'), 'null');
});

test('Monthly review KPI excludes analytics-disabled rows while the full table keeps them', () => {
    const { context } = setup();
    context.renderDrawerTable = () => {};
    vm.runInContext(`
        rawData = [
            {Expense: '⚠️ Review', Type: 'Food', Year: 2025, Month: 11, Account: 'anna'},
            {Expense: 'Food', Type: '⚠️ Review', Year: 2026, Month: 11, Account: 'joint'},
            {Expense: 'Food', Type: 'Groceries', Year: 2026, Month: 11, Account: 'anna'},
            {Expense: '⚠️ Review', Type: '⚠️ Review', Year: 2026, Month: 11, Account: 'anna', excluded: true}
        ];
        monthlyViewScope = 'anna';
    `, context);

    vm.runInContext(
        'monthlyViewReviewOnly = true; renderMonthlyView(new Date(2026, 10, 22))',
        context
    );
    assert.equal(vm.runInContext('monthlyViewData.length', context), 1);
    assert.equal(vm.runInContext("monthlyReviewKpiAttribute = document.getElementById('monthlyReviewKpi').attributes['aria-pressed']", context), 'true');
    vm.runInContext(
        'monthlyViewReviewOnly = false; renderMonthlyView(new Date(2026, 10, 22))',
        context
    );
    assert.equal(vm.runInContext('monthlyViewData.length', context), 3);
    assert.equal(vm.runInContext('monthlyViewData.some(row => row.excluded)', context), true);
    assert.equal(vm.runInContext("document.getElementById('monthlyReviewCount').textContent", context), '1');
    vm.runInContext('toggleMonthlyReviewFilter()', context);
    assert.equal(vm.runInContext('monthlyViewData.length', context), 1);
    vm.runInContext('toggleMonthlyReviewFilter()', context);
    assert.equal(vm.runInContext('monthlyViewData.length', context), 3);
});

test('Transactions editor renders requested columns and row actions without changing the drawer', () => {
    const { context, elements } = setup();
    vm.runInContext(`
        document.createElement = () => ({
            children: [], dataset: {}, classList: { add() {}, toggle() {} },
            setAttribute(name, value) { this[name] = value; },
            addEventListener(name, callback) { this[name] = callback; },
            appendChild(child) { this.children.push(child); },
            insertBefore(child, before) { this.children.splice(this.children.indexOf(before), 0, child); }
        });
        for (const id of ['monthlyTableBody', 'drawerTableBody']) {
            const body = document.getElementById(id);
            body.children = [];
            body.appendChild = child => body.children.push(child);
        }
        const row = {id: 'one', Date: '2025-01-01', DateSortKey: 20250101,
            Amount: -10, Expense: 'Food', Type: 'Food', Comments: 'Lunch',
            Account: 'anna', kind: 'expense'};
        monthlyViewData = [row];
        drawerData = [row];
        renderDrawerTable('monthly');
        renderDrawerTable();
    `, context);
    const monthlyCells = elements.get('monthlyTableBody').children[0].children;
    assert.deepEqual(Array.from(monthlyCells, cell => cell.dataset.label),
        ['Date', 'Amount', 'Description', 'Sub-category', 'Category', 'Analytics', 'Actions']);
    assert.deepEqual(Array.from(monthlyCells[6].children, button => button['aria-label']),
        ['Duplicate transaction', 'Delete transaction']);
    assert.deepEqual(Array.from(elements.get('drawerTableBody').children[0].children, cell => cell.dataset.label),
        ['Date', 'Amount', 'Sub-category', 'Category', 'Description', 'Account', 'Analytics']);
    const amount = monthlyCells[1].children[0];
    assert.match(amount.className, /amount-expense/);
    vm.runInContext(`
        applyGlobalFilters = () => {};
        renderDashboard = () => {};
        renderMonthlyView = () => {};
        showToast = message => { lastMessage = message; };
        let lastMessage = '';
    `, context);
    amount.value = '42.5';
    amount.change();
    assert.equal(vm.runInContext('monthlyViewData[0].Amount', context), 42.5);
    assert.match(amount.className, /amount-saving/);
    assert.equal(vm.runInContext('monthlyViewDirtyRows.size', context), 1);
    amount.value = '';
    amount.change();
    assert.equal(vm.runInContext('monthlyViewData[0].Amount', context), 42.5);
    assert.match(vm.runInContext('lastMessage', context), /valid amount/);
    monthlyCells[3].children[0].value = 'Anna Skat return';
    monthlyCells[3].children[0].change();
    amount.value = '-12';
    amount.change();
    assert.equal(vm.runInContext('monthlyViewData[0].kind', context), 'saving');
    monthlyCells[3].children[0].value = 'Food';
    monthlyCells[3].children[0].change();
    assert.equal(vm.runInContext('monthlyViewData[0].kind', context), 'expense');
    amount.value = '42.5';
    amount.change();
    elements.get('monthlySearch').value = 'anna';
    vm.runInContext("monthlyViewPage = 3; renderDrawerTable('monthly')", context);
    assert.equal(vm.runInContext('monthlyViewFiltered.length', context), 1);
    assert.equal(vm.runInContext('monthlyViewPage', context), 1);
    elements.get('monthlySearch').value = '42.5';
    vm.runInContext("renderDrawerTable('monthly')", context);
    assert.equal(vm.runInContext('monthlyViewFiltered.length', context), 1);
    vm.runInContext("monthlyViewData[0].excluded = true; renderDrawerTable('monthly')", context);
    assert.equal(vm.runInContext('monthlyViewFiltered.length', context), 1);
    assert.match(elements.get('monthlyPagination').innerHTML, /Showing 1–1 of 1/);
});

test('Transactions page size adapts to viewport without losing the current position', () => {
    const { context, elements } = setup();
    let callback;
    context.window = {
        innerHeight: 800, scrollY: 0,
        requestAnimationFrame: fn => { callback = fn; return 1; }
    };
    context.getComputedStyle = () => ({ paddingBottom: '16px' });
    const body = context.document.getElementById('monthlyTableBody');
    let rowCount = 12;
    body.contains = () => false;
    body.appendChild = () => {};
    body.querySelectorAll = () => Array.from({ length: rowCount }, () => ({
        getBoundingClientRect: () => ({ height: 40 }),
        cloneNode: () => ({
            classList: { add() {} }, style: {}, remove() {},
            getBoundingClientRect: () => ({ height: 48 })
        })
    }));
    context.document.getElementById('tabHome').getBoundingClientRect = () => ({ bottom: rowCount === 12 ? 900 : 780 });
    vm.runInContext(`
        activeTab = 'monthly';
        monthlyViewFiltered = Array.from({length: 50}, (_, i) => i);
        monthlyViewPage = 2;
        renderDrawerTable = () => {};
        scheduleMonthlyPageSize();
    `, context);
    callback();
    assert.equal(vm.runInContext('monthlyRowsPerPage', context), 9);
    assert.equal(vm.runInContext('monthlyViewPage', context), 2);
    rowCount = 9;
    context.window.innerHeight = 1000;
    vm.runInContext('scheduleMonthlyPageSize()', context);
    callback();
    assert.equal(vm.runInContext('monthlyRowsPerPage', context), 14);
    assert.equal(vm.runInContext('monthlyViewPage', context), 1);
    rowCount = 14;
    context.window.innerHeight = 3000;
    vm.runInContext('scheduleMonthlyPageSize()', context);
    callback();
    assert.equal(vm.runInContext('monthlyRowsPerPage', context), 14);
});

test('duplicate and delete persist immediately and preserve other pending edits', async () => {
    const { context } = setup();
    context.confirm = () => true;
    context.savedRows = [];
    context.deletedIds = [];
    vm.runInContext(`
        applyGlobalFilters = () => {};
        renderDashboard = () => {};
        renderDrawerTable = () => {};
        renderMonthlyView = () => {};
        showToast = () => {};
        apiSaveRow = async row => { savedRows.push(row); return {id: 'copy'}; };
        apiDeleteRow = async id => { deletedIds.push(id); };
        supabaseDataToRow = data => ({id: data.id});
        rawData = [{id: 'one', Account: 'anna', sourceSystem: 'bank', sourceEntryReference: 'ref'},
            {id: 'two'}];
        monthlyViewDirtyRows.add(rawData[0]);
        monthlyViewDirtyRows.add(rawData[1]);
        drawerDirtyRows.add(rawData[0]);
        activeTab = 'monthly';
    `, context);
    await vm.runInContext('duplicateTransaction(rawData[0])', context);
    assert.equal(context.savedRows[0].id, '');
    assert.equal(context.savedRows[0].sourceEntryReference, '');
    assert.equal(vm.runInContext('rawData[1].id', context), 'copy');
    await vm.runInContext('deleteTransaction(rawData[0])', context);
    assert.deepEqual(context.deletedIds, ['one']);
    assert.equal(vm.runInContext('monthlyViewDirtyRows.size', context), 1);
    assert.equal(vm.runInContext('drawerDirtyRows.size', context), 0);
    assert.equal(vm.runInContext('rawData.length', context), 2);
});

test('adding from the Transactions editor defaults to its account and refreshes the view', async () => {
    const { context, elements } = setup();
    vm.runInContext(`
        activeTab = 'monthly';
        let monthlyRenders = 0;
        renderMonthlyView = () => { monthlyRenders++; };
        applyGlobalFilters = () => {};
        populateYearFilter = () => {};
        renderDashboard = () => {};
        renderDrawerTable = () => {};
        showToast = () => {};
        apiSaveRow = async row => row;
        supabaseDataToRow = row => row;
        openTxModal(null, 'carlos');
    `, context);
    assert.match(elements.get('txAccount').innerHTML, /value="carlos" selected/);
    elements.get('txAccount').value = 'carlos';
    for (const [id, value] of Object.entries({
        txExpense: 'Food', txType: 'Food', txDate: '2025-01-01',
        txAmount: '-10', txComments: 'Lunch', txExcluded: 'false'
    })) elements.get(id).value = value;
    await vm.runInContext('submitTxForm({preventDefault() {}})', context);
    assert.equal(vm.runInContext('rawData[0].Account', context), 'carlos');
    assert.equal(vm.runInContext('monthlyRenders', context), 1);
});

test('bulk save waits for an in-flight deletion', async () => {
    const { context } = setup();
    let finishDelete;
    context.confirm = () => true;
    context.finishDelete = () => new Promise(resolve => { finishDelete = resolve; });
    vm.runInContext(`
        rawData = [{id: 'one'}];
        monthlyViewDirtyRows.add(rawData[0]);
        apiDeleteRow = () => finishDelete();
        apiSaveRow = () => { throw new Error('must not save a deleting row'); };
        applyGlobalFilters = () => {};
        renderDrawerTable = () => {};
        showToast = () => {};
    `, context);
    const deletion = vm.runInContext('deleteTransaction(rawData[0])', context);
    await vm.runInContext("saveDrawerChanges('monthly')", context);
    assert.equal(vm.runInContext('monthlyViewDirtyRows.size', context), 1);
    finishDelete();
    await deletion;
    assert.equal(vm.runInContext('monthlyViewDirtyRows.size', context), 0);
});

test('Monthly view bulk-saves all dirty rows with one action', async () => {
    const { context, elements } = setup();
    context.savedRows = [];
    vm.runInContext(`
        rowToSupabaseData = row => ({ id: row.id });
        apiSaveRow = async row => savedRows.push(row);
        showToast = () => {};
        renderMonthlyView = () => {};
        firstMonthlyRow = {id: 'one'};
        secondMonthlyRow = {id: 'two'};
        monthlyViewDirtyRows.add(firstMonthlyRow);
        monthlyViewDirtyRows.add(secondMonthlyRow);
    `, context);

    await vm.runInContext("saveDrawerChanges('monthly')", context);

    assert.equal(context.savedRows.length, 2);
    assert.equal(vm.runInContext('monthlyViewDirtyRows.size', context), 0);
    assert.equal(elements.get('monthlySaveButton').disabled, true);
    assert.equal(vm.runInContext('monthlyViewSaving', context), false);
});

test('shows the signed-in email in the account controls and clears it on sign-out', async () => {
    const { context, elements } = setup();
    vm.runInContext('loadData = async () => {}; refreshTransactionInsertDate = async () => {}', context);
    await vm.runInContext("applyAuthSession({user: {id: 'user', email: 'person@example.com'}})", context);
    assert.equal(elements.get('signedInEmail').textContent, 'person@example.com');
    assert.equal(elements.get('signedInEmail').title, 'person@example.com');
    await vm.runInContext('applyAuthSession(null)', context);
    assert.equal(elements.get('signedInEmail').textContent, '');
    assert.equal(elements.get('signedInEmail').title, '');
});

test('queries the latest non-null transaction insert without filtering its source', async () => {
    const { context, elements } = setup();
    const calls = [];
    context.client = {
        from(table) {
            calls.push(['from', table]);
            return {
                select(column) { calls.push(['select', column]); return this; },
                not(...args) { calls.push(['not', ...args]); return this; },
                order(column, options) { calls.push(['order', column, options.ascending]); return this; },
                limit(value) { calls.push(['limit', value]); return this; },
                async maybeSingle() { return { data: { inserted_at: '2026-03-01T10:15:00Z' }, error: null }; }
            };
        }
    };
    vm.runInContext("activeAuthUserId = 'user'; supabaseClient = client", context);
    await vm.runInContext('refreshTransactionInsertDate()', context);
    const expected = localTimestamp('2026-03-01T10:15:00Z');
    assert.equal(elements.get('transactionInsertDate').textContent, `Last updated: ${expected}`);
    assert.deepEqual(calls, [
        ['from', 'transactions'], ['select', 'inserted_at'], ['not', 'inserted_at', 'is', null],
        ['order', 'inserted_at', false], ['limit', 1]
    ]);
});

test('reports missing dates and errors and ignores an old response after sign-out', async () => {
    const { context, elements } = setup();
    let response = { data: null, error: null };
    context.client = {
        from() {
            return {
                select() { return this; }, not() { return this; }, order() { return this; }, limit() { return this; },
                maybeSingle() { return response; }
            };
        }
    };
    vm.runInContext("activeAuthUserId = 'user'; supabaseClient = client", context);
    await vm.runInContext('refreshTransactionInsertDate()', context);
    assert.equal(elements.get('transactionInsertDate').textContent, 'Last updated: —');
    response = { error: { message: 'query failed' } };
    await vm.runInContext('refreshTransactionInsertDate()', context);
    assert.match(elements.get('transactionInsertDate').textContent, /unavailable: query failed/);
    let resolve;
    response = new Promise(done => { resolve = done; });
    const pending = vm.runInContext('refreshTransactionInsertDate()', context);
    await vm.runInContext('applyAuthSession(null)', context);
    resolve({ data: { inserted_at: '2026-03-01T10:15:00Z' }, error: null });
    await pending;
    assert.equal(elements.get('transactionInsertDate').textContent, 'Last updated: —');
});

test('keeps the newest timestamp query when responses arrive out of order', async () => {
    const { context, elements } = setup();
    const pending = [];
    context.client = {
        from() {
            return {
                select() { return this; }, not() { return this; }, order() { return this; }, limit() { return this; },
                maybeSingle() { return new Promise(resolve => pending.push(resolve)); }
            };
        }
    };
    vm.runInContext("activeAuthUserId = 'user'; supabaseClient = client", context);
    const first = vm.runInContext('refreshTransactionInsertDate()', context);
    const second = vm.runInContext('refreshTransactionInsertDate()', context);
    pending[1]({ data: { inserted_at: '2026-03-02T10:15:00Z' }, error: null });
    await second;
    pending[0]({ data: { inserted_at: '2026-03-01T10:15:00Z' }, error: null });
    await first;
    const expected = localTimestamp('2026-03-02T10:15:00Z');
    assert.equal(elements.get('transactionInsertDate').textContent, `Last updated: ${expected}`);
});

test('refreshes the insert date after transaction writes and deletes', async () => {
    const { context, elements } = setup();
    let timestamp = '2026-03-02T10:15:00Z';
    context.client = {
        from() {
            return {
                upsert() { return this; }, select() { return this; }, single: async () => ({ data: {}, error: null }),
                delete() { return this; }, eq: async () => ({ error: null }),
                not() { return this; }, order() { return this; }, limit() { return this; },
                async maybeSingle() { return { data: { inserted_at: timestamp }, error: null }; }
            };
        }
    };
    vm.runInContext("activeAuthUserId = 'user'; supabaseClient = client; rowToSupabaseData = () => ({})", context);
    await vm.runInContext('apiSaveRow({})', context);
    await new Promise(resolve => setImmediate(resolve));
    const format = localTimestamp;
    assert.equal(elements.get('transactionInsertDate').textContent, `Last updated: ${format(timestamp)}`);
    timestamp = '2026-03-01T10:15:00Z';
    await vm.runInContext("apiDeleteRow('id')", context);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(elements.get('transactionInsertDate').textContent, `Last updated: ${format(timestamp)}`);
});

test('round-trips full transaction dates and rejects invalid calendar dates without mutating edits', () => {
    const { context } = setup();
    context.record = { id: 'existing', transaction_date: '2024-02-29', amount: -10, category: 'Food' };
    vm.runInContext('row = supabaseDataToRow(record)', context);
    assert.equal(vm.runInContext('row.Date', context), '2024-02-29');
    assert.equal(vm.runInContext('rowToSupabaseData(row).transaction_date', context), '2024-02-29');
    assert.equal(vm.runInContext("updateDrawerRowDate(row, '2026-02-29')", context), false);
    assert.equal(vm.runInContext('row.Date', context), '2024-02-29');
    assert.equal(vm.runInContext("updateDrawerRowDate(row, '2025-12-31')", context), true);
    assert.equal(vm.runInContext('row.DateSortKey', context), 20251231);
    assert.equal(vm.runInContext('row.Month', context), 12);
    assert.equal(vm.runInContext('row.Year', context), 2025);
    assert.equal(vm.runInContext('rowToSupabaseData(row).transaction_date', context), '2025-12-31');
    for (const date of ['2023-02-29', '1900-02-29', '2026-04-31', '0000-01-01', '29/02/2024']) {
        context.date = date;
        assert.equal(vm.runInContext('isValidIsoDate(date)', context), false);
        assert.throws(() => vm.runInContext('rowToSupabaseData({Date: date})', context), /Invalid transaction date/);
    }
    assert.equal(vm.runInContext("isValidIsoDate('2000-02-29')", context), true);
    assert.equal(vm.runInContext("isValidIsoDate('0099-01-01')", context), true);
});

test('formats timestamps in local time across a UTC day boundary', () => {
    const script = `${fs.readFileSync(path.join(__dirname, '..', 'date-utils.js'), 'utf8')}
        console.log(formatLocalDateTime(new Date('2026-01-01T02:03:04Z'), true));`;
    const result = spawnSync(process.execPath, ['-e', script], {
        encoding: 'utf8', env: { ...process.env, TZ: 'America/Los_Angeles' }
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), '2025-12-31 18:03:04');
});
