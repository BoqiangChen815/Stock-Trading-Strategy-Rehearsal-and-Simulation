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
  if (!obj || typeof obj !== 'object' || Array.isArray(obj) || Object.keys(obj).some(k => !fields.includes(k))) throw fail('INVALID', '不支持的参数；此版本只支持模拟交易。');
}
function symbol(s) { if (typeof s !== 'string' || !/^[A-Z]{1,5}$/.test(s)) throw fail('SYMBOL', '美股代码必须为1–5个大写英文字母。'); return s; }
function quantity(q) { if (!Number.isSafeInteger(q) || q < 1 || q > MAX_QUANTITY) throw fail('QUANTITY', '股数必须为1–100000的整数。'); return q; }
function price(value) {
  const scale = value >= 1 ? 100 : 10000;
  if (!Number.isFinite(value) || value <= 0 || value > 100000 || Math.abs(value * scale - Math.round(value * scale)) > 1e-6) throw fail('PRICE', '价格必须为正数；1美元以上最多2位小数，以下最多4位。');
  return value;
}
function ceilPrice(value) { const scale = value >= 1 ? 100 : 10000; return price(Math.ceil(value * scale - 1e-9) / scale); }
function risk(q, value) { quantity(q); price(value); if (q * value > MAX_NOTIONAL + 1e-7) throw fail('NOTIONAL', '每笔模拟订单金额不得超过1,000,000美元。'); }
function simAccount(a) {
  if (!a || a.environment !== 'SIMULATE' || a.market !== 'US' || a.status !== 'ACTIVE' || typeof a.accountId !== 'string' || !/^[1-9][0-9]{0,19}$/.test(a.accountId)) throw fail('ACCOUNT', '必须明确绑定有效的SIMULATE账户，禁止REAL。');
  return a;
}
function fresh(at, now, maxAge, label) {
  if (!Number.isSafeInteger(at) || at > now + 2000 || now - at > maxAge) throw fail('STALE', `${label}过期或时间在未来；停止提交，请检查OpenD和系统校时。`);
}
function snapshot(s, account, sym, now) {
  simAccount(account);
  if (!s || s.environment !== 'SIMULATE' || s.accountId !== account.accountId || s.symbol !== sym) throw fail('ACCOUNT', '持仓查询返回的账户、环境或标的不一致。');
  fresh(s.observedAt, now, 15000, '持仓');
  if (!s.position || !Number.isSafeInteger(s.position.quantity) || s.position.quantity < 0 || !Number.isSafeInteger(s.position.canSellQuantity) || s.position.canSellQuantity < 0 || s.position.canSellQuantity > s.position.quantity || !Array.isArray(s.orders)) throw fail('POSITION', '持仓或挂单不明确，不以零代替未知，也不处理空头/碎股。');
  for (const o of s.orders) validateOrder(o, sym);
  return s;
}
function validateOrder(o, sym) {
  if (!o || o.symbol !== sym || typeof o.orderId !== 'string' || !o.orderId || typeof o.status !== 'string' || !Number.isSafeInteger(o.quantity) || o.quantity <= 0 || !Number.isSafeInteger(o.filledQuantity) || o.filledQuantity < 0 || o.filledQuantity > o.quantity || !Number.isFinite(o.limit) || o.limit < 0) throw fail('ORDER_DATA', '券商订单字段缺失或数量不明确，需要人工核对。');
  if (o.orderType !== undefined && !['LIMIT', 'MARKET'].includes(o.orderType)) throw fail('ORDER_DATA', '券商订单种类不明确。');
  if (o.filledAveragePrice !== undefined && o.filledAveragePrice !== null && (!Number.isFinite(o.filledAveragePrice) || o.filledAveragePrice <= 0)) throw fail('ORDER_DATA', '累计成交均价无效。');
  if (o.status === 'FILLED_ALL' && o.filledQuantity !== o.quantity) throw fail('ORDER_DATA', '全部成交状态与成交股数不一致。');
  if (['CANCELLED_ALL', 'FAILED', 'DISABLED', 'DELETED', 'SUBMIT_FAILED'].includes(o.status) && o.filledQuantity !== 0) throw fail('ORDER_DATA', '订单终态与成交股数矛盾。');
  if (o.status === 'CANCELLED_PART' && !(o.filledQuantity > 0 && o.filledQuantity < o.quantity)) throw fail('ORDER_DATA', '部分撤单状态与股数不一致。');
  return o;
}
function working(orders) { return orders.filter(o => !TERMINAL.has(o.status)); }
const {session,etParts} = require('./us-session.cjs');
function regularHours(t) { return Number.isSafeInteger(t) && t>=0 && t<=8640000000000000 && session(t).rth; }
function quote(q, sym, now, requireRth = true) {
  if (!q || q.symbol !== sym || !Number.isFinite(q.price) || q.price <= 0) throw fail('QUOTE', '成交行情不可用。');
  fresh(q.observedAt, now, 15000, '行情读取'); fresh(q.tradeTime, now, 30000, '实际成交时间');
  // Quotes must already have happened. Do not apply the general clock tolerance
  // to a ticker, even when the engine is resuming after a brief IPC wait.
  if (!Number.isSafeInteger(now) || q.tradeTime > q.observedAt || q.observedAt > now) throw fail('STALE', '成交或行情读取时间在未来，已停止使用该行情；请检查本机时间同步。');
  if (requireRth && (![now,q.tradeTime,q.observedAt].every(regularHours) || !['MORNING','AFTERNOON'].includes(q.marketState) ||
      (q.marketStateAt!==undefined && (!regularHours(q.marketStateAt)||q.marketStateAt>q.observedAt||q.observedAt-q.marketStateAt>5000))))
    throw fail('SESSION', '该操作仅限正盘。盘前盘后须另行确认手动限价和账户权限。');
  return q;
}
function matching(own, broker) {
  validateOrder(broker, own.symbol);
  if (own.session==='ETH'||own.manualEth!==undefined||own.extendedPhase!==undefined) {
    if (own.session!=='ETH'||own.manualEth!==true||!['PRE','POST'].includes(own.extendedPhase)||own.timeInForce!=='DAY'||own.orderType!=='LIMIT'||
        broker.session!=='ETH'||broker.timeInForce!=='DAY'||broker.orderType!=='LIMIT') throw fail('IDENTITY','盘外委托的时段、有效期或限价身份不符，禁止撤单或重发。');
  } else if (broker.session!=null && broker.session!=='RTH') throw fail('IDENTITY','正盘订单的回报时段不符，请核对。');
  const expectedType = own.orderType || 'LIMIT', actualType = broker.orderType || 'LIMIT';
  if ((own.orderId && broker.orderId !== own.orderId) || broker.clientId !== own.clientId || broker.side !== own.side || broker.quantity !== own.quantity || actualType !== expectedType || (expectedType === 'LIMIT' && Math.abs(broker.limit - own.limit) > 1e-7)) throw fail('IDENTITY', '订单号、备注、方向、种类、股数或限价不一致，禁止撤单或自动重发。');
  return broker;
}
function bars(b, sym, now) {
  if (!b || b.symbol !== sym || !Array.isArray(b.rows) || !b.rows.length || b.rows.length > 1000) throw fail('BARS', 'K线缺失或标的不一致。');
  fresh(b.observedAt, now, 5000, 'K线快照');
  if (!regularHours(b.observedAt) || !regularHours(now) || b.observedAt>now) throw fail('BARS','仅可使用已读取的正盘分钟线。');
  let previous = -Infinity;
  for (const row of b.rows) {
    if (!Number.isSafeInteger(row.start) || row.start % 60000 || row.start <= previous || row.start > Math.floor(now / 60000) * 60000 || !['open', 'high', 'low', 'close'].every(k => Number.isFinite(row[k]) && row[k] > 0) || row.low > Math.min(row.open, row.close) || row.high < Math.max(row.open, row.close)) throw fail('BARS', 'K线顺序、分钟时间或OHLC不明确。');
    if (!regularHours(row.start)) throw fail('BARS','盘外分钟线不得进入正盘策略。');
    if (row.complete === true && row.start + 60000 > now) throw fail('BARS', '未收盘K线不能标为已收盘。');
    previous = row.start;
  }
  if (now - b.rows.at(-1).start > 600000) throw fail('BARS', 'K线超过10分钟未更新，策略当前不起作用。');
  return b;
}
module.exports = { SYMBOLS, MAX_QUANTITY, MAX_NOTIONAL, MAX_SYMBOLS, MAX_ENABLED, TERMINAL, KNOWN_WORKING, FINISHED, UNCERTAIN, fail, exactFields, symbol, quantity, price, ceilPrice, risk, simAccount, fresh, snapshot, quote, bars, working, regularHours, etParts, validateOrder, matching };
