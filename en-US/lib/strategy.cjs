'use strict';

// Pure strategy reducers. No broker, network, filesystem, timers or account access.
// See docs/ORIGINAL-STRATEGY-SPEC.md for the original-source line-level contract.
const originalLower = require('./original/lower-low.cjs');
const trailingClose = require('./original/trailing-close.cjs');
const MINUTE = 60000;
const PROFILE = Object.freeze({ quoteMaxAgeMs: 30000, breakoutSampleGapMs: 120000, frameMaxAgeMs: 5000 });
const positive = n => Number.isFinite(n) && n > 0;
const integer = n => Number.isSafeInteger(n) && n >= 0;
const plain = value => value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
const own = (o, k) => Object.hasOwn(o, k);
const assert = (ok, message) => { if (!ok) throw Error(message); };
function copy(value) {
  if (value === null || ['string', 'boolean'].includes(typeof value)) return value;
  if (typeof value === 'number') { assert(Number.isFinite(value), 'non-JSON number'); return value; }
  if (Array.isArray(value)) return value.map(copy);
  assert(plain(value), 'rule must contain only JSON values');
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    assert(!['__proto__', 'prototype', 'constructor'].includes(key), 'unsafe object key');
    if (item !== undefined) out[key] = copy(item);
  }
  return out;
}
function time(now) { assert(integer(now), 'invalid strategy clock'); }
function symbol(value) { assert(typeof value === 'string' && /^[A-Z]{1,5}$/.test(value), 'invalid symbol'); }
function percent(value) { trailingClose.validatePercent(value); }
function buffer(value) { assert(value === 'atr' || value === 'none', 'invalid lower buffer'); }
function minutes(value) { assert([3, 5].includes(value), 'invalid lower minutes'); }
function optionalPositive(value, name) { assert(value === null || positive(value), `invalid ${name}`); }
function freshQuote(q, now, maxAge = PROFILE.quoteMaxAgeMs, expectedSymbol) {
  const t = q?.tradeTime ?? q?.t;
  return q && (q.symbol === undefined || q.symbol === expectedSymbol) && integer(t) &&
    now - t >= 0 && now - t <= maxAge && positive(q.price) ? { ...q, t } : null;
}
function freshFrame(frame, now, sym) {
  // Full-v2 intentionally rejects future observations, rather than v3's +/-5s tolerance.
  return frame?.symbol === sym && integer(frame.observedAt) && now >= frame.observedAt && now - frame.observedAt < PROFILE.frameMaxAgeMs;
}
const refKey = ref => ref ? [ref.minutes, ref.buffer, ref.start, ref.low, ref.stop, ref.confirmedAt, ref.selectedBar ?? '', ref.selectedAt ?? ''].join(':') : null;
const modeKey = (m, b) => `${m}:${b}`;
function newLower(now, ref = null) {
  return { startedAt: now, armed: ref && copy(ref), held: ref ? { [modeKey(ref.minutes, ref.buffer)]: copy(ref) } : {},
    broken: null, retrying: null, confirmationMissing: null, blindSince: null, blindTold: false, warnedAt: null };
}
function base(config, now, kind) {
  assert(plain(config), 'invalid configuration'); time(now); symbol(config.symbol);
  const result = { ...copy(config), kind, status: config.status ?? 'ARMED', createdAt: now, updatedAt: now,
    expiresAt: config.expiresAt ?? nextSessionEnd(now), revision: 0 };
  assert(integer(result.expiresAt) && result.expiresAt > now, 'invalid expiresAt');
  return result;
}
function createStop(config, now) {
  const out = base(config, now, 'stop');
  out.price = config.price ?? null;
  out.lowerMinutes = config.lowerMinutes ?? null;
  out.buffer = config.buffer ?? 'atr';
  optionalPositive(out.price, 'price'); buffer(out.buffer);
  if (out.lowerMinutes !== null) minutes(out.lowerMinutes);
  if (config.trailingPercent !== undefined) percent(config.trailingPercent);
  out.trailing = config.trailingPercent === undefined ? null : { percent: config.trailingPercent, armedAt: now, high: null, lastStart: null };
  if (config.lowerRef !== undefined) assert(originalLower.validRef(config.lowerRef, now), 'invalid lower reference');
  out.lower = out.lowerMinutes === null ? null : newLower(now, config.lowerRef ?? null);
  out.priceState = { level: out.price, lastTrade: 0 };
  delete out.trailingPercent; delete out.lowerRef;
  assert(out.price !== null || out.lowerMinutes !== null || out.trailing !== null, 'at least one stop component required');
  validateRule(out, now);
  return out;
}
function modifyStop(prior, patch, now) {
  validateRule(prior, now); assert(prior.kind === 'stop' && plain(patch), 'invalid stop modification');
  const out = copy(prior);
  let invalidate = false;
  if (own(patch, 'price')) {
    assert(positive(patch.price), 'invalid price');
    invalidate ||= patch.price !== out.price;
    if (patch.price !== out.price) out.priceState = { level: patch.price, lastTrade: 0 };
    out.price = patch.price;
  }
  if (own(patch, 'lowerMinutes')) {
    minutes(patch.lowerMinutes);
    invalidate ||= out.lowerMinutes !== patch.lowerMinutes;
    out.lowerMinutes = patch.lowerMinutes;
    out.lower ??= newLower(now);
  }
  if (own(patch, 'buffer')) {
    buffer(patch.buffer); assert(out.lowerMinutes !== null, 'buffer requires lower stop');
    invalidate ||= out.buffer !== patch.buffer;
    out.buffer = patch.buffer;
  }
  if (own(patch, 'trailingPercent')) {
    percent(patch.trailingPercent);
    out.trailing = out.trailing ? trailingClose.setPercent(out.trailing, patch.trailingPercent, now)
      : { percent: patch.trailingPercent, armedAt: now, high: null, lastStart: null };
  }
  if (invalidate && out.lower) { out.lower.broken = null; out.lower.confirmationMissing = null; }
  // Merge does not extend original expiry or replace engine-owned metadata/limit.
  out.revision++; out.updatedAt = now;
  validateRule(out, now);
  return out;
}
function validateTrailing(state, now) {
  assert(plain(state), 'invalid trailing state'); percent(state.percent);
  assert(integer(state.armedAt) && state.armedAt <= now, 'invalid trailing armedAt');
  assert(state.high === null || positive(state.high), 'invalid trailing high');
  assert(state.lastStart === null || (integer(state.lastStart) && state.lastStart + MINUTE <= now), 'invalid trailing lastStart');
  if (state.lastStart !== null) assert(positive(state.lastClose) && positive(state.high) && state.lastClose <= state.high, 'invalid trailing close/high');
  if (own(state, 'lastClose')) assert(positive(state.lastClose), 'invalid trailing close');
  if (own(state, 'modifiedAt')) assert(integer(state.modifiedAt) && state.modifiedAt <= now, 'invalid trailing modifiedAt');
  if (own(state, 'level')) assert(state.high === null ? state.level === null : state.level === state.high * (1 - state.percent / 100), 'invalid trailing level');
  for (const key of ['retrying', 'incomplete', 'triggered']) if (own(state, key)) assert(typeof state[key] === 'boolean', `invalid trailing ${key}`);
  if (own(state, 'feedError')) assert(state.feedError === null || typeof state.feedError === 'string', 'invalid trailing feed error');
  if (own(state, 'missedBreach') && state.missedBreach !== null) {
    const missed = state.missedBreach;
    assert(plain(missed) && integer(missed.start) && missed.start + MINUTE <= now && positive(missed.close) && positive(missed.level) && missed.close < missed.level, 'invalid trailing missed breach');
  }
  if (own(state, 'warnedAt')) assert(integer(state.warnedAt) && state.warnedAt <= now, 'invalid trailing warnedAt');
}
function validateLower(state, now) {
  assert(plain(state) && integer(state.startedAt) && state.startedAt <= now, 'invalid lower state');
  assert(plain(state.held), 'invalid lower held');
  for (const [key, ref] of Object.entries(state.held)) {
    assert(['3:atr', '3:none', '5:atr', '5:none'].includes(key), 'invalid lower held mode');
    assert(originalLower.validRef(ref, now) && key === modeKey(ref.minutes, ref.buffer), 'invalid lower held reference');
  }
  assert(state.armed === null || originalLower.validRef(state.armed, now), 'invalid lower armed reference');
  if (state.armed) assert(refKey(state.held[modeKey(state.armed.minutes, state.armed.buffer)]) === refKey(state.armed), 'lower armed reference missing from held');
  for (const key of ['broken', 'retrying']) assert(state[key] === null || typeof state[key] === 'string', `invalid lower ${key}`);
  if (state.retrying !== null) {
    // The original retrying object may outlive a held entry replaced by a higher stop.
    // Validate its serialized identity without requiring it to remain in the held map.
    const parts = state.retrying.split(':');
    const ref = { minutes: Number(parts[0]), buffer: parts[1], start: Number(parts[2]), low: Number(parts[3]), stop: Number(parts[4]), confirmedAt: Number(parts[5]),
      ...(parts[6] || parts[7] ? { selectedBar: Number(parts[6]), selectedAt: Number(parts[7]) } : {}) };
    assert(parts.length === 8 && originalLower.validRef(ref, now) && refKey(ref) === state.retrying, 'invalid lower retry reference');
  }
  const validBroken = key => {
    if (typeof key !== 'string') return false;
    const parts = key.split(':');
    return parts.length === 4 && ['3', '5'].includes(parts[0]) && ['atr', 'none'].includes(parts[1]) && Number.isSafeInteger(Number(parts[2])) && Number(parts[2]) > 0 && positive(Number(parts[3]));
  };
  assert(state.broken === null || validBroken(state.broken), 'invalid lower breach key');
  assert(state.confirmationMissing === null || (plain(state.confirmationMissing) && validBroken(state.confirmationMissing.key) && integer(state.confirmationMissing.until) && state.confirmationMissing.until <= now + MINUTE), 'invalid lower confirmation state');
  for (const key of ['blindSince', 'warnedAt']) assert(state[key] === null || (integer(state[key]) && state[key] <= now), `invalid lower ${key}`);
  assert(typeof state.blindTold === 'boolean', 'invalid lower blind flag');
}
function validateRule(rule, now) {
  time(now); assert(plain(rule), 'invalid rule'); symbol(rule.symbol);
  assert(['stop', 'breakout'].includes(rule.kind), 'invalid strategy kind');
  for (const key of ['createdAt', 'updatedAt']) assert(integer(rule[key]) && rule[key] <= now, `invalid ${key}`);
  assert(rule.updatedAt >= rule.createdAt, 'updatedAt before createdAt');
  assert(integer(rule.expiresAt) && rule.expiresAt > rule.createdAt, 'invalid expiresAt');
  assert(integer(rule.revision), 'invalid rule revision');
  // IDs, lifecycle status, account binding and other metadata belong to the engine.
  if (rule.kind === 'stop') {
    optionalPositive(rule.price, 'price'); buffer(rule.buffer);
    assert(rule.lowerMinutes === null || [3, 5].includes(rule.lowerMinutes), 'invalid lower minutes');
    assert(plain(rule.priceState), 'invalid price state'); optionalPositive(rule.priceState.level, 'price level');
    assert(integer(rule.priceState.lastTrade) && rule.priceState.lastTrade <= now, 'invalid price timestamp');
    if (rule.trailing !== null) validateTrailing(rule.trailing, now);
    if (rule.lowerMinutes === null) assert(rule.lower === null, 'unexpected lower state'); else validateLower(rule.lower, now);
    assert(rule.price !== null || rule.lowerMinutes !== null || rule.trailing !== null, 'empty stop');
  } else {
    assert(positive(rule.threshold) && Number.isSafeInteger(rule.quantity) && rule.quantity > 0, 'invalid breakout parameters');
    assert(plain(rule.breakout), 'invalid breakout state');
    optionalPositive(rule.breakout.prev, 'breakout previous price');
    assert(integer(rule.breakout.lastTrade) && rule.breakout.lastTrade <= now, 'invalid breakout timestamp');
    assert(rule.breakout.sampledAt === null || (integer(rule.breakout.sampledAt) && rule.breakout.sampledAt <= now), 'invalid breakout sampledAt');
    if (rule.limit !== undefined && rule.limit !== null) assert(positive(rule.limit) && rule.limit >= rule.threshold, 'invalid breakout limit');
  }
  return true;
}
function getLowerFrame(bars, m) {
  assert(bars, 'Missing bars.');
  if (Array.isArray(bars.rows)) {
    assert(['1', '3'].includes(bars.resolution), 'invalid bar resolution');
    assert(!bars.rows.some(row => !integer(row?.start) || row.start > bars.observedAt), 'future or invalid bar');
    if (m === 5) assert(bars.resolution === '1', 'Cannot build 5-minute bars from a 3-minute chart.');
    const frame = originalLower.structure(bars.rows, bars.observedAt, m);
    return { ...frame, symbol: bars.symbol, source: bars.source, independentQuote: bars.independentQuote, independentLow: bars.independentLow };
  }
  // Precomputed original structures are also accepted for pure golden replay.
  const frame = m === 5 ? bars.frames?.[5] : bars;
  assert(frame, 'No 5-minute bars available.');
  return { ...frame, symbol: bars.symbol, source: bars.source };
}
function evaluateTrailing(out, input, notes) {
  const prior = out.trailing, { bars, now } = input;
  let next;
  try {
    assert(freshFrame(bars, now, out.symbol) && bars.resolution === '1', 'No recent 1-minute bars.');
    assert(Array.isArray(bars.rows) && bars.rows.length && now - bars.rows.at(-1).start <= 10 * MINUTE, 'Latest bar is over 10 minutes old.');
    assert(!bars.rows.some(row => row.start > bars.observedAt || (row.complete !== undefined && typeof row.complete !== 'boolean')), 'invalid bar timestamp/completion');
    // Never promote an SDK-marked forming row to a completed bar merely because fetch crossed a minute.
    const completedOrUnspecified = bars.rows.filter(row => row.complete !== false || row.start + MINUTE > now);
    next = trailingClose.update(prior, completedOrUnspecified, now);
    assert(next.lastStart === null || now - (next.lastStart + MINUTE) <= 10 * MINUTE, 'No new closed bar for over 10 minutes.');
  } catch (error) {
    out.trailing.feedError = 'Stop inactive';
    if (now - (prior.warnedAt ?? 0) > MINUTE) {
      out.trailing.warnedAt = now;
      notes.push({ code: 'TRAILING_FEED', message: `Trailing stop inactive. ${error.message}` });
    }
    return null;
  }
  const below = trailingClose.below(next.lastClose, next.high, next.percent);
  if (prior.retrying && !below) {
    next.retrying = false;
    notes.push({ code: 'TRAILING_RETRY_STOPPED', message: 'Latest close recovered to the trailing stop. Retries stopped. Monitoring continues.' });
  }
  next.feedError = null; out.trailing = next;
  if (next.missedBreach) notes.push({ code: 'TRAILING_MISSED', message: 'A close fell below the trailing stop during the outage. The latest close recovered, so no delayed sell order was sent.', breach: copy(next.missedBreach) });
  if (next.incomplete && !prior.incomplete) notes.push({ code: 'TRAILING_HISTORY', message: 'Trailing stop history may have gaps. The highest close on record may be incomplete.' });
  if (!next.triggered && !(prior.retrying && below)) return null;
  return { kind: 'trailing', trigger: 'trailing', symbol: out.symbol, threshold: next.level, price: next.lastClose,
    high: next.high, percent: next.percent, tradeTime: bars.observedAt, observedAt: bars.observedAt, revision: out.revision };
}
function evaluateLower(out, input, notes) {
  const state = out.lower, { now, bars, quote } = input;
  const m = out.lowerMinutes, b = out.buffer, mode = modeKey(m, b);
  const warn = (code, message) => {
    if (state.warnedAt !== null && now - state.warnedAt < MINUTE) return;
    state.warnedAt = now; notes.push({ code, message });
  };
  let frame = null, usable = false, signal = null;
  try { frame = getLowerFrame(bars, m); }
  catch (error) { warn('LOWER_LOW_FEED', `Cannot read bars for ${out.symbol}. ${error.message}`); }
  if (frame) {
    const { observedAt, current, lastBarStart } = frame;
    let pivot = frame.pivot, selected = false;
    if (state.armed === null && pivot && positive(current?.close) && pivot.low > current.close) {
      pivot = null;
      for (const candidate of frame.pivots ?? []) if (candidate.low < current.close && (!pivot || candidate.low >= pivot.low)) pivot = candidate;
      selected = pivot !== null;
    }
    if (!freshFrame(frame, now, out.symbol)) {
      warn('LOWER_LOW_FEED', 'Skipped bar snapshot due to a symbol or timestamp mismatch.'); state.broken = null;
    } else {
      if (now - lastBarStart > 10 * MINUTE) warn('LOWER_LOW_STALE', 'No new chart bar for over 10 minutes.');
      const held = state.held[mode];
      const pivotStop = pivot && (b === 'none' ? pivot.low : pivot.stop);
      const invalidCurrent = !pivot && current && !(Number.isSafeInteger(current.start) && current.start > 0 && current.start <= observedAt &&
        observedAt - current.start < m * MINUTE && positive(current.low) && positive(current.close) && current.low <= current.close);
      const checkStop = pivot ? pivotStop : (held ?? state.armed)?.stop;
      if (positive(checkStop) && positive(current?.close) && Math.abs(checkStop - current.close) > current.close * 0.3) {
        warn('LOWER_LOW_WILD', 'Stop is over 30% from the current price. Skipped potentially invalid bars.'); state.broken = null;
      } else if (invalidCurrent || pivot && !(positive(pivotStop) && pivotStop <= pivot.low)) {
        warn('LOWER_LOW_FEED', 'Skipped snapshot with no usable current bar or stop level.'); state.broken = null;
      } else {
        usable = true;
        let ref = !pivot || (held && (held.stop >= pivotStop || pivot.confirmedAt <= held.selectedAt)) ? held : null;
        if (pivot && !ref && (selected || pivot.confirmedAt > state.startedAt || (positive(current?.low) && current.low >= pivotStop))) {
          ref = { start: pivot.start, low: pivot.low, stop: pivotStop, confirmedAt: pivot.confirmedAt, minutes: m, buffer: b,
            ...(selected ? { selectedBar: current.start, selectedAt: observedAt } : {}) };
          state.held[mode] = ref;
        }
        if (ref && refKey(ref) !== refKey(state.armed)) {
          state.armed = ref;
          notes.push({ code: 'LOWER_LOW_REFERENCE', message: `${m}-minute stop → ${ref.stop}`, lowerRef: copy(ref) });
        }
        ref = state.armed;
        const stop = ref?.stop, key = `${mode}:${ref?.start}:${stop}`;
        const triggerLow = current && (ref?.selectedAt >= current.start && ref.selectedAt < current.start + m * MINUTE ? current.close : current.low);
        if (positive(triggerLow) && triggerLow < stop) {
          if (state.broken === key) {
            let confirmed = true;
            if (String(frame.source).startsWith('tradingview')) {
              const independentLow = frame.independentLow;
              const q = freshQuote(frame.independentQuote ?? quote, now, 5000, out.symbol);
              if (!(positive(independentLow) && independentLow < stop) && !(q && q.price < stop)) {
                if (positive(independentLow) || q) {
                  state.confirmationMissing = null; confirmed = false;
                  warn('LOWER_LOW_CONFIRM', 'TradingView shows a break below the stop, but the independent feed disagrees. No sale yet.');
                } else {
                  if (!state.confirmationMissing || state.confirmationMissing.key !== key) state.confirmationMissing = { key, until: Math.min(now + MINUTE, (Math.floor(now / MINUTE) + 1) * MINUTE) };
                  if (now < state.confirmationMissing.until) {
                    confirmed = false; warn('LOWER_LOW_CONFIRM', 'Independent feed unavailable. Wait up to the current minute close before using the TradingView stop.');
                  } else notes.push({ code: 'LOWER_LOW_CONFIRM', message: 'Independent feed still unavailable at the minute close. Using the TradingView breach to trigger the stop.' });
                }
              }
            }
            if (confirmed && state.retrying === refKey(ref)) {
              const q = freshQuote(quote, now, PROFILE.quoteMaxAgeMs, out.symbol);
              const latest = q ? q.price : current.close;
              if (!(positive(latest) && latest < stop)) confirmed = false;
            }
            if (confirmed) signal = { kind: 'lower-low', trigger: 'lower-low', symbol: out.symbol, threshold: stop, price: triggerLow,
              tradeTime: observedAt, observedAt, minutes: m, buffer: b, barStart: current.start, referenceStart: ref.start,
              referenceConfirmedAt: ref.confirmedAt, referenceLow: stop, swingLow: ref.low, tvLow: triggerLow, refKey: refKey(ref), revision: out.revision };
          } else state.broken = key;
        } else { state.broken = null; state.retrying = null; state.confirmationMissing = null; }
      }
    }
  } else state.broken = null;
  if (usable) { state.blindSince = null; state.blindTold = false; }
  else {
    state.blindSince ??= now;
    if (!state.blindTold && now - state.blindSince >= 5 * MINUTE && !positive(out.price)) {
      state.blindTold = true;
      notes.push({ code: 'LOWER_LOW_BLIND', message: 'No usable bars for the lower-low stop for 5 minutes. Consider adding a price stop manually. No automatic order here.', suggestedThreshold: state.armed?.stop ?? null });
    }
  }
  return signal;
}
function evaluationStart(rule, input, kind) {
  validateRule(rule, input.now); assert(rule.kind === kind, `expected ${kind} rule`);
  const out = copy(rule), notes = [];
  const skip = rule.status !== 'ARMED' || input.now >= rule.expiresAt || (input.symbol !== undefined && input.symbol !== rule.symbol) ||
    (input.revision !== undefined && input.revision !== rule.revision);
  if (input.revision !== undefined && input.revision !== rule.revision) notes.push({ code: 'STALE_REVISION', message: 'The rule changed while quotes were loading. Discarded the earlier signal.' });
  return { out, notes, skip };
}
function evaluateStop(rule, input) {
  const { out, notes, skip } = evaluationStart(rule, input, 'stop');
  if (skip) return { rule: out, signal: null, notes };
  const q = freshQuote(input.quote, input.now, PROFILE.quoteMaxAgeMs, out.symbol);
  if (positive(out.price)) {
    if (out.priceState.level !== out.price) out.priceState = { level: out.price, lastTrade: 0 };
    if (q && q.t > out.priceState.lastTrade) {
      out.priceState.lastTrade = q.t;
      if (q.price < out.price) return { rule: out, notes, signal: { kind: 'price', trigger: 'price', symbol: out.symbol,
        threshold: out.price, price: q.price, tradeTime: q.t, revision: out.revision } };
    }
  }
  if (out.trailing) {
    const signal = evaluateTrailing(out, input, notes);
    if (signal) return { rule: out, signal, notes };
  }
  const signal = out.lower ? evaluateLower(out, input, notes) : null;
  return { rule: out, signal, notes };
}
function verifyLower(rule, input) {
  validateRule(rule, input.now); assert(rule.kind === 'stop', 'expected stop');
  const out = copy(rule), notes = [];
  if (!out.lower || input.now >= out.expiresAt || (input.symbol !== undefined && input.symbol !== out.symbol) ||
      (input.revision !== undefined && input.revision !== out.revision)) return { rule: out, valid: false, signal: null, notes };
  // Reuse the actual original lower branches: selected current bars use close;
  // ordinary bars use their observed low, NOT a fabricated latest-quote candle.
  const signal = evaluateLower(out, input, notes);
  return { rule: out, valid: signal !== null, signal, notes };
}
function verifyTrailing(rule, input) {
  validateRule(rule, input.now); assert(rule.kind === 'stop', 'expected stop');
  const out = copy(rule), notes = [];
  if (!out.trailing || input.now >= out.expiresAt || (input.symbol !== undefined && input.symbol !== out.symbol) ||
      (input.revision !== undefined && input.revision !== out.revision)) return { rule: out, valid: false, notes };
  // Unlike normal evaluate, this is deliberately usable while engine status is TRIGGERED.
  evaluateTrailing(out, input, notes);
  const valid = out.trailing.feedError === null && trailingClose.below(out.trailing.lastClose, out.trailing.high, out.trailing.percent);
  if (!valid) notes.push({ code: 'TRAILING_RETRY_STOPPED', message: 'Latest close no longer qualifies or quote unavailable. No order sent. Monitoring continues.' });
  return { rule: out, valid, notes };
}
function resetTransientStop(rule, now, { newSession = false } = {}) {
  validateRule(rule, now); assert(rule.kind === 'stop', 'expected stop');
  assert(typeof newSession === 'boolean', 'invalid newSession');
  const out = copy(rule);
  if (out.lower) out.lower = newLower(now, newSession ? null : out.lower.armed);
  out.priceState = { level: out.price, lastTrade: 0 };
  // Original recovery preserves completed-close history/high; a new process must not
  // inherit an in-flight retry authorization. The engine requires explicit resume.
  if (out.trailing) {
    out.trailing.retrying = false; out.trailing.triggered = false;
    out.trailing.missedBreach = null; out.trailing.feedError = null;
    delete out.trailing.warnedAt;
  }
  out.revision++;
  return out; // Never resumes status, extends expiry or alters account/engine metadata.
}
function rearmStop(rule, signal, now) {
  validateRule(rule, now); assert(rule.kind === 'stop', 'expected stop');
  const out = copy(rule);
  if (signal?.kind === 'price') out.priceState.lastTrade = 0;
  else if (signal?.kind === 'trailing' && out.trailing) out.trailing.retrying = true;
  else if (signal?.kind === 'lower-low' && out.lower?.armed) out.lower.retrying = refKey(out.lower.armed);
  return out; // Engine must separately change lifecycle status only for proved NOT_SENT.
}
function createBreakout(config, now) {
  const out = base(config, now, 'breakout');
  out.threshold = config.threshold; out.quantity = config.quantity;
  out.breakout = { prev: null, lastTrade: 0, sampledAt: null };
  validateRule(out, now); return out;
}
function evaluateBreakout(rule, input) {
  const { out, notes, skip } = evaluationStart(rule, input, 'breakout');
  if (skip) return { rule: out, signal: null, notes };
  const state = out.breakout, q = freshQuote(input.quote, input.now, PROFILE.quoteMaxAgeMs, out.symbol);
  let signal = null;
  if (!q) state.prev = null;
  else if (q.t > state.lastTrade) {
    if (!(state.sampledAt !== null && input.now >= state.sampledAt && input.now - state.sampledAt <= PROFILE.breakoutSampleGapMs &&
      q.t - state.lastTrade <= PROFILE.breakoutSampleGapMs)) state.prev = null;
    if (state.prev !== null && state.prev <= out.threshold && q.price > out.threshold) signal = { kind: 'breakout', trigger: 'breakout', symbol: out.symbol,
      threshold: out.threshold, price: q.price, tradeTime: q.t, quantity: out.quantity, revision: out.revision };
    state.lastTrade = q.t; state.prev = q.price;
  }
  state.sampledAt = input.now;
  return { rule: out, signal, notes };
}
function nextSessionEnd(now) {
  time(now);
  const zone = { timeZone: 'America/New_York', hourCycle: 'h23' };
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { ...zone, hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(now).map(({ type, value }) => [type, Number(value)]));
  const hours = ((19 - parts.hour + 24) % 24) + 1;
  let end = now - (now % 1000) + hours * 3600000 - (parts.minute * 60 + parts.second) * 1000;
  const hourAt = t => Number(new Intl.DateTimeFormat('en-US', { ...zone, hour: '2-digit' }).format(t));
  if (hourAt(end) !== 20) end += (20 - hourAt(end)) * 3600000;
  return end;
}
function rollover(rule, now) {
  validateRule(rule, now); assert(rule.kind === 'stop', 'only stops can roll over');
  const out = copy(rule);
  out.expiresAt = nextSessionEnd(now); out.updatedAt = now; out.revision++;
  if (own(out, 'sessionEnd')) out.sessionEnd = out.expiresAt;
  if (out.lower) out.lower = newLower(now);
  out.priceState = { level: out.price, lastTrade: 0 };
  return out;
}
function fixedPrice(value) {
  assert(typeof value === 'number' && positive(value) && value <= 100000, 'invalid fixed limit');
  const scale = 10 ** (value >= 1 ? 2 : 4), units = Math.round(value * scale);
  assert(Math.abs(value * scale - units) <= 1e-6 && units >= 1, 'invalid fixed limit tick');
  return units / scale;
}
function sharesFor(budget, price) {
  const cents = Math.floor(budget * 100 + 1e-6), micro = Math.round(price * 10000);
  return cents > 0 && micro > 0 ? Math.floor(cents * 100 / micro) : 0;
}
function maxQuantity({ cashAvailable, limit, capacity, maxQuantity: cap = 100000, maxNotional = 1000000 }) {
  const price = fixedPrice(limit);
  assert(positive(cashAvailable), 'cash unavailable');
  assert(Number.isFinite(capacity) && capacity >= 0, 'cash-only capacity unavailable');
  assert(Number.isSafeInteger(cap) && cap > 0 && positive(maxNotional), 'invalid risk caps');
  const reserve = Math.max(1, cashAvailable * 0.01);
  const budget = Math.floor((cashAvailable - reserve) * 100) / 100;
  const cashQuantity = sharesFor(budget, price);
  const quantity = Math.min(cashQuantity, Math.floor(capacity), cap, sharesFor(maxNotional, price));
  assert(Number.isSafeInteger(quantity) && quantity > 0, 'cash/capacity cannot buy one share');
  return { quantity, price, budget, reserve, capacity: Math.floor(capacity), basis: 'fixed-limit', capped: quantity < cashQuantity };
}
module.exports = { createStop, modifyStop, evaluateStop, rearmStop, verifyLower, verifyTrailing, resetTransientStop, createBreakout, evaluateBreakout, validateRule, rollover,
  nextSessionEnd, maxQuantity, fixedPrice, sharesFor, PROFILE, structure: originalLower.structure, validRef: originalLower.validRef,
  trailingClose };
