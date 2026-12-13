import React from "react";
import katex from "katex";
import "katex/dist/katex.min.css";

/**
 * Text with maths between $...$, drawn with KaTeX (fonts bundled with the app,
 * nothing from a CDN). A blank written ____ becomes a box, or `blank` when
 * given (the student's answer, say). Only the KaTeX output is set as HTML;
 * plain text stays text.
 */

const drawn = new Map<string, string>();

export function tex(source: string): string {
  const have = drawn.get(source);
  if (have !== undefined) return have;
  let html: string;
  try {
    html = katex.renderToString(source, { throwOnError: false, strict: "ignore", output: "html" });
  } catch {
    html = "";
  }
  if (drawn.size > 2000) drawn.clear();
  drawn.set(source, html);
  return html;
}

/** Splits "a $x$ b" into text and maths, honouring \$ as a literal dollar. */
function split(text: string): { math: boolean; text: string }[] {
  const out: { math: boolean; text: string }[] = [];
  let buf = "";
  let math = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\\" && text[i + 1] === "$") {
      buf += "$";
      i++;
    } else if (c === "$") {
      out.push({ math, text: buf });
      buf = "";
      math = !math;
    } else buf += c;
  }
  // An unclosed $ is shown as written rather than swallowing the rest.
  if (math) out.push({ math: false, text: "$" + buf });
  else out.push({ math: false, text: buf });
  return out.filter((p) => p.text.length > 0);
}

export function MathTex({ source, className }: { source: string; className?: string }) {
  return <span className={className} dangerouslySetInnerHTML={{ __html: tex(source) }} />;
}

export const MathText = React.memo(function MathText({
  text,
  className,
  blank,
}: {
  text: string;
  className?: string;
  blank?: React.ReactNode;
}) {
  const parts = split(text);
  return (
    <span className={className}>
      {parts.map((p, i) =>
        p.math ? (
          <span key={i} dangerouslySetInnerHTML={{ __html: tex(p.text) }} />
        ) : (
          <React.Fragment key={i}>
            {p.text.split(/(_{3,})/).map((bit, j) =>
              /^_{3,}$/.test(bit) ? (
                <span
                  key={j}
                  className="inline-flex items-center justify-center min-w-[3.5rem] min-h-[1.6em] mx-1 px-2 align-middle rounded-lg border-2 border-dashed border-indigo-300 bg-indigo-50/60 text-indigo-700"
                >
                  {blank ?? " "}
                </span>
              ) : (
                <React.Fragment key={j}>{bit}</React.Fragment>
              )
            )}
          </React.Fragment>
        )
      )}
    </span>
  );
});
