/**
 * Roz ka Practice: the shared item contract.
 *
 * The same shape is used by the live quiz Worker (fluence-live), so a daily
 * quiz written once plays in both. Maths inside a string sits between $...$
 * and is drawn with KaTeX; fractions are always \frac{a}{b}, never ÷ or /.
 */

export type ItemType = "mcq" | "tf" | "match" | "fill" | "error" | "order";

interface ItemBase {
  id: string;
  chapter: number;
  chapterName: string;
  unit: string;
  concept: string;
  type: ItemType;
  prompt: string;
  /** One or two short lines: why the answer is right. */
  explain: string;
  difficulty: 1 | 2 | 3;
}

export interface McqItem extends ItemBase {
  type: "mcq";
  options: string[];
  /** Index into `options`. */
  answer: number;
}

export interface TfItem extends ItemBase {
  type: "tf";
  answer: boolean;
}

export interface MatchItem extends ItemBase {
  type: "match";
  /** [left, right]; the game shows both columns shuffled. */
  pairs: [string, string][];
}

export interface FillItem extends ItemBase {
  type: "fill";
  /** The prompt holds one blank, written ____. */
  answer: string;
  accept?: string[];
}

export interface ErrorItem extends ItemBase {
  type: "error";
  steps: string[];
  wrongStep: number;
  /** The corrected step. */
  fix: string;
}

export interface OrderItem extends ItemBase {
  type: "order";
  /** In the CORRECT order; the game shuffles them. */
  steps: string[];
}

export type PracticeItem = McqItem | TfItem | MatchItem | FillItem | ErrorItem | OrderItem;

export type Centre = "Sarkanda" | "Mangla" | "Aarna" | "all";

export interface DailyQuiz {
  date: string; // YYYY-MM-DD, India
  centre: Centre;
  source: "class" | "revision";
  title: string;
  /** One line: what was taught that day. */
  taught: string;
  /** Ten items, mcq or tf only, so the live quiz can use them too. */
  items: PracticeItem[];
}

const isStr = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const strArr = (v: unknown, min: number, max: number) =>
  Array.isArray(v) && v.length >= min && v.length <= max && v.every(isStr);

/**
 * True when `x` is a playable item. The bank is written by hand and by other
 * tools, so one bad entry is skipped rather than allowed to break a lesson.
 */
export function isPlayable(x: unknown): x is PracticeItem {
  if (!x || typeof x !== "object") return false;
  const i = x as Record<string, unknown>;
  if (!isStr(i.id) || !isStr(i.prompt) || typeof i.chapter !== "number") return false;
  switch (i.type) {
    case "mcq":
      return (
        strArr(i.options, 2, 6) &&
        Number.isInteger(i.answer) &&
        (i.answer as number) >= 0 &&
        (i.answer as number) < (i.options as string[]).length
      );
    case "tf":
      return typeof i.answer === "boolean";
    case "match": {
      if (!Array.isArray(i.pairs) || i.pairs.length < 2 || i.pairs.length > 6) return false;
      if (!i.pairs.every((p) => Array.isArray(p) && p.length === 2 && isStr(p[0]) && isStr(p[1]))) return false;
      // Two cards that look the same cannot be told apart, so the pair cannot be found.
      const lefts = new Set((i.pairs as string[][]).map((p) => p[0].trim()));
      const rights = new Set((i.pairs as string[][]).map((p) => p[1].trim()));
      return lefts.size === i.pairs.length && rights.size === i.pairs.length;
    }
    case "fill":
      return isStr(i.answer) && (i.accept === undefined || (Array.isArray(i.accept) && i.accept.every((a) => typeof a === "string")));
    case "error":
      return (
        strArr(i.steps, 2, 8) &&
        Number.isInteger(i.wrongStep) &&
        (i.wrongStep as number) >= 0 &&
        (i.wrongStep as number) < (i.steps as string[]).length &&
        isStr(i.fix)
      );
    case "order":
      return strArr(i.steps, 2, 8) && new Set((i.steps as string[]).map((s) => s.trim())).size === (i.steps as string[]).length;
    default:
      return false;
  }
}

export const TYPE_LABEL: Record<ItemType, string> = {
  mcq: "Sahi option chuno",
  tf: "True ya False?",
  match: "Jodi milao",
  fill: "Blank bharo",
  error: "Galat step pakdo",
  order: "Steps ko order mein lagao",
};
