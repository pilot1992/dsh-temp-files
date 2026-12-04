# dsh-temp-files

[English](README.md) | 简体中文

一个 DSH 插件：把「这个文件是一次性的」变成一条对话收尾前就明确落定、
并且长期留存的记录——标记从不删除，收尾提醒负责询问，
只有你确认才会删掉文件。

- **三个工具，一份注册表（registry）。** `temp_files_mark`、`temp_files_list`
  和 `temp_files_resolve` 共用同一份 JSON 注册表，重启后仍在，并按项目目录
  分组。零运行时依赖——只用 Node 内置模块。
- **清理是「标记 → 提醒 → 确认」的三段式，不是一行 shell 命令。** 模型
  写完文件后只做标记，不动磁盘；一轮对话收尾时（`agent/turn-stopping`），
  如果本会话还有未处理的标记，插件会排队注入一条提醒，请模型先与你确认，
  并且只传你同意过的 id 或路径；你确认之后才会真正删除。同一批标记在一个
  agent 生命周期里只提醒一次，被委派的子代理保持安静。
- **删除遵守当前会话的文件策略（file policy）。** 每个目标在删除那一刻都会
  重新检查：`read-only` 一律拒绝；`workspace-write` 只允许
  `workspaceRoot`、`additionalWritableRoots` 和操作系统临时目录之内；
  取不到策略时按「失败即拒绝」（fail closed）处理，只允许会话工作目录内的
  路径，其余一律以 `policy-unavailable` 拒绝。符号链接和目录从不删除；
  被拒的目标保留标记并进入 `failed`，不会走到 `unlink`。
- **两个界面。** 一个是输入框上方的浮层（composer popover，通过 portal
  渲染到输入框之上，头部固定，分组可滚动，每 15 秒刷新），另一个是
  左侧栏面板列表里的全局页面；两者都要求删除时再点一次确认。

## 为什么选它

清理脚本往往一上来就删，赌的是你确实想删；一个 scratch 目录加 `rm -rf`，
则完全不记得标记过什么、为什么标记。这个插件把一次性产出的*记录*和
删除它的*决定*分开：模型边干活边标记，提醒只在还能问出口的那个时刻
（一轮对话收尾）出现，删除则运行在约束会话其余部分的同一个沙箱之下。
DSH 插件生态里没有等价物——没有别的东西把「临时」当成一件需要你点头的
一等公民。

## 安装

1. 把仓库克隆到本机：

   ```bash
   git clone https://github.com/pilot1992/dsh-temp-files
   ```

2. 把这个 checkout 作为本地 bundle 安装。让 agent 调用 `plugin_manager`，
   `action=install_bundle`，`target` 填这个 checkout 目录；或者打开
   **Plugins → Add plugin**（插件 → 添加插件），选择该文件夹。
3. 如果插件列表没有刷新，重启 Host，然后确认左侧栏 **Plugins**（插件）旁边
   出现 **Temp files**（临时文件）。

前置条件：Node ≥ 22、DSH ≥ 0.2.0-rc.2（声明在 `engines` 里）。没有
外部服务，没有构建步骤，没有原生模块。

## 快速开始

告诉 agent 哪些东西是一次性的，剩下的交给它：

> 「把这份 CSV 转成图表，保存脚本和 PNG，弄完之后把临时文件清理掉。」

agent 会调用：

```json
temp_files_mark {
  "paths": ["scripts/csv2chart.mjs", "out/chart.png"],
  "note": "one-off conversion"
}
```

回复会列出这两条标记和它们的 id，并用工具自己的话说清楚：标记不会删除
任何东西，清理应当先与你确认。这一轮收尾时，插件发现本会话仍然持有这些
标记，就注入一条提醒，请模型把它们处理掉——并且明确不要自行删除。

当你回答「好，删掉」时，agent 会调用：

```json
temp_files_resolve {
  "action": "delete",
  "ids": ["…", "…"]
}
```

它会返回已删除的文件、剩余的标记数量，以及——如果当前会话的策略拒绝了
其中一个——一条带稳定失败码的 `failed` 记录，例如 `outside-policy` 或
`read-only`。没有这次调用，什么都不会被删除；这次调用也只触碰你同意的
那些东西。

## 工具

| 工具 | 作用 | 关键参数 |
|---|---|---|
| `temp_files_mark` | 把已存在的文件登记为临时文件；对同一文件再次标记会刷新既有记录，而不是重复添加。从不移动或删除任何东西。 | `paths`（string[]，必填）、`note`（一行说明，可选） |
| `temp_files_list` | 列出待处理的标记——默认是当前项目，传 `all` 则是全部项目——并给出展示路径、说明、来源（`ai`/`user`）以及文件是否仍然存在。 | `all`（boolean）、`project`（路径） |
| `temp_files_resolve` | 处理你已同意的标记：`keep` 清掉标记、保留文件，`delete` 删除文件与标记。既没有 `ids`/`paths` 也没有 `all` 时拒绝执行。 | `action`（`keep`/`delete`，必填）、`ids`、`paths`、`all` |

同一份注册表也通过三个本机 HTTP 路由提供给两个面板
（`GET /dsh-temp-files/state`、`POST …/mark`、`POST …/resolve`）；
浏览器那一半从不直接读注册表文件。

## 配置

| 配置项 | 默认值 | 含义 |
|---|---|---|
| `remind` | `true` | 当会话还有未处理的标记时，在收尾时排队发送提醒。 |
| `guidance` | `true` | 发布面向模型的那一节说明，解释什么时候适合标记。 |
| `storePath` | `""` | 注册表文件。空表示 `<DSH_HOME>/temp-files/registry.json`。 |
| `maxFiles` | `500` | 待处理标记的上限；超过之后新的标记会被跳过，返回 `code: "limit"`。 |

```yaml
- id: temp-files
  name: dsh-temp-files
  config:
    remind: true
    guidance: true
    storePath: ""
    maxFiles: 500
```

## 平台与限制

- **平台：** Windows、macOS 和 Linux。只用到 `node:fs`、`node:os`、
  `node:path` 和 `node:crypto`；面板是纯浏览器 JavaScript。
- **只支持文件。** 目录不能被标记（`directory`）；一个标记如果后来变成了
  目录，会被拒绝而不是被删除。符号链接（`symlink`）同样拒绝，所以链接本身
  和它指向的东西都不会被碰。
- **不扫描磁盘。** 插件只知道被标记过的东西；它从不遍历目录去寻找候选。
- **删除不可逆**——是真正的 `unlink`，不是回收站。这也是为什么会有记录、
  提醒和第二次点击。
- **提醒节奏：** 每个 agent 生命周期内，每组不同的标记提醒一次。
  恢复或重启会话，可能会对仍未处理的标记再次提醒。
- **全局页面没有会话。** 它的删除由 Host 在没有会话的情况下解析出的
  策略来判定；输入框浮层会带上自己的 session id，按那个会话的策略判定。
- **工具与失败文案目前是中文。** 两个面板通过 `locale/{en,zh}.json`
  提供双语；面向模型的工具描述和拒绝理由都是中文字符串。

## 实现方式

一个 Host 行（`index.js`）构建出注册表、三个工具、一节面向模型的说明、
一个 turn-stopping 监听器和三个 HTTP 路由，它们共用同一份内存记录，并
持久化到一个 JSON 文件。浏览器那一半（`client.js`）注册一个输入框 dock
和一个侧栏页面，两者都只通过那些路由与 Host 通信。

| 文件 | 职责 |
|---|---|
| `index.js` | Host 行：配置、注册表构建、工具/说明/提醒/路由的接线 |
| `lib/registry.js` | 持久化注册表，标记、列出、处理；会查询策略的删除循环 |
| `lib/policy.js` | 读取 `sandboxPolicy`；纯函数 `assessDelete` 的判定矩阵与物理路径包含判断 |
| `lib/tools.js` | 三个 agent 工具及其渲染结果 |
| `lib/reminder.js` | `agent/turn-stopping` 提醒，以及每批标记只提醒一次的去重 |
| `lib/routes.js` | 面板读写的 HTTP 路由 |
| `lib/workspace.js` | 可选的 Host 服务（工作目录、活动会话） |
| `client.js` | Web 那一半：输入框浮层和全局页面 |
| [`docs/DETAIL.md`](docs/DETAIL.md) | 三步语义、删除策略表、失败码、存储（详情文档目前为英文） |

## 开发

```bash
npm test                       # node --test: host, client render, policy
npm pack --dry-run             # package contents
node --check index.js          # and lib/*.js, client.js
```

测试套件在临时目录里针对真实文件运行，不会碰你的 profile 或 `DSH_HOME`。

## 隐私

标记——绝对文件路径、可选的一行说明、项目目录和一个 session id——存在
`<DSH_HOME>/temp-files/registry.json` 这个 JSON 文件里（位置可用
`storePath` 改），以原子方式写入；平台支持时目录权限为 `0700`。插件
**不发起任何网络请求**、**不发送遥测**、**不持有任何凭据**，也从不读取
文件内容：一条标记就是一个路径加一个理由，仅此而已。两个面板只与本机
Host 上插件自己的路由通信。手动删掉注册表文件只会丢掉标记，磁盘上每个
文件都原样保留。

## 许可证

MIT。
