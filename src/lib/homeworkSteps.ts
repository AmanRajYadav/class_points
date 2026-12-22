/**
 * The worked steps of a homework question.
 *
 * The question and its short answer come from the database. The steps are in
 * public/homework/steps, 64 small files, found by a fingerprint of the
 * question's own words, so the nightly homework did not have to change. They
 * are made by F:/Math Hacking/HUB/_engine/homework_steps_bank.py; norm() and
 * fp() there must give the same result as the two functions here.
 */

export interface WorkedSteps {
  /** The steps, each with its marks. */
  s?: [string, string][];
  /** The full answer, when the one in the homework row was shortened. */
  a?: string;
}

/** The question without its marks, its source line and its spaces. */
export const normQuestion = (q: string): string =>
  q
    .replace(/\[From:.*?\]/g, "")
    .replace(/\((?:\d+|½)(?: marks?)?\)/g, "")
    .replace(/\s+/g, "");

/** Two FNV-1a sums over the letters, as 16 hex digits. */
export function fingerprint(question: string): string {
  const t = normQuestion(question);
  return [0x811c9dc5, 0x01234567]
    .map((seed) => {
      let h = seed >>> 0;
      for (let i = 0; i < t.length; i++) h = Math.imul(h ^ t.charCodeAt(i), 0x01000193) >>> 0;
      return h.toString(16).padStart(8, "0");
    })
    .join("");
}

/** The steps for each question, in order; null where we have only the answer. Never throws. */
export async function stepsFor(questions: string[]): Promise<(WorkedSteps | null)[]> {
  const files = new Map<string, Promise<Record<string, WorkedSteps>>>();
  return Promise.all(
    questions.map(async (q) => {
      const key = fingerprint(q);
      const file = (parseInt(key.slice(0, 2), 16) % 64).toString(16).padStart(2, "0");
      if (!files.has(file)) {
        files.set(
          file,
          fetch(`./homework/steps/${file}.json`)
            .then((r) => (r.ok ? r.json() : {}))
            .catch(() => ({}))
        );
      }
      return (await files.get(file)!)[key] ?? null;
    })
  );
}
