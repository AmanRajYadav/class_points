import React, { useLayoutEffect, useRef } from "react";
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

/** The nearest box around `el` that sets a width (inline spans do not). */
function boxOf(el: HTMLElement): HTMLElement | null {
  let at = el.parentElement;
  while (at && getComputedStyle(at).display.startsWith("inline")) at = at.parentElement;
  return at;
}

/**
 * KaTeX breaks a long line only after = + − ×, never inside a root, a
 * fraction or a list like "3, 7, 11, …". On a 320 px phone such a piece can be
 * wider than its card (the distance formula in a match card, the section
 * formula in an option) and spills over the next one. A piece that does not
 * fit is drawn smaller, down to 62%, and what still does not fit scrolls
 * sideways inside its own card.
 */
function fitMath(root: HTMLElement) {
  const pieces = Array.from(root.querySelectorAll<HTMLElement>(":scope > [data-math]"));
  for (const m of pieces) m.removeAttribute("style");
  for (const m of pieces) {
    const box = boxOf(m);
    if (!box) continue;
    const cs = getComputedStyle(box);
    const room = box.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const width = m.getBoundingClientRect().width;
    if (room <= 0 || width <= room + 1) continue;
    Object.assign(m.style, {
      display: "inline-block",
      maxWidth: "100%",
      overflowX: "auto",
      overflowY: "hidden",
      verticalAlign: "middle",
      fontSize: `${Math.max(0.62, (room - 2) / width)}em`,
    });
  }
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
  // A bank entry or a Worker quiz missing a field (no explain, say) shows
  // nothing there instead of taking the whole screen down.
  const parts = split(typeof text === "string" ? text : "");
  const ref = useRef<HTMLSpanElement>(null);
  const hasMath = parts.some((p) => p.math);

  useLayoutEffect(() => {
    const root = ref.current;
    if (!root || !hasMath) return;
    let live = true;
    const fit = () => live && fitMath(root);
    fit();
    // The KaTeX fonts arrive after the first draw on a phone's first visit.
    document.fonts?.ready.then(fit).catch(() => {});
    window.addEventListener("resize", fit);
    return () => {
      live = false;
      window.removeEventListener("resize", fit);
    };
  }, [text, hasMath]);

  return (
    <span className={className} ref={ref}>
      {parts.map((p, i) =>
        p.math ? (
          <span key={i} data-math="" dangerouslySetInnerHTML={{ __html: tex(p.text) }} />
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
