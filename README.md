# Stock Trading Strategy Rehearsal and Simulation

**股票交易策略演练与模拟**　·　TradingSys Strategy Lab Preview.10　·　Windows x64　·　简体中文 / English

用同一组行情反复演练买入、撤单、突破与止损，逐笔核对策略信号和实际模拟成交。两个版本默认离线，所有订单只在本机内存中处理。

Practice entries, cancellations, breakouts and stops against the same price path. Compare the signal, the order and the simulated fill one tick at a time. Both editions start offline and keep orders in memory.

**[下载中英双版本 Windows 压缩包 · Download both Windows editions](https://github.com/BoqiangChen815/Stock-Trading-Strategy-Rehearsal-and-Simulation/releases/download/v2.0.0-preview.10.1/TradingSys-Strategy-Lab-Preview.10-Windows-x64.zip)**

| 语言 / Language | 策略与参数 / Strategies and settings | 使用手册 / User guide | 源码 / Source |
| --- | --- | --- | --- |
| 简体中文 | [策略与参数详解](docs/strategies.zh-CN.md) | [使用说明](zh-CN/README.md) | [中文版](zh-CN/) |
| English | [Strategy and parameter guide](docs/strategies.en-US.md) | [Getting started](en-US/README.md) | [English edition](en-US/) |

**[免责声明 · Disclaimer](DISCLAIMER.md)**　仅供教学和模拟练习，不构成投资建议。模拟结果不能预测收益，真实交易可能亏损。

For education and practice only. No investment advice. Simulated results cannot predict returns, and real trading can lead to losses.

## 快速开始

1. 在 [Releases](https://github.com/BoqiangChen815/Stock-Trading-Strategy-Rehearsal-and-Simulation/releases/tag/v2.0.0-preview.10.1) 下载以 **Windows-x64.zip** 结尾的文件，完整解压。GitHub 自动生成的源码包需要自行编译。
2. 打开 `zh-CN/TradingSys-Lab10.exe`。首次进入 C 场景实验，点「加载示范」和「播放」。第 04 题演示追价硬顶，故意不成交。想看买入与卖出，请选 01–03。
3. 在压缩包的 `docs` 文件夹双击 `strategies.zh-CN.html` 打开离线指南。重置或关闭前，先导出想保留的报告。

中文版和英文版均需 64 位 Windows、.NET Framework 4.8 和安装在默认位置的 64 位 Node.js 22 或更高版本。离线练习无需券商账户。实时行情模式需另行配置本机 OpenD 和 Python 行情环境，确认后才读取行情。

![第 09 题演练固定价、破低和回撤组成的全仓止损](docs/images/zh-CN.png)

## Quick start

1. Download the file ending in **Windows-x64.zip** from [Releases](https://github.com/BoqiangChen815/Stock-Trading-Strategy-Rehearsal-and-Simulation/releases/tag/v2.0.0-preview.10.1). Extract the entire folder. GitHub's automatic source archives require a local build.
2. Open `en-US/TradingSys-Lab10.exe`. In C Scenarios, select **Load demo**, then **Play**. Exercise 04 deliberately leaves orders unfilled to demonstrate the price cap. Select 01–03 to see a buy and a sale.
3. Open `docs/strategies.en-US.html` for the offline strategy guide. Export any reports you want to keep before resetting or closing the app.

Both editions require 64-bit Windows, .NET Framework 4.8 and 64-bit Node.js 22 or newer in the default location. Offline exercises need no brokerage account. Live quotes require a separately configured OpenD and Python environment and explicit confirmation.

![Exercise 09 combines price, lower-low and trailing stops on one position](docs/images/en-US.png)

## 练习内容 · What to explore

| 模式 / Mode | 演练内容 | Try it |
| --- | --- | --- |
| A · 实时行情 / Live quotes | 只读采样、过期报价与断线处理 | Observe read-only ticks, stale quotes and disconnections. |
| B · 历史回放 / Replay | 25 条合成价格，或自行导入逐笔、分钟线 CSV | Replay 25 synthetic ticks, or import your own tick or minute-bar CSV. |
| C · 场景实验 / Scenarios | 11 项练习、8 种异常场景及自定义路径 | Work through 11 exercises, 8 fault scenarios and a custom path. |

## 编译与核对 · Build and verify

从仓库根目录打开 PowerShell，进入一个语言目录后运行以下命令。要检查发布包原始文件，请先在该语言目录运行 `node .\scripts\verify.cjs`。发布清单和预编译程序随 Windows 压缩包提供。

In PowerShell, choose a language folder and run the following commands. To verify the original release files, run `node .\scripts\verify.cjs` in that language folder before rebuilding. Each Windows release folder includes its own manifest and executable.

```powershell
Set-Location .\en-US   # 或 / or .\zh-CN
.\scripts\build.ps1
node --test --test-concurrency=1 .\tests\broker.test.cjs .\tests\lab.test.cjs
(Start-Process .\TradingSys-Lab10.exe -ArgumentList '--offline-check' -WindowStyle Hidden -Wait -PassThru).ExitCode
```

| 技术说明 / Technical notes | 中文 | English |
| --- | --- | --- |
| 撮合与记账 / Matching and accounting | [撮合模型](zh-CN/docs/FILLS.md) | [Fill models](en-US/docs/FILLS.md) |
| 可选行情 / Optional quote feed | [只读行情](zh-CN/docs/FEED.md) | [Read-only quotes](en-US/docs/FEED.md) |
| 离线验收 / Offline checks | [复查步骤](zh-CN/docs/ACCEPTANCE.md) | [Test instructions](en-US/docs/ACCEPTANCE.md) |

## 数据来源 · Data sources

B 模式的内置回放使用 [25 条人工编写的模拟价格](zh-CN/data/synthetic-replay.json)，每 4 秒一条，共 96 秒。SOXL 仅为示例标签。C 模式同样使用合成数据。程序不向券商发单。只有在你确认后，A 模式才会读取本机 OpenD 的行情。

Mode B uses [25 synthetic ticks](en-US/data/synthetic-replay.json) spaced four seconds apart over 96 seconds. SOXL is a display label. Mode C also uses synthetic data. The lab never sends orders to a broker. Mode A reads local OpenD quotes only after confirmation.

## 双许可证 · Dual licensing

**`MIT OR GPL-3.0-only`**　·　Copyright (c) 2026 BoqiangChen815

你可以选择 [MIT](LICENSE-MIT) 或 [GNU GPL 第 3 版](LICENSE-GPL-3.0) 中的一种，按所选许可证的条款使用、修改和分发本项目。中英文两版适用相同的[授权说明](LICENSE)。外部行情、用户导入的数据及第三方软件各自适用其原有条款。

Choose either the [MIT License](LICENSE-MIT) or the [GNU General Public License, version 3 only](LICENSE-GPL-3.0). The same [licensing terms](LICENSE) apply to both editions. Third-party software, external market data and user imports remain subject to their own terms.
