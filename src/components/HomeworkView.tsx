import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { CalendarDays, Camera, Check, Clock, FileText, Loader2, ScanLine, Sparkles, Upload, X } from "lucide-react";
import { holdReload, holdWhileChoosing } from "../lib/busy";
import { istDate, useIstClock } from "../lib/clock";
import { subscribeToTables } from "../lib/db";
import { asMyself, callRpc, friendlyError, NO_SIGN_IN_YET, untilDone } from "../lib/retry";
import { countPages } from "../lib/scanDraft";
import { HOMEWORK_STREAK, PER_QUESTION_FROM, POINTS_PER_QUESTION, POINT_VALUES } from "../lib/storage";
import { supabase } from "../lib/supabase";
import { uploadFiles } from "../lib/upload";
import { DailyPoint, Student } from "../types";
import { FeedbackCard, FeedbackSheet, type Feedback, niceMarks, phaseOf, scoreLine, startCheck } from "./HomeworkFeedback";
import { DailySolutionsLink, HomeworkSolutions } from "./HomeworkSolutions";
import { HomeworkWall } from "./HomeworkWall";
import { type MathDaily, MathDailyNudge, NOT_KNOWN, openMathDaily, useMathDaily } from "./MathDailyNudge";
import { MathText } from "./MathText";
import { Scanner } from "./Scanner";

/**
 * Homework: a student scans it here, and the homework point marks itself.
 *
 * One screen for both sides. A signed-in student sees their own questions for
 * the day, a "Scan homework" button and their last week. Staff see the whole
 * class for one homework date: who sent, who did not, a tap to open the pages,
 * the AI's reading, accept or send back, and a scan button to put in homework
 * that reached them on WhatsApp.
 *
 * The rule (decided in the database, see supabase/16 to 19, never here):
 * homework is named by its date; it is on time on that date or before 4:30 pm the
 * next day. On time earns the point at once, and every third on-time day in a
 * row earns 200 more. Later is kept as "late" for Sir to accept. A homework
 * sent back loses the point.
 *
 * All text on these screens is English (Aman, 20 Nov 2026).
 */

type Status = "accepted" | "late" | "rejected";

interface Submission {
  id: string;
  student_id: string;
  hw_date: string;
  files: string[];
  submitted_at: string;
  ai_checked_at?: string | null;
  status: Status;
  note: string | null;
  ai: {
    feedback?: Feedback;
    maths?: { total: number; right: number };
    science?: { total: number; right: number; marks?: number; of?: number };
    summary?: string;
    needs_review?: boolean;
    other_homework?: boolean;
    reason?: string;
    for_teacher?: string;
    error?: string;
    attempted?: number;
    right?: number;
    total?: number;
    questions?: { n: number; verdict: string; mistake?: string; note?: string; cause?: string; partly_right?: boolean; marks_got?: number; marks_of?: number }[];
  } | null;
}

interface Props {
  students: Student[];
  points: Record<string, DailyPoint>;
  studentId: string | null;
  canTeach: boolean;
  /** Signed in, but not known yet as whom. */
  checking: boolean;
  /** The sign-in works right now, and is not only remembered. */
  signedIn: boolean;
  onUnlockRequest: () => void;
  /** Points may have changed: refresh the board. */
  onChanged: () => void;
}

const BUCKET = "homework";
const MAX_PAGES = 20;

const niceDate = (iso: string): string =>
  new Date(iso + "T00:00:00").toLocaleDateString("en-IN", { day: "numeric", month: "short", weekday: "short" });
const niceTime = (iso: string): string =>
  new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** What the AI's reading says, in a few English words. */
const aiLine = (ai: Submission["ai"]): string => {
  if (!ai) return "";
  if (ai.error) return "AI check failed";
  if (ai.other_homework) return "Another day's homework";
  if (typeof ai.attempted === "number" && ai.total) return `${ai.attempted}/${ai.total} done, ${ai.right ?? 0} right`;
  return ai.needs_review ? "Needs a look" : "Pages look fine";
};

/** Puts the files in the student's folder for that date and returns their paths. */
const uploadPages = (
  studentId: string,
  hwDate: string,
  files: File[],
  onStep: (text: string) => void
): Promise<string[]> =>
  uploadFiles(files, {
    bucket: BUCKET,
    folder: `${studentId}/${hwDate}`,
    maxPdfMb: 8,
    maxSide: 1500,
    quality: 0.7,
    onStep,
  });

const STATUS_STYLE: Record<Status, string> = {
  accepted: "bg-emerald-50 text-emerald-700 border-emerald-200",
  late: "bg-amber-50 text-amber-700 border-amber-200",
  rejected: "bg-rose-50 text-rose-700 border-rose-200",
};
const STATUS_LABEL: Record<Status, string> = { accepted: "On time", late: "Late", rejected: "Sent back" };

const Pill: React.FC<{ status: Status }> = ({ status }) => (
  <span className={`text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full border whitespace-nowrap ${STATUS_STYLE[status]}`}>
    {STATUS_LABEL[status]}
  </span>
);

/**
 * Every page of one homework, one under the other, inside the app.
 *
 * The first version opened each page in a new tab. A phone allows one new tab
 * per tap and silently blocks the rest, so four pages looked like one
 * (Aman, 21 Nov 2026). Nothing leaves the app now.
 */
const PagesViewer: React.FC<{ paths: string[]; onClose: () => void }> = ({ paths, onClose }) => {
  const [urls, setUrls] = useState<(string | null)[] | null>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const { data } = await supabase.storage.from(BUCKET).createSignedUrls(paths, 3600);
      if (alive) setUrls(paths.map((_, i) => data?.[i]?.signedUrl ?? null));
    })();
    return () => {
      alive = false;
    };
  }, [paths]);

  return (
    <div className="fixed inset-0 z-[80] bg-slate-900 flex flex-col" role="dialog" aria-label="Homework pages">
      <div
        className="flex items-center justify-between gap-3 px-3 pb-2 text-white"
        style={{ paddingTop: "calc(env(safe-area-inset-top, 0px) + 8px)" }}
      >
        <p className="text-sm font-black pl-1">{paths.length} page{paths.length > 1 ? "s" : ""}</p>
        <button onClick={onClose} className="flex items-center gap-1.5 text-sm font-black px-4 h-11 rounded-full bg-white/15 cursor-pointer">
          <X className="w-4 h-4" /> Close
        </button>
      </div>
      <div className="flex-1 overflow-y-auto px-3 space-y-4" style={{ paddingBottom: "calc(env(safe-area-inset-bottom, 0px) + 16px)" }}>
        {!urls && (
          <div className="py-20 flex justify-center"><Loader2 className="w-7 h-7 animate-spin text-white/70" /></div>
        )}
        {urls?.map((url, i) => (
          <div key={paths[i]} className="max-w-2xl mx-auto">
            <p className="text-[11px] font-black text-white/60 mb-1">Page {i + 1} of {paths.length}</p>
            {!url ? (
              <p className="rounded-xl bg-white/10 text-white/70 text-sm font-bold p-4">This page could not be opened.</p>
            ) : paths[i].toLowerCase().endsWith(".pdf") ? (
              <a href={url} target="_blank" rel="noopener" className="flex items-center gap-2 rounded-xl bg-white text-slate-900 text-sm font-black p-4">
                <FileText className="w-5 h-5" /> Open the PDF
              </a>
            ) : (
              <img src={url} alt={`Page ${i + 1}`} className="w-full rounded-xl bg-white" />
            )}
          </div>
        ))}
      </div>
    </div>
  );
};

function openFiles(paths: string[]) {
  if (!paths.length) return;
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  root.render(
    <PagesViewer
      paths={paths}
      onClose={() => {
        root.unmount();
        host.remove();
      }}
    />
  );
}

// ---------------------------------------------------------------------------
// Student
// ---------------------------------------------------------------------------
interface Task {
  title: string;
  questions: string[];
  science?: string[];
  /** The daily task (every student, unless the day names who it is for). */
  daily?: string[] | null;
  /** Daily task item numbers (1-based) that are also in this student's
   *  homework today: Sir's rule (15 Dec) is to do only the homework part. */
  in_homework?: number[];
}

// ---------------------------------------------------------------------------
// Daily task: its own card below the homework, its own pages (Sarkanda, 13
// and 14 Dec: "app mein ek section aayega homework ke neeche yeh daily task
// wala"). Everyone does it (15 Dec). Where an item is also in the student's
// homework, the student does it only in the homework. Sent pages go to daily_task_submissions through
// submit_daily_task (supabase/26), in the student's own homework folder under
// daily-<date>/. No points yet.
// ---------------------------------------------------------------------------
interface DailySent {
  id: string;
  task_date: string;
  files: string[];
  submitted_at: string;
  on_time: boolean;
  /** Written by check-daily-task (supabase/31). It gives no points. */
  ai?: DailyReading | null;
}

type DailyStatus = "right" | "partly" | "wrong" | "not_done" | "unclear";
interface DailyReading {
  error?: string;
  items?: { n: number; status: DailyStatus; note?: string }[];
  total?: number;
  done?: number;
  right?: number;
  unrelated?: boolean;
}
const DAILY_STATUS: Record<DailyStatus, { label: string; tone: string }> = {
  right: { label: "Correct", tone: "text-emerald-700 bg-emerald-50 border-emerald-200" },
  partly: { label: "Partly correct", tone: "text-amber-700 bg-amber-50 border-amber-200" },
  wrong: { label: "Not correct yet", tone: "text-rose-700 bg-rose-50 border-rose-200" },
  not_done: { label: "Left out", tone: "text-slate-600 bg-slate-50 border-slate-200" },
  unclear: { label: "Could not read it clearly", tone: "text-slate-600 bg-slate-50 border-slate-200" },
};
const isMathDaily = (q: string) => /math daily/i.test(q);
/** The check exists only once supabase/31 is in the database (it adds `ai`).
 *  Until then nothing about checking is shown, and nothing is asked of it. */
const canCheck = (row: DailySent | null | undefined): boolean => Boolean(row && "ai" in row);
const checkDaily = (id: string): Promise<boolean> =>
  supabase.functions
    .invoke("check-daily-task", { body: { submission_id: id } })
    .then(({ error }) => !error)
    .catch(() => false);

const DailyTaskCard: React.FC<{
  studentId: string;
  date: string;
  items: string[];
  inHomework?: number[];
  signedIn: boolean;
  /** Today's Math Daily, when this is today's task. */
  mathDaily: MathDaily;
}> = ({ studentId, date, items, inHomework = [], signedIn, mathDaily }) => {
  /** The day being scanned. Fixed while the scanner is open, whatever the clock does. */
  const [scanDay, setScanDay] = useState<string | null>(null);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [sent, setSent] = useState<DailySent | null>(null);
  const sending = useRef(false);
  const [look, setLook] = useState(0);
  /** The days whose pages are being checked now. */
  const [checkingDays, setCheckingDays] = useState<string[]>([]);
  const checking = checkingDays.includes(date);
  const [noCheck, setNoCheck] = useState(false);
  /** The day on the screen now: a check may end after the student has moved on. */
  const shown = useRef(date);
  shown.current = date;

  useEffect(() => {
    setSent(null);
    setNoCheck(false);
    setMessage(null);
  }, [studentId, date]);

  const runCheck = async (id: string, day: string) => {
    setCheckingDays((d) => [...d, day]);
    setNoCheck(false);
    const ok = await checkDaily(id);
    setCheckingDays((d) => d.filter((x) => x !== day));
    if (shown.current !== day) return;
    if (ok) setLook((n) => n + 1);
    else setNoCheck(true);
  };

  useEffect(() => {
    if (!signedIn) return;
    return untilDone(async (wanted) => {
      const { data, error } = await asMyself(() =>
        supabase.from("daily_task_submissions").select("*").eq("student_id", studentId).eq("task_date", date).maybeSingle()
      );
      if (!error && wanted()) setSent((data as DailySent | null) ?? null);
      return !error;
    });
  }, [studentId, date, signedIn, look]);
  const reading = sent?.ai && !sent.ai.error ? sent.ai : null;
  const mayCheck = canCheck(sent) && items.some((q) => !isMathDaily(q));

  const send = async (files: File[], day: string): Promise<boolean> => {
    if (files.length === 0 || sending.current) return false;
    if (sent && sent.task_date === day && !window.confirm(`You have already sent the daily task of ${niceDate(day)}.\n\nSend it again and replace those pages?`)) return false;
    sending.current = true;
    const letGo = holdReload();
    setMessage(null);
    try {
      const paths = await uploadFiles(files, {
        bucket: BUCKET,
        folder: `${studentId}/daily-${day}`,
        maxPdfMb: 8,
        maxSide: 1500,
        quality: 0.7,
        onStep: setBusy,
      });
      setBusy("Sending to Sir…");
      const row = await callRpc<DailySent>("submit_daily_task", { p_task_date: day, p_files: paths });
      if (shown.current === day) setSent(row);
      // Not awaited: the pages are safe already, and the reading takes up to a minute.
      if (canCheck(row) && items.some((q) => !isMathDaily(q))) void runCheck(row.id, day);
      setMessage({
        ok: true,
        text: `Daily task of ${niceDate(day)} received (${files.length} ${files.length > 1 ? "pages" : "page"}).${
          row.on_time ? "" : " It came after 4:30 pm of the next day, so it is late."
        }`,
      });
      return true;
    } catch (e) {
      const text = friendlyError(e);
      setMessage({ ok: false, text });
      if (scanDay) window.alert(`Not sent yet. ${text}`);
      return false;
    } finally {
      sending.current = false;
      letGo();
      setBusy("");
    }
  };

  return (
    <div className="bg-white rounded-3xl border border-sky-200 p-4 space-y-3" data-daily-task>
      <Scanner
        open={scanDay !== null}
        title={scanDay ? `Daily task · ${niceDate(scanDay)}` : ""}
        max={MAX_PAGES}
        draftKey={scanDay ? `${studentId}/daily-${scanDay}` : undefined}
        progress={busy}
        onClose={() => setScanDay(null)}
        onDone={(files) => (scanDay ? send(files, scanDay) : false)}
      />
      <div>
        <h2 className="text-lg font-black text-slate-900 leading-tight">Daily task</h2>
        <p className="text-xs text-slate-400 font-semibold mt-0.5">
          Everyone does the daily task, as well as the homework. If a question is also in today's homework, do it
          only in the homework. Send the daily task pages here, not with the homework.
        </p>
      </div>
      <ol className="list-decimal pl-5 space-y-1.5 text-[13px] leading-snug text-slate-700 font-medium rounded-2xl bg-sky-50/70 border border-sky-100 py-3 pr-3">
        {items.map((q, i) =>
          inHomework.includes(i + 1) ? (
            <li key={i} className="text-slate-400">
              <span className="line-through"><MathText text={q} /></span>
              <span className="ml-1.5 inline-block text-[10px] font-black uppercase tracking-wider text-amber-700 bg-amber-50 border border-amber-200 rounded-full px-2 py-0.5 no-underline">
                In today's homework, do it there
              </span>
            </li>
          ) : isMathDaily(q) ? (
            <li key={i}>
              {q}{" "}
              {mathDaily.played ? (
                <span data-daily-item={i + 1} className="inline-block text-[10px] font-black uppercase tracking-wider rounded-full border px-2 py-0.5 text-emerald-700 bg-emerald-50 border-emerald-200">Done</span>
              ) : mathDaily.points === null ? null : (
                <button data-daily-item={i + 1} onClick={openMathDaily} className="text-[11px] font-black rounded-full px-3 py-1 text-white bg-emerald-600 cursor-pointer">Play now</button>
              )}
            </li>
          ) : (
            <li key={i}>
              <MathText text={q} />
              {(() => {
                const r = reading?.items?.find((x) => x.n === i + 1);
                if (!r) return null;
                const st = DAILY_STATUS[r.status] ?? DAILY_STATUS.unclear;
                return (
                  <span className="block mt-1" data-daily-item={i + 1}>
                    <span className={`inline-block text-[10px] font-black uppercase tracking-wider rounded-full border px-2 py-0.5 ${st.tone}`}>{st.label}</span>
                    {r.note && <span className="block text-[12px] text-slate-600 mt-0.5"><MathText text={r.note} /></span>}
                  </span>
                );
              })()}
            </li>
          )
        )}
      </ol>
      {sent && (
        <p className="text-xs font-semibold text-slate-600 rounded-2xl bg-slate-50 border border-slate-200 px-3 py-2">
          Sent ({sent.files.length} page{sent.files.length > 1 ? "s" : ""}, {niceTime(sent.submitted_at)})
          {sent.on_time ? "." : ", late."} Sending again replaces it.
          {reading && !checking && (
            <span className="block mt-1 font-black text-slate-800" data-daily-score>
              {reading.unrelated ? "These pages look like something else. Check them and send again." : `Checked: ${reading.right ?? 0} of ${reading.total ?? 0} correct`}
            </span>
          )}
        </p>
      )}
      {checking && (
        <p className="flex items-center gap-2 text-xs font-bold text-sky-700" data-daily-checking>
          <Loader2 className="w-4 h-4 animate-spin" /> Checking your pages. It takes up to a minute.
        </p>
      )}
      {sent && mayCheck && !reading && !checking && (
        <button onClick={() => void runCheck(sent.id, date)} className="w-full rounded-2xl border border-sky-200 bg-sky-50 py-2.5 text-xs font-black text-sky-700 cursor-pointer" data-daily-check>
          {noCheck || sent.ai?.error ? "The check could not run. Try again" : "Check my daily task"}
        </button>
      )}
      <button
        onClick={() => setScanDay(date)}
        disabled={Boolean(busy)}
        className="w-full rounded-2xl bg-sky-700 text-white py-4 flex flex-col items-center gap-1 cursor-pointer active:scale-[0.99] transition-transform disabled:opacity-60"
      >
        {busy ? <Loader2 className="w-6 h-6 animate-spin" /> : <ScanLine className="w-6 h-6" />}
        <span className="text-sm font-black">{busy || `Scan daily task of ${niceDate(date)}`}</span>
      </button>
      {message && (
        <p className={`text-sm font-bold rounded-2xl px-3 py-2.5 ${message.ok ? "bg-emerald-50 text-emerald-700" : "bg-rose-50 text-rose-700"}`}>
          {message.text}
        </p>
      )}
    </div>
  );
};

const StudentSide: React.FC<{ studentId: string; signedIn: boolean; onChanged: () => void }> = ({
  studentId,
  signedIn,
  onChanged,
}) => {
  const { today, yesterday, stillOpen } = useIstClock();
  /** The day the student tapped. Forgotten once it is neither today nor yesterday. */
  const [picked, setPicked] = useState<string | null>(null);
  /** An earlier day, opened only to read it and its solutions. Nothing is sent from there. */
  const [older, setOlder] = useState<string | null>(null);
  const [showDays, setShowDays] = useState(false);
  /** Every date that had homework for this student, newest first. */
  const [days, setDays] = useState<string[]>([]);
  /** Questions by date. `null` means none were set; missing means not read yet. */
  const [tasks, setTasks] = useState<Record<string, Task | null>>({});
  /** The day being scanned. Fixed while the scanner is open, whatever the clock does. */
  const [scanDate, setScanDate] = useState<string | null>(null);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  /** Null until read for the first time. */
  const [mine, setMine] = useState<Submission[] | null>(null);
  const input = useRef<HTMLInputElement>(null);
  /** The day the file chooser was opened for. */
  const choosingFor = useRef("");
  const sending = useRef(false);
  /** A past day's feedback, opened from "Your last days". */
  const [feedbackOf, setFeedbackOf] = useState<Submission | null>(null);
  /** Homework went a moment ago: the reminder to play Math Daily grows. */
  const [justSent, setJustSent] = useState(false);

  /** Goes up when the screen should be read again. */
  const [look, setLook] = useState(0);
  const lookAgain = useCallback(() => setLook((n) => n + 1), []);
  const mathDaily = useMathDaily(studentId, today, signedIn, look);
  /** Then it stands under "received", which must stay in sight: it may say late. */
  const afterSending = justSent && Boolean(message?.ok) && !mathDaily.played && mathDaily.points !== null;

  // Whenever the app comes back: Sir may have accepted or sent back a homework
  // since, put one in for this student, or added today's questions.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") lookAgain();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", lookAgain);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", lookAgain);
    };
  }, [lookAgain]);

  // Both readings below are repeated until they work, and only with a working
  // sign-in: without one the server says "nothing", and that is not an answer.
  useEffect(() => {
    if (!signedIn) return;
    return untilDone(async (wanted) => {
      const { data, error } = await asMyself(() =>
        supabase
          .from("homework_submissions")
          .select("*")
          .eq("student_id", studentId)
          .order("hw_date", { ascending: false })
      );
      if (!error && wanted()) setMine((data as Submission[]) ?? []);
      return !error;
    });
  }, [studentId, signedIn, today, look]);

  // Sir sent these back and asked for them again. The server takes a homework
  // for a week, but only today and yesterday could be chosen here, so there was
  // no way to do what his message said.
  const sentBack = (mine ?? [])
    .filter((s) => s.status === "rejected" && s.hw_date < yesterday && s.hw_date >= istDate(-7))
    .map((s) => s.hw_date);
  const dates = [...new Set([today, yesterday, ...sentBack, ...(older ? [older] : [])])].join();

  // Any day's homework, not only the last two (Aman, 22 Dec 2026).
  useEffect(() => {
    if (!signedIn) return;
    return untilDone(async (wanted) => {
      const { data, error } = await asMyself(() => supabase.rpc("my_homework_days"));
      if (!error && wanted()) setDays(((data ?? []) as { hw_date: string }[]).map((d) => d.hw_date));
      return !error;
    });
  }, [studentId, signedIn, today]);
  const olderDays = days.filter((d) => d < yesterday);

  useEffect(() => {
    if (!signedIn) return;
    const stops = dates.split(",").map((date) =>
      untilDone(async (wanted) => {
        const { data, error } = await asMyself(() => supabase.rpc("my_homework", { p_hw_date: date }));
        if (!error && wanted()) setTasks((old) => ({ ...old, [date]: (data as Task | null) ?? null }));
        return !error;
      })
    );
    return () => stops.forEach((stop) => stop());
  }, [dates, studentId, signedIn, look]);

  /** Sent, and not sent back by Sir. */
  const isDone = (date: string) => (mine ?? []).some((s) => s.hw_date === date && s.status !== "rejected");

  // Until 4:30 pm yesterday's homework still counts, and is what most are sending.
  // Not if it has already gone, though: choosing it anyway made the next scan
  // replace yesterday's pages with today's, and today's earned nothing. Nor if
  // there was none yesterday and there is one today.
  const noneYesterday = tasks[yesterday] === null && Boolean(tasks[today]);
  const suggested = stillOpen && !isDone(yesterday) && !noneYesterday ? yesterday : today;
  const sendDates = [today, yesterday, ...sentBack];
  const hwDate = older ?? (picked !== null && sendDates.includes(picked) ? picked : suggested);

  /** Pages scanned for this day that never went. */
  const [unsent, setUnsent] = useState(0);
  useEffect(() => {
    if (scanDate !== null) return;
    let alive = true;
    void countPages(`${studentId}/${hwDate}`).then((n) => alive && setUnsent(n));
    return () => {
      alive = false;
    };
  }, [studentId, hwDate, scanDate]);

  const task = tasks[hwDate] ?? null;
  const recent = (mine ?? []).filter((s) => s.hw_date >= istDate(-10));
  const sent = mine?.find((s) => s.hw_date === hwDate);
  /** Whose feedback the card shows: the chosen day's homework, else the one
   *  sent last (after sending yesterday's, the screen moves on to today, and
   *  the feedback must stay in sight). Only for the last two days. */
  const focus =
    sent ??
    (older ? undefined : [...(mine ?? [])]
      .filter((s) => Date.now() - new Date(s.submitted_at).getTime() < 2 * 86400000)
      .sort((a, b) => b.submitted_at.localeCompare(a.submitted_at))[0]);

  /** Sending a second time replaces the first, which is easy to do by mistake
   *  on the wrong day. */
  const mayReplace = (date: string): boolean => {
    if (mine === null) {
      return window.confirm(
        `Is this the homework of ${niceDate(date)}?\n\nWe could not check yet what you have already sent. If that day's homework has gone already, these pages will replace it. For another day, press Cancel and choose that day first.`
      );
    }
    return (
      !isDone(date) ||
      window.confirm(
        `You have already sent the homework of ${niceDate(date)}.\n\nSend it again and replace those pages? If these pages are for another day, press Cancel and choose that day first.`
      )
    );
  };

  const choose = (date: string) => {
    setOlder(null);
    setPicked(date);
    lookAgain();
  };

  const send = async (files: File[], date: string): Promise<boolean> => {
    if (files.length === 0 || sending.current) return false;
    sending.current = true;
    const letGo = holdReload();
    setMessage(null);
    try {
      const paths = await uploadPages(studentId, date, files, setBusy);
      setBusy("Sending to Sir…");
      const row = await callRpc<Submission>("submit_homework", { p_hw_date: date, p_files: paths });
      // First review by the AI. Not awaited: the point never waits for it.
      // When it is done the screen reads the row again, and the feedback card
      // asks for the explanations.
      void startCheck(row).then(lookAgain);
      const received = `Homework of ${niceDate(date)} received (${files.length} ${files.length > 1 ? "pages" : "page"}).`;
      setMessage(
        row.status === "accepted"
          ? {
              ok: true,
              text:
                date >= PER_QUESTION_FROM
                  ? `${received} Your points are set in about a minute: ${POINTS_PER_QUESTION} for every question you tried, right or wrong. ${HOMEWORK_STREAK.days} homeworks in a row = +${HOMEWORK_STREAK.bonus} more.`
                  : `${received} +${POINT_VALUES.homework} points. ${HOMEWORK_STREAK.days} homeworks in a row = +${HOMEWORK_STREAK.bonus} more.`,
            }
          : {
              ok: true,
              text: `${received} It came after 4:30 pm of the next day, so it is late. A late homework gets points only if Sir accepts it.`,
            }
      );
      setPicked(null);
      setJustSent(true);
      // At once. Until the list had been read again, the button still offered
      // the day just sent, and the next pages replaced it.
      setMine(
        (old) =>
          old &&
          [row, ...old.filter((s) => s.hw_date !== row.hw_date)].sort((a, b) => b.hw_date.localeCompare(a.hw_date))
      );
      lookAgain();
      onChanged();
      return true;
    } catch (e) {
      const text = friendlyError(e);
      setMessage({ ok: false, text });
      // The scanner covers the page, so say it there too; the scanned pages are kept.
      if (scanDate) window.alert(`Not sent yet. ${text}`);
      return false;
    } finally {
      sending.current = false;
      letGo();
      setBusy("");
    }
  };

  return (
    <div className="space-y-4">
      <Scanner
        open={scanDate !== null}
        title={scanDate ? `Homework · ${niceDate(scanDate)}` : ""}
        max={MAX_PAGES}
        draftKey={scanDate ? `${studentId}/${scanDate}` : undefined}
        progress={busy}
        onClose={() => setScanDate(null)}
        onDone={(files) => (scanDate ? send(files, scanDate) : false)}
      />

      {!afterSending && <MathDailyNudge today={mathDaily} big={false} />}

      <div className="bg-white rounded-3xl border border-slate-200/80 p-4 space-y-4">
        <div>
          <h2 className="text-xl font-black text-slate-900 leading-tight">Homework</h2>
          <p className="text-xs text-slate-400 font-semibold mt-0.5">
            Scan your notebook pages and send. On time = by 4:30 pm the next day. {HOMEWORK_STREAK.days} homeworks in a row = +{HOMEWORK_STREAK.bonus}.
          </p>
        </div>

        <div className="grid grid-cols-2 gap-2">
          {[today, yesterday].map((d) => (
            <button
              key={d}
              onClick={() => choose(d)}
              disabled={Boolean(busy)}
              className={`rounded-2xl border px-3 py-2.5 text-left cursor-pointer transition-colors ${
                hwDate === d ? "border-indigo-400 bg-indigo-50" : "border-slate-200 bg-white"
              }`}
            >
              <p className="text-[10px] font-black uppercase tracking-wider text-slate-400">
                {d === today ? "Today's homework" : stillOpen ? "Yesterday's (till 4:30 pm)" : "Yesterday's (late)"}
              </p>
              <p className="font-black text-slate-800 text-sm">
                {niceDate(d)}
                {isDone(d) && <span className="ml-1.5 text-emerald-600">✓ Sent</span>}
              </p>
            </button>
          ))}
          {sentBack.map((d) => (
            <button
              key={d}
              onClick={() => choose(d)}
              disabled={Boolean(busy)}
              className={`col-span-2 rounded-2xl border px-3 py-2.5 text-left cursor-pointer transition-colors ${
                hwDate === d ? "border-rose-400 bg-rose-50" : "border-rose-200 bg-white"
              }`}
            >
              <p className="text-[10px] font-black uppercase tracking-wider text-rose-600">Sent back by Sir: send it again</p>
              <p className="font-black text-slate-800 text-sm">{niceDate(d)}</p>
            </button>
          ))}
        </div>

        {olderDays.length > 0 && (
          <div>
            <button
              onClick={() => setShowDays((v) => !v)}
              aria-expanded={showDays}
              className={`w-full rounded-2xl border px-3 py-2.5 flex items-center gap-2 text-left cursor-pointer ${
                older ? "border-indigo-400 bg-indigo-50" : "border-slate-200 bg-white"
              }`}
            >
              <CalendarDays className="w-5 h-5 text-slate-400 shrink-0" />
              <span className="flex-1 font-black text-slate-800 text-sm">
                {older ? niceDate(older) : "Earlier homework"}
                <span className="block text-[11px] font-semibold text-slate-400">
                  {older ? "Tap to choose another day" : `${olderDays.length} days, with solutions`}
                </span>
              </span>
            </button>
            {showDays && (
              <div className="grid grid-cols-3 gap-1.5 mt-2 max-h-64 overflow-y-auto" data-older-days>
                {olderDays.map((d) => (
                  <button
                    key={d}
                    onClick={() => {
                      setOlder(d);
                      setShowDays(false);
                      setMessage(null);
                    }}
                    disabled={Boolean(busy)}
                    className={`rounded-xl border px-2 py-2 text-xs font-black cursor-pointer ${
                      older === d ? "border-indigo-400 bg-indigo-50 text-indigo-700" : "border-slate-200 text-slate-700"
                    }`}
                  >
                    {niceDate(d)}
                    {isDone(d) && <span className="text-emerald-600"> ✓</span>}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {older && tasks[older] === undefined && signedIn && (
          <Loader2 className="w-5 h-5 mx-auto text-indigo-400 animate-spin" />
        )}

        {task && (
          <div className="rounded-2xl bg-amber-50/60 border border-amber-100 px-3 py-3 space-y-3">
            <div>
              <p className="text-[10px] font-black uppercase tracking-wider text-amber-700 mb-1.5">
                {task.title || "Homework"} · Maths · {task.questions.length} questions
              </p>
              <ol className="list-decimal pl-5 space-y-1.5 text-[13px] leading-snug text-slate-700 font-medium">
                {task.questions.map((q, i) => (
                  <li key={i}><MathText text={q} /></li>
                ))}
              </ol>
            </div>
            {task.science && task.science.length > 0 && (
              <div className="pt-2 border-t border-amber-100">
                <p className="text-[10px] font-black uppercase tracking-wider text-emerald-700 mb-1.5">
                  Science · {task.science.length} questions
                </p>
                <ol className="list-decimal pl-5 space-y-1.5 text-[13px] leading-snug text-slate-700 font-medium">
                  {task.science.map((q, i) => (
                    <li key={i}><MathText text={q} /></li>
                  ))}
                </ol>
              </div>
            )}
            {!older && task.science && task.science.length > 0 && (
              <p className="text-[11px] font-semibold text-slate-500">
                One PDF: write the heading Maths and do the maths questions, then the heading Science and do the science questions. Scan all pages and send once.
              </p>
            )}
          </div>
        )}

        {task && (
          <HomeworkSolutions
            date={hwDate}
            maths={task.questions}
            science={task.science ?? []}
            signedIn={signedIn}
          />
        )}

        {sent && (
          <div className="flex items-center justify-between gap-2 rounded-2xl bg-slate-50 border border-slate-200 px-3 py-2">
            <p className="text-xs font-semibold text-slate-600">
              You already sent this day's homework ({sent.files.length} page{sent.files.length > 1 ? "s" : ""}).{" "}
              {older ? "" : "Sending again replaces it."}
            </p>
            <Pill status={sent.status} />
          </div>
        )}

        {focus && (
          <FeedbackCard
            row={focus}
            label={`Your feedback · ${niceDate(focus.hw_date)}`}
            title={`Homework · ${niceDate(focus.hw_date)}`}
            onRefresh={lookAgain}
          />
        )}

        {!signedIn && (
          <p className="text-xs font-bold text-amber-800 bg-amber-50 border border-amber-200 rounded-2xl px-3 py-2.5">
            {NO_SIGN_IN_YET} You can scan your pages meanwhile.
          </p>
        )}

        {!older && unsent > 0 && (
          <p className="text-xs font-bold text-amber-800 bg-amber-50 border border-amber-200 rounded-2xl px-3 py-2.5">
            {unsent} scanned page{unsent > 1 ? "s" : ""} of this day {unsent > 1 ? "are" : "is"} waiting and not sent yet. Tap the button below to finish.
          </p>
        )}

        {older && (
          <button
            onClick={() => choose(suggested)}
            className="w-full rounded-2xl border border-slate-300 py-3 text-sm font-black text-slate-700 cursor-pointer"
          >
            Back to today
          </button>
        )}
        {!older && (
        <button
          onClick={() => mayReplace(hwDate) && setScanDate(hwDate)}
          disabled={Boolean(busy)}
          className="w-full rounded-2xl bg-slate-900 text-white py-5 flex flex-col items-center gap-1 cursor-pointer active:scale-[0.99] transition-transform disabled:opacity-60"
        >
          {busy ? <Loader2 className="w-7 h-7 animate-spin" /> : <ScanLine className="w-7 h-7" />}
          <span className="text-base font-black">{busy || `Scan homework of ${niceDate(hwDate)}`}</span>
          {!busy && <span className="text-[11px] font-semibold text-slate-300">Camera opens · one tap for each page · then Done</span>}
        </button>
        )}

        <input
          ref={input}
          type="file"
          accept="image/*,application/pdf"
          multiple
          className="hidden"
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            // Cleared at once, so choosing the same file again still counts.
            e.target.value = "";
            const date = choosingFor.current || hwDate;
            if (files.length > MAX_PAGES) {
              setMessage({ ok: false, text: `At most ${MAX_PAGES} pages can be sent. You chose ${files.length}. Choose again, or put them in one PDF.` });
            } else if (files.length > 0 && mayReplace(date)) {
              // Asked here, not before choosing: after a few seconds on a
              // question, Chrome no longer opens the chooser at all.
              void send(files, date);
            }
          }}
        />
        {!older && (
        <button
          onClick={() => {
            choosingFor.current = hwDate;
            holdWhileChoosing(input.current);
          }}
          disabled={Boolean(busy)}
          className="w-full text-xs font-bold text-slate-400 underline underline-offset-2 cursor-pointer"
        >
          Already have a PDF or photos? Choose them here
        </button>
        )}

        {message && (
          <p className={`text-sm font-bold rounded-2xl px-3 py-2.5 ${message.ok ? "bg-emerald-50 text-emerald-700" : "bg-rose-50 text-rose-700"}`}>
            {message.text}
          </p>
        )}
        {afterSending && <MathDailyNudge today={mathDaily} big />}
      </div>

      <DailySolutionsLink />

      {!older && task?.daily && task.daily.length > 0 && (
        <DailyTaskCard
          studentId={studentId}
          date={hwDate}
          items={task.daily}
          inHomework={task.in_homework}
          signedIn={signedIn}
          mathDaily={hwDate === today ? mathDaily : NOT_KNOWN}
        />
      )}

      {recent.length > 0 && (
        <div className="bg-white rounded-3xl border border-slate-200/80 p-4">
          <h3 className="text-[11px] font-black uppercase tracking-wider text-slate-400 mb-2">Your last days</h3>
          <div className="divide-y divide-slate-100">
            {recent.map((s) => {
              const ready = phaseOf(s) === "ready" && s.ai?.feedback?.kind === "full";
              return (
                <div key={s.id} className="py-2.5 flex items-center justify-between gap-2">
                  <button onClick={() => void openFiles(s.files)} className="min-w-0 flex-1 text-left cursor-pointer">
                    <p className="font-black text-slate-800 text-sm">{niceDate(s.hw_date)}</p>
                    <p className="text-[11px] text-slate-400 font-semibold">
                      {s.files.length} page{s.files.length > 1 ? "s" : ""} · {niceTime(s.submitted_at)}
                      {s.note ? ` · Sir: ${s.note}` : ""}
                    </p>
                    {ready && <p className="text-[11px] text-violet-700 font-bold">{scoreLine(s)}</p>}
                  </button>
                  {ready && (
                    <button
                      onClick={() => setFeedbackOf(s)}
                      className="shrink-0 flex items-center gap-1 text-[11px] font-black px-2.5 py-1.5 rounded-xl bg-violet-50 border border-violet-200 text-violet-700 cursor-pointer"
                    >
                      <Sparkles className="w-3.5 h-3.5" /> Feedback
                    </button>
                  )}
                  <Pill status={s.status} />
                </div>
              );
            })}
          </div>
        </div>
      )}
      {feedbackOf && (
        <FeedbackSheet row={feedbackOf} title={`Homework · ${niceDate(feedbackOf.hw_date)}`} onClose={() => setFeedbackOf(null)} />
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Staff
// ---------------------------------------------------------------------------

/** The day's homework as set, every class (Sarkanda, Mangla, Aarna, Shivansh), with answers. Staff only. */
type SetRow = { branch: string; data: { title?: string; common?: [string, string][]; science?: [string, string][]; swap?: Record<string, unknown> } };
const NICE_BRANCH: Record<string, string> = { Personal: "Shivansh" };
const HomeworkSets: React.FC<{ hwDate: string; signedIn: boolean }> = ({ hwDate, signedIn }) => {
  const [rows, setRows] = useState<SetRow[] | null>(null);
  const [open, setOpen] = useState<string>("");
  const [answers, setAnswers] = useState(false);
  useEffect(() => {
    setRows(null);
    if (!signedIn) return;
    return untilDone(async (wanted) => {
      const { data, error } = await asMyself(() =>
        supabase.from("homework_days").select("branch,data").eq("hw_date", hwDate)
      );
      if (error) return false;
      if (!wanted()) return true;
      const order = ["Sarkanda", "Mangla", "Aarna", "Personal", "Shivansh"];
      const list = ((data ?? []) as SetRow[]).sort((a, b) => order.indexOf(a.branch) - order.indexOf(b.branch));
      setRows(list);
      setOpen((cur) => (list.some((r) => r.branch === cur) ? cur : list[0]?.branch ?? ""));
      return true;
    });
  }, [hwDate, signedIn]);
  const row = rows?.find((r) => r.branch === open);
  const section = (label: string, list: [string, string][] | undefined, tone: string) =>
    list && list.length > 0 ? (
      <div className="mt-2">
        <p className={`text-[10px] font-black uppercase tracking-wider mb-1.5 ${tone}`}>{label} · {list.length}</p>
        <ol className="list-decimal pl-5 space-y-2 text-[13px] leading-snug text-slate-700 font-medium">
          {list.map(([q, a], i) => (
            <li key={i}>
              <MathText text={q} />
              {answers && a && <span className="block text-[12px] text-emerald-700 font-semibold mt-0.5">Ans: <MathText text={a} /></span>}
            </li>
          ))}
        </ol>
      </div>
    ) : null;
  return (
    <div className="bg-white rounded-3xl border border-slate-200/80 p-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[11px] font-black uppercase tracking-wider text-slate-400">Homework given · {niceDate(hwDate)}</h3>
        {row && (
          <button onClick={() => setAnswers((v) => !v)} className="text-[11px] font-black px-2.5 py-1.5 rounded-lg border border-slate-200 text-slate-600 cursor-pointer">
            {answers ? "Hide answers" : "Show answers"}
          </button>
        )}
      </div>
      {rows === null && <p className="text-xs text-slate-400 font-semibold mt-2">Loading…</p>}
      {rows && rows.length === 0 && <p className="text-xs text-slate-400 font-semibold mt-2">No homework was set for this day yet (the night machine adds it).</p>}
      {rows && rows.length > 0 && (
        <>
          <div className="flex flex-wrap gap-1.5 mt-2">
            {rows.map((r) => (
              <button
                key={r.branch}
                onClick={() => setOpen(r.branch)}
                className={`px-3 py-1.5 rounded-xl text-[11px] font-black uppercase tracking-wider cursor-pointer ${open === r.branch ? "bg-indigo-600 text-white" : "bg-slate-100 text-slate-500"}`}
              >
                {NICE_BRANCH[r.branch] ?? r.branch}
              </button>
            ))}
          </div>
          {row && (
            <div className="mt-1">
              {section("Maths", row.data.common, "text-amber-700")}
              {section("Science", row.data.science, "text-emerald-700")}
              {row.data.swap && Object.keys(row.data.swap).length > 0 && (
                <p className="text-[11px] text-slate-400 font-semibold mt-2">Some children get a different question in place of one of these (their own list is on their screen).</p>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
};

const StaffSide: React.FC<{ students: Student[]; signedIn: boolean; onChanged: () => void }> = ({
  students,
  signedIn,
  onChanged,
}) => {
  const { today } = useIstClock();
  /** Null follows the calendar, so a screen left open overnight moves on too. */
  const [pickedDate, setPickedDate] = useState<string | null>(null);
  const hwDate = pickedDate ?? today;
  const [rows, setRows] = useState<Submission[]>([]);
  /** The day `rows` is about. Any other day has not been read yet. */
  const [readDate, setReadDate] = useState("");
  const loading = readDate !== hwDate;
  const [logins, setLogins] = useState<Set<string> | null>(null);
  const [busyId, setBusyId] = useState("");
  // With the date, which must not change between opening the scanner and sending.
  const [scanFor, setScanFor] = useState<{ student: Student; date: string } | null>(null);
  const [fileFor, setFileFor] = useState<{ student: Student; date: string } | null>(null);
  const [uploading, setUploading] = useState("");
  const [reading, setReading] = useState<{ student: Student; row: Submission } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  /** Goes up when the list should be read again. */
  const [look, setLook] = useState(0);
  const refresh = useCallback(() => setLook((n) => n + 1), []);

  useEffect(() => {
    setRows([]);
    setReadDate("");
  }, [hwDate]);
  useEffect(() => {
    if (!signedIn) return;
    return untilDone(async (wanted) => {
      const { data, error } = await asMyself(() =>
        supabase.from("homework_submissions").select("*").eq("hw_date", hwDate)
      );
      // Keep what is there if it could not be read: an empty list would say
      // that nobody has sent anything.
      if (error) return false;
      if (wanted()) {
        setRows((data as Submission[]) ?? []);
        setReadDate(hwDate);
      }
      return true;
    });
  }, [hwDate, signedIn, look]);

  // Who can sign in at all. A student without a login can never appear as
  // "sent" on their own, and that must not read as "did not do the homework".
  useEffect(() => {
    if (!signedIn) return;
    void supabase
      .from("profiles")
      .select("student_id")
      .not("student_id", "is", null)
      .then(({ data }) => {
        // A subject teacher may read only their own profile; then we simply do not know.
        if (data && data.length > 1) setLogins(new Set(data.map((p: { student_id: string }) => p.student_id)));
      });
  }, [signedIn]);

  // One connection for as long as the screen is open, whatever date is chosen.
  useEffect(() => subscribeToTables("homework-live", ["homework_submissions"], refresh), [refresh]);

  // Daily task pages for the same date (supabase/26). An error, or a project
  // that has not run 26 yet, simply shows none.
  const [dailyRows, setDailyRows] = useState<(DailySent & { student_id: string })[]>([]);
  useEffect(() => {
    if (!signedIn) return;
    let alive = true;
    void supabase
      .from("daily_task_submissions")
      .select("*")
      .eq("task_date", hwDate)
      .then(({ data, error }) => {
        if (alive) setDailyRows(error ? [] : ((data ?? []) as (DailySent & { student_id: string })[]));
      });
    return () => {
      alive = false;
    };
  }, [hwDate, signedIn, look]);
  const dailyByStudent = useMemo(
    () => new Map(dailyRows.map((r) => [r.student_id, r])),
    [dailyRows]
  );

  /** Runs the reading of a daily task (again). */
  const [dailyBusy, setDailyBusy] = useState("");
  const recheckDaily = async (id: string) => {
    setDailyBusy(id);
    const ok = await checkDaily(id);
    setDailyBusy("");
    if (!ok) window.alert("The daily task check could not run just now. Try again in a minute.");
    refresh();
  };

  const byStudent = useMemo(() => new Map(rows.map((r) => [r.student_id, r])), [rows]);
  const sentCount = rows.filter((r) => r.status !== "rejected").length;

  /** Homework that reached Sir on WhatsApp: he puts it in for the student. */
  const uploadFor = async (student: Student, date: string, files: File[]): Promise<boolean> => {
    if (files.length === 0) return false;
    const letGo = holdReload();
    try {
      const paths = await uploadPages(student.id, date, files, setUploading);
      setUploading("Saving…");
      const row = await callRpc<Submission>("submit_homework_for", {
        p_student_id: student.id,
        p_hw_date: date,
        p_files: paths,
      });
      void supabase.functions
        .invoke("check-homework", { body: { submission_id: row.id } })
        .then(refresh)
        .catch(() => undefined);
      refresh();
      onChanged();
      return true;
    } catch (e) {
      window.alert(`Not sent yet. ${friendlyError(e)}`);
      return false;
    } finally {
      letGo();
      setUploading("");
    }
  };

  const review = async (row: Submission, status: Status) => {
    let note: string | null = null;
    if (status === "rejected") {
      note = window.prompt("One line for the student (you can leave it empty):", "Finish it and send again") ?? null;
      if (note === null) return;
    }
    setBusyId(row.id);
    try {
      await callRpc("review_homework", { p_id: row.id, p_status: status, p_note: note });
      refresh();
      onChanged();
    } catch (e) {
      window.alert(friendlyError(e));
    } finally {
      setBusyId("");
    }
  };

  // Run the AI reading again (Google is sometimes busy the first time).
  const recheck = async (row: Submission) => {
    setBusyId(row.id);
    const { error } = await supabase.functions.invoke("check-homework", { body: { submission_id: row.id } });
    setBusyId("");
    if (error) window.alert("The AI check could not run just now. Try again in a minute.");
    refresh();
  };

  // "Personal" is reserved for a one-to-one class; the database allows it.
  const branches: string[] = ["Sarkanda", "Mangla", "Personal"];

  return (
    <div className="space-y-4">
      <Scanner
        open={scanFor !== null}
        title={scanFor ? `${scanFor.student.name} · ${niceDate(scanFor.date)}` : ""}
        max={MAX_PAGES}
        draftKey={scanFor ? `${scanFor.student.id}/${scanFor.date}` : undefined}
        progress={uploading}
        onClose={() => setScanFor(null)}
        onDone={(files) => (scanFor ? uploadFor(scanFor.student, scanFor.date, files) : false)}
      />
      <input
        ref={fileInput}
        type="file"
        accept="image/*,application/pdf"
        multiple
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          if (files.length > MAX_PAGES) window.alert(`At most ${MAX_PAGES} pages can be sent. You chose ${files.length}.`);
          else if (fileFor) void uploadFor(fileFor.student, fileFor.date, files);
        }}
      />

      <div className="bg-white rounded-3xl border border-slate-200/80 p-4 flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h2 className="text-xl font-black text-slate-900 leading-tight">Homework</h2>
          <p className="text-xs text-slate-400 font-semibold mt-0.5">
            {uploading || (loading ? "Loading…" : `${sentCount} of ${students.length} sent · homework of ${niceDate(hwDate)}`)}
          </p>
        </div>
        <input
          type="date"
          value={hwDate}
          max={today}
          onChange={(e) => e.target.value && setPickedDate(e.target.value === today ? null : e.target.value)}
          className="rounded-xl border border-slate-200 px-3 py-2 text-sm font-bold text-slate-700"
        />
      </div>

      <HomeworkSets hwDate={hwDate} signedIn={signedIn} />

      {branches.map((branch) => {
        const list = students.filter((s) => (s.branch as string) === branch).sort((a, b) => a.name.localeCompare(b.name));
        if (list.length === 0) return null;
        return (
          <div key={branch} className="bg-white rounded-3xl border border-slate-200/80 p-4">
            <h3 className="text-[11px] font-black uppercase tracking-wider text-slate-400 mb-1">{branch}</h3>
            <div className="divide-y divide-slate-100">
              {list.map((student) => {
                const row = byStudent.get(student.id);
                const noLogin = logins !== null && !logins.has(student.id);
                return (
                  <div key={student.id} className="py-3">
                    {/* The name has its own line; nothing on the row can squeeze it. */}
                    <div className="flex items-center justify-between gap-2">
                      <p className="font-black text-slate-800 text-[15px]">{student.name}</p>
                      {row ? <Pill status={row.status} /> : <Clock className={`w-4 h-4 ${noLogin ? "text-slate-200" : "text-rose-300"}`} />}
                    </div>
                    <p className="text-[11px] font-semibold text-slate-400 mt-0.5">
                      {row
                        ? `${row.files.length} page${row.files.length > 1 ? "s" : ""} · ${niceTime(row.submitted_at)}${row.ai ? ` · ${aiLine(row.ai)}` : ""}`
                        : noLogin
                          ? "No login yet, cannot send"
                          : "Not sent"}
                    </p>
                    <DailyLine row={dailyByStudent.get(student.id)} busy={dailyBusy} onCheck={(id) => void recheckDaily(id)} />
                    <div className="flex flex-wrap items-center gap-2 mt-2">
                      {dailyByStudent.get(student.id) && (
                        <button
                          onClick={() => void openFiles(dailyByStudent.get(student.id)!.files)}
                          className="flex items-center gap-1.5 text-xs font-black px-3 py-2 rounded-xl border border-sky-200 bg-sky-50 text-sky-700 cursor-pointer"
                        >
                          <FileText className="w-4 h-4" /> Daily task{dailyByStudent.get(student.id)!.on_time ? "" : " (late)"}
                        </button>
                      )}
                      {row && (
                        <>
                          <button
                            onClick={() => (row.ai && !row.ai.error ? setReading({ student, row }) : void recheck(row))}
                            disabled={busyId === row.id}
                            className={`flex items-center gap-1.5 text-xs font-black px-3 py-2 rounded-xl border cursor-pointer ${
                              row.ai?.needs_review ? "border-violet-300 bg-violet-100 text-violet-800" : "border-violet-200 bg-violet-50 text-violet-700"
                            }`}
                          >
                            {busyId === row.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                            {row.ai && !row.ai.error ? (row.ai.needs_review ? "AI: look" : "AI reading") : "Run AI check"}
                          </button>
                          <button onClick={() => void openFiles(row.files)} className="flex items-center gap-1.5 text-xs font-black px-3 py-2 rounded-xl border border-slate-200 text-slate-600 cursor-pointer">
                            <FileText className="w-4 h-4" /> Open
                          </button>
                          {row.status !== "accepted" && (
                            <button onClick={() => void review(row, "accepted")} disabled={busyId === row.id} className="flex items-center gap-1.5 text-xs font-black px-3 py-2 rounded-xl border border-emerald-200 bg-emerald-50 text-emerald-700 cursor-pointer">
                              <Check className="w-4 h-4" /> Accept
                            </button>
                          )}
                          {row.status !== "rejected" && (
                            <button onClick={() => void review(row, "rejected")} disabled={busyId === row.id} className="flex items-center gap-1.5 text-xs font-black px-3 py-2 rounded-xl border border-rose-200 bg-rose-50 text-rose-700 cursor-pointer">
                              <X className="w-4 h-4" /> Send back
                            </button>
                          )}
                        </>
                      )}
                      <button
                        onClick={() => setScanFor({ student, date: hwDate })}
                        disabled={Boolean(uploading)}
                        className="flex items-center gap-1.5 text-xs font-black px-3 py-2 rounded-xl border border-indigo-200 bg-indigo-50 text-indigo-700 cursor-pointer"
                      >
                        <Camera className="w-4 h-4" /> Scan
                      </button>
                      <button
                        onClick={() => {
                          setFileFor({ student, date: hwDate });
                          holdWhileChoosing(fileInput.current);
                        }}
                        disabled={Boolean(uploading)}
                        className="flex items-center gap-1.5 text-xs font-black px-3 py-2 rounded-xl border border-slate-200 text-slate-600 cursor-pointer"
                      >
                        <Upload className="w-4 h-4" /> PDF / photos
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}

      {reading && createPortal(
        <div className="fixed inset-0 z-[60] bg-slate-900/80 flex items-end sm:items-center justify-center p-3" onClick={() => setReading(null)}>
          <div className="bg-white rounded-3xl w-full max-w-md max-h-[85vh] overflow-y-auto p-5 space-y-3" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-lg font-black text-slate-900">{reading.student.name}</h3>
                <p className="text-xs font-bold text-violet-700">{aiLine(reading.row.ai)}</p>
              </div>
              <button onClick={() => setReading(null)} className="p-2 rounded-xl bg-slate-100 text-slate-500 cursor-pointer"><X className="w-4 h-4" /></button>
            </div>
            {reading.row.ai?.reason && <p className="text-sm text-slate-700 font-medium">{reading.row.ai.reason}</p>}
            <div className="divide-y divide-slate-100">
              {(reading.row.ai?.questions ?? []).map((q) => (
                <div key={q.n} className="py-2 flex gap-3">
                  <span className="w-9 shrink-0 text-xs font-black text-slate-400 pt-0.5">Q{q.n}</span>
                  <div className="min-w-0">
                    <p className={`text-xs font-black uppercase tracking-wider ${
                      q.verdict === "right" ? "text-emerald-600" : q.verdict !== "wrong" ? "text-slate-500" : q.partly_right ? "text-amber-600" : "text-rose-600"
                    }`}>
                      {q.verdict === "right" ? "Right" : q.verdict === "wrong" ? (q.partly_right ? "Partly right" : "Wrong") : q.verdict === "not_attempted" ? "Left out" : q.verdict === "different_question" ? "A different question" : "Could not read"}
                      {typeof q.marks_got === "number" && q.marks_of ? ` · ${niceMarks(q.marks_got)} of ${niceMarks(q.marks_of)}` : ""}
                      {q.cause && q.cause !== "none" ? ` · ${q.cause.replace(/_/g, " ")}` : ""}
                    </p>
                    {(q.mistake || q.note) && <p className="text-[13px] text-slate-700 leading-snug">{q.mistake || q.note}</p>}
                  </div>
                </div>
              ))}
            </div>
            {reading.row.ai?.for_teacher && (
              <div className="rounded-2xl bg-violet-50 border border-violet-100 px-3 py-2.5">
                <p className="text-[10px] font-black uppercase tracking-wider text-violet-700 mb-1">What to do next</p>
                <p className="text-[13px] text-slate-700 leading-snug">{reading.row.ai.for_teacher}</p>
              </div>
            )}
            <FeedbackCard row={rows.find((r) => r.id === reading.row.id) ?? reading.row} title={`${reading.student.name} · ${niceDate(reading.row.hw_date)}`} onRefresh={refresh} staff />
            <p className="text-[11px] text-slate-400 font-semibold">This is the AI's reading of the photos. It can misread handwriting. It never changes a point.</p>
            <button
              onClick={() => {
                const row = reading.row;
                setReading(null);
                void recheck(row);
              }}
              className="w-full text-xs font-black px-3 py-2.5 rounded-xl border border-slate-200 text-slate-600 cursor-pointer"
            >
              Run the AI check again
            </button>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
};

/** Staff: how one student's daily task went, with what to correct. */
const DailyLine: React.FC<{ row?: DailySent; busy: string; onCheck: (id: string) => void }> = ({ row, busy, onCheck }) => {
  // No check in the database yet: the "Daily task" button below is all there is.
  if (!row || !canCheck(row)) return null;
  const ai = row.ai && !row.ai.error ? row.ai : null;
  return (
    <div className="mt-1.5 text-[11px] font-semibold text-sky-700" data-daily-line>
      {ai ? (
        <details>
          <summary className="cursor-pointer">
            Daily task · {ai.unrelated ? "other pages" : `${ai.done ?? 0}/${ai.total ?? 0} done, ${ai.right ?? 0} right`}
          </summary>
          <ul className="mt-1 space-y-0.5 text-slate-600">
            {(ai.items ?? []).map((i) => (
              <li key={i.n}>{i.n}. {(DAILY_STATUS[i.status] ?? DAILY_STATUS.unclear).label}{i.note ? <>: <MathText text={i.note} /></> : null}</li>
            ))}
          </ul>
        </details>
      ) : (
        <button onClick={() => onCheck(row.id)} disabled={busy === row.id} className="font-black underline underline-offset-2 cursor-pointer">
          {busy === row.id ? "Checking the daily task…" : "Daily task sent, not checked. Check it"}
        </button>
      )}
    </div>
  );
};

export const HomeworkView: React.FC<Props> = ({ students, points, studentId, canTeach, checking, signedIn, onUnlockRequest, onChanged }) => (
  <div className="space-y-4">
    {canTeach ? (
      <StaffSide students={students} signedIn={signedIn} onChanged={onChanged} />
    ) : studentId ? (
      <StudentSide key={studentId} studentId={studentId} signedIn={signedIn} onChanged={onChanged} />
    ) : checking ? (
      // It used to say "Sign in" here to students who already were, and on weak
      // internet they tried again and again.
      <div className="bg-white rounded-3xl border border-slate-200/80 p-6 text-center space-y-3">
        <Loader2 className="w-7 h-7 animate-spin text-indigo-400 mx-auto" />
        <h2 className="text-lg font-black text-slate-900">Checking your sign-in…</h2>
        <p className="text-xs text-slate-400 font-semibold">If this takes long, the internet is weak. It goes on by itself.</p>
        <button onClick={onUnlockRequest} className="text-xs font-bold text-slate-400 underline underline-offset-2 cursor-pointer">
          Sign in again instead
        </button>
      </div>
    ) : (
      <div className="bg-white rounded-3xl border border-slate-200/80 p-6 text-center space-y-3">
        <h2 className="text-lg font-black text-slate-900">Sign in to send homework</h2>
        <p className="text-xs text-slate-400 font-semibold">Type your name and press Sign in. Ask Sir if it does not work.</p>
        <button onClick={onUnlockRequest} className="rounded-2xl bg-indigo-600 text-white font-black px-5 py-3 cursor-pointer">
          Sign in
        </button>
      </div>
    )}
    <HomeworkWall students={students} points={points} highlightId={studentId} />
  </div>
);
