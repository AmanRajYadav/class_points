import { useCallback, useEffect, useRef, useState } from "react";
import { AttendanceStatus } from "../types";
import { fetchAttendance, markAttendance, markAttendanceBulk, savedMark } from "./hub";
import { friendlyError, NO_INTERNET, NO_SIGN_IN_YET, untilDone } from "./retry";

type Marks = Record<string, AttendanceStatus>;

/** Whose marks could not be saved, and why. */
interface Failed {
  ids: string[];
  why: string;
}
const NONE: Failed = { ids: [], why: "" };

/**
 * One day's register, for the Mark and Attendance screens.
 *
 * A mark shows at once and is saved behind the screen. Marks do not wait for
 * the internet the way points do, so the screen must never go on showing one
 * that was not saved: it is taken off again, back to what the register last
 * said, and the student stays named until somebody marks them again.
 *
 * Reading is repeated until it works. An empty register that was never read
 * must not be mistaken for a day nobody has marked.
 */
export function useRegister(date: string, signedIn: boolean) {
  const [marks, setMarks] = useState<Marks>({});
  /** Whether `marks` really is the register, and not just empty so far. */
  const [read, setRead] = useState(false);
  const [readError, setReadError] = useState("");
  const [failed, setFailed] = useState<Failed>(NONE);
  const [again, setAgain] = useState(0);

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
      setReadError(friendlyError(e));
      return false;
    }
  }, [date]);

  useEffect(() => {
    setMarks({});
    setRead(false);
    setReadError("");
    setFailed(NONE);
  }, [date]);

  // Only with a working sign-in. Without one the server answers with an empty
  // register and no error. A sign-in renewed later starts this again.
  useEffect(() => (signedIn ? untilDone(readOnce) : undefined), [readOnce, signedIn, again]);

  /** Reads the register again behind the screen, and keeps trying. */
  const reread = useCallback(async () => {
    if (!(await readOnce())) setAgain((n) => n + 1);
  }, [readOnce]);

  const couldNotSave = (ids: string[], status: AttendanceStatus, error: unknown) => {
    if (shownDate.current !== date) return;
    setMarks((prev) => {
      const next = { ...prev };
      for (const id of ids) {
        // A newer mark may be showing, and that one may well be saved.
        if (next[id] !== status) continue;
        const before = savedMark(id, date);
        if (before) next[id] = before;
        else delete next[id];
      }
      return next;
    });
    const why = friendlyError(error);
    setFailed((prev) => ({
      ids: [...new Set([...prev.ids, ...ids])],
      // "Nothing is lost" is true for points. These marks have to be made again.
      why: why === NO_INTERNET ? "The internet is weak." : why,
    }));
  };

  const noLongerFailed = (ids: string[]) =>
    setFailed((prev) =>
      prev.ids.some((id) => ids.includes(id)) ? { ...prev, ids: prev.ids.filter((id) => !ids.includes(id)) } : prev
    );

  const show = (ids: string[], status: AttendanceStatus) => {
    noLongerFailed(ids);
    setMarks((prev) => ({ ...prev, ...Object.fromEntries(ids.map((id) => [id, status])) }));
  };

  const mark = async (studentId: string, status: AttendanceStatus): Promise<void> => {
    show([studentId], status);
    try {
      await markAttendance(studentId, date, status);
    } catch (e) {
      couldNotSave([studentId], status, e);
      void reread();
    }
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
    show(ids, status);
    try {
      await Promise.all([
        markAttendanceBulk(
          ids.filter((id) => !replacing.has(id)),
          date,
          status
        ),
        ...ids.filter((id) => replacing.has(id)).map((id) => markAttendance(id, date, status)),
      ]);
    } catch (e) {
      couldNotSave(ids, status, e);
    }
    // Read back rather than assumed: a mark made on another phone stays.
    await reread();
  };

  return {
    marks,
    read,
    /** Why there is no register yet, once that is known. */
    readError: read ? "" : signedIn ? readError : NO_SIGN_IN_YET,
    failed,
    dismissFailed: () => setFailed(NONE),
    mark,
    markMany,
    reread,
  };
}
