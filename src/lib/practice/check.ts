import type { FillItem } from "./types";

/**
 * Marking a typed answer.
 *
 * A student types "1/2", ".5", "√3/2" or "sqrt3 / 2"; the bank stores
 * "\frac{1}{2}" plus a few accepted spellings. Two ways to match:
 *  1. the same text once spaces, case and notation are tidied, or
 *  2. the same number, when both sides are plain arithmetic (digits, + − × /,
 *     brackets, square roots). Never eval(): a tiny parser below.
 */

/** Tidies notation so equal answers compare equal as text. */
export function normalise(raw: string): string {
  let s = raw.trim().toLowerCase();
  s = s.replace(/\$/g, "");
  s = s.replace(/\\left|\\right/g, "");
  // Inside out: a root inside a fraction, a fraction inside a fraction.
  for (let pass = 0; pass < 4; pass++) {
    const before = s;
    s = s.replace(/\\sqrt\s*\{([^{}]*)\}/g, "√($1)");
    s = s.replace(/\\(?:d|t)?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, "($1)/($2)");
    if (s === before) break;
  }
  s = s.replace(/\\sqrt\s*(\d+)/g, "√$1");
  s = s.replace(/sqrt/g, "√");
  s = s.replace(/\\times|×|\\cdot|·/g, "*");
  s = s.replace(/−|–|—/g, "-");
  // A degree sign or the word after a number ("30 degrees"). Only after a
  // number: an answer that is the word itself ("degree" of a polynomial)
  // must stay, or it would tidy away to nothing and never be marked right.
  s = s.replace(/\^\s*\{?\\circ\}?|°|\\degree/g, "");
  s = s.replace(/([\d)])\s*degrees?\b/g, "$1");
  s = s.replace(/\\operatorname\{([a-z]+)\}/g, "$1");
  s = s.replace(/\\(sin|cos|tan|cot|sec|csc|cosec|theta|alpha|beta|pi)/g, "$1");
  s = s.replace(/[{}\\]/g, "");
  s = s.replace(/\s+/g, "");
  // A single number in brackets is just the number: (1)/(2) = 1/2.
  s = s.replace(/\((\d+(?:\.\d+)?)\)/g, "$1");
  s = s.replace(/√\((\d+(?:\.\d+)?)\)/g, "√$1");
  return s;
}

/**
 * The value of a plain arithmetic expression, or null if it is anything else.
 * Grammar: expr = term (('+'|'-') term)*; term = unary (('*'|'/') unary)*;
 * unary = '-' unary | '√' unary | atom; atom = number | '(' expr ')'.
 * "2√3" is read as 2 × √3.
 */
export function evaluate(raw: string): number | null {
  const s = normalise(raw).replace(/π|pi/g, "(" + Math.PI + ")");
  if (!s || /[^0-9.+\-*/()√]/.test(s)) return null;
  let i = 0;
  const peek = () => s[i];

  const atom = (): number | null => {
    if (peek() === "(") {
      i++;
      const v = expr();
      if (v === null || peek() !== ")") return null;
      i++;
      return v;
    }
    const m = /^\d*\.?\d+/.exec(s.slice(i)) ?? /^\d+\.?/.exec(s.slice(i));
    if (!m) return null;
    i += m[0].length;
    return Number(m[0]);
  };
  const unary = (): number | null => {
    if (peek() === "-") {
      i++;
      const v = unary();
      return v === null ? null : -v;
    }
    if (peek() === "+") {
      i++;
      return unary();
    }
    if (peek() === "√") {
      i++;
      const v = unary();
      return v === null || v < 0 ? null : Math.sqrt(v);
    }
    return atom();
  };
  const term = (): number | null => {
    let v = unary();
    while (v !== null) {
      const c = peek();
      if (c === "*" || c === "/") {
        i++;
        const r = unary();
        if (r === null) return null;
        v = c === "*" ? v * r : r === 0 ? null : v / r;
      } else if (c === "√" || c === "(") {
        // 2√3, 2(3): multiplication without a sign.
        const r = unary();
        if (r === null) return null;
        v = v * r;
      } else break;
    }
    return v;
  };
  const expr = (): number | null => {
    let v = term();
    while (v !== null && (peek() === "+" || peek() === "-")) {
      const c = s[i++];
      const r = term();
      if (r === null) return null;
      v = c === "+" ? v + r : v - r;
    }
    return v;
  };

  const v = expr();
  return v !== null && i === s.length && Number.isFinite(v) ? v : null;
}

const close = (a: number, b: number) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));

/** Every spelling the bank accepts for this blank. */
const accepted = (item: FillItem) => [item.answer, ...(item.accept ?? [])];

/**
 * Forms a student may type that count by value: a plain number (12, -4, 0.35),
 * a fraction of plain numbers (3/4), or a simple surd (√3, 2√3, √3/2).
 * Anything else ("√484", "-24/-6", "√2*√8") would let a student type the
 * question back and be marked right, so it has to match the answer as text.
 */
const SIMPLE_FORM = /^(-?(\d+(\.\d+)?|\.\d+)(\/\d+(\.\d+)?)?|-?\d*√\d+(\/\d+)?)$/;

export function checkFill(item: FillItem, typed: string): boolean {
  const given = normalise(typed);
  if (!given) return false;
  const wanted = accepted(item);
  if (wanted.some((w) => normalise(w) === given)) return true;
  if (!SIMPLE_FORM.test(given)) return false;
  // A root of a perfect square ("√484") is the question, not an answer.
  if (/√\d+/.test(given)) {
    const n = Number(/√(\d+)/.exec(given)![1]);
    if (Number.isInteger(Math.sqrt(n))) return false;
  }
  // Typing back a number or fraction that is written in the question itself
  // ("7/20" when the question asks for 7/20 as a decimal) is not an answer.
  if (normalise(item.prompt ?? "").includes(given) && !/^-?\d+(\.\d+)?$/.test(given)) return false;
  const value = evaluate(typed);
  if (value === null) return false;
  return wanted.some((w) => {
    const v = evaluate(w);
    return v !== null && close(v, value);
  });
}

/** True when the answer is a number, so a number pad (with / and √) is enough to type it. */
export function wantsNumberPad(item: FillItem): boolean {
  return evaluate(item.answer) !== null;
}

/**
 * What the student typed, as KaTeX, so "1/2" is shown stacked as it is
 * written in the copy: one slash becomes a fraction, √n a root.
 */
export function typedToTex(typed: string): string {
  const root = (t: string) =>
    t
      .replace(/sqrt/gi, "√")
      .replace(/√\s*\(([^()]*)\)/g, "\\sqrt{$1}")
      .replace(/√\s*([0-9.]+|[a-z])/gi, "\\sqrt{$1}")
      .replace(/\*/g, "\\times ")
      .replace(/√/g, "\\sqrt{\\;}");
  const t = typed.trim();
  const parts = t.split("/");
  if (parts.length === 2 && parts[0].trim() && parts[1].trim()) {
    return `\\frac{${root(parts[0].trim())}}{${root(parts[1].trim())}}`;
  }
  return root(t);
}

/** Fisher–Yates on a copy. */
export function shuffle<T>(list: readonly T[]): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** A shuffled order of 0..n-1 that is never the starting order (when n > 1). */
export function scrambled(n: number): number[] {
  const base = Array.from({ length: n }, (_, i) => i);
  if (n < 2) return base;
  for (let tries = 0; tries < 20; tries++) {
    const s = shuffle(base);
    if (s.some((v, i) => v !== i)) return s;
  }
  return [...base.slice(1), base[0]];
}
