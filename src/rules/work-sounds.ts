/**
 * Work sounds: short clips that play while downtime days pass, so the table hears work being done.
 *
 * Pure rules: what kind of work an activity sounds like, which clips a day's cue plays, and whether
 * a received cue may be played at all. The adapter (src/adapters/work-sounds.ts) reads settings,
 * writes the cue and plays it on each client at that user's own volume.
 */

export const WORK_KINDS = ["workshop", "forge", "alchemy", "study", "performance", "piloting"] as const;
export type WorkKind = (typeof WORK_KINDS)[number];

/** The optional second clip of a day: the city around the work (SF2e's bundled set has one). */
export const CITY = "city";
/** Every set of clips the module keeps: the kinds of work, and the city. */
export const SOUND_SETS = [...WORK_KINDS, CITY] as const;
export type SoundSet = (typeof SOUND_SETS)[number];

export const SOUND_MODES = ["off", "by-work", "random"] as const;
export type SoundMode = (typeof SOUND_MODES)[number];

/**
 * Clips bundled with the module, relative to its folder, per system. All CC0 (see NOTICES.md).
 * PF2e: a medieval workshop, forge, alchemy bench and study (BigSoundBank). SF2e: fabricators and
 * power tools, plasma cutting, a lab, terminals, a nightclub, a starship's hum, and the city outside
 * (Freesound), chosen by the owner from a listening page. PF2e has no Performance, Piloting or city
 * clips: those stay silent there unless the GM sets a folder.
 */
export const PF2E_SOUNDS: Readonly<Record<SoundSet, readonly string[]>> = {
  workshop: ["sounds/workshop-saw-1.ogg", "sounds/workshop-saw-2.ogg", "sounds/workshop-hammer.ogg"],
  forge: ["sounds/forge-anvil-1.ogg", "sounds/forge-anvil-2.ogg"],
  alchemy: ["sounds/alchemy-boiling.ogg", "sounds/alchemy-bubbles.ogg", "sounds/alchemy-bottles.ogg"],
  study: ["sounds/study-pages-1.ogg", "sounds/study-pages-2.ogg", "sounds/study-writing.ogg"],
  performance: [],
  piloting: [],
  city: [],
};

export const SF2E_SOUNDS: Readonly<Record<SoundSet, readonly string[]>> = {
  workshop: [
    "sounds/sf2e/workshop-printer.ogg",
    "sounds/sf2e/workshop-cnc.ogg",
    "sounds/sf2e/workshop-steppers.ogg",
    "sounds/sf2e/workshop-servo.ogg",
    "sounds/sf2e/workshop-servo-2.ogg",
    "sounds/sf2e/workshop-drill.ogg",
  ],
  forge: ["sounds/sf2e/forge-plasma.ogg", "sounds/sf2e/forge-mig.ogg", "sounds/sf2e/forge-arc.ogg"],
  alchemy: ["sounds/sf2e/lab-fridge.ogg", "sounds/sf2e/lab-monitor.ogg", "sounds/sf2e/lab-bubbling.ogg", "sounds/sf2e/lab-ambience.ogg"],
  study: [
    "sounds/sf2e/study-keyboard.ogg",
    "sounds/sf2e/study-transmission.ogg",
    "sounds/sf2e/study-telemetry.ogg",
    "sounds/sf2e/study-computer-room.ogg",
    "sounds/sf2e/study-interface.ogg",
  ],
  performance: ["sounds/sf2e/performance-club.ogg", "sounds/sf2e/performance-rave.ogg"],
  piloting: ["sounds/sf2e/piloting-interior.ogg", "sounds/sf2e/piloting-engine.ogg"],
  city: [
    "sounds/sf2e/city-flyby.ogg",
    "sounds/sf2e/city-flyby-2.ogg",
    "sounds/sf2e/city-crowd.ogg",
    "sounds/sf2e/city-neon.ogg",
    "sounds/sf2e/city-street.ogg",
    "sounds/sf2e/city-distant.ogg",
    "sounds/sf2e/city-station.ogg",
    "sounds/sf2e/city-aircraft.ogg",
    "sounds/sf2e/city-announcement.ogg",
  ],
};

/** The bundled clips for a system: each system's own set, never the other's. */
export function bundledSounds(systemId: string): Readonly<Record<SoundSet, readonly string[]>> {
  return systemId === "sf2e" ? SF2E_SOUNDS : PF2E_SOUNDS;
}

/** At most this many clips play for one day. */
export const MAX_CLIPS_PER_DAY = 2;

export interface WorkContext {
  activityId: string;
  /** The statistic the work uses, when known (Earn Income's skill, a project's skill). */
  statistic?: string | null;
  /** The item being made, for Craft. */
  item?: { type?: string; traits?: readonly string[] } | null;
}

const STUDY_SKILLS = new Set(["arcana", "occultism", "religion", "society", "computers"]);
const ALCHEMY_SKILLS = new Set(["medicine", "nature"]);
const FORGE_TYPES = new Set(["weapon", "armor", "shield"]);

function bySkill(statistic: string | null | undefined): WorkKind | null {
  if (!statistic) return null;
  if (statistic === "crafting") return "workshop";
  if (statistic === "performance") return "performance";
  if (statistic === "piloting") return "piloting";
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
 * land). Craft goes by the item: alchemical items bubble, weapons and armor ring on the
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
 * MAX_CLIPS_PER_DAY. With `withCity` and city clips in the library, the day's second clip is the
 * city around the work instead (a skycar going by, a crowd): one work clip, then one city clip.
 */
export function pickClips(
  kinds: readonly (WorkKind | null)[],
  mode: SoundMode,
  library: Readonly<Record<WorkKind, readonly string[]>> & Partial<Record<typeof CITY, readonly string[]>>,
  random: () => number = Math.random,
  withCity = false,
): string[] {
  const working = kinds.filter((k): k is WorkKind => k !== null);
  if (mode === "off" || working.length === 0) return [];
  const pick = (list: readonly string[]): string | null => (list.length === 0 ? null : list[Math.floor(random() * list.length)] ?? list[0]!);
  const city = withCity ? (library[CITY] ?? []) : [];
  const workSlots = city.length > 0 ? 1 : MAX_CLIPS_PER_DAY;
  let clips: string[];
  if (mode === "random") {
    const all = WORK_KINDS.flatMap((k) => library[k]);
    const count = Math.min(workSlots, working.length, all.length);
    clips = [];
    for (let i = 0; i < count; i++) {
      const clip = pick(all.filter((c) => !clips.includes(c)));
      if (clip) clips.push(clip);
    }
  } else {
    const counts = new Map<WorkKind, number>();
    for (const kind of working) counts.set(kind, (counts.get(kind) ?? 0) + 1);
    clips = [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || WORK_KINDS.indexOf(a[0]) - WORK_KINDS.indexOf(b[0]))
      .map(([kind]) => pick(library[kind]))
      .filter((c): c is string => c !== null)
      .slice(0, workSlots);
  }
  const around = pick(city);
  return around && clips.length > 0 ? [...clips, around] : clips;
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
