# Project operating instructions — DSH Speculative

Approved by the operator on 2026-12-25. These instructions supersede research-paper-reproduction goals and the earlier academic release gate.

## Product positioning

DSH Speculative is an installable, usable, maintainable DSH plugin for ordinary users. Research papers are sources of product ideas, not templates to reproduce. Absorb the useful mechanism; do not reproduce full experiments, training pipelines, datasets or academic evaluation suites.

## Engineering priority order

1. **Functional completeness** — predictive interaction actually runs.
2. **User experience** — install and use with minimal configuration; no nuisance.
3. **Reliability** — a wrong prediction must never impair normal work.
4. **Performance** — reduce real waiting, control resource use.
5. **Compatibility** — fit existing DSH plugin mechanics.
6. **Maintainability** — clear structure, avoid overdesign.
7. **Effectiveness evidence** — enough engineering tests to prove the feature works.

## Papers to product capabilities

| Paper | Product capability to absorb | Not required |
| --- | --- | --- |
| SIA | Async interaction, dynamic plans | Training framework |
| SWAN | Smart range reuse | Original benchmark |
| Heartbeat | Continuous prediction, compatible job retention | Voice experiment setup |
| OnePred | Next-turn intent prediction | Two-stage RL |
| ProAct | Prepare during idle time | Academic datasets |
| ProSeek | Decide when intervention is useful | Mobile benchmark environment |
| Self-Speculating | Learn prediction from own history | Joint RL/model training |

## Release standard (product-first)

Not release blockers:

- 300 real-model paired experiments are optional performance research.
- Model fine-tuning / reinforcement learning is not required.
- Reproducing paper results or statistical significance is not required.
- Do not burn large token budgets just to prove performance.

Release focuses on:

- plugin installs, enables, disables and uninstalls correctly;
- core functionality works in real DSH;
- predicted results are reused only when correct;
- changed user intent adjusts/cancels work;
- modified files invalidate old evidence;
- wrong predictions fall back automatically;
- no hidden extra fees, memory leaks or material performance regression;
- UI is functional, clear and pleasant.

## Defaults after verification

| Capability | Default |
| --- | --- |
| Draft/input prediction | ON |
| Tool-call prediction | ON |
| Compatible job retention | ON |
| Safe range reuse | ON |
| Local next-turn intent prediction | ON |
| Local low-cost idle preparation | ON |
| In-session behavior learning | ON |
| Proactive interaction suggestions | OPTIONAL (user choice) |
| Extra model calls | OFF |
| Network prediction | OFF |
| Cross-session persistent learning | OFF |

Low-risk capabilities proven in tests ship enabled by default. Extra cost, privacy-sensitive or interruptive features are user choices. Prefer extending existing modules over building parallel frameworks. Use lightweight local algorithms unless a model is genuinely needed. Local computation over external servers. Automatic behavior over configuration burden. Do not add modules just to cite papers; do not ship research-only complexity without user value.

**Final success test:** after installation, during ordinary DeepSeek use, the user feels responses start sooner, the plugin anticipates their next need, and there is no noticeable extra cost or operational burden.
