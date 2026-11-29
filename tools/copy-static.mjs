// Copies the files Foundry loads directly (manifest, templates, styles, localization, sounds) into dist/.
// Run after `vite build`, which writes dist/scripts/main.js.
import { cpSync, existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");

if (!existsSync(join(dist, "scripts", "main.js"))) {
  console.error("dist/scripts/main.js is missing. Run `vite build` first.");
  process.exit(1);
}

for (const entry of ["module.json", "templates", "styles", "lang", "sounds", "LICENSE", "NOTICES.md"]) {
  cpSync(join(root, entry), join(dist, entry), { recursive: true });
}

// Every path the manifest names must exist in the output.
const manifest = JSON.parse(readFileSync(join(dist, "module.json"), "utf8"));
const referenced = [
  ...(manifest.esmodules ?? []),
  ...(manifest.styles ?? []).map((style) => (typeof style === "string" ? style : style.src)),
  ...(manifest.languages ?? []).map((language) => language.path),
];
if (typeof manifest.license === "string" && !/^https?:/.test(manifest.license)) referenced.push(manifest.license);
const missing = referenced.filter((path) => !existsSync(join(dist, path)));
if (missing.length > 0) {
  console.error(`module.json references files missing from dist/: ${missing.join(", ")}`);
  process.exit(1);
}
console.log(`dist/ ready: ${referenced.length} manifest paths present.`);
