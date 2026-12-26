# A Live quotes · Read-only U.S. market data

## Process boundaries

After you authorize a run in A Live quotes, the parent process starts the quote reader with the Python interpreter from the local `opend-venv` environment. That environment needs `moomoo` and `tzdata`.

```text
python -I -B <root>/feed/read_quotes.py SYMBOL
```

The only argument is a bare symbol of one to five uppercase ASCII letters, such as `SOXL`. Each process follows one `US.` symbol. Switching symbols requires closing the previous process. Modes B and C run without this process.

The reader loads the quote components only on the first valid request. It creates an `OpenQuoteContext(host='127.0.0.1', port=11111)` with a fixed host and port. Its only SDK calls on that context are `get_market_state`, `subscribe`, `get_rt_ticker`, `get_cur_kline`, and `close`. Subscriptions may use part of the shared OpenD real-time data quota.

The reader has no account queries, trading operations, requests for historical bars or quota information, user credentials, or dependencies on the earlier project. It does not start OpenD, inspect the working directory, or save quotes.

The child duplicates the response pipe before redirecting ordinary stdout and stderr to the null device. It disables the SDK's file and console loggers. In the child only, it points the SDK log root (`APPDATA` on Windows, `HOME` elsewhere) to a temporary directory named `TradingSys-lab-preview10-*`. Normal shutdown closes the log handlers and removes the directory. Forced termination can leave an empty log directory behind.

## Request and response protocol

The parent polls serially, leaving at least **6.5 seconds** between requests. The only valid request is ASCII `poll` followed by LF or CRLF. The reader immediately flushes one ASCII JSON response per complete input line, escaping non-ASCII text. An invalid command returns an error without calling the SDK.

On EOF, the reader ignores any incomplete line, closes the quote context, and exits. The parent handles timeouts and termination. Initial imports, connecting to OpenD, and synchronous SDK calls can block. EOF takes effect only when the current call returns.

This illustrative response shows the field types and represents no live measurement.

```json
{"ok":true,"symbol":"SOXL","phase":"OVERNIGHT","observedAt":1797390630000,"tradeTime":null,"price":null,"rows":[]}
```

All timestamps are Unix milliseconds.

- `observedAt` records the local time after reading the latest trades and before requesting minute bars.
- `tradeTime` and `price` describe the latest qualifying trade among the most recent 100 trades. Both fields are `null` when no eligible trade exists in the current session or the trade is more than 15 seconds old by the time the reader returns. Never substitute a candle close, the local clock, or an earlier sample. The parent checks freshness again when using the trade.
- `rows` contains up to 180 distinct bars in ascending order by `start`. Each element has the shape `{start,open,high,low,close,complete}`. The reader includes a genuine forming bar when available. It requests unadjusted one-minute data from `get_cur_kline` and subtracts 60,000 ms from each U.S. minute **end** label to obtain the start time. A bar is complete only when its end time is at or before `observedAt`.
- The reader keeps bars from the current session and trading date only. It leaves gaps intact. An empty response can contain `rows: []`.
- `ok: true` means the sample passed validation. A new trade and a continuous series of bars are not guaranteed. SDK failures, error codes, malformed data, and session mismatches return a response such as `{"ok":false,"error":"Short error message"}`. The reader withholds raw exception details and never substitutes an old snapshot.

## Sessions and validation

All session boundaries use `America/New_York` time. Start times are inclusive and end times exclusive. The lab uses the U.S. holiday and early-close dates checked for Preview.9 for 2026–2028. It rejects dates outside those years. Each poll also requires exactly one matching market state from OpenD for the selected symbol.

| Phase | Eastern time | Required market state | SDK session |
| --- | --- | --- | --- |
| `OVERNIGHT` | 20:00 on the preceding calendar day to 04:00 on the trading day | `OVERNIGHT` | `ALL` |
| `PRE` | 04:00 to 09:30 | `PRE_MARKET_BEGIN` | `ETH` |
| `RTH` | 09:30 to 16:00, or 13:00 on early-close days | `MORNING` or `AFTERNOON` | `RTH` |
| `POST` | Regular close to no later than 20:00 | `AFTER_HOURS_BEGIN` | `ETH` |

The overnight session keeps the same trading date across midnight. The reader cannot skip a weekend or holiday to find a later trading day. An earlier actual end to the after-hours session is subject to the reported market state.

From the market-state request to the end of a poll, the reader allows at most five seconds. It rejects a poll if the clock moves backward or the session changes during the request. It subscribes once to `TICKER` and `K_1M` together for a given SDK session, with push updates disabled. It updates the subscription once when that session changes.

The reader ranks trades by their full Eastern timestamp and signed 64-bit sequence number. Valid trades require an eligible type, a positive price, and positive volume. Validation rejects future timestamps, ambiguous or nonexistent local times at daylight saving transitions, unexpected symbols or table fields, nonfinite values, invalid OHLC relationships, and conflicting duplicates. Quote tables carry no account environment. The reader neither accesses nor infers account information.

## Offline checks and limits

From the project root, run `python -I -B tests/test_feed.py`. The test process blocks imports of the real SDK and network access before loading the reader. It uses an in-memory SDK stub and a fixed clock. If the system interpreter lacks time zone data, the test can read the `tzdata/zoneinfo` files from the local `opend-venv`.

Coverage includes the pipe protocol, sanitized errors, output isolation, cleanup of SDK resources and logs, all four sessions, midnight, daylight saving changes, early closes, timeouts, and invalid data.

The original Preview.10 review checked interfaces against the local SDK **10.12.7208** source and ran offline tests. It did not import the real SDK, connect to OpenD, or verify market data permissions. Overnight access, symbol availability by session, SDK field compatibility, and system clock accuracy remain dependent on the local setup. Only a separately authorized live sampling run can confirm them.
