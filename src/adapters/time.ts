import { playersMaySeeClock, systemClockTime } from "./pf2e.ts";

/**
 * World time. Read-only for now: this module does not advance or set the clock yet.
 *
 * `game.time.worldTime` is whole seconds (client/helpers/time.mjs in Foundry 14.371). Wall-clock
 * time is never used as game time anywhere in the module.
 */
export function worldTime(): number {
  const value = game.time.worldTime;
  return Number.isSafeInteger(value) ? value : 0;
}

/**
 * Time of day for a world time. Uses the system's own clock when it has one, so the manager never
 * disagrees with it; otherwise falls back to the world's configured core calendar.
 */
export function formatWorldClock(seconds: number): string {
  const fromSystem = systemClockTime(seconds);
  if (fromSystem !== null) return fromSystem;
  const { hour, minute } = game.time.calendar.timeToComponents(seconds);
  const pad = (n: number): string => String(Number.isFinite(n) ? n : 0).padStart(2, "0");
  return `${pad(hour)}:${pad(minute)}`;
}

/** GMs always see the clock. Players see it only if the system lets them see its own clock. */
export function mayShowClock(): boolean {
  return game.user.isGM || playersMaySeeClock();
}
