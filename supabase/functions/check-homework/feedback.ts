// Fluence: feedback for the student, in Aman Sir's way of explaining.
//
// Aman, 8 Dec 2026: "students also [should] get the immediate feedback ...
// which were correct, which were wrong ... where they got it wrong and why,
// and the explanation ... like how I explain things. Otherwise they can just
// put it to Gemini."
//
// The reading of the pages (index.ts, the first call) already says, for every
// question, right / wrong / not attempted, the exact step that went wrong and
// the student's own key lines. This second call needs no pictures: it gets the
// question, the teacher's answer (the truth, with its key steps) and what the
// first call read, and writes:
//   - for a question that went wrong: where (the student's own line) and why,
//     then the full solution step by step, each step with its WHY, and every
//     new word with its WHAT and WHY;
//   - for a question left out: a hint to start, never the answer (otherwise a
//     blank upload would hand out the answer key before 4 pm);
//   - for a right one: nothing from the model, only "Correct".
// A solution depends only on the question, so it is written once and reused
// for every child who got the same question (looked up in the other homework
// of that date). A solution that does not reach the teacher's final answer is
// thrown away and the teacher's own steps are shown instead: never a guess.
//
// This file has no Deno or Supabase imports, so the tests can run it in Node.

export type QA = [string, string];

/** What the first call stored for one question. */
export interface Reading {
  n: number;
  attempted?: boolean;
  verdict?: string;
  mistake?: string;
  cause?: string;
  partly_right?: boolean;
  student_work?: string;
}

export type Status = "right" | "partly" | "wrong" | "unclear" | "not_attempted" | "different";

export interface Step { line: string; why: string }
export interface Word { word: string; what: string; why: string }

export interface Item {
  n: number;
  part: "maths" | "science";
  question: string;
  status: Status;
  /** Question + answer, to find the same solution again for another child. */
  key: string;
  where?: string;
  why?: string;
  words?: Word[];
  steps?: Step[];
  final?: string;
  remember?: string;
  hint?: string;
  /** The model's solution failed the check; these are the teacher's own steps. */
  fallback?: boolean;
}

export interface Feedback {
  /** submitted_at and ai_checked_at of the reading this was written for. */
  for: string;
  checked: string | null;
  kind: "full" | "none";
  /** For kind "none": one kind line for the student. */
  message?: string;
  /** A whole part with nothing attempted is one line, not six red rows. */
  missing?: ("maths" | "science")[];
  items: Item[];
  made_at: string;
  model?: string;
  tried?: string[];
  usage?: unknown;
}

export const keyOf = (qa: QA) => `${qa[0]}\u0001${qa[1]}`;

/** The teacher's final answer: the part before the first ";". */
export const teacherFinal = (answer: string) => answer.split(";")[0].trim();

/** Marks written in the answer, "(½)", "(1)", "(3 marks)", are not part of it. */
const noMarks = (s: string) => s.replace(/\((?:½|\d+(?:\s*\+\s*\d+)*(?:\s*=\s*\d+)?(?:\s*marks?)?)\)/g, " ");

const numbers = (s: string) => (s.replace(/(\d),(\d{3})/g, "$1$2").match(/\d+(?:\.\d+)?/g) ?? []).map((x) => x.replace(/\.0+$/, ""));

/**
 * Does the written solution reach the teacher's final answer? Every number in
 * the teacher's final answer must be in the solution's final answer (or in its
 * last line). A science answer in words has no numbers and is taken as it is.
 */
export function reachesAnswer(answer: string, final: string, steps: Step[]): boolean {
  const want = numbers(noMarks(teacherFinal(answer)));
  if (want.length === 0) return Boolean(final.trim() || steps.length);
  const got = new Set([...numbers(final), ...numbers(steps[steps.length - 1]?.line ?? "")]);
  return want.every((w) => got.has(w));
}

/** The teacher's own key steps, when the model's solution cannot be trusted. */
export function teacherSteps(answer: string): Step[] {
  return answer.split(";").slice(1).map((line) => ({ line: line.trim(), why: "" })).filter((s) => s.line);
}

export function statusOf(r: Reading | undefined): Status {
  if (!r) return "not_attempted";
  switch (r.verdict) {
    case "right": return "right";
    case "wrong": return r.partly_right ? "partly" : "wrong";
    case "different_question": return "different";
    case "unclear": return r.attempted ? "unclear" : "not_attempted";
    default: return r.attempted ? "unclear" : "not_attempted";
  }
}

/** A reading the student should not get a solution sheet for. */
export function noFeedbackReason(ai: Record<string, unknown>): string | null {
  if (ai.blank_or_unrelated) return "These pages do not show this day's homework yet. Write the answers in your notebook, scan the pages and send them again.";
  if (ai.other_homework) return "These pages look like another day's homework. Choose the right day and send them there, or send this day's work.";
  if (ai.looks_machine_made) return "Sir will check this one himself.";
  if (ai.readable === false) return "The photos were hard to read. Scan again in good light, page flat, and send.";
  return null;
}

/** One row per question, before anything is written. */
export function planItems(questions: QA[], nMaths: number, readings: Reading[]): { items: Item[]; missing: ("maths" | "science")[] } {
  const byN = new Map(readings.map((r) => [r.n, r]));
  const items: Item[] = questions.map((qa, i) => ({
    n: i + 1,
    part: i < nMaths ? "maths" : "science",
    question: qa[0],
    status: statusOf(byN.get(i + 1)),
    key: keyOf(qa),
  }));
  const missing: ("maths" | "science")[] = [];
  for (const part of ["maths", "science"] as const) {
    const mine = items.filter((it) => it.part === part);
    if (mine.length && mine.every((it) => it.status === "not_attempted")) missing.push(part);
  }
  return { items: items.filter((it) => !missing.includes(it.part)), missing };
}

export const needsSolution = (s: Status) => s === "partly" || s === "wrong" || s === "unclear";
export const needsPersonal = (s: Status) => s === "partly" || s === "wrong";

/** Aman's way of explaining, as rules for the model. */
export const STYLE = `HOW AMAN SIR EXPLAINS (follow every rule):
- Calm and clear, like a teacher sitting next to the student. Question first, then the answer: "tan hi kyun? Kyunki height chahiye aur base given hai, aur in dono ko tan jodta hai."
- Language: Roman Hinglish. Hindi ONLY for connecting words (dekho, yahan, isliye, kyunki, ab, yaani, yaad rakho, obvious si baat hai). Every maths word stays in ENGLISH, exactly as NCERT writes it: solution, multiply, divide, add, subtract, equal, ratio, sum, product, hypotenuse, perpendicular, base, angle of elevation, similar triangles, two distinct real roots, no real roots, zeroes, modal class, area of sector. NEVER Hindi maths words: hal, guna, bhag, bhaag dena, barabar, lambai, unchai, doori, jodo, ghatao, aadha, kon, tribhuj, vritt, sankhya, samikaran, kshetrafal, aayatan.
- Fractions are ALWAYS written stacked as {numerator|denominator}, for example {AB|BC} or {1|√3}. NEVER use ÷ or / anywhere.
- Every step has two parts. "line": exactly what the student should write in the copy in the board exam (English, maths only, one line). "why": one or two short Hinglish sentences: why this step, why this formula or ratio here.
- WHAT and WHY of every word: in "words", list each maths word, theorem or formula the solution uses that a Class 10 student may not really understand (angle of elevation, modal class, BPT, similar triangles, discriminant, CPCT ...): "what" = what it is, in one plain line; "why" = why we need it in THIS question.
- A shortcut is never magic: break it into its steps (499 × 3 = 500 × 3 − 1 × 3 = 1500 − 3 = 1497).
- Board-exam presentation: Given and To find when useful, the formula written first, then substitute, then calculate one operation per line, then the final answer with its unit. Exam asides are welcome in "remember" ("unit likhna mat bhoolna, warna half mark kat sakta hai").
- The student is a child. Be kind, never shame. Never: careless, silly, galat kiya, phir se galti, wrong again, bad.
- You cannot see the student's page. In "where", say ONLY what the student's lines and the checker's notes below show. If they show a correct earlier step, you may name it ("a = 5, d = 4 tak sahi hai"); otherwise do not praise or describe any step you were not told about. If the student's lines are missing, describe the slip only as the checker's note says it. In "why", say why that step is not right and how to check it next time.
- Short. A solution has at most 8 steps. Each "why" at most 30 words.`;

const EXAMPLE = `EXAMPLE of one solution (shape and tone only; never copy its numbers):
{"n": 3, "words": [{"word": "angle of elevation", "what": "Zameen se upar kisi cheez ko dekhte hain, to line of sight aur horizontal line ke beech ka angle.", "why": "Yahi angle batata hai ki triangle mein kaunsa ratio lagega."}],
 "steps": [{"line": "In right ΔABC, tan 60° = {AB|BC}", "why": "Humein height AB chahiye aur base BC given hai. Perpendicular aur base ko kaun jodta hai? tan, isliye tan liya."},
           {"line": "√3 = {AB|15}", "why": "tan 60° ki value √3 hai, aur BC = 15 m put kiya."},
           {"line": "AB = 15√3 m", "why": "Dono side 15 se multiply kiya."}],
 "final": "AB = 15√3 m", "remember": "Pehle socho kya chahiye aur kya given hai, ratio apne aap mil jayega."}`;

/** The text-only prompt. `solve` = questions that need a solution written, `personal` = where/why per student, `hint` = questions left out. */
export function buildPrompt(
  questions: QA[],
  nMaths: number,
  readings: Reading[],
  solve: number[],
  personal: number[],
  hint: number[],
): string {
  const byN = new Map(readings.map((r) => [r.n, r]));
  const q = (n: number) => {
    const [text, ans] = questions[n - 1];
    return `Q${n} (${n <= nMaths ? "maths" : "science"}). ${text}\n   Teacher's answer (the truth: final answer, then its key steps): ${ans}`;
  };
  const sw = (n: number) => {
    const r = byN.get(n);
    const note = (r as { note?: string } | undefined)?.note;
    return `Q${n}. Student's lines: ${r?.student_work || "(not copied)"}${note ? `\n   Checker's note: ${note}` : ""}\n   Where the checker saw it go wrong: ${r?.mistake || "(not said)"}${r?.cause && r.cause !== "none" ? ` (cause: ${r.cause.replace(/_/g, " ")})` : ""}${r?.partly_right ? "\n   The method was right up to that step." : ""}`;
  };
  return `You write homework feedback for a Class 10 (CBSE) student of Aman Sir, a maths teacher in Bilaspur, India. The student will read it on a phone a minute after sending the homework.

${STYLE}

${solve.length ? `A) Write the full solution for these questions (array "solutions"). It must follow the teacher's key steps and reach EXACTLY the teacher's final answer; put that final answer in "final". Never change a given number.\n${solve.map(q).join("\n")}\n` : ""}
${personal.length ? `B) For each of these, say where this student's own work went wrong and why (array "personal": "where" names the student's exact line, "why" explains it; at most 45 words each).\n${personal.map((n) => q(n) + "\n" + sw(n)).join("\n")}\n` : ""}
${hint.length ? `C) The student left these out. Write a hint to START each one (array "hints"): which idea or formula and the first step, in at most 30 words. NEVER the final answer or the full working.\n${hint.map(q).join("\n")}\n` : ""}
${EXAMPLE}`;
}

export const SCHEMA = {
  type: "OBJECT",
  properties: {
    solutions: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          n: { type: "INTEGER" },
          words: { type: "ARRAY", items: { type: "OBJECT", properties: { word: { type: "STRING" }, what: { type: "STRING" }, why: { type: "STRING" } }, required: ["word", "what", "why"] } },
          steps: { type: "ARRAY", items: { type: "OBJECT", properties: { line: { type: "STRING" }, why: { type: "STRING" } }, required: ["line", "why"] } },
          final: { type: "STRING" },
          remember: { type: "STRING" },
        },
        required: ["n", "steps", "final"],
      },
    },
    personal: {
      type: "ARRAY",
      items: { type: "OBJECT", properties: { n: { type: "INTEGER" }, where: { type: "STRING" }, why: { type: "STRING" } }, required: ["n", "where", "why"] },
    },
    hints: {
      type: "ARRAY",
      items: { type: "OBJECT", properties: { n: { type: "INTEGER" }, hint: { type: "STRING" } }, required: ["n", "hint"] },
    },
  },
  required: ["solutions", "personal", "hints"],
};

/** A fraction written a/b by mistake becomes {a|b}; ÷ becomes nothing worse than "÷" flagged out. */
export function tidy(s: string): string {
  return ncertWords(s ?? "")
    .replace(/(?<![\w{|])(\d+(?:\.\d+)?|√\d+|[A-Z]{1,2})\s*\/\s*(\d+(?:\.\d+)?|√\d+|[A-Z]{1,2})(?![\w|}])/g, "{$1|$2}")
    .trim();
}

/**
 * Aman's hard rule: every maths word is the NCERT English term. The prompt says
 * so; this is the safety net for the words that slip through anyway (the same
 * list as tools/maths_terms_lint.py, only the ones that cannot mean anything else).
 */
const HINDI_TERMS: [RegExp, string][] = [
  [/\b(?:doori|duri)\b/gi, "distance"],
  [/\b(?:lambaai|lambai)\b/gi, "length"],
  [/\b(?:uchai|unchai|oonchai)\b/gi, "height"],
  [/\b(?:barabar|baraabar)\b/gi, "equal"],
  [/\bguna(?:a)? karo\b/gi, "multiply karo"],
  [/\bbhaag (?:do|karo)\b/gi, "divide karo"],
  [/\b(?:ghatao|ghata do)\b/gi, "subtract karo"],
  [/\b(?:kshetrafal|chhetrafal)\b/gi, "area"],
  [/\b(?:aayatan|ayatan)\b/gi, "volume"],
  [/\b(?:tribhuj|trikon)\b/gi, "triangle"],
  [/\b(?:samikaran|sameekaran)\b/gi, "equation"],
  [/\b(?:parimap|parimaap)\b/gi, "perimeter"],
];
export function ncertWords(s: string): string {
  return HINDI_TERMS.reduce((t, [re, en]) => t.replace(re, en), s);
}

interface ModelOut {
  solutions?: { n: number; words?: Word[]; steps?: Step[]; final?: string; remember?: string }[];
  personal?: { n: number; where: string; why: string }[];
  hints?: { n: number; hint: string }[];
}

/** Earlier solutions and hints of the same questions (from other homework of the date). */
export interface Cache {
  solutions: Map<string, Pick<Item, "words" | "steps" | "final" | "remember">>;
  hints: Map<string, string>;
}

export function cacheFrom(feedbacks: (Feedback | undefined | null)[]): Cache {
  const c: Cache = { solutions: new Map(), hints: new Map() };
  for (const f of feedbacks) {
    for (const it of f?.items ?? []) {
      if (it.steps?.length && !it.fallback && !c.solutions.has(it.key)) {
        c.solutions.set(it.key, { words: it.words, steps: it.steps, final: it.final, remember: it.remember });
      }
      if (it.hint && !c.hints.has(it.key)) c.hints.set(it.key, it.hint);
    }
  }
  return c;
}

/** What still has to be asked of the model. */
export function whatToAsk(items: Item[], cache: Cache) {
  return {
    solve: items.filter((it) => needsSolution(it.status) && !cache.solutions.has(it.key)).map((it) => it.n),
    personal: items.filter((it) => needsPersonal(it.status)).map((it) => it.n),
    hint: items.filter((it) => it.status === "not_attempted" && !cache.hints.has(it.key)).map((it) => it.n),
  };
}

/** Puts the cache and the model's answer into the items; checks every solution against the teacher's answer. */
export function fillItems(items: Item[], questions: QA[], cache: Cache, out: ModelOut | null): Item[] {
  const sol = new Map((out?.solutions ?? []).map((s) => [s.n, s]));
  const per = new Map((out?.personal ?? []).map((s) => [s.n, s]));
  const hin = new Map((out?.hints ?? []).map((s) => [s.n, s]));
  return items.map((it) => {
    const answer = questions[it.n - 1][1];
    const next: Item = { ...it };
    if (needsSolution(it.status)) {
      const cached = cache.solutions.get(it.key);
      const s = sol.get(it.n);
      const steps = (cached?.steps ?? s?.steps ?? []).map((x) => ({ line: tidy(x.line), why: tidy(x.why) })).filter((x) => x.line);
      const final = tidy(cached?.final ?? s?.final ?? "");
      // Science is judged by key points in words: the numbers check is for maths.
      const trusted = steps.length > 0 && (it.part === "science" || reachesAnswer(answer, final, steps));
      if (cached || trusted) {
        next.steps = steps;
        next.final = final;
        next.words = (cached?.words ?? s?.words ?? []).map((w) => ({ word: w.word, what: tidy(w.what), why: tidy(w.why) }));
        if (cached?.remember ?? s?.remember) next.remember = tidy((cached?.remember ?? s?.remember)!);
      } else {
        next.steps = teacherSteps(answer);
        next.final = teacherFinal(answer);
        next.fallback = true;
      }
    }
    if (needsPersonal(it.status)) {
      const p = per.get(it.n);
      if (p) {
        next.where = tidy(p.where);
        next.why = tidy(p.why);
      }
    }
    if (it.status === "not_attempted") {
      const h = cache.hints.get(it.key) ?? hin.get(it.n)?.hint;
      if (h && !leaksAnswer(answer, h)) next.hint = tidy(h);
    }
    return next;
  });
}

/** A hint that already contains the final answer is not a hint. */
export function leaksAnswer(answer: string, hint: string): boolean {
  const want = numbers(noMarks(teacherFinal(answer))).filter((x) => x.length > 1 || Number(x) > 9);
  if (want.length === 0) return false;
  const got = new Set(numbers(hint));
  return want.every((w) => got.has(w));
}
