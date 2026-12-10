/**
 * Blind pairwise judging of router answers against baseline answers from a bifrost-suite run.
 * Each pair is shown as A/B in random order to every judge model; two judges from different tiers
 * expose self-preference bias.
 *
 * Usage: scripts/with-bedrock.sh npx tsx tests/judge-complex.ts --prompts <prompts.json> [--run-dir results/bifrost-suite/<ts>]
 *          [--only c01-rate-limiter,c04-migration,c05-query-perf] [--pairs 5] [--judges sonnet,opus]
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { isTier, loadConfig, projectPath, type Tier } from "../src/config.ts";

interface Answer {
	arm: "baseline" | "router";
	id: string;
	run: number;
	model: string;
	answer: string;
}

interface Verdict {
	id: string;
	run: number;
	judge: Tier;
	routerModel: string;
	routerPosition: "A" | "B";
	winner: "router" | "baseline" | "tie";
	routerScore: number;
	baselineScore: number;
	reason: string;
	cost: number;
}

function flag(name: string, fallback: string): string {
	const i = process.argv.indexOf(`--${name}`);
	return i >= 0 ? process.argv[i + 1] : fallback;
}

const JUDGE_PROMPT = `You are an expert reviewer comparing two answers to the same request. Judge them for a senior engineer who will act on the answer.

Criteria, most important first:
1. Correctness: technical claims, code and numbers are right; no misleading advice.
2. Coverage: every part of the request is addressed with appropriate depth.
3. Usefulness: concrete, actionable, well-justified trade-offs.
4. Clarity: well organized; length is justified by content, not padding.

Do not prefer an answer for being longer. Score each answer from 1 to 10, then name the better one, or "tie" if they are equally good for this reader.

Reply with JSON only: {"score_a": <1-10>, "score_b": <1-10>, "winner": "A" | "B" | "tie", "reason": "<one or two sentences>"}`;

const config = loadConfig();
const suiteDir = projectPath("results/bifrost-suite");
const runDir = flag("run-dir", join(suiteDir, readdirSync(suiteDir).sort().at(-1)!));
const ids = flag("only", "c01-rate-limiter,c04-migration,c05-query-perf").split(",");
const pairsPerPrompt = Number(flag("pairs", "5"));
const judges = flag("judges", "sonnet,opus").split(",");
if (!judges.every(isTier)) throw new Error("--judges takes haiku, sonnet, opus");
const promptsPath = flag("prompts", process.env.ROUTER_SUITE_PROMPTS ?? "");
if (!promptsPath) throw new Error("Pass --prompts <prompts.json> or set ROUTER_SUITE_PROMPTS");
const prompts = new Map(
	(JSON.parse(readFileSync(promptsPath, "utf8")) as Array<{ id: string; prompt: string }>).map((p) => [p.id, p.prompt]),
);

const answers = readFileSync(join(runDir, "answers.jsonl"), "utf8")
	.split("\n")
	.filter(Boolean)
	.map((l) => JSON.parse(l) as Answer);
const find = (arm: Answer["arm"], id: string, run: number) => answers.find((a) => a.arm === arm && a.id === id && a.run === run);

const modelRuntime = await ModelRuntime.create();
// Deterministic A/B order per pair so reruns are comparable; varies across pairs to cancel position bias.
const routerFirst = (id: string, run: number) => [...`${id}${run}`].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % 2 === 0;

async function judgeOne(judge: Tier, id: string, run: number): Promise<Verdict | undefined> {
	const router = find("router", id, run);
	const baseline = find("baseline", id, run);
	if (!router?.answer || !baseline?.answer) return undefined;
	const first = routerFirst(id, run);
	const [a, b] = first ? [router.answer, baseline.answer] : [baseline.answer, router.answer];
	const target = config.tiers[judge];
	const model = modelRuntime.getModel(target.provider, target.model)!;
	const reply = await modelRuntime.completeSimple(
		model,
		{
			systemPrompt: JUDGE_PROMPT,
			messages: [
				{
					role: "user",
					content: `<request>\n${prompts.get(id)}\n</request>\n\n<answer_a>\n${a}\n</answer_a>\n\n<answer_b>\n${b}\n</answer_b>`,
					timestamp: Date.now(),
				},
			],
		},
		{ reasoning: "low" },
	);
	const text = reply.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("");
	const json = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)) as {
		score_a: number;
		score_b: number;
		winner: "A" | "B" | "tie";
		reason: string;
	};
	const routerLetter = first ? "A" : "B";
	return {
		id, run, judge, routerModel: router.model, routerPosition: routerLetter,
		winner: json.winner === "tie" ? "tie" : json.winner === routerLetter ? "router" : "baseline",
		routerScore: first ? json.score_a : json.score_b,
		baselineScore: first ? json.score_b : json.score_a,
		reason: json.reason,
		cost: reply.usage.cost.total,
	};
}

const jobs = ids.flatMap((id) => Array.from({ length: pairsPerPrompt }, (_, run) => judges.map((j) => [j as Tier, id, run] as const)).flat());
console.error(`Judging ${jobs.length} pairs from ${runDir} with ${judges.join(", ")}`);
const verdicts: Verdict[] = [];
let next = 0;
await Promise.all(
	Array.from({ length: 4 }, async () => {
		while (next < jobs.length) {
			const [judge, id, run] = jobs[next++];
			try {
				const v = await judgeOne(judge, id, run);
				if (v) {
					verdicts.push(v);
					console.error(`  ${judge.padEnd(6)} ${id.padEnd(18)} r${run} router(${v.routerPosition}) ${v.routerScore} vs baseline ${v.baselineScore} -> ${v.winner}`);
				}
			} catch (error) {
				console.error(`  ${judge} ${id} r${run} failed: ${error instanceof Error ? error.message : error}`);
			}
		}
	}),
);

const short = (m: string) => m.replace(/^amazon-bedrock\/(us\.)?anthropic\./, "");
const out: string[] = [];
const w = (s = "") => out.push(s);
const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);
w(`# Blind pairwise judging: router vs. baseline answers`);
w();
w(`Answers from \`${runDir}\`, runs 0-${pairsPerPrompt - 1} of ${ids.join(", ")}. Router answers came from ${[...new Set(verdicts.map((v) => short(v.routerModel)))].join(", ")}; baseline from ${short(config.tiers.sonnet.model)}. Judges see A/B in an order that varies by pair, thinking low.`);
w();
w("| Judge | Prompt | Router wins | Baseline wins | Ties | Mean score router | Mean score baseline |");
w("|---|---|---|---|---|---|---|");
for (const judge of judges) {
	for (const id of [...ids, "all"]) {
		const vs = verdicts.filter((v) => v.judge === judge && (id === "all" || v.id === id));
		if (!vs.length) continue;
		const n = (x: Verdict["winner"]) => vs.filter((v) => v.winner === x).length;
		w(`| ${judge} | ${id === "all" ? "**all**" : id} | ${n("router")} | ${n("baseline")} | ${n("tie")} | ${mean(vs.map((v) => v.routerScore)).toFixed(1)} | ${mean(vs.map((v) => v.baselineScore)).toFixed(1)} |`);
	}
}
w();
w(`Judge cost: $${verdicts.reduce((s, v) => s + v.cost, 0).toFixed(3)}.`);
w();
w("## Reasons");
w();
for (const v of verdicts.sort((a, b) => a.id.localeCompare(b.id) || a.run - b.run || a.judge.localeCompare(b.judge))) {
	w(`- ${v.id} r${v.run}, ${v.judge}: **${v.winner}** (${v.routerScore} vs ${v.baselineScore}). ${v.reason}`);
}
writeFileSync(join(runDir, "judging.md"), `${out.join("\n")}\n`);
console.log(out.join("\n"));
console.error(`\nWrote ${join(runDir, "judging.md")}`);
