import React from "react";

/**
 * Text with stacked fractions. The homework files and the AI feedback write a
 * fraction as {numerator|denominator}; here it is drawn the way it is written
 * in the copy, numerator above the line and denominator below (Aman: never ÷
 * or /, 26 Nov 2026). Fractions inside fractions work too.
 */

type Part = string | { num: Part[]; den: Part[] };

/** The index of the "}" that closes the "{" at `open`, or -1. */
const closing = (s: string, open: number): number => {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === "{") depth++;
    else if (s[i] === "}" && --depth === 0) return i;
  }
  return -1;
};

/** The "|" at the top level of a {...} body, or -1. */
const bar = (body: string): number => {
  let depth = 0;
  for (let i = 0; i < body.length; i++) {
    if (body[i] === "{") depth++;
    else if (body[i] === "}") depth--;
    else if (body[i] === "|" && depth === 0) return i;
  }
  return -1;
};

export function parseMath(s: string): Part[] {
  const out: Part[] = [];
  let text = "";
  let i = 0;
  while (i < s.length) {
    if (s[i] === "{") {
      const end = closing(s, i);
      const body = end > 0 ? s.slice(i + 1, end) : "";
      const at = end > 0 ? bar(body) : -1;
      if (at > 0) {
        if (text) out.push(text);
        text = "";
        out.push({ num: parseMath(body.slice(0, at)), den: parseMath(body.slice(at + 1)) });
        i = end + 1;
        continue;
      }
    }
    text += s[i];
    i++;
  }
  if (text) out.push(text);
  return out;
}

const Parts: React.FC<{ parts: Part[] }> = ({ parts }) => (
  <>
    {parts.map((p, i) =>
      typeof p === "string" ? (
        <React.Fragment key={i}>{p}</React.Fragment>
      ) : (
        <span key={i} className="inline-flex flex-col items-center align-middle mx-0.5 leading-tight text-[0.92em]" data-frac="">
          <span className="px-0.5">
            <Parts parts={p.num} />
          </span>
          <span className="px-0.5 border-t border-current">
            <Parts parts={p.den} />
          </span>
        </span>
      )
    )}
  </>
);

export const MathText: React.FC<{ text: string; className?: string }> = ({ text, className }) => (
  <span className={className}>
    <Parts parts={parseMath(text ?? "")} />
  </span>
);
