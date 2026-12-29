import { holdReload } from "./busy";
import { istDate } from "./clock";
import { classifyError, ServerRejectedError } from "./db";
import { selectAll } from "./paging";
import { asMyself, FinalError, requireSignIn, withRetries } from "./retry";
import { supabase } from "./supabase";
import {
  AttendanceRecord,
  AttendanceStatus,
  Resource,
  ResourceKind,
} from "../types";

// ---------------------------------------------------------------------------
// Row mapping. Postgres is snake_case, the app is camelCase.
// ---------------------------------------------------------------------------

/* eslint-disable @typescript-eslint/no-explicit-any */

const toResource = (r: any): Resource => ({
  id: r.id,
  kind: r.kind,
  title: r.title,
  description: r.description,
  url: r.url,
  body: r.body,
  boardId: r.board_id,
  classLevel: r.class_level,
  subjectId: r.subject_id,
  chapterId: r.chapter_id,
  branch: r.branch,
  dueDate: r.due_date,
  pinned: r.pinned,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const fromResource = (r: Partial<Resource>) => ({
  ...(r.id ? { id: r.id } : {}),
  kind: r.kind,
  title: r.title,
  description: r.description ?? null,
  url: r.url ?? null,
  body: r.body ?? null,
  board_id: r.boardId ?? null,
  class_level: r.classLevel ?? null,
  subject_id: r.subjectId ?? null,
  chapter_id: r.chapterId ?? null,
  branch: r.branch ?? null,
  due_date: r.dueDate ?? null,
  pinned: r.pinned ?? false,
});

const toAttendance = (r: any): AttendanceRecord => ({
  id: r.id,
  studentId: r.student_id,
  date: r.date,
  status: r.status,
  note: r.note,
});

/** Distinguishes "the Hub tables aren't installed yet" from a real failure. */
export class HubSchemaMissingError extends Error {
  constructor() {
    super("The Hub tables were not found. Run supabase/02_hub.sql in the Supabase SQL editor.");
    this.name = "HubSchemaMissingError";
  }
}

const MISSING = new Set(["42P01", "PGRST205", "PGRST106"]);

const guard = (error: any) => {
  if (!error) return;
  if (MISSING.has(error.code)) throw new HubSchemaMissingError();

  // 42501 is an RLS refusal, which for this app means exactly one thing: the
  // teacher session is gone. Reaching it mid-task is plausible — a token
  // refresh can fail after the screen has already been unlocked — and the raw
  // Postgres wording explains nothing to the person holding the phone.
  if (error.code === "42501") {
    throw new Error("Your teacher session has expired. Unlock again to save this.");
  }

  throw new Error(error.message ?? String(error));
};

// ---------------------------------------------------------------------------
// Resources
// ---------------------------------------------------------------------------

export interface ResourceQuery {
  kinds?: ResourceKind[];
  /** Matched against title and description, case-insensitively. */
  search?: string;
  limit?: number;
}

export async function fetchResources(q: ResourceQuery = {}): Promise<Resource[]> {
  let query = supabase.from("resources").select("*");

  if (q.kinds?.length) query = query.in("kind", q.kinds);

  if (q.search?.trim()) {
    // Escape PostgREST's or() delimiters so a comma or paren in the query
    // cannot break out of the filter expression.
    const term = q.search.trim().replace(/[,()\\]/g, " ");
    query = query.or(`title.ilike.%${term}%,description.ilike.%${term}%,body.ilike.%${term}%`);
  }

  const { data, error } = await query
    .order("pinned", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(q.limit ?? 200);

  guard(error);
  return (data ?? []).map(toResource);
}

export async function saveResource(r: Partial<Resource>): Promise<void> {
  guard((await supabase.from("resources").upsert(fromResource(r))).error);
}

export async function deleteResource(id: string): Promise<void> {
  guard((await supabase.from("resources").delete().eq("id", id)).error);
}

/** Counts per kind, for the badges on the master menu tiles. */
export async function fetchKindCounts(): Promise<Record<string, number>> {
  const { data, error } = await supabase.from("resources").select("kind");
  guard(error);

  const counts: Record<string, number> = {};
  for (const row of (data ?? []) as { kind: string }[]) {
    counts[row.kind] = (counts[row.kind] ?? 0) + 1;
  }
  return counts;
}

// ---------------------------------------------------------------------------
// Attendance
// ---------------------------------------------------------------------------

export async function fetchAttendance(from: string, to: string): Promise<AttendanceRecord[]> {
  const startedAt = performance.now();
  const { data, error } = await asMyself(() =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    selectAll<any>("attendance", "*", (q) => q.gte("date", from).lte("date", to))
  );
  guard(error);
  return withOwnMarks((data ?? []).map(toAttendance), from, to, startedAt);
}

/** One day's punctuality signal for one student, read from the points table. */
export interface PunctualityRow {
  studentId: string;
  date: string;
  onTime: number;
}

/**
 * On-time points over a range.
 *
 * A student marked present whose row here has `on_time = 0` arrived late — the
 * two tables already record the same fact, so the register can report lateness
 * without it being entered twice. The row has to exist: a day with no points
 * entered at all means unknown, not late.
 */
export async function fetchPunctuality(from: string, to: string): Promise<PunctualityRow[]> {
  const { data, error } = await selectAll<{
    id: string;
    student_id: string;
    date: string;
    on_time: number;
  }>("daily_points", "id,student_id,date,on_time", (q) => q.gte("date", from).lte("date", to));
  guard(error);
  return (data ?? []).map((r) => ({
    studentId: r.student_id,
    date: r.date,
    onTime: r.on_time,
  }));
}

let savesInProgress = 0;
/** How many attendance saves are still being tried. */
export const attendanceSaves = (): number => savesInProgress;

const saveAttendance = (
  rows: { id: string; student_id: string; date: string; status: AttendanceStatus }[],
  onlyBlanks: boolean
): Promise<void> => {
  // Unlike points, a mark that is still being tried is kept nowhere else.
  const letGo = holdReload();
  savesInProgress += 1;
  return withRetries(async () => {
    await requireSignIn();
    const { error } = await supabase
      .from("attendance")
      .upsert(rows, { onConflict: "student_id,date", ignoreDuplicates: onlyBlanks });
    if (!error) return;

    const failure = classifyError(error);
    // 23505: another save of the same mark landed at the same instant. Trying
    // again finds it there and updates it.
    if (failure instanceof ServerRejectedError && error.code !== "23505") {
      throw new FinalError(error.message);
    }
    throw failure;
  }).finally(() => {
    savesInProgress -= 1;
    letGo();
  });
};

const attendanceRow = (studentId: string, date: string, status: AttendanceStatus) => ({
  id: `${studentId}_${date}`,
  student_id: studentId,
  date,
  status,
});

/** The mark each student should end up with, while it is being saved. */
const wantedMark = new Map<string, AttendanceStatus>();
const savingMark = new Map<string, Promise<void>>();

interface OwnMark {
  studentId: string;
  date: string;
  status: AttendanceStatus;
  /** Infinity while it is being saved. From performance.now(), which no change
   *  of the phone's clock can move. */
  savedAt: number;
}
/** Marks made on this phone, with the last one for each student and day. */
const ownMarks = new Map<string, OwnMark>();

/** What the register itself last said. */
const registerSays = new Map<string, AttendanceStatus>();

/** The mark to go back to when a new one could not be saved. */
export const savedMark = (studentId: string, date: string): AttendanceStatus | undefined =>
  registerSays.get(`${studentId}_${date}`);

/**
 * What was read, with the marks on top that a read begun at `startedAt` may
 * have missed. Reading the register again must never make a mark jump back
 * while it is still on its way.
 */
const withOwnMarks = (
  records: AttendanceRecord[],
  from: string,
  to: string,
  startedAt: number
): AttendanceRecord[] => {
  const inRange = (date: string) => date >= from && date <= to;
  for (const key of [...registerSays.keys()]) if (inRange(key.slice(-10))) registerSays.delete(key);

  const byKey = new Map<string, AttendanceRecord>();
  for (const record of records) {
    const key = `${record.studentId}_${record.date}`;
    byKey.set(key, record);
    registerSays.set(key, record.status);
  }
  for (const [key, { studentId, date, status, savedAt }] of ownMarks) {
    if (!inRange(date) || savedAt < startedAt) continue;
    byKey.set(key, { note: null, ...byKey.get(key), id: key, studentId, date, status });
    if (savedAt !== Infinity) registerSays.set(key, status);
  }
  return [...byKey.values()];
};

/** The last tap on "On time" for each student and day, on the student's card. */
const cardOnTime = new Map<string, boolean>();
/** The late or absent mark that such a tap replaced. */
const replacedByCard = new Map<string, AttendanceStatus>();

/** Saves one student's mark. */
export function markAttendance(
  studentId: string,
  date: string,
  status: AttendanceStatus
): Promise<void> {
  // This mark is newer than anything the card did. Without this, taking back an
  // old On time could turn the "late" chosen here into the "absent" before it.
  cardOnTime.delete(`${studentId}_${date}`);
  replacedByCard.delete(`${studentId}_${date}`);
  return saveMark(studentId, date, status);
}

/**

 * Absent is three taps on the Mark screen, and each used to be sent on its own.
 * They could arrive in the wrong order and leave "late" in the register with
 * "absent" on the screen. Now one save runs at a time for each student and day,
 * and it always finishes with the last mark that was tapped.
 */
function saveMark(studentId: string, date: string, status: AttendanceStatus): Promise<void> {
  const key = `${studentId}_${date}`;
  wantedMark.set(key, status);
  ownMarks.set(key, { studentId, date, status, savedAt: Infinity });

  const running = savingMark.get(key);
  if (running) return running;

  const run = async () => {
    try {
      for (;;) {
        const next = wantedMark.get(key) ?? status;
        try {
          await saveAttendance([attendanceRow(studentId, date, next)], false);
        } catch (error) {
          // A newer mark was tapped meanwhile, so that is the one that counts.
          if (wantedMark.get(key) !== next) continue;
          ownMarks.delete(key);
          throw error;
        }
        registerSays.set(key, next);
        if (wantedMark.get(key) === next) {
          ownMarks.set(key, { studentId, date, status: next, savedAt: performance.now() });
          return;
        }
      }
    } finally {
      wantedMark.delete(key);
      savingMark.delete(key);
    }
  };
  const saving = run();
  savingMark.set(key, saving);
  return saving;
}

/**
 * Marks everyone who has no mark yet, in one round trip.
 *
 * Only blanks are filled. "Mark the rest absent" goes by what this phone knows,
 * and a mark it had not seen yet must not be replaced.
 */
export async function markAttendanceBulk(
  studentIds: string[],
  date: string,
  status: AttendanceStatus
): Promise<void> {
  if (studentIds.length === 0) return;
  await saveAttendance(
    studentIds.map((studentId) => attendanceRow(studentId, date, status)),
    true
  );
}

/**
 * Keeps the register in step with "On time" on a student's card.
 *
 * On time corrects a late or absent mark. Taking the point back, perhaps
 * because it was the wrong button, puts that mark back. A blank is left to the
 * database, which fills it in by itself.
 */
export async function followCardOnTime(studentId: string, date: string, onTime: boolean): Promise<void> {
  const key = `${studentId}_${date}`;
  cardOnTime.set(key, onTime);

  if (!onTime) {
    const before = replacedByCard.get(key);
    replacedByCard.delete(key);
    if (before) await saveMark(studentId, date, before);
    return;
  }

  const mark = (await fetchAttendance(date, date)).find((r) => r.studentId === studentId)?.status;
  // Taken back, or marked on another screen, while the register was being read.
  if (!cardOnTime.get(key)) return;
  if (mark === "late" || mark === "absent") {
    replacedByCard.set(key, mark);
    await saveMark(studentId, date, "present");
  }
}

// ---------------------------------------------------------------------------
// Activity
//
// Both writes go through security-definer functions, so a student's anonymous
// session needs no table privileges. Neither can be read back without the
// teacher session.
// ---------------------------------------------------------------------------

/** Fire-and-forget: a failed heartbeat must never interrupt anything. */
export async function recordVisit(studentId: string): Promise<void> {
  try {
    await supabase.rpc("record_visit", { p_student_id: studentId });
  } catch {
    /* ignore */
  }
}

export interface GameSessionInput {
  studentId: string | null;
  mode: "practice" | "survival";
  level: string;
  topics: string[];
  score: number;
  total: number;
  bestStreak: number;
  durationSeconds: number;
}

export async function recordGameSession(input: GameSessionInput): Promise<void> {
  try {
    await supabase.rpc("record_game_session", {
      p_student_id: input.studentId,
      p_game: "swipe_maths",
      p_mode: input.mode,
      p_level: input.level,
      p_topics: input.topics,
      p_score: input.score,
      p_total: input.total,
      p_best_streak: input.bestStreak,
      p_duration_seconds: input.durationSeconds,
    });
  } catch {
    /* a lost session record is not worth showing an error over */
  }
}

// ---------------------------------------------------------------------------
// Math Daily and the daily quiz
//
// Same function, same XP sum as Swipe Maths (record_game_session, computed in
// the database), so the existing leaderboard counts practice with no change
// to the schema. Only `game` tells them apart: "practice_path" for a lesson,
// "daily_quiz" for the day's quiz.
// ---------------------------------------------------------------------------

export type PracticeGame = "practice_path" | "daily_quiz";

export interface PracticeSessionInput {
  studentId: string | null;
  game: PracticeGame;
  /** Average item difficulty, 1 to 3. */
  difficulty: number;
  /** e.g. ["Ch 8/Trig table"]. */
  topics: string[];
  score: number;
  total: number;
  bestStreak: number;
  durationSeconds: number;
}

/**
 * Difficulty as one of the levels the database multiplies by: only "hard"
 * (×2) and "legend" (×3) change the sum, so an average of 2.5 or more is hard.
 */
export const practiceLevel = (difficulty: number): "easy" | "medium" | "hard" =>
  difficulty >= 2.5 ? "hard" : difficulty >= 1.5 ? "medium" : "easy";

const practiceArgs = (input: PracticeSessionInput) => ({
  p_student_id: input.studentId,
  p_game: input.game,
  p_mode: "practice",
  p_level: practiceLevel(input.difficulty),
  p_topics: input.topics,
  p_score: Math.max(0, Math.round(input.score)),
  p_total: Math.max(0, Math.round(input.total)),
  p_best_streak: Math.max(0, Math.round(input.bestStreak)),
  p_duration_seconds: Math.max(0, Math.round(input.durationSeconds)),
});

const OUTBOX_KEY = "fluence_practice_outbox_v1";
type Pending = { id: string; studentId: string; args: ReturnType<typeof practiceArgs>; at: number };

const readOutbox = (): Pending[] => {
  try {
    const list = JSON.parse(localStorage.getItem(OUTBOX_KEY) ?? "[]");
    return Array.isArray(list) ? list.filter((p) => p && typeof p.id === "string" && typeof p.studentId === "string" && p.args) : [];
  } catch {
    return [];
  }
};
const writeOutbox = (list: Pending[]) => {
  try {
    if (list.length) localStorage.setItem(OUTBOX_KEY, JSON.stringify(list.slice(-20)));
    else localStorage.removeItem(OUTBOX_KEY);
  } catch {
    /* ignore */
  }
};

/** Could not be sent (no internet, sign-in not renewed yet), as against refused by the server. */
const notSent = (error: unknown): boolean => {
  const e = error as { code?: unknown; message?: unknown } | null;
  const code = typeof e?.code === "string" ? e.code : "";
  const text = typeof e?.message === "string" ? e.message : String(error ?? "");
  return !code || /failed to fetch|load failed|network|abort|timed? ?out|sign-in|connection/i.test(text);
};

/** One try, as the signed-in student. Resolves to the XP the database gave. */
async function sendPractice(args: ReturnType<typeof practiceArgs>): Promise<number | null> {
  // Over weak internet the sign-in may not be renewed yet, and the call would
  // then go out as a visitor and count for nobody.
  await requireSignIn();
  const { data, error } = await supabase.rpc("record_game_session", args);
  if (error) throw error;
  return typeof data === "number" ? data : data == null ? null : Number(data) || null;
}

/**
 * Records a finished lesson or daily quiz.
 *
 * Sent once and never retried on the spot: record_game_session inserts a row,
 * and an answer lost on the way back would otherwise count one lesson several
 * times. A student's round that could not go out waits in this phone's outbox
 * and is sent the next time the same student opens practice
 * (flushPracticeOutbox). A visitor's round is recorded once, as anonymous
 * practice, and earns nobody anything.
 */
export async function recordPracticeSession(
  input: PracticeSessionInput
): Promise<{ xp: number | null; queued: boolean; refused: boolean }> {
  const args = practiceArgs(input);
  if (!input.studentId) {
    try {
      await supabase.rpc("record_game_session", args);
    } catch {
      /* anonymous practice is not worth an error */
    }
    return { xp: null, queued: false, refused: false };
  }
  try {
    const xp = await sendPractice(args);
    return { xp, queued: false, refused: false };
  } catch (error) {
    if (!notSent(error)) return { xp: null, queued: false, refused: true };
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    writeOutbox([...readOutbox(), { id, studentId: input.studentId, args, at: Date.now() }]);
    return { xp: null, queued: true, refused: false };
  }
}

/** This student finished a round today that has not reached the server yet. */
export const practiceWaitingToday = (studentId: string): boolean =>
  readOutbox().some((p) => p.studentId === studentId && istDate(0, p.at) === istDate());

let flushing = false;

/** Sends rounds saved while offline, for this student only. Returns how many went. */
export async function flushPracticeOutbox(studentId: string | null): Promise<number> {
  if (!studentId || flushing) return 0;
  flushing = true;
  let sent = 0;
  try {
    const week = 7 * 86_400_000;
    writeOutbox(readOutbox().filter((p) => Date.now() - p.at < week));
    for (;;) {
      // Read afresh each time: a round finished meanwhile is added, not overwritten.
      const next = readOutbox().find((p) => p.studentId === studentId);
      if (!next) break;
      try {
        await sendPractice(next.args);
        sent++;
      } catch (error) {
        if (notSent(error)) break; // still offline: try again next visit
        // Refused by the server: it would be refused every time, so it goes.
      }
      writeOutbox(readOutbox().filter((p) => p.id !== next.id));
    }
  } finally {
    flushing = false;
  }
  return sent;
}

export interface ActivityDay {
  studentId: string;
  date: string;
  visits: number;
  lastSeen: string;
}

export interface GameSessionRow {
  id: string;
  studentId: string | null;
  /** "swipe_maths", "practice_path" or "daily_quiz". */
  game: string;
  mode: string | null;
  level: string | null;
  topics: string[] | null;
  score: number;
  total: number;
  bestStreak: number;
  durationSeconds: number | null;
  finishedAt: string;
}

export async function fetchActivity(from: string, to: string): Promise<ActivityDay[]> {
  const { data, error } = await asMyself(() =>
    selectAll<any>("student_activity", "id,student_id,date,visits,last_seen", (q) =>
      q.gte("date", from).lte("date", to)
    )
  );
  guard(error);
  return (data ?? []).map((r) => ({
    studentId: r.student_id,
    date: r.date,
    visits: r.visits,
    lastSeen: r.last_seen,
  }));
}

export async function fetchGameSessions(from: string, limit = 300): Promise<GameSessionRow[]> {
  const { data, error } = await supabase
    .from("game_sessions")
    .select("*")
    .gte("finished_at", from)
    .order("finished_at", { ascending: false })
    .limit(limit);
  guard(error);
  return ((data ?? []) as any[]).map((r) => ({
    id: r.id,
    studentId: r.student_id,
    game: r.game ?? "swipe_maths",
    mode: r.mode,
    level: r.level,
    topics: r.topics,
    score: r.score,
    total: r.total,
    bestStreak: r.best_streak,
    durationSeconds: r.duration_seconds,
    finishedAt: r.finished_at,
  }));
}
