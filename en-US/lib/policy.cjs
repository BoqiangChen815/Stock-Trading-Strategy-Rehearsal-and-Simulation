'use strict';
// Independent full-panel simulator policy. No REAL or brokerage unlocking route.
const SYMBOLS = Object.freeze(['SOXL', 'SOXS']);
const MAX_QUANTITY = 100000, MAX_NOTIONAL = 1000000, MAX_SYMBOLS = 8;
const MAX_ENABLED = false; // original max-buy-config.json is false; never silently activate
const TERMINAL = new Set(['FILLED_ALL', 'CANCELLED_ALL', 'CANCELLED_PART', 'FAILED', 'DISABLED', 'DELETED', 'SUBMIT_FAILED']);
const KNOWN_WORKING = new Set(['UNSUBMITTED','WAITING_SUBMIT','SUBMITTING','SUBMITTED','FILLED_PART','CANCELLING_PART','CANCELLING_ALL']);
const FINISHED = new Set(['FILLED', 'CANCELLED', 'REJECTED']);
const UNCERTAIN = new Set(['PREPARED', 'UNKNOWN', 'SETTLING']);
function fail(code, message, unknown = false) { return Object.assign(new Error(message), { code, unknown }); }
function exactFields(obj, fields) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj) || Object.keys(obj).some(k => !fields.includes(k))) throw fail('INVALID', 'Unsupported parameter. This version supports simulated trading only.');
}
function symbol(s) { if (typeof s !== 'string' || !/^[A-Z]{1,5}$/.test(s)) throw fail('SYMBOL', 'Enter a US symbol using 1–5 uppercase letters (A–Z).'); return s; }
function quantity(q) { if (!Number.isSafeInteger(q) || q < 1 || q > MAX_QUANTITY) throw fail('QUANTITY', 'Enter a whole number of shares from 1 to 100,000.'); return q; }
function price(value) {
  const scale = value >= 1 ? 100 : 10000;
  if (!Number.isFinite(value) || value <= 0 || value > 100000 || Math.abs(value * scale - Math.round(value * scale)) > 1e-6) throw fail('PRICE', 'Enter a positive price with up to 2 decimals at or above $1, or 4 below $1.');
  return value;
}
function ceilPrice(value) { const scale = value >= 1 ? 100 : 10000; return price(Math.ceil(value * scale - 1e-9) / scale); }
function risk(q, value) { quantity(q); price(value); if (q * value > MAX_NOTIONAL + 1e-7) throw fail('NOTIONAL', 'Each simulated order is limited to $1,000,000.'); }
function simAccount(a) {
  if (!a || a.environment !== 'SIMULATE' || a.market !== 'US' || a.status !== 'ACTIVE' || typeof a.accountId !== 'string' || !/^[1-9][0-9]{0,19}$/.test(a.accountId)) throw fail('ACCOUNT', 'Link a valid SIMULATE account. REAL accounts are blocked.');
  return a;
}
function fresh(at, now, maxAge, label) {
  if (!Number.isSafeInteger(at) || at > now + 2000 || now - at > maxAge) throw fail('STALE', `${label} is stale or dated in the future. Orders paused. Check OpenD and the system clock.`);
}
function snapshot(s, account, sym, now) {
  simAccount(account);
  if (!s || s.environment !== 'SIMULATE' || s.accountId !== account.accountId || s.symbol !== sym) throw fail('ACCOUNT', 'Position data returned for a different account, environment, or symbol.');
  fresh(s.observedAt, now, 15000, 'Position snapshot');
  if (!s.position || !Number.isSafeInteger(s.position.quantity) || s.position.quantity < 0 || !Number.isSafeInteger(s.position.canSellQuantity) || s.position.canSellQuantity < 0 || s.position.canSellQuantity > s.position.quantity || !Array.isArray(s.orders)) throw fail('POSITION', 'Cannot verify the position or open orders. Unknown quantities are never treated as zero. Short or fractional positions are unsupported.');
  for (const o of s.orders) validateOrder(o, sym);
  return s;
}
function validateOrder(o, sym) {
  if (!o || o.symbol !== sym || typeof o.orderId !== 'string' || !o.orderId || typeof o.status !== 'string' || !Number.isSafeInteger(o.quantity) || o.quantity <= 0 || !Number.isSafeInteger(o.filledQuantity) || o.filledQuantity < 0 || o.filledQuantity > o.quantity || !Number.isFinite(o.limit) || o.limit < 0) throw fail('ORDER_DATA', 'Missing broker order fields or unclear quantity. Review manually.');
  if (o.orderType !== undefined && !['LIMIT', 'MARKET'].includes(o.orderType)) throw fail('ORDER_DATA', 'Unknown broker order type.');
  if (o.filledAveragePrice !== undefined && o.filledAveragePrice !== null && (!Number.isFinite(o.filledAveragePrice) || o.filledAveragePrice <= 0)) throw fail('ORDER_DATA', 'Invalid average fill price.');
  if (o.status === 'FILLED_ALL' && o.filledQuantity !== o.quantity) throw fail('ORDER_DATA', 'Filled status conflicts with the fill quantity.');
  if (['CANCELLED_ALL', 'FAILED', 'DISABLED', 'DELETED', 'SUBMIT_FAILED'].includes(o.status) && o.filledQuantity !== 0) throw fail('ORDER_DATA', 'Final order status conflicts with the fill quantity.');
  if (o.status === 'CANCELLED_PART' && !(o.filledQuantity > 0 && o.filledQuantity < o.quantity)) throw fail('ORDER_DATA', 'Partial cancellation conflicts with the share count.');
  return o;
}
function working(orders) { return orders.filter(o => !TERMINAL.has(o.status)); }
const {session,etParts} = require('./us-session.cjs');
function regularHours(t) { return Number.isSafeInteger(t) && t>=0 && t<=8640000000000000 && session(t).rth; }
function quote(q, sym, now, requireRth = true) {
  if (!q || q.symbol !== sym || !Number.isFinite(q.price) || q.price <= 0) throw fail('QUOTE', 'Last trade unavailable.');
  fresh(q.observedAt, now, 15000, 'Quote reading'); fresh(q.tradeTime, now, 30000, 'Trade timestamp');
  // Quotes must already have happened. Do not apply the general clock tolerance
  // to a ticker, even when the engine is resuming after a brief IPC wait.
  if (!Number.isSafeInteger(now) || q.tradeTime > q.observedAt || q.observedAt > now) throw fail('STALE', 'Trade or quote timestamp is in the future. Quote ignored. Check the system clock.');
  if (requireRth && (![now,q.tradeTime,q.observedAt].every(regularHours) || !['MORNING','AFTERNOON'].includes(q.marketState) ||
      (q.marketStateAt!==undefined && (!regularHours(q.marketStateAt)||q.marketStateAt>q.observedAt||q.observedAt-q.marketStateAt>5000))))
    throw fail('SESSION', 'Regular hours only. Confirm the manual limit and account permissions separately for extended hours.');
  return q;
}
function matching(own, broker) {
  validateOrder(broker, own.symbol);
  if (own.session==='ETH'||own.manualEth!==undefined||own.extendedPhase!==undefined) {
    if (own.session!=='ETH'||own.manualEth!==true||!['PRE','POST'].includes(own.extendedPhase)||own.timeInForce!=='DAY'||own.orderType!=='LIMIT'||
        broker.session!=='ETH'||broker.timeInForce!=='DAY'||broker.orderType!=='LIMIT') throw fail('IDENTITY','Extended-hours session, time in force, or limit order type mismatch. Do not cancel or resend.');
  } else if (broker.session!=null && broker.session!=='RTH') throw fail('IDENTITY','The regular-hours order acknowledgment has the wrong session. Check the order.');
  const expectedType = own.orderType || 'LIMIT', actualType = broker.orderType || 'LIMIT';
  if ((own.orderId && broker.orderId !== own.orderId) || broker.clientId !== own.clientId || broker.side !== own.side || broker.quantity !== own.quantity || actualType !== expectedType || (expectedType === 'LIMIT' && Math.abs(broker.limit - own.limit) > 1e-7)) throw fail('IDENTITY', 'Order ID, reference, side, type, quantity, or limit mismatch. Cancellation and automatic resubmission blocked.');
  return broker;
}
function bars(b, sym, now) {
  if (!b || b.symbol !== sym || !Array.isArray(b.rows) || !b.rows.length || b.rows.length > 1000) throw fail('BARS', 'Missing bars or symbol mismatch.');
  fresh(b.observedAt, now, 5000, 'Bar snapshot');
  if (!regularHours(b.observedAt) || !regularHours(now) || b.observedAt>now) throw fail('BARS','Only regular-session minute bars are eligible.');
  let previous = -Infinity;
  for (const row of b.rows) {
    if (!Number.isSafeInteger(row.start) || row.start % 60000 || row.start <= previous || row.start > Math.floor(now / 60000) * 60000 || !['open', 'high', 'low', 'close'].every(k => Number.isFinite(row[k]) && row[k] > 0) || row.low > Math.min(row.open, row.close) || row.high < Math.max(row.open, row.close)) throw fail('BARS', 'Invalid bar sequence, minute timestamp, or OHLC values.');
    if (!regularHours(row.start)) throw fail('BARS','Regular-session strategies cannot use extended-hours bars.');
    if (row.complete === true && row.start + 60000 > now) throw fail('BARS', 'A bar still in progress cannot be marked closed.');
    previous = row.start;
  }
  if (now - b.rows.at(-1).start > 600000) throw fail('BARS', 'No new bar for over 10 minutes. Strategy inactive.');
  return b;
}
module.exports = { SYMBOLS, MAX_QUANTITY, MAX_NOTIONAL, MAX_SYMBOLS, MAX_ENABLED, TERMINAL, KNOWN_WORKING, FINISHED, UNCERTAIN, fail, exactFields, symbol, quantity, price, ceilPrice, risk, simAccount, fresh, snapshot, quote, bars, working, regularHours, etParts, validateOrder, matching };
