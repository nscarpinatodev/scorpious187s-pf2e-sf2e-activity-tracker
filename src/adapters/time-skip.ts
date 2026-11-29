import { calendariaCinematicEnabled } from "../settings.ts";

/**
 * Moving the world clock, with Calendaria when it is active (optional; never required).
 *
 * Verified against Calendaria 1.4.11 (modules/calendaria/calendaria.mjs, public API object
 * `CALENDARIA.api`):
 *  - `advanceTime(seconds, {cinematic: true})` advances `game.time` first, then plays the
 *    table-wide cinematic and resolves when it ends (`triggerFromAdvance` awaits `play`). Without
 *    an active Calendaria calendar it just advances the clock. A GM call advances directly.
 *  - `getSunrise()` is the hour of sunrise (in the active calendar's hours, may be fractional) for
 *    the active scene's zone, or null.
 *  - `getActiveCalendar().days` holds `hoursPerDay`, `minutesPerHour`, `secondsPerMinute`.
 * Anything missing or throwing falls back to Foundry's own `game.time.advance`.
 */

interface CalendariaApi {
  advanceTime(seconds: number, options?: { cinematic?: boolean }): Promise<unknown>;
  getSunrise?(): unknown;
  getActiveCalendar?(): { days?: { hoursPerDay?: unknown; minutesPerHour?: unknown; secondsPerMinute?: unknown } } | null;
}

/** Calendaria's API, when the module is installed, active and exposes what this module uses. */
export function calendaria(): CalendariaApi | null {
  if (!game.modules.get("calendaria")?.active) return null;
  const api = (globalThis as { CALENDARIA?: { api?: Partial<CalendariaApi> } }).CALENDARIA?.api;
  return typeof api?.advanceTime === "function" ? (api as CalendariaApi) : null;
}

function positive(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

/**
 * Seconds from now to dawn of the next day, by Calendaria's sunrise; null when Calendaria (or its
 * sunrise) is not available. "Next day" is the next calendar date even before today's dawn.
 */
export function secondsToNextDawn(): number | null {
  const api = calendaria();
  if (!api || typeof api.getSunrise !== "function") return null;
  try {
    const sunrise = api.getSunrise();
    if (typeof sunrise !== "number" || !Number.isFinite(sunrise) || sunrise < 0) return null;
    const days = api.getActiveCalendar?.()?.days ?? {};
    const hoursPerDay = positive(days.hoursPerDay, 24);
    const minutesPerHour = positive(days.minutesPerHour, 60);
    const secondsPerMinute = positive(days.secondsPerMinute, 60);
    const { hour, minute, second } = game.time.components;
    const now = hour + minute / minutesPerHour + second / (minutesPerHour * secondsPerMinute);
    const seconds = Math.round((hoursPerDay - now + sunrise) * minutesPerHour * secondsPerMinute);
    const dayLength = hoursPerDay * minutesPerHour * secondsPerMinute;
    return seconds > 0 && seconds <= 2 * dayLength ? seconds : null;
  } catch {
    return null;
  }
}

/** Moves of this many seconds or fewer never play the cinematic (the owner's rule: 10 minutes). */
export const CINEMATIC_MIN_SECONDS = 600;

/** True when a clock move is long enough for Calendaria's cinematic: more than 10 minutes. */
export function longEnoughForCinematic(seconds: number): boolean {
  return seconds > CINEMATIC_MIN_SECONDS;
}

/** True when moving the clock by `seconds` will play Calendaria's cinematic (see advanceWorldTime). */
export function playsCinematic(seconds: number): boolean {
  return calendariaCinematicEnabled() && longEnoughForCinematic(seconds) && calendaria() !== null;
}

function calendariaSetting(key: string): unknown {
  try {
    return game.settings.get("calendaria", key);
  } catch {
    return undefined;
  }
}

/** Without Calendaria, a day's sounds last this long. */
export const DEFAULT_PANEL_MS = 3000;

/**
 * How long one panel of Calendaria's cinematic shows, in ms: its world setting
 * `cinematicPanelDuration` (Calendaria 1.4.11 clamps it to 1000–6000, default 3000). Also how long a
 * day's work sounds last when no cinematic plays.
 */
export function cinematicPanelMs(): number {
  const value = calendariaSetting("cinematicPanelDuration");
  return typeof value === "number" && Number.isFinite(value) ? Math.min(6000, Math.max(1000, value)) : DEFAULT_PANEL_MS;
}

/**
 * How long Calendaria's cinematic for a skip of `keyframes` panels plays, in ms. Calendaria 1.4.11
 * (`play` in calendaria.mjs): max(1000, keyframes × panel duration), then `cinematicEndHold`
 * (0–5000 ms) before it fades out and fires `calendaria.cinematicEnd`.
 */
export function cinematicLengthMs(keyframes: number): number {
  const hold = calendariaSetting("cinematicEndHold");
  const endHold = typeof hold === "number" && Number.isFinite(hold) ? Math.min(5000, Math.max(0, hold)) : 0;
  return Math.max(1000, Math.max(0, Math.trunc(keyframes)) * cinematicPanelMs()) + endHold;
}

/**
 * Advances the world clock, through Calendaria's cinematic time skip when it is active, enabled and
 * the move is longer than 10 minutes. Shorter moves just move the clock.
 */
export async function advanceWorldTime(seconds: number): Promise<void> {
  const api = playsCinematic(seconds) ? calendaria() : null;
  if (api) {
    await api.advanceTime(seconds, { cinematic: true });
    return;
  }
  await (game.time as unknown as { advance(s: number): Promise<unknown> }).advance(seconds);
}
