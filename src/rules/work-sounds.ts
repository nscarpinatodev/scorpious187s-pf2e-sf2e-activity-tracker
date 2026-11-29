/**
 * Work sounds: short clips that play while downtime days pass, so the table hears work being done.
 *
 * Pure rules: what kind of work an activity sounds like, which clips a day's cue plays, and whether
 * a received cue may be played at all. The adapter (src/adapters/work-sounds.ts) reads settings,
 * writes the cue and plays it on each client at that user's own volume.
 */

export const WORK_KINDS = ["workshop", "forge", "alchemy", "study"] as const;
export type WorkKind = (typeof WORK_KINDS)[number];

export const SOUND_MODES = ["off", "by-work", "random"] as const;
export type SoundMode = (typeof SOUND_MODES)[number];

/** Clips bundled with the module, relative to its folder. CC0, from BigSoundBank (see NOTICES.md). */
export const BUNDLED_SOUNDS: Readonly<Record<WorkKind, readonly string[]>> = {
  workshop: ["sounds/workshop-saw-1.ogg", "sounds/workshop-saw-2.ogg", "sounds/workshop-hammer.ogg"],
  forge: ["sounds/forge-anvil-1.ogg", "sounds/forge-anvil-2.ogg"],
  alchemy: ["sounds/alchemy-boiling.ogg", "sounds/alchemy-bubbles.ogg", "sounds/alchemy-bottles.ogg"],
  study: ["sounds/study-pages-1.ogg", "sounds/study-pages-2.ogg", "sounds/study-writing.ogg"],
};

/** At most this many clips play for one day. */
export const MAX_CLIPS_PER_DAY = 2;

export interface WorkContext {
  activityId: string;
  /** The statistic the work uses, when known (Earn Income's skill, a project's skill). */
  statistic?: string | null;
  /** The item being made, for Craft. */
  item?: { type?: string; traits?: readonly string[] } | null;
}

const STUDY_SKILLS = new Set(["arcana", "occultism", "religion", "society"]);
const ALCHEMY_SKILLS = new Set(["medicine", "nature"]);
const FORGE_TYPES = new Set(["weapon", "armor", "shield"]);

function bySkill(statistic: string | null | undefined): WorkKind | null {
  if (!statistic) return null;
  if (statistic === "crafting") return "workshop";
  if (ALCHEMY_SKILLS.has(statistic)) return "alchemy";
  if (STUDY_SKILLS.has(statistic) || statistic.endsWith("-lore")) return "study";
  return null;
}

type Sounding = "craft" | "earn-income" | "project" | WorkKind;

/**
 * How each downtime activity sounds, per system. Both systems' activities are listed by their own
 * IDs (the same activity names exist in both, but each is registered separately).
 */
const SOUNDING: Readonly<Record<string, Sounding>> = {
  "pf2e.craft": "craft",
  "pf2e.earn-income": "earn-income",
  "pf2e.treat-disease": "alchemy",
  "pf2e.retraining": "study",
  "pf2e.learn-a-spell": "study",
  "pf2e.create-forgery": "study",
  "sf2e.craft": "craft",
  "sf2e.earn-income": "earn-income",
  "sf2e.treat-disease": "alchemy",
  "sf2e.retraining": "study",
  "sf2e.learn-a-spell": "study",
  "sf2e.create-forgery": "study",
  "pf2eam.custom-project": "project",
};

/** True for the activities whose sound depends on the skill used (Earn Income). */
export function soundsBySkill(activityId: string): boolean {
  return SOUNDING[activityId] === "earn-income";
}

/**
 * What the work sounds like, or null for work with no sound of its own (resting, living off the
 * land, performing). Craft goes by the item: alchemical items bubble, weapons and armor ring on the
 * anvil, everything else is sawing and hammering.
 */
export function workKindOf(work: WorkContext): WorkKind | null {
  const sounding = SOUNDING[work.activityId];
  switch (sounding) {
    case undefined:
      return null;
    case "craft": {
      const traits = work.item?.traits ?? [];
      if (traits.includes("alchemical")) return "alchemy";
      if (FORGE_TYPES.has(work.item?.type ?? "")) return "forge";
      return "workshop";
    }
    case "earn-income":
      return bySkill(work.statistic);
    case "project":
      return bySkill(work.statistic) ?? "workshop";
    default:
      return sounding;
  }
}

/**
 * The clips to play for one day. "by-work": one clip for each kind of work done that day, the
 * commonest first. "random": any clips, but only on a day someone works. Never more than
 * MAX_CLIPS_PER_DAY.
 */
export function pickClips(
  kinds: readonly (WorkKind | null)[],
  mode: SoundMode,
  library: Readonly<Record<WorkKind, readonly string[]>>,
  random: () => number = Math.random,
): string[] {
  const working = kinds.filter((k): k is WorkKind => k !== null);
  if (mode === "off" || working.length === 0) return [];
  const pick = (list: readonly string[]): string | null => (list.length === 0 ? null : list[Math.floor(random() * list.length)] ?? list[0]!);
  if (mode === "random") {
    const all = WORK_KINDS.flatMap((k) => library[k]);
    const count = Math.min(MAX_CLIPS_PER_DAY, working.length, all.length);
    const clips: string[] = [];
    for (let i = 0; i < count; i++) {
      const clip = pick(all.filter((c) => !clips.includes(c)));
      if (clip) clips.push(clip);
    }
    return clips;
  }
  const counts = new Map<WorkKind, number>();
  for (const kind of working) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || WORK_KINDS.indexOf(a[0]) - WORK_KINDS.indexOf(b[0]))
    .slice(0, MAX_CLIPS_PER_DAY)
    .map(([kind]) => pick(library[kind]))
    .filter((c): c is string => c !== null);
}

export interface SoundCue {
  id: string;
  srcs: string[];
  /**
   * True when the clock move this cue goes with plays Calendaria's cinematic: the clips then last
   * until the cinematic ends. Otherwise they last as long as one cinematic panel would.
   */
  cinematic?: boolean;
}

const AUDIO_FILE = /\.(ogg|oga|mp3|wav|flac|m4a|webm|opus|aac)$/i;

/**
 * A cue read back from the world setting, kept only if every clip is one this world allows: a
 * bundled clip, or an audio file inside one of the GM's sound folders. Only GMs can write the
 * setting; this check is a second line of defence, never a reason to trust the writer.
 */
export function readCue(raw: unknown, allowed: (src: string) => boolean): SoundCue | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { id, srcs, cinematic } = raw as { id?: unknown; srcs?: unknown; cinematic?: unknown };
  if (typeof id !== "string" || id.length === 0 || id.length > 40) return null;
  if (!Array.isArray(srcs) || srcs.length === 0 || srcs.length > MAX_CLIPS_PER_DAY) return null;
  if (!srcs.every((s) => typeof s === "string" && s.length <= 300 && AUDIO_FILE.test(s) && !s.includes("..") && allowed(s))) return null;
  return { id, srcs: [...(srcs as string[])], cinematic: cinematic === true };
}

/** True when `src` is an audio file inside `folder` (a GM-chosen folder of sounds). */
export function inFolder(src: string, folder: string): boolean {
  const base = folder.replace(/\/+$/, "");
  return base.length > 0 && src.startsWith(`${base}/`) && AUDIO_FILE.test(src) && !src.includes("..");
}

export function isAudioFile(path: string): boolean {
  return AUDIO_FILE.test(path);
}
