# DSH Speculative V0.0 — 上游许可证与来源审计记录

- **审计日期（checked_at）**：2026-12-24
- **范围**：`UP-001`–`UP-015`，对应 [`research/upstream-manifest.yaml`](upstream-manifest.yaml)
- **性质**：工程合规记录，不是法律意见，也不判断具体使用是否构成侵权。许可证是否满足发布/分发要求，应由项目维护者在发布前复核；高风险项宜由法务或原作者书面确认。
- **本地基线**：`dsh-speculative` 1.0.0，`package.json` 声明 MIT；本审计不改代码、测试、依赖或 Git 状态。

## 1. 核验方法与口径

先尝试了受管检索工具，但均因服务端 HTTP 402 不可用：

- `web_search`：1 次调用、提交 10 条查询，返回 `DeepSeek API error (HTTP 402): Insufficient Balance`。
- `web_fetch`：4 个 URL 的尝试均返回同类 HTTP 402。

随后使用 PowerShell `Invoke-WebRequest` 直接读取公开 HTTPS 页面/API（不是从搜索摘要臆测）：

- arXiv export API 与 `arxiv.org/abs/...`：核对题名、作者、版本历史、摘要、许可证 anchor。
- GitHub REST API：repository search、repo 元数据、README、`/license`（解码并读取许可证全文）、tags/releases、默认分支最新 commit。
- 英文 Wikipedia 条目：核对题名与页脚许可证文本。

OpenAlex、Crossref、Semantic Scholar 的直连查询遇到 HTTP 429，未作为证据。没有从搜索结果的许可证字段直接推断许可证：每个记录为 MIT 的仓库都另行打开了 GitHub `/license` 并核对正文；论文则读取 arXiv abs 页的实际 license anchor。

**状态定义**

- `verified`：核心身份、入口、版本以及本次所需的许可证均已直接核实。对通用技术（UP-012–015），`verified` 只表示代表性参考入口与参考内容许可证已核实，**不表示存在或认可某个可直接移植的开源实现**。
- `pending`：论文/项目主体可以已核实，但官方实现或代码复用许可证未核实；缺口写入 `pending_fields`。`pending` 不等于论文没有许可证，也不等于项目一定不存在官方仓库。

## 2. 统计总览

| 指标 | 数量 | 说明 |
|---|---:|---|
| 清单条目 | 15 | UP-001..UP-015 |
| **overall verified** | **8** | UP-002、004、007、009、012、013、014、015 |
| **overall pending** | **7** | UP-001、003、005、006、008、010、011；均缺官方代码/代码许可证核实 |
| 核心身份与入口已核实 | 15 | 其中 12 项有 arXiv 论文页；3 项通用技术有参考页；UP-002 为项目仓库 |
| 论文内容许可证已核实 | 11 | UP-001、003–012（UP-002 无关联论文） |
| 参考内容许可证已核实 | 3 | UP-013–015，Wikipedia CC-BY-SA-4.0 |
| 官方/主体项目代码许可证已核实 | 4 | UP-002、004、007、009，均为 MIT |
| 第三方参考实现许可证已核实 | 1 | UP-006 的 `shivankarnitish/paste-agent`，MIT，**非官方** |
| 仍缺官方代码许可证 | 7 | UP-001、003、005、006、008、010、011 |
| 无单一软件上游的通用技术 | 4 | UP-012–015；不适用“代码许可证” |

**本地状态分布**（仅描述仓库现状，不表示移植关系）：`none` 7 项、`partial` 4 项（UP-004/005/006/010）、`prototype` 3 项（UP-002/014/015）、`planned` 1 项（UP-012）。

## 3. 已确认许可证汇总

| 许可证/标识 | 适用对象 | 条目 | 核验与边界 |
|---|---|---|---|
| **MIT** | 代码 | UP-002；UP-004；UP-007；UP-009；UP-006 仅第三方仓库 | 均打开 GitHub `/license` 并核对正文。只覆盖对应仓库代码；不自动覆盖论文、模型权重、数据、上游传递依赖或未来版本。 |
| **CC-BY-4.0** | 论文内容 | UP-001、003、005、008、009 | arXiv abs 页 license anchor 指向 `creativecommons.org/licenses/by/4.0/`；UP-009 的代码另为 MIT。 |
| **CC-BY-NC-ND-4.0** | 论文内容 | UP-006 | 当前 v4 与历史 v1 的 abs 页均显示该许可证；非商业、禁止衍生作品，风险最高，见 §4。 |
| **arXiv-nonexclusive-distrib-1.0** | 论文内容 | UP-004、007、010、011、012 | arXiv 非独占分发许可证，不是 SPDX 软件许可证，也不等于开源软件许可证；manifest 的 `spdx_or_null` 为 `null`，保留实际标识。 |
| **CC-BY-SA-4.0** | 参考页面内容 | UP-013、014、015 | Wikipedia 页脚 *Creative Commons Attribution-ShareAlike 4.0 License*；仅是通用技术参考文本的许可，不是代码许可。 |

在本次 15 项的直接上游中，**没有核实到 Apache-2.0、BSD 或 GPL 主体项目**。GitHub 搜索中出现的同名/邻近仓库可能使用其他许可证，但未与计划条目建立官方对应，不纳入清单。

## 4. 逐项处置记录

| ID | 主体与许可证现状 | 状态 | 工程建议 / 主要风险 |
|---|---|---|---|
| UP-001 | [arXiv:2605.13360](https://arxiv.org/abs/2605.13360)，论文 CC-BY-4.0；未找到官方代码 | pending | 仅作异步 I/O、流式输入、推测调用的算法参考。不要写成已有开源实现；如需代码，先向作者确认仓库与许可证。 |
| UP-002 | [joelvarun/speculative-tools](https://github.com/joelvarun/speculative-tools)，项目代码 MIT，commit `c93cad9e…629` | verified | 可作小型原型的参考实现，不作为 PASTE/Microsoft 官方实现。无 release/tag，复用前固定 commit、检查 Python 依赖与测试覆盖。 |
| UP-003 | [arXiv:2506.15556](https://arxiv.org/abs/2506.15556)，论文 CC-BY-4.0；无已核实官方代码 | pending | 仅算法借鉴。另注意论文是“输入期提前生成候选回复给 TTS”，不等于通用剩余输入/意图分类器。 |
| UP-004 | [arXiv:2312.04511](https://arxiv.org/abs/2312.04511)（arXiv 非独占分发）；[官方仓库](https://github.com/SqueezeAILab/LLMCompiler) MIT，commit `a00c9d35…7ae` | verified | **优先复用候选**。保留 MIT 版权/许可公告，固定 commit；另审计其传递依赖。论文文本与代码许可证分开处理。 |
| UP-005 | [arXiv:2510.04371](https://arxiv.org/abs/2510.04371)，论文 CC-BY-4.0；未核实官方代码 | pending | 仅算法借鉴 commit-on-match 与成本/延迟框架。显式事务日志、补偿/回滚 API 未从摘要确认；本地只有只读推测，不能当已实现。 |
| UP-006 | [当前 v4](https://arxiv.org/abs/2603.18897) / [历史 v1](https://arxiv.org/abs/2603.18897v1)，论文 CC-BY-NC-ND-4.0；官方代码未找到；[第三方 paste-agent](https://github.com/shivankarnitish/paste-agent) 为 MIT | **pending，高风险** | 见下方专项。不要把第三方 MIT 当作论文或官方 v4 授权。 |
| UP-007 | [arXiv:2607.03333](https://arxiv.org/abs/2607.03333)（arXiv 非独占分发）；[官方仓库](https://github.com/baihuajun24/spork) MIT，commit `a4db3416…e66` | verified | **优先复用候选**。保留 MIT 声明、固定 commit、审计依赖；不要因论文非独占许可而否认独立代码的 MIT，也不要反推论文可自由转载。 |
| UP-008 | [arXiv:2510.06917](https://arxiv.org/abs/2510.06917)，论文 CC-BY-4.0；无已核实官方代码 | pending | 仅作边听边推理的算法参考；本地没有语音分块/并发 unspoken reasoning，不得因为概念相近写成已移植。 |
| UP-009 | [arXiv:2610.21463](https://arxiv.org/abs/2610.21463)（CC-BY-4.0）；[官方仓库](https://github.com/LARK-AI-Lab/SpecAgent) MIT，commit `76a492f0…140` | verified | **优先复用候选**。保留 MIT 公告并固定 commit；注意同名论文 `2510.17925` 是代码补全检索，不是本项。 |
| UP-010 | [arXiv:2510.02044](https://arxiv.org/abs/2510.02044)，论文 arXiv 非独占分发；无已核实官方代码 | pending | 仅参考流式提前查询思想；该论文许可比 CC-BY 更受约束且不是软件许可。名称与 `video-db/StreamRAG` 无关。 |
| UP-011 | [arXiv:2607.23933](https://arxiv.org/abs/2607.23933)，论文 arXiv 非独占分发；无已核实官方代码 | pending | 仅作 sandbox 预热/依赖图预取设计参考；不要复制论文正文或图表。需要实际代码时向作者确认。 |
| UP-012 | 代表性参考 [Li et al., arXiv:1003.0146](https://arxiv.org/abs/1003.0146)，论文 arXiv 非独占分发；无单一官方实现 | verified（仅技术参考） | Contextual bandit/LinUCB 是通用算法族；当前平滑权重/阈值是启发式，不是 bandit。若做 V0.8，独立实现并自行验证探索/反馈估计。 |
| UP-013 | [Incremental computing](https://en.wikipedia.org/wiki/Incremental_computing)，参考文本 CC-BY-SA-4.0；无单一代码上游 | verified（仅技术参考） | 通用依赖追踪/局部失效，无“官方库”可宣称。独立实现；若复制页面文字需考虑署名与相同方式共享。 |
| UP-014 | [Content-addressable storage](https://en.wikipedia.org/wiki/Content-addressable_storage)，参考文本 CC-BY-SA-4.0；无单一代码上游 | verified（仅技术参考） | 通用技术，无单一上游实现。本地 SHA-256 是新鲜度验证，不是以摘要寻址/去重；只能标“content-addressed-ish prototype”。 |
| UP-015 | [Speculative execution](https://en.wikipedia.org/wiki/Speculative_execution)，参考文本 CC-BY-SA-4.0；无单一软件上游 | verified（仅技术参考） | CPU 微架构技术，不存在此处可直接移植的通用上游代码。本地只读预取与 guard 只是类比原型，无体系结构回滚。 |

## 5. 关键风险与建议

### R1. UP-006 PASTE：最高优先级许可证/版本风险

1. **论文许可不宽松**：当前 v4 与历史 v1 的 arXiv 页面均链接 **CC-BY-NC-ND-4.0**（非商业、禁止衍生作品）。这比 CC-BY 或其他条目的 arXiv 非独占分发更敏感。这里不对“独立实现算法是否受版权约束”下法律结论；工程上应把复制/改编论文文字、图表、伪代码的风险与独立实现分开评估。
2. **版本与题名漂移**：同一 arXiv ID 的 v1 题为 *Act While Thinking: Accelerating LLM Agents via Pattern-Aware Speculative Tool Execution*，摘要集中在重复工具序列与参数依赖预测；v4 题为 *Parallelizing Tool Execution and LLM Generation for Low-Latency Agent Serving*，增加 GPU 调度、私有工作区层、校验调用/工作区并采纳结果等 serving 机制。计划文字（V0.6）“工具调用模式与依赖预测”更贴近 v1，不能把 v1 当作当前完整实现说明书。
3. **第三方代码不是官方代码**：`shivankarnitish/paste-agent` 的 MIT 许可已通过 GitHub API 核对，版权为 2026 Nitish Shivankar。其 README 自述“论文作者尚未发布代码”，并说明按 v1 的 PrefixSpan、符号参数映射、概率校验等设计实现。它只提供第三方实现这一事实，不证明与 v4 等价、不代表作者认可、也不能改变论文的 CC-BY-NC-ND 许可。
4. **建议**：在作者或许可负责人书面确认前，不把论文文本/图表/伪代码或该第三方仓库代码直接并入交付代码；先做算法卡片、独立实现与测试。如确需采用第三方 MIT 代码，应固定上述 commit、复核其与当前设计差异、扫描依赖许可证，并把“非官方”风险记录下来。

### R2. 七项缺少官方代码许可证，不能把论文许可当代码许可

- UP-001、003、005、008 的论文为 CC-BY-4.0；UP-010、011 为 arXiv 非独占分发；UP-006 见上。论文公开不等于作者发布了实现，更不自动给代码授予 MIT/Apache 等软件许可。
- 建议统一按“**仅算法借鉴 / 独立实现，待作者确认后再复用代码**”管理。尤其 UP-010、011 的 arXiv 非独占分发条款不等同于开放源代码许可，不宜复制其论文正文或资源。
- 若联络作者：请求确认官方代码 URL、版本/commit、许可证全文、是否含模型权重或数据的不同条款。收到答复前维持 `pending`。

### R3. 已核实 MIT 的仓库仍要做依赖与版本固定

- **优先复用候选**：UP-004 LLMCompiler、UP-007 SPORK、UP-009 SpecAgent。三者官方仓库 LICENSE 均实际打开核对为 MIT，版权声明分别为 2023 Sehoon Kim、2026 The SPORK Authors、2026 The SpecAgent Authors。
- **UP-002** 是可运行的 exact-name 小型项目，MIT 已核实；但仅一个主体 commit、无 release、无论文，功能与本地原型重叠，适合参考/实验，不适合未审计就作为核心运行依赖。
- 上述五个被记录 commit（含第三方的 UP-006）都来自默认分支最新 commit API；没有发现 release/tag。`commit_or_version` 是**观察时快照**，不是发布标签或作者承诺的稳定版本。
- MIT 只覆盖仓库自身明确授权的代码；其 Python/Node 等依赖、模型权重、外部数据、商标与专利未在本次审计。实际引入前应锁定 commit、保留 LICENSE/NOTICE、扫描依赖许可证并跑测试。

### R4. 同名/近名混淆

- **SpecAgent**：`arXiv:2610.21463` 是轨迹级推测 + 语义验证，符合计划；GitHub/arXiv 还存在 `SpecAgent: A Speculative Retrieval and Forecasting Agent for Code Completion`（`2510.17925`），两者不是同一工作。不要合并引用或仓库。
- **Stream RAG**：正式题名带空格，是 Meta 等作者的语音工具流式 RAG；GitHub `video-db/StreamRAG` 是无关的视频检索项目，未作为上游。
- **speculative-tools**：`joelvarun/speculative-tools` 是 MIT 独立项目，README 明说受 Speculative Actions 与 PASTE 启发；不是 Microsoft Research 的 PASTE 官方产物。
- **Contextual Bandit / 增量计算 / 内容寻址缓存 / CPU 推测执行**：均为通用技术或算法族，不存在清单可直接挂接的单一官方仓库。参考页的 CC 许可不是代码许可，也不能把概念图/百科页面当作实现来源。

### R5. 本地能力与上游概念必须分开记账

- UP-004：本地 `src/intent-graph.js` 仅生成 `planned` 任务与依赖关系，不执行 DAG、不做并行调度；对应 LLMCompiler 只能记 `partial`/机制类比，不能声称已移植。
- UP-005/015：本地推测读取是可回退的真实调用兜底（无缓存状态改变、只读、失败丢弃），没有推测写入、事务日志、补偿操作或 CPU 架构级 rollback；不是完整事务框架。
- UP-006：本地有规则/历史候选、流式 `file_path` 提取与只读预取，但没有 PrefixSpan/控制流与数据依赖挖掘器，更没有 v4 的私有工作区层与 GPU 调度。
- UP-012：`FeedbackStore` 是原型的平滑命中率权重与阈值；文档明确 contextual bandit planned，不得写成已实现。
- UP-014：本地 `ReuseStore` 是按 session/tool/path/definition/args 建键的 LRU+TTL；SHA-256 只作版本校验。它不是以内容摘要为地址的 CAS/去重存储。
- UP-002：本地 JS `ToolNgramPredictor`、`ReadHistory`、`ReuseStore` TTL 是原创/重叠功能，**没有证据表明复用了 joelvarun 的 Python 代码**。

### R6. 通用参考内容的许可

UP-013–015 的 Wikipedia 页面页脚均核实为 **CC-BY-SA-4.0**。这只涉及参考页面的文本许可；算法/体系结构概念本身不因此成为开源代码。建议独立实现，不复制大段页面文字；如文档引用原文或改编内容，由维护者评估署名与相同方式共享要求。

## 6. 建议执行顺序

1. **先冻结高风险项**：UP-006 不做直接代码/文本搬运；安排作者/法务确认。UP-010/011 也只作独立设计参考，暂不引入任何“同名项目”。
2. **优先评估 MIT 官方实现**：UP-004、UP-007、UP-009。逐项记录 commit、引入目的、修改范围、LICENSE/NOTICE、依赖扫描结果与安全审查。
3. **UP-002 作为可选的轻量参考实现**：仅用于研究预测/缓存策略差异，固定 commit；不对外宣称是微软/PASTE 官方，也不把原型测试当性能证据。
4. **其余论文项与通用技术独立实现**：以论文/参考页为设计依据，保留来源笔记和本地实现证据；避免复制受限制的论文正文/图表/代码。
5. **发布前复核清单**：维护 `upstream-manifest.yaml` 的 `pending_fields`；所有 `pending` 未关闭前，发布说明不得写“全部上游已核验开源许可证”；性能文档不把推测预取写成已提交事务或已被证明的端到端加速。

## 7. 直接证据索引

- arXiv 论文与许可证：[2605.13360](https://arxiv.org/abs/2605.13360)、[2506.15556](https://arxiv.org/abs/2506.15556)、[2312.04511](https://arxiv.org/abs/2312.04511)、[2510.04371](https://arxiv.org/abs/2510.04371)、[2603.18897 v4](https://arxiv.org/abs/2603.18897) / [v1](https://arxiv.org/abs/2603.18897v1)、[2607.03333](https://arxiv.org/abs/2607.03333)、[2510.06917](https://arxiv.org/abs/2510.06917)、[2610.21463](https://arxiv.org/abs/2610.21463)、[2510.02044](https://arxiv.org/abs/2510.02044)、[2607.23933](https://arxiv.org/abs/2607.23933)、[1003.0146](https://arxiv.org/abs/1003.0146)。
- GitHub 代码/许可证：[joelvarun/speculative-tools](https://github.com/joelvarun/speculative-tools/blob/master/LICENSE)、[SqueezeAILab/LLMCompiler](https://github.com/SqueezeAILab/LLMCompiler/blob/main/LICENSE)、[shivankarnitish/paste-agent（第三方）](https://github.com/shivankarnitish/paste-agent/blob/master/LICENSE)、[baihuajun24/spork](https://github.com/baihuajun24/spork/blob/main/LICENSE)、[LARK-AI-Lab/SpecAgent](https://github.com/LARK-AI-Lab/SpecAgent/blob/main/LICENSE)。上述 license 页面均由 GitHub REST `/repos/{owner}/{repo}/license` 实际读取并解码核对。
- 通用参考页：[Incremental computing](https://en.wikipedia.org/wiki/Incremental_computing)、[Content-addressable storage](https://en.wikipedia.org/wiki/Content-addressable_storage)、[Speculative execution](https://en.wikipedia.org/wiki/Speculative_execution)。
- 本地证据：`docs/ROADMAP.md`、`docs/ARCHITECTURE.md`、`README.md`、`src/sequence-predictor.js`、`src/feedback.js`、`src/intent-graph.js`、`src/store.js`、`src/reuse.js`、`src/stream-args.js`、`src/prefetch.js` 与 `package.json`。本次未修改这些本地文件。
