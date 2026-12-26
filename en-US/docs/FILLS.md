# How simulated orders fill

Accounts, orders, and fills exist only for **one exercise in the current process**. The [engine](../lib/engine.cjs) validates the synthetic identity `10001` in the `SIMULATE` environment. These values have no connection to a brokerage account.

The [local broker](../src/broker.cjs) never accesses a network, files, the system clock, an SDK, or another process. It has no mechanism for persisting, restoring, or forwarding orders. A reset creates a new broker, engine, and in-memory store. Order IDs can repeat across runs.

## Time and market data

```js
const { Broker } = require('./src/broker.cjs');
let t = Date.parse('2026-12-15T15:00:00Z');
const now = () => t;
const broker = new Broker({ symbol: 'SOXL', cash: 10000, now, model: 'normal' });
broker.setFrame({ time: t, tradeTime: t, price: 30, rows: [] });
```

Pass `gateway: broker` and the same `now` function to the engine. Advance `t`, call `broker.setFrame({time,tradeTime,price,rows})` synchronously, then call `await engine.tick()`. Process one frame at a time. Never advance the clock concurrently.

Both times use Unix milliseconds. The virtual observation time, `time`, must equal `now()` and cannot move backward. The trade timestamp, `tradeTime`, is independent. The engine checks the virtual regular session against its Eastern time calendar. **This check tells you nothing about whether trading was available in the original sample's session.**

- `quote` and `bars` serve only the selected symbol. The `rows` array contains `{start,open,high,low,close,complete?}` objects in ascending order by minute start. The `resolution` value is the string `"1"`. Never include future data.
- Without valid bars, rules that require them lack evidence. A valid trade can still fill an order independently.
- A missing price (`price: null`), missing trade timestamp, future or out-of-order trade, conflicting prices at the same timestamp, or a trade more than 30 seconds old prevents fills and new orders. You can still inspect the ledger, cancel remaining shares, and read valid minute bars. An upstream source may impose a shorter freshness window.
- `accounts` and `bind` recognize only `10001`. A `snapshot-many` request can include SOXL, SOXS, and another selected symbol. Each snapshot lists symbol-specific `orders` and the full run's `accountOrders`. Positions in unselected symbols are zero.
- `snapshot`, `capacity`, `place`, and `cancel` use the existing engine parameters. Only the current run's bound identity can submit orders. The lab does not support order changes outside its virtual regular session, market buys, short selling, or margin.

## When orders fill

**A submission returns an order ID. The trade that triggered or submitted the order can never fill it.** A qualifying trade must have a timestamp later than both the submission clock and the preceding valid trade. Refreshing the same data cannot generate a fill. A newer trade at the same price can.

Queries, paused playback, and candle highs or lows do not create new trades. If an upstream source supplies one-minute closes as samples, matching uses those closes alone. It cannot reconstruct the sequence of trades within each minute.

Limit buys require a trade at or below the limit. Limit sells require a trade at or above it. The ledger records the **trade price**. A market sell has no price floor and waits for the next qualifying trade.

Only one order may be open at a time. A cancellation must match the account, symbol, order ID, and client instruction ID. When a later frame reaches or passes the end of the original regular session, the broker cancels the unfilled balance of an ordinary DAY order. Running out of samples does not force a market close, liquidate the position, or create a final trade.

## Reading the ledger

`broker.summary()` returns the current ledger in this shape.

```text
{cash,quantity,cost,realized,fills:[{time,side,quantity,price,orderId}]}
```

| Field | Meaning |
| --- | --- |
| `cash` | Remaining cash. When constructing the broker with an initial position, pass cash after deducting its cost. The broker never deducts that cost twice. |
| `quantity` | Shares held in the selected symbol. |
| `cost` | Weighted average cost per share, reset to zero when the position closes. |
| `realized` | Cumulative realized profit or loss. |
| `fills` | Executions with virtual posting time and side (`BUY` or `SELL`). |

An open buy reserves the unfilled quantity times its limit price, reducing `cashAvailable`. An open sell reserves shares, reducing `canSellQuantity`. A buy requires an additional $1 of cash above the order's maximum cost. This dollar stays in the account and is never charged as a fee. The `capacity` operation estimates the whole shares affordable with cash, subject to the original per-order quantity and value limits. It leaves Max disabled.

The engine reconciles order status from snapshots, so its view can briefly lag the broker's ledger. After a fill, call `await engine.command({action:'reconcile'})` if needed. Forcing a refresh every frame can consume the query allowance for Plan C. Pausing the strategy leaves existing orders in place. They may still fill if new trades arrive.

## Fill and fault models

| Model | Behavior | What to check |
| --- | --- | --- |
| `normal` (default) | The first qualifying trade fills the entire order. | Compare holdings, average cost, and fills. A limit order stays open until a trade meets the limit. |
| `rest` | Orders remain open without filling. | Plan C must verify full cancellation, zero fills, the position, and the price before replacing an order. The cap limits price increases. Losing the quote ends the chase. |
| `partial` | An order can fill once for half its shares, rounded down. A one-share order stays open. | Try four shares. The remainder never fills automatically. Plan C should cancel it without buying more. A partially filled sell leaves shares after cancellation, so review the protective rules. |
| `lost` | The first valid submission loses its acknowledgment. Later queries have no matching record. | Absence of an order cannot prove rejection. The engine retains `UNKNOWN` and blocks resubmission. |
| `cancel-lost` | An order opens, then the cancellation outcome and remaining quantity become unknown. | Repeated reconciliation must never trigger another cancellation or replacement. Both unknown-outcome models require a new run. Rebinding will not clear the block. |
| `late-fill` | The broker holds eligible trades and reports a fill on an exact cancellation request using the latest qualifying price while it is fresh. | An acknowledgment alone cannot prove cancellation. A later snapshot shows the fill, preventing a duplicate buy. Without a qualifying later trade, a current quote, and fresh evidence, the broker cancels the balance instead. |

### Compare three runs

Start at $100 and authorize Plan C to buy four shares. The first limit is $100.30. Supply $100.10 after five seconds and $100.11 after six seconds.

- With `rest`, the engine requests cancellation, reconciles the order, and then replaces it.
- With `cancel-lost`, the cancellation leaves the order in an unknown state.
- With `late-fill`, cancellation posts four shares at $100.10. The engine reconciles the fill and does not submit another buy.

The engine's rate limits, time limits, and authorization checks still govern each step.

## Verification and limits

Run `node tests/broker.test.cjs` from the project root. The [in-memory integration tests](../tests/broker.test.cjs) use the engine, strategies, and a controlled clock. They count actual gateway calls to detect duplicate submissions. Coverage includes all six models, cash and positions, exact cancellations, missing quotes, price stops following breakouts, three- and five-minute lower lows, and trailing stops based on completed one-minute closes.

This teaching model cannot predict fills or validate exchange behavior, live trading, or a broker's paper trading system. It omits market depth, queue priority, real trading volume, network latency distributions, commissions, taxes, slippage, and settlement rules. Calculations use JavaScript numbers. Cash and realized profit or loss are rounded to eight decimal places to remove floating-point artifacts.

Discrete samples can miss parts of the price path. The fault models isolate individual failures deliberately. They provide no estimate of real fill probabilities or returns.
