# Release checklist

How to release, a template for the next release, and links to each
release's record. Unchecked items in a record are manual checks that were
never confirmed; they stay open there rather than being copied forward.

Bundling is enabled. Current-source Mac bundles use ad-hoc signatures; Windows
installers are unsigned. Developer ID signing/notarization and automatic
updates are not configured. Private crash recovery is implemented in 0.1.7.

To release: set the version in `tauri.conf.json`, `Cargo.toml` and `package.json`,
push a matching tag such as `v0.2.0`, check the draft release's packages, then publish it.

## Release records

| Release | Unchecked items |
|---|---|
| [v0.1.1](releases/0.1.1-checklist.md) | 5 |
| [v0.1.2](releases/0.1.2-checklist.md) | 14 |
| [v0.1.3](releases/0.1.3-checklist.md) | 2 |
| [v0.1.4](releases/0.1.4-checklist.md) | 9 |
| [v0.1.5](releases/0.1.5-checklist.md) | 5 |
| [v0.1.6](releases/0.1.6-checklist.md) | 1 |
| [v0.1.7](releases/0.1.7-checklist.md) | 0 |
| [v0.2.0](releases/0.2.0-checklist.md) | 4 |
| [v0.2.1](releases/0.2.1-checklist.md) | 0 |
| [v0.2.2](releases/0.2.2-checklist.md) | 0 |
| [v0.2.3](releases/0.2.3-checklist.md) | 0 |
| [v0.2.4](releases/0.2.4-checklist.md) | 13 |
| [v0.2.5](releases/0.2.5-checklist.md) | 1 |
| [v0.2.6](releases/0.2.6-checklist.md) | 8 |
| [v0.2.7](releases/0.2.7-checklist.md) | 10 |

## Template for the next release

Copy into `docs/releases/<version>-checklist.md` and link it in the table above.
Keep checked items to what was actually tested, and name the platform and
build: a source build is not a downloaded-package test.

```markdown
# v<version> release checklist

Preparation branch: `release/<version>`, based on main `<sha>`.

## Scope and merged features

- [ ] <feature>: [PR #<n>](https://github.com/wulfalpha/textgate/pull/<n>), `<sha>`.
- [ ] Deferred to a later release: <items>.

## Feature validation

- [ ] <feature> on macOS, Linux and Windows; link the plan or test record.

## Release source and candidate packages

- [ ] Write `docs/releases/<version>.md`; keep platform limits explicit
      (Windows spelling, unsigned installers, ad-hoc Mac signing, no notarization).
- [ ] Set the six version fields; `npm run check:version` passes, including
      `RELEASE_TAG=v<version>`.
- [ ] Run the checks in CONTRIBUTING.md on the release source; record the counts.
- [ ] Merge release preparation through a PR with hosted CI passing.
- [ ] Run the manual Release workflow on the candidate; record its SHA and run URL.
- [ ] Inspect all nine candidate uploads and record SHA-256 checksums.
- [ ] Smoke-test downloaded candidates per platform; record what was covered.

## Tag, draft and publication

- [ ] Confirm the Checks workflow passed on the exact commit selected from `main`.
- [ ] After approval, create tag `v<version>` on that commit.
- [ ] Confirm the Release workflow passed for that tag and the draft has all nine assets.
- [ ] Put the final notes in the GitHub draft; publish only after approval.
- [ ] Verify the public downloads and Latest release; record the evidence here.
```
