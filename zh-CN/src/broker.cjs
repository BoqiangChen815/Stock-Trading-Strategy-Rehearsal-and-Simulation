'use strict';
// One exercise, one symbol. There is no transport, wall clock or persistent store.
const p = require('../lib/policy.cjs');
const chase = require('../lib/chase.cjs');
const { session, windowAt } = require('../lib/us-session.cjs');

const ACCOUNT = Object.freeze({ accountId: '10001', environment: 'SIMULATE', market: 'US', status: 'ACTIVE', marginPaper: false });
const MODELS = new Set(['normal', 'rest', 'partial', 'lost', 'cancel-lost', 'late-fill']);
const dollars = n => Number(n.toFixed(8)); // remove binary round-off in the teaching ledger
const nonnegative = n => Number.isFinite(n) && n >= 0 && n <= Number.MAX_SAFE_INTEGER;

class Broker {
  #symbol; #now; #model; #bound = false; #unknown = false;
  #cash; #quantity; #cost; #realized = 0; #fills = [];
  #frame = null; #lastPrint = null; #orders = []; #open = null;
  #submittedAt; #dayEnd; #late = null; #anchor; #round;

  constructor({ symbol, cash, quantity = 0, cost = 0, now, model = 'normal' }) {
    this.#symbol = p.symbol(symbol);
    if (!MODELS.has(model)) throw p.fail('MODEL', '未知的本地撮合模型。');
    if (typeof now !== 'function') throw p.fail('CLOCK', '须提供演练时钟。');
    if (!nonnegative(cash) || !nonnegative(cost) || !Number.isSafeInteger(quantity) || quantity < 0)
      throw p.fail('ACCOUNT', '演练现金、整股持仓或每股成本无效。');
    this.#model = model;
    this.#now = now;
    this.#cash = cash;
    this.#quantity = quantity;
    this.#cost = quantity ? cost : 0;
  }

  get accountId() { return ACCOUNT.accountId; }

  summary() {
    return { cash: this.#cash, quantity: this.#quantity, cost: this.#cost,
      realized: this.#realized, fills: structuredClone(this.#fills) };
  }

  // A decision made using a print cannot also be filled by that print. Reads
  // and repeated frames never execute orders; tradeTime is the print identity.
  setFrame({ time, tradeTime, price, rows = [] }) {
    if (!Number.isSafeInteger(time) || time !== this.#now() || time < (this.#frame?.time ?? 0) || time > 8640000000000000)
      throw p.fail('CLOCK', '行情时间须等于当前演练时钟且不能倒退。');
    const frame = { time, rows: structuredClone(rows), quote: null };
    this.#frame = frame;
    if (this.#open && !this.#unknown && time >= this.#dayEnd) this.#withdraw();
    if (!Number.isFinite(price) || price <= 0 || price > 100000 || !Number.isSafeInteger(tradeTime) ||
        tradeTime > time || time - tradeTime > 30000 || !p.regularHours(tradeTime) || !p.regularHours(time)) return;
    const prior = this.#lastPrint;
    if (prior && (tradeTime < prior.tradeTime || (tradeTime === prior.tradeTime && price !== prior.price))) return;
    frame.quote = { symbol: this.#symbol, source: 'lab', observedAt: time, tradeTime, price,
      marketStateAt: time, marketState: session(time).m < 720 ? 'MORNING' : 'AFTERNOON' };
    if (tradeTime === prior?.tradeTime) return;
    this.#lastPrint = frame.quote;
    const o = this.#open;
    if (!o || this.#unknown || tradeTime <= this.#submittedAt || o.filledQuantity !== 0) return;
    if (o.orderType === 'LIMIT' && (o.side === 'BUY' ? price > o.limit : price < o.limit)) return;
    switch (this.#model) {
      case 'normal': this.#fill(price, o.quantity, time); break;
      case 'partial':
        if (o.quantity >= 2) this.#fill(price, Math.floor(o.quantity / 2), time);
        break;
      case 'late-fill': this.#late = frame.quote; break; // reported at cancellation only
      // rest / cancel-lost wait for cancellation; lost remains unverifiable.
    }
  }

  #fill(price, quantity, time) {
    const o = this.#open;
    const amount = price * quantity;
    if (o.side === 'BUY') {
      if (amount > this.#cash || !Number.isSafeInteger(this.#quantity + quantity)) throw p.fail('CASH', '演练现金或持仓越界。');
      this.#cost = this.#quantity ? (this.#cost * this.#quantity + amount) / (this.#quantity + quantity) : price;
      this.#quantity += quantity;
      this.#cash = dollars(this.#cash - amount);
    } else {
      if (quantity > this.#quantity) throw p.fail('POSITION', '演练不可卖空。');
      this.#realized = dollars(this.#realized + (price - this.#cost) * quantity);
      this.#cash = dollars(this.#cash + amount);
      this.#quantity -= quantity;
      if (!this.#quantity) this.#cost = 0;
    }
    // Each model reports at most one execution per order, including partial.
    o.filledQuantity = quantity;
    o.filledAveragePrice = price;
    o.status = quantity === o.quantity ? 'FILLED_ALL' : 'FILLED_PART';
    if (o.status === 'FILLED_ALL') this.#open = null;
    this.#fills.push({ time, side: o.side, quantity, price, orderId: o.orderId });
  }

  #withdraw() {
    this.#open.status = this.#open.filledQuantity ? 'CANCELLED_PART' : 'CANCELLED_ALL';
    this.#open = null;
    this.#late = null;
  }

  #available() {
    const o = this.#open;
    const reserved = o?.side === 'BUY' ? (o.quantity - o.filledQuantity) * o.limit : 0;
    return dollars(this.#cash - reserved);
  }

  #snapshot(symbol, observedAt) {
    const selected = p.symbol(symbol) === this.#symbol;
    const quantity = selected ? this.#quantity : 0;
    const o = this.#open;
    const reserved = selected && o?.side === 'SELL' ? o.quantity - o.filledQuantity : 0;
    const accountOrders = structuredClone(this.#orders);
    return { ...ACCOUNT, symbol, observedAt, cashAvailable: this.#available(),
      position: { quantity, canSellQuantity: quantity - reserved, costPrice: selected ? this.#cost : 0 },
      orders: selected ? accountOrders : [], accountOrders };
  }

  #quote(now) {
    const q = this.#frame?.quote;
    if (!q) throw p.fail('QUOTE', '演练逐笔缺失、过期或不在虚拟正盘，暂停撮合。');
    return { ...p.quote(q, this.#symbol, now) };
  }

  #guardWrite(args, now) {
    if (args.environment !== ACCOUNT.environment || args.accountId !== this.accountId)
      throw p.fail('ACCOUNT', '只接受本地演练账户。');
    if (this.#unknown) throw p.fail('UNKNOWN', '本轮有未知回执，不可重发，请重置演练。', true);
    if (!p.regularHours(now) || this.#frame?.time !== now) throw p.fail('SESSION', '仅支持当前虚拟正盘样本。');
    if (!Number.isSafeInteger(args.validUntil) || args.validUntil <= now) throw p.fail('EXPIRY', '演练请求已失效。');
  }

  #guardReplacement(args, price) {
    const g = args.chaseGuard, old = this.#orders.at(-1);
    if (!g || old?.status !== 'CANCELLED_ALL' || old.filledQuantity !== 0 || old.side !== 'BUY' || args.side !== 'BUY' ||
        g.previousClientId !== old.clientId || g.previousOrderId !== old.orderId || g.previousLimit !== old.limit ||
        g.basePosition !== this.#quantity || args.quantity !== old.quantity || g.anchor !== this.#anchor ||
        g.round !== this.#round + 1 || g.round > chase.limits.chaseMaxRounds || g.cap !== chase.capAt(g.anchor) ||
        args.limit <= old.limit || args.limit !== chase.offer(price, g.cap))
      throw p.fail('CHASE_PROOF', '本地演练无法确认上笔零成交全撤、持仓或追价凭据。');
  }

  #place(args, now) {
    p.exactFields(args, ['environment', 'accountId', 'symbol', 'clientId', 'side', 'quantity', 'orderType', 'limit', 'referencePrice', 'validUntil', 'chaseGuard']);
    this.#guardWrite(args, now);
    const { symbol, clientId, side, quantity, orderType, limit = 0 } = args;
    if (typeof clientId !== 'string' || !/^[A-Za-z0-9_-]{1,32}$/.test(clientId) || this.#orders.some(o => o.clientId === clientId))
      throw p.fail('DUPLICATE', '演练指令号无效或重复。');
    if (this.#open) throw p.fail('WORKING', '演练仍有挂单，拒绝重复提交。');
    const { price } = this.#quote(now);
    if (!['BUY', 'SELL'].includes(side) || !(orderType === 'LIMIT' ||
        (orderType === 'MARKET' && side === 'SELL' && limit === 0 && args.referencePrice === price)))
      throw p.fail('ORDER', '演练只支持正盘限价买卖与市价卖出。');
    p.risk(quantity, orderType === 'MARKET' ? p.ceilPrice(price) : limit);
    if (side === 'BUY' && (this.#cash < limit * quantity + 1 || !Number.isSafeInteger(this.#quantity + quantity)))
      throw p.fail('CASH', '演练现金不足，不使用融资。');
    if (side === 'SELL' && quantity > this.#quantity) throw p.fail('POSITION', '演练可卖持仓不足。');
    if (args.chaseGuard !== undefined) this.#guardReplacement(args, price);
    if (this.#model === 'lost') {
      this.#unknown = true; // no evidence in later snapshots; absence is not rejection
      throw p.fail('LOST', '演练：首单回执丢失，结果未知，禁止重发。', true);
    }
    this.#anchor = args.chaseGuard?.anchor ?? price;
    this.#round = args.chaseGuard?.round ?? 0;
    this.#submittedAt = now;
    this.#dayEnd = windowAt(now).endsAt;
    this.#late = null;
    const orderId = `LAB-${this.#orders.length + 1}`;
    this.#open = { symbol, orderId, clientId, side, quantity, limit, orderType, session: 'RTH', timeInForce: 'DAY',
      status: 'SUBMITTED', filledQuantity: 0, filledAveragePrice: null };
    this.#orders.push(this.#open);
    return { orderId, clientId, session: 'RTH' };
  }

  #cancel(args, now) {
    p.exactFields(args, ['environment', 'accountId', 'symbol', 'clientId', 'orderId', 'validUntil']);
    this.#guardWrite({ validUntil: this.#dayEnd, ...args }, now); // manual cancellation has no deadline argument
    const o = this.#open;
    if (!o || args.orderId !== o.orderId || args.clientId !== o.clientId) throw p.fail('IDENTITY', '无法精确匹配本地挂单。');
    if (this.#model === 'cancel-lost') {
      this.#unknown = true;
      o.status = 'UNKNOWN';
      throw p.fail('CANCEL_LOST', '演练：撤单回执丢失，余量未知，禁止重挂。', true);
    }
    if (this.#model === 'late-fill' && this.#late && this.#frame.quote && now - this.#late.tradeTime <= 30000)
      this.#fill(this.#late.price, o.quantity, now);
    else this.#withdraw();
    return { orderId: o.orderId, clientId: o.clientId, session: 'RTH', cancelRequested: true };
  }

  async request(op, args = {}) {
    if (op === 'accounts') return { accounts: [{ ...ACCOUNT }] };
    if (op === 'bind') {
      p.exactFields(args, ['accountId']);
      if (args.accountId !== this.accountId) throw p.fail('ACCOUNT', '演练账户编号不符。');
      this.#bound = true;
      return { ...ACCOUNT };
    }
    const now = this.#now();
    if (op === 'snapshot' || op === 'snapshot-many' || op === 'place' || op === 'cancel' || op === 'capacity') {
      if (!this.#bound) throw p.fail('BIND', '尚未绑定演练账户。');
    }
    if (op === 'snapshot') return this.#snapshot(args.symbol, now);
    if (op === 'snapshot-many') {
      const { symbols } = args;
      if (!Array.isArray(symbols) || !symbols.length || symbols.length > p.MAX_SYMBOLS || new Set(symbols).size !== symbols.length)
        throw p.fail('SYMBOLS', '演练快照代码列表无效。');
      return { ...ACCOUNT, snapshots: Object.fromEntries(symbols.map(s => [s, this.#snapshot(s, now)])) };
    }
    const { symbol } = args;
    if (symbol !== this.#symbol) throw p.fail('SYMBOL', '本轮演练仅提供所选代码的行情和撮合。');
    switch (op) {
      case 'quote': return this.#quote(now);
      case 'bars': {
        const b = { symbol, source: 'lab', resolution: '1', observedAt: this.#frame?.time, rows: this.#frame?.rows };
        return structuredClone(p.bars(b, symbol, now));
      }
      case 'capacity': {
        const limit = p.price(args.limit);
        const budget = Math.max(0, this.#available() - 1);
        const maxCashBuy = this.#unknown ? 0 : Math.min(p.MAX_QUANTITY, Math.floor(Math.min(budget, p.MAX_NOTIONAL) * 10000 / Math.round(limit * 10000)));
        return { symbol, maxCashBuy, observedAt: now };
      }
      case 'place': return this.#place(args, now);
      case 'cancel': return this.#cancel(args, now);
      default: throw p.fail('OP', '演练不支持该操作。');
    }
  }
}

module.exports = { Broker };
