import { useSyncExternalStore } from "react";
import { whyNot } from "./retry";

/**
 * Attendance marks that could not be saved.
 *
 * Kept outside any screen. A mark is tried for fifteen seconds or more, and by
 * then the teacher may be on another day or another screen. The warning used to
 * belong to the screen, so it went away with it, and the mark was lost without
 * a word.
 */
export interface FailedMark {
  studentId: string;
  date: string;
}

interface FailedMarks {
  marks: FailedMark[];
  why: string;
}

const NONE: FailedMarks = { marks: [], why: "" };
let current = NONE;
const listeners = new Set<() => void>();

const set = (next: FailedMarks) => {
  current = next;
  listeners.forEach((listener) => listener());
};

const without = (ids: string[], date: string): FailedMark[] =>
  current.marks.filter((m) => m.date !== date || !ids.includes(m.studentId));

let requests = 0;
/** The last request for each student and day. */
const latest = new Map<string, number>();

/** Call when these are being marked. The answer belongs to this request, and
 *  goes to `markFailed` if its save fails. */
export function startMarking(ids: string[], date: string): number {
  requests += 1;
  for (const id of ids) latest.set(`${id}_${date}`, requests);

  const marks = without(ids, date);
  if (marks.length < current.marks.length) set({ ...current, marks });
  return requests;
}

/** Whether nobody has marked this student again since that request. */
export const isNewestMark = (id: string, date: string, request: number): boolean =>
  latest.get(`${id}_${date}`) === request;

/** Leaves out students marked again since: the newer mark is the one that
 *  counts, and it may well be saved. */
export function markFailed(ids: string[], date: string, request: number, error: unknown): void {
  const lost = ids.filter((id) => isNewestMark(id, date, request));
  if (lost.length === 0) return;
  set({
    marks: [...without(lost, date), ...lost.map((studentId) => ({ studentId, date }))],
    why: whyNot(error),
  });
}

export const dismissFailedMarks = () => set(NONE);

const subscribe = (onChange: () => void) => {
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
  };
};

export const useFailedMarks = (): FailedMarks => useSyncExternalStore(subscribe, () => current);
