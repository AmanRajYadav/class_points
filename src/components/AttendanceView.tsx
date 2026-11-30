import React, { useEffect, useMemo, useState } from "react";
import {
  CalendarCheck,
  Check,
  CheckCheck,
  Clock,
  Loader2,
  Lock,
  RotateCcw,
  ToggleLeft,
  ToggleRight,
  Undo2,
  UserRoundCheck,
  UserRoundX,
  X,
} from "lucide-react";

import { AttendanceStatus, Branch, Student } from "../types";
import { useIstClock } from "../lib/clock";
import { parseDateOnly } from "../lib/storage";
import { useRegister } from "../lib/useRegister";
import { RegisterWaiting } from "./AttendanceAlerts";
import { StudentAvatar } from "./StudentAvatar";
import { AttendanceHistory } from "./AttendanceHistory";
import { SwipeDeck } from "./SwipeDeck";

const CENTRES: Branch[] = ["Mangla", "Sarkanda"];

/**
 * Whether dragging the card marks anybody.
 *
 * Taking the register means holding the phone in one hand and looking at the
 * room, not the screen — and a swipe deck will happily read a stray thumb as a
 * decision about a real student. The switch has to survive a reload, because
 * someone who turns swiping off has decided they do not want it at all, not
 * just for this one register.
 */
const SWIPE_KEY = "fluence_attendance_swipe";

const readSwipePref = (): boolean => {
  try {
    // Off unless switched on. The buttons below the card do the same job with
    // no way to misfire, so the safe mode is the one that cannot silently mark
    // the wrong student — and a wrong mark is worse than a slower register,
    // because nothing on screen tells you it happened.
    return localStorage.getItem(SWIPE_KEY) === "1";
  } catch {
    return false;
  }
};

const writeSwipePref = (enabled: boolean) => {
  try {
    localStorage.setItem(SWIPE_KEY, enabled ? "1" : "0");
  } catch {
    /* Private mode, or storage full. The toggle still works for this session. */
  }
};

interface Props {
  students: Student[];
  editorMode: boolean;
  /** The sign-in works right now, and is not only remembered. */
  signedIn: boolean;
  onUnlockRequest: () => void;
}

export const AttendanceView: React.FC<Props> = ({ students, editorMode, signedIn, onUnlockRequest }) => {
  const [branch, setBranch] = useState<Branch>("Mangla");
  const [mode, setMode] = useState<"today" | "history">("today");
  const { today } = useIstClock();
  /** Null follows the calendar, so a register left open overnight moves on too. */
  const [pickedDate, setPickedDate] = useState<string | null>(null);
  const date = pickedDate ?? today;
  const register = useRegister(date, editorMode && signedIn);
  const [busy, setBusy] = useState(false);
  /** What was marked, in order, with the mark each one replaced, for undo. */
  const [undoStack, setUndoStack] = useState<{ id: string; before?: AttendanceStatus }[]>([]);
  /**
   * Undone, and had no mark before. They count as not marked, but the register
   * keeps the mistaken one until a new one is chosen: only the head may delete
   * from it. "Mark all present" must replace these, although it fills only
   * blanks for everybody else.
   */
  const [reopened, setReopened] = useState<ReadonlySet<string>>(new Set());
  const [swipeEnabled, setSwipeEnabled] = useState<boolean>(readSwipePref);

  const toggleSwipe = () => {
    setSwipeEnabled((prev) => {
      writeSwipePref(!prev);
      return !prev;
    });
  };

  // One-to-one students get a tab of their own, named after them. Their marks
  // could be made on the Mark screen and then never seen or corrected here.
  const branches = [...CENTRES, ...(students.some((s) => s.branch === "Personal") ? (["Personal"] as Branch[]) : [])];
  const nameOf = (b: Branch) =>
    b === "Personal" ? students.filter((s) => s.branch === b).map((s) => s.name).join(", ") : b;

  const roster = useMemo(
    () => students.filter((s) => s.branch === branch),
    [students, branch]
  );

  // Undo saves a mark, so it must never reach a student who is not on screen.
  useEffect(() => setUndoStack([]), [date, branch]);
  useEffect(() => setReopened(new Set()), [date]);

  const { read } = register;
  const markOf = (s: Student): AttendanceStatus | undefined =>
    reopened.has(s.id) ? undefined : register.marks[s.id];
  const pending = read ? roster.filter((s) => !markOf(s)) : [];

  // Anyone given the on-time point is already marked present before this screen
  // opens: a trigger on daily_points writes it the moment the point is awarded,
  // so they never reach `pending` and the deck only holds the real questions.
  // See supabase/13_attendance_from_points.sql.

  const present = roster.filter((s) => markOf(s) === "present").length;
  const absent = roster.filter((s) => markOf(s) === "absent").length;
  const late = roster.filter((s) => markOf(s) === "late").length;

  const apply = (student: Student, status: AttendanceStatus) => {
    setUndoStack((prev) => [...prev, { id: student.id, before: markOf(student) }]);
    setReopened((prev) => new Set([...prev].filter((id) => id !== student.id)));
    void register.mark(student.id, status);
  };

  const undo = () => {
    const last = undoStack[undoStack.length - 1];
    if (!last) return;
    setUndoStack((prev) => prev.slice(0, -1));

    if (last.before) {
      // Put back in the register too. It used to change only the screen.
      void register.mark(last.id, last.before);
    } else {
      setReopened((prev) => new Set([...prev, last.id]));
    }
  };

  const markPresent = async (ids: string[]) => {
    setBusy(true);
    setUndoStack([]);
    // Not the other centre's: theirs have not been marked again.
    setReopened((prev) => new Set([...prev].filter((id) => !ids.includes(id))));
    await register.markMany(ids, "present", reopened);
    setBusy(false);
  };

  if (!editorMode) {
    return (
      <div className="bg-white rounded-3xl border border-slate-200/60 p-8 text-center">
        <div className="w-14 h-14 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto">
          <Lock className="w-7 h-7" />
        </div>
        <h2 className="text-lg font-black text-slate-900 mt-3">Teacher only</h2>
        <p className="text-xs text-slate-400 font-semibold mt-1 max-w-xs mx-auto">
          Unlock editor mode to take the register.
        </p>
        <button
          onClick={onUnlockRequest}
          className="mt-4 px-5 py-2.5 bg-slate-800 hover:bg-slate-900 text-white font-black text-xs rounded-xl shadow transition-all active:scale-95 cursor-pointer"
        >
          Unlock
        </button>
      </div>
    );
  }

  const current = pending[0];

  return (
    <div className="space-y-4">
      {/* Date + branch */}
      <div className="bg-white rounded-3xl border border-slate-200/60 p-4 sm:p-5 space-y-3">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl bg-emerald-50 border border-emerald-100 text-emerald-600 flex items-center justify-center shrink-0">
            <CalendarCheck className="w-5 h-5" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="text-lg font-black text-slate-900 leading-tight">Attendance</h2>
            <p className="text-[10px] text-slate-400 uppercase tracking-widest font-black">
              {mode === "today"
                ? parseDateOnly(date).toLocaleDateString(undefined, {
                    weekday: "long",
                    day: "numeric",
                    month: "long",
                  })
                : "Record so far"}
            </p>
          </div>
          {mode === "today" && (
            <input
              type="date"
              value={date}
              onChange={(e) => e.target.value && setPickedDate(e.target.value === today ? null : e.target.value)}
              className="bg-slate-50 border border-slate-200 rounded-xl px-2.5 py-2 text-xs font-bold focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            />
          )}
        </div>

        <div className="flex bg-slate-100 p-1 rounded-2xl border border-slate-200/60 select-none">
          {(["today", "history"] as const).map((m) => (
            <button
              key={m}
              onClick={() => setMode(m)}
              className={`flex-1 px-3 py-2 rounded-xl text-[11px] font-black uppercase tracking-wider transition-all cursor-pointer ${
                mode === m ? "bg-white text-slate-950 shadow-sm" : "text-slate-500"
              }`}
            >
              {m === "today" ? "Take register" : "History"}
            </button>
          ))}
        </div>

        <div className="flex bg-slate-100 p-1 rounded-2xl border border-slate-200/60 select-none">
          {branches.map((b) => (
            <button
              key={b}
              onClick={() => setBranch(b)}
              className={`flex-1 px-3 py-2 rounded-xl text-[11px] font-black uppercase tracking-wider transition-all cursor-pointer ${
                branch === b ? "bg-indigo-600 text-white shadow-sm" : "text-slate-500"
              }`}
            >
              {nameOf(b)}
              {b !== "Personal" && ` (${students.filter((s) => s.branch === b).length})`}
            </button>
          ))}
        </div>

        {/* Tally */}
        <div className={`items-center gap-1.5 flex-wrap text-[11px] font-black uppercase tracking-wider ${mode === "today" ? "flex" : "hidden"}`}>
          <span className="flex items-center gap-1.5 bg-emerald-50 text-emerald-700 px-2.5 py-1.5 rounded-xl border border-emerald-100 whitespace-nowrap">
            <UserRoundCheck className="w-3.5 h-3.5" /> {present} present
          </span>
          <span className="flex items-center gap-1.5 bg-amber-50 text-amber-700 px-2.5 py-1.5 rounded-xl border border-amber-100 whitespace-nowrap">
            <Clock className="w-3.5 h-3.5" /> {late} late
          </span>
          <span className="flex items-center gap-1.5 bg-rose-50 text-rose-700 px-2.5 py-1.5 rounded-xl border border-rose-100 whitespace-nowrap">
            <UserRoundX className="w-3.5 h-3.5" /> {absent} absent
          </span>
          {pending.length > 0 && (
            <span className="ml-auto text-slate-400">{pending.length} left</span>
          )}
        </div>
      </div>

      {mode === "history" && <AttendanceHistory roster={roster} branch={nameOf(branch)} />}

      {mode === "today" && <RegisterWaiting register={register} />}

      {mode === "today" && !read && !register.readError && (
        <div className="flex justify-center py-12">
          <Loader2 className="w-6 h-6 text-indigo-400 animate-spin" />
        </div>
      )}

      {/* The deck */}
      {mode === "today" && read && current && (
        <>
          <button
            onClick={() => void markPresent(pending.map((s) => s.id))}
            disabled={busy}
            className="w-full flex items-center justify-center gap-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-black text-sm py-3.5 rounded-2xl shadow transition-all active:scale-95 cursor-pointer"
          >
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCheck className="w-4 h-4" />}
            Mark all {pending.length} present
          </button>

          {/* Swipe switch, directly above the card it governs so the thing
              being turned off is the thing you are looking at. */}
          <div className="flex items-center justify-between gap-3 bg-white rounded-2xl border border-slate-200/60 px-3.5 py-2.5">
            <div className="min-w-0">
              <p className="text-[11px] font-black uppercase tracking-widest text-slate-500">
                Swipe to mark
              </p>
              <p className="text-[10px] font-semibold text-slate-400 leading-snug">
                {swipeEnabled ? "Drag the card, or use the buttons" : "Buttons only — the card is frozen"}
              </p>
            </div>
            <button
              onClick={toggleSwipe}
              role="switch"
              aria-checked={swipeEnabled}
              aria-label="Swipe to mark attendance"
              className={`shrink-0 flex items-center gap-1.5 pl-2.5 pr-3 py-2 rounded-xl text-[11px] font-black uppercase tracking-wider transition-all active:scale-95 cursor-pointer border ${
                swipeEnabled
                  ? "bg-indigo-600 border-indigo-600 text-white shadow-sm"
                  : "bg-slate-100 border-slate-200 text-slate-500"
              }`}
            >
              {swipeEnabled ? <ToggleRight className="w-4 h-4" /> : <ToggleLeft className="w-4 h-4" />}
              {swipeEnabled ? "On" : "Off"}
            </button>
          </div>

          <SwipeDeck
            className="h-[340px]"
            items={pending.slice(0, 3)}
            keyOf={(s) => s.id}
            disabled={!swipeEnabled}
            allowUp
            onCommit={(student, dir) =>
              apply(student, dir === "right" ? "present" : dir === "up" ? "late" : "absent")
            }
            tint={{ right: "bg-emerald-100", left: "bg-rose-100", up: "bg-amber-100" }}
            overlay={(dir) => (
              <span
                className={`border-4 font-black text-xl uppercase tracking-wider px-3 py-1 rounded-xl block ${
                  dir === "right"
                    ? "border-emerald-500 text-emerald-500 -rotate-12"
                    : dir === "left"
                      ? "border-rose-500 text-rose-500 rotate-12"
                      : "border-amber-500 text-amber-500"
                }`}
              >
                {dir === "right" ? "Present" : dir === "left" ? "Absent" : "Late"}
              </span>
            )}
            renderItem={(student) => (
              <div className="absolute inset-0 flex flex-col items-center justify-center">
                <div className="p-1.5 rounded-full bg-gradient-to-tr from-emerald-400 via-indigo-500 to-purple-600 shadow-lg">
                  <StudentAvatar presetId={student.avatarId} size="lg" />
                </div>
                <h3 className="text-2xl font-black text-slate-900 mt-3 px-4 text-center truncate max-w-full">
                  {student.name}
                </h3>
                <span className="text-[10px] font-black uppercase tracking-widest text-slate-400 mt-1">
                  {student.branch} Branch
                </span>
                <div className="absolute bottom-4 inset-x-0 flex items-center justify-between px-6 text-[10px] font-black uppercase tracking-widest text-slate-300">
                  {swipeEnabled ? (
                    <>
                      <span>← Absent</span>
                      <span className="text-amber-300">↑ Late</span>
                      <span>Present →</span>
                    </>
                  ) : (
                    <span className="w-full text-center">Use the buttons below</span>
                  )}
                </div>
              </div>
            )}
          />

          {/* Buttons alongside the gestures. Late gets one because an upward
              swipe is the least discoverable of the three, and because tapping
              is easier than swiping when you are holding a phone one-handed. */}
          <div className="flex items-center justify-center gap-3">
            <button
              onClick={() => apply(current, "absent")}
              aria-label="Mark absent"
              className="w-16 h-16 rounded-full bg-white border-2 border-rose-200 text-rose-500 hover:bg-rose-50 shadow-sm flex items-center justify-center transition-all active:scale-90 cursor-pointer"
            >
              <X className="w-7 h-7" strokeWidth={3} />
            </button>

            <button
              onClick={() => apply(current, "late")}
              aria-label="Mark late"
              className="w-14 h-14 rounded-full bg-white border-2 border-amber-200 text-amber-500 hover:bg-amber-50 shadow-sm flex items-center justify-center transition-all active:scale-90 cursor-pointer"
            >
              <Clock className="w-6 h-6" strokeWidth={2.5} />
            </button>

            <button
              onClick={() => apply(current, "present")}
              aria-label="Mark present"
              className="w-16 h-16 rounded-full bg-white border-2 border-emerald-200 text-emerald-500 hover:bg-emerald-50 shadow-sm flex items-center justify-center transition-all active:scale-90 cursor-pointer"
            >
              <Check className="w-7 h-7" strokeWidth={3} />
            </button>
          </div>

          <button
            onClick={undo}
            disabled={undoStack.length === 0}
            className="mx-auto flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wider text-slate-400 hover:text-slate-700 disabled:opacity-30 disabled:pointer-events-none py-2 px-3 transition-colors cursor-pointer"
          >
            <Undo2 className="w-3.5 h-3.5" /> Undo last
          </button>

          {roster.some((s) => reopened.has(s.id)) && (
            <p className="text-center text-[11px] font-bold text-amber-700 bg-amber-50 border border-amber-200 rounded-2xl px-3 py-2">
              Choose the right mark for{" "}
              {roster
                .filter((s) => reopened.has(s.id))
                .map((s) => s.name)
                .join(", ")}
              . Until you do, the register keeps the old one.
            </p>
          )}
        </>
      )}

      {/* Done */}
      {mode === "today" && read && !current && roster.length > 0 && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-3xl p-5 text-center">
          <div className="w-12 h-12 rounded-2xl bg-emerald-600 text-white flex items-center justify-center mx-auto">
            <Check className="w-6 h-6" strokeWidth={3} />
          </div>
          <h3 className="font-black text-emerald-900 mt-2.5">
            {nameOf(branch)} register done
          </h3>
          <p className="text-xs font-bold text-emerald-700 mt-0.5">
            {present} present · {late} late · {absent} absent
          </p>
        </div>
      )}

      {mode === "today" && read && roster.length === 0 && (
        <div className="bg-white rounded-3xl border-2 border-dashed border-slate-200 p-10 text-center">
          <p className="text-sm font-extrabold text-slate-600">No students in {branch}.</p>
        </div>
      )}

      {/* Everyone's state, always visible and always correctable. */}
      {mode === "today" && read && roster.length > 0 && (
        <div className="bg-white rounded-3xl border border-slate-200/60 p-4 sm:p-5">
          <h4 className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-3">
            Tap anyone to change
          </h4>
          <div className="space-y-1.5">
            {roster.map((student) => {
              const status = markOf(student);
              return (
                <button
                  key={student.id}
                  onClick={() =>
                    // Cycles present -> late -> absent -> present, so every
                    // state is reachable by tapping.
                    apply(
                      student,
                      status === "present" ? "late" : status === "late" ? "absent" : "present"
                    )
                  }
                  className="w-full flex items-center gap-3 p-2 rounded-2xl hover:bg-slate-50 transition-all cursor-pointer text-left"
                >
                  <StudentAvatar presetId={student.avatarId} size="xs" />
                  <span className="font-extrabold text-slate-700 text-sm flex-1 truncate">
                    {student.name}
                  </span>
                  <span
                    className={`text-[10px] font-black uppercase tracking-wider px-2.5 py-1.5 rounded-lg border ${
                      status === "present"
                        ? "bg-emerald-50 text-emerald-700 border-emerald-100"
                        : status === "late"
                          ? "bg-amber-50 text-amber-700 border-amber-100"
                          : status === "absent"
                            ? "bg-rose-50 text-rose-700 border-rose-100"
                            : "bg-slate-50 text-slate-400 border-slate-200"
                    }`}
                  >
                    {status ?? "not marked"}
                  </span>
                </button>
              );
            })}
          </div>

          {(present > 0 || absent > 0) && (
            <button
              onClick={() => {
                setReopened((prev) => new Set([...prev].filter((id) => !roster.some((s) => s.id === id))));
                void register.reread();
              }}
              className="mt-3 w-full flex items-center justify-center gap-1.5 text-[10px] font-black uppercase tracking-wider text-slate-400 hover:text-slate-700 py-2 transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" /> Reload from server
            </button>
          )}
        </div>
      )}
    </div>
  );
};
