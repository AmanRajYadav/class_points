import { useEffect, useState } from "react";

/**
 * Today, in India, for every screen.
 *
 * Screens used to read the date once, when they opened. An installed app is
 * often left open overnight, and it then went on using the old date: homework
 * was sent as a homework of two days ago, came out late and earned nothing, and
 * marks went onto yesterday. This one moves on by itself.
 */

/** Homework counts as on time until this minute of the next day, in India,
 *  counted from midnight. Aman, 16 Dec 2026: moved from 4 pm to 4:30 pm. */
export const HOMEWORK_CLOSES_AT = 16 * 60 + 30;

// Made once. Each takes about as long to make as it does to format a hundred
// dates, and the Homework Wall formats thousands.
const IST_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" });
// `hourCycle`, not `hour12`: with `hour12` some phones call midnight 24.
const IST_HOUR = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Kolkata",
  hour: "2-digit",
  hourCycle: "h23",
});

/** A date in India ("2026-11-30"), whatever zone the phone's own clock is in. */
export const istDate = (offsetDays = 0, at = Date.now()): string =>
  IST_DAY.format(new Date(at + offsetDays * 86_400_000));

/** The hour in India, 0 to 23. */
export const istHour = (): number => Number(IST_HOUR.format(new Date()));

const IST_MINUTE = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", minute: "2-digit" });

/** Minutes since midnight in India, 0 to 1439. */
export const istMinutes = (): number => istHour() * 60 + Number(IST_MINUTE.format(new Date()));

export interface IstClock {
  today: string;
  yesterday: string;
  /** Yesterday's homework is still on time. */
  stillOpen: boolean;
}

const read = (): IstClock => ({
  today: istDate(),
  yesterday: istDate(-1),
  stillOpen: istMinutes() < HOMEWORK_CLOSES_AT,
});

/** Re-renders when the day changes in India, and at 4:30 pm. */
export function useIstClock(): IstClock {
  const [clock, setClock] = useState(read);

  useEffect(() => {
    const tick = () =>
      setClock((old) => {
        const now = read();
        return now.today === old.today && now.stillOpen === old.stillOpen ? old : now;
      });
    const timer = window.setInterval(tick, 30_000);
    document.addEventListener("visibilitychange", tick);
    window.addEventListener("focus", tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
      window.removeEventListener("focus", tick);
    };
  }, []);

  return clock;
}
