# Showcase / 效果图

本目录只放可公开的示意图和经过裁剪的真实 UI 截图。截图来自项目内隔离的 `DSH_HOME`、全新 web profile 和独立 headless Edge；没有使用操作者桌面里的工作区、账号标识或真实会话内容。

This directory contains public diagrams and cropped real UI captures. Captures came from an isolated project-local `DSH_HOME`, a fresh web profile and a separate headless Edge instance. No personal workspace, account identifier or real user conversation is included.

- `banner.svg` — README hero banner / README 顶部横幅
- `workflow.svg` — Chinese workflow diagram / 中文工作流程图
- `workflow-en.svg` — English workflow diagram / 英文工作流程图
- `dsh-speculative-draft-live.png` — Real isolated DSH: typing a partial request shows a right-aligned floating predictive strip directly above the composer with the live inferred next needs / 真实隔离 DSH：输入尚未完成时，输入框右上方浮动条即时显示对下一步需求的预测
- `dsh-speculative-suggestions.png` — Idle after a completed answer: compact `Next steps` bar above the composer with short suggestions and real plan states (`Preparing 0/1`, `Prepared 1 resource`) / 回答完成后的空闲状态：输入框上方紧凑的下一步预测条及真实准备状态
- `dsh-speculative-draft-filled.png` — After clicking a suggestion, the exact text is inserted into the editable composer and the floating strip switches to draft-driven predictions; nothing is auto-sent / 点击建议后文本填入可编辑输入框，浮动条切换为当前草稿驱动的预测，不自动发送

The PNGs are cropped to the composer center column so sidebars, account text and the environment path panel are not retained. Temporary full captures were deleted after cropping. The screenshots show a real light-theme render; dark theme remains covered by automated client tests.
