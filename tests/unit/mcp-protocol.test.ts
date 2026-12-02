// The MCP endpoint's JSON-RPC handling, and how API tokens are read from requests.
import { describe, expect, it } from 'vitest';
import {
	ERRORS,
	PROTOCOL_VERSIONS,
	ToolError,
	handleBody,
	handleMessage,
	type McpServer
} from '../../src/lib/server/mcp/protocol';
import { bearerToken, newApiToken, TOKEN_PREFIX } from '../../src/lib/server/api-tokens';

const server: McpServer = {
	info: { name: 'hitchflow', title: 'Hitchflow reviews', version: '1.0.0' },
	instructions: 'Read review threads.',
	tools: [
		{ name: 'echo', title: 'Echo', description: 'Echoes', inputSchema: { type: 'object' } },
		{ name: 'fail', title: 'Fail', description: 'Fails', inputSchema: { type: 'object' } }
	],
	async call(name, args) {
		if (name === 'fail') throw new ToolError('Thread 9 not found.');
		return { echoed: args };
	},
	describeError: (e) => (e instanceof Error ? e.message : 'Something went wrong.'),
	unavailable: (name) => (name === 'set_thread_status' ? 'Needs reply access.' : null)
};

const request = (method: string, params?: unknown, id: unknown = 1) => ({
	jsonrpc: '2.0',
	id,
	method,
	params
});

describe('MCP protocol', () => {
	it('agrees on a protocol version the client knows, or offers the latest', async () => {
		const known = await handleMessage(
			server,
			request('initialize', { protocolVersion: '2025-03-26' })
		);
		expect(known).toMatchObject({
			id: 1,
			result: {
				protocolVersion: '2025-03-26',
				capabilities: { tools: {} },
				serverInfo: { name: 'hitchflow' },
				instructions: 'Read review threads.'
			}
		});
		const unknown = await handleMessage(
			server,
			request('initialize', { protocolVersion: '1999-01-01' })
		);
		expect(unknown).toMatchObject({ result: { protocolVersion: PROTOCOL_VERSIONS[0] } });
	});

	it('lists tools and answers pings', async () => {
		expect(await handleMessage(server, request('tools/list'))).toMatchObject({
			result: { tools: [{ name: 'echo' }, { name: 'fail' }] }
		});
		expect(await handleMessage(server, request('ping', undefined, 'abc'))).toEqual({
			jsonrpc: '2.0',
			id: 'abc',
			result: {}
		});
	});

	it('returns tool results as text and structured content', async () => {
		const answer = await handleMessage(
			server,
			request('tools/call', { name: 'echo', arguments: { a: 1 } })
		);
		expect(answer).toMatchObject({
			result: { isError: false, structuredContent: { echoed: { a: 1 } } }
		});
		const text = (answer as { result: { content: { text: string }[] } }).result.content[0].text;
		expect(JSON.parse(text)).toEqual({ echoed: { a: 1 } });
	});

	it('reports a failed tool as an error result the model can read', async () => {
		expect(
			await handleMessage(server, request('tools/call', { name: 'fail', arguments: {} }))
		).toMatchObject({
			result: { isError: true, content: [{ type: 'text', text: 'Thread 9 not found.' }] }
		});
	});

	it('refuses unknown tools, saying why when it can', async () => {
		expect(await handleMessage(server, request('tools/call', { name: 'nope' }))).toMatchObject({
			error: { code: ERRORS.invalidParams, message: 'Unknown tool: nope' }
		});
		expect(
			await handleMessage(server, request('tools/call', { name: 'set_thread_status' }))
		).toMatchObject({ error: { code: ERRORS.invalidParams, message: 'Needs reply access.' } });
	});

	it('answers nothing to notifications and responses', async () => {
		expect(
			await handleMessage(server, { jsonrpc: '2.0', method: 'notifications/initialized' })
		).toBeNull();
		expect(await handleMessage(server, { jsonrpc: '2.0', id: 4, result: {} })).toBeNull();
	});

	it('refuses malformed messages', async () => {
		expect(await handleMessage(server, { id: 1, method: 'ping' })).toMatchObject({
			error: { code: ERRORS.invalidRequest }
		});
		expect(await handleMessage(server, request('ping', undefined, null))).toMatchObject({
			error: { code: ERRORS.invalidRequest }
		});
		expect(await handleMessage(server, request('ping', undefined, { x: 1 }))).toMatchObject({
			error: { code: ERRORS.invalidRequest }
		});
		expect(await handleMessage(server, request('sampling/createMessage'))).toMatchObject({
			error: { code: ERRORS.methodNotFound }
		});
		expect(await handleBody(server, '{not json')).toMatchObject({ error: { code: ERRORS.parse } });
	});

	it('handles batches from older clients', async () => {
		const answers = await handleBody(
			server,
			JSON.stringify([
				request('ping', undefined, 1),
				{ jsonrpc: '2.0', method: 'notifications/initialized' },
				request('tools/list', undefined, 2)
			])
		);
		expect(answers).toHaveLength(2);
		expect(
			await handleBody(server, JSON.stringify([{ jsonrpc: '2.0', method: 'notifications/x' }]))
		).toBeNull();
		expect(await handleBody(server, '[]')).toMatchObject({
			error: { code: ERRORS.invalidRequest }
		});
	});
});

describe('API tokens', () => {
	it('makes long random tokens with a short prefix to recognise them by', () => {
		const a = newApiToken();
		const b = newApiToken();
		expect(a.token.startsWith(TOKEN_PREFIX)).toBe(true);
		expect(a.token.length).toBeGreaterThan(40);
		expect(a.token).not.toBe(b.token);
		expect(a.token.startsWith(a.prefix)).toBe(true);
		expect(a.prefix.length).toBe(TOKEN_PREFIX.length + 6);
	});

	it('reads only our bearer tokens from requests', () => {
		const req = (authorization?: string) =>
			new Request('https://app.example/api/mcp', {
				headers: authorization ? { authorization } : {}
			});
		expect(bearerToken(req('Bearer hfp_abc123'))).toBe('hfp_abc123');
		expect(bearerToken(req('bearer   hfp_abc123 '))).toBe('hfp_abc123');
		expect(bearerToken(req('Bearer github_pat_123'))).toBeNull();
		expect(bearerToken(req('Basic aGZwXzEyMw=='))).toBeNull();
		expect(bearerToken(req(`Bearer hfp_${'x'.repeat(300)}`))).toBeNull();
		expect(bearerToken(req())).toBeNull();
	});
});
