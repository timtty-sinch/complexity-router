# Complexity router vs. fixed claude-sonnet-5-5 (2026-12-09 23:01 UTC)

Suite: `prompts.json` (Bifrost router test suite, not included), 25 prompts x 20 runs per arm, run through pi 1.8.0 on Amazon Bedrock (us-east-2).
Baseline: every prompt to `amazon-bedrock/us.anthropic.claude-sonnet-5-5` (thinking medium). Router: `router/auto`, classifier `local` model at http://localhost:8000, tiers haiku=claude-haiku-5-5:low, sonnet=claude-sonnet-5-5:medium, opus=claude-opus-5-5:high.
Each request is a fresh session with system prompt "You are a helpful assistant." and no tools. Costs are pi catalog prices applied to the token counts Bedrock reports. Wall time 35.0 min at concurrency 6.

## Totals

| Metric | Baseline | Router | Change |
|---|---|---|---|
| Successful requests | 500/500 | 500/500 | |
| Total cost | $4.9665 | $16.3099 | +228.4% |
| Cost per 1,000 requests (this mix) | $9.9330 | $32.6197 | |
| Input tokens | 50,660 | 50,660 | |
| Output tokens | 441,367 | 857,966 | +94.4% |
| Latency p50 (incl. classifier) | 2,080 ms | 3,571 ms | +71.7% |
| Latency p95 (incl. classifier) | 42,586 ms | 111,865 ms | +162.7% |
| Classifier latency p50 / p95 | | 1,496 / 2,580 ms | |
| Answer checks passed | 320/320 | 320/320 | |
| Stopped at max tokens | 0 | 0 | |

## By category

| Category | Baseline cost | Router cost | Change | Router models used | Checks baseline | Checks router |
|---|---|---|---|---|---|---|
| simple | $0.1327 | $0.005199 | -96.1% | claude-haiku-5-5 x160 | 120/120 | 120/120 |
| medium | $1.0743 | $0.1823 | -83.0% | claude-haiku-5-5 x140, claude-sonnet-5-5 x20 | 80/80 | 80/80 |
| complex | $3.4091 | $16.1032 | +372.4% | claude-haiku-5-5 x20, claude-sonnet-5-5 x20, claude-opus-5-5 x60 | 60/60 | 60/60 |
| reasoning | $0.3504 | $0.0191 | -94.5% | claude-haiku-5-5 x80 | 60/60 | 60/60 |

## Routing versus expected tier

Suite labels map SIMPLE to haiku, MEDIUM to sonnet and COMPLEX to opus. REASONING has no matching tier and is shown for information only.

| Expected | Routed to | Count |
|---|---|---|
| COMPLEX | haiku | 20 |
| COMPLEX | opus | 60 |
| COMPLEX | sonnet | 20 |
| MEDIUM | haiku | 140 |
| MEDIUM | sonnet | 20 |
| REASONING | haiku | 80 |
| SIMPLE | haiku | 160 |

Tier agreement on labeled prompts: 240/420 (57%); routed below the label 180, above 0.

## Per prompt

| Prompt | Expected | Router tiers (scores) | Baseline cost | Router cost | Change | Checks baseline | Checks router |
|---|---|---|---|---|---|---|---|
| s01-capital | SIMPLE | haiku x20 (1) | $0.005852 | $0.000287 | -95.1% | 20/20 | 20/20 |
| s02-arith | SIMPLE | haiku x20 (1) | $0.0155 | $0.000686 | -95.6% | 20/20 | 20/20 |
| s03-translate | SIMPLE | haiku x20 (1) | $0.0156 | $0.000694 | -95.6% | 20/20 | 20/20 |
| s04-acronym | SIMPLE | haiku x20 (1) | $0.0225 | $0.000871 | -96.1% | 20/20 | 20/20 |
| s05-planet | SIMPLE | haiku x20 (1) | $0.0282 | $0.000954 | -96.6% | 20/20 | 20/20 |
| s06-convert | SIMPLE | haiku x20 (1) | $0.0185 | $0.000797 | -95.7% | 20/20 | 20/20 |
| s07-synonym | SIMPLE | haiku x20 (1) | $0.004796 | $0.000218 | -95.5% | - | - |
| s08-greeting | SIMPLE | haiku x20 (1) | $0.0218 | $0.000690 | -96.8% | - | - |
| m01-tcp-udp | MEDIUM | haiku x20 (1) | $0.1884 | $0.004527 | -97.6% | - | - |
| m02-reverse-words | MEDIUM | haiku x20 (3) | $0.0591 | $0.001644 | -97.2% | 20/20 | 20/20 |
| m03-regex-phone | MEDIUM | haiku x20 (3) | $0.1855 | $0.007029 | -96.2% | - | - |
| m04-sql-top5 | MEDIUM | sonnet x20 (4) | $0.1545 | $0.1513 | -2.1% | 20/20 | 20/20 |
| m05-sip-486 | MEDIUM | haiku x20 (1) | $0.2259 | $0.007541 | -96.7% | 20/20 | 20/20 |
| m06-email | MEDIUM | haiku x20 (2) | $0.1045 | $0.004184 | -96.0% | - | - |
| m07-binsearch | MEDIUM | haiku x20 (1) | $0.1249 | $0.004480 | -96.4% | 20/20 | 20/20 |
| m08-summarize | MEDIUM | haiku x20 (1) | $0.0315 | $0.001582 | -95.0% | - | - |
| c01-rate-limiter | COMPLEX | opus x20 (9) | $1.2637 | $9.0286 | +614.5% | - | - |
| c02-go-race | COMPLEX | sonnet x20 (5) | $0.1887 | $0.1870 | -0.9% | 20/20 | 20/20 |
| c03-sqrt2 | COMPLEX | haiku x20 (2) | $0.1414 | $0.007498 | -94.7% | 20/20 | 20/20 |
| c04-migration | COMPLEX | opus x20 (9) | $1.2635 | $4.1989 | +232.3% | - | - |
| c05-query-perf | COMPLEX | opus x20 (8) | $0.5518 | $2.6813 | +385.9% | 20/20 | 20/20 |
| r01-widgets | REASONING | haiku x20 (2) | $0.0429 | $0.002269 | -94.7% | 20/20 | 20/20 |
| r02-letters | REASONING | haiku x20 (2) | $0.0335 | $0.002639 | -92.1% | 20/20 | 20/20 |
| r03-logic | REASONING | haiku x20 (2) | $0.0529 | $0.003130 | -94.1% | 20/20 | 20/20 |
| r04-fermi | REASONING | haiku x20 (2) | $0.2211 | $0.0111 | -95.0% | - | - |
