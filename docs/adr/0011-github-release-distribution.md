# 0011 — Distribute the plugin as a GitHub Release asset, not through the npm registry

**Status:** Accepted (2026-11-30). Replaces the registry route [09 §3](../09-testing-plan.md) used to
describe, and settles where a version of this plugin comes from.

## Context

A DSH plugin is installed into a profile by `dsh plugin add <spec>`, which hands the spec to pnpm in the
profile directory and records it in that profile's `package.json` (`@deepseek-ai/dsh-plugin-manager`).
The spec is therefore the whole distribution contract: a registry name, a local path, a `github:` spec or
an HTTP tarball URL all work, and the verification a consumer can do before trusting the install depends
on which one it is.

Three install forms were measured on 2026-11-30 with pnpm 11.19.0 and DSH 0.2.2-rc.5:

| Spec | Result |
|---|---|
| `./dsh-task-folding-0.3.1.tgz` (packed by `npm pack`) | installs `0.3.1` |
| `github:hametovbr/dsh-task-folding#main` | installs `0.3.1`, only the files `files` names |
| `https://github.com/hametovbr/dsh-task-folding/archive/refs/heads/main.tar.gz` | installs `0.3.1`, the whole repository |
| `http://127.0.0.1:8731/dsh-task-folding-0.3.1.tgz` (an HTTP tarball, the shape of a release asset) | installs `0.3.1` |
| the same URL through the real CLI: `dsh plugin --profile probe add <url>` | installs `0.3.1` and records the URL verbatim |

The registry route (`dsh plugin add dsh-task-folding`) was built, gated and then dropped by the owner:
it needs an npm account, a 2FA-bypassing publish credential or a trusted-publishing configuration per
package, and it makes the release gate depend on a third party's availability twice (upload and
acceptance install). The repository and its CI already exist and already hold the only secret the gate
needs (`DEEPSEEK_API_KEY`).

## Options

1. **npm registry with trusted publishing (OIDC).** Familiar install (`dsh plugin add dsh-task-folding`),
   semver resolution, `latest`, registry-hosted provenance. Costs a publishing identity and per-package
   configuration, and makes an irreversible upload the release step — a bad acceptance run can only be
   superseded, never repaired.
2. **GitHub Release asset** (chosen): `npm pack` of the tag, its `sha256`, and a build attestation,
   attached to the release. The install spec is a URL that names the version; the artifact is frozen and
   independently checkable.
3. **Repository only** (`github:owner/repo#tag`). No publication step at all, but a tag is a tree, not
   bytes: no checksum, no attestation, and the installed package is whatever that commit contains when
   pnpm packs it.
4. **Both.** Keeps the familiar name while adding the asset. Rejected for now: two artifacts to keep in
   step, and the registry one would be the one people install without checking.

## Decision

Distribution is the **GitHub Release**: the release tag names the `package.json` version, and
`.github/workflows/release.yml` runs the release gate on that tag, packs it, writes the checksum, attests
the tarball with `actions/attest-build-provenance`, and attaches the tarball plus checksum to the release.
The acceptance job then installs **the attached file by URL** into a scratch profile and folds a task
through it, so the artifact a consumer downloads is the artifact that was proven.

`github:owner/repo#tag` remains documented as a secondary form for someone who wants the repository
itself; it is not the release artifact and carries none of its verification. There is no registry
publication, and `prepublishOnly` stays only as a guard against an accidental `npm publish`.

Verification a consumer can repeat:

```sh
sha256sum -c dsh-task-folding-<version>.tgz.sha256
gh attestation verify dsh-task-folding-<version>.tgz --repo hametovbr/dsh-task-folding
```

## Consequences

- **No name to resolve.** An update names its version in the command; nothing supplies `latest`, and the
  profile's `package.json` records the URL (or `file:` / `github:` spec) it was installed from.
- **Reproducibility is by bytes, not by registry guarantees.** `npm pack` on one commit is deterministic
  (two packs of this tree on 2026-11-30 shared one sha256), so the checksum and the attestation name the
  same file; `gh release upload --clobber` keeps a re-run idempotent for the same commit.
- **The release is still irreversible in public.** A failing acceptance run after the upload is fixed by
  the next release, exactly as with an uploaded registry version, but the tag and asset can be replaced
  in place (unlike a registry version), which is why the checksum is attached rather than inferred.
- **No publishing credential exists.** The pack job holds `contents: write` for the upload and
  `id-token: write` plus `attestations: write` for the attestation; there is no token to rotate.
- **npm stays a dependency source, not a publication target.** `contract` and the live E2E install the
  host packages from the registry.
- **Docs and install text must not name a registry package.** The install section and [09 §3](../09-testing-plan.md)
  carry the URL form; a future decision to publish again supersedes this record.
