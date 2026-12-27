<p align="center">
  <img src="showcase/banner.svg" alt="DSH Speculative — 提前准备，只在仍然匹配时复用" width="100%">
</p>

<h1 align="center">DSH Speculative</h1>

<p align="center">
  <strong>提前准备。只在仍然匹配时复用。</strong>
</p>

<p align="center">
  DSH Speculative 以插件形式为 DeepSeek Harness 提供预测式运行时。<br>
  它从任务和工具事件中判断下一步需求，在后台准备只读材料。即使没有打开聊天界面，预测也可以运行。<br>
  <sub>预测错误、过期或不匹配的结果会被直接丢弃，始终以 DSH 原生工具执行作为兜底。</sub>
</p>

<p align="center">
  <a href="https://github.com/hccccc01333/dsh-speculative/releases/tag/v6.0.0"><img alt="GitHub Release" src="https://img.shields.io/github/v/release/hccccc01333/dsh-speculative?style=flat-square&amp;logo=github&amp;logoColor=white&amp;color=2f6fed"></a>
  <img alt="Tests" src="https://img.shields.io/badge/tests-538%20passed-2eaa72?style=flat-square&amp;logo=githubactions&amp;logoColor=white">
  <img alt="DSH" src="https://img.shields.io/badge/DSH-0.3.0--rc.2%2B-2f6fed?style=flat-square">
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/github/license/hccccc01333/dsh-speculative?style=flat-square&amp;logo=opensourceinitiative&amp;logoColor=white&amp;color=2eaa72"></a>
</p>

<p align="center">
  <a href="https://github.com/hccccc01333/dsh-speculative/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/hccccc01333/dsh-speculative?style=social"></a>
  <a href="https://github.com/hccccc01333/dsh-speculative/network/members"><img alt="GitHub forks" src="https://img.shields.io/github/forks/hccccc01333/dsh-speculative?style=social"></a>
  <a href="https://github.com/hccccc01333/dsh-speculative/issues"><img alt="Issues welcome" src="https://img.shields.io/badge/issues-welcome-ff69b4?style=flat-square&amp;logo=github&amp;logoColor=white"></a>
</p>

<p align="center">
  <a href="README.md">English</a> · <a href="https://github.com/hccccc01333/dsh-speculative/releases/tag/v6.0.0">Release v6.0.0</a> · <a href="docs/FAQ.md">常见问题</a> · <a href="docs/PRIVACY.md">隐私说明</a>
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
dsh plugin --profile my-profile add "github:hccccc01333/dsh-speculative#v6.0.0"
dsh --profile my-profile --dump-config
```

最后一条应该能看到 `dsh-speculative` 并且 `enabled: true`。

Desktop 用户可以在 DSH 插件管理器里添加同一个 GitHub 包，或执行：

```powershell
dsh plugin --profile desktop add "github:hccccc01333/dsh-speculative#v6.0.0"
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

## 6.0.0 · 从预测到接管

开启 **proactiveHints** 后，项目回答下方会预演最多三个方向。读过异步代码后，可以展开回归方向，查看取消、异常等具体检查项。输入文字可聚焦方向，也可以直接选择。Tab 填入草稿，五分钟内在原工作区和同一会话原样发送，下一轮才接管。**harnessContext** 控制是否把简报带进模型请求。待验证的用例不会计为测试通过。

[范围与视觉设计](docs/V6_ACCEPTANCE.md) · [宿主融合安装](docs/HOST_INTEGRATION.md)

### 可选的会话级预测

在 DSH Web 的插件设置中打开「用当前会话模型预测下一句」。可进一步打开「结合最近几轮，提前预测」，保存后从下一轮开始生效。空输入框里的浅色文字是建议。看到「模型 · Tab」后可按 Tab 填入，按 → 分段采纳，按 Esc 忽略。输入框仍由你控制。

多轮模式允许当前模型参考本会话最近四轮公开问答节选和工具成败次数。每轮共用至多一次可能计费的额外请求。另可单独开启「复用主会话请求前缀」，允许同一模型再次接收可能包含项目资料的系统指令和工具声明，可能增加输入费用。三项默认关闭。详见[操作与限制](docs/VISUAL_FEEDBACK.md)和[隐私说明](docs/PRIVACY.md#optional-next-message-prediction)。

[会话级预测](docs/SESSION_PREDICTION.md)也支持在本地核对明确的人均金额。发现简单均摊疑点时，空输入框会给出带算式的核对草稿。

## 5.0.0 · 宿主融合

[构建独立的 DSH Web 运行时](docs/HOST_INTEGRATION.md)，在已适配的 0.3.0-rc.5 宿主中体验原生回答内的流式预览、技能与插件排序、首页恢复及自动化接续。普通插件保留兼容展示。展开本轮记录可追踪匿名文件编号、材料变更和子任务原句传递。

## 4.1.0 · 先编辑，再发送

打开「上下文预测与下一步建议」，输入「管理任务：访谈；调研；汇报 依赖1,2」，在发送前安排前置项。输入「按章节分析：内存占用；缓存失效；并发冲突」，已出现的章节会逐项点亮。文档预览可触发一次受限的本地预读。[查看操作和限制](docs/VISUAL_FEEDBACK.md)

## 4.0.0 · 预测式 Harness

输入项目分析、销量数据或任务分工，观察候选如何变成可操作的工作区。开启「上下文预测与下一步建议」后，可在输入框和回答中观察材料准备、真实命中、失败回退和子任务执行。工作区记忆单独授权。[查看运行演示](https://github.com/hccccc01333/dsh-speculative/releases/tag/v4.0.0) · [场景与边界](docs/VISUAL_FEEDBACK.md)

## 3.2.0 · 连续预测

在输入框键入「帮我分析这个项目」，再输入「性能」观察候选改写。打开上下文建议后，回答过程中会逐步显示列表、趋势和代码差异。完整回答可直接生成筛选表格、行程预算、函数图与依赖清单。[使用方式与宿主边界](docs/VISUAL_FEEDBACK.md)

## 3.1.0 · 预测可视化

在 DSH Web 的插件设置中打开「上下文预测与下一步建议」，开始新一轮。回答期间可看到候选步骤和并行分工。回答结束后展开「本轮记录」，查看实际复用的行号、工具失败、上下文和待核对项。私密输入会关闭此显示。[查看 64 项展示清单及宿主限制](docs/VISUAL_FEEDBACK.md)。

## 3.0.0 · 行内预测

在 DSH Web 输入「先看」，停笔后查看光标旁的浅色续写。按 **→** 插入一段，按 **Tab** 或点击「接受」填入剩余文字，按 **Esc** 忽略。只在显示分段提示时接管方向键。发送仍由你控制。

基础补全默认在本地运行。在「插件 → Speculative」开启「上下文预测与下一步建议」并保存，可在回复完成后看到下一句，还可随输入预览相关文件、改动片段和任务计划。切到「私密输入」可关闭草稿预测。[交互范围与兼容性](docs/PREDICTIVE_UI.md#v30)

## 2.5.0 · 预测式任务接力

当 DSH 修改了文件，下一步可能是审查改动。打开「未来画布」即可查看准备好的计划。开启输入建议后，回答下方也可以查看。选择「填入草稿」后仍可修改。按原文发送，插件才接续这份计划并在画布里显示实际工具结果。修改后发送则按新任务处理。[使用方法与验证边界](docs/HARNESS_PREDICTION.md#v25-预测式任务接力)

## 2.4.0 · 双向预测交互

开启输入建议，在回答生成时输入「第二个方案如果和第三个结合」，查看并排方案、成本与风险依据，选择方向后追加可编辑草稿。改变意图时暂停冲突的预测准备。默认仅本地感知，实时协作和主动引导需要明确授权，私密输入可关闭草稿采集。[模式与使用边界](docs/HARNESS_PREDICTION.md#v24-双向预测交互)

## 2.3.0 · 工作区记忆（随 2.4.0 发布）

在「未来画布 → 工作区记忆」为当前目录单独开启长期记忆。安排「明天回归测试 V2.3」，重启后在同一目录输入「继续」，开启主动提示后可直接补全回归计划。可查看中断任务、习惯和项目依赖，纠正建议或忘记此工作区。默认关闭，不保存聊天原文，不自动发送。[使用说明](docs/HARNESS_PREDICTION.md#v23-工作区记忆)

## 2.2.0 · 预测决策与自适应学习

同一会话里两次完成「开发 → 验收」后，下一次开发完成时输入「继续」，可获得回归计划的草稿补全。需要开启主动建议和本地学习。接受只会追加文字。已观察的项目脚本、测试引用、工具错误和可用技能会改变后续建议。

无界面任务同样受益。重复预读没有被使用，或验证耗时抵消了预计收益时，插件会暂时跳过准备，再用较小范围试读。[决策依据和验证范围](docs/HARNESS_PREDICTION.md#v22-决策和学习)

## 2.1.0 · 改动后的预测与准备（随 2.2.0 发布）

DSH 的搜索或读取结果中出现测试文件对源码的直接引用后，成功修改该源码会触发一次受限预读。检查影响和准备回归可以共用这份材料。无需打开聊天，也不会执行测试命令。下一次正式读取时重新验证文件、目录、工具和范围，校验失败就交回 DSH 处理。

开启主动建议后，输入「检查」可看到与已确认测试文件数量相符的补全。接受只会写入草稿。[服务接口、开关与实测范围](docs/HARNESS_PREDICTION.md)

## 2.0.0 · 预测式认知层（随 2.2.0 发布）

[Harness 预测服务](docs/HARNESS_PREDICTION.md)在无界面任务中也能运行。它根据任务、项目特征、日期、当前工具和技能目录准备下一步。当文件搜索仅命中一个安全候选时，可以提前读取开头，并在正式请求时重新验证。跨会话学习和向模型追加上下文均需单独开启。

在「插件 → Speculative」开启「上下文预测与下一步建议」并保存。最新回答下方可以直接勾选访谈改进项，复制清单，或仅将勾选项和追问填入草稿。发送「对比销量：春季24件，夏季36件，秋季42件」，还能在回答下改数值、看图表和还原。互动内容仅在当前对话界面临时显示。

「未来画布」先展示一个建议，点「填入草稿」可以检查并修改，点「稍后」放入本会话收件箱。想换方向时，打开另一项的「••• → 优先」。开启输入建议后，回答下方的推荐会跟随你的选择，轮末扩展不可用时退回输入区。浅色补全文字只在接受后写入，消息由你发送。

**试用下一轮结果预测**　开启建议并使用均衡模式，发送「分析销量：东区40件，西区60件」。插件在 DSH 接收请求时就准备占比和差额。等回答完成，输入「最高和最低差多少？」即可看到已准备的 20 件，无需发送。仅限支持的结构化输入，详见[验证步骤与限制](docs/PREDICTIVE_UI.md)。

试着发送「给我两个方案，改善新用户第一次使用的体验。每个方案用标题和三条要点」。回答下方点「展开」，可并排改写、勾选并合并不同方案。工作区也能根据内容准备表格、文字编辑器、四则计算器或线性流程图。编辑仅临时保留，切换会话或开始打字前请先复制或填入草稿。

[实机界面对照](showcase/README.md) · [设计手册与参考资料](docs/PREDICTIVE_UI.md)

「预测回放」会区分画布调整、预读、正式读取复用和原生读取。

均衡模式根据本会话的实际结果调整空闲任务上限和提示频率。主动建议默认关闭。详见[联动流程与策略](docs/ROADMAP.md)。

## 1.7.0 · 未来记忆

打开「未来画布 → 未来记忆」。连续两次先讲解概念、再出练习题，第三次讲解完成后即可看到练习建议和依据。点「稍后」可将方向放进收件箱，中断的任务也能恢复到空草稿。

展开「调整方向」，在画布指令框输入「以后都按这个流程来」，检查并编辑工作流。默认仅在本会话使用，跨会话保存、生成 Skill 预览和下载 `SKILL.md` 分别确认。插件不会自动安装或执行 Skill。[查看用法与限制](docs/ROADMAP.md) · [隐私说明](docs/PRIVACY.md)

## 1.6.0 · 认知增强

开启「上下文预测与下一步建议」后，输入框会显示一条带理由的建议。试着发送「用第一人称写小说」，下一轮输入「请续写下一章」。你可以改写提醒、填入草稿或忽略，发送由你决定。该功能默认关闭。

发送「对比销量：春季12件，夏季18件」，再打开「未来画布」，展开数据对比就能修改数值并查看图表。还可试用房贷试算和匀速运动实验。三种工具均在本地运行，无需开启主动建议或额外调用模型。[查看使用示例](docs/ROADMAP.md)

## 1.5.0 · 未来画布

打开 DSH 右侧边栏，在新标签页选择「未来画布」。发送目标后可查看后续方向和共享材料。打开「•••」即可保留、调整优先级或取消，选中两个标题后可以合并。在「调整方向」的指令框输入「如果不使用服务器呢？」可在本地推演假设。

「调整方向 → 查看关联」显示方向之间的关联。「填入草稿」只写入空闲的空输入框，由你检查后发送。「预测回放」对照实际发送的内容和先前建议。关闭画布后停止轮询。无需开启主动建议，也不额外调用模型。[查看使用示例](docs/ROADMAP.md)

## 1.4.0 · 预测式对话

开启「上下文预测与下一步建议」后，等待回答时可看到简短的目标和工具预测。正式回答到达后，这些提示会收起。完整回答最多提供一条可编辑追问，展开「换个角度」可查看延伸方向。选中短语后，可在「引用文本」旁点击「举例解释」。这些本地提示默认关闭，单独使用不会增加模型请求。

## 1.3.0 · 预测式输入

在插件页的 **Speculative → 上下文预测与下一步建议** 中开启并保存。空输入框可显示一个未发送的问题。打字时只显示缺少的后缀或一条澄清提示。点击采用后可继续编辑或撤销，仍须手动发送。

例如输入「请用一个生活」，点击「中的例子解释」即可补齐。复杂请求可以展开查看目标和约束。文件名建议只提醒你使用原生附件按钮。详见[实施路线](docs/ROADMAP.md)。

[查看界面演变](showcase/README.md)。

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
| **输入辅助** | 基础行内补全默认开启。基于对话的主动建议默认关闭。显示准备状态前核验当前会话与草稿。 |
| **反馈生命周期** | 分开记录 `displayed/clicked/inserted/edited/submitted/dismissed/abandoned/failed`。点击/插入只是遥测；真实提交才获得完整权重，编辑后提交半分，主动关闭负分，失败/放弃零分；终态只结算一次。 |
| **归因与学习** | 正式 callId 启动时冻结候选；只有工具成功且实际由验证证据提供结果才奖励。原生/工具失败/预测错误/过期不奖励。接受的建议反馈更新本地偏好计数。 |
| **Dashboard** | 输入、隐私和学习设置，运行概览及可展开的诊断。 |
| **安全与回滚** | 只读 adapter、预算、超时、取消、版本/HEAD 验证、显式清理和自动原生回退。 |

## 三档模式

Dashboard 预设保存后立即作用于运行时：

| 模式 | 预取并发 | 空闲准备 | 主动建议 |
| --- | ---: | --- | --- |
| 保守 Conservative | 1 | 关 | 由用户选择 |
| 均衡 Balanced（默认） | 2 | 开 | 由用户选择 |
| 增强 Aggressive | 4 | 开 | 由用户选择 |

额外模型调用、联网预测、跨会话持久学习始终默认关闭；增强模式不会偷偷打开它们。

## 常用配置

所有设置都可选。完整列表和默认值在 [`index.js`](index.js) 的 `readConfig`。

| 配置 | 默认 | 作用 |
| --- | --- | --- |
| `enabled` | `true` | 总开关 |
| `regionReuse` | `verified` | `off` 只走原生 · `shadow` 只记录 · `verified` 才返回验证范围 |
| `idlePrepare` / `nextIntentMode` | `true` / `local` | 本地空闲准备；`off` 关闭，`shadow` 只统计，`model` 无预算时回退本地 |
| `proactiveHints` | `false` | 输入区下一步建议 |
| `dialogueMode` | `local` | 本地感知、私密输入 `private`、授权实时协作 `collaborate` 或主动引导 `guide` |
| `historySearch` / `sharedHistory` | `false` / `false` | 按明确主题检索同目录可见对话 / 共享近期行为模式 |
| `harnessContext` / `predictivePruning` | `false` / `false` | 追加有限预测信息 / 高压力时请求 DSH 裁剪过长的工具输出 |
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
- Dashboard 的 **Clear learned preferences** 或 `POST /api/speculative/privacy/clear` 清空本地偏好、当前预测、收件箱、所有工作区长期记忆及已保存的流程。
- 审计只写哈希目标；Diagnostics 导出递归脱敏敏感字段。
- 新安装默认关闭审计。未配置 `auditFile` 时，Dashboard 设置只在内存中生效。旧配置如显式指定了日志文件，仍会写入新记录，历史日志可能包含明文路径。SQLite 预测历史还须显式打开 `persistentLearning=true`。
- 没有捆绑外部模型 provider；A4 模型辅助默认不可用。

完整说明见 [隐私说明](docs/PRIVACY.md)。

## 6.0.0 验收范围

- 使用 1.3.0 的用户请升级到 1.3.1 或更高版本并重启 DSH，以修复从 `node_modules` 加载失败的问题。
- Windows 和 Ubuntu 上的 Node 22、24 四组 CI 结果见验收记录。[查看 CI 记录](research/ci-evidence.json)
- [发布检查](research/release-evidence.json)会核对候选提交、CI 和实机验收记录。
- 在 DSH 0.3.0-rc.5 的隔离 Web 和无界面环境中，使用本地模拟模型检查安装、启停、联接卸载、行内及句中插入、滚动、原生撤销、草稿隐私、任务接力、预读复用和文件变更后的自动回退。[查看验收范围](research/product-release-evidence.json)

## 已知限制

- 这是轻量本地实现，不是训练模型或论文复现。意图预测基于规则、会话反馈和工具轨迹。
- 1.2.1 的首条依赖链覆盖明确要求检查单个 JS/TS 源文件测试的场景。在 `test/<文件名>.test.*` 中最多选取一个匹配项读取。其他测试目录布局和通用跨文件依赖图尚未覆盖。
- 范围层级目前采用固定大小/提示阈值，还没有根据历史命中率或资源压力自适应调层。
- 多段复用只合并已经验证的缓存片段；缺口会先回退原生并缓存原生返回，还没有独立后台缺口补读。
- 2.5 使用邻近补全。3.0 在兼容的 Web 输入框中使用独立显示层和局部按键处理。
- 默认仅学习本会话反馈。保存工作流和开启工作区长期记忆分别确认。
- Dashboard 概览计数为累计/会话范围，不按自然日重置。
- 画布指令和预测回放使用本地文字匹配，沙盘支持的假设类型有限。禁用插件时，DSH 可能保留已打开的画布标签并提示暂无可用的查看方式。
- 300 场景 live 配对实验是可选性能研究，不作为发布门槛。

## 文档

- [Future UI 产品设计](docs/FUTURE_UI.md) · [DSH 扩展点核查](docs/DSH_EXTENSIONS.md) · [V1.2.1 至 V2.4 实施路线](docs/ROADMAP.md)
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
