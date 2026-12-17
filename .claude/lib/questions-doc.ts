/**
 * Reading a questions document and what a person typed into it – shared by the adopt marathon (`adopt-questions.ts`,
 * which re-exports these) and `kataster staffellauf` (`orchestrator/questions.ts`). Both documents have the same shape: a
 * heading `### Q-001 · …` per question and the text after `**Answer:**`. Nothing else is read back.
 *
 * Pure functions: text in, text out.
 */

export type AnswerForm = "accept" | "option" | "free" | "talk";

/** What `classifyAnswer` needs of a question. */
export interface Answerable {
  options: { key: string }[];
  recommended: string;
}

// --------------------------------------------------------------------------
// The way back
// --------------------------------------------------------------------------
const QUESTION_HEADING = /^#{2,4}\s+(Q-\d{3,})\b/;
const OTHER_HEADING = /^#{1,3}\s/;
/** The marker as it is rendered. Preferred, so a re-wrapped sentence that starts a line with "answer:" is not one. */
const RENDERED_MARKER = /^\s*(?:>\s*)?\*\*Answer(?:\*\*\s*:|\s*:\s*\*\*)(.*)$/i;
const ANY_MARKER = /^\s*(?:>\s*)?\*{0,2}Answer\*{0,2}\s*:\s*\*{0,2}(.*)$/i;

/** The lines of each question block. A `#` inside a code fence of an answer does not end a block. */
function questionBlocks(markdown: string): { id: string; lines: string[] }[] {
  const out: { id: string; lines: string[] }[] = [];
  let current: { id: string; lines: string[] } | null = null;
  let fenced = false;
  for (const line of markdown.replaceAll("\r\n", "\n").split("\n")) {
    const heading = QUESTION_HEADING.exec(line);
    if (heading) {
      current = { id: heading[1], lines: [] };
      out.push(current);
      fenced = false;
      continue;
    }
    if (/^\s*(?:>\s*)?(```|~~~)/.test(line)) fenced = !fenced;
    if (!fenced && OTHER_HEADING.test(line)) current = null;
    current?.lines.push(line);
  }
  return out;
}

function answerOf(lines: string[]): string | null {
  let marker = RENDERED_MARKER;
  let at = lines.findIndex((line) => marker.test(line));
  if (at < 0) {
    marker = ANY_MARKER;
    at = lines.findIndex((line) => marker.test(line));
  }
  if (at < 0) return null;
  const answer = [marker.exec(lines[at])![1], ...lines.slice(at + 1)].map((line) => line.replace(/^\s*>\s?/, "").trimEnd());
  const edge = (line: string): boolean => /^\s*(?:-{3,}|\*{3,}|_{3,}|\* \* \*)?\s*$/.test(line);
  while (answer.length && edge(answer.at(-1)!)) answer.pop();
  while (answer.length && !answer[0].trim()) answer.shift();
  return answer.join("\n").trim();
}

/** Question ID → the text after `**Answer:**`, `""` when nothing was written. Nothing else is read. */
export function parseAnswers(markdown: string): { answers: Map<string, string>; errors: string[] } {
  const answers = new Map<string, string>();
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const { id, lines } of questionBlocks(markdown)) {
    if (seen.has(id)) errors.push(`${id}: two blocks with this ID`);
    seen.add(id);
    const answer = answerOf(lines);
    if (answer === null) errors.push(`${id}: the block has no 'Answer:' line`);
    else answers.set(id, answer);
  }
  return { answers, errors };
}

export type Classified = { form: AnswerForm; option?: string; text: string } | { error: string } | null;

/** What a person wrote: nothing, an accept word, an option letter, `talk`, or their own words. */
export function classifyAnswer(answer: string, question: Answerable): Classified {
  const typed = answer.trim();
  if (!typed) return null;
  if (/^(?:ok|yes|y)\.?$/i.test(typed)) return { form: "accept", option: question.recommended, text: typed };
  const letter = /^([a-z])[.)]?$/i.exec(typed)?.[1].toUpperCase();
  if (letter) {
    if (question.options.some((option) => option.key === letter)) return { form: "option", option: letter, text: typed };
    return { error: `'${typed}' is no option (${question.options.map((option) => option.key).join(", ")})` };
  }
  if (/^talk(?![\p{L}\p{N}_-])/iu.test(typed)) return { form: "talk", text: typed };
  return { form: "free", text: typed };
}

/** The note after `talk`, empty when there is none. */
export const talkNote = (answer: string): string => answer.trim().replace(/^talk[\s:.,;–—-]*/i, "").trim();
