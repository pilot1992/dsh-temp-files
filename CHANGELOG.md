# Changelog

All notable changes to this project are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

The internal 0.2.0 state is not separately documented: this repository starts at
0.3.0, and the three-step flow it describes (mark, remind, confirm) is unchanged.

## [0.3.0] - 2026-12-04

### Security

- **Deleting a marked file now validates the calling session's file policy.**
  `temp_files_resolve` (and the panel's delete route) used to go from `lstat` to
  `unlink` with no check at all, so a mark was a way around the sandbox: a file
  outside the workspace, or a session confined to `read-only`, could still be
  removed. Every target is now judged before it is touched:
  - `read-only` refuses the deletion (`code: "read-only"`);
  - `workspace-write` allows only the workspace root, `additionalWritableRoots`
    and the platform temporary directory (`code: "outside-policy"` otherwise);
  - a composition without the `sandboxPolicy` service fails closed: only paths
    inside the calling session's working directory are allowed, and a session
    without one is refused (`code: "policy-unavailable"`).
  Containment is physical (`realpath` through the nearest existing ancestor), so
  a junction inside the workspace cannot be used to reach outside it.
- **Symbolic links are refused** (`code: "symlink"`). `unlink` removes the link
  itself, and any future recursive removal would have walked it.
- A refused target **keeps its mark** and is reported in `failed` with a stable
  `code` and a reason; nothing is silently dropped and nothing is silently kept.
- The policy is read per call, not cached at mark time: the same file can be
  markable in one permission preset and undeletable in another, which is the
  point.
- The panel now sends its session id with a delete, so the route can apply that
  session's policy instead of a process-wide default.
- New `test/policy.test.mjs` covers the whole refusal matrix: outside-policy,
  read-only, symlink, directory, missing policy with and without a working
  directory, linked-parent escape, per-session policy re-read, and the route.

### Changed

- The open panel refreshes every 15 seconds instead of every 5; the collapsed
  pill still refreshes every 20. It is a notification list, not a live feed.
- `README.md` was rewritten (English first, one-page Chinese quick tour) and now
  states the privacy model: marks never leave the machine.

### Added

- `docs/DETAIL.md`, referenced from `locale/{en,zh}.json` as `meta.detail`, with
  the three-step semantics, the deletion policy boundary, the failure codes, and
  where the data lives.
- `LICENSE` (MIT), `CHANGELOG.md` and `.gitignore`.
- `author`, `repository`, `homepage`, `bugs`, `engines` and a `test` script in
  `package.json`; `private` removed, so `npm pack` produces a real tarball.
- `LICENSE`, `CHANGELOG.md` and `docs` added to `files`.

### Fixed

- Test fixtures no longer spell out a machine-specific absolute path; they use
  `os.tmpdir()` and a documented placeholder instead.
