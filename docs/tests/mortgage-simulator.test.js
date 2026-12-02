const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { calculate } = require('../mortgage-simulator.js');

const scenario = {
    housePrice: 1000000, purchaseExpenses: 10000, downPayment: 200000, mortgageRate: 6, bankRate: 12,
    years: 10, bankYears: 2, interestOnlyYears: 1, growth: 2,
    rent: 10000, taxBenefit: 26, extraPayments: []
};
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} != ${expected}`);
const extra = (amount, month, loan) => ({ amount, month, loan });

test('models separate loans, the interest-only transition and bank payoff', () => {
    const result = calculate(scenario);
    assert.equal(result.purchaseAmount, 1010000);
    assert.equal(result.mortgage, 800000);
    assert.equal(result.bank, 10000);
    assert.equal(result.months.length, 120);
    const first = result.months[0];
    near(first.mortgageInterest, 4000);
    near(first.bankInterest, 100);
    assert.equal(first.mortgagePrincipal, 0);
    near(first.benefit, first.interest * 0.26);
    near(first.equity, 1000000 + 1000000 * 0.02 / 12 - first.debt);
    assert.ok(result.months[12].mortgagePrincipal > 0);
    near(result.months[24].bankInterest, 0);
    near(result.months[119].debt, 0);
    near(result.months[119].equity, 1200000);
});

test('zero interest and a fully paid purchase work without division errors', () => {
    const zero = calculate({ ...scenario, mortgageRate: 0, bankRate: 0, interestOnlyYears: 0 });
    near(zero.months[0].mortgagePrincipal, 800000 / 120);
    near(zero.months[0].bankPrincipal, 10000 / 24);
    near(zero.totalInterest, 0);
    const tiny = calculate({ ...scenario, mortgageRate: 1e-14, bankRate: 1e-14, interestOnlyYears: 0 });
    near(tiny.months[0].mortgagePrincipal, 800000 / 120);
    near(tiny.months[0].bankPrincipal, 10000 / 24);
    const cash = calculate({ ...scenario, downPayment: 1010000 });
    near(cash.mortgage + cash.bank, 0);
    near(cash.months[0].equity, 1000000 + 1000000 * 0.02 / 12);
});

test('a full-term interest-only loan retains its outstanding principal', () => {
    const result = calculate({ ...scenario, interestOnlyYears: 10 });
    assert.equal(result.months[119].mortgagePrincipal, 0);
    near(result.months[119].debt, 800000);
    near(result.months[119].equity, 400000);
});

test('rejects invalid and unsupported scenarios rather than displaying a misleading result', () => {
    for (const changes of [
        { housePrice: NaN }, { purchaseExpenses: -1 }, { years: 0 }, { years: 1.5 },
        { bankYears: 11 }, { interestOnlyYears: 11 }, { downPayment: 1010001 },
        { growth: -10 }, { growth: -11 }, { taxBenefit: 101 }
    ]) {
        assert.throws(() => calculate({ ...scenario, ...changes }));
    }
});

test('equity percentage uses the forecast property value, excluding purchase expenses', () => {
    const result = calculate(scenario);
    const first = result.months[0];
    const firstValue = 1000000 * (1 + 0.02 / 12);
    near(first.equity, firstValue - first.debt);
    near(first.equityPercent, first.equity / firstValue * 100);
    near(result.months[119].equityPercent, 100);
    const underwater = calculate({ ...scenario, purchaseExpenses: 100000, downPayment: 0 });
    assert.ok(underwater.months[0].equityPercent < 0);
    const defaultInputs = calculate({
        ...scenario, housePrice: 6100000, purchaseExpenses: 45000, downPayment: 800000
    });
    assert.equal(defaultInputs.purchaseAmount, 6145000);
    assert.equal(defaultInputs.mortgage, 4880000);
    assert.equal(defaultInputs.bank, 465000);
});

test('rent increases by 2% at each annual boundary, compounded', () => {
    const result = calculate(scenario);
    near(result.months[0].rent, 10000);
    near(result.months[11].rent, 10000);
    near(result.months[12].rent, 10200);
    near(result.months[23].rent, 10200);
    near(result.months[24].rent, 10404);
    near(calculate({ ...scenario, rent: 0 }).months[24].rent, 0);
});

test('one-time bank payment reduces later installments but preserves the original payoff term', () => {
    const baseline = calculate(scenario);
    const result = calculate({ ...scenario, extraPayments: [extra(1000, '2026-03', 'bank')] });
    near(result.months[0].debt, baseline.months[0].debt);
    near(result.months[1].bankInterest, baseline.months[1].bankInterest);
    near(result.months[1].extraPayment, 1000);
    near(result.months[1].debt, baseline.months[1].debt - 1000);
    near(result.months[2].bankInterest, baseline.months[2].bankInterest - 10);
    assert.ok(result.months[2].bankInterest + result.months[2].bankPrincipal
        < baseline.months[2].bankInterest + baseline.months[2].bankPrincipal);
    assert.ok(result.months[22].bankInterest > 0);
    near(result.months[24].bankInterest, 0);
    near(result.months[119].debt, 0);
    assert.ok(result.totalInterest < baseline.totalInterest);
});

test('boliglån extra payment recalculates both during and after interest-only', () => {
    const baseline = calculate(scenario);
    const interestOnly = calculate({ ...scenario, extraPayments: [extra(100000, '2026-02', 'mortgage')] });
    near(interestOnly.months[0].mortgageInterest, baseline.months[0].mortgageInterest);
    near(interestOnly.months[1].mortgageInterest, baseline.months[1].mortgageInterest - 500);
    assert.equal(interestOnly.months[11].mortgagePrincipal, 0);
    assert.ok(interestOnly.months[12].mortgageInterest + interestOnly.months[12].mortgagePrincipal
        < baseline.months[12].mortgageInterest + baseline.months[12].mortgagePrincipal);
    near(interestOnly.months[119].debt, 0);
    const duringRepayment = calculate({ ...scenario, extraPayments: [extra(100000, '2027-02', 'mortgage')] });
    near(duringRepayment.months[12].mortgagePrincipal, baseline.months[12].mortgagePrincipal);
    assert.ok(duringRepayment.months[13].mortgageInterest + duringRepayment.months[13].mortgagePrincipal
        < baseline.months[13].mortgageInterest + baseline.months[13].mortgagePrincipal);
    near(duringRepayment.months[119].debt, 0);
    const fullInterestOnly = calculate({
        ...scenario, interestOnlyYears: 10, extraPayments: [extra(100000, '2026-02', 'mortgage')]
    });
    near(fullInterestOnly.months[119].debt, 700000);
});

test('extra payment can pay a loan off but cannot exceed its remaining balance or forecast', () => {
    const zeroRate = { ...scenario, bankRate: 0 };
    const first = calculate(zeroRate).months[0];
    const payoff = calculate({
        ...zeroRate, extraPayments: [extra(10000 - first.bankPrincipal, '2026-02', 'bank')]
    });
    near(payoff.months[1].bankInterest + payoff.months[1].bankPrincipal, 0);
    for (const payment of [
        extra(10000, '2026-02', 'bank'),
        extra(1, '2028-02', 'bank'),
        extra(1, '2026-01', 'bank'),
        extra(1, '2036-02', 'bank'),
        extra(1, '2026-13', 'bank'),
        extra(1, '2026-02', 'invalid')
    ]) {
        assert.throws(() => calculate({ ...scenario, extraPayments: [payment] }), /extra.payment/i);
    }
    assert.doesNotThrow(() => calculate({ ...scenario, extraPayments: [extra(0, '', '')] }));
});

test('multiple payments combine by month and loan regardless of entry order', () => {
    const payments = [
        extra(500, '2026-03', 'bank'),
        extra(100000, '2026-03', 'mortgage'),
        extra(200, '2026-03', 'bank'),
        extra(300, '2026-04', 'bank')
    ];
    const result = calculate({ ...scenario, extraPayments: payments });
    const reordered = calculate({ ...scenario, extraPayments: [...payments].reverse() });
    const baseline = calculate(scenario);
    near(result.months[1].extraPayment, 100700);
    near(result.months[2].extraPayment, 300);
    near(result.months[1].debt, baseline.months[1].debt - 100700);
    near(result.months[2].debt, reordered.months[2].debt);
    assert.ok(result.totalInterest < baseline.totalInterest);
    near(result.months[119].debt, 0);
    assert.throws(() => calculate({
        ...scenario, extraPayments: [extra(6000, '2026-02', 'bank'), extra(4000, '2026-02', 'bank')]
    }), /bank loan.*2026-02.*balance/);
});

test('chart separates both loans and shows tax benefit below zero without reducing payments', () => {
    const elements = new Map();
    const values = { ...scenario };
    const form = {
        elements: { namedItem: name => ({ value: String(values[name]) }) },
        addEventListener() {},
        reset() {}
    };
    elements.set('simulatorForm', form);
    const rows = [];
    function makeRow() {
        const fields = {
            '[data-field="amount"]': { value: '0', focus() {} },
            '[data-field="month"]': { value: '2026-02' },
            '[data-field="loan"]': { value: 'bank' },
            '.simulator-remove-payment': { addEventListener(name, callback) { this[name] = callback; } }
        };
        return {
            querySelector: selector => fields[selector],
            remove() { rows.splice(rows.indexOf(this), 1); }
        };
    }
    elements.set('simulatorPayments', {
        querySelectorAll: () => rows,
        append: row => rows.push(row),
        replaceChildren: () => { rows.length = 0; }
    });
    elements.set('simulatorPaymentTemplate', {
        content: { firstElementChild: { cloneNode: () => makeRow() } }
    });
    const document = {
        getElementById(id) {
            if (!elements.has(id)) elements.set(id, {
                textContent: '', hidden: false,
                classList: { toggle() {} },
                setAttribute(name, value) { this[name] = value; },
                addEventListener(name, callback) { this[name] = callback; },
                focus() { this.focused = true; }
            });
            return elements.get(id);
        },
        createElement() { return { append() {} }; }
    };
    let chart;
    class Chart {
        constructor(canvas, config) { chart = config; }
        destroy() {}
    }
    const context = vm.createContext({ document, Chart, charts: {} });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'mortgage-simulator.js'), 'utf8'), context);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].querySelector('[data-field="amount"]').value, '150000');
    assert.equal(rows[0].querySelector('[data-field="month"]').value, '2026-06');
    assert.equal(rows[0].querySelector('[data-field="loan"]').value, 'bank');
    assert.equal(elements.get('simulatorFinancingPanel').hidden, false);
    assert.equal(elements.get('simulatorPaymentsPanel').hidden, true);
    assert.equal(elements.get('simulatorAddPayment').hidden, true);
    elements.get('simulatorRentTab').click();
    assert.equal(elements.get('simulatorFinancingPanel').hidden, true);
    assert.equal(elements.get('simulatorRentPanel').hidden, false);
    assert.equal(elements.get('simulatorRentTab')['aria-selected'], 'true');
    assert.equal(elements.get('simulatorFinancingTab').tabIndex, -1);
    let prevented = false;
    elements.get('simulatorRentTab').keydown({ key: 'ArrowRight', preventDefault() { prevented = true; } });
    assert.equal(prevented, true);
    assert.equal(elements.get('simulatorPaymentsPanel').hidden, false);
    assert.equal(elements.get('simulatorAddPayment').hidden, false);
    assert.equal(elements.get('simulatorPaymentsTab').focused, true);
    assert.equal(rows.length, 1);
    elements.get('simulatorPayments').replaceChildren();
    context.MortgageSimulatorUI.render();
    assert.equal(chart.data.labels[0], 'Feb 2026');
    assert.equal(chart.data.labels[1], 'Mar 2026');
    assert.equal(chart.data.labels[11], 'Jan 2027');
    assert.equal(chart.data.labels[12], 'Feb 2027');
    assert.equal(chart.data.labels[119], 'Jan 2036');
    assert.equal(chart.options.plugins.tooltip.callbacks.title([{ label: chart.data.labels[0] }]), 'Feb 2026');
    assert.deepEqual(Array.from(chart.data.datasets, dataset => dataset.label), [
        'Boliglån interest', 'Bank loan interest', 'Boliglån principal',
        'Bank loan principal', 'Estimated tax benefit', 'Rent (+2% / year)', 'Estimated equity',
        'Equity ownership'
    ]);
    const months = calculate(scenario).months;
    for (const month of [0, 12, 24]) {
        near(chart.data.datasets[0].data[month], months[month].mortgageInterest);
        near(chart.data.datasets[1].data[month], months[month].bankInterest);
        near(chart.data.datasets[2].data[month], months[month].mortgagePrincipal);
        near(chart.data.datasets[3].data[month], months[month].bankPrincipal);
        near(chart.data.datasets[4].data[month], -months[month].benefit);
    }
    near(chart.data.datasets[5].data[12], 10200);
    near(chart.data.datasets[7].data[12], months[12].equityPercent);
    assert.equal(chart.data.datasets[7].yAxisID, 'equityPercent');
    assert.equal(chart.options.scales.equityPercent.ticks.callback(25), '25%');
    assert.equal(chart.options.plugins.tooltip.callbacks.label({
        dataset: chart.data.datasets[7], parsed: { y: 12.3456 }
    }), 'Equity ownership: 12.35%');
    assert.equal(chart.options.scales.equity.ticks.callback(1500000), '1.5M');
    assert.equal(chart.options.scales.equity.ticks.callback(0), '0M');
    values.taxBenefit = 0;
    context.MortgageSimulatorUI.render();
    assert.equal(chart.data.datasets[4].data[0], 0);
    near(chart.data.datasets[0].data[0], months[0].mortgageInterest);
    near(chart.data.datasets[1].data[0], months[0].bankInterest);
    elements.get('simulatorAddPayment').click();
    assert.equal(rows.length, 1);
    rows[0].querySelector('[data-field="amount"]').value = '1000';
    rows[0].querySelector('[data-field="month"]').value = '2026-03';
    context.MortgageSimulatorUI.render();
    assert.equal(chart.data.datasets.length, 8);
    assert.ok(chart.data.datasets[1].data[2] < months[2].bankInterest);
    rows[0].querySelector('.simulator-remove-payment').click();
    assert.equal(rows.length, 0);
    near(chart.data.datasets[1].data[2], months[2].bankInterest);
    values.housePrice = 6100000;
    context.MortgageSimulatorUI.reset();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].querySelector('[data-field="amount"]').value, '150000');
    assert.equal(rows[0].querySelector('[data-field="month"]').value, '2026-06');
});
