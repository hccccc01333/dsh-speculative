<p align="center">
  <img src="showcase/banner.svg" alt="DSH Speculative — 提前准备，只在仍然匹配时复用" width="100%">
</p>

<h1 align="center">DSH Speculative</h1>

<p align="center">
  <strong>提前准备。只在仍然匹配时复用。</strong>
</p>

<p align="center">
  面向 DeepSeek Harness 的本地只读预测式加速插件。<br>
  预测下一步需求与只读工具工作，把高价值需求编译成证据计划，并提前准备。<br>
  <sub>预测错误、过期或不匹配的结果会被直接丢弃，始终以 DSH 原生工具执行作为兜底。</sub>
</p>

<p align="center">
  <a href="https://github.com/hccccc01333/dsh-speculative/releases/tag/v1.2.0-product"><img alt="GitHub Release" src="https://img.shields.io/github/v/release/hccccc01333/dsh-speculative?style=flat-square&amp;logo=github&amp;logoColor=white&amp;color=2f6fed"></a>
  <img alt="Tests" src="https://img.shields.io/badge/tests-166%20passed-2eaa72?style=flat-square&amp;logo=githubactions&amp;logoColor=white">
  <img alt="DSH" src="https://img.shields.io/badge/DSH-0.3.0--rc.2%2B-2f6fed?style=flat-square">
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/github/license/hccccc01333/dsh-speculative?style=flat-square&amp;logo=opensourceinitiative&amp;logoColor=white&amp;color=2eaa72"></a>
</p>

<p align="center">
  <a href="https://github.com/hccccc01333/dsh-speculative/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/hccccc01333/dsh-speculative?style=social"></a>
  <a href="https://github.com/hccccc01333/dsh-speculative/network/members"><img alt="GitHub forks" src="https://img.shields.io/github/forks/hccccc01333/dsh-speculative?style=social"></a>
  <a href="https://github.com/hccccc01333/dsh-speculative/issues"><img alt="Issues welcome" src="https://img.shields.io/badge/issues-welcome-ff69b4?style=flat-square&amp;logo=github&amp;logoColor=white"></a>
</p>

<p align="center">
  <a href="README.md">English</a> · <a href="https://github.com/hccccc01333/dsh-speculative/releases/tag/v1.2.0-product">Release v1.2.0</a> · <a href="docs/FAQ.md">常见问题</a> · <a href="docs/PRIVACY.md">隐私说明</a>
</p>

<p align="center">
  <a href="#为什么做这个插件">为什么</a> · <a href="#工作原理">工作原理</a> · <a href="#快速开始">安装</a> · <a href="#主要能力">主要能力</a> · <a href="#三档模式">模式</a> · <a href="#常用配置">配置</a> · <a href="#已知限制">限制</a>
</p>

> **TL;DR** —— DSH 即将调用一个只读工具时，DSH Speculative 已经在后台把大概率要用的结果准备好了。真正调用到来，如果路径、参数、权限、工作区和版本仍然一致就复用；否则安静回退到原生工具。不写文件、不跑 shell、不自动发送、默认不增加任何模型调用。

---

## 为什么做这个插件

工具调用里有很多真实的本地 I/O 等待：读文件、看最近提交、grep 一个符号、列目录。如果下一步需求已经从你的输入或模型流式生成的工具参数里看得很清楚，等这部分 I/O 就是白白浪费。

DSH Speculative 把这些等待时间拿来做提前准备，**但绝不改变工具调用最终应该得到的结果**。它不是更快的模型，也不是自动写代码的代理；它节省的是本地只读工具的执行时间，前提是预取来得及并且资源没有变化。

## 工作原理

1. **观察** —— 草稿输入、revision、模型流式帧、正式工具生命周期事件。
2. **预测** —— 规则 + 历史 + 工具轨迹 + 本地意图记忆，不发给外部服务。
3. **准备** —— 在同一个前台/后台共享调度器上，只做少量有界的只读任务。
4. **证据规划** —— 预测需求转换为证据需求和准备任务；多个意图共享的文件只编译一次，只有真实存储的结果才标记 ready。
5. **验证** —— 会话/turn/revision、路径、工作区、工具定义、参数、文件版本/摘要或 HEAD、范围完整性。
6. **复用或回退** —— 验证通过的命中才交给正式调用；其余全部回退 DSH 原生工具。

前台调用会抢占后台预测。推测守卫在任何审批之前就拒绝 shell/write 等非只读工具。

<p align="center">
  <img src="showcase/workflow.svg" alt="DSH Speculative 工作流程：观察、预测需求、证据规划、提前准备、统一验证、复用或回退" width="100%">
</p>

## 快速开始

### 从 GitHub 安装（推荐）

```powershell
# 可选：先建一个独立 profile 试
dsh --profile my-profile --from-default-profile sdk
dsh plugin --profile my-profile add github:hccccc01333/dsh-speculative
dsh --profile my-profile --dump-config
```

最后一条应该能看到 `dsh-speculative` 并且 `enabled: true`。

Desktop 用户可以在 DSH 插件管理器里添加同一个 GitHub 包，或执行：

```powershell
dsh plugin --profile desktop add github:hccccc01333/dsh-speculative
```

不需要环境变量，也不依赖本地仓库路径。

### 暂时关闭或卸载

在插件管理器里关闭，或者在 profile overlay 里写：

```yaml
- id: dsh-speculative
  config:
    enabled: false
```

卸载：

```powershell
dsh plugin --profile my-profile remove '@local/dsh-speculative'
```

卸载不会自动删除可选 `.state` 数据文件；需要时手动删除。更多问题看 [FAQ](docs/FAQ.md)。

## 效果图

<p align="center">
  <img src="showcase/dsh-speculative-draft-live.png" alt="真实隔离 DSH：输入过程中，输入框右上方浮动预测条即时显示下一步需求" width="860">
</p>

<p align="center"><sub><strong>输入中的预测式交互：</strong>紧凑浮动条贴在输入框右上方，根据当前草稿实时更新预测（本地临时预览，不调用模型）。</sub></p>

<p align="center">
  <img src="showcase/dsh-speculative-suggestions.png" alt="回答完成后的空闲状态：输入框上方紧凑 Next steps 预测条与真实 Preparing/Prepared 状态" width="860">
</p>

<p align="center"><sub><strong>跨轮预测式交互：</strong>回答完成后，同一条贴着输入框的预测条提供下一步选项与真实准备状态，不覆盖回答正文。</sub></p>

<p align="center">
  <img src="showcase/dsh-speculative-draft-filled.png" alt="点击建议后：文本填入输入框，预测条切换为当前草稿的即时预测，未自动发送" width="860">
</p>

<p align="center"><sub>真实鼠标点击后：草稿填入，预测条立即切换为针对该草稿的预测，不自动发送。</sub></p>

更多素材说明：[showcase/README.md](showcase/README.md)。

## 主要能力

| 能力 | 实际做什么 |
| --- | --- |
| **草稿预测** | 读取输入草稿、规范化路径，预取可能的 `read`、`git.log`、`git.status/diff/show`、`grep`、`glob` 预览。连续打字仍有 900ms 最大等待，同时保留 350ms 防抖。 |
| **流式预测** | 从工具参数片段提前准备 `read`。`grep`、`glob`、`files.list` 和 `git.status/diff/show` 的流式预览需要覆盖整个查询范围的版本信息。标准安装缺少该信息时由原生工具执行。 |
| **兼容任务保留** | 新 revision 到来时，相同资源的在途 read 不重启；不兼容的任务取消。 |
| **在途等待共享** | 正式 `read` 最多等 25ms（`inFlightWaitMs`，0–200）让匹配的在途预取完成，然后仍由统一验证决定是否复用。 |
| **读取复用** | 精确命中与验证通过的范围投影；多个已验证缓存片段可合并、重叠去重。缺口或重叠内容冲突回退原生。 |
| **Git 复用** | `git log` 仅在同 cwd、格式、limit、HEAD 时复用。其他 Git 预览还需验证参数和完整查询范围的版本。 |
| **SWAN 范围策略** | L0 精确提示范围、L1 相邻扩展、L2 有界 128 行块、L3 ≤96KiB 小文件全读；L4 最多预取 1 个可能相关的 test/spec 文件。大文件绝不整读。 |
| **本地意图记忆** | 会话内紧凑记忆，覆盖编程、学习、文档、论文、小说、数据、产品、日常；支持纠正、话题切换、过期、反馈、清空；上下文不足不硬猜。 |
| **草稿意图与正式意图分离** | 打字只更新临时草稿状态；只有观察到真实提交才更新稳定 goal/topic/corrections；清空或放弃草稿不会污染学习到的意图。 |
| **会话隔离预测** | 预测和计划绑定 session/instance/turn/revision；`/api/speculative/next-intents` 只返回经过验证的当前会话；全局统计只含聚合计数。 |
| **动态下一步文案** | 建议结合具体实体与确认目标，不只是一套固定模板：命名测试文件会变成“检查 reuse.js 的相关测试与边界行为”；小说前提会生成具体续写方向。 |
| **意图 → 证据计划** | 空闲时多个意图共享同一文件的有界读取。代码、文档、论文、表格分别读取前 128、96、192、1 行，纯对话不调用工具。预计收益只用于调度，不计入实际节省时间。 |
| **证据池与结构元数据** | 只保存有界引用；真实存储后的 read 结果派生文档标题索引、论文章节索引、代码符号索引、CSV/TSV 字段 schema；不复制原始正文进证据池。 |
| **空闲准备** | 稳定空闲 1.5 秒后按当前模式预算准备有界低成本任务；打字、提交、工具/模型/会话活动立即使任务让出。 |
| **主动下一步建议** | 默认关闭；开启后仅在空输入框、当前会话内显示最多 3 条建议。按钮显示真实计划状态 `Preparing n/n`、`Prepared n/n`、`Context ready`；点击只通过 `inputActions.setDraft` 填入可编辑草稿，绝不自动发送。 |
| **反馈生命周期** | 分开记录 `displayed/clicked/inserted/edited/submitted/dismissed/abandoned/failed`。点击/插入只是遥测；真实提交才获得完整权重，编辑后提交半分，主动关闭负分，失败/放弃零分；终态只结算一次。 |
| **归因与学习** | 正式 callId 启动时冻结候选；只有工具成功且实际由验证证据提供结果才奖励。原生/工具失败/预测错误/过期不奖励。接受的建议反馈更新本地偏好计数。 |
| **Dashboard** | 工作概览、当前预测（内容/来源/状态）、个性化设置、隐私与学习控制、调度任务诊断与耗时图。 |
| **安全与回滚** | 只读 adapter、预算、超时、取消、版本/HEAD 验证、显式清理和自动原生回退。 |

## 三档模式

Dashboard 预设保存后立即作用于运行时：

| 模式 | 预取并发 | 空闲准备 | 主动建议 |
| --- | ---: | --- | --- |
| 保守 Conservative | 1 | 关 | 关 |
| 均衡 Balanced（默认） | 2 | 开 | 关 |
| 增强 Aggressive | 4 | 开 | UI 自动打开 |

额外模型调用、联网预测、跨会话持久学习始终默认关闭；增强模式不会偷偷打开它们。

## 常用配置

所有设置都可选。完整列表和默认值在 [`index.js`](index.js) 的 `readConfig`。

| 配置 | 默认 | 作用 |
| --- | --- | --- |
| `enabled` | `true` | 总开关 |
| `regionReuse` | `verified` | `off` 只走原生 · `shadow` 只记录 · `verified` 才返回验证范围 |
| `idlePrepare` / `nextIntentMode` | `true` / `local` | 本地空闲准备；`off` 关闭，`shadow` 只统计，`model` 无预算时回退本地 |
| `proactiveHints` | `false` | 输入区下一步建议 |
| `retainCompatibleJobs` | `true` | 同资源在途读取跨 revision 保留 |
| `inFlightWaitMs` | `25` | 正式 read 等待匹配在途任务的硬上限 |
| `searchReuseEnabled` | `false` | 控制流式和草稿提交后的 grep 复用。开启后仍须验证查询范围版本，缓存保留 3 秒。 |
| `extraModelCallsPerTurn` | `0` | 每轮额外模型预测调用硬上限 |
| `networkPrediction` / `persistentLearning` | `false` / `false` | 预测性联网 / 持久化行为学习 |
| `auditFile` | `''` | 可选本地审计/状态位置 |

## 数据与隐私

- 插件只做只读操作，不写项目文件、不跑 shell、不自动发送消息。
- 意图记忆默认只在会话内存，30 分钟过期，会话销毁或插件禁用即清。不保存模型隐藏推理、文件全文或完整工具结果。
- 草稿文本在确认提交前只是临时状态；EvidencePool 只保存引用与有界结构元数据（标题/符号/schema），不保存原始正文。
- Dashboard 的 **Clear learned preferences** 或 `POST /api/speculative/privacy/clear` 清空本地偏好计数和当前预测。
- 审计只写哈希目标；Diagnostics 导出递归脱敏敏感字段。
- 新安装默认关闭审计。未配置 `auditFile` 时，Dashboard 设置只在内存中生效。旧配置如显式指定了日志文件，仍会写入新记录，历史日志可能包含明文路径。SQLite 预测历史还须显式打开 `persistentLearning=true`。
- 没有捆绑外部模型 provider；A4 模型辅助默认不可用。

完整说明见 [隐私说明](docs/PRIVACY.md)。

## 上一发布版本 1.2.0 的验证结果

- `node --test "test/*.test.mjs"` → **166 / 166 通过**。
- 产品发布检查 `node tools/release-evidence.mjs` → `1.2.0` **GO**，missing `[]`。
- 发布提交 `b329143` 的 hosted CI（run `51789856764`）Node 22/24 × Windows/Ubuntu 全部成功。
- 全新 profile `specinstall12` 从 GitHub 安装得到 `1.2.0`，`--dump-config` 显示 `dsh-speculative enabled: true`。
- 独立项目内 `DSH_HOME` + 独立 headless Edge 真实界面走查：实际输入/回车提交后显示建议，真实鼠标点击建议填入可编辑草稿；后端反馈仅记录 clicked+inserted，submitted 为 0，未自动发送；临时截图查看后已删除。
- 逐项完成/部分/宿主受限的发布审查：[`research/v1.2-release-review.md`](research/v1.2-release-review.md) · [`真实浏览器验证证据`](research/v1.2-ui-verification.json)。

## 已知限制

- 这是轻量本地实现，不是训练模型或论文复现。意图预测基于规则、会话反馈和工具轨迹。
- 1.2.1 的首条依赖链覆盖明确要求检查单个 JS/TS 源文件测试的场景。在 `test/<文件名>.test.*` 中最多选取一个匹配项读取。其他测试目录布局和通用跨文件依赖图尚未覆盖。
- 范围层级目前采用固定大小/提示阈值，还没有根据历史命中率或资源压力自适应调层。
- 多段复用只合并已经验证的缓存片段；缺口会先回退原生并缓存原生返回，还没有独立后台缺口补读。
- 主动建议已具备会话隔离、真实计划进度与 basic 门禁（confidence ≥ 0.6 + 空草稿 + 开关）；完整时机/证据证明与每 N 轮节流仍部分。
- 个性化反馈是本地计数；跨会话持久学习默认关闭且尚未完整建设。
- Dashboard 概览计数为累计/会话范围，不按自然日重置。
- 浅色主题已在独立真实浏览器中完成视觉检查；按操作者要求，验证截图查看后已删除、不保留。深色主题真实截图及人工多会话连续切换点击仍仅由自动化测试覆盖。
- 300 场景 live 配对实验是可选性能研究，不作为发布门槛。

## 文档

- [Future UI 产品设计](docs/FUTURE_UI.md) · [DSH 扩展点核查](docs/DSH_EXTENSIONS.md) · [V1.2.1 至 V2.0 实施路线](docs/ROADMAP.md)
- [常见问题与故障排查](docs/FAQ.md)
- [隐私说明](docs/PRIVACY.md)
- [V1.2 发布审查](research/v1.2-release-review.md)
- [独立真实浏览器 UI 验证](research/v1.2-ui-verification.json)
- [产品发布证据](research/product-release-evidence.json)
- [架构与详细说明](docs/ARCHITECTURE.md)
- [参与贡献](CONTRIBUTING.md)

## 参与和反馈

欢迎在 [GitHub Issues](https://github.com/hccccc01333/dsh-speculative/issues) 提交可复现的问题。新功能保持只读预测和原生回退；新增配置必须有行为测试；未真实验证的能力不写成已完成。

## 许可证

[MIT](LICENSE)
