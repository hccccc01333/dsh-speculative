# Policy simulation — dsh-speculative

`bench/policy.mjs` is a deterministic synthetic evaluation of the adaptive feedback policy against a fixed-threshold static baseline. It imports the real `FeedbackStore` from the plugin but does not run DSH, tools, files, HTTP, or a model. Its numbers are properties of this synthetic stream, not measurements of user-visible improvement.

## Run

```bash
node bench/policy.mjs
node bench/policy.mjs --quick
```

The script prints one pretty-printed JSON report to stdout. `--quick` reduces the number of rounds from 4000 to 1000; the seed, candidate table, budget, value, and cost remain fixed.

## Scenario

- Seed `20261224`; each round draws four candidate usefulness events from fixed per-source Bernoulli probabilities.
- Budget: at most 2 candidates per round.
- Value per useful selection: 1. Cost per attempt: 0.15. Utility = hits × 1 − attempts × 0.15.
- Candidate table:

| Source | Confidence | Useful probability |
|---|---:|---:|
| history | 0.72 | 0.10 |
| stream | 0.60 | 0.80 |
| rule | 0.55 | 0.60 |
| sequence | 0.50 | 0.75 |

The static baseline keeps candidates with `confidence >= 0.35`, sorts by confidence, and takes two. The adaptive policy uses `confidence × feedback.weight(source, session)` and `feedback.threshold(session)` from `FeedbackStore`, then records each selected attempt and hit in the same session.

## One actual run

Node `v24.19.0`, Windows 10.0.19045, Intel Core i5-10200H, 4000 rounds:

| Metric | Static baseline | Adaptive policy |
|---|---:|---:|
| Attempts | 8000 | 8000 |
| Hits | 3624 | 6227 |
| Precision (hits / attempts) | 0.453 | 0.778 |
| Utility (value − cost) | 2424 | 5027 |
| Hits per round | 0.906 | 1.554 |

For the adaptive run, `history` was selected 4 times (0 hits), `stream` 4000 times (3245 hits), `sequence` 3995 times (2982 hits), and `rule` once; final threshold was 0.267. The static baseline never selected `rule` or `sequence` because their raw confidence ranked below `history` and `stream`.

## Interpretation limits

This scenario deliberately gives the high-confidence `history` source a low usefulness rate so that adaptation has something to correct. Results will differ with other probabilities, budgets, confidence values, costs, or exploration behavior. The simulation does not measure latency, token savings, user satisfaction, or real prediction quality, and it must not be quoted as a DSH or end-to-end performance result. It is an evaluation harness for checking that learned weights and thresholds respond to observed outcomes and can change candidate selection under a bounded budget.
