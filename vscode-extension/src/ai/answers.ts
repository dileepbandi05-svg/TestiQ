import type { Result } from '../services/api';

export interface Suggestion { id: string; kind: string; status: string; content: { path?: string; code?: string } }
export interface Analysis {
  id: string; number: number; task: string; title: string; status: string; progress: string; error: string; model: string; createdAt: string; finishedAt: string | null; open: number;
  output: Record<string, unknown> | null; suggestions: Suggestion[];
}
export interface FailureOutput { cause: string; category: string; confidence: string; evidence: string[]; next_steps: string[] }
export interface AssistantOutput { answer: string; code: string | null; problems: string[] }
export interface CommandOutput {
  action: 'run_tests' | 'generate_test_cases' | 'write_script' | 'analyse_failure' | 'other'; kind: string; platform: string; topics: string[];
  proposal?: { tests: { id: string; path: string; reason: string }[]; withoutTests: string[] };
}

const CATEGORIES: Record<string, string> = {
  application_defect: 'Defect in the application', test_script: 'Problem in the test script', test_data: 'Problem with the test data', environment: 'Problem in the environment', timing: 'Timing problem', unknown: 'Not clear',
};

/** Text of a model for the Markdown preview: no images or HTML, which could load something from the internet. */
export function safeMarkdown(text: string): string {
  return text.split(/(```[\s\S]*?(?:```|$))/).map((part, i) => (i % 2 ? part : part.replace(/!(?=\[)/g, '\\!').replace(/</g, '&lt;'))).join('');
}
const footer = (a: Analysis) => `\n\n---\nAI suggestion ${a.number}, written by ${a.model} on your TEST IQ server. Check it before you act on it.\n`;

export function failureText(a: Analysis): string {
  const o = a.output as unknown as FailureOutput;
  const list = (items: string[]) => items.map((x) => `- ${x.replace(/\s*\n\s*/g, ' ')}`).join('\n');
  return safeMarkdown(`# ${a.title}\n\n**Probable cause:** ${o.cause}\n\n**Kind:** ${CATEGORIES[o.category] ?? o.category}. **Confidence:** ${o.confidence}\n\n## Evidence\n\n${o.evidence.length ? list(o.evidence) : 'The AI named no evidence that occurs in the records of this run.'}\n\n## Next steps\n\n${list(o.next_steps)}`) + footer(a);
}
export function answerText(a: Analysis, answer: string): string { return safeMarkdown(`# ${a.title}\n\n${answer}`) + footer(a); }

export const isFailed = (r: Pick<Result, 'status'>) => ['failed', 'timed_out', 'interrupted'].includes(r.status);
