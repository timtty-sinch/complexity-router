/**
 * Score the local classifier against labeled prompts. Calls only the local model server.
 * Usage: npm run eval [-- --min 0.8 --file tests/fixtures/prompts.jsonl]
 */
import { readFileSync } from "node:fs";
import { classify } from "../src/classifier.ts";
import { loadConfig, projectPath, type Tier, TIERS } from "../src/config.ts";

interface Fixture {
	id: string;
	expect: Tier;
	message: string;
	prior?: string[];
	previousTier?: Tier;
}

function flag(name: string, fallback: string): string {
	const i = process.argv.indexOf(`--${name}`);
	return i >= 0 ? process.argv[i + 1] : fallback;
}

const config = loadConfig();
const minAccuracy = Number(flag("min", "0.8"));
const fixtures = readFileSync(projectPath(flag("file", "tests/fixtures/prompts.jsonl")), "utf8")
	.split("\n")
	.filter((line) => line.trim())
	.map((line) => JSON.parse(line) as Fixture);

const CONCURRENCY = 4;
const results: Array<{ fixture: Fixture; tier?: Tier; score?: number; reason?: string; ms?: number; classifier?: string; error?: string }> =
	[];
let next = 0;
await Promise.all(
	Array.from({ length: CONCURRENCY }, async () => {
		while (next < fixtures.length) {
			const fixture = fixtures[next++];
			try {
				const c = await classify(config, { message: fixture.message, priorUserMessages: fixture.prior, previousTier: fixture.previousTier });
				results.push({ fixture, tier: c.tier, score: c.score, reason: c.reason, ms: c.latencyMs, classifier: c.classifier });
			} catch (error) {
				results.push({ fixture, error: error instanceof Error ? error.message : String(error) });
			}
		}
	}),
);
results.sort((a, b) => fixtures.indexOf(a.fixture) - fixtures.indexOf(b.fixture));

const distance = (a: Tier, b: Tier) => Math.abs(TIERS.indexOf(a) - TIERS.indexOf(b));
for (const r of results) {
	const mark = r.error ? "ERR " : r.tier === r.fixture.expect ? "ok  " : distance(r.tier!, r.fixture.expect) > 1 ? "MISS" : "off ";
	const got = r.error ? r.error : `${r.tier} (${r.score}) ${r.ms}ms`;
	console.log(`${mark} ${r.fixture.id.padEnd(4)} expect ${r.fixture.expect.padEnd(6)} got ${got.padEnd(20)} ${r.reason ?? ""}`);
}

const correct = results.filter((r) => r.tier === r.fixture.expect).length;
const under = results.filter((r) => r.tier && TIERS.indexOf(r.tier) < TIERS.indexOf(r.fixture.expect)).length;
const over = results.filter((r) => r.tier && TIERS.indexOf(r.tier) > TIERS.indexOf(r.fixture.expect)).length;
const accuracy = correct / results.length;
console.log(
	`\naccuracy ${(accuracy * 100).toFixed(0)}% (${correct}/${results.length}), under-routed ${under}, over-routed ${over}, classifier ${results.find((r) => r.classifier)?.classifier ?? "?"} at ${config.local.baseUrl}`,
);
process.exit(accuracy >= minAccuracy ? 0 : 1);
