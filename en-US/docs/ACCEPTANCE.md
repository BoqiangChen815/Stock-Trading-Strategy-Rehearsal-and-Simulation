# Preview.10 · Offline verification

The offline suite checks the local simulation engine, the Windows desktop interface, unusual order responses, mock quotes, and process isolation. The lab excludes the Preview.9 trading gateway, persistent runtime store, tokens, port listeners, launchers, and user records. The only external data path is the local quote reader, which requires explicit approval in A Live quotes.

## Current verification results

With the synthetic replay in place, both editions passed 53 Node.js tests, 21 offline Python tests and 426 Windows desktop checks each. The two editions matched across 621 frames covering 18 scenarios and the built-in replay. These checks used no live quotes.

## Checking the current built-in replay

Open B Replay, keep the default data source, click **Load replay**, and confirm. The file `data/synthetic-replay.json` contains 25 hand-written synthetic ticks. SOXL is only a display label.

| Action | Expected result |
| --- | --- |
| Inspect the first tick | The simulated clock reads 10:00:00 Eastern time on December 14, 2026. The price is $30.00. |
| Click Step once | The clock advances 4 seconds to 10:00:04. The price is $30.01. |
| Reset and click Next minute twice | The first click stops at 10:00:56. The second reaches the final tick at 10:01:36, priced at $30.12. The path spans 96 seconds. |
| Import a CSV, then restore the built-in replay | Check the imported symbol and prices first. After restoring the default and reloading, the synthetic path should reappear. |

## Earlier English build results

These figures describe Preview.10 **before the built-in replay changed**. Use the commands below to verify the current package.

The English Preview.10 build passed all 52 Node.js tests and all 21 offline Python tests. The desktop check ran in a hidden Windows Forms window and passed 425 checks across six rendered views. These checks used no live quote connection.

A side-by-side check ran the Chinese and English editions through all 18 scenarios and the built-in replay. Across 621 frames, the runs matched on order status, fills, positions, cash, profit and loss, and rule state. The check also covered a manual sale, resuming a paused rule, and exporting a report after each run.

The English edition translates messages in `lib/` as well as the interface and documentation. The translated files therefore have different hashes from their Chinese counterparts. Use the English release manifest to check this package.

## Original release record

The results below come from the **original Chinese Preview.10 release** and describe the baseline for the English edition.

The original verification did not connect to a live OpenD instance, start a user session, query accounts, place or cancel orders on anyone's behalf, or operate Preview.9.

| Component | Original results |
| --- | --- |
| Reused code and data | At packaging, all 12 files in `lib/` matched the published Preview.9 files byte for byte. They included the engine, strategy, price chasing, session and support modules, and six original modules. |
| Node.js 26.14.0 | 52 of 52 tests passed, covering 18 local broker checks and 34 application checks. Feed integration used an injected mock reader. |
| Python 3.13 | 21 of 21 tests passed in the local quote environment. A mock SDK handled session checks, missing and stale data, failures, output noise, EOF, and resource cleanup. The suite blocked network access and real SDK imports. The actual SDK review was limited to interface source code. |
| Windows desktop | A hidden native window passed 425 checks. Six rendered views covered layout, control bounds, dragging the stop tag, changing a stop, Plan C, buying and selling, replay, and manual price input. |

The engine retains the baseline session restrictions. The lab maps incoming samples to a separate virtual regular trading day while the display clock keeps the original sample times. The main program accepts no external choice of account, order destination, child process, or network address. Offline modes B and C do not load the quote SDK.

## Reference outcomes with preset data

| Exercise | What to expect |
| --- | --- |
| 01–03 | Submit a limit buy for one share at $30.05. The next sample fills at $30.01. Reconcile and sell the position at market. The next sample fills at $30.02, leaving $100,000.01 in simulated cash. |
| 04 | The first limit is $30.09 and the cap is $30.30. A replacement requires verification that the previous order was canceled in full with zero fills. A price above the cap ends the chase without another buy. |
| 05 | The price must fall strictly below the stop and pass a second check. The standard case sells once. Dragging changes the stop. In the recovery scenario the recheck reads $29.92, so there is no sell order. |
| 06 / 07 | The three- and five-minute rules establish separate reference lows in their respective exercises. Each submits one sell order after confirmation. |
| 08 | The highest completed one-minute close is $30.90. The 1.5% trailing stop is $30.4365. A brief dip alone cannot replace closing-price evidence. |
| 09 | Multiple conditions can trigger in one cycle. The lab submits a single order to close the position. |
| 10 | A buy requires an upward crossing. Confirmation of the fill activates a $29.70 price stop. |
| 11 | Enable the paused strategy and resume the rule separately. A simulated restart leaves the strategy disabled. |
| Fault cases | A two-share fill on a four-share buy never prompts a top-up. Both lost acknowledgments block further submissions. A fill during cancellation avoids a duplicate buy. Quote loss stops price chasing. A gap can separate the trigger and fill prices. |
| A / B | Mock quotes cover all four sessions and exclude stale trades. Replay covers single steps, minute steps, four speeds, resets, CSV imports, and the limits of close-only approximations. |

## Repeating the offline checks

Open PowerShell in the English edition’s folder. For an unpacked release with `RELEASE-MANIFEST.json`, start by checking the original package files before rebuilding or editing anything.

```powershell
node .\scripts\verify.cjs
```

A source-only checkout needs a local executable for the desktop test. Build it with `.\scripts\build.ps1`. A new executable can have a different digest from the packaged binary.

Run the test suites and hidden-window check below. The Python command uses the optional local quote environment. An alternative interpreter with time zone data can run `python -I -B .\tests\test_feed.py`.

```powershell
node --test --test-concurrency=1 .\tests\broker.test.cjs .\tests\lab.test.cjs
& "$env:LOCALAPPDATA\TradingSys\opend-venv\Scripts\python.exe" -I -B .\tests\test_feed.py
(Start-Process .\TradingSys-Lab10.exe -ArgumentList '--offline-check' -WindowStyle Hidden -Wait -PassThru).ExitCode
```

The last command should return `0`. The hidden-window check never starts a feed. It cannot cover actual user clicks or every display scaling setting. Launching the application without arguments always opens offline in C Scenarios.

These checks cover the lab's behavior on sampled data. They establish no claims about market performance, investment returns, real orders, or a broker's paper fills.
