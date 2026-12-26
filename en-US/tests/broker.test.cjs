'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Engine } = require('../lib/engine.cjs');
const { Broker } = require('../src/broker.cjs');

const START = Date.parse('2026-12-15T15:00:00Z'); // Tuesday 10:00 ET, aligned to 3 and 5 min
const MIN = 60000;
const accountId = '10001';
const environment = 'SIMULATE';
const symbol = 'AAPL'; // must work in addition to Engine's two initial watch symbols
const bar = (start, close, complete = false) => ({ start, open: close, high: close, low: close, close, complete });
function setup(options = {}) {
  let clock = START, serial = 0;
  const now = () => clock;
  const broker = new Broker({ symbol, cash: 10000, now, ...options });
  const writes = [];
  const gateway = { request(op, args) {
    if (op === 'place' || op === 'cancel') writes.push({ op, ...structuredClone(args) });
    return broker.request(op, args);
  } };
  const store = { load: () => null, save() {} };
  const engine = new Engine({ gateway, store, now, newId: () => `test-${++serial}` });
  const frame = (ms, price, { tradeTime = START + ms, rows } = {}) => {
    clock = START + ms;
    rows ??= price === null ? [] : [bar(Math.floor(clock / MIN) * MIN, price)];
    broker.setFrame({ time: clock, tradeTime, price, rows });
  };
  frame(0, 100);
  const command = (action, args) => engine.command({ action, ...(action === 'cancel-order' ? {} : { symbol }), confirm: environment, ...args });
  const tick = async (...sample) => { frame(...sample); await engine.tick(); return engine.view(); };
  const sync = () => engine.command({ action: 'reconcile' });
  const ops = () => writes.map(w => w.op);
  return { broker, engine, frame, command, tick, sync, now, writes, ops };
}
async function exercise(options) {
  const lab = setup(options);
  await lab.engine.command({ action: 'watch', symbol });
  await lab.engine.command({ action: 'bind', accountId });
  await lab.engine.command({ action: 'enable', confirm: 'ENABLE_SIMULATE' });
  return lab;
}
const buy = { quantity: 4, chase: true };
const direct = { symbol, environment, accountId, clientId: 'local-1', orderType: 'LIMIT', side: 'BUY', quantity: 2, limit: 100, validUntil: START + 30000 };

test('Engine binding, empty watch positions, capacity, defensive copies and instance isolation', async () => {
  const { broker, engine, frame } = await exercise({ quantity: 5, cost: 99 });
  assert.equal(broker.accountId, accountId);
  assert.deepEqual((await engine.command({ action: 'accounts' })).accounts.map(a => a.accountId), [accountId]);
  const state = engine.view();
  assert.equal(state.error, null);
  assert.equal(state.data[symbol].quote.price, 100);
  assert.equal(state.data[symbol].bars.resolution, '1');
  assert.equal(state.data[symbol].snapshot.position.quantity, 5);
  assert.equal(state.data[symbol].snapshot.position.costPrice, 99);
  for (const s of ['SOXL', 'SOXS']) {
    assert.equal(state.data[s].snapshot.position.quantity, 0);
    assert.equal(state.data[s].snapshot.cashAvailable, 10000);
    assert.equal(state.data[s].quote, null);
    assert.equal(state.data[s].bars, null);
  }
  const cap = await engine.command({ action: 'capacity', symbol, limit: 100 });
  assert.equal(cap.maxCashBuy, 99);
  assert.equal(cap.maxEnabled, false);
  const rows = [bar(START, 91)];
  frame(1000, 91, { rows });
  rows[0].high = 1000;
  (await broker.request('bars', { symbol })).rows[0].high = 555;
  (await broker.request('quote', { symbol })).price = 1;
  assert.equal((await broker.request('bars', { symbol })).rows[0].high, 91);
  assert.equal((await broker.request('quote', { symbol })).price, 91);
  assert.equal(setup().broker.summary().quantity, 0);
});

test('normal: only later eligible prints, never candle extrema; limits, average cost, realized P/L', async () => {
  const { broker, engine, frame, command, sync, ops } = await exercise({ quantity: 2, cost: 80 });
  const [order] = (await command('buy', { quantity: 2, limit: 99 })).orders;
  assert.equal(order.status, 'WORKING');
  assert.equal((await sync()).data[symbol].snapshot.cashAvailable, 9802);
  const snapshot = await broker.request('snapshot', { symbol });
  snapshot.orders[0].limit = 1000;
  frame(100, 98, { tradeTime: START }); // even a changed price cannot recycle a print
  frame(1000, 100, { rows: [{ ...bar(START, 100), low: 50 }] });
  frame(2000, 98, { tradeTime: START + 500 }); // out of order
  frame(3000, null);
  assert.equal((await sync()).data[symbol].quote, null);
  await engine.tick();
  frame(4000, 98, { tradeTime: START + 5000 }); // future
  frame(40000, 98, { tradeTime: START + 5000 }); // stale
  assert.deepEqual(broker.summary(), { cash: 10000, quantity: 2, cost: 80, realized: 0, fills: [] });
  frame(41000, 99);
  frame(42000, 95);
  const fill = { time: START + 41000, side: 'BUY', quantity: 2, price: 99, orderId: order.orderId };
  assert.deepEqual(broker.summary(), { cash: 9802, quantity: 4, cost: 89.5, realized: 0, fills: [fill] });
  broker.summary().fills[0].price = 1;
  assert.equal((await sync()).orders[0].filledAveragePrice, 99);
  const sell = (await command('sell-all', { limit: 101 })).orders.at(-1);
  assert.equal((await sync()).data[symbol].snapshot.position.canSellQuantity, 0);
  frame(43000, 100.99);
  assert.equal(broker.summary().quantity, 4);
  frame(44000, 101);
  assert.equal((await sync()).orders[1].status, 'FILLED');
  assert.deepEqual(broker.summary(), { cash: 10206, quantity: 0, cost: 0, realized: 46, fills: [fill,
    { time: START + 44000, side: 'SELL', quantity: 4, price: 101, orderId: sell.orderId }] });
  await assert.rejects(command('sell-all'), { code: 'POSITION' });
  assert.deepEqual(ops(), ['place', 'place']);
});

test('same price at a newer tradeTime can fill; no backfilling a delayed pre-order print', async () => {
  const { frame, command, broker, sync } = await exercise();
  frame(5000, 100, { tradeTime: START + 2000 });
  await command('buy', { quantity: 1, limit: 100 });
  frame(6000, 100, { tradeTime: START + 3000 });
  frame(7000, 100, { tradeTime: START + 5000 });
  assert.equal(broker.summary().quantity, 0);
  frame(8000, 100, { tradeTime: START + 6000 });
  assert.equal((await sync()).orders[0].status, 'FILLED');
  assert.equal(broker.summary().fills[0].time, START + 8000);
});

test('local write guards: identity, simulation, clock, amount, duplicate ID and exact cancel', async () => {
  const { broker, frame, now } = setup({ cash: 201 });
  const place = changes => broker.request('place', { ...direct, ...changes });
  await assert.rejects(place(), { code: 'BIND' });
  await assert.rejects(broker.request('bind', { accountId: '10002' }), { code: 'ACCOUNT' });
  await broker.request('bind', { accountId });
  for (const changes of [{ environment: 'REAL' }, { accountId: '9' }, { symbol: 'SOXS' }, { manualEth: true },
    { validUntil: START }, { side: 'SELL' }, { quantity: 3 }, { quantity: 0 }, { quantity: 0.5 }, { limit: NaN }, { orderType: 'MARKET' }]) {
    await assert.rejects(place(changes), { unknown: false });
  }
  assert.throws(() => broker.setFrame({ time: now() + 1, price: 1, tradeTime: now() }), { code: 'CLOCK' });
  const { orderId, clientId } = await place();
  await assert.rejects(place({ clientId: 'dup' }), { code: 'WORKING' });
  const cancel = { environment, accountId, symbol, orderId, clientId };
  await assert.rejects(broker.request('cancel', { ...cancel, clientId: 'other' }), { code: 'IDENTITY' });
  await assert.rejects(broker.request('cancel', { ...cancel, orderId: 'other' }), { code: 'IDENTITY' });
  await broker.request('cancel', cancel);
  await assert.rejects(place(), { code: 'DUPLICATE' });
  await assert.rejects(place({ clientId: 'new', chaseGuard: { previousOrderId: orderId } }), { code: 'CHASE_PROOF' });
  frame(2000, 98);
  assert.equal(broker.summary().cash, 201);
  assert.equal((await broker.request('snapshot', { symbol })).orders[0].status, 'CANCELLED_ALL');
});

test('null/stale quote does not authorize a buy; the RTH DAY order cannot fill the next day', async () => {
  const { broker, engine, frame, command, sync, ops } = await exercise({ cash: 201 });
  frame(1000, null);
  await assert.rejects(command('buy', { quantity: 1 }), { code: 'QUOTE' });
  frame(40000, 100, { tradeTime: START });
  await assert.rejects(command('buy', { quantity: 1 }), { code: 'QUOTE' });
  frame(41000, 100);
  await assert.rejects(command('buy', { quantity: 3 }), { code: 'CASH' });
  await command('buy', { quantity: 2, limit: 100 });
  frame(6 * 60 * MIN, 98); // 16:00 ET
  await assert.rejects(broker.request('quote', { symbol }));
  await assert.rejects(command('buy', { quantity: 1 }), { code: 'SESSION' });
  frame(24 * 60 * MIN, 97);
  await engine.tick();
  assert.equal((await sync()).orders[0].status, 'CANCELLED');
  assert.deepEqual(ops(), ['place']);
  assert.equal(broker.summary().quantity, 0);
});

test('rest: Plan C needs zero-fill termination proof before replacing; cap ends chase', async () => {
  const { command, broker, tick, writes, ops, sync } = await exercise({ model: 'rest' });
  await command('buy', buy);
  const first = (await tick(5000, 100.10)).orders[0];
  assert.equal(first.status, 'CANCEL_REQUESTED');
  assert.equal(first.chase.phase, 'CANCELLING');
  assert.deepEqual(ops(), ['place', 'cancel']);
  const { orders: [old, next] } = await tick(6000, 100.11);
  assert.equal(old.status, 'CANCELLED');
  assert.equal(old.chase.phase, 'REPLACED');
  assert.equal(next.status, 'WORKING');
  assert.equal(next.chase.round, 1);
  assert.equal(next.limit, 100.42);
  assert.equal(writes[2].chaseGuard.previousOrderId, old.orderId);
  assert.notEqual(next.orderId, old.orderId);
  await tick(7000, 101.01);
  const final = (await sync()).orders[1];
  assert.equal(final.status, 'CANCELLED');
  assert.equal(final.chase.phase, 'STOPPED');
  assert.deepEqual(ops(), ['place', 'cancel', 'place', 'cancel']);
  assert.deepEqual(broker.summary().fills, []);
});

test('partial: single half fill, Plan C cancels remainder and never tops up', async () => {
  const { command, tick, broker, sync, ops } = await exercise({ model: 'partial' });
  await command('buy', { ...buy, quantity: 5, stopAfter: { price: 95 } });
  await tick(1000, 100.05);
  await tick(2000, 100.01);
  const partial = await sync();
  assert.equal(partial.orders[0].status, 'PARTIAL');
  assert.equal(partial.orders[0].filledQuantity, 2);
  assert.equal(partial.rules[symbol], undefined);
  await tick(5000, 100.1);
  const result = await sync();
  assert.equal(result.orders[0].status, 'CANCELLED');
  assert.equal(result.orders[0].chase.phase, 'STOPPED');
  assert.equal(result.data[symbol].snapshot.orders[0].status, 'CANCELLED_PART');
  assert.equal(result.rules[symbol].status, 'ARMED');
  await tick(40000, 100.2);
  assert.equal(broker.summary().fills.length, 1);
  assert.equal(broker.summary().cash, 9799.90);
  assert.deepEqual(ops(), ['place', 'cancel']);
});

test('partial sale: no shorting or repeated liquidation after cancellation', async () => {
  const { command, tick, broker, sync, ops } = await exercise({ model: 'partial', quantity: 5, cost: 100 });
  await command('set-stop', { price: 99 });
  await tick(1000, 98);
  await tick(2000, 97);
  const [partial] = (await sync()).orders;
  assert.equal(partial.status, 'PARTIAL');
  assert.equal(broker.summary().realized, -6);
  await command('cancel-order', { clientId: partial.clientId });
  assert.equal((await sync()).rules[symbol].status, 'NEEDS_REVIEW');
  await tick(42000, 96);
  assert.equal(broker.summary().quantity, 3);
  assert.deepEqual(ops(), ['place', 'cancel']);
});

for (const model of ['lost', 'cancel-lost']) {
  test(`${model}: UNKNOWN is sticky across reconcile/ticks; no repeat or replacement`, async () => {
    const { command, tick, sync, ops, broker } = await exercise({ model });
    await command('buy', buy);
    await tick(5000, 100.1);
    await tick(6000, 100.11);
    await tick(36000, 99);
    await tick(180000, 101);
    const result = await sync();
    assert.equal(result.blocked, true);
    assert.equal(result.orders[0].status, 'UNKNOWN');
    assert.equal(result.orders[0].chase.phase, 'STOPPED');
    await assert.rejects(command('buy', buy), { code: 'PENDING' });
    await assert.rejects(command('cancel-order', { clientId: result.orders[0].clientId }),
      { code: model === 'lost' ? 'ORDER' : 'CANCEL_PENDING' });
    await broker.request('bind', { accountId }); // only a new instance can clear the lock
    await assert.rejects(broker.request('place', direct), { code: 'UNKNOWN', unknown: true });
    assert.deepEqual(ops(), model === 'lost' ? ['place'] : ['place', 'cancel']);
    assert.deepEqual(broker.summary().fills, []);
  });
}

test('late-fill: cancellation ACK is not proof; observed execution prevents replacement', async () => {
  const { command, tick, broker, ops } = await exercise({ model: 'late-fill' });
  await command('buy', buy);
  await tick(1000, 100.02);
  assert.equal(broker.summary().quantity, 0);
  const first = (await tick(5000, 100.4)).orders[0]; // outside original limit, must not use 100.40
  assert.equal(first.status, 'CANCEL_REQUESTED');
  assert.deepEqual(broker.summary().fills, [{ time: START + 5000, price: 100.02, orderId: first.orderId, side: 'BUY', quantity: 4 }]);
  const settled = (await tick(6000, 100.5)).orders[0];
  assert.equal(settled.status, 'FILLED');
  assert.equal(settled.chase.phase, 'STOPPED');
  await tick(44000, 100.6);
  assert.deepEqual(ops(), ['place', 'cancel']);
});

test('late-fill does not invent a print when cancellation has no eligible trade', async () => {
  const { command, broker, sync } = await exercise({ model: 'late-fill' });
  const [order] = (await command('buy', buy)).orders;
  await command('cancel-order', { clientId: order.clientId });
  assert.equal((await sync()).orders[0].status, 'CANCELLED');
  assert.deepEqual(broker.summary().fills, []);
});

test('lost stop order: subsequent lower prices and repeated ticks cannot duplicate the sale', async () => {
  const { command, tick, broker, ops, sync } = await exercise({ model: 'lost', quantity: 3, cost: 99 });
  await command('set-stop', { price: 99 });
  await tick(1000, 98);
  await tick(16000, 97);
  await tick(60000, 96);
  const result = await sync();
  assert.equal(result.orders[0].status, 'UNKNOWN');
  assert.equal(result.rules[symbol].status, 'NEEDS_REVIEW');
  assert.equal(result.blocked, true);
  assert.equal(broker.summary().quantity, 3);
  assert.deepEqual(ops(), ['place']);
});

test('gap: no fill or continuation after losing the Plan C print', async () => {
  const { command, tick, broker, ops, sync } = await exercise({ model: 'rest' });
  await command('buy', buy);
  await tick(2000, null);
  await tick(35000, 100.10);
  const result = await sync();
  assert.equal(result.orders[0].status, 'CANCELLED');
  assert.equal(result.orders[0].chase.phase, 'STOPPED');
  assert.deepEqual(broker.summary().fills, []);
  assert.deepEqual(ops(), ['place', 'cancel']);
});

test('real breakout → actual fill → price stop → market exit, with no duplicate signals', async () => {
  const { command, tick, broker, sync, writes, ops } = await exercise();
  await command('set-breakout', { threshold: 100, quantity: 3, stopAfter: { price: 99 } });
  await tick(1000, 100);
  await tick(1500, 100);
  assert.deepEqual(ops(), []);
  const [entry] = (await tick(2000, 100.01)).orders;
  assert.equal(entry.reason, 'breakout');
  assert.equal(broker.summary().quantity, 0);
  await tick(3000, 100.02);
  assert.equal((await sync()).rules[symbol].status, 'ARMED');
  await tick(4000, 99);
  await tick(5000, null);
  assert.deepEqual(ops(), ['place']);
  const exit = (await tick(6000, 98.99)).orders[1];
  assert.equal(exit.reason, 'price');
  assert.equal(writes[1].orderType, 'MARKET');
  assert.equal(writes[1].quantity, 3);
  assert.equal(broker.summary().quantity, 3);
  await tick(7000, 98.5);
  await tick(8000, 98);
  assert.equal((await sync()).rules[symbol].status, 'COMPLETED');
  assert.equal(broker.summary().quantity, 0);
  assert.equal(broker.summary().realized, -4.56);
  assert.deepEqual(ops(), ['place', 'place']);
});

test('real trailing stop: only closed 1m bars trigger; executable print is still required', async () => {
  const { command, tick, broker, ops } = await exercise({ quantity: 3, cost: 98 });
  await command('set-stop', { trailingPercent: 2 });
  const rows = [bar(START, 100, true), bar(START + MIN, 97)];
  const state = await tick(MIN + 1000, 97, { rows });
  assert.equal(state.rules[symbol].trailing.high, 100);
  assert.deepEqual(ops(), []);
  rows[1].complete = true;
  const exit = (await tick(2 * MIN, 97.5, { rows })).orders[0];
  assert.equal(exit.reason, 'trailing');
  await tick(2 * MIN + 1000, null);
  assert.equal(broker.summary().quantity, 3);
  await tick(2 * MIN + 2000, 96);
  assert.equal(broker.summary().realized, -6);
  assert.deepEqual(ops(), ['place']);
});

for (const minutes of [3, 5]) {
  test(`real ${minutes}m lower-low: arm pivot, require two observations, recheck then fill`, async () => {
    const { command, tick, broker, ops } = await exercise({ quantity: 2, cost: 100 });
    const history = Array.from({ length: 3 * minutes }, (_, i) =>
      bar(START - (3 * minutes - i) * MIN, [100, 98, 99][Math.floor(i / minutes)], true));
    const sample = (ms, price) => tick(ms, price, { rows: [...history, bar(START, price)] });
    await command('set-stop', { lowerMinutes: minutes, buffer: 'none' });
    assert.equal((await sample(1000, 100)).rules[symbol].lower.armed.stop, 98);
    await sample(2000, 97.99);
    assert.deepEqual(ops(), []);
    const [exit] = (await sample(3000, 97.98)).orders;
    assert.equal(exit.reason, 'lower-low');
    await sample(4000, 97.95);
    assert.equal(broker.summary().quantity, 0);
    assert.deepEqual(ops(), ['place']);
  });
}
