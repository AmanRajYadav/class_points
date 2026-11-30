import { supabase } from "./supabase";

/** Trying again over a bad connection, and saying plainly what went wrong. */

/** Waits between tries: four tries in all, spread over about fourteen seconds. */
const RETRY_MS = [1500, 4000, 8000];

export const wait = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

/** A failure that trying again cannot fix. Its message is meant to be read. */
export class FinalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FinalError";
  }
}

export const NO_INTERNET = "The internet dropped. Nothing is lost: check the connection and try again.";
export const NO_SIGN_IN_YET =
  "The internet is weak, so your sign-in has not been renewed yet. It comes back by itself in about a minute.";
const SIGNED_OUT = "Your sign-in has run out. Sign out, sign in again, and try once more.";

export const textOf = (error: unknown): string =>
  error && typeof error === "object" && "message" in error ? String(error.message) : String(error ?? "");

const isNetwork = (text: string): boolean =>
  /failed to fetch|load failed|networkerror|network request failed|abort|timed? ?out|connection/i.test(text);

/** Turns whatever went wrong into one plain sentence. */
export const friendlyError = (error: unknown): string => {
  if (error instanceof FinalError) return error.message;
  const text = textOf(error);
  if (!navigator.onLine || !text || isNetwork(text)) return NO_INTERNET;
  if (/row-level security|unauthorized|jwt|not authenticated|teacher session|signed-in student/i.test(text)) {
    return SIGNED_OUT;
  }
  return text;
};

/** The same, for something that is not kept on the phone. "Nothing is lost" is
 *  true for points and scanned pages, but not for that. */
export const whyNot = (error: unknown): string => {
  const why = friendlyError(error);
  return why === NO_INTERNET ? "The internet is weak." : why;
};

/**
 * Runs `attempt` until it works, unless it fails with a FinalError. Only for
 * calls that are safe to repeat: the first one may have arrived although its
 * answer did not.
 */
export async function withRetries<T>(attempt: (n: number) => Promise<T>): Promise<T> {
  for (let n = 0; ; n++) {
    try {
      return await attempt(n);
    } catch (error) {
      if (error instanceof FinalError || n >= RETRY_MS.length) throw error;
      await wait(RETRY_MS[n]);
    }
  }
}

/**
 * Repeats `attempt` until it answers true, waiting longer each time. Returns a
 * function that stops it, so an effect can return the result as it is. After
 * that `wanted()` is false, and an answer still on its way must not be used.
 */
export function untilDone(attempt: (wanted: () => boolean) => Promise<boolean>): () => void {
  let stopped = false;
  let timer: number | null = null;

  const run = async (n: number) => {
    const done = await attempt(() => !stopped).catch(() => false);
    if (done || stopped) return;
    timer = window.setTimeout(() => void run(n + 1), Math.min(60_000, 4_000 * 2 ** n));
  };
  void run(0);

  return () => {
    stopped = true;
    if (timer) window.clearTimeout(timer);
  };
}

/**
 * Throws unless the next request goes out as the person who signed in.
 *
 * The sign-in has to be renewed every hour. When the internet is too weak for
 * that, Supabase sends requests as a visitor instead, for a minute or more. The
 * server then answers "nothing here", without an error, and an empty register
 * looked as if nobody had been marked.
 */
export async function requireSignIn(): Promise<void> {
  const { data } = await supabase.auth.getSession();
  if (!data.session) throw new Error(NO_SIGN_IN_YET);
}

/**
 * Runs a read that means nothing unless it goes out as the person who signed
 * in. Checked again afterwards: the library repeats a failed read by itself,
 * and by then it may be going out as a visitor.
 */
export async function asMyself<T>(read: () => PromiseLike<T>): Promise<T> {
  await requireSignIn();
  const result = await read();
  await requireSignIn();
  return result;
}

/**
 * Calls a database function that needs a sign-in, trying again when the server
 * could not be reached or was busy. P0001 is a message the function itself wrote for the reader
 * ("This homework date is not open."), so it is passed on as it is.
 */
export async function callRpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  return withRetries(async () => {
    await requireSignIn();
    const { data, error } = await supabase.rpc(name, args);
    if (!error) return data as T;
    if (error.code === "P0001") throw new FinalError(error.message);
    throw error;
  });
}
