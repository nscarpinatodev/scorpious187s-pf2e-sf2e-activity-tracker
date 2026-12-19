import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { MODULE_ID, SUPPORTED_SYSTEMS, TEMPLATES } from "../../src/constants.ts";
import { ACTIVITY_KINDS, ACTIVITY_MODES, ASSIGNMENT_STATUSES, AUTOMATION_LEVELS, HISTORY_KINDS, RESOLUTION_VARIANTS, SECRECY_POLICIES } from "../../src/domain/types.ts";
import { builtinActivities } from "../../src/rules/builtin.ts";
import { LAUNCH_MACRO_COMMAND } from "../../src/ui/launcher.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (path: string): string => readFileSync(join(root, path), "utf8");

function walk(dir: string): string[] {
  return readdirSync(join(root, dir)).flatMap((name) => {
    const path = `${dir}/${name}`;
    return statSync(join(root, path)).isDirectory() ? walk(path) : [path];
  });
}

const manifest = JSON.parse(read("module.json")) as {
  id: string;
  version: string;
  compatibility: Record<string, string>;
  relationships: {
    systems: { id: string; type: string; compatibility?: Record<string, string> }[];
    requires?: { id: string; type: string; manifest?: string; compatibility?: Record<string, string> }[];
  };
  esmodules: string[];
  styles: string[];
  languages: { lang: string; path: string }[];
  [key: string]: unknown;
};
const lang = JSON.parse(read("lang/en.json")) as Record<string, unknown>;

function hasKey(key: string): boolean {
  let node: unknown = lang;
  for (const part of key.split(".")) {
    if (typeof node !== "object" || node === null || !(part in node)) return false;
    node = (node as Record<string, unknown>)[part];
  }
  return typeof node === "string" && node.length > 0;
}

describe("module.json (A1, F1)", () => {
  it("uses the package ID the code uses", () => {
    expect(manifest.id).toBe(MODULE_ID);
    expect(manifest.id).toBe("pf2e-activity-manager");
  });

  it("targets Foundry v14 and exactly the supported systems, each with its own audited minimum", () => {
    expect(manifest.compatibility.minimum).toBe("14");
    expect(manifest.compatibility.maximum).toBe("14");
    expect(manifest.relationships.systems.map((s) => s.id).sort()).toEqual(Object.keys(SUPPORTED_SYSTEMS).sort());
    for (const system of manifest.relationships.systems) {
      expect(system.type).toBe("system");
      expect(system.compatibility?.minimum).toBe(SUPPORTED_SYSTEMS[system.id as keyof typeof SUPPORTED_SYSTEMS].auditedVersion);
    }
  });

  it("claims verification only where runtime QA was recorded, and uses the owner's chosen URLs", () => {
    // Verified only for what docs/MANUAL-QA.md records: Foundry 14.371 with pf2e 8.7.2 (Runs 1–10)
    // and sf2e 1.7.2 (Run 11, track only).
    expect(manifest.compatibility.verified).toBe("14.371");
    const verified = Object.fromEntries(manifest.relationships.systems.map((s) => [s.id, s.compatibility?.verified]));
    expect(verified).toEqual({ pf2e: "8.7.2", sf2e: "1.7.2" });
    // Owner decisions (docs/RELEASE-CHECKLIST.md): GitHub releases on the project repository.
    const repo = "https://github.com/nscarpinatodev/scorpious187s-pf2e-sf2e-activity-tracker";
    expect(manifest.url).toBe(repo);
    expect(manifest.manifest).toBe(`${repo}/releases/latest/download/module.json`);
    // The download must name this exact version, or Foundry would install a different build.
    expect(manifest.download).toBe(`${repo}/releases/download/v${manifest.version as string}/module.zip`);
    expect(manifest.license).toBe("LICENSE");
    expect(existsSync(join(root, "LICENSE"))).toBe(true);
    expect(existsSync(join(root, "NOTICES.md"))).toBe(true);
    expect(manifest.authors).toEqual([{ name: "Scorpious187", discord: "scorpious187" }]);
  });

  it("depends on no module but the family library", () => {
    // Owner decision: scorpious187s-lib is required because it runs the update notifier, which
    // only checks modules loaded alongside it. No code in src/ calls it.
    expect(manifest.relationships.requires ?? []).toEqual([
      {
        id: "scorpious187s-lib",
        type: "module",
        manifest: "https://github.com/nscarpinatodev/scorpious187s-lib/releases/latest/download/module.json",
        compatibility: { minimum: "0.3.0" },
      },
    ]);
  });

  it("references only files that exist", () => {
    for (const style of manifest.styles) expect(existsSync(join(root, style)), style).toBe(true);
    for (const language of manifest.languages) expect(existsSync(join(root, language.path)), language.path).toBe(true);
    // The script path is produced by the build; its source entry point must exist.
    expect(manifest.esmodules).toEqual(["scripts/main.js"]);
    expect(existsSync(join(root, "src/main.ts"))).toBe(true);
  });

  it("template paths in code point at real files under this module's folder", () => {
    for (const path of Object.values(TEMPLATES)) {
      expect(path.startsWith(`modules/${MODULE_ID}/`)).toBe(true);
      expect(existsSync(join(root, path.slice(`modules/${MODULE_ID}/`.length))), path).toBe(true);
    }
  });

  it("launch macro uses only the public API", () => {
    expect(LAUNCH_MACRO_COMMAND).toBe('game.modules.get("pf2e-activity-manager")?.api?.open();');
  });
});

describe("localization coverage (A3)", () => {
  const sources = [...walk("src"), ...walk("templates")].filter((path) => /\.(ts|hbs)$/.test(path));
  const text = sources.map(read).join("\n");

  it("every literal key used in code and templates exists in en.json", () => {
    const literal = new Set([...text.matchAll(/["'`](PF2EAM\.[A-Za-z0-9_.-]+)["'`]/g)].map((m) => m[1]!));
    // Keys ending in a dot are prefixes completed at runtime; they are checked below.
    const complete = [...literal].filter((key) => !key.endsWith("."));
    expect(complete.length).toBeGreaterThan(80);
    const missing = complete.filter((key) => !hasKey(key));
    expect(missing).toEqual([]);
  });

  it("every dynamically built key has an entry for each possible value", () => {
    const expected: string[] = [
      ...ACTIVITY_MODES.flatMap((v) => [`PF2EAM.Mode.${v}`, `PF2EAM.Tab.${v}`, `PF2EAM.Hint.${v}`]),
      ...ACTIVITY_KINDS.map((v) => `PF2EAM.Kind.${v}`),
      ...ASSIGNMENT_STATUSES.map((v) => `PF2EAM.Status.${v}`),
      ...AUTOMATION_LEVELS.map((v) => `PF2EAM.Automation.${v}`),
      ...RESOLUTION_VARIANTS.map((v) => `PF2EAM.Resolution.${v}`),
      ...SECRECY_POLICIES.map((v) => `PF2EAM.Secrecy.${v}`),
      ...HISTORY_KINDS.map((v) => `PF2EAM.History.${v}`),
      ...["in-sync", "differs", "native-only", "none", "unsupported", "listed"].map((v) => `PF2EAM.Native.${v}`),
      ...["malformed", "unexpected-field", "unsupported-schema", "malformed-number", "unknown-activity", "mode-mismatch", "not-a-member", "stale", "duplicate", "declined"].map(
        (v) => `PF2EAM.Rejection.${v}`,
      ),
      ...(["pf2e", "sf2e"] as const).flatMap((system) => builtinActivities(system).flatMap((d) => [d.labelKey, ...d.prerequisiteKeys])),
    ];
    expect(expected.filter((key) => !hasKey(key))).toEqual([]);
  });

  it("every error code thrown by the module has a message or falls back to the generic one", () => {
    const codes = new Set([...text.matchAll(/new DomainError\(\s*["'`]([a-z-]+)["'`]/g)].map((m) => m[1]!));
    expect(codes.size).toBeGreaterThan(10);
    expect(hasKey("PF2EAM.Error.generic")).toBe(true);
    // These are shown to users in normal operation and must have specific wording.
    for (const code of ["not-permitted", "stale-revision", "invalid-transition", "not-a-member", "unknown-roster", "unknown-assignment", "missing-proposal"]) {
      expect(codes.has(code), code).toBe(true);
      expect(hasKey(`PF2EAM.Error.${code}`), code).toBe(true);
    }
  });

  it("templates contain no hard-coded English outside localization", () => {
    for (const path of walk("templates")) {
      const stripped = read(path)
        .replace(/\{\{!--[\s\S]*?--\}\}/g, "")
        .replace(/\{\{[\s\S]*?\}\}/g, "")
        .replace(/<[^>]*>/g, " ");
      const words = stripped.match(/[A-Za-z]{3,}/g) ?? [];
      expect(words, path).toEqual([]);
    }
  });
});

describe("styles (A3)", () => {
  const css = read("styles/pf2e-activity-manager.css").replace(/\/\*[\s\S]*?\*\//g, "");

  it("scopes every selector to the module root", () => {
    const selectors = [...css.matchAll(/([^{}]+)\{[^{}]*\}/g)].flatMap((m) => m[1]!.split(",").map((s) => s.trim()));
    expect(selectors.length).toBeGreaterThan(40);
    const unscoped = selectors.filter((selector) => !selector.startsWith(`.${MODULE_ID}`));
    expect(unscoped).toEqual([]);
  });

  it("loads nothing remote and uses no motion", () => {
    expect(css).not.toMatch(/@import|url\(|https?:/i);
    expect(css).not.toMatch(/animation|transition|@keyframes/i);
  });

  it("uses theme variables rather than fixed colors", () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(|hsl\(/i);
  });
});

describe("no remote dependencies or unsafe constructs in shipped source", () => {
  const shipped = [...walk("src"), ...walk("templates")].map((path) => [path, read(path)] as const);

  it("references no CDN or remote font", () => {
    for (const [path, source] of shipped) {
      const withoutComments = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
      expect(withoutComments, path).not.toMatch(/https?:\/\//);
    }
  });

  it("never evaluates strings as code or injects raw HTML from data", () => {
    for (const [path, source] of shipped) {
      expect(source, path).not.toMatch(/\beval\s*\(|new Function\s*\(|\.innerHTML\s*=|insertAdjacentHTML|document\.write/);
    }
  });

  it("uses no sockets", () => {
    expect(manifest.socket).toBe(false);
    for (const [path, source] of shipped) expect(source, path).not.toMatch(/game\.socket|socket\.emit/);
  });
});
