import { istDate, istHour } from "./clock";

/**
 * The solutions of the Daily 15, on the website. A day opens there by itself at
 * 8 pm India time (F:/fluence sites/_deploy_home/functions/daily), so the link
 * of a day is known in advance and never changes.
 */
export const DAILY_OPENS_AT = 20;
export const dailyLink = (date: string): string => `https://www.fluence.school/daily/${date}`;
export const dailyIsOpen = (date: string): boolean =>
  date < istDate() || (date === istDate() && istHour() >= DAILY_OPENS_AT);
/** The newest day whose solutions are open. */
export const newestDaily = (): string => (istHour() >= DAILY_OPENS_AT ? istDate() : istDate(-1));
