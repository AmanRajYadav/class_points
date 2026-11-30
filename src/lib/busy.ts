/**
 * Reloading without taking anything away from anybody.
 *
 * The app reloads itself to pick up a new version. It must never do that to a
 * child with six scanned pages that have not been sent, or to a teacher in the
 * middle of marking. So anything holding unsent work takes a hold, and a reload
 * also waits for a quiet moment.
 */

const QUIET_MS = 10_000;
const RETRY_MS = 5_000;

let holds = 0;
let lastTouch = 0;

for (const event of ["pointerdown", "keydown", "input", "change"]) {
  window.addEventListener(event, () => (lastTouch = Date.now()), { capture: true, passive: true });
}

/** Postpones reloads until the returned function is called. Safe to call twice. */
export function holdReload(): () => void {
  let held = true;
  holds += 1;

  return () => {
    if (!held) return;
    held = false;
    holds -= 1;
  };
}

/** Opens a file chooser, and holds reloads until it closes. Lets go after ten
 *  minutes in case it closed without saying so. */
export function holdWhileChoosing(input: HTMLInputElement | null): void {
  if (!input) return;
  const letGo = holdReload();
  window.setTimeout(letGo, 10 * 60 * 1000);
  input.addEventListener("change", () => window.setTimeout(letGo, 1000), { once: true });
  input.addEventListener("cancel", letGo, { once: true });
  input.click();
}

/**
 * The page as it is on the server now, or null if it cannot be reached.
 * Because of `no-store`, our own worker stays out of the way (see sw.js).
 */
export async function newestPage(): Promise<string | null> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(new URL(import.meta.env.BASE_URL, window.location.href), {
      cache: "no-store",
      signal: controller.signal,
    });
    return response.ok ? await response.text() : null;
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

const isSafe = (): boolean =>
  holds === 0 &&
  Date.now() - lastTouch > QUIET_MS &&
  !document.activeElement?.matches("input, textarea, select");

/**
 * Reloads the page once nothing would be lost by it, and only with internet:
 * without it, a working app could be swapped for a blank page. The first look
 * comes after a short wait: photos just picked from the gallery reach the page
 * a moment after the page itself comes back on screen.
 */
export function reloadWhenSafe(): void {
  const attempt = async () => {
    if (isSafe() && (await newestPage()) !== null && isSafe()) window.location.reload();
    else window.setTimeout(attempt, RETRY_MS);
  };
  window.setTimeout(attempt, 2_000);
}
