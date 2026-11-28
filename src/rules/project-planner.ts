import { previewProjectWork, projectCostEffect, workablePhases, type ProjectRecord } from "../domain/project-state.ts";
import type { ProjectPhase } from "../domain/projects.ts";
import { DomainError, type ActivityDefinition } from "../domain/types.ts";
import { isId } from "../domain/validation.ts";
import { DEGREE_LABELS, type ActivityPlanner, type ParsedInputs, type PlanInput, type PlannedOutcome } from "./planners.ts";
import { DC_ADJUSTMENTS, levelBasedDC } from "./tables.ts";

/**
 * Working on a GM-defined custom project. A house rule, never rules as written.
 *
 * A character is assigned to one phase of one project in their downtime lane. Days they work are
 * banked on the assignment; each time a phase's cadence is banked, the GM can make that phase's
 * check, which adds the template's progress for the degree of success. Costs are charged by a
 * separate step the GM takes; rewards are given to the character whose check completes a phase.
 *
 * Project checks are always public: progress is shared world data every player's browser has.
 */

export const CUSTOM_PROJECT_ID = "pf2eam.custom-project";

/** The activity definition. Registered for pf2e only until sf2e (credits, not coins) is audited. */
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

interface ProjectJob {
  /** Downtime days worked and not yet covered by a check. */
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
  eligibility({ assignment, project }) {
    const problems: string[] = [];
    const phase = phaseOf(project, assignment.inputs.phaseId);
    if (!project) problems.push("That project no longer exists.");
    else if (project.project.status !== "active") problems.push("That project is no longer active.");
    else if (!phase) problems.push("That phase is not part of the project.");
    else if (!workablePhases(project).some((p) => p.id === phase.id)) problems.push("That phase is complete or still waiting on another phase.");
    return { problems, warnings: [], gmDecisions: ["Custom projects are house rules defined by the GM, not rules as written."] };
  },
  suggest({ assignment, project }) {
    const phase = phaseOf(project, assignment.inputs.phaseId);
    const chosen = typeof assignment.inputs.statistic === "string" && assignment.inputs.statistic ? [assignment.inputs.statistic] : [];
    const statistics = [...new Set([...chosen, ...(phase?.skills ?? [])])];
    if (!phase) return { statistics, dc: null, dcNote: "Set by the GM", secret: false };
    switch (phase.dc.type) {
      case "fixed":
        return { statistics, dc: phase.dc.value, dcNote: "Fixed by the project", secret: false };
      case "level": {
        const dc = levelBasedDC(phase.dc.level) + DC_ADJUSTMENTS[phase.dc.adjustment];
        return { statistics, dc, dcNote: `Level ${phase.dc.level} (${phase.dc.adjustment})`, secret: false };
      }
      case "gm":
        return { statistics, dc: null, dcNote: "Set by the GM", secret: false };
    }
  },
  accrue(assignment, days) {
    return { ...assignment.job, banked: jobOf(assignment.job).banked + days };
  },
  actions({ assignment, project }) {
    const phase = phaseOf(project, assignment.inputs.phaseId);
    if (!project || !phase || project.project.status !== "active") return [];
    const actions = [];
    if (phase.costs.length > 0 && !project.costsPaid.includes(phase.id)) actions.push({ id: "project-costs", labelKey: "PF2EAM.Action.projectCosts", needsCheck: false });
    if (jobOf(assignment.job).banked >= phase.cadenceDays && !project.project.phases[phase.id]?.completed) {
      actions.push({ id: "project-check", labelKey: "PF2EAM.Action.projectCheck", needsCheck: true });
    }
    return actions;
  },
  planAction(input, actionId) {
    const rec = input.project ?? null;
    const phase = phaseOf(rec, input.assignment.inputs.phaseId);
    if (!rec || !phase) return base(input, "The project or phase no longer exists.", { gmDecisions: ["Reassign this character to an existing project."] });
    if (actionId === "project-costs") {
      const steps = projectCostEffect(rec, phase.id, input.assignment.actorUuid);
      return base({ ...input, method: "no-check", degree: null }, `Paid the costs of ${phase.name}.`, {
        steps,
        projectCosts: { projectId: rec.project.id, phaseId: phase.id, projectRevision: rec.project.revision, payerUuid: input.assignment.actorUuid },
      });
    }
    if (actionId !== "project-check") return base(input, "Nothing to do.");
    if (input.secret) throw new DomainError("secret-leak", "Project progress is shared with players, so a project check cannot be secret.");
    if (input.degree === null) throw new DomainError("invalid-outcome", "Roll or enter the check first.");
    const job = jobOf(input.assignment.job);
    if (job.banked < phase.cadenceDays) throw new DomainError("not-due", `This phase needs ${phase.cadenceDays} day(s) of work per check.`);
    const effect = previewProjectWork(rec, { projectId: rec.project.id, phaseId: phase.id, degree: input.degree, recipientUuid: input.assignment.actorUuid }, input.worldTime);
    const progress = effect.record.project.phases[phase.id]!;
    const summary = `${DEGREE_LABELS[input.degree]}: ${effect.progressAdded >= 0 ? "+" : ""}${effect.progressAdded} on ${phase.name} (${progress.progress}/${phase.target})${
      effect.phaseCompleted ? ", phase complete" : ""
    }${effect.projectCompleted ? ", project complete" : ""}.`;
    const contributors = new Set(Object.values(effect.record.project.contributions).filter((c) => c.phaseId === phase.id).map((c) => c.actorUuid)).size;
    const warnings =
      progress.progress >= phase.target && !progress.completed
        ? [`The target is reached, but the phase needs ${phase.requiredContributors} different contributors (${contributors} so far).`]
        : [];
    return base(input, summary, {
      steps: effect.steps,
      warnings,
      job: { ...input.assignment.job, banked: job.banked - phase.cadenceDays },
      projectWork: { projectId: rec.project.id, phaseId: phase.id, projectRevision: rec.project.revision, degree: input.degree, recipientUuid: input.assignment.actorUuid },
    });
  },
  plan(input) {
    // Resolving the assignment itself ends the character's work on the project. Banked days are lost.
    const banked = jobOf(input.assignment.job).banked;
    return {
      ...base({ ...input, method: "no-check", degree: null }, "Stopped working on the project."),
      keepOpen: false,
      warnings: banked > 0 ? [`${banked} banked day(s) not yet covered by a check will not count.`] : [],
    };
  },
};
