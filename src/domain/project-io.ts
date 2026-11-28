import { assertTemplate, validateTemplate, type ProjectTemplate } from "./projects.ts";
import { isId, isPlainObject } from "./validation.ts";

/**
 * Safe JSON export and import of project templates. Import is all-or-nothing: either every template
 * in the file is valid and returned, or none is and the problems are listed. Nothing is written
 * here; the caller stores the returned templates in one write.
 */

export const TEMPLATE_EXPORT_FORMAT = "pf2e-activity-manager.project-templates";
export const TEMPLATE_EXPORT_VERSION = 1;
/** Largest accepted import, in UTF-8 bytes. Checked before parsing. */
export const MAX_IMPORT_BYTES = 1_048_576;
export const MAX_IMPORT_TEMPLATES = 200;
/** Deepest nesting a valid template file can need, with headroom. */
const MAX_DEPTH = 16;
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);
const ENVELOPE_KEYS: ReadonlySet<string> = new Set(["format", "version", "templates"]);

export type ImportResult =
  | { ok: true; templates: ProjectTemplate[]; renamedIds: Record<string, string> }
  | { ok: false; problems: string[] };

export interface ImportOptions {
  /**
   * When given, a template whose ID collides with an existing one gets a fresh ID from this
   * function instead of failing with `id-collision`. The rename is reported in `renamedIds`.
   * Existing templates are never overwritten. An ID repeated within one file is always an error.
   */
  newId?: () => string;
}

/** Serializes templates for export. Every template is revalidated so the file is always importable. */
export function exportTemplates(templates: readonly ProjectTemplate[]): string {
  const valid = templates.map((t) => assertTemplate(t));
  return JSON.stringify({ format: TEMPLATE_EXPORT_FORMAT, version: TEMPLATE_EXPORT_VERSION, templates: valid }, null, 2);
}

function utf8Length(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** Iteratively scans parsed JSON for prototype-pollution keys and excessive nesting. */
function scan(root: unknown): string[] {
  const problems: string[] = [];
  const stack: { value: unknown; path: string; depth: number }[] = [{ value: root, path: "root", depth: 0 }];
  while (stack.length > 0) {
    const { value, path, depth } = stack.pop()!;
    if (typeof value !== "object" || value === null) continue;
    if (depth > MAX_DEPTH) {
      problems.push(`${path}: too-deep`);
      continue;
    }
    if (Array.isArray(value)) {
      value.forEach((item, i) => stack.push({ value: item, path: `${path}[${i}]`, depth: depth + 1 }));
      continue;
    }
    for (const key of Object.keys(value)) {
      if (FORBIDDEN_KEYS.has(key)) {
        problems.push(`${path}.${key}: forbidden-key`);
        continue;
      }
      stack.push({ value: (value as Record<string, unknown>)[key], path: `${path}.${key}`, depth: depth + 1 });
    }
  }
  return problems;
}

/**
 * Parses and validates an exported template file. `existingIds` are the template IDs already in
 * the world. Returns every template or none.
 */
export function importTemplates(json: string, existingIds: ReadonlySet<string>, options: ImportOptions = {}): ImportResult {
  if (typeof json !== "string") return { ok: false, problems: ["root: expected-string"] };
  // Each UTF-16 code unit is at least one UTF-8 byte, so a long string can be rejected without encoding it.
  if (json.length > MAX_IMPORT_BYTES || utf8Length(json) > MAX_IMPORT_BYTES) return { ok: false, problems: ["root: too-large"] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return { ok: false, problems: ["root: invalid-json"] };
  }
  const pollution = scan(parsed);
  if (pollution.length > 0) return { ok: false, problems: pollution };
  if (!isPlainObject(parsed)) return { ok: false, problems: ["root: expected-object"] };
  const problems: string[] = [];
  for (const key of Object.keys(parsed)) if (!ENVELOPE_KEYS.has(key)) problems.push(`root.${key}: unknown-key`);
  if (parsed.format !== TEMPLATE_EXPORT_FORMAT) problems.push("root.format: wrong-format");
  if (parsed.version !== TEMPLATE_EXPORT_VERSION) problems.push("root.version: unsupported-version");
  if (!Array.isArray(parsed.templates)) problems.push("root.templates: expected-array");
  else if (parsed.templates.length > MAX_IMPORT_TEMPLATES) problems.push("root.templates: too-many");
  if (problems.length > 0 || !Array.isArray(parsed.templates)) return { ok: false, problems };

  const taken = new Set(existingIds);
  /** IDs as written in the file; a repeated one is always an error. */
  const fileIds = new Set<string>();
  const templates: ProjectTemplate[] = [];
  const renamedIds: Record<string, string> = {};
  parsed.templates.forEach((raw, index) => {
    const result = validateTemplate(raw);
    if (!result.ok) {
      for (const problem of result.problems) problems.push(`templates[${index}].${problem}`);
      return;
    }
    let template = result.template;
    if (fileIds.has(template.id)) {
      problems.push(`templates[${index}].id: duplicate-id`);
      return;
    }
    fileIds.add(template.id);
    if (taken.has(template.id)) {
      const fresh = options.newId?.();
      if (fresh === undefined) {
        problems.push(`templates[${index}].id: id-collision`);
        return;
      }
      if (!isId(fresh) || taken.has(fresh) || fileIds.has(fresh)) {
        problems.push(`templates[${index}].id: rename-failed`);
        return;
      }
      renamedIds[template.id] = fresh;
      template = { ...template, id: fresh };
    }
    taken.add(template.id);
    templates.push(template);
  });
  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, templates, renamedIds };
}
