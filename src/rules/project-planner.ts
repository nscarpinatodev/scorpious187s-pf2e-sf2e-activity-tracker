import { previewProjectWork, unlockedPhases, type ProjectRecord } from "../domain/project-state.ts";
import { formatWorkDays, nextCheckDays, phaseTarget, type ProjectPhase, type ProjectRequirement } from "../domain/projects.ts";
import { DomainError, type ActivityDefinition } from "../domain/types.ts";
import { isId } from "../domain/validation.ts";
import { DEGREE_LABELS, type ActivityPlanner, type ActorReading, type ParsedInputs, type PlanInput, type PlannedOutcome } from "./planners.ts";
import { DC_ADJUSTMENTS, levelBasedDC } from "./tables.ts";

/**
 * Working on a GM-defined custom project. A house rule, never rules as written.
 *
 * A character is assigned to one phase of one project in their downtime lane. Each downtime day
 * they work is one work-day banked on the assignment; every `checkEvery` work-days (or fewer, when
 * that is all the phase still needs) the GM makes that phase's check, and the work those days count
 * for is scaled by the degree (see domain/projects.ts). Several characters on one phase each bank
 * and check their own days, so the phase finishes sooner while each spends only their own time.
 * Rewards go to the character whose check completes a phase.
 *
 * Project checks are always public: progress is shared world data every player's browser has.
 */

export const CUSTOM_PROJECT_ID = "pf2eam.custom-project";

/** The activity definition. Registered in both systems; money is coins in pf2e, credits in sf2e. */
export function customProjectActivity(): ActivityDefinition {
  return {
    id: CUSTOM_PROJECT_ID,
    labelKey: "PF2EAM.Activity.custom-project",
    mode: "downtime",
    kind: "project",
    duration: { type: "continuous" },
    statistics: [],
    targets: "none",
    prerequisiteKeys: [],
    overlap: "exclusive",
    feats: [],
    secrecy: "public",
    rules: { publication: "House rule (GM-defined project)", remaster: false, compendiumUuid: null },
    automation: "assisted",
    resolution: "rolled",
    houseRule: true,
    origin: "builtin",
  };
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const RANKS = ["untrained", "trained", "expert", "master", "legendary"] as const;

interface ProjectJob {
  /** Work-days worked and not yet covered by a check. */
  banked: number;
}

function jobOf(job: Record<string, unknown>): ProjectJob {
  const banked = job.banked;
  return { banked: typeof banked === "number" && Number.isSafeInteger(banked) && banked >= 0 ? banked : 0 };
}

function phaseOf(rec: ProjectRecord | null | undefined, phaseId: unknown): ProjectPhase | null {
  if (!rec || typeof phaseId !== "string") return null;
  return rec.template.phases.find((p) => p.id === phaseId) ?? null;
}

function rankName(rank: number): string {
  const name = RANKS[rank] ?? "trained";
  return name[0]!.toUpperCase() + name.slice(1);
}

function skillName(slug: string): string {
  return slug.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

/** What a phase requires of a character, in words. */
export function requirementLabel(req: ProjectRequirement): string {
  switch (req.type) {
    case "skill-rank":
      return req.skill === "used" ? `${rankName(req.rank)} in the skill used` : `${rankName(req.rank)} in ${skillName(req.skill)}`;
    case "level":
      return `Level ${req.min}+`;
    case "feat":
      return `Feat: ${req.name}`;
    case "item":
      return `${req.name}, held or worn`;
  }
}

/** Requirements a character does not meet for a phase, using the skill they check with. */
export function requirementProblems(phase: ProjectPhase, actor: ActorReading | null, statistic: string): string[] {
  if (!actor) return phase.requirements.length > 0 ? ["The character could not be read to check the phase's requirements."] : [];
  const problems: string[] = [];
  for (const req of phase.requirements) {
    switch (req.type) {
      case "skill-rank": {
        const skill = req.skill === "used" ? statistic : req.skill;
        const rank = actor.skills[skill]?.rank ?? 0;
        if (rank < req.rank) problems.push(`Needs ${rankName(req.rank)} in ${actor.skills[skill]?.label ?? skillName(skill)}.`);
        break;
      }
      case "level":
        if (actor.level < req.min) problems.push(`Needs level ${req.min} or higher.`);
        break;
      case "feat":
        if (!actor.feats.includes(req.slug)) problems.push(`Needs the feat ${req.name}.`);
        break;
      case "item":
        if (!actor.items.some((item) => item.slug === req.slug && (item.equipped || item.held))) problems.push(`Needs ${req.name}, held or worn.`);
        break;
    }
  }
  return problems;
}

function base(input: PlanInput, summary: string, extra: Partial<PlannedOutcome> = {}): PlannedOutcome {
  return {
    outcome: {
      resolution: input.method,
      degree: input.method === "no-check" ? null : input.degree,
      secret: false,
      summary,
    },
    steps: [],
    cooldowns: [],
    warnings: [],
    gmDecisions: [],
    keepOpen: true,
    ...extra,
  };
}

/** A phase's DC, or null when the GM sets it. */
export function phaseDc(phase: ProjectPhase): number | null {
  switch (phase.dc.type) {
    case "fixed":
      return phase.dc.value;
    case "level":
      return levelBasedDC(phase.dc.level) + DC_ADJUSTMENTS[phase.dc.adjustment];
    case "gm":
      return null;
  }
}

export const customProject: ActivityPlanner = {
  activityIds: [CUSTOM_PROJECT_ID],
  parseInputs(raw): ParsedInputs {
    const problems: string[] = [];
    const projectId = typeof raw.projectId === "string" && isId(raw.projectId) ? raw.projectId : "";
    const phaseId = typeof raw.phaseId === "string" && SLUG.test(raw.phaseId) ? raw.phaseId : "";
    const statistic = typeof raw.statistic === "string" && SLUG.test(raw.statistic) ? raw.statistic : "";
    if (!projectId) problems.push("Choose a project.");
    if (!phaseId) problems.push("Choose a phase.");
    return { inputs: { projectId, phaseId, statistic }, targetUuids: [], durationSeconds: null, problems };
  },
  eligibility({ assignment, project, actor }) {
    const problems: string[] = [];
    const phase = phaseOf(project, assignment.inputs.phaseId);
    const statistic = typeof assignment.inputs.statistic === "string" ? assignment.inputs.statistic : "";
    if (!project) problems.push("That project no longer exists.");
    else if (project.project.status !== "active") problems.push("That project is no longer active.");
    else if (!phase) problems.push("That phase is not part of the project.");
    else if (!unlockedPhases(project).some((p) => p.id === phase.id)) problems.push("That phase is complete or still waiting on another phase.");
    else {
      if (project.project.phases[phase.id]?.started !== true) problems.push("Start the phase first: its materials come from the project's stockpile.");
      if (statistic && !phase.skills.includes(statistic)) problems.push(`${skillName(statistic)} is not one of this phase's skills.`);
      problems.push(...requirementProblems(phase, actor, statistic || phase.skills[0] || ""));
    }
    return { problems, warnings: [], gmDecisions: ["Custom projects are house rules defined by the GM, not rules as written."] };
  },
  suggest({ assignment, project }) {
    const phase = phaseOf(project, assignment.inputs.phaseId);
    const chosen = typeof assignment.inputs.statistic === "string" && assignment.inputs.statistic ? [assignment.inputs.statistic] : [];
    const statistics = [...new Set([...chosen, ...(phase?.skills ?? [])])];
    if (!phase) return { statistics, dc: null, dcNote: "Set by the GM", secret: false, secretAllowed: false };
    switch (phase.dc.type) {
      case "fixed":
        return { statistics, dc: phase.dc.value, dcNote: "Fixed by the project", secret: false, secretAllowed: false };
      case "level": {
        const dc = levelBasedDC(phase.dc.level) + DC_ADJUSTMENTS[phase.dc.adjustment];
        return { statistics, dc, dcNote: `Level ${phase.dc.level} (${phase.dc.adjustment})`, secret: false, secretAllowed: false };
      }
      case "gm":
        return { statistics, dc: null, dcNote: "Set by the GM", secret: false, secretAllowed: false };
    }
  },
  accrue(assignment, days) {
    return { ...assignment.job, banked: jobOf(assignment.job).banked + days };
  },
  actions({ assignment, project }) {
    const phase = phaseOf(project, assignment.inputs.phaseId);
    if (!project || !phase || project.project.status !== "active") return [];
    const state = project.project.phases[phase.id];
    if (!state?.started || state.completed) return [];
    return jobOf(assignment.job).banked >= nextCheckDays(project.project, phase) ? [{ id: "project-check", labelKey: "PF2EAM.Action.projectCheck", needsCheck: true }] : [];
  },
  planAction(input, actionId) {
    const rec = input.project ?? null;
    const phase = phaseOf(rec, input.assignment.inputs.phaseId);
    if (!rec || !phase) return base(input, "The project or phase no longer exists.", { gmDecisions: ["Reassign this character to an existing project."] });
    if (actionId !== "project-check") return base(input, "Nothing to do.");
    if (input.secret) throw new DomainError("secret-leak", "Project progress is shared with players, so a project check cannot be secret.");
    if (input.degree === null) throw new DomainError("invalid-outcome", "Roll or enter the check first.");
    const job = jobOf(input.assignment.job);
    const days = nextCheckDays(rec.project, phase);
    if (job.banked < days) throw new DomainError("not-due", `This check needs ${days} work-day(s) of work.`);
    const effect = previewProjectWork(rec, { projectId: rec.project.id, phaseId: phase.id, degree: input.degree, days, recipientUuid: input.assignment.actorUuid }, input.worldTime);
    const progress = effect.record.project.phases[phase.id]!;
    const sign = effect.progressAdded >= 0 ? "+" : "−";
    const summary = `${DEGREE_LABELS[input.degree]}: ${sign}${formatWorkDays(Math.abs(effect.progressAdded))} work-days on ${phase.name} (${formatWorkDays(progress.progress)} of ${phase.workDays})${
      effect.phaseCompleted ? ", phase complete" : ""
    }${effect.projectCompleted ? ", project complete" : ""}.`;
    const contributors = new Set(Object.values(effect.record.project.contributions).filter((c) => c.phaseId === phase.id).map((c) => c.actorUuid)).size;
    const warnings =
      progress.progress >= phaseTarget(phase) && !progress.completed
        ? [`The work is done, but the phase needs ${phase.requiredContributors} different characters (${contributors} so far).`]
        : [];
    return base(input, summary, {
      steps: effect.steps,
      warnings,
      job: { ...input.assignment.job, banked: job.banked - days },
      projectWork: { projectId: rec.project.id, phaseId: phase.id, projectRevision: rec.project.revision, degree: input.degree, days, recipientUuid: input.assignment.actorUuid },
    });
  },
  plan(input) {
    // Resolving the assignment itself ends the character's work on the project. Banked days are lost.
    const banked = jobOf(input.assignment.job).banked;
    return {
      ...base({ ...input, method: "no-check", degree: null }, "Stopped working on the project."),
      keepOpen: false,
      warnings: banked > 0 ? [`${banked} work-day(s) not yet covered by a check will not count.`] : [],
    };
  },
};
