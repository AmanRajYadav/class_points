import { useCallback, useEffect, useRef, useState } from "react";
import { AttendanceStatus } from "../types";
import { isNewestMark, markFailed, startMarking, useFailedMarks } from "./failedMarks";
import { fetchAttendance, markAttendance, markAttendanceBulk, savedMark } from "./hub";
import { NO_SIGN_IN_YET, untilDone, whyNot } from "./retry";

type Marks = Record<string, AttendanceStatus>;

/**
 * One day's register, for the Mark and Attendance screens.
 *
 * A mark shows at once and is saved behind the screen. Marks do not wait for
 * the internet the way points do, so the screen must never go on showing one
 * that was not saved: it is taken off again, back to what the register last
 * said, and the student is named until somebody marks them again.
 *
 * Reading is repeated until it works. An empty register that was never read
 * must not be mistaken for a day nobody has marked.
 */
export function useRegister(date: string, signedIn: boolean) {
  const [marks, setMarks] = useState<Marks>({});
  /** Whether `marks` really is the register, and not just empty so far. */
  const [read, setRead] = useState(false);
  const [readError, setReadError] = useState("");
  const [again, setAgain] = useState(0);
  const failed = useFailedMarks();

  const shownDate = useRef(date);
  shownDate.current = date;
  /** Counts reads, so a slow answer cannot replace a newer one. */
  const readCount = useRef(0);

  const readOnce = useCallback(async (): Promise<boolean> => {
    if (shownDate.current !== date) return true;
    const mine = ++readCount.current;
    const outdated = () => mine !== readCount.current || shownDate.current !== date;
    try {
      const rows = await fetchAttendance(date, date);
      if (outdated()) return true;
      setMarks(Object.fromEntries(rows.map((r) => [r.studentId, r.status])));
      setRead(true);
      setReadError("");
      return true;
    } catch (e) {
      if (outdated()) return true;
      setReadError(whyNot(e));
      return false;
    }
  }, [date]);

  useEffect(() => {
    setMarks({});
    setRead(false);
    setReadError("");
  }, [date]);

  // Only with a working sign-in. Without one the server answers with an empty
  // register and no error. A sign-in renewed later starts this again.
  useEffect(() => (signedIn ? untilDone(readOnce) : undefined), [readOnce, signedIn, again]);

  /** Reads the register again behind the screen, and keeps trying. */
  const reread = useCallback(async () => {
    if (!(await readOnce())) setAgain((n) => n + 1);
  }, [readOnce]);

  // A mark that could not be saved comes off the screen. That may be one made
  // before this screen was closed and opened again.
  useEffect(() => {
    const ids = failed.marks.filter((m) => m.date === date).map((m) => m.studentId);
    if (ids.length === 0) return;
    setMarks((prev) => {
      const next = { ...prev };
      for (const id of ids) {
        const before = savedMark(id, date);
        if (before) next[id] = before;
        else delete next[id];
      }
      return next;
    });
    void reread();
  }, [failed, date, reread]);

  const show = (ids: string[], status: AttendanceStatus) =>
    setMarks((prev) => ({ ...prev, ...Object.fromEntries(ids.map((id) => [id, status])) }));

  const mark = async (studentId: string, status: AttendanceStatus): Promise<void> => {
    const request = startMarking([studentId], date);
    show([studentId], status);
    await markAttendance(studentId, date, status).catch((e) => markFailed([studentId], date, request, e));
  };

  /**
   * "present", for a student who has just been given the On time point.
   *
   * The point is kept on the phone until it is saved, and the database then
   * fills in "present" by itself. This is only needed to correct an earlier
   * late or absent, so it is simply tried until it works, with no warning. The
   * warning asked for one more tap, which would have turned On time into Late
   * and taken the 50 points away.
   */
  const markOnTime = (studentId: string): void => {
    const request = startMarking([studentId], date);
    show([studentId], "present");
    untilDone(async () => {
      if (isNewestMark(studentId, date, request)) await markAttendance(studentId, date, "present");
      return true;
    });
  };

  /**
   * Marks many at once. Only blanks are filled, so a mark made on another phone
   * stays, except for `replacing`, whose mark is known to be wrong.
   */
  const markMany = async (
    ids: string[],
    status: AttendanceStatus,
    replacing: ReadonlySet<string> = new Set()
  ): Promise<void> => {
    if (ids.length === 0) return;
    const request = startMarking(ids, date);
    show(ids, status);

    // Each on its own: one that fails says nothing about the others.
    const blanks = ids.filter((id) => !replacing.has(id));
    await Promise.all([
      markAttendanceBulk(blanks, date, status).catch((e) => markFailed(blanks, date, request, e)),
      ...ids
        .filter((id) => replacing.has(id))
        .map((id) => markAttendance(id, date, status).catch((e) => markFailed([id], date, request, e))),
    ]);
    // Read back rather than assumed: a mark made on another phone stays.
    await reread();
  };

  return {
    marks,
    read,
    /** Why there is no register yet, once that is known. */
    readError: read ? "" : signedIn ? readError : NO_SIGN_IN_YET,
    mark,
    markOnTime,
    markMany,
    reread,
  };
}
