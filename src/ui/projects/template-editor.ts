import { localize, logError, notify } from "../../adapters/foundry.ts";
import type { ActivityController } from "../../app/controller.ts";
import { MODULE_ID, TEMPLATES } from "../../constants.ts";
import {
  DEFAULT_WORK_BY_DEGREE,
  PROJECT_DC_ADJUSTMENTS,
  PROJECT_TEMPLATE_SCHEMA,
  validateTemplate,
  type ProjectDc,
  type ProjectDcAdjustment,
  type ProjectEntry,
  type ProjectMaterial,
  type ProjectPhase,
  type ProjectRequirement,
  type ProjectTemplate,
} from "../../domain/projects.ts";
import { DomainError } from "../../domain/types.ts";
import { currency, moneyFieldNames, moneyFields, moneyFromFields } from "../../domain/money.ts";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/**
 * A form-based editor for project templates (house rules). Phases are cards with fields for their
 * skills, DC, length in work-days, how often a check is made and what each degree is worth,
 * materials, requirements and rewards. Items and feats are dragged in from sheets, the items
 * directory or compendiums. Saving validates the whole template (domain/projects.ts) and stores it
 * with its version raised; nothing in it is ever run.
 */

/** PF2e skill slugs offered as checkboxes. Lores and others are typed in. */
const PF2E_SKILLS = [
  "acrobatics",
  "arcana",
  "athletics",
  "crafting",
  "deception",
  "diplomacy",
  "intimidation",
  "medicine",
  "nature",
  "occultism",
  "performance",
  "religion",
  "society",
  "stealth",
  "survival",
  "thievery",
  "perception",
] as const;

/**
 * SF2e 1.7.2's skills (`CONFIG.PF2E.skills` in sf2e.mjs): PF2e's sixteen plus Computers and
 * Piloting.
 */
const SF2E_SKILLS = [...PF2E_SKILLS.slice(0, -1), "computers", "piloting", "perception"] as const;

/** The skills this world's system has. */
function skillList(): readonly string[] {
  return game.system.id === "sf2e" ? SF2E_SKILLS : PF2E_SKILLS;
}

/** Money fields for a currency row, in the world's currency. */
function moneyRow(copper: number): { field: string; label: string; value: number }[] {
  const values = moneyFields(copper);
  return moneyFieldNames().map((field) => ({ field, label: field, value: values[field] ?? 0 }));
}

const RANKS = [1, 2, 3, 4] as const;
const DEGREES = [3, 2, 1, 0] as const;

function slugify(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

function blankPhase(id: string): ProjectPhase {
  return {
    id,
    name: localize("PF2EAM.Template.blankPhase"),
    description: "",
    dependsOn: [],
    skills: ["crafting"],
    dc: { type: "level", level: 1, adjustment: "normal" },
    workDays: 10,
    checkEvery: 1,
    workByDegree: [...DEFAULT_WORK_BY_DEGREE],
    materials: [],
    requirements: [],
    rewards: [],
    requiredContributors: 1,
  };
}

function blankTemplate(): ProjectTemplate {
  return {
    schema: PROJECT_TEMPLATE_SCHEMA,
    id: foundry.utils.randomID(16),
    name: localize("PF2EAM.Template.blankName"),
    description: "",
    version: 1,
    houseRule: true,
    phases: [blankPhase("work")],
  };
}

export class TemplateEditorApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static override DEFAULT_OPTIONS = {
    id: `${MODULE_ID}-template-editor`,
    classes: [MODULE_ID, "pf2eam-template-editor"],
    tag: "div",
    window: { title: "PF2EAM.Template.editorTitle", icon: "fa-solid fa-hammer", resizable: true },
    position: { width: 780, height: 720 },
    actions: {
      addPhase: TemplateEditorApp.#onAddPhase,
      removePhase: TemplateEditorApp.#onRemovePhase,
      movePhase: TemplateEditorApp.#onMovePhase,
      addRow: TemplateEditorApp.#onAddRow,
      removeRow: TemplateEditorApp.#onRemoveRow,
      save: TemplateEditorApp.#onSave,
      cancel: TemplateEditorApp.#onCancel,
    },
  };

  static override PARTS = {
    main: { template: TEMPLATES.templateEditor, scrollable: [".pf2eam-editor-body"] },
  };

  readonly #controller: ActivityController;
  #draft: ProjectTemplate;
  /** The stored version when editing; null for a new template. */
  readonly #storedVersion: number | null;
  #problems: string[] = [];

  constructor(controller: ActivityController, template: ProjectTemplate | null) {
    super();
    this.#controller = controller;
    this.#draft = template ? structuredClone(template) : blankTemplate();
    this.#storedVersion = template?.version ?? null;
  }

  static open(controller: ActivityController, templateId: string | null): Promise<unknown> {
    const stored = templateId ? controller.snapshot().load.state.projectTemplates[templateId] : undefined;
    if (templateId && !stored) throw new DomainError("unknown-template");
    return new TemplateEditorApp(controller, stored ?? null).render({ force: true });
  }

  /* ---------------------------------------- Rendering ---------------------------------------- */

  protected override async _prepareContext(_options: object): Promise<object> {
    const t = this.#draft;
    const SKILLS = skillList();
    const phases = t.phases.map((phase, index) => {
      const others = t.phases.filter((p) => p.id !== phase.id);
      const extraSkills = phase.skills.filter((s) => !SKILLS.includes(s));
      const dc = phase.dc;
      return {
        index,
        number: index + 1,
        canRemove: t.phases.length > 1,
        id: phase.id,
        name: phase.name,
        description: phase.description,
        first: index === 0,
        last: index === t.phases.length - 1,
        dependsOn: others.map((p) => ({ id: p.id, name: p.name, checked: phase.dependsOn.includes(p.id) })),
        skills: SKILLS.map((slug) => ({ slug, label: localize(`PF2EAM.Template.skill.${slug}`), checked: phase.skills.includes(slug) })),
        otherSkills: extraSkills.join(", "),
        dcType: dc.type,
        dcIsFixed: dc.type === "fixed",
        dcIsLevel: dc.type === "level",
        dcValue: dc.type === "fixed" ? dc.value : 15,
        dcLevel: dc.type === "level" ? dc.level : 1,
        adjustments: PROJECT_DC_ADJUSTMENTS.map((a) => ({ value: a, label: localize(`PF2EAM.Project.adjustment.${a}`), selected: dc.type === "level" && dc.adjustment === a })),
        workDays: phase.workDays,
        checkEvery: phase.checkEvery,
        work: DEGREES.map((d) => ({ degree: d, label: localize(`PF2EAM.Degree.${d}`), value: phase.workByDegree[d] })),
        requiredContributors: phase.requiredContributors,
        maxWorkers: phase.maxWorkers ?? "",
        materials: phase.materials.map((m, i) => ({
          i,
          isCurrency: m.type === "currency",
          isItem: m.type === "item",
          isNote: m.type === "note",
          money: m.type === "currency" ? moneyRow(m.copper) : [],
          name: m.type === "item" ? m.name : "",
          slug: m.type === "item" ? m.slug : "",
          quantity: m.type === "item" ? m.quantity : 1,
          text: m.type === "note" ? m.text : "",
        })),
        requirements: phase.requirements.map((r, i) => ({
          i,
          type: r.type,
          isSkill: r.type === "skill-rank",
          isLevel: r.type === "level",
          isFeat: r.type === "feat",
          isItem: r.type === "item",
          skillOptions: [
            { value: "used", label: localize("PF2EAM.Template.skillUsed"), selected: r.type === "skill-rank" && r.skill === "used" },
            ...SKILLS.map((s) => ({ value: s, label: localize(`PF2EAM.Template.skill.${s}`), selected: r.type === "skill-rank" && r.skill === s })),
          ],
          rankOptions: RANKS.map((rank) => ({ value: rank, label: localize(`PF2EAM.Template.rank.${rank}`), selected: r.type === "skill-rank" && r.rank === rank })),
          min: r.type === "level" ? r.min : 1,
          name: r.type === "feat" || r.type === "item" ? r.name : "",
          slug: r.type === "feat" || r.type === "item" ? r.slug : "",
        })),
        rewards: phase.rewards.map((r, i) => ({
          i,
          isCurrency: r.type === "currency",
          isItem: r.type === "item",
          isNote: r.type === "note",
          money: r.type === "currency" ? moneyRow(r.copper) : [],
          itemUuid: r.type === "item" ? r.itemUuid : "",
          itemName: r.type === "item" ? this.#itemName(r.itemUuid) : "",
          quantity: r.type === "item" ? r.quantity : 1,
          text: r.type === "note" ? r.text : "",
        })),
      };
    });
    return {
      name: t.name,
      description: t.description,
      versionLabel: localize("PF2EAM.Template.versionLabel", { version: this.#storedVersion === null ? 1 : this.#storedVersion + 1 }),
      phases,
      addMoneyLabel: localize(currency() === "credits" ? "PF2EAM.Template.addCredits" : "PF2EAM.Template.addCoins"),
      problems: this.#problems,
      hasProblems: this.#problems.length > 0,
    };
  }

  #itemName(uuid: string): string {
    try {
      return (fromUuidSync(uuid, { strict: false }) as { name?: string } | null)?.name ?? uuid;
    } catch {
      return uuid;
    }
  }

  protected override async _onRender(context: object, options: object): Promise<void> {
    await super._onRender(context, options);
    for (const zone of this.element.querySelectorAll<HTMLElement>("[data-drop]")) {
      zone.addEventListener("dragover", (event) => event.preventDefault());
      zone.addEventListener("drop", (event) => void this.#onDrop(event, zone));
    }
  }

  /* ---------------------------------------- Reading the form ---------------------------------------- */

  /** Reads every field into the draft. Numbers that do not parse are kept as NaN for validation to report. */
  #sync(): void {
    const root = this.element;
    const value = (selector: string, scope: ParentNode = root) => scope.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(selector)?.value ?? "";
    const num = (selector: string, scope: ParentNode = root) => {
      const raw = value(selector, scope).trim();
      return raw === "" ? 0 : Number(raw);
    };
    // Unparsable money stays NaN, so validation reports it rather than saving 0.
    const coins = (scope: ParentNode) => {
      const fields = Object.fromEntries(moneyFieldNames().map((f) => [f, num(`[data-f=${f}]`, scope)]));
      return Object.values(fields).some((v) => !Number.isFinite(v)) ? Number.NaN : moneyFromFields(fields);
    };
    this.#draft.name = value("[name=templateName]");
    this.#draft.description = value("[name=templateDescription]");
    this.#draft.phases = [...root.querySelectorAll<HTMLElement>("[data-phase]")].map((card, index) => {
      const old = this.#draft.phases[index]!;
      const dcType = value("[data-f=dcType]", card);
      const dc: ProjectDc =
        dcType === "fixed"
          ? { type: "fixed", value: num("[data-f=dcValue]", card) }
          : dcType === "level"
            ? { type: "level", level: num("[data-f=dcLevel]", card), adjustment: value("[data-f=dcAdjustment]", card) as ProjectDcAdjustment }
            : { type: "gm" };
      const others = value("[data-f=otherSkills]", card)
        .split(",")
        .map((s) => slugify(s.trim()))
        .filter(Boolean);
      const checked = [...card.querySelectorAll<HTMLInputElement>("[data-f=skill]:checked")].map((i) => i.value);
      const materials = [...card.querySelectorAll<HTMLElement>("[data-material]")].map((row): ProjectMaterial => {
        const kind = row.dataset.kind;
        if (kind === "currency") return { type: "currency", copper: coins(row) };
        if (kind === "item") return { type: "item", slug: value("[data-f=slug]", row), name: value("[data-f=name]", row), quantity: num("[data-f=quantity]", row) };
        return { type: "note", text: value("[data-f=text]", row) };
      });
      const requirements = [...card.querySelectorAll<HTMLElement>("[data-requirement]")].map((row): ProjectRequirement => {
        const kind = row.dataset.kind;
        if (kind === "skill-rank") return { type: "skill-rank", skill: value("[data-f=skill]", row), rank: num("[data-f=rank]", row) as 1 | 2 | 3 | 4 };
        if (kind === "level") return { type: "level", min: num("[data-f=min]", row) };
        return { type: kind === "feat" ? "feat" : "item", slug: value("[data-f=slug]", row), name: value("[data-f=name]", row) };
      });
      const rewards = [...card.querySelectorAll<HTMLElement>("[data-reward]")].map((row): ProjectEntry => {
        const kind = row.dataset.kind;
        if (kind === "currency") return { type: "currency", copper: coins(row) };
        if (kind === "item") return { type: "item", itemUuid: value("[data-f=itemUuid]", row), quantity: num("[data-f=quantity]", row) };
        return { type: "note", text: value("[data-f=text]", row) };
      });
      const maxRaw = value("[data-f=maxWorkers]", card).trim();
      const phase: ProjectPhase = {
        id: old.id,
        name: value("[data-f=name]", card.querySelector("[data-phase-fields]") ?? card),
        description: value("[data-f=description]", card),
        dependsOn: [...card.querySelectorAll<HTMLInputElement>("[data-f=dependsOn]:checked")].map((i) => i.value),
        skills: [...new Set([...checked, ...others])],
        dc,
        workDays: num("[data-f=workDays]", card),
        checkEvery: num("[data-f=checkEvery]", card),
        workByDegree: [num("[data-f=work0]", card), num("[data-f=work1]", card), num("[data-f=work2]", card), num("[data-f=work3]", card)],
        materials,
        requirements,
        rewards,
        requiredContributors: num("[data-f=requiredContributors]", card),
      };
      if (maxRaw !== "") phase.maxWorkers = Number(maxRaw);
      return phase;
    });
  }

  #phaseIndex(target: HTMLElement): number {
    const index = Number(target.closest<HTMLElement>("[data-phase]")?.dataset.phase);
    if (!Number.isInteger(index) || !this.#draft.phases[index]) throw new DomainError("unknown-phase");
    return index;
  }

  /* ---------------------------------------- Drag and drop ---------------------------------------- */

  async #onDrop(event: DragEvent, zone: HTMLElement): Promise<void> {
    event.preventDefault();
    try {
      const data = JSON.parse(event.dataTransfer?.getData("text/plain") ?? "{}") as { type?: string; uuid?: string };
      if (data.type !== "Item" || typeof data.uuid !== "string") return;
      const item = (await fromUuid(data.uuid)) as { name?: string; slug?: string | null; type?: string; uuid?: string } | null;
      if (!item?.name) return;
      this.#sync();
      const phase = this.#draft.phases[this.#phaseIndex(zone)]!;
      const slug = item.slug || slugify(item.name);
      const name = item.name;
      switch (zone.dataset.drop) {
        case "materials": {
          const existing = phase.materials.find((m): m is Extract<ProjectMaterial, { type: "item" }> => m.type === "item" && m.slug === slug);
          if (existing) existing.quantity += 1;
          else phase.materials.push({ type: "item", slug, name, quantity: 1 });
          break;
        }
        case "requirements":
          phase.requirements.push(item.type === "feat" ? { type: "feat", slug, name } : { type: "item", slug, name });
          break;
        case "rewards":
          phase.rewards.push({ type: "item", itemUuid: item.uuid ?? data.uuid, quantity: 1 });
          break;
      }
      void this.render();
    } catch (error) {
      logError("Could not read the dropped item.", error);
    }
  }

  /* ---------------------------------------- Actions ---------------------------------------- */

  static #onAddPhase(this: TemplateEditorApp): void {
    this.#sync();
    const ids = new Set(this.#draft.phases.map((p) => p.id));
    let n = this.#draft.phases.length + 1;
    while (ids.has(`phase-${n}`)) n += 1;
    const phase = blankPhase(`phase-${n}`);
    const last = this.#draft.phases.at(-1);
    if (last) phase.dependsOn = [last.id];
    this.#draft.phases.push(phase);
    void this.render();
  }

  static #onRemovePhase(this: TemplateEditorApp, _event: PointerEvent, target: HTMLElement): void {
    this.#sync();
    if (this.#draft.phases.length <= 1) return;
    const [removed] = this.#draft.phases.splice(this.#phaseIndex(target), 1);
    for (const phase of this.#draft.phases) phase.dependsOn = phase.dependsOn.filter((id) => id !== removed?.id);
    void this.render();
  }

  static #onMovePhase(this: TemplateEditorApp, _event: PointerEvent, target: HTMLElement): void {
    this.#sync();
    const index = this.#phaseIndex(target);
    const to = index + (target.dataset.direction === "up" ? -1 : 1);
    if (to < 0 || to >= this.#draft.phases.length) return;
    const [phase] = this.#draft.phases.splice(index, 1);
    this.#draft.phases.splice(to, 0, phase!);
    void this.render();
  }

  static #onAddRow(this: TemplateEditorApp, _event: PointerEvent, target: HTMLElement): void {
    this.#sync();
    const phase = this.#draft.phases[this.#phaseIndex(target)]!;
    const kind = target.dataset.kind;
    switch (target.dataset.list) {
      case "materials":
        if (kind === "currency") phase.materials.push({ type: "currency", copper: 100 });
        else phase.materials.push({ type: "note", text: localize("PF2EAM.Template.noteDefault") });
        break;
      case "requirements":
        if (kind === "level") phase.requirements.push({ type: "level", min: 1 });
        else phase.requirements.push({ type: "skill-rank", skill: "used", rank: 1 });
        break;
      case "rewards":
        if (kind === "currency") phase.rewards.push({ type: "currency", copper: 100 });
        else phase.rewards.push({ type: "note", text: localize("PF2EAM.Template.noteDefault") });
        break;
    }
    void this.render();
  }

  static #onRemoveRow(this: TemplateEditorApp, _event: PointerEvent, target: HTMLElement): void {
    this.#sync();
    const phase = this.#draft.phases[this.#phaseIndex(target)]!;
    const index = Number(target.dataset.index);
    const list = target.dataset.list as "materials" | "requirements" | "rewards";
    if (Number.isInteger(index) && Array.isArray(phase[list])) (phase[list] as unknown[]).splice(index, 1);
    void this.render();
  }

  static async #onSave(this: TemplateEditorApp): Promise<void> {
    this.#sync();
    const candidate = { ...this.#draft, version: this.#storedVersion === null ? 1 : this.#storedVersion + 1 };
    const check = validateTemplate(candidate);
    if (!check.ok) {
      this.#problems = check.problems.slice(0, 30);
      void this.render();
      return;
    }
    try {
      await this.#controller.saveTemplate(check.template);
      notify("info", "PF2EAM.Template.saved");
      await this.close();
    } catch (error) {
      this.#problems = [error instanceof Error ? error.message : String(error)];
      void this.render();
    }
  }

  static #onCancel(this: TemplateEditorApp): void {
    void this.close();
  }
}
