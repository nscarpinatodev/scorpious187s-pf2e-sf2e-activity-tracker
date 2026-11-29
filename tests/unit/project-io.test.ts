import { describe, expect, it } from "vitest";
import { exportTemplates, importTemplates, MAX_IMPORT_BYTES, TEMPLATE_EXPORT_FORMAT } from "../../src/domain/project-io.ts";
import type { ProjectTemplate } from "../../src/domain/projects.ts";
import { DomainError } from "../../src/domain/types.ts";
import { EXAMPLE_PROJECT_TEMPLATES } from "../../src/rules/project-templates.ts";

const NONE: ReadonlySet<string> = new Set();

function envelope(templates: unknown, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ format: TEMPLATE_EXPORT_FORMAT, version: 1, templates, ...extra });
}

function problems(result: ReturnType<typeof importTemplates>): string[] {
  return result.ok ? [] : result.problems;
}

describe("project template import and export", () => {
  it("round-trips: export then import equals the original", () => {
    const json = exportTemplates(EXAMPLE_PROJECT_TEMPLATES);
    const result = importTemplates(json, NONE);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.templates).toEqual(EXAMPLE_PROJECT_TEMPLATES);
      expect(result.renamedIds).toEqual({});
    }
  });

  it("refuses to export an invalid template", () => {
    const bad = { ...EXAMPLE_PROJECT_TEMPLATES[0]!, phases: [] } as ProjectTemplate;
    expect(() => exportTemplates([bad])).toThrow(DomainError);
  });

  it("rejects invalid JSON", () => {
    expect(problems(importTemplates("{ not json", NONE))).toEqual(["root: invalid-json"]);
    expect(problems(importTemplates("", NONE))).toEqual(["root: invalid-json"]);
  });

  it("rejects the wrong format, version or shape", () => {
    expect(problems(importTemplates(envelope([], { format: "something-else" }), NONE))).toEqual(["root.format: wrong-format"]);
    expect(problems(importTemplates(envelope([], { version: 2 }), NONE))).toEqual(["root.version: unsupported-version"]);
    expect(problems(importTemplates(envelope({ 0: EXAMPLE_PROJECT_TEMPLATES[0] }), NONE))).toEqual(["root.templates: expected-array"]);
    expect(problems(importTemplates(envelope([], { extra: true }), NONE))).toEqual(["root.extra: unknown-key"]);
    expect(problems(importTemplates("[]", NONE))).toEqual(["root: expected-object"]);
    expect(problems(importTemplates(envelope(Array.from({ length: 201 }, () => ({}))), NONE))).toEqual(["root.templates: too-many"]);
  });

  it("rejects the whole batch when one template is bad", () => {
    const [first, second] = EXAMPLE_PROJECT_TEMPLATES;
    const broken = { ...second!, phases: [{ ...second!.phases[0]!, dependsOn: [second!.phases[0]!.id] }] };
    const result = importTemplates(envelope([first, broken]), NONE);
    expect(result.ok).toBe(false);
    expect(problems(result)).toEqual(["templates[1].template.phases[0].dependsOn: cycle"]);
    expect("templates" in result).toBe(false);
  });

  it("rejects executable-looking and unknown material types", () => {
    const base = EXAMPLE_PROJECT_TEMPLATES[3]!;
    const evil = { ...base, phases: [{ ...base.phases[0]!, materials: [{ type: "macro", command: "game.world.delete()" }] }] };
    expect(problems(importTemplates(envelope([evil]), NONE))).toEqual(["templates[0].template.phases[0].materials[0].type: unknown-type"]);
  });

  it("rejects prototype-pollution keys anywhere", () => {
    const json = exportTemplates([EXAMPLE_PROJECT_TEMPLATES[0]!]);
    const proto = json.replace('"schema": 2', '"__proto__": { "polluted": true }, "schema": 2');
    expect(problems(importTemplates(proto, NONE))).toEqual(["root.templates[0].__proto__: forbidden-key"]);
    const ctor = json.replace('"type": "level"', '"constructor": { "prototype": {} }, "type": "level"');
    expect(problems(importTemplates(ctor, NONE))).toEqual(["root.templates[0].phases[0].dc.constructor: forbidden-key"]);
    expect(problems(importTemplates('{"__proto__": {}}', NONE))).toEqual(["root.__proto__: forbidden-key"]);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("rejects deeply nested input", () => {
    const deep = "[".repeat(40) + "]".repeat(40);
    const result = problems(importTemplates(envelope([], { extra: "x" }).replace('"x"', deep), NONE));
    expect(result).toHaveLength(1);
    expect(result[0]).toMatch(/^root\.extra(\[0\])+: too-deep$/);
  });

  it("reports an ID collision without overwriting", () => {
    const json = exportTemplates(EXAMPLE_PROJECT_TEMPLATES);
    const existing = new Set([EXAMPLE_PROJECT_TEMPLATES[1]!.id]);
    expect(problems(importTemplates(json, existing))).toEqual(["templates[1].id: id-collision"]);
  });

  it("renames colliding IDs only when the caller supplies new IDs", () => {
    const json = exportTemplates(EXAMPLE_PROJECT_TEMPLATES);
    const existing = new Set([EXAMPLE_PROJECT_TEMPLATES[1]!.id]);
    const result = importTemplates(json, existing, { newId: () => "RENAMED000000001" });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.renamedIds).toEqual({ [EXAMPLE_PROJECT_TEMPLATES[1]!.id]: "RENAMED000000001" });
      expect(result.templates[1]!.id).toBe("RENAMED000000001");
    }
    expect(problems(importTemplates(json, existing, { newId: () => "bad" }))).toEqual(["templates[1].id: rename-failed"]);
  });

  it("rejects an ID repeated within one file", () => {
    const t = EXAMPLE_PROJECT_TEMPLATES[0]!;
    expect(problems(importTemplates(envelope([t, t]), NONE))).toEqual(["templates[1].id: duplicate-id"]);
  });

  it("rejects input over 1 MB before parsing", () => {
    const big = envelope([], { pad: "x".repeat(MAX_IMPORT_BYTES) });
    expect(problems(importTemplates(big, NONE))).toEqual(["root: too-large"]);
    // Multi-byte characters count in UTF-8 bytes, not string length.
    const wide = envelope([], { pad: "é".repeat(Math.ceil(MAX_IMPORT_BYTES / 2) + 10) });
    expect(wide.length).toBeLessThan(MAX_IMPORT_BYTES);
    expect(problems(importTemplates(wide, NONE))).toEqual(["root: too-large"]);
  });
});
