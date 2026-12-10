---
name: routing-eval
description: Test and tune the complexity router - run the classifier eval against labeled prompts, run the end-to-end pipeline through the pi SDK or pi CLI, add fixtures, and adjust the rubric or score thresholds. Use when changing the rubric, router.config.json or the router extension, when a request was routed to the wrong tier, when switching the local classifier model or server, or when asked to verify the routing pipeline.
---

# Routing eval

Three checks, from cheapest to most complete. Run them from the project root.

| Check | Command | Calls | Verifies |
|---|---|---|---|
| Classifier eval | `npm run eval` | Local model only | Each prompt in `tests/fixtures/prompts.jsonl` lands in its expected tier. Exits 1 below 80% accuracy (`-- --min 0.9` to change) |
| SDK pipeline | `ROUTER_DRY_RUN=1 npm run test:sdk` | Local model only | The extension loads through `createAgentSession`, `router/auto` routes four turns in one session (haiku, sonnet, opus, then an opus follow-up), and the log matches the model that answered |
| CLI pipeline | `ROUTER_DRY_RUN=1 npm run test:cli` | Local model only | The same through `pi -p --mode json`, one process per prompt |

Drop `ROUTER_DRY_RUN=1` and prefix `scripts/with-bedrock.sh` to dispatch to the real Claude models on Bedrock, for example `scripts/with-bedrock.sh npm run test:sdk`. That spends money on the Bedrock account; ask before running it. An `AccessDeniedException` naming `bedrock:InvokeModel*` is a permissions problem, not a router bug: check that `AWS_REGION` is the region your key is scoped to. `npm run typecheck` must pass after any code change.

## When a request is routed to the wrong tier

1. Reproduce it: `npm run classify -- "<the request>"`, adding `--previous <tier>` if it was a follow-up.
2. Add it to `tests/fixtures/prompts.jsonl` with the tier it should get: `{"id": "s8", "expect": "sonnet", "message": "..."}`. For follow-ups, add `"previousTier"` and `"prior": ["earlier user message"]`.
3. Fix the general rule, not the example. Prefer, in order:
   - A sharper anchor or example in the score table of `../complexity-routing/references/rubric.md`
   - A new raise or lower signal in the rubric
   - Moving `thresholds` in `router.config.json`, only when many fixtures sit one point on the wrong side of a boundary
4. Run `npm run eval` until every fixture passes, including the ones that passed before. Then run one pipeline check.

Under-routing (a hard task sent to haiku) costs more than over-routing; the eval prints both counts. When a request is genuinely borderline, label it with the higher tier.

## When switching the classifier model

Load the new model on the local server (model-machine: `POST /api/v1/engine/load`; LM Studio: `lms load <model>`), or set `LOCAL_MODEL`. To use another server, change `local.baseUrl` in `router.config.json` or set `LOCAL_BASE_URL`. Then run `npm run eval` and report accuracy and the median latency from the output. `local.reasoningEffort` is `"none"` to keep classification at about 2-5 s; try `"low"` if a smaller model scores poorly, and recheck latency.

## Cost benchmark (Bifrost suite)

`tests/bifrost-suite.ts --prompts <prompts.json>` runs a Bifrost-style router test suite (an array of `{id, category, expected_tier, prompt, check}`, where `check` is an optional answer regex; the 25-prompt suite used for the reports in `results/` is not included in this repository) through `router/auto` and a fixed `sonnet` baseline, then writes `results/bifrost-suite/<timestamp>/report.md`, `results.csv` and `answers.jsonl`. Flags: `--runs`, `--only <ids or categories>`, `--arms router` (skip the baseline), `--max-tokens`. `tests/judge-complex.ts --prompts <prompts.json> --run-dir <run>` judges router against baseline answers blind, writing `judging.md`. It bills Bedrock, roughly $20 for the full 20-run suite; ask first and estimate with `--runs 1`.

Findings from 2026-12-09/10 (20 runs; Opus thinking compared at 1 run):

- The router cut cost 79% on the 22 prompts it sent to Haiku or Sonnet, with every check passing on both arms.
- The 3 prompts scored 8-9 went to Opus. Opus writes 1.5-3.5x as many tokens as Sonnet and costs more per token: $0.80 per pass at high thinking, $0.56 at medium, $0.42 at low, against $0.15 for Sonnet. The full suite breaks even only if those prompts cost at most about $0.23 per pass, so the thinking level alone cannot make the router cheaper than fixed Sonnet on this mix. Only the Opus threshold, or how often prompts reach it, can.
- Do not use `--max-tokens 4096` with thinking enabled: Opus spends the cap thinking and returns no text.

## Files

- `src/classifier.ts` builds the classifier request and maps scores to tiers
- `src/router.ts` decides each turn and writes `.pi/routing-log.jsonl`
- `.pi/extensions/complexity-router/index.ts` registers `router/auto` and `/route`
- `tests/eval-classifier.ts`, `tests/sdk-pipeline.ts`, `tests/cli-pipeline.sh` are the three checks
