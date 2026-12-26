# TradingSys Strategy Lab Preview.10 (English)

Practice orders, stops, and breakouts with simulated funds on your PC. All orders and positions stay in memory. The lab never reads your moomoo account or sends orders to a broker. It starts offline.

## Disclaimer

This lab is for education and practice only. It provides no investment advice. Even with read-only live quotes, all orders and fills are simulated locally. Hypothetical results cannot predict returns. Real trading can lead to losses. Check the provider’s terms before using or sharing third-party market data.

## Your first run

1. Open TradingSys-Lab10.exe in the lab folder. Keep the other files and folders alongside it. You can start without OpenD or an account.
2. The lab opens in C Scenarios, exercise 04. Click the orange Load demo button, then Play.
3. Open Simulated orders to follow the cancellations and replacements. Read the Strategy log to see why Plan C stops.

This demo deliberately leaves every buy order unfilled. The synthetic price starts at $30.00, the first limit is $30.09, and the cap is $30.30. Ending with zero shares is expected.

To see a fill, pick 01–03 from the scenario menu, click Load scenario, and confirm. Follow the first three exercises below. Load scenario sets up the price data and starting position. Load demo adds the example instructions without starting playback. Skip the demo to try your own orders.

The chart title shows the active symbol. After you change a symbol, mode, or scenario, the previous run stays on screen until you load the new selection. The lab disables order entry during that interval. In a small window, scroll down to see all controls.

Use Export report before resetting, switching runs, or closing the window if you want to keep your results. Choose a new file name for each report or set of saved ticks. The lab will not overwrite existing files.

## Eleven exercises

The prices and share counts below come from the built-in teaching scenarios. Load the indicated scenario before each exercise. Steps 01–03 share a single run.

01. Buy one share. In scenario 01–03, enter 1 in Shares and 30.05 in Limit. Click Buy, then Step.

02. Check the fill. Open Simulated orders, click Reconcile, then look under Fills. Expect one share at $30.01. An order ID alone does not prove a fill.

03. Sell the position. Clear Limit, click Sell all, then Step. The next sample closes the position at $30.02. With a sell limit, only a price at or above that limit qualifies.

04. Try Plan C. Leave Limit blank on a buy to let the lab raise the limit in stages. Enter a limit to keep it fixed. Plan C multiplies the first reference price by 1.003 and rounds up to the next valid price increment. The cap for the entire sequence is the first reference price times 1.01, rounded down.

Plan C waits at least five seconds after each confirmation before considering a higher price. It must verify a full cancellation with zero fills, check for remaining orders, and confirm the position before replacing the order. It allows up to 10 replacements within 150 seconds. Rate limits can lengthen the wait between checks. If the status is UNKNOWN, do not submit another order.

05. Set a price stop. Start with the 10 preset shares. Drag the pale red tag on the right of the chart below the latest price, release it, and confirm. Pale red marks a reference level. Bright red means the stop is active. You can also enter 29.80 in Stop and click Set price stop. The price must fall strictly below the stop. The lab checks it again before submitting the sell order.

06. Try a three-minute lower low. Click 3m lower low. Wait for a reference low and confirmation of the break. A single down candle is insufficient.

07. Compare the five-minute rule. Click 5m lower low. Try At low, then reset and try ATR buffer. The 1m, 3m, and 5m chart buttons change only the display. They leave your rule unchanged.

08. Test a trailing stop. Set Trail % to 1.5 and click Set trailing stop, or use Load demo. Play at 30×. The reference is the highest close among completed one-minute candles. A high reached during the minute does not raise it.

09. Combine stops. Set a price stop, a three-minute lower low, and a trailing stop, or click Load demo. Any one can trigger an exit for the full position. If several trigger together, expect just one exit. Switching to five minutes replaces the three-minute lower-low rule.

10. Set a breakout buy. Click Load demo, then Step through the move from at or below $30.10 to strictly above it. The breakout triggers a Plan C buy. Once the fill is confirmed, a $29.70 price stop applies to the simulated position. For a manual setup, choose Shares, Limit, and the After buy option. Enter the breakout price in Trigger, then click Set breakout buy.

11. Resume a paused rule. Click Load demo. The strategy starts paused. Click Step once, then Enable strategy, Resume rule, and Play. Repeat with the strategy paused to compare.

Pause freezes offline playback. Pause strategy suspends strategy actions, but existing orders can still fill as new samples arrive. Use Cancel order to cancel the current order. Clear rules removes stop and breakout rules without canceling orders.

## A Live quotes

This optional mode uses a running local OpenD instance with the necessary data permissions. Select A Live quotes, enter a symbol such as SOXL or SOXS, click Connect, and confirm. The lab reads only market status, individual trades, and minute bars. Subscriptions may consume shared market data quota. You do not need to link an account or enable or unlock trading for this lab.

The lab samples the latest eligible trade roughly every seven seconds, so it can miss trades in between. If no qualifying trade is available within 15 seconds, the price shows a dash (—). Minute bars remain visible for reference and never substitute for a fresh trade.

Overnight sampling runs from 8 p.m. to 4 a.m. Eastern time when the next calendar day is a trading day, the symbol supports overnight trading, and OpenD reports the matching market state. The lab checks its 2026–2028 U.S. market calendar. Actual data availability depends on your local feed.

A read error pauses the strategy. Reset and reconnect after three consecutive errors, a session change, or a gap of more than two minutes. Each run lasts up to about four hours.

Once you have two distinct trades, click Save ticks to create a CSV for B Replay. It contains only timestamps, symbols, and trade prices. It excludes minute bars, orders, and account data. Editing the symbol does not switch an active feed. Click Disconnect before changing symbols or close the window to end sampling.

## B Replay

Select B Replay, click Load replay, and confirm. The built-in replay uses 25 hand-written synthetic ticks. SOXL is just a display label. The simulated clock runs from 10:00:00 to 10:01:36 Eastern time on December 14, 2026, with one tick every 4 seconds over 96 seconds. The first price is $30.00 and the last is $30.12. The prices are fictional and do not describe how SOXL traded.

Use this short path for manual orders, breakouts, and pausing. For longer lower low exercises, use C Scenarios or import a longer sample that you have permission to use.

Step advances by one sample. Next minute processes the remaining samples in the minute containing the next tick, in order, up to 300 at a time. Click again to continue a dense minute. For one-minute bars it advances one bar.

Playback at 1×, 5×, 10×, or 30× follows the original sample intervals. It can slow down to avoid skipping samples. Pause to adjust settings or click Reset to repeat the run. Reports include snapshots of up to 10 previous runs in the same window. Compare runs using the same samples, starting funds, and stopping point.

### Import a CSV

Click Import CSV and choose a UTF-8 comma-separated file for one symbol. Use 2 to 12,000 data rows in strictly increasing time order, spanning up to six hours. Keep the file below 900 KB. Choose one of these header lines.

    time,symbol,price
    time,price
    time,open,high,low,close

Use 13-digit Unix milliseconds or ISO timestamps with a time zone, such as 2026-12-14T10:00:04-05:00. If the file omits the symbol, enter it in the app. Otherwise the file determines the symbol. Verify your data before using it.

For OHLC data, supply completed one-minute bars timestamped at the end of each minute. The lab uses each close as an approximate trade sample. It cannot infer the sequence of intraminute highs and lows. Enter a limit on buys in this mode. Testing tick-by-tick price chasing requires individual trades.

Click Load replay to apply the selection. To return to the built-in sample, click Import CSV again, confirm the switch, and reload.

## C Scenarios

Click Custom to enter a price path. Use one pair of elapsed seconds and price per line. Start at zero, increase the time on each line, and stay within five hours. A dash after the first line marks a missing quote.

    0,31.42
    5,31.49
    7,31.53
    14,-
    22,31.30

Choose starting shares, total funds, and a fill model. Click Save and return, then Load scenario. The cost of starting shares at the first price comes out of total funds. With a first price of $31.42 and a blank buy limit, Plan C starts at $31.52 and caps the sequence at $31.73.

The lab generates 60 synthetic one-minute bars before the first sample. These bars provide context for the rules and contain no historical market data. Send price replaces the rest of the path from the current point. Reset restores the saved path.

The menu also covers partial fills, lost acknowledgments, uncertain cancellations, fills reported during cancellation, quote gaps, a price recovery before submission, a strategy restart, and a gap below a stop.

The restart scenario rebuilds the engine in memory to check that it stays disabled. Closing the window ends the run. Reopening starts a fresh offline run without restoring rules, connecting to a feed, or resubmitting orders.

## Interpreting results

The normal model fills an order on the next eligible sample after submission. A fill is never guaranteed. Only observed samples advance the strategy. Gaps, sampling frequency, and minute-close approximations can change the outcome. The model omits order book depth, exchange queues, real latency, fees, and slippage. Simulated profit and loss is an accounting exercise and cannot predict returns.

The lab uses the Preview.9 engine, Plan C, and strategy logic. It maps sample times into a separate virtual regular session so you can practice at night. The chart shows the source time. The original session restrictions still apply. Results cannot establish whether moomoo supports overnight orders or how a broker's paper account would handle permissions, acknowledgments, or fills.

## Requirements and building from source

Use 64-bit Windows with .NET Framework 4.8 and 64-bit Node.js 22 or later installed in the standard location, %ProgramFiles%\nodejs\node.exe. Offline replay and scenarios require neither Python nor OpenD. The lab runs without a local HTTP server or user profiles.

Only A Live quotes requires OpenD and a Python environment containing moomoo and tzdata. The lab expects the interpreter at %LOCALAPPDATA%\TradingSys\opend-venv\Scripts\python.exe.

If you have the source files only, open PowerShell in the project root and run the following commands. If the executable is already present, you can open it directly.

    .\scripts\build.ps1
    .\TradingSys-Lab10.exe

For technical details, see docs/FILLS.md for matching rules, docs/FEED.md for the read-only quote protocol, and docs/ACCEPTANCE.md for offline checks.

## Copyright and licensing

Copyright (c) 2026 BoqiangChen815. You may use, modify and redistribute this project under your choice of MIT or GNU GPL version 3 only. The software comes without warranty. See LICENSE, LICENSE-MIT and LICENSE-GPL-3.0 in the project root for the full terms. External market data is subject to separate terms.
