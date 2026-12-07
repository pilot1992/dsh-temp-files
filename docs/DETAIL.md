# How temporary file marks work

A session produces files that are very likely throwaway — a debug script, a
screenshot, an intermediate render. This plugin makes them an explicit item the
conversation settles before it ends, instead of leaving a `tmp/` folder for the
user to discover later.

Marking never deletes anything. Deleting only happens when the user says so, and
only when the session's own file policy allows it.

## The three steps

### 1. Mark

The model calls `temp_files_mark` after it writes a throwaway file, with a
one-line reason. The user can mark a path by hand from either surface.

- **Only existing files** can be marked. `markMany` calls `stat`, so a missing
  path is refused with `code: "missing"` and a directory with
  `code: "directory"`.
- Paths may be absolute or relative to the session working directory; they are
  stored as normalized absolute paths.
- Re-marking the same file refreshes the existing record (note, source, session)
  rather than duplicating it — one file has one mark.
- A mark stores: `id`, `path`, `project`, `note` (≤ 240 chars), `source`
  (`ai` or `user`), `sessionId`, `createdAt`, `updatedAt`. It does **not** store
  file contents, hashes, or anything read from inside the file.
- At most `maxFiles` (default 500) pending marks; beyond that, new marks are
  skipped with `code: "limit"`.

### 2. Reminder

When a turn is closing (`agent/turn-stopping`), if the session still owns marks
that were never settled, the plugin queues **one** plugin-sourced user message
that asks the model to confirm cleanup with the user and to pass only the files
the user approved. Chat renders it as an injected notice, not as text the user
typed.

It stays quiet when:

- the session has no pending marks;
- the same set of marks was already reminded in this agent's lifetime (the
  fingerprint is the sorted mark ids);
- the agent is a delegated subagent (`subagents.rootOf(agent) !== agent`);
- the agent is not the live agent the Host holds for that id;
- the user's next turn already has queued input;
- `remind: false` in the row config.

The reminder is a request, not an action: it tells the model to ask and not to
delete on its own.

### 3. Confirm

`temp_files_resolve` takes `ids` and/or `paths` (or `all: true` for every mark of
this session) and one action:

- `action: "keep"` drops the selected marks and keeps the files. It touches no
  file, so it needs no policy.
- `action: "delete"` removes the selected files from disk, then drops their marks.

Without ids or paths the tool refuses: there is no "delete everything by
accident". Each row in both panels also needs a second, in-row confirmation
before a delete is sent.

## What a delete checks

The policy is read **at deletion time**, for the calling session, from
`sandboxPolicy.resolve({ session })` — the same service the Host's own file tools
are confined by. A mark created while one preset was active does not carry that
preset's permission forward; the delete is judged under the policy in force now.

Because that check lives in `lib/policy.js` as a pure function
(`assessDelete`), the whole matrix is unit-tested without a Host.

| check (first match wins) | result |
| --- | --- |
| target is a directory | refused, `code: "directory"` |
| target is a symbolic link | refused, `code: "symlink"` |
| no policy service / policy has no mode | allowed **only** inside the session working directory; otherwise `code: "policy-unavailable"` (no working directory is also a refusal) |
| `mode: "read-only"` | refused, `code: "read-only"` |
| `mode: "workspace-write"` and the target is outside the workspace root, `additionalWritableRoots` and `tmpdir()` | refused, `code: "outside-policy"` |
| `mode: "danger-full-access"` (or a mode this version does not know) | allowed |

A refused target is left in `failed` with `{ id, path, code, reason }`, **keeps
its mark**, and stays visible in both surfaces. Nothing is deleted partially: the
check and the `unlink` concern the same record, one at a time.

Two details make the boundary hold in practice:

- **Physical containment.** Roots and targets are resolved through the nearest
  existing ancestor with `realpath`, and compared case-insensitively on Windows.
  A junction or symlinked parent inside the workspace therefore cannot smuggle a
  path out; `withinAllowedRoots` compares where the path really lands.
- **Symlinks are refused outright**, before the policy is asked. `unlink` would
  remove the link (not the target), and an eventual recursive removal would walk
  it — neither is what "delete this temporary file" means.

## What is never deleted

- **Directories.** They cannot be marked, and a mark that has since become a
  directory (or was seeded by hand) is refused rather than removed.
- **Symbolic links.** Refused as above; link and target both survive.
- **Files that no longer exist.** The `lstat` fails, the mark is cleared and the
  path is reported in `missing` — a vanished file must not fail forever.
- **Anything the policy refuses**, as in the table above.

## Where the data lives

| What | Where |
| --- | --- |
| Marks | one JSON file, by default `<DSH_HOME>/temp-files/registry.json` (`storePath` overrides it) |
| File format | `{ "version": 1, "files": [ { id, path, project, note, source, sessionId, createdAt, updatedAt } ] }` |
| Panel state | fetched from the plugin's own HTTP routes; the open panel caches the last frame in browser memory only |
| Anything else | nothing — no database, no session log entries, no indexes |

The registry is written with a temporary file and an atomic rename, and its
directory is `chmod 0700` where the platform supports it (best effort). If the
file is unreadable, it is moved aside as `registry.json.corrupt-<timestamp>`
instead of being overwritten. Deleting `registry.json` by hand is safe: it drops
the marks, never the files.

Marks are application data, not session events, so they survive a restart and are
visible from every session in the same profile. Turning the plugin off removes
the tools, the reminder, the routes and both surfaces; the registry and every
file stay exactly as they were.

## Configuration

```yaml
- id: temp-files
  name: dsh-temp-files
  config:
    remind: true      # end-of-turn reminder (default true)
    guidance: true    # publish the model-facing policy section (default true)
    storePath: ""     # registry file; empty means <DSH_HOME>/temp-files/registry.json
    maxFiles: 500     # cap on pending marks
```

## Surfaces

| Surface | Where | What it can do |
| --- | --- | --- |
| Composer popover | the 「临时文件」 pill beside the composer; portaled above it, so it covers the conversation without changing the layout | scope switch (this project / all projects), per-project collapse, mark by hand, reference a path into the composer, keep, delete after a second click |
| Global page | sidebar panel list, beside Plugins | every mark on the machine grouped by project, same actions plus copy-path, and a manual form that files the mark under the project directory you type |

The open panel refreshes every 15 seconds; the collapsed pill every 20. Neither
polls faster than the underlying data can change in practice — a mark appears
when the model or the user makes one, not between frames.

## Failure codes

| code | meaning |
| --- | --- |
| `directory` | the target is a directory; directories are never auto-deleted |
| `symlink` | the target is a symbolic link; refused so neither link nor target is touched |
| `read-only` | the session's file policy forbids writing anything |
| `outside-policy` | `workspace-write` and the target is outside every writable root |
| `policy-unavailable` | no policy service and the target is not inside the session working directory (or there is no working directory) |
| `unlink-failed` | the policy allowed it, the filesystem refused it; the OS message is the reason |
| `limit` | marking was skipped: the registry is at `maxFiles` |
| `missing` | marking was skipped: the path does not exist or cannot be stat'ed (a file that vanishes before a delete is reported in `missing`, not `failed`) |

## 中文说明

- **三段式**：模型用 `temp_files_mark` 标记一次性文件（只登记，不动磁盘）→ 每轮收尾时插件发一条提醒，让模型问你 → 你点头后，用自己的 id/路径调 `temp_files_resolve` 才真正删除。标记、提醒、删除都不自动发生。
- **删除边界**：删除那一刻才读当前会话的文件策略。`read-only` 一律拒绝；`workspace-write` 只允许工作区、额外可写根和系统临时目录内的文件；服务取不到时只允许会话工作目录内的路径（取不到工作目录就拒绝）。目录和符号链接从不删除，被拒的标记会保留并带 `code` 返回。
- **数据在哪**：标记存在 `<DSH_HOME>/temp-files/registry.json` 一个 JSON 文件里（可用 `storePath` 改），原子写入；面板状态只在浏览器内存里。插件不联网、不上传任何路径或文件内容。
- **关掉插件**只移除工具、提醒、路由和两个界面，标记文件与磁盘上的文件都不受影响。
