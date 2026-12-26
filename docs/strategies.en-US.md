# Trading Strategy Practice Guide

TradingSys Strategy Lab · Preview.10  /  [简体中文](strategies.zh-CN.md)

**Why did a stop at 29.80 produce a sale at 29.60?** In exercise 05, the price touches 29.80 and the lab keeps watching. A drop to 29.75 triggers a sell order. The next tick at 29.60 fills it. Use **Step** to see those three moments separately. The same distinction helps explain most results in the lab.

> **Disclaimer**　This lab is for education and practice only. It provides no investment advice. Even with read-only live quotes, all orders and fills are simulated locally. Hypothetical results cannot predict returns. Real trading can lead to losses. Check the provider’s terms before using or sharing third-party market data.

The lab starts offline. It never reads a brokerage account or sends orders to a broker. Closing the window clears the orders, positions, and funds held in memory. All example prices are in US dollars.

## 1. Your first run

Open `TradingSys-Lab10.exe` in the English version’s folder. Keep the supporting files alongside it. The lab opens in **C Scenarios** on exercise 04, which deliberately leaves buy orders unfilled. To see a complete trade, try these steps first.

1. Choose **01–03 Buy, reconcile, sell** from the menu, click **Load scenario**, and confirm.
2. Enter `1` in **Shares** and `30.05` in **Limit**. Click **Buy**. You have an order ID, but you still own zero shares.
3. Click **Step**, then **Reconcile**. Open **Fills** to confirm that you bought one share at 30.01.
4. Clear **Limit**, click **Sell all**, then click **Step**. The sale fills at 30.02. You now hold zero shares and your realized profit is +0.01.

**Load scenario** prepares the samples and the starting position. **Load demo** places orders or sets rules using the exercise’s built-in parameters. Click **Play** or **Step** to continue. Skip **Load demo** when testing your own settings. The demo uses its own values regardless of what the fields show. Check **Strategy log** and the current rule to see which settings are active.

![Combined stops in exercise 09. The chart, position, and log appear on the left. Order and rule controls appear on the right.](images/en-US.png)

## 2. Parameter settings

| Control | Default or range | Effect on the current run |
| --- | --- | --- |
| Symbol | SOXL by default, 1–5 letters from A to Z | Each run uses one symbol. Reload after changing the symbol or mode. The chart title shows the active symbol. |
| Shares | Default 1, whole numbers from 1 to 100,000 | Applies to buys and breakout buys. Sell all ignores this field and requires the entire position to be available for sale. |
| Limit | Blank by default | Leave blank to use Plan C for buys or a market order for Sell all. Enter a price for a fixed limit. |
| Limit, Stop, Trigger | Greater than 0, up to 100,000 | Use up to two decimal places at or above 1 and up to four below 1. Use a decimal point and omit the currency symbol. |
| Stop / Trigger | 29.80 / 30.10 in preset C scenarios | Both fields start blank in A, B, and custom scenarios. Click the corresponding button to apply a value. |
| Trail % | Default 1.5, strictly greater than 0 and less than 100 | Enter 1.5 for 1.5%. The calculation uses completed 1-minute bars. |
| Lower low period and buffer | 3 or 5 minutes, At low by default | Choose the buffer first, then click 3m lower low or 5m lower low. The chart’s 1m, 3m, and 5m buttons change only the display. |
| After buy | No stop by default, or choose Price stop, 3m lower low, or 5m lower low | Choose before clicking Buy or setting a breakout. Set a trailing stop separately once you hold shares. |
| Total funds | Default 100,000, range 1–100,000,000 | Change this in Custom. Subsequent runs in the same window use that amount when you reload. |
| Initial shares | Default 0 in Custom, whole numbers from 0 to 100,000 | The lab deducts the cost of the shares at the first price from total funds. Starting with 1,000 and 10 shares at 30 leaves 700 in cash. |
| Playback speed | Default 5×, options 1×, 5×, 10×, 30× | Affects offline playback only. Waiting periods follow the sample clock. |

**Each order has a maximum value of 1,000,000.** To buy, you need at least (shares × buy limit) + 1 in available cash. The extra dollar is a reserve. You pay no fee for it. When Plan C adds to a position, the lab also checks the combined share count and value. The simulator does not support margin borrowing, short sales, or fractional shares.

### Fixed limits and market orders

- A limit buy waits for a later eligible trade at or below the limit. A limit sell waits for a trade at or above the limit. The lab records the sample price, so a buy with a 30.05 limit can fill at 30.01.
- About 30 simulated seconds after you submit a regular fixed-limit buy, the strategy tries to cancel any unfilled shares at the next eligible check. That check can take longer. The time limit applies only to buys.
- A market sell has no minimum fill price. A trigger creates an order that needs a later eligible sample to fill. Open orders and positions can remain when the data ends.

## 3. Plan C · Buying with a price cap

In **exercise 04**, click **Load demo**, then **Play**. Open **Simulated orders**. One attempt to buy can produce several order IDs. Check that the previous order was fully canceled before looking at the next limit price.

| Fixed setting | How it works | Example with an initial reference price of 30.00 |
| --- | --- | --- |
| Buy markup of 0.3% | Multiply the latest price by 1.003, round up to the next valid price increment, and apply the cap. | First limit 30.09 |
| Cap of +1% for the entire sequence | Multiply the initial reference price by 1.01 and round down to a valid price increment. Replacements keep the original cap. | Maximum 30.30 |
| Next check | Wait at least 5 simulated seconds after each confirmation. Query rate limits can extend the wait. | At a latest price of 30.05, the proposed limit is 30.15. |
| Replacement and time limits | Up to 10 replacements, or 11 orders including the first, within at most 150 simulated seconds. | Price chasing stops when a limit is reached. |

These settings are fixed in the program. Time alone cannot trigger a replacement if the proposed price has not increased. Before replacing an order, the lab must confirm **full cancellation with zero fills**, no open orders, and unchanged holdings and available shares. It then checks the latest quote again.

> Stale quotes, a price above the cap, a partial fill, or an uncertain order response can stop the chase. The old order may still be open. Click **Reconcile** to check. If you see UNKNOWN, do not place another buy. Mode C selects the scenario workspace. Plan C controls how the lab buys. You can use them independently.

## 4. Three stops and how to combine them

Start with a simulated position you can sell. An automatic stop in the desktop app attempts to sell the entire position at market, regardless of the manual order’s **Limit** field. The lab checks the trigger conditions and the position again before submitting the sell order.

### 05 · Price stop

Enter a **Stop** below the current price and click **Set price stop**. You can also drag the price tag on the right of the chart below the latest price and confirm. Pale red marks a reference level. Bright red means the stop is active. The price must fall strictly below the stop. A touch alone does nothing. If the price recovers to or above the stop before submission, the lab keeps watching.

### 06–07 · 3-minute and 5-minute lower lows

The lab combines 1-minute bars into the selected period. Look at three consecutive completed bars. If the middle bar’s low is strictly below both neighboring lows, it becomes a candidate reference low. A later completed bar with an even lower low can revise the candidate. Once the lab adopts a stop level, it generally moves only upward while the period and buffer stay the same.

- **At low** uses the reference low directly.
- **ATR buffer** subtracts 0.5 times the average true range (ATR) from the reference low, then rounds down to the nearest cent. ATR is the arithmetic mean of the true ranges of up to 14 recent bars of the selected period, ending at confirmation. A bar’s true range is the largest of three values — its high minus its low, the absolute difference between its high and the previous close, and the absolute difference between its low and the previous close. For the first bar without a previous close, use the high minus the low.

Two consecutive checks must detect a break below the same reference level. The lab checks again before submitting the order. It usually compares the lowest price seen so far in the current bar with the stop. When the lab first selects an alternative support level below the current price, it uses the current close for that bar. The two checks can occur within one bar. There is no need to wait for two bars to close below the stop. The lab waits if there are too few bars to identify a reference low.

| Repeatable exercise | At low, stop → fill | ATR buffer, stop → fill |
| --- | --- | --- |
| 06 · 3-min lower low | 29.58 → 29.35 | 29.45 → 29.21 |
| 07 · 5-min lower low | 29.21 → 28.99 | 29.07 → 28.96 |

Run the demo once, then click **Reset**. This time skip the demo, select **ATR buffer**, and click the lower low button for the same period. The buffer lowers the trigger level. The next eligible sample still determines the fill price.

### 08 · Trailing stop based on the highest close

Let H be the highest close among 1-minute bars that closed after you enabled the rule. The trailing stop level is H × (1 − Trail % ÷ 100). Only a completed bar with a closing price strictly below that level can trigger the stop. A brief intraminute high or dip cannot replace a confirmed close.

In the demo, H reaches 30.90. With **Trail %** set to 1.5, the level is 30.4365. A close of 30.24 confirms the break. The later fill is at 29.58. Changing the percentage preserves the highest close already recorded. The lab applies the new percentage to subsequent closes.

### 09 · Combined stops

Set a price stop, one lower low period, and a trailing stop in sequence. Any one can trigger an attempt to sell the full position. If several qualify during the same check, the lab takes the first signal in this order — **price stop, trailing stop, lower low**. Exercise 09 produces just one sale. Switching from 3 minutes to 5 minutes replaces the lower low period and keeps the price and trailing stops.

## 5. Breakout buys and stops after a buy

The **exercise 10** demo uses a trigger of 30.10, 1 share, Plan C, and a post-buy price stop of 29.70. Watch the sequence unfold.

| Observed price | What happens |
| --- | --- |
| 30.10 | The price equals the trigger. No order yet. |
| 30.15 | The price crosses from at or below the trigger to above it. The lab submits a limit buy at 30.25 with a cap of 30.45. |
| 30.16 | This later tick meets the limit. The 29.70 stop activates only after the lab confirms the fill, final order status, and shares available to sell. |

To set this up manually, clear any conflicting rules. Enter **Shares** and **Trigger**, choose the **After buy** option, and click **Set breakout buy**. If you enter a **Limit**, it must be at least as high as the trigger. A post-buy price stop must be below the trigger. A first tick above the threshold does not establish a crossing. If either the sample times or the trade timestamps are more than 120 seconds apart, the lab waits for a new crossing.

The post-buy stop covers the **entire reconciled position**. While a partially filled order is still open, the new stop is inactive. When you add shares to a position with an active stop, the existing rule stays in effect. You cannot simultaneously set a new post-buy stop. The demo uses 29.70 even though the **Stop** field initially shows 29.80. Check the rule display for the active value.

## 6. Pausing, canceling, and handling faults

In **exercise 11**, click **Load demo**, then **Step** once. Click **Enable strategy**, then **Resume rule**, and finally **Play**. The first button allows strategy actions. The second reactivates the paused rule.

| Action | Result |
| --- | --- |
| Pause | Freezes the offline sample clock. You can still click Step. |
| Pause strategy | Stops the current price chase and new strategy actions. Open orders can still fill as new samples arrive. |
| Cancel order | If the strategy is paused, enable it first. Confirm the current order, request cancellation of the remainder, then reconcile orders and check the position. |
| Clear rules | Removes stop and breakout conditions. Handle any outstanding orders and reconcile them first. |
| Reset / Load a new run | Clears orders and positions for this run and restores the starting state. Export a report before switching. |

### Six fill models in Custom

| Model | What to expect and check |
| --- | --- |
| Next eligible tick | The first qualifying sample after submission fills the entire order. |
| No fills | The order stays unfilled even at a qualifying price. Use this to watch cancellations and replacements. |
| One partial fill | The lab fills half the ordered shares once, rounded down. An order for 4 shares fills 2. An order for 1 fills none. Check that the lab avoids a second buy after canceling the remainder. |
| Lost order response | A missing order in a query does not prove it went unfilled. UNKNOWN blocks resubmission. |
| Lost cancel response | The remaining quantity is uncertain. Avoid repeated cancellation or replacement. Reset if the status remains unknown after reconciliation. |
| Fill during cancel | The lab may report a fill during cancellation if it still has a valid quote and a recent qualifying trade. Reconcile to avoid buying twice. |

Four other fault scenarios show what happens when conditions change. In **Feed outage**, returning quotes cannot restart the original chase. In **Price recovery**, the price recovers to 29.92 at the final check, so no sale occurs. **Strategy restart** simulates an in-memory restart and leaves the rule paused. In **Gap below stop**, the price jumps from 30.10 to 27.50 and the next tick fills the sale at 27.22.

## 7. Market data and custom prices

### A · Live quotes

You need a local OpenD instance, the appropriate market data permissions, and a configured Python quote environment. Enter a symbol, click **Connect**, and confirm. The lab samples roughly every 7 seconds. Without an eligible trade in the past 15 seconds, minute bars are for display only. Collect at least two distinct valid ticks before clicking **Save ticks**. The file contains only timestamps, symbols, and trade prices.

Each run lasts up to about 4 hours. A read error pauses the strategy. Reset and reconnect after three consecutive errors, a session change, or an interruption longer than two minutes. Sampling can miss trades between checks.

### B · Replay

The built-in replay uses 25 hand-written synthetic ticks. SOXL is just a display label. The simulated clock runs from 10:00:00 to 10:01:36 Eastern time on December 14, 2026, with one tick every 4 seconds over 96 seconds. The first price is $30.00 and the last is $30.12. The prices are fictional and do not describe how SOXL traded.

**Next minute** processes the remaining samples in the minute containing the next tick, up to 300 per batch. From the start of the built-in replay, one click takes you to 10:00:56 and the next takes you to the final tick. Use a longer series for lower low exercises over longer periods.

Use **Import CSV** to load a UTF-8 CSV file, preferably under 900 KB. Each file must contain one symbol and 2–12,000 data rows spanning at most 6 hours. Timestamps must increase strictly. Use 13-digit Unix milliseconds or ISO timestamps with a time zone. The following separate CSV example uses the fictional symbol DEMO and synthetic prices.

```csv
time,symbol,price
2026-12-14T10:00:00-05:00,DEMO,30.00
2026-12-14T10:00:04-05:00,DEMO,30.01
2026-12-14T10:00:08-05:00,DEMO,30.02
```

The lab also accepts `time,price` and `time,open,high,low,close`. Enter the symbol in the app if the file omits it. For OHLC data, use completed 1-minute bars timestamped at the exact end of each minute. The lab approximates fills using closing prices only. It cannot infer the order of trades within each minute. Both regular and breakout buys require a limit in this mode. Tick-by-tick price chasing is unavailable.

### C · Custom price path

Click **Custom**. Enter elapsed seconds and price on each line, without a header. Start at 0 and use strictly increasing whole seconds up to 18,000. After the first row, use `-` for a missing price. Sample prices must be greater than 0 and no higher than 100,000. Text input accepts up to six decimal places. The lab supplies 60 synthetic 1-minute bars for context.

```text
0,30.00
5,30.10
10,30.15
15,30.16
20,-
25,29.70
```

Click **Save and return**, then **Load scenario**. Try a breakout at 30.10 using this path. With **Send price**, the default delay is 5 seconds. Enter a whole number from 1 to 300 seconds. A manual price replaces the remaining path from your current point. **Reset** restores the saved path.

## 8. Reviewing a run

Read **Strategy log**, **Simulated orders**, and **Fills** in that order. They tell you why a rule triggered, whether the order reached a final status, and how many shares actually traded. The lab weights average cost by share count. Unrealized P&L = (last price − average cost) × shares held. A dash appears when you hold shares and the price is unavailable. Realized P&L accumulates (sale price − average cost) × shares sold for each fill.

**Export report** saves the current run’s records and snapshots of up to 10 previous runs in this window. To compare settings, use the same samples, starting funds, and endpoint. Change just one parameter at a time. Save under a new filename before closing the window.

> The chart shows source time. The strategy runs on a separate virtual regular-session clock. The simulator omits order book queues, real latency, fees, and slippage. The results show how the program handles these samples. They cannot predict returns or establish how a broker would fill an order.
