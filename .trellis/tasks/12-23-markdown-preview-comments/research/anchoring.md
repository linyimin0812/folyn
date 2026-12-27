# 文档修改后的评论定位

[W3C Web Annotation §4.2.4–5](https://www.w3.org/TR/annotation-model/#text-quote-selector) 用规范化后的引文及前后文区分重复片段。起止偏移也要基于同一份文本，前面插入几个字就可能让偏移失效。

[Hypothesis 的定位策略](https://web.hypothes.is/blog/fuzzy-anchoring/) 结合位置、引文和上下文，尝试找回移动或小幅改写的片段。[无法定位时](https://web.hypothes.is/help/what-are-unanchored-annotations/)，它把评论单独列出，保留带删除线的原始引文。

## 给 Folyn 的建议

保存创建时的预览引文、前后文及位置提示，和当前高亮范围分开。按可见文本匹配，避免加粗、链接等 Markdown 语法影响定位。先校验原位置，再用引文和上下文搜索同一文档，可靠且唯一时自动跟随。预览只挂载了部分内容时，不能据此判定原文已删除。

「保留 7 天」改成「保留 30 天」只差一个数字，评论可能已经不适用。建议把疑似改写作为候选让用户确认。找不到或有歧义时保留原引文和评论，允许重新选取位置。能否定位与评论是否已解决分别记录。
