import { localize } from "./foundry.ts";

/**
 * Calendar dates for downtime days, from whichever calendar the world shows its players.
 *
 * 1. Calendaria, when active: it installs its own calendar as Foundry's core calendar
 *    (`CONFIG.time.worldCalendarClass`, then `game.time.initializeCalendar()`; Calendaria 1.4.11),
 *    so `game.time.calendar` is Calendaria's.
 * 2. Otherwise the system's world clock (pf2e 8.7.2 src/module/apps/world-clock/app.ts): a Luxon
 *    date, the world's creation date plus world time. Golarion names come from
 *    `CONFIG.PF2E.worldClock[theme]` exactly as the system's clock builds them (AR, IC, AG themes;
 *    AD and CE use the plain Luxon names).
 * 3. Otherwise Foundry's core calendar (client/data/calendar.mjs `timeToComponents`).
 */

export interface DayDate {
  /** Display year (with era offset). */
  year: number;
  /** Month index, 0-based, and its name. */
  month: number;
  monthName: string;
  /** Day of the month, 1-based. */
  day: number;
  /** Weekday index, 0-based, into the source's weekdays. */
  weekday: number;
}

export interface DateSource {
  /** Weekday names in column order. Empty when the calendar has no weeks. */
  weekdays: string[];
  /** The date `offsetDays` days after (or before, when negative) world time `time`. */
  dateOf(time: number, offsetDays: number): DayDate;
}

type LuxonDate = {
  readonly isValid: boolean;
  readonly year: number;
  readonly month: number;
  readonly day: number;
  /** 1 = Monday … 7 = Sunday. */
  readonly weekday: number;
  readonly monthLong: string;
  readonly weekdayLong: string;
  plus(duration: { seconds?: number; days?: number }): LuxonDate;
  set(values: { weekday?: number }): LuxonDate;
  setLocale(locale: string): LuxonDate;
};

interface WorldClockConfig {
  AR?: { Months?: Record<string, string>; Weekdays?: Record<string, string> };
  AG?: { Weekdays?: Record<string, string> };
  [theme: string]: { yearOffset?: number; Months?: Record<string, string>; Weekdays?: Record<string, string> } | undefined;
}

function systemClockSource(): DateSource | null {
  try {
    const created = game.pf2e?.worldClock?.worldCreatedOn as LuxonDate | undefined;
    if (!created?.isValid) return null;
    const theme = String((game.pf2e?.settings?.worldClock as { dateTheme?: unknown } | undefined)?.dateTheme ?? "AR");
    const config = (globalThis as { CONFIG?: { PF2E?: { worldClock?: WorldClockConfig } } }).CONFIG?.PF2E?.worldClock;
    if (!config) return null;
    const golarionMonths = theme === "AR" || theme === "IC" || theme === "AG";
    const weekdayNames = theme === "AR" || theme === "IC" ? config.AR?.Weekdays : theme === "AG" ? config.AG?.Weekdays : undefined;
    const weekdayName = (date: LuxonDate): string => {
      const english = date.setLocale("en-US").weekdayLong;
      const key = weekdayNames?.[english];
      return key ? localize(key) : date.weekdayLong;
    };
    const yearOffset = config[theme]?.yearOffset ?? 0;
    return {
      weekdays: Array.from({ length: 7 }, (_, i) => weekdayName(created.set({ weekday: i + 1 }))),
      dateOf(time, offsetDays) {
        const date = created.plus({ seconds: time }).plus({ days: offsetDays });
        const monthKey = golarionMonths ? config.AR?.Months?.[date.setLocale("en-US").monthLong] : undefined;
        return {
          year: date.year + yearOffset,
          month: date.month - 1,
          monthName: monthKey ? localize(monthKey) : date.monthLong,
          day: date.day,
          weekday: date.weekday - 1,
        };
      },
    };
  } catch {
    return null;
  }
}

interface CoreCalendar {
  timeToComponents(time?: number): { year: number; month: number; dayOfMonth: number; dayOfWeek: number };
  years?: { yearZero?: number };
  months?: { values?: { name: string }[] } | null;
  days?: { values?: { name: string }[]; hoursPerDay?: number; minutesPerHour?: number; secondsPerMinute?: number };
}

function coreSource(): DateSource {
  const calendar = game.time.calendar as unknown as CoreCalendar;
  const days = calendar.days ?? {};
  const secondsPerDay = (days.hoursPerDay ?? 24) * (days.minutesPerHour ?? 60) * (days.secondsPerMinute ?? 60);
  const name = (raw: string | undefined): string => (raw ? localize(raw) : "");
  return {
    weekdays: (days.values ?? []).map((d) => name(d.name)),
    dateOf(time, offsetDays) {
      const c = calendar.timeToComponents(time + offsetDays * secondsPerDay);
      return {
        year: c.year + (calendar.years?.yearZero ?? 0),
        month: c.month,
        monthName: name(calendar.months?.values?.[c.month]?.name) || String(c.month + 1),
        day: c.dayOfMonth + 1,
        weekday: c.dayOfWeek,
      };
    },
  };
}

/** The calendar to show downtime days in. */
export function dateSource(): DateSource {
  if (game.modules.get("calendaria")?.active) return coreSource();
  return systemClockSource() ?? coreSource();
}
