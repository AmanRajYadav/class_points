import React, { useEffect, useRef, useState } from "react";
import { Check, Delete, X } from "lucide-react";
import { motion } from "motion/react";
import { MathTex, MathText } from "./MathText";
import { checkFill, scrambled, shuffle, typedToTex, wantsNumberPad } from "../../lib/practice/check";
import type { PracticeItem } from "../../lib/practice/types";
import { sfx } from "../../lib/sfx";

/**
 * One question on screen, for each of the six item types. The lesson player
 * owns the flow (Check, feedback, Continue); a view only collects an answer
 * and, once locked, shows what was right.
 *
 * data-* attributes name what each control means, so the whole-app tests can
 * answer from the bank without reading drawn maths.
 */

export type Answer =
  | { type: "mcq"; choice: number }
  | { type: "tf"; value: boolean }
  | { type: "match"; mistakes: number }
  | { type: "fill"; text: string }
  | { type: "error"; step: number }
  | { type: "order"; order: number[] };

/** An item as dealt for one play: its own shuffles, fixed until it is answered. */
export interface PlayItem {
  key: string;
  item: PracticeItem;
  /** Display order of mcq options (original indices). */
  options?: number[];
  /** Display order of match cards (pair indices). */
  left?: number[];
  right?: number[];
  /** Order steps as first shown in the pool (original indices). */
  pool?: number[];
  /** Asked again at the end because the first try was wrong. Not scored. */
  retry: boolean;
}

let dealt = 0;
export function deal(item: PracticeItem, retry = false): PlayItem {
  const p: PlayItem = { key: `${item.id}#${++dealt}`, item, retry };
  if (item.type === "mcq") p.options = shuffle(item.options.map((_, i) => i));
  if (item.type === "match") {
    p.left = shuffle(item.pairs.map((_, i) => i));
    p.right = scrambled(item.pairs.length);
  }
  if (item.type === "order") p.pool = scrambled(item.steps.length);
  return p;
}

export function grade(p: PlayItem, a: Answer | null): boolean {
  const it = p.item;
  if (!a || a.type !== it.type) return false;
  switch (it.type) {
    case "mcq":
      return (a as { choice: number }).choice === it.answer;
    case "tf":
      return (a as { value: boolean }).value === it.answer;
    case "match":
      return (a as { mistakes: number }).mistakes === 0;
    case "fill":
      return checkFill(it, (a as { text: string }).text);
    case "error":
      return (a as { step: number }).step === it.wrongStep;
    case "order": {
      const order = (a as { order: number[] }).order;
      return order.length === it.steps.length && order.every((v, i) => v === i);
    }
  }
}

/** Ready for Check? (Match checks itself when the last pair is found.) */
export function isComplete(p: PlayItem, a: Answer | null): boolean {
  if (!a) return false;
  if (a.type === "fill") return a.text.trim().length > 0;
  if (a.type === "order" && p.item.type === "order") return a.order.length === p.item.steps.length;
  return a.type !== "match";
}

interface ViewProps {
  play: PlayItem;
  answer: Answer | null;
  setAnswer: (a: Answer | null) => void;
  locked: boolean;
  /** Match only: every pair found. */
  onMatchDone: (mistakes: number) => void;
  /** Fill only: Enter pressed. */
  onSubmit: () => void;
}

export function ItemView(props: ViewProps) {
  switch (props.play.item.type) {
    case "mcq":
      return <McqView {...props} />;
    case "tf":
      return <TfView {...props} />;
    case "match":
      return <MatchView {...props} />;
    case "fill":
      return <FillView {...props} />;
    case "error":
      return <ErrorView {...props} />;
    case "order":
      return <OrderView {...props} />;
  }
}

const choiceTone = (selected: boolean, locked: boolean, right: boolean) => {
  if (locked && right) return "border-emerald-400 bg-emerald-50 text-emerald-900";
  if (locked && selected) return "border-rose-400 bg-rose-50 text-rose-900";
  if (selected) return "border-indigo-500 bg-indigo-50 text-indigo-900 shadow-sm";
  return "border-slate-200 bg-white text-slate-800 hover:border-slate-300";
};

function McqView({ play, answer, setAnswer, locked }: ViewProps) {
  if (play.item.type !== "mcq") return null;
  const item = play.item;
  const chosen = answer?.type === "mcq" ? answer.choice : null;
  return (
    <div className="space-y-2.5">
      {(play.options ?? item.options.map((_, i) => i)).map((oi, n) => (
        <button
          key={oi}
          data-opt={oi}
          disabled={locked}
          onClick={() => {
            sfx.tap();
            setAnswer({ type: "mcq", choice: oi });
          }}
          className={`w-full min-h-[3.5rem] text-left px-4 py-3 rounded-2xl border-2 font-bold text-base flex items-center gap-3 transition-all active:scale-[0.98] cursor-pointer disabled:cursor-default ${choiceTone(
            chosen === oi,
            locked,
            oi === item.answer
          )}`}
        >
          <span className="w-7 h-7 shrink-0 rounded-lg border border-current/20 bg-white/70 text-[11px] font-black flex items-center justify-center opacity-70">
            {String.fromCharCode(65 + n)}
          </span>
          <MathText text={item.options[oi]} className="flex-1 min-w-0 break-words" />
          {locked && oi === item.answer && <Check className="w-5 h-5 text-emerald-600 shrink-0" />}
          {locked && chosen === oi && oi !== item.answer && <X className="w-5 h-5 text-rose-600 shrink-0" />}
        </button>
      ))}
    </div>
  );
}

function TfView({ play, answer, setAnswer, locked }: ViewProps) {
  if (play.item.type !== "tf") return null;
  const item = play.item;
  const chosen = answer?.type === "tf" ? answer.value : null;
  return (
    <div className="grid grid-cols-2 gap-3">
      {[true, false].map((v) => (
        <button
          key={String(v)}
          data-tf={String(v)}
          disabled={locked}
          onClick={() => {
            sfx.tap();
            setAnswer({ type: "tf", value: v });
          }}
          className={`py-5 rounded-2xl border-2 font-black text-lg flex flex-col items-center gap-1 transition-all active:scale-95 cursor-pointer disabled:cursor-default ${choiceTone(
            chosen === v,
            locked,
            v === item.answer
          )}`}
        >
          {v ? <Check className="w-6 h-6" strokeWidth={3} /> : <X className="w-6 h-6" strokeWidth={3} />}
          {v ? "True" : "False"}
          <span className="text-[10px] font-black uppercase tracking-widest opacity-60">{v ? "Sahi" : "Galat"}</span>
        </button>
      ))}
    </div>
  );
}

function MatchView({ play, locked, onMatchDone }: ViewProps) {
  const item = play.item.type === "match" ? play.item : null;
  const [done, setDone] = useState<Set<number>>(new Set());
  const [left, setLeft] = useState<number | null>(null);
  const [right, setRight] = useState<number | null>(null);
  const [miss, setMiss] = useState<[number, number] | null>(null);
  const mistakes = useRef(0);
  const timers = useRef<number[]>([]);

  useEffect(() => () => timers.current.forEach((t) => window.clearTimeout(t)), []);

  if (!item) return null;

  const pick = (side: "left" | "right", i: number) => {
    if (locked || done.has(i)) return;
    const l = side === "left" ? (left === i ? null : i) : left;
    const r = side === "right" ? (right === i ? null : i) : right;
    if (l === null || r === null) {
      sfx.tap();
      setLeft(l);
      setRight(r);
      return;
    }
    setLeft(null);
    setRight(null);
    if (l === r) {
      sfx.pop();
      const next = new Set(done).add(l);
      setDone(next);
      if (next.size === item.pairs.length) {
        const found = mistakes.current;
        timers.current.push(window.setTimeout(() => onMatchDone(found), 350));
      }
    } else {
      sfx.swipeBack();
      mistakes.current += 1;
      setMiss([l, r]);
      timers.current.push(window.setTimeout(() => setMiss(null), 600));
    }
  };

  const card = (side: "left" | "right", i: number) => {
    const isDone = done.has(i);
    const selected = side === "left" ? left === i : right === i;
    const wrong = miss !== null && (side === "left" ? miss[0] === i : miss[1] === i);
    return (
      <motion.button
        key={`${side}-${i}`}
        data-side={side}
        data-pair={i}
        animate={wrong ? { x: [0, -6, 6, -4, 4, 0] } : { x: 0 }}
        transition={{ duration: 0.35 }}
        disabled={locked || isDone}
        onClick={() => pick(side, i)}
        className={`w-full min-h-[3.75rem] px-2.5 py-2 rounded-2xl border-2 font-bold text-[15px] flex items-center justify-center text-center transition-colors cursor-pointer disabled:cursor-default ${
          isDone
            ? "border-emerald-200 bg-emerald-50 text-emerald-700 opacity-40"
            : wrong
              ? "border-rose-400 bg-rose-50 text-rose-800"
              : selected
                ? "border-indigo-500 bg-indigo-50 text-indigo-900 shadow-sm"
                : "border-slate-200 bg-white text-slate-800 hover:border-slate-300"
        }`}
      >
        <MathText text={item.pairs[i][side === "left" ? 0 : 1]} className="break-words min-w-0" />
      </motion.button>
    );
  };

  return (
    <div className="grid grid-cols-2 gap-2.5">
      <div className="space-y-2.5">{(play.left ?? []).map((i) => card("left", i))}</div>
      <div className="space-y-2.5">{(play.right ?? []).map((i) => card("right", i))}</div>
    </div>
  );
}

const PAD = ["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "/"];
const NOT_DEFINED = "not defined";

function FillView({ play, answer, setAnswer, locked, onSubmit }: ViewProps) {
  if (play.item.type !== "fill") return null;
  const item = play.item;
  const text = answer?.type === "fill" ? answer.text : "";
  // "Write a number, or not defined" (tan 90°): the same number pad either
  // way, with a "not defined" key. A text box for the word alone would tell
  // the student the answer before they think.
  const wordToo = /not defined/i.test(item.prompt);
  const numeric = wantsNumberPad(item) || (wordToo && checkFill(item, NOT_DEFINED));
  const put = (t: string) => setAnswer(t ? { type: "fill", text: t } : null);
  /** A key pressed after "not defined" starts the answer again. */
  const typed = text === NOT_DEFINED ? "" : text;
  const right = locked && checkFill(item, text);

  return (
    <div className="space-y-3">
      <div
        className={`rounded-2xl border-2 px-3 py-2 flex items-center gap-2 ${
          locked ? (right ? "border-emerald-400 bg-emerald-50" : "border-rose-400 bg-rose-50") : "border-indigo-200 bg-white"
        }`}
      >
        <input
          data-fill
          value={text}
          disabled={locked}
          inputMode={numeric ? "none" : "text"}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          placeholder={numeric ? (wordToo ? "Number ya not defined" : "Number pad se likho") : "Answer likho"}
          onChange={(e) => put(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") onSubmit();
          }}
          className="flex-1 min-w-0 bg-transparent text-lg font-black text-slate-900 placeholder:text-slate-300 placeholder:font-semibold focus:outline-none py-1"
        />
        {/* What they typed, drawn as it is written in the copy: 1/2 stacked. */}
        {numeric && /[/√]|sqrt/i.test(text) && (
          <span className="shrink-0 text-lg text-indigo-700 px-2 py-0.5 rounded-lg bg-indigo-50" aria-hidden="true">
            <MathTex source={typedToTex(text)} />
          </span>
        )}
      </div>

      {numeric && !locked && (
        <div className="grid grid-cols-4 gap-2 select-none">
          {PAD.map((k) => (
            <button
              key={k}
              data-key={k}
              onClick={() => {
                sfx.tap();
                put(typed + k);
              }}
              className="h-12 rounded-xl bg-white border border-slate-200 text-lg font-black text-slate-700 active:scale-95 active:bg-slate-50 transition-all cursor-pointer"
            >
              {k}
            </button>
          ))}
          <button
            data-key="√"
            onClick={() => {
              sfx.tap();
              put(typed + "√");
            }}
            className="h-12 rounded-xl bg-white border border-slate-200 text-lg font-black text-slate-700 active:scale-95 cursor-pointer"
          >
            √
          </button>
          <button
            data-key="-"
            onClick={() => {
              sfx.tap();
              put(typed + "-");
            }}
            className="h-12 rounded-xl bg-white border border-slate-200 text-lg font-black text-slate-700 active:scale-95 cursor-pointer"
          >
            −
          </button>
          <button
            data-key="back"
            aria-label="Delete"
            onClick={() => put(typed.slice(0, -1))}
            className="h-12 col-span-2 rounded-xl bg-slate-100 border border-slate-200 text-slate-600 active:scale-95 cursor-pointer flex items-center justify-center"
          >
            <Delete className="w-5 h-5" />
          </button>
          {wordToo && (
            <button
              data-key="nd"
              onClick={() => {
                sfx.tap();
                put(NOT_DEFINED);
              }}
              className="h-12 col-span-4 rounded-xl bg-white border border-slate-200 text-base font-black text-slate-700 active:scale-95 cursor-pointer"
            >
              not defined
            </button>
          )}
        </div>
      )}
      {numeric && !locked && (
        <p className="text-[11px] font-semibold text-slate-400 text-center">
          Fraction ke liye / dabao: 1/2 likhoge to <MathTex source="\frac{1}{2}" /> samjha jayega.
        </p>
      )}
    </div>
  );
}

function ErrorView({ play, answer, setAnswer, locked }: ViewProps) {
  if (play.item.type !== "error") return null;
  const item = play.item;
  const chosen = answer?.type === "error" ? answer.step : null;
  const tone = (i: number) => {
    const isWrong = i === item.wrongStep;
    if (locked && isWrong) return "border-rose-400 bg-rose-50 text-rose-900";
    if (locked && chosen === i) return "border-amber-300 bg-amber-50 text-amber-900";
    if (chosen === i) return "border-indigo-500 bg-indigo-50 text-indigo-900 shadow-sm";
    return "border-slate-200 bg-white text-slate-800 hover:border-slate-300";
  };
  return (
    <div className="space-y-2">
      {item.steps.map((s, i) => {
        const isWrong = i === item.wrongStep;
        return (
          <div key={i}>
            <button
              data-step={i}
              disabled={locked}
              onClick={() => {
                sfx.tap();
                setAnswer({ type: "error", step: i });
              }}
              className={`w-full text-left px-3 py-2.5 rounded-2xl border-2 font-semibold text-[15px] flex items-start gap-2.5 transition-all active:scale-[0.99] cursor-pointer disabled:cursor-default ${tone(i)}`}
            >
              <span className="w-6 h-6 mt-0.5 shrink-0 rounded-lg bg-slate-100 text-slate-500 text-[11px] font-black flex items-center justify-center">
                {i + 1}
              </span>
              <MathText text={s} className={`flex-1 min-w-0 break-words ${locked && isWrong ? "line-through decoration-rose-400/70" : ""}`} />
              {locked && isWrong && (
                <span className="shrink-0 text-[9px] font-black uppercase tracking-wider text-rose-600 mt-1">Galti</span>
              )}
            </button>
            {locked && isWrong && (
              <div data-fix className="ml-8 mt-1.5 px-3 py-2 rounded-2xl border-2 border-emerald-300 bg-emerald-50 text-emerald-900 text-[15px] font-semibold flex items-start gap-2">
                <Check className="w-4 h-4 mt-1 shrink-0 text-emerald-600" />
                <MathText text={item.fix} className="flex-1 min-w-0 break-words" />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function OrderView({ play, answer, setAnswer, locked }: ViewProps) {
  if (play.item.type !== "order") return null;
  const item = play.item;
  const placed = answer?.type === "order" ? answer.order : [];
  const pool = (play.pool ?? []).filter((i) => !placed.includes(i));
  const set = (order: number[]) => setAnswer(order.length ? { type: "order", order } : null);

  return (
    <div className="space-y-3">
      <div className="rounded-2xl border-2 border-dashed border-slate-200 bg-slate-50/60 p-2 min-h-[4rem] space-y-2">
        {placed.length === 0 && (
          <p className="text-xs font-bold text-slate-400 text-center py-4">Neeche se pehla step tap karo</p>
        )}
        {placed.map((si, n) => {
          const ok = locked && si === n;
          return (
            <button
              key={si}
              data-placed={si}
              disabled={locked}
              onClick={() => {
                sfx.tap();
                set(placed.filter((x) => x !== si));
              }}
              className={`w-full text-left px-3 py-2.5 rounded-xl border-2 text-[15px] font-semibold flex items-start gap-2.5 cursor-pointer disabled:cursor-default ${
                locked
                  ? ok
                    ? "border-emerald-300 bg-emerald-50 text-emerald-900"
                    : "border-rose-300 bg-rose-50 text-rose-900"
                  : "border-indigo-200 bg-white text-slate-800"
              }`}
            >
              <span className="w-6 h-6 mt-0.5 shrink-0 rounded-lg bg-indigo-600 text-white text-[11px] font-black flex items-center justify-center">
                {n + 1}
              </span>
              <MathText text={item.steps[si]} className="flex-1 min-w-0 break-words" />
            </button>
          );
        })}
      </div>

      {!locked && pool.length > 0 && (
        <div className="space-y-2">
          {pool.map((si) => (
            <button
              key={si}
              data-step={si}
              onClick={() => {
                sfx.tap();
                set([...placed, si]);
              }}
              className="w-full text-left px-3 py-2.5 rounded-xl border-2 border-slate-200 bg-white text-[15px] font-semibold text-slate-800 hover:border-slate-300 active:scale-[0.99] transition-all cursor-pointer"
            >
              <MathText text={item.steps[si]} className="break-words" />
            </button>
          ))}
        </div>
      )}

      {locked && placed.some((si, n) => si !== n) && (
        <div className="rounded-2xl border-2 border-emerald-300 bg-emerald-50 p-3 space-y-1.5">
          <p className="text-[10px] font-black uppercase tracking-widest text-emerald-700">Sahi order</p>
          {item.steps.map((s, i) => (
            <div key={i} className="flex items-start gap-2 text-[14px] font-semibold text-emerald-900">
              <span className="w-5 shrink-0 font-black">{i + 1}.</span>
              <MathText text={s} className="flex-1 min-w-0 break-words" />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** The right answer in a sentence, for the feedback panel. */
export function RightAnswer({ play }: { play: PlayItem }) {
  const it = play.item;
  switch (it.type) {
    case "mcq":
      return <MathText text={it.options[it.answer]} />;
    case "tf":
      return <span>{it.answer ? "True (sahi)" : "False (galat)"}</span>;
    case "fill":
      return it.answer.includes("$") ? (
        <MathText text={it.answer} />
      ) : /\\|\^|_/.test(it.answer) ? (
        <MathTex source={it.answer} />
      ) : (
        <span>{it.answer}</span>
      );
    case "error":
      return <span>Step {it.wrongStep + 1} galat tha</span>;
    default:
      return null;
  }
}
