import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  BookOpen,
  CalendarDays,
  Check,
  ChevronRight,
  Crown,
  Loader2,
  LogIn,
  Play,
  RotateCcw,
  Sparkles,
  Star,
  Target,
  Trophy,
  Volume2,
  VolumeX,
  WifiOff,
  Zap,
} from "lucide-react";
import { motion } from "motion/react";
import { LessonPlayer, LessonResult } from "./LessonPlayer";
import { MathText } from "./MathText";
import { averageDifficulty, buildUnits, CHAPTERS, chaptersWithContent, Lesson, loadChapter, Unit } from "../../lib/practice/bank";
import { addXp, dailyKey, estimateXp, firstLessonToday, readProgress, saveChapterCount, saveDaily, saveLesson, xpThisWeek } from "../../lib/practice/progress";
import type { Centre, PracticeItem } from "../../lib/practice/types";
import { CENTRES, centreFor, DailyResult, loadDaily } from "../../lib/daily";
import { flushPracticeOutbox, practiceLevel, recordPracticeSession } from "../../lib/hub";
import { istDate } from "../../lib/clock";
import { isMuted, setMuted, sfx } from "../../lib/sfx";

interface Props {
  onExit: () => void;
  onLeaderboard: () => void;
  onSignIn: () => void;
  /** The signed-in student, if any. Staff and visitors are null. */
  studentId: string | null;
  student: { name: string; branch: string } | null;
  signedIn: boolean;
}

type Screen =
  | { name: "home" }
  | { name: "chapter"; chapter: number }
  | { name: "lesson"; lesson: Lesson; at: number }
  // The quiz and centre are fixed when the quiz starts: a fresh load of the
  // card behind it (the student's centre known a moment later, say) must not
  // pull the quiz away mid-play or credit it to another day.
  | { name: "daily"; at: number; daily: DailyResult; centre: Centre }
  | { name: "done"; kind: "lesson"; lesson: Lesson; result: LessonResult }
  | { name: "done"; kind: "daily"; result: LessonResult; first: boolean; daily: DailyResult; centre: Centre };

interface XpState {
  status: "saving" | "saved" | "queued" | "refused" | "guest" | "none";
  xp: number;
}

const CENTRE_KEY = "fluence_practice_centre";

const niceDate = (d: string) =>
  new Date(`${d}T00:00:00`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });

/**
 * Math Daily: a path of short lessons by chapter (Duolingo-style: match,
 * fill, mcq, true/false, find the mistake, put the steps in order) plus the
 * day's quiz from the lesson taught in class. Finished rounds go to the same
 * XP leaderboard as Swipe Maths.
 */
export function PracticeGame({ onExit, onLeaderboard, onSignIn, studentId, student, signedIn }: Props) {
  const [screen, setScreen] = useState<Screen>({ name: "home" });
  const [muted, setMutedState] = useState<boolean>(isMuted);
  const [tick, setTick] = useState(0); // re-reads progress from storage
  const [xp, setXp] = useState<XpState>({ status: "none", xp: 0 });
  const [notice, setNotice] = useState<string | null>(null);

  // Which centre's quiz: the student's own; staff and visitors pick one.
  const ownCentre = student ? centreFor(student) : null;
  const [picked, setPicked] = useState<Centre>(() => {
    try {
      return (localStorage.getItem(CENTRE_KEY) as Centre) || "all";
    } catch {
      return "all";
    }
  });
  const centre: Centre = ownCentre ?? (picked === "Aarna" && !signedIn ? "all" : picked);
  const [daily, setDaily] = useState<DailyResult | null | undefined>(undefined);

  useEffect(() => {
    let live = true;
    setDaily(undefined);
    loadDaily(centre).then((d) => live && setDaily(d));
    return () => {
      live = false;
    };
  }, [centre]);

  // Every screen opens at its top, not wherever the last one was scrolled to.
  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [screen]);

  // The phone's Back button steps back through practice (lesson -> chapter ->
  // practice home) instead of leaving it, and a lesson half done asks first.
  // While practice is below its home screen it is one step of its own in the
  // phone's history, as the scanner is (Scanner.tsx): Back arrives here, and
  // staying means going forward to that step again.
  const screenRef = useRef(screen);
  screenRef.current = screen;
  /** Set by the lesson on screen: asks before leaving. True if it stays. */
  const lessonBack = useRef<(() => boolean) | null>(null);
  const goBack = (): boolean => {
    const s = screenRef.current;
    switch (s.name) {
      case "lesson":
        // The player leaves by itself (onQuit) or asks; either way the
        // lesson or its chapter is on screen.
        if (lessonBack.current) lessonBack.current();
        else setScreen({ name: "chapter", chapter: s.lesson.chapter });
        return true;
      case "daily":
        if (lessonBack.current) return lessonBack.current();
        setScreen({ name: "home" });
        return false;
      case "done":
        if (s.kind === "lesson") {
          setScreen({ name: "chapter", chapter: s.lesson.chapter });
          return true;
        }
        setScreen({ name: "home" });
        return false;
      case "chapter":
        setScreen({ name: "home" });
        return false;
      default:
        return false;
    }
  };
  const goBackNow = useRef(goBack);
  goBackNow.current = goBack;
  const deep = screen.name !== "home";
  useEffect(() => {
    if (!deep) return;
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    window.history.pushState({ ...(window.history.state ?? {}), practice: id }, "");
    let gone = false;
    const onBack = () => {
      if (window.history.state?.practice === id) return; // our own forward()
      if (goBackNow.current()) window.history.forward();
      else gone = true;
    };
    window.addEventListener("popstate", onBack);
    return () => {
      window.removeEventListener("popstate", onBack);
      // Back on the practice home some other way (a button): take the extra
      // step out again, if it is still the current one.
      if (!gone && window.history.state?.practice === id) window.history.back();
    };
  }, [deep]);

  // XP saved while offline goes up now.
  useEffect(() => {
    if (!studentId) return;
    flushPracticeOutbox(studentId).then((n) => {
      if (n > 0) setNotice(`Internet ke bina khele ${n} round ka XP ab jud gaya.`);
    });
  }, [studentId]);

  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    setMutedState(next);
    if (!next) sfx.correct();
  };

  /** Records a finished round and fills in the XP on the end screen. */
  const record = useCallback(
    (game: "practice_path" | "daily_quiz", items: PracticeItem[], topics: string[], r: LessonResult) => {
      const difficulty = averageDifficulty(items);
      const estimate = estimateXp(r.score, practiceLevel(difficulty), r.bestStreak);
      if (!studentId) {
        setXp({ status: "guest", xp: estimate });
      } else {
        setXp({ status: "saving", xp: estimate });
      }
      void recordPracticeSession({
        studentId,
        game,
        difficulty,
        topics,
        score: r.score,
        total: r.total,
        bestStreak: r.bestStreak,
        durationSeconds: r.durationSeconds,
      }).then(({ xp: got, queued, refused }) => {
        if (!studentId) return;
        if (refused) {
          setXp({ status: "refused", xp: 0 });
          return;
        }
        const earned = got ?? estimate;
        addXp(earned);
        setXp({ status: queued ? "queued" : "saved", xp: earned });
        setTick((t) => t + 1);
      });
    },
    [studentId]
  );

  const finishLesson = (lesson: Lesson, r: LessonResult) => {
    saveLesson(lesson.id, r.score, r.total);
    if (firstLessonToday(studentId, lesson.id)) record("practice_path", lesson.items, [`Ch ${lesson.chapter}/${lesson.unit}`], r);
    else setXp({ status: "none", xp: 0 });
    if (r.total > 0 && r.score / r.total >= 0.75) sfx.fanfare();
    setScreen({ name: "done", kind: "lesson", lesson, result: r });
    setTick((t) => t + 1);
  };

  const finishDaily = (played: DailyResult, playedCentre: Centre, r: LessonResult) => {
    const first = saveDaily(dailyKey(studentId, playedCentre, played.quiz.date), r.score, r.total);
    if (first) record("daily_quiz", played.quiz.items, [`daily/${playedCentre}/${played.quiz.date}`], r);
    else setXp({ status: "none", xp: 0 });
    if (r.total > 0 && r.score / r.total >= 0.75) sfx.fanfare();
    setScreen({ name: "done", kind: "daily", result: r, first, daily: played, centre: playedCentre });
    setTick((t) => t + 1);
  };

  // ---------------------------------------------------------------- screens

  if (screen.name === "lesson") {
    const l = screen.lesson;
    return (
      <LessonPlayer
        key={`${l.id}-${screen.at}`}
        title={`${l.unit} · Lesson ${l.no}`}
        subtitle={CHAPTERS.find((c) => c.no === l.chapter)?.name ?? ""}
        items={l.items}
        muted={muted}
        onToggleMute={toggleMute}
        onFinish={(r) => finishLesson(l, r)}
        onQuit={() => setScreen({ name: "chapter", chapter: l.chapter })}
        backRef={lessonBack}
      />
    );
  }

  if (screen.name === "daily") {
    const d = screen.daily;
    const c = screen.centre;
    return (
      <LessonPlayer
        key={`daily-${screen.at}`}
        title={d.revision ? "Revision Quiz" : "Aaj ka Quiz"}
        subtitle={niceDate(d.quiz.date)}
        items={d.quiz.items}
        muted={muted}
        onToggleMute={toggleMute}
        onFinish={(r) => finishDaily(d, c, r)}
        onQuit={() => setScreen({ name: "home" })}
        backRef={lessonBack}
      />
    );
  }

  if (screen.name === "done") {
    return (
      <EndScreen
        screen={screen}
        xp={xp}
        studentId={studentId}
        signedIn={signedIn}
        onSignIn={onSignIn}
        onLeaderboard={onLeaderboard}
        onHome={() => setScreen({ name: "home" })}
        onChapter={(ch) => setScreen({ name: "chapter", chapter: ch })}
        onStart={(lesson) => setScreen({ name: "lesson", lesson, at: Date.now() })}
        onDailyAgain={() => screen.kind === "daily" && setScreen({ name: "daily", at: Date.now(), daily: screen.daily, centre: screen.centre })}
      />
    );
  }

  if (screen.name === "chapter") {
    return (
      <ChapterScreen
        key={screen.chapter}
        chapter={screen.chapter}
        tick={tick}
        muted={muted}
        onToggleMute={toggleMute}
        onBack={() => setScreen({ name: "home" })}
        onStart={(lesson) => setScreen({ name: "lesson", lesson, at: Date.now() })}
      />
    );
  }

  // ---------------------------------------------------------------- home

  return (
    <div className="space-y-4" data-practice-home>
      <Header title="Math Daily" subtitle="Roz thoda maths, XP kamao" onBack={onExit} muted={muted} onToggleMute={toggleMute} />

      {notice && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-2xl px-3.5 py-2.5 text-xs font-bold text-emerald-800 flex items-center gap-2">
          <Check className="w-4 h-4 shrink-0" /> {notice}
        </div>
      )}

      {!studentId && (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-3.5 flex items-center gap-3" data-guest>
          <Zap className="w-5 h-5 text-amber-600 shrink-0" />
          <p className="text-xs font-bold text-amber-900 flex-1 leading-relaxed">
            {signedIn
              ? "Staff account: practice khul jayega, par XP kisi student ke naam nahi judega."
              : "Practice sab ke liye khula hai. XP aur leaderboard ke liye apne account se sign in karo."}
          </p>
          {!signedIn && (
            <button
              onClick={onSignIn}
              className="shrink-0 px-3 py-2 rounded-xl bg-amber-500 text-white text-[11px] font-black uppercase tracking-wider flex items-center gap-1 cursor-pointer active:scale-95"
            >
              <LogIn className="w-3.5 h-3.5" /> Sign in
            </button>
          )}
        </div>
      )}

      <DailyCard
        daily={daily}
        centre={centre}
        who={studentId}
        canPick={ownCentre === null}
        staff={signedIn && !studentId}
        onPick={(c) => {
          setPicked(c);
          try {
            localStorage.setItem(CENTRE_KEY, c);
          } catch {
            /* ignore */
          }
        }}
        tick={tick}
        onStart={() => daily && setScreen({ name: "daily", at: Date.now(), daily, centre })}
      />

      <WeekStrip tick={tick} studentId={studentId} onLeaderboard={onLeaderboard} />

      <ChapterList tick={tick} onOpen={(ch) => setScreen({ name: "chapter", chapter: ch })} />
    </div>
  );
}

// ---------------------------------------------------------------------------

function Header({
  title,
  subtitle,
  onBack,
  muted,
  onToggleMute,
}: {
  title: string;
  subtitle: string;
  onBack: () => void;
  muted: boolean;
  onToggleMute: () => void;
}) {
  return (
    <div className="bg-white rounded-3xl border border-slate-200/60 p-4 flex items-center gap-3">
      <button
        onClick={onBack}
        aria-label="Back"
        className="w-10 h-10 rounded-xl bg-slate-50 border border-slate-200 text-slate-500 hover:text-slate-800 flex items-center justify-center transition-all active:scale-95 cursor-pointer shrink-0"
      >
        <ArrowLeft className="w-4 h-4" />
      </button>
      <div className="min-w-0 flex-1">
        <h2 className="text-lg font-black text-slate-900 leading-tight truncate">{title}</h2>
        <p className="text-[10px] text-slate-400 uppercase tracking-widest font-black truncate">{subtitle}</p>
      </div>
      <button
        onClick={onToggleMute}
        aria-label={muted ? "Sound on" : "Sound off"}
        className={`w-10 h-10 rounded-xl border flex items-center justify-center transition-all active:scale-95 cursor-pointer shrink-0 ${
          muted ? "bg-slate-50 border-slate-200 text-slate-400" : "bg-indigo-50 border-indigo-100 text-indigo-600"
        }`}
      >
        {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
      </button>
    </div>
  );
}

function DailyCard({
  daily,
  centre,
  who,
  canPick,
  staff,
  onPick,
  tick,
  onStart,
}: {
  daily: DailyResult | null | undefined;
  centre: Centre;
  who: string | null;
  canPick: boolean;
  /** Staff see every centre; a visitor is not shown the one-to-one classes. */
  staff: boolean;
  onPick: (c: Centre) => void;
  tick: number;
  onStart: () => void;
}) {
  const played = useMemo(
    () => (daily ? readProgress().daily[dailyKey(who, centre, daily.quiz.date)] : undefined),
    [daily, who, centre, tick]
  );

  return (
    <div className="space-y-2" data-daily>
      <motion.div
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        className="relative overflow-hidden bg-gradient-to-br from-amber-400 via-orange-500 to-rose-500 rounded-3xl p-4 sm:p-5 text-white shadow-lg shadow-orange-500/25"
      >
        <div className="absolute -right-6 -top-6 w-28 h-28 rounded-full bg-white/10" aria-hidden="true" />
        <div className="flex items-center gap-2 flex-wrap relative">
          <span className="text-[10px] font-black uppercase tracking-widest bg-white/20 px-2 py-1 rounded-lg flex items-center gap-1">
            <CalendarDays className="w-3 h-3" />
            {daily?.revision ? "Revision" : "Aaj ka Quiz"}
          </span>
          {daily && <span className="text-[10px] font-black uppercase tracking-widest text-white/80">{niceDate(daily.quiz.date)}</span>}
          <span className="ml-auto text-[10px] font-black uppercase tracking-widest text-white/80">
            {centre === "all" ? "Sab centres" : centre}
          </span>
        </div>

        {daily === undefined && (
          <div className="flex items-center gap-2 mt-4 mb-1 text-sm font-bold text-white/90">
            <Loader2 className="w-4 h-4 animate-spin" /> Aaj ka quiz aa raha hai…
          </div>
        )}

        {daily === null && (
          <p className="mt-3 text-sm font-bold text-white/90">Abhi koi quiz nahi aaya. Neeche ke lessons se practice karo.</p>
        )}

        {daily && (
          <>
            <h3 className="text-xl font-black leading-snug mt-2.5 relative" data-daily-title>
              <MathText text={daily.quiz.title} />
            </h3>
            {daily.quiz.taught && (
              <p className="text-[13px] font-semibold text-white/90 mt-1 leading-snug relative">
                <span className="font-black">{daily.revision ? "Pichhli class: " : "Aaj padhaya: "}</span>
                <MathText text={daily.quiz.taught} />
              </p>
            )}
            {daily.from !== "live" && (
              <p className="text-[11px] font-bold text-white/80 mt-1.5 flex items-center gap-1 relative">
                <WifiOff className="w-3 h-3" />
                {daily.from === "saved"
                  ? "Internet nahi mila: phone mein rakha pichhla quiz."
                  : "Sample quiz. Naya quiz internet aate hi aa jayega."}
              </p>
            )}
            <div className="flex items-center gap-3 mt-3.5 relative">
              <button
                data-action="daily-start"
                onClick={onStart}
                className="flex-1 py-3 rounded-2xl bg-white text-orange-600 font-black text-sm uppercase tracking-wider shadow active:scale-[0.98] transition-all cursor-pointer flex items-center justify-center gap-2"
              >
                {played ? <RotateCcw className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                {played ? "Phir se khelo" : "Shuru karo"}
              </button>
              <span className="text-[11px] font-black text-white/90 text-right leading-tight shrink-0">
                {played ? (
                  <>
                    Ho gaya
                    <br />
                    {played.score}/{played.total} sahi
                  </>
                ) : (
                  <>
                    {daily.quiz.items.length} sawal
                    <br />~{Math.max(2, Math.round(daily.quiz.items.length * 0.3))} min
                  </>
                )}
              </span>
            </div>
          </>
        )}
      </motion.div>

      {canPick && (
        <div className="flex items-center gap-1.5 flex-wrap px-1">
          <span className="text-[10px] font-black uppercase tracking-widest text-slate-400 mr-1">Centre</span>
          {CENTRES.filter((c) => staff || c.id !== "Aarna").map((c) => (
            <button
              key={c.id}
              data-centre={c.id}
              onClick={() => onPick(c.id)}
              className={`min-h-[2.25rem] px-3 py-1.5 rounded-lg text-[11px] font-black border transition-all cursor-pointer ${
                centre === c.id ? "bg-slate-900 text-white border-slate-900" : "bg-white text-slate-500 border-slate-200"
              }`}
            >
              {c.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function WeekStrip({ tick, studentId, onLeaderboard }: { tick: number; studentId: string | null; onLeaderboard: () => void }) {
  const week = useMemo(() => xpThisWeek(), [tick]);
  return (
    <button
      onClick={onLeaderboard}
      className="w-full bg-white rounded-2xl border border-slate-200/70 px-4 py-3 flex items-center gap-3 text-left cursor-pointer hover:border-slate-300 transition-all"
    >
      <div className="w-9 h-9 rounded-xl bg-amber-50 border border-amber-100 text-amber-600 flex items-center justify-center shrink-0">
        <Zap className="w-4 h-4" />
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-black text-slate-800">
          {studentId ? `Is hafte: ${week.toLocaleString()} Practice XP` : "XP Leaderboard"}
        </p>
        <p className="text-[11px] font-semibold text-slate-400 truncate">
          {studentId ? "Is phone se kamaya. Poori class ka hisaab leaderboard pe." : "Is hafte kaun aage hai, dekho"}
        </p>
      </div>
      <ChevronRight className="w-4 h-4 text-slate-300 shrink-0" />
    </button>
  );
}

function ChapterList({ tick, onOpen }: { tick: number; onOpen: (ch: number) => void }) {
  const have = useMemo(() => chaptersWithContent(), []);
  const progress = useMemo(() => readProgress().chapters, [tick]);
  return (
    <div className="bg-white rounded-3xl border border-slate-200/60 p-3 sm:p-4">
      <h3 className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2 px-1 flex items-center gap-1.5">
        <BookOpen className="w-3.5 h-3.5" /> Chapter path
      </h3>
      <div className="space-y-1.5">
        {CHAPTERS.map((c) => {
          const open = have.has(c.no);
          const p = progress[String(c.no)];
          const frac = p && p.total > 0 ? p.done / p.total : 0;
          return (
            <button
              key={c.no}
              data-chapter={c.no}
              disabled={!open}
              onClick={() => onOpen(c.no)}
              className={`w-full flex items-center gap-3 p-2.5 rounded-2xl text-left transition-all cursor-pointer disabled:cursor-default ${
                open ? "hover:bg-slate-50 active:scale-[0.99]" : "opacity-45"
              }`}
            >
              <span
                className={`w-10 h-10 rounded-xl flex items-center justify-center font-black text-sm shrink-0 border ${
                  p && p.done >= p.total && p.total > 0
                    ? "bg-amber-400 border-amber-400 text-white"
                    : open
                      ? "bg-indigo-50 border-indigo-100 text-indigo-700"
                      : "bg-slate-50 border-slate-200 text-slate-400"
                }`}
              >
                {p && p.done >= p.total && p.total > 0 ? <Crown className="w-4 h-4" /> : c.no}
              </span>
              <span className="flex-1 min-w-0">
                <span className="block text-sm font-extrabold text-slate-800 truncate">{c.name}</span>
                {open ? (
                  p ? (
                    <span className="flex items-center gap-2 mt-1">
                      <span className="flex-1 h-1.5 bg-slate-100 rounded-full overflow-hidden">
                        <span className="block h-full bg-emerald-500 rounded-full" style={{ width: `${frac * 100}%` }} />
                      </span>
                      <span className="text-[10px] font-black text-slate-400 shrink-0">
                        {p.done}/{p.total}
                      </span>
                    </span>
                  ) : (
                    <span className="block text-[11px] font-bold text-indigo-500">Shuru karo</span>
                  )
                ) : (
                  <span className="block text-[11px] font-bold text-slate-400">Jald aa raha hai</span>
                )}
              </span>
              {open && <ChevronRight className="w-4 h-4 text-slate-300 shrink-0" />}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function ChapterScreen({
  chapter,
  tick,
  muted,
  onToggleMute,
  onBack,
  onStart,
}: {
  chapter: number;
  tick: number;
  muted: boolean;
  onToggleMute: () => void;
  onBack: () => void;
  onStart: (lesson: Lesson) => void;
}) {
  const [units, setUnits] = useState<Unit[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const name = CHAPTERS.find((c) => c.no === chapter)?.name ?? `Chapter ${chapter}`;

  useEffect(() => {
    let live = true;
    setFailed(false);
    loadChapter(chapter)
      .then((items) => live && setUnits(buildUnits(chapter, items)))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [chapter, attempt]);

  const lessons = useMemo(() => units?.flatMap((u) => u.lessons) ?? [], [units]);
  const records = useMemo(() => readProgress().lessons, [tick, units]);
  const nextId = lessons.find((l) => !records[l.id])?.id ?? null;

  useEffect(() => {
    if (lessons.length) saveChapterCount(chapter, lessons.filter((l) => records[l.id]).length, lessons.length);
  }, [lessons, records, chapter]);

  return (
    <div className="space-y-4">
      <Header title={chapter === 0 ? "Basics" : `Chapter ${chapter}`} subtitle={name} onBack={onBack} muted={muted} onToggleMute={onToggleMute} />

      {failed && (
        <div className="bg-white rounded-3xl border border-slate-200/60 p-6 text-center">
          <WifiOff className="w-8 h-8 text-slate-300 mx-auto" />
          <p className="text-sm font-extrabold text-slate-700 mt-2">Chapter download nahi hua</p>
          <p className="text-xs text-slate-400 mt-1">Internet check karke dobara try karo.</p>
          <button
            onClick={() => setAttempt((a) => a + 1)}
            className="mt-3 px-4 py-2 rounded-xl bg-indigo-600 text-white text-xs font-black cursor-pointer"
          >
            Dobara try karo
          </button>
        </div>
      )}

      {!units && !failed && (
        <div className="flex justify-center py-16">
          <Loader2 className="w-6 h-6 text-indigo-400 animate-spin" />
        </div>
      )}

      {units && units.length === 0 && (
        <div className="bg-white rounded-3xl border-2 border-dashed border-slate-200 p-8 text-center text-sm font-bold text-slate-500">
          Is chapter ke sawal jald aa rahe hain.
        </div>
      )}

      {units?.map((u, ui) => (
        <div key={u.name} className="bg-white rounded-3xl border border-slate-200/60 p-4" data-unit={u.name}>
          <div className="flex items-center gap-2 mb-3">
            <span className="text-[10px] font-black uppercase tracking-widest text-white bg-indigo-600 px-2 py-1 rounded-lg">
              Unit {ui + 1}
            </span>
            <h3 className="text-sm font-black text-slate-800 truncate">{u.name}</h3>
          </div>
          <div className="flex flex-col items-center gap-3 py-1">
            {u.lessons.map((l, li) => {
              const rec = records[l.id];
              const isNext = l.id === nextId;
              const perfect = rec && rec.best >= rec.total;
              const shift = [0, 44, 0, -44][li % 4];
              return (
                <div key={l.id} className="flex flex-col items-center" style={{ transform: `translateX(${shift}px)` }}>
                  {isNext && (
                    <span className="mb-1 text-[10px] font-black uppercase tracking-widest text-indigo-700 bg-indigo-50 border border-indigo-200 px-2 py-0.5 rounded-lg animate-soft-bounce">
                      Shuru karo
                    </span>
                  )}
                  <motion.button
                    whileTap={{ scale: 0.92 }}
                    data-lesson-id={l.id}
                    onClick={() => onStart(l)}
                    aria-label={`${u.name} lesson ${l.no}`}
                    className={`w-16 h-16 rounded-full flex items-center justify-center border-b-4 shadow-md cursor-pointer transition-colors ${
                      perfect
                        ? "bg-amber-400 border-amber-600 text-white"
                        : rec
                          ? "bg-emerald-500 border-emerald-700 text-white"
                          : isNext
                            ? "bg-indigo-600 border-indigo-800 text-white ring-4 ring-indigo-200"
                            : "bg-white border-slate-300 text-slate-500 ring-1 ring-slate-200"
                    }`}
                  >
                    {perfect ? <Crown className="w-7 h-7" /> : rec ? <Check className="w-7 h-7" strokeWidth={3} /> : isNext ? <Star className="w-7 h-7" /> : <span className="font-black text-lg">{l.no}</span>}
                  </motion.button>
                  <span className="mt-1 text-[10px] font-black text-slate-500 uppercase tracking-wider">
                    Lesson {l.no} · {l.items.length} sawal
                  </span>
                  {rec && (
                    <span className="text-[10px] font-bold text-slate-400">
                      Best {rec.best}/{rec.total}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      ))}

      {units && units.length > 0 && (
        <p className="text-[11px] text-slate-400 font-semibold text-center px-6 leading-relaxed">
          Har lesson mein 8 se 10 sawal: match, fill, MCQ, True/False, galti pakdo aur steps ka order. Koi bhi lesson kabhi bhi dobara karo.
        </p>
      )}
    </div>
  );
}

function EndScreen({
  screen,
  xp,
  studentId,
  signedIn,
  onSignIn,
  onLeaderboard,
  onHome,
  onChapter,
  onStart,
  onDailyAgain,
}: {
  screen: Extract<Screen, { name: "done" }>;
  xp: XpState;
  studentId: string | null;
  signedIn: boolean;
  onSignIn: () => void;
  onLeaderboard: () => void;
  onHome: () => void;
  onChapter: (ch: number) => void;
  onStart: (lesson: Lesson) => void;
  onDailyAgain: () => void;
}) {
  const r = screen.result;
  const pct = r.total === 0 ? 0 : Math.round((r.score / r.total) * 100);
  const [nextLesson, setNextLesson] = useState<Lesson | null>(null);

  useEffect(() => {
    if (screen.kind !== "lesson") return;
    let live = true;
    loadChapter(screen.lesson.chapter)
      .then((items) => {
        if (!live) return;
        const all = buildUnits(screen.lesson.chapter, items).flatMap((u) => u.lessons);
        const i = all.findIndex((l) => l.id === screen.lesson.id);
        setNextLesson(i >= 0 ? all[i + 1] ?? null : null);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [screen]);

  const headline =
    pct === 100 ? "Perfect!" : pct >= 75 ? "Bahut badhiya!" : pct >= 50 ? "Achha hai, aur practice karo" : "Koi baat nahi, dobara try karo";

  return (
    <div className="space-y-4" data-end>
      <motion.div
        initial={{ opacity: 0, scale: 0.96 }}
        animate={{ opacity: 1, scale: 1 }}
        className="bg-gradient-to-br from-indigo-600 to-violet-700 text-white rounded-3xl p-6 text-center shadow-lg"
      >
        <motion.div initial={{ rotate: -12, scale: 0.6 }} animate={{ rotate: 0, scale: 1 }} transition={{ type: "spring", stiffness: 260, damping: 14 }}>
          {pct === 100 ? <Crown className="w-12 h-12 mx-auto text-amber-300" /> : <Trophy className="w-12 h-12 mx-auto text-amber-300" />}
        </motion.div>
        <p className="text-[11px] font-black uppercase tracking-widest text-indigo-200 mt-2">
          {screen.kind === "daily" ? "Quiz complete" : "Lesson complete"}
        </p>
        <h2 className="text-2xl font-black mt-1">{headline}</h2>

        <div className="grid grid-cols-3 gap-2 mt-5">
          <div className="bg-white/10 rounded-2xl py-3" data-xp={xp.xp}>
            <Zap className="w-4 h-4 mx-auto text-amber-300" />
            <p className="text-xl font-black font-mono mt-1">{xp.status === "none" || xp.status === "guest" ? "0" : `+${xp.xp}`}</p>
            <p className="text-[9px] font-black uppercase tracking-widest text-indigo-200">XP</p>
          </div>
          <div className="bg-white/10 rounded-2xl py-3" data-accuracy={pct}>
            <Target className="w-4 h-4 mx-auto text-emerald-300" />
            <p className="text-xl font-black font-mono mt-1">{pct}%</p>
            <p className="text-[9px] font-black uppercase tracking-widest text-indigo-200">Accuracy</p>
          </div>
          <div className="bg-white/10 rounded-2xl py-3">
            <Check className="w-4 h-4 mx-auto text-sky-300" />
            <p className="text-xl font-black font-mono mt-1" data-score={`${r.score}/${r.total}`}>
              {r.score}/{r.total}
            </p>
            <p className="text-[9px] font-black uppercase tracking-widest text-indigo-200">Pehli baar sahi</p>
          </div>
        </div>

        <p className="text-xs font-bold text-indigo-100 mt-4 min-h-[1rem]" data-xp-status={xp.status}>
          {xp.status === "saving" && (
            <span className="inline-flex items-center gap-1.5">
              <Loader2 className="w-3.5 h-3.5 animate-spin" /> XP leaderboard pe ja raha hai…
            </span>
          )}
          {xp.status === "saved" && (
            <span className="inline-flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-amber-300" /> XP leaderboard pe jud gaya. Best streak {r.bestStreak}.
            </span>
          )}
          {xp.status === "queued" && "Internet nahi mila. XP phone mein rakha hai, agli baar practice kholte hi jud jayega."}
          {xp.status === "refused" && "Server ne yeh round save nahi kiya. Sign out karke dobara sign in karo."}
          {xp.status === "guest" &&
            (signedIn
              ? "Staff account: XP kisi student ke naam nahi judta."
              : `Sign in karke khelte to ${xp.xp} XP milte. XP sirf apne account se khelne par judta hai.`)}
          {xp.status === "none" && screen.kind === "daily" && !screen.first && "Daily quiz ka XP sirf pehli baar milta hai. Yeh round practice tha."}
          {xp.status === "none" && screen.kind === "lesson" && "Yeh lesson aaj pehle ho chuka hai, isliye XP nahi mila. Kal phir karo, ya agla lesson karo: XP wahan milega."}
        </p>
        {xp.status === "guest" && !signedIn && !studentId && (
          <button
            onClick={onSignIn}
            className="mt-3 px-4 py-2 rounded-xl bg-white text-indigo-700 text-xs font-black uppercase tracking-wider inline-flex items-center gap-1.5 cursor-pointer active:scale-95"
          >
            <LogIn className="w-3.5 h-3.5" /> Sign in
          </button>
        )}
      </motion.div>

      <div className="grid grid-cols-2 gap-2">
        {screen.kind === "lesson" ? (
          <>
            {nextLesson ? (
              <button
                data-action="next-lesson"
                onClick={() => onStart(nextLesson)}
                className="col-span-2 py-4 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-sm uppercase tracking-wider shadow active:scale-[0.98] cursor-pointer flex items-center justify-center gap-2"
              >
                Agla lesson <ChevronRight className="w-4 h-4" />
              </button>
            ) : null}
            <button
              data-action="again"
              onClick={() => onStart(screen.lesson)}
              className="py-3.5 rounded-2xl bg-white border border-slate-200 text-slate-700 font-black text-sm cursor-pointer active:scale-[0.98] flex items-center justify-center gap-1.5"
            >
              <RotateCcw className="w-4 h-4" /> Phir se
            </button>
            <button
              data-action="path"
              onClick={() => onChapter(screen.lesson.chapter)}
              className="py-3.5 rounded-2xl bg-white border border-slate-200 text-slate-700 font-black text-sm cursor-pointer active:scale-[0.98] flex items-center justify-center gap-1.5"
            >
              <BookOpen className="w-4 h-4" /> Path
            </button>
          </>
        ) : (
          <>
            <button
              onClick={onDailyAgain}
              className="py-3.5 rounded-2xl bg-white border border-slate-200 text-slate-700 font-black text-sm cursor-pointer active:scale-[0.98] flex items-center justify-center gap-1.5"
            >
              <RotateCcw className="w-4 h-4" /> Phir se
            </button>
            <button
              data-action="home"
              onClick={onHome}
              className="py-3.5 rounded-2xl bg-white border border-slate-200 text-slate-700 font-black text-sm cursor-pointer active:scale-[0.98] flex items-center justify-center gap-1.5"
            >
              <BookOpen className="w-4 h-4" /> Lessons
            </button>
          </>
        )}
        <button
          data-action="leaderboard"
          onClick={onLeaderboard}
          className="col-span-2 py-3.5 rounded-2xl bg-amber-50 border border-amber-200 text-amber-800 font-black text-sm cursor-pointer active:scale-[0.98] flex items-center justify-center gap-1.5"
        >
          <Zap className="w-4 h-4" /> Leaderboard dekho
        </button>
      </div>

      {r.missed.length > 0 && (
        <div className="bg-white rounded-3xl border border-slate-200/60 p-4 sm:p-5" data-review>
          <h3 className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-3">
            In par dobara nazar daalo ({r.missed.length})
          </h3>
          <div className="space-y-3">
            {r.missed.map((it) => (
              <div key={it.id} className="border-l-2 border-rose-300 pl-3">
                <p className="text-sm font-extrabold text-slate-800 break-words">
                  <MathText text={it.prompt} />
                </p>
                <p className="text-[12px] text-emerald-700 font-semibold mt-1 break-words">
                  <MathText text={it.explain} />
                </p>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
