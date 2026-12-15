import { PostgrestError } from "@supabase/supabase-js";
import { supabase } from "./supabase";
import { AppSettings, AppState, DailyPoint, PointField, Student, TrophyWinner } from "../types";
import { selectAll } from "./paging";
import { currentPeriod, isAppStateShaped } from "./storage";

const currentPeriodDates = () => {
  const period = currentPeriod();
  return { cycleStartDate: period.startDate, cycleEndDate: period.endDate };
};

// ---------------------------------------------------------------------------
// Row <-> app-model mapping. Postgres columns are snake_case, the app is camel.
// `date` columns come back from PostgREST already formatted as "YYYY-MM-DD".
// ---------------------------------------------------------------------------

interface StudentRow {
  id: string;
  name: string;
  avatar_id: number;
  branch: "Mangla" | "Sarkanda" | "Personal";
  created_at: string;
}

interface DailyPointRow {
  id: string;
  student_id: string;
  date: string;
  on_time: number;
  homework: number;
  quiz: number;
  bonus: number;
  streak?: number;
  math_daily?: number;
}

interface TrophyWinnerRow {
  id: string;
  student_id: string | null;
  student_name: string;
  avatar_id: number;
  score: number;
  branch: "Mangla" | "Sarkanda" | "Personal";
  cycle_start_date: string;
  cycle_end_date: string;
  awarded_at: string;
}

interface AppSettingsRow {
  id: number;
  cycle_start_date: string;
  cycle_end_date: string;
  timezone: string;
  teacher_avatar_id: number;
}

const toStudent = (r: StudentRow): Student => ({
  id: r.id,
  name: r.name,
  avatarId: r.avatar_id,
  branch: r.branch,
  createdAt: r.created_at,
});

const fromStudent = (s: Student): StudentRow => ({
  id: s.id,
  name: s.name,
  avatar_id: s.avatarId,
  branch: s.branch,
  created_at: s.createdAt,
});

const toDailyPoint = (r: DailyPointRow): DailyPoint => ({
  id: r.id,
  studentId: r.student_id,
  date: r.date,
  onTime: r.on_time,
  homework: r.homework,
  quiz: r.quiz,
  bonus: r.bonus,
  streak: r.streak,
  mathDaily: r.math_daily,
});

// `streak` and `math_daily` are left out on purpose: the database owns it, and sending it back
// would let a stale offline write undo a bonus awarded since.
const fromDailyPoint = (p: DailyPoint): DailyPointRow => ({
  id: p.id,
  student_id: p.studentId,
  date: p.date,
  on_time: p.onTime,
  homework: p.homework,
  quiz: p.quiz,
  bonus: p.bonus,
});

const toWinner = (r: TrophyWinnerRow): TrophyWinner => ({
  id: r.id,
  studentId: r.student_id ?? "",
  studentName: r.student_name,
  avatarId: r.avatar_id,
  score: r.score,
  branch: r.branch,
  cycleStartDate: r.cycle_start_date,
  cycleEndDate: r.cycle_end_date,
  awardedAt: r.awarded_at,
});

const fromWinner = (w: TrophyWinner): TrophyWinnerRow => ({
  id: w.id,
  student_id: w.studentId || null,
  student_name: w.studentName,
  avatar_id: w.avatarId,
  score: w.score,
  branch: w.branch,
  cycle_start_date: w.cycleStartDate,
  cycle_end_date: w.cycleEndDate,
  awarded_at: w.awardedAt,
});

const toSettings = (r: AppSettingsRow): AppSettings => ({
  cycleStartDate: r.cycle_start_date,
  cycleEndDate: r.cycle_end_date,
  // Defaulted rather than required: a project still on the first version of
  // schema.sql has no timezone column, and the board should still render.
  timezone: r.timezone ?? "Asia/Kolkata",
  teacherAvatarId: r.teacher_avatar_id ?? 0,
});

const fromSettings = (s: AppSettings): AppSettingsRow => ({
  id: 1,
  cycle_start_date: s.cycleStartDate,
  cycle_end_date: s.cycleEndDate,
  timezone: s.timezone,
  teacher_avatar_id: s.teacherAvatarId ?? 0,
});

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export class SchemaMissingError extends Error {
  constructor() {
    super(
      "The ClassPoints tables were not found in your Supabase project. " +
        "Open the Supabase SQL Editor and run supabase/schema.sql once."
    );
    this.name = "SchemaMissingError";
  }
}

const MISSING_TABLE_CODES = new Set(["42P01", "PGRST205", "PGRST106"]);

/**
 * A write that can never succeed as it is: a bad value, a student who no
 * longer exists, a setting this account may not change. Retrying the same
 * request is pointless, so the queue may give up on it, out loud.
 */
export class ServerRejectedError extends Error {
  code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = "ServerRejectedError";
    this.code = code;
  }
}

/**
 * The server did not accept who is asking: nobody is signed in, the session
 * ran out, or the account may not do this. The change itself is fine, so it
 * must be kept until somebody signs in, never thrown away.
 *
 * A phone waking up on a bad connection lands here too. Its hourly token has
 * expired, the refresh cannot get through, and the request goes out as a
 * visitor. Treating that as a refusal used to delete the teacher's taps.
 */
export class SignInNeededError extends Error {
  code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = "SignInNeededError";
    this.code = code;
  }
}

// 42501 is a row level security refusal; PGRST301-303 are a missing, invalid
// or expired token.
const SIGN_IN_CODES = new Set(["42501", "PGRST301", "PGRST302", "PGRST303"]);

/**
 * Codes where the same request really will fail every time:
 *   22xxx  a value the column cannot hold
 *   23xxx  a constraint it breaks
 *   42xxx  a column or function that does not exist
 *   PGRST1xx / PGRST2xx  a request the API cannot understand
 *
 * Everything else (a deadlock, a timeout, too many connections, a restart, a
 * 5xx with no code at all) is the server having a bad moment. Those wait and
 * try again for as long as it takes.
 */
const isPermanent = (code: string): boolean =>
  /^(22|23|42)/.test(code) || /^PGRST[12]/.test(code);

/**
 * What a failed request means. Exported so the rules can be tested without a
 * server.
 */
export const classifyError = (error: { code?: string; message?: string }): Error => {
  const code = error.code ?? "";
  const message = error.message || "The server did not answer.";
  if (SIGN_IN_CODES.has(code)) return new SignInNeededError(message, code);
  if (MISSING_TABLE_CODES.has(code)) return new SchemaMissingError();
  if (isPermanent(code)) return new ServerRejectedError(message, code);
  return new Error(message);
};

const raise = (error: PostgrestError): never => {
  throw classifyError(error);
};

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export const DEFAULT_SETTINGS: AppSettings = {
  ...currentPeriodDates(),
  timezone: "Asia/Kolkata",
  teacherAvatarId: 0,
};

/**
 * Asks the database to close out every period that has finished, crowning the
 * top scorer in each branch. Idempotent, so calling it on every load is safe;
 * a scheduled job runs the same function hourly for when nobody opens the app.
 *
 * Returns only the winners created by this call.
 */
export async function closeDueCycles(): Promise<TrophyWinner[]> {
  const { data, error } = await supabase.rpc("close_due_cycles");
  if (error) {
    // An older schema without the function should not stop the board loading.
    if (MISSING_TABLE_CODES.has(error.code) || error.code === "PGRST202") return [];
    raise(error);
  }
  return ((data ?? []) as TrophyWinnerRow[]).map(toWinner);
}

/** Loads the entire scoreboard. The dataset is tiny, so a full read is both
 *  simplest and the most reliable way to stay in sync. */
export async function fetchAppState(): Promise<AppState> {
  const [students, points, winners, settings] = await Promise.all([
    // A student who has left keeps their history in the database but is off every list.
    supabase.from("students").select("*").is("left_on", null).order("branch").order("name"),
    // Never a bare select: this table passed 1,000 rows on 22 Nov 2026. See paging.ts.
    selectAll<DailyPointRow>("daily_points", "*"),
    supabase.from("trophy_winners").select("*").order("awarded_at", { ascending: false }),
    supabase.from("app_settings").select("*").eq("id", 1).maybeSingle(),
  ]);

  if (students.error) raise(students.error);
  if (points.error) raise(points.error);
  if (winners.error) raise(winners.error);
  if (settings.error) raise(settings.error);

  const pointsById: Record<string, DailyPoint> = {};
  for (const row of points.data ?? []) {
    const p = toDailyPoint(row);
    pointsById[p.id] = p;
  }

  return {
    students: ((students.data ?? []) as StudentRow[]).map(toStudent),
    points: pointsById,
    history: ((winners.data ?? []) as TrophyWinnerRow[]).map(toWinner),
    settings: settings.data
      ? toSettings(settings.data as AppSettingsRow)
      : DEFAULT_SETTINGS,
  };
}

// ---------------------------------------------------------------------------
// Writes
//
// Every operation is an idempotent upsert keyed by a stable primary key, so a
// queued write can be replayed after a dropped connection without duplicating
// anything. That property is what makes the offline queue in useAppState safe.
//
// A points write carries ONE field, the one that was tapped. It used to carry
// the whole day as this device remembered it, so a phone that was missing the
// row, or a few seconds behind, put every other field back to what it thought
// they were. On 30 Nov 2026 a tap on "On time" erased the homework points
// saved 51 seconds earlier that way.
// ---------------------------------------------------------------------------

export type WriteOp =
  | {
      kind: "setPoint";
      studentId: string;
      date: string;
      field: PointField;
      value: number;
      /** When it was tapped, to tell which of two open copies came last. Stays on the phone. */
      at?: number;
    }
  | { kind: "upsertStudent"; student: Student }
  | { kind: "deleteStudent"; studentId: string }
  | { kind: "insertWinners"; winners: TrophyWinner[] }
  | { kind: "updateSettings"; settings: AppSettings }
  | { kind: "restore"; state: AppState }
  | { kind: "wipeAll" };

const POINT_COLUMN: Record<PointField, string> = {
  onTime: "on_time",
  homework: "homework",
  quiz: "quiz",
  bonus: "bonus",
};

/**
 * The same change, made to the copy on this device.
 *
 * The board always shows the server's data with every unsaved change laid on
 * top. A refresh that lands between a tap and its save therefore cannot make
 * the tap disappear, which used to happen on a slow connection.
 */
export function applyOpLocally(state: AppState, op: WriteOp): AppState {
  switch (op.kind) {
    case "setPoint": {
      const key = `${op.studentId}_${op.date}`;
      const current: DailyPoint = state.points[key] ?? {
        id: key,
        studentId: op.studentId,
        date: op.date,
        onTime: 0,
        homework: 0,
        quiz: 0,
        bonus: 0,
      };
      return { ...state, points: { ...state.points, [key]: { ...current, [op.field]: op.value } } };
    }

    case "upsertStudent": {
      const known = state.students.some((s) => s.id === op.student.id);
      return {
        ...state,
        students: known
          ? state.students.map((s) => (s.id === op.student.id ? op.student : s))
          : [...state.students, op.student],
      };
    }

    case "deleteStudent": {
      const points: Record<string, DailyPoint> = {};
      for (const [key, p] of Object.entries(state.points)) {
        if (p.studentId !== op.studentId) points[key] = p;
      }
      return { ...state, students: state.students.filter((s) => s.id !== op.studentId), points };
    }

    case "insertWinners": {
      const have = new Set(state.history.map((w) => w.id));
      return { ...state, history: [...op.winners.filter((w) => !have.has(w.id)), ...state.history] };
    }

    case "updateSettings":
      return { ...state, settings: op.settings };

    case "restore": {
      const students = new Set(state.students.map((s) => s.id));
      const winners = new Set(state.history.map((w) => w.id));
      return {
        ...state,
        students: [...state.students, ...op.state.students.filter((s) => !students.has(s.id))],
        points: { ...op.state.points, ...state.points },
        history: [...state.history, ...op.state.history.filter((w) => !winners.has(w.id))],
      };
    }

    case "wipeAll":
      return { ...state, students: [], points: {}, history: [] };
  }
}

const FIELDS: PointField[] = ["onTime", "homework", "quiz", "bonus"];

const KINDS = new Set<unknown>([
  "setPoint",
  "upsertStudent",
  "deleteStudent",
  "insertWinners",
  "updateSettings",
  "restore",
  "wipeAll",
] satisfies WriteOp["kind"][]);

/**
 * Reads back a queue saved by this build or an older one.
 *
 * Older builds stored a whole day per tap ("upsertPoint"), and nothing in it
 * says which field was the one tapped. Its zeros may simply be things that
 * phone did not know, so only the points it was giving are kept. Anything
 * unrecognisable is left out rather than allowed to block the queue.
 */
export function readStoredOps(value: unknown): WriteOp[] {
  if (!Array.isArray(value)) return [];

  return value.flatMap((entry: unknown): WriteOp[] => {
    if (!entry || typeof entry !== "object") return [];
    const op = entry as { kind?: unknown; point?: Partial<DailyPoint> };

    if (op.kind === "upsertPoint") {
      const { studentId, date } = op.point ?? {};
      if (!studentId || !date) return [];
      return FIELDS.flatMap((field): WriteOp[] => {
        const value = Number(op.point?.[field]);
        return Number.isFinite(value) && value !== 0
          ? [{ kind: "setPoint", studentId, date, field, value }]
          : [];
      });
    }

    // Deleted everything before writing. What it held is added instead.
    if (op.kind === "replaceAll") {
      const state = (entry as { state?: unknown }).state;
      return isAppStateShaped(state) ? [{ kind: "restore", state }] : [];
    }

    return KINDS.has(op.kind) ? [entry as WriteOp] : [];
  });
}

export async function applyWriteOp(op: WriteOp): Promise<void> {
  switch (op.kind) {
    case "setPoint": {
      const { error } = await supabase
        .from("daily_points")
        // Only the columns named here are touched. A day that does not exist
        // yet is created with zeros in the rest; one that does keeps them.
        // Keyed on (student, day), the row's real identity: the database writes
        // this table too (homework uploads, streaks).
        .upsert(
          {
            id: `${op.studentId}_${op.date}`,
            student_id: op.studentId,
            date: op.date,
            [POINT_COLUMN[op.field]]: op.value,
            updated_at: new Date().toISOString(),
          },
          { onConflict: "student_id,date" }
        );
      if (error) raise(error);
      return;
    }

    case "upsertStudent": {
      const { error } = await supabase.from("students").upsert(fromStudent(op.student));
      if (error) raise(error);
      return;
    }

    case "deleteStudent": {
      // daily_points cascades; trophy_winners keeps the row with a null fk.
      const { error } = await supabase.from("students").delete().eq("id", op.studentId);
      if (error) raise(error);
      return;
    }

    case "insertWinners": {
      if (op.winners.length === 0) return;
      // ignoreDuplicates leans on the (branch, cycle_start, cycle_end) unique
      // index so a re-render or a second device cannot crown the same cycle twice.
      const { error } = await supabase
        .from("trophy_winners")
        .upsert(op.winners.map(fromWinner), {
          onConflict: "branch,cycle_start_date,cycle_end_date",
          ignoreDuplicates: true,
        });
      if (error) raise(error);
      return;
    }

    case "updateSettings": {
      const { error } = await supabase
        .from("app_settings")
        .upsert({ ...fromSettings(op.settings), updated_at: new Date().toISOString() });
      if (error) raise(error);
      return;
    }

    case "restore": {
      // Adds what is missing. Nothing that is there now is changed or deleted.
      //
      // Restoring used to delete everything first. Deleting the students also
      // deletes every homework, the whole register and the link between each
      // login and its student, and no backup contains those. It then failed
      // part-way on the points of a student who had left, and tried again from
      // the deleting.
      const { students, points, history } = op.state;
      const keep = { ignoreDuplicates: true };

      if (students.length > 0) {
        const { error } = await supabase
          .from("students")
          .upsert(students.map(fromStudent), { ...keep, onConflict: "id" });
        if (error) raise(error);
      }

      // Points need their student. A backup can hold points of one who has left
      // without holding the student.
      const known = await selectAll<{ id: string }>("students", "id");
      if (known.error) raise(known.error);
      const ids = new Set((known.data ?? []).map((s) => s.id));
      const rows = Object.values(points)
        .filter((p) => ids.has(p.studentId))
        .map(fromDailyPoint);
      for (let i = 0; i < rows.length; i += 500) {
        const { error } = await supabase
          .from("daily_points")
          .upsert(rows.slice(i, i + 500), { ...keep, onConflict: "student_id,date" });
        if (error) raise(error);
      }

      if (history.length > 0) {
        const { error } = await supabase.from("trophy_winners").upsert(history.map(fromWinner), {
          ...keep,
          onConflict: "branch,cycle_start_date,cycle_end_date",
        });
        if (error) raise(error);
      }
      return;
    }

    case "wipeAll": {
      // `neq` on the primary key matches every row; PostgREST refuses an
      // unfiltered delete.
      const winners = await supabase.from("trophy_winners").delete().neq("id", "");
      if (winners.error) raise(winners.error);
      const points = await supabase.from("daily_points").delete().neq("id", "");
      if (points.error) raise(points.error);
      const students = await supabase.from("students").delete().neq("id", "");
      if (students.error) raise(students.error);
      return;
    }
  }
}

// ---------------------------------------------------------------------------
// Realtime
// ---------------------------------------------------------------------------

let channelCount = 0;

/**
 * Calls `onChange` whenever another device changes one of `tables`, and after
 * every reconnect: changes made while the connection was down are never
 * replayed. Returns an unsubscribe function.
 *
 * Every subscription gets a name of its own. Supabase hands back an existing
 * channel of the same name, even one that is still closing, and a closing
 * channel never opens again. Reusing a name therefore left a screen without
 * live updates, with nothing to show for it.
 */
export function subscribeToTables(name: string, tables: string[], onChange: () => void): () => void {
  const channel = supabase.channel(`${name}-${++channelCount}`);

  for (const table of tables) {
    channel.on("postgres_changes", { event: "*", schema: "public", table }, onChange);
  }

  let connectedBefore = false;
  channel.subscribe((status) => {
    if (status !== "SUBSCRIBED") return;
    if (connectedBefore) onChange();
    connectedBefore = true;
  });
  return () => {
    void supabase.removeChannel(channel);
  };
}

/** Calls `onChange` whenever any device writes to the scoreboard. */
export const subscribeToChanges = (onChange: () => void): (() => void) =>
  subscribeToTables("classpoints-sync", ["students", "daily_points", "trophy_winners", "app_settings"], onChange);
