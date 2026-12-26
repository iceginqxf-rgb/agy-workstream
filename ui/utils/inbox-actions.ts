import type { PendingQuestionSet, TaskRecord } from '../types';

type Question = PendingQuestionSet['questions'][number];
type Answer = { header: string; question: string; answer: string | string[] };

const DECLINE_RE = /暂缓|不要|取消|拒绝|跳过|稍后|先等|先审查|hold|defer|reject|skip|cancel|wait|don't|later/i;
// Refusals that contain the approval word itself ("不合并", "do not merge").
const NEGATED_MERGE_RE =
  /[暂先]不|(?<!分)[不别勿][^，。；,.;!?！？]{0,4}(?:合并|合入)|无需|禁止|don’t|\bdo\s+not\b|\b(?:not|never|without)\s+merg|\bnot\s+yet\b|^\s*no\b/i;
// Conditional or partial approvals need judgment, so they are not for the backend.
const CONDITIONAL_RE =
  /[后再才](?:合并|合入)|合并前|但|除|如果|冲突|\b(?:if|unless|except|but|after|once|until|before|when)\b|conflict/i;
// The lookbehind keeps "emergency" from counting as "merge".
const APPROVE_RE = /合并|合入|(?<![a-z])merge/i;

// A merge is hard to undo, so a bare "#N" counts only when it sits right next to a PR or merge word.
const PR_HEAD_RE =
  /(?:(?<![a-z])(?:PRs?|pull\s+requests?)\s*[:：]?\s*#?|\/pull\/|(?:合并|合入|(?<![a-z])merge)\s*(?:(?:both|the)\s+)?#)(\d+)(?!\d|\s*(?:个|files?\b|commits?\b))/gi;
const PR_NEXT_RE =
  /(?:\s*(?:和|与|及|、|，|,|&|and\b))+\s*(?:PRs?\s*)?(?:#(\d+)|(\d+)(?=\s*(?:$|[)）。；;？?！!、，,&]|和|与|及|and\b|合并|合入)))/iy;
const PR_BEFORE_VERB_RE =
  /#\d+(?:(?:\s*(?:和|与|及|、|，|,|&|and\b))+\s*#\d+)*(?=\s*(?:可以|是否|能否)\s*(?:合并|合入))/gi;

function unique(numbers: number[]): number[] {
  return [...new Set(numbers.filter((n) => n > 0))];
}

/** PR numbers referenced by one piece of text, in order of appearance. */
function findPrNumbers(text: string): number[] {
  const found: Array<{ at: number; n: number }> = [];
  for (const head of text.matchAll(PR_HEAD_RE)) {
    found.push({ at: head.index, n: Number(head[1]) });
    PR_NEXT_RE.lastIndex = head.index + head[0].length;
    for (let next = PR_NEXT_RE.exec(text); next; next = PR_NEXT_RE.exec(text)) {
      found.push({ at: next.index, n: Number(next[1] ?? next[2]) });
    }
  }
  for (const run of text.matchAll(PR_BEFORE_VERB_RE)) {
    for (const ref of run[0].matchAll(/\d+/g)) {
      found.push({ at: run.index + ref.index, n: Number(ref[0]) });
    }
  }
  return unique(found.sort((a, b) => a.at - b.at).map((f) => f.n));
}

function answerText(answer: string | string[]): string {
  return Array.isArray(answer) ? answer.join('\n') : answer;
}

// `context` often mentions other PRs in passing, so it only counts when the ask itself names none.
function questionPrNumbers(q: Question): number[] {
  const asked = [q.question, ...q.options.filter(isMergeApprovalAnswer)];
  const named = unique(asked.flatMap(findPrNumbers));
  return named.length > 0 ? named : findPrNumbers(q.context ?? '');
}

export function extractMergeablePrNumbers(set: PendingQuestionSet, tasks: TaskRecord[]): number[] {
  const mergeOptions = set.questions.flatMap((q) => q.options.filter(isMergeApprovalAnswer));
  const perOption = mergeOptions.map(findPrNumbers);
  // Options outrank prose, but only if none of them is an open-ended "merge all".
  if (perOption.length > 0 && perOption.every((numbers) => numbers.length > 0)) {
    return unique(perOption.flat());
  }

  const fromQuestions = unique(set.questions.flatMap(questionPrNumbers));
  if (fromQuestions.length > 0) return fromQuestions;

  const fromDetails = unique(set.questions.flatMap((q) => findPrNumbers(q.detailedContext ?? '')));
  if (fromDetails.length > 0) return fromDetails;

  const task = set.taskId ? tasks.find((t) => t.id === set.taskId) : undefined;
  return unique(
    (task?.links ?? []).flatMap((link) => ('pr_url' in link ? findPrNumbers(link.pr_url) : []))
  );
}

export function isMergeApprovalAnswer(answer: string | string[]): boolean {
  const text = answerText(answer);
  if (DECLINE_RE.test(text) || NEGATED_MERGE_RE.test(text) || CONDITIONAL_RE.test(text)) {
    return false;
  }
  return APPROVE_RE.test(text);
}

/**
 * PR numbers the sidebar may merge itself, or [] to leave the decision to the Orchestrator.
 * `answers` must be in the same order as `set.questions`.
 */
export function shouldRunBackendMerge(
  set: PendingQuestionSet,
  answers: Answer[],
  tasks: TaskRecord[]
): number[] {
  const approved = answers.map((a) => isMergeApprovalAnswer(a.answer));
  if (!approved.includes(true)) return [];
  const all = extractMergeablePrNumbers(set, tasks);
  if (all.length === 0) return [];

  // Merge only what was approved: PRs the answer names, else those of the approved question.
  const known = new Set([...all, ...set.questions.flatMap(questionPrNumbers)]);
  const picked: number[] = [];
  for (const [i, a] of answers.entries()) {
    if (!approved[i]) continue;
    const text = answerText(a.answer);
    const named = findPrNumbers(text);
    // A number or "only" that cannot be tied to a known PR means the scope is unclear.
    const loose = (text.match(/(?<![\w.-])\d+(?![\d.]|\s*个)/g) ?? []).map(Number);
    if ([...named, ...loose].some((n) => !known.has(n) || !named.includes(n))) return [];
    if (named.length > 0) {
      picked.push(...named);
      continue;
    }
    if (/只|仅|\bonly\b/i.test(text)) return [];
    const q = set.questions[i];
    const asked = new Set(q ? questionPrNumbers(q) : []);
    picked.push(...all.filter((n) => asked.has(n)));
  }
  if (picked.length > 0) return unique(picked);

  const held = new Set(
    set.questions.flatMap((q, i) => (approved[i] ? [] : questionPrNumbers(q)))
  );
  return all.filter((n) => !held.has(n));
}
