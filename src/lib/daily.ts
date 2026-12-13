import { istDate } from "./clock";
import { Centre, DailyQuiz, isPlayable, PracticeItem } from "./practice/types";

/**
 * The daily quiz: ten questions on the lesson taught that day, one quiz per
 * centre per day. Written once and served by the live quiz Worker
 * (fluence-live), which the projector / Google Meet quiz uses too.
 *
 *   GET <DAILY_API_BASE>/api/daily/<centre>          newest quiz dated today or earlier (India)
 *   GET <DAILY_API_BASE>/api/daily/<centre>/<date>   one day
 *
 * No class today? The Worker answers with the newest earlier quiz, and the
 * card labels it "Revision". No internet? The last quiz this phone saw, and
 * failing that the sample bundled with the app.
 */

/** The live quiz Worker. The one place to change if it moves (a custom domain, say). */
export const DAILY_API_BASE = "https://fluence-live.amanrajyadav279.workers.dev";

const SAVED_KEY = "fluence_daily_quiz_v1";
/** Shown until the Worker has a quiz (or with no internet and nothing saved). Its own small download. */
const SAMPLE = import.meta.glob<unknown>("../data/practice_daily_sample.json", { import: "default" });
const TIMEOUT_MS = 7000;

export type DailySource = "live" | "saved" | "sample";

export interface DailyResult {
  quiz: DailyQuiz;
  from: DailySource;
  /** Not today's lesson: an earlier day's, or marked revision by the teacher. */
  revision: boolean;
}

/**
 * Which centre's quiz a student plays. Aarna has her own one-to-one class; any
 * other personal student (and a visitor, or staff) gets the quiz for "all".
 */
export function centreFor(student: { name?: string | null; branch?: string | null } | null | undefined): Centre {
  if (!student) return "all";
  const branch = String(student.branch ?? "");
  if (/^aarna\b/i.test(String(student.name ?? "").trim()) || branch === "Aarna") return "Aarna";
  if (branch === "Sarkanda" || branch === "Mangla") return branch;
  return "all";
}

export const CENTRES: { id: Centre; label: string }[] = [
  { id: "Sarkanda", label: "Sarkanda" },
  { id: "Mangla", label: "Mangla" },
  { id: "Aarna", label: "Aarna" },
  { id: "all", label: "Sab" },
];

/** Accepts the quiz itself, { quiz }, or a list (newest wins), and keeps only what can be played. */
export function readQuiz(data: unknown, today = istDate()): DailyQuiz | null {
  let raw: unknown = data;
  if (raw && typeof raw === "object" && "quiz" in raw) raw = (raw as { quiz: unknown }).quiz;
  if (Array.isArray(raw)) {
    raw = raw
      .filter((q) => q && typeof q === "object" && typeof (q as DailyQuiz).date === "string" && (q as DailyQuiz).date <= today)
      .sort((a, b) => ((b as DailyQuiz).date > (a as DailyQuiz).date ? 1 : -1))[0];
  }
  if (!raw || typeof raw !== "object") return null;
  const q = raw as Partial<DailyQuiz>;
  if (typeof q.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(q.date) || q.date > today) return null;
  const items = (Array.isArray(q.items) ? q.items : []).filter(
    (it): it is PracticeItem => isPlayable(it) && (it.type === "mcq" || it.type === "tf")
  );
  if (items.length === 0) return null;
  return {
    date: q.date,
    centre: (q.centre as Centre) ?? "all",
    source: q.source === "revision" ? "revision" : "class",
    title: typeof q.title === "string" && q.title.trim() ? q.title : "Aaj ka Quiz",
    taught: typeof q.taught === "string" ? q.taught : "",
    items: items.slice(0, 15),
  };
}

const result = (quiz: DailyQuiz, from: DailySource, today: string): DailyResult => ({
  quiz,
  from,
  revision: quiz.source === "revision" || quiz.date < today,
});

async function fetchJson(url: string): Promise<{ status: number; data: unknown }> {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { cache: "no-store", signal: ctrl.signal, headers: { Accept: "application/json" } });
    if (!res.ok) return { status: res.status, data: null };
    return { status: res.status, data: await res.json() };
  } finally {
    window.clearTimeout(timer);
  }
}

function readSaved(centre: Centre): DailyQuiz | null {
  try {
    const all = JSON.parse(localStorage.getItem(SAVED_KEY) ?? "{}");
    return all && typeof all === "object" ? readQuiz(all[centre]) : null;
  } catch {
    return null;
  }
}

function save(centre: Centre, quiz: DailyQuiz) {
  try {
    const all = JSON.parse(localStorage.getItem(SAVED_KEY) ?? "{}") ?? {};
    all[centre] = quiz;
    localStorage.setItem(SAVED_KEY, JSON.stringify(all));
  } catch {
    /* a phone with full storage just fetches again next time */
  }
}

/** Never throws: the worst case is the bundled sample. */
export async function loadDaily(centre: Centre): Promise<DailyResult | null> {
  const today = istDate();
  const tryCentres: Centre[] = centre === "all" ? ["all"] : [centre, "all"];
  for (const c of tryCentres) {
    try {
      const { status, data } = await fetchJson(`${DAILY_API_BASE}/api/daily/${encodeURIComponent(c)}`);
      const quiz = status === 200 ? readQuiz(data, today) : null;
      if (quiz) {
        save(centre, quiz);
        return result(quiz, "live", today);
      }
      // Nothing for this centre yet: the quiz for everyone is the next best.
      if (status === 404 || status === 200) continue;
      break;
    } catch {
      break; // offline or timed out: no point asking again for "all"
    }
  }

  const saved = readSaved(centre);
  if (saved) return result(saved, "saved", today);

  try {
    const load = Object.values(SAMPLE)[0];
    const quiz = load ? readQuiz(await load(), today) : null;
    return quiz ? result(quiz, "sample", today) : null;
  } catch {
    return null;
  }
}
