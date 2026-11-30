import React from "react";
import { useRegister } from "../lib/useRegister";
import { Student } from "../types";

/** What is wrong with the register, above the Mark and Attendance screens. */
export const NotSaved: React.FC<{
  register: ReturnType<typeof useRegister>;
  students: Student[];
}> = ({ register, students }) => {
  const { failed, readError } = register;
  const names = failed.ids.map((id) => students.find((s) => s.id === id)?.name ?? "a student").join(", ");

  return (
    <>
      {names && (
        <div
          role="alert"
          className="bg-red-50 border border-red-200 rounded-2xl p-3.5 text-xs font-bold text-red-700 flex items-center justify-between gap-3"
        >
          <span>
            Attendance was not saved for {names}. {failed.why} Please mark {failed.ids.length > 1 ? "them" : "it"} again.
          </span>
          <button onClick={register.dismissFailed} className="shrink-0 underline underline-offset-2 cursor-pointer">
            OK
          </button>
        </div>
      )}
      {readError && (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-3.5 text-xs font-bold text-amber-800 flex items-center justify-between gap-3">
          <span>The register has not opened yet. {readError}</span>
          <button onClick={() => void register.reread()} className="shrink-0 underline underline-offset-2 cursor-pointer">
            Try now
          </button>
        </div>
      )}
    </>
  );
};
