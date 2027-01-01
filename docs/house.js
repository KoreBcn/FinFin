'use strict';

const HOUSE_DEFAULT_VALUE = 6100000;
const HOUSE_ROWS_PER_PAGE = 12;

const HouseMath = (() => {
    function matchingRows(rows, concept, matches) {
        const normalized = concept.trim().toLowerCase();
        return rows.filter(row => row.PlannedReal === 'Real'
            && matches(String(row.Comments || '').trim().toLowerCase(), normalized))
            .map(row => {
                if (!Number.isFinite(row.Amount)) throw new Error('A matching transaction has an invalid amount.');
                return row;
            });
    }

    function bankInstallments(rows, concept) {
        return matchingRows(rows, concept, (text, match) => text === match)
            .map(row => {
                return {
                    date: row.Date,
                    sortKey: row.DateSortKey,
                    amount: -row.Amount,
                    source: row.Amount > 0 ? 'Bank refund' : 'Bank installment'
                };
            });
    }

    function bankInterest(rows, concept) {
        return matchingRows(rows, concept, (text, match) => text.includes(match))
            .map(row => ({
                date: row.Date, sortKey: row.DateSortKey,
                amount: row.Amount, source: 'Interest / adjustment',
                description: String(row.Comments || '')
            }));
    }

    const BOLIGFRI_REFERENCE = '4698831987';

    // Realized interest paid per month (charges are negative amounts), split into Boligfri and Bankloan.
    function monthlyInterest(entries, throughDate) {
        const throughKey = throughDate.getFullYear() * 10000 + (throughDate.getMonth() + 1) * 100 + throughDate.getDate();
        const totals = new Map();
        for (const entry of entries) {
            const key = entry.sortKey;
            if (!Number.isInteger(key) || !Number.isFinite(entry.amount) || key > throughKey) continue;
            const monthIndex = Math.floor(key / 10000) * 12 + Math.floor(key / 100) % 100 - 1;
            const total = totals.get(monthIndex) || { boligfri: 0, bankloan: 0 };
            const text = String(entry.description ?? entry.source ?? '');
            total[text.includes(BOLIGFRI_REFERENCE) ? 'boligfri' : 'bankloan'] -= entry.amount;
            totals.set(monthIndex, total);
        }
        if (!totals.size) return [];
        const first = Math.min(...totals.keys());
        const end = Math.max(...totals.keys(), throughDate.getFullYear() * 12 + throughDate.getMonth());
        const result = [];
        for (let monthIndex = first; monthIndex <= end; monthIndex++) {
            const total = totals.get(monthIndex) || { boligfri: 0, bankloan: 0 };
            result.push({
                month: `${String(Math.floor(monthIndex / 12)).padStart(4, '0')}-${String(monthIndex % 12 + 1).padStart(2, '0')}`,
                boligfri: total.boligfri, bankloan: total.bankloan
            });
        }
        return result;
    }

    function calculate(value, mortgage, installments, loanAdjustments = []) {
        const paid = installments.reduce((sum, item) => sum + item.amount, 0);
        const equity = paid + (value - mortgage);
        const debt = mortgage - paid - loanAdjustments.reduce((sum, item) => sum + item.amount, 0);
        const fraction = equity / value;
        const visibleFraction = Math.max(0, Math.min(1, fraction));
        const totalArea = 72800;
        const rectangleArea = 61600;
        const equityArea = totalArea * visibleFraction;
        const fillTop = equityArea <= rectangleArea
            ? 300 - equityArea / 280
            : Math.sqrt(160 * (totalArea - equityArea) / 280);
        return { equity, debt, fraction, fillTop };
    }

    function monthlyHistory(entries, value, mortgage, throughDate, interestEntries = [], loanAdjustments = []) {
        const tagged = [
            ...entries.map(entry => ({ entry, kind: 'equity' })),
            ...interestEntries.map(entry => ({ entry, kind: 'interest' })),
            ...loanAdjustments.map(entry => ({ entry, kind: 'loan' }))
        ];
        if (!tagged.length) return [];
        const sorted = tagged.map(({ entry, kind }) => {
            const key = entry.sortKey;
            const year = Math.floor(key / 10000);
            const month = Math.floor(key / 100) % 100;
            const day = key % 100;
            const parsed = new Date(0);
            parsed.setUTCFullYear(year, month - 1, day);
            if (!Number.isInteger(key) || year < 1 || year > 9999
                || parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1
                || parsed.getUTCDate() !== day) {
                throw new Error(`An ${kind} entry has an invalid date.`);
            }
            if (!Number.isFinite(entry.amount)) throw new Error(`An ${kind} entry has an invalid amount.`);
            return { entry, kind, monthIndex: year * 12 + month - 1 };
        }).sort((a, b) => a.entry.sortKey - b.entry.sortKey);
        const end = Math.max(sorted[sorted.length - 1].monthIndex,
            throughDate.getFullYear() * 12 + throughDate.getMonth());
        const result = [];
        let next = 0;
        let paid = 0;
        let loanAdjustment = 0;
        let totalInterest = 0;
        for (let monthIndex = sorted[0].monthIndex; monthIndex <= end; monthIndex++) {
            const monthEntries = [];
            const monthInterestEntries = [];
            const monthLoanEntries = [];
            while (next < sorted.length && sorted[next].monthIndex === monthIndex) {
                const { entry, kind } = sorted[next++];
                if (kind === 'equity') {
                    paid += entry.amount;
                    monthEntries.push(entry);
                } else if (kind === 'interest') {
                    totalInterest += entry.amount;
                    monthInterestEntries.push(entry);
                } else {
                    loanAdjustment += entry.amount;
                    monthLoanEntries.push(entry);
                }
            }
            const equity = paid + (value - mortgage);
            const debt = mortgage - paid - loanAdjustment;
            if (![equity, debt, totalInterest].every(Number.isFinite)) {
                throw new Error('The history amounts are too large to calculate.');
            }
            result.push({
                month: `${String(Math.floor(monthIndex / 12)).padStart(4, '0')}-${String(monthIndex % 12 + 1).padStart(2, '0')}`,
                equity, debt, interest: totalInterest === 0 ? 0 : -totalInterest,
                entries: monthEntries, interestEntries: monthInterestEntries, loanEntries: monthLoanEntries
            });
        }
        return result;
    }

    return { bankInstallments, bankInterest, calculate, monthlyHistory, monthlyInterest };
})();

if (typeof module !== 'undefined') module.exports = HouseMath;

let investmentSubtab = 'portfolio';
let houseConcept = null;
let houseConfigLoading = false;
let houseConfigError = '';
let houseValueSaving = false;
let houseSavedValue = null;
let houseGeneration = 0;
let houseStoredInstallments = [];
let houseEntriesLoaded = false;
let houseEntriesLoading = false;
let houseEntriesError = '';
let houseSaving = false;
let housePage = 1;
let houseHistoryVisible = true;
let houseSimulatorVisible = false;
let houseHistoryDatasetVisibility = [true, true, false];
let houseInterestVisible = false;
let houseInterestEntries = [];
let houseEditingId = null;
let openHouseEditor = () => {};
const HOUSE_EDITABLE_TYPES = ['interest', 'extra_installment', 'extra_loan', 'other'];

function houseMoney(value, decimals = 2) {
    return investmentFormat(AppCurrency.convert(value), decimals);
}

function switchInvestmentSubtab(tab) {
    investmentSubtab = tab;
    for (const [name, suffix] of [['portfolio', 'Portfolio'], ['transactions', 'Transactions']]) {
        const selected = name === tab;
        const button = document.getElementById(`investment${suffix}Tab`);
        button.classList.toggle('active', selected);
        button.setAttribute('aria-selected', String(selected));
    }
    document.getElementById('investmentPortfolio').hidden = false;
    portfolioTransactionsVisible = tab === 'transactions';
    if (tab === 'portfolio' || tab === 'transactions') renderPortfolioTransactions();
    openInvestments();
}

function clearHouse() {
    houseGeneration++;
    houseConcept = null;
    houseConfigLoading = false;
    houseConfigError = '';
    houseValueSaving = false;
    houseSavedValue = null;
    houseStoredInstallments = [];
    houseEntriesLoaded = false;
    houseEntriesLoading = false;
    houseEntriesError = '';
    houseSaving = false;
    housePage = 1;
    houseHistoryVisible = true;
    houseSimulatorVisible = false;
    houseInterestVisible = false;
    updateHouseView();
    if (globalThis.MortgageSimulatorUI) globalThis.MortgageSimulatorUI.reset();
    const dialog = document.getElementById('houseInstallmentDialog');
    if (dialog.open) dialog.close();
    document.getElementById('houseValue').value = investmentFormat(HOUSE_DEFAULT_VALUE, 0);
    document.getElementById('houseInstallmentForm').reset();
    document.getElementById('houseInstallmentConcept').required = false;
    document.getElementById('houseInstallmentConceptLabel').hidden = true;
    document.getElementById('houseInstallmentsBody').replaceChildren();
    document.getElementById('housePageStatus').textContent = '';
    document.getElementById('housePreviousPage').disabled = true;
    document.getElementById('houseNextPage').disabled = true;
    document.getElementById('houseAddInstallment').disabled = true;
    document.getElementById('houseLoadStatus').textContent = '';
    document.getElementById('houseRetryConfig').hidden = true;
    document.getElementById('houseFormStatus').textContent = '';
    document.getElementById('houseActionStatus').textContent = '';
    document.getElementById('houseValueStatus').textContent = '';
    document.getElementById('houseValueSaveStatus').textContent = '';
    document.getElementById('houseDebt').textContent = '—';
    document.getElementById('houseEquity').textContent = '—';
    document.getElementById('houseMortgage').textContent = '—';
    document.getElementById('houseInterestTotal').textContent = '—';
    document.getElementById('houseInterestTotal').className = '';
    document.getElementById('houseDebtPercent').textContent = '';
    document.getElementById('houseEquityPercent').textContent = '';
    document.getElementById('houseEquityFill').setAttribute('height', '0');
    document.getElementById('houseDiagram').setAttribute('aria-label', 'House debt and equity unavailable');
    clearHouseHistory('');
    clearHouseInterest('');
    houseHistoryDatasetVisibility = [true, true, false];
    houseEditingId = null;
    houseInterestEntries = [];
    switchInvestmentSubtab('portfolio');
}

function clearHouseInterest(message) {
    if (charts.houseInterest) {
        charts.houseInterest.destroy();
        delete charts.houseInterest;
    }
    document.getElementById('houseInterestChartWrap').hidden = true;
    document.getElementById('houseInterestStatus').textContent = message;
}

function renderHouseInterest(entries) {
    houseInterestEntries = entries;
    const history = HouseMath.monthlyInterest(entries, new Date());
    if (!history.length) {
        clearHouseInterest('No realized interest entries to plot.');
        return;
    }
    if (typeof Chart === 'undefined') {
        clearHouseInterest('Chart unavailable. Reload the page to try again.');
        return;
    }
    if (charts.houseInterest) {
        charts.houseInterest.destroy();
        delete charts.houseInterest;
    }
    const labels = history.map(month => month.month);
    const totals = history.map(month => AppCurrency.convert(month.boligfri + month.bankloan));
    // Trailing 3-month average (fewer months at the start of the series).
    const rolling = totals.map((_, index) => {
        const window = totals.slice(Math.max(0, index - 2), index + 1);
        return window.reduce((sum, value) => sum + value, 0) / window.length;
    });
    const code = AppCurrency.code;
    // Total interest over the whole span divided by the number of months available.
    const overallAverage = totals.reduce((sum, value) => sum + value, 0) / totals.length;
    document.getElementById('houseInterestChart').setAttribute('aria-label', `Monthly interest paid in ${code}. `
        + history.map(month => `${month.month}: Boligfri ${investmentFormat(AppCurrency.convert(month.boligfri))}, Bankloan ${investmentFormat(AppCurrency.convert(month.bankloan))}`).join('; '));
    document.getElementById('houseInterestChartWrap').hidden = false;
    document.getElementById('houseInterestStatus').textContent = '';
    charts.houseInterest = new Chart(document.getElementById('houseInterestChart'), {
        type: 'bar',
        data: {
            labels,
            datasets: [
                { label: 'Boligfri', data: history.map(month => AppCurrency.convert(month.boligfri)), backgroundColor: '#3b6ea5', stack: 'interest', order: 2 },
                { label: 'Bankloan', data: history.map(month => AppCurrency.convert(month.bankloan)), backgroundColor: '#f59e0b', stack: 'interest', order: 2 },
                { type: 'line', label: '3-month average', data: rolling, borderColor: '#10b981', borderWidth: 2, pointRadius: 0, tension: 0.2, stack: 'rolling', order: 1 },
                { type: 'line', label: 'Average', data: labels.map(() => overallAverage), borderColor: '#ef4444', borderDash: [6, 4], borderWidth: 2, pointRadius: 0, stack: 'average', order: 1 }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            interaction: { mode: 'index', intersect: false },
            plugins: {
                legend: { position: 'bottom', labels: { boxWidth: 12, boxHeight: 12, padding: 10 } },
                tooltip: { callbacks: { label: context => `${context.dataset.label}: ${investmentFormat(context.parsed.y)} ${code}` } }
            },
            scales: {
                x: { stacked: true, grid: { display: false }, ticks: { maxRotation: 0, autoSkip: true, autoSkipPadding: 8 } },
                y: { stacked: true, grid: { color: chartGridColor() }, ticks: { maxTicksLimit: 6, callback: value => `${(value / 1000).toLocaleString('en-GB', { maximumFractionDigits: 1 })}k` } }
            }
        }
    });
}

function clearHouseHistory(message) {
    if (charts.houseHistory) {
        houseHistoryDatasetVisibility = charts.houseHistory.data.datasets.map(
            (_, index) => charts.houseHistory.isDatasetVisible(index)
        );
        charts.houseHistory.destroy();
        delete charts.houseHistory;
    }
    document.getElementById('houseHistoryChartWrap').hidden = true;
    document.getElementById('houseHistoryChart').setAttribute('aria-label', 'Monthly equity, debt and cumulative interest in DKK');
    document.getElementById('houseHistoryStatus').textContent = message;
}

function updateHouseView() {
    for (const [id, selected] of [['houseGraphButton', !houseSimulatorVisible && houseHistoryVisible], ['houseInstallmentsButton', !houseSimulatorVisible && !houseHistoryVisible], ['houseSimulatorButton', houseSimulatorVisible]]) {
        const button = document.getElementById(id);
        button.classList.toggle('active', selected);
        button.setAttribute('aria-selected', String(selected));
    }
    document.getElementById('houseHistory').hidden = !houseHistoryVisible;
    document.getElementById('houseTableView').hidden = houseHistoryVisible;
    document.getElementById('houseAddInstallment').hidden = houseHistoryVisible;
    document.getElementById('houseLayout').hidden = houseSimulatorVisible;
    document.getElementById('houseSimulator').hidden = !houseSimulatorVisible;
    document.getElementById('houseBalancePanel').hidden = houseInterestVisible;
    document.getElementById('houseInterestPanel').hidden = !houseInterestVisible;
    document.getElementById('houseHistoryTitle').textContent = houseInterestVisible
        ? 'Interest paid per month' : 'Equity, debt & interest';
    for (const [id, selected] of [['houseBalanceChartButton', !houseInterestVisible], ['houseInterestChartButton', houseInterestVisible]]) {
        const button = document.getElementById(id);
        button.classList.toggle('active', selected);
        button.setAttribute('aria-pressed', String(selected));
    }
}

function renderHouseHistory(entries, interestEntries, value, mortgage, loanAdjustments) {
    let history;
    try {
        history = HouseMath.monthlyHistory(entries, value, mortgage, new Date(), interestEntries, loanAdjustments);
    } catch (error) {
        clearHouseHistory(`Unable to plot history: ${error.message}`);
        return;
    }
    if (!history.length) {
        clearHouseHistory('No equity or interest entries to plot.');
        return;
    }
    const code = AppCurrency.code;
    const entryDescription = entry => `${entry.date || '—'} · ${entry.source}: ${investmentFormat(AppCurrency.convert(entry.amount))} ${code}`;
    if (typeof Chart === 'undefined') {
        clearHouseHistory('Chart unavailable. Reload the page to try again.');
        return;
    }
    const money = value => AppCurrency.convert(value);
    document.getElementById('houseHistoryChart').setAttribute('aria-label', `Monthly equity, debt and cumulative interest in ${code}. `
        + history.map(month => `${month.month}: equity ${investmentFormat(money(month.equity))}, debt ${investmentFormat(money(month.debt))}, interest ${investmentFormat(money(month.interest))}`).join('; '));
    const labels = history.map(month => month.month);
    const datasets = [
        { label: 'Equity', data: history.map(month => money(month.equity)), borderColor: '#10b981', backgroundColor: '#10b981', tension: 0, pointRadius: 3, borderWidth: 2, hidden: !houseHistoryDatasetVisibility[0] },
        { label: 'Debt', data: history.map(month => money(month.debt)), borderColor: '#3b6ea5', backgroundColor: '#3b6ea5', tension: 0, pointRadius: 3, borderWidth: 2, hidden: !houseHistoryDatasetVisibility[1] },
        { label: 'Interest', data: history.map(month => money(month.interest)), borderColor: '#ef4444', backgroundColor: '#ef4444', tension: 0, pointRadius: 3, borderWidth: 2, hidden: !houseHistoryDatasetVisibility[2], yAxisID: 'y' }
    ];
    const afterBody = items => {
        const month = history[items[0].dataIndex];
        const selected = [];
        if (items.some(item => item.datasetIndex === 0 || item.datasetIndex === 1)) selected.push(...month.entries);
        if (items.some(item => item.datasetIndex === 1)) selected.push(...month.loanEntries);
        if (items.some(item => item.datasetIndex === 2)) selected.push(...month.interestEntries);
        return [...new Set(selected)].sort((a, b) => a.sortKey - b.sortKey).map(entryDescription);
    };
    document.getElementById('houseHistoryChartWrap').hidden = false;
    document.getElementById('houseHistoryStatus').textContent = '';
    if (charts.houseHistory) {
        charts.houseHistory.data.labels = labels;
        datasets.forEach((dataset, index) => { charts.houseHistory.data.datasets[index].data = dataset.data; });
        charts.houseHistory.options.plugins.tooltip.callbacks.afterBody = afterBody;
        charts.houseHistory.update();
    } else {
        charts.houseHistory = new Chart(document.getElementById('houseHistoryChart'), {
            type: 'line',
            data: { labels, datasets },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                interaction: { mode: 'index', intersect: false },
                plugins: {
                    legend: { position: 'bottom', labels: { boxWidth: 12, boxHeight: 12, padding: 10 } },
                    tooltip: { callbacks: { label: context => `${context.dataset.label}: ${investmentFormat(context.parsed.y)} ${AppCurrency.code}`, afterBody } }
                },
                scales: {
                    x: { grid: { display: false }, ticks: { maxRotation: 0, autoSkip: true, autoSkipPadding: 8 } },
                    y: { grid: { color: chartGridColor() }, ticks: { precision: 0, maxTicksLimit: 6, callback: value => `${(value / 1000000).toLocaleString('en-GB', { maximumFractionDigits: 6 })}M` } }
                }
            }
        });
    }
}

function houseValueNumber(text) {
    if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(text)) return NaN;
    const value = Number(text.replace(/,/g, ''));
    return Number.isSafeInteger(value) && value > 0 ? value : NaN;
}

async function openHouse() {
    if (!activeAuthUserId) {
        renderHouse();
        return;
    }
    await Promise.all([loadHouseConfig(), loadHouseInstallments()]);
}

async function loadHouseConfig() {
    if (houseConcept !== null || houseConfigLoading) return;
    const generation = houseGeneration;
    houseConfigLoading = true;
    houseConfigError = '';
    renderHouse();
    try {
        const { data, error } = await supabaseClient.from('house_config')
            .select('installment_concept, interest_concept, house_value').eq('id', true).maybeSingle();
        if (error) throw new Error(error.message);
        if (!data) throw new Error('Set up the House configuration in Supabase.');
        if (typeof data.installment_concept !== 'string' || !data.installment_concept.trim()
            || typeof data.interest_concept !== 'string' || !data.interest_concept.trim()) {
            throw new Error('The House configuration must include installment and interest concepts.');
        }
        const installment = data.installment_concept.trim();
        const interest = data.interest_concept.trim();
        if (installment.toLowerCase().includes(interest.toLowerCase())) {
            throw new Error('The installment and interest concepts must not overlap.');
        }
        const value = Number(data.house_value);
        if (!Number.isSafeInteger(value) || value <= 0) throw new Error('The saved house value is invalid.');
        if (generation !== houseGeneration) return;
        houseConcept = { installment, interest };
        houseSavedValue = value;
        document.getElementById('houseValue').value = investmentFormat(value, 0);
    } catch (error) {
        if (generation !== houseGeneration) return;
        houseConfigError = `Unable to load House configuration: ${error.message}`;
    } finally {
        if (generation === houseGeneration) {
            houseConfigLoading = false;
            renderHouse();
        }
    }
}

function storedHouseInstallment(row) {
    const amount = Number(row.amount);
    if (typeof row.id !== 'string' || typeof row.entry_date !== 'string'
        || !isValidIsoDate(row.entry_date)
        || typeof row.concept !== 'string'
        || !['regular', 'mortgage_component', 'initial_payment', 'interest', 'extra_installment', 'extra_loan', 'other'].includes(row.entry_type)
        || !Number.isFinite(amount) || amount === 0) {
        throw new Error('A saved installment has invalid data.');
    }
    const [year, month, day] = row.entry_date.split('-');
    return {
        id: row.id, source: row.concept, amount, entryType: row.entry_type,
        date: row.entry_date, sortKey: Number(`${year}${month}${day}`)
    };
}

async function loadHouseInstallments() {
    if (houseEntriesLoaded || houseEntriesLoading) return;
    const generation = houseGeneration;
    houseEntriesLoading = true;
    houseEntriesError = '';
    renderHouse();
    try {
        const rows = [];
        const pageSize = 1000;
        for (let offset = 0; ; offset += pageSize) {
            const { data, error } = await supabaseClient.from('house_installments')
                .select('id, entry_date, amount, concept, entry_type')
                .order('entry_date').order('id')
                .range(offset, offset + pageSize - 1);
            if (generation !== houseGeneration) return;
            if (error) throw new Error(error.message);
            if (!Array.isArray(data)) throw new Error('Invalid installment response.');
            rows.push(...data.map(storedHouseInstallment));
            if (data.length < pageSize) break;
        }
        if (generation !== houseGeneration) return;
        houseStoredInstallments = rows;
        houseEntriesLoaded = true;
    } catch (error) {
        if (generation !== houseGeneration) return;
        houseEntriesError = `Unable to load saved installments: ${error.message}`;
    } finally {
        if (generation === houseGeneration) {
            houseEntriesLoading = false;
            renderHouse();
        }
    }
}

async function deleteHouseInstallment(id) {
    if (houseSaving || !houseEntriesLoaded) return;
    const generation = houseGeneration;
    houseSaving = true;
    document.getElementById('houseActionStatus').textContent = '';
    renderHouse();
    try {
        const { error } = await supabaseClient.from('house_installments')
            .delete().eq('id', id).select('id').single();
        if (error) throw new Error(error.message);
        if (generation !== houseGeneration) return;
        houseStoredInstallments = houseStoredInstallments.filter(item => item.id !== id);
    } catch (error) {
        if (generation !== houseGeneration) return;
        document.getElementById('houseActionStatus').textContent = `Unable to delete installment: ${error.message}`;
    } finally {
        if (generation === houseGeneration) {
            houseSaving = false;
            renderHouse();
        }
    }
}

function renderHouse() {
    const body = document.getElementById('houseInstallmentsBody');
    const status = document.getElementById('houseLoadStatus');
    body.replaceChildren();
    let bank = [];
    let interest = [];
    let ready = houseConcept !== null && houseEntriesLoaded;
    if (houseConcept !== null) {
        try {
            bank = HouseMath.bankInstallments(rawData, houseConcept.installment);
            interest = HouseMath.bankInterest(rawData, houseConcept.interest);
            status.textContent = '';
        } catch (error) {
            ready = false;
            status.textContent = error.message;
        }
    } else status.textContent = houseConfigError || 'Loading the transaction references…';
    if (houseEntriesError) status.textContent = houseEntriesError;
    else if (!houseEntriesLoaded && !houseConfigError) status.textContent = 'Loading saved installments…';
    const mortgageEntries = houseStoredInstallments.filter(item => item.entryType === 'mortgage_component' || item.entryType === 'initial_payment');
    const mortgage = mortgageEntries.reduce((sum, item) => sum + Math.abs(item.amount), 0);
    const loanAdjustments = houseStoredInstallments.filter(item => item.entryType === 'extra_loan' || item.entryType === 'other');
    const totalMortgage = mortgage - loanAdjustments.reduce((sum, item) => sum + item.amount, 0);
    if (ready && (!mortgageEntries.length || !Number.isFinite(totalMortgage))) {
        ready = false;
        status.textContent = 'Add valid mortgage components before calculating House totals.';
    }
    document.getElementById('houseMortgage').textContent = ready ? houseMoney(totalMortgage, 2) : '—';
    const interestEntries = [...interest, ...houseStoredInstallments.filter(item => item.entryType === 'interest' || (item.entryType === 'regular' && item.amount < 0))];
    const interestTotal = interestEntries.reduce((sum, item) => sum + item.amount, 0);
    if (!Number.isFinite(interestTotal)) {
        ready = false;
        status.textContent = 'The interest total is too large to calculate.';
    }
    const interestKpi = document.getElementById('houseInterestTotal');
    interestKpi.textContent = ready ? `${houseMoney(interestTotal)} ${AppCurrency.code}` : '—';
    interestKpi.className = ready && interestTotal < 0 ? 'house-interest-negative' : '';
    document.getElementById('houseRetryConfig').hidden = !(houseConfigError || houseEntriesError);
    document.getElementById('houseAddInstallment').disabled = !ready || houseSaving;
    document.getElementById('houseSubmitInstallment').disabled = !ready || houseSaving;
    document.getElementById('houseCloseDialog').disabled = houseSaving;
    document.getElementById('houseCancelDialog').disabled = houseSaving;

    const installments = [...bank, ...interest, ...houseStoredInstallments]
        .sort((a, b) => b.sortKey - a.sortKey);
    const equityEntries = [...bank, ...houseStoredInstallments.filter(item => !['mortgage_component', 'interest', 'extra_loan', 'other'].includes(item.entryType))];
    const pages = Math.max(1, Math.ceil(installments.length / HOUSE_ROWS_PER_PAGE));
    housePage = Math.min(housePage, pages);
    document.getElementById('housePageStatus').textContent = `Page ${housePage} of ${pages}`;
    document.getElementById('housePreviousPage').disabled = housePage <= 1;
    document.getElementById('houseNextPage').disabled = housePage >= pages;
    installments.slice((housePage - 1) * HOUSE_ROWS_PER_PAGE, housePage * HOUSE_ROWS_PER_PAGE).forEach(item => {
        const tr = document.createElement('tr');
        const date = document.createElement('td');
        date.textContent = item.date || '—';
        const source = document.createElement('td');
        source.textContent = item.source;
        const amount = document.createElement('td');
        amount.textContent = houseMoney(item.amount);
        amount.className = item.amount < 0 ? 'house-amount-negative' : 'house-amount-positive';
        const actions = document.createElement('td');
        if (item.id !== undefined) {
            if (HOUSE_EDITABLE_TYPES.includes(item.entryType)) {
                const edit = document.createElement('button');
                edit.type = 'button';
                edit.className = 'house-edit';
                edit.textContent = '✎';
                edit.setAttribute('aria-label', `Edit saved installment from ${item.date}`);
                edit.title = 'Edit';
                edit.disabled = houseSaving;
                edit.addEventListener('click', () => openHouseEditor(item));
                actions.append(edit);
            }
            const remove = document.createElement('button');
            remove.type = 'button';
            remove.className = 'house-remove';
            remove.textContent = '×';
            remove.setAttribute('aria-label', `Remove saved installment from ${item.date}`);
            remove.disabled = houseSaving;
            remove.addEventListener('click', () => deleteHouseInstallment(item.id));
            actions.append(remove);
        }
        tr.append(date, source, amount, actions);
        body.append(tr);
    });

    const input = document.getElementById('houseValue');
    const value = houseValueNumber(input.value);
    const validValue = Number.isFinite(value);
    document.getElementById('houseSaveValue').disabled = !houseConcept || houseValueSaving || !validValue || value === houseSavedValue;
    const message = document.getElementById('houseValueStatus');
    const diagram = document.getElementById('houseDiagram');
    const fill = document.getElementById('houseEquityFill');
    const debtLabel = document.getElementById('houseDebtPercent');
    const equityLabel = document.getElementById('houseEquityPercent');
    if (!ready || !validValue) {
        clearHouseHistory('History is unavailable until House data and value are valid.');
        clearHouseInterest('Interest is unavailable until House data is valid.');
        document.getElementById('houseDebt').textContent = '—';
        document.getElementById('houseEquity').textContent = '—';
        debtLabel.textContent = '';
        equityLabel.textContent = '';
        fill.setAttribute('height', '0');
        diagram.setAttribute('aria-label', 'House debt and equity unavailable');
        message.textContent = validValue ? '' : 'Enter a valid whole house value greater than zero.';
        return;
    }
    const result = HouseMath.calculate(value, mortgage, equityEntries, loanAdjustments);
    const equityPercent = result.fraction * 100;
    const debtPercent = result.debt / value * 100;
    if (![result.equity, result.debt, equityPercent, debtPercent, result.fillTop].every(Number.isFinite)) {
        clearHouseHistory('History is unavailable because the totals are too large to calculate.');
        clearHouseInterest('Interest is unavailable because the totals are too large to calculate.');
        document.getElementById('houseDebt').textContent = '—';
        document.getElementById('houseEquity').textContent = '—';
        debtLabel.textContent = '';
        equityLabel.textContent = '';
        fill.setAttribute('height', '0');
        diagram.setAttribute('aria-label', 'House debt and equity unavailable');
        message.textContent = 'The house value and installments are too large to calculate.';
        return;
    }
    document.getElementById('houseDebt').textContent = houseMoney(result.debt, 0);
    document.getElementById('houseEquity').textContent = houseMoney(result.equity, 0);
    if (houseHistoryVisible && !houseSimulatorVisible) {
        if (houseInterestVisible) renderHouseInterest(interestEntries);
        else renderHouseHistory(equityEntries, interestEntries, value, mortgage, loanAdjustments);
    }
    debtLabel.textContent = `${investmentFormat(debtPercent)}%`;
    equityLabel.textContent = `${investmentFormat(equityPercent)}%`;
    debtLabel.setAttribute('y', String(Math.max(80, result.fillTop / 2)));
    equityLabel.setAttribute('y', String(Math.min(288, (result.fillTop + 300) / 2)));
    fill.setAttribute('y', String(result.fillTop));
    fill.setAttribute('height', String(300 - result.fillTop));
    diagram.setAttribute('aria-label', `House debt ${investmentFormat(debtPercent)}%, equity ${investmentFormat(equityPercent)}%`);
    message.textContent = result.fraction > 1 || result.fraction < 0
        ? 'Equity is outside the house value; the graphic is capped, but the amounts and percentages are not.'
        : '';
}

if (typeof document !== 'undefined') {
    document.getElementById('houseMortgage').textContent = '—';
    const houseDiagram = document.getElementById('houseDiagram');
    const houseChartWrap = document.getElementById('houseHistoryChartWrap');
    new ResizeObserver(entries => {
        const width = entries[0].contentRect.width;
        if (width > 0) houseChartWrap.style.setProperty('--house-diagram-width', `${width}px`);
    }).observe(houseDiagram);
    for (const [id, visible] of [['houseGraphButton', true], ['houseInstallmentsButton', false]]) {
        document.getElementById(id).addEventListener('click', () => {
            if (!houseSimulatorVisible && houseHistoryVisible === visible) return;
            houseSimulatorVisible = false;
            houseHistoryVisible = visible;
            updateHouseView();
            if (!houseHistoryVisible) { clearHouseHistory(''); clearHouseInterest(''); }
            renderHouse();
        });
    }
    for (const [id, interest] of [['houseBalanceChartButton', false], ['houseInterestChartButton', true]]) {
        document.getElementById(id).addEventListener('click', () => {
            if (houseInterestVisible === interest) return;
            houseInterestVisible = interest;
            updateHouseView();
            renderHouse();
        });
    }
    document.getElementById('houseSimulatorButton').addEventListener('click', () => {
        if (houseSimulatorVisible) return;
        houseSimulatorVisible = true;
        updateHouseView();
        clearHouseHistory('');
        globalThis.MortgageSimulatorUI.render();
    });
    document.getElementById('houseRetryConfig').addEventListener('click', openHouse);
    const houseValueInput = document.getElementById('houseValue');
    houseValueInput.addEventListener('focus', () => {
        if (Number.isFinite(houseValueNumber(houseValueInput.value))) {
            houseValueInput.value = houseValueInput.value.replace(/,/g, '');
            houseValueInput.select();
        }
    });
    houseValueInput.addEventListener('input', () => {
        document.getElementById('houseValueSaveStatus').textContent = '';
        renderHouse();
    });
    houseValueInput.addEventListener('blur', () => {
        const value = houseValueNumber(houseValueInput.value);
        if (Number.isFinite(value)) houseValueInput.value = investmentFormat(value, 0);
    });
    document.getElementById('houseSaveValue').addEventListener('click', async () => {
        const value = houseValueNumber(houseValueInput.value);
        if (!houseConcept || houseValueSaving || !Number.isFinite(value) || value === houseSavedValue) return;
        const generation = houseGeneration;
        houseValueSaving = true;
        const status = document.getElementById('houseValueSaveStatus');
        status.textContent = '';
        renderHouse();
        try {
            const { data, error } = await supabaseClient.from('house_config')
                .update({ house_value: value }).eq('id', true).eq('house_value', houseSavedValue)
                .select('house_value').single();
            if (error) throw new Error(error.message);
            if (!data || Number(data.house_value) !== value) throw new Error('The saved value was not confirmed.');
            if (generation !== houseGeneration) return;
            houseSavedValue = value;
            status.textContent = 'House value saved.';
        } catch (error) {
            if (generation !== houseGeneration) return;
            status.textContent = `Unable to save house value: ${error.message}. Reload before retrying; the value may have changed.`;
        } finally {
            if (generation === houseGeneration) {
                houseValueSaving = false;
                renderHouse();
            }
        }
    });
    document.getElementById('housePreviousPage').addEventListener('click', () => {
        if (housePage > 1) { housePage--; renderHouse(); }
    });
    document.getElementById('houseNextPage').addEventListener('click', () => {
        housePage++; renderHouse();
    });
    const houseDialog = document.getElementById('houseInstallmentDialog');
    const typeInput = document.getElementById('houseInstallmentType');
    const conceptInput = document.getElementById('houseInstallmentConcept');
    function updateHouseEntryType() {
        const other = typeInput.value === 'other';
        document.getElementById('houseInstallmentConceptLabel').hidden = !other;
        conceptInput.required = other;
    }
    typeInput.addEventListener('change', updateHouseEntryType);
    updateHouseEntryType();
    document.getElementById('houseAddInstallment').addEventListener('click', () => {
        if (!document.getElementById('houseAddInstallment').disabled && !houseDialog.open) {
            setHouseDialogMode(null);
            houseDialog.showModal();
        }
    });
    function setHouseDialogMode(item) {
        houseEditingId = item ? item.id : null;
        document.getElementById('houseDialogTitle').textContent = item ? 'Edit installment' : 'Add installment';
        document.getElementById('houseSubmitInstallment').textContent = item ? 'Save changes' : 'Add installment';
        document.getElementById('houseInstallmentForm').reset();
        document.getElementById('houseFormStatus').textContent = '';
        if (item) {
            document.getElementById('houseInstallmentDate').value = item.date;
            typeInput.value = item.entryType;
            conceptInput.value = item.entryType === 'other' ? item.source : '';
            document.getElementById('houseInstallmentAmount').value = String(item.amount);
        }
        updateHouseEntryType();
    }
    openHouseEditor = item => {
        if (houseSaving || houseDialog.open) return;
        setHouseDialogMode(item);
        houseDialog.showModal();
    };
    for (const id of ['houseCloseDialog', 'houseCancelDialog']) {
        document.getElementById(id).addEventListener('click', () => {
            if (!houseSaving && houseDialog.open) houseDialog.close();
        });
    }
    houseDialog.addEventListener('cancel', event => {
        if (houseSaving) event.preventDefault();
    });
    houseDialog.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
            event.preventDefault();
            if (!houseSaving) houseDialog.close();
        }
    });
    document.getElementById('houseInstallmentForm').addEventListener('submit', async event => {
        event.preventDefault();
        if (houseSaving || document.getElementById('houseAddInstallment').disabled) return;
        const form = event.currentTarget;
        const date = document.getElementById('houseInstallmentDate').value;
        const amountInput = document.getElementById('houseInstallmentAmount');
        const amount = amountInput.value === '' ? NaN : Number(amountInput.value);
        const type = typeInput.value;
        const concepts = { interest: 'Interest', extra_installment: 'Extra installment', extra_loan: 'Extra loan', other: conceptInput.value.trim() };
        if (!form.checkValidity() || !isValidIsoDate(date) || !Number.isFinite(amount) || amount === 0
            || !Object.hasOwn(concepts, type) || !concepts[type]) {
            document.getElementById('houseFormStatus').textContent = 'Enter a valid date in YYYY-MM-DD format, entry type, description and non-zero amount.';
            return;
        }
        const generation = houseGeneration;
        houseSaving = true;
        document.getElementById('houseFormStatus').textContent = '';
        renderHouse();
        try {
            const table = supabaseClient.from('house_installments');
            const row = { entry_date: date, amount, concept: concepts[type], entry_type: type };
            const columns = 'id, entry_date, amount, concept, entry_type';
            const { data, error } = houseEditingId
                ? await table.update(row).eq('id', houseEditingId).select(columns).single()
                : await table.insert(row).select(columns).single();
            if (error) throw new Error(error.message);
            const entry = storedHouseInstallment(data);
            if (generation !== houseGeneration) return;
            const index = houseStoredInstallments.findIndex(item => item.id === entry.id);
            if (index >= 0) houseStoredInstallments[index] = entry;
            else houseStoredInstallments.push(entry);
            houseEditingId = null;
            form.reset();
            updateHouseEntryType();
            if (houseDialog.open) houseDialog.close();
        } catch (error) {
            if (generation !== houseGeneration) return;
            document.getElementById('houseFormStatus').textContent = `Unable to save installment: ${error.message}. Close this dialog and retry loading before trying again; the save may have completed.`;
            houseEntriesLoaded = false;
            houseEntriesError = 'Reload saved installments before trying again; the save may have completed.';
        } finally {
            if (generation === houseGeneration) {
                houseSaving = false;
                renderHouse();
            }
        }
    });
}
