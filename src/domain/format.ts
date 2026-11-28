export type Localize = (key: string, data?: Record<string, string | number>) => string;

/** Formats a non-negative span of world seconds as days, hours and minutes. */
export function formatDuration(totalSeconds: number, localize: Localize): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(localize("PF2EAM.Duration.days", { count: days }));
  if (hours > 0) parts.push(localize("PF2EAM.Duration.hours", { count: hours }));
  if (minutes > 0) parts.push(localize("PF2EAM.Duration.minutes", { count: minutes }));
  if (parts.length === 0 || (rest > 0 && days === 0 && hours === 0)) {
    if (rest > 0 || parts.length === 0) parts.push(localize("PF2EAM.Duration.seconds", { count: rest }));
  }
  return parts.join(" ");
}
