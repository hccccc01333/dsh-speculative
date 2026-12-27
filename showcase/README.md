# Showcase / 效果图

本目录只放可公开的示意图和经过裁剪的真实 UI 截图。截图来自项目内隔离的 `DSH_HOME`、全新 web profile 和独立 headless Edge；没有使用操作者桌面里的工作区、账号标识或真实会话内容。

This directory contains public diagrams and cropped real UI captures. Captures came from an isolated project-local `DSH_HOME`, a fresh web profile and a separate headless Edge instance. No personal workspace, account identifier or real user conversation is included.

## V2.0 · 下一轮结果预测

[还未追问时显示占比](predictive-ui/pretyped.jpg) · [改问差额时直接展示另一份结果](predictive-ui/prehit.jpg) · [复现步骤与统计口径](../docs/PREDICTIVE_UI.md#迭代四--在下一句之前准备结果)

两张图来自同一个 DSH 测试会话。模拟模型只回答了西区销量更高。占比、差额都在本地提前算好，第二张图中的问题尚未发送。

## V2.0 · 预测式工作区

[离线走查页](predictive-ui/index.html) · [设计手册](../docs/PREDICTIVE_UI.md)

![工作区中同时调整两套方案](predictive-ui/workspace-final.jpg)

[展开前](predictive-ui/ready-work.jpg) · [手工编辑合并稿](predictive-ui/merged-final.jpg) · [360 px 窄屏](predictive-ui/work-small.jpg) · [表格](predictive-ui/table-work.jpg) · [编辑器](predictive-ui/edit-work.jpg) · [计算器](predictive-ui/calc-work.jpg) · [流程图](predictive-ui/flow-start.jpg)

## V2.0 · 直接在回答下操作

![回答下方的互动清单](predictive-ui/in-chat.jpg)

- [只勾选一项](predictive-ui/single.jpg) · 访谈任务有可用查证方向时，排序切换为查原话。可直接复制选择的清单。
- [窄屏对话](predictive-ui/inline-dark.jpg) · 不打开右栏也能操作。
- [对比数据](predictive-ui/chart.jpg) 和 [修改数值后](predictive-ui/adjusted.jpg) · 把夏季销量从 36 改为 57，观察最高项变化。

## 上轮侧栏方案与初版对照

[在浏览器中打开本地对照页](predictive-ui/index.html) · [设计手册和参考资料](../docs/PREDICTIVE_UI.md)

在本地仓库打开 `showcase/predictive-ui/index.html` 可逐项切换画面。GitHub 网页可直接展开下方旧版截图对照。两次均使用隔离 DSH Web 0.3.0-rc.5、相同的访谈示例和本地脚本回复。主动建议由测试主动开启，安装后默认关闭。

![上轮画布以优先级排序为主建议，输入区和画布保持一致](predictive-ui/result.jpg)

<details>
<summary>改版前 · 三排按钮和不相关的追问</summary>

![旧版画布和输入区](predictive-ui/before.jpg)

</details>

- [输入补全](predictive-ui/suffix.jpg) · 灰色为已有文字，蓝色为点击后会补上的文字。
- [优先方向](predictive-ui/changed.jpg) · 选择查找原话后，输入框上方同步更新。
- [420 px 深色画布](predictive-ui/dark.jpg) · 右栏独立显示时仍能看到三个方向。
- [设置页](predictive-ui/preferences.jpg) · 常用开关、准备模式和额外预测调用次数。

## Earlier assets / 历史素材

- `banner.svg` — README hero banner / README 顶部横幅
- `workflow.svg` — Chinese workflow diagram / 中文工作流程图
- `workflow-en.svg` — English workflow diagram / 英文工作流程图
- `dsh-speculative-draft-live.png` — Real isolated DSH: typing a partial request shows a right-aligned floating predictive strip directly above the composer with the live inferred next needs / 真实隔离 DSH：输入尚未完成时，输入框右上方浮动条即时显示对下一步需求的预测
- `dsh-speculative-suggestions.png` — Idle after a completed answer: compact `Next steps` bar above the composer with short suggestions and real plan states (`Preparing 0/1`, `Prepared 1 resource`) / 回答完成后的空闲状态：输入框上方紧凑的下一步预测条及真实准备状态
- `dsh-speculative-draft-filled.png` — After clicking a suggestion, the exact text is inserted into the editable composer and the floating strip switches to draft-driven predictions; nothing is auto-sent / 点击建议后文本填入可编辑输入框，浮动条切换为当前草稿驱动的预测，不自动发送

The PNGs are cropped to the composer center column so sidebars, account text and the environment path panel are not retained. Temporary full captures were deleted after cropping. The screenshots show a real light-theme render; dark theme remains covered by automated client tests.
