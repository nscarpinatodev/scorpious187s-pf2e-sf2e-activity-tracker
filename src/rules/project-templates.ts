import { DEFAULT_WORK_BY_DEGREE, type ProjectPhase, type ProjectTemplate } from "../domain/projects.ts";

/**
 * Illustrative example project templates. These are house rules, NOT rules as written: no PF2e
 * book defines these projects, their lengths, materials or requirements; every number is a GM
 * choice. The research example only borrows the general shape of a Victory Points-style subsystem
 * (setbacks on a critical failure). Skills are PF2e statistic slugs; tool requirements use PF2e
 * item slugs (repair-toolkit, artisan-toolkit).
 */

const HOUSE_RULE = "Example house-rule project, not rules as written.";

function phase(spec: Pick<ProjectPhase, "id" | "name" | "skills" | "dc" | "workDays" | "checkEvery"> & Partial<ProjectPhase>): ProjectPhase {
  return {
    description: "",
    dependsOn: [],
    workByDegree: [...DEFAULT_WORK_BY_DEGREE],
    materials: [],
    requirements: [],
    rewards: [],
    requiredContributors: 1,
    ...spec,
  };
}

export const FORTIFICATION_REPAIR: ProjectTemplate = {
  schema: 2,
  id: "pf2eamExFortify1",
  name: "Fortification repair",
  description: `${HOUSE_RULE} Shore up a damaged wall or gatehouse. More hands finish it sooner.`,
  version: 2,
  houseRule: true,
  phases: [
    phase({
      id: "repair",
      name: "Repair the defences",
      description: "Patch the breaches and rebuild the parapet.",
      skills: ["crafting", "athletics"],
      dc: { type: "level", level: 2, adjustment: "normal" },
      workDays: 10,
      checkEvery: 2,
      materials: [{ type: "currency", copper: 500 }],
      requirements: [
        { type: "skill-rank", skill: "used", rank: 1 },
        { type: "item", slug: "repair-toolkit", name: "Repair Toolkit" },
      ],
      rewards: [{ type: "note", text: "The fortification is sound again." }],
    }),
  ],
};

export const CONSTRUCTION: ProjectTemplate = {
  schema: 2,
  id: "pf2eamExBuild001",
  name: "Construction",
  description: `${HOUSE_RULE} Build a modest structure: survey the site, lay foundations, then raise the building.`,
  version: 2,
  houseRule: true,
  phases: [
    phase({
      id: "survey",
      name: "Survey the site",
      skills: ["crafting", "society"],
      dc: { type: "gm" },
      workDays: 3,
      checkEvery: 1,
      requirements: [{ type: "skill-rank", skill: "used", rank: 1 }],
    }),
    phase({
      id: "foundation",
      name: "Lay the foundation",
      dependsOn: ["survey"],
      skills: ["crafting", "athletics"],
      dc: { type: "gm" },
      workDays: 14,
      checkEvery: 7,
      materials: [{ type: "currency", copper: 5000 }],
      requirements: [{ type: "item", slug: "artisan-toolkit", name: "Artisan's Toolkit" }],
    }),
    phase({
      id: "structure",
      name: "Raise the structure",
      dependsOn: ["foundation"],
      skills: ["crafting", "athletics"],
      dc: { type: "gm" },
      workDays: 56,
      checkEvery: 7,
      requiredContributors: 2,
      maxWorkers: 6,
      materials: [{ type: "currency", copper: 10000 }],
      requirements: [{ type: "level", min: 3 }],
      rewards: [{ type: "note", text: "The building is finished. Record it in the campaign notes." }],
    }),
  ],
};

export const RESEARCH: ProjectTemplate = {
  schema: 2,
  id: "pf2eamExResearch",
  name: "Research",
  description: `${HOUSE_RULE} Victory Points-style research: each check counts its days, a critical failure is a setback.`,
  version: 2,
  houseRule: true,
  phases: [
    phase({
      id: "research",
      name: "Study the sources",
      skills: ["arcana", "occultism", "society", "religion"],
      dc: { type: "level", level: 3, adjustment: "hard" },
      workDays: 10,
      checkEvery: 1,
      workByDegree: [-100, 0, 100, 200],
      maxWorkers: 4,
      requirements: [{ type: "skill-rank", skill: "used", rank: 2 }],
      rewards: [{ type: "note", text: "The GM reveals what the research uncovered." }],
    }),
  ],
};

export const SUPPLY_PROCUREMENT: ProjectTemplate = {
  schema: 2,
  id: "pf2eamExSupplies",
  name: "Supply procurement",
  description: `${HOUSE_RULE} Gather provisions and equipment for an expedition by bargaining and foraging.`,
  version: 2,
  houseRule: true,
  phases: [
    phase({
      id: "procure",
      name: "Procure supplies",
      skills: ["diplomacy", "society", "survival"],
      dc: { type: "fixed", value: 15 },
      workDays: 6,
      checkEvery: 1,
      materials: [{ type: "currency", copper: 1000 }],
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
