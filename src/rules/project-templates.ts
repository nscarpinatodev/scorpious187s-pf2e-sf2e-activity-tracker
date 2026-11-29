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

/** Read-only PF2e examples. Copy one (e.g. with structuredClone) and give it a fresh ID before editing. */
export const EXAMPLE_PROJECT_TEMPLATES: readonly ProjectTemplate[] = deepFreeze([FORTIFICATION_REPAIR, CONSTRUCTION, RESEARCH, SUPPLY_PROCUREMENT]);

/* ---------------------------------------- SF2e examples ---------------------------------------- */

/**
 * SF2e examples, in credits (1 credit = 10 in stored amounts; domain/money.ts) with SF2e skill slugs
 * (SF2e 1.7.2 `CONFIG.PF2E.skills`: PF2e's plus computers and piloting). No item requirements: SF2e's
 * equipment slugs were not audited.
 *
 * Investments. Starfinder GM Core pg. 49 ("Investments") says downtime is not for earning interest:
 * money invested should change the setting (a museum's collection grows, an expedition brings back
 * new trade goods), the time invested matters more than the money, and a long project can run in
 * the background while the party adventures if a trustworthy, competent person runs it. So these
 * templates pay no interest: their rewards are notes for the GM to decide what changed. A GM who
 * wants a return in credits adds a currency reward, as a house rule. A background phase can be
 * worked by an NPC: put the NPC in a custom roster with the party, start the project on that roster
 * and grant the NPC downtime days.
 */
const SF2E_HOUSE_RULE = "Example house-rule project, not rules as written.";
const INVESTMENT = `${SF2E_HOUSE_RULE} An investment changes the setting rather than paying interest (Starfinder GM Core pg. 49).`;
const credits = (n: number) => n * 10;

export const SF2E_EXPEDITION: ProjectTemplate = {
  schema: 2,
  id: "sf2eamExExpedit1",
  name: "Fund an expedition",
  description: `${INVESTMENT} Outfit a crew, send them out, and see what they bring back.`,
  version: 1,
  houseRule: true,
  phases: [
    phase({
      id: "outfit",
      name: "Outfit the expedition",
      description: "Hire a crew, charter a ship and buy supplies.",
      skills: ["society", "diplomacy", "piloting"],
      dc: { type: "level", level: 2, adjustment: "normal" },
      workDays: 5,
      checkEvery: 1,
      materials: [{ type: "currency", copper: credits(1000) }],
    }),
    phase({
      id: "voyage",
      name: "The expedition is away",
      description: "The crew is in the field. A trusted NPC can run this phase while the party adventures.",
      dependsOn: ["outfit"],
      skills: ["piloting", "survival", "computers", "society"],
      dc: { type: "gm" },
      workDays: 28,
      checkEvery: 7,
      rewards: [{ type: "note", text: "The expedition returns. The GM decides what it found: new trade goods, a discovery, a contact or a rival." }],
    }),
  ],
};

export const SF2E_INSTITUTION: ProjectTemplate = {
  schema: 2,
  id: "sf2eamExInstitut",
  name: "Endow an institution",
  description: `${INVESTMENT} Found or fund a museum, academy or clinic and help it grow.`,
  version: 1,
  houseRule: true,
  phases: [
    phase({
      id: "found",
      name: "Secure a site and a charter",
      skills: ["society", "diplomacy"],
      dc: { type: "level", level: 3, adjustment: "normal" },
      workDays: 7,
      checkEvery: 7,
      materials: [{ type: "currency", copper: credits(2000) }],
    }),
    phase({
      id: "grow",
      name: "Build the collection",
      description: "Acquire exhibits, staff or equipment. A curator or dean can carry this on for the party.",
      dependsOn: ["found"],
      skills: ["society", "computers", "arcana", "occultism", "religion"],
      dc: { type: "gm" },
      workDays: 30,
      checkEvery: 10,
      maxWorkers: 4,
      rewards: [{ type: "note", text: "The institution is established. The GM decides what it changes: access to its collection, a new ally, a reputation." }],
    }),
  ],
};

export const SF2E_BUSINESS: ProjectTemplate = {
  schema: 2,
  id: "sf2eamExBusiness",
  name: "Back a business",
  description: `${INVESTMENT} Set up a business with a manager to run it. Its rewards are what it does for the party, not interest.`,
  version: 1,
  houseRule: true,
  phases: [
    phase({
      id: "plan",
      name: "Draw up the plan",
      skills: ["society", "diplomacy", "computers"],
      dc: { type: "level", level: 2, adjustment: "normal" },
      workDays: 3,
      checkEvery: 1,
    }),
    phase({
      id: "open",
      name: "Open for business",
      dependsOn: ["plan"],
      skills: ["diplomacy", "society", "crafting"],
      dc: { type: "gm" },
      workDays: 14,
      checkEvery: 7,
      materials: [{ type: "currency", copper: credits(5000) }],
    }),
    phase({
      id: "run",
      name: "Keep it running",
      description: "A trusted manager runs the business while the party adventures.",
      dependsOn: ["open"],
      skills: ["society", "diplomacy"],
      dc: { type: "gm" },
      workDays: 60,
      checkEvery: 30,
      rewards: [{ type: "note", text: "The business is established. The GM decides what it brings: goods at a discount, a base of operations, contacts. Add a credits reward only as a house rule." }],
    }),
  ],
};

export const SF2E_STARSHIP_REFIT: ProjectTemplate = {
  schema: 2,
  id: "sf2eamExRefit001",
  name: "Starship refit",
  description: `${SF2E_HOUSE_RULE} Overhaul a starship's systems in a dock. More hands finish it sooner.`,
  version: 1,
  houseRule: true,
  phases: [
    phase({
      id: "survey",
      name: "Run diagnostics",
      skills: ["computers", "crafting"],
      dc: { type: "level", level: 3, adjustment: "normal" },
      workDays: 2,
      checkEvery: 1,
      requirements: [{ type: "skill-rank", skill: "used", rank: 1 }],
    }),
    phase({
      id: "refit",
      name: "Refit the systems",
      dependsOn: ["survey"],
      skills: ["crafting", "computers", "piloting"],
      dc: { type: "level", level: 3, adjustment: "normal" },
      workDays: 20,
      checkEvery: 5,
      maxWorkers: 4,
      materials: [{ type: "currency", copper: credits(1500) }],
      requirements: [{ type: "skill-rank", skill: "used", rank: 1 }],
      rewards: [{ type: "note", text: "The refit is done. Record what changed on the ship." }],
    }),
  ],
};

/** Read-only SF2e examples. */
export const SF2E_EXAMPLE_PROJECT_TEMPLATES: readonly ProjectTemplate[] = deepFreeze([SF2E_EXPEDITION, SF2E_INSTITUTION, SF2E_BUSINESS, SF2E_STARSHIP_REFIT]);

/** The examples for a system: each system's own, never the other's (skills and money differ). */
export function exampleTemplatesFor(systemId: string): readonly ProjectTemplate[] {
  return systemId === "sf2e" ? SF2E_EXAMPLE_PROJECT_TEMPLATES : EXAMPLE_PROJECT_TEMPLATES;
}
