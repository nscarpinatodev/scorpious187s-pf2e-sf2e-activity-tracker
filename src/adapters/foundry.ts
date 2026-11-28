import { AUDITED_FOUNDRY_BUILD, AUDITED_FOUNDRY_GENERATION, isSupportedSystem, MODULE_ID, SUPPORTED_SYSTEMS } from "../constants.ts";
import type { Localize } from "../domain/format.ts";

/** Thin, typed access to Foundry globals. Nothing outside src/adapters and src/ui touches them. */

export interface EnvironmentInfo {
  systemId: string;
  systemVersion: string;
  generation: number;
  build: number;
}

export interface EnvironmentReport {
  /** False means the module must not start. */
  supported: boolean;
  /** Localization key plus data for each blocking problem. */
  problems: { key: string; data: Record<string, string | number> }[];
  /** Non-blocking: running on versions other than the ones the code was audited against. */
  warnings: { key: string; data: Record<string, string | number> }[];
}

function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((part) => Number.parseInt(part, 10) || 0);
  const pb = b.split(".").map((part) => Number.parseInt(part, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** Pure startup gate. Wrong system or core generation blocks; untested versions only warn. */
export function evaluateEnvironment(info: EnvironmentInfo): EnvironmentReport {
  const report: EnvironmentReport = { supported: true, problems: [], warnings: [] };
  const system = isSupportedSystem(info.systemId) ? SUPPORTED_SYSTEMS[info.systemId] : null;
  if (!system) {
    report.supported = false;
    report.problems.push({ key: "PF2EAM.Gate.wrongSystem", data: { system: info.systemId } });
  }
  if (info.generation !== AUDITED_FOUNDRY_GENERATION) {
    report.supported = false;
    report.problems.push({ key: "PF2EAM.Gate.wrongGeneration", data: { generation: info.generation } });
  }
  if (!report.supported || !system) return report;

  if (info.build !== AUDITED_FOUNDRY_BUILD) {
    report.warnings.push({
      key: "PF2EAM.Gate.untestedBuild",
      data: { build: `${info.generation}.${info.build}`, audited: `${AUDITED_FOUNDRY_GENERATION}.${AUDITED_FOUNDRY_BUILD}` },
    });
  }
  // Each system is compared with its own audited version, never the other system's.
  if (compareVersions(info.systemVersion, system.auditedVersion) !== 0) {
    report.warnings.push({
      key: "PF2EAM.Gate.untestedSystem",
      data: { system: system.name, version: info.systemVersion, audited: system.auditedVersion },
    });
  }
  return report;
}

export function readEnvironment(): EnvironmentInfo {
  return {
    systemId: game.system.id,
    systemVersion: game.system.version,
    generation: game.release.generation,
    build: game.release.build,
  };
}

export const localize: Localize = (key, data) => (data ? game.i18n.format(key, data) : game.i18n.localize(key));

export function newId(): string {
  return foundry.utils.randomID(16);
}

export function userName(userId: string): string | null {
  return game.users.get(userId)?.name ?? null;
}

export function notify(level: "info" | "warn" | "error", key: string, data?: Record<string, string | number>): void {
  ui.notifications[level](localize(key, data));
}

export function log(...args: unknown[]): void {
  console.log(`${MODULE_ID} |`, ...args);
}

export function logError(...args: unknown[]): void {
  console.error(`${MODULE_ID} |`, ...args);
}
