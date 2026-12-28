import { normalizeQuestionAnswers } from '../question-answers.js';
import type { PendingQuestionSet } from '../types.js';

type Card = Pick<PendingQuestionSet, 'questions' | 'prUrls'>;
type Answer = NonNullable<PendingQuestionSet['answers']>[number];

const DECLINE_RE = /暂缓|不要|取消|拒绝|跳过|稍后|先等|先审查|hold|defer|reject|skip|cancel|wait|don't|later/i;
// Refusals that contain the approval word itself ("不合并", "do not merge").
const NEGATED_MERGE_RE =
  /[暂先]不|(?<!分)[不别勿][^，。；,.;!?！？]{0,4}(?:合并|合入)|无需|禁止|don’t|\bdo\s+not\b|\b(?:not|never|without)\s+merg|\bnot\s+yet\b|^\s*no\b/i;
// Conditional or partial approvals need judgment, so they are not for the backend.
const CONDITIONAL_RE =
  /[后再才](?:合并|合入)|合并前|但|除|如果|冲突|\b(?:if|unless|except|but|after|once|until|before|when)\b|\bthen\b[^.;!?]{0,30}\bmerg|conflict/i;
// The lookbehind keeps "emergency" from counting as "merge".
const APPROVE_RE = /合并|合入|(?<![a-z])merge/i;

export function answerText(answer: string | string[]): string {
  return Array.isArray(answer) ? answer.join('\n') : answer;
}

export function isHoldAnswer(text: string): boolean {
  return DECLINE_RE.test(text) || NEGATED_MERGE_RE.test(text) || CONDITIONAL_RE.test(text);
}

// Check the raw answer before removing punctuation or interpreting a merge verb.
// The same words in the stored question are expected and must remain parseable.
const QUESTION_OR_HESITATION =
  /[?？吗嗎呢么麼]|是否|能否|能不能|可不可以|要不要|行不行|可否|是不是|好不好|应该不应该|不确定|也许|或许|可能|^\s*(?:can|could|should|would|is|are|do|does|will|may)\s|\b(?:maybe|perhaps|unsure|not sure)\b/im;

export function isQuestionLikeAnswer(text: string): boolean {
  return QUESTION_OR_HESITATION.test(text);
}

export function isMergeApprovalAnswer(answer: string | string[]): boolean {
  const choices = Array.isArray(answer) ? answer : [answer];
  return choices.length > 0 && choices.every(text =>
    !isQuestionLikeAnswer(text) && !isHoldAnswer(text) && APPROVE_RE.test(text)
  );
}

// Accept only canonical GitHub PR links and explicit owner/repo#N references.
// In particular, a /pull/N path on another host cannot authorize a GitHub merge.
const PR_REFERENCE = /(?<![\w./@-])(?:https:\/\/github\.com\/([\w-]+\/[\w.-]+)\/pull\/|([\w-]+\/[\w.-]+)#)(\d+)(?![\w-])/gi;

function prReferences(text: string) {
  return Array.from(text.matchAll(PR_REFERENCE), (match) => ({
    repo: (match[1] ?? match[2]).toLowerCase(),
    number: Number(match[3]),
  }));
}

// Parse the entire object of a merge verb. A mention anywhere else is never an
// additional target. Reject leftover prose instead of guessing where a list ends.
function targetList(text: string): number[] | null {
  const numbers: number[] = [];
  let rest = text.trim();
  while (rest) {
    const item = /^(?:(?:PRs?|pull\s+requests?)\s*[:：]?\s*)?(?:https:\/\/github\.com\/[\w-]+\/[\w.-]+\/pull\/|[\w-]+\/[\w.-]+#|#)(\d+)/i.exec(rest);
    if (!item) return null;
    const n = Number(item[1]);
    if (!Number.isSafeInteger(n) || n < 1) return null;
    numbers.push(n);
    rest = rest.slice(item[0].length).trim();
    if (!rest) break;
    const separator = /^(?:和|与|及|、|，|,\s*(?:and\b)?|&|and\b)\s*/i.exec(rest);
    if (!separator) return null;
    rest = rest.slice(separator[0].length);
    if (!rest) return null;
    // Commas also separate clauses. Require a conjunction before another
    // qualified reference, e.g. "Merge org/r#7 and org/r#8".
    if (/^[,，]$/.test(separator[0].trim()) && !/^(?:#|PRs?\s*#)/i.test(rest)) return null;
  }
  return numbers;
}

// [] means an unqualified merge request. null means unclear or unrelated wording.
export function mergeClause(raw: string, source: 'question' | 'answer'): number[] | null {
  if (source === 'answer' && isQuestionLikeAnswer(raw)) return null;
  const text = raw.trim().replace(/[？?！!.。]+$/, '').replace(/\s*[(（](?:Recommended|推荐)[)）]$/i, '').trim();
  if (isHoldAnswer(text)) return null;
  const verb = source === 'answer'
    ? /^(?:(?:可以|请|确认|同意|全部|仅|只)\s*|(?:please|only)\s+)?(?:合并|合入|merge\b)\s*(?:(?:the|both)\s+)?/i
    : /^(?:(?:是否|能否|可以|请|确认|同意|全部|仅|只)\s*|(?:please|should we|can we|only)\s+)?(?:合并|合入|merge\b)\s*(?:(?:the|both)\s+)?/i;
  const direct = verb.exec(text);
  if (direct) {
    const rest = text.slice(direct[0].length).replace(/\s*\bnow$/i, '');
    const targets = source === 'question' ? rest.replace(/[吗呢]$/, '') : rest;
    if (!targets && /只|仅|\bonly\b/i.test(text)) return null;
    return targetList(targets);
  }
  const before = source === 'answer'
    ? /^(.+?)\s*(?:可以)?\s*(?:合并|合入)$/.exec(text)
    : /^(.+?)\s*(?:可以|是否|能否)?\s*(?:合并|合入)(?:了吗|吗)?$/.exec(text);
  if (before) {
    const targets = targetList(before[1]);
    if (targets?.length) return targets;
  }
  if (source !== 'question') return null;
  // A separate background clause can precede an explicit question. Never
  // use its references, or split a second merge instruction off the first.
  const boundary = /[，,。；;\n]\s*(?=是否合[并入]|能否合[并入]|should we merge\b|can we merge\b)/i.exec(text);
  if (!boundary || APPROVE_RE.test(text.slice(0, boundary.index))) return null;
  const request = text.slice(boundary.index + boundary[0].length);
  const prefix = verb.exec(request);
  if (!prefix) return null;
  const targets = targetList(request.slice(prefix[0].length));
  // Only a standalone request can refer implicitly to a task link.
  if (!targets?.length && text.slice(0, boundary.index).trim() !== '验收通过') return null;
  return targets;
}

/** Reconstruct scope per question from the stored prompt and its actual answer.
 * Unselected options, context, and other questions cannot add targets. */
export function approvedPrNumbers(set: Card, answers: Answer[]): number[] {
  const normalized = normalizeQuestionAnswers(set, answers);
  if (!normalized) return [];
  const picked = new Set<number>();
  const held = new Set<number>();
  for (const [i, q] of set.questions.entries()) {
    const a = normalized[i];
    const asked = mergeClause(q.question, 'question');
    if (!isMergeApprovalAnswer(a.answer)) {
      for (const n of asked ?? []) held.add(n);
      continue;
    }
    const choices = Array.isArray(a.answer) ? a.answer : [a.answer];
    // A free-form reply to a multi-select question cannot introduce new choices.
    if (q.multiSelect === true && choices.some(choice => !q.options.includes(choice))) return [];
    if (choices.length > 1 && choices.some(c => /只|仅|\bonly\b/i.test(c))) return [];
    for (const choice of choices) {
      const selected = mergeClause(choice, 'answer');
      if (!selected) return [];
      if (selected.length) {
        // Custom answers may narrow a question. Only an actual numbered
        // option may supply the scope when the question doesn't name a PR.
        if (asked?.length) {
          if (selected.some(n => !asked.includes(n))) return [];
        } else if (!q.options.includes(choice) || /#\d+|\/pull\/\d+/i.test(q.question) || isHoldAnswer(q.question)) {
          return [];
        }
        for (const n of selected) picked.add(n);
      } else if (asked?.length) {
        if (choices.length > 1) return [];
        for (const n of asked) picked.add(n);
      } else {
        // A bare approval can use one frozen task link, never a batch of links.
        const otherText = [q.header, q.context, q.detailedContext ?? '', ...q.options];
        if (!asked || set.questions.length !== 1 || set.prUrls?.length !== 1 ||
            otherText.some(text => /#\d+|\/pull\/\d+/i.test(text))) return [];
        const linked = targetList(set.prUrls[0]);
        if (linked?.length !== 1) return [];
        picked.add(linked[0]);
      }
    }
  }
  return [...picked].some(n => held.has(n)) ? [] : [...picked];
}

export function resolvePrApproval(set: Card, answers: Answer[]) {
  const numbers = approvedPrNumbers(set, answers);
  if (!numbers.length) return null;
  const sources = [
    ...set.questions.flatMap((q, i) => isMergeApprovalAnswer(answers[i].answer)
      ? [q.header, q.question, q.context, q.detailedContext ?? '', ...q.options.filter(isMergeApprovalAnswer)]
      : []),
    ...(set.prUrls ?? []),
  ];
  const targets = sources.flatMap(prReferences).filter(ref => numbers.includes(ref.number));
  // An unrecognized URL must not inherit identity from a same-number task link.
  const answerTexts = answers.flatMap(a => a.answer);
  for (const text of [...sources, ...answerTexts]) {
    const unknown = text.replace(PR_REFERENCE, '');
    if (Array.from(unknown.matchAll(/\/pull\/(\d+)/gi)).some(m => numbers.includes(Number(m[1])))) return null;
  }
  const repo = targets[0]?.repo;
  if (!repo || targets.some(ref => ref.repo !== repo)) return null;
  if (!numbers.every(n => targets.some(ref => ref.number === n))) return null;
  // Free-form answers can narrow an approval, never substitute another repository.
  const supplied = answerTexts.flatMap(prReferences);
  if (supplied.some(ref => numbers.includes(ref.number) && ref.repo !== repo)) return null;
  return { expectedRepo: repo, prNumbers: numbers };
}

/** Require the exact approved sequence before recording answers or touching GitHub. */
export function approvalRepository(set: Card, numbers: number[], answers: Answer[] = []): string | null {
  const approval = resolvePrApproval(set, answers);
  if (!approval || approval.prNumbers.length !== numbers.length) return null;
  return numbers.every((n, i) => n === approval.prNumbers[i]) ? approval.expectedRepo : null;
}
