# DSH Speculative

给 DeepSeek Harness（DSH）用的本地预测式加速插件。

它做的事很简单：在你打字或模型生成工具调用的时候，提前把接下来大概率要读的文件、git log、grep/glob 结果准备好。等真正的工具调用到了，如果参数、权限、文件版本都对得上，就直接复用；对不上就让 DSH 原生工具照常执行，不会挡路，也不会写文件或跑有副作用的命令。

当前版本：**1.1.0**（已发布）。  
发布页：<https://github.com/hccccc01333/dsh-speculative/releases/tag/v1.1.0-product>

## 它到底能帮什么

| 你正在做的 | 插件会提前做的 | 真正调用时 |
| --- | --- | --- |
| 输入里提到要读的文件 | 打字时预取；模型流式生成 `read` 参数时也可能提前读 | 路径/范围/版本仍一致才复用 |
| 问最近提交 | 预取 `git log` | 工作目录、格式、limit、HEAD 一致才复用 |
| 搜 TODO、找文件、看 diff | 提前跑对应的只读工具 | 只复用经过验证的相同结果 |
| 改范围重新输入 | 保留仍兼容的在途任务，取消失效任务 | 新请求继续用有效结果 |
| 一轮回答结束后的空闲 | 本地预测下一步可能需要什么，低成本准备一项 | 下一轮直接命中，或安静丢弃 |

它**不提升模型推理速度**，也不是自动写代码代理。省下的是本地工具执行时间；如果预取没赶在真实调用前完成，冷启动可能比原生还慢一点。

## 安装

推荐先建一个独立 profile 试：

```powershell
dsh --profile my-profile --from-default-profile sdk
dsh plugin --profile my-profile add github:hccccc01333/dsh-speculative
dsh --profile my-profile --dump-config
```

最后一条能看到 `dsh-speculative` 且 `enabled: true` 就装好了。

Desktop 用户可以直接在 DSH 插件管理器里添加这个 GitHub 包，或者执行：

```powershell
dsh plugin --profile desktop add github:hccccc01333/dsh-speculative
```

不用改任何环境变量，也不依赖仓库本地路径。装好后正常用 DSH 就行。

### 暂时关掉 / 卸载

插件管理器里关掉，或在 profile overlay 里写：

```yaml
- id: dsh-speculative
  config:
    enabled: false
```

卸载：

```powershell
dsh plugin --profile my-profile remove '@local/dsh-speculative'
```

卸载不会自动删除可选的数据文件；想清干净可以删 profile 里插件对应的 `.state` 目录。

## 默认行为

装上是「均衡」模式，开箱就会做输入预测、只读工具预测和空闲准备：

- 草稿输入 → 预取读取 / git log / 搜索预览；
- 模型流式工具调用 → 只读 `read`、`grep`、`glob`、`files.list`、`git.status/diff/show` 预览；
- 正式 `read` 遇到匹配的在途预取，最多等 25ms 共享结果；
- 会话内学习工具转移和参数习惯；
- 空闲 1.5 秒后最多准备一项，用户一打字/工具一开始就跑；
- **主动下一步建议默认关闭**，需要时在 Dashboard 插件设置的 `Proactive next-step hints` 里打开。开启后只在输入框为空时出现，最多 3 条；点一下只填进可编辑草稿，绝不自动发送。

Dashboard 里还有三档预设，保存后立即作用于运行时：

| 模式 | 并发预取 | 空闲准备 | 主动建议 |
| --- | ---: | --- | --- |
| 保守 Conservative | 1 | 关 | 关 |
| 均衡 Balanced | 2 | 开 | 关 |
| 增强 Aggressive | 4 | 开 | 自动打开 |

额外模型调用、联网预测、跨会话持久学习始终默认关闭，增强模式也不会偷偷打开它们。

## 几个常用开关

完整配置和默认值在 `index.js` 的 `readConfig`，Dashboard/`docs/DETAIL.md` 也有说明。最常动的就这些：

| 配置 | 默认 | 作用 |
| --- | --- | --- |
| `enabled` | `true` | 总开关 |
| `regionReuse` | `verified` | 范围复用：`off` 只走原生，`shadow` 只记录不返回，`verified` 才复用验证通过的投影/多段合并 |
| `idlePrepare` / `nextIntentMode` | `true` / `local` | 本地空闲准备；`off` 关闭，`shadow` 只统计不预取 |
| `proactiveHints` | `false` | 输入区附近显示下一步建议 |
| `retainCompatibleJobs` | `true` | 同资源在途预取不因新 revision 重启 |
| `inFlightWaitMs` | `25` | 正式 read 等待匹配在途任务的硬上限（0 关闭） |
| `searchReuseEnabled` | `false` | 精确 grep 缓存复用（TTL 3s；无工作区版本时默认不启用） |
| `extraModelCallsPerTurn` | `0` | 每轮额外模型预测调用上限 |
| `networkPrediction` / `persistentLearning` | `false` / `false` | 预测性联网 / 持久化行为学习，默认都关 |
| `auditFile` | `''` | 配置后才会写审计等可选本地状态文件 |

## 隐私与可靠性

- 插件本体只执行只读操作，**不写项目文件、不跑 shell、不自动发送消息**。任何预测错了就退回 DSH 原生工具。
- 意图记忆默认只放在当前会话内存里，30 分钟过期，会话销毁或关闭插件即清空；不保存模型隐藏推理、文件全文或工具结果。
- Dashboard → `Clear learned preferences` 可清掉本地偏好计数；也提供 `POST /api/speculative/privacy/clear`。
- 审计只写哈希目标；Diagnostics 导出会递归脱敏路径、内容、参数等字段。
- 只有显式配置 `auditFile` 才会写插件本地状态；只有显式开 `persistentLearning` 才会写 SQLite 预测历史。
- 额外模型调用没有捆绑 provider；A4 模型辅助分支默认不可用。

详细说明：[隐私说明](docs/PRIVACY.md) · [FAQ 和故障排查](docs/FAQ.md)

## 现在的能力边界

这是本地轻量实现，不是论文复现实验，也没有训练任何模型：

- 意图预测用规则 + 会话内反馈 + 工具轨迹；覆盖编程、学习、文档、论文、小说、数据、产品、日常 8 类常见需求，不理解时返回空，不硬猜。
- SWAN 范围策略已有：精确范围、相邻扩展、128 行块、≤96KiB 小文件全读，以及同目录/测试目录相关文件准备（最多 1 个）。
- 已验证的多个缓存片段可以合并；缺一块或重叠内容冲突时会回退原生读取。
- 范围层级目前是固定阈值，还没根据历史命中率自适应调层；缺口也不会由插件单独后台补读。
- 搜索缓存默认关闭（TTL 不是工作区版本保证）。`git.status/diff/show` 等只做预测/精确验证，不把 HEAD 相同当成工作树相同。
- 真机效果看场景：预取来得及且文件未变才省时间；模型本身耗时远大于本地工具时，感受不会很明显。真机截图和人工视觉评审还没做，目前 UI 由自动化渲染测试 + 独立 `specweb` 真实 HTTP 启动验证覆盖。

## 开发与测试

```powershell
node --test "test/*.test.mjs"      # 158 tests
node tools/release-evidence.mjs    # 产品发布检查 -> research/release-evidence.json
```

发布检查重点看：能装、能启用/关闭/卸载；真实 DSH 能跑；复用正确；意图变化和文件变化会失效；失败自动回退；不产生隐藏费用；缓存有界；UI 可用。300 场景 live 模型实验只是可选性能研究，不是发布门槛。

目录：

- `index.js` / `client.js` — Host 组合入口与 DSH 客户端插件。
- `src/` — 交互、预测、意图记忆、调度、执行、缓存、归因/学习。
- `test/` — Node 测试。
- `benchmarks/`、`research/` — 性能/真实宿主实验与发布证据。
- `docs/` — 架构、细节、FAQ、隐私等文档。

## License

MIT
