import { localize, logError } from "../../adapters/foundry.ts";
import { readActor } from "../../adapters/runtime.ts";
import { formatWorldClock, worldTime } from "../../adapters/time.ts";
import { calendaria } from "../../adapters/time-skip.ts";
import type { ActivityController, Decision, Preview } from "../../app/controller.ts";
import { TEMPLATES } from "../../constants.ts";
import { nextClockEvent } from "../../domain/clock.ts";
import { formatDuration } from "../../domain/format.ts";
import { laneAssignments, laneOf, type AssignmentBase } from "../../domain/operations.ts";
import { DomainError, type ActivityMode, type Degree, type Lane } from "../../domain/types.ts";
import { DEGREE_LABELS, type FieldSpec } from "../../rules/planners.ts";
import { MAX_IMPORT_BYTES } from "../../domain/project-io.ts";
import { targetForRoll } from "../../adapters/companions.ts";
import { findCheckCard, newCheckMarker, postCheckRequest, rerollCard, rerollChoices, rollersFor, waitForCheck, watchRerolls, type RerollChoice, type RerollWatch } from "../../adapters/check-requests.ts";
import { requestOption } from "../../rules/check-request.ts";
import type { CheckResult } from "../../rules/planners.ts";
import { TREAT_WOUNDS_IMMUNITY } from "../../rules/exploration.ts";
import { CUSTOM_PROJECT_ID } from "../../rules/project-planner.ts";
import { moneyFieldNames } from "../../domain/money.ts";
import { moneyFromForm, moneyInputsHtml } from "../money-inputs.ts";

/** The system action an activity ID names ("pf2e.treat-wounds" → "treat-wounds"); null for the module's own activities. */
function systemActionSlug(activityId: string): string | null {
  const [system, slug] = activityId.split(".");
  return (system === "pf2e" || system === "sf2e") && slug ? slug : null;
}

/** True when the actor has a running Treat Wounds immunity, from any module. */
function hasImmunity(actorUuid: string): boolean {
  return readActor(actorUuid)?.effects?.includes(TREAT_WOUNDS_IMMUNITY) === true;
}

/** Waits briefly for another module's reaction to a chat card. */
async function appears(test: () => boolean, timeoutMs = 2000): Promise<boolean> {
  for (let waited = 0; waited <= timeoutMs; waited += 100) {
    if (test()) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

/**
 * The GM's step-by-step dialogs. Each flow gathers input, asks the controller to work out what
 * would happen, shows that to the GM, and only then asks the controller to do it. Nothing here
 * computes rules or writes documents.
 */

const { DialogV2 } = foundry.applications.api;
const render = (path: string, data: object) => foundry.applications.handlebars.renderTemplate(path, data);

type FormValues = Record<string, unknown>;

/** Reads a dialog form: checkboxes as booleans, repeated checkbox names as arrays, the rest as strings. */
function readForm(form: HTMLFormElement | null | undefined): FormValues {
  const values: FormValues = {};
  if (!form) return values;
  for (const element of Array.from(form.elements) as (HTMLInputElement | HTMLSelectElement)[]) {
    if (!element.name) continue;
    if (element instanceof HTMLInputElement && element.type === "checkbox") {
      if (element.name === "actor") {
        if (element.checked) values.actor = [...((values.actor as string[]) ?? []), element.value];
      } else values[element.name] = element.checked;
    } else if (element instanceof HTMLInputElement && element.type === "radio") {
      if (element.checked) values[element.name] = element.value;
    } else {
      values[element.name] = element.value;
    }
  }
  return values;
}

async function formDialog(title: string, content: string, okLabel: string, width = 480): Promise<FormValues | null> {
  const result = await DialogV2.prompt({
    window: { title },
    content,
    rejectClose: false,
    position: { width },
    ok: { label: okLabel, callback: (_event, button) => readForm(button.form) },
    render: (_event: unknown, dialog: { element: HTMLElement }) => wireItemDrops(dialog.element),
  });
  return typeof result === "object" && result !== null ? (result as FormValues) : null;
}

/**
 * Item fields (`[data-drop-item]`): an item dragged in from a sheet, the Items directory or a
 * compendium fills the field with its UUID and shows its name. Only physical items are taken. The
 * UUID can still be pasted by hand.
 */
function wireItemDrops(root: HTMLElement): void {
  for (const zone of root.querySelectorAll<HTMLElement>("[data-drop-item]")) {
    const input = zone.querySelector<HTMLInputElement>("input[type=text]");
    const label = zone.querySelector<HTMLElement>("[data-drop-label]");
    if (!input || !label) continue;
    zone.addEventListener("dragover", (event) => {
      event.preventDefault();
      zone.classList.add("pf2eam-drop--over");
    });
    zone.addEventListener("dragleave", () => zone.classList.remove("pf2eam-drop--over"));
    zone.addEventListener("drop", (event) => {
      event.preventDefault();
      zone.classList.remove("pf2eam-drop--over");
      void (async () => {
        try {
          const data = JSON.parse(event.dataTransfer?.getData("text/plain") || "{}") as { type?: unknown; uuid?: unknown };
          if (data.type !== "Item" || typeof data.uuid !== "string") return;
          const item = (await fromUuid(data.uuid)) as { name?: string; uuid?: string; isOfType?: (type: string) => boolean } | null;
          if (!item?.name) return;
          if (typeof item.isOfType === "function" && !item.isOfType("physical")) {
            label.textContent = localize("PF2EAM.Field.dropNotPhysical", { name: item.name });
            return;
          }
          input.value = item.uuid ?? data.uuid;
          label.textContent = item.name;
          zone.classList.add("pf2eam-drop--filled");
        } catch (error) {
          logError("Could not read the dropped item.", error);
        }
      })();
    });
  }
}

function parseBase(raw: string | undefined): AssignmentBase {
  if (!raw) return { assignmentId: null, revision: null };
  const [assignmentId, revision] = raw.split(":");
  const rev = Number(revision);
  if (!assignmentId || !Number.isSafeInteger(rev)) throw new DomainError("stale-revision");
  return { assignmentId, revision: rev };
}

/* ---------------------------------------- Assign ---------------------------------------- */

export interface AssignContext {
  rosterKey: string;
  actorUuid: string;
  actorName: string;
  activityId: string;
  bases: Partial<Record<Lane, string>>;
  members: { uuid: string; name: string }[];
}

function fieldView(field: FieldSpec, ctx: AssignContext) {
  const label = localize(field.labelKey);
  switch (field.kind) {
    case "member":
      return { name: field.name, label, isSelect: true, options: ctx.members.map((m) => ({ value: m.uuid, label: m.name, selected: false })) };
    case "item": {
      const actor = readActor(ctx.actorUuid);
      const items = (actor?.items ?? []).filter((item) =>
        field.filter === "damaged" ? item.hp !== null && item.hp.value > 0 && item.hp.value < item.hp.max : field.filter === "unidentified" ? !item.identified : true,
      );
      const options = items.map((item) => ({
        value: item.uuid,
        label: item.hp ? `${item.name} (${item.hp.value}/${item.hp.max} HP)` : item.name,
        selected: false,
      }));
      if (!field.required) options.unshift({ value: "", label: localize("PF2EAM.Field.none"), selected: true });
      return { name: field.name, label, isSelect: true, options };
    }
    case "select":
      return { name: field.name, label, isSelect: true, options: field.options.map((o) => ({ value: o.value, label: localize(o.labelKey), selected: o.value === field.default })) };
    case "number":
      return { name: field.name, label, isNumber: true, value: field.default, min: field.min, max: field.max };
    case "checkbox":
      return { name: field.name, label, isCheckbox: true, value: field.default };
    case "uuid":
      return { name: field.name, label, isItemDrop: true, value: "", placeholder: localize("PF2EAM.Field.pasteUuid") };
  }
}

export async function assignFlow(controller: ActivityController, ctx: AssignContext): Promise<void> {
  const definition = controller.registry.get(ctx.activityId);
  if (!definition) throw new DomainError("unknown-activity");
  const planner = controller.planners.for(ctx.activityId);
  const lane = laneOf(definition);
  const base = parseBase(ctx.bases[lane]);
  const state = controller.snapshot().load.state;
  const busyWith = lane === "travel" ? [] : laneAssignments(state, ctx.rosterKey, ctx.actorUuid, lane);
  const askDuration = lane === "task" && definition.duration.type === "gm-set" && !planner.parseInputs;
  const needsDialog = (planner.fields?.length ?? 0) > 0 || askDuration || busyWith.length > 0;
  const activityLabel = localize(definition.labelKey);

  let values: FormValues = {};
  if (needsDialog) {
    const canQueue = busyWith.length > 0 && definition.duration.type === "fixed";
    const content = await render(TEMPLATES.assignDialog, {
      actorName: ctx.actorName,
      activityLabel,
      fields: (planner.fields ?? []).map((field) => fieldView(field, ctx)),
      askDuration,
      busy: busyWith.length > 0,
      busyLabel: localize("PF2EAM.Assign.busyWith", { activities: busyWith.map((a) => localize(controller.registry.get(a.activityId)?.labelKey ?? a.activityId)).join(", ") }),
      canQueue,
    });
    const result = await formDialog(localize("PF2EAM.Assign.title", { activity: activityLabel }), content, localize("PF2EAM.Action.assign"));
    if (!result) return;
    values = result;
  }

  const parsed = controller.parseInputs(ctx.activityId, ctx.actorUuid, values);
  if (parsed.problems.length > 0) throw new DomainError("invalid-inputs", parsed.problems.join(" "));
  let durationSeconds = parsed.durationSeconds;
  if (askDuration && values.minutes !== undefined && String(values.minutes).trim() !== "") {
    const minutes = Number(values.minutes);
    if (!Number.isSafeInteger(minutes) || minutes <= 0) throw new DomainError("invalid-duration");
    durationSeconds = minutes * 60;
  }
  let overrideReason = typeof values.overrideReason === "string" ? values.overrideReason.trim() : "";
  const placement = values.placement === "queue" ? "queue" : "now";
  if (busyWith.length > 0 && placement === "now" && !overrideReason) throw new DomainError("lane-busy");

  const eligibility = await controller.eligibility(ctx.activityId, ctx.actorUuid, parsed.targetUuids, parsed.inputs);
  if (eligibility.problems.length > 0 && !overrideReason) {
    // A rule problem is never silently ignored: the GM sees it and either stops or overrides with a reason.
    const content = `<div class="pf2e-activity-manager pf2eam-dialog"><p>${foundry.utils.escapeHTML(localize("PF2EAM.Assign.problems"))}</p><ul>${eligibility.problems
      .map((p) => `<li>${foundry.utils.escapeHTML(problemText(p))}</li>`)
      .join("")}</ul><label><span>${foundry.utils.escapeHTML(localize("PF2EAM.Assign.reason"))}</span><input type="text" name="overrideReason" maxlength="280"></label></div>`;
    const result = await formDialog(localize("PF2EAM.Assign.problemsTitle"), content, localize("PF2EAM.Assign.overrideConfirm"));
    overrideReason = typeof result?.overrideReason === "string" ? result.overrideReason.trim() : "";
    if (!overrideReason) return;
  }
  await controller.assign(ctx.rosterKey, ctx.actorUuid, ctx.activityId, base, {
    placement,
    overrideReason: overrideReason || null,
    durationSeconds,
    inputs: parsed.inputs,
    targetUuids: parsed.targetUuids,
  });
}

function problemText(problem: string): string {
  const cooldown = /^cooldown:(\d+)$/.exec(problem);
  if (!cooldown) return problem;
  return localize("PF2EAM.Assign.cooldown", { duration: formatDuration(Number(cooldown[1]) - worldTime(), localize) });
}

/* ---------------------------------------- Resolve ---------------------------------------- */

export interface ResolveContext {
  rosterKey: string;
  assignmentId: string;
  actorName: string;
  actionId?: string;
  actionLabel?: string;
  needsCheck?: boolean;
}

export async function resolveFlow(controller: ActivityController, ctx: ResolveContext): Promise<void> {
  const state = controller.snapshot().load.state;
  const assignment = state.rosterStates[ctx.rosterKey]?.assignments[ctx.assignmentId];
  if (!assignment) throw new DomainError("unknown-assignment");
  const definition = controller.registry.get(assignment.activityId);
  if (!definition) throw new DomainError("unknown-activity");
  const activityLabel = localize(definition.labelKey);

  let decision: Decision;
  let earlyReason: string | undefined;
  let rerolls: Rerolls | null = null;
  // A step that needs no check, or a Resolve that only settles work already checked (an Earn Income
  // job), goes straight to the preview without asking for a roll.
  const noCheckAction = ctx.actionId !== undefined ? ctx.needsCheck === false : !controller.resolveNeedsCheck(ctx.rosterKey, ctx.assignmentId);
  if (noCheckAction) {
    decision = { method: "no-check", secret: false, actionId: ctx.actionId };
  } else {
    const suggestion = await controller.suggest(ctx.rosterKey, ctx.assignmentId);
    const actor = readActor(assignment.actorUuid);
    const skills = Object.entries(actor?.skills ?? {}).sort(([, a], [, b]) => a.label.localeCompare(b.label));
    const suggested = suggestion.statistics.filter((s) => actor?.skills[s]);
    const ordered = [...suggested, ...skills.map(([slug]) => slug).filter((slug) => !suggested.includes(slug))];
    const noCheck = definition.resolution === "no-check";
    const needsEarlyReason = !ctx.actionId && assignment.lane === "task" && assignment.status === "active" && assignment.due !== null;
    const rollers = rollersFor(assignment.actorUuid);
    const content = await render(TEMPLATES.resolveDialog, {
      actorName: ctx.actorName,
      activityLabel,
      actionLabel: ctx.actionLabel,
      canRoll: !noCheck && ordered.length > 0,
      defaultRoll: !noCheck && ordered.length > 0,
      noCheck,
      allowNoCheck: noCheck,
      statistics: ordered.map((slug, index) => ({ value: slug, label: actor?.skills[slug]?.label ?? slug, selected: index === 0 })),
      dc: suggestion.dc ?? "",
      dcNote: suggestion.dcNote,
      secret: suggestion.secret,
      needsEarlyReason,
      requestLabel: !noCheck && ordered.length > 0 && rollers.length > 0 ? localize("PF2EAM.Request.option", { names: rollers.map((r) => r.name).join(", ") }) : "",
      // A downtime check the player can see anyway goes to the player by default.
      defaultRequest: !noCheck && ordered.length > 0 && rollers.length > 0 && definition.mode === "downtime" && !suggestion.secret,
      secretAllowed: suggestion.secretAllowed !== false,
    });
    const values = await formDialog(localize("PF2EAM.Resolve.title", { activity: activityLabel }), content, localize("PF2EAM.Resolve.next"));
    if (!values) return;
    const method = values.method === "rolled" || values.method === "no-check" || values.method === "request" ? values.method : "manual";
    const dcRaw = String(values.dc ?? "").trim();
    const dc = dcRaw === "" ? null : Number(dcRaw);
    if (dc !== null && (!Number.isSafeInteger(dc) || dc < 0 || dc > 200)) throw new DomainError("invalid-dc");
    const statistic = typeof values.statistic === "string" ? values.statistic : "";
    const secret = values.secret === true;
    earlyReason = typeof values.earlyReason === "string" && values.earlyReason.trim() ? values.earlyReason.trim() : undefined;
    if (needsEarlyReason && !earlyReason) throw new DomainError("not-due");
    if (method === "rolled" || method === "request") {
      // PF2e Automations applies the Treat Wounds immunity from a public check card with the patient
      // targeted (outside combat only). For the GM's own roll, target the patient and put the GM's
      // targets back; a player rolls with their own targets. Either way, leave the immunity to it only
      // if it really appeared on the patient.
      const patient = assignment.targetUuids[0];
      const tryDefer = definition.id === "pf2e.treat-wounds" && !secret && !ctx.actionId && controller.companions().treatWoundsImmunity !== null && patient !== undefined && !hasImmunity(patient);
      const restoreTargets = tryDefer && method === "rolled" ? targetForRoll(patient) : null;
      let check: CheckResult;
      let rolledBy: string | undefined;
      // Every check the module takes carries a marker in its roll options, so its chat card, and
      // the system's reroll of that card, can be found.
      let marker = newCheckMarker();
      try {
        if (method === "request") {
          const answer = await requestPlayerRoll({ actorUuid: assignment.actorUuid, actorName: ctx.actorName, statistic, dc, secret, label: activityLabel, actionSlug: systemActionSlug(definition.id) });
          if (!answer) return;
          check = answer.check;
          rolledBy = answer.rolledBy;
          marker = answer.requestId;
        } else {
          check = await controller.rollCheck(ctx.rosterKey, ctx.assignmentId, { statistic, dc, secret, label: activityLabel, rollOptions: [`action:${definition.id.split(".")[1]}`, requestOption(marker)] });
        }
      } finally {
        restoreTargets?.();
      }
      rerolls = { marker, actorUuid: assignment.actorUuid, watch: watchRerolls({ requestId: marker, actorUuid: assignment.actorUuid, statistic, dc, secret }), label: activityLabel, rollOptions: [`action:${definition.id.split(".")[1]}`] };
      const deferred = tryDefer && patient !== undefined && (restoreTargets !== null || method === "request") && (await appears(() => hasImmunity(patient)));
      decision = { method: "rolled", check, secret, actionId: ctx.actionId, handledElsewhere: deferred ? ["treat-wounds-immunity"] : [], rolledBy };
    } else if (method === "manual") {
      decision = { method, degree: Number(values.degree) as Degree, statistic, dc, secret, actionId: ctx.actionId };
    } else {
      decision = { method: "no-check", secret: false, actionId: ctx.actionId };
    }
  }

  try {
    await previewAndApply(controller, ctx, { decision, earlyReason, rerolls, activityLabel });
  } finally {
    rerolls?.watch.stop();
  }
}

/** A check the module took: its marker, and the watcher for the system's reroll of it. */
interface Rerolls {
  marker: string;
  actorUuid: string;
  watch: RerollWatch;
  label: string;
  rollOptions: string[];
}

/**
 * Shows the preview until the GM applies or closes it. A reroll (from the Reroll button, or made
 * from the check's chat card by the player or a GM) replaces the check, and the preview is worked
 * out again from the kept roll.
 */
async function previewAndApply(
  controller: ActivityController,
  ctx: ResolveContext,
  input: { decision: Decision; earlyReason: string | undefined; rerolls: Rerolls | null; activityLabel: string },
): Promise<void> {
  const { earlyReason, rerolls, activityLabel } = input;
  let preview = await controller.preview(ctx.rosterKey, ctx.assignmentId, input.decision);
  for (;;) {
    const check = preview.decision.check;
    if (check?.reroll) preview.plan.outcome.summary = `${preview.plan.outcome.summary} · ${rerollNote(check.reroll.resource)}`;
    const offer = rerolls !== null && !!check && !check.reroll ? rerolls : null;
    const answer = await previewDialog(preview, activityLabel, offer, offer !== null && rerollChoicesFor(preview, offer).length > 0);
    if (!answer) return;
    if (answer === "reroll" || "rerolled" in answer) {
      const kept = answer === "reroll" ? await reroll(controller, ctx, preview, rerolls!) : answer.rerolled;
      if (kept) preview = await controller.preview(ctx.rosterKey, ctx.assignmentId, { ...preview.decision, check: kept }, preview);
      continue;
    }
    if (answer.reason) preview.plan.outcome.summary = `${preview.plan.outcome.summary} · ${localize("PF2EAM.Preview.overrideNote", { reason: answer.reason })}`;
    await controller.apply(preview, { earlyReason, overrideReason: answer.reason || undefined });
    return;
  }
}

function rerollNote(resource: string | null): string {
  return localize(resource === "hero-points" ? "PF2EAM.Reroll.noteHeroPoint" : resource === "mythic-points" ? "PF2EAM.Reroll.noteMythicPoint" : "PF2EAM.Reroll.note");
}

/** The rerolls on offer: the system's, on the check's chat card; or, with no card (a secret check), the module's. */
function rerollChoicesFor(preview: Preview, rerolls: Rerolls): RerollChoice[] {
  const card = findCheckCard(rerolls.marker);
  if (!card && !preview.decision.secret) return [];
  return rerollChoices(rerolls.actorUuid, card);
}

/** Rerolls the check the way the GM picks; returns the kept result, or null when nothing changed. */
async function reroll(controller: ActivityController, ctx: ResolveContext, preview: Preview, rerolls: Rerolls): Promise<CheckResult | null> {
  const check = preview.decision.check;
  if (!check || check.reroll) return null;
  const card = findCheckCard(rerolls.marker);
  const choice = await pickReroll(rerollChoicesFor(preview, rerolls));
  if (!choice) return null;
  if (card) {
    // The system rerolls its own card and spends the Hero Point; the watcher takes the new card.
    await rerollCard(card, choice);
    await appears(() => rerolls.watch.latest() !== null, 5000);
    return rerolls.watch.latest()?.check ?? null;
  }
  return controller.rerollCheck(ctx.rosterKey, ctx.assignmentId, check, {
    label: rerolls.label,
    rollOptions: [...rerolls.rollOptions, requestOption(rerolls.marker)],
    resource: choice.resource,
    keep: choice.keep,
  });
}

/** Asks which reroll to make, with the system's choices. Null when dismissed. */
async function pickReroll(choices: RerollChoice[]): Promise<RerollChoice | null> {
  if (choices.length === 0) {
    ui.notifications.warn(localize("PF2EAM.Reroll.none"));
    return null;
  }
  const label = (c: RerollChoice) =>
    localize(c.resource === "hero-points" ? "PF2EAM.Reroll.heroPoint" : c.resource === "mythic-points" ? "PF2EAM.Reroll.mythicPoint" : `PF2EAM.Reroll.keep${c.keep[0]!.toUpperCase()}${c.keep.slice(1)}`);
  const picked = await DialogV2.wait({
    window: { title: localize("PF2EAM.Reroll.title") },
    content: `<div class="pf2e-activity-manager pf2eam-dialog"><p>${esc(localize("PF2EAM.Reroll.prompt"))}</p></div>`,
    rejectClose: false,
    buttons: choices.map((c, i) => ({ action: `choice-${i}`, label: label(c), default: i === 0 })),
  });
  const index = typeof picked === "string" && picked.startsWith("choice-") ? Number(picked.slice(7)) : NaN;
  return Number.isInteger(index) ? (choices[index] ?? null) : null;
}

/**
 * The preview. Resolves with the reason (if one was needed) when applied, "reroll" when the GM asks
 * to reroll, the kept result when a reroll arrives from the chat card while it is open, or null.
 */
async function previewDialog(
  preview: Preview,
  activityLabel: string,
  rerolls: Rerolls | null,
  showRerollButton: boolean,
): Promise<{ reason: string } | "reroll" | { rerolled: CheckResult } | null> {
  const { plan, decision } = preview;
  const check = decision.check;
  const degreeText = check?.degree !== null && check?.degree !== undefined ? DEGREE_LABELS[check.degree] : decision.degree !== undefined && decision.degree !== null ? DEGREE_LABELS[decision.degree] : "";
  const checkLine = check?.total !== null && check?.total !== undefined ? localize("PF2EAM.Preview.checkLine", { total: check.total, dc: check.dc ?? "—", degree: degreeText }) : degreeText;
  const secretDetail = decision.secret ? [checkLine, plan.secretNote].filter(Boolean).join(" · ") : "";
  const content = await render(TEMPLATES.previewDialog, {
    secretDetail,
    checkLine: decision.secret ? "" : checkLine,
    summary: plan.outcome.summary,
    problems: preview.problems.map(problemText),
    warnings: plan.warnings,
    steps: plan.steps.map((s) => ({ label: s.label, manual: s.kind === "manual" })),
    manualLabel: localize("PF2EAM.Preview.manualStep"),
    cooldowns: plan.cooldowns.map((c) => localize("PF2EAM.Preview.cooldown", { until: formatWorldClock(c.expires) })),
    gmDecisions: plan.gmDecisions,
    rerollHint: rerolls ? localize(findCheckCard(rerolls.marker) ? "PF2EAM.Reroll.hint" : "PF2EAM.Reroll.hintNoCard") : "",
  });
  const withReason =
    preview.problems.length > 0
      ? `${content}<div class="pf2e-activity-manager pf2eam-dialog"><label><span>${foundry.utils.escapeHTML(localize("PF2EAM.Assign.reason"))}</span><input type="text" name="reason" maxlength="280" required></label></div>`
      : content;
  // A reroll made from the chat card while the preview is open closes it, so it is rebuilt.
  let rerolled: CheckResult | null = null;
  let dialog: { close(): Promise<unknown> } | null = null;
  rerolls?.watch.onReroll(() => {
    rerolled = rerolls.watch.latest()?.check ?? null;
    void dialog?.close();
  });
  const result = await DialogV2.wait({
    window: { title: localize("PF2EAM.Preview.title", { activity: activityLabel }) },
    content: withReason,
    rejectClose: false,
    position: { width: 480 },
    buttons: [
      { action: "apply", label: localize("PF2EAM.Preview.apply"), default: true, callback: (_event, button) => readForm(button.form) },
      // type "button": rerolling does not need the reason field filled in.
      ...(showRerollButton ? [{ action: "reroll", label: localize("PF2EAM.Reroll.button"), type: "button" }] : []),
    ],
    render: (_event, instance) => {
      dialog = instance;
      if (rerolled) void instance.close();
    },
  });
  if (rerolled) return { rerolled };
  if (result === "reroll") return "reroll";
  if (typeof result !== "object" || result === null) return null;
  const values = result as FormValues;
  const reason = typeof values.reason === "string" ? values.reason.trim() : "";
  if (preview.problems.length > 0 && !reason) throw new DomainError("not-eligible");
  return { reason };
}

/* ---------------------------------------- Clock ---------------------------------------- */

export async function clockFlow(controller: ActivityController, request: string, names: Map<string, string>): Promise<void> {
  let seconds: number;
  const now = worldTime();
  if (request === "next") {
    const next = nextClockEvent(controller.snapshot().load.state, now);
    if (next === null) return;
    seconds = next - now;
  } else if (request === "custom") {
    const values = await formDialog(
      localize("PF2EAM.Clock.custom"),
      `<div class="pf2e-activity-manager pf2eam-dialog"><label><span>${foundry.utils.escapeHTML(localize("PF2EAM.Field.minutes"))}</span><input type="number" name="minutes" min="1" max="525600" step="1" required autofocus></label></div>`,
      localize("PF2EAM.Resolve.next"),
    );
    if (!values) return;
    seconds = Number(values.minutes) * 60;
  } else {
    seconds = Number(request);
  }
  const preview = controller.previewClock(seconds);
  const events = preview.events.map((event) => ({
    when: formatWorldClock(event.at),
    actorName: names.get(event.actorUuid) ?? "",
    activityLabel: localize(controller.registry.get(event.activityId)?.labelKey ?? event.activityId),
    kindLabel: localize(event.kind === "due" ? "PF2EAM.Clock.becomesDue" : "PF2EAM.Clock.starts"),
  }));
  const content = await render(TEMPLATES.clockDialog, {
    headline: localize("PF2EAM.Clock.headline", { duration: formatDuration(seconds, localize), from: formatWorldClock(preview.from), to: formatWorldClock(preview.to) }),
    events,
  });
  const confirmed = await DialogV2.confirm({ window: { title: localize("PF2EAM.Clock.advanceLabel") }, content, rejectClose: false });
  if (confirmed !== true) return;
  await controller.advanceClock(preview.from, seconds);
}

/* ---------------------------------------- Downtime days ---------------------------------------- */

export async function grantFlow(controller: ActivityController, rosterKey: string, members: { uuid: string; name: string }[]): Promise<void> {
  const content = await render(TEMPLATES.daysDialog, { hint: localize("PF2EAM.Downtime.grantHint"), days: 7, members, offerClock: false });
  const values = await formDialog(localize("PF2EAM.Downtime.grant"), content, localize("PF2EAM.Downtime.grant"));
  if (!values) return;
  const actors = Array.isArray(values.actor) ? (values.actor as string[]) : [];
  await controller.grantDowntime(rosterKey, actors, Number(values.days));
}

export async function workFlow(controller: ActivityController, rosterKey: string, members: { uuid: string; name: string; detail: string }[]): Promise<void> {
  const content = await render(TEMPLATES.daysDialog, { hint: localize("PF2EAM.Downtime.workHint"), days: 1, members: [], offerClock: true, info: members });
  const values = await formDialog(localize("PF2EAM.Downtime.work"), content, localize("PF2EAM.Downtime.work"));
  if (!values) return;
  await controller.spendDowntime(rosterKey, Number(values.days), values.advanceClock === true);
}

/* ---------------------------------------- Encounter handoff ---------------------------------------- */

export async function handoffFlow(controller: ActivityController, rosterKey: string): Promise<void> {
  const plan = controller.previewHandoff(rosterKey);
  const content = await render(TEMPLATES.handoffDialog, {
    lines: plan.lines.map((line) => ({ ...line, activityLabel: line.activityId ? localize(controller.registry.get(line.activityId)?.labelKey ?? line.activityId) : localize("PF2EAM.NoActivity") })),
    steps: plan.steps,
    gmDecisions: plan.gmDecisions,
  });
  const confirmed = await DialogV2.confirm({ window: { title: localize("PF2EAM.Handoff.button") }, content, rejectClose: false });
  if (confirmed !== true) return;
  await controller.applyHandoff(rosterKey, plan);
}


/* ---------------------------------------- Custom projects ---------------------------------------- */

const esc = (value: string) => foundry.utils.escapeHTML(value);

/** Starts a project from one of the saved templates. */
export async function startProjectFlow(controller: ActivityController, rosterKey: string): Promise<void> {
  const templates = Object.values(controller.snapshot().load.state.projectTemplates).sort((a, b) => a.name.localeCompare(b.name));
  if (templates.length === 0) throw new DomainError("no-templates");
  const options = templates.map((t) => `<option value="${esc(t.id)}">${esc(t.name)} (v${t.version})</option>`).join("");
  const content = `<div class="pf2e-activity-manager pf2eam-dialog">
    <p class="pf2eam-hint">${esc(localize("PF2EAM.Project.startHint"))}</p>
    <label><span>${esc(localize("PF2EAM.Project.template"))}</span><select name="templateId" required>${options}</select></label>
    <label><span>${esc(localize("PF2EAM.Project.name"))}</span><input type="text" name="name" maxlength="100" placeholder="${esc(localize("PF2EAM.Project.namePlaceholder"))}"></label>
  </div>`;
  const values = await formDialog(localize("PF2EAM.Project.start"), content, localize("PF2EAM.Project.start"));
  if (!values) return;
  const name = String(values.name ?? "").trim();
  await controller.startProject({ templateId: String(values.templateId), rosterKey, name: name || undefined, visibility: "public" });
}

export interface ProjectWorkContext {
  rosterKey: string;
  projectId: string;
  phaseId: string;
  /** Party members with each one's downtime base ("assignmentId:revision", or empty). */
  members: { uuid: string; name: string; base: string; busyWith: string }[];
}

/** Puts a party member to work on a phase. Replacing their current downtime work needs a reason. */
export async function projectWorkFlow(controller: ActivityController, ctx: ProjectWorkContext): Promise<void> {
  const rec = controller.snapshot().load.state.projects[ctx.projectId];
  const phase = rec?.template.phases.find((p) => p.id === ctx.phaseId);
  if (!rec || !phase) throw new DomainError("unknown-project");
  const memberOptions = ctx.members
    .map((m) => `<option value="${esc(m.uuid)}">${esc(m.name)}${m.busyWith ? ` — ${esc(m.busyWith)}` : ""}</option>`)
    .join("");
  const skills = phase.skills.length
    ? `<select name="statistic">${phase.skills.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join("")}</select>`
    : `<input type="text" name="statistic" maxlength="60" pattern="[a-z0-9]+(-[a-z0-9]+)*">`;
  const content = `<div class="pf2e-activity-manager pf2eam-dialog">
    <p class="pf2eam-hint">${esc(localize("PF2EAM.Project.assignHint", { phase: phase.name, days: phase.checkEvery, total: phase.workDays }))}</p>
    <label><span>${esc(localize("PF2EAM.Project.who"))}</span><select name="actorUuid" required>${memberOptions}</select></label>
    <label><span>${esc(localize("PF2EAM.Resolve.statistic"))}</span>${skills}</label>
    <label><span>${esc(localize("PF2EAM.Assign.reason"))}</span><input type="text" name="reason" maxlength="280" placeholder="${esc(localize("PF2EAM.Project.reasonHint"))}"></label>
  </div>`;
  const values = await formDialog(localize("PF2EAM.Project.assign"), content, localize("PF2EAM.Project.assign"));
  if (!values) return;
  const member = ctx.members.find((m) => m.uuid === values.actorUuid);
  if (!member) throw new DomainError("no-actors");
  let reason = String(values.reason ?? "").trim();
  if (member.base && !reason) throw new DomainError("lane-busy");
  // Requirements the character does not meet are shown, and need a logged reason to go ahead.
  const eligibility = await controller.eligibility(CUSTOM_PROJECT_ID, member.uuid, [], { projectId: ctx.projectId, phaseId: ctx.phaseId, statistic: String(values.statistic ?? "") });
  if (eligibility.problems.length > 0) {
    const override = await askReason(eligibility.problems);
    if (!override) return;
    reason = reason ? `${reason} · ${override}` : override;
  }
  await controller.assignProjectWork(
    ctx.rosterKey,
    member.uuid,
    { projectId: ctx.projectId, phaseId: ctx.phaseId, statistic: String(values.statistic ?? "") },
    parseBase(member.base || undefined),
    reason ? { overrideReason: reason, placement: "now" } : { placement: "now" },
  );
}

/** Imports a template file the GM picks or pastes. Read as text; never run. */
export async function templateImportFlow(controller: ActivityController): Promise<number> {
  const content = `<div class="pf2e-activity-manager pf2eam-dialog">
    <p class="pf2eam-hint">${esc(localize("PF2EAM.Template.importHint"))}</p>
    <label><span>${esc(localize("PF2EAM.Template.file"))}</span><input type="file" name="file" accept=".json,application/json"></label>
    <label><span>${esc(localize("PF2EAM.Template.paste"))}</span><textarea name="json" rows="8" spellcheck="false" class="pf2eam-code"></textarea></label>
  </div>`;
  const result = await DialogV2.prompt({
    window: { title: localize("PF2EAM.Template.import") },
    content,
    rejectClose: false,
    position: { width: 520 },
    ok: {
      label: localize("PF2EAM.Template.import"),
      callback: async (_event, button) => {
        const form = button.form;
        const file = (form?.elements.namedItem("file") as HTMLInputElement | null)?.files?.[0];
        if (file) {
          if (file.size > MAX_IMPORT_BYTES) throw new DomainError("import-too-large");
          return file.text();
        }
        return String((form?.elements.namedItem("json") as HTMLTextAreaElement | null)?.value ?? "");
      },
    },
  });
  if (typeof result !== "string" || result.trim() === "") return 0;
  return controller.importTemplates(result);
}

/* ---------------------------------------- Player-rolled checks ---------------------------------------- */

/**
 * Asks the character's players to roll through the system's own check request, then waits for that
 * roll. The GM can cancel the wait. A secret check is a blind roll for the player (only GMs see the
 * result). Returns null when cancelled.
 */
async function requestPlayerRoll(input: {
  actorUuid: string;
  actorName: string;
  statistic: string;
  dc: number | null;
  secret: boolean;
  label: string;
  actionSlug: string | null;
}): Promise<{ check: CheckResult; rolledBy: string; requestId: string } | null> {
  const requestId = await postCheckRequest({ actorUuid: input.actorUuid, statistic: input.statistic, dc: input.dc, secret: input.secret, actionSlug: input.actionSlug, label: input.label });
  const wait = waitForCheck({ requestId, actorUuid: input.actorUuid, statistic: input.statistic, dc: input.dc, secret: input.secret });
  let dialog: { close(): Promise<unknown> } | null = null;
  let answered = false;
  void wait.result.then((answer) => {
    if (answer) {
      answered = true;
      void dialog?.close();
    }
  });
  const content = `<div class="pf2e-activity-manager pf2eam-dialog"><p>${esc(localize("PF2EAM.Request.waiting", { name: input.actorName }))}</p><p class="pf2eam-hint">${esc(localize(input.secret ? "PF2EAM.Request.waitingSecret" : "PF2EAM.Request.waitingHint"))}</p></div>`;
  await DialogV2.wait({
    window: { title: localize("PF2EAM.Request.title", { activity: input.label }) },
    content,
    rejectClose: false,
    buttons: [{ action: "cancel", label: localize("PF2EAM.Request.cancel"), default: true }],
    render: (_event: unknown, instance: { close(): Promise<unknown> }) => {
      dialog = instance;
      if (answered) void instance.close();
    },
  });
  if (!answered) {
    wait.cancel();
    return null;
  }
  const answer = await wait.result;
  return answer ? { ...answer, requestId } : null;
}

/* ---------------------------------------- Downtime calendar ---------------------------------------- */

/**
 * Asks for a calendar task's details with the activity's own form (task level, the item to craft,
 * the patient...). Returns the raw form values, {} when the activity needs none, or null when
 * cancelled.
 */
export async function askTaskValues(
  controller: ActivityController,
  input: { activityId: string; actorUuid: string; actorName: string; members: { uuid: string; name: string }[] },
): Promise<FormValues | null> {
  const definition = controller.registry.get(input.activityId);
  if (!definition) throw new DomainError("unknown-activity");
  const fields = controller.planners.for(input.activityId).fields ?? [];
  if (fields.length === 0) return {};
  const ctx: AssignContext = { rosterKey: "", actorUuid: input.actorUuid, actorName: input.actorName, activityId: input.activityId, bases: {}, members: input.members };
  const activityLabel = localize(definition.labelKey);
  const content = await render(TEMPLATES.assignDialog, { actorName: input.actorName, activityLabel, fields: fields.map((f) => fieldView(f, ctx)) });
  return formDialog(localize("PF2EAM.Calendar.taskTitle", { activity: activityLabel }), content, localize("PF2EAM.Calendar.addTask"));
}

/** GM: adds a task to a character's calendar on some days, asking for a reason if a requirement is not met. */
export async function calendarTaskFlow(
  controller: ActivityController,
  input: { rosterKey: string; activityId: string; actorUuid: string; actorName: string; members: { uuid: string; name: string }[]; days: number[] },
): Promise<void> {
  const values = await askTaskValues(controller, input);
  if (!values) return;
  const parsed = controller.parseInputs(input.activityId, input.actorUuid, values);
  if (parsed.problems.length > 0) throw new DomainError("invalid-inputs", parsed.problems.join(" "));
  const eligibility = await controller.eligibility(input.activityId, input.actorUuid, parsed.targetUuids, parsed.inputs);
  let overrideReason = "";
  if (eligibility.problems.length > 0) {
    overrideReason = (await askReason(eligibility.problems)) ?? "";
    if (!overrideReason) return;
  }
  await controller.addPlanTask(input.rosterKey, input.actorUuid, input.activityId, { inputs: parsed.inputs, targetUuids: parsed.targetUuids, overrideReason, days: input.days });
}

/** Shows requirement problems and asks for a logged reason to go ahead anyway. Null when declined. */
async function askReason(problems: readonly string[]): Promise<string | null> {
  const content = `<div class="pf2e-activity-manager pf2eam-dialog"><p>${esc(localize("PF2EAM.Assign.problems"))}</p><ul>${problems
    .map((p) => `<li>${esc(problemText(p))}</li>`)
    .join("")}</ul><label><span>${esc(localize("PF2EAM.Assign.reason"))}</span><input type="text" name="overrideReason" maxlength="280"></label></div>`;
  const result = await formDialog(localize("PF2EAM.Assign.problemsTitle"), content, localize("PF2EAM.Assign.overrideConfirm"));
  const reason = typeof result?.overrideReason === "string" ? result.overrideReason.trim() : "";
  return reason || null;
}

/**
 * GM: accepts a player's request. When accepting replaces the character's current work, asks for
 * the reason first (it is logged); cancelling the dialog accepts nothing.
 */
export async function acceptProposalFlow(
  controller: ActivityController,
  rosterKey: string,
  actorUuid: string,
  mode: ActivityMode,
  replaces: boolean,
): Promise<void> {
  if (!replaces) {
    await controller.acceptProposal(rosterKey, actorUuid, mode);
    return;
  }
  const content = `<div class="pf2e-activity-manager pf2eam-dialog"><p>${esc(localize("PF2EAM.Proposal.replacesPrompt"))}</p><label><span>${esc(
    localize("PF2EAM.Assign.reason"),
  )}</span><input type="text" name="overrideReason" maxlength="280" required autofocus></label></div>`;
  const result = await formDialog(localize("PF2EAM.Proposal.replacesTitle"), content, localize("PF2EAM.Action.accept"));
  const reason = typeof result?.overrideReason === "string" ? result.overrideReason.trim() : "";
  if (!reason) return;
  await controller.acceptProposal(rosterKey, actorUuid, mode, reason);
}

/** GM: accepts a player's proposed days, asking for a reason when a requirement is not met. */
export async function acceptCalendarProposalFlow(controller: ActivityController, rosterKey: string, actorUuid: string): Promise<void> {
  try {
    await controller.acceptPlanProposal(rosterKey, actorUuid);
  } catch (error) {
    if (!(error instanceof DomainError) || error.code !== "not-eligible") throw error;
    const reason = await askReason(error.message.split("; "));
    if (!reason) return;
    await controller.acceptPlanProposal(rosterKey, actorUuid, reason);
  }
}

/** GM: starts a calendar, asking how many days of downtime the party has. */
export async function createCalendarFlow(controller: ActivityController, rosterKey: string): Promise<void> {
  const values = await formDialog(
    localize("PF2EAM.Calendar.create"),
    `<div class="pf2e-activity-manager pf2eam-dialog"><p class="pf2eam-hint">${esc(localize("PF2EAM.Calendar.createHint"))}</p><label><span>${esc(
      localize("PF2EAM.Field.days"),
    )}</span><input type="number" name="days" min="1" max="365" step="1" value="7" required autofocus></label></div>`,
    localize("PF2EAM.Calendar.create"),
  );
  if (!values) return;
  const days = Number(values.days);
  if (!Number.isSafeInteger(days) || days < 1 || days > 365) throw new DomainError("invalid-days");
  await controller.createPlan(rosterKey, days);
}

/** Posts a calendar check to the character's players with the system's own check request. */
export async function requestCalendarCheck(controller: ActivityController, rosterKey: string, checkId: string): Promise<boolean> {
  const plan = controller.plan(rosterKey);
  const check = plan?.checks[checkId];
  if (!plan || !check || check.result) return false;
  if (check.dc === null) throw new DomainError("invalid-dc");
  if (rollersFor(check.actorUuid).length === 0) return false;
  const task = plan.rows[check.actorUuid]?.tasks[check.taskId];
  const definition = task ? controller.registry.get(task.activityId) : undefined;
  await postCheckRequest({
    actorUuid: check.actorUuid,
    statistic: check.statistic,
    dc: check.dc,
    secret: false,
    actionSlug: definition ? systemActionSlug(definition.id) : null,
    label: definition ? localize(definition.labelKey) : localize("PF2EAM.Calendar.title"),
    requestId: checkId,
  });
  return true;
}

/** GM: shows what running the calendar would change, then runs it. */
export async function runCalendarFlow(controller: ActivityController, rosterKey: string, names: Map<string, string>, dayLabel: (day: number) => string = (d) => localize("PF2EAM.Calendar.day", { day: d + 1 })): Promise<void> {
  // Checks that have come due are listed first; the days before them can then run.
  const added = await controller.gatherDueChecks(rosterKey);
  if (added > 0) {
    const plan = controller.plan(rosterKey);
    ui.notifications.info(localize("PF2EAM.Calendar.checksDue", { day: dayLabel(plan?.ranDays ?? 0), count: added }));
    return;
  }
  const preview = await controller.previewPlanRun(rosterKey);
  const dawn = calendaria() !== null;
  const sections = preview.actors
    .map((actor) => {
      const steps = actor.steps.map((s) => `<li>${esc(s.label)}${s.kind === "manual" ? ` <span class="pf2eam-tag pf2eam-tag--muted">${esc(localize("PF2EAM.Preview.manualStep"))}</span>` : ""}</li>`).join("");
      const decisions = (preview.gmDecisions[actor.actorUuid] ?? []).map((d) => `<li>${esc(d)}</li>`).join("");
      return `<section class="pf2eam-run-actor"><h4>${esc(names.get(actor.actorUuid) ?? actor.actorUuid)}</h4><ul>${actor.lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>${
        steps ? `<p><strong>${esc(localize("PF2EAM.Preview.changes"))}</strong></p><ol class="pf2eam-steps">${steps}</ol>` : ""
      }${decisions ? `<p><strong>${esc(localize("PF2EAM.Preview.decisions"))}</strong></p><ul>${decisions}</ul>` : ""}</section>`;
    })
    .join("");
  const range =
    preview.days === 1 ? dayLabel(preview.fromDay) : localize("PF2EAM.Calendar.range", { from: dayLabel(preview.fromDay), to: dayLabel(preview.toDay - 1) });
  const stops = preview.finishes ? "" : `<p class="pf2eam-hint">${esc(localize("PF2EAM.Calendar.stopsAt", { day: dayLabel(preview.toDay) }))}</p>`;
  // The list of characters scrolls; the clock choice stays in view under it, above the button.
  const content = `<div class="pf2e-activity-manager pf2eam-dialog">${stops}<div class="pf2eam-dialog-scroll" tabindex="0">${sections}</div><label class="pf2eam-radio"><input type="checkbox" name="advanceClock" checked> ${esc(
    localize(dawn ? "PF2EAM.Calendar.advanceClockDawn" : "PF2EAM.Calendar.advanceClock", { days: preview.days }),
  )}</label></div>`;
  const values = await formDialog(localize("PF2EAM.Calendar.runTitle", { days: preview.days, range }), content, localize("PF2EAM.Calendar.run"), 640);
  if (!values) return;
  await controller.applyPlanRun(preview, { advanceClock: values.advanceClock === true });
}

/* ---------------------------------------- Project stockpile ---------------------------------------- */

/**
 * Puts coins and items from a party member into a project's stockpile. First pick the character,
 * then how many coins and which of their items (by quantity). They are taken from the sheet.
 */
export async function depositFlow(controller: ActivityController, projectId: string, members: { uuid: string; name: string }[]): Promise<void> {
  const rec = controller.snapshot().load.state.projects[projectId];
  if (!rec) throw new DomainError("unknown-project");
  if (members.length === 0) throw new DomainError("no-actors");
  const who = await formDialog(
    localize("PF2EAM.Project.deposit"),
    `<div class="pf2e-activity-manager pf2eam-dialog"><p class="pf2eam-hint">${esc(localize("PF2EAM.Project.depositHint", { project: rec.project.name }))}</p><label><span>${esc(
      localize("PF2EAM.Project.who"),
    )}</span><select name="actorUuid">${members.map((m) => `<option value="${esc(m.uuid)}">${esc(m.name)}</option>`).join("")}</select></label></div>`,
    localize("PF2EAM.Resolve.next"),
  );
  if (!who) return;
  const actorUuid = String(who.actorUuid ?? "");
  const actor = readActor(actorUuid);
  if (!actor) throw new DomainError("missing-actor");
  // Items that can go into a stockpile: physical, with a slug and a quantity; coins are entered as an amount.
  const items = actor.items.filter((item) => item.slug && item.type !== "treasure" && (item.quantity ?? 0) > 0);
  const neededSlugs = new Set(rec.template.phases.flatMap((p) => p.materials.flatMap((m) => (m.type === "item" ? [m.slug] : []))));
  items.sort((a, b) => Number(neededSlugs.has(b.slug!)) - Number(neededSlugs.has(a.slug!)) || a.name.localeCompare(b.name));
  const rows = items
    .map(
      (item, i) =>
        `<tr><td>${esc(item.name)}${neededSlugs.has(item.slug!) ? ` <span class="pf2eam-tag">${esc(localize("PF2EAM.Project.needed"))}</span>` : ""}</td><td>${item.quantity}</td><td><input type="number" name="item-${i}" min="0" max="${item.quantity}" step="1" value="0" class="pf2eam-dc-input"></td></tr>`,
    )
    .join("");
  const content = `<div class="pf2e-activity-manager pf2eam-dialog">
    <p class="pf2eam-hint">${esc(localize("PF2EAM.Project.depositFrom", { name: actor.name }))}</p>
    <div class="pf2eam-row">${moneyInputsHtml()}</div>
    ${items.length ? `<table class="pf2eam-check-table"><thead><tr><th>${esc(localize("PF2EAM.Project.item"))}</th><th>${esc(localize("PF2EAM.Project.have"))}</th><th>${esc(localize("PF2EAM.Project.putIn"))}</th></tr></thead><tbody>${rows}</tbody></table>` : `<p class="pf2eam-empty">${esc(localize("PF2EAM.Project.noItems"))}</p>`}
  </div>`;
  const values = await formDialog(localize("PF2EAM.Project.deposit"), content, localize("PF2EAM.Project.depositConfirm"));
  if (!values) return;
  const count = (v: unknown) => {
    const n = Number(v ?? 0);
    if (!Number.isSafeInteger(n) || n < 0) throw new DomainError("invalid-amount");
    return n;
  };
  for (const field of moneyFieldNames()) count(values[field]);
  const copper = moneyFromForm(values);
  const chosen = items
    .map((item, i) => ({ slug: item.slug!, name: item.name, quantity: Math.min(count(values[`item-${i}`]), item.quantity ?? 0) }))
    .filter((i) => i.quantity > 0);
  // Several stacks of one item are one entry.
  const merged = new Map<string, { slug: string; name: string; quantity: number }>();
  for (const item of chosen) {
    const entry = merged.get(item.slug);
    if (entry) entry.quantity += item.quantity;
    else merged.set(item.slug, { ...item });
  }
  if (copper === 0 && merged.size === 0) return;
  await controller.depositToStockpile(projectId, actorUuid, { copper, items: [...merged.values()] });
}

/* ---------------------------------------- Project crews ---------------------------------------- */

/**
 * Puts an NPC to work on a project in the background. `candidates` are world actors outside the
 * party (NPCs first); `members` are the party, one of whom gets the rewards of phases the NPC
 * completes.
 */
export async function addCrewFlow(
  controller: ActivityController,
  projectId: string,
  candidates: { uuid: string; name: string; type: string }[],
  members: { uuid: string; name: string }[],
): Promise<void> {
  const rec = controller.snapshot().load.state.projects[projectId];
  if (!rec) throw new DomainError("unknown-project");
  const phases = rec.template.phases.filter((p) => {
    const s = rec.project.phases[p.id];
    return s?.started && !s.completed && p.dependsOn.every((d) => rec.project.phases[d]?.completed);
  });
  if (phases.length === 0) throw new DomainError("phase-not-started", localize("PF2EAM.Crew.noPhase"));
  if (candidates.length === 0) throw new DomainError("no-actors", localize("PF2EAM.Crew.noNpcs"));
  if (members.length === 0) throw new DomainError("no-actors");
  const option = (value: string, label: string) => `<option value="${esc(value)}">${esc(label)}</option>`;
  const skills = [...new Set(phases.flatMap((p) => p.skills))];
  const content = `<div class="pf2e-activity-manager pf2eam-dialog">
    <p class="pf2eam-hint">${esc(localize("PF2EAM.Crew.addHint"))}</p>
    <label><span>${esc(localize("PF2EAM.Crew.npc"))}</span><select name="actorUuid">${candidates.map((c) => option(c.uuid, c.type === "npc" ? c.name : `${c.name} (${c.type})`)).join("")}</select></label>
    <label><span>${esc(localize("PF2EAM.Crew.phase"))}</span><select name="phaseId">${phases.map((p) => option(p.id, p.name)).join("")}</select></label>
    <label><span>${esc(localize("PF2EAM.Resolve.statistic"))}</span>${
      skills.length ? `<select name="statistic">${skills.map((s) => option(s, s)).join("")}</select>` : `<input type="text" name="statistic" maxlength="60" pattern="[a-z0-9]+(-[a-z0-9]+)*">`
    }</label>
    <label><span>${esc(localize("PF2EAM.Crew.rewardsTo"))}</span><select name="rewardsTo">${members.map((m) => option(m.uuid, m.name)).join("")}</select></label>
    <label class="pf2eam-checkbox"><input type="checkbox" name="carryOn" checked> <span>${esc(localize("PF2EAM.Crew.carryOn"))}</span></label>
  </div>`;
  const values = await formDialog(localize("PF2EAM.Crew.add"), content, localize("PF2EAM.Crew.add"));
  if (!values) return;
  await controller.addCrew({
    projectId,
    actorUuid: String(values.actorUuid ?? ""),
    phaseId: String(values.phaseId ?? ""),
    statistic: String(values.statistic ?? "").trim(),
    carryOn: values.carryOn === true,
    rewardsTo: String(values.rewardsTo ?? ""),
  });
}

/** Makes a project worker's due check: rolled with the system for the NPC, or entered by the GM. */
export async function crewCheckFlow(controller: ActivityController, crewId: string): Promise<void> {
  const spec = controller.crewCheckSpec(crewId);
  const skills = [...new Set([spec.statistic, ...spec.skills])];
  const degrees = ([3, 2, 1, 0] as const).map((d) => `<option value="${d}"${d === 2 ? " selected" : ""}>${esc(DEGREE_LABELS[d])}</option>`).join("");
  const content = `<div class="pf2e-activity-manager pf2eam-dialog">
    <p class="pf2eam-hint">${esc(spec.label)}</p>
    <fieldset><legend>${esc(localize("PF2EAM.Resolve.method"))}</legend>
      <label class="pf2eam-checkbox"><input type="radio" name="method" value="rolled" checked> <span>${esc(localize("PF2EAM.Resolve.roll"))}</span></label>
      <label class="pf2eam-checkbox"><input type="radio" name="method" value="manual"> <span>${esc(localize("PF2EAM.Resolve.manual"))}</span></label>
    </fieldset>
    <label><span>${esc(localize("PF2EAM.Resolve.statistic"))}</span><select name="statistic">${skills.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join("")}</select></label>
    <label><span>DC</span><input type="number" name="dc" min="0" max="200" step="1" value="${spec.dc ?? ""}" class="pf2eam-dc-input"></label>
    <label><span>${esc(localize("PF2EAM.Resolve.degree"))}</span><select name="degree">${degrees}</select></label>
  </div>`;
  const values = await formDialog(localize("PF2EAM.Crew.check"), content, localize("PF2EAM.Resolve.next"));
  if (!values) return;
  const statistic = String(values.statistic ?? spec.statistic);
  const dcRaw = String(values.dc ?? "").trim();
  const dc = dcRaw === "" ? null : Number(dcRaw);
  if (dc !== null && (!Number.isSafeInteger(dc) || dc < 0)) throw new DomainError("invalid-dc");
  if (values.method === "manual") {
    const degree = Number(values.degree) as Degree;
    await controller.applyCrewCheck(crewId, { degree, statistic, projectRevision: spec.projectRevision, check: null });
    return;
  }
  const check = await controller.rollCrewCheck(crewId, statistic, dc);
  if (check.degree === null) throw new DomainError("invalid-outcome", localize("PF2EAM.Crew.noDegree"));
  await controller.applyCrewCheck(crewId, { degree: check.degree, statistic, projectRevision: spec.projectRevision, check });
}
