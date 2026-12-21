# Markdown 编辑与预览样式调研

选取几种不同的读写方式，重点比较正文宽度、标题层级、标记显隐和中英文混排。公开资料能说明产品有一定使用基础，例如 [Obsidian 披露有一万多家组织支持](https://obsidian.md/enterprise/)，[Vditor 列出了采用它的应用](https://github.com/Vanessa219/vditor#-案例)。这些资料无法用于比较月活人数或推断哪款主题最受欢迎。

## 编辑时能看到什么

| 产品 | 编辑与预览 | 排版细节 |
| --- | --- | --- |
| Typora | [在同一页直接编辑渲染结果](https://typora.io/)，可通过大纲跳转，悬停查看脚注。 | 官方将 [GitHub 列为默认主题](https://theme.typora.io/theme/Github/)。其[公开样式表](https://github.com/typora/typora-default-themes/blob/master/themes/github.css#L38-L198)用 16px 根字号、1.6 倍正文行高，段落上下外边距各 0.8em。一、二级标题下有细线，引用用浅灰左线和灰字。 |
| Obsidian | [新标签默认进入实时预览](https://obsidian.md/help/edit-and-read)。平时隐藏大部分标记，光标进入格式化内容时显示相应语法。可切到完整源码或阅读视图，也可并排打开。 | [编辑器设置](https://obsidian.md/help/settings)可限制最大行长，也可让文件名作为可编辑的页内标题显示，无需在正文中新增一级标题。 |
| iA Writer（Mac） | [编辑器](https://ia.net/writer/support/basics/settings)可选 Mono、Duo、Quattro 字体和每行 64、72、80 个字符的显示宽度，换行不写回原文。可让预览跟随编辑区滚动。 | [预览和打印由模板控制](https://ia.net/writer/support/preview/templates)，可分别尝试衬线 Classic、无衬线 Modern 或技术文档风格 GitHub。模板决定字体、页边距和行高。 |
| Vditor（浏览器组件） | [默认即时渲染](https://github.com/Vanessa219/vditor#options)，另有富文本和分屏预览。可分别设置[编辑器、正文和代码主题](https://github.com/Vanessa219/vditor#主题)。 | [预览配置](https://github.com/Vanessa219/vditor#optionspreview)默认最大宽度为 800，代码高亮开启、行号关闭。中西文自动插空、术语修正和首行空两格均默认关闭。 |

## 对照时需要注意的尺寸差异

Typora 的 [GitHub 主题](https://github.com/typora/typora-default-themes/blob/master/themes/github.css#L48-L65)将写作区居中，左右各留 30px 内边距。容器最大宽度通常为 860px，视口达到 1400px 和 1800px 时分别增至 1024px 和 1200px。Vditor 的 800 指预览区上限，iA Writer 的字符数指编辑区行长。比较中文长文时，宜用同一篇混排样稿记录实际每行汉字数、段落换行位置与表格溢出情况。

## 哪些样式有使用量证据

本次查询的公开数据只能在各自平台内解读。没有找到用同一口径统计不同编辑器实际启用主题的公开调查。

- [VS Code 扩展市场的 Markdown Preview Github Styling](https://marketplace.visualstudio.com/items?itemName=bierner.markdown-preview-github-styles)显示 3,012,789 次独立安装，不计更新。它专门把预览改成 GitHub 风格。结合 Typora 默认主题和 iA Writer 可选模板，可以确认这种排版跨产品普遍可见。安装量可能包含扩展包带来的安装，无法推算主动选择率。
- [Obsidian 官方主题统计](https://releases.obsidian.md/stats/theme)按 download 字段降序，前四位为 Minimal（2,838,476）、Things（1,418,883）、AnuPpuccin（1,313,442）、Blue Topaz（1,090,086）。这是查询时的累计下载数，无法据此比较默认主题、活跃用户或具体设置。Minimal 是第三方主题。
- [Minimal 的宽度设置](https://minimal.guide/features/block-width)允许表格、图片等内容独立加宽。正文行长保持稳定，宽表可以利用两侧空间，不必把整篇文章拉宽。该功能需要打开限制行长的设置。

## 同一篇文章会发生什么变化

下表按 CSS 名义值比较，未启用缩放。标题指文内 H1 至 H3，排除笔记文件名。Minimal 的正文按 16px 举例，其他值按列出的样式或配置换算。GitHub 使用社区提取样式近似，不能当作线上像素保证。

| 样式及来源 | 正文 / 行高 | H1 / H2 / H3，px | 区分章节的方式 |
| --- | --- | --- | --- |
| [GitHub 网页样式提取版](https://github.com/sindresorhus/github-markdown-css/blob/main/github-markdown.css#L384-L415) | 16 / 1.5 | 32 / 24 / 20 | H1、H2 有底线，标题上下间距 24 / 16px |
| [VS Code 内置预览配置](https://github.com/microsoft/vscode/blob/main/extensions/markdown-language-features/package.json#L2124-L2139)与[样式](https://github.com/microsoft/vscode/blob/main/extensions/markdown-language-features/media/markdown.css#L325-L342) | 14 / 1.6 | 28 / 21 / 17.5 | 类似 GitHub 的标题比例与底线，更紧凑。支持[分栏同步滚动和双击定位源码](https://code.visualstudio.com/docs/languages/markdown#_markdown-preview) |
| [Typora GitHub](https://github.com/typora/typora-default-themes/blob/master/themes/github.css#L38-L168) | 16 / 1.6 | 36 / 28 / 24 | 前两级底线，标题更大，段距约 13px |
| [Obsidian Minimal](https://github.com/kepano/obsidian-minimal/blob/master/theme.css#L25-L65) | 示例 16 / 1.5 | 18 / 16.8 / 16 | 前三级字重 600 / 600 / 500，字号变化极小，正文宽度变量 40rem |
| [Folyn 工作区阅读视图](../../../../apps/desktop/src/styles/markdown-preview.css#L66-L210) | 17 / 1.72 | 34 / 24.65 / 20.4 | 无标题底线，H2 上约 33px、下约 12px，正文最大 720px |
| Folyn 候选方案，供试读 | 16 / 1.65 | 26 / 21 / 18 | 无底线，H2 上 26px、下 9px，段距 12px，正文上限 680px |

以 10 行等长正文、无段间距估算，Folyn 占 292px，Typora GitHub 占 256px，GitHub 提取版占 240px。若段落被拆成三四个短清单，列表的疏密也很明显。Folyn 的相邻普通单行列表项，按垂直外边距合并估算，行起点相隔约 35px（17 × 1.72 + 17 × 0.35），[GitHub 提取版](https://github.com/sindresorhus/github-markdown-css/blob/main/github-markdown.css#L640-L652)约 28px（16 × 1.5 + 16 × 0.25）。实际高度还取决于换行、嵌套和字体。

## 对 Folyn 的判断和验证建议

[此前的需求](../../12-12-markdown-preview-typography/prd.md)同时包含技术方案和播客长文，也明确提出减少标题横线与蓝色装饰。Folyn 当前的标题比例与 GitHub 已很接近，正文行距却更松。按全角字估算，720 / 17 和 680 / 16 都约为每行 42 字。缩字号时同时收一点列宽，可以大致保留中文换行位置，观察纵向节奏的影响。以下均为试读假设。

1. 先用同一篇技术方案在当前版、GitHub、Minimal 和候选版里找一个小节、扫读清单、查表。看能否快速找到目标，标题是否与随后的内容靠在一起。对长文再连续读三段，观察是否容易接错下一行。若主要读短笔记，可进一步接近 Minimal。若长篇章节查找变慢，保留更明显的标题级差。
2. 保留前一轮对中文右缘整齐的要求，单独做一次混排左对齐比较。用含英文产品名、长标识符和版本号的段落，分别在 400px 和 720px 下看行尾与字缝。[当前逻辑](../../../../apps/desktop/src/components/file-types/markdown/rehypeProseAlignment.ts)按字符占比标记两端对齐。只在异常拉伸明显时收窄适用范围。
3. 保持正文列宽，给多列表格、时序图更多横向空间。先验证在窄窗时只在表格内部滚动。在宽窗时观察正文左右是否仍能保持稳定。
4. 阅读与实时编辑保持同一版心和标题层级。分屏的 14px / 1.75 单独校验。[同步开启时](../../../../apps/desktop/src/components/file-types/markdown/MarkdownPreview.tsx#L230-L245)空行还受编辑器行高补偿影响，直接改全局段落外边距可能破坏定位。用光标从段落跨到列表、代码块再返回，核验视口位置。

本次核对了源码和公开文档。上述候选值尚未通过真实用户试读，未在 Folyn 内实现或运行。
