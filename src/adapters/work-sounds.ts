import { MODULE_ID } from "../constants.ts";
import { bundledSounds, SOUND_SETS, inFolder, isAudioFile, pickClips, readCue, type SoundSet, type WorkKind } from "../rules/work-sounds.ts";
import { workSoundCity, workSoundFolder, workSoundMode, workSoundVolume, writeSoundCue } from "../settings.ts";
import { cinematicLengthMs, cinematicPanelMs, playsCinematic } from "./time-skip.ts";

/**
 * Playing work sounds on every client.
 *
 * A GM picks the clips for a day and writes them as a cue to a hidden world setting. Foundry sends
 * the change to every connected client, and each one plays the clips itself, at its own user's
 * volume (a client setting), fading in and out over FADE_MS. Only GMs can write world settings
 * (the server checks SETTINGS_MODIFY), so no socket message is needed; the received cue is still
 * checked against the clips this world allows before anything plays.
 *
 * Foundry 14.371: `AudioHelper#play(src, {context, volume, fade, loop})` loads and plays a Sound
 * (client/audio/helper.mjs); `Sound#stop({fade})` fades out (client/audio/sound.mjs);
 * `FilePicker.browse(source, target)` lists a folder (client/applications/apps/file-picker.mjs).
 */

export const FADE_MS = 300;
/** The second clip of a day starts this long after the first. */
const STAGGER_MS = 1200;

const bundledPath = (relative: string): string => `modules/${MODULE_ID}/${relative}`;

/** This world's system's bundled clips for a set (PF2e and SF2e each have their own). */
function bundled(set: SoundSet): string[] {
  return bundledSounds(game.system.id)[set].map(bundledPath);
}

/** Clips allowed in a cue: the bundled ones, or audio files in one of the GM's sound folders. */
function allowed(src: string): boolean {
  return SOUND_SETS.some((set) => bundled(set).includes(src) || inFolder(src, workSoundFolder(set)));
}

async function folderClips(folder: string): Promise<string[]> {
  try {
    const picker = (foundry.applications as unknown as { apps: { FilePicker: { implementation: { browse(source: string, target: string): Promise<{ files?: string[] }> } } } }).apps.FilePicker.implementation;
    const result = await picker.browse("data", folder);
    return (result.files ?? []).filter((f) => isAudioFile(f) && inFolder(f, folder));
  } catch {
    return [];
  }
}

/** The clips for each kind of work and the city: the GM's folder when it is set and holds audio, else the bundled ones. */
async function library(): Promise<Record<SoundSet, string[]>> {
  const entries = await Promise.all(
    SOUND_SETS.map(async (set): Promise<[SoundSet, string[]]> => {
      const folder = workSoundFolder(set);
      const own = folder ? await folderClips(folder) : [];
      return [set, own.length > 0 ? own : bundled(set)];
    }),
  );
  return Object.fromEntries(entries) as Record<SoundSet, string[]>;
}

/** GM: plays one day's work sounds for everyone, for a clock move of `seconds`. Does nothing when sounds are off or nobody works. */
export async function cueWorkSounds(kinds: readonly (WorkKind | null)[], seconds = 0): Promise<void> {
  if (!game.user.isGM) return;
  const mode = workSoundMode();
  if (mode === "off") return;
  const srcs = pickClips(kinds, mode, await library(), Math.random, workSoundCity());
  if (srcs.length === 0) return;
  await writeSoundCue({ id: foundry.utils.randomID(), srcs, cinematic: playsCinematic(seconds) });
}

interface PlayingSound {
  stop(options?: { fade?: number }): Promise<unknown>;
}

/**
 * How long the clips play. They loop, and are faded out:
 *  - with Calendaria's cinematic: when it ends (`calendaria.cinematicEnd`, or `cinematicAbort`), or
 *    at the length Calendaria gives it once it starts (`calendaria.cinematicStart` carries its
 *    keyframes), whichever comes first; until it starts, at most WAIT_FOR_CINEMATIC_MS;
 *  - without one: after one cinematic panel's length (Calendaria's own setting, or 3 seconds).
 * Calendaria 1.4.11 fires these hooks on every client that plays the cinematic.
 */
const WAIT_FOR_CINEMATIC_MS = 8000;

let playing: { sounds: PlayingSound[]; timer: ReturnType<typeof setTimeout> | null; starts: ReturnType<typeof setTimeout>[] } | null = null;

function stopAll(): void {
  const current = playing;
  playing = null;
  if (!current) return;
  if (current.timer) clearTimeout(current.timer);
  for (const start of current.starts) clearTimeout(start);
  for (const sound of current.sounds) void sound.stop({ fade: FADE_MS }).catch(() => undefined);
}

/** Fades the current clips out `ms` from now (never sooner than a fade). */
function stopAfter(ms: number): void {
  if (!playing) return;
  if (playing.timer) clearTimeout(playing.timer);
  playing.timer = setTimeout(stopAll, Math.max(FADE_MS, ms - FADE_MS));
}

let hooked = false;

/** Every client: follows Calendaria's cinematic so the clips end with it. Registered once. */
function hookCinematic(): void {
  if (hooked) return;
  hooked = true;
  Hooks.on("calendaria.cinematicStart", (payload: unknown) => {
    const keyframes = (payload as { keyframes?: unknown[] } | null)?.keyframes?.length ?? 0;
    stopAfter(cinematicLengthMs(keyframes) + FADE_MS);
  });
  Hooks.on("calendaria.cinematicEnd", () => stopAll());
  Hooks.on("calendaria.cinematicAbort", () => stopAll());
}

async function playClip(src: string, volume: number): Promise<PlayingSound> {
  const audio = (game as unknown as { audio: unknown }).audio as {
    environment?: unknown;
    play(src: string, options: { context?: unknown; volume: number; fade: number; loop: boolean }): Promise<PlayingSound>;
  };
  return audio.play(src, { context: audio.environment, volume, fade: FADE_MS, loop: true });
}

/** Every client: plays a cue the GM wrote, at this user's volume, for as long as its clock move lasts. A bad cue is ignored. */
export function playWorkSoundCue(raw: unknown): void {
  const cue = readCue(raw, allowed);
  const volume = workSoundVolume();
  if (!cue || volume <= 0) return;
  hookCinematic();
  stopAll();
  const current: NonNullable<typeof playing> = { sounds: [], timer: null, starts: [] };
  playing = current;
  stopAfter(cue.cinematic ? WAIT_FOR_CINEMATIC_MS : cinematicPanelMs());
  cue.srcs.forEach((src, i) => {
    const start = setTimeout(() => {
      void playClip(src, volume)
        .then((sound) => {
          // The day may already be over (its cinematic ended while the clip loaded).
          if (playing === current) current.sounds.push(sound);
          else void sound.stop({ fade: FADE_MS }).catch(() => undefined);
        })
        .catch(() => undefined);
    }, i * STAGGER_MS);
    current.starts.push(start);
  });
}
