'use strict';
const { randomUUID } = require('node:crypto');
const p = require('./policy.cjs');
const strategies = require('./strategy.cjs');
const clone = value => structuredClone(value);
const C = require('./chase.cjs');
const { phaseAt, manualPhase, verifyEth } = require('./extended.cjs');
const { windowAt } = require('./us-session.cjs');
const RTH_ACTIONS = new Set(['buy','sell-all','capacity','arm-stop','set-stop','set-breakout','set-buffer','resume-stop']);
const DISPLAY_PHASES = new Set(['PRE','POST','OVERNIGHT']);
const ETH_FIELDS = ['action','symbol','limit','extendedPhase','manualEth','confirm'];
const ETH_REASON = {BUY:'manual-eth-buy', SELL:'manual-eth-close'};
function ethLimit(limit) {
  p.price(limit);
  // The ETH capacity query can verify at most three decimals, even for
  // sub-dollar symbols. Never round an explicit user limit for a lookup.
  const scale=limit>=1?100:1000;
  if(Math.round(limit*scale)/scale!==limit)throw p.fail('PRICE','Enter an extended-hours limit with up to 2 decimals at or above $1, or 3 below $1.');
}
function checkEthRecord(o) {
  // Schema 2 RTH records have none of these markers. A partial ETH record must
  // never fall through to the old 30-second cancellation or chase machinery.
  if(!['manualEth','extendedPhase','session','timeInForce'].some(k=>Object.hasOwn(o,k))&&!Object.values(ETH_REASON).includes(o.reason))return;
  if(o.manualEth!==true||!['PRE','POST'].includes(o.extendedPhase)||o.session!=='ETH'||o.timeInForce!=='DAY'||
     o.orderType!=='LIMIT'||o.reason!==ETH_REASON[o.side]||manualPhase(o.createdAt)!==o.extendedPhase||
     o.chase!=null||o.ruleId!==null||o.stopAfter!==null||o.cancelAfter!==null||
     !Number.isFinite(o.referencePrice)||o.referencePrice<=0||o.side==='SELL'&&o.basePosition!==o.quantity)
    throw p.fail('STATE','The saved manual extended-hours limit order has inconsistent session, ID, or authorization data.');
  ethLimit(o.limit);p.risk(o.quantity,o.limit);
}
function accountMetadata(account) {
  if(!account)return null;
  const copy={...account};delete copy.marginPaper;return copy;
}
function validAck(ack,args,eth){
  if(!ack||typeof ack.orderId!=='string'||!ack.orderId.trim())return false;
  if(!eth)return ack.session==null||ack.session==='RTH';
  const expected={...args,timeInForce:'DAY'};
  return ack.session==='ETH'&&Object.keys(expected).every(k=>!Object.hasOwn(ack,k)||ack[k]===expected[k]);
}
function clearSignals(rule) {
  // An old trigger is not a new observation. Keep long-lived protection
  // settings and closed-bar history, but never carry pending sell evidence.
  delete rule.deferredTrigger;delete rule.lastSignal;delete rule.retryAfter;
  if(rule.kind==='breakout')rule.breakout={prev:null,lastTrade:0,sampledAt:null};
  if(rule.trailing){
    rule.trailing.retrying=false;rule.trailing.triggered=false;rule.trailing.missedBreach=null;
  }
}
const RULE_STATES = new Set(['ARMED','PAUSED','TRIGGERED','ORDER_PENDING','NEEDS_REVIEW','COMPLETED','EXPIRED']);
const ORDER_STATES = new Set(['PREPARED','UNKNOWN','WORKING','CANCEL_REQUESTED','PARTIAL','FILLED','CANCELLED','REJECTED','SETTLING']);
const COMMANDS = {
  accounts: [], bind: ['accountId'], watch: ['symbol'], refresh: [], reconcile: [], enable: ['confirm'], disable: [],
  buy: ['symbol','quantity','max','limit','stopAfter','expiresAt','chase','confirm'], 'sell-all': ['symbol','limit','confirm'],
  'cancel-order': ['clientId','confirm'], 'arm-stop': ['symbol','threshold','limit','confirm'],
  'set-stop': ['symbol','price','lowerMinutes','buffer','trailingPercent','limit','expiresAt','confirm'],
  'set-breakout': ['symbol','threshold','quantity','limit','stopAfter','expiresAt','chase','confirm'],
  'set-buffer': ['symbol','buffer','confirm'], 'cancel-stop': ['symbol','confirm'], 'resume-stop': ['symbol','chase','confirm'],
  capacity: ['symbol','limit'],
};
class Engine {
  constructor({ gateway, store, now = Date.now, newId = () => randomUUID().replaceAll('-', '') }) {
    this.gateway = gateway; this.store = store; this.now = now; this.newId = newId;
    this.queue = Promise.resolve(); this.bound = false; this.stopping = false; this.storageFault = false;
    this.closeEpoch = new Map(); this.lastSnapshotAttempt = -Infinity; this.disableEpoch = 0; this.orderReads = [];
    this.lastExtendedAttempt = -Infinity; this.lastHistoryAttempt = new Map();
    this.state = { environment:'SIMULATE', liveSupported:false, writesEnabled:false, startedAt:now(), updatedAt:now(),
      account:null, symbols:[...p.SYMBOLS], selectedSymbol:'SOXS', sessionId:randomUUID().replaceAll('-',''), sessionEnd:strategies.nextSessionEnd(now()),
      limits:{maxQuantity:p.MAX_QUANTITY,maxNotional:p.MAX_NOTIONAL,maxEnabled:p.MAX_ENABLED,...C.limits},
      data:{}, orders:[], rules:{}, preferences:{}, blocked:false, error:null, events:[] };
    const saved = store.load();
    if (saved) this._restore(saved);
    this._syncBlocked();
  }
  _restore(saved) {
    if (saved.environment !== 'SIMULATE' || saved.schema !== 2 || !Array.isArray(saved.orders) || !saved.rules || Array.isArray(saved.rules)) throw p.fail('STATE','Saved format or environment mismatch. This version cannot load older session data.');
    if (saved.account) p.simAccount(saved.account);
    if (saved.orders.length > 5000) throw p.fail('STATE','Order history exceeds capacity. Archive it for review and keep all unreconciled records.');
    if(!Number.isSafeInteger(saved.sessionEnd)||saved.sessionEnd<=0||saved.sessionEnd>strategies.nextSessionEnd(this.now())||strategies.nextSessionEnd(saved.sessionEnd-1)!==saved.sessionEnd)throw p.fail('STATE','The saved session has no valid Eastern time boundary. Cannot infer which rules apply.');
    const ids = new Set(),brokerIds=new Set();
    for (const own of saved.orders) {
      p.symbol(own.symbol); p.quantity(own.quantity); if(own.orderType==='MARKET'){if(!Number.isFinite(own.referencePrice)||own.referencePrice<=0)throw p.fail('STATE','Invalid reference price for market order risk checks.');}else p.price(own.limit);
      if (!['LIMIT','MARKET'].includes(own.orderType) || own.side === 'BUY' && own.orderType === 'MARKET' || !['BUY','SELL'].includes(own.side) || !ORDER_STATES.has(own.status) || typeof own.clientId !== 'string' || !/^[A-Za-z0-9_-]{1,32}$/.test(own.clientId) || ids.has(own.clientId) || !Number.isSafeInteger(own.basePosition) || own.basePosition < 0 || !Number.isSafeInteger(own.filledQuantity) || own.filledQuantity < 0 || own.filledQuantity > own.quantity || (own.orderId !== null && (typeof own.orderId !== 'string' || !own.orderId)) || !Number.isSafeInteger(own.createdAt)) throw p.fail('STATE','Incomplete order record. Order submission cannot resume.');
      if(own.createdAt<=0||own.createdAt>this.now()+2000||own.status==='FILLED'&&(own.filledQuantity!==own.quantity||!own.orderId)||own.status==='REJECTED'&&own.filledQuantity!==0||own.status==='CANCELLED'&&(!own.orderId||own.filledQuantity>=own.quantity)||own.side==='SELL'&&own.quantity>own.basePosition||own.orderId&&brokerIds.has(own.orderId))throw p.fail('STATE','Conflicting final status, fill quantity, or ID in the saved order.');
      ids.add(own.clientId);if(own.orderId)brokerIds.add(own.orderId);
      if (own.stopAfter) { const config={...own.stopAfter}; delete config.autoRollover; this._stopConfig(config, false); }
      checkEthRecord(own);
      C.restore(own);
      if (!p.FINISHED.has(own.status)) own.restored = true;
      if (own.status === 'PREPARED') { own.status = 'UNKNOWN'; own.message = 'The previous session ended during submission. Do not resend. Reconcile this exact order first.'; }
    }
    if ((saved.orders.length || Object.keys(saved.rules).length) && !saved.account) throw p.fail('STATE','Saved orders or rules have no linked simulated account.');
    this.state.account = accountMetadata(saved.account); this.state.orders = saved.orders;
    const symbols = saved.symbols || [...p.SYMBOLS];
    if (!Array.isArray(symbols) || !symbols.length || symbols.length > p.MAX_SYMBOLS || new Set(symbols).size !== symbols.length) throw p.fail('STATE','Invalid saved watchlist.');
    symbols.forEach(p.symbol); this.state.symbols = symbols;
    if(saved.orders.some(o=>!symbols.includes(o.symbol)))throw p.fail('STATE','An order symbol is missing from the watchlist. Cannot restore without quotes.');
    this.state.selectedSymbol = symbols.includes(saved.selectedSymbol) ? saved.selectedSymbol : symbols[0];
    for (const [sym, rule] of Object.entries(saved.rules)) {
      p.symbol(sym);
      if (rule.symbol !== sym || !RULE_STATES.has(rule.status) || !['stop','breakout'].includes(rule.kind) || typeof rule.id !== 'string' || !rule.id || !Number.isSafeInteger(rule.createdAt) || !Number.isSafeInteger(rule.expiresAt)) throw p.fail('STATE','Invalid fields in the saved rule.');
      if(!symbols.includes(sym)||!/^[A-Za-z0-9_-]{1,32}$/.test(rule.id)||ids.has(rule.id))throw p.fail('STATE','The saved rule has a missing or duplicate symbol or ID.');ids.add(rule.id);
      strategies.validateRule(rule, this.now());
      if(rule.chase!==undefined&&(typeof rule.chase!=='boolean'||rule.kind!=='breakout'||rule.chase&&rule.limit!=null))throw p.fail('STATE','Invalid chase authorization for a breakout buy.');
      const pending = this.pending().some(o => o.symbol === sym && o.side === 'SELL');
      const terminal = ['COMPLETED','EXPIRED'].includes(rule.status);
      const restoredRule=rule.kind==='stop'?strategies.resetTransientStop(rule,this.now(),{newSession:saved.sessionEnd<=this.now()}):rule;
      if(!terminal&&!this.pending(sym).length)clearSignals(restoredRule);
      this.state.rules[sym] = { ...restoredRule, restored:true, status:terminal ? rule.status : pending ? 'ORDER_PENDING' : 'PAUSED',
        message:terminal ? rule.message : 'Paused after restart. Relink the same simulated account, reconcile orders, then resume the rule manually.' };
    }
    this.state.preferences = saved.preferences && typeof saved.preferences === 'object' && !Array.isArray(saved.preferences) ? saved.preferences : {};
    this._event('restart','Loaded separate saved data. Trading and rules remain disabled. Existing broker orders remain open.');
  }
  pending(sym = null) { return this.state.orders.filter(o => (!p.FINISHED.has(o.status)||C.active(o)) && (!sym || o.symbol === sym)); }
  uncertain() { return this.pending().filter(o => p.UNCERTAIN.has(o.status)); }
  _syncBlocked() { this.state.blocked = this.storageFault || this.uncertain().length > 0; }
  view() {
    this._syncBlocked();
    const state=clone({...this.state,bound:this.bound});
    this._clearOutsideWindow(state);
    return state;
  }
  _event(type,message) { this.state.events.push({at:this.now(),type,message}); this.state.events = this.state.events.slice(-150); this.state.updatedAt = this.now(); }
  _persist() {
    try { this.store.save({schema:2,environment:'SIMULATE',account:accountMetadata(this.state.account),symbols:this.state.symbols,selectedSymbol:this.state.selectedSymbol,orders:this.state.orders,rules:this.state.rules,preferences:this.state.preferences,sessionEnd:this.state.sessionEnd}); }
    catch(e) { this.storageFault = true; this.state.writesEnabled = false; this.state.error = e.message; this._syncBlocked(); throw e; }
  }
  _serial(fn) { const result = this.queue.then(fn); this.queue = result.catch(() => {}); return result; }
  _requireBound() { if (!this.bound || !this.state.account) throw p.fail('BIND','Load and link a simulated account first.'); p.simAccount(this.state.account); }
  _requireWrite() { this._requireBound(); if (this.stopping || this.storageFault || !this.state.writesEnabled) throw p.fail('READ_ONLY','Read-only or paused. Enable simulated orders for this session.'); }
  _confirm(c) { if(c.confirm !== 'SIMULATE') throw p.fail('CONFIRM','Confirm that this is a simulated action.'); }
  _guardPending(sym,side,previous=null) {
    if(this.uncertain().length) throw p.fail('PENDING','An order has an unknown outcome or needs reconciliation. Do not submit again.');
    if(this.pending(sym).some(o=>o!==previous) || side === 'BUY' && this.pending().some(o=>o!==previous&&o.side==='BUY')) throw p.fail('PENDING','An order for this symbol or another buy is pending. Reconcile or cancel it first.');
  }
  _frozen(sym) { const r=this.state.rules[sym]; if(r && ['TRIGGERED','ORDER_PENDING','NEEDS_REVIEW'].includes(r.status)) throw p.fail('RULE_REVIEW','Review this rule before selling again. Reconcile the order, then resume or cancel the rule.'); }
  _id() { const id=this.newId(); if(typeof id!=='string'||!/^[A-Za-z0-9_-]{1,32}$/.test(id)||this.state.orders.some(o=>o.clientId===id)||Object.values(this.state.rules).some(r=>r.id===id)) throw p.fail('DUPLICATE','Duplicate or invalid instruction ID. No order sent.'); return id; }
  _expiry(value) { if(value===undefined) return this.state.sessionEnd; if(!Number.isSafeInteger(value)||value<=this.now()) throw p.fail('EXPIRY','Rule expiration must be in the future.'); return Math.min(value,this.state.sessionEnd); }
  _stopConfig(input,checkExpiry=true) {
    p.exactFields(input,['price','threshold','lowerMinutes','buffer','trailingPercent','expiresAt','limit']);
    const config={...input};
    if(config.threshold!==undefined) { if(config.price!==undefined) throw p.fail('RULE','Price specified twice.'); config.price=config.threshold; delete config.threshold; }
    if(config.price!==undefined) p.price(config.price);
    if(config.limit!==undefined && config.limit!==null) p.price(config.limit);
    if(config.lowerMinutes!==undefined && ![3,5].includes(config.lowerMinutes)) throw p.fail('RULE','Lower-low stops support only 3- or 5-minute bars.');
    if(config.buffer!==undefined && !['atr','none'].includes(config.buffer)) throw p.fail('RULE','Unknown lower-low buffer method.');
    if(config.trailingPercent!==undefined && (!Number.isFinite(config.trailingPercent)||config.trailingPercent<=0||config.trailingPercent>=100)) throw p.fail('RULE','Trailing percentage must be greater than 0 and less than 100.');
    if(config.price===undefined && config.lowerMinutes===undefined && config.trailingPercent===undefined) throw p.fail('RULE','Specify at least one stop.');
    if(checkExpiry) config.expiresAt=this._expiry(config.expiresAt);
    return config;
  }
  _watch(sym) { p.symbol(sym); if(!this.state.symbols.includes(sym)) { if(this.state.symbols.length>=p.MAX_SYMBOLS) throw p.fail('SYMBOLS','Watch up to 8 symbols at once. Switching views preserves existing stops.'); this.state.symbols.push(sym); } this.state.selectedSymbol=sym; }
  _requireRth() {
    if(phaseAt(this.now())!=='RTH')throw p.fail('SESSION','Regular US hours only. Confirm manual limit orders separately in premarket or after-hours trading.');
  }
  _guardEth(symbol,phase,prepared=null) {
    this._requireWrite();
    if(!['PRE','POST'].includes(phase)||manualPhase(this.now())!==phase)throw p.fail('SESSION','Outside the confirmed premarket or after-hours session.');
    if(this.state.account.marginPaper!==true)throw p.fail('ACCOUNT','The simulated margin account has not been verified.');
    if(this.state.selectedSymbol!==symbol||!this.state.symbols.includes(symbol))throw p.fail('SYMBOL','Extended-hours limit orders are restricted to the selected symbol.');
    if(this.pending().some(o=>o!==prepared))throw p.fail('PENDING','Resolve pending orders across the account before submitting an extended-hours limit order.');
    const rule=this.state.rules[symbol];
    if(rule&&!['COMPLETED','EXPIRED'].includes(rule.status))throw p.fail('RULE','An active, paused, or unreviewed rule blocks manual extended-hours orders for this symbol.');
  }
  async command(c) {
    if(!c||typeof c.action!=='string'||!Object.hasOwn(COMMANDS,c.action)) throw p.fail('ACTION','Unsupported action. No live trading, account unlocking, or web order entry is available.');
    const eth=Object.hasOwn(c,'manualEth')||Object.hasOwn(c,'extendedPhase');
    const fields=eth?(c.action==='buy'?[...ETH_FIELDS,'quantity']:ETH_FIELDS):['action',...COMMANDS[c.action]];
    p.exactFields(c,fields);
    // Freeze the meaning at ingress, before priority-close side effects or a
    // queue delay. Neither route is allowed to switch sessions implicitly.
    c=clone(c);
    const receivedAt=this.now();
    const guardNight=at=>{
      if(['enable','cancel-stop','cancel-order'].includes(c.action)&&phaseAt(at)==='OVERNIGHT')
        throw p.fail('SESSION','Overnight, you can only view, reconcile, or pause. You cannot enable trading or cancel rules or orders.');
    };
    guardNight(receivedAt);
    if(eth){
      if(!['buy','sell-all'].includes(c.action)||c.manualEth!==true||!fields.every(k=>Object.hasOwn(c,k)))throw p.fail('INVALID','Extended hours require a confirmed manual limit order to buy or sell the entire position.');
      this._confirm(c);p.symbol(c.symbol);ethLimit(c.limit);
      if(c.action==='buy')p.risk(c.quantity,c.limit);
      this._guardEth(c.symbol,c.extendedPhase);
    }else if(RTH_ACTIONS.has(c.action))this._requireRth();
    // Pausing wins over an asynchronous buy preflight already in progress. This
    // never claims that an SDK invocation already made has been cancelled.
    const commandBuyEpoch=c.action==='buy'?(this.closeEpoch.get(c.symbol)||0):null;
    const commandEnableEpoch=this.disableEpoch;
    if(c.chase!==undefined&&(c.chase!==true||c.limit!==undefined||c.max!==undefined))throw p.fail('CHASE','Chasing requires explicit authorization for a standard buy with the limit left blank.');
    let stoppedOrder;
    if(c.action==='cancel-order'){
      this._confirm(c);this._requireWrite();
      const selected=this.state.orders.find(o=>o.clientId===c.clientId);
      if(selected?.chase){
        stoppedOrder=this.pending().find(o=>C.active(o)&&o.chase.rootId===selected.chase.rootId);
        if(stoppedOrder)this._endChase(stoppedOrder,'User requested cancellation.');
      }
    }
    if(c.action==='disable') { this.state.writesEnabled=false; this.disableEpoch++; this._endAll(null,'Order submission paused.'); }
    if(!eth&&c.action==='sell-all') { this._confirm(c); p.symbol(c.symbol); this._requireWrite(); if(c.limit!==undefined)p.price(c.limit); this.closeEpoch.set(c.symbol,(this.closeEpoch.get(c.symbol)||0)+1); this._endAll(c.symbol,'Sell All takes priority.'); }
    return this._serial(async()=>{
      try {
        if(this.stopping) throw p.fail('STOPPING','The app is closing.');
        guardNight(this.now());
        if(c.action==='accounts') { const data=await this.gateway.request('accounts'); if(!data||!Array.isArray(data.accounts)) throw p.fail('ACCOUNT','Invalid simulated account list.'); for(const a of data.accounts){p.simAccount(a);if(a.market!=='US'||a.status!=='ACTIVE')throw p.fail('ACCOUNT','This is not an active US simulated account.');} return data; }
        if(c.action==='watch') { this._watch(c.symbol); this._persist(); if(this.bound){await this._readMarket(c.symbol);await this._readSnapshot(c.symbol);await this._reconcile();} return this.view(); }
        if(c.action==='bind') {
          if(this.state.account && c.accountId!==this.state.account.accountId && (this.state.orders.length||Object.keys(this.state.rules).length)) throw p.fail('ACCOUNT','Cannot replace an account with saved orders or rules.');
          if(this.state.writesEnabled) throw p.fail('READ_ONLY','Pause order submission before linking an account.');
          const a=p.simAccount(await this.gateway.request('bind',{accountId:c.accountId})); if(a.accountId!==c.accountId)throw p.fail('ACCOUNT','The linked account does not match the selected account.');
          this.state.account=a; this.bound=true; this.state.data={}; this._persist(); this._event('bound','Simulated account linked in read-only mode.'); await this._refresh(true); return this.view();
        }
        this._requireBound();
        if(c.action==='enable') {
          if(c.confirm!=='ENABLE_SIMULATE'||this.storageFault)throw p.fail('CONFIRM','Confirm that you want to enable simulated orders.');
          const confirmed=p.simAccount(await this.gateway.request('bind',{accountId:this.state.account.accountId})); if(confirmed.accountId!==this.state.account.accountId)throw p.fail('ACCOUNT','The account changed before trading could be enabled.');
          guardNight(this.now());
          if(commandEnableEpoch!==this.disableEpoch)throw p.fail('SUPERSEDED','A later pause request overrode the request to enable trading.');
          if(this.stopping||this.storageFault)throw p.fail('READ_ONLY','Cannot enable trading while the app is closing or storage is unavailable.');
          this.state.account={...confirmed,marginPaper:this.state.account.marginPaper===true&&confirmed.marginPaper===true};
          this.state.writesEnabled=true; this._event('enabled','Simulated orders enabled for this session. Resume paused rules manually.');return this.view();
        }
        if(c.action==='disable') { for(const r of Object.values(this.state.rules))if(r.status==='ARMED'){r.status='PAUSED';r.message='Simulated orders paused. Local rules cannot place orders.';}this._event('disabled','New orders paused. Existing broker orders remain open.');this._persist();return this.view(); }
        if(['refresh','reconcile'].includes(c.action)) {await this._refresh(true);return this.view();}
        const sym=c.symbol===undefined?null:p.symbol(c.symbol);
        if(eth){
          if(commandEnableEpoch!==this.disableEpoch)throw p.fail('SUPERSEDED','A pause request overrode the extended-hours request.');
          await this._submitEth(c,receivedAt);return this.view();
        }
        if(RTH_ACTIONS.has(c.action)){
          this._requireRth();
          if(this.now()<receivedAt||this.now()>=windowAt(receivedAt).endsAt)throw p.fail('SESSION','The regular session has changed.');
        }
        if(sym&&!this.state.symbols.includes(sym))this._watch(sym);
        if(c.action==='capacity') {p.price(c.limit);const data=await this._orderRead('capacity',{symbol:sym,limit:c.limit,orderType:'LIMIT'});return {...data,maxEnabled:p.MAX_ENABLED};}
        this._confirm(c);
        if(c.action==='cancel-stop') {
          const r=this.state.rules[sym];if(!r)throw p.fail('RULE','No such local rule.');
          if(this.pending(sym).length)throw p.fail('PENDING','Order pending for this symbol. Cancel the remaining quantity on your own order and reconcile it first. Removing a rule leaves broker orders and pending post-buy instructions in place.');
          delete this.state.rules[sym];this._event('rule-cancelled',`${sym} · Removed all local stops and breakout rules. Existing broker orders are unchanged.`);this._persist();return this.view();
        }
        this._requireWrite();
        if(c.action==='cancel-order'){
          if(stoppedOrder){
            this._persist();
            if(stoppedOrder.clientId!==c.clientId)throw p.fail('CHANGED','Chase stopped. The order ID changed. No other order was canceled. Check the latest order.');
            if(stoppedOrder.cancelAttempted||p.FINISHED.has(stoppedOrder.status))return this.view();
          }
          await this._cancel(c.clientId,false,null,true);return this.view();
        }
        if(c.action==='set-buffer'){
          if(!['atr','none'].includes(c.buffer))throw p.fail('RULE','Unknown lower-low buffer.');
          const r=this.state.rules[sym];if(r?.kind==='stop'&&r.lowerMinutes){this._guardPending(sym,'SELL');this._frozen(sym);this.state.rules[sym]=strategies.modifyStop(r,{buffer:c.buffer},this.now());}
          this.state.preferences[sym]={...(this.state.preferences[sym]||{}),buffer:c.buffer};this._persist();return this.view();
        }
        if(['set-stop','arm-stop','resume-stop','set-breakout'].includes(c.action)){await this._ruleCommand(c,sym);return this.view();}
        if(c.action==='buy') {
          if(commandBuyEpoch!==(this.closeEpoch.get(sym)||0))throw p.fail('SUPERSEDED','A later Sell All request overrode this queued buy. This buy cannot reopen the position.');
          this._frozen(sym);const r=this.state.rules[sym];
          if(r&&!['COMPLETED','EXPIRED'].includes(r.status)&&(r.kind!=='stop'||r.status!=='ARMED'))throw p.fail('RULE','Adding shares requires an active stop. Resume or cancel paused rules first.');
          if(r?.status==='ARMED'&&c.stopAfter)throw p.fail('RULE','Adding shares retains the existing combined stop. You cannot replace the post-buy rule at the same time.');
          if(c.max!==undefined&&c.max!==true)throw p.fail('MAX','Set Max to true or omit it.');
          if(c.max&&!p.MAX_ENABLED)throw p.fail('MAX_DISABLED','Max remains disabled by default, as in the original version. Automatic maximum sizing is off.');
          let stopAfter=c.stopAfter?this._stopConfig(c.stopAfter):null;
          if(stopAfter)stopAfter.autoRollover=c.stopAfter.expiresAt===undefined;
          await this._submit({symbol:sym,side:'BUY',quantity:c.quantity,limit:c.limit,max:c.max===true,chase:c.chase===true,stopAfter,expiresAt:c.expiresAt,reason:r?.status==='ARMED'?'addon':'manual-buy'});
        } else if(c.action==='sell-all'){
          // Do not let a waiting breakout re-open the symbol after a close,
          // even if the close subsequently discovers an already flat account.
          const waiting=this.state.rules[sym];
          if(waiting?.kind==='breakout'&&waiting.status==='ARMED'){
            waiting.status='PAUSED';waiting.message='Sell All takes priority. Breakout buy paused.';this._persist();
          }
          const pendingBuy=this.pending(sym).find(o=>o.side==='BUY'&&o.chase);
          if(pendingBuy){
            this._persist();
            if(!pendingBuy.cancelAttempted&&!pendingBuy.restored&&['WORKING','PARTIAL'].includes(pendingBuy.status))await this._cancel(pendingBuy.clientId);
            throw p.fail('PENDING','Chase stopped. Check the remaining buy quantity, fills, and position before confirming Sell All. No sell order sent.');
          }
          this._frozen(sym);await this._submit({symbol:sym,side:'SELL',limit:c.limit,reason:'manual-close'});}
        return this.view();
      }catch(e){this.state.error=e.message;this._event('error',e.message);throw e;}
    });
  }
  async _ruleCommand(c,sym) {
    this._guardPending(sym,'SELL');if(c.action!=='resume-stop')this._frozen(sym);
    const current=this.state.rules[sym]; const snapshot=await this._readSnapshot(sym);this._requireWrite();this._requireRth();
    if(p.working(snapshot.orders).length)throw p.fail('WORKING','Open broker orders block changes to stops and breakout rules.');
    if(c.action==='resume-stop') {
      if(!current||!['PAUSED','NEEDS_REVIEW'].includes(current.status))throw p.fail('RULE','Only paused rules or rules awaiting review can be resumed.');
      if(current.expiresAt<=this.now())throw p.fail('EXPIRY','This rule expired. Set a new rule.');
      if((current.chase===true)!==(c.chase===true))throw p.fail('CHASE','Authorization differs from the original rule. Confirm the capped chase again.');
      strategies.validateRule(current,this.now());current.status='ARMED';current.restored=false;current.message='Reviewed and resumed by the user. Monitoring requires the app to stay open and receive valid quotes.';current.updatedAt=this.now();this._persist();return;
    }
    if(c.action==='set-breakout') {
      if(current&&!['COMPLETED','EXPIRED'].includes(current.status))throw p.fail('RULE','Cancel the existing rule before setting a breakout buy.');
      p.price(c.threshold);p.quantity(c.quantity);if(c.limit!==undefined){p.price(c.limit);if(c.limit<c.threshold)throw p.fail('LIMIT','The buy limit cannot be below the breakout price.');}
      const stopAfter=c.stopAfter?this._stopConfig(c.stopAfter):null;
      if(stopAfter)stopAfter.autoRollover=c.stopAfter.expiresAt===undefined;
      if(stopAfter?.price>=c.threshold)throw p.fail('RULE','The post-buy stop must be below the breakout price.');
      const r=strategies.createBreakout({symbol:sym,threshold:c.threshold,quantity:c.quantity,expiresAt:this._expiry(c.expiresAt)},this.now());
      Object.assign(r,{id:this._id(),kind:'breakout',status:'ARMED',chase:c.chase===true,limit:c.limit??null,stopAfter,autoRollover:false,message:'Waiting for a fresh trade to cross from at or below the trigger to strictly above it. Old prices cannot trigger a buy.'});this.state.rules[sym]=r;
    } else {
      if(current?.kind==='breakout'&&!['COMPLETED','EXPIRED'].includes(current.status))throw p.fail('RULE','Cancel the existing breakout rule before replacing it.');
      const patch=c.action==='arm-stop'?{price:c.threshold,limit:c.limit}:Object.fromEntries(Object.entries(c).filter(([k])=>!['action','symbol','confirm'].includes(k)));
      const config=this._stopConfig(patch);if(config.limit!=null&&config.price!=null&&config.limit>config.price)throw p.fail('LIMIT','The sell limit cannot exceed the stop trigger. A limit order may go unfilled.');
      if(snapshot.position.quantity!==snapshot.position.canSellQuantity)throw p.fail('POSITION','Some shares are unavailable to sell. The stop cannot cover the full position.');
      let r;
      if(current?.kind==='stop'&&current.status==='ARMED') {
        const changed={...config};if(c.expiresAt===undefined)delete changed.expiresAt;
        r=strategies.modifyStop(current,changed,this.now());
        if(c.expiresAt!==undefined){r.autoRollover=false;r.expiresAt=config.expiresAt;}
      }else{r=strategies.createStop({symbol:sym,...config},this.now());Object.assign(r,{id:this._id(),kind:'stop',status:'ARMED',autoRollover:c.expiresAt===undefined});}
      if(Object.hasOwn(patch,'limit'))r.limit=patch.limit;else if(r.limit===undefined)r.limit=null;
      r.message=snapshot.position.quantity?'Combined stop covers the full position. Submission requires a fresh quote and verified position and open orders.':'No position yet. The authorized stop will monitor the entire position once opened.';
      r.version=(current?.version||0)+1;this.state.rules[sym]=r;
    }
    this._event('rule-set',`${sym} · ${this.state.rules[sym].kind==='stop'?'Combined stop':'Breakout buy'} set until rule expiry. Simulation only.`);this._persist();
  }
  _data(sym){return this.state.data[sym]||=( {snapshot:null,quote:null,bars:null,extended:null,regularHistory:null,error:null,quoteError:null,barsError:null,extendedError:null,snapshotError:null,observedAt:this.now()} );}
  _clearOutsideWindow(state) {
    const now=this.now(),w=windowAt(now);
    for(const [sym,d] of Object.entries(state.data)){
      if(w.phase!=='RTH'){
        d.quote=null;d.bars=null;d.quoteError=null;d.barsError=null;
      }else{
        if(d.quote?.observedAt<w.startsAt)d.quote=null;
        if(d.bars?.observedAt<w.startsAt)d.bars=null;
        d.regularHistory=null;
      }
      const q=d.extended;
      if(sym!==state.selectedSymbol||!DISPLAY_PHASES.has(w.phase)||q?.phase!==w.phase||q.symbol!==sym||
         !Number.isSafeInteger(q.observedAt)||q.observedAt<Math.max(w.startsAt,now-15000)||q.observedAt>now)d.extended=null;
      if(sym!==state.selectedSymbol||!DISPLAY_PHASES.has(w.phase))d.extendedError=null;
    }
  }
  async _readDisplay(sym) {
    const start=this.now(),w=windowAt(start),phase=w.phase,d=this._data(sym);
    if(sym!==this.state.selectedSymbol||phase==='RTH')return;
    this._clearOutsideWindow(this.state);
    // One shared budget, not one state request per watched symbol. Explicit
    // refreshes and symbol switches do not bypass the worker's 10/30s gate.
    if(DISPLAY_PHASES.has(phase)&&start-this.lastExtendedAttempt>=6500){
      this.lastExtendedAttempt=start;
      try{
        const q=await this.gateway.request('extended',{symbol:sym,phase}),now=this.now();
        if(this.state.selectedSymbol!==sym||q?.symbol!==sym||q.phase!==phase||!Number.isSafeInteger(q.observedAt)||
           q.observedAt<Math.max(w.startsAt,now-15000)||q.observedAt>now||now<start||now>=w.endsAt)
          throw p.fail('SESSION','Extended-hours quote has the wrong session, symbol, or time.');
        d.extended=q;d.extendedError=null;
      }catch(e){d.extended=null;d.extendedError=e.message;}
    }
    // This raw, optional fallback belongs exclusively to the presentation
    // layer. It is never the strategy's bars, nor evidence for an ETH order.
    const now=this.now();
    if(!this.stopping&&this.state.selectedSymbol===sym&&phaseAt(now)===phase&&!d.extended?.regularClose&&
       now-(this.lastHistoryAttempt.get(sym)??-Infinity)>=60000){
      this.lastHistoryAttempt.set(sym,now);
      try{
        const b=await this.gateway.request('bars',{symbol:sym});
        d.regularHistory=b?.symbol===sym&&phaseAt(this.now())===phase?b:null;
      }catch{d.regularHistory=null;}
    }
    d.error=[d.extendedError,d.snapshotError].filter(Boolean).join(' · ')||null;d.observedAt=this.now();
    this._clearOutsideWindow(this.state);
  }
  async _readSnapshot(sym){const data=this._data(sym);try{const s=p.snapshot(await this._orderRead('snapshot',{symbol:sym}),this.state.account,sym,this.now());data.snapshot=s;data.snapshotError=null;data.observedAt=this.now();return s;}catch(e){data.snapshot=null;data.snapshotError=e.message;throw e;}}
  async _readQuote(sym){
    this._requireRth();
    const d=this._data(sym);
    // Never expose a rejected or previously cached print to evaluateStop(),
    // whose pure price logic does not itself know the trading session.
    try{
      const q=p.quote(await this.gateway.request('quote',{symbol:sym}),sym,this.now());
      d.quote=q;d.quoteError=null;return q;
    }catch(e){d.quote=null;d.quoteError=e.message;throw e;}
  }
  async _readMarket(sym){
    if(phaseAt(this.now())!=='RTH')return this._readDisplay(sym);
    const d=this._data(sym);
    d.extended=null;d.extendedError=null;d.regularHistory=null;
    try{await this._readQuote(sym);}catch{/* No executable print; still track RTH bar evidence. */}
    if(phaseAt(this.now())!=='RTH')return;
    // A read-only refresh can observe a risk between scheduler checks. Latch
    // the stop now, without sending a cancellation from a read-only command.
    const own=this.pending(sym).find(C.active);
    if(own){
      const over=!d.quoteError&&d.quote.price>own.chase.cap;
      const invalid=!d.quoteError&&(own.stopAfter?.price>=d.quote.price||
        own.reason==='breakout'&&d.quote.price<=this.state.rules[sym]?.threshold);
      if(d.quoteError||over||invalid){
        this._endChase(own,over?'Last trade exceeds the 1% cap.':d.quoteError||'Buy conditions no longer hold.',true);
        this._persist();
      }
    }
    try{d.bars=p.bars(await this.gateway.request('bars',{symbol:sym}),sym,this.now());d.barsError=null;}catch(e){d.bars=null;d.barsError=e.message;}
    d.error=[d.quoteError,d.snapshotError].filter(Boolean).join(' · ')||null;d.observedAt=this.now();
  }
  async _refresh(force=false){
    this._requireBound();this.state.error=this.storageFault?'Failed to save state. Order submission disabled.':null;
    this._clearOutsideWindow(this.state);
    const w=windowAt(this.now());
    if(w.phase==='RTH'){
      for(const sym of this.state.symbols){
        if(this.now()<w.startsAt||this.now()>=w.endsAt)break;
        await this._readMarket(sym);
      }
    }else await this._readDisplay(this.state.selectedSymbol);
    if(force||this.now()-this.lastSnapshotAttempt>=12000&&this._recentReads()<10){
      this.lastSnapshotAttempt=this.now();
      try{
        const result=await this._orderRead('snapshot-many',{symbols:[...this.state.symbols]});
        if(!result||result.environment!=='SIMULATE'||result.accountId!==this.state.account.accountId||!result.snapshots||Object.keys(result.snapshots).length!==this.state.symbols.length)throw p.fail('ACCOUNT','Cannot verify the account or coverage of the position snapshot.');
        const checked={};for(const sym of this.state.symbols)checked[sym]=p.snapshot(result.snapshots[sym],this.state.account,sym,this.now());
        for(const sym of this.state.symbols){const d=this._data(sym);d.snapshot=checked[sym];d.snapshotError=null;}
      }catch(e){this._endAll(null,'Account reconciliation failed.');for(const sym of this.state.symbols){const d=this._data(sym);d.snapshot=null;d.snapshotError=e.message;}this.state.error=e.message;}
    }
    this._clearOutsideWindow(this.state);
    if(phaseAt(this.now())!=='RTH'&&this.pending().some(C.active)){
      this._endAll(null,'Regular hours ended. Pending orders were not canceled automatically.');this._persist();
    }
    await this._reconcile();this.state.updatedAt=this.now();this._syncBlocked();
  }
  async _submitEth(c,receivedAt) {
    // No implicit watch, priority close, quote/strategy preflight or automatic
    // price calculation on this route. The display frame grants no authority.
    const {symbol,extendedPhase:phase,limit}=c,side=c.action==='buy'?'BUY':'SELL';
    const accountId=this.state.account.accountId;
    let validUntil=Math.min(receivedAt+30000,windowAt(receivedAt).endsAt);
    const guard=prepared=>{
      this._guardEth(symbol,phase,prepared);
      if(this.state.account.accountId!==accountId)throw p.fail('ACCOUNT','The account for this extended-hours order has changed.');
      if(this.now()<receivedAt||this.now()>=validUntil)throw p.fail('EXPIRY','Extended-hours confirmation or verification expired. No order sent.');
    };
    guard();
    const s=await this._readSnapshot(symbol);
    guard();
    if(s.observedAt>this.now()||s.observedAt<receivedAt)throw p.fail('STALE','A new account snapshot is required after confirmation.');
    if(!Array.isArray(s.accountOrders))throw p.fail('ORDER_DATA','Cannot verify open orders across the account.');
    for(const order of s.accountOrders)p.validateOrder(order,p.symbol(order?.symbol));
    if(p.working(s.accountOrders).length||p.working(s.orders).length)throw p.fail('WORKING','Open orders in this account block additional extended-hours orders.');
    if(s.position.quantity!==s.position.canSellQuantity||side==='SELL'&&!s.position.quantity)
      throw p.fail('POSITION','No shares are available to sell, or only part of the position can be sold.');
    const quantity=side==='BUY'?c.quantity:s.position.quantity;
    p.risk(quantity,limit);
    if(side==='BUY'&&(!Number.isFinite(s.cashAvailable)||s.cashAvailable<quantity*limit+1))
      throw p.fail('CASH','Simulated cash is insufficient or unknown. Margin buying power is excluded.');
    const evidence=await this._orderRead('eth-preflight',{symbol,phase,accountId,environment:'SIMULATE',limit,side,quantity});
    const verify=prepared=>{
      guard(prepared);
      const now=this.now();
      p.snapshot(s,this.state.account,symbol,now);
      const q=verifyEth(evidence,this.state.account,symbol,phase,now);
      if(q.observedAt<s.observedAt||q.marketStateAt<s.observedAt)throw p.fail('STALE','Recheck the extended-hours session and quote after the account snapshot.');
      return q;
    };
    const q=verify();
    validUntil=Math.min(validUntil,s.observedAt+15000,q.marketStateAt+5000,q.observedAt+5000,q.tradeTime+15000);
    guard();
    if(this.state.orders.length>=5000)throw p.fail('HISTORY','History is full. Archive the records and review them manually.');
    const own={clientId:this._id(),orderId:null,symbol,side,quantity,limit,orderType:'LIMIT',referencePrice:q.price,
      manualEth:true,extendedPhase:phase,session:'ETH',timeInForce:'DAY',status:'PREPARED',filledQuantity:0,filledAveragePrice:null,
      basePosition:s.position.quantity,createdAt:this.now(),updatedAt:this.now(),reason:ETH_REASON[side],ruleId:null,stopAfter:null,
      cancelAttempted:false,cancelAfter:null,message:`${phase} · Manual ETH DAY limit order. Waiting for a matching acknowledgment from the simulated broker.`};
    checkEthRecord(own);
    return this._place(own,validUntil,null,verify);
  }
  async _submit({symbol,side,quantity,limit,max=false,stopAfter=null,reason=null,ruleId=null,expiresAt,chase=false,previous=null}) {
    this._requireWrite();this._requireRth();this._guardPending(symbol,side,previous);
    const started=this.now(),epoch=this.closeEpoch.get(symbol)||0;
    const deadline=Math.min(windowAt(started).endsAt,this._expiry(expiresAt),started+30000);
    // A repost consumes the exact post-cancel batch from this tick. The worker
    // independently fetches it again immediately before any SDK submission.
    if(chase&&!previous){
      // Batch instead of a one-symbol first read so a scheduled polling pass
      // does not immediately spend another shared order query on the same data.
      await this._refresh(true);this._requireWrite();this._guardPending(symbol,side);
    }
    const s=chase?p.snapshot(this._data(symbol).snapshot,this.state.account,symbol,this.now()):await this._readSnapshot(symbol);
    const quote=await this._readQuote(symbol);
    this._requireWrite();p.snapshot(s,this.state.account,symbol,this.now());
    if(this.now()>=deadline||side==='BUY'&&(this.closeEpoch.get(symbol)||0)!==epoch)throw p.fail('SUPERSEDED','Buy expired or a later Sell All request took priority. No order sent.');
    if(p.working(s.orders).length)throw p.fail('WORKING','Open order for this symbol. No duplicate will be sent. The app can cancel only its own orders.');
    let orderType='LIMIT',referencePrice=quote.price;
    if(side==='SELL') {quantity=s.position.quantity;if(!quantity||quantity!==s.position.canSellQuantity)throw p.fail('POSITION','Position is empty or only partly available to sell. Cannot use an earlier quantity.');if(limit===undefined||limit===null){orderType='MARKET';limit=0;}}
    else {
      if(chase){
        if(limit!=null||max||s.position.quantity!==s.position.canSellQuantity)throw p.fail('CHASE','A capped chase requires a blank limit and all existing shares available to sell.');
        if(previous){
          C.proof(previous,s);
          this._guardPending(symbol,'BUY',previous);
          if(this.pending().some(o=>o!==previous))throw p.fail('CHASE','Other orders still need reconciliation.');
        }
        limit=C.offer(quote.price,previous?.chase.cap??C.capAt(quote.price));
        if(previous&&limit<=previous.limit)throw p.fail('CHASE','Price fell or the limit no longer needs to rise. No replacement buy after cancellation.');
        if(reason==='breakout'){
          const r=this.state.rules[symbol];
          if(!r?.chase||r.id!==ruleId||quote.price<=r.threshold||r.status!==(previous?'ORDER_PENDING':'TRIGGERED'))throw p.fail('CHASE','Breakout conditions or authorization no longer apply.');
        }
        if(reason==='addon')await this._verifyAddon(symbol,quote);
        if(stopAfter?.price>=quote.price)throw p.fail('CHASE','Price reached the post-buy stop. Buy halted.');
      }else if(limit===undefined||limit===null)limit=p.ceilPrice(quote.price*(1+C.limits.buyProtectionPercent/100));else p.price(limit);
      if(max){if(!p.MAX_ENABLED)throw p.fail('MAX_DISABLED','Max is disabled.');const capacity=await this._orderRead('capacity',{symbol,limit,orderType:'LIMIT'});quantity=strategies.maxQuantity({cashAvailable:s.cashAvailable,limit,capacity:capacity.maxCashBuy,maxQuantity:p.MAX_QUANTITY,maxNotional:p.MAX_NOTIONAL}).quantity;}
      p.quantity(quantity);
      if(chase&&s.position.quantity>0)p.risk(s.position.quantity+quantity,Math.max(limit,p.ceilPrice(referencePrice)));
      if(!Number.isFinite(s.cashAvailable)||s.cashAvailable<quantity*limit+1)throw p.fail('CASH','Simulated cash is insufficient or unknown. Margin buying power is excluded.');
      if((chase||stopAfter||reason==='addon')&&s.position.quantity+quantity>p.MAX_QUANTITY)throw p.fail('QUANTITY','The resulting position would exceed the share limit. Cannot authorize the stop.');
    }
    p.risk(quantity,orderType==='MARKET'?p.ceilPrice(referencePrice):limit);
    let validUntil=deadline;
    if(side==='SELL'&&ruleId&&reason==='price'){
      const liveRule=this.state.rules[symbol];
      if(!liveRule||liveRule.id!==ruleId||!Number.isFinite(liveRule.price)||quote.price>=liveRule.price)throw p.fail('PRICE_RECHECK','Price recovered to the stop or the rule changed. No order sent. Monitoring continues.');
    }
    if(side==='SELL'&&ruleId&&reason==='lower-low'){
      const liveRule=this.state.rules[symbol];
      if(!liveRule||liveRule.id!==ruleId)throw p.fail('RULE_CHANGED','The stop rule changed. No order sent.');
      const bars=p.bars(await this.gateway.request('bars',{symbol}),symbol,this.now());this._data(symbol).bars=bars;
      const verification=strategies.verifyLower(liveRule,{symbol,bars,quote,now:this.now()});
      Object.assign(liveRule,verification.rule);
      for(const note of verification.notes||[])this._event(note.code,note.message);
      this._persist();
      if(!verification.valid)throw p.fail('LOWER_RECHECK','The lower-low signal changed or bars could not be verified. No order sent. Monitoring continues.');
      liveRule.lastSignal=verification.signal;
      validUntil=Math.min(validUntil,(Math.floor(this.now()/60000)+1)*60000);
    }
    if(side==='SELL'&&ruleId&&reason==='trailing'){
      const liveRule=this.state.rules[symbol];
      if(!liveRule||liveRule.id!==ruleId)throw p.fail('RULE_CHANGED','The stop rule changed. No order sent.');
      const bars=p.bars(await this.gateway.request('bars',{symbol}),symbol,this.now());this._data(symbol).bars=bars;
      const verification=strategies.verifyTrailing(liveRule,{symbol,bars,now:this.now()});
      Object.assign(liveRule,verification.rule);
      for(const note of verification.notes||[])this._event(note.code,note.message);
      this._persist();
      if(!verification.valid)throw p.fail('TRAILING_RECHECK','The latest close is no longer below the trailing stop or bars could not be verified. No order sent.');
      validUntil=Math.min(validUntil,(Math.floor(this.now()/60000)+1)*60000);
    }
    this._requireWrite();p.snapshot(s,this.state.account,symbol,this.now());p.quote(quote,symbol,this.now());
    if(this.now()>=validUntil)throw p.fail('EXPIRY','Instruction expired. No order sent.');
    if(side==='BUY'&&(this.closeEpoch.get(symbol)||0)!==epoch)throw p.fail('SUPERSEDED','Sell All takes priority. Canceled the pending request to add shares before submission.');
    if(this.state.orders.length>=5000)throw p.fail('HISTORY','History is full. Archive the records and review them manually.');
    const own={clientId:this._id(),orderId:null,symbol,side,quantity,limit,orderType,referencePrice,status:'PREPARED',filledQuantity:0,filledAveragePrice:null,basePosition:s.position.quantity,createdAt:this.now(),updatedAt:this.now(),stopAfter,reason,ruleId,cancelAttempted:false,cancelAfter:side==='BUY'?this.now()+30000:null,message:'Order request saved. Waiting for a matching acknowledgment from the simulated broker.'};
    if(chase){
      const expiry=Math.min(expiresAt??this.state.sessionEnd,stopAfter?.expiresAt??Infinity,reason==='addon'?this.state.rules[symbol].expiresAt:Infinity);
      own.chase=previous?C.child(previous,own.createdAt):C.create(own.clientId,quote.price,own.createdAt,expiry);
      validUntil=Math.min(validUntil,own.chase.until,quote.observedAt+5000,quote.tradeTime+15000);
      if(this.now()>=validUntil)throw p.fail('EXPIRY','The chase or quote expired.');
      own.cancelAfter=own.chase.until;
      if(previous){previous.chase.phase='REPLACED';previous.chase.ready=false;previous.chase.replacedBy=own.clientId;}
    }
    return this._place(own,validUntil,previous,()=>{
      this._requireRth();p.snapshot(s,this.state.account,symbol,this.now());p.quote(quote,symbol,this.now());
      if(side==='BUY'&&(this.closeEpoch.get(symbol)||0)!==epoch)throw p.fail('SUPERSEDED','Sell All takes priority. No buy order sent.');
    });
  }
  async _place(own,validUntil,previous,verify){
    const {symbol,side,quantity,limit,orderType,referencePrice,ruleId,reason}=own;
    const eth=own.manualEth===true,route=eth?`${own.extendedPhase} ETH DAY `:'';
    // Retire the parent and prepare the child in ONE durable write. Recheck
    // authority and time after storage latency, immediately before the wire.
    this.state.orders.push(own);this._persist();
    try {
      this._requireWrite();verify(own);
      if(this.now()>=validUntil)throw p.fail('EXPIRY','Submission authorization expired. No order sent.');
      const args={environment:'SIMULATE',accountId:this.state.account.accountId,symbol,side,quantity,limit,orderType,clientId:own.clientId,validUntil};if(orderType==='MARKET'){delete args.limit;args.referencePrice=referencePrice;}
      if(eth)Object.assign(args,{manualEth:true,extendedPhase:own.extendedPhase});
      if(previous)args.chaseGuard=C.guard(previous,own.chase);
      const ack=await this._orderRead('place',args);
      if(!validAck(ack,args,eth)||ack.clientId!==own.clientId)
        throw p.fail('ACK','Missing or mismatched acknowledgment. Do not resend.',true);
      if(this.state.orders.some(o=>o!==own&&o.orderId===ack.orderId))throw p.fail('ACK','Duplicate simulated order ID. Check manually.',true);
      own.orderId=ack.orderId;own.status='WORKING';own.message=`Simulated order ID received · ${route}${orderType==='MARKET'?'market':'limit '+limit} · Fill unconfirmed.`;
      if(C.active(own)){
        own.chase.nextAt=this.now()+C.limits.chaseIntervalMs;
        this._event('chase',`${symbol} · Chase ${own.chase.round}/10 · Initial price ${own.chase.anchor} · Hard cap ${own.chase.cap} · Limit ${limit}`);
      }
      if(!eth&&side==='SELL'&&this.state.rules[symbol]){this.state.rules[symbol].status='ORDER_PENDING';this.state.rules[symbol].message='Sell order sent. Wait for final status and position. Do not sell again.';}
      this._event('submitted',`${symbol} ${side} ${quantity} @ ${route}${orderType==='MARKET'?'market':'limit '+limit} · Simulation only · Awaiting verification`);
    }catch(e){
      own.status=e.unknown===false?'REJECTED':'UNKNOWN';own.message=e.message;this._endChase(own,'Submission unconfirmed or rejected.');
      const r=this.state.rules[symbol];if(!eth&&side==='SELL'&&r){if(e.unknown===false){if(ruleId===r.id&&r.kind==='stop'&&r.status==='TRIGGERED'){Object.assign(r,strategies.rearmStop(r,r.lastSignal||{kind:reason},this.now()));r.status=this.state.writesEnabled?'ARMED':'PAUSED';r.retryAfter=this.now()+15000;}r.message='Confirmed unsent. Original rule authorization retained. Paused rules stay paused.';}else{r.status='NEEDS_REVIEW';r.message='Sell outcome unknown. Rule retained but frozen. Do not resend.';}}
      this._event('submit-error',`${symbol} ${own.status} · ${e.message}`);this.state.error=e.message;
    }
    // Pre-submit snapshot cannot prove that the newly issued order is absent.
    // Discard it until a fresh post-mutation order->position query completes.
    this._data(symbol).snapshot=null;
    own.updatedAt=this.now();this._persist();this._syncBlocked();return own;
  }
  _matchOrder(own,broker,snapshot){
    const order=p.matching(own,broker);
    if(own.manualEth){
      if(order.limit!==own.limit||['UNSUBMITTED','WAITING_SUBMIT','SUBMITTING','SUBMITTED'].includes(order.status)&&order.filledQuantity!==0||
         order.status==='FILLED_PART'&&!(order.filledQuantity>0&&order.filledQuantity<own.quantity))
        throw p.fail('IDENTITY','The extended-hours order has conflicting limit, status, or fill data.');
      const matches=snapshot.accountOrders?.filter(o=>o.orderId===order.orderId||o.clientId===own.clientId);
      if(matches?.length!==1||matches[0].orderId!==order.orderId||matches[0].limit!==order.limit||matches[0].status!==order.status||
         matches[0].filledQuantity!==order.filledQuantity||this.state.orders.some(o=>o!==own&&o.orderId===order.orderId))
        throw p.fail('IDENTITY','The extended-hours order conflicts with account records. Check manually before continuing.');
      p.matching(own,matches[0]);
      if(snapshot.observedAt>this.now()||snapshot.observedAt<own.createdAt)throw p.fail('IDENTITY','Invalid account snapshot time for the extended-hours order.');
    }
    if(order.filledQuantity<own.filledQuantity)throw p.fail('FILL_REVERSED','Cumulative fill quantity decreased. Check manually.');
    return order;
  }
  async _reconcile(){
    let changed=false;
    for(const own of this.pending()){
      const d=this.state.data[own.symbol];if(!d?.snapshot)continue;
      try{
        const s=p.snapshot(d.snapshot,this.state.account,own.symbol,this.now());
        // A CANCELLED parent is still pending while a child is authorized.
        // Once any later observation contradicts that proof, even a subsequent
        // clean snapshot must not revive its authority to re-enter.
        if(p.FINISHED.has(own.status)){
          C.proof(own,s);
          continue;
        }
        const candidates=s.orders.filter(o=>o.clientId===own.clientId||own.orderId&&o.orderId===own.orderId);
        if(candidates.length!==1){this._endChase(own,'Missing or duplicate order during reconciliation.');own.status='UNKNOWN';own.message=candidates.length?'Multiple orders match. Cannot identify the order. Do not resend.':'A missing order may still have executed. Further submission is blocked pending reconciliation.';changed=true;continue;}
        const o=this._matchOrder(own,candidates[0],s);
        own.orderId=o.orderId;own.filledQuantity=o.filledQuantity;own.filledAveragePrice=o.filledAveragePrice??null;own.updatedAt=this.now();
        if(C.active(own)){
          const c=own.chase;
          if(o.filledQuantity>0)this._endChase(own,'Fill detected. No additional buy.',true);
          else if(o.status==='CANCELLED_ALL'&&c.phase==='CANCELLING'&&c.ack){
            try{C.proof(own,s);c.ready=true;}catch(e){this._endChase(own,e.message);}
          }else if(p.TERMINAL.has(o.status))this._endChase(own,'This cancellation was not confirmed in the current round. No replacement order.');
          else if(s.position.quantity!==own.basePosition||s.position.canSellQuantity!==own.basePosition||p.working(s.accountOrders??s.orders).some(other=>other.orderId!==own.orderId)||
            (o.status!=='SUBMITTED'&&!(c.phase==='CANCELLING'&&o.status==='CANCELLING_ALL')))this._endChase(own,'Position, open orders, or status inconsistent.');
        }
        if(!p.TERMINAL.has(o.status)){
          own.status=!p.KNOWN_WORKING.has(o.status)?'UNKNOWN':own.cancelAttempted?'CANCEL_REQUESTED':o.filledQuantity>0?'PARTIAL':'WORKING';
          own.message=own.cancelNotSent?'Cancellation was not sent. The order is still active. Verify its ID and cancel it manually.':`Simulated order ${o.status} · Filled ${o.filledQuantity}/${own.quantity}. ${own.side==='BUY'&&own.stopAfter?'The post-buy stop cannot cover partial fills until final status.':'Awaiting final status. Do not resubmit.'}`;changed=true;continue;
        }
        const expected=own.basePosition+(own.side==='BUY'?own.filledQuantity:-own.filledQuantity);
        if(expected<0||s.position.quantity!==expected||p.working(s.orders).length){own.status='SETTLING';own.message=`Final status ${o.status}. Position or open orders still differ. Expected ${expected}, found ${s.position.quantity}. Do not resubmit.`;changed=true;continue;}
        own.status=o.status==='FILLED_ALL'?'FILLED':['CANCELLED_ALL','CANCELLED_PART'].includes(o.status)?'CANCELLED':'REJECTED';
        own.message=`Reconciled ${o.status} · Filled ${own.filledQuantity}/${own.quantity} · Position ${s.position.quantity}${own.filledAveragePrice===null?'':` · Avg. fill ${own.filledAveragePrice}`}`;
        this._event('settled',`${own.symbol} ${own.message}`);
        if(own.side==='BUY'&&own.stopAfter&&own.filledQuantity>0){
          const config={...own.stopAfter};delete config.autoRollover;
          const expired=config.expiresAt<=this.now();
          const r=strategies.createStop({symbol:own.symbol,...config,expiresAt:expired?this.now()+1:config.expiresAt},this.now());
          if(expired){r.expiresAt=config.expiresAt;r.createdAt=Math.min(own.createdAt,r.expiresAt-1);}
          const canArm=!own.restored&&this.state.writesEnabled&&s.position.canSellQuantity===s.position.quantity&&own.stopAfter.expiresAt>this.now();
          Object.assign(r,{id:this._id(),kind:'stop',status:canArm?'ARMED':own.stopAfter.expiresAt<=this.now()?'EXPIRED':'PAUSED',limit:own.stopAfter.limit??null,autoRollover:own.stopAfter.autoRollover===true,message:canArm?'Applied the combined post-buy stop to the full position using confirmed fills.':'Buy reconciled. Protection expired or did not resume automatically. Review and set it manually.'});
          this.state.rules[own.symbol]=r;this._event('rule-chain',`${own.symbol} · Post-buy rule ${canArm?'active':'inactive'} for the full position (quantity ${s.position.quantity}).`);
        }
        if(!C.active(own)&&own.side==='BUY'&&this.state.rules[own.symbol]?.kind==='breakout'&&this.state.rules[own.symbol].id===own.ruleId){const r=this.state.rules[own.symbol];r.status=own.filledQuantity>0?'COMPLETED':'PAUSED';r.message='Breakout buy reconciled. This buy cannot trigger again.';}
        if(!own.manualEth&&own.side==='SELL'&&this.state.rules[own.symbol]){const r=this.state.rules[own.symbol];r.status=s.position.quantity===0?'COMPLETED':'NEEDS_REVIEW';r.message=s.position.quantity===0?'Confirmed flat.':`Remaining shares ${s.position.quantity}. Stop retained. No automatic resubmission after a partial fill. Resume manually.`;r.updatedAt=this.now();}
        changed=true;
      }catch(e){this._endChase(own,e.message);if(e.code==='STALE')continue;own.status='UNKNOWN';own.message=e.message;this.state.error=e.message;changed=true;}
    }
    if(changed)this._persist();this._syncBlocked();
  }
  async _cancel(clientId,reprice=false,checked=null,manual=false){
    const own=this.pending().find(o=>o.clientId===clientId);if(!own||!own.orderId)throw p.fail('ORDER','Only active orders placed by this app with a confirmed ID can be canceled.');
    const checkRoute=()=>{
      this._requireWrite();
      if(manual&&['OVERNIGHT','CLOSED'].includes(phaseAt(this.now())))throw p.fail('SESSION','Cancellations are unavailable overnight and when the market is closed. Review orders in read-only mode.');
      if(!manual){
        this._requireRth();
        const w=windowAt(own.createdAt);
        if(w.phase!=='RTH'||this.now()<own.createdAt||this.now()>=w.endsAt)
          throw p.fail('SESSION','The original regular session ended. Automatic cancellation cannot cross sessions. Check manually.');
      }
      if(own.manualEth&&(!manual||reprice||this.state.account.marginPaper!==true))throw p.fail('ORDER','Extended-hours orders require manual verification and cancellation.');
    };
    checkRoute();
    if(own.cancelAttempted)throw p.fail('CANCEL_PENDING','Cancellation already requested. Wait for final broker status. Do not repeat the request.');
    if(!reprice)this._endChase(own,'Cancel the remainder only. No replacement order.');
    const s=checked?p.snapshot(checked,this.state.account,own.symbol,this.now()):await this._readSnapshot(own.symbol);
    const candidates=s.orders.filter(o=>o.orderId===own.orderId||o.clientId===own.clientId);
    if(candidates.length!==1)throw p.fail('ORDER','Cannot identify a single matching order.');
    checkRoute();
    const o=this._matchOrder(own,candidates[0],s);
    if(p.TERMINAL.has(o.status)){await this._reconcile();return;}
    if(!['SUBMITTED','FILLED_PART'].includes(o.status))throw p.fail('ORDER','Order status unclear. Cannot cancel automatically.');
    if(reprice){
      if(!C.active(own)||own.chase.phase!=='WATCH'||o.status!=='SUBMITTED'||o.filledQuantity!==0||own.filledQuantity!==0||o.orderType!=='LIMIT')throw p.fail('CHASE','Cannot identify a single active limit order with zero fills.');
      own.chase.phase='CANCELLING';own.chase.ack=false;
    }
    this._requireWrite();own.status='CANCEL_REQUESTED';own.cancelAttempted=true;own.cancelNotSent=false;own.message='Cancellation request recorded. Final status pending. Cancellation of the remainder is unconfirmed.';this._persist();
    try{
      checkRoute();
      const args={environment:'SIMULATE',accountId:this.state.account.accountId,symbol:own.symbol,orderId:own.orderId,clientId};
      if(own.manualEth)args.session='ETH';
      if(!manual)args.validUntil=windowAt(own.createdAt).endsAt;
      const ack=await this._orderRead('cancel',args);
      if(!validAck(ack,args,own.manualEth)||ack.orderId!==own.orderId||ack.cancelRequested!==true)throw p.fail('ACK','Cancellation acknowledgment unclear.',true);
      if(reprice&&C.active(own)){own.chase.ack=true;own.chase.nextAt=this.now()+1000;}
      this._event('cancel-requested',`${own.symbol} · Requested cancellation of the remaining quantity. Waiting for any partial fills and final status.`);
    }catch(e){
      this._endChase(own,'Cancellation unconfirmed.');
      if(e.unknown===false&&e.code!=='DUPLICATE_CANCEL'){
        // Only a worker-proven preflight failure permits a future explicit
        // cancel. Do not loop, reprice or advertise a nonexistent request.
        own.cancelAttempted=false;own.cancelNotSent=true;own.cancelAfter=null;
        own.status=o.filledQuantity>0?'PARTIAL':'WORKING';
        own.message=`Cancellation not sent. ${e.message} Verify the order ID and cancel manually.`;
      }else{
        own.status='UNKNOWN';own.message=`Cancellation unconfirmed. ${e.message}`;
      }
      this._event('cancel-error',`${own.symbol} ${own.message}`);this.state.error=own.message;
    }
    if(own.chase||own.manualEth)this._data(own.symbol).snapshot=null;
    this._persist();
  }
  _recentReads(){
    this.orderReads=this.orderReads.filter(at=>this.now()-at<=30000);
    return this.orderReads.length;
  }
  _orderRead(op,args){
    // Each of these operations consumes at most one fresh open-order query.
    // Estimate locally for discretionary chasing ONLY. Never delay a priority
    // close, user cancellation or reconciliation to reserve a buy slot.
    this._recentReads();this.orderReads.push(this.now());
    return this.gateway.request(op,args);
  }
  _endChase(own,reason,withdraw=false){
    if(!C.active(own))return;
    const c=own.chase;c.phase='STOPPED';c.ready=false;c.reason=reason;
    own.cancelAfter=withdraw?this.now():Math.min(own.cancelAfter,this.now()+30000);
    const r=this.state.rules[own.symbol];
    if(p.FINISHED.has(own.status)&&r?.kind==='breakout'&&r.id===own.ruleId&&r.status==='ORDER_PENDING'){
      r.status='PAUSED';r.message=reason;
    }
    this._event('chase-ended',`${own.symbol} · Chase stopped (${c.round}/10). ${reason}`);
  }
  _endAll(symbol,reason,withdraw=false){
    for(const own of this.pending(symbol))this._endChase(own,reason,withdraw);
  }
  _dueChase(){
    if(!this.state.writesEnabled||this.storageFault)return null;
    const own=this.pending().find(C.active);
    if(!own)return null;
    const c=own.chase;
    if(this.now()>=c.until||this.now()<own.createdAt){this._endChase(own,'Authorization expired or clock error.',true);this._persist();return null;}
    if(this.now()<c.nextAt)return null;
    const final=c.round>=C.limits.chaseMaxRounds||own.limit>=c.cap;
    const reserve=(c.phase==='WATCH'&&!final)?4:2;
    if(this._recentReads()>10-reserve&&!c.ready){
      // Keep watching prices, but don't hammer either polling or the account
      // query budget waiting for a rolling 30-second slot.
      c.nextAt=this.now()+Math.min(C.limits.chaseIntervalMs,Math.max(1000,this.orderReads[0]+30001-this.now()));
      return null;
    }
    return own;
  }
  async _verifyAddon(symbol,quote){
    const r=this.state.rules[symbol];
    if(!r||r.kind!=='stop'||r.status!=='ARMED'||r.deferredTrigger||r.retryAfter>this.now()||this.now()>=r.expiresAt||r.price&&quote.price<r.price)throw p.fail('CHASE_STOP','Stop triggered or unavailable. No additional shares will be bought.');
    if(!r.lower&&!r.trailing)return;
    const bars=p.bars(await this.gateway.request('bars',{symbol}),symbol,this.now());
    const result=strategies.evaluateStop(r,{symbol,bars,quote,now:this.now()});
    if(result.signal||result.rule.trailing?.feedError||result.rule.lower?.blindSince)throw p.fail('CHASE_STOP','Stop triggered or quote unavailable during the check before adding shares.');
  }
  async _chaseTick(due){
    const own=this.pending().find(C.active);if(!own)return;
    const c=own.chase,sym=own.symbol,d=this._data(sym);
    try{
      this._requireWrite();
      if(this.uncertain().length||this.pending().some(o=>o!==own)||d.snapshotError||d.quoteError)throw p.fail('CHASE','Cannot verify orders, quotes, or position.');
      const q=p.quote(d.quote,sym,this.now());
      const rule=this.state.rules[sym];
      if(own.reason==='addon'&&(rule?.status!=='ARMED'||rule.deferredTrigger||rule.retryAfter>this.now()||rule.expiresAt<=this.now()||rule.price&&q.price<rule.price||((rule.lower||rule.trailing)&&d.barsError)))throw p.fail('CHASE_STOP','Stop for adding shares is unavailable or already triggered.');
      const crossedBack=own.reason==='breakout'&&(!rule?.chase||rule.id!==own.ruleId||rule.status!=='ORDER_PENDING'||q.price<=rule.threshold);
      const over=q.price>c.cap;
      if(crossedBack||over||own.stopAfter?.price>=q.price||this.now()>=c.until){
        this._endChase(own,over?'Last trade exceeds the 1% cap.':'Buy conditions no longer hold.',true);
        if(!own.cancelAttempted&&['WORKING','PARTIAL'].includes(own.status))await this._cancel(own.clientId,false,own===due?d.snapshot:null);
        return;
      }
      if(own!==due)return;
      const s=p.snapshot(d.snapshot,this.state.account,sym,this.now());
      c.nextAt=this.now()+C.limits.chaseIntervalMs;
      if(c.phase==='CANCELLING'){
        if(!c.ready||own.status!=='CANCELLED')return; // ACK alone is never proof.
        C.proof(own,s);
        if(this._recentReads()>=10)throw p.fail('CHASE_BUDGET','Order query limit reached. No replacement after cancellation.');
        const next=await this._submit({symbol:sym,side:'BUY',quantity:own.quantity,stopAfter:own.stopAfter,ruleId:own.ruleId,reason:own.reason,chase:true,previous:own,expiresAt:c.until});
        if(own.reason==='breakout'){
          rule.status=next.status==='UNKNOWN'?'NEEDS_REVIEW':next.status==='REJECTED'?'PAUSED':'ORDER_PENDING';
          rule.message=next.message;
        }
        return;
      }
      if(own.status!=='WORKING'||own.cancelAttempted||own.filledQuantity)throw p.fail('CHASE','The order must be cancelable and have zero fills.');
      const last=c.round>=C.limits.chaseMaxRounds||own.limit>=c.cap;
      if(last){this._endChase(own,'Replacement or price limit reached. Attempting to cancel the remainder.',true);await this._cancel(own.clientId,false,s);return;}
      if(C.offer(q.price,c.cap)<=own.limit)return; // Do not lose queue priority at the same price.
      if(this._recentReads()>7){own.message='Waiting for order queries to resume. Cancellation, final status, and position must all be verified.';return;}
      await this._cancel(own.clientId,true,s);
    }catch(e){
      this._endChase(own,e.message,true);
      this.state.error=e.message;
    }finally{if(!this.storageFault)this._persist();}
  }
  nextPollDelay(){
    const o=this.pending().find(C.active);
    return o?Math.max(250,Math.min(2000,Math.min(o.chase.nextAt,o.chase.until)-this.now())):2000;
  }
  _rollover(){
    if(this.now()<this.state.sessionEnd)return;
    this.state.sessionEnd=strategies.nextSessionEnd(this.now());
    for(const r of Object.values(this.state.rules)){
      if(r.kind==='stop'&&r.autoRollover&&r.status==='ARMED'&&!this.pending(r.symbol).length){
        if(typeof strategies.rollover==='function')Object.assign(r,strategies.rollover(r,this.now()));
        else {r.lower=null;r.lowerRef=null;}
        clearSignals(r);
        r.expiresAt=this.state.sessionEnd;r.message='New session at 20:00 ET. Lower-low reference reset. Highest close retained for the trailing stop. Orders remain limited to regular hours.';
      }else if(r.expiresAt<=this.now()&&['ARMED','PAUSED'].includes(r.status)){r.status='EXPIRED';r.message='Rule expired. Check the position. Triggered instructions stay inactive.';}
    }
    this._event('rollover','New session. The 20:00 ET rollover is separate from the market close. Open broker orders and unknown outcomes carry over.');this._persist();
  }
  async tick(){
    // Capture before queueing: a sell-all during quote polling must beat not
    // only a pending repost, but also the FIRST buy of a waiting breakout.
    const beforePollClose=new Map(this.closeEpoch);
    return this._serial(async()=>{
      if(!this.bound||this.stopping)return;
      try{
        this._rollover();
        const window=windowAt(this.now());
        const inRth=()=>window.phase==='RTH'&&this.now()>=window.startsAt&&this.now()<window.endsAt;
        const due=inRth()?this._dueChase():null;
        await this._refresh(Boolean(due));if(!this.state.writesEnabled||this.storageFault)return;
        for(const own of this.pending()){
          if(!inRth())break;
          if(own.manualEth||own.side!=='BUY'||own.cancelNotSent||!own.cancelAfter||this.now()<own.cancelAfter||own.cancelAttempted||own.restored||!['WORKING','PARTIAL'].includes(own.status))continue;
          const fresh=this._data(own.symbol).snapshot;
          const checked=own.chase&&fresh&&this.now()-fresh.observedAt<=1000?fresh:null;
          if(own.chase&&this._recentReads()>(checked?9:8)){
            own.message='Chase stopped. Waiting for query capacity to cancel the remainder. Cancellation unconfirmed.';continue;
          }
          try{await this._cancel(own.clientId,false,checked);}catch(e){own.message=`Automatic cancellation of the remainder is still pending. ${e.message}`;}
        }
        for(const [sym,rule] of Object.entries(this.state.rules)){
          if(rule.status!=='ARMED'||rule.retryAfter>this.now())continue;
          if(rule.expiresAt<=this.now()){this._endAll(sym,'Original rule expired.',true);rule.status='EXPIRED';rule.message='Rule expired. No automatic orders.';this._persist();continue;}
          // Expiry and account reconciliation still run off-hours. No market
          // evidence, crossover, trailing high or deferred trigger is sampled.
          if(!inRth()||!this.state.writesEnabled||this.storageFault)continue;
          if(this.uncertain().length){rule.message='An order outcome is unknown. Reconcile the account before this rule can place orders.';continue;}
          const d=this.state.data[sym];let emittedSignal=null;
          try{
            if(!d)throw p.fail('DATA','Quotes are not ready.');
            if(d.quote)try{p.quote(d.quote,sym,this.now());}catch(e){d.quote=null;d.quoteError=e.message;}
            if(!inRth())continue;
            if(rule.kind==='breakout'){
              if((beforePollClose.get(sym)||0)!==(this.closeEpoch.get(sym)||0)){
                rule.status='PAUSED';rule.message='Sell All takes priority. Breakout buy paused for this round.';this._persist();continue;
              }
              p.quote(d.quote,sym,this.now());
            }
            if(rule.kind==='stop'&&!rule.price&&(!d.bars||d.barsError))throw p.fail('BARS',d.barsError||'Bars are not ready.');
            const result=(rule.kind==='stop'?strategies.evaluateStop:strategies.evaluateBreakout)(rule,{symbol:sym,quote:d.quote,bars:d.barsError?null:d.bars,now:this.now()});
            this.state.rules[sym]=result.rule;const r=result.rule;
            for(const note of result.notes||[])this._event(note.code||'strategy',typeof note==='string'?note:note.message);
            this._persist();if(!result.signal&&!r.deferredTrigger)continue;
            let signal=result.signal;
            if(!signal&&r.deferredTrigger){
              const old=r.deferredTrigger;
              if(old.kind!=='trailing'&&!d.quote)continue;
              const stillBelow=old.kind==='trailing'?strategies.trailingClose.below(r.trailing?.lastClose,r.trailing?.high,r.trailing?.percent):d.quote.price<old.threshold;
              if(stillBelow)signal=old;else{delete r.deferredTrigger;this._persist();continue;}
            }
            r.lastSignal=clone(signal);emittedSignal=clone(signal);
            if(r.kind==='stop')this._endAll(sym,'Stop takes priority.',true);
            // Keep tracking structural/trailing state even if prints are missing,
            // but never submit without a fresh executable-session ticker.
            p.quote(d.quote,sym,this.now());
            const samePending=this.pending(sym);
            if(samePending.length){
              const buys=samePending.filter(o=>o.side==='BUY'&&['WORKING','PARTIAL'].includes(o.status));
              r.message='Stop triggered while an additional buy is pending. Cancel its remainder and reconcile before selling. The old position size may be wrong.';
              if(r.kind==='stop')r.deferredTrigger=clone(signal);
              for(const o of buys)if(!o.cancelAttempted&&!o.cancelNotSent){try{await this._cancel(o.clientId);}catch(e){r.message=e.message;}}
              this._persist();continue;
            }
            if(r.kind==='breakout'){
              this._guardPending(sym,'BUY');r.status='TRIGGERED';r.message='Breakout triggered. The app will save the trigger and submit once.';this._persist();
              const own=await this._submit({symbol:sym,side:'BUY',quantity:r.quantity,limit:r.limit??undefined,stopAfter:r.stopAfter,expiresAt:r.expiresAt,chase:r.chase===true,reason:'breakout',ruleId:r.id});
              r.status=own.status==='UNKNOWN'?'NEEDS_REVIEW':own.status==='REJECTED'?'PAUSED':'ORDER_PENDING';
            }else{
              const s=await this._readSnapshot(sym);await this._reconcile();this._requireWrite();
              if(!s.position.quantity){r.message='Waiting for a position. No shares to sell.';continue;}
              r.status='TRIGGERED';r.message='Strategy triggered. Preparing one simulated sell order for the full position.';delete r.deferredTrigger;this._persist();
              await this._submit({symbol:sym,side:'SELL',limit:r.limit??undefined,reason:signal.kind,ruleId:r.id,expiresAt:r.expiresAt});
            }
          }catch(e){
            const r=this.state.rules[sym];
            if(r.kind==='stop'&&emittedSignal&&!this.storageFault&&!this.pending(sym).length&&['ARMED','TRIGGERED'].includes(r.status))Object.assign(r,strategies.rearmStop(r,emittedSignal,this.now()));
            if(r.status==='TRIGGERED')r.status=this.state.writesEnabled?'ARMED':'PAUSED';r.message=`Inactive. ${e.message}`;r.updatedAt=this.now();
            if(!this.storageFault)this._persist();
          }
        }
        if(inRth())await this._chaseTick(due);
        this.state.updatedAt=this.now();
      }catch(e){this._endAll(null,'Refresh failed.');this.state.error=e.message;this._event('poll-error',e.message);}
    });
  }
  stopSoon(){this.stopping=true;this.state.writesEnabled=false;this._endAll(null,'Closing the app.');}
  async close(){this.stopSoon();await this._serial(async()=>{for(const r of Object.values(this.state.rules))if(r.status==='ARMED'){r.status='PAUSED';r.message='App closed. All local monitoring paused.';}try{this._persist();}finally{await this.gateway.close?.();}});}
}
module.exports={Engine};
