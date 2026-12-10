---
name: complexity-routing
description: Rate how complex a coding request is and pick Claude Haiku 5.5, Sonnet 5.5 or Opus 5.5 for it, using the model loaded on the local model server as the classifier. Use when asked which model a task should go to, why the router chose a tier, to classify a prompt, to pin or force a tier, or to run pi with the `router/auto` model.
---

# Complexity routing

The router is the pi virtual model `router/auto`, defined in `.pi/extensions/complexity-router/index.ts` at the project root. On every user turn it sends the message, up to three earlier user messages and the previous tier to the chat model currently loaded on the local OpenAI-compatible server (`local.baseUrl`, now model-machine at `http://localhost:8000`). That model returns a score from 1 to 10 using `references/rubric.md`, and `router.config.json` maps the score to a tier:

| Score | Tier | Model | Thinking |
|---|---|---|---|
| 1-3 | haiku | `amazon-bedrock/us.anthropic.claude-haiku-5-5` | low |
| 4-7 | sonnet | `amazon-bedrock/us.anthropic.claude-sonnet-5-5` | medium |
| 8-10 | opus | `amazon-bedrock/us.anthropic.claude-opus-5-5` | medium |

Tool-call continuations and retries stay on the model that handled the turn. Compaction summaries go to `directTier` (sonnet). If the local model fails, the turn goes to `fallbackTier` (sonnet) and the log records the error.

## Classify a request without running an agent

Run from the project root:

```bash
npm run classify -- "add retries to the upload client"
npm run classify -- "yes do it" --previous opus   # follow-up in an existing session
```

The output has `tier`, `score`, `signals`, `reason`, the local model used and the target Claude model. Read `references/rubric.md` before explaining or disputing a score; it is the classifier's system prompt, word for word.

## Run pi through the router

```bash
pi --model router/auto                       # interactive; trust the project when asked so .pi/extensions loads
pi -p -ne -e .pi/extensions/complexity-router/index.ts --model router/auto "<prompt>"
ROUTER_DRY_RUN=1 pi --model router/auto       # local model answers; decisions are still made and logged
ROUTER_FORCE_TIER=opus pi --model router/auto # skip classification
```

In interactive mode the footer shows `route: <tier> (<score>/10)`. `/route` shows the last decision. `/route haiku|sonnet|opus` pins a tier for the rest of the process and `/route auto` unpins.

Real dispatch goes to Amazon Bedrock and needs the Bedrock API key in the environment. Prefix any command with `scripts/with-bedrock.sh` (for example `scripts/with-bedrock.sh pi --model router/auto`), or `source scripts/with-bedrock.sh` once per shell. It reads the `SECRET=` line of `$BEDROCK_KEY_FILE` (default `~/.secrets/bedrock-api-key`) into `AWS_BEARER_TOKEN_BEDROCK` and sets `AWS_REGION=us-east-2` unless it is already set. Never print the key. Without access, use `ROUTER_DRY_RUN=1` instead.

## Explain a past decision

Each routed user turn appends one JSON line to `.pi/routing-log.jsonl`: `tier`, `score`, `reason`, `signals`, `source` (`classifier`, `forced`, `pinned` or `fallback`), `intended` and `dispatched` model, `classifierMs` and any `error`. Quote `reason` and `signals` when explaining why a request went to a tier.

## Prerequisites

- A local OpenAI-compatible server at `local.baseUrl` (default `http://localhost:8000`, model-machine) with a chat model loaded. Check with `curl -s localhost:8000/api/v1/engine`. The router finds the loaded model through LM Studio's `/api/v0/models` or model-machine's `/api/v1/engine`, otherwise it uses the first non-embedding model in `/v1/models`. Set `LOCAL_MODEL` to choose one explicitly, or `LOCAL_BASE_URL` for another server.
- `npm install` in the project root.

To change how requests are scored, use the `routing-eval` skill: rubric edits must be checked against the labeled prompts.
