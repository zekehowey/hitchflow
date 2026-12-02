// A small Model Context Protocol server over Streamable HTTP, stateless: each POST carries one
// JSON-RPC message (or a batch, for older clients) and gets a JSON answer. Only tools are offered.

export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

export const ERRORS = {
	parse: -32700,
	invalidRequest: -32600,
	methodNotFound: -32601,
	invalidParams: -32602,
	internal: -32603
} as const;

export interface ToolDefinition {
	name: string;
	title: string;
	description: string;
	inputSchema: Record<string, unknown>;
	annotations?: {
		readOnlyHint?: boolean;
		destructiveHint?: boolean;
		idempotentHint?: boolean;
		openWorldHint?: boolean;
	};
}

/** A tool's own failure: shown to the model as an error result, not a protocol error. */
export class ToolError extends Error {}

export interface McpServer {
	info: { name: string; title: string; version: string };
	instructions: string;
	tools: ToolDefinition[];
	/** Runs a listed tool; throws ToolError (or anything) for a failed call. */
	call(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>>;
	/** Turns an unexpected failure into words for the model. */
	describeError(error: unknown): string;
	/** Why a tool isn't offered, when there's a better answer than "unknown". */
	unavailable?(name: string): string | null;
}

type Id = string | number | null;
interface Message {
	jsonrpc?: unknown;
	id?: unknown;
	method?: unknown;
	params?: unknown;
}

const reply = (id: Id, result: unknown) => ({ jsonrpc: '2.0' as const, id, result });
const failure = (id: Id, code: number, message: string) => ({
	jsonrpc: '2.0' as const,
	id,
	error: { code, message }
});

const isObject = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v);

/** Answers one message; null for notifications and responses, which get no answer. */
export async function handleMessage(server: McpServer, raw: unknown) {
	if (!isObject(raw)) return failure(null, ERRORS.invalidRequest, 'Invalid request.');
	const message = raw as Message;
	const hasId = 'id' in message && message.id !== undefined;
	const id: Id =
		typeof message.id === 'string' || typeof message.id === 'number' ? message.id : null;
	if (message.jsonrpc !== '2.0') return failure(id, ERRORS.invalidRequest, 'Invalid request.');
	// A response to something we never asked: nothing to say back.
	if (typeof message.method !== 'string') {
		return 'result' in raw || 'error' in raw
			? null
			: failure(id, ERRORS.invalidRequest, 'Invalid request.');
	}
	// A notification (no id) gets no answer.
	if (!hasId) return null;
	if (id === null)
		return failure(null, ERRORS.invalidRequest, 'The id must be a string or number.');

	const params = isObject(message.params) ? message.params : {};
	switch (message.method) {
		case 'initialize': {
			const asked = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
			return reply(id, {
				protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
				capabilities: { tools: { listChanged: false } },
				serverInfo: server.info,
				instructions: server.instructions
			});
		}
		case 'ping':
			return reply(id, {});
		case 'tools/list':
			return reply(id, { tools: server.tools });
		case 'tools/call': {
			const name = params.name;
			const tool = server.tools.find((t) => t.name === name);
			if (typeof name !== 'string' || !tool) {
				const why = typeof name === 'string' ? server.unavailable?.(name) : null;
				return failure(id, ERRORS.invalidParams, why ?? `Unknown tool: ${String(name)}`);
			}
			const args = isObject(params.arguments) ? params.arguments : {};
			try {
				const result = await server.call(tool.name, args);
				return reply(id, {
					content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
					structuredContent: result,
					isError: false
				});
			} catch (error) {
				return reply(id, {
					content: [{ type: 'text', text: server.describeError(error) }],
					isError: true
				});
			}
		}
		case 'resources/list':
			return reply(id, { resources: [] });
		case 'resources/templates/list':
			return reply(id, { resourceTemplates: [] });
		case 'prompts/list':
			return reply(id, { prompts: [] });
		default:
			return failure(id, ERRORS.methodNotFound, `Method not found: ${message.method}`);
	}
}

/** Answers a request body: one message or a batch. Null when nothing needs answering (202). */
export async function handleBody(server: McpServer, text: string) {
	let body: unknown;
	try {
		body = JSON.parse(text);
	} catch {
		return failure(null, ERRORS.parse, 'Parse error.');
	}
	if (Array.isArray(body)) {
		if (!body.length) return failure(null, ERRORS.invalidRequest, 'Invalid request.');
		if (body.length > 20) return failure(null, ERRORS.invalidRequest, 'Too many messages at once.');
		const answers = [];
		for (const message of body) {
			const answer = await handleMessage(server, message);
			if (answer) answers.push(answer);
		}
		return answers.length ? answers : null;
	}
	return handleMessage(server, body);
}
