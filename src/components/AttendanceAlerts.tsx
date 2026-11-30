import React from "react";
import { istDate } from "../lib/clock";
import { dismissFailedMarks, useFailedMarks } from "../lib/failedMarks";
import { parseDateOnly } from "../lib/storage";
import { useRegister } from "../lib/useRegister";
import { Student } from "../types";

/**
 * Attendance that could not be saved. Over every screen and above the bottom
 * bar, so it is seen wherever the teacher has got to.
 */
export const FailedAttendance: React.FC<{ students: Student[] }> = ({ students }) => {
  const { marks, why } = useFailedMarks();
  if (marks.length === 0) return null;

  const names = marks.map(({ studentId, date }) => {
    const name = students.find((s) => s.id === studentId)?.name ?? "a student";
    if (date === istDate()) return name;
    const day = parseDateOnly(date).toLocaleDateString(undefined, { day: "numeric", month: "short" });
    return `${name} (${day})`;
  });

  return (
    <div
      role="alert"
      className="fixed inset-x-3 bottom-24 lg:bottom-6 z-50 mx-auto max-w-md bg-red-600 text-white rounded-2xl shadow-xl p-3.5 text-xs font-bold flex items-center justify-between gap-3"
    >
      <span>
        Attendance was not saved for {names.join(", ")}. {why} Please mark {marks.length > 1 ? "them" : "it"} again.
      </span>
      <button
        onClick={dismissFailedMarks}
        className="shrink-0 bg-white text-red-700 px-3 py-2 rounded-xl text-[11px] font-black uppercase tracking-wider cursor-pointer"
      >
        OK
      </button>
    </div>
  );
};

/** Why the Mark or Attendance screen has no register yet. */
export const RegisterWaiting: React.FC<{ register: ReturnType<typeof useRegister> }> = ({ register }) =>
  register.readError ? (
    <div className="bg-amber-50 border border-amber-200 rounded-2xl p-3.5 text-xs font-bold text-amber-800 flex items-center justify-between gap-3">
      <span>The register has not opened yet. {register.readError}</span>
      <button onClick={() => void register.reread()} className="shrink-0 underline underline-offset-2 cursor-pointer">
        Try now
      </button>
    </div>
  ) : null;
