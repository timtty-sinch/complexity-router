import type { RouterConfig } from "./config.ts";

export interface LoadedModel {
	id: string;
	contextWindow?: number;
}

interface LmStudioModel {
	id: string;
	type?: string;
	state?: string;
	loaded_context_length?: number;
	max_context_length?: number;
}

interface ModelMachineEngine {
	state?: string;
	model_ref?: string | null;
	context_size?: number | null;
}

const EMBEDDING = /embed|bge|e5-|gte-|nomic-embed|minilm|rerank/i;

async function getJson<T>(url: string, signal?: AbortSignal): Promise<T | undefined> {
	try {
		const response = await fetch(url, { signal: signal ?? AbortSignal.timeout(5_000) });
		return response.ok ? ((await response.json()) as T) : undefined;
	} catch (error) {
		if (signal?.aborted) throw error;
		return undefined;
	}
}

/**
 * The chat model currently loaded on the local OpenAI-compatible server, or the configured `local.model`.
 * Load state comes from LM Studio (`/api/v0/models`) or model-machine (`/api/v1/engine`); other servers
 * fall back to the first non-embedding model in `/v1/models`.
 */
export async function getLoadedModel(config: RouterConfig, signal?: AbortSignal): Promise<LoadedModel> {
	const { baseUrl, model } = config.local;
	if (model) return { id: model };

	const lmstudio = await getJson<{ data: LmStudioModel[] }>(`${baseUrl}/api/v0/models`, signal);
	if (lmstudio) {
		const loaded = lmstudio.data.find((m) => (m.type === "llm" || m.type === "vlm") && m.state === "loaded");
		if (loaded) return { id: loaded.id, contextWindow: loaded.loaded_context_length ?? loaded.max_context_length };
	}

	const engine = await getJson<ModelMachineEngine>(`${baseUrl}/api/v1/engine`, signal);
	if (engine?.model_ref && engine.state === "ready") {
		return { id: engine.model_ref, contextWindow: engine.context_size ?? undefined };
	}

	const openai = await getJson<{ data: Array<{ id: string }> }>(`${baseUrl}/v1/models`, signal);
	if (!openai) throw new Error(`No OpenAI-compatible server at ${baseUrl}`);
	if (lmstudio || engine) throw new Error(`No chat model is loaded on ${baseUrl}`);
	const pick = openai.data.find((m) => !EMBEDDING.test(m.id));
	if (!pick) throw new Error(`${baseUrl} lists no chat model; set local.model or LOCAL_MODEL`);
	return { id: pick.id };
}

export interface ChatMessage {
	role: "system" | "user" | "assistant";
	content: string;
}

/** One OpenAI-compatible chat completion constrained to a JSON schema. */
export async function completeJson<T>(
	config: RouterConfig,
	model: string,
	messages: ChatMessage[],
	schema: object,
	signal?: AbortSignal,
): Promise<T> {
	const timeout = AbortSignal.timeout(config.local.timeoutMs);
	const response = await fetch(`${config.local.baseUrl}/v1/chat/completions`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
		body: JSON.stringify({
			model,
			messages,
			temperature: 0,
			max_tokens: 400,
			...(config.local.reasoningEffort ? { reasoning_effort: config.local.reasoningEffort } : {}),
			response_format: { type: "json_schema", json_schema: { name: "result", strict: true, schema } },
		}),
	});
	if (!response.ok) throw new Error(`Local model completion failed: ${response.status} ${await response.text()}`);
	const body = (await response.json()) as { choices: Array<{ message: { content: string | null } }> };
	const content = body.choices[0]?.message.content ?? "";
	return JSON.parse(content.slice(content.indexOf("{"), content.lastIndexOf("}") + 1)) as T;
}
