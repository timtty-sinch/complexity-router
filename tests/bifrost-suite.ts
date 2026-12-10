/**
 * Run a Bifrost-style router test suite (JSON array of {id, category, expected_tier, prompt, check}) through pi:
 * every prompt goes to `router/auto` and to a fixed baseline model, each in a fresh session with a
 * plain system prompt and no tools. Answers are checked with the suite's regexes; costs are pi's
 * catalog prices for the tokens Bedrock reports.
 *
 * Usage: scripts/with-bedrock.sh npx tsx tests/bifrost-suite.ts --prompts <prompts.json> [--runs 20] [--concurrency 6]
 *          [--only simple,c02-go-race] [--arms baseline,router] [--baseline sonnet] [--max-tokens 4096]
 *          [--out results/bifrost-suite]
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
	createAgentSession,
	DefaultResourceLoader,
	getAgentDir,
	ModelRuntime,
	SessionManager,
} from "@earendil-works/pi-coding-agent";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { isTier, loadConfig, PROJECT_ROOT, projectPath, type Tier, TIERS } from "../src/config.ts";

interface Prompt {
	id: string;
	category: string;
	expected_tier: string;
	prompt: string;
	check: string | null;
}

interface Row {
	arm: "baseline" | "router";
	id: string;
	category: string;
	expected: string;
	run: number;
	ok: boolean;
	model: string;
	tier: Tier | null;
	score: number | null;
	classifierMs: number | null;
	latencyMs: number;
	input: number;
	output: number;
	cost: number;
	stopReason: string;
	check: boolean | null;
	error: string | null;
	answer: string;
}

function flag(name: string, fallback: string): string {
	const i = process.argv.indexOf(`--${name}`);
	return i >= 0 ? process.argv[i + 1] : fallback;
}

const SYSTEM_PROMPT = "You are a helpful assistant.";
/** Suite labels mapped to router tiers. REASONING has no tier of its own and is reported, not scored. */
const EXPECTED: Record<string, Tier | undefined> = { SIMPLE: "haiku", MEDIUM: "sonnet", COMPLEX: "opus" };

// The router extension reads ROUTER_MAX_TOKENS when each session loads it; the baseline gets the same cap below.
const maxTokensFlag = flag("max-tokens", "");
if (maxTokensFlag) process.env.ROUTER_MAX_TOKENS = maxTokensFlag;
const config = loadConfig();
if (config.dryRun) throw new Error("Unset ROUTER_DRY_RUN: this suite compares real model costs");
const runs = Number(flag("runs", "20"));
const concurrency = Number(flag("concurrency", "6"));
const baselineTier = flag("baseline", "sonnet");
if (!isTier(baselineTier)) throw new Error(`--baseline must be one of ${TIERS.join(", ")}`);
const promptsPath = flag("prompts", process.env.ROUTER_SUITE_PROMPTS ?? "");
if (!promptsPath) throw new Error("Pass --prompts <prompts.json> or set ROUTER_SUITE_PROMPTS");
let prompts = JSON.parse(readFileSync(promptsPath, "utf8")) as Prompt[];
const only = flag("only", "");
if (only) {
	const wanted = new Set(only.split(","));
	prompts = prompts.filter((p) => wanted.has(p.id) || wanted.has(p.category));
}

const modelRuntime = await ModelRuntime.create();
const loaderOptions = {
	cwd: PROJECT_ROOT,
	agentDir: getAgentDir(),
	noExtensions: true,
	noSkills: true,
	noContextFiles: true,
	noPromptTemplates: true,
	systemPrompt: SYSTEM_PROMPT,
};
/** A loader per session: sessions sharing one loader share its extension runtime, which invalidates in-flight routes. */
async function newLoader(arm: "baseline" | "router"): Promise<DefaultResourceLoader> {
	const loader = new DefaultResourceLoader(
		arm === "router"
			? { ...loaderOptions, additionalExtensionPaths: [join(PROJECT_ROOT, ".pi/extensions/complexity-router/index.ts")] }
			: loaderOptions,
	);
	await loader.reload();
	return loader;
}

const base = config.tiers[baselineTier];
const catalogBaseline = modelRuntime.getModel(base.provider, base.model);
if (!catalogBaseline) throw new Error(`${base.provider}/${base.model} is not in the catalog`);
const baselineModel = config.maxTokens
	? { ...catalogBaseline, maxTokens: Math.min(catalogBaseline.maxTokens, config.maxTokens) }
	: catalogBaseline;
const baselineName = `${base.provider}/${base.model}`;

async function runOne(arm: Row["arm"], p: Prompt, run: number): Promise<Row> {
	const { session } = await createAgentSession({
		cwd: PROJECT_ROOT,
		modelRuntime,
		resourceLoader: await newLoader(arm),
		sessionManager: SessionManager.inMemory(),
		noTools: "all",
		...(arm === "baseline" ? { model: baselineModel, thinkingLevel: base.thinkingLevel } : {}),
	});
	const row: Row = {
		arm, id: p.id, category: p.category, expected: p.expected_tier, run, ok: false, model: "none", tier: null,
		score: null, classifierMs: null, latencyMs: 0, input: 0, output: 0, cost: 0, stopReason: "none",
		check: null, error: null, answer: "",
	};
	const started = Date.now();
	// Collected from events: pi drops a reply that hit the token cap before producing text, but it is still billed.
	const replies: AssistantMessage[] = [];
	session.subscribe((event) => {
		if (event.type === "message_end" && event.message.role === "assistant") replies.push(event.message);
	});
	try {
		if (arm === "router") await session.setModel(modelRuntime.getModel("router", "auto")!);
		await session.prompt(p.prompt);
		row.latencyMs = Date.now() - started;
		const entries = session.sessionManager.getBranch() as Array<Record<string, any>>;
		for (const m of replies) {
			row.input += m.usage.input + m.usage.cacheRead + m.usage.cacheWrite;
			row.output += m.usage.output;
			row.cost += m.usage.cost.total;
		}
		const last = replies.at(-1);
		if (last) {
			row.model = `${last.provider}/${last.model}`;
			row.stopReason = last.stopReason;
			row.error = last.stopReason === "error" ? (last.errorMessage ?? "error") : null;
		}
		row.answer = last ? last.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("") : "";
		row.ok = row.stopReason !== "error" && row.stopReason !== "aborted" && !!last;
		if (row.ok && !row.answer.trim()) row.error = `no answer text (stop ${row.stopReason})`;
		if (p.check && row.ok) row.check = new RegExp(p.check, "is").test(row.answer);

		const user = entries.find((e) => e.type === "message" && e.message?.role === "user");
		const state = entries.find((e) => e.type === "custom" && e.customType === "pi.virtual-model-state");
		if (state) {
			row.tier = state.data.state.tier;
			row.score = state.data.state.score;
			row.classifierMs = Date.parse(state.timestamp) - Date.parse(user!.timestamp);
		} else if (arm === "baseline") {
			row.tier = baselineTier as Tier;
		}
	} catch (error) {
		row.latencyMs = Date.now() - started;
		row.error = error instanceof Error ? error.message : String(error);
	} finally {
		session.dispose();
	}
	return row;
}

const armList = flag("arms", "baseline,router").split(",") as Row["arm"][];
if (!armList.every((a) => a === "baseline" || a === "router")) throw new Error("--arms takes baseline, router or both");
// Interleave arms and runs so drift in Bedrock latency affects both arms alike.
const jobs = Array.from({ length: runs }, (_, run) => prompts.flatMap((p) => armList.map((arm) => [arm, p, run] as const))).flat();
console.error(`Sending ${jobs.length} requests (${prompts.length} prompts x ${runs} runs x ${armList.join("+")}), concurrency ${concurrency}. Baseline ${baselineName}.`);
const rows: Row[] = [];
let next = 0;
let done = 0;
const startedAll = Date.now();
await Promise.all(
	Array.from({ length: concurrency }, async () => {
		while (next < jobs.length) {
			const [arm, p, run] = jobs[next++];
			const row = await runOne(arm, p, run);
			rows.push(row);
			done++;
			const tag = row.error ? `ERROR ${row.error.slice(0, 80)}` : `${short(row.model)} ${row.score ?? ""}`;
			console.error(`  [${done}/${jobs.length}] ${arm.padEnd(8)} ${p.id.padEnd(18)} r${run} ${tag} ${row.latencyMs}ms`);
		}
	}),
);
const wallMs = Date.now() - startedAll;

// ---------- report ----------

function short(model: string): string {
	return model.replace(/^amazon-bedrock\/(us|global)\.anthropic\./, "").replace(/^amazon-bedrock\//, "");
}
function money(x: number): string {
	return Math.abs(x) < 0.01 ? `$${x.toFixed(6)}` : `$${x.toFixed(4)}`;
}
function pct(now: number, before: number): string {
	return before ? `${(((now - before) / before) * 100).toFixed(1).replace(/^(?!-)/, "+")}%` : "-";
}
function quantile(xs: number[], q: number): number {
	if (!xs.length) return 0;
	const s = [...xs].sort((a, b) => a - b);
	return s[Math.min(s.length - 1, Math.floor(q * s.length))];
}
function countBy<T>(xs: T[], key: (x: T) => string): Map<string, number> {
	const m = new Map<string, number>();
	for (const x of xs) m.set(key(x), (m.get(key(x)) ?? 0) + 1);
	return m;
}
const fmtCounts = (m: Map<string, number>) => [...m].map(([k, n]) => `${k} x${n}`).join(", ");

const arms = { baseline: rows.filter((r) => r.arm === "baseline"), router: rows.filter((r) => r.arm === "router") };
function stats(rs: Row[]) {
	const ok = rs.filter((r) => r.ok);
	const checked = ok.filter((r) => r.check !== null);
	return {
		ok: ok.length, n: rs.length,
		cost: ok.reduce((s, r) => s + r.cost, 0),
		input: ok.reduce((s, r) => s + r.input, 0),
		output: ok.reduce((s, r) => s + r.output, 0),
		p50: quantile(ok.map((r) => r.latencyMs), 0.5),
		p95: quantile(ok.map((r) => r.latencyMs), 0.95),
		pass: checked.filter((r) => r.check).length, checked: checked.length,
		maxTokens: ok.filter((r) => r.stopReason === "length").length,
	};
}
const b = stats(arms.baseline);
const r = stats(arms.router);
const classifierMs = arms.router.flatMap((x) => (x.classifierMs === null ? [] : [x.classifierMs]));

const out: string[] = [];
const w = (s = "") => out.push(s);
w(`# Complexity router vs. fixed ${short(baselineName)} (${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC)`);
w();
w(`Suite: \`${basename(promptsPath)}\`, ${prompts.length} prompts x ${runs} runs per arm, run through pi ${"1.8.0"} on Amazon Bedrock (us-east-2).`);
w(`Baseline: every prompt to \`${baselineName}\` (thinking ${base.thinkingLevel}). Router: \`router/auto\`, classifier \`${arms.router.length ? "local" : "-"}\` model at ${config.local.baseUrl}, tiers ${TIERS.map((t) => `${t}=${short(`${config.tiers[t].provider}/${config.tiers[t].model}`)}:${config.tiers[t].thinkingLevel}`).join(", ")}.`);
w(`Each request is a fresh session with system prompt "${SYSTEM_PROMPT}" and no tools. Costs are pi catalog prices applied to the token counts Bedrock reports. Output cap: ${config.maxTokens ? `${config.maxTokens} tokens on both arms (thinking included)` : "none (each model's own limit)"}. Wall time ${(wallMs / 60000).toFixed(1)} min at concurrency ${concurrency}.`);
w();
w("## Totals");
w();
w("| Metric | Baseline | Router | Change |");
w("|---|---|---|---|");
w(`| Successful requests | ${b.ok}/${b.n} | ${r.ok}/${r.n} | |`);
w(`| Total cost | ${money(b.cost)} | ${money(r.cost)} | ${pct(r.cost, b.cost)} |`);
w(`| Cost per 1,000 requests (this mix) | ${money((b.cost / Math.max(b.ok, 1)) * 1000)} | ${money((r.cost / Math.max(r.ok, 1)) * 1000)} | |`);
w(`| Input tokens | ${b.input.toLocaleString()} | ${r.input.toLocaleString()} | |`);
w(`| Output tokens | ${b.output.toLocaleString()} | ${r.output.toLocaleString()} | ${pct(r.output, b.output)} |`);
w(`| Latency p50 (incl. classifier) | ${b.p50.toLocaleString()} ms | ${r.p50.toLocaleString()} ms | ${pct(r.p50, b.p50)} |`);
w(`| Latency p95 (incl. classifier) | ${b.p95.toLocaleString()} ms | ${r.p95.toLocaleString()} ms | ${pct(r.p95, b.p95)} |`);
w(`| Classifier latency p50 / p95 | | ${quantile(classifierMs, 0.5).toLocaleString()} / ${quantile(classifierMs, 0.95).toLocaleString()} ms | |`);
w(`| Answer checks passed | ${b.pass}/${b.checked} | ${r.pass}/${r.checked} | |`);
w(`| Stopped at max tokens | ${b.maxTokens} | ${r.maxTokens} | |`);
w();
w("## By category");
w();
w("| Category | Baseline cost | Router cost | Change | Router models used | Checks baseline | Checks router |");
w("|---|---|---|---|---|---|---|");
const chk = (xs: Row[]) => `${xs.filter((x) => x.check).length}/${xs.filter((x) => x.check !== null).length}`;
for (const cat of new Set(prompts.map((p) => p.category))) {
	const bc = arms.baseline.filter((x) => x.category === cat && x.ok);
	const rc = arms.router.filter((x) => x.category === cat && x.ok);
	const bcost = bc.reduce((s, x) => s + x.cost, 0);
	const rcost = rc.reduce((s, x) => s + x.cost, 0);
	w(`| ${cat} | ${money(bcost)} | ${money(rcost)} | ${pct(rcost, bcost)} | ${fmtCounts(countBy(rc, (x) => short(x.model)))} | ${chk(bc)} | ${chk(rc)} |`);
}
w();
w("## Routing versus expected tier");
w();
w("Suite labels map SIMPLE to haiku, MEDIUM to sonnet and COMPLEX to opus. REASONING has no matching tier and is shown for information only.");
w();
w("| Expected | Routed to | Count |");
w("|---|---|---|");
const combos = countBy(arms.router.filter((x) => x.ok), (x) => `${x.expected}|${x.tier ?? "?"}`);
for (const [k, n] of [...combos].sort()) {
	const [exp, tier] = k.split("|");
	w(`| ${exp} | ${tier} | ${n} |`);
}
const scored = arms.router.filter((x) => x.ok && EXPECTED[x.expected]);
const hit = scored.filter((x) => x.tier === EXPECTED[x.expected]).length;
const under = scored.filter((x) => x.tier && TIERS.indexOf(x.tier) < TIERS.indexOf(EXPECTED[x.expected]!)).length;
w();
w(`Tier agreement on labeled prompts: ${hit}/${scored.length} (${((hit / Math.max(scored.length, 1)) * 100).toFixed(0)}%); routed below the label ${under}, above ${scored.length - hit - under}.`);
w();
w("## Per prompt");
w();
w("| Prompt | Expected | Router tiers (scores) | Baseline cost | Router cost | Change | Checks baseline | Checks router |");
w("|---|---|---|---|---|---|---|---|");
for (const p of prompts) {
	const bx = arms.baseline.filter((x) => x.id === p.id && x.ok);
	const rx = arms.router.filter((x) => x.id === p.id && x.ok);
	const bcost = bx.reduce((s, x) => s + x.cost, 0);
	const rcost = rx.reduce((s, x) => s + x.cost, 0);
	const scores = [...new Set(rx.map((x) => x.score))].sort((a, b) => (a ?? 0) - (b ?? 0)).join(",");
	const checks = (xs: Row[]) => (p.check ? chk(xs) : "-") + (xs.some((x) => x.stopReason === "length") ? ` (${xs.filter((x) => x.stopReason === "length").length} cut off)` : "");
	w(`| ${p.id} | ${p.expected_tier} | ${fmtCounts(countBy(rx, (x) => x.tier ?? "?"))} (${scores}) | ${money(bcost)} | ${money(rcost)} | ${pct(rcost, bcost)} | ${checks(bx)} | ${checks(rx)} |`);
}
const failed = rows.filter((x) => !x.ok || x.check === false);
if (failed.length) {
	w();
	w("## Errors and failed checks");
	w();
	for (const x of failed) w(`- ${x.arm} ${x.id} run ${x.run} -> ${short(x.model)}: ${x.error ?? `check failed; answer starts "${x.answer.replace(/\s+/g, " ").slice(0, 120)}"`}`);
}

const dir = projectPath(join(flag("out", "results/bifrost-suite"), new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)));
mkdirSync(dir, { recursive: true });
const csvFields = ["arm", "id", "category", "expected", "run", "ok", "model", "tier", "score", "classifierMs", "latencyMs", "input", "output", "cost", "stopReason", "check", "error"] as const;
const csv = [csvFields.join(","), ...rows.map((x) => csvFields.map((f) => JSON.stringify(x[f] ?? "")).join(","))].join("\n");
writeFileSync(join(dir, "results.csv"), `${csv}\n`);
writeFileSync(join(dir, "answers.jsonl"), rows.map((x) => JSON.stringify({ arm: x.arm, id: x.id, run: x.run, model: x.model, check: x.check, answer: x.answer })).join("\n") + "\n");
writeFileSync(join(dir, "report.md"), `${out.join("\n")}\n`);
console.log(out.join("\n"));
console.error(`\nWrote ${dir}/report.md, results.csv, answers.jsonl`);
