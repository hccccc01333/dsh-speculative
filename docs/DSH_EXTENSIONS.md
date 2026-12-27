# Future UI 的 DSH 扩展点核查

**V3.0 复核**　DSH Web 0.3.0-rc.5 可以在不替换原生编辑器的前提下提供灰字与分段接受。宿主没有专用的普通文本补全槽，插件通过输入区的标记定位当前编辑器，再使用宿主版本校验接口写入。以下表格保留早期接口的核查记录。

- 在 `conversation.input.dock` 中沿最近的 `data-composer-seat` 查找唯一的 `data-composer-card`、`data-input-scroll` 与 `data-composer-input`。不使用构建生成的类名或全局首个编辑器。
- `input/editor/DraftEditor.tsx` 的滚动区中，显示层挂在 Lexical 根节点旁。使用浏览器选区测量光标位置，换行时由独立占位元素留出空间。句中候选显示在原文下方。无选区、输入法组合、引用芯片、附件和命令输入让位给宿主。
- `input/facade.ts` 的 `captureInsertion` 与 `insertText` 负责草稿版本和局部写入。只在当前编辑器监听按键。选区、内容、实例、草稿版本或计划失效时停止插入。组件卸载时取消监听与尺寸观察并解除显示层。
- 标记缺失时保留已有插槽交互。标记存在但无法确认有效光标时不接管按键。DOM 标记属于版本相关的适配点，升级 DSH 时应重新核对。

[产品设计](FUTURE_UI.md) · [实施路线](ROADMAP.md) · [早期接口核查](../research/dsh-interface-matrix.md)

## 核查范围

- 核查时的插件基线为 V1.2.0，[当前插件](../package.json) 声明的 DSH 范围是 `^0.3.0-rc.2`。本次核查以本机 Desktop 自带的 `@deepseek-ai/dsh@0.3.0-rc.5` 为准。包路径相对于桌面安装目录的 `resources/app/dsh/node_modules/@deepseek-ai/`。下文行号指安装包所带 TypeScript 源码。
- 本次查阅了接口声明、注册和调用位置，并交叉检查了主要客户端符号是否出现在对应 `lib/client.js` 中。**源码存在不等于某个 profile 已装配该服务**。没有启动用户会话、发送消息、调用模型或改动宿主。没有验证 rc.2、其他版本或所有平台。
- 本机另一个 DSH 源码仓库的提交 `47f943859b` 对应 CLI `0.1.0-rc.5`。其设置页使用 `settings.plugins.tab`，轮末为 chain。当前桌面包使用 `plugins.tab`，轮末为 list。不要据旧源码更名或照搬选择器。
- **V1.4 实测**使用 `conversation.input.dock` 的 `useChat`，以 `timeline` 边界和 `legacy` 中可见消息区分等待、流式回复和完成。仅 `completed` 且有正式消息 ID 的结果参与追问。选区入口通过可选的 `conversation.chat.selection-actions` 追加，保留原生引用。测试范围见[实施路线](ROADMAP.md)。
- **V1.3 实测**见[实施路线](ROADMAP.md)。以下历史记录沿用 [V1.2 隔离浏览器记录](../research/v1.2-ui-verification.json) 中的输入、建议展示、点击写入可编辑草稿且未发送等行为。该记录未覆盖本次提出的新交互。

**V2.1 开发版复核**　隔离 headless 0.3.0-rc.5 实测了正式 `grep`、`read`、`edit` 的 `tools/result` 与 `tools/execute`。搜索结果中的相对路径可以与编辑结果中的绝对路径对应。使用 `tools/change`、服务更换和会话权限事件撤销旧计划。仅在正式读取时通过已有中间件交付结果。详见[测试准备](HARNESS_PREDICTION.md#改动后的测试准备)。

**V2.0 开发版复核** 在隔离 Web 0.3.0-rc.5 中确认 `conversation.chat.turnTail` 的会话、轮次及末条回答序号能和输入区的已完成轮次对应。使用独立列表项，在回答正文和原生操作行之间显示互动。轮末不额外轮询，输入区保留唯一的草稿写入校验。详见[对话内交互](PREDICTIVE_UI.md)。

## 输入与设置

表内 `conversation/` 代表 `dsh-client-ui-conversation/src/client/`。

| 需求 | 证据与判断 | 接入方式及退路 |
| --- | --- | --- |
| 观察输入 | `conversation/contract/slots.ts:405–425`、`conversation/contract/input.ts:319–340`。会话提供 `useInput`、`inputActions`、`draftRev`、`phase`、引用和附件状态 | 使用会话快照。宿主 `draftRev` 与插件请求序号分别校验。无会话或锁定时不修改输入 |
| 未来输入框 | `conversation/contract/slots.ts:341–350`、`conversation/input/editor/DraftEditor.tsx:52–66`。**可接入** `conversation.input.placeholder`，session 范围的非交互内联 chain | 按会话选择，没候选时让出原占位。文本同时参与无障碍命名，避免长句、按钮和频繁变动。不可用时不强改 placeholder |
| 接受补全 | `conversation/contract/input.ts:277–306`、`conversation/contract/draft-editor.ts:8–11`、`conversation/input/facade.ts:183–197`。**可接入** `captureInsertion()` 与 `insertText(text, span)` | 只插入缺失后缀。草稿变动、锁定、失焦后选择变化或插入返回 false 时放弃。旧版 `setDraft` 会替换整个草稿并移除引用，只允许在确认空白且无引用的兼容路径使用 |
| 行内灰字与 Tab | `conversation/input/editor/keymap.ts:290–307`、`dsh-client-ui-input-trigger/src/types.ts:34,160–161`。Tab 由 Lexical 的高优先级命令处理，公开触发源限 `/` 与 `@`。**未确认**普通文本装饰器和任意后缀的 Tab 接口 | 首版通过紧邻输入框的短提示和原生可聚焦控件显式接受。不劫持全局按键，不冒充命令或引用。保留原生菜单、焦点遍历和输入法 |
| 显影、差分与状态 | `conversation/contract/slots.ts:305–340`、`conversation/skeleton/ConversationContent.tsx:194`、`conversation/skeleton/InputBar.tsx:471` | `conversation.input.dock` 在卡片上方，适合有文字的提示。`conversation.composer.dock` 在卡片下方，适合安静状态。`conversation.input.left/right` 可放紧凑控制。`conversation.input.overlay` 与触发菜单共享，避免常驻。只给插件自己的细线做过渡 |
| 附件推荐 | `conversation/contract/input.ts:298–305`、`dsh-client-file-upload/src/client/contract.ts:16–34`。**部分支持**，`addAttachments` 接收浏览器持有的草稿附件 ID | 可以先推荐授权范围内的文件名。路径、上传回执、草稿 ID 含义不同。未验证用户选取与回执绑定前，保留原生附加操作，禁止后台自动上传 |
| 插件页与语言 | `dsh-client-ui-plugin-manager/src/client/slot-contract.ts:154`、`index.ts:153`、`tab-ledger.ts:24–38`，以及 `conversation/apply.ts:189–190` | 保留 root 级 `plugins.tab`。通过宿主 locale 注册文案，主题跟随宿主。这里只提供聚合数据、设置和诊断，禁止把会话正文放进全局统计 |

**建议的插入流程**　只在可编辑的普通草稿中生成候选。发起请求时保存会话、轮次、草稿版本和宿主返回的选区。首版限位置明确的折叠选区。接受时再次获取选区，比对 `start`、`end`、`draftRev` 和当前会话，防止光标移动但文本未变。调用 `insertText`，只在返回 true 后记为插入。失败时不重试整稿替换，始终由用户自行发送。

## 消息、工具和右栏

表内 `chat/` 代表 `dsh-client-ui-chat/src/client/`，`right/` 代表 `dsh-client-ui-sidebar-right/src/client/`。

| 需求 | 证据与判断 | 接入方式及退路 |
| --- | --- | --- |
| 智能追问、知识延伸 | `chat/contract/slots.ts:60–70,511–523`、`chat/chat/register-node-renderers.ts:95–96`、`chat/chat/TurnTailNodeView.tsx:34–61` | `conversation.chat.turnTail` 提供 turn、seq 和 openFile，可能在无正常收尾消息时也渲染。自行过滤最新成功轮次。`conversation.chat.assistant-actions` 有正式 messageId，只放该消息的操作 |
| 意图回声 | `chat/contract/slots.ts:239–245,480–491`。重放用户消息前的 `conversation.chat.user.before` 是基于持久来源的单选装饰链，待发送与 steering 行不适用 | 缺少通用的回答前插槽。优先在输入区显示短暂的可见目标，首个正式答复到达后移除。不要读取隐藏推理或把推断写入消息 |
| 文本选区、语义旁注 | `dsh-message-quotes/src/client/index.ts:37–55`、`QuoteSelection.tsx:6–23,58`、`conversation/contract/text-interaction.ts:5–35`、`chat/contract/slots.ts:440–456` | 有引用插件时优先追加 `conversation.chat.selection-actions`。独立手势需通过 `conversation.chat.text-interaction` 注册。选区文本不保证源段落偏移。`conversation.chat.aside` 是独占会话边栏，无法据此插入任意段落。缺席时退到轮末 |
| 幽灵工具流 | `dsh-client-ui-tool/src/client/contract/slots.ts:16–27`、`chat/contract/slots.ts:466–478`。工具视图和聊天节点按键分派，同键可能替换原内容 | 不注册同名原生工具渲染器，不造虚假 callId。先在独立预测区域展示候选，真实执行由宿主工具流显示。无安全追加位置时收至画布 |
| Future Canvas | `right/index.ts:185–186,245–250`、`right/tab-registry.ts:94–132`、`right/contract/slots.ts:59–78`。**已在隔离 Web 0.3.0-rc.5 实测**。实例见 `dsh-client-ui-sidebar-files/src/client/index.ts:176–198` | 通过 `ctx.sidebarRightTabs.register` 注册独立 id 与 kind，用相同 id 注册 `sidebar.right.pane.tab`，标题可用 `sidebar.right.pane.tab.title`。V1.5 通过可选注入在右栏新建标签的 guide 注册入口，按 `useTabInfo().tab.visible` 挂载画布。不抢占文件或终端标签，服务缺失时保留原生聊天 |
| 交互图表、计算器 | `chat/contract/slots.ts:442` 的 `conversation.chat.markdown.fence` 仅围绕指定语言的代码块 | 先在插件拥有的画布内用受信组件和校验后的数据渲染。未验证独立 Visualize 服务、任意消息内组件插入或自动生成代码执行权限 |

## 后端与生成控制

| 接口依据 | 能支持的行为 | 限制 |
| --- | --- | --- |
| `dsh-agent/src/runtime-types.ts:329,351,392–400` | `agent/inbox/claimed` 可用于核对实际被领取的消息，`agent/pre-step` 是步骤边界，`agent/assistant-stream` 提供瞬时帧 | 提交尝试、宿主接受、实际领取和正式完成需分别建模。帧可能中断或重试，不能据其提交偏好或伪造回答 |
| `dsh-tools/src/pipeline.ts:315,426,544` | `tools/pre-execute`、`tools/execute`、`tools/result` 可用于只读约束、验证复用及结果归因 | 预测、排队、实际执行与成功返回分别记录。未通过权限和新鲜度校验时走原生调用 |
| `dsh-agent/src/runtime-types.ts:264–271` | `agent.inject(message)` 可排队供后续步骤使用 | 不唤醒空闲驱动，可能错过当前步骤或被取消。当前方案默认不注入，需另行核实用户授权、来源、上下文预算与撤销 |
| `dsh-llm/src/index.ts:78,1163–1175` | `llm/stream` 支持包装模型流 | 尚未证明可安全进行并行候选生成、接管主回答或把候选无缝转正。先保持关闭，不能从存在流接口推断免费、可撤回或可复用 |

## 实机验证顺序

1. 在隔离 profile 确认实际版本、已装配的槽位和可选服务，先验证缺失时原生对话仍可用。核对普通会话、空工作区和不可继续的子会话。
2. 用本地确定性候选验证占位回退、插入与单步撤销。检查中文输入法、斜杠菜单、文件引用、选区、附件、队列、快速改写和跨会话切换。记录实际草稿，确认无自动提交。
3. 用取消、失败、迟到和文件变化驱动状态，核对提示与后台一致。确认轮末不会在历史回答上重复，右栏关闭时不自动展开，卸载后无残留订阅。
4. 在浅色、深色、窄屏、键盘和减少动画模式下走查。只记录脱敏后的观察结果，标明宿主版本、测试范围和未覆盖场景。

V1.3 已执行输入区的隔离验证，覆盖范围见[实施路线](ROADMAP.md)。涉及轮末及右栏的检查留给后续版本。

## Harness 预测服务

[后端接入和边界](HARNESS_PREDICTION.md)使用 Cordis 的 `ctx.provide`、`dsh-tools/src/index.ts` 的 `getAll(agent)`、`dsh-tool-skill/src/index.ts` 的 `skill-catalog` 来源及 `dsh-tool-fs-search/src/glob.ts` 的工作目录相对路径。预读沿用现有权限检查。预设任务类型只决定排序。
