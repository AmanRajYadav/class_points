import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { BookOpen, Check, ChevronDown, Lightbulb, Loader2, RotateCw, Sparkles, X } from "lucide-react";
import { supabase } from "../lib/supabase";
import { MathText } from "./MathText";

/**
 * The student's feedback on one homework (Aman, 8 Dec 2026): which questions
 * are correct, which are not, where it slipped and why, and the solution step
 * by step in Sir's way of explaining. Written by the check-homework function
 * (action "explain") from the AI's reading of the pages, stored in ai.feedback.
 *
 * Never shown to a student: the teacher's notes (for_teacher, needs_review,
 * machine-made, cause). Children read this, so every word stays kind.
 */

export type FbStatus = "right" | "partly" | "wrong" | "unclear" | "not_attempted" | "different";

export interface FbItem {
  n: number;
  part: "maths" | "science";
  question: string;
  status: FbStatus;
  where?: string;
  why?: string;
  words?: { word: string; what: string; why: string }[];
  steps?: { line: string; why: string }[];
  final?: string;
  remember?: string;
  hint?: string;
  fallback?: boolean;
}

export interface Feedback {
  for: string;
  checked: string | null;
  kind: "full" | "none";
  message?: string;
  missing?: ("maths" | "science")[];
  items: FbItem[];
}

/** The parts of a homework row this screen needs. */
export interface FbRow {
  id: string;
  hw_date: string;
  submitted_at: string;
  ai_checked_at?: string | null;
  ai: (Record<string, unknown> & { error?: string; feedback?: Feedback; maths?: { total: number }; science?: { total: number; marks?: number; of?: number }; total?: number }) | null;
}

/** Calls that are running on this phone, so a screen never starts a second one. */
const running = new Map<string, Promise<boolean>>();
const call = (key: string, body: Record<string, unknown>): Promise<boolean> => {
  const now = running.get(key);
  if (now) return now;
  const p = supabase.functions
    .invoke("check-homework", { body })
    .then(({ error }) => !error)
    .catch(() => false)
    .finally(() => running.delete(key));
  running.set(key, p);
  return p;
};

/** The first reading of the pages. Started right after sending. */
export const startCheck = (row: { id: string; submitted_at: string }) => call(`check:${row.id}:${row.submitted_at}`, { submission_id: row.id });
const startExplain = (row: FbRow) => call(`explain:${row.id}:${row.ai_checked_at}`, { submission_id: row.id, action: "explain" });
const isRunning = (key: string) => running.has(key);

export type Phase = "reading" | "failed" | "writing" | "ready";
export const phaseOf = (row: FbRow): Phase => {
  if (!row.ai) return "reading";
  if (row.ai.error) return "failed";
  const fb = row.ai.feedback;
  return fb && fb.for === row.submitted_at && fb.checked === row.ai_checked_at ? "ready" : "writing";
};

const STATUS: Record<FbStatus, { label: string; tone: string }> = {
  right: { label: "Correct", tone: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  partly: { label: "Partly correct", tone: "bg-amber-50 text-amber-700 border-amber-200" },
  wrong: { label: "Not correct yet", tone: "bg-rose-50 text-rose-700 border-rose-200" },
  unclear: { label: "Could not read it clearly", tone: "bg-slate-50 text-slate-600 border-slate-200" },
  not_attempted: { label: "Left out", tone: "bg-slate-50 text-slate-600 border-slate-200" },
  different: { label: "A different question", tone: "bg-slate-50 text-slate-600 border-slate-200" },
};

/** 2.5 as "2½" */
export const niceMarks = (x: number): string => (x % 1 ? `${Math.floor(x) || ""}½` : String(x));

/** The marks a science answer got (since 23 Dec 2026), and the small thing a right answer still missed. */
const marksOf = (row: FbRow, n: number): { got: number; of: number; missed?: string } | null => {
  const q = ((row.ai?.questions ?? []) as { n?: number; marks_got?: number; marks_of?: number; mistake?: string }[]).find((x) => x.n === n);
  return q && typeof q.marks_got === "number" && q.marks_of ? { got: q.marks_got, of: q.marks_of, missed: q.mistake } : null;
};

/** "Maths 4 of 6 correct · Science 11½ of 15 marks" */
export function scoreLine(row: FbRow): string {
  const fb = row.ai?.feedback;
  if (!fb || fb.kind !== "full") return "";
  const bits: string[] = [];
  for (const part of ["maths", "science"] as const) {
    const total = (row.ai?.[part] as { total: number } | undefined)?.total ?? (part === "maths" ? row.ai?.total ?? 0 : 0);
    if (!total) continue;
    const name = part === "maths" ? "Maths" : "Science";
    if (fb.missing?.includes(part)) bits.push(`${name} not in these pages`);
    else {
      const mine = fb.items.filter((i) => i.part === part);
      const sci = part === "science" ? row.ai?.science : undefined;
      const left = mine.filter((i) => i.status === "not_attempted").length;
      const partly = mine.filter((i) => i.status === "partly").length;
      if (sci?.of) bits.push(`${name} ${niceMarks(sci.marks ?? 0)} of ${niceMarks(sci.of)} marks${left ? `, ${left} left out` : ""}`);
      else bits.push(`${name} ${mine.filter((i) => i.status === "right").length} of ${total} correct${partly ? `, ${partly} partly` : ""}`);
    }
  }
  return bits.join(" · ");
}

// ---------------------------------------------------------------------------
// One question
// ---------------------------------------------------------------------------
const Question: React.FC<{ item: FbItem; marks?: { got: number; of: number; missed?: string } | null }> = ({ item, marks }) => {
  const [open, setOpen] = useState(item.status !== "right");
  const st = STATUS[item.status];
  return (
    <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden" data-q={item.n}>
      <button onClick={() => setOpen((o) => !o)} className="w-full flex items-start gap-3 p-3 text-left cursor-pointer">
        <span className="text-xs font-black text-slate-400 pt-0.5 w-8 shrink-0">Q{item.n}</span>
        <div className="min-w-0 flex-1">
          <span className={`inline-block text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full border ${st.tone}`}>
            {item.status === "right" && <Check className="inline w-3 h-3 -mt-0.5 mr-0.5" />}
            {st.label}
          </span>
          {marks && (
            <span className="ml-1.5 text-[11px] font-black text-slate-500" data-marks>
              {niceMarks(marks.got)} of {niceMarks(marks.of)} marks
            </span>
          )}
          <p className={`mt-1 text-[13px] leading-snug text-slate-700 font-medium ${open ? "" : "line-clamp-1"}`}>
            <MathText text={item.question} />
          </p>
        </div>
        <ChevronDown className={`w-4 h-4 text-slate-300 shrink-0 mt-1 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>

      {open && (
        <div className="px-3 pb-3 space-y-3">
          {item.status === "right" && (!marks || marks.got === marks.of) && (
            <p className="text-[13px] text-emerald-700 font-semibold">Bilkul sahi. Well done!</p>
          )}
          {item.status === "right" && marks && marks.got < marks.of && (
            <p className="text-[13px] text-emerald-700 font-semibold">
              Sahi hai!{marks.missed ? <span className="text-slate-600"> For full marks: {marks.missed}</span> : ""}
            </p>
          )}
          {item.status === "different" && (
            <p className="text-[13px] text-slate-600 font-medium">
              The work under this number seems to answer another question. Check the question once more and do this one.
            </p>
          )}
          {item.status === "unclear" && (
            <p className="text-[13px] text-slate-600 font-medium">
              The photo of this one was hard to read, so it could not be checked. Match your working with the solution below.
            </p>
          )}

          {(item.where || item.why) && (
            <div className="rounded-xl bg-amber-50 border border-amber-100 px-3 py-2.5 space-y-1.5">
              {item.where && (
                <p className="text-[13px] leading-snug text-slate-800">
                  <span className="block text-[10px] font-black uppercase tracking-wider text-amber-700">Where it slipped</span>
                  <MathText text={item.where} />
                </p>
              )}
              {item.why && (
                <p className="text-[13px] leading-snug text-slate-800">
                  <span className="block text-[10px] font-black uppercase tracking-wider text-amber-700">Why</span>
                  <MathText text={item.why} />
                </p>
              )}
            </div>
          )}

          {item.words && item.words.length > 0 && (
            <div className="space-y-1.5">
              {item.words.map((w) => (
                <div key={w.word} className="rounded-xl bg-sky-50 border border-sky-100 px-3 py-2">
                  <p className="text-[13px] font-black text-sky-900">{w.word}</p>
                  <p className="text-[12.5px] leading-snug text-slate-700">
                    <span className="font-bold">What: </span>
                    <MathText text={w.what} />
                  </p>
                  <p className="text-[12.5px] leading-snug text-slate-700">
                    <span className="font-bold">Why here: </span>
                    <MathText text={w.why} />
                  </p>
                </div>
              ))}
            </div>
          )}

          {item.steps && item.steps.length > 0 && (
            <div>
              <p className="text-[10px] font-black uppercase tracking-wider text-indigo-700 mb-1.5 flex items-center gap-1">
                <BookOpen className="w-3.5 h-3.5" /> {item.fallback ? "Sir's key steps" : "Solution, step by step"}
              </p>
              <ol className="space-y-2">
                {item.steps.map((s, i) => (
                  <li key={i} className="flex gap-2">
                    <span className="w-5 h-5 shrink-0 rounded-full bg-indigo-100 text-indigo-700 text-[11px] font-black flex items-center justify-center mt-0.5">{i + 1}</span>
                    <div className="min-w-0">
                      <p className="text-[14px] font-bold text-slate-900 leading-snug">
                        <MathText text={s.line} />
                      </p>
                      {s.why && (
                        <p className="text-[12.5px] text-slate-500 leading-snug">
                          <MathText text={s.why} />
                        </p>
                      )}
                    </div>
                  </li>
                ))}
              </ol>
              {item.final && (
                <p className="mt-2 rounded-xl bg-emerald-50 border border-emerald-100 px-3 py-2 text-[13px] font-black text-emerald-800">
                  Final answer: <MathText text={item.final} />
                </p>
              )}
            </div>
          )}

          {item.remember && (
            <p className="text-[12.5px] leading-snug text-slate-700 italic">
              <span className="not-italic font-black text-slate-500">Yaad rakho: </span>
              <MathText text={item.remember} />
            </p>
          )}

          {item.status === "not_attempted" && (
            <div className="rounded-xl bg-violet-50 border border-violet-100 px-3 py-2.5">
              <p className="text-[10px] font-black uppercase tracking-wider text-violet-700 flex items-center gap-1">
                <Lightbulb className="w-3.5 h-3.5" /> Hint to start
              </p>
              {item.hint && (
                <p className="text-[13px] leading-snug text-slate-800">
                  <MathText text={item.hint} />
                </p>
              )}
              <p className="text-[12px] text-slate-500 font-semibold mt-1">Try it in your notebook, then send the pages again to get it checked.</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// The whole sheet
// ---------------------------------------------------------------------------
export const FeedbackSheet: React.FC<{ row: FbRow; title: string; onClose: () => void }> = ({ row, title, onClose }) => {
  const fb = row.ai?.feedback;
  return createPortal(
    <div className="fixed inset-0 z-[80] bg-slate-50 flex flex-col" role="dialog" aria-label="Homework feedback">
      <div
        className="flex items-center justify-between gap-3 px-4 pb-2 bg-white border-b border-slate-200"
        style={{ paddingTop: "calc(env(safe-area-inset-top, 0px) + 8px)" }}
      >
        <div className="min-w-0">
          <p className="text-[10px] font-black uppercase tracking-wider text-violet-600 flex items-center gap-1">
            <Sparkles className="w-3 h-3" /> Feedback
          </p>
          <p className="text-base font-black text-slate-900 truncate">{title}</p>
        </div>
        <button onClick={onClose} className="flex items-center gap-1.5 text-sm font-black px-4 h-11 rounded-full bg-slate-100 text-slate-600 cursor-pointer">
          <X className="w-4 h-4" /> Close
        </button>
      </div>
      <div className="flex-1 overflow-y-auto px-3 pt-3 space-y-3" style={{ paddingBottom: "calc(env(safe-area-inset-bottom, 0px) + 20px)" }}>
        <div className="max-w-2xl mx-auto space-y-3">
          {!fb ? (
            <p className="text-sm font-bold text-slate-500 p-4">No feedback yet.</p>
          ) : fb.kind === "none" ? (
            <p className="rounded-2xl bg-white border border-slate-200 p-4 text-sm font-semibold text-slate-700">{fb.message}</p>
          ) : (
            <>
              <p className="rounded-2xl bg-white border border-slate-200 px-4 py-3 text-sm font-black text-slate-800">{scoreLine(row)}</p>
              {fb.missing?.map((part) => (
                <p key={part} className="rounded-2xl bg-white border border-slate-200 px-4 py-3 text-[13px] font-semibold text-slate-600">
                  {part === "science"
                    ? "Science was not in these pages. Next time write it after the maths, under the heading Science, and send all pages together."
                    : "Maths was not in these pages. Write it first, under the heading Maths, and send all pages together."}
                </p>
              ))}
              {fb.items.map((it) => (
                <Question key={it.n} item={it} marks={marksOf(row, it.n)} />
              ))}
            </>
          )}
          <p className="text-[11px] text-slate-400 font-semibold px-1">
            Checked by AI from your photos, against Sir's answers. It can misread handwriting; if something looks wrong, ask Sir in class.
          </p>
        </div>
      </div>
    </div>,
    document.body
  );
};

// ---------------------------------------------------------------------------
// The card on the homework screen: waits, writes, then opens the sheet
// ---------------------------------------------------------------------------
/** A reading usually takes 15 to 80 seconds. Until then the screen looks again now and then. */
const YOUNG_MS = 4 * 60 * 1000;

export const FeedbackCard: React.FC<{ row: FbRow; title: string; label?: string; onRefresh: () => void; staff?: boolean }> = ({
  row,
  title,
  label,
  onRefresh,
  staff,
}) => {
  const phase = phaseOf(row);
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const tried = useRef(new Set<string>());

  // Waiting for the reading: started right after sending (startCheck). If the
  // app was closed meanwhile, look again; if it is old and still not there, ask.
  useEffect(() => {
    if (phase !== "reading") return;
    const key = `check:${row.id}:${row.submitted_at}`;
    if (isRunning(key)) {
      void running.get(key)!.then((ok) => {
        if (!ok) setFailed(true);
        onRefresh();
      });
      return;
    }
    const age = Date.now() - new Date(row.submitted_at).getTime();
    if (age < YOUNG_MS) {
      const t = window.setInterval(onRefresh, 8000);
      return () => window.clearInterval(t);
    }
    if (tried.current.has(key)) return;
    tried.current.add(key);
    void startCheck(row).then((ok) => {
      if (!ok) setFailed(true);
      onRefresh();
    });
  }, [phase, row, onRefresh]);

  // The reading is there: write the explanations (once per reading).
  useEffect(() => {
    if (phase !== "writing" || staff) return;
    const key = `explain:${row.id}:${row.ai_checked_at}`;
    if (tried.current.has(key)) return;
    tried.current.add(key);
    setFailed(false);
    void startExplain(row).then((ok) => {
      if (!ok) setFailed(true);
      onRefresh();
    });
  }, [phase, row, onRefresh, staff]);

  const again = async () => {
    setBusy(true);
    setFailed(false);
    const ok = phase === "writing" ? await startExplain(row) : await startCheck(row);
    setBusy(false);
    if (!ok) setFailed(true);
    onRefresh();
  };

  let body: React.ReactNode;
  if (phase === "ready") {
    const fb = row.ai!.feedback!;
    body = (
      <div className="space-y-2">
        <p className="text-sm font-black text-slate-800">{fb.kind === "full" ? scoreLine(row) : fb.message}</p>
        {fb.kind === "full" && (
          <button onClick={() => setOpen(true)} className="w-full flex items-center justify-center gap-1.5 rounded-xl bg-violet-600 text-white text-sm font-black py-3 cursor-pointer">
            <Sparkles className="w-4 h-4" /> See feedback
          </button>
        )}
      </div>
    );
  } else if (phase === "reading" && !failed) {
    body = <Waiting text="Reading your pages… this takes about a minute." />;
  } else if (phase === "failed" || failed) {
    body = (
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-semibold text-slate-600">The check could not finish just now. Your homework is safe with Sir.</p>
        <button onClick={() => void again()} disabled={busy} className="shrink-0 flex items-center gap-1 text-xs font-black px-3 py-2 rounded-xl bg-white border border-violet-200 text-violet-700 cursor-pointer">
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RotateCw className="w-3.5 h-3.5" />} Try again
        </button>
      </div>
    );
  } else {
    body = staff ? (
      <button onClick={() => void again()} disabled={busy} className="w-full flex items-center justify-center gap-1.5 text-xs font-black px-3 py-2.5 rounded-xl bg-white border border-violet-200 text-violet-700 cursor-pointer">
        {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />} Write the student's feedback
      </button>
    ) : (
      <Waiting text="Checked. Now writing the explanations…" />
    );
  }

  return (
    <div className="rounded-2xl bg-violet-50/70 border border-violet-100 px-3 py-3" data-feedback={phase}>
      <p className="text-[10px] font-black uppercase tracking-wider text-violet-700 mb-1.5 flex items-center gap-1">
        <Sparkles className="w-3 h-3" /> {label ?? (staff ? "What the student sees" : "Your feedback")}
      </p>
      {body}
      {open && <FeedbackSheet row={row} title={title} onClose={() => setOpen(false)} />}
    </div>
  );
};

const Waiting: React.FC<{ text: string }> = ({ text }) => (
  <p className="flex items-center gap-2 text-xs font-semibold text-slate-600">
    <Loader2 className="w-4 h-4 animate-spin text-violet-500 shrink-0" /> {text}
  </p>
);
