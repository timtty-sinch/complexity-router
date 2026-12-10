import { readFileSync } from "node:fs";
import { projectPath, type RouterConfig, type Tier, tierForScore } from "./config.ts";
import { completeJson, getLoadedModel } from "./local.ts";

export interface ClassifyInput {
	/** The user message to route. */
	message: string;
	/** Earlier user messages in the session, oldest first. */
	priorUserMessages?: string[];
	/** Tier that handled the previous user turn. */
	previousTier?: Tier;
}

export interface Classification {
	tier: Tier;
	score: number;
	signals: string[];
	reason: string;
	/** Local model that produced the rating. */
	classifier: string;
	latencyMs: number;
}

const MAX_MESSAGE_CHARS = 12_000;
const MAX_PRIOR_CHARS = 600;
const PRIOR_MESSAGES = 3;

const SCHEMA = {
	type: "object",
	properties: {
		score: { type: "integer", minimum: 1, maximum: 10 },
		signals: { type: "array", items: { type: "string" }, maxItems: 4 },
		reason: { type: "string" },
	},
	required: ["score", "signals", "reason"],
	additionalProperties: false,
};

let rubricCache: { path: string; text: string } | undefined;

function rubric(config: RouterConfig): string {
	const path = projectPath(config.rubric);
	if (rubricCache?.path !== path) rubricCache = { path, text: readFileSync(path, "utf8") };
	return rubricCache.text;
}

function clip(text: string, max: number): string {
	if (text.length <= max) return text;
	const half = Math.floor(max / 2);
	return `${text.slice(0, half)}\n[... ${text.length - max} characters omitted ...]\n${text.slice(-half)}`;
}

/** Rate a request with the local model and map the score to a tier. Throws on any failure. */
export async function classify(config: RouterConfig, input: ClassifyInput, signal?: AbortSignal): Promise<Classification> {
	const started = Date.now();
	const model = await getLoadedModel(config, signal);
	const payload = {
		previous_tier: input.previousTier ?? null,
		prior_user_messages: (input.priorUserMessages ?? []).slice(-PRIOR_MESSAGES).map((m) => clip(m, MAX_PRIOR_CHARS)),
		message: clip(input.message, MAX_MESSAGE_CHARS),
	};
	const result = await completeJson<{ score: number; signals?: string[]; reason?: string }>(
		config,
		model.id,
		[
			{ role: "system", content: rubric(config) },
			{ role: "user", content: `Rate this request.\n\n${JSON.stringify(payload, null, 2)}` },
		],
		SCHEMA,
		signal,
	);
	const score = Math.min(10, Math.max(1, Math.round(Number(result.score))));
	if (!Number.isFinite(score)) throw new Error(`Classifier returned no usable score: ${JSON.stringify(result)}`);
	return {
		tier: tierForScore(score, config),
		score,
		signals: (result.signals ?? []).slice(0, 4),
		reason: result.reason ?? "",
		classifier: model.id,
		latencyMs: Date.now() - started,
	};
}
