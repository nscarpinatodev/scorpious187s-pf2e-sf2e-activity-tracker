import type { SupportedSystemId } from "../constants.ts";
import type {
  ActivityDefinition,
  ActivityKind,
  ActivityMode,
  DurationPolicy,
  FeatCapability,
  SecrecyPolicy,
  TargetConstraint,
} from "../domain/types.ts";

/**
 * Built-in activity definitions, one list per supported system.
 *
 * `pf2e` and `sf2e` are separate systems that share a codebase. Each list was checked against
 * that system's own compendium, and nothing here assumes that what holds for one holds for the
 * other:
 *
 *  - pf2e: pack `pf2e.actionspf2e`, source at tag `pf2e-8.7.2`.
 *  - sf2e: pack `sf2e.actions`, source at tag `sf2e-1.7.2` (the same commit, 42040d8b), and a
 *    read of the installed sf2e 1.7.2 pack, which matched the source exactly.
 *
 * What the audit found about sf2e:
 *  - Many activities are the pf2e documents copied into the sf2e pack at build time
 *    (build/duplicates.json). They keep the same document ID but live in a different pack and
 *    carry a Starfinder publication.
 *  - Others (Treat Wounds, Repair, Craft, Earn Income...) are sf2e's own documents. They happen to
 *    reuse the pf2e document IDs, but their text differs: Treat Wounds needs a medkit, for one.
 *  - Sustain an Effect, Identify Alchemy and Long-Term Rest are not in the sf2e pack, so they are
 *    not registered for sf2e.
 *  - sf2e has exploration activities pf2e lacks. Five are registered: Analyze Environment,
 *    Implant Augmentation, Install Upgrade, Livestream and Recharge.
 *
 * Activity IDs are namespaced by system (`pf2e.treat-wounds`, `sf2e.treat-wounds`) so stored
 * state can never apply one system's rule under the other's name.
 *
 * Entries in ASSISTED_PF2E (and, for SF2e, ASSISTED_SF2E) are ASSISTED: the module rolls with the system's own roller and
 * proposes changes that a GM confirms. Everything else is TRACK-ONLY: recorded, never rolled or applied. Classification (continuous, timed, trigger,
 * project) was reviewed by hand per activity and per system, not inferred from traits.
 * See docs/RULES-TRACEABILITY.md for the per-activity record.
 */

interface SystemSource {
  /** Compendium UUID prefix for the system's action documents. */
  pack: string;
  /** Publication title the system records on these documents. */
  publication: string;
}

const SOURCES: Readonly<Record<SupportedSystemId, SystemSource>> = {
  pf2e: { pack: "Compendium.pf2e.actionspf2e.Item", publication: "Pathfinder Player Core" },
  sf2e: { pack: "Compendium.sf2e.actions.Item", publication: "Starfinder Player Core" },
};

const TEN_MINUTES = 600;

interface Spec {
  slug: string;
  /** Document ID in the system's action compendium. */
  documentId: string;
  mode: ActivityMode;
  kind: ActivityKind;
  duration: DurationPolicy;
  secrecy?: SecrecyPolicy;
  targets?: TargetConstraint;
  statistics?: string[];
  prerequisiteKeys?: string[];
  feats?: FeatCapability[];
  /** True when the activity involves no check under ordinary rules. */
  noCheck?: boolean;
}

/**
 * PF2e activities the module assists with: it rolls the check with the system's roller (or takes a
 * GM-entered result) and proposes the resulting changes for GM confirmation. Every one has a planner
 * in src/rules/exploration.ts or src/rules/downtime-planners.ts; a test keeps the two lists equal.
 * SF2e activities are track-only unless listed in ASSISTED_SF2E, each audited against SF2e's own
 * document and tested on its own.
 */
export const ASSISTED_PF2E: ReadonlySet<string> = new Set([
  "treat-wounds", "refocus", "repair", "identify-magic", "search", "investigate", "sense-direction", "cover-tracks", "track", "avoid-notice",
  "earn-income", "craft", "subsist", "treat-disease", "create-forgery", "learn-a-spell", "long-term-rest", "retraining",
]);

/**
 * SF2e activities the module assists with. Earn Income only: SF2e's own document (Starfinder Player
 * Core pg. 186) and its credits table were audited (src/rules/tables.ts). Everything else in SF2e is
 * track-only.
 */
export const ASSISTED_SF2E: ReadonlySet<string> = new Set(["earn-income"]);

function define(system: SupportedSystemId, spec: Spec): ActivityDefinition {
  const assisted = system === "pf2e" ? ASSISTED_PF2E.has(spec.slug) : ASSISTED_SF2E.has(spec.slug);
  const source = SOURCES[system];
  return {
    id: `${system}.${spec.slug}`,
    labelKey: `PF2EAM.Activity.${spec.slug}`,
    mode: spec.mode,
    kind: spec.kind,
    duration: spec.duration,
    statistics: spec.statistics ?? [],
    targets: spec.targets ?? "gm-decides",
    prerequisiteKeys: spec.prerequisiteKeys ?? [],
    overlap: "exclusive",
    feats: spec.feats ?? [],
    secrecy: spec.secrecy ?? "public",
    // The system sets its own "remaster" flag on these documents; for sf2e it is simply true.
    rules: { publication: source.publication, remaster: true, compendiumUuid: `${source.pack}.${spec.documentId}` },
    automation: assisted ? "assisted" : "track-only",
    resolution: spec.noCheck ? "no-check" : assisted ? "rolled" : "manual",
    houseRule: false,
    origin: "builtin",
  };
}

const continuous = (slug: string, documentId: string, extra: Partial<Spec> = {}): Spec => ({
  slug,
  documentId,
  mode: "exploration",
  kind: "continuous",
  duration: { type: "continuous" },
  ...extra,
});

const notImplemented = (...names: string[]): FeatCapability[] =>
  names.map((name) => ({ name, support: "not-implemented" as const }));

/**
 * Continuous travel activities present in both systems' compendiums with the same document ID.
 * In sf2e these are the pf2e documents copied in at build time.
 */
const SHARED_TRAVEL: readonly Spec[] = [
  continuous("avoid-notice", "IE2nThCmoyhQA0Jn"),
  continuous("defend", "cYtYKa1gDEl7y2N0", { noCheck: true }),
  continuous("detect-magic", "Yb0C1uLzeHrVLl7a", { noCheck: true }),
  continuous("follow-the-expert", "tfa4Sh7wcxCEqL29", { noCheck: true }),
  continuous("hustle", "JuqmIAnkL9hVGai8", { noCheck: true }),
  continuous("investigate", "EwgTZBWsc8qKaViP", { secrecy: "gm-decides" }),
  continuous("repeat-a-spell", "OQaFzDtVEOMWizJJ", { noCheck: true }),
  continuous("scout", "kV3XM0YJeS2KCSOb", { noCheck: true }),
  continuous("search", "TiNDYUGlMmxzxBYU", { secrecy: "gm-decides" }),
  continuous("cover-tracks", "SB7cMECVtE06kByk", { statistics: ["survival"] }),
  continuous("track", "EA5vuSgJfiHH7plD"),
];

const PF2E: readonly Spec[] = [
  ...SHARED_TRAVEL,
  continuous("sustain-an-effect", "UqUDWO0TuSzEAKpw", { noCheck: true }),

  // A check made when the GM calls for it.
  { slug: "sense-direction", documentId: "fJImDBQfqfjKJOhk", mode: "exploration", kind: "trigger", duration: { type: "gm-set" }, secrecy: "secret" },

  // Timed tasks.
  {
    slug: "treat-wounds",
    documentId: "1kGNdIIhuglAjIp9",
    mode: "exploration",
    kind: "timed",
    duration: { type: "fixed", seconds: TEN_MINUTES },
    targets: "creature",
    prerequisiteKeys: ["PF2EAM.Prerequisite.healersToolkit"],
    // Natural Medicine: Nature is accepted in place of Medicine (exploration.ts); its wilderness bonus is the GM's.
    feats: [...notImplemented("Continual Recovery", "Ward Medic", "Risky Surgery", "Assurance"), { name: "Natural Medicine", support: "manual" as const }],
  },
  {
    slug: "refocus",
    documentId: "OSefkMgojBLqmRDh",
    mode: "exploration",
    kind: "timed",
    duration: { type: "fixed", seconds: TEN_MINUTES },
    targets: "none",
    prerequisiteKeys: ["PF2EAM.Prerequisite.focusPool"],
    noCheck: true,
  },
  {
    slug: "repair",
    documentId: "bT3skovyLUtP22ME",
    mode: "exploration",
    kind: "timed",
    duration: { type: "fixed", seconds: TEN_MINUTES },
    targets: "item",
    prerequisiteKeys: ["PF2EAM.Prerequisite.repairToolkit"],
    feats: notImplemented("Quick Repair"),
  },
  { slug: "identify-magic", documentId: "eReSHVEPCsdkSL4G", mode: "exploration", kind: "timed", duration: { type: "fixed", seconds: TEN_MINUTES }, secrecy: "secret" },
  {
    slug: "identify-alchemy",
    documentId: "Q4kdWVOf2ztIBFg1",
    mode: "exploration",
    kind: "timed",
    duration: { type: "fixed", seconds: TEN_MINUTES },
    targets: "item",
    secrecy: "secret",
    prerequisiteKeys: ["PF2EAM.Prerequisite.alchemistsToolkit"],
  },
  { slug: "decipher-writing", documentId: "d9gbpiQjChYDYA2L", mode: "exploration", kind: "timed", duration: { type: "gm-set" }, secrecy: "secret" },
  {
    slug: "learn-a-spell",
    documentId: "Q5iIYCFdqJFM31GW",
    mode: "exploration",
    kind: "timed",
    duration: { type: "gm-set" },
    prerequisiteKeys: ["PF2EAM.Prerequisite.learnASpell"],
  },

  // Downtime.
  { slug: "earn-income", documentId: "QyzlsLrqM0EEwd7j", mode: "downtime", kind: "project", duration: { type: "gm-set" } },
  { slug: "craft", documentId: "rmwa3OyhTZ2i2AHl", mode: "downtime", kind: "project", duration: { type: "gm-set" }, targets: "item", statistics: ["crafting"] },
  { slug: "subsist", documentId: "49y9Ec4bDii8pcD3", mode: "downtime", kind: "timed", duration: { type: "gm-set" } },
  { slug: "retraining", documentId: "24PSsn1SKpUwYA1X", mode: "downtime", kind: "project", duration: { type: "gm-set" }, targets: "none", noCheck: true },
  {
    slug: "treat-disease",
    documentId: "TC7OcDa7JlWbqMaN",
    mode: "downtime",
    kind: "timed",
    duration: { type: "gm-set" },
    targets: "creature",
    prerequisiteKeys: ["PF2EAM.Prerequisite.healersToolkit"],
  },
  { slug: "long-term-rest", documentId: "DXIZ4DHGxhZiWNWb", mode: "downtime", kind: "timed", duration: { type: "gm-set" }, targets: "none", noCheck: true },
  {
    slug: "create-forgery",
    documentId: "ftG89SjTSa9DYDOD",
    mode: "downtime",
    kind: "project",
    duration: { type: "gm-set" },
    secrecy: "secret",
    prerequisiteKeys: ["PF2EAM.Prerequisite.writingMaterials"],
  },
];

const SF2E: readonly Spec[] = [
  ...SHARED_TRAVEL,
  // sf2e only. Both are done while travelling; the document states no duration for either.
  continuous("analyze-environment", "PKu1HhCbmhuwm82o", { noCheck: true, prerequisiteKeys: ["PF2EAM.Prerequisite.environmentalSensors"] }),
  continuous("livestream", "n2QwzNZLrpVnM58K", { noCheck: true, prerequisiteKeys: ["PF2EAM.Prerequisite.camera"] }),

  // A check made when the GM calls for it.
  { slug: "sense-direction", documentId: "fJImDBQfqfjKJOhk", mode: "exploration", kind: "trigger", duration: { type: "gm-set" }, secrecy: "secret" },

  // Timed tasks. Treat Wounds and Repair are sf2e's own documents, not copies of pf2e's.
  {
    slug: "treat-wounds",
    documentId: "1kGNdIIhuglAjIp9",
    mode: "exploration",
    kind: "timed",
    duration: { type: "fixed", seconds: TEN_MINUTES },
    targets: "creature",
    prerequisiteKeys: ["PF2EAM.Prerequisite.medkit"],
    // Only the feats from the rules contract that exist in the sf2e feats compendium.
    feats: notImplemented("Continual Recovery", "Ward Medic", "Assurance"),
  },
  {
    slug: "refocus",
    documentId: "OSefkMgojBLqmRDh",
    mode: "exploration",
    kind: "timed",
    duration: { type: "fixed", seconds: TEN_MINUTES },
    targets: "none",
    prerequisiteKeys: ["PF2EAM.Prerequisite.focusPool"],
    noCheck: true,
  },
  {
    slug: "repair",
    documentId: "bT3skovyLUtP22ME",
    mode: "exploration",
    kind: "timed",
    duration: { type: "fixed", seconds: TEN_MINUTES },
    targets: "item",
    prerequisiteKeys: ["PF2EAM.Prerequisite.repairToolkit"],
    feats: notImplemented("Quick Repair"),
  },
  { slug: "identify-magic", documentId: "eReSHVEPCsdkSL4G", mode: "exploration", kind: "timed", duration: { type: "fixed", seconds: TEN_MINUTES }, secrecy: "secret" },
  { slug: "decipher-writing", documentId: "d9gbpiQjChYDYA2L", mode: "exploration", kind: "timed", duration: { type: "gm-set" }, secrecy: "secret" },
  {
    slug: "learn-a-spell",
    documentId: "Q5iIYCFdqJFM31GW",
    mode: "exploration",
    kind: "timed",
    duration: { type: "gm-set" },
    prerequisiteKeys: ["PF2EAM.Prerequisite.learnASpell"],
  },
  // sf2e only.
  {
    slug: "install-upgrade",
    documentId: "d4vJxq49lUb7fGXq",
    mode: "exploration",
    kind: "timed",
    duration: { type: "fixed", seconds: TEN_MINUTES },
    targets: "item",
    prerequisiteKeys: ["PF2EAM.Prerequisite.repairToolkit"],
    noCheck: true,
  },
  {
    slug: "implant-augmentation",
    documentId: "Iy3IsWEfMLGiVAPv",
    mode: "exploration",
    kind: "timed",
    // The document gives a time per item level that also depends on where the work is done.
    duration: { type: "gm-set" },
    targets: "creature",
    prerequisiteKeys: ["PF2EAM.Prerequisite.medkit", "PF2EAM.Prerequisite.augmentationTraining"],
    noCheck: true,
  },
  {
    slug: "recharge",
    documentId: "ydUK0TjHlK8VKgbs",
    mode: "exploration",
    kind: "timed",
    // The document gives a time only for a charging station.
    duration: { type: "gm-set" },
    targets: "item",
    prerequisiteKeys: ["PF2EAM.Prerequisite.battery"],
    noCheck: true,
  },

  // Downtime. Craft, Earn Income, Subsist and Treat Disease are sf2e's own documents.
  { slug: "earn-income", documentId: "QyzlsLrqM0EEwd7j", mode: "downtime", kind: "project", duration: { type: "gm-set" } },
  { slug: "craft", documentId: "rmwa3OyhTZ2i2AHl", mode: "downtime", kind: "project", duration: { type: "gm-set" }, targets: "item", statistics: ["crafting"] },
  { slug: "subsist", documentId: "49y9Ec4bDii8pcD3", mode: "downtime", kind: "timed", duration: { type: "gm-set" } },
  { slug: "retraining", documentId: "24PSsn1SKpUwYA1X", mode: "downtime", kind: "project", duration: { type: "gm-set" }, targets: "none", noCheck: true },
  {
    slug: "treat-disease",
    documentId: "TC7OcDa7JlWbqMaN",
    mode: "downtime",
    kind: "timed",
    duration: { type: "gm-set" },
    targets: "creature",
    prerequisiteKeys: ["PF2EAM.Prerequisite.medkit"],
  },
  {
    slug: "create-forgery",
    documentId: "ftG89SjTSa9DYDOD",
    mode: "downtime",
    kind: "project",
    duration: { type: "gm-set" },
    secrecy: "secret",
    prerequisiteKeys: ["PF2EAM.Prerequisite.writingMaterials"],
  },
];

const SPECS: Readonly<Record<SupportedSystemId, readonly Spec[]>> = { pf2e: PF2E, sf2e: SF2E };

/** The built-in activities for one system. Never mixes systems. */
export function builtinActivities(system: SupportedSystemId): ActivityDefinition[] {
  return SPECS[system].map((spec) => define(system, spec));
}
