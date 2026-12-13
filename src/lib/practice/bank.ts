import { isPlayable, PracticeItem } from "./types";

/**
 * The question bank: src/data/practice/*.json, one file per chapter
 * (ch0.json for Basics, ch1.json ... ch14.json). A file is a list of items
 * in the shared contract, or { "items": [...] }.
 *
 * Each file is its own small download, fetched the first time its chapter is
 * opened, so the whole book never sits in the app's first load. The chapter a
 * file belongs to is read from its name; a file without a number in its name
 * is opened whenever any chapter is, and its items are sorted by their own
 * `chapter` field.
 *
 * The files are fetched as plain JSON (their URLs come from the build), not
 * imported as scripts: the browser remembers a script that failed to arrive
 * for as long as the page is open, so after a chapter was opened without
 * internet, "Dobara try karo" could never work until the app was closed.
 * A fetch is asked afresh each time.
 */

const FILES = import.meta.glob<string>("../../data/practice/*.json", { query: "?url", import: "default", eager: true });

async function fetchFile(url: string): Promise<unknown> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Chapter file: ${res.status}`);
  return res.json();
}

const chapterOfFile = (path: string): number | null => {
  const m = /ch(?:apter)?[\s_-]*(\d{1,2})[^/]*\.json$/i.exec(path);
  return m ? Number(m[1]) : null;
};

/** NCERT Class 10 Mathematics (2026-27), with Basics as chapter 0. */
export const CHAPTERS: { no: number; name: string }[] = [
  { no: 0, name: "Basics: tables, squares and more" },
  { no: 1, name: "Real Numbers" },
  { no: 2, name: "Polynomials" },
  { no: 3, name: "Pair of Linear Equations in Two Variables" },
  { no: 4, name: "Quadratic Equations" },
  { no: 5, name: "Arithmetic Progressions" },
  { no: 6, name: "Triangles" },
  { no: 7, name: "Coordinate Geometry" },
  { no: 8, name: "Introduction to Trigonometry" },
  { no: 9, name: "Some Applications of Trigonometry" },
  { no: 10, name: "Circles" },
  { no: 11, name: "Areas Related to Circles" },
  { no: 12, name: "Surface Areas and Volumes" },
  { no: 13, name: "Statistics" },
  { no: 14, name: "Probability" },
];

/** Chapters that have a file of their own. Known without downloading anything. */
export function chaptersWithContent(): Set<number> {
  const out = new Set<number>();
  let loose = false;
  for (const path of Object.keys(FILES)) {
    const ch = chapterOfFile(path);
    if (ch === null) loose = true;
    else out.add(ch);
  }
  // A loose file could hold any chapter, so none can be ruled out.
  if (loose) CHAPTERS.forEach((c) => out.add(c.no));
  return out;
}

const cache = new Map<number, Promise<PracticeItem[]>>();

const itemsOf = (data: unknown): unknown[] => {
  if (Array.isArray(data)) return data;
  if (data && typeof data === "object" && Array.isArray((data as { items?: unknown[] }).items)) {
    return (data as { items: unknown[] }).items;
  }
  return [];
};

/** Every playable item of one chapter. Throws only if a file could not be downloaded. */
export function loadChapter(chapter: number): Promise<PracticeItem[]> {
  const have = cache.get(chapter);
  if (have) return have;

  const paths = Object.keys(FILES).filter((p) => {
    const ch = chapterOfFile(p);
    return ch === chapter || ch === null;
  });
  const job = Promise.all(paths.map((p) => fetchFile(FILES[p]))).then((datas) => {
    const seen = new Set<string>();
    const out: PracticeItem[] = [];
    for (const data of datas) {
      for (const raw of itemsOf(data)) {
        if (!isPlayable(raw) || raw.chapter !== chapter || seen.has(raw.id)) continue;
        seen.add(raw.id);
        out.push(raw);
      }
    }
    return out;
  });
  // A failed download is not remembered, so going back and opening it again retries.
  job.catch(() => cache.delete(chapter));
  cache.set(chapter, job);
  return job;
}

// ---------------------------------------------------------------------------
// Units and lessons
// ---------------------------------------------------------------------------

export interface Lesson {
  id: string;
  chapter: number;
  unit: string;
  /** 1-based, inside its unit. */
  no: number;
  items: PracticeItem[];
}

export interface Unit {
  name: string;
  lessons: Lesson[];
}

/**
 * How many lessons a unit of `n` items becomes: as close to 8-10 items each as
 * whole lessons allow. 11 or 12 stay one lesson (cut in two they would be 6s),
 * 14 becomes 7 + 7, 24 becomes 8 + 8 + 8. On a tie, the shorter lessons.
 */
export function lessonCount(n: number): number {
  let best = 1;
  let bestCost = Infinity;
  for (let k = 1; k <= Math.max(1, Math.ceil(n / 7)); k++) {
    let cost = 0;
    for (let i = 0; i < k; i++) {
      const size = Math.floor(n / k) + (i < n % k ? 1 : 0);
      cost += Math.max(0, 8 - size) + Math.max(0, size - 10);
    }
    if (cost <= bestCost) {
      best = k;
      bestCost = cost;
    }
  }
  return best;
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40) || "unit";

/**
 * Deals a lesson's items so the types alternate (mcq, match, fill, ...)
 * instead of arriving in blocks, keeping each type's own order.
 */
function mixTypes(items: PracticeItem[]): PracticeItem[] {
  const byType = new Map<string, PracticeItem[]>();
  for (const it of items) {
    const list = byType.get(it.type) ?? [];
    list.push(it);
    byType.set(it.type, list);
  }
  const queues = [...byType.values()];
  const out: PracticeItem[] = [];
  while (out.length < items.length) {
    for (const q of queues) {
      const next = q.shift();
      if (next) out.push(next);
    }
  }
  return out;
}

/** Units in the order they first appear in the bank; lessons ramp up in difficulty. */
export function buildUnits(chapter: number, items: PracticeItem[]): Unit[] {
  const order: string[] = [];
  const byUnit = new Map<string, PracticeItem[]>();
  for (const it of items) {
    const name = (it.unit || "Practice").trim();
    if (!byUnit.has(name)) {
      byUnit.set(name, []);
      order.push(name);
    }
    byUnit.get(name)!.push(it);
  }

  return order.map((name) => {
    const list = byUnit.get(name)!;
    // Stable: equal difficulty keeps the bank's own order.
    const ramp = list.map((it, i) => ({ it, i })).sort((a, b) => (a.it.difficulty ?? 2) - (b.it.difficulty ?? 2) || a.i - b.i).map((x) => x.it);
    const count = lessonCount(ramp.length);
    const lessons: Lesson[] = [];
    let start = 0;
    for (let n = 0; n < count; n++) {
      const size = Math.floor(ramp.length / count) + (n < ramp.length % count ? 1 : 0);
      const chunk = ramp.slice(start, start + size);
      start += size;
      lessons.push({
        id: `ch${chapter}-${slug(name)}-${n + 1}`,
        chapter,
        unit: name,
        no: n + 1,
        items: mixTypes(chunk),
      });
    }
    return { name, lessons };
  });
}

export const averageDifficulty = (items: PracticeItem[]): number =>
  items.length === 0 ? 1 : items.reduce((s, it) => s + (it.difficulty ?? 1), 0) / items.length;
