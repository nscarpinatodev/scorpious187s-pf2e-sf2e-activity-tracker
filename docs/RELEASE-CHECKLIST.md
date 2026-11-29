# Release checklist

Last updated: 2026-11-28. **No release has been made.** Nothing in this checklist authorizes a
push, a tag, a publication or an upload: each of those needs the owner's explicit approval.

## 1. Owner decisions

None of these has been decided. Do not fill them in without the owner.

- [ ] **OWNER DECISION NEEDED: license.** Choose a license and add a `LICENSE` file and the
      manifest `license` field.
- [ ] **OWNER DECISION NEEDED: authors** for `module.json` `authors`.
- [ ] **OWNER DECISION NEEDED: URLs:** project `url`, `manifest` URL and `download` URL for
      `module.json`. None may be invented.
- [ ] **OWNER DECISION NEEDED: attribution.** Does the module need Paizo Community Use Policy
      wording, ORC License attribution, or both, given that it names Paizo activities and copies
      rules tables (income, DCs, Learning a Spell) from the PF2e system? What exact text, and where
      (README, module description, in-app)? Also whether Foundry's package rules need anything.
- [ ] **OWNER DECISION NEEDED: version and release date.** `module.json` and `package.json` both
      say `0.1.0`. `CHANGELOG.md` has no date.
- [ ] **OWNER DECISION NEEDED: module title.** "PF2e Activity Manager" although SF2e is supported.
      The ID `pf2e-activity-manager` is fixed.
- [ ] Update the out-of-date descriptions: `module.json` still says the module "tracks activity
      choices only; it does not roll checks or change characters"; `package.json` says "for the
      PF2e system".

## 2. Known code items to settle before release

- [x] Library tab capability list updated: system rolls (pf2e) and clock advance are listed as available.
- [x] Schema-1 state is backed up to `stateBackups` before the first migrated write (unit-tested).
- [ ] Review the four todo tests (`IMPLEMENTATION-STATUS.md`) and decide which block release.

## 3. Clean install and automated checks

From a fresh clone or a clean working tree:

- [ ] `npm ci`, using the repository's `package-lock.json`. Node 22 or later (`package.json` `engines`).
- [ ] `npm run check` passes: lint, typecheck, tests, build. Record the test count. Last recorded:
      24 files, 826 passed, 4 todo, 0 failed.
- [ ] `npm run validate:manifest -- "<Foundry app dir>"` passes, or set `FOUNDRY_APP_DIR` to the
      folder containing `common/` and `client/` (for example
      `C:/Program Files/Foundry Virtual Tabletop/resources/app`). Needs a local Foundry install.
- [ ] `npm run package` writes `package/pf2e-activity-manager.zip` (built by `tools/package.mjs`).
- [ ] Inspect the ZIP: `module.json` at the root; `scripts/main.js` (and its source map, if kept);
      `templates/`, `styles/`, `lang/`. No `node_modules`, `.env`, credentials, `.db` files or world
      data (the packager refuses these). No proprietary artwork.
- [ ] Run `npm run package` twice and compare: the archive should be byte-identical (fixed timestamps).

## 4. Manual QA in Foundry

In a **disposable** world, never a campaign. Follow `MANUAL-QA.md` and record results there with
exact versions.

- [ ] Foundry 14.371 (or the version you will declare), PF2e 8.7.2.
- [ ] A GM and **two** player clients connected at once; a second GM for the concurrency and
      secret-sharing items.
- [ ] First pass with every other module disabled.
- [ ] Every item marked "(unverified)" in `MANUAL-QA.md`, including restart mid-operation,
      concurrency, secret checks with `secretChatCards` on and off, migration from a schema-1 world.
- [ ] **SF2e:** the full checklist in an SF2e 1.7.2 world, recorded separately. PF2e results do not count.
- [ ] Only after a clean pass: consider adding `compatibility.verified` and system versions to the
      manifest, for the versions actually tested.

## 5. Documents

- [ ] `CHANGELOG.md` entry for the release.
- [ ] `docs/IMPLEMENTATION-STATUS.md`: commands, counts, versions, gaps.
- [ ] `docs/COMPATIBILITY.md`: matrix matches what was tested, per system.
- [ ] `docs/RULES-TRACEABILITY.md`: every advertised assisted activity listed with its status.
- [ ] `README.md`: install and use instructions, license and attribution (after the owner decides).

## 6. Release (owner approval required for each step)

- [ ] Commit. Owner approval.
- [ ] Push. Owner approval.
- [ ] Tag or create a release. Owner approval.
- [ ] Upload the ZIP and manifest to the owner's chosen host. Owner approval.
- [ ] Submit to the Foundry package listing, if wanted. Owner approval.
