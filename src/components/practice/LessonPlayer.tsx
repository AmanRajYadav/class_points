import React, { useCallback, useEffect, useRef, useState } from "react";
import { ArrowRight, Flame, RotateCcw, Sparkles, Volume2, VolumeX, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { Answer, deal, grade, isComplete, ItemView, PlayItem, RightAnswer } from "./ItemViews";
import { MathText } from "./MathText";
import { PracticeItem, TYPE_LABEL } from "../../lib/practice/types";
import { holdReload } from "../../lib/busy";
import { sfx } from "../../lib/sfx";

export interface LessonResult {
  /** Right on the first try. */
  score: number;
  total: number;
  bestStreak: number;
  durationSeconds: number;
  /** Items missed on the first try, for the review on the end screen. */
  missed: PracticeItem[];
}

interface Props {
  title: string;
  subtitle: string;
  items: PracticeItem[];
  muted: boolean;
  onToggleMute: () => void;
  onFinish: (result: LessonResult) => void;
  onQuit: () => void;
  /**
   * Filled in by the player for the phone's Back button: leaves at once
   * before anything is answered, otherwise asks (and Back again closes the
   * question). Returns true if the lesson stays on screen.
   */
  backRef?: React.MutableRefObject<(() => boolean) | null>;
}

/**
 * Plays one lesson (or the daily quiz): one item at a time, Check, then the
 * item's explain line, then Continue. An item missed on the first try comes
 * back once at the end, unscored, so the lesson ends on a right answer.
 * Nothing blocks: no hearts to run out of, no timer.
 */
export function LessonPlayer({ title, subtitle, items, muted, onToggleMute, onFinish, onQuit, backRef }: Props) {
  const [queue, setQueue] = useState<PlayItem[]>(() => items.map((it) => deal(it)));
  const [pos, setPos] = useState(0);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [checked, setChecked] = useState<null | boolean>(null);
  const [streak, setStreak] = useState(0);
  const [confirmQuit, setConfirmQuit] = useState(false);
  const firstTry = useRef(new Map<string, boolean>());
  const best = useRef(0);
  const startedAt = useRef(Date.now());
  const finished = useRef(false);
  // A fast double tap must not check one card twice or skip the next one.
  const checkedAt = useRef(-1);
  const leftAt = useRef(-1);

  // A lesson is only on this screen: a new version of the app waits until it is over.
  useEffect(() => holdReload(), []);

  const play = queue[pos];
  const locked = checked !== null;

  const check = useCallback(
    (given: Answer | null) => {
      if (!play || checked !== null || checkedAt.current === pos) return;
      checkedAt.current = pos;
      const ok = grade(play, given);
      setChecked(ok);
      if (!play.retry) {
        firstTry.current.set(play.item.id, ok);
        const next = ok ? streak + 1 : 0;
        setStreak(next);
        best.current = Math.max(best.current, next);
        if (ok && next > 0 && next % 5 === 0) sfx.streak(next / 5);
        else if (ok) sfx.correct();
        else sfx.wrong();
        if (!ok) setQueue((q) => [...q, deal(play.item, true)]);
      } else if (ok) sfx.correct();
      else sfx.wrong();
      if (navigator.vibrate) navigator.vibrate(ok ? 15 : [30, 40, 30]);
    },
    [play, checked, streak, pos]
  );

  const next = useCallback(() => {
    if (checked === null || leftAt.current === pos) return;
    leftAt.current = pos;
    if (pos + 1 >= queue.length) {
      if (finished.current) return;
      finished.current = true;
      const missed = items.filter((it) => firstTry.current.get(it.id) === false);
      onFinish({
        score: items.length - missed.length,
        total: items.length,
        bestStreak: best.current,
        durationSeconds: Math.round((Date.now() - startedAt.current) / 1000),
        missed,
      });
      return;
    }
    setPos((p) => p + 1);
    setAnswer(null);
    setChecked(null);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, [checked, pos, queue.length, items, onFinish]);

  // Enter goes on to the next question, as the Continue button does (after
  // a fill answer is checked with Enter, say), without moving the focus.
  useEffect(() => {
    if (checked === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Enter" && !e.repeat) {
        e.preventDefault();
        next();
      }
    };
    // Not the same key press that checked the answer.
    const t = window.setTimeout(() => window.addEventListener("keydown", onKey), 150);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener("keydown", onKey);
    };
  }, [checked, next]);

  const onMatchDone = useCallback(
    (mistakes: number) => {
      const a: Answer = { type: "match", mistakes };
      setAnswer(a);
      check(a);
    },
    [check]
  );

  // Read at the moment Back is pressed, so it always sees this render's state.
  const askToLeave = (): boolean => {
    if (confirmQuit) {
      setConfirmQuit(false);
      return true;
    }
    if (pos === 0 && !locked) {
      onQuit();
      return false;
    }
    setConfirmQuit(true);
    return true;
  };
  const askRef = useRef(askToLeave);
  askRef.current = askToLeave;
  const ask = useCallback(() => askRef.current(), []);
  useEffect(() => {
    if (!backRef) return;
    backRef.current = ask;
    return () => {
      if (backRef.current === ask) backRef.current = null;
    };
  }, [backRef, ask]);

  const done = pos + (locked ? 1 : 0);
  const progress = queue.length === 0 ? 0 : done / queue.length;
  const ready = play ? isComplete(play, answer) : false;

  const rightSoFar = [...firstTry.current.values()].filter(Boolean).length;

  if (!play) return null;
  const item = play.item;

  return (
    <div className="space-y-3 pb-56" data-lesson>
      {/* Top bar: quit, progress, streak. */}
      <div className="bg-white rounded-3xl border border-slate-200/60 p-3 flex items-center gap-3">
        <button
          onClick={() => (pos === 0 && !locked ? onQuit() : setConfirmQuit(true))}
          aria-label="Lesson chhodo"
          className="w-10 h-10 rounded-xl bg-slate-50 border border-slate-200 text-slate-500 hover:text-slate-800 flex items-center justify-center active:scale-95 cursor-pointer shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between text-[10px] font-black uppercase tracking-widest text-slate-400 mb-1.5">
            <span className="truncate">{title}</span>
            <span className="shrink-0 ml-2" data-progress={`${done}/${queue.length}`}>
              {Math.min(done + (locked ? 0 : 1), queue.length)} / {queue.length}
            </span>
          </div>
          <div className="w-full bg-slate-100 h-2.5 rounded-full overflow-hidden">
            <motion.div
              className="bg-gradient-to-r from-emerald-400 to-emerald-500 h-full rounded-full"
              initial={false}
              animate={{ width: `${progress * 100}%` }}
              transition={{ duration: 0.35, ease: "easeOut" }}
            />
          </div>
        </div>
        {streak >= 3 ? (
          <span className="flex items-center gap-1 text-amber-600 font-black text-sm shrink-0" title="Streak">
            <Flame className="w-4 h-4" /> {streak}
          </span>
        ) : (
          <span className="text-[11px] font-black text-emerald-600 shrink-0">{rightSoFar} ✓</span>
        )}
        <button
          onClick={onToggleMute}
          aria-label={muted ? "Sound on" : "Sound off"}
          className={`w-10 h-10 rounded-xl border flex items-center justify-center active:scale-95 cursor-pointer shrink-0 ${
            muted ? "bg-slate-50 border-slate-200 text-slate-400" : "bg-indigo-50 border-indigo-100 text-indigo-600"
          }`}
        >
          {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
        </button>
      </div>

      {/* The question. */}
      <AnimatePresence mode="wait">
        <motion.div
          key={play.key}
          initial={{ opacity: 0, x: 24 }}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0, x: -24 }}
          transition={{ duration: 0.2 }}
          className="bg-white rounded-3xl border border-slate-200/60 p-4 sm:p-5 space-y-4"
          data-item-id={item.id}
          data-type={item.type}
          data-retry={play.retry ? "1" : "0"}
        >
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-[10px] font-black uppercase tracking-widest text-indigo-600 bg-indigo-50 border border-indigo-100 px-2 py-1 rounded-lg">
              {TYPE_LABEL[item.type]}
            </span>
            {play.retry && (
              <span className="text-[10px] font-black uppercase tracking-widest text-amber-700 bg-amber-50 border border-amber-200 px-2 py-1 rounded-lg flex items-center gap-1">
                <RotateCcw className="w-3 h-3" /> Ek baar aur
              </span>
            )}
            <span className="text-[10px] font-bold text-slate-400 truncate">{subtitle}</span>
          </div>

          <p className="text-lg sm:text-xl font-extrabold text-slate-900 leading-relaxed break-words">
            <MathText text={item.prompt} />
          </p>

          <ItemView
            key={play.key}
            play={play}
            answer={answer}
            setAnswer={setAnswer}
            locked={locked}
            onMatchDone={onMatchDone}
            onSubmit={() => ready && check(answer)}
          />
        </motion.div>
      </AnimatePresence>

      {/* Check / feedback, pinned above the bottom bar so it never falls below the fold. */}
      <div className="fixed left-0 right-0 bottom-[4.6rem] lg:bottom-4 lg:left-auto lg:right-6 lg:w-[30rem] z-40 px-3">
        <AnimatePresence mode="wait">
          {checked === null ? (
            item.type === "match" ? (
              <motion.p
                key="hint"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                className="text-center text-[11px] font-black uppercase tracking-widest text-slate-400 bg-white/90 backdrop-blur rounded-2xl py-3 border border-slate-200"
              >
                Left card tap karo, phir uski jodi right mein
              </motion.p>
            ) : (
              <motion.button
                key="check"
                data-action="check"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                disabled={!ready}
                onClick={() => check(answer)}
                className="w-full py-4 rounded-2xl font-black text-base uppercase tracking-wider shadow-lg transition-all active:scale-[0.98] cursor-pointer disabled:cursor-not-allowed bg-indigo-600 text-white disabled:bg-slate-200 disabled:text-slate-400 disabled:shadow-none"
              >
                Check
              </motion.button>
            )
          ) : (
            <motion.div
              key="feedback"
              data-feedback={checked ? "correct" : "wrong"}
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              className={`rounded-3xl border-2 p-4 shadow-xl ${
                checked ? "bg-emerald-50 border-emerald-300" : "bg-rose-50 border-rose-300"
              }`}
            >
              <p
                className={`text-sm font-black uppercase tracking-wider flex items-center gap-1.5 ${
                  checked ? "text-emerald-700" : "text-rose-700"
                }`}
              >
                {checked ? <Sparkles className="w-4 h-4" /> : <X className="w-4 h-4" />}
                {checked
                  ? play.retry
                    ? "Ab sahi!"
                    : streak >= 3
                      ? `Sahi! ${streak} lagataar`
                      : "Sahi!"
                  : item.type === "match"
                    ? "Jod diye, par kuch galat taps the"
                    : "Not quite"}
              </p>
              {!checked && item.type !== "match" && item.type !== "order" && (
                <p className="text-sm font-bold text-slate-800 mt-1.5">
                  Sahi answer: <RightAnswer play={play} />
                </p>
              )}
              <p className="text-[13px] font-semibold text-slate-700 mt-1.5 leading-relaxed max-h-36 overflow-y-auto" data-explain>
                <MathText text={item.explain} />
              </p>
              {!checked && !play.retry && (
                <p className="text-[11px] font-bold text-slate-500 mt-1.5">Yeh sawal end mein ek baar aur aayega.</p>
              )}
              <button
                data-action="continue"
                onClick={next}
                className={`mt-3 w-full py-3.5 rounded-2xl font-black text-base uppercase tracking-wider text-white shadow active:scale-[0.98] transition-all cursor-pointer flex items-center justify-center gap-2 ${
                  checked ? "bg-emerald-600 hover:bg-emerald-700" : "bg-rose-500 hover:bg-rose-600"
                }`}
              >
                {pos + 1 >= queue.length ? "Result dekho" : "Continue"} <ArrowRight className="w-4 h-4" />
              </button>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {confirmQuit && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-end sm:items-center justify-center p-3" onClick={() => setConfirmQuit(false)}>
          <div className="bg-white rounded-3xl p-5 w-full max-w-sm shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <p className="text-base font-black text-slate-900">Lesson beech mein chhodna hai?</p>
            <p className="text-xs font-semibold text-slate-500 mt-1">Is lesson ka XP nahi milega. Baad mein shuru se kar sakte ho.</p>
            <div className="flex gap-2 mt-4">
              <button
                onClick={() => setConfirmQuit(false)}
                className="flex-1 py-3 rounded-2xl bg-indigo-600 text-white font-black text-sm cursor-pointer active:scale-95"
              >
                Jaari rakho
              </button>
              <button
                data-action="quit"
                onClick={onQuit}
                className="px-5 py-3 rounded-2xl bg-slate-100 text-slate-600 font-black text-sm cursor-pointer active:scale-95"
              >
                Chhodo
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
