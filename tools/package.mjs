// Zips dist/ into package/pf2e-activity-manager.zip with module.json at the archive root.
// Refuses to package anything that should never ship.
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { zipSync } from "fflate";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
const outDir = join(root, "package");

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

const files = walk(dist);
const forbidden = files.filter((file) => /node_modules|\.env|credentials|\.db$|worlds[\\/]/i.test(file));
if (forbidden.length > 0) {
  console.error(`Refusing to package forbidden files:\n${forbidden.join("\n")}`);
  process.exit(1);
}

const entries = {};
for (const file of files.sort()) {
  entries[relative(dist, file).split(sep).join("/")] = new Uint8Array(readFileSync(file));
}
if (!entries["module.json"]) {
  console.error("dist/module.json is missing. Run the build first.");
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });
const id = JSON.parse(readFileSync(join(dist, "module.json"), "utf8")).id;
const target = join(outDir, `${id}.zip`);
// Fixed timestamp so the same input produces the same archive.
writeFileSync(target, zipSync(entries, { level: 9, mtime: new Date("2000-01-01T00:00:00Z") }));
console.log(`Wrote ${relative(root, target)} (${Object.keys(entries).length} files).`);
