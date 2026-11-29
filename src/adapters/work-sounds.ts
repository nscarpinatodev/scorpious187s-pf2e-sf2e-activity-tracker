import { MODULE_ID } from "../constants.ts";
import { BUNDLED_SOUNDS, WORK_KINDS, inFolder, isAudioFile, pickClips, readCue, type WorkKind } from "../rules/work-sounds.ts";
import { workSoundFolder, workSoundMode, workSoundVolume, writeSoundCue } from "../settings.ts";

/**
 * Playing work sounds on every client.
 *
 * A GM picks the clips for a day and writes them as a cue to a hidden world setting. Foundry sends
 * the change to every connected client, and each one plays the clips itself, at its own user's
 * volume (a client setting), fading in and out over FADE_MS. Only GMs can write world settings
 * (the server checks SETTINGS_MODIFY), so no socket message is needed; the received cue is still
 * checked against the clips this world allows before anything plays.
 *
 * Foundry 14.371: `AudioHelper#play(src, {context, volume, fade})` loads and plays a Sound
 * (client/audio/helper.mjs); `Sound#stop({fade})` fades out (client/audio/sound.mjs);
 * `FilePicker.browse(source, target)` lists a folder (client/applications/apps/file-picker.mjs).
 */

export const FADE_MS = 300;
/** A clip plays at most this long; longer files from a GM's folder are faded out here. */
const MAX_CLIP_SECONDS = 6;
/** The second clip of a day starts this long after the first. */
const STAGGER_MS = 1200;

const bundledPath = (relative: string): string => `modules/${MODULE_ID}/${relative}`;

function bundled(kind: WorkKind): string[] {
  return BUNDLED_SOUNDS[kind].map(bundledPath);
}

/** Clips allowed in a cue: the bundled ones, or audio files in one of the GM's sound folders. */
function allowed(src: string): boolean {
  return WORK_KINDS.some((kind) => bundled(kind).includes(src) || inFolder(src, workSoundFolder(kind)));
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

/** The clips for each kind of work: the GM's folder when it is set and holds audio, else the bundled ones. */
async function library(): Promise<Record<WorkKind, string[]>> {
  const entries = await Promise.all(
    WORK_KINDS.map(async (kind): Promise<[WorkKind, string[]]> => {
      const folder = workSoundFolder(kind);
      const own = folder ? await folderClips(folder) : [];
      return [kind, own.length > 0 ? own : bundled(kind)];
    }),
  );
  return Object.fromEntries(entries) as Record<WorkKind, string[]>;
}

/** GM: plays one day's work sounds for everyone. Does nothing when sounds are off or nobody works. */
export async function cueWorkSounds(kinds: readonly (WorkKind | null)[]): Promise<void> {
  if (!game.user.isGM) return;
  const mode = workSoundMode();
  if (mode === "off") return;
  const srcs = pickClips(kinds, mode, await library());
  if (srcs.length === 0) return;
  await writeSoundCue({ id: foundry.utils.randomID(), srcs });
}

interface PlayingSound {
  duration?: number;
  stop(options?: { fade?: number }): Promise<unknown>;
}

async function playClip(src: string, volume: number): Promise<void> {
  const audio = (game as unknown as { audio: unknown }).audio as {
    environment?: unknown;
    play(src: string, options: { context?: unknown; volume: number; fade: number }): Promise<PlayingSound>;
  };
  const sound = await audio.play(src, { context: audio.environment, volume, fade: FADE_MS });
  const length = Math.min(typeof sound.duration === "number" && sound.duration > 0 ? sound.duration : MAX_CLIP_SECONDS, MAX_CLIP_SECONDS);
  setTimeout(() => void sound.stop({ fade: FADE_MS }).catch(() => undefined), Math.max(0, length * 1000 - FADE_MS));
}

/** Every client: plays a cue the GM wrote, at this user's volume. A bad cue is ignored. */
export function playWorkSoundCue(raw: unknown): void {
  const cue = readCue(raw, allowed);
  const volume = workSoundVolume();
  if (!cue || volume <= 0) return;
  cue.srcs.forEach((src, i) => {
    setTimeout(() => void playClip(src, volume).catch(() => undefined), i * STAGGER_MS);
  });
}
