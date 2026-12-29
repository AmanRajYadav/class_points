import React, { useEffect, useRef, useState } from "react";
import { ChevronRight, Gamepad2 } from "lucide-react";
import { asMyself, untilDone } from "../lib/retry";
import { flushPracticeOutbox, practiceWaitingToday } from "../lib/hub";
import { supabase } from "../lib/supabase";

/**
 * The way from the homework to Math Daily (Aman, 23 Dec 2026: the children
 * send homework every day but do not play, "homework wale section pe reminder
 * aa jaye ki game ko jao khelo").
 *
 * A thin line above the homework until today's game is played. Once the
 * homework has just been sent it is a big card under "received", in view:
 * that is the moment the child is free. After playing it is gone.
 * What was played is read from the day's class points (daily_points.math_daily,
 * at most 100 a day, counted by the database). A round played without internet
 * waits on this phone: it counts as played, and is sent from here too, because
 * a child who is told "played" has no reason to open the game again.
 */
export const openMathDaily = () => {
  window.location.hash = "#/practice";
};

export interface MathDaily {
  /** Today's points; null until known. */
  points: number | null;
  /** Played today, on the server or still waiting on this phone. */
  played: boolean;
}
export const NOT_KNOWN: MathDaily = { points: null, played: false };

export function useMathDaily(studentId: string, today: string, signedIn: boolean, look: number): MathDaily {
  const [points, setPoints] = useState<number | null>(null);
  /** Goes up when a waiting round has gone, to read the points again. */
  const [flushed, setFlushed] = useState(0);
  const [waiting, setWaiting] = useState(() => practiceWaitingToday(studentId));
  useEffect(() => {
    if (practiceWaitingToday(studentId)) setWaiting(true);
    if (!signedIn) return;
    return untilDone(async (wanted) => {
      const { data, error } = await asMyself(() =>
        supabase.from("daily_points").select("math_daily").eq("student_id", studentId).eq("date", today).maybeSingle()
      );
      if (!error && wanted()) {
        setPoints(Number((data as { math_daily?: number } | null)?.math_daily ?? 0));
        // Only now: the round has gone and its points are read, so the reminder does not flash.
        setWaiting(practiceWaitingToday(studentId));
      }
      return !error;
    });
  }, [studentId, today, signedIn, look, flushed]);
  // Once when the screen opens and once when the internet comes back, never in
  // the repeated reading above: a round that arrived but whose answer was lost
  // would be counted again with every try.
  useEffect(() => {
    if (!signedIn) return;
    let wanted = true;
    const flush = () => {
      if (!practiceWaitingToday(studentId)) return;
      void flushPracticeOutbox(studentId).then((n) => wanted && n > 0 && setFlushed((f) => f + 1));
    };
    flush();
    window.addEventListener("online", flush);
    return () => {
      wanted = false;
      window.removeEventListener("online", flush);
    };
  }, [studentId, signedIn]);
  return { points, played: waiting || (points ?? 0) > 0 };
}

export const MathDailyNudge: React.FC<{ today: MathDaily; big: boolean }> = ({ today: { points, played }, big }) => {
  const box = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // After the scanner has closed and the page is back in sight.
    if (!big) return;
    const t = window.setTimeout(() => box.current?.scrollIntoView({ behavior: "smooth", block: "center" }), 400);
    return () => window.clearTimeout(t);
  }, [big]);

  if (played || points === null) return null;
  return (
    <button
      ref={box}
      onClick={openMathDaily}
      data-math-daily={big ? "big" : "todo"}
      className={`w-full text-left flex items-center gap-3 rounded-3xl text-white bg-gradient-to-br from-emerald-500 to-teal-600 shadow-lg shadow-emerald-500/20 cursor-pointer active:scale-[0.99] transition-transform ${big ? "p-5" : "px-4 py-3"}`}
    >
      <Gamepad2 className={`shrink-0 ${big ? "w-9 h-9" : "w-6 h-6"}`} />
      <span className="flex-1 min-w-0">
        <span className={`block font-black leading-tight ${big ? "text-lg" : "text-sm"}`}>
          {big ? "Now play Math Daily!" : "Today's Math Daily is waiting"}
        </span>
        <span className="block text-xs font-semibold text-white/85 leading-snug mt-0.5">
          {big ? "About 3 minutes. " : ""}Up to 100 class points today.
        </span>
      </span>
      <ChevronRight className="w-5 h-5 text-white/80 shrink-0" />
    </button>
  );
};
