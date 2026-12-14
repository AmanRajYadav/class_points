import { istDate } from "../clock";

/**
 * What this phone remembers about practice: lessons finished, the daily quiz
 * played, and this week's XP for the little counter on the practice screen.
 *
 * Only for showing progress. The XP that counts is recorded on the server
 * (record_game_session), and the leaderboard reads it from there.
 */

const KEY = "fluence_practice_v1";

export interface LessonRecord {
  best: number;
  total: number;
  plays: number;
  at: string;
}

interface Store {
  lessons: Record<string, LessonRecord>;
  /** Lessons finished / lessons in the chapter, saved when the chapter is opened. */
  chapters: Record<string, { done: number; total: number }>;
  /** "<student or guest>:<centre>:<date>" of a daily quiz -> its first score. */
  daily: Record<string, { score: number; total: number; at: string }>;
  /** XP earned on this phone, newest last. */
  xp: { at: string; xp: number }[];
}

const empty = (): Store => ({ lessons: {}, chapters: {}, daily: {}, xp: [] });

export function readProgress(): Store {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (!raw || typeof raw !== "object") return empty();
    return { ...empty(), ...raw };
  } catch {
    return empty();
  }
}

function write(store: Store) {
  try {
    localStorage.setItem(KEY, JSON.stringify(store));
  } catch {
    /* storage full or private mode: progress is a nicety */
  }
}

export function saveLesson(id: string, score: number, total: number) {
  const s = readProgress();
  const had = s.lessons[id];
  s.lessons[id] = {
    best: Math.max(had?.best ?? 0, score),
    total,
    plays: (had?.plays ?? 0) + 1,
    at: new Date().toISOString(),
  };
  write(s);
}

export function saveChapterCount(chapter: number, done: number, total: number) {
  const s = readProgress();
  s.chapters[String(chapter)] = { done, total };
  write(s);
}

/** Per student: a visitor who then signs in, or a sibling on the same phone, still gets the day's XP. */
export function dailyKey(who: string | null, centre: string, date: string) {
  return `${who ?? "guest"}:${centre}:${date}`;
}

/** Records the first play of a daily quiz. Returns false if it was played before. */
export function saveDaily(key: string, score: number, total: number): boolean {
  const s = readProgress();
  if (s.daily[key]) return false;
  s.daily[key] = { score, total, at: new Date().toISOString() };
  // Old days are of no use to anyone.
  const keys = Object.keys(s.daily).sort((a, b) => s.daily[a].at.localeCompare(s.daily[b].at));
  for (const k of keys.slice(0, Math.max(0, keys.length - 60))) delete s.daily[k];
  write(s);
  return true;
}

/**
 * 14 Dec 2026 (Aman): "no XP for a replay on the same day". Records that this
 * student finished this lesson today. Returns false if they already had, so
 * the replay is practice only and the leaderboard stays fair.
 */
export function firstLessonToday(who: string | null, lessonId: string, today = istDate()): boolean {
  const s = readProgress() as Store & { lessonDays?: Record<string, string> };
  const days = s.lessonDays ?? {};
  const key = `${who ?? "guest"}:${lessonId}`;
  if (days[key] === today) return false;
  days[key] = today;
  // Only today's marks matter; drop the rest so the store stays small.
  for (const k of Object.keys(days)) if (days[k] !== today) delete days[k];
  write({ ...s, lessonDays: days } as Store);
  return true;
}

export function addXp(xp: number) {
  if (!(xp > 0)) return;
  const s = readProgress();
  s.xp.push({ at: new Date().toISOString(), xp });
  s.xp = s.xp.slice(-300);
  write(s);
}

/** Monday of this week in India, as YYYY-MM-DD: the leaderboard's week too. */
export function weekStart(today = istDate()): string {
  const d = new Date(`${today}T00:00:00Z`);
  const back = (d.getUTCDay() + 6) % 7; // Monday is 0
  d.setUTCDate(d.getUTCDate() - back);
  return d.toISOString().slice(0, 10);
}

const IST_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" });

export function xpThisWeek(): number {
  const from = weekStart();
  return readProgress().xp.reduce((sum, e) => (IST_DAY.format(new Date(e.at)) >= from ? sum + e.xp : sum), 0);
}

/**
 * The same sum the database does in record_game_session, for showing before
 * (or without) the server's answer: 10 per right answer, ×2 on hard, plus 5
 * per answer in the best streak.
 */
export function estimateXp(score: number, level: string, bestStreak: number): number {
  const mult = level === "legend" ? 3 : level === "hard" ? 2 : 1;
  return score * 10 * mult + bestStreak * 5;
}
