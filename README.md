# DSH Speculative

**中文** | [English](#english)

给 DeepSeek Harness（DSH）用的本地预测式加速插件。  
A local predictive acceleration plugin for DeepSeek Harness (DSH).

当前版本 / Current version: **1.1.0** · [Release](https://github.com/hccccc01333/dsh-speculative/releases/tag/v1.1.0-product)

---

<a id="中文"></a>
## 中文

### 它做什么

在你打字或模型生成工具调用的时候，插件提前把接下来大概率要读的文件、`git log`、grep/glob 结果准备好。等真正的工具调用到了，只有参数、权限、文件版本都对得上才复用；对不上就让 DSH 原生工具照常执行。

它不会写项目文件、不会自动运行 shell、不会自动发送消息，也不会提升模型推理速度。省下的是本地只读工具执行时间。

| 你正在做的 | 插件提前做的 | 真正调用时 |
| --- | --- | --- |
| 输入里提到要读的文件 | 打字时预取；模型流式生成 `read` 参数时也可能提前读 | 路径/范围/版本一致才复用 |
| 问最近提交 | 预取 `git log` | 工作目录、格式、limit、HEAD 一致才复用 |
| 搜 TODO、找文件、看 diff | 提前跑对应只读工具 | 只复用验证通过的相同结果 |
| 改范围重新输入 | 保留仍兼容的在途任务，取消失效任务 | 新请求继续用有效结果 |
| 一轮回答后的空闲 | 本地预测下一步需要什么，低成本准备一项 | 下一轮直接命中，或安静丢弃 |

预取没赶在真实调用前完成时，冷启动可能比原生稍慢。

### 安装

先建一个独立 profile 试：

```powershell
dsh --profile my-profile --from-default-profile sdk
dsh plugin --profile my-profile add github:hccccc01333/dsh-speculative
dsh --profile my-profile --dump-config
```

最后一条能看到 `dsh-speculative` 且 `enabled: true` 就装好了。Desktop 可在插件管理器添加同一个 GitHub 包，或执行：

```powershell
dsh plugin --profile desktop add github:hccccc01333/dsh-speculative
```

不用配置环境变量，也不依赖本地仓库路径。

暂时关闭，在插件管理器关闭或在 profile overlay 写：

```yaml
- id: dsh-speculative
  config:
    enabled: false
```

卸载：

```powershell
dsh plugin --profile my-profile remove '@local/dsh-speculative'
```

卸载不会自动删除可选 `.state` 数据文件；需要时手动删除即可。

### 默认行为

默认「均衡」模式开箱就启用输入预测、只读工具预测、本地空闲准备和会话内学习：

- 草稿输入 → 预取 read / git log / 搜索预览；
- 模型流式工具调用 → 只读 `read`、`grep`、`glob`、`files.list`、`git.status/diff/show` 预览；
- 正式 `read` 遇到匹配的在途预取，最多等 25ms 共享结果；
- 空闲 1.5 秒后最多准备一项，用户打字或工具开始时立即让出；
- 主动下一步建议默认关闭；在 Dashboard 插件设置打开 `Proactive next-step hints` 后，仅在输入框为空时显示最多 3 条，点一下只填进可编辑草稿，绝不自动发送。

Dashboard 三档预设保存后立即作用于运行时：

| 模式 | 并发预取 | 空闲准备 | 主动建议 |
| --- | ---: | --- | --- |
| 保守 Conservative | 1 | 关 | 关 |
| 均衡 Balanced | 2 | 开 | 关 |
| 增强 Aggressive | 4 | 开 | 自动打开 |

额外模型调用、联网预测、跨会话持久学习始终默认关闭，增强模式也不会打开它们。

### 常用配置

完整配置与默认值在 `index.js` 的 `readConfig`。常用项：

| 配置 | 默认 | 作用 |
| --- | --- | --- |
| `enabled` | `true` | 总开关 |
| `regionReuse` | `verified` | 范围复用：`off` 原生、`shadow` 只记录、`verified` 才复用 |
| `idlePrepare` / `nextIntentMode` | `true` / `local` | 本地空闲准备；`off` 关闭，`shadow` 只统计不预取 |
| `proactiveHints` | `false` | 输入区下一步建议 |
| `retainCompatibleJobs` | `true` | 同资源在途预取不因新 revision 重启 |
| `inFlightWaitMs` | `25` | 正式 read 等待匹配在途任务的硬上限（0 关闭） |
| `searchReuseEnabled` | `false` | 精确 grep 缓存复用（TTL 3s，默认不开） |
| `extraModelCallsPerTurn` | `0` | 每轮额外模型预测调用上限 |
| `networkPrediction` / `persistentLearning` | `false` / `false` | 预测性联网 / 持久化行为学习 |
| `auditFile` | `''` | 配置后才写审计等可选本地状态文件 |

### 隐私与可靠性

- 插件本体只执行只读操作；预测错了自动回退 DSH 原生工具。
- 意图记忆默认仅当前会话内存，30 分钟过期，会话销毁或关闭插件清空；不保存模型隐藏推理、文件全文或工具结果。
- Dashboard → `Clear learned preferences` 可清本地偏好计数，也提供 `POST /api/speculative/privacy/clear`。
- 审计只写哈希目标；Diagnostics 导出递归脱敏路径、内容、参数等字段。
- 只有配置 `auditFile` 才写本地状态；只有显式开启 `persistentLearning` 才写 SQLite 预测历史。
- 额外模型调用没有捆绑 provider；A4 模型辅助默认不可用。

更多：[隐私说明](docs/PRIVACY.md) · [FAQ 和故障排查](docs/FAQ.md)

### 能力边界

- 意图预测用规则 + 会话内反馈 + 工具轨迹；覆盖编程、学习、文档、论文、小说、数据、产品、日常 8 类需求；上下文不足时返回空，不硬猜。
- SWAN 范围策略：精确范围、相邻扩展、128 行块、≤96KiB 小文件全读、同目录/测试目录相关文件准备（最多 1 个）。
- 已通过版本验证的多个缓存片段可合并；缺口或重叠冲突回退原生。
- 范围层级目前固定阈值，未按历史命中率自适应；缺口不会由插件独立后台补读。
- `searchReuseEnabled` 默认关闭（TTL 不保证工作区新鲜度）；`git.status/diff/show` 不把 HEAD 相同当作工作树相同。
- 效果依赖场景：预取及时且文件未变才省时间；模型本身耗时长时感受不明显。
- 真机截图和人工视觉评审未做；UI 由自动化渲染测试 + 独立 `specweb` 真实 HTTP 启动检查覆盖。

### 开发与测试

```powershell
node --test "test/*.test.mjs"      # 158 tests
node tools/release-evidence.mjs    # 产品发布检查 -> research/release-evidence.json
```

发布检查：能安装/启用/关闭/卸载、真实 DSH 核心可跑、复用正确、意图和文件变化会失效、失败自动回退、无隐藏费用、缓存有界、UI 可用。300 场景 live 模型配对实验只是可选性能研究，不是发布门槛。

目录：`index.js` / `client.js`（Host 与客户端入口）、`src/`（交互、预测、意图、调度、缓存、归因）、`test/`、`benchmarks/`、`research/`、`docs/`。

License: MIT.

---

<a id="english"></a>
## English

### What it does

While you type, or while the model is streaming a tool call, the plugin prepares likely read-only work in the background: files, `git log`, grep/glob previews. When the real tool call arrives, it reuses the result only if arguments, permissions and resource versions still match. Otherwise DSH's native tool runs normally.

It never writes project files, never runs shell commands, never sends messages, and does not make the model reason faster. It saves local read-only tool execution time when preparation finishes in time; cold starts can be slower than native.

| You are doing | Prepared ahead | On the real call |
| --- | --- | --- |
| Mentioning a file to read | Prefetch while typing / while the model streams `read` arguments | Reuse only if path, range and version still match |
| Asking about recent commits | Prefetch `git log` | Reuse only for the same cwd, format, limit and HEAD |
| Searching TODOs, finding files, viewing diffs | Run the matching read-only tool ahead | Reuse only validated identical results |
| Changing the request scope and retyping | Keep compatible in-flight work, cancel invalidated work | Continue from still-valid evidence |
| Idle time after an answer | Predict what comes next locally, prepare at most one low-cost item | Hit on the next request or silently drop |

### Install

Try an isolated profile first:

```powershell
dsh --profile my-profile --from-default-profile sdk
dsh plugin --profile my-profile add github:hccccc01333/dsh-speculative
dsh --profile my-profile --dump-config
```

The last command should list `dsh-speculative` with `enabled: true`. In Desktop, add the same GitHub package from the plugin manager or run:

```powershell
dsh plugin --profile desktop add github:hccccc01333/dsh-speculative
```

No environment variables and no local checkout path are required.

Disable it in the plugin manager or via a profile overlay:

```yaml
- id: dsh-speculative
  config:
    enabled: false
```

Uninstall:

```powershell
dsh plugin --profile my-profile remove '@local/dsh-speculative'
```

Uninstalling does not automatically delete optional `.state` data files; remove them manually if desired.

### Defaults

Balanced mode ships with draft prediction, read-only tool prediction, local idle preparation and in-session learning enabled:

- Draft input → prefetch read / git log / search previews.
- Streamed tool call → read-only previews for `read`, `grep`, `glob`, `files.list`, `git.status/diff/show`.
- A formal `read` may wait up to 25ms for a matching in-flight prefetch.
- After 1.5s stable idle, prepare at most one item; yield immediately on typing or tool/model activity.
- Proactive next-step hints are off by default. Enable `Proactive next-step hints` in the Dashboard plugin settings to show at most 3 suggestions only when the composer is empty. Clicking fills an editable draft through DSH `inputActions.setDraft`; it never auto-sends.

Dashboard presets apply to the running plugin immediately:

| Mode | Prefetch concurrency | Idle preparation | Proactive hints |
| --- | ---: | --- | --- |
| Conservative | 1 | off | off |
| Balanced | 2 | on | off |
| Aggressive | 4 | on | turned on in UI |

Extra model calls, network prediction and cross-session persistent learning stay off by default; Aggressive does not turn them on.

### Common settings

Full list and defaults live in `readConfig` in `index.js`.

| Key | Default | Purpose |
| --- | --- | --- |
| `enabled` | `true` | Master switch |
| `regionReuse` | `verified` | `off` native, `shadow` audit only, `verified` serve validated ranges |
| `idlePrepare` / `nextIntentMode` | `true` / `local` | Local idle preparation; `off` disables, `shadow` counts only |
| `proactiveHints` | `false` | Composer next-step suggestions |
| `retainCompatibleJobs` | `true` | Keep identical in-flight read prefetch across revisions |
| `inFlightWaitMs` | `25` | Hard cap for a formal read waiting on matching in-flight work (0 disables) |
| `searchReuseEnabled` | `false` | Exact grep reuse (TTL 3s, off by default) |
| `extraModelCallsPerTurn` | `0` | Per-turn extra model prediction budget |
| `networkPrediction` / `persistentLearning` | `false` / `false` | Predictive networking / persisted behavior learning |
| `auditFile` | `''` | Optional local state/audit file path |

### Privacy and reliability

- The plugin performs read-only operations; any missed or stale prediction falls back to native DSH tools.
- Intent memory is session-memory only by default, expires after 30 minutes, and clears on session disposal or plugin disable. It does not store hidden reasoning, file contents or full tool results.
- Dashboard → `Clear learned preferences`, or `POST /api/speculative/privacy/clear`, clears local preference counters.
- Audit entries carry hashed targets only; diagnostics export recursively redacts paths, content and arguments.
- Local state files are written only when `auditFile` is configured; SQLite prediction history requires explicit `persistentLearning=true`.
- No external model provider is bundled; A4 model-assisted prediction is unavailable by default.

More: [Privacy](docs/PRIVACY.md) · [FAQ and troubleshooting](docs/FAQ.md)

### Known limits

- Intent prediction is local rules + in-session feedback + tool trajectories across 8 domains: coding, learning, docs, papers, fiction, data, products and daily questions. With insufficient context it returns nothing instead of inventing intent.
- SWAN range tiers cover exact ranges, adjacent extension, 128-line blocks, full small files (≤96KiB) and up to one related test/spec file heuristic.
- Verified cached read fragments can be joined; gaps or conflicting overlaps fall back to native.
- Range tiers use fixed thresholds today, not historical hit-rate adaptation. Gaps are not yet fetched independently in the background.
- `searchReuseEnabled` is off by default because TTL is not a workspace-version guarantee. `git.status/diff/show` currently do not treat equal HEAD as proof of equal worktree.
- Real screenshots and human visual/aesthetic review have not been done; UI is covered by deterministic render tests and authenticated own-`specweb` HTTP startup verification.

### Development

```powershell
node --test "test/*.test.mjs"      # 158 tests
node tools/release-evidence.mjs    # product gate -> research/release-evidence.json
```

The release gate checks install/enable/disable/uninstall, real DSH core behavior, reuse correctness, intent/file invalidation, native fallback, no hidden fees, bounded caches and usable UI. A 300-scenario live paired study is optional performance research, not a release blocker.

Layout: `index.js` / `client.js` (Host and client entry points), `src/`, `test/`, `benchmarks/`, `research/`, `docs/`.

License: MIT.
