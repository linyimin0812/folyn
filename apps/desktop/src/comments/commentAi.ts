/**
 * AI helpers for comment discussions and review suggestions.
 *
 * Calls reuse the existing `runRigChat` bridge (via kbLlm) with
 * `historyMode: 'none'`; comments keep their own discussion history.
 */

import type { CommentThread } from './anchor';
import { kbChatJson, kbChatText } from '@/services/knowledge/kbLlm';

const REVIEW_PREAMBLE = [
  '你是 Folyn 文档编辑器中的审阅助手。用户对文档选中文字留下评论，并请求生成可应用的修改建议。',
  '你必须只返回一个 JSON 对象，不要输出解释、代码围栏或额外文字。',
  'JSON 结构：{"edits":[{"threadId":"评论 id","find":"必须替换的原文片段","replace":"替换后的文字","scope":"selection"|"related","label":"简短位置说明","explanation":"为什么这样修改"}]}。',
  '规则：',
  '1. find 必须与文档源文本逐字一致，并且在整篇文档中只出现一次；必要时在 find 中包含足够的前后文使其唯一。',
  '2. 文档中每一处需要修改的位置单独列为一条 edit，不要把多个位置合并为一条。',
  '3. scope 为 "selection" 仅当该修改落在评论原选区文字内；其余关联修改一律为 "related"。',
  '4. HTML 文档的样式、结构和脚本修改也必须各自单列为独立 edit（find/replace 对应源 HTML）。',
  '5. 无法可靠修改时返回空 edits 数组；不要编造文档中不存在的文字。',
].join('\n');

const ASK_PREAMBLE = [
  '你是 Folyn 文档编辑器中的评论讨论助手。请结合当前选区、上下文和讨论记录回答用户的问题。',
  '回答使用用户提问的语言，简洁清晰。不要假装已经修改文档；如需修改建议，只说明建议内容。',
].join('\n');

function threadPromptInfo(thread: CommentThread) {
  return {
    threadId: thread.id,
    quote: thread.anchor.quote || thread.originalQuote,
    originalQuote: thread.originalQuote,
    currentText: thread.located?.text ?? thread.anchor.quote,
    contextBefore: thread.anchor.prefix,
    contextAfter: thread.anchor.suffix,
    heading: thread.anchor.heading,
    status: thread.status,
    replies: thread.replies.map((r) => ({ author: r.author, text: r.text })),
  };
}

export async function requestCommentEdits(
  content: string,
  threads: CommentThread[],
): Promise<unknown[]> {
  const prompt = [
    '以下是文档源文本与需要处理的评论。',
    JSON.stringify({ document: content, threads: threads.map(threadPromptInfo) }),
    '请为每条评论生成修改建议，返回规定的 JSON 对象。',
  ].join('\n\n');
  const result = await kbChatJson<{ edits?: unknown }>(prompt, REVIEW_PREAMBLE);
  return Array.isArray(result?.edits) ? result.edits : [];
}

export async function askCommentAi(thread: CommentThread, question: string): Promise<string> {
  const info = threadPromptInfo(thread);
  const prompt = [
    '当前评论与讨论记录：',
    JSON.stringify(info),
    '',
    `用户的问题：${question}`,
  ].join('\n');
  return kbChatText(prompt, ASK_PREAMBLE);
}
