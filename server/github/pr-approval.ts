import type { PendingQuestionSet } from '../types.js';

// Accept only canonical GitHub PR links and explicit owner/repo#N references.
// In particular, a /pull/N path on another host cannot authorize a GitHub merge.
const PR_REFERENCE = /(?<![\w./@-])(?:https:\/\/github\.com\/([\w-]+\/[\w.-]+)\/pull\/|([\w-]+\/[\w.-]+)#)(\d+)(?![\w-])/gi;

function prReferences(text: string) {
  return Array.from(text.matchAll(PR_REFERENCE), (match) => ({
    repo: (match[1] ?? match[2]).toLowerCase(),
    number: Number(match[3]),
  }));
}

/** Only the persisted card can supply identity. Current bindings and task links can change. */
export function approvalRepository(
  set: Pick<PendingQuestionSet, 'questions' | 'prUrls'>,
  numbers: number[],
  answers: Array<{ answer: string | string[] }> = []
): string | null {
  const sources = [
    ...set.questions.flatMap(q => [q.header, q.question, q.context, q.detailedContext ?? '', ...q.options]),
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
  if (!numbers.every(n => Number.isSafeInteger(n) && n > 0 && targets.some(ref => ref.number === n))) return null;
  // Free-form answers can narrow an approval, never substitute another repository.
  const supplied = answerTexts.flatMap(prReferences);
  if (supplied.some(ref => numbers.includes(ref.number) && ref.repo !== repo)) return null;
  return repo;
}
