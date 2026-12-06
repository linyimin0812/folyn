# Live 缩放下的点击/选区定位错行 — 根因与修复契约

## 现象

用户报告（评审期）：实时编辑视图下「选不到指定的行了，光标和选中/点击的行不一致」。
鼠标点击/拖选落在与点击处不一致的文档行。回归点：本任务 §12 刚把
`zoom: var(--md-zoom, 1)` 应用到 `.cm-wrapper .cm-markdown-live .cm-content`
（缩放值与阅读页共享 `appearanceStore.mdPreviewZoom`，持久化，可为 ≠1）。

## 根因（已定位，非猜测）

CodeMirror 6.41（`@codemirror/view` 6.41.0）对 CSS `zoom` **零感知**：
`grep -c zoom @codemirror/view/dist/index.js` → 0。点击定位链路
`posAtCoords`（view 源码 ~L3752）：

```js
let content = view.contentDOM.getBoundingClientRect(),
    docTop = content.top + view.viewState.paddingTop;
let yOffset = y - docTop;              // 鼠标事件坐标（视口空间）
block = view.elementAtHeight(yOffset); // 高度图（由 getClientRects 测量）
```

- 鼠标事件 `clientX/clientY` 永远在**视口空间**。
- `getBoundingClientRect` / `Range.getClientRects` 在 CSS zoom 下返回的是
  **缩放后（视觉）** 的矩形（WebKit Safari 26.4 起明确返回 scaled lengths，
  见 WebKit PR #52333；Chromium 新 zoom 实现同理）。
- `viewState.paddingTop` 来自 `parseInt(getComputedStyle().paddingTop) * scaleY`
  （~L6278）——computed style 的长度**不随 zoom 缩放**，而 `scaleY` 来自
  `getScale()`（`rect.height / offsetHeight`，WebKit 的 offsetHeight 行为
  使其无法可靠检出 zoom）。
- 结论：`docTop`、高度图、padding 各自处于不一致的坐标系，`yOffset` 与
  heightmap 的偏差随 zoom 偏离 1 与滚动位置放大 → 点击落到错误的行。

CodeMirror 作者 marijn 的立场（discuss.codemirror.net，Apply scale）：
zoom/transform 下的 client rect 不可靠，CodeMirror **不会支持** CSS zoom 坐标。
codemirror/dev#1194（"css:zoom causes codemirror6 not to work properly …
the coordinates of the mouse click will be wrong"）关闭未修。

## 同类先例（Tauri + CodeMirror + CSS zoom）：tolaria

refactoringhq/tolaria（同为 Tauri 桌面 markdown 应用）在 2026-03 命中同一 bug，
两笔修复（commit bcfd37d / 0082c02），核心是 `src/extensions/zoomCursorFix.ts`：

1. **实例级覆写 `posAtCoords` / `posAndSideAtCoords`**（ViewPlugin，挂实例、
   影子化原型方法，destroy 时 delete 恢复）：
   - zoom ≠ 1 时优先 `document.caretRangeFromPoint(x, y)` —— 浏览器原生、
     zoom-aware 的坐标→文本 API（WebKit 与 Chromium 都实现；
     WebKit 没有 `caretPositionFromPoint`，用 `caretRangeFromPoint`）。
   - 命中且 `view.contentDOM.contains(range.startContainer)` 时
     `view.posAtDOM(range.startContainer, range.startOffset)`（try/catch）。
   - 否则回退：把坐标除以 zoom 后调用原方法
     （`{x: x/zoom, y: y/zoom}` → 原型方法）。
   - zoom = 1 直接透传原方法。
2. zoom 变化后 `view.requestMeasure()`（ResizeObserver 不一定为 zoom 触发）。
3. Playwright 冒烟：150%/80% 点击、125% 双击选词（真浏览器验证，jsdom 测不了几何）。

他们的 zoom 在 `document.documentElement` 上；本项目的 zoom 在
`.cm-content` 上（仅 live 模式，值写在 `.cm-scroller` 的 `--md-zoom`）。

## 本项目的适配契约（实现必须遵循）

新扩展 `apps/desktop/src/editor/extensions/markdownLiveZoomCoords.ts`
（命名可微调），加入 `EditorView.tsx` 的 `liveExtensions`
（`markdownLiveCompartment`，L332-337 —— live 模式装配、切走即销毁，
与 `markdownLivePreviewExtension` 等并列）：

- **zoom 值读取**：`getComputedStyle(view.scrollDOM).getPropertyValue('--md-zoom')`
  → parseFloat，NaN/0/负 → 1。这是我们自己写入 var 的唯一真源（不依赖
  computed `zoom` 的跨引擎语义）。
- 覆写仅在该扩展处于 live compartment 时存在；zoom=1 时透传。
- `caretRangeFromPoint` 路径 + `contentDOM.contains` 守卫 + `posAtDOM`
  try/catch + 除以 zoom 的回退，同 tolaria。
- ViewPlugin `destroy()` 必须 delete 实例覆写（模式切换/重建时恢复原型）。
- 不覆写 `coordsAtPos`（pos→坐标反方向）：CM 的选区/光标层渲染来自
  getClientRects（视觉空间）自洽；用户报告的是点击→pos 方向。若后续
  仍报"光标画的位置不对"，再单独处理反方向（另行记录，勿在本轮顺手改）。

### jsdom 测试面（几何不可测，测契约）

- zoom=1：原型方法被直接调用（spy 断言坐标未被除）。
- `--md-zoom: 1.5` 且 jsdom 无 `caretRangeFromPoint`：覆写把
  `{x/1.5, y/1.5}` 传给原型（spy 断言）。
- 注入假 `document.caretRangeFromPoint` 返回 contentDOM 内的节点：
  返回值 = `view.posAtDOM(node, offset)`（绕过原型）。
- 返回 contentDOM 外节点：回退除以 zoom 的路径。
- live 模式装配：`Object.hasOwn(view, 'posAtCoords')` 为 true；非 live
  （source）模式为 false。
- `destroy()` 后实例属性被移除。

### 真机验收（用户手动，WebKit）

- live 缩放 0.5/1.5/2，文档中部点击各行 → 光标落在点击行；拖选跨行与
  视觉一致；双击选词选中所点单词；滚动后再点（验证滚动相关的偏差消失）。

## 参考链接

- codemirror/dev#1194: https://github.com/codemirror/dev/issues/1194
- marijn on zoom client rects: https://discuss.codemirror.net/t/apply-scale-to-codemirror/942/7
- tolaria zoomCursorFix.ts: https://github.com/refactoringhq/tolaria/blob/5c89e739/src/extensions/zoomCursorFix.ts
- tolaria fix commit: https://github.com/refactoringhq/tolaria/commit/0082c02eb45fc43dfe3be78e15c8d3b86e7493d7
- WebKit scaled client rects (Safari 26.4): https://github.com/WebKit/WebKit/pull/52333
- css-viewport-1 zoom 定义: https://github.com/w3c/csswg-drafts/pull/9699

---

## 追加（§13.1 落地后用户复报「光标完全不对」）：真正的根因是图层拓扑，不是 posAtCoords

### 现象与推理链

§13.1 的 `markdownLiveZoomCoords`（caretRangeFromPoint 优先的
posAtCoords 覆写）落地后，用户反馈光标仍然「完全不对」。重读
CM 6.41 dist 源码（`node_modules/@codemirror/view/dist/index.js`）后，
发现了此前遗漏的一整条渲染管线 —— 光标/选区**图层**：

- `measure()`（dist:6268）：`getScale(view.contentDOM, domRect)` ——
  `scaleX = rect.width/offsetWidth`、`scaleY = rect.height/offsetHeight`
  （容差 ~0.5%）。我们 zoom 在 `.cm-content` 上：rect（视觉）= css·z，
  WebKit reworked zoom（Safari 16.4+，本机 WKWebView）的 offsetWidth
  返回未缩放值 → **scale 被检出 = z**，写入 `view.scaleX/scaleY`。
- `LayerView.sync`（dist:9388-9392）：光标层/选区层是挂在
  `.cm-scroller` 下的兄弟节点（`.cm-cursorLayer`/`.cm-selectionLayer`，
  与 `.cm-content` 平级！），一旦 scale≠1 就给图层设
  `transform: scale(1/scaleX, 1/scaleY)`。
- `getBase`（dist:9242）：marker 坐标 = `coordsAtPos(视觉) −
  (scrollerRect.top − scrollTop·scaleY)`。
- `paddingTop·scaleY`（dist:6278）、`scrollTop += moveY/scaleY`
  （dist:592，scrollIntoView）、行间隙 ×scaleY（dist:6107）等。

CM 的整套模型假设：**缩放覆盖 scroller 及其内部所有子树（含图层）**，
滚动偏移是元素本地 css 单位（视觉 = 本地 × z）。而我们把 zoom 放在
`.cm-content`（图层在缩放子树之外）：

1. 图层带 `transform: scale(1/z)` 但自身不在 zoom 里 → marker 渲染在
   视觉位置/z：**光标和选区高亮按 1/z 比例整体画偏**（z=1.5 时偏到
   2/3 处，越往下偏得越多）——「光标完全不对」。
2. `getBase` 的 `scrollTop·scaleY`：scroller 未缩放时 scrollTop 单位
   就是视觉像素，×scaleY 多算 z 倍 → 随滚动量累积的第二重偏差。

（posAtCoords 反而是拓扑无关的：`docTop = contentRect.top +
paddingTop·scaleY` 全在视觉空间，鼠标 clientY 即视觉 —— 这解释了
为什么 caretRangeFromPoint 修好后点击对了、光标绘制仍错：两者根本
是两条管线。）

### 修复设计：把 zoom 从 `.cm-content` 移到 `.cm-scroller`

```css
.cm-wrapper .cm-markdown-live .cm-scroller {
  zoom: var(--md-zoom, 1);
  width: calc(100% / var(--md-zoom, 1));
  height: calc(100% / var(--md-zoom, 1));
}
.cm-wrapper .cm-markdown-live .cm-content {
  /* 去掉 zoom；100% 现在解析的是补偿后的 scroller css 宽（W/z），
     百分比项乘回 z 保持 min(col, W−4rem)·z 的视觉列宽与阅读态一致 */
  width: min(var(--md-column-width), calc(100% * var(--md-zoom, 1) - 4rem));
  ...
}
```

- **var 不用挪**：`usePreviewZoom` 本来就把 `--md-zoom` 写在
  `.cm-scroller` 上，scroller 读自己的 var → `EditorView.tsx` 布线零改动。
- **尺寸补偿**：`.cm-scroller` css 盒 = W/z × H/z，used = ×z → 视觉
  恰好 W × H（`.cm-wrapper` overflow:hidden 兜底）。height 用 calc 覆盖
  CM base theme 的 `height: 100%`（3 类选择器 > 2 类，可压过）。
- 图层（scroller 子节点）与内容共享同一 zoom：layer 的
  `transform: scale(1/z)` × 祖先 zoom = 净恒等，marker(视觉) 落在真实
  视觉位置 —— CM 设计支持的拓扑（tolaria 的 documentElement zoom 同类）。
- `min-height: 100%`（content）现在解析为 H/z → 视觉 H，恰好填满视口
  （旧拓扑下反而超填 H·z）。
- 滚动条/滚动槽（index.css `.cm-scroller` overflow/gutter 规则）不动；
  滚动条视觉宽度 6px·z，纯外观，可接受。

### usePreviewZoom 的锚点补偿需要除以自身 zoom

滚动偏移是滚动容器**本地 css 单位**，锚点 delta 是视觉像素。zoom 移到
scroller 上后 `el.scrollTop += delta` 会过量 z 倍。读取元素自身
computed zoom 统一处理：

```ts
const z = parseFloat(getComputedStyle(el).zoom);  // NaN/normal → 1
el.scrollTop += delta / (Number.isFinite(z) && z > 0 ? z : 1);
```

阅读视图 `.prev-body` 自身 zoom=1 → 除法无操作，行为不变（两处：
rAF frame 与 startZoom 的键盘直跳分支）。

### markdownLiveZoomCoords 的回退分支改为透传原始坐标

CM 6.41 `posAtCoords` 的契约是视觉坐标（mouse handler 直接传
`event.clientX/Y`，dist:5027）。旧回退「坐标除以 zoom」在新拓扑下
是错的（会把点击点向左上偏移）。回退改为原样传坐标（主路径
caretRangeFromPoint 不变 —— 浏览器原生命中测试在任何拓扑都对，
tolaria 在同拓扑下也保留它作为主路径）。zoom 仅用于 zoom=1 透传判断。

### 验收补充（在原「真机验收」之上）

- 缩放 1.5/2 后光标**画在**所点行的行首/行内（视觉对齐，不再整体上移）。
- 选区高亮与被选文字重合；滚动到文档中下部再验证（滚动相关偏差消失）。
- 键盘/滚轮缩放过程中内容不跳动（锚点补偿/z 生效）。
- 阅读视图缩放行为与改前一致（回归项）。

---

## 追加二（图层拓扑修复后用户复报「缩放就不对了，不是居中缩放」）：calc 尺寸「补偿」是双重除法，错了

### 现象

zoom 从 `.cm-content` 移到 `.cm-scroller`（图层拓扑修复）后，光标对了，
但缩放行为退化：用户反馈「缩放就不对了，不是居中缩放」。

### 根因：上一轮的 calc 补偿建立在错误的 zoom 百分比模型上

本机 WKWebView 是 WebKit ≥16.4 的标准化 zoom（reworked）。该模型下
zoom 元素**自己的**百分比/auto 尺寸按「包含块换算到本元素本地单位」
解析 —— 阅读视图早已实测过这个模型：

- `usePreviewZoom` 既有注释：「zoom divides the available width」（zoom
  把可用宽度除掉了）；
- `.md-preview`（zoom 元素、块级 auto 宽 + max-width 720）在 z>1 时视觉
  列宽以视口为上限 = min(720z, W) —— 本地 auto 宽 = W/z，视觉 = W。若
  按旧模型（包含块不换算）本地宽应为 min(720, W)、视觉 720z 会水平溢
  出 —— 实际从未溢出。

所以：`.cm-scroller { zoom: z; height: 100% }` 的本地高已经是 H/z，
used ×z → **视觉 H，本来就是不变量，无需任何补偿**。CM base 的
`height: 100%`（本仓库 index.css 不覆盖高度）+ 块级 auto 宽同理：本地
W/z → 视觉 W。上一轮加上

```css
width: calc(100% / var(--md-zoom, 1));
height: calc(100% / var(--md-zoom, 1));
```

是**双重除法**：本地宽 = (W/z)/z = W/z²，视觉 = W/z。z 越大滚动盒越
小 —— 整个编辑视图朝左上角塌缩，wrapper 右下方留白。「不是居中缩放」
的字面来源：视觉上就是从左上角收缩，而不是居中缩放。

content 的列宽同理中招：

```css
width: min(var(--md-column-width), calc(100% * var(--md-zoom, 1) - 4rem));
```

`100%` 基础是 scroller 本地内容宽 ≈ (W−g)/z，×z 后本地列宽被钉成常数
min(col, W−g−4rem)，视觉 ×z 后 z≳1.4 即水平溢出：`margin-inline: auto`
在溢出时归零、列贴左、出现横向滚动条。而 §12 旧拓扑（zoom 在 content
自身）下本地列宽 = min(col, (W−g)/z − 4rem) ∝ 1/z，视觉列 =
min(col·z, W−g−4rem·z)，**永远不溢出、永远居中**。

### 修复：删掉两个 calc（零补偿）

```css
.cm-wrapper .cm-markdown-live .cm-scroller { zoom: var(--md-zoom, 1); }
.cm-wrapper .cm-markdown-live .cm-content {
  width: min(var(--md-column-width), calc(100% - 4rem));
  ...
}
```

- scroller 只留 `zoom`：不写 width/height，CM base 的 `height: 100%` +
  块级 auto 宽在标准化 zoom 下本地即 W/z、H/z，视觉恒 W×H。图层拓扑
  修复只需 zoom 本身（scale 检测、图层反变换、getBase 的 rect 全是
  实测值，不依赖 scroller 盒尺寸假设 —— 删掉 calc 不影响光标修复）。
- content 的 `100% − 4rem`：基础 = scroller 本地内容宽 ≈ (W−g)/z，与
  §12 时「content 自身 zoom 的换算基」完全一致 → 本地列
  min(col, (W−g)/z − 4rem)，视觉 min(col·z, W−g−4rem·z) = §12 精确
  复刻：不溢出、居中、随 zoom 重排（锚点控制器本就为重排而设计，
  阅读视图同样重排）。
- scrollTop 本地单位、`delta / ownZoom` 除法不变（标准化 zoom 的坐标
  空间下该式解析精确，CM 自身 `scrollTop += moveY/scaleY` 同款假设）。

### ownZoom 改用 CM getScale 同款测法

`getComputedStyle(el).zoom` 的序列化格式在 WebKit 上不可考（数字/
百分比/normal 各版本有差异）。改用 `rect.width / offsetWidth`
（视觉/本地比，与 CM 6.41 getScale 完全同款技术 —— 本机已由光标修复
验证可靠）：

```ts
function ownZoom(el: HTMLElement): number {
  const w = el.offsetWidth;
  if (!w) return 1;
  const z = el.getBoundingClientRect().width / w;
  return Number.isFinite(z) && z > 0 ? z : 1;
}
```

隐藏/折叠（offsetWidth=0）与非有限比率回退 1。阅读 `.prev-body`：
rect/offset 同单位 → 比率 ≈1（亚像素舍入误差 <0.1%，且每帧重测自愈）。

### 验收补充（真机）

- Cmd±/滚轮缩放：编辑视图盒子**不塌缩**（不朝左上角缩小、右下不露
  底），列保持居中，无横向滚动条。
- z=1→2→1 往返：锚点（键盘=视口中心、滚轮=指针处）钉住不动。
- 光标/选区绘制仍正确（回归项，图层拓扑修复不受影响）。
- 阅读视图缩放行为与改前一致（回归项）。

## 追加三：锚点回退钻隙（「有时还是有点偏」）+ 表格菜单不收起（2025-12-05）

### 问题 1：缩放锚点「有时还是有点偏，没有完全居中」

用户在零补偿修复后仍报告：滚轮/键盘缩放时锚点**偶尔**偏移、没有完全钉在指针/视口中心处。

**根因（读代码定位，`usePreviewZoom.ts` findAnchorEl）**：锚点查找是纯
包含式 walk——逐层找**矩形包含该点**的最深元素。三个真实场景里没有任何
子元素矩形包含锚点：

1. 点落在**阅读块间隙**（块 margin/blank 行区域）——content 的 rect 覆盖
   间隙，但所有 `.cm-line` 的 rect 都不含该点 → walk 在 content 层停住，
   返回 `.cm-content` 本身；
2. 点落在**文本列左右两侧**（`margin-inline: auto` 留白，宽窗口 z=1 时很
   宽）——scroller 的子元素里只有 content（矩形=列宽），点不在其中，layers
   为 0×0 → 包含式 walk 返回 null → `?? el.firstElementChild` 又回到
   content；
3. 点落在**文档末尾 20vh padding**——同 1。

锚点退化为 `.cm-content` 后钉的是**文档顶**：数学上 (c₀−s)·z 恒定，视口
中心对应的 content 空间坐标按 1/z 变化，z 1→1.2、视口中心距文档顶 400px
时漂移可达 ~80px。「有时」= 指针恰好落在间隙/列外/末尾留白时，完全复现
用户描述。

**次要因素**：`anchorTop` 钉的是锚点元素 rect.top——行高随 z 增长时，点在
元素内部的位置会按行高增长比例漂移（每步几 px）。

**修复（两层，都在 usePreviewZoom.ts）**：

1. `findAnchorEl` 改为「包含优先，最近回退」：某层没有子元素包含该点
   时，选**矩形距离最近**的子元素下钻（dx/dy 取到矩形的外扩距离，平方和
   比较），best 始终推进到叶子层。0×0 矩形（CM 的 cursor/selection
   layers）跳过——既不能包含点也不该当「最近」。间隙→最近的行、列外→垂
   直最近的行、末尾→最后一行，钉行顶后残余漂移 ≤ 间隙尺寸×Δz（几 px）。
2. 锚点改**分数钉**（frac pin）：手势开始记 `anchorY`（要钉住的视觉 y）
   与 `anchorFrac = (y − r.top) / r.height`（可 <0 / >1，间隙时外推）；
   每帧 `delta = r.top + anchorFrac·r.height − anchorY`，除以 ownZoom 写
   scrollTop。高度不变时与旧 top-pin 完全等价（现有测试 20 不变）；行高
   增长（re-wrap/缩放）时点随元素内容精确跟踪。

**测试**：usePreviewZoom.test.ts 增两个用例——(a) 点在锚点矩形外（最近回
退+负 frac 外推），(b) 锚点 rect 高度在帧间变化（frac 精确补偿）。现有
own-zoom 用例（delta 30 / 1.5 = 20）在等式不变性下应原样通过。

### 问题 2：表格右上角 ⋯ 菜单（行/列操作下拉框）点外部不收起、被内容盖住

**根因（读代码定位，`MarkdownLiveTableExtension.ts` TableDom）**：菜单是
原生 `<details class="cm-live-table-menu">`（summary=⋯ 按钮，右上角
`insetBlockEnd`… `insetBlockStart/InlineEnd: 4px`）。原生 details **没有外
部点击收起**行为；代码只在 begin()（点击单元格）、changeStructure（点菜
单项）、菜单内 Escape、单元格 contextmenu 时动 `menu.open`。点击编辑器其
他内容（正文文本）后下拉框保持打开。

「被光标所在的内容覆盖」：菜单 zIndex 是 **3**，而 CM 的 cursor layer 在
scroller 建立的 stacking context（`.cm-scroller` z-index 0）里 z≈150——光
标块绘制在打开的下拉框**之上**。

**修复（都在 MarkdownLiveTableExtension.ts）**：

1. TableDom 构造时向 document 注册 **capture 阶段 pointerdown** 监听：事
   件目标在 `this.menu` 或 `this.dom`（表格本体，含单元格——contextmenu 路
   径要先开菜单）之外时 `menu.open = false`。常驻监听（handler 内先判
   `menu.open`），`destroy()` 里移除。capture 保证内层 handler stop 了也能
   看到。点 summary（在 menu 内）不误关、点菜单按钮走 changeStructure 关
   闭、右键单元格（pointerdown 在 dom 内不关 + contextmenu 重开）均不
   受影响。
2. `.cm-live-table-menu` zIndex 3 → **200**：高于 CM above-layers
   （cursor layer ≈150），打开的菜单绘制在光标之上，不再被盖。

**测试**：MarkdownLiveTableExtension.test.ts 增一个用例——`menu.open =
true` 后在 `editor.dom` 上 dispatch 冒泡 pointerdown → menu 收起；再开、
在单元格上 dispatch pointerdown → 保持打开（contextmenu 路径依赖）。

### 验收（追加三之后，追加二清单之外新增）

- 滚轮缩放时指针**落在块间隙/列左右留白/文末空白**处：锚点钉在最近的行，
  无几十 px 的跳动（原 bug 场景）。
- 表格 ⋯ 菜单打开后，点击表格外的正文/其他内容 → 菜单立即收起；打开时菜
  单不被光标块盖住。
- Escape 关闭菜单、右键单元格打开菜单（原有行为）不回归。

## 追加四：点击表格单元格先全选内容（2025-12-05）

### 现象

用户点击表格单元格内容，单元格进入编辑态时**先全选了整个单元格内容**——随后的第一次按键会把整个单元格替换掉。

### 根因

`MarkdownLiveTableExtension.ts` 的 `begin()`（单元格进入编辑态的唯一入口）末尾**无条件**执行：

```ts
input.focus();
input.select();
```

`begin()` 有三个触发路径，全部命中这段代码：

1. 单元格 `click` 监听（鼠标点击——用户投诉的路径）；
2. 单元格 keydown `Enter`/`Space`/`F2`（键盘激活）；
3. `handleDraftKey` 的 Tab 导航到相邻单元格。

键盘路径的 select-all 是电子表格惯例（输入即替换），应当保留；鼠标路径不是——用户预期「点哪儿光标在哪儿」。

鼠标路径拿不到原生光标定位的原因：点击命中的目标是**已渲染的单元格内容**（input 在 click 之后才由 `begin()` 创建并绝对定位覆盖占位符），而 `<input>` 的文本位于 UA shadow tree，事后无法用 `caretRangeFromPoint` 取字符偏移。

### 修复设计

- `begin(position, source?: MouseEvent)` 新增可选参数；cell 的 click 监听改为
  `cell.addEventListener('click', (event) => this.begin(position, event))`。
- 在 `begin()` **替换单元格内容之前**（caretRangeFromPoint 需要渲染内容在场）解析点击点，模块级 helper `cellCaretOffset(cell, x, y)`：
  - `typeof document.caretRangeFromPoint === 'function'`（try/catch，先例 `markdownLiveZoomCoords.ts`）且 range 的 startContainer 被 `cell.contains` 包含 → `document.createTreeWalker(cell, SHOW_TEXT)` 从 cell 开头累计文本长度直到 `range.startContainer`，加上 `range.startOffset`，得到字符偏移；range 落在 cell 外（synthetic click 坐标 0,0 命中页面左上角时即如此）→ null。
  - 偏移 clamp 到 `[0, input.value.length]` 后 `input.setSelectionRange(offset, offset)`：**点哪儿光标在哪儿**。
  - 解析失败（jsdom 无 API、命中 cell 外、Element 容器如点击在 padding）→ 光标置**末尾**（`setSelectionRange(len, len)`）——绝不是 select-all。
- 无 `source`（键盘 Enter/Space/F2、Tab 导航）→ 维持 `input.select()`（输入即替换，惯例未变，不是投诉路径）。
- 列表单元格的 marker span（`pointerEvents: none`）文本会计入 TreeWalker 偏移，而 marker 文本本就来自 source 前缀，偏移基本对齐；图片单元格渲染无文本，偏移近似后由 clamp 兜底，可接受。
- `caretRangeFromPoint` 在 WebKit 与 Chromium 均实现（WKWebView / WebView2 双平台覆盖）；jsdom 没有 → 走末尾 fallback。

### 测试（MarkdownLiveTableExtension.test.ts 新增）

1. 点击多字符内容的单元格 → input 存在且 `selectionStart === selectionEnd === input.value.length`（jsdom 无 caretRangeFromPoint → 末尾 fallback，证明无全选）。
2. `Object.defineProperty(document, 'caretRangeFromPoint', { configurable: true, value: () => ({ startContainer: textNode, startOffset: k }) })`（先例 `markdownLiveZoomCoords.test.ts`，用后删除）→ 点击后 `input.selectionStart === k`。
3. td 上 dispatch `keydown Enter`（target 为 td）→ `selectionStart === 0 && selectionEnd === input.value.length`（键盘全选保留）。

### 验收（真实机器）

- 点击表格单元格：不再全选；光标落在点击的文本处；点击 padding/空单元格光标在末尾。
- Tab/Enter/F2/Space 键盘进入编辑：仍然全选（输入即替换）。
- 双击单元格内单词：input 内原生选词正常（第二次点击 target 已是 input，`begin()` 同格守卫直接返回）。

## 追加五：表格单元格的 `<br>` 换行在 live 视图被丢弃、编辑态变字面文本（2025-12-05）

### 现象

用户报告「表格单元编辑时保持原来换行的格式，不要把换行删除了」。单元格源文本用 `<br>` 表达换行（GFM 表格单元格是单行，换行只有这一种写法）。阅读预览（markdownPipeline：`allowDangerousHtml: true` + rehypeRaw）把 `x<br>y` 渲染成真实两行——这是用户说的「原来的换行格式」。但：

1. **live 网格丢弃 `<br>`**：`renderedTableRows` 调 `renderMarkdownToHtml(table.markdown, { remarkExtensions: [remarkGfm], rehypeExtensions: [rehypeProseAlignment] })`——没传 `allowDangerousHtml`（默认 false，无 rehype-raw）→ 实测 `<td>xy</td>`，换行整个消失。DOMPurify allow-list 里的 `br` 一直是死配置（渲染端根本不产出 br 元素）。
2. **编辑态变字面文本**：`begin()` 的 `input.value` 是源文本原文 → `<input type="text">` 显示字面 `x<br>y`（且 input 的 value 清洗会把 `\n` 删掉，单行显示）；Enter 是提交不是换行。

### 修复设计（都在 MarkdownLiveTableExtension.ts，模型层不改）

1. **网格渲染换行**：`renderedTableRows` 加 `allowDangerousHtml: true`。安全由 DOMPurify allow-list 兜底（table/thead/tbody/tr/th/td/a/em/strong/code/s/del/br/span + data-justify-cjk；script/事件属性全被剥掉）——这正是该 allow-list 预留 `br` 的意图。实测：`x<br>y<br/>z` → `<td>x<br>y<br>z</td>`，BRELS 2。
2. **多行草稿用 textarea**：`begin()` 解码检测——`const value = decodeCellBreaks(sourceText)`，`value !== sourceText`（即源里有 `<br>`、`<br/>`、`<br />` 等无属性变体）→ 草稿元素用 `HTMLTextAreaElement`，`input.value = value`（真实换行）；否则维持 `HTMLInputElement`（99% 的普通单元格，行为零变化）。`CellDraft.input` 类型放宽为 `HTMLInputElement | HTMLTextAreaElement`（value/focus/select/setSelectionRange/addEventListener/blur 全部共享）。
   - `decodeCellBreaks = (s) => s.replace(/<br\s*\/?>/gi, '\n')`；`encodeCellBreaks = (s) => s.replace(/\n/g, '<br>')`。
   - 带属性的 `<br class>` 不匹配检测 → 走普通 input 路径，原文 round-trip，安全回退。
   - 行内代码里的字面 `<br>`（渲染不出 br 元素）也会被解码——round-trip 编码回原文，不丢数据，仅编辑态显示略有出入，可接受。
3. **Enter 在 textarea 草稿里输入换行**：`handleDraftKey` 在 `event.stopPropagation()` 之后、`preventDefault()` 之前加 `if (event.key === 'Enter' && draft.input instanceof HTMLTextAreaElement) return;`——stopPropagation 仍要先行（Enter 冒泡到 CM 根会被 keymap 在表格外插行）。提交路径变为 blur/Tab（Tab 仍提交+移动）/Escape（取消）；IME composition 的 Enter 本来就不 preventDefault，不受影响。普通 input 单元格的 Enter=提交（电子表格惯例）保持不变。
4. **提交编码回 `<br>`**：`finish()` 里
   ```ts
   const changes = apply && draft.input.value !== decodeCellBreaks(original)
     ? markdownLiveTableCellChange(draft.table, draft.position, encodeCellBreaks(draft.input.value))
     : null;
   ```
   - 比较**解码后**的 original：未编辑的 `<br/>` 变体单元格 blur 不会产生「规范化」脏提交。
   - 传给 cellChange 的是**编码后**的值（不含 `\n`——换行写进源会拆散表格行，这是行完整性不变量）；cellChange 的 `trim()`/管道转义照旧。
   - 行结构变更（插删行列）`cells.join(' | ')` 原文搬运 `<br>`，无需改。
5. **点击光标 walk 计 `<br>` 元素**：`cellCaretOffset` 的 TreeWalker 从 `SHOW_TEXT` 改为 `SHOW_TEXT | SHOW_ELEMENT` + filter（Text → ACCEPT；BR 元素 → ACCEPT，计 1 字符；其他元素 → SKIP，仍进子树）——渲染端现在真有 br 元素，解码值里每个 `\n` 恰对应 1 个 br，偏移对齐；纯文本单元格行为不变。
6. **textarea 草稿的 CSS/几何**：新增 `.cm-live-table-cell-editor textarea` 规则（复用 input 的重置样式，`position: absolute; inset: 0;` 填满 editor span——隐藏 placeholder 持有渲染出的多行高度；`resize: none; overflow: hidden;`）。输入增长：textarea 的 `input` 事件里 `editor.style.minHeight = scrollHeight + 'px'`（jsdom scrollHeight=0 → 守卫跳过，不影响测试）。class 仍用 `cm-live-table-draft-input`（WorkArea Esc 守卫按 class 查询，PRD §13.2）。
7. **冲突恢复面板镜像元素类型**：`createRecoveryPanel` 里 mirror 元素按 `draft.input instanceof HTMLTextAreaElement` 建 textarea（readOnly），value 仍 `draft.input.value`（用户看到的解码形态）。

### 测试（MarkdownLiveTableExtension.test.ts 新增）

1. 网格渲染：`| x<br>y |` 表格 → td 内有 `<br>` 元素（钉死修复 1）。
2. 多行单元格点击 → 草稿是 `HTMLTextAreaElement`、value `x\ny`、class `cm-live-table-draft-input`。
3. 未编辑的 textarea 草稿 blur → 文档不变（无假提交）。
4. 编辑 value `x\ny\nz` 后 blur → 源变 `x<br>y<br>z`。
5. textarea 草稿 dispatch keydown Enter（cancelable）→ `defaultPrevented === false`、草稿仍在、文档不变。
6. textarea 草稿 keydown Tab → 提交编码后的源 + 下一格草稿打开。
7. 点击光标：stub `caretRangeFromPoint` 返回第二行文本节点 offset k → `selectionStart === len('x') + 1 + k`（br 计 1）。
8. 原有 18 个用例全绿（纯文本单元格零回归）。

### 验收（真实机器）

- 含 `<br>` 的单元格在 live 网格里显示为真实多行，与阅读预览一致。
- 点击该单元格 → textarea 草稿显示真实换行；Enter 新增换行；Tab/点击别处提交；Escape 取消。
- 提交后源里是 `<br>`，阅读预览不变；`<br/>` 变体仅在真实编辑后被规范化为 `<br>`。
- 点击第二行文本 → 光标落在第二行对应位置。
- 普通单元格：input 草稿、Enter 提交、键盘激活全选（追加四）全部不变。

---

## 追加六：容器 live 渲染 + 列表标记与阅读预览对齐（+ 挂起的表格菜单遮挡）

用户报告三项，本轮处理问题 2/3，问题 1（表格 ⋯ 下拉框被光标/内容遮挡）**用户明确挂起**，等截图证据再动。

### 挂起的问题 1（不动手）

- 静态证据链（z200 > cursorLayer z149、contentDOM 直挂无包裹、无竞争 z）都指向 100% 下遮挡「不应该发生」，与真机现象矛盾。
- 已做 1:1 mock（`.thinkrail/context/mockups/table-menu-stack-check.html`，场景 A/B/C），用户勾选场景 A + 「100% 也有」。
- 下一步等用户拖截图定位真实覆盖层。**本轮不改任何菜单 z/CSS。**

### 问题 3：列表标记对齐（根因已定位，修 CSS 一行）

- live：`.cm-live-list-marker`（markdown-preview.css:709-716）`display:inline-block; width:1.4em; margin-inline-start:-1.4em; text-align:center`。
- 阅读：原生 `list-style-position:outside` 标记**右对齐**贴 li 内容缘（disc 右缘 ≈ ul padding 1.4em 处），多位数字向左溢出。
- live 的 bullet 中心在 ≈0.7em，比预览偏左 ~0.4em（16px 下 ≈6px，肉眼可见）。文字起点两边一致（都是 1.4em），只有标记 x 不一致。
- **修复**：`text-align: center` → `text-align: end`。多位数字（"10."）超宽时自然向左溢出（与原生 marker 行为一致）。其余（glyph `•`、颜色 color-mix、tabular-nums、task checkbox 位置）已与预览一致，勿动。
- 已知遗留（本轮不动）：嵌套列表缩进 live 按源缩进空格累加，预览每级 1.4em，深嵌套有差异；用户主诉是标记位置。

### 问题 2：容器（`:::name` 指令）live 渲染 + 就地编辑（设计定稿）

**根因**：`MarkdownLiveBlocksExtension.collectDecorations` 只处理 Image/FencedCode/math；容器指令在 Lezer 树里没有节点（remark-directive 是 remark 插件，`:::name` 行解析为 Paragraph 文本）→ live 全文原文显示。

**语义依据**（micromark-extension-directive 3.0.2 README:285,298）：
- 关闭围栏冒号数 **≥ 开栏冒号数** 才闭合（与 code fence 一致）。
- 冒号与 name 之间**不允许空白**（`::: note` 不是指令）。
- 开栏围栏后不允许尾随冒号。
- 未闭合容器在 remark 里跑到父容器末尾 —— **live 扫描器决定：未闭合 = 不渲染**（保持原文），避免打字时吞掉文档尾部；这是对非法 markdown 的有意偏离，记录在案。
- 叶子指令 `::name[text]{}` 是行内构造，本轮不处理。

#### 新共享纯函数 `markdownLiveContainers.ts`（editor/extensions 下新文件）

```ts
export interface ContainerDirectiveBlock { from: number; to: number }
export function findContainerDirectiveBlocks(state: EditorState): ContainerDirectiveBlock[]
```

- **全文档行扫描**（与 tableField.readTables 的全量 tree.iterate 同量级，先不做 memo，出性能问题再按 doc 版本缓存）。
- 开栏行：`/^\s{0,3}(:{3,})([A-Za-z][-\w]*)/` 且 name 后紧跟空白/`{`/`[`/行尾（拒绝尾随冒号）。
- 关栏行：`/^\s{0,3}(:{3,})\s*$/` 且数量 ≥ 栈顶开栏数量 → 弹栈；栈空则产出块 `{from: 该容器开栏行 from, to: 关栏行 to}`。
- 嵌套：栈式扫描，`:::tabs / ::::tab … :::: / :::` 正确配对。
- **必须跳过**（用 `syntaxTree(state)` 取范围，与各消费者同帧树保持一致性，避免部分解析期重叠 replace）：FencedCode / CodeBlock / HTMLBlock / Table 节点覆盖的行 —— 围栏代码块里的字面 `:::` 不是容器。
- 未闭合（扫描结束仍在栈上）→ 丢弃。
- 返回后由各消费者做**选择感知**过滤：`activeContainers = blocks.filter(b => !intersectsSelection(state, b.from, b.to))` —— 选中（正在编辑源）的容器不做 widget，也不要求其他扩展跳过其内部。

#### 四个消费者

1. **`MarkdownLiveBlocksExtension.collectDecorations`**：
   - 对每个 active 容器块 `add({ kind: 'container', from, to, block: true })`（add 已有 intersectsSelection/headerEnd/window 过滤；from < headerEnd 不会命中，frontmatter 无指令）。window 过滤沿用现有语义（块跨窗口边仍可加）。
   - 同一函数内 tree.iterate 的 Image/FencedCode 分支与 math 段循环：**跳过与 active 容器范围相交的节点/段**（否则 widget replace 重叠 → CM 抛 Overlapping replace）。
2. **`MarkdownLiveTableExtension.readTables`**：Table 节点与 active 容器相交 → 跳过（不生成 live 表格 widget；容器激活时内部表格由容器渲染管线出静态阅读表格）。注意 readTables 在 tableField.update 里、有 transaction.state 可算选择。
3. **`MarkdownLivePreviewExtension.buildMarkdownLiveDecorations`**：
   - tree.iterate enter：节点与 active 容器相交 → `return false`（容器内部不加 heading/list/quote/inline 样式与行内 replace——它们会与容器块 widget 重叠）。
   - 空行隐藏循环（blankLines/cm-live-blank）：跳过 active 容器覆盖的行。
   - **选中态零回归**：容器被选中（源可见）时它不是 active → 内部行照旧走 heading/list live 样式（与今天编辑态一致）。
4. 三者对「active」的判定各自计算（同一 doc + 同一 selection → 结果必然一致，无需跨扩展协调字段）。

#### 容器 widget 渲染（renderBlock 'container' 分支）

- **复用阅读预览的完整渲染管线**：`renderMarkdownBody(source, { sourceLineOffset: 0, componentMap })`，`componentMap = buildPreviewComponentMap({ filePath, assetBase, contentRef, onChangeRef, frontmatterLineCount: 0 })`（previewComponentMap.ts:105，全量映射：容器组件 + 链接 + VaultImage + CodeBlockWrapper + TableFocusWrap + style/script 过滤）。渲染行为与阅读预览逐像素一致（含内部图片、链接跳转、表格、代码块）。
- 包一个小组件 `ContainerLivePreview({ source, filePath, onChange })`：
  - `vaultRoot = useVaultStore(s => s.currentVault?.basePath ?? '')`（LiveImage 同款）。
  - `assetBase` 异步解析：`resolveAssetBase(filePath, vaultRoot)`（previewPath，MarkdownPreview.tsx:188 同款，去尾斜杠），useState('') 起步，useEffect 里 resolve；变化后 useMemo 重建 componentMap。
  - `contentRef`：渲染时同步 `contentRef.current = source`（useLayoutEffect 或渲染体直写；ResizableMedia/CodeBlockWrapper 写回的字符串手术以 contentRef.current + 片段相对 sourceLine 定位，自洽）。
  - `onChangeRef.current = onChange`：在 toDOM 闭包里构造，读 `blockMounts.get(host)?.preview` 当前范围：
    ```ts
    const current = blockMounts.get(host)?.preview;
    if (!current || view.state.readOnly || view.compositionStarted || isInlineDiffActive(view.state)) return;
    if (view.state.doc.sliceString(current.from, current.to) !== current.source) return; // 陈旧守卫
    view.dispatch({ changes: { from: current.from, to: current.to, insert: next }, userEvent: 'input' });
    ```
    作用：容器内图片宽度拖拽 / 代码块写回等交互直接改 live 源。守卫全失败则静默 no-op。
  - renderBlock 签名扩展为 `renderBlock(preview, filePath, onChange?)`；只有 container 分支用 onChange（code/image/mermaid 忽略）。BlockPreviewWidget.toDOM 里构造并传入。
- **CSS/宿主**：toDOM 对 container kind 给 display div 追加 `md-preview` 类（`cm-live-preview-display md-preview`）——内部 p/ul/blockquote 等全部吃到 `.md-preview` 作用域的阅读排版（容器扩展组件本身用内联样式，无作用域问题）。host 类 `cm-live-block cm-live-block-container`（复用 `.cm-live-block` 的 relative/flow-root/white-space:normal，宿主无纵向 margin，阅读 margin 由内部子元素自带）。
- **必须中和双重 zoom**：markdown-preview.css live 区新增一条
  ```css
  .cm-markdown-live .cm-live-block-container .md-preview { zoom: 1; }
  ```
  （`.md-preview { zoom: var(--md-zoom,1) }` :115 在 live scroller 里会吃到 --md-zoom 造成二次缩放；特异性 0,3,0 > 0,1,0。max-width/margin:auto 在 720px 列内 no-op；presentation/is-split/container-preview-frame 等变体选择器有祖先门槛，live 内惰性。）
- 编辑入口：现有 `.cm-live-block-edit` 悬停按钮（「编辑源码」）+ 光标进入范围自动显示源 —— 与 code/mermaid/image 完全同构。intersectsSelection 时源可见、内部 live 样式照常（今天的编辑体验）。
- `BlockPreview` 类型联合（:20-27）加 `{ kind: 'container' }` 变体；eq/updateDOM 走现有 from+to+source 判等，无需新增字段。
- 窗口外不渲染（windowMargin/refreshWindow 语义沿用）。

#### 测试（vitest, jsdom）

- 新 `markdownLiveContainers.test.ts`：
  1. `:::note\n内容\n:::` → 一个块，from=开栏行首，to=关栏行尾。
  2. 嵌套 `:::a\n::::b\nx\n::::\n:::` → 外层一个块覆盖全部（先产内层还是外层？**只产最外层**——栈清空时才产出，内层块是外层的子集，外层 widget 覆盖即可；断言只返回最外层）。
  3. 关栏冒号 < 开栏 → 不闭合（`::::a … :::`）→ 无块（未闭合丢弃）。
  4. `::: note`（空格）→ 不识别。
  5. 围栏代码块内 `:::` → 无块。
  6. `:::a` 未闭合到文档尾 → 无块。
  7. `:::a:::`（尾随冒号）→ 无块。
- `MarkdownLiveBlocksExtension.test.ts` 新增：
  8. 容器文档 → decorations 含 block replace widget（host class cm-live-block-container；renderBlock 渲出 `<note>` 自定义元素——jsdom 下 registry 空，指令名不在 componentMap → rehype-react 原样透传，可断言 display.querySelector('note') 存在；display 有 md-preview 类）。
  9. 选区落在容器内 → 无容器 widget（intersectsSelection 路径）。
  10. 容器内含 ```js 围栏 → 容器 active 时无 code widget；选中容器（源编辑态）→ code widget 恢复。
  11. buildMarkdownLiveDecorations：容器 active 时内部 `- item` 无 ListMark 替换（无重叠）；选中时恢复。
- `MarkdownLiveTableExtension.test.ts` 新增：
  12. 容器内 GFM 表格 → 容器 active 无 cm-live-table widget；选中容器 → 表格 widget 存在。
- CSS（text-align: end、zoom:1）无 vitest 覆盖，真实机器目检。

#### 验收（真实机器）

- live 模式下 `:::callout`/`:::tabs` 等渲染为与阅读预览一致的组件；hover 右上角「编辑源码」或光标进入 → 源就地出现可编辑；离开 → 恢复渲染。
- 容器内图片/链接/表格/代码块渲染与阅读一致；图片宽度拖拽写回 live 源（守卫失败则 no-op）。
- 100% 与缩放下容器不二次缩放；嵌套容器不散架。
- live 无序列表 bullet 与预览逐列对齐（text-align: end 后两者右缘一致）；有序多位数字向左溢出同原生。
- 既有 35+18+27 用例零回归（仅新增用例；`FilePreviewSrcExtension.test.ts:104` 已知红勿追）。

## 追加七（2026-12-05）：真机「容器显示源码」根因 + 列表续行缩进

### 诊断过程（jsdom scratch → remark ground truth）

全装配 scratch（真 `FolynEditor` + `markdownLive`）发现：给模板加 `# Review` 前导标题后三个模板全部渲染 —— **属性 `{…}` 假设被证伪**。最初失败是容器起于文档位置 0 且光标也在 0 → 包含式 `touchesSelection` 判相交 → 源码模式（与表格同契约，**按设计**）。

用 remark-parse@11 + remark-directive@3.0.1 直接解析用户风格文档拿到预览侧真值，与 live scanner 对照，确证**两个真实分歧**（预览渲染、live 丢成源码）：

- **C：未闭合容器**。micromark 语义：找不到闭合时容器跑到父容器末尾（文档/引用/列表项/外层容器）并**渲染**。原 scanner「未闭合→丢弃」是防打字态吞尾的有意偏离，但 `:::tabs` 内层 tab 不单独闭合（单个收尾 `:::`）或 `::::tabs` 只用 `:::`（3<4 不闭合）收尾的真实文档在预览里正常渲染、live 全源码 —— 与验收标准「和阅读预览一致」直接冲突。
- **D：fence 缩进上限**。`\s{0,3}` 平顶帽拒绝 4+ 空格缩进的 fence（嵌套列表内容列、宽序号 `10. ` 的内容列 4）。remark 按「围栏缩进 ≤ 所在块内容列 + 3」接受。

### 修复（trellis-implement，质检补两个）

1. **scanner 重写**（`markdownLiveContainers.ts`）：`ContainerDirectiveBlock` 记录 `base`（Lezer 祖先链求所在块内容列，带懒续行逃逸规则——remark 允许 fence 打断懒续行段落逃到列表项/引用外层之外）；open/close fence 接受条件 `B ≤ indent ≤ B+3`（close 用最内层未闭合容器记录的 base）；**未闭合不再丢弃**：跑父末尾（base 0 → 文档末；base>0 → 首个缩进 <B 的非空行，`line.from - 1`）。
2. **widget 基缩进出栈**（`MarkdownLiveBlocksExtension.ts`）：渲染前 `stripContainerIndent`（逐行剥 ≤ base 前导空格，**纯空白行按字节保留**——质检 F2：原本 strip/restore 非恒等，写回会静默改写字节），写回时 `restoreContainerIndent` 再加回。
3. **列表续行缩进**（`MarkdownLivePreviewExtension.ts` + CSS）：ListMark 分支为 ListItem 范围内**所有行**加行类——marker 行保持 `cm-live-list-item`，续行新类 `cm-live-list-continuation`（同 `padding-inline-start`），任务项续行加 `cm-live-task-item`。相邻选择器扩成 `.cm-live-list-item + .cm-live-list-item, .cm-live-list-continuation + .cm-live-list-item`（多行 item 之间仍留 .35em 项间距）。用户文档（7 行删除线列表）回归：2 marker + 5 续行断言。根因：`~~2. …~~` 是 item 1 段落的懒续行（CommonMark），预览在 `<li>` 内对齐，live 原本顶格。
4. **质检 F1**（嵌套容器 dedent 边界）：原实现把 dedent 行只和**最外层** base 比、close 只和**最内层**窗口比 → 嵌套列表中内层容器 dedent 后外层吞掉本应留在容器外的行。修复：先从栈顶弹出 dedent 超过其 base 的容器再走 close/open 判定；用真实 remark 逐案对照（含 `[B, B+3]` 恰好窗口、lazy 线立即结束、covered 行 dedent 边界、`line.to`/`line.from-1` 与 mdast end 偏移一致）。
5. **文档化缺口 F3**：`> :::a`（引用内 fence）永不扫描（OPEN_LINE_RE 要求冒号行首）→ 引用内容器 live 保持源码可编辑、阅读渲染。fail-open，需 `>` 前缀处理，另立任务再议。

### scratch 处置

`ScratchContainerAssembly.test.tsx`、`ScratchRemarkContainers.test.ts`（及临时探针）已删除；有价值用例全部转永久：模板形状（attr callout / `::::tabs` / `::::steps` / CRLF / in-list / 空格风格 `:::tab 苹果`）、分歧回归（未闭合内层 tabs / 少冒号收尾 / 4 空格嵌套）、边界契约（容器在文档首 + 光标 0 → 源码；移开 → 渲染，**含 to 边界的包含式语义**，与表格同契约）、用户列表文档回归。归属：`EditorView.markdownLive.test.tsx` 12→22、`markdownLiveContainers.test.ts` 7→17、`MarkdownLiveBlocksExtension.test.ts` 16→27。

### 验证

- `vitest run --project desktop apps/desktop/src/editor/extensions/ + EditorView.markdownLive.test.tsx`（排除已知红 FilePreviewSrcExtension）→ 16 文件 290 用例全绿。
- `vitest run --project desktop apps/desktop/src/components/file-types/markdown/` → 34 文件 368 用例全绿。
- `tsc -b` exit 0。
- 真机复验待用户：容器渲染（原失败用例）、列表 1/5 与续行对齐、容器内写回。
