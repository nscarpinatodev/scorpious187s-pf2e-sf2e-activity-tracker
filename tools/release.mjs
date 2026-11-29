// Builds, checks and publishes a release of the module to GitHub.
//
//   node tools/release.mjs --dry-run   every check, and the release files in release/, nothing published
//   node tools/release.mjs             the same, then tag, push to main and publish the GitHub release
//   node tools/release.mjs --draft     publish as a draft release (private until published on GitHub)
//
// The release has two assets, matching module.json: module.zip (the module, module.json at its root)
// and module.json (what Foundry reads from the "latest" manifest URL). Nothing is published unless
// every check passes. Pushing and publishing are the last steps, in that order.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { strFromU8, unzipSync } from "fflate";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = new Set(process.argv.slice(2));
const dryRun = args.has("--dry-run");
const draft = args.has("--draft");
const releaseDir = join(root, "release");

function fail(message) {
  console.error(`\nRelease stopped: ${message}`);
  process.exit(1);
}

function step(message) {
  console.log(`\n== ${message}`);
}

/** Runs a command; returns trimmed stdout. Fails the release on a non-zero exit unless allowed. */
function run(command, commandArgs, { allowFail = false, quiet = false, env } = {}) {
  // npm is a .cmd script on Windows and needs a shell; git and gh do not.
  const shell = process.platform === "win32" && command === "npm";
  const result = spawnSync(command, commandArgs, { cwd: root, encoding: "utf8", shell, env: { ...process.env, ...env }, stdio: quiet ? "pipe" : ["ignore", "pipe", "inherit"] });
  if (result.error) fail(`${command} could not be started: ${result.error.message}`);
  if (result.status !== 0 && !allowFail) {
    if (quiet && result.stderr) console.error(result.stderr);
    if (result.stdout && !quiet) console.log(result.stdout);
    fail(`${command} ${commandArgs.join(" ")} exited with ${result.status}`);
  }
  if (!quiet && result.stdout) process.stdout.write(result.stdout);
  return { ok: result.status === 0, out: (result.stdout ?? "").trim() };
}

const readJson = (path) => JSON.parse(readFileSync(join(root, path), "utf8"));

/* ---------------------------------------- Checks ---------------------------------------- */

step("Version and manifest");
const manifest = readJson("module.json");
const pkg = readJson("package.json");
const version = manifest.version;
const tag = `v${version}`;
if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) fail(`module.json version "${version}" is not x.y.z`);
if (pkg.version !== version) fail(`package.json version ${pkg.version} differs from module.json ${version}`);
const repoUrl = manifest.url;
const repoMatch = /^https:\/\/github\.com\/([^/]+)\/([^/]+)$/.exec(repoUrl ?? "");
if (!repoMatch) fail("module.json url must be the GitHub repository URL");
const repo = `${repoMatch[1]}/${repoMatch[2]}`;
const expectedManifest = `${repoUrl}/releases/latest/download/module.json`;
const expectedDownload = `${repoUrl}/releases/download/${tag}/module.zip`;
if (manifest.manifest !== expectedManifest) fail(`manifest URL should be ${expectedManifest}`);
if (manifest.download !== expectedDownload) fail(`download URL should be ${expectedDownload}`);
for (const field of ["license", "authors", "bugs", "readme", "changelog"]) {
  if (!manifest[field] || (Array.isArray(manifest[field]) && manifest[field].length === 0)) fail(`module.json is missing ${field}`);
}
if (!existsSync(join(root, manifest.license))) fail(`license file ${manifest.license} is missing`);
console.log(`${manifest.title} ${version} → ${repo} (${tag})${dryRun ? " [dry run]" : draft ? " [draft]" : ""}`);

step("Changelog");
const changelog = readFileSync(join(root, "CHANGELOG.md"), "utf8");
const heading = new RegExp(`^## ${version.replace(/\./g, "\\.")}\\b.*$`, "m").exec(changelog);
if (!heading) fail(`CHANGELOG.md has no "## ${version}" section`);
const sectionStart = heading.index + heading[0].length;
const nextSection = changelog.slice(sectionStart).search(/^## /m);
const notes = changelog.slice(sectionStart, nextSection === -1 ? undefined : sectionStart + nextSection).trim();
if (notes.length < 40) fail("the changelog section is empty");
if (/OWNER DECISION NEEDED/.test(notes)) fail("the changelog section still has an open owner decision");
console.log(`${heading[0]} (${notes.split("\n").length} lines of notes)`);

step("Git");
const status = run("git", ["status", "--porcelain"], { quiet: true }).out;
if (status) fail(`the working tree has uncommitted changes:\n${status}`);
const head = run("git", ["rev-parse", "HEAD"], { quiet: true }).out;
const branch = run("git", ["rev-parse", "--abbrev-ref", "HEAD"], { quiet: true }).out;
if (run("git", ["rev-parse", "-q", "--verify", `refs/tags/${tag}`], { quiet: true, allowFail: true }).ok) fail(`tag ${tag} already exists locally`);
const remoteTags = run("git", ["ls-remote", "--tags", "origin", tag], { quiet: true }).out;
if (remoteTags) fail(`tag ${tag} already exists on origin`);
const remoteMain = run("git", ["ls-remote", "--heads", "origin", "main"], { quiet: true }).out.split(/\s+/)[0] ?? "";
if (remoteMain) {
  // Only move main forward: the release commit must contain what is on main now.
  const known = run("git", ["cat-file", "-e", `${remoteMain}^{commit}`], { quiet: true, allowFail: true }).ok;
  if (!known || !run("git", ["merge-base", "--is-ancestor", remoteMain, head], { quiet: true, allowFail: true }).ok) {
    fail("origin/main has commits that are not in this branch; fetch and merge them first");
  }
}
console.log(`branch ${branch} at ${head.slice(0, 7)}; origin/main ${remoteMain ? remoteMain.slice(0, 7) : "is empty"}`);

step("Lint, typecheck, tests and build (npm run check)");
run("npm", ["run", "check"]);

step("Manifest against Foundry's own schema");
if (process.env.FOUNDRY_APP_DIR) run("node", ["tools/validate-manifest.mjs"]);
else console.log("Skipped: set FOUNDRY_APP_DIR to the Foundry app folder to validate.");

step("Release files");
run("node", ["tools/package.mjs"]);
rmSync(releaseDir, { recursive: true, force: true });
mkdirSync(releaseDir, { recursive: true });
copyFileSync(join(root, "package", `${manifest.id}.zip`), join(releaseDir, "module.zip"));
copyFileSync(join(root, "dist", "module.json"), join(releaseDir, "module.json"));
writeFileSync(join(releaseDir, "notes.md"), `${notes}\n\n**Install:** in Foundry's Install Module dialog, use the manifest URL\n\`${expectedManifest}\`\n`);
// The archive must be what the manifest promises.
const entries = unzipSync(new Uint8Array(readFileSync(join(releaseDir, "module.zip"))));
if (!entries["module.json"]) fail("module.zip has no module.json at its root");
const zipped = JSON.parse(strFromU8(entries["module.json"]));
if (zipped.version !== version || zipped.download !== expectedDownload) fail("module.json inside module.zip does not match this release");
for (const path of [...zipped.esmodules, ...zipped.styles, ...zipped.languages.map((l) => l.path), zipped.license]) {
  if (!entries[path]) fail(`module.zip is missing ${path}`);
}
console.log(`release/module.zip (${Object.keys(entries).length} files), release/module.json, release/notes.md`);

if (dryRun) {
  console.log("\nDry run complete. Every check passed; nothing was tagged, pushed or published.");
  process.exit(0);
}

/* ---------------------------------------- Publish ---------------------------------------- */

step("GitHub sign-in");
run("gh", ["auth", "status"], { quiet: true });

step(`Tag ${tag} and push to origin main`);
run("git", ["tag", "-a", tag, "-m", `${manifest.title} ${version}`]);
run("git", ["push", "origin", `HEAD:refs/heads/main`]);
run("git", ["push", "origin", `refs/tags/${tag}`]);

step(`GitHub release ${tag}`);
run("gh", [
  "release", "create", tag,
  join(releaseDir, "module.zip"), join(releaseDir, "module.json"),
  "--repo", repo,
  "--title", `${manifest.title} ${version}`,
  "--notes-file", join(releaseDir, "notes.md"),
  "--verify-tag",
  ...(draft ? ["--draft"] : ["--latest"]),
]);

step("Check what Foundry will download");
if (draft) {
  console.log("Draft release: the manifest URL works once you publish it on GitHub.");
} else {
  const response = await fetch(expectedManifest, { redirect: "follow" });
  if (!response.ok) fail(`the manifest URL answered ${response.status}`);
  const published = await response.json();
  if (published.version !== version) fail(`the manifest URL serves version ${published.version}, not ${version}`);
  const zip = await fetch(published.download, { method: "HEAD", redirect: "follow" });
  if (!zip.ok) fail(`the download URL answered ${zip.status}`);
  console.log(`${expectedManifest} → ${published.version}; download OK`);
}

console.log(`\nReleased ${manifest.title} ${version}: https://github.com/${repo}/releases/tag/${tag}`);
