import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bundledSounds, MAX_CLIPS_PER_DAY, PF2E_SOUNDS, SF2E_SOUNDS, SOUND_SETS, inFolder, pickClips, readCue, workKindOf } from "../../src/rules/work-sounds.ts";

const BUNDLED_SOUNDS = PF2E_SOUNDS;

/** Pure rules for work sounds. Playing them on clients is covered by manual QA (docs/MANUAL-QA.md). */

const always = () => 0;

describe("workKindOf", () => {
  it("hears Craft by the item: alchemy bubbles, weapons and armor on the anvil, the rest in the workshop", () => {
    expect(workKindOf({ activityId: "pf2e.craft", item: { type: "consumable", traits: ["alchemical", "consumable"] } })).toBe("alchemy");
    expect(workKindOf({ activityId: "pf2e.craft", item: { type: "weapon", traits: [] } })).toBe("forge");
    expect(workKindOf({ activityId: "pf2e.craft", item: { type: "armor" } })).toBe("forge");
    expect(workKindOf({ activityId: "pf2e.craft", item: { type: "equipment", traits: [] } })).toBe("workshop");
    expect(workKindOf({ activityId: "pf2e.craft", item: null })).toBe("workshop");
  });

  it("hears Earn Income and projects by the skill, and study activities as study", () => {
    expect(workKindOf({ activityId: "pf2e.earn-income", statistic: "crafting" })).toBe("workshop");
    expect(workKindOf({ activityId: "pf2e.earn-income", statistic: "medicine" })).toBe("alchemy");
    expect(workKindOf({ activityId: "pf2e.earn-income", statistic: "sailing-lore" })).toBe("study");
    expect(workKindOf({ activityId: "pf2e.earn-income", statistic: "performance" })).toBe("performance");
    expect(workKindOf({ activityId: "pf2e.earn-income", statistic: "athletics" })).toBeNull();
    expect(workKindOf({ activityId: "pf2eam.custom-project", statistic: "athletics" })).toBe("workshop");
    expect(workKindOf({ activityId: "pf2e.retraining" })).toBe("study");
    expect(workKindOf({ activityId: "pf2e.treat-disease" })).toBe("alchemy");
    expect(workKindOf({ activityId: "pf2e.long-term-rest" })).toBeNull();
  });

  it("hears SF2e downtime by its own activity IDs", () => {
    expect(workKindOf({ activityId: "sf2e.craft", item: { type: "weapon" } })).toBe("forge");
    expect(workKindOf({ activityId: "sf2e.earn-income", statistic: "computers" })).toBe("study");
    expect(workKindOf({ activityId: "sf2e.earn-income", statistic: "piloting" })).toBe("piloting");
    expect(workKindOf({ activityId: "sf2e.earn-income", statistic: "performance" })).toBe("performance");
    expect(workKindOf({ activityId: "sf2e.earn-income", statistic: "crafting" })).toBe("workshop");
    expect(workKindOf({ activityId: "sf2e.retraining" })).toBe("study");
    expect(workKindOf({ activityId: "sf2e.treat-disease" })).toBe("alchemy");
    expect(workKindOf({ activityId: "sf2e.subsist" })).toBeNull();
  });
});

describe("pickClips", () => {
  it("plays nothing when sounds are off or nobody works", () => {
    expect(pickClips(["workshop"], "off", BUNDLED_SOUNDS, always)).toEqual([]);
    expect(pickClips([null, null], "by-work", BUNDLED_SOUNDS, always)).toEqual([]);
    expect(pickClips([], "random", BUNDLED_SOUNDS, always)).toEqual([]);
  });

  it("by work: one clip per kind of work, the commonest first (ties in a fixed order), at most two", () => {
    expect(pickClips(["study", "workshop", "workshop", "alchemy"], "by-work", BUNDLED_SOUNDS, always)).toEqual([BUNDLED_SOUNDS.workshop[0], BUNDLED_SOUNDS.alchemy[0]]);
    expect(pickClips(["forge"], "by-work", BUNDLED_SOUNDS, always)).toEqual([BUNDLED_SOUNDS.forge[0]]);
  });

  it("random: different clips from any kind, no more than the people working or the limit", () => {
    const clips = pickClips(["workshop", "workshop", "workshop"], "random", BUNDLED_SOUNDS, Math.random);
    expect(clips).toHaveLength(MAX_CLIPS_PER_DAY);
    expect(new Set(clips).size).toBe(clips.length);
    expect(pickClips([null, "study"], "random", BUNDLED_SOUNDS, Math.random)).toHaveLength(1);
  });

  it("ships every bundled clip, for each system", () => {
    for (const system of ["pf2e", "sf2e"]) for (const set of SOUND_SETS) for (const clip of bundledSounds(system)[set]) expect(existsSync(join(process.cwd(), clip)), clip).toBe(true);
  });

  it("keeps each system's clips apart: SF2e plays its own set, PF2e keeps the medieval one", () => {
    expect(bundledSounds("sf2e")).toBe(SF2E_SOUNDS);
    expect(bundledSounds("pf2e")).toBe(PF2E_SOUNDS);
    const pf2e = new Set(SOUND_SETS.flatMap((s) => PF2E_SOUNDS[s]));
    expect(SOUND_SETS.flatMap((s) => SF2E_SOUNDS[s]).some((c) => pf2e.has(c))).toBe(false);
    expect(SOUND_SETS.every((s) => SF2E_SOUNDS[s].length > 0)).toBe(true);
    expect(PF2E_SOUNDS.performance).toEqual([]);
    expect(PF2E_SOUNDS.city).toEqual([]);
  });

  it("with the city on: one work clip, then one city clip; nothing from the city when nobody works", () => {
    expect(pickClips(["workshop", "study"], "by-work", SF2E_SOUNDS, always, true)).toEqual([SF2E_SOUNDS.workshop[0], SF2E_SOUNDS.city[0]]);
    expect(pickClips(["piloting"], "random", SF2E_SOUNDS, always, true)).toHaveLength(2);
    expect(pickClips([null], "by-work", SF2E_SOUNDS, always, true)).toEqual([]);
    // No city clips (PF2e), or the setting off: two work clips as before.
    expect(pickClips(["workshop", "study"], "by-work", PF2E_SOUNDS, always, true)).toEqual([PF2E_SOUNDS.workshop[0], PF2E_SOUNDS.study[0]]);
    expect(pickClips(["workshop", "study"], "by-work", SF2E_SOUNDS, always, false)).toEqual([SF2E_SOUNDS.workshop[0], SF2E_SOUNDS.study[0]]);
    // A kind with no clips in this system is silent, and does not take a slot.
    expect(pickClips(["performance", "forge"], "by-work", PF2E_SOUNDS, always)).toEqual([PF2E_SOUNDS.forge[0]]);
  });
});

describe("readCue (what a client will play)", () => {
  const allowed = (src: string) => src.startsWith("modules/pf2e-activity-manager/sounds/") || inFolder(src, "sounds/gm");

  it("plays an allowed cue", () => {
    expect(readCue({ id: "abc", srcs: ["modules/pf2e-activity-manager/sounds/workshop-saw-1.ogg", "sounds/gm/anvil.mp3"] }, allowed)).toEqual({
      id: "abc",
      srcs: ["modules/pf2e-activity-manager/sounds/workshop-saw-1.ogg", "sounds/gm/anvil.mp3"],
      cinematic: false,
    });
    // A cue for a move that plays Calendaria's cinematic lasts until the cinematic ends.
    expect(readCue({ id: "abc", srcs: ["sounds/gm/anvil.mp3"], cinematic: true }, allowed)?.cinematic).toBe(true);
    expect(readCue({ id: "abc", srcs: ["sounds/gm/anvil.mp3"], cinematic: "yes" }, allowed)?.cinematic).toBe(false);
  });

  it("ignores anything else", () => {
    expect(readCue(null, allowed)).toBeNull();
    expect(readCue({}, allowed)).toBeNull();
    expect(readCue({ id: "abc", srcs: [] }, allowed)).toBeNull();
    expect(readCue({ id: "abc", srcs: ["https://example.com/loud.ogg"] }, allowed)).toBeNull();
    expect(readCue({ id: "abc", srcs: ["sounds/gm/../../secret.ogg"] }, allowed)).toBeNull();
    expect(readCue({ id: "abc", srcs: ["sounds/gm/notes.txt"] }, allowed)).toBeNull();
    expect(readCue({ id: "abc", srcs: ["sounds/gm/a.ogg", "sounds/gm/b.ogg", "sounds/gm/c.ogg"] }, allowed)).toBeNull();
    expect(inFolder("sounds/gmx/a.ogg", "sounds/gm")).toBe(false);
    expect(inFolder("sounds/gm/a.ogg", "")).toBe(false);
  });
});
