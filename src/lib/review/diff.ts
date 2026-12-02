// Word-level differences between two texts, for showing suggested edits.
export type DiffPart = { text: string; kind: 'same' | 'add' | 'del' };

/** Splits into words and the spaces between them, so spacing survives the diff. */
const tokens = (text: string) => text.split(/(\s+)/).filter(Boolean);

export function wordDiff(before: string, after: string): DiffPart[] {
	const a = tokens(before);
	const b = tokens(after);
	// Longest common subsequence table (texts are short: a paragraph or a heading).
	if (a.length * b.length > 250_000) {
		return [
			{ text: before, kind: 'del' },
			{ text: after, kind: 'add' }
		];
	}
	const lcs: number[][] = Array.from({ length: a.length + 1 }, () =>
		new Array<number>(b.length + 1).fill(0)
	);
	for (let i = a.length - 1; i >= 0; i--) {
		for (let j = b.length - 1; j >= 0; j--) {
			lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
		}
	}
	const parts: DiffPart[] = [];
	const push = (text: string, kind: DiffPart['kind']) => {
		const last = parts[parts.length - 1];
		if (last?.kind === kind) last.text += text;
		else parts.push({ text, kind });
	};
	let i = 0;
	let j = 0;
	while (i < a.length && j < b.length) {
		if (a[i] === b[j]) {
			push(a[i], 'same');
			i++;
			j++;
		} else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
			push(a[i++], 'del');
		} else {
			push(b[j++], 'add');
		}
	}
	while (i < a.length) push(a[i++], 'del');
	while (j < b.length) push(b[j++], 'add');
	return parts;
}
