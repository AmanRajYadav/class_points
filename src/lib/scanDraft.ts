import { PageSettings } from "./scan";

/**
 * Scanned pages, kept on the phone until they have been sent.
 *
 * A phone short of memory closes a page that is in the background without
 * asking. A call, the gallery or a locked screen in the middle of scanning
 * could cost a child all of their pages, and they had to start again. Each page
 * is now saved as it is taken, and is still there the next time the same
 * homework is opened.
 *
 * Everything here may fail (private mode, a full phone), and nothing depends
 * on it: without storage, scanning works exactly as it did before.
 */

const DB_NAME = "fluence-scans";
const STORE = "pages";
const KEEP_MS = 3 * 24 * 60 * 60 * 1000;

export interface DraftPage extends PageSettings {
  id: string;
  /** Position in the homework. Larger is later. */
  order: number;
  source: Blob;
  thumb: string;
}

interface StoredPage extends DraftPage {
  key: string;
  savedAt: number;
}

const openDb = (): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: "key" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("Storage is busy."));
  });

/** Some iPhones open storage and then never answer. Sending must not wait for that. */
const GIVE_UP_MS = 2500;

/** Runs one transaction. Answers `fallback` if storage is not available. */
const run = <T>(
  mode: IDBTransactionMode,
  fallback: T,
  work: (store: IDBObjectStore, done: (value: T) => void) => void
): Promise<T> =>
  Promise.race([
    transact(mode, fallback, work),
    new Promise<T>((resolve) => window.setTimeout(() => resolve(fallback), GIVE_UP_MS)),
  ]);

async function transact<T>(
  mode: IDBTransactionMode,
  fallback: T,
  work: (store: IDBObjectStore, done: (value: T) => void) => void
): Promise<T> {
  let db: IDBDatabase | null = null;
  try {
    db = await openDb();
    const opened = db;
    return await new Promise<T>((resolve, reject) => {
      let result = fallback;
      const tx = opened.transaction(STORE, mode);
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
      work(tx.objectStore(STORE), (value) => {
        result = value;
      });
    });
  } catch (error) {
    console.warn("[scan draft]", error);
    return fallback;
  } finally {
    db?.close();
  }
}

const keyOf = (draft: string, id: string) => `${draft}|${id}`;
const rangeOf = (draft: string) => IDBKeyRange.bound(`${draft}|`, `${draft}|￿`);

/** Answers whether the page really is safe on the phone. */
export const savePage = (draft: string, page: DraftPage): Promise<boolean> =>
  run<boolean>("readwrite", false, (store, done) => {
    const stored: StoredPage = { ...page, key: keyOf(draft, page.id), savedAt: Date.now() };
    store.put(stored).onsuccess = () => done(true);
  });

export const deletePages = (draft: string, ids: string[]): Promise<void> =>
  run<void>("readwrite", undefined, (store) => {
    for (const id of ids) store.delete(keyOf(draft, id));
  });

/** How many pages of one homework are waiting. Does not read the pages. */
export const countPages = (draft: string): Promise<number> =>
  run<number>("readonly", 0, (store, done) => {
    const request = store.count(rangeOf(draft));
    request.onsuccess = () => done(request.result);
  });

/**
 * The saved pages of one homework, in order. Also clears out old ones.
 *
 * Takes as long as it needs: nothing waits for it, and giving up early would
 * hide pages that are there.
 */
export const loadDraft = async (draft: string): Promise<DraftPage[]> => {
  const saved = await transact<DraftPage[]>("readwrite", [], (store, done) => {
    const pages: DraftPage[] = [];
    const tooOld = Date.now() - KEEP_MS;
    const request = store.openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) {
        done(pages.sort((a, b) => a.order - b.order));
        return;
      }
      const { key, savedAt, ...page } = cursor.value as StoredPage;
      if (savedAt < tooOld) cursor.delete();
      else if (key.startsWith(`${draft}|`)) pages.push(page);
      cursor.continue();
    };
  });
  return Promise.all(saved.map(inMemory));
};

/** On an iPhone, a photo read from storage is still the stored file, and saving
 *  its page again (after a rotate, say) takes that file away. So it is copied. */
const inMemory = async (page: DraftPage): Promise<DraftPage> => {
  try {
    const bytes = await page.source.arrayBuffer();
    return { ...page, source: new Blob([bytes], { type: page.source.type || "image/jpeg" }) };
  } catch {
    return page;
  }
};
