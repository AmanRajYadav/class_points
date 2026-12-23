// Science marks, point by point (Aman, 23 Dec 2026). No Deno imports, so the tests run it in Node.

/** From this share of the marks on, the answer counts as right. */
export const RIGHT_FROM = 0.8;

export const SCIENCE_RULES = `For SCIENCE, mark like a fair CBSE board examiner, point by point:
- The marks of each point are written in the teacher's answer as (½), (1), (2). Put their total in "marks_of" and the marks this student earns in "marks_got" (steps of 0.5). Fill both for every science question that is attempted.
- Give the point when its meaning is there. The student's own words, another order, short sentences, spelling slips and Hindi or Hinglish words lose nothing. A different answer that is also correct by NCERT earns the point.
- Where the teacher's answer lists more than the question asks for, the extra points cannot lose marks. A cause, use or example that is correct counts even if it is not one the teacher lists.
- Diagrams: look through ALL the pages, also the next page, the margins and small rough sketches, before you say a diagram is missing. A rough hand-drawn diagram that shows the idea earns its marks; a missing or unclear label loses at most 0.5 in all. If a page is too unclear to tell, do not take marks off for the diagram and say so in "note".
- Calculations: the formula, the substitution and the answer each keep their own marks; a missing unit loses at most 0.5.
- "verdict" is "right" when marks_got is at least 80% of marks_of, otherwise "wrong"; "partly_right" is true whenever marks_got is more than 0.
- In "mistake" name only the points that really lost marks. If an answer is "right" but lost half a mark, still name that point in "mistake".`;

interface Q {
  n?: number;
  attempted: boolean;
  verdict: string;
  partly_right?: boolean;
  marks_got?: number;
  marks_of?: number;
}

const half = (x: number) => Math.round(x * 2) / 2;

/**
 * Makes each science verdict follow from its marks, so the model cannot give 2
 * of 3 and still say "wrong" with nothing else. Changes the questions in place
 * and returns the marks of the whole part, or nothing when no marks were given.
 */
export function markScience(questions: Q[], nMaths: number): { marks: number; of: number } | null {
  let marks = 0;
  let of = 0;
  for (const q of questions) {
    if (typeof q.n !== "number" || q.n <= nMaths) {
      delete q.marks_got; // maths is judged by its answer
      delete q.marks_of;
      continue;
    }
    const known = typeof q.marks_of === "number" && q.marks_of > 0 && typeof q.marks_got === "number";
    if (!known || !q.attempted || (q.verdict !== "right" && q.verdict !== "wrong")) {
      delete q.marks_got;
      delete q.marks_of;
      continue;
    }
    q.marks_of = half(q.marks_of!);
    q.marks_got = Math.min(q.marks_of, Math.max(0, half(q.marks_got!)));
    q.verdict = q.marks_got >= RIGHT_FROM * q.marks_of ? "right" : "wrong";
    q.partly_right = q.verdict === "wrong" && q.marks_got > 0;
    marks += q.marks_got;
    of += q.marks_of;
  }
  return of > 0 ? { marks, of } : null;
}
