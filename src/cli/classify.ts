/**
 * Classify one request without running an agent.
 * Usage: npm run classify -- "add a --json flag to the export command" [--previous sonnet]
 *        echo "prompt" | npm run classify
 */
import { classify } from "../classifier.ts";
import { isTier, loadConfig } from "../config.ts";

const args = process.argv.slice(2);
const prevIndex = args.indexOf("--previous");
const previousTier = prevIndex >= 0 ? args.splice(prevIndex, 2)[1] : undefined;
if (previousTier !== undefined && !isTier(previousTier)) throw new Error("--previous must be haiku, sonnet or opus");

let message = args.join(" ").trim();
if (!message && !process.stdin.isTTY) {
	for await (const chunk of process.stdin) message += chunk;
	message = message.trim();
}
if (!message) {
	console.error('Usage: npm run classify -- "<request>" [--previous haiku|sonnet|opus]');
	process.exit(2);
}

const config = loadConfig();
const result = await classify(config, { message, previousTier });
const target = config.tiers[result.tier];
console.log(JSON.stringify({ ...result, target: `${target.provider}/${target.model}`, thinkingLevel: target.thinkingLevel }, null, 2));
