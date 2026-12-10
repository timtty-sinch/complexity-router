# Complexity routing

Complexity-based model routing for the [pi](https://pi.dev) coding agent. The model currently loaded on a local OpenAI-compatible server (model-machine at `http://localhost:8000`) rates each user turn from 1 to 10, and the pi virtual model `router/auto` dispatches the turn to Claude Haiku 5.5, Sonnet 5.5 or Opus 5.5.

```text
user turn -> router/auto (pi virtual model)
          -> local loaded model + rubric -> score 1-10
          -> 1-3 haiku-5-5 | 4-7 sonnet-5-5 | 8-10 opus-5-5
          -> tool calls and retries in the same turn stay on that model
```

## Skills

| Skill | Use it to |
|---|---|
| `.agents/skills/complexity-routing` | Classify a request, explain or pin a tier, run pi through the router |
| `.agents/skills/routing-eval` | Test the pipeline, fix misroutes, tune the rubric and thresholds |

Read the matching skill before doing either kind of work.

## Layout

| Path | Purpose |
|---|---|
| `router.config.json` | Local model server (`local`), score thresholds, tier-to-model map, fallback tier, log path |
| `.agents/skills/complexity-routing/references/rubric.md` | Scoring rubric. It is sent to the classifier verbatim as its system prompt |
| `src/config.ts` | Config loading and environment overrides, score-to-tier mapping |
| `src/local.ts` | Finds the loaded model (LM Studio `/api/v0/models`, model-machine `/api/v1/engine`, else `/v1/models`); JSON-schema chat completions |
| `src/classifier.ts` | Builds the classifier request and returns a `Classification` |
| `src/router.ts` | Per-turn decision with fallback; appends to `.pi/routing-log.jsonl` |
| `.pi/extensions/complexity-router/index.ts` | Registers `router/auto`, the `local-router` provider used by dry runs, and `/route` |
| `tests/` | Labeled prompts, classifier eval, SDK and CLI pipeline tests |

## Commands

```bash
npm install
npm run typecheck
npm run classify -- "<request>" [--previous haiku|sonnet|opus]
npm run eval                          # classifier vs tests/fixtures/prompts.jsonl
ROUTER_DRY_RUN=1 npm run test:sdk     # end to end through the pi SDK
ROUTER_DRY_RUN=1 npm run test:cli     # end to end through the pi CLI
scripts/with-bedrock.sh npx tsx tests/bifrost-suite.ts --prompts <prompts.json> --runs 20   # cost vs fixed Sonnet (paid; suite not included)
scripts/with-bedrock.sh pi --model router/auto   # use the router interactively, dispatching to Bedrock
```

Environment overrides: `ROUTER_DRY_RUN=1` dispatches to the local model and still logs the intended tier. `ROUTER_FORCE_TIER=haiku|sonnet|opus` skips classification. `ROUTER_MAX_TOKENS=<n>` caps output tokens on every dispatched request; thinking counts against the cap, and a reply that hits it before writing text is dropped by pi, so keep it well above the thinking budget. `LOCAL_BASE_URL` and `LOCAL_MODEL` override the local server and model. `ROUTER_CONFIG` points to another config file.

## Requirements

- A local OpenAI-compatible server at `local.baseUrl` (now `http://localhost:8000`, model-machine) with a chat model loaded. Check with `curl -s localhost:8000/api/v1/engine`. LM Studio and other servers also work; change `local.baseUrl`.
- For real dispatch, Amazon Bedrock access to the `us.anthropic.claude-*-5-5` inference profiles. Bedrock API keys are often scoped to one region; an `AccessDeniedException` on `bedrock:InvokeModel*` usually means the wrong `AWS_REGION`. Wrap commands in `scripts/with-bedrock.sh`, which exports `AWS_BEARER_TOKEN_BEDROCK` from the `SECRET=` line of `$BEDROCK_KEY_FILE` (default `~/.secrets/bedrock-api-key`) and sets `AWS_REGION=us-east-2` unless `AWS_REGION` is already set. Without access, use `ROUTER_DRY_RUN=1`.
- Node 22 or later. The Python virtual environment at `./.venv` is created and activated by convention; this project has no Python code.

## Rules

- The rubric file is the only definition of the scores. Do not hard-code complexity heuristics in TypeScript; change the rubric or thresholds and prove it with `npm run eval`.
- Every rubric or threshold change keeps all fixtures in `tests/fixtures/prompts.jsonl` passing. Add a fixture for every misroute you fix.
- When in doubt, route up: under-routing costs more than over-routing.
- Continuations and retries must keep the model that handled the turn, so prompt caches and thinking signatures stay valid. Only `reason: "user"` requests are reclassified.
- Live pipeline runs (without `ROUTER_DRY_RUN`) bill the Bedrock account. Ask before running them.
- `.pi/routing-log.jsonl` is local test output; do not commit it.
