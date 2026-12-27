import type { RealtimeReplyResult, Source } from './RealtimeReplyPolicy';

const clarification = '您能具体说明需要确认哪一点吗？';
const transcriptPrefix = '会议原话为「';
const materialPrefix = '参考资料原文为「';

export const verifiedReplyInstructions = `展示前会核对整条正文。需要回应时只使用以下形式。
引用会议原话时，用“${transcriptPrefix}完整原话」”，仅填该来源的一个 s 编号。引用参考资料时，用“${materialPrefix}完整原文」”，仅填该来源的一个 m 编号。证据字段用 confirmed。引用只说明来源说过什么，不代表该安排仍然有效或我方作出了新承诺。
如果发现更正、冲突或适用条件不清，无法用一条原话充分回答时，可以追问“${clarification}”，用 insufficient 或 not_required，引用为空。请勿在引用或追问后添加断言、承诺或其他正文。`;

export function verifyRealtimeReply(
    reply: Readonly<RealtimeReplyResult>,
    sent: ReadonlyMap<string, Source>,
    signal: AbortSignal,
): boolean {
    if (signal.aborted) return false;
    if (reply.sourceIds.length === 0) {
        return reply.evidence !== 'confirmed' && reply.reply === clarification;
    }
    if (reply.evidence !== 'confirmed' || reply.sourceIds.length !== 1) return false;
    const id = reply.sourceIds[0];
    const source = id === 'q' ? undefined : sent.get(id);
    if (!source || !source.text.trim() || /[「」\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(source.text)) return false;

    // Prove attribution to the complete source. No semantic inference or
    // normalization can turn a source's statement into authority to promise.
    const prefix = source.kind === 'transcript' ? transcriptPrefix : materialPrefix;
    return reply.reply === prefix + source.text + '」';
}
