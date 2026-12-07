# dsh-temp-files

English | [简体中文](README.zh-CN.md)

A DSH plugin that makes "this file is throwaway" an explicit, durable record the
conversation settles before it ends — mark never deletes, the end-of-turn
reminder asks, and only your confirmation removes a file.

- **Three tools, one registry.** `temp_files_mark`, `temp_files_list` and
  `temp_files_resolve` share one JSON registry that survives restarts and is
  grouped by project directory. Zero runtime dependencies — Node built-ins only.
- **Cleanup is a conversation, not a shell line.** While a turn is closing, if
  the session still owns marks, the plugin queues one injected notice asking the
  model to confirm with you and to pass only the ids or paths you approved. The
  same set of marks is reminded once per agent lifetime, and delegated subagents
  stay quiet.
- **Deleting obeys the session's file policy.** Every target is re-checked at
  deletion time: `read-only` refuses, `workspace-write` allows only the
  workspace, its extra writable roots and the OS temp directory, and a missing
  policy fails closed to the session's working directory. Symbolic links and
  directories are never deleted, and a refused target keeps its mark.
- **Two surfaces.** A composer popover (portaled above the composer, pinned head,
  scrolling groups, 15-second refresh) and a global page in the sidebar panel
  list, each with second-click delete confirmation.

## Why this one

Cleanup helpers delete straight away and hope you meant it; a scratch folder plus
`rm -rf` has no memory of what was marked or why. This plugin keeps the *record*
of throwaway output separate from the *decision* to remove it: the model marks as
it works, the reminder arrives at the one moment it can still ask (a turn that is
closing), and the delete runs under the same sandbox the rest of the session is
confined by. There is no equivalent in the DSH plugin ecosystem — nothing else
models "temporary" as a first-class thing that needs your yes.

## Install

1. Clone the repository to your machine:

   ```bash
   git clone https://github.com/pilot1992/dsh-temp-files
   ```

2. Install the checkout as a local bundle. Ask the agent to run
   `plugin_manager` with `action=install_bundle` and the checkout directory as
   `target`, or open **Plugins → Add plugin** and pick the folder.
3. Restart the Host if the plugin list does not refresh, then check that
   **Temp files** appears beside **Plugins** in the sidebar.

Prerequisites: Node ≥ 22 and DSH ≥ 0.2.0-rc.2 (declared in `engines`). No
external service, no build step, no native module.

## Quick start

Tell the agent what is disposable, and it does the rest:

> "Convert this CSV to a chart, save the script and the PNG, then clean up the
> scratch files when we are done."

The agent calls:

```json
temp_files_mark {
  "paths": ["scripts/csv2chart.mjs", "out/chart.png"],
  "note": "one-off conversion"
}
```

The reply lists the two marks with their ids and says, in the tool's own words,
that marking does not delete anything and that cleanup should be confirmed with
you first. When the turn closes, the plugin notices the session still owns those
marks and injects one notice asking the model to settle them — and explicitly not
to delete on its own.

When you answer "yes, drop them", the agent calls:

```json
temp_files_resolve {
  "action": "delete",
  "ids": ["…", "…"]
}
```

It returns the deleted files, the remaining mark count, and — if the session's
policy refused one — a `failed` entry with a stable code such as
`outside-policy` or `read-only`. Nothing is deleted without that call, and the
call only touches what you approved.

## Tools

| Tool | What it does | Key parameters |
| --- | --- | --- |
| `temp_files_mark` | Registers existing files as temporary; refreshes an existing mark instead of duplicating it. Never moves or deletes anything. | `paths` (string[], required), `note` (one line, optional) |
| `temp_files_list` | Lists pending marks — the current project by default, every project with `all` — with display path, note, source (`ai`/`user`) and whether the file still exists. | `all` (boolean), `project` (path) |
| `temp_files_resolve` | Settles marks you approved: `keep` drops marks and leaves files, `delete` removes files and marks. Refuses when neither `ids`/`paths` nor `all` is given. | `action` (`keep`/`delete`, required), `ids`, `paths`, `all` |

The same registry is served to the two panels over three local HTTP routes
(`GET /dsh-temp-files/state`, `POST …/mark`, `POST …/resolve`); the browser half
never reads the registry file directly.

## Configuration

| Key | Default | Meaning |
| --- | --- | --- |
| `remind` | `true` | Queue the end-of-turn reminder while the session owns unhandled marks. |
| `guidance` | `true` | Publish the model-facing section that explains when marking is appropriate. |
| `storePath` | `""` | Registry file. Empty means `<DSH_HOME>/temp-files/registry.json`. |
| `maxFiles` | `500` | Cap on pending marks; new marks beyond it are skipped with `code: "limit"`. |

```yaml
- id: temp-files
  name: dsh-temp-files
  config:
    remind: true
    guidance: true
    storePath: ""
    maxFiles: 500
```

## Platform & limitations

- **Platform:** Windows, macOS and Linux. Uses only `node:fs`, `node:os`,
  `node:path` and `node:crypto`; the panel is plain browser JavaScript.
- **Files only.** Directories cannot be marked, and a mark that has become a
  directory is refused rather than removed. Symbolic links are refused too, so
  neither the link nor what it points at is touched.
- **No disk scanning.** The plugin only knows what was marked; it never walks a
  directory looking for candidates.
- **Deletion is irreversible** — a real `unlink`, not the recycle bin. That is why
  the record, the reminder and the second click all exist.
- **Reminder cadence:** once per distinct set of marks per agent lifetime.
  Resuming or restarting a session can remind again about marks still pending.
- **The global page has no session.** Its deletes are judged by the policy the
  Host resolves without a session; the composer popover sends its session id and
  is judged by that session's policy.
- **Tool and failure text is Chinese today.** The two panels are bilingual
  through `locale/{en,zh}.json`; the model-facing tool descriptions and refusal
  reasons are Chinese strings.

## How it works

One Host row (`index.js`) builds a registry, three tools, a model-facing
guidance section, a turn-stopping listener and three HTTP routes over the same
in-memory records, which are persisted to one JSON file. The browser half
(`client.js`) registers a composer dock and a sidebar page, and both talk to the
Host only through those routes.

| File | Responsibility |
| --- | --- |
| `index.js` | Host row: config, registry construction, tool/guidance/reminder/route wiring |
| `lib/registry.js` | Durable registry, marking, listing, resolving; the deletion loop that consults the policy |
| `lib/policy.js` | Reads `sandboxPolicy`; the pure `assessDelete` matrix and physical containment |
| `lib/tools.js` | The three agent tools and their rendered results |
| `lib/reminder.js` | The `agent/turn-stopping` reminder and its once-per-mark-set dedupe |
| `lib/routes.js` | HTTP routes the panels read and write |
| `lib/workspace.js` | Optional Host services (working directory, live session) |
| `client.js` | Web half: composer popover and global page |
| [`docs/DETAIL.md`](docs/DETAIL.md) | The three-step semantics, the deletion policy table, failure codes, storage |

## Development

```bash
npm test                       # node --test: host, client render, policy
npm pack --dry-run             # package contents
node --check index.js          # and lib/*.js, client.js
```

The test suite runs against real files in a temporary directory and does not
touch your profile or `DSH_HOME`.

## Privacy

Marks — absolute file paths, an optional one-line note, the project directory and
a session id — live in one JSON file under `<DSH_HOME>/temp-files/registry.json`
(`storePath` changes it), written atomically with a `0700` directory where the
platform supports it. The plugin makes **no network requests**, sends **no
telemetry**, holds **no credentials**, and never reads file contents: a mark is a
path and a reason, nothing else. The panels talk only to the plugin's own routes
on the local Host. Deleting the registry file by hand drops the marks and leaves
every file on disk alone.

## License

MIT.

---

## 中文速览

- **它是什么**：把「这个文件是临时的」做成对话里一件明确的事——模型标记、收尾时插件提醒它问你、你点头之后才真正删除。标记本身不动磁盘。
- **装法**：`git clone https://github.com/pilot1992/dsh-temp-files`，然后在 DSH 里用 `plugin_manager`（`action=install_bundle`，`target` 填这个目录）或 Plugins → Add plugin 选目录；需要 Node ≥ 22、DSH ≥ 0.2.0-rc.2，无外部依赖、无构建步骤。
- **最常用的一条**：模型写完一次性文件后调 `temp_files_mark`（可带一句用途）；收尾提醒出现后，用 `temp_files_resolve`（`action=keep` 只清标记 / `action=delete` 删文件）处理你同意的那几个。
- **删除边界**：删除时按当前会话的文件策略再判一次。`read-only` 一律拒绝；`workspace-write` 只允许工作区、额外可写根和系统临时目录；策略服务缺失时只允许会话工作目录内的路径。目录和符号链接从不删除，被拒的标记保留并带 `code` 返回。
- **数据在哪**：标记只存在本机 `<DSH_HOME>/temp-files/registry.json`（可用 `storePath` 改），不联网、不上传、不读文件内容。关掉插件只移除工具和界面，文件和标记都不动。
