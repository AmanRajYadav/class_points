import React, { useEffect, useState } from "react";
import { BookOpenCheck, ChevronDown, ExternalLink, Loader2, Lock } from "lucide-react";
import { dailyLink, newestDaily } from "../lib/dailyLink";
import { stepsFor, WorkedSteps } from "../lib/homeworkSteps";
import { asMyself, untilDone } from "../lib/retry";
import { supabase } from "../lib/supabase";
import { MathText } from "./MathText";

/**
 * The solutions of one day's homework, for the student (Aman, 22 Dec 2026).
 *
 * The database opens them at 4:30 pm the next day, when on-time sending
 * closes, and not before: a solution seen earlier could be copied for the
 * point. See supabase/29.
 */

type Answers = { open: boolean; maths?: (string | null)[]; science?: (string | null)[] };

const niceDay = (iso: string): string =>
  new Date(iso + "T00:00:00").toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });
const dayAfter = (iso: string): string => {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};

/** 3/16 the way it is written in the copy (Aman: a fraction is always stacked). */
const stacked = (t: string): string =>
  t
    .replace(/(^|[^\w/.])(\d+)\/(\d+|[a-zA-Z])(?![\w/])/g, "$1{$2|$3}")
    .replace(/(^|[^\w/])([A-Z]) \/ ([A-Z])(?![\w/])/g, "$1{$2|$3}");
/** A long written answer: one line for each point that earns marks. */
const byMarks = (t: string): string => t.replace(/(\((?:\d+|½)\)\.?)[ \t]+/g, "$1\n");

const Solution: React.FC<{ n: number; question: string; answer: string | null; steps: WorkedSteps | null }> = ({
  n,
  question,
  answer,
  steps,
}) => {
  const full = steps?.a ?? answer ?? "";
  const list = steps?.s ?? [];
  // A proof's stored answer is only the word "proof"; its steps are the answer.
  const last = /^proof\.?$/i.test(full.trim()) ? "" : full;
  return (
    <li className="py-3" data-solution={n}>
      <p className="text-[13px] leading-snug font-semibold text-slate-600 whitespace-pre-line">
        <span className="font-black text-slate-900">{n}.</span> <MathText text={question} />
      </p>
      {list.length > 0 && (
        <ol className="mt-2 rounded-2xl border border-slate-200 bg-white divide-y divide-slate-100">
          {list.map(([text, marks], i) => (
            <li key={i} className="flex gap-2 px-3 py-2 text-[13.5px] leading-relaxed text-slate-800 font-medium">
              <span className="min-w-0 flex-1 whitespace-pre-line break-words">
                <MathText text={text} />
              </span>
              {marks && <span className="shrink-0 text-[11px] font-black text-rose-600 pt-0.5">{marks}</span>}
            </li>
          ))}
        </ol>
      )}
      {last && last.length <= 120 && (
        <p className="mt-2 text-[13.5px] leading-relaxed font-bold text-emerald-800 whitespace-pre-line break-words">
          Answer: <MathText text={stacked(last)} />
        </p>
      )}
      {last.length > 120 && (
        <div className="mt-2 rounded-2xl border border-slate-200 bg-white divide-y divide-slate-100">
          {byMarks(last).split("\n").filter(Boolean).map((line, i) => (
            <p key={i} className="px-3 py-2 text-[13.5px] leading-relaxed font-medium text-slate-800 break-words">
              <MathText text={stacked(line)} />
            </p>
          ))}
        </div>
      )}
      {!last && list.length === 0 && <p className="mt-2 text-xs font-semibold text-slate-400">Ask Sir for this one.</p>}
    </li>
  );
};

export const HomeworkSolutions: React.FC<{ date: string; maths: string[]; science: string[]; signedIn: boolean }> = ({
  date,
  maths,
  science,
  signedIn,
}) => {
  const [show, setShow] = useState(false);
  const [answers, setAnswers] = useState<Answers | null>(null);
  const [steps, setSteps] = useState<(WorkedSteps | null)[] | null>(null);
  const questions = [...maths, ...science].join("\n");

  useEffect(() => {
    setShow(false);
    setAnswers(null);
    setSteps(null);
  }, [date]);

  // Asked again on each opening, so a screen left open overnight unlocks too.
  useEffect(() => {
    if (!signedIn || !show) return;
    return untilDone(async (wanted) => {
      const { data, error } = await asMyself(() => supabase.rpc("my_homework_answers", { p_hw_date: date }));
      if (error) return false;
      const got = (data as Answers | null) ?? { open: false };
      const worked = got.open ? await stepsFor([...maths, ...science]) : null;
      if (wanted()) {
        setAnswers(got);
        setSteps(worked);
      }
      return true;
    });
    // `questions` stands for both lists: new arrays with the same words are no reason to ask again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date, show, signedIn, questions]);

  const part = (label: string, tone: string, qs: string[], from: number, as: (string | null)[]) =>
    qs.length > 0 && (
      <div>
        <p className={`text-[10px] font-black uppercase tracking-wider mt-2 ${tone}`}>{label}</p>
        <ol className="divide-y divide-slate-100">
          {qs.map((q, i) => (
            <Solution key={i} n={i + 1} question={q} answer={as[i] ?? null} steps={steps?.[from + i] ?? null} />
          ))}
        </ol>
      </div>
    );

  return (
    <div className="rounded-2xl border border-emerald-200 bg-emerald-50/40 px-3 py-1" data-solutions>
      <button
        onClick={() => setShow((v) => !v)}
        aria-expanded={show}
        className="w-full flex items-center gap-2 py-2 text-left cursor-pointer"
      >
        <BookOpenCheck className="w-5 h-5 text-emerald-700 shrink-0" />
        <span className="flex-1 font-black text-sm text-emerald-900">Solutions · {niceDay(date)}</span>
        <ChevronDown className={`w-5 h-5 text-emerald-700 transition-transform ${show ? "rotate-180" : ""}`} />
      </button>
      {show && !answers && <Loader2 className="w-5 h-5 my-3 mx-auto text-emerald-600 animate-spin" />}
      {show && answers && !answers.open && (
        <p className="flex items-center gap-2 pb-3 text-xs font-bold text-slate-600">
          <Lock className="w-4 h-4 shrink-0" /> Solutions open on {niceDay(dayAfter(date))} at 4:30 pm. Try it yourself first.
        </p>
      )}
      {show && answers?.open && (
        <div className="pb-2">
          {part("Maths", "text-amber-700", maths, 0, answers.maths ?? [])}
          {part("Science", "text-emerald-700", science, maths.length, answers.science ?? [])}
        </div>
      )}
    </div>
  );
};

/** The Daily 15 solutions on the website: the newest open day, and all the earlier ones. */
export const DailySolutionsLink: React.FC = () => {
  const date = newestDaily();
  return (
    <div className="bg-white rounded-3xl border border-sky-200 p-4" data-daily-link>
      <h2 className="text-lg font-black text-slate-900 leading-tight">Daily 15 solutions</h2>
      <p className="text-xs text-slate-400 font-semibold mt-0.5">New every evening at 8 pm.</p>
      <div className="grid grid-cols-2 gap-2 mt-3">
        <a
          href={dailyLink(date)}
          target="_blank"
          rel="noopener"
          className="rounded-2xl bg-sky-700 text-white py-3 px-2 text-center text-sm font-black flex items-center justify-center gap-1.5"
        >
          {niceDay(date)} <ExternalLink className="w-4 h-4" />
        </a>
        <a
          href="https://www.fluence.school/daily"
          target="_blank"
          rel="noopener"
          className="rounded-2xl border border-slate-200 text-slate-700 py-3 px-2 text-center text-sm font-black"
        >
          All days
        </a>
      </div>
    </div>
  );
};
