# DSH Speculative 实施路线

从 V1.2.0 起步，先解决「准备状态能否相信」，再解决「何时值得提示」，最后扩展到会话协作和长期学习。V1.2.1 已通过[发布验收](https://github.com/hccccc01333/dsh-speculative/blob/v1.2.1/research/release-evidence.json)。V1.3.1 已通过[发布验收](https://github.com/hccccc01333/dsh-speculative/blob/v1.3.1/research/release-evidence.json)。V1.4 已通过[发布验收](https://github.com/hccccc01333/dsh-speculative/blob/v1.4.0/research/release-evidence.json)，V1.5 已通过[发布验收](https://github.com/hccccc01333/dsh-speculative/blob/v1.5.0/research/release-evidence.json)。V1.6 已通过[发布验收](https://github.com/hccccc01333/dsh-speculative/blob/v1.6.0/research/release-evidence.json)。V1.7 已通过[发布验收](https://github.com/hccccc01333/dsh-speculative/blob/v1.7.0/research/release-evidence.json)。V2.0 至 V2.2 的功能随 [v2.2.0](https://github.com/hccccc01333/dsh-speculative/releases/tag/v2.2.0) 一同发布。V2.3 工作区记忆和 V2.4 双向预测交互随 [v2.4.0](https://github.com/hccccc01333/dsh-speculative/releases/tag/v2.4.0) 发布。预测式任务接力随 [v2.5.0](https://github.com/hccccc01333/dsh-speculative/releases/tag/v2.5.0) 发布。实际版本以 [package.json](../package.json) 和发布记录为准。

[预测式运行时](HARNESS_PREDICTION.md) · [交互设计](FUTURE_UI.md) · [DSH 扩展点核查](DSH_EXTENSIONS.md) · [产品工程原则](../AGENTS.md)

## V3.0 行内预测

1. 在原生输入框显示匹配、续写和接受动效，优先保留正常输入、选区与撤销。
2. 用已有预测服务与最新可见回答生成下一步，随草稿方向切换预览。把计划、回答摘录和实际完成的预读分开标注。
3. 对有外部状态的预测重新校验，保留任务接力、双向预测和可选画布。用户选择发送时才接续。

实现与检查见[交互手册](PREDICTIVE_UI.md#v30)和[宿主核查](DSH_EXTENSIONS.md)。本地验收使用 Windows、DSH Web 与 CLI 0.3.0-rc.5 和本地模拟模型，覆盖原生光标、行内与句中插入、键盘撤销、按意图切换文件、预读、窄屏和减少动效。详见[验收记录](../research/product-release-evidence.json)和[发布门禁](../research/release-evidence.json)。

## 产品方向

DSH Speculative 的长期目标是成为 Harness 的预测式运行时。每个宿主能力都可以参与预测，输入框、工具、工作区和团队共享任务状态。用户尚未输入时，也可以依据已经发生的事件提前准备。预测失误时，用户仍然能按原来的方式完成任务。

## 版本顺序

| 版本 | P0 核心交付 | P1 后续能力 | P2 条件成熟后验证 |
| --- | --- | --- | --- |
| V1.2.1 工程基础 | 文件身份精确匹配、证据生命周期与有效性验证、任务过期和内存回收 | 实际取消与任务状态同步、差异化证据准备策略、动态预测收益计算、多工具依赖执行 | — |
| V1.3 Predictive Input | 未来输入框、实时输入补全、呼吸式输入框、意图显影、意图差分 | 表达增强、需求歧义检测、附件预测 | — |
| V1.4 Predictive Conversation | 意图回声、幽灵工具流 | 智能追问、语义旁注、知识延伸、未来对话渐变、理解障碍检测 | 候选答案、幽灵段落 |
| V1.5 Future Canvas | 动态未来分支、多分支公共资源准备、自然语言分支控制 | 未来锁定、未来合并、未来折叠、预测回放 | 未来磁场、未来沙盘 |
| V1.6 Cognitive Augmentation | 潜在需求发现、预测式能力发现、遗忘补偿 | 预测式任务补全、返工与分歧预测、预测式个人纠错、预测式答案适配 | 预测式交互生成 |
| V1.7 Future Memory | 个性化意图预测、行为转移学习 | 预测式任务恢复、工作流学习、工作流结晶、自动生成 Skill | 未来收件箱 |
| V2.0 Predictive Cognitive Layer | 输入、对话、执行、认知辅助、记忆与画布联动 | 按运行证据调整默认策略 | — |
| V2.1 Predictive Runtime（2.2.0） | 无界面事件感知、多步推演、共享准备、验证复用 | 跨功能复用同一任务计划 | 新能力按风险分级接入 |
| V2.2 自适应决策（2.2.0） | 任务交接、收益估计、能力排序 | 对无收益的准备降频，利用反馈调整建议 | 本地学习与可控开销 |
| V2.3 工作区记忆（随 V2.4 发布） | 长期任务、习惯、日期和依赖关系 | 在新会话中接续同一项目的工作 | 逐目录确认与可控遗忘 |
| V2.4 双向预测交互（已发布） | 同步感知公开回答与输入意图 | 回答时推演、编辑时调整、确认后接续 | 草稿隐私与原生步骤边界 |
| V2.5 预测式任务接力（已发布） | 正式任务、工具结果和项目线索 | 提前准备下一项任务，在确认后接续 | 复查工作区、能力与实际执行结果 |

## 第一阶段 · V1.2.1

[意图准备引擎](../src/planning/intent-preparer.ts) 将 ready 限定为本次所需的材料已覆盖。[入口](../index.js) 展示进度前复查记录，[正式读取](../src/reuse.js) 仍独立校验，失败时走原生工具。V1.2.1 已实现以下七项。

| 能力 | 实现与验证边界 |
| --- | --- |
| 文件身份 | 用会话、实际工作区、任务代次和完整规范路径认领记录，保留大小写。核对设备、文件号、创建及变更时间、大小、模式和可用的宿主身份。无法确定的路径不参与准备。 |
| 证据有效性 | [证据池](../src/execution/evidence-pool.ts) 持有[缓存](../src/store.js)记录编号、摘要、行范围、到期时间和结构摘要。记录淘汰、范围不全、权限或版本变化都会阻止就绪。 |
| 到期与回收 | 每会话仅保留当前一代，最多 3 个计划、4 项任务。会话上限取配置与 128 中较小值，证据最多 512 条。计划最长 15 分钟，证据最长 10 分钟且不晚于缓存过期。过期、替换和销毁均解除引用。 |
| 取消同步 | [预取器](../src/prefetch.js) 和[调度器](../src/execution/scheduler.ts) 传递取消信号。队列中的任务可撤回，运行中任务等工具实际返回后确认停止。 |
| 差异化准备 | 代码、文档、论文文本和表格分别读取前 128、96、192、1 行。纯对话只引用已确认上下文。 |
| 预计收益 | 用意图置信度和会话命中反馈估算概率，乘预计等待时间，再扣除校验与队列争用开销。少于 3 次原生读取时使用 40 ms 先验，最多安排 2 项任务。收益非正不调度，估算不计入实测节省。 |
| 工具依赖 | 明确要求检查单个 JS/TS 源文件的测试时，[任务图](../src/planning/task-graph.ts) 先通过只读适配器查找 `test/<文件名>.test.*`，再选一个工作区内的匹配项有界读取。预算不足、越界、工具缺失、结果不完整或无匹配时停止。发现结果不服务正式查询。 |

调用 `POST /api/speculative/prepare/cancel` 时传入 `sessionId`、`taskId`。多方共享时传入 `intentId` 仅撤回该意图，不传则保留共享任务。返回的 `status` 为 `shared`、`requested`、`stopped`、`inactive` 或 `unknown`，仅确认停止时 `canceled` 为真。任务编号从 `GET /api/speculative/next-intents?sessionId=…` 取得。

回归入口包括[计划和时钟测试](../test/v121-preparation.test.mjs)、[模拟宿主集成测试](../test/v121-integration.test.mjs)、[原有计划测试](../test/v12-planner.test.mjs)与[客户端测试](../test/client.test.mjs)。以下命令只读取仓库样本，不清理文件。

```sh
node --permission --allow-fs-read=* --test --test-isolation=none test/v121-preparation.test.mjs test/v121-integration.test.mjs test/v12-planner.test.mjs test/client.test.mjs
```

## 第二阶段 · V1.3 Predictive Input

从 **1.3.0** 起，在插件页的 Speculative 标签打开「输入补全与下一步建议」并保存。默认关闭，切换准备模式不会替用户打开。未配置持久化时，设置仅本次运行有效。

| 能力 | 实现与可复验行为 |
| --- | --- |
| 未来输入框 | 会话空闲时选取一个置信度至少 0.6 的有效问题，短句通过原生占位显示。占位不可用或内容过长时退到邻近按钮。输入后撤下。 |
| 实时补全 | 结合当前会话的预测和本地短语匹配后缀。输入「请用一个生活」可接受「中的例子解释」。仅在草稿末尾的折叠选区插入，再次核对版本、位置与会话。支持原生撤销。 |
| 呼吸式状态 | 调度器开始执行后才显示准备中。正式读取前仍独立校验。关闭动态效果时保留文字和静态线条。 |
| 意图显影 | 对复杂请求显示目标，展开可查看显式约束和有依据的推测。简单请求保持安静。 |
| 意图差分 | 从「分析结构与性能，保留原有功能」删去「与性能」会短暂显示「移除 性能」。差分描述文字变动，不承诺后台任务已停止。 |
| 表达增强 | 为讲解、续写、周报、修复等常见请求推荐例子、叙述视角、受众或回归测试要求。全部需主动采用。 |
| 歧义检测 | 识别缺少对象、改版时保留流程、禁止修改与要求修改并存等情况。只有明确的可选约束提供插入动作。 |
| 附件预测 | 仅提示用户已提及的文件名。选择文件与上传仍由 DSH 原生操作完成。 |

客户端单一入口为 [conversation.input.dock](../client.js)，使用宿主的 captureInsertion 和 insertText。没有安全行内装饰与键盘仲裁接口时，显示邻近后缀，保留原生 Tab。提交尝试可以准备事务，只有宿主领取用户消息后才确认意图。已插入的建议如被全部改写，不据此推断采用。

[客户端回归](../test/client.test.mjs)和[宿主集成回归](../test/v121-integration.test.mjs)覆盖以上交互。Windows 隔离 DSH Web 0.3.0-rc.5 实测包括占位、鼠标与键盘接受、撤销、编辑后发送、工作区文件读取、深浅主题和 420 像素窄屏。输入法组合通过浏览器模拟。发送失败和跨工作区迟到响应使用自动化测试。宿主使用本地脚本模型，未验证付费模型性能。详见[实机验收记录](https://github.com/hccccc01333/dsh-speculative/blob/v1.3.1/research/product-release-evidence.json)和[发布检查](https://github.com/hccccc01333/dsh-speculative/blob/v1.3.1/research/release-evidence.json)。

## 第三阶段 · V1.4 Predictive Conversation

**1.4.0**。沿用「插件 → Speculative → 输入补全与下一步建议」开关，默认关闭。采用只写入可编辑草稿，发送由用户决定。

| 能力 | 行为与边界 |
| --- | --- |
| 意图回声 | 复杂请求等待超过 350 毫秒时，显示「我的理解」和用户写明的约束。首段可见文字、工具执行、错误、中断或超时即收起。 |
| 幽灵工具流 | 在目标下用虚线标记可能读取的文件或提交历史。仅预测方向，实际调用和结果由 DSH 工具流呈现。 |
| 智能追问 | 只针对最新完成且具有正式消息 ID 的回答。优先追问文中的概念、方案取舍、验证方法或边界。与空白占位互斥。 |
| 语义旁注 | 主动选中短文本，在原生「引用文本」旁点击「举例解释」。写入前重新检查选区、会话、草稿和光标。引用扩展不可用时保留原有编辑器。 |
| 知识延伸 | 展开「换个角度」查看与当前问题相关的思考方向。已有例子时优先提示反例或边界。 |
| 未来对话渐变 | 对候选问题做轻量渐变，明确标为「可以追问」。尊重减少动态效果设置。 |
| 理解障碍检测 | 只依据「没听懂」「太抽象」等文字信号建议换个比喻或拆解步骤。不会推断用户能力。 |

**条件功能**　候选答案和幽灵段落仍关闭。当前实现不生成额外回答，不处理隐藏推理，不写入正式历史。没有可靠段落锚点时使用原生选区和输入区，避免改动消息正文。

**版本验证**　[客户端回归](../test/client.test.mjs)覆盖迟到点击、历史加载、重试、权限、超时、选区变化与可选扩展缺席。在 Windows 隔离 DSH Web 0.3.0-rc.5 中用实际打包安装的插件、Edge 和延迟响应的本地脚本模型，核对了回声与工具预测、正式回答后的单条追问、停止生成、选区解释、撤销和 420 像素暗色窄屏。切回旧会话时不重放之前显示的追问。模型返回一次 503 时，重试过程和恢复后均未重复提示。详见[实机验收记录](https://github.com/hccccc01333/dsh-speculative/blob/v1.4.0/research/product-release-evidence.json)和[发布检查](https://github.com/hccccc01333/dsh-speculative/blob/v1.4.0/research/release-evidence.json)。

## 第四阶段 · V1.5 Future Canvas

**1.5.0**。在 DSH 右侧边栏的新标签页选择「未来画布」。无需打开主动建议。插件不会主动展开右栏，隐藏或关闭标签就停止轮询。宿主缺少右栏服务时，输入和聊天继续工作。

1. 发送具体目标，如「总结 sample.txt 的内容」。只从 DSH 已接收的用户消息生成方向。画布列出目标、两到三个初始方向和未决问题。共享材料只展示一次，字母对应各个使用方向。
2. 点击方向标题选中它，或用 Tab 和回车操作。在**画布指令框**输入「这个方向先保留」「这个不用准备」「先研究产品价值」或「回到刚才那个方向」。对象不唯一时须先选择。旧方向恢复时重新检查现有材料，跨轮锁定只携带方向，不携带旧的就绪状态。
3. 选择两个方向后输入「把这两个方向结合起来」。合并保留来源和已识别的约束冲突。只要仍有方向需要同一材料，取消就不会打断共用读取。输入「直接给我最终方案」折叠为首选方向，点「填入草稿」后仍由用户决定是否发送。原生确认、权限和已有草稿不受影响。
4. 「磁场」按本地预测相关性和显式优先级排列方向。正向预估收益放大节点，虚线连接共享任务，实线连接目标与合并来源。没有估算依据时不展示数值。
5. 在指令框输入「如果不使用服务器呢？」等假设，比较各自影响。沙盘使用本地规则，支持服务器、离线和预算情景，未知影响会提示复核。不额外执行工具或模型调用。
6. 下一条消息实际提交后展开「预测回放」。按方向文字匹配解释命中、转向、未采用和当时的准备状态，标出已生效的学习反馈。没有语义模型评分。每会话最多 10 个方向、4 个锁定、8 轮回放，30 分钟内无新确认消息则过期。

[分支回归](../test/future-canvas.test.mjs) · [客户端回归](../test/client.test.mjs) · [宿主集成回归](../test/v121-integration.test.mjs)。在 Windows 隔离 DSH Web 0.3.0-rc.5 中，使用 Edge 和本地脚本模型验证了画布操作、草稿保护、共享材料失效和原生回退。Windows 和 Ubuntu 上的 Node 22、24 均通过 247 项测试。详见[实机验收记录](https://github.com/hccccc01333/dsh-speculative/blob/v1.5.0/research/product-release-evidence.json)和[发布检查](https://github.com/hccccc01333/dsh-speculative/blob/v1.5.0/research/release-evidence.json)。

## 第五阶段 · V1.6 认知增强（Cognitive Augmentation）

在插件设置中开启「输入补全与下一步建议」（默认关闭）。停笔后，输入框最多显示一项建议，包含原因和可填入的文字。点击「填入草稿」或先「改写」，仍由你发送。点击「忽略」会在当前会话和工作区内静默同类提示。输入法组词、发送中、草稿已变化或校验失败时不会代写。

| 能力 | 试用步骤 | 预期行为 |
| --- | --- | --- |
| 潜在需求发现 | 输入「帮我写本周周报」 | 询问是否区分汇报对象，不替用户指定收件人 |
| 能力发现 | 输入「学习英语还能帮我做什么」 | 提议先做一道自测题 |
| 遗忘补偿 | 发送「用第一人称续写小说，控制在500字以内」，再输入「接着续写下一章，保持第一人称」 | 提醒字数上限。已写明新字数则尊重新要求 |
| 任务补全 | 输入「整理会议纪要」 | 建议补负责人和期限，未知项保留待确认 |
| 返工与分歧预测 | 输入「重新设计这个界面」 | 先确认是否允许改变流程 |
| 个人纠错 | 发送「更正，小说改用第三人称」，再输入「用第一人称续写小说」 | 提醒之前的纠正，明确说「这次改用」时让新指令优先 |
| 答案适配 | 输入「我没听懂递归原理」 | 建议先用类比再分步说明。已要求举例时省略该提示 |
| 交互生成 | 发送下方任一例子，打开「未来画布」并展开工具 | 本地修改参数、即时更新结果，可还原参数。无需开启主动建议 |

- 「对比销量：春季12件，夏季18件，秋季24件」生成柱状图，支持 2 至 6 个同单位数值。
- 「房贷100万元，年利率3.1%，期限30年」打开固定年利率的等额本息试算，按月还款，不含其他费用。缺少参数时请核对输入。计算依据见[临夏州住房公积金管理办法第二十条](https://www.linxia.gov.cn/cms_files/filemanager/156268839/attach/20263/9bff18554ab444b6a1d1a04363ce13a9.pdf#page=21)。
- 「匀速运动中速度如何影响路程？」打开实验，通过速度和时间滑块观察路程变化。

识别范围限于本地规则和三种预设工具。明确要求来自 DSH 已接收的用户消息，未发送的草稿和模型输出不作为历史依据。关闭「从建议反馈中学习」后停用个人纠错和历史回答形式适配。切换开关或清除学习数据会清空这些记录。详情见[隐私说明](PRIVACY.md)。

[认知辅助回归](../test/cognitive.test.mjs) · [客户端回归](../test/client.test.mjs) · [宿主集成回归](../test/v121-integration.test.mjs)。Windows 和 Ubuntu 上的 Node 22、24 均通过 271 项测试。隔离 DSH Web 验证覆盖约束取消、旧提示失效、窄屏改写、三种交互工具和文件变更后的回退。详见[实机验收记录](https://github.com/hccccc01333/dsh-speculative/blob/v1.6.0/research/product-release-evidence.json)和[发布检查](https://github.com/hccccc01333/dsh-speculative/blob/v1.6.0/research/release-evidence.json)。

## 第六阶段 · V1.7 未来记忆（1.7.0）

在 DSH 右侧「未来画布」展开「未来记忆」。默认开启「从建议反馈中学习」，无需打开主动建议。下列操作都不会自动发送消息。

| 能力 | 试用步骤与预期行为 |
| --- | --- |
| 个性化意图预测 | 连续两次先请助手解释概念，再要求出练习题。第三次解释完成后，画布会给出练习建议和次数，空闲预测优先排列匹配方向 |
| 行为转移学习 | 最近 24 个操作中，同类操作后至少两次出现相同后续动作且占过半时才推荐。记录动作类别，判断依据为 DSH 的完成状态和实际工具结果 |
| 预测式任务恢复 | 在回答期间停止生成，在收件箱找到未完成请求和本轮已成功的只读工具名。选择「恢复到草稿」会保留原请求并提醒核对材料。成功重试后自动移出 |
| 工作流学习 | 至少两次出现相同的连续步骤后给出流程候选。两个样本不能共用同一轮，失败或无法识别的动作打断连续性 |
| 工作流结晶 | 点击「起草工作流」，或在画布指令框输入「以后都按这个流程来」。也可以从最近连续完成的步骤起草。每行一步，允许 2 至 6 步，每步最多 100 字。检查后点击「仅本会话使用」 |
| 自动生成 Skill | 在本会话流程下选择「生成 Skill」并确认预览。再确认下载才会得到 `SKILL.md`。审核后可自行放入项目 `.dsh/skills/dsh-workflow/SKILL.md`，通过 `/dsh-workflow` 手动调用。插件不自动安装或执行 |
| 未来收件箱 | 点击方向的「稍后」暂存目标和方向。最多保留 8 项，可填入空闲草稿或移出。暂存不复制文件证据，不增加后台任务 |

工作流草案只使用已识别步骤，不额外调用模型，不读取项目文件。会话记录按工作区隔离，30 分钟过期。出于隐私考虑，不收录超过 320 字或命中敏感信息规则的中断请求。规则匹配不能识别所有意图或敏感信息，保存前请人工核对。

「跨会话保存」需单独确认。通过 DSH 的本地存储服务为当前工作区保留一份流程，最多 32 个工作区。新会话首轮完成后可在同一工作区重新取用。保存不会自动打开跨会话行为学习。宿主缺少存储服务时，仍可在本会话使用。关闭学习会隐藏已保存流程并重置本会话学习。清除学习记录会重置所有工作区的已存流程，不改变已下载的文件。

[记忆和流程测试](../test/future-memory.test.mjs) · [客户端测试](../test/client.test.mjs) · [宿主集成测试](../test/v121-integration.test.mjs) · [隐私说明](PRIVACY.md)

Windows 和 Ubuntu 上的 Node 22、24 均通过 297 项测试。隔离 DSH Web 验证了连续中断后的恢复、跨会话保存、清除后旧草稿按钮失效，以及手动安装后 Skill 仅供用户调用。详见[实机验收记录](https://github.com/hccccc01333/dsh-speculative/blob/v1.7.0/research/product-release-evidence.json)。

## 第七阶段 · V2.0 预测式认知层（随 2.2.0 发布）

新版界面入口见[预测式界面设计手册](PREDICTIVE_UI.md)。画布突出一条主建议，其他方向保留在同一条分支线上。「•••」可设为优先、保留或取消。先点两个标题，再确认合并。「调整方向」收纳指令和原「磁场」的「查看关联」。当出现流程或未完成任务时，可展开「未来记忆」。

| 操作 | 可观察结果 |
| --- | --- |
| 开启建议，请求两套带标题和分项的独立方案 | 最新回复下先显示「方案对照」入口。展开后可并排编辑、勾选、合并去重并把预览写回空草稿。其他工具见[工作区示例](PREDICTIVE_UI.md#工具识别与限制) |
| 开启建议，读完带多个改进标题的访谈分析 | 直接在回答下选择项目，复制清单或填入草稿。确认未选项没有进入草稿，输入区不重复推荐 |
| 发送「对比销量：春季24件，夏季36件，秋季42件」 | 回答下方修改夏季为 57 后，最高项变成夏季。还原回秋季 42。没有新消息或模型请求 |
| 在原生输入框输入带文件名的目标 | 普通输入触发受限的只读准备。已启动与已核验分开展示，输入变化会撤销不再匹配的准备。主动建议保持默认关闭 |
| 开启输入建议，在「未来画布」取消一个方向、优先另一个 | 输入区只提供一项建议。优先方向先于会话学习和一般追问。折叠、合并等无法安全转成单个候选的选择留在画布中。点击前复查会话、版本和编辑器 |
| 修改草稿并发送 | 重要歧义和已知约束冲突优先于补全。插入、实际提交和成功完成独立记录。未发送内容不计入行为学习 |
| 让 DSH 正式读取 | 正式读取仍独立核验权限、版本和范围。回放区分完整复用、范围复用、原生读取和失败。文件变化时使用原生路径 |
| 继续提问，展开「预测回放」 | 每条历史目标下保留该轮活动及之后实际发送的选择。当前轮和最近八轮计入汇总。多次读取耗时按调用累加，无观测时显示未知，不能据此推算节省时间 |
| 清除学习记录 | 撤销后台准备、旧建议、回放、缓存与工作区保存的流程。保留原生草稿和对话。切换工作区后旧画布与建议失效 |

### 均衡模式

- 开启本地学习时，取回放窗口中最近三次空闲预读之后成功完成且没有读取失败的轮次。三次均未命中预读时，将下一次空闲计划限制为一项任务。命中后重新按配置上限规划。样本不足时按原设置运行。
- 前三轮中至少两轮明确关闭建议时，暂缓一般推荐。重复点击只计一轮。重要范围核对、准备状态和手动画布仍然可用。关闭学习、改用其他模式或清除记录后不再应用这两项调整。
- 所有调整只作用于本会话，不提高资源上限，不打开主动建议、额外模型调用、网络预测或跨会话学习。

[宿主联动回归](../test/v121-integration.test.mjs) · [交互回归](../test/client.test.mjs) · [策略回归](../test/future-canvas.test.mjs) · [隐私说明](PRIVACY.md)

发布前仍需以同一候选版本在隔离的真实 DSH 验证安装、启停、卸载、资源上限、错误回退、费用和隐私。关闭插件后原生工作流应保持可用。

每版单独验证并记录可用、受宿主限制和未实现的范围。效果证据优先选择实际可复用结果、错误回退、前台等待、额外开销和用户打扰情况。没有真实观测时保留未知值。论文复现与大规模付费对照不作为产品发布条件。

## V2.0 Harness 后端扩展

[预测服务与实施边界](HARNESS_PREDICTION.md)已接入正式任务、步骤前工具和技能匹配、有限行为压缩、可选跨会话学习及单文件搜索后的预读。已增加同目录历史引用、上下文压力估计、工作区依赖线索和显式偏好。团队、工作流和插件提供候选方案，实际执行仍由宿主和用户决定。

## 第八阶段 · V2.1 预测式运行时与编排（2.2.0）

**首个验收场景是发现一次代码改动可能影响的测试。** 用户或 Agent 修改调度器后，即使没有打开聊天界面，插件也应能在下一次请求前准备相关测试的依据。用户转向其他任务时，后台及时停下。用户决定验证时，宿主只使用仍然有效的材料。

| 顺序 | 在现有模块上扩展 | 验收时观察什么 |
| --- | --- | --- |
| 1. 识别变化 | 核实宿主可见的修改事件，以成功工具结果为起点，记录工作区、文件版本、任务和来源 | 不依赖草稿或 Web。事件重复不会重复调度，宿主未报告的变化不假定已知 |
| 2. 推演下一步 | 根据已观察的引用、测试和历史步骤，比较继续编辑、检查影响和运行回归等路径 | 候选能说明依据，只有文件名相似时允许放弃推断 |
| 3. 共享准备工作 | 由已有调度器合并多个分支共同需要的只读任务，沿用前台优先、并发限制和取消信号 | 同一份材料只准备一次，撤销一个分支保留其余分支仍需要的工作。未授权时不运行测试命令 |
| 4. 验证与交付 | 正式调用时重新检查权限、工作区、工具定义、文件版本和范围。输入框、上下文和其他插件按需使用同一份计划 | 修改文件、切换目录、撤销权限或卸载工具后，旧材料均不得复用。未命中时原生调用照常工作 |
| 5. 核对实际收益 | 分开记录预测时间、准备完成时间、正式请求时间、实际命中、用户更正和任务结果 | 能区分猜对但未准备好、准备好却未使用、实际复用三种结果。以相同任务对照前台等待、额外开销和打扰次数 |

五项均已接入 2.2.0。当前支持 DSH 报告的本地修改和可观察的直接引用。参见[服务用法和开关对照](HARNESS_PREDICTION.md#改动后的测试准备)。全仓依赖解析、外部编辑器事件和离线监听均不在本轮范围。

### 新功能如何接入

先从宿主可见的能力名称、输入输出和作用范围形成候选。对缺少权限、成本、副作用或失效条件信息的能力，保留为规划建议。只为具备受限执行、撤销和正式校验路径的能力开放自动准备。新增插件时先验证能力出现、停用和移除，再验证具体准备动作。

复用同一流程扩展到工作区恢复、上下文容量预测、失败后的替代路径、团队分工和输入补全。输入框接受只表示用户认可这段表达，不能作为启动团队、安装插件、发布或付费的授权。DSH 退出后的感知需要独立后台运行能力与用户许可，当前插件不承诺离线监听。

## 第九阶段 · V2.2 预测决策与自适应学习（2.2.0）

在同一会话里反复经历「开发 → 验收」后，下一轮开发完成时输入「继续」，应能获得可编辑的回归计划补全。只要用户明确取消这一方向，停止重复推荐。用户不输入任何文字时，工具调度和预读仍然独立运行。

| 能力 | 实现与验证重点 |
| --- | --- |
| 预测决策 | 仅允许现有受限的本地只读准备，结合置信度、等待、验证耗时、准备成本与上下文余量判断是否值得做 |
| 用户行为学习 | 从已完成的任务顺序和表达方式学习，拒绝、中断和不同目录不能计为成功 |
| 项目认知 | 根据宿主返回的完整项目清单、工作区依赖、直接引用和失败步骤区分开发、验证、发布检查及未决事项 |
| 上下文编排 | 将历史线索、测试依据、技能和下一任务整理成有界摘要，按压力缩减或省略 |
| 能力编排 | 按任务和可用能力排序工具、技能、团队、工作流、插件，出错后优先提供替代路径 |
| 性能自适应 | 按来源限制读取范围、并发和额外等待，收益不足时暂停并小范围试读 |
| 输入预测 | 根据已完成的轮次、用户更正与仍有效的证据生成后缀，点击前再校验，绝不自动发送 |

[决策规则、使用边界与回归记录](HARNESS_PREDICTION.md#v22-决策和学习)。长期记忆和关系视图见下一阶段。多智能体实际执行仍由宿主控制。

## 第十阶段 · V2.3 工作区长期记忆（随 2.4.0 发布）

一名用户在工作区 A 计划明天回归 V2.3，关闭 DSH 后在同目录的新会话输入「继续」。已开启长期记忆和主动提示时，输入框提供带版本号的回归计划草稿。切到工作区 B 后，即使两个项目有关联，也不能接续 A 的任务。

| 能力 | 已实现的范围 |
| --- | --- |
| 跨会话记忆 | 每个工作目录单独确认，使用 DSH 本地存储，重启后按目录恢复 |
| 行为画像与偏好 | 从已完成的任务顺序、常用类别和表达习惯中学习，可显式指定简洁或详细 |
| 项目关系 | 汇总已观察的模块导入、测试引用和标准脚本，用于建议核对测试 |
| 工作区关系 | 仅在显式分组内识别已观察的包依赖方向，提醒检查下游影响 |
| 未完成任务 | 聚合中断、失败和计划任务，可按版本区分、置顶、填入草稿或标记完成 |
| 时间预测 | 识别本地日期、临近计划、过去数周同一星期和相近时段的活动 |
| 记忆管理 | 随时间衰减，支持纠正、暂停、恢复、分类重置、单目录遗忘和全局清理 |
| 可视化入口 | 在未来画布查看任务时间线、重复步骤、偏好、模块和工作区关系 |

[使用说明与边界](HARNESS_PREDICTION.md#v23-工作区记忆) · [运行时回归](../test/workspace-memory.test.mjs) · [宿主集成](../test/v121-integration.test.mjs) · [界面回归](../test/client.test.mjs)

---

## 第十一阶段 · V2.4 双向预测交互（2.4.0）

| 能力 | 实现与回归重点 |
| --- | --- |
| 双向感知 | 公开文本增量与普通草稿共同更新方向，排除推理、工具参数和旧尝试 |
| 对话推演 | 提前生成至多三个候选提纲，依据编辑重排，正式领取新任务后核对交接 |
| 动态交互 | 流式回复期间显示方向，回答结束后接到对应消息。支持展开、并排比较、合并推演和追加草稿 |
| 冲突与撤回 | 停止冲突的预测准备，不干预宿主正式执行。防止乱序编辑、跨目录或过期信号被消费 |
| 可控协作 | 本地、协作、引导、私密四种模式。授权共享只使用固定类别和可选提纲，在后续原生步骤生效 |

[交互配置与边界](HARNESS_PREDICTION.md#v24-双向预测交互) · [状态回归](../test/dialogue.test.mjs) · [运行时](../test/harness-runtime.test.mjs) · [宿主](../test/v121-integration.test.mjs) · [界面](../test/client.test.mjs)

## 第十二阶段 · V2.5 预测式任务接力（2.5.0）

| 阶段 | 验收条件 |
| --- | --- |
| 预判 | 正式任务结束时就准备一个下一步。区分修改文件、工具失败、项目测试、发布检查和重复任务顺序。无需打开聊天或读取草稿 |
| 准备 | 为下一项任务选择可用工具和技能，整理待核对事项、工作流、可并行分工与后置验收。只提供建议 |
| 确认 | 回答下方与未来画布共享计划。插入前重新读取计划，空输入框中可以编辑。下一轮正式发送时才确认 |
| 接续 | 核对会话、宿主实例、目录、权限、时效和可用能力。上下文沿用已有开关与预算 |
| 验证 | 区分待处理、收到相关结果、失败、中断、改动失效和缺少证据。普通聊天可随时继续 |

[使用说明](HARNESS_PREDICTION.md#v25-预测式任务接力) · [接力逻辑](../src/prediction/task-handoff.js) · [运行时测试](../test/harness-runtime.test.mjs) · [宿主测试](../test/v121-integration.test.mjs) · [交互测试](../test/client.test.mjs)

---

# Historical roadmap · V0.0–V1.0

> The following notes preserve the earlier research plan. For current work use the product roadmap above and [AGENTS.md](../AGENTS.md).

**Version ladder policy (2026-12-24):** one plan milestone per minor version, no bundling. Current **0.9.0-dev** completed the V0.9 implementation checklist (live verification carried to V1.0 gates); next work is **V1.0 release evidence only**. See [`docs/VERSION_LADDER.md`](VERSION_LADDER.md).
 — DSH Speculative V0.0–V1.0

This roadmap follows the user's original implementation plan. It is a progress record against that plan, not a claim that a smaller prototype scope can substitute for plan acceptance. Earlier prototype work is reused as a baseline; the package development version is `0.9.0-dev`.

**The earlier local `v1.0.0` tag was a prototype-scope milestone, not acceptance against this plan's V1.0 gates.** In particular, the 49 plan tasks, 300-scenario benchmark library, paired measurements, transactions, contextual bandit, trajectory/prewarm features, full native UI controls, and public release items were not completed when that tag was created.

## Status summary

| Plan stage | Theme | Actual status | Evidence / gap |
|---|---|---|---|
| V0.0 | Access validation | **Complete (technical gates)** | `research/v0-acceptance.md`, interface matrix, upstream manifest/license audit, five POCs. Conditions/caveats: missing `dsh-agent-spine-demo`, no cursor/IME public fields, fresh-install pnpm path missing in this environment |
| V0.1 | Real-time input and incremental intent | **In progress** | Existing draft probe/DraftStore; new Host TS `InteractionEventBus`, `EventEnvelope`, `RevisionManager`, incremental intent parser, `rawPhase` passthrough for `draft.submitted`, `tool.started/finished` observer, and `session.changed`/`agent.started`/`agent.finished` lifecycle mappings with tests. Not complete: cursor/IME composition, `workspace.changed`, deeper intent/authorization parsing and real keyboard/IME acceptance |
| V0.2 | Multi-strategy prediction | **Partial** | Host TS `Predictor` protocol/engine, Rule/History/NGram/Semantic/Trajectory predictors, hashed SQLite history, runtime invocation, formal tool outcome feedback; focused search-pattern extraction for files.search→grep candidates (quoted/backticked terms, TODO/FIXME markers, keyword/suffix stripping); SemanticPredictor recalls recent paths and engine `read` candidates now drive an additional prefetch pass (verified in `v04-e2e`). Missing: LLM predictor, calibrated fusion, broader engine-driven execution/cache integration, real quality evaluation |
| V0.3 | Multi-branch incremental task graph | **Partial** | Existing data-only intent graph plus Host TS `TaskGraph`, `PlanCoordinator` and per-session `PlanningRuntime`: task states, shared-node merge, diff/transitive invalidation, readiness gate, candidate→task mapping, revision prepare/complete/cancel progression; runtime is invoked from the draft prediction path and stats exposed. Not yet executing tasks or integrated with DSH scheduler/concurrency enforcement |
| V0.4 | Speculative tool execution and cache | **Complete for 0.9.0-dev** | Shared scheduler foreground/preemption; registry+adapter preserving speculation ALS; parallel independent read prefetch; git-log prefetch on shared scheduler + gitHead file-read fast path; auto guarded grep execution + staging; opt-in (default false) committed exact-pattern grep reuse via bounded 3000ms TTL `searchReuse` cache with hashed-target audit and fail-closed extra args; auxiliary `glob`, `files.list`, `git.status`, `git.diff`, `git.show` candidates auto-execute through narrow allows predicates and stage `{kind:"tool.preview"}` previews; MCP explicit config registration only. `test/v04-e2e.test.mjs` covers read/grep/auxiliary flows in-process; paired pilot/runner covers git-log. Deferred beyond 0.4: workspace-versioned invalidation and rich grep projection; formal reuse of auxiliary previews; real MCP auto surface/server integration; live UI/model transcript. |
| V0.5 | Dynamic correction and speculative transactions | **Complete for 0.9.0-dev** | `TransactionManager` lifecycle/staged metadata/latestCommittedForSession; final-intent checks state/revision/capability/authorization, negations incl. git.status/diff/show, read path/range, git.log limit, search pattern, preview capability+glob pattern, staged-kind coverage; same-revision submitting snapshots preserve staged tx; formal read/git directly consume committedResults with fsVersion-or-digest / gitHead+plan+limit revalidation and zero-extra-native tests (`v04-e2e`, `committed-git.test.mjs`); opt-in exact grep committed reuse; `DshToolAdapter` enforces `SideEffectBoundary` WRITE_SIDE_EFFECT_BLOCKED; rollback table wired across all failure classes with `stats.rollback`, `handleFailure` drops caches/aborts staged tx when table says; route-level real file/git submit→reuse transcript. V1.0 live desktop/model transcript remains a release gate. |
| V0.6 | Asynchronous predictive interaction | **Complete for 0.9.0-dev** | Unified bus carries draft/tool/session/agent/model-stream/task-graph metadata; generic streamed read-only tool-call prediction for grep/glob/files.list/git.status/diff/show (complete safe pattern/no-arg keys; rejects unknown/write/pwsh); each preview executes once under narrow speculation allows through adapter/registry/shared background scheduler; exact formal calls hit fresh `toolPreviews` cache with TTL 3000ms/max64/session-drop (not workspace-versioned), zero extra native calls in v04 e2e; independent tool classes parallel, foreground preemption priority, cross-turn TrajectoryPredictor persistence. V1.0 live/model stream evidence remains gate. |
| V0.7 | Advanced prediction | **Complete for 0.9.0-dev** | `TrajectoryPredictor.observeTool` parameter memory + derived `previousArgs:pattern` dependencies (bounded heuristics, not full PASTE); `SharedTrajectoryGraph` name-only cross-session fallback (`sharedTrajectory:true`, stats.trajectoryShared); concept-expanded `SemanticPredictor` (curated Chinese/English developer concept groups, not neural embeddings/StreamRAG); budgeted single-flight `SpecBox` prewarm (maxEntries64/maxCost64/TTL5s, LRU/reject/TTL/drop) integrated into streamed preview execution (`stats.specbox`); tests 136 pass. No real trajectory quality dataset claimed. |
| V0.8 | Adaptive prediction and cost control | **Complete for 0.9.0-dev** | Real provided-usage CostAccountant (stream usage fields only, never estimated) with configurable per-million prices; BudgetManager maxTokens/maxCost + AdaptiveController.noteUsage hard budget auto-off; `stats.cost`; ModelPredictor A4 adapter with injected local provider, usage callback, safe read-only candidates, clamps/error isolation; A4 predictors rule/history/semantic/trajectory/model only when available+injected; UCB1 documented justified lightweight alternative (not LinUCB); synthetic paired long-run 5000-step eval static A1 0.2662 vs adaptive 0.3394, lift +0.0732, selections2966/downgrades2712/budgetRejected0; tests 138 pass. No bundled network/model provider; default plugin A4 unavailable; synthetic eval only. |
| V0.9 | UI, performance and diagnostics productization | **Complete for 0.9.0-dev (code/tests); live verification NOT performed** | Scheduler cumulative totalDurationMs/durationTotals; stats.performance trackedSavedMs (formal-native stored read/git entries only, conservative) + schedulerTotalDurationMs; dashboard cards, recent duration bar chart, sanitized task details table; PlanningRuntime.details bounded 64 rows + toolStarted/toolFinished lifecycle linked from formal observer; GET/POST /api/speculative/settings allowlist/clamp + optional plugin-state persistence (file path not exercised), dashboard saved init + Save button; existing redacted diagnostics recorder/export retained. 139 tests pass. **Not done:** live browser click/copy/download, real long-session diagnostics export, file-backed settings persistence test. V1.0 NO-GO. |
| V1.0 | Formal release | **Not achieved / NO-GO** | Formal release-gate assessment in `research/v1-release-gate.md`: 127 local tests pass; 90/300 paired pilot 90/90 success, formal-only median speedup 1.799×, but cold no-overlap median ΔT −22.40 ms and coldNoOverlapSuccess **0/90**; B07 20/20 abort + 8/8 stored prefetches evicted; 110/300 touched, 190 not executed. All V0.1–V0.9 rows remain partial; no live DSH+model E2E, real token/cost accounting, hosted CI or release validation. Package stays `0.9.0-dev`; historical `v1.0.0` is prototype only. | Full 300 live DSH/model paired experiments, confidence intervals, extra cost, §14 end-to-end threshold evidence, remaining V0.4–V0.9 gaps and public release/compatibility validation missing |

## V0.0 — Access validation (complete)

Delivered artifacts:

- `research/dsh-interface-matrix.md` and `research/v0-source-review.md`: DSH 0.3.0-rc.5 source-verified contracts for tools, agent/agent-loop, session persistence, Composer/Slots, workingDirectory, fs, connection, MCP packages; `dsh-agent-spine-demo` absent.
- `research/upstream-manifest.yaml` and `research/license-audit.md`: UP-001..UP-015; identities 15/15 verified, overall 8 verified / 7 pending; no upstream code imported.
- `research/poc-report.md`: POC-01..05 real-environment evidence and limits.
- `research/v0-engineering-decision.md`: Host TypeScript via Node/Electron 24 native type stripping accepted; first production module `src/package-version.ts` loaded by real DSH; browser Client remains JavaScript until a build path exists.
- `research/v0-task-tracking.yaml`, `research/implementation-mapping.md`, `research/v0-acceptance.md`.

Open environment/contract issues are tracked in `research/v0-acceptance.md`; they do not mark later stages complete.

## V0.1 — Real-time input and incremental intent (in progress)

Current slice:

- `src/interaction/events.ts`: typed 11-event protocol and `EventEnvelope`, bounded memory-only bus.
- `src/interaction/revision-manager.ts`: stale-revision ignore, per-session state, `draft.changed`, `draft.cancelled` on cleared plain text, optional `draft.submitted` for a supplied raw phase, eviction/disposal cleanup.
- `src/interaction/intent-parser.ts`: rule/schema incremental parsing of goal, object, candidate tools, arguments, required/missing slots (optionally fed by live `read`/`grep` tool schema `required` arrays), constraints, negations, authorization state, confidence, signals.
- `src/interaction/tool-observer.ts`: formal non-speculative tool calls emit `tool.started`/`tool.finished`; speculative calls are skipped; result unaffected.
- `src/interaction/lifecycle-observer.ts`: `session/created|disposed` → `session.changed`; `agent/status` running/idle → `agent.started`/`agent.finished` with duplicate suppression.
- `client.js` / `src/draft-store.js`: raw `InputState.phase` is carried as `rawPhase` in memory; `draft.submitted` now has a real payload path when the raw phase is `submitting`/`sending`.
- `index.js`: draft `onSnapshot` feeds the revision manager; tool observer registered on `tools/execute`; stats exposes aggregate `interaction: { sessions, events }`; disposal clears session interaction state.
- `test/interaction.test.mjs` and wiring assertions cover these mechanics.

Still required for V0.1 acceptance:

- Real DSH input creates versioned intent events on edit, deletion, cancellation, submission with official hooks; cursor and IME composition are still not published by `InputState`. `draft.submitted` payload path is wired and unit-tested; a live keyboard/IME acceptance run remains to be recorded.
- `workspace.changed` still needs an official hook; `tool.started/finished`, `session.changed`, and `agent.started/finished` are wired and tested.
- Deepen incremental intent parsing (schema-derived required slots, negation constraints, authorization states) and verify real keyboard/IME scenarios where possible.

## V0.2–V0.8 (remaining work)

The detailed gaps for V0.2 through V0.8 are recorded in `research/implementation-mapping.md`. In summary:

- V0.2 now has the unified async `Predictor` interface, engine, Rule/History/N-gram/Semantic/Trajectory predictors, hashed SQLite history, runtime composition, formal-tool feedback and engine-driven extra read prefetch (see `src/prediction/`). It still needs LLM prediction (off by default), confidence calibration, broader engine-driven execution/cache integration, and real quality evaluation.
- V0.3 now has `TaskGraph` + `PlanCoordinator` + per-session `PlanningRuntime` (`src/planning/`), invoked from the draft prediction path: state machine, shared-task merge, diff/transitive invalidation, READY checks, candidate→task mapping and prepare/complete/cancel progression. It still needs task execution through DSH tools, scheduler concurrency/priority enforcement and real lifecycle evidence.
- V0.4 now has a shared foreground/background scheduler, formal priority/preemption, speculation-context preservation, adapter read/grep, git-log prefetch on the shared scheduler, parallel independent read prefetch, and an in-process end-to-end plugin demo (see `src/execution/`, `test/v04-e2e.test.mjs`). It still needs grep/glob and other read-only/MCP tools wired into automatic prefetch/planning and a live UI/model end-to-end transcript.
- V0.5 now has `TransactionManager` lifecycle, staged read prefetch results, abort cache eviction, an equivalence gate (revision/capability/authorization/negation/path/read-range) and a rollback table/write boundary foundation (`src/verification/`). It still needs exact equivalence for non-read parameters, permissions/dependencies, `committedResults` consumption by the formal path, and full side-effect isolation for any future write-capable tool.
- V0.6 now has a unified interaction event bus carrying draft/tool/session/agent/model-stream/task-graph metadata (`src/interaction/`). It still needs inference-time tool prediction beyond read arguments, independent parallel tools, interactive preemption priority, cross-turn prediction and real evidence.
- V0.7 now has a runtime-registered `TrajectoryPredictor`, formal-tool feeding and a lexical SemanticPredictor driving extra read prefetch. It still needs parameter-dependency pattern learning, real embedding/incremental retrieval, budgeted resource prewarming, shared trajectory nodes and real evidence.
- V0.8 now has utility formula, hard-budget manager, context-bucketed UCB1 bandit and an AdaptiveController wired into prediction-runtime strategy selection/reward updates/downgrade. It still needs real token/cost accounting, LinUCB or equivalent, full A4 model-assisted strategy and real-world evaluation.

## V0.9 — Native UI and productization (partial)

Current prototype has a compact composer status and a read-only Plugins dashboard tab over aggregate stats. It lacks the planned task-detail breakdown with prepared/running rows and timings, the settings panel (conservative/balanced/aggressive, concurrency, network/extra-model toggles, local learning), a performance statistics panel, and a diagnostics export flow. `docs/BENCHMARKS.md` and `docs/POLICY_EVAL.md` are local micro/synthetic tools, not the full product benchmark suite.

## V1.0 — Formal release gates (not yet met)

Status: scenario catalog foundation exists; the §14 gates have **not** been measured or demonstrated:

- 300-scenario B01–B10 test library and paired baseline/speculative runner.
- Report mean/median/P95, confidence intervals, success rate, extra cost, extra token usage.
- Target/acceptance thresholds (e.g. suitable-case median latency reduction ≥20%, overall no significant degradation, prediction effectiveness ≥80%, zero default extra model calls, zero unauthorized external side effects/uploads, zero stale-cache reuse, non-inferior task success, plugin-disable compatibility, zero known severe security defects).
- Installation/packaging, compatibility matrix across supported DSH versions, public repository and release notes based on measured data.

No performance numbers are claimed until such measurements exist. The local `v1.0.0` tag remains a prototype milestone only.
