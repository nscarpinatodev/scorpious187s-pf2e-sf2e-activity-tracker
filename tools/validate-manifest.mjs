// Validates module.json against the REAL Foundry VTT manifest schema, by loading the
// `BaseModule` data model from a local Foundry installation and constructing it in strict mode.
//
// This is not a mock: it runs Foundry's own schema code (common/packages/base-module.mjs).
// It only needs read access to the installation; it does not start Foundry or touch any world.
//
// Usage:
//   node tools/validate-manifest.mjs [path-to-foundry-app-dir]
// or set FOUNDRY_APP_DIR. The directory is the one containing `common/` and `client/`,
// e.g. "C:/Program Files/Foundry Virtual Tabletop/resources/app".
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const appDir = process.argv[2] ?? process.env.FOUNDRY_APP_DIR;

if (!appDir) {
  console.error("No Foundry app directory given. Pass it as an argument or set FOUNDRY_APP_DIR.");
  process.exit(2);
}
const schemaFile = join(appDir, "common", "packages", "base-module.mjs");
if (!existsSync(schemaFile)) {
  console.error(`Not a Foundry app directory (missing ${schemaFile}).`);
  process.exit(2);
}

const release = JSON.parse(readFileSync(join(appDir, "package.json"), "utf8")).release;
const manifest = JSON.parse(readFileSync(join(root, "module.json"), "utf8"));

// Load Foundry's own isomorphic "common" bundle (the same entry point its server uses) and expose
// it the way that code expects to find itself at runtime.
const common = await import(pathToFileURL(join(appDir, "common", "server.mjs")).href);
globalThis.foundry ??= common;
globalThis.CONST ??= common.CONST;
globalThis.logger ??= console;
// The schema tests the manifest's compatibility range against the running release.
globalThis.release ??= new common.config.ReleaseData(release);
const BaseModule = common.packages.BaseModule;
const clone = (value) => JSON.parse(JSON.stringify(value));

try {
  const module = new BaseModule(clone(manifest), { strict: true });
  const source = module.toObject();
  const codes = common.CONST.PACKAGE_AVAILABILITY_CODES;
  const code = BaseModule.testAvailability(source);
  const availability = Object.keys(codes).find((key) => codes[key] === code) ?? String(code);
  console.log(`module.json is valid against the Foundry ${release.generation}.${release.build} BaseModule schema.`);
  console.log(
    JSON.stringify(
      {
        id: source.id,
        version: source.version,
        availabilityOnThisRelease: availability,
        compatibility: source.compatibility,
        systems: source.relationships?.systems,
        esmodules: source.esmodules,
        styles: source.styles,
        languages: source.languages,
      },
      null,
      2,
    ),
  );
} catch (error) {
  console.error(`module.json FAILED validation against Foundry ${release.generation}.${release.build}:`);
  console.error(error?.message ?? error);
  process.exit(1);
}
