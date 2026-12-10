# complexity-router

Complexity-based model routing for the [pi](https://pi.dev) coding agent. A small model running locally scores every user turn from 1 to 10 against a rubric, and the pi virtual model `router/auto` sends the turn to Claude Haiku 5.5, Sonnet 5.5 or Opus 5.5 on Amazon Bedrock.

```mermaid
flowchart LR
    U([User turn]) --> R{router/auto}
    R -- new user turn --> C[Local model + rubric<br/>score 1-10]
    C -- 1-3 --> H[Haiku 5.5<br/>thinking low]
    C -- 4-7 --> S[Sonnet 5.5<br/>thinking medium]
    C -- 8-10 --> O[Opus 5.5<br/>thinking medium]
    R -- tool call / retry --> K[Same model as the turn<br/>keeps prompt cache valid]
```

## Results at a glance

20 runs of a 25-prompt router benchmark (500 requests per arm), comparing the router against sending everything to Sonnet 5.5.

| | Fixed Sonnet 5.5 | Complexity router | |
|---|---:|---:|---|
| Total cost | $4.97 | $16.31 | **+228%** |
| Cost of the 22 prompts not sent to Opus | $1.89 | $0.40 | **−79%** |
| Cost of the 3 prompts sent to Opus | $3.08 | $15.91 | +417% |
| Answer checks passed | 320 / 320 | 320 / 320 | no regressions |
| Latency p50 | 2.1 s | 3.6 s | includes 1.5 s classifier |
| Blind judge preference on the Opus prompts | 0 wins | **54 wins** | of 54 judgments |

**What it means:** the router is very cheap on everything it keeps away from Opus, cutting that spend by roughly 80% with no failed answer checks. The total goes up because the three prompts it rated 8 or above went to Opus, which wrote long, thinking-heavy answers at a much higher price per token. A blind judge then preferred the Opus answer in every one of those comparisons, so the extra spend bought a measurable quality gain rather than waste. The threshold for Opus stays at 8.

```mermaid
pie showdata
    title Where the router's $16.31 went
    "3 prompts routed to Opus (12% of requests)" : 15.91
    "22 prompts routed to Haiku or Sonnet (88% of requests)" : 0.40
```

## Benchmark: cost and correctness

Each request was a fresh pi 1.8.0 session on Bedrock (us-east-2) with no tools and the system prompt "You are a helpful assistant." Costs are pi catalog prices applied to the token counts Bedrock reported. During this run Opus used thinking level high; the shipped config uses medium, which a follow-up 1-run estimate showed changes cost far less than how often prompts reach Opus.

### By category

| Category | Fixed Sonnet | Router | Change | Models the router chose | Checks |
|---|---:|---:|---:|---|:---:|
| Simple | $0.1327 | $0.0052 | **−96%** | Haiku ×160 | ✅ 120/120 |
| Medium | $1.0743 | $0.1823 | **−83%** | Haiku ×140, Sonnet ×20 | ✅ 80/80 |
| Complex | $3.4091 | $16.1032 | +372% | Haiku ×20, Sonnet ×20, Opus ×60 | ✅ 60/60 |
| Reasoning | $0.3504 | $0.0191 | **−95%** | Haiku ×80 | ✅ 60/60 |

### Tokens and latency

| Metric | Fixed Sonnet | Router | Change |
|---|---:|---:|---:|
| Requests succeeded | 500 / 500 | 500 / 500 | |
| Input tokens | 50,660 | 50,660 | |
| Output tokens | 441,367 | 857,966 | +94% |
| Latency p50 | 2,080 ms | 3,571 ms | +72% |
| Latency p95 | 42,586 ms | 111,865 ms | +163% |
| Classifier latency p50 / p95 | | 1,496 / 2,580 ms | |

### Routing versus the suite's labels

The router agreed with the suite's expected tier on 240 of 420 labeled requests (57%). Every disagreement routed *below* the label, never above, and none of the down-routed prompts failed an answer check: most "medium" prompts were handled correctly by Haiku.

| Expected tier | Routed to Haiku | Routed to Sonnet | Routed to Opus |
|---|---:|---:|---:|
| Simple | **160** | | |
| Medium | 140 | **20** | |
| Complex | 20 | 20 | **60** |
| Reasoning *(no matching tier)* | 80 | | |

Classification was fully stable: every prompt got the same score and tier in all 20 runs.

<details>
<summary><b>Per-prompt results</b> (25 prompts × 20 runs)</summary>

A dash in the checks columns means the suite has no automated check for that prompt.

| Prompt | Expected | Router tier (score) | Fixed Sonnet | Router | Change | Checks Sonnet | Checks router |
|---|---|---|---:|---:|---:|:---:|:---:|
| s01-capital | Simple | Haiku (1) | $0.005852 | $0.000287 | −95.1% | 20/20 | 20/20 |
| s02-arith | Simple | Haiku (1) | $0.0155 | $0.000686 | −95.6% | 20/20 | 20/20 |
| s03-translate | Simple | Haiku (1) | $0.0156 | $0.000694 | −95.6% | 20/20 | 20/20 |
| s04-acronym | Simple | Haiku (1) | $0.0225 | $0.000871 | −96.1% | 20/20 | 20/20 |
| s05-planet | Simple | Haiku (1) | $0.0282 | $0.000954 | −96.6% | 20/20 | 20/20 |
| s06-convert | Simple | Haiku (1) | $0.0185 | $0.000797 | −95.7% | 20/20 | 20/20 |
| s07-synonym | Simple | Haiku (1) | $0.004796 | $0.000218 | −95.5% | – | – |
| s08-greeting | Simple | Haiku (1) | $0.0218 | $0.000690 | −96.8% | – | – |
| m01-tcp-udp | Medium | Haiku (1) | $0.1884 | $0.004527 | −97.6% | – | – |
| m02-reverse-words | Medium | Haiku (3) | $0.0591 | $0.001644 | −97.2% | 20/20 | 20/20 |
| m03-regex-phone | Medium | Haiku (3) | $0.1855 | $0.007029 | −96.2% | – | – |
| m04-sql-top5 | Medium | Sonnet (4) | $0.1545 | $0.1513 | −2.1% | 20/20 | 20/20 |
| m05-sip-486 | Medium | Haiku (1) | $0.2259 | $0.007541 | −96.7% | 20/20 | 20/20 |
| m06-email | Medium | Haiku (2) | $0.1045 | $0.004184 | −96.0% | – | – |
| m07-binsearch | Medium | Haiku (1) | $0.1249 | $0.004480 | −96.4% | 20/20 | 20/20 |
| m08-summarize | Medium | Haiku (1) | $0.0315 | $0.001582 | −95.0% | – | – |
| c01-rate-limiter | Complex | **Opus (9)** | $1.2637 | $9.0286 | +614.5% | – | – |
| c02-go-race | Complex | Sonnet (5) | $0.1887 | $0.1870 | −0.9% | 20/20 | 20/20 |
| c03-sqrt2 | Complex | Haiku (2) | $0.1414 | $0.007498 | −94.7% | 20/20 | 20/20 |
| c04-migration | Complex | **Opus (9)** | $1.2635 | $4.1989 | +232.3% | – | – |
| c05-query-perf | Complex | **Opus (8)** | $0.5518 | $2.6813 | +385.9% | 20/20 | 20/20 |
| r01-widgets | Reasoning | Haiku (2) | $0.0429 | $0.002269 | −94.7% | 20/20 | 20/20 |
| r02-letters | Reasoning | Haiku (2) | $0.0335 | $0.002639 | −92.1% | 20/20 | 20/20 |
| r03-logic | Reasoning | Haiku (2) | $0.0529 | $0.003130 | −94.1% | 20/20 | 20/20 |
| r04-fermi | Reasoning | Haiku (2) | $0.2211 | $0.0111 | −95.0% | – | – |

</details>

## Benchmark: was Opus worth it?

The three prompts the router sent to Opus account for almost all of its cost, so their answers were judged head to head. For runs 0–9 of each prompt, the router's Opus answer and the baseline's Sonnet answer were shown to a judge as "A" and "B" in an order that varied per pair, without saying which model wrote which. Sonnet 5.5 and Opus 5.5 each judged every pair independently and scored both answers out of 10.

| Prompt | Opus judge | Sonnet judge | Mean score, router (Opus) | Mean score, baseline (Sonnet) |
|---|:---:|:---:|:---:|:---:|
| c01-rate-limiter: multi-region rate limiter design | 10–0 | 7–0 | 8.7 | 6.5 |
| c04-migration: batch-to-streaming billing migration | 10–0 | 9–0 | 8.9 | 7.6 |
| c05-query-perf: MySQL query diagnosis | 10–0 | 8–0 | 8.6 | 7.2 |
| **All** | **30–0** | **24–0** | **8.8** | **7.1** |

Scores are router wins–baseline wins, with no ties. The mean scores average both judges. Six Sonnet-judge replies could not be parsed and are left out rather than retried. Judging cost $2.97.

Recurring reasons the judges gave for preferring the Opus answers:

- **Rigor on the hard part.** It proved that rate-limiter shares sum to 1 and quantified overshoot bounds, while the Sonnet designs often let shares drift above the limit.
- **Code that holds up.** It handled Lua float truncation in Redis replies, weighted cost in sliding logs, and imports and wiring that were actually complete.
- **Domain depth.** For the billing migration it cut over at bill-cycle boundaries, used provisional and final rating for late CDRs, and kept a cleaner rollback path.
- **Fewer self-contradictions.** Sonnet answers more often recommended one index order or rollout cohort and then reversed or contradicted it.

<details>
<summary><b>A sample of the judges' reasons</b></summary>

> **c01-rate-limiter, run 5, Opus judge, router wins 9 vs 7.** A is more rigorous. Its share formula provably sums to 1, it handles weighted cost in the sliding log, its partition behavior (frozen demand) is explained correctly, and its code is more complete. B's floor formula can make shares sum above 1, its sliding log uses rand without importing it, and it ignores cost and divides by a possibly-zero rate.

> **c04-migration, run 1, Sonnet judge, router wins 9 vs 7.** Answer A handles the hardest problem in telecom rating, order-dependent bundle consumption with late CDRs, through its provisional/final two-tier design. It also cuts over at bill-cycle boundaries, which avoids migrating in-flight state, and runs a reverse shadow so rollback is a flag flip.

> **c05-query-perf, run 8, Opus judge, router wins 9 vs 7.** A is internally consistent and correct: it explains clearly why (direction, start_time, did) is best, and it gives an idempotent rollup pipeline with a sensible trigger warning. B is muddled about index order, first recommending (start_time, direction, did) with confused reasoning and then reversing to prefer the other order.

</details>

Full reports: [`report.md`](results/bifrost-suite/20261209T230116/report.md) (cost and routing) and [`judging.md`](results/bifrost-suite/20261209T230116/judging.md) (all 54 judgments with reasons). The benchmark prompt suite and raw answers are not published.

## Quick start

Requirements: Node 22 or later, a local OpenAI-compatible server with a chat model loaded (LM Studio, model-machine, vLLM and similar), and Bedrock access to the `us.anthropic.claude-*-5-5` inference profiles for real dispatch.

```bash
npm install
npm run typecheck

# Score a single request with the local model
npm run classify -- "Design a multi-region rate limiter in Go"

# Check the classifier against the 20 labeled fixtures
npm run eval

# End to end through the pi SDK and the pi CLI, dispatching to the local model only
ROUTER_DRY_RUN=1 npm run test:sdk
ROUTER_DRY_RUN=1 npm run test:cli

# Use the router interactively against Bedrock
export BEDROCK_KEY_FILE=~/.secrets/<your-bedrock-key-file>   # file with a SECRET=<api key> line
scripts/with-bedrock.sh pi --model router/auto
```

Inside pi, `/route` shows the latest decision, and `/route haiku|sonnet|opus|auto` pins a tier or returns to automatic routing.

## Configuration

[`router.config.json`](router.config.json) sets the local server, the score thresholds (Sonnet from 4, Opus from 8), the model and thinking level for each tier, and the fallback tier used when the classifier fails. The rubric in [`.agents/skills/complexity-routing/references/rubric.md`](.agents/skills/complexity-routing/references/rubric.md) is sent to the classifier verbatim and is the only definition of the scores.

| Environment variable | Effect |
|---|---|
| `ROUTER_DRY_RUN=1` | Dispatch to the local model, but still classify and log the intended tier |
| `ROUTER_FORCE_TIER=haiku\|sonnet\|opus` | Skip classification |
| `ROUTER_MAX_TOKENS=<n>` | Cap output tokens per request. Thinking counts against the cap, so keep it well above the thinking budget |
| `LOCAL_BASE_URL`, `LOCAL_MODEL` | Override the local server and model |
| `ROUTER_CONFIG` | Use another config file |
| `BEDROCK_KEY_FILE`, `AWS_REGION` | Key file and region for `scripts/with-bedrock.sh` (region defaults to us-east-2) |

## For agents

[`AGENTS.md`](AGENTS.md) describes the layout and rules, and two skills cover the work:

- [`complexity-routing`](.agents/skills/complexity-routing/SKILL.md): classify a request, explain or pin a tier, run pi through the router.
- [`routing-eval`](.agents/skills/routing-eval/SKILL.md): test the pipeline, fix misroutes, and tune the rubric and thresholds, including the benchmark findings above.
