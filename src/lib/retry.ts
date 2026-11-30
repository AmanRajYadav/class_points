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
 * Calls a database function, trying again when the server could not be reached
 * or was busy. P0001 is a message the function itself wrote for the reader
 * ("This homework date is not open."), so it is passed on as it is.
 */
export async function callRpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  return withRetries(async () => {
    const { data, error } = await supabase.rpc(name, args);
    if (!error) return data as T;
    if (error.code === "P0001") throw new FinalError(error.message);
    throw error;
  });
}
