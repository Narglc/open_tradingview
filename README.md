# OpenChart

可自托管的加密货币图表工作台。默认打开 OKX 的 BTC/USDT 五分钟 K 线，同时展示 Range Filter、布林带、成交量和 RSI。点图例旁的设置按钮可以调参，同一指标可以添加多次。币对、周期、自选列表和已添加的脚本保存在当前浏览器。

## 本地运行

推荐使用带内置 `node:sqlite` 的 Node.js 22.13 或更新版本。若运行环境没有 SQLite 支持或无法写入缓存，行情接口仍可工作。

```sh
npm ci
npm run build
npm start
```

打开 [本机工作台](http://127.0.0.1:18765/)。修改界面时可以单独运行 `npm run dev`。生产入口为 `server/start.mjs`，支持用 `HOST` 和 `PORT` 修改监听地址。

## 图表和行情

- 支持 BTC、ETH、SOL、XRP、DOGE 和 LINK 的 USDT 现货，周期可选 1 分钟、5 分钟、15 分钟、1 小时、4 小时和 UTC 日线。
- K 线和指标共用时间轴及十字线。主图上滚动鼠标滚轮、双指缩放或点底部的「−」「＋」可以改变每屏显示的根数。在底部时间刻度左右拖动可横向拉伸，在右侧价格刻度上下拖动可纵向拉伸。主图与副图之间的分隔线可以上下拖动，调整各自高度。左侧工具支持绘制水平线和趋势线。
- 点「指标」添加指标，在「已添加」中调整参数、隐藏或移除。BOLL 默认取 20 周期简单均值，上下各 2 个总体标准差，可以修改基线类型与显示偏移。RSI 默认使用 14 周期 Wilder 平滑，可调整信号均线和超买超卖线。VOLUME 显示基础币成交量，支持均量线和前收盘价着色。
- 主图可叠加多条 MA 和 EMA，分别默认使用 20 周期简单均线和 9 周期指数均线。每条可独立修改周期、数据源和偏移。点指标设置中的「线条与颜色」可调线宽和固定颜色，动态配色由脚本或指标控制。保存指标模板也会保存这些样式。
- 隐藏副图后，其他图表会自动占用空出的高度。通过图例或「已添加」可恢复。个别指标计算失败时，点开高低收旁的异常提示即可修复、隐藏或移除该指标，处理后可继续导出图片。
- 在「指标 → 内置指标」中点 KDJ 或 MACD 旁的加号，每项会打开独立副图。两者可以同时使用，点图例旁的设置按钮可修改参数。
  - KDJ 默认用 9 根 K 线计算 RSV，K、D 各用 3 周期递推平滑。K 和 D 从 50 起算，J 等于 3K − 2D，可超出 0–100。首个完整窗口前留空，窗口内高低价相等时沿用上一个 RSV，初值为 50。[KDJ 社区公式](https://www.tradingview.com/script/BNpuF7dG-KDJ-indicator/)
  - MACD 默认取收盘价，使用 12、26、9 周期的 EMA。DIF 为快慢均线之差，DEA 为信号线，柱高取 DIF − DEA。四种柱色表示正负和相对上一根的增减，快慢线和信号线均可单独选择 EMA 或 SMA。[TradingView MACD 说明](https://www.tradingview.com/support/solutions/43000502344-moving-average-convergence-divergence-macd/)
- 每个币对和周期首屏加载最近 900 根连续 K 线。浏览器直连 OKX 的公开 WebSocket，K 线与自选报价分开订阅，同一页的多张图共享连接。右上角「推送」表示已收到 K 线更新，「轮询」表示使用 HTTP 数据。连接断开后自动重连，前台轮询约每 8 秒一次。最新一根随成交变化，24 小时涨跌幅以交易所的滚动 24 小时开盘价为基准。
- 首屏读取随项目保存的真实行情快照，再刷新当前行情。自选中其他币种的异常报价会留空。当前币种不可用时，页面展示缓存或快照。底栏显示 K 线的采集时间，和图表时间轴一样使用 UTC。

## 历史数据与本地缓存

工作台自动把已收盘的 OKX 现货 K 线保存到 `.runtime/candles.sqlite`，重启后可复用，无需启动独立数据库。历史请求按币种、周期和开盘时间读取。只有整页 300 根连续且已收盘时才直接返回本地数据，有缺口时向 OKX 查询并写回。可在浏览器网络面板查看 `/api/history` 的 `X-OpenChart-Cache` 响应头，`HIT` 表示本地命中。实时行情仍需要网络。

已有 Freqtrade 下载的 OKX 现货 Feather 文件时，可以在项目根目录选择执行一次导入。下面的命令使用 uv 临时加载 PyArrow，也可在安装了 PyArrow 的 Python 环境中直接运行脚本。

```sh
uv run --no-project --with pyarrow python scripts/import-okx.py /path/to/user_data/data/okx
```

仅导入当前支持的币种和周期，例如 `BTC_USDT-5m.feather`。请确认数据来自 OKX 现货，时间列为 UTC，成交量单位为基础币。脚本跳过子目录、合约文件、已有记录以及每份文件中缺少后继记录的末根。导入前保留原始文件即可。缓存位于 Git 忽略目录中，当前未设自动清理期限。

## 看盘工作区

按 `W` 或点顶部的「工作区」打开管理窗口。首次使用会沿用原来的指标与多图布局，保存在「默认工作区」。

1. 输入名称，点「复制并切换」，例如建立「日内动量」。新旧工作区各自自动保存交易对、周期、图表类型、自选、指标和多图设置。切换后从最新行情开始。
2. 用 `T` 应用「短线动量」，再用 `L` 选择「左右双图」。切回默认工作区时，原来的指标和布局仍然保留。切走后可将自定义工作区移到回收站，彻底删除前可以恢复。
3. 「导出当前工作区」下载 JSON 备份，含已应用的 Pine 源码与参数。导入会新建副本，同名自动加编号，切换到该副本后才运行其中的指标。只导入可信的文件。编辑器草稿、独立指标模板、画线、提醒和 K 线缓存均不随备份传输。

同一浏览器的各个工作区按交易所、币对和周期共享画线与纯价格提醒。涉及指标的提醒只在创建它的工作区监测，切换到同名指标也不会串用。

### 常用操作

- **条件提醒**按 `A` 打开。可监测价格、内置指标或 Pine 曲线相对固定值或另一条曲线的上穿、下穿和双向穿越。支持实时或收盘确认、暂停、恢复和查看最近 100 条记录。每条规则每根 K 线最多提醒一次。仅在页面运行期间监测主图所选币对和周期，切换后其他规则等待切回。历史浏览期间仍用实时窗口计算，快照和历史读数不会触发提醒。提醒只在本页显示。
- **多图布局**按 `L` 打开，可选单图、左右双图、上下双图或四图。对照图可单独调整币种、周期和常用均线，也可以同步周期、联动十字线读数或交换到主图。窄屏会改为上下滚动。主图负责完整指标、画线、历史定位和 PNG 导出，对照图展示近期行情。
- **画线工具**在左侧工具栏，手机点底部「画线」。矩形选两个对角，斐波那契回撤选波段起止点，平行通道先点两个趋势端点再点第三点确定宽度。按 `Esc` 取消当前操作。已完成的图形随币对和周期保存在浏览器中。
- **编辑画线**时切回十字光标，点选图形，拖动锚点调整位置。浮动工具条可以改色、恢复默认颜色、撤销、重做或单独删除。选中后可用 `Delete` 删除，图表获得焦点时可按 `Ctrl / ⌘ + Z` 撤销、`Ctrl / ⌘ + Shift + Z` 重做。切换币对或周期后编辑历史会重置。清除全部画线无法撤销。
- **历史 K 线**。在主图向右拖，把更早的行情移入视野，接近左边缘时会自动往前补最多 300 根。也可以按底部「更早」或点「定位日期」（快捷键 `G`），按 UTC 输入日期和时间，直接查看对应周期的那根 K 线。历史窗口内可向两侧继续翻页，指标随已加载的历史重算。每个窗口最多保留 5 万根，继续翻页时会释放另一端的数据。浏览期间实时报价持续更新，点「回到最新」即可跟随当前 K 线。可回看的起点取决于该币对和周期在 OKX 的记录。[OKX 历史 K 线接口](https://www.okx.com/docs-v5/en/#order-book-trading-market-data-get-candlesticks-history)
- **历史切周期**会优先保留视野中固定的 K 线，否则以屏幕中央的时间为准。比如从 5 分钟图的 02:35 切到 15 分钟图，会选中 02:30 开始的那根，直接切回后仍定位在 02:35。如果请求失败，保留原图和周期。
- **长周期指标**在定位日期或历史切周期时会按可见内置指标的参数自动补充最多 3 页更早的 K 线，保留选中位置和时间标记。更长的周期或自定义 Pine 脚本可点「更早」继续补充。EMA 等递推指标的结果会受已加载历史长度影响。
- **指标模板**位于「指标」旁，快捷键为 `T`。「短线动量」组合成交量、KDJ、MACD，「布林通道」组合 BOLL、成交量、RSI，「社区信号」组合 Range Filter、QQE MOD 和成交量。可以将当前组合命名保存，包含 Pine 源码、输入参数、显示顺序和显隐状态。应用模板后可用「恢复切换前的指标」找回上一组。模板保存到当前浏览器。
- **数据窗口**位于自选列表下方。十字线指向哪根 K 线，窗口就显示那根的 UTC 时间、开高低收、成交量、可见指标和脚本标记。单击主图可固定读数，移开鼠标后仍能查看。用前后箭头逐根切换，实时视图点「最新」可查看当前 K 线，历史视图点「末根」可查看已载入窗口的最后一根。手机从图表下方的「数据」进入。
- **区间测量**通过主图上的两个点显示带方向的价差、百分比和间隔的 K 线根数。水平线、趋势线和测量按交易所、币对、周期保存在本机，可撤销最后一笔。手机从图表下方的「画线」进入。
- **导出图表**使用顶部的相机按钮，下载主图可视范围的 PNG，包含币对、周期、交易所、图例、指标窗格和画线。

指标模板的设计参考了 aggr.trade 将脚本与参数一起保存的方式。画线与图片导出参考了 KLineChart Pro 的图表工具栏，以及 Lightweight Charts Python 按标签保存、恢复标注的工作流。[aggr.trade 指标预设](https://github.com/Tucsky/aggr/blob/master/src/components/chart/IndicatorPresetDialog.vue) · [KLineChart Pro 工具栏](https://github.com/klinecharts/pro/tree/main/src/widget) · [Lightweight Charts Python 画线工具](https://lightweight-charts-python.readthedocs.io/en/latest/reference/toolbox.html)

## 粘贴社区指标

按 `P` 打开「Pine 编辑器」，粘贴完整源码，再点「添加到图表」或按 `Ctrl / ⌘ + Enter`。脚本的 `input` 声明生成设置表单，`overlay` 决定主图或副图。默认 Range Filter 沿用图表红绿 K 线配色，可在设置中打开脚本配色。新粘贴的指标默认使用源码配色。

新脚本和各个已添加脚本的草稿独立保存。允许浏览器会话存储时，在同一标签页刷新后可继续编辑。报错包含行号时会选中出错行。修改源码重新应用时，会尽量保留同名、同类型且仍在允许范围内的自定义参数。

试用超级趋势时，按 `I` 搜索 `Supertrend` 并添加，或在 Pine 编辑器的「选择示例源码」中打开。这个原创示例可以调整 ATR 周期、倍数和反转标记。解释器还支持 `ta.dmi` 的三个返回值、`ta.stoch`、`ta.cci`、`ta.linreg` 和 `ta.change`。技术指标的周期需要固定在 1 至 5000 之间。

编辑器还内置以下三个社区指标的独立实现，源码中注明原作者和出处。

| 社区指标 | Pine 版本 | 已验证的图表效果 |
|---|---|---|
| [Range Filter Buy and Sell 5min](https://www.tradingview.com/script/J8GzFGfD/) | v5 | 过滤线、上下通道、填色、K 线配色和买卖标记 |
| [UT Bot Alerts](https://www.tradingview.com/script/n8ss8BID/) | v4 | ATR 跟踪、同周期平均 K 线收盘价、买卖标记 |
| [QQE MOD](https://www.tradingview.com/script/TpUW4muw/) | v6 | 双 QQE、动量柱、趋势线、零线和脚本参数 |

本地 Pine 解释器在浏览器中逐根计算，每页最多同时运行 3 个 Worker。每次脚本计算独立初始化状态，单次超时 8 秒，空闲线程 30 秒后释放。没有启用提醒且未打开提醒面板时，实时报价继续刷新，图表完成当前计算后直接处理最新的行情窗口。

当前支持历史引用、条件分支、自定义函数、元组、常用均线、ATR、RSI、标准差和交叉计算，支持 `plot`、`plotshape`、`fill`、`hline` 和 `barcolor`。可以用 `[_, upper, lower] = ta.bb(close, 20, 2)` 或 `[_, _, hist] = ta.macd(close, 12, 26, 9)` 读取多个返回值，也能用 `ta.highest(20)[1]` 和 `ta.lowest(20)[1]` 查看前一根的区间高低点。

脚本使用跨品种或跨周期取数、循环等未支持的表达式时，编辑器会显示错误并保留原图。回放和策略回测留到下一阶段。

## 代码结构

- `src/main.js` 连接工作区、主图和交互事件。`src/workspace-store.js` 管理工作区存储、旧版配置和备份，`src/workspace.js` 提供默认指标及模板，`src/study-manager.js` 管理指标计算、参数提交和结果缓存。
- `src/market-feed.js` 协调快照、轮询与增量推送，`src/okx-stream.js` 管理 WebSocket 连接和订阅，`src/quote-panel.js` 更新报价视图。
- `src/history.js` 管理历史窗口，`server/market.mjs` 向交易所取数，`server/candle-store.mjs` 管理本地缓存。
- `src/alerts-engine.js` 与 `src/alerts.js` 分别处理条件计算和界面。`src/multichart*.js` 管理布局、订阅和独立图表。未完成的优化见 [todo.md](todo.md)。

## 验证

```sh
npm test
npx playwright install chromium
npm run test:chart
# 在另一个终端启动工作台后运行
npm run test:browser
```

浏览器测试通过 `APP_URL` 指定工作台地址，设置 `SCREENSHOT_DIR` 可以导出桌面和手机截图。要验证公开原版，另将三个作者的源码分别保存为 `range.pine`、`ut.pine` 和 `qqe.pine`，将 `PINE_FIXTURE_DIR` 指向它们所在的目录。单元测试和浏览器测试都会使用这些原文。

运行 `npm run verify:reference` 可联网核对默认指标。脚本用交易所、币对、周期和开盘时间对齐 OKX 与 TradingView 的已收盘 K 线，再比较收盘价、RSI、布林带上下轨、成交量和 MACD 的 DIF、DEA。

内置指标的参数可参阅 TradingView 的[相对强弱指数说明](https://www.tradingview.com/support/solutions/43000502338-relative-strength-index-rsi/)、[平滑均线说明](https://www.tradingview.com/support/solutions/43000742042/)、[布林带说明](https://www.tradingview.com/support/solutions/43000501840-bollinger-bands-bb/)和[成交量说明](https://www.tradingview.com/support/solutions/43000591617-volume/)。

## 开源许可

本项目采用 [Apache License 2.0](LICENSE)。图表使用 TradingView 的 Lightweight Charts，第三方署名随构建产物提供。[依赖署名](public/NOTICE.txt)
