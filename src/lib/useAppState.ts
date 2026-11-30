import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, TrophyWinner } from "../types";
import {
  applyOpLocally,
  applyWriteOp,
  closeDueCycles,
  fetchAppState,
  readStoredOps,
  ServerRejectedError,
  SignInNeededError,
  subscribeToChanges,
  WriteOp,
} from "./db";
import { isSupabaseConfigured, supabase } from "./supabase";
import { formatDateString, parseDateOnly, readCachedState, writeCachedState } from "./storage";

export type SyncStatus =
  | "loading"
  | "synced"
  | "saving"
  | "pending" // queued writes waiting for the network
  | "offline" // showing cached data, never reached the server
  | "error";

/** Produces the next state plus the writes that reproduce it server-side. */
export type Mutator = (prev: AppState) => { next: AppState; ops: WriteOp[] } | null;

const RETRY_DELAYS_MS = [1000, 3000, 8000, 20000, 60000];

/** How many times the server may refuse one write before it is given up on. */
const MAX_REFUSALS = 3;

const retryDelay = (attempt: number) =>
  RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)];

/**
 * Unsaved changes, one list for each open copy of the app.
 *
 * The installed app and a browser tab share this storage. With one list
 * between them, each wrote its own copy over the other's, and a change could be
 * lost, or an old one sent again later over a newer one. Now each copy keeps
 * its own list, and picks up the list of any copy that has been closed.
 */
const QUEUE_PREFIX = "classpoints_pending_ops_";
const QUEUE_KEY = `${QUEUE_PREFIX}v2_${Math.random().toString(36).slice(2)}`;

const readQueue = (key: string): WriteOp[] => {
  try {
    const raw = localStorage.getItem(key);
    return raw ? readStoredOps(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
};

const persistQueue = (ops: WriteOp[]) => {
  try {
    if (ops.length === 0) localStorage.removeItem(QUEUE_KEY);
    else localStorage.setItem(QUEUE_KEY, JSON.stringify(ops));
  } catch {
    /* cache-only failure; the in-memory queue still drains this session */
  }
};

let queueClaimed = false;

/** Shows other copies that this list is in use. The browser drops the lock by
 *  itself when this copy closes, however it closes. */
const claimQueue = () => {
  if (queueClaimed || !navigator.locks) return;
  queueClaimed = true;
  void navigator.locks.request(QUEUE_KEY, () => new Promise<never>(() => {})).catch(() => undefined);
};

/** Passes on the lists of copies that have closed. `take` must store them
 *  before it returns, because the original is deleted right after. */
async function takeAbandonedQueues(take: (ops: WriteOp[]) => void): Promise<void> {
  let keys: string[];
  try {
    keys = Object.keys(localStorage).filter((key) => key.startsWith(QUEUE_PREFIX) && key !== QUEUE_KEY);
  } catch {
    return;
  }

  for (const key of keys) {
    const move = () => {
      const ops = readQueue(key);
      if (ops.length > 0) take(ops);
      localStorage.removeItem(key);
    };
    try {
      // Browsers without locks cannot tell, so there the list is simply taken.
      if (!navigator.locks) move();
      else await navigator.locks.request(key, { ifAvailable: true }, (lock) => (lock ? move() : undefined));
    } catch {
      /* storage is blocked; nothing was moved */
    }
  }
}

/** Names the one value a points change writes. */
const pointKey = (op: WriteOp): string | null =>
  op.kind === "setPoint" ? `${op.studentId}|${op.date}|${op.field}` : null;

const FIELD_LABEL = { onTime: "On time", homework: "Homework", quiz: "Quiz", bonus: "Bonus" } as const;

/** A lost change in words, so the person who made it knows what to redo. */
const describeOp = (op: WriteOp, state: AppState | null): string => {
  switch (op.kind) {
    case "setPoint": {
      const name = state?.students.find((s) => s.id === op.studentId)?.name ?? "a student";
      const day = parseDateOnly(op.date).toLocaleDateString(undefined, { day: "numeric", month: "short" });
      return `${FIELD_LABEL[op.field]} for ${name} on ${day}`;
    }
    case "upsertStudent":
      return `the details of ${op.student.name}`;
    case "deleteStudent":
      return "removing a student";
    case "insertWinners":
      return "the trophy";
    case "updateSettings":
      return "the settings";
    case "restore":
      return "restoring the backup";
    case "wipeAll":
      return "clearing the scoreboard";
  }
};

/**
 * Owns the scoreboard: loads it from Supabase, applies edits optimistically,
 * and drains a durable write queue so marks made on flaky classroom wifi are
 * not lost.
 *
 * ONE RULE: what is on screen is the server's data with every change that has
 * not been saved yet laid on top. Supabase stays authoritative, the local copy
 * is a cache that every successful fetch overwrites, and no refresh, however
 * late it lands, can make a tap disappear.
 */
export function useAppState() {
  const [state, setState] = useState<AppState | null>(null);
  const [status, setStatus] = useState<SyncStatus>("loading");
  const [error, setError] = useState<Error | null>(null);
  /** Why there is nothing to show at all. Null while still trying. */
  const [bootError, setBootError] = useState<Error | null>(null);
  const [pendingCount, setPendingCount] = useState<number>(0);
  const [celebration, setCelebration] = useState<TrophyWinner[]>([]);
  /** Changes are waiting for somebody to sign in, not for the network. */
  const [needsSignIn, setNeedsSignIn] = useState(false);
  /** Changes the server would not take. Shown until dismissed. */
  const [lostChanges, setLostChanges] = useState<string[]>([]);

  const queueRef = useRef<WriteOp[]>([]);
  const flushingRef = useRef(false);
  const retryTimerRef = useRef<number | null>(null);
  const attemptRef = useRef(0);
  /** Times the server has refused the write at the head of the queue. */
  const refusalsRef = useRef(0);
  /** When each points value was last changed in this copy of the app, saved or not. */
  const changedAtRef = useRef(new Map<string, number>());

  /** The load under way, if any. There is never more than one. */
  const loadingRef = useRef<Promise<void> | null>(null);
  /** Something changed while that load was running, so it must run again. */
  const loadAgainRef = useRef(false);
  /**
   * Writes confirmed while a load was running. That load may have read the
   * table before them, so they are laid on top of what it brings back.
   */
  const savedDuringLoadRef = useRef<WriteOp[]>([]);
  const loadFailuresRef = useRef(0);
  const loadTimerRef = useRef<number | null>(null);
  const loadRef = useRef<(opts?: { background?: boolean }) => Promise<void>>(async () => {});

  const mountedRef = useRef(true);
  /** Calendar day the rollover check last ran, to keep it to once a day. */
  const lastRolloverCheckRef = useRef<string | null>(null);

  /**
   * Shadow copy of `state` that is readable synchronously. Mutations need the
   * current scoreboard *outside* a setState updater: StrictMode invokes those
   * updaters twice, which would enqueue every write to Supabase twice.
   */
  const stateRef = useRef<AppState | null>(null);

  const commit = useCallback((next: AppState) => {
    stateRef.current = next;
    setState(next);
    writeCachedState(next);
  }, []);

  /** Shows `base` (the server's copy, or the cached one) plus unsaved changes. */
  const commitWithUnsaved = useCallback(
    (base: AppState, alsoApply: WriteOp[] = []) => {
      commit([...alsoApply, ...queueRef.current].reduce(applyOpLocally, base));
    },
    [commit]
  );

  const syncQueueCount = useCallback(() => {
    setPendingCount(queueRef.current.length);
  }, []);

  // -- queue draining ------------------------------------------------------

  /**
   * Whether to stop trying to save `op`. Only for a write that cannot succeed
   * as it is. A dropped connection, a busy server or an expired sign-in never
   * costs anybody their points.
   */
  const shouldGiveUp = useCallback(async (op: WriteOp, err: unknown): Promise<boolean> => {
    if (err instanceof ServerRejectedError) return ++refusalsRef.current >= MAX_REFUSALS;

    // Points always wait for a teacher to sign in. Anything else may simply be
    // beyond this account, and then signing in again would change nothing.
    if (err instanceof SignInNeededError && op.kind !== "setPoint") {
      const { data } = await supabase.auth.getSession();
      return data.session !== null && ++refusalsRef.current >= MAX_REFUSALS;
    }
    return false;
  }, []);

  // Annotated explicitly: `flush` schedules itself for retry, and a
  // self-referential useCallback infers as `any` and quietly poisons the type
  // of everything downstream of it (enqueue, mutate, the whole hook).
  const flush: () => Promise<void> = useCallback(async () => {
    if (flushingRef.current || queueRef.current.length === 0) return;
    flushingRef.current = true;
    if (retryTimerRef.current) window.clearTimeout(retryTimerRef.current);
    retryTimerRef.current = null;
    if (mountedRef.current) setStatus("saving");

    try {
      while (queueRef.current.length > 0) {
        // Peek, don't shift: a failed op must stay at the head so ordering
        // survives a retry.
        const op = queueRef.current[0];
        try {
          await applyWriteOp(op);
          if (loadingRef.current) savedDuringLoadRef.current.push(op);
        } catch (opErr) {
          if (!(await shouldGiveUp(op, opErr))) throw opErr;
          console.warn("Giving up on a change the server keeps refusing:", opErr, op);
          if (mountedRef.current) {
            const what = describeOp(op, stateRef.current);
            setLostChanges((prev) => (prev.includes(what) ? prev : [...prev, what]));
          }
        }
        refusalsRef.current = 0;
        attemptRef.current = 0;
        // Not slice(1): a closed copy's changes may have been put in front meanwhile.
        queueRef.current = queueRef.current.filter((queued) => queued !== op);
        persistQueue(queueRef.current);
        if (mountedRef.current) syncQueueCount();
      }

      if (mountedRef.current) {
        setError(null);
        setNeedsSignIn(false);
        setStatus("synced");
        // See what the database made of it: it adds streaks, keeps uploaded
        // homework, and never had a change it refused. Realtime usually
        // reports this too, but a phone's socket may be asleep.
        void loadRef.current({ background: true });
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setError(err instanceof Error ? err : new Error(String(err)));
      setNeedsSignIn(err instanceof SignInNeededError);
      setStatus(navigator.onLine ? "error" : "pending");

      retryTimerRef.current = window.setTimeout(() => {
        void flush();
      }, retryDelay(attemptRef.current));
      attemptRef.current += 1;
    } finally {
      flushingRef.current = false;
    }
  }, [shouldGiveUp, syncQueueCount]);

  const enqueue: (ops: WriteOp[]) => void = useCallback(
    (ops: WriteOp[]) => {
      if (ops.length === 0) return;
      const at = Date.now();
      const stamped = ops.map((op) => (op.kind === "setPoint" ? { ...op, at } : op));
      for (const op of stamped) {
        const key = pointKey(op);
        if (key) changedAtRef.current.set(key, at);
      }
      queueRef.current = [...queueRef.current, ...stamped];
      persistQueue(queueRef.current);
      syncQueueCount();
      void flush();
    },
    [flush, syncQueueCount]
  );

  /**
   * Applies a local change immediately and queues the matching write. The
   * updater returns the next state plus the operations that reproduce it
   * server-side.
   */
  const mutate: (updater: Mutator) => void = useCallback(
    (updater: Mutator) => {
      const prev = stateRef.current;
      if (!prev) return;
      const result = updater(prev);
      if (!result) return;
      commit(result.next);
      enqueue(result.ops);
    },
    [commit, enqueue]
  );

  // -- loading -------------------------------------------------------------

  const loadOnce = useCallback(
    async (background: boolean) => {
      savedDuringLoadRef.current = [];
      // Only the very first load has nothing to show. After that the board
      // stays up and the badge keeps telling the truth about unsaved changes.
      if (!background && queueRef.current.length === 0) setStatus("loading");

      try {
        // Ask the database to close out any period that ended while nobody had
        // the app open. Idempotent, but not free — realtime echoes call load()
        // constantly during marking, so only check once per calendar day (and
        // on any foreground load). The hourly cron job covers a board that is
        // left open across a rollover without ever reloading.
        const today = formatDateString(new Date());
        let closed: TrophyWinner[] = [];
        if (!background || lastRolloverCheckRef.current !== today) {
          lastRolloverCheckRef.current = today;
          // A failed period check must not take the whole board offline: the
          // hourly server job closes periods anyway.
          try {
            closed = await closeDueCycles();
          } catch (e) {
            console.warn("closeDueCycles failed; the hourly job will close the period", e);
          }
          if (!mountedRef.current) return;
        }

        const fresh = await fetchAppState();
        if (!mountedRef.current) return;
        commitWithUnsaved(fresh, savedDuringLoadRef.current);
        setBootError(null);
        loadFailuresRef.current = 0;
        if (loadTimerRef.current) window.clearTimeout(loadTimerRef.current);
        loadTimerRef.current = null;

        if (queueRef.current.length === 0) {
          setError(null);
          setStatus("synced");
        } else if (flushingRef.current) {
          setStatus("saving");
        }

        if (closed.length > 0) setCelebration(closed);
      } catch (err) {
        if (!mountedRef.current) return;
        const failure = err instanceof Error ? err : new Error(String(err));
        setError(failure);
        loadFailuresRef.current += 1;

        // Fall back to the cache so the board is still readable, but say so.
        if (!stateRef.current) {
          const cached = readCachedState();
          if (cached) commitWithUnsaved(cached);
        }
        if (!stateRef.current) {
          setBootError(failure);
          setStatus("error");
        } else if (queueRef.current.length === 0 && (!background || loadFailuresRef.current >= 2)) {
          // One missed background refresh is not worth a warning; two are.
          setStatus("offline");
        }

        // Keep trying by itself. Waiting for the user to switch apps and come
        // back left phones showing an old score all evening.
        if (loadTimerRef.current) window.clearTimeout(loadTimerRef.current);
        loadTimerRef.current = window.setTimeout(() => {
          loadTimerRef.current = null;
          void loadRef.current({ background: true });
        }, retryDelay(loadFailuresRef.current));
      }
    },
    [commitWithUnsaved]
  );

  /**
   * Refreshes the board. Waking a phone fires three events at once and every
   * tap echoes back over realtime, so calls that arrive while one is running
   * are folded into a single run after it. One at a time also means an older
   * answer can never land on top of a newer one.
   */
  const load: (opts?: { background?: boolean }) => Promise<void> = useCallback(
    ({ background = false }: { background?: boolean } = {}) => {
      if (loadingRef.current) {
        loadAgainRef.current = true;
        return loadingRef.current;
      }

      const run = async () => {
        let quiet = background;
        try {
          do {
            loadAgainRef.current = false;
            await loadOnce(quiet);
            quiet = true;
          } while (loadAgainRef.current && mountedRef.current);
        } finally {
          // In the same tick as the check above. Any later, and a call arriving
          // in between would be folded into a run that has already ended.
          loadingRef.current = null;
          savedDuringLoadRef.current = [];
        }
      };

      const running = run();
      loadingRef.current = running;
      return running;
    },
    [loadOnce]
  );
  loadRef.current = load;

  // -- wiring --------------------------------------------------------------

  useEffect(() => {
    mountedRef.current = true;
    syncQueueCount();

    if (!isSupabaseConfigured) {
      const missing = new Error(
        "Supabase is not configured. VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY are read when the app is built — set them in .env.local and restart the dev server, or in the repository's Actions variables and re-run the deploy."
      );
      setStatus("error");
      setError(missing);
      setBootError(missing);
      return () => {
        mountedRef.current = false;
      };
    }

    claimQueue();
    // In front: usually they were made before anything tapped here. But two
    // copies can be open side by side and change the same value, and the last
    // tap must win wherever it was made. An older one is left out, because the
    // change here may be saved already. A newer one goes to the end.
    const takeOver = () =>
      void takeAbandonedQueues((ops) => {
        const before: WriteOp[] = [];
        const after: WriteOp[] = [];
        for (const op of ops) {
          const key = pointKey(op);
          const at = op.kind === "setPoint" ? op.at ?? 0 : 0;
          const here = key ? changedAtRef.current.get(key) : undefined;
          if (here === undefined) before.push(op);
          else if (at > here) after.push(op);
          if (key && at > (here ?? 0)) changedAtRef.current.set(key, at);
        }
        queueRef.current = [...before, ...queueRef.current, ...after];
        persistQueue(queueRef.current);
        syncQueueCount();
        if (stateRef.current) commitWithUnsaved(stateRef.current);
        void flush();
      });
    takeOver();
    // A page that has just reloaded may find its own old lock still held.
    const takeOverTimers = [2_000, 10_000].map((ms) => window.setTimeout(takeOver, ms));

    void load();
    void flush();

    // Our own writes echo back as realtime events too, so a burst of marking
    // taps would otherwise trigger a refetch per tap. Coalesce them.
    let refetchTimer: number | null = null;
    const unsubscribe = subscribeToChanges(() => {
      if (refetchTimer) window.clearTimeout(refetchTimer);
      refetchTimer = window.setTimeout(() => {
        refetchTimer = null;
        void load({ background: true });
      }, 400);
    });

    const sendNow = () => {
      attemptRef.current = 0;
      void flush();
    };

    // The refresh bug: a resumed tab used to keep rendering whatever it had
    // in memory. Re-read on every return to the foreground.
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        takeOver();
        sendNow();
        void load({ background: true });
      }
    };
    const onOnline = () => {
      sendNow();
      void load({ background: true });
    };

    // Changes held back by an expired sign-in go out the moment it is fixed.
    // Deferred, because Supabase must not be called from inside this callback.
    const { data: auth } = supabase.auth.onAuthStateChange((event) => {
      if (event === "SIGNED_IN" || event === "TOKEN_REFRESHED") window.setTimeout(sendNow, 0);
    });

    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onOnline);
    window.addEventListener("focus", onVisible);

    return () => {
      mountedRef.current = false;
      if (refetchTimer) window.clearTimeout(refetchTimer);
      takeOverTimers.forEach((timer) => window.clearTimeout(timer));
      unsubscribe();
      auth.subscription.unsubscribe();
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("focus", onVisible);
      if (retryTimerRef.current) window.clearTimeout(retryTimerRef.current);
      if (loadTimerRef.current) window.clearTimeout(loadTimerRef.current);
    };
  }, [load, flush, syncQueueCount, commitWithUnsaved]);

  const retry = useCallback(() => {
    attemptRef.current = 0;
    setBootError(null);
    void flush();
    void load();
  }, [flush, load]);

  const run = useCallback(
    (op: WriteOp) => mutate((prev) => ({ next: applyOpLocally(prev, op), ops: [op] })),
    [mutate]
  );
  /** Adds whatever a backup has that the cloud does not. Deletes nothing. */
  const restore = useCallback((backup: AppState) => run({ kind: "restore", state: backup }), [run]);
  /** Deletes every student, and with them everything that belongs to them. */
  const wipe = useCallback(() => run({ kind: "wipeAll" }), [run]);

  return {
    state,
    status,
    error,
    bootError,
    pendingCount,
    needsSignIn,
    lostChanges,
    dismissLostChanges: () => setLostChanges([]),
    celebration,
    dismissCelebration: () => setCelebration([]),
    celebrate: setCelebration,
    mutate,
    restore,
    wipe,
    refresh: () => load({ background: true }),
    retry,
  };
}
