import type { ProjectPhase, ProjectTemplate } from "../domain/projects.ts";

/**
 * Illustrative example project templates. These are house rules, NOT rules as written: no PF2e
 * book defines these projects, thresholds or progress values. The research example only borrows the
 * general shape of a Victory Points-style subsystem (GM-chosen threshold, per-degree points, a
 * setback on a critical failure); every number is a GM choice. Skills are PF2e statistic slugs.
 *
 * No example references a compendium item: item costs and rewards would need a UUID the GM picks.
 */

const HOUSE_RULE = "Example house-rule project, not rules as written.";

function phase(spec: Omit<ProjectPhase, "costs" | "rewards" | "dependsOn" | "requiredContributors"> & Partial<ProjectPhase>): ProjectPhase {
  return { dependsOn: [], costs: [], rewards: [], requiredContributors: 1, ...spec };
}

export const FORTIFICATION_REPAIR: ProjectTemplate = {
  schema: 1,
  id: "pf2eamExFortify1",
  name: "Fortification repair",
  description: `${HOUSE_RULE} Shore up a damaged wall or gatehouse one day at a time.`,
  version: 1,
  houseRule: true,
  phases: [
    phase({
      id: "repair",
      name: "Repair the defences",
      skills: ["crafting", "athletics"],
      dc: { type: "level", level: 2, adjustment: "normal" },
      cadenceDays: 1,
      progressByDegree: [-2, 0, 2, 4],
      target: 20,
      costs: [{ type: "currency", copper: 500 }],
      rewards: [{ type: "note", text: "The fortification is sound again." }],
    }),
  ],
};

export const CONSTRUCTION: ProjectTemplate = {
  schema: 1,
  id: "pf2eamExBuild001",
  name: "Construction",
  description: `${HOUSE_RULE} Build a modest structure: survey the site, lay foundations, then raise the building.`,
  version: 1,
  houseRule: true,
  phases: [
    phase({
      id: "survey",
      name: "Survey the site",
      skills: ["crafting", "society"],
      dc: { type: "gm" },
      cadenceDays: 1,
      progressByDegree: [0, 0, 1, 2],
      target: 3,
    }),
    phase({
      id: "foundation",
      name: "Lay the foundation",
      dependsOn: ["survey"],
      skills: ["crafting", "athletics"],
      dc: { type: "gm" },
      cadenceDays: 7,
      progressByDegree: [-1, 0, 1, 2],
      target: 4,
      costs: [{ type: "currency", copper: 5000 }],
    }),
    phase({
      id: "structure",
      name: "Raise the structure",
      dependsOn: ["foundation"],
      skills: ["crafting", "athletics"],
      dc: { type: "gm" },
      cadenceDays: 7,
      progressByDegree: [-1, 0, 1, 2],
      target: 8,
      requiredContributors: 2,
      maxContributorsPerCheck: 6,
      costs: [{ type: "currency", copper: 10000 }],
      rewards: [{ type: "note", text: "The building is finished. Record it in the campaign notes." }],
    }),
  ],
};

export const RESEARCH: ProjectTemplate = {
  schema: 1,
  id: "pf2eamExResearch",
  name: "Research",
  description: `${HOUSE_RULE} Victory Points-style research: each check earns research points, a critical failure is a setback. The GM sets the threshold.`,
  version: 1,
  houseRule: true,
  phases: [
    phase({
      id: "research",
      name: "Study the sources",
      skills: ["arcana", "occultism", "society", "religion"],
      dc: { type: "level", level: 3, adjustment: "hard" },
      cadenceDays: 1,
      progressByDegree: [-1, 0, 1, 2],
      target: 10,
      maxContributorsPerCheck: 4,
      rewards: [{ type: "note", text: "The GM reveals what the research uncovered." }],
    }),
  ],
};

export const SUPPLY_PROCUREMENT: ProjectTemplate = {
  schema: 1,
  id: "pf2eamExSupplies",
  name: "Supply procurement",
  description: `${HOUSE_RULE} Gather provisions and equipment for an expedition by bargaining and foraging.`,
  version: 1,
  houseRule: true,
  phases: [
    phase({
      id: "procure",
      name: "Procure supplies",
      skills: ["diplomacy", "society", "survival"],
      dc: { type: "fixed", value: 15 },
      cadenceDays: 1,
      progressByDegree: [-1, 0, 1, 2],
      target: 6,
      costs: [{ type: "currency", copper: 1000 }],
      rewards: [{ type: "note", text: "The expedition is supplied." }],
    }),
  ],
};

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

/** Read-only examples. Copy one (e.g. with structuredClone) and give it a fresh ID before editing. */
export const EXAMPLE_PROJECT_TEMPLATES: readonly ProjectTemplate[] = deepFreeze([FORTIFICATION_REPAIR, CONSTRUCTION, RESEARCH, SUPPLY_PROCUREMENT]);
