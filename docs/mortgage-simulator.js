'use strict';

const MortgageSimulator = (() => {
    const limits = {
        housePrice: [1, 1e9], purchaseExpenses: [0, 1e9], downPayment: [0, 1e9], mortgageRate: [0, 100],
        bankRate: [0, 100], years: [1, 50], bankYears: [1, 50],
        interestOnlyYears: [0, 50], growth: [-100, 100], rent: [0, 1e9], taxBenefit: [0, 100]
    };

    function payment(principal, rate, months) {
        if (!principal) return 0;
        const monthlyRate = rate / 1200;
        return monthlyRate === 0 ? principal / months
            : principal * monthlyRate / -Math.expm1(-months * Math.log1p(monthlyRate));
    }

    function calculate(p) {
        for (const [name, [min, max]] of Object.entries(limits)) {
            if (!Number.isFinite(p[name]) || p[name] < min || p[name] > max) {
                throw new Error('Enter a valid value in every field within the allowed range; check all simulator sections.');
            }
        }
        if (![p.years, p.bankYears, p.interestOnlyYears].every(Number.isInteger)) {
            throw new Error('Loan terms and the interest-only period must be whole years.');
        }
        if (p.bankYears > p.years || p.interestOnlyYears > p.years) {
            throw new Error('The bank term and interest-only period cannot exceed the boliglån term.');
        }
        const purchaseAmount = p.housePrice + p.purchaseExpenses;
        if (p.downPayment > purchaseAmount) {
            throw new Error('Down payment cannot exceed the loan amount before down payment.');
        }
        if (1 + p.growth / 100 * p.years <= 0) {
            throw new Error('The linear home-price change would make the property value zero or negative during the forecast.');
        }
        if (!Array.isArray(p.extraPayments)) throw new Error('The extra payments are invalid.');
        const paymentsByMonth = new Map();
        for (const extra of p.extraPayments) {
            if (!extra || !Number.isFinite(extra.amount) || extra.amount < 0 || extra.amount > 2e9) {
                throw new Error('Enter a valid extra-payment amount.');
            }
            if (extra.amount === 0) continue;
            const match = typeof extra.month === 'string' && /^(\d{4})-(0[1-9]|1[0-2])$/.exec(extra.month);
            if (!match || !['bank', 'mortgage'].includes(extra.loan)) {
                throw new Error('Choose a valid extra-payment month and loan.');
            }
            const extraMonth = (Number(match[1]) - 2026) * 12 + Number(match[2]) - 1;
            if (extraMonth < 1 || extraMonth > p.years * 12) {
                throw new Error('Choose an extra-payment month within the forecast, starting February 2026.');
            }
            if (!paymentsByMonth.has(extraMonth)) paymentsByMonth.set(extraMonth, { bank: 0, mortgage: 0 });
            paymentsByMonth.get(extraMonth)[extra.loan] += extra.amount;
        }
        const financed = purchaseAmount - p.downPayment;
        const mortgage = Math.min(financed, p.housePrice * 0.8);
        const bank = financed - mortgage;
        let mortgagePayment = p.interestOnlyYears === p.years ? 0
            : payment(mortgage, p.mortgageRate, (p.years - p.interestOnlyYears) * 12);
        let bankPayment = payment(bank, p.bankRate, p.bankYears * 12);
        let mortgageBalance = mortgage;
        let bankBalance = bank;
        let totalInterest = 0;
        const months = [];
        for (let month = 1; month <= p.years * 12; month++) {
            const mortgageInterest = mortgageBalance * p.mortgageRate / 1200;
            const bankInterest = bankBalance * p.bankRate / 1200;
            const mortgagePrincipal = month <= p.interestOnlyYears * 12 ? 0
                : Math.min(mortgageBalance, Math.max(0, mortgagePayment - mortgageInterest));
            const bankPrincipal = month <= p.bankYears * 12
                ? Math.min(bankBalance, Math.max(0, bankPayment - bankInterest)) : 0;
            mortgageBalance = Math.max(0, mortgageBalance - mortgagePrincipal);
            bankBalance = Math.max(0, bankBalance - bankPrincipal);
            const extras = paymentsByMonth.get(month);
            const extraPayment = extras ? extras.bank + extras.mortgage : 0;
            if (extras) {
                if (extras.bank > bankBalance || extras.mortgage > mortgageBalance) {
                    const loan = extras.bank > bankBalance ? 'bank loan' : 'boliglån';
                    const date = new Date(Date.UTC(2026, month, 1)).toISOString().slice(0, 7);
                    throw new Error(`Extra payments for the ${loan} in ${date} exceed its balance after the regular payment.`);
                }
                if (extras.bank > 0) {
                    bankBalance -= extras.bank;
                    const remaining = p.bankYears * 12 - month;
                    bankPayment = remaining > 0 ? payment(bankBalance, p.bankRate, remaining) : 0;
                }
                if (extras.mortgage > 0) {
                    mortgageBalance -= extras.mortgage;
                    const remaining = p.years * 12 - Math.max(month, p.interestOnlyYears * 12);
                    mortgagePayment = remaining > 0 ? payment(mortgageBalance, p.mortgageRate, remaining) : 0;
                }
            }
            const interest = mortgageInterest + bankInterest;
            const principal = mortgagePrincipal + bankPrincipal + extraPayment;
            const benefit = interest * p.taxBenefit / 100;
            const houseValue = p.housePrice * (1 + p.growth / 100 * month / 12);
            const debt = mortgageBalance + bankBalance;
            const equity = houseValue - debt;
            totalInterest += interest;
            months.push({
                month, mortgageInterest, bankInterest, mortgagePrincipal, bankPrincipal,
                interest, principal, benefit, extraPayment,
                rent: p.rent * Math.pow(1.02, Math.floor((month - 1) / 12)),
                equity, equityPercent: equity / houseValue * 100, debt
            });
        }
        return { purchaseAmount, mortgage, bank, totalInterest, months };
    }
    return { calculate, limits };
})();

if (typeof module !== 'undefined') module.exports = MortgageSimulator;

if (typeof document !== 'undefined') {
    const simulatorForm = document.getElementById('simulatorForm');
    const simulatorPayments = document.getElementById('simulatorPayments');
    const simulatorSections = ['Financing', 'Rent', 'Payments'];
    let simulatorChart = null;
    const simulatorCurrency = () => (typeof AppCurrency === 'undefined' ? 'DKK' : AppCurrency.code);
    const toCurrency = value => (typeof AppCurrency === 'undefined' ? value : AppCurrency.convert(value));
    const formatSimulator = value => `${new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 }).format(toCurrency(value))} ${simulatorCurrency()}`;
    const simulatorText = (id, value) => { document.getElementById(id).textContent = value; };

    function selectSimulatorSection(section) {
        for (const name of simulatorSections) {
            const selected = name === section;
            const tab = document.getElementById(`simulator${name}Tab`);
            tab.classList.toggle('active', selected);
            tab.setAttribute('aria-selected', String(selected));
            tab.tabIndex = selected ? 0 : -1;
            document.getElementById(`simulator${name}Panel`).hidden = !selected;
        }
        document.getElementById('simulatorAddPayment').hidden = section !== 'Payments';
    }

    for (const [index, section] of simulatorSections.entries()) {
        const tab = document.getElementById(`simulator${section}Tab`);
        tab.addEventListener('click', () => selectSimulatorSection(section));
        tab.addEventListener('keydown', event => {
            let next;
            if (event.key === 'ArrowRight') next = (index + 1) % simulatorSections.length;
            else if (event.key === 'ArrowLeft') next = (index + simulatorSections.length - 1) % simulatorSections.length;
            else if (event.key === 'Home') next = 0;
            else if (event.key === 'End') next = simulatorSections.length - 1;
            else return;
            event.preventDefault();
            selectSimulatorSection(simulatorSections[next]);
            document.getElementById(`simulator${simulatorSections[next]}Tab`).focus();
        });
    }

    function renderSimulator() {
        const params = {};
        for (const name of Object.keys(MortgageSimulator.limits)) {
            const input = simulatorForm.elements.namedItem(name);
            params[name] = input.value.trim() === '' ? NaN : Number(input.value);
        }
        params.extraPayments = Array.from(simulatorPayments.querySelectorAll('.simulator-payment'), row => {
            const amount = row.querySelector('[data-field="amount"]').value;
            return {
                amount: amount.trim() === '' ? NaN : Number(amount),
                month: row.querySelector('[data-field="month"]').value,
                loan: row.querySelector('[data-field="loan"]').value
            };
        });
        let result;
        try {
            result = MortgageSimulator.calculate(params);
        } catch (error) {
            simulatorText('simulatorError', error.message);
            document.getElementById('simulatorResults').hidden = true;
            document.getElementById('simulatorSummary').hidden = true;
            if (simulatorChart) { simulatorChart.destroy(); simulatorChart = null; delete charts.mortgageSimulator; }
            return;
        }
        simulatorText('simulatorError', '');
        document.getElementById('simulatorResults').hidden = false;
        document.getElementById('simulatorSummary').hidden = false;
        simulatorText('simLoan', formatSimulator(result.mortgage + result.bank));
        simulatorText('simLoans', `Boliglån ${formatSimulator(result.mortgage)} · Bank ${formatSimulator(result.bank)}`);
        simulatorText('simInterest', formatSimulator(result.totalInterest));
        if (typeof Chart === 'undefined') {
            simulatorText('simulatorChartStatus', 'The chart is unavailable. Check your connection and reload the app.');
            return;
        }
        simulatorText('simulatorChartStatus', '');
        if (simulatorChart) simulatorChart.destroy();
        const line = (label, data, color, extra = {}) => ({
            type: 'line', label, data, borderColor: color, backgroundColor: color,
            pointRadius: 0, borderWidth: 2, stack: label, ...extra
        });
        const monthFormat = new Intl.DateTimeFormat('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' });
        simulatorChart = new Chart(document.getElementById('simulatorChart'), {
            type: 'bar',
            data: {
                labels: result.months.map(item => monthFormat.format(new Date(Date.UTC(2026, item.month, 1)))),
                datasets: [
                    { label: 'Boliglån interest', data: result.months.map(item => toCurrency(item.mortgageInterest)), backgroundColor: '#d94a4a', stack: 'cost' },
                    { label: 'Bank loan interest', data: result.months.map(item => toCurrency(item.bankInterest)), backgroundColor: '#f99391', stack: 'cost' },
                    { label: 'Boliglån principal', data: result.months.map(item => toCurrency(item.mortgagePrincipal)), backgroundColor: '#2865b3', stack: 'cost' },
                    { label: 'Bank loan principal', data: result.months.map(item => toCurrency(item.bankPrincipal)), backgroundColor: '#80b9f1', stack: 'cost' },
                    { label: 'Estimated tax benefit', data: result.months.map(item => item.benefit ? toCurrency(-item.benefit) : 0), backgroundColor: '#10b981', stack: 'cost' },
                    line('Rent (+2% / year)', result.months.map(item => toCurrency(item.rent)), '#d97706', { borderDash: [2, 4] }),
                    line('Estimated equity', result.months.map(item => toCurrency(item.equity)), '#7c3aed', { yAxisID: 'equity' }),
                    line('Equity ownership', result.months.map(item => item.equityPercent), '#06b6d4', { yAxisID: 'equityPercent', borderDash: [6, 3] })
                ]
            },
            options: {
                responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
                plugins: { legend: { position: 'bottom' }, tooltip: { callbacks: {
                    title: items => items[0].label,
                    label: context => context.dataset.yAxisID === 'equityPercent'
                        ? `${context.dataset.label}: ${new Intl.NumberFormat('en-GB', { maximumFractionDigits: 2 }).format(context.parsed.y)}%`
                        : `${context.dataset.label}: ${context.formattedValue}`
                } } },
                scales: {
                    x: { stacked: true, ticks: { maxTicksLimit: 10 }, grid: { display: false } },
                    y: { stacked: true, beginAtZero: true, title: { display: true, text: `${simulatorCurrency()} / month` } },
                    equity: {
                        position: 'right', grid: { drawOnChartArea: false },
                        ticks: { callback: value => `${new Intl.NumberFormat('en-GB', { maximumSignificantDigits: 3 }).format(value / 1e6)}M` },
                        title: { display: true, text: `Equity (${simulatorCurrency()})` }
                    },
                    equityPercent: {
                        position: 'right', grid: { drawOnChartArea: false },
                        ticks: { callback: value => `${value}%`, maxTicksLimit: 6 },
                        title: { display: true, text: 'Equity ownership (%)' }
                    }
                }
            }
        });
        charts.mortgageSimulator = simulatorChart;
    }

    simulatorForm.addEventListener('input', renderSimulator);
    simulatorForm.addEventListener('submit', event => { event.preventDefault(); renderSimulator(); });
    function addSimulatorPayment(amount, month, loan) {
        const row = document.getElementById('simulatorPaymentTemplate').content.firstElementChild.cloneNode(true);
        row.querySelector('[data-field="amount"]').value = String(amount);
        row.querySelector('[data-field="month"]').value = month;
        row.querySelector('[data-field="loan"]').value = loan;
        row.querySelector('.simulator-remove-payment').addEventListener('click', () => {
            row.remove();
            renderSimulator();
        });
        simulatorPayments.append(row);
        return row;
    }
    function restoreSimulatorPayments() {
        simulatorPayments.replaceChildren();
        addSimulatorPayment(150000, '2026-06', 'bank');
    }
    document.getElementById('simulatorAddPayment').addEventListener('click', () => {
        addSimulatorPayment(0, '2026-02', 'bank').querySelector('[data-field="amount"]').focus();
    });
    function resetMortgageSimulator() {
        simulatorForm.reset();
        restoreSimulatorPayments();
        selectSimulatorSection('Financing');
        simulatorText('simulatorError', '');
        if (simulatorChart) { simulatorChart.destroy(); simulatorChart = null; delete charts.mortgageSimulator; }
    }
    restoreSimulatorPayments();
    selectSimulatorSection('Financing');
    globalThis.MortgageSimulatorUI = { render: renderSimulator, reset: resetMortgageSimulator };
}
