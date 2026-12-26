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
  if(Math.round(limit*scale)/scale!==limit)throw p.fail('PRICE','盘外限价需明确：1美元以上最多2位小数，以下最多3位。');
}
function checkEthRecord(o) {
  // Schema 2 RTH records have none of these markers. A partial ETH record must
  // never fall through to the old 30-second cancellation or chase machinery.
  if(!['manualEth','extendedPhase','session','timeInForce'].some(k=>Object.hasOwn(o,k))&&!Object.values(ETH_REASON).includes(o.reason))return;
  if(o.manualEth!==true||!['PRE','POST'].includes(o.extendedPhase)||o.session!=='ETH'||o.timeInForce!=='DAY'||
     o.orderType!=='LIMIT'||o.reason!==ETH_REASON[o.side]||manualPhase(o.createdAt)!==o.extendedPhase||
     o.chase!=null||o.ruleId!==null||o.stopAfter!==null||o.cancelAfter!==null||
     !Number.isFinite(o.referencePrice)||o.referencePrice<=0||o.side==='SELL'&&o.basePosition!==o.quantity)
    throw p.fail('STATE','手动盘外限价委托的时段、身份或授权存档不一致。');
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
    if (saved.environment !== 'SIMULATE' || saved.schema !== 2 || !Array.isArray(saved.orders) || !saved.rules || Array.isArray(saved.rules)) throw p.fail('STATE','存档格式或环境不符，新版不会导入旧运行存档。');
    if (saved.account) p.simAccount(saved.account);
    if (saved.orders.length > 5000) throw p.fail('STATE','历史订单超过安全容量，请归档审核，不要删除未核对记录。');
    if(!Number.isSafeInteger(saved.sessionEnd)||saved.sessionEnd<=0||saved.sessionEnd>strategies.nextSessionEnd(this.now())||strategies.nextSessionEnd(saved.sessionEnd-1)!==saved.sessionEnd)throw p.fail('STATE','存档缺少有效美东场界，禁止猜测旧场规则。');
    const ids = new Set(),brokerIds=new Set();
    for (const own of saved.orders) {
      p.symbol(own.symbol); p.quantity(own.quantity); if(own.orderType==='MARKET'){if(!Number.isFinite(own.referencePrice)||own.referencePrice<=0)throw p.fail('STATE','市价风险参考读数无效。');}else p.price(own.limit);
      if (!['LIMIT','MARKET'].includes(own.orderType) || own.side === 'BUY' && own.orderType === 'MARKET' || !['BUY','SELL'].includes(own.side) || !ORDER_STATES.has(own.status) || typeof own.clientId !== 'string' || !/^[A-Za-z0-9_-]{1,32}$/.test(own.clientId) || ids.has(own.clientId) || !Number.isSafeInteger(own.basePosition) || own.basePosition < 0 || !Number.isSafeInteger(own.filledQuantity) || own.filledQuantity < 0 || own.filledQuantity > own.quantity || (own.orderId !== null && (typeof own.orderId !== 'string' || !own.orderId)) || !Number.isSafeInteger(own.createdAt)) throw p.fail('STATE','订单存档不完整；禁止恢复提交。');
      if(own.createdAt<=0||own.createdAt>this.now()+2000||own.status==='FILLED'&&(own.filledQuantity!==own.quantity||!own.orderId)||own.status==='REJECTED'&&own.filledQuantity!==0||own.status==='CANCELLED'&&(!own.orderId||own.filledQuantity>=own.quantity)||own.side==='SELL'&&own.quantity>own.basePosition||own.orderId&&brokerIds.has(own.orderId))throw p.fail('STATE','订单终态、成交股数或编号存档矛盾。');
      ids.add(own.clientId);if(own.orderId)brokerIds.add(own.orderId);
      if (own.stopAfter) { const config={...own.stopAfter}; delete config.autoRollover; this._stopConfig(config, false); }
      checkEthRecord(own);
      C.restore(own);
      if (!p.FINISHED.has(own.status)) own.restored = true;
      if (own.status === 'PREPARED') { own.status = 'UNKNOWN'; own.message = '上次在提交边界退出，禁止重发，等待精确订单对账。'; }
    }
    if ((saved.orders.length || Object.keys(saved.rules).length) && !saved.account) throw p.fail('STATE','有订单或规则的存档缺少绑定账户。');
    this.state.account = accountMetadata(saved.account); this.state.orders = saved.orders;
    const symbols = saved.symbols || [...p.SYMBOLS];
    if (!Array.isArray(symbols) || !symbols.length || symbols.length > p.MAX_SYMBOLS || new Set(symbols).size !== symbols.length) throw p.fail('STATE','存档标的列表无效。');
    symbols.forEach(p.symbol); this.state.symbols = symbols;
    if(saved.orders.some(o=>!symbols.includes(o.symbol)))throw p.fail('STATE','订单存档标的不在观察列表，禁止无行情恢复。');
    this.state.selectedSymbol = symbols.includes(saved.selectedSymbol) ? saved.selectedSymbol : symbols[0];
    for (const [sym, rule] of Object.entries(saved.rules)) {
      p.symbol(sym);
      if (rule.symbol !== sym || !RULE_STATES.has(rule.status) || !['stop','breakout'].includes(rule.kind) || typeof rule.id !== 'string' || !rule.id || !Number.isSafeInteger(rule.createdAt) || !Number.isSafeInteger(rule.expiresAt)) throw p.fail('STATE','策略存档字段无效。');
      if(!symbols.includes(sym)||!/^[A-Za-z0-9_-]{1,32}$/.test(rule.id)||ids.has(rule.id))throw p.fail('STATE','策略存档标的或编号缺失/重复。');ids.add(rule.id);
      strategies.validateRule(rule, this.now());
      if(rule.chase!==undefined&&(typeof rule.chase!=='boolean'||rule.kind!=='breakout'||rule.chase&&rule.limit!=null))throw p.fail('STATE','突破追价授权格式错误。');
      const pending = this.pending().some(o => o.symbol === sym && o.side === 'SELL');
      const terminal = ['COMPLETED','EXPIRED'].includes(rule.status);
      const restoredRule=rule.kind==='stop'?strategies.resetTransientStop(rule,this.now(),{newSession:saved.sessionEnd<=this.now()}):rule;
      if(!terminal&&!this.pending(sym).length)clearSignals(restoredRule);
      this.state.rules[sym] = { ...restoredRule, restored:true, status:terminal ? rule.status : pending ? 'ORDER_PENDING' : 'PAUSED',
        message:terminal ? rule.message : '重启后暂停：重新绑定同一模拟账户、核对订单，再明确恢复规则。' };
    }
    this.state.preferences = saved.preferences && typeof saved.preferences === 'object' && !Array.isArray(saved.preferences) ? saved.preferences : {};
    this._event('restart','新版读取独立存档；没有自动启用/恢复规则，券商已有挂单继续存在。');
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
  _requireBound() { if (!this.bound || !this.state.account) throw p.fail('BIND','请先读取并明确绑定模拟账户。'); p.simAccount(this.state.account); }
  _requireWrite() { this._requireBound(); if (this.stopping || this.storageFault || !this.state.writesEnabled) throw p.fail('READ_ONLY','当前为只读/已暂停，需要明确启用本次模拟提交。'); }
  _confirm(c) { if(c.confirm !== 'SIMULATE') throw p.fail('CONFIRM','必须明确确认这是模拟操作。'); }
  _guardPending(sym,side,previous=null) {
    if(this.uncertain().length) throw p.fail('PENDING','全账户存在未结束且结果不明/待对账订单，不能重复提交。');
    if(this.pending(sym).some(o=>o!==previous) || side === 'BUY' && this.pending().some(o=>o!==previous&&o.side==='BUY')) throw p.fail('PENDING','存在同标的未结束订单或账户在途买单，先核对/撤单；不会重复买卖。');
  }
  _frozen(sym) { const r=this.state.rules[sym]; if(r && ['TRIGGERED','ORDER_PENDING','NEEDS_REVIEW'].includes(r.status)) throw p.fail('RULE_REVIEW','该标的规则需要核对，禁止重复卖出；请核对后恢复或取消规则。'); }
  _id() { const id=this.newId(); if(typeof id!=='string'||!/^[A-Za-z0-9_-]{1,32}$/.test(id)||this.state.orders.some(o=>o.clientId===id)||Object.values(this.state.rules).some(r=>r.id===id)) throw p.fail('DUPLICATE','指令编号重复或无效，未提交。'); return id; }
  _expiry(value) { if(value===undefined) return this.state.sessionEnd; if(!Number.isSafeInteger(value)||value<=this.now()) throw p.fail('EXPIRY','规则时限必须在将来。'); return Math.min(value,this.state.sessionEnd); }
  _stopConfig(input,checkExpiry=true) {
    p.exactFields(input,['price','threshold','lowerMinutes','buffer','trailingPercent','expiresAt','limit']);
    const config={...input};
    if(config.threshold!==undefined) { if(config.price!==undefined) throw p.fail('RULE','价格字段重复。'); config.price=config.threshold; delete config.threshold; }
    if(config.price!==undefined) p.price(config.price);
    if(config.limit!==undefined && config.limit!==null) p.price(config.limit);
    if(config.lowerMinutes!==undefined && ![3,5].includes(config.lowerMinutes)) throw p.fail('RULE','破低仅支持3或5分钟。');
    if(config.buffer!==undefined && !['atr','none'].includes(config.buffer)) throw p.fail('RULE','未知破低缓冲方式。');
    if(config.trailingPercent!==undefined && (!Number.isFinite(config.trailingPercent)||config.trailingPercent<=0||config.trailingPercent>=100)) throw p.fail('RULE','回撤百分比必须大于0、小于100。');
    if(config.price===undefined && config.lowerMinutes===undefined && config.trailingPercent===undefined) throw p.fail('RULE','至少指定一种止损。');
    if(checkExpiry) config.expiresAt=this._expiry(config.expiresAt);
    return config;
  }
  _watch(sym) { p.symbol(sym); if(!this.state.symbols.includes(sym)) { if(this.state.symbols.length>=p.MAX_SYMBOLS) throw p.fail('SYMBOLS','最多同时观察8个标的；已有保护规则不会因切换视图被删除。'); this.state.symbols.push(sym); } this.state.selectedSymbol=sym; }
  _requireRth() {
    if(phaseAt(this.now())!=='RTH')throw p.fail('SESSION','此操作仅限美股正盘；盘前盘后必须单独确认手动限价。');
  }
  _guardEth(symbol,phase,prepared=null) {
    this._requireWrite();
    if(!['PRE','POST'].includes(phase)||manualPhase(this.now())!==phase)throw p.fail('SESSION','不在已确认的盘前或盘后交易时段。');
    if(this.state.account.marginPaper!==true)throw p.fail('ACCOUNT','尚未确认融资融券模拟账户。');
    if(this.state.selectedSymbol!==symbol||!this.state.symbols.includes(symbol))throw p.fail('SYMBOL','盘外限价仅限当前明确选中的股票。');
    if(this.pending().some(o=>o!==prepared))throw p.fail('PENDING','全账户仍有未决订单，无法提交盘外限价。');
    const rule=this.state.rules[symbol];
    if(rule&&!['COMPLETED','EXPIRED'].includes(rule.status))throw p.fail('RULE','该标的存在活动、暂停或待核对的规则，盘外不允许手动买卖。');
  }
  async command(c) {
    if(!c||typeof c.action!=='string'||!Object.hasOwn(COMMANDS,c.action)) throw p.fail('ACTION','不支持该操作；没有REAL、解锁或网页下单接口。');
    const eth=Object.hasOwn(c,'manualEth')||Object.hasOwn(c,'extendedPhase');
    const fields=eth?(c.action==='buy'?[...ETH_FIELDS,'quantity']:ETH_FIELDS):['action',...COMMANDS[c.action]];
    p.exactFields(c,fields);
    // Freeze the meaning at ingress, before priority-close side effects or a
    // queue delay. Neither route is allowed to switch sessions implicitly.
    c=clone(c);
    const receivedAt=this.now();
    const guardNight=at=>{
      if(['enable','cancel-stop','cancel-order'].includes(c.action)&&phaseAt(at)==='OVERNIGHT')
        throw p.fail('SESSION','夜盘仅可查看、核对或暂停，不启用、不取消规则、不撤单。');
    };
    guardNight(receivedAt);
    if(eth){
      if(!['buy','sell-all'].includes(c.action)||c.manualEth!==true||!fields.every(k=>Object.hasOwn(c,k)))throw p.fail('INVALID','盘外仅接受明确确认的手动限价买入或全平。');
      this._confirm(c);p.symbol(c.symbol);ethLimit(c.limit);
      if(c.action==='buy')p.risk(c.quantity,c.limit);
      this._guardEth(c.symbol,c.extendedPhase);
    }else if(RTH_ACTIONS.has(c.action))this._requireRth();
    // Pausing wins over an asynchronous buy preflight already in progress. This
    // never claims that an SDK invocation already made has been cancelled.
    const commandBuyEpoch=c.action==='buy'?(this.closeEpoch.get(c.symbol)||0):null;
    const commandEnableEpoch=this.disableEpoch;
    if(c.chase!==undefined&&(c.chase!==true||c.limit!==undefined||c.max!==undefined))throw p.fail('CHASE','只能明确授权未填限价的普通买入追价。');
    let stoppedOrder;
    if(c.action==='cancel-order'){
      this._confirm(c);this._requireWrite();
      const selected=this.state.orders.find(o=>o.clientId===c.clientId);
      if(selected?.chase){
        stoppedOrder=this.pending().find(o=>C.active(o)&&o.chase.rootId===selected.chase.rootId);
        if(stoppedOrder)this._endChase(stoppedOrder,'用户已终止追价。');
      }
    }
    if(c.action==='disable') { this.state.writesEnabled=false; this.disableEpoch++; this._endAll(null,'已暂停，不再追价。'); }
    if(!eth&&c.action==='sell-all') { this._confirm(c); p.symbol(c.symbol); this._requireWrite(); if(c.limit!==undefined)p.price(c.limit); this.closeEpoch.set(c.symbol,(this.closeEpoch.get(c.symbol)||0)+1); this._endAll(c.symbol,'全部卖出优先，追价已终止。'); }
    return this._serial(async()=>{
      try {
        if(this.stopping) throw p.fail('STOPPING','程序正在退出。');
        guardNight(this.now());
        if(c.action==='accounts') { const data=await this.gateway.request('accounts'); if(!data||!Array.isArray(data.accounts)) throw p.fail('ACCOUNT','模拟账户列表无效。'); for(const a of data.accounts){p.simAccount(a);if(a.market!=='US'||a.status!=='ACTIVE')throw p.fail('ACCOUNT','账户不是有效美股模拟账户。');} return data; }
        if(c.action==='watch') { this._watch(c.symbol); this._persist(); if(this.bound){await this._readMarket(c.symbol);await this._readSnapshot(c.symbol);await this._reconcile();} return this.view(); }
        if(c.action==='bind') {
          if(this.state.account && c.accountId!==this.state.account.accountId && (this.state.orders.length||Object.keys(this.state.rules).length)) throw p.fail('ACCOUNT','已有存档的账户不可直接替换。');
          if(this.state.writesEnabled) throw p.fail('READ_ONLY','请先暂停提交，再绑定账户。');
          const a=p.simAccount(await this.gateway.request('bind',{accountId:c.accountId})); if(a.accountId!==c.accountId)throw p.fail('ACCOUNT','账户绑定不一致。');
          this.state.account=a; this.bound=true; this.state.data={}; this._persist(); this._event('bound','已绑定明确模拟账户，仍为只读。'); await this._refresh(true); return this.view();
        }
        this._requireBound();
        if(c.action==='enable') {
          if(c.confirm!=='ENABLE_SIMULATE'||this.storageFault)throw p.fail('CONFIRM','请明确确认启用模拟提交。');
          const confirmed=p.simAccount(await this.gateway.request('bind',{accountId:this.state.account.accountId})); if(confirmed.accountId!==this.state.account.accountId)throw p.fail('ACCOUNT','启用前账户不一致。');
          guardNight(this.now());
          if(commandEnableEpoch!==this.disableEpoch)throw p.fail('SUPERSEDED','启用请求已被更新的暂停操作取代。');
          if(this.stopping||this.storageFault)throw p.fail('READ_ONLY','程序正在退出或存储异常，不能启用。');
          this.state.account={...confirmed,marginPaper:this.state.account.marginPaper===true&&confirmed.marginPaper===true};
          this.state.writesEnabled=true; this._event('enabled','已允许本次进程模拟提交；暂停规则仍须明确恢复。');return this.view();
        }
        if(c.action==='disable') { for(const r of Object.values(this.state.rules))if(r.status==='ARMED'){r.status='PAUSED';r.message='已暂停模拟提交，本地规则当前不会下单。';}this._event('disabled','已暂停新提交；券商已有挂单不会自动撤销。');this._persist();return this.view(); }
        if(['refresh','reconcile'].includes(c.action)) {await this._refresh(true);return this.view();}
        const sym=c.symbol===undefined?null:p.symbol(c.symbol);
        if(eth){
          if(commandEnableEpoch!==this.disableEpoch)throw p.fail('SUPERSEDED','盘外请求已被暂停操作取代。');
          await this._submitEth(c,receivedAt);return this.view();
        }
        if(RTH_ACTIONS.has(c.action)){
          this._requireRth();
          if(this.now()<receivedAt||this.now()>=windowAt(receivedAt).endsAt)throw p.fail('SESSION','正盘时段已变化。');
        }
        if(sym&&!this.state.symbols.includes(sym))this._watch(sym);
        if(c.action==='capacity') {p.price(c.limit);const data=await this._orderRead('capacity',{symbol:sym,limit:c.limit,orderType:'LIMIT'});return {...data,maxEnabled:p.MAX_ENABLED};}
        this._confirm(c);
        if(c.action==='cancel-stop') {
          const r=this.state.rules[sym];if(!r)throw p.fail('RULE','没有这条本地规则。');
          if(this.pending(sym).length)throw p.fail('PENDING','存在同标的在途订单，先撤自有余量并核对；取消规则不能取消券商订单或未结算的买后授权。');
          delete this.state.rules[sym];this._event('rule-cancelled',`${sym} 全部本地止损/突破组件已取消，没有撤销券商订单。`);this._persist();return this.view();
        }
        this._requireWrite();
        if(c.action==='cancel-order'){
          if(stoppedOrder){
            this._persist();
            if(stoppedOrder.clientId!==c.clientId)throw p.fail('CHANGED','追价已停止；订单已换号，未撤其他编号，请核对最新订单。');
            if(stoppedOrder.cancelAttempted||p.FINISHED.has(stoppedOrder.status))return this.view();
          }
          await this._cancel(c.clientId,false,null,true);return this.view();
        }
        if(c.action==='set-buffer'){
          if(!['atr','none'].includes(c.buffer))throw p.fail('RULE','未知破低缓冲。');
          const r=this.state.rules[sym];if(r?.kind==='stop'&&r.lowerMinutes){this._guardPending(sym,'SELL');this._frozen(sym);this.state.rules[sym]=strategies.modifyStop(r,{buffer:c.buffer},this.now());}
          this.state.preferences[sym]={...(this.state.preferences[sym]||{}),buffer:c.buffer};this._persist();return this.view();
        }
        if(['set-stop','arm-stop','resume-stop','set-breakout'].includes(c.action)){await this._ruleCommand(c,sym);return this.view();}
        if(c.action==='buy') {
          if(commandBuyEpoch!==(this.closeEpoch.get(sym)||0))throw p.fail('SUPERSEDED','这笔排队买入已被更新的全平操作取代，不能重新开仓。');
          this._frozen(sym);const r=this.state.rules[sym];
          if(r&&!['COMPLETED','EXPIRED'].includes(r.status)&&(r.kind!=='stop'||r.status!=='ARMED'))throw p.fail('RULE','只有正在监听的止损允许加仓；先恢复或取消暂停规则。');
          if(r?.status==='ARMED'&&c.stopAfter)throw p.fail('RULE','加仓保留现有组合止损，不能同时替换买后规则。');
          if(c.max!==undefined&&c.max!==true)throw p.fail('MAX','Max参数必须为true或省略。');
          if(c.max&&!p.MAX_ENABLED)throw p.fail('MAX_DISABLED','原版Max上线开关为关闭，本版同样默认禁用，未开启自动最大仓位。');
          let stopAfter=c.stopAfter?this._stopConfig(c.stopAfter):null;
          if(stopAfter)stopAfter.autoRollover=c.stopAfter.expiresAt===undefined;
          await this._submit({symbol:sym,side:'BUY',quantity:c.quantity,limit:c.limit,max:c.max===true,chase:c.chase===true,stopAfter,expiresAt:c.expiresAt,reason:r?.status==='ARMED'?'addon':'manual-buy'});
        } else if(c.action==='sell-all'){
          // Do not let a waiting breakout re-open the symbol after a close,
          // even if the close subsequently discovers an already flat account.
          const waiting=this.state.rules[sym];
          if(waiting?.kind==='breakout'&&waiting.status==='ARMED'){
            waiting.status='PAUSED';waiting.message='全平优先，突破买入已暂停。';this._persist();
          }
          const pendingBuy=this.pending(sym).find(o=>o.side==='BUY'&&o.chase);
          if(pendingBuy){
            this._persist();
            if(!pendingBuy.cancelAttempted&&!pendingBuy.restored&&['WORKING','PARTIAL'].includes(pendingBuy.status))await this._cancel(pendingBuy.clientId);
            throw p.fail('PENDING','已终止追价；请先核实买单余量、成交及持仓，再明确全部卖出。本次没有卖出。');
          }
          this._frozen(sym);await this._submit({symbol:sym,side:'SELL',limit:c.limit,reason:'manual-close'});}
        return this.view();
      }catch(e){this.state.error=e.message;this._event('error',e.message);throw e;}
    });
  }
  async _ruleCommand(c,sym) {
    this._guardPending(sym,'SELL');if(c.action!=='resume-stop')this._frozen(sym);
    const current=this.state.rules[sym]; const snapshot=await this._readSnapshot(sym);this._requireWrite();this._requireRth();
    if(p.working(snapshot.orders).length)throw p.fail('WORKING','有券商挂单，不能修改保护或突破规则。');
    if(c.action==='resume-stop') {
      if(!current||!['PAUSED','NEEDS_REVIEW'].includes(current.status))throw p.fail('RULE','仅暂停/待核对规则可明确恢复。');
      if(current.expiresAt<=this.now())throw p.fail('EXPIRY','规则已过期，请重新设置，不能复活旧指令。');
      if((current.chase===true)!==(c.chase===true))throw p.fail('CHASE','恢复授权与原规则不符；有限追价必须再次明确确认。');
      strategies.validateRule(current,this.now());current.status='ARMED';current.restored=false;current.message='用户已核对并明确恢复；依赖本机运行和有效行情。';current.updatedAt=this.now();this._persist();return;
    }
    if(c.action==='set-breakout') {
      if(current&&!['COMPLETED','EXPIRED'].includes(current.status))throw p.fail('RULE','已有规则，请先明确取消后再设突破买入。');
      p.price(c.threshold);p.quantity(c.quantity);if(c.limit!==undefined){p.price(c.limit);if(c.limit<c.threshold)throw p.fail('LIMIT','买入最高价不能低于突破价。');}
      const stopAfter=c.stopAfter?this._stopConfig(c.stopAfter):null;
      if(stopAfter)stopAfter.autoRollover=c.stopAfter.expiresAt===undefined;
      if(stopAfter?.price>=c.threshold)throw p.fail('RULE','买后止损价必须低于突破价。');
      const r=strategies.createBreakout({symbol:sym,threshold:c.threshold,quantity:c.quantity,expiresAt:this._expiry(c.expiresAt)},this.now());
      Object.assign(r,{id:this._id(),kind:'breakout',status:'ARMED',chase:c.chase===true,limit:c.limit??null,stopAfter,autoRollover:false,message:'等待新鲜成交价从不高于阈值严格向上穿越；不会按旧价格追买。'});this.state.rules[sym]=r;
    } else {
      if(current?.kind==='breakout'&&!['COMPLETED','EXPIRED'].includes(current.status))throw p.fail('RULE','不能静默替换突破规则，请先取消。');
      const patch=c.action==='arm-stop'?{price:c.threshold,limit:c.limit}:Object.fromEntries(Object.entries(c).filter(([k])=>!['action','symbol','confirm'].includes(k)));
      const config=this._stopConfig(patch);if(config.limit!=null&&config.price!=null&&config.limit>config.price)throw p.fail('LIMIT','止损卖出限价不能高于价格触发位；限价不保证成交。');
      if(snapshot.position.quantity!==snapshot.position.canSellQuantity)throw p.fail('POSITION','持仓尚未全部可卖，不能声称全仓保护已就绪。');
      let r;
      if(current?.kind==='stop'&&current.status==='ARMED') {
        const changed={...config};if(c.expiresAt===undefined)delete changed.expiresAt;
        r=strategies.modifyStop(current,changed,this.now());
        if(c.expiresAt!==undefined){r.autoRollover=false;r.expiresAt=config.expiresAt;}
      }else{r=strategies.createStop({symbol:sym,...config},this.now());Object.assign(r,{id:this._id(),kind:'stop',status:'ARMED',autoRollover:c.expiresAt===undefined});}
      if(Object.hasOwn(patch,'limit'))r.limit=patch.limit;else if(r.limit===undefined)r.limit=null;
      r.message=snapshot.position.quantity?'组合止损作用于全部持仓；只有新鲜行情且持仓/挂单可核实才提交。':'空仓待命：持仓出现后按已授权全仓规则监听。';
      r.version=(current?.version||0)+1;this.state.rules[sym]=r;
    }
    this._event('rule-set',`${sym} 已设置${this.state.rules[sym].kind==='stop'?'组合止损':'突破买入'}，最晚到规则时限；仅模拟。`);this._persist();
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
          throw p.fail('SESSION','盘外行情时段、标的或时间不符。');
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
    d.error=[d.extendedError,d.snapshotError].filter(Boolean).join('；')||null;d.observedAt=this.now();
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
        this._endChase(own,over?'最新成交价超过1%总上限。':d.quoteError||'买入条件已失效。',true);
        this._persist();
      }
    }
    try{d.bars=p.bars(await this.gateway.request('bars',{symbol:sym}),sym,this.now());d.barsError=null;}catch(e){d.bars=null;d.barsError=e.message;}
    d.error=[d.quoteError,d.snapshotError].filter(Boolean).join('；')||null;d.observedAt=this.now();
  }
  async _refresh(force=false){
    this._requireBound();this.state.error=this.storageFault?'状态存储故障，已禁用提交。':null;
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
        if(!result||result.environment!=='SIMULATE'||result.accountId!==this.state.account.accountId||!result.snapshots||Object.keys(result.snapshots).length!==this.state.symbols.length)throw p.fail('ACCOUNT','账户级持仓快照身份/覆盖范围不明确。');
        const checked={};for(const sym of this.state.symbols)checked[sym]=p.snapshot(result.snapshots[sym],this.state.account,sym,this.now());
        for(const sym of this.state.symbols){const d=this._data(sym);d.snapshot=checked[sym];d.snapshotError=null;}
      }catch(e){this._endAll(null,'账户核对失败，不再追价。');for(const sym of this.state.symbols){const d=this._data(sym);d.snapshot=null;d.snapshotError=e.message;}this.state.error=e.message;}
    }
    this._clearOutsideWindow(this.state);
    if(phaseAt(this.now())!=='RTH'&&this.pending().some(C.active)){
      this._endAll(null,'已离开正盘，终止追价；未自动撤销在途订单。');this._persist();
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
      if(this.state.account.accountId!==accountId)throw p.fail('ACCOUNT','盘外委托账户已变更。');
      if(this.now()<receivedAt||this.now()>=validUntil)throw p.fail('EXPIRY','盘外确认或核验凭据已过期，没有提交。');
    };
    guard();
    const s=await this._readSnapshot(symbol);
    guard();
    if(s.observedAt>this.now()||s.observedAt<receivedAt)throw p.fail('STALE','缺少本次确认后新读取的账户快照。');
    if(!Array.isArray(s.accountOrders))throw p.fail('ORDER_DATA','无法核对全账户挂单。');
    for(const order of s.accountOrders)p.validateOrder(order,p.symbol(order?.symbol));
    if(p.working(s.accountOrders).length||p.working(s.orders).length)throw p.fail('WORKING','全账户有挂单，盘外不允许重复委托。');
    if(s.position.quantity!==s.position.canSellQuantity||side==='SELL'&&!s.position.quantity)
      throw p.fail('POSITION','当前持仓不可全部卖出或没有可卖仓位。');
    const quantity=side==='BUY'?c.quantity:s.position.quantity;
    p.risk(quantity,limit);
    if(side==='BUY'&&(!Number.isFinite(s.cashAvailable)||s.cashAvailable<quantity*limit+1))
      throw p.fail('CASH','模拟现金不足或未知，不使用融资购买力。');
    const evidence=await this._orderRead('eth-preflight',{symbol,phase,accountId,environment:'SIMULATE',limit,side,quantity});
    const verify=prepared=>{
      guard(prepared);
      const now=this.now();
      p.snapshot(s,this.state.account,symbol,now);
      const q=verifyEth(evidence,this.state.account,symbol,phase,now);
      if(q.observedAt<s.observedAt||q.marketStateAt<s.observedAt)throw p.fail('STALE','盘外委托须在账户快照后重新核实时段和行情。');
      return q;
    };
    const q=verify();
    validUntil=Math.min(validUntil,s.observedAt+15000,q.marketStateAt+5000,q.observedAt+5000,q.tradeTime+15000);
    guard();
    if(this.state.orders.length>=5000)throw p.fail('HISTORY','历史记录达到上限，请人工归档审核。');
    const own={clientId:this._id(),orderId:null,symbol,side,quantity,limit,orderType:'LIMIT',referencePrice:q.price,
      manualEth:true,extendedPhase:phase,session:'ETH',timeInForce:'DAY',status:'PREPARED',filledQuantity:0,filledAveragePrice:null,
      basePosition:s.position.quantity,createdAt:this.now(),updatedAt:this.now(),reason:ETH_REASON[side],ruleId:null,stopAfter:null,
      cancelAttempted:false,cancelAfter:null,message:`${phase} 手动限价 ETH DAY，等待唯一模拟券商回执。`};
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
    if(this.now()>=deadline||side==='BUY'&&(this.closeEpoch.get(symbol)||0)!==epoch)throw p.fail('SUPERSEDED','买入已过期或被更新的全平操作取代，没有提交。');
    if(p.working(s.orders).length)throw p.fail('WORKING','该标的已有挂单，不会撤销不属于本程序的订单或重复提交。');
    let orderType='LIMIT',referencePrice=quote.price;
    if(side==='SELL') {quantity=s.position.quantity;if(!quantity||quantity!==s.position.canSellQuantity)throw p.fail('POSITION','全部持仓不可卖或已空仓，禁止按旧数量卖出。');if(limit===undefined||limit===null){orderType='MARKET';limit=0;}}
    else {
      if(chase){
        if(limit!=null||max||s.position.quantity!==s.position.canSellQuantity)throw p.fail('CHASE','有限追价要求未填限价且原持仓已全部可卖。');
        if(previous){
          C.proof(previous,s);
          this._guardPending(symbol,'BUY',previous);
          if(this.pending().some(o=>o!==previous))throw p.fail('CHASE','有其他委托未核清。');
        }
        limit=C.offer(quote.price,previous?.chase.cap??C.capAt(quote.price));
        if(previous&&limit<=previous.limit)throw p.fail('CHASE','行情回落或无需提价，撤后不再追买。');
        if(reason==='breakout'){
          const r=this.state.rules[symbol];
          if(!r?.chase||r.id!==ruleId||quote.price<=r.threshold||r.status!==(previous?'ORDER_PENDING':'TRIGGERED'))throw p.fail('CHASE','突破条件或授权已失效。');
        }
        if(reason==='addon')await this._verifyAddon(symbol,quote);
        if(stopAfter?.price>=quote.price)throw p.fail('CHASE','买后止损价已触及，停止买入。');
      }else if(limit===undefined||limit===null)limit=p.ceilPrice(quote.price*(1+C.limits.buyProtectionPercent/100));else p.price(limit);
      if(max){if(!p.MAX_ENABLED)throw p.fail('MAX_DISABLED','Max未启用。');const capacity=await this._orderRead('capacity',{symbol,limit,orderType:'LIMIT'});quantity=strategies.maxQuantity({cashAvailable:s.cashAvailable,limit,capacity:capacity.maxCashBuy,maxQuantity:p.MAX_QUANTITY,maxNotional:p.MAX_NOTIONAL}).quantity;}
      p.quantity(quantity);
      if(chase&&s.position.quantity>0)p.risk(s.position.quantity+quantity,Math.max(limit,p.ceilPrice(referencePrice)));
      if(!Number.isFinite(s.cashAvailable)||s.cashAvailable<quantity*limit+1)throw p.fail('CASH','模拟现金不足或未知，不使用融资购买力。');
      if((chase||stopAfter||reason==='addon')&&s.position.quantity+quantity>p.MAX_QUANTITY)throw p.fail('QUANTITY','买后全仓超出安全股数上限，不能接受这条保护授权。');
    }
    p.risk(quantity,orderType==='MARKET'?p.ceilPrice(referencePrice):limit);
    let validUntil=deadline;
    if(side==='SELL'&&ruleId&&reason==='price'){
      const liveRule=this.state.rules[symbol];
      if(!liveRule||liveRule.id!==ruleId||!Number.isFinite(liveRule.price)||quote.price>=liveRule.price)throw p.fail('PRICE_RECHECK','新鲜价格已回到止损线上或规则已改变，没有发单，继续监听。');
    }
    if(side==='SELL'&&ruleId&&reason==='lower-low'){
      const liveRule=this.state.rules[symbol];
      if(!liveRule||liveRule.id!==ruleId)throw p.fail('RULE_CHANGED','保护规则已改变，没有提交。');
      const bars=p.bars(await this.gateway.request('bars',{symbol}),symbol,this.now());this._data(symbol).bars=bars;
      const verification=strategies.verifyLower(liveRule,{symbol,bars,quote,now:this.now()});
      Object.assign(liveRule,verification.rule);
      for(const note of verification.notes||[])this._event(note.code,note.message);
      this._persist();
      if(!verification.valid)throw p.fail('LOWER_RECHECK','最新破低证据已改变或K线不可核实，没有发单，继续监听。');
      liveRule.lastSignal=verification.signal;
      validUntil=Math.min(validUntil,(Math.floor(this.now()/60000)+1)*60000);
    }
    if(side==='SELL'&&ruleId&&reason==='trailing'){
      const liveRule=this.state.rules[symbol];
      if(!liveRule||liveRule.id!==ruleId)throw p.fail('RULE_CHANGED','保护规则已改变，没有提交。');
      const bars=p.bars(await this.gateway.request('bars',{symbol}),symbol,this.now());this._data(symbol).bars=bars;
      const verification=strategies.verifyTrailing(liveRule,{symbol,bars,now:this.now()});
      Object.assign(liveRule,verification.rule);
      for(const note of verification.notes||[])this._event(note.code,note.message);
      this._persist();
      if(!verification.valid)throw p.fail('TRAILING_RECHECK','最新已收盘价不再跌破回撤线或K线不可核实，没有发单。');
      validUntil=Math.min(validUntil,(Math.floor(this.now()/60000)+1)*60000);
    }
    this._requireWrite();p.snapshot(s,this.state.account,symbol,this.now());p.quote(quote,symbol,this.now());
    if(this.now()>=validUntil)throw p.fail('EXPIRY','指令时限已过，未提交。');
    if(side==='BUY'&&(this.closeEpoch.get(symbol)||0)!==epoch)throw p.fail('SUPERSEDED','全平优先，已取消尚未提交的加仓意图。');
    if(this.state.orders.length>=5000)throw p.fail('HISTORY','历史记录达到上限，请人工归档审核。');
    const own={clientId:this._id(),orderId:null,symbol,side,quantity,limit,orderType,referencePrice,status:'PREPARED',filledQuantity:0,filledAveragePrice:null,basePosition:s.position.quantity,createdAt:this.now(),updatedAt:this.now(),stopAfter,reason,ruleId,cancelAttempted:false,cancelAfter:side==='BUY'?this.now()+30000:null,message:'已持久化提交意图，等待唯一模拟券商回执。'};
    if(chase){
      const expiry=Math.min(expiresAt??this.state.sessionEnd,stopAfter?.expiresAt??Infinity,reason==='addon'?this.state.rules[symbol].expiresAt:Infinity);
      own.chase=previous?C.child(previous,own.createdAt):C.create(own.clientId,quote.price,own.createdAt,expiry);
      validUntil=Math.min(validUntil,own.chase.until,quote.observedAt+5000,quote.tradeTime+15000);
      if(this.now()>=validUntil)throw p.fail('EXPIRY','有限追价或行情时限已过。');
      own.cancelAfter=own.chase.until;
      if(previous){previous.chase.phase='REPLACED';previous.chase.ready=false;previous.chase.replacedBy=own.clientId;}
    }
    return this._place(own,validUntil,previous,()=>{
      this._requireRth();p.snapshot(s,this.state.account,symbol,this.now());p.quote(quote,symbol,this.now());
      if(side==='BUY'&&(this.closeEpoch.get(symbol)||0)!==epoch)throw p.fail('SUPERSEDED','全平优先，未提交买入。');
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
      if(this.now()>=validUntil)throw p.fail('EXPIRY','提交凭据已过期，未发单。');
      const args={environment:'SIMULATE',accountId:this.state.account.accountId,symbol,side,quantity,limit,orderType,clientId:own.clientId,validUntil};if(orderType==='MARKET'){delete args.limit;args.referencePrice=referencePrice;}
      if(eth)Object.assign(args,{manualEth:true,extendedPhase:own.extendedPhase});
      if(previous)args.chaseGuard=C.guard(previous,own.chase);
      const ack=await this._orderRead('place',args);
      if(!validAck(ack,args,eth)||ack.clientId!==own.clientId)
        throw p.fail('ACK','提交回执缺失或身份不匹配，禁止重发。',true);
      if(this.state.orders.some(o=>o!==own&&o.orderId===ack.orderId))throw p.fail('ACK','模拟订单编号重复，请人工核实。',true);
      own.orderId=ack.orderId;own.status='WORKING';own.message=`收到模拟订单号，${route}${orderType==='MARKET'?'市价':'限价 '+limit}，尚未证明成交。`;
      if(C.active(own)){
        own.chase.nextAt=this.now()+C.limits.chaseIntervalMs;
        this._event('chase',`${symbol} 有限追价 ${own.chase.round}/10；首次参考 ${own.chase.anchor}，硬上限 ${own.chase.cap}，本单 ${limit}。`);
      }
      if(!eth&&side==='SELL'&&this.state.rules[symbol]){this.state.rules[symbol].status='ORDER_PENDING';this.state.rules[symbol].message='卖单已发，等待订单终态与持仓；禁止重复卖出。';}
      this._event('submitted',`${symbol} ${side} ${quantity} 股 ${route}${orderType==='MARKET'?'市价':'限价 '+limit}，仅模拟，等待核实。`);
    }catch(e){
      own.status=e.unknown===false?'REJECTED':'UNKNOWN';own.message=e.message;this._endChase(own,'提交未确认或被拒，停止追价。');
      const r=this.state.rules[symbol];if(!eth&&side==='SELL'&&r){if(e.unknown===false){if(ruleId===r.id&&r.kind==='stop'&&r.status==='TRIGGERED'){Object.assign(r,strategies.rearmStop(r,r.lastSignal||{kind:reason},this.now()));r.status=this.state.writesEnabled?'ARMED':'PAUSED';r.retryAfter=this.now()+15000;}r.message='已明确未发送，保留原规则授权状态；暂停规则没有自动恢复。';}else{r.status='NEEDS_REVIEW';r.message='卖单结果不明，保留规则但冻结，绝不重发。';}}
      this._event('submit-error',`${symbol} ${own.status}：${e.message}`);this.state.error=e.message;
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
        throw p.fail('IDENTITY','盘外委托限价、状态或成交数量矛盾。');
      const matches=snapshot.accountOrders?.filter(o=>o.orderId===order.orderId||o.clientId===own.clientId);
      if(matches?.length!==1||matches[0].orderId!==order.orderId||matches[0].limit!==order.limit||matches[0].status!==order.status||
         matches[0].filledQuantity!==order.filledQuantity||this.state.orders.some(o=>o!==own&&o.orderId===order.orderId))
        throw p.fail('IDENTITY','盘外订单与账户级记录不一致，必须先人工核对。');
      p.matching(own,matches[0]);
      if(snapshot.observedAt>this.now()||snapshot.observedAt<own.createdAt)throw p.fail('IDENTITY','盘外委托的账户快照时间异常。');
    }
    if(order.filledQuantity<own.filledQuantity)throw p.fail('FILL_REVERSED','累计成交减少，需要人工核对。');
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
        if(candidates.length!==1){this._endChase(own,'对账缺单或订单不唯一。');own.status='UNKNOWN';own.message=candidates.length?'订单候选不唯一，禁止猜测/重发。':'当前订单缺失不代表未执行，保留待核对锁。';changed=true;continue;}
        const o=this._matchOrder(own,candidates[0],s);
        own.orderId=o.orderId;own.filledQuantity=o.filledQuantity;own.filledAveragePrice=o.filledAveragePrice??null;own.updatedAt=this.now();
        if(C.active(own)){
          const c=own.chase;
          if(o.filledQuantity>0)this._endChase(own,'已有成交，停止追价、不补买。',true);
          else if(o.status==='CANCELLED_ALL'&&c.phase==='CANCELLING'&&c.ack){
            try{C.proof(own,s);c.ready=true;}catch(e){this._endChase(own,e.message);}
          }else if(p.TERMINAL.has(o.status))this._endChase(own,'非本轮确认的全撤终态，不重挂。');
          else if(s.position.quantity!==own.basePosition||s.position.canSellQuantity!==own.basePosition||p.working(s.accountOrders??s.orders).some(other=>other.orderId!==own.orderId)||
            (o.status!=='SUBMITTED'&&!(c.phase==='CANCELLING'&&o.status==='CANCELLING_ALL')))this._endChase(own,'持仓、挂单或状态异常，不再追价。');
        }
        if(!p.TERMINAL.has(o.status)){
          own.status=!p.KNOWN_WORKING.has(o.status)?'UNKNOWN':own.cancelAttempted?'CANCEL_REQUESTED':o.filledQuantity>0?'PARTIAL':'WORKING';
          own.message=own.cancelNotSent?'此前撤单未送出，委托仍在途，请核对后手动精确撤销。':`券商 ${o.status}，累计成交 ${o.filledQuantity}/${own.quantity}；${own.side==='BUY'&&own.stopAfter?'未终态部分成交尚未接上买后全仓止损。':'等待终态，不重复提交。'}`;changed=true;continue;
        }
        const expected=own.basePosition+(own.side==='BUY'?own.filledQuantity:-own.filledQuantity);
        if(expected<0||s.position.quantity!==expected||p.working(s.orders).length){own.status='SETTLING';own.message=`终态 ${o.status}，持仓/挂单尚未对齐；期望 ${expected}，实际 ${s.position.quantity}，禁止重复提交。`;changed=true;continue;}
        own.status=o.status==='FILLED_ALL'?'FILLED':['CANCELLED_ALL','CANCELLED_PART'].includes(o.status)?'CANCELLED':'REJECTED';
        own.message=`已核对 ${o.status}，实际成交 ${own.filledQuantity}/${own.quantity}，持仓 ${s.position.quantity}${own.filledAveragePrice===null?'':`，累计成交均价 ${own.filledAveragePrice}`}。`;
        this._event('settled',`${own.symbol} ${own.message}`);
        if(own.side==='BUY'&&own.stopAfter&&own.filledQuantity>0){
          const config={...own.stopAfter};delete config.autoRollover;
          const expired=config.expiresAt<=this.now();
          const r=strategies.createStop({symbol:own.symbol,...config,expiresAt:expired?this.now()+1:config.expiresAt},this.now());
          if(expired){r.expiresAt=config.expiresAt;r.createdAt=Math.min(own.createdAt,r.expiresAt-1);}
          const canArm=!own.restored&&this.state.writesEnabled&&s.position.canSellQuantity===s.position.quantity&&own.stopAfter.expiresAt>this.now();
          Object.assign(r,{id:this._id(),kind:'stop',status:canArm?'ARMED':own.stopAfter.expiresAt<=this.now()?'EXPIRED':'PAUSED',limit:own.stopAfter.limit??null,autoRollover:own.stopAfter.autoRollover===true,message:canArm?'已按实际成交与全仓持仓接上买后组合止损。':'买入已核对，但保护未自动恢复/已过期，请核对并明确设置。'});
          this.state.rules[own.symbol]=r;this._event('rule-chain',`${own.symbol} 买后规则${canArm?'已生效':'未生效'}，作用于全部 ${s.position.quantity} 股。`);
        }
        if(!C.active(own)&&own.side==='BUY'&&this.state.rules[own.symbol]?.kind==='breakout'&&this.state.rules[own.symbol].id===own.ruleId){const r=this.state.rules[own.symbol];r.status=own.filledQuantity>0?'COMPLETED':'PAUSED';r.message='突破单已核对，不会重新触发同一买入指令。';}
        if(!own.manualEth&&own.side==='SELL'&&this.state.rules[own.symbol]){const r=this.state.rules[own.symbol];r.status=s.position.quantity===0?'COMPLETED':'NEEDS_REVIEW';r.message=s.position.quantity===0?'已核对空仓。':`仍有 ${s.position.quantity} 股；保护记录保留，部分成交不自动重卖，请明确恢复。`;r.updatedAt=this.now();}
        changed=true;
      }catch(e){this._endChase(own,e.message);if(e.code==='STALE')continue;own.status='UNKNOWN';own.message=e.message;this.state.error=e.message;changed=true;}
    }
    if(changed)this._persist();this._syncBlocked();
  }
  async _cancel(clientId,reprice=false,checked=null,manual=false){
    const own=this.pending().find(o=>o.clientId===clientId);if(!own||!own.orderId)throw p.fail('ORDER','只能撤销本程序有明确订单号的未结束订单。');
    const checkRoute=()=>{
      this._requireWrite();
      if(manual&&['OVERNIGHT','CLOSED'].includes(phaseAt(this.now())))throw p.fail('SESSION','夜盘和休市不发送撤单，请只读核对。');
      if(!manual){
        this._requireRth();
        const w=windowAt(own.createdAt);
        if(w.phase!=='RTH'||this.now()<own.createdAt||this.now()>=w.endsAt)
          throw p.fail('SESSION','原正盘已结束，不跨场自动撤单，请人工核对。');
      }
      if(own.manualEth&&(!manual||reprice||this.state.account.marginPaper!==true))throw p.fail('ORDER','盘外委托仅允许明确核实后的手动撤单。');
    };
    checkRoute();
    if(own.cancelAttempted)throw p.fail('CANCEL_PENDING','已经请求过撤单，等待券商终态；不重复请求。');
    if(!reprice)this._endChase(own,'仅撤余量，不再重挂。');
    const s=checked?p.snapshot(checked,this.state.account,own.symbol,this.now()):await this._readSnapshot(own.symbol);
    const candidates=s.orders.filter(o=>o.orderId===own.orderId||o.clientId===own.clientId);
    if(candidates.length!==1)throw p.fail('ORDER','查不到唯一明确订单，不猜测。');
    checkRoute();
    const o=this._matchOrder(own,candidates[0],s);
    if(p.TERMINAL.has(o.status)){await this._reconcile();return;}
    if(!['SUBMITTED','FILLED_PART'].includes(o.status))throw p.fail('ORDER','订单状态不明确，不能自动撤销。');
    if(reprice){
      if(!C.active(own)||own.chase.phase!=='WATCH'||o.status!=='SUBMITTED'||o.filledQuantity!==0||own.filledQuantity!==0||o.orderType!=='LIMIT')throw p.fail('CHASE','没有唯一零成交的有效限价委托。');
      own.chase.phase='CANCELLING';own.chase.ack=false;
    }
    this._requireWrite();own.status='CANCEL_REQUESTED';own.cancelAttempted=true;own.cancelNotSent=false;own.message='已记录撤单请求，尚未终态，不代表余量已撤销。';this._persist();
    try{
      checkRoute();
      const args={environment:'SIMULATE',accountId:this.state.account.accountId,symbol:own.symbol,orderId:own.orderId,clientId};
      if(own.manualEth)args.session='ETH';
      if(!manual)args.validUntil=windowAt(own.createdAt).endsAt;
      const ack=await this._orderRead('cancel',args);
      if(!validAck(ack,args,own.manualEth)||ack.orderId!==own.orderId||ack.cancelRequested!==true)throw p.fail('ACK','撤单回执不明确。',true);
      if(reprice&&C.active(own)){own.chase.ack=true;own.chase.nextAt=this.now()+1000;}
      this._event('cancel-requested',`${own.symbol} 请求撤销自有订单剩余部分，等待部分成交与终态。`);
    }catch(e){
      this._endChase(own,'撤单未确认，停止追价。');
      if(e.unknown===false&&e.code!=='DUPLICATE_CANCEL'){
        // Only a worker-proven preflight failure permits a future explicit
        // cancel. Do not loop, reprice or advertise a nonexistent request.
        own.cancelAttempted=false;own.cancelNotSent=true;own.cancelAfter=null;
        own.status=o.filledQuantity>0?'PARTIAL':'WORKING';
        own.message=`撤单未发出：${e.message}；请核对并手动精确撤销。`;
      }else{
        own.status='UNKNOWN';own.message=`撤单未确认：${e.message}`;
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
    this._event('chase-ended',`${own.symbol} 追价结束（${c.round}/10）：${reason}`);
  }
  _endAll(symbol,reason,withdraw=false){
    for(const own of this.pending(symbol))this._endChase(own,reason,withdraw);
  }
  _dueChase(){
    if(!this.state.writesEnabled||this.storageFault)return null;
    const own=this.pending().find(C.active);
    if(!own)return null;
    const c=own.chase;
    if(this.now()>=c.until||this.now()<own.createdAt){this._endChase(own,'授权到期或时钟异常。',true);this._persist();return null;}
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
    if(!r||r.kind!=='stop'||r.status!=='ARMED'||r.deferredTrigger||r.retryAfter>this.now()||this.now()>=r.expiresAt||r.price&&quote.price<r.price)throw p.fail('CHASE_STOP','已有保护触发或不可用，不再加仓。');
    if(!r.lower&&!r.trailing)return;
    const bars=p.bars(await this.gateway.request('bars',{symbol}),symbol,this.now());
    const result=strategies.evaluateStop(r,{symbol,bars,quote,now:this.now()});
    if(result.signal||result.rule.trailing?.feedError||result.rule.lower?.blindSince)throw p.fail('CHASE_STOP','加仓前保护复核触发或行情不明。');
  }
  async _chaseTick(due){
    const own=this.pending().find(C.active);if(!own)return;
    const c=own.chase,sym=own.symbol,d=this._data(sym);
    try{
      this._requireWrite();
      if(this.uncertain().length||this.pending().some(o=>o!==own)||d.snapshotError||d.quoteError)throw p.fail('CHASE','订单、行情或持仓无法核清，终止追价。');
      const q=p.quote(d.quote,sym,this.now());
      const rule=this.state.rules[sym];
      if(own.reason==='addon'&&(rule?.status!=='ARMED'||rule.deferredTrigger||rule.retryAfter>this.now()||rule.expiresAt<=this.now()||rule.price&&q.price<rule.price||((rule.lower||rule.trailing)&&d.barsError)))throw p.fail('CHASE_STOP','加仓保护不可用或已经触发。');
      const crossedBack=own.reason==='breakout'&&(!rule?.chase||rule.id!==own.ruleId||rule.status!=='ORDER_PENDING'||q.price<=rule.threshold);
      const over=q.price>c.cap;
      if(crossedBack||over||own.stopAfter?.price>=q.price||this.now()>=c.until){
        this._endChase(own,over?'最新成交价超过1%总上限。':'买入条件已失效。',true);
        if(!own.cancelAttempted&&['WORKING','PARTIAL'].includes(own.status))await this._cancel(own.clientId,false,own===due?d.snapshot:null);
        return;
      }
      if(own!==due)return;
      const s=p.snapshot(d.snapshot,this.state.account,sym,this.now());
      c.nextAt=this.now()+C.limits.chaseIntervalMs;
      if(c.phase==='CANCELLING'){
        if(!c.ready||own.status!=='CANCELLED')return; // ACK alone is never proof.
        C.proof(own,s);
        if(this._recentReads()>=10)throw p.fail('CHASE_BUDGET','订单查询额度不足，撤后不再追价。');
        const next=await this._submit({symbol:sym,side:'BUY',quantity:own.quantity,stopAfter:own.stopAfter,ruleId:own.ruleId,reason:own.reason,chase:true,previous:own,expiresAt:c.until});
        if(own.reason==='breakout'){
          rule.status=next.status==='UNKNOWN'?'NEEDS_REVIEW':next.status==='REJECTED'?'PAUSED':'ORDER_PENDING';
          rule.message=next.message;
        }
        return;
      }
      if(own.status!=='WORKING'||own.cancelAttempted||own.filledQuantity)throw p.fail('CHASE','非可撤的零成交订单。');
      const last=c.round>=C.limits.chaseMaxRounds||own.limit>=c.cap;
      if(last){this._endChase(own,'已达重挂次数或价格上限，尝试撤余。',true);await this._cancel(own.clientId,false,s);return;}
      if(C.offer(q.price,c.cap)<=own.limit)return; // Do not lose queue priority at the same price.
      if(this._recentReads()>7){own.message='等待订单查询额度；不绕过撤单、终态及持仓核实。';return;}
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
        r.expiresAt=this.state.sessionEnd;r.message='美东20:00新场；清除旧场破低参考，保留回撤最高收盘记录，仍仅正盘下单。';
      }else if(r.expiresAt<=this.now()&&['ARMED','PAUSED'].includes(r.status)){r.status='EXPIRED';r.message='规则已过期，持仓需要核对；不复活已触发指令。';}
    }
    this._event('rollover','本场已切换；20:00不是交易所收盘时间，券商挂单和未知结果不会被清除。');this._persist();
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
            own.message='追价停止，等待查询额度后尝试撤余；尚未确认撤单。';continue;
          }
          try{await this._cancel(own.clientId,false,checked);}catch(e){own.message=`自动撤自有余量暂未完成：${e.message}`;}
        }
        for(const [sym,rule] of Object.entries(this.state.rules)){
          if(rule.status!=='ARMED'||rule.retryAfter>this.now())continue;
          if(rule.expiresAt<=this.now()){this._endAll(sym,'原规则已过期。',true);rule.status='EXPIRED';rule.message='规则已过期，不会自动下单。';this._persist();continue;}
          // Expiry and account reconciliation still run off-hours. No market
          // evidence, crossover, trailing high or deferred trigger is sampled.
          if(!inRth()||!this.state.writesEnabled||this.storageFault)continue;
          if(this.uncertain().length){rule.message='全账户有结果不明订单，本规则当前不会提交；请先核对。';continue;}
          const d=this.state.data[sym];let emittedSignal=null;
          try{
            if(!d)throw p.fail('DATA','行情未就绪。');
            if(d.quote)try{p.quote(d.quote,sym,this.now());}catch(e){d.quote=null;d.quoteError=e.message;}
            if(!inRth())continue;
            if(rule.kind==='breakout'){
              if((beforePollClose.get(sym)||0)!==(this.closeEpoch.get(sym)||0)){
                rule.status='PAUSED';rule.message='全平优先，本轮突破买入已暂停。';this._persist();continue;
              }
              p.quote(d.quote,sym,this.now());
            }
            if(rule.kind==='stop'&&!rule.price&&(!d.bars||d.barsError))throw p.fail('BARS',d.barsError||'K线未就绪。');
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
            if(r.kind==='stop')this._endAll(sym,'止损优先，终止追价。',true);
            // Keep tracking structural/trailing state even if prints are missing,
            // but never submit without a fresh executable-session ticker.
            p.quote(d.quote,sym,this.now());
            const samePending=this.pending(sym);
            if(samePending.length){
              const buys=samePending.filter(o=>o.side==='BUY'&&['WORKING','PARTIAL'].includes(o.status));
              r.message='止损已触发，但加仓订单仍在途；先撤自有剩余买单并核对，不能按旧仓位卖出。';
              if(r.kind==='stop')r.deferredTrigger=clone(signal);
              for(const o of buys)if(!o.cancelAttempted&&!o.cancelNotSent){try{await this._cancel(o.clientId);}catch(e){r.message=e.message;}}
              this._persist();continue;
            }
            if(r.kind==='breakout'){
              this._guardPending(sym,'BUY');r.status='TRIGGERED';r.message='突破触发，持久化后提交一次。';this._persist();
              const own=await this._submit({symbol:sym,side:'BUY',quantity:r.quantity,limit:r.limit??undefined,stopAfter:r.stopAfter,expiresAt:r.expiresAt,chase:r.chase===true,reason:'breakout',ruleId:r.id});
              r.status=own.status==='UNKNOWN'?'NEEDS_REVIEW':own.status==='REJECTED'?'PAUSED':'ORDER_PENDING';
            }else{
              const s=await this._readSnapshot(sym);await this._reconcile();this._requireWrite();
              if(!s.position.quantity){r.message='空仓待命，当前没有可卖仓位。';continue;}
              r.status='TRIGGERED';r.message='策略触发，准备单次全仓模拟卖出。';delete r.deferredTrigger;this._persist();
              await this._submit({symbol:sym,side:'SELL',limit:r.limit??undefined,reason:signal.kind,ruleId:r.id,expiresAt:r.expiresAt});
            }
          }catch(e){
            const r=this.state.rules[sym];
            if(r.kind==='stop'&&emittedSignal&&!this.storageFault&&!this.pending(sym).length&&['ARMED','TRIGGERED'].includes(r.status))Object.assign(r,strategies.rearmStop(r,emittedSignal,this.now()));
            if(r.status==='TRIGGERED')r.status=this.state.writesEnabled?'ARMED':'PAUSED';r.message=`当前不生效：${e.message}`;r.updatedAt=this.now();
            if(!this.storageFault)this._persist();
          }
        }
        if(inRth())await this._chaseTick(due);
        this.state.updatedAt=this.now();
      }catch(e){this._endAll(null,'刷新异常，已终止追价。');this.state.error=e.message;this._event('poll-error',e.message);}
    });
  }
  stopSoon(){this.stopping=true;this.state.writesEnabled=false;this._endAll(null,'正在退出，已停止追价。');}
  async close(){this.stopSoon();await this._serial(async()=>{for(const r of Object.values(this.state.rules))if(r.status==='ARMED'){r.status='PAUSED';r.message='程序已退出，所有本地监听暂停。';}try{this._persist();}finally{await this.gateway.close?.();}});}
}
module.exports={Engine};
