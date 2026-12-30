// Original example implementations. Attribution links identify the community indicators.
const rangeUrl = 'https://www.tradingview.com/script/J8GzFGfD/'
const utUrl = 'https://www.tradingview.com/script/n8ss8BID/'
const qqeUrl = 'https://www.tradingview.com/script/TpUW4muw/'
const nweUrl = 'https://www.tradingview.com/script/Iko0E2kL-Nadaraya-Watson-Envelope-LuxAlgo/'

export const pineExamples = [
  {
    id: 'range',
    name: 'Range Filter · 5min',
    url: rangeUrl,
    author: 'DonovanWall / guikroth / tvenn（PHVNTOM_TRADER）',
    source: `//@version=5
// 本项目独立实现。原思路 DonovanWall，guikroth 改编，tvenn 发布 v5。
// ${rangeUrl}
indicator("Range Filter · 5min", overlay=true)
price = input.source(close, "Source")
length = input.int(100, "Sampling Period", minval=1)
factor = input.float(3.0, "Range Multiplier", minval=0.1)
changeSize = ta.ema(math.abs(price - price[1]), length)
width = factor * ta.ema(changeSize, 2 * length - 1)

center = 0.0
last = nz(center[1])
center := price > last ? math.max(last, price - width) : math.min(last, price + width)
slope = 0
slope := center > center[1] ? 1 : center < center[1] ? -1 : nz(slope[1])
moving = price != price[1]
rising = slope == 1 and price > center and moving
falling = slope == -1 and price < center and moving
side = 0
side := rising ? 1 : falling ? -1 : side[1]

tone = slope > 0 ? color.white : slope < 0 ? color.blue : #90bff9
mid = plot(center, "Range Filter", color=tone, linewidth=2)
hi = plot(center + width, "High Target", color=color.new(color.white, 70))
lo = plot(center - width, "Low Target", color=color.new(color.blue, 70))
fill(hi, mid, color.new(color.white, 90))
fill(lo, mid, color.new(color.blue, 90))
barcolor(rising ? color.white : falling ? color.blue : #90bff9)
plotshape(rising and side[1] == -1, "Buy", shape.labelup, location.belowbar, color.new(#aaaaaa, 20), text="Buy")
plotshape(falling and side[1] == 1, "Sell", shape.labeldown, location.abovebar, color.new(color.blue, 20), text="Sell")`,
  },
  {
    id: 'ut',
    name: 'UT Bot Alerts',
    url: utUrl,
    author: 'QuantNomad（原作 Yo_adriiiiaan，构思 HPotter）',
    source: `//@version=4
// 本项目独立实现，参考 QuantNomad 的 UT Bot Alerts。
// ${utUrl}
study("UT Bot Alerts", overlay=true)
key = input(1, title="Sensitivity")
period = input(10, title="ATR Period", minval=1)
useHA = input(false, title="Use Heikin Ashi close")
price = useHA ? ohlc4 : close
gap = key * atr(period)
stop = 0.0
prior = nz(stop[1])
aboveStop = price > prior
belowStop = price < prior
stop := aboveStop and price[1] > prior ? max(prior, price - gap) :
   belowStop and price[1] < prior ? min(prior, price + gap) :
   aboveStop ? price - gap : price + gap
up = crossover(price, stop)
down = crossover(stop, price)
barcolor(price > stop ? color.green : price < stop ? color.red : na)
plotshape(up, "Buy", shape.labelup, location.belowbar, color.green, text="Buy")
plotshape(down, "Sell", shape.labeldown, location.abovebar, color.red, text="Sell")`,
  },
  {
    id: 'qqe',
    name: 'QQE MOD',
    url: qqeUrl,
    author: 'Mihkel00（基于 Glaz 的 QQE）',
    source: `//@version=6
// 本项目独立实现，参考 Mihkel00 的双 QQE 与布林带信号。
// ${qqeUrl}
indicator("QQE MOD", overlay=false)
firstSource = input.source(close, "Primary source")
firstLen = input.int(6, "Primary RSI length", minval=1)
firstSmooth = input.int(5, "Primary smoothing", minval=1)
firstWidth = input.float(3.0, "Primary QQE factor")
secondSource = input.source(close, "Secondary source")
secondLen = input.int(6, "Secondary RSI length", minval=1)
secondSmooth = input.int(5, "Secondary smoothing", minval=1)
secondWidth = input.float(1.61, "Secondary QQE factor")
threshold = input.float(3.0, "Secondary threshold")
window = input.int(50, "Band length", minval=1)
scale = input.float(0.35, "Band multiplier", minval=0.001, maxval=5, step=0.1)

channel(seriesPrice, period, smoothing, multiple) =>
    oscillator = ta.ema(ta.rsi(seriesPrice, period), smoothing)
    spread = multiple * ta.ema(math.abs(oscillator - oscillator[1]), 2 * period - 1)
    floorBand = 0.0
    ceilBand = 0.0
    floorBand := oscillator[1] > floorBand[1] and oscillator > floorBand[1] ? math.max(floorBand[1], oscillator - spread) : oscillator - spread
    ceilBand := oscillator[1] < ceilBand[1] and oscillator < ceilBand[1] ? math.min(ceilBand[1], oscillator + spread) : oscillator + spread
    switchUp = ta.cross(oscillator, ceilBand[1])
    switchDown = ta.cross(floorBand[1], oscillator)
    mode = 0
    mode := switchUp ? 1 : switchDown ? -1 : mode[1]
    axis = mode == 1 ? floorBand : ceilBand
    [axis - 50, oscillator - 50]

[reference, fast] = channel(firstSource, firstLen, firstSmooth, firstWidth)
[signal, slow] = channel(secondSource, secondLen, secondSmooth, secondWidth)
basis = ta.sma(reference, window)
radius = ta.stdev(reference, window) * scale
isUp = slow > threshold and fast > basis + radius
isDown = slow < -threshold and fast < basis - radius
histColor = math.abs(slow) > threshold ? color.new(#707070, 20) : na
plot(signal, "Secondary QQE Trend Line", color.white, linewidth=2)
plot(slow, "Secondary RSI Histogram", histColor, style=plot.style_columns)
plot(isUp ? slow : na, "QQE Up Signal", #00c3ff, style=plot.style_columns)
plot(isDown ? slow : na, "QQE Down Signal", #ff0062, style=plot.style_columns)
hline(0, "Zero Line", color.white, linestyle=hline.style_dotted)`,
  },
  {
    id: 'nwe',
    name: 'Nadaraya-Watson Envelope [LUX]',
    url: nweUrl,
    author: 'LuxAlgo · OpenChart 独立实现',
    source: `//@version=6
// 原指标 LuxAlgo · ${nweUrl}
// OpenChart 本地扩展 oc.nw 返回高斯核估计、绝对偏差和数据源。
// 默认历史轨道和标记会重绘。关闭后仅使用当前及更早的 K 线。
indicator("Nadaraya-Watson Envelope [LUX]", overlay=true)
bandwidth = input.float(8.0, "带宽 Bandwidth", minval=0.01, step=0.1)
mult = input.float(3.0, "倍数 Mult", minval=0.0, step=0.1)
source = input.string("close", "数据源 Source", options=["close", "open", "high", "low", "hl2", "hlc3", "hlcc4", "ohlc4"])
repaint = input.bool(true, "重绘平滑（历史值会变化）")
showSignals = input.bool(true, "显示越轨标记")

[estimate, error, price] = oc.nw(source, bandwidth, repaint)
upper = estimate + mult * error
lower = estimate - mult * error
above = repaint ? price > upper and price[1] < upper : ta.crossover(close, upper)
below = repaint ? price < lower and price[1] > lower : ta.crossunder(close, lower)
plot(upper, "Upper", #089981, linewidth=2)
plot(lower, "Lower", #F23645, linewidth=2)
plotshape(showSignals and above, "Crossover", shape.triangledown, location.abovebar, #F23645)
plotshape(showSignals and below, "Crossunder", shape.triangleup, location.belowbar, #089981)`,
  },
  {
    id: 'supertrend',
    name: 'Supertrend',
    url: 'https://www.tradingview.com/support/solutions/43000634738-supertrend/',
    author: 'OpenChart 原创',
    source: `//@version=6
// OpenChart 原创示例。收盘价突破跟踪线时切换方向，触及线时维持原方向。
indicator("Supertrend", overlay=true)
atrPeriod = input.int(10, "ATR 周期", minval=1, maxval=5000)
factor = input.float(3.0, "ATR 倍数", minval=0.1, step=0.1)
showTurns = input.bool(true, "显示反转标记")

[trail, direction] = ta.supertrend(factor, atrPeriod)
turn = ta.change(direction)
plot(trail, "Supertrend", direction < 0 ? color.teal : color.red, linewidth=2)
plotshape(showTurns and turn < 0, "转多", shape.triangleup, location.belowbar, color.teal, text="转多")
plotshape(showTurns and turn > 0, "转空", shape.triangledown, location.abovebar, color.red, text="转空")`,
  },
  {
    id: 'htf',
    name: '跨周期 EMA',
    author: 'OpenChart 原创',
    source: `//@version=6
// OpenChart 原创示例。分钟周期用数字表示，留空时自动选择更大周期。
indicator("跨周期 EMA", overlay=true)
tf = input.timeframe("", "参考周期", options=["", "5", "15", "30", "60", "240", "1D", "1W"])
length = input.int(20, "EMA 周期", minval=1, maxval=5000)
autoTf = timeframe.period == "1" ? "15" : timeframe.period == "60" ? "240" : timeframe.period == "240" ? "1D" : timeframe.period == "1D" ? "1W" : "60"
target = tf == "" ? autoTf : tf
average = request.security(syminfo.tickerid, target, ta.ema(close, length), gaps=barmerge.gaps_off, lookahead=barmerge.lookahead_off)
plot(average, "大周期 EMA", color=#e4af52, linewidth=2)`,
  },
]
