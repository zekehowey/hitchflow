/**
 * Reads a body of at most `max` bytes: null, having stopped reading, when it's longer. For
 * public endpoints, so a large or endless body can't be buffered whole before being refused.
 */
export async function readCapped(
	body: ReadableStream<Uint8Array> | null,
	max: number
): Promise<Uint8Array<ArrayBuffer> | null> {
	if (!body) return new Uint8Array();
	const reader = body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > max) {
			await reader.cancel().catch(() => {});
			return null;
		}
		chunks.push(value);
	}
	const out = new Uint8Array(size);
	let at = 0;
	for (const chunk of chunks) {
		out.set(chunk, at);
		at += chunk.byteLength;
	}
	return out;
}

/** As readCapped, as text; also refuses at once a declared length over the limit. */
export async function readCappedText(
	message: { body: ReadableStream<Uint8Array> | null; headers: Headers },
	max: number
): Promise<string | null> {
	if (Number(message.headers.get('content-length') ?? 0) > max) return null;
	const bytes = await readCapped(message.body, max);
	return bytes && new TextDecoder().decode(bytes);
}
