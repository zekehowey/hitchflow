// Review threads as CSV (for spreadsheets) and Markdown (for docs and tickets).
import { PRIORITY_LABEL, STATUS_LABEL, type CanvasThread } from './types.js';

/** A CSV cell: quoted when needed, and never read as a formula by a spreadsheet. */
export function csvCell(value: string | number | null | undefined): string {
	let text = value == null ? '' : String(value);
	if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
	return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

const day = (iso: string | null) => (iso ? iso.slice(0, 10) : '');

export function threadsToCsv(threads: CanvasThread[], linkFor: (t: CanvasThread) => string) {
	const header = [
		'Number',
		'Status',
		'Priority',
		'Assignee',
		'Due',
		'Labels',
		'Page',
		'Breakpoint',
		'Round',
		'Visibility',
		'Author',
		'Created',
		'Comment',
		'Replies',
		'Link'
	];
	const rows = threads.map((t) => [
		t.number,
		STATUS_LABEL[t.status],
		t.priority === 'none' ? '' : PRIORITY_LABEL[t.priority],
		t.assignee?.name ?? '',
		day(t.dueAt),
		t.labels.join(', '),
		t.pagePath,
		t.anchor.breakpoint,
		t.round,
		t.visibility === 'internal' ? 'Team only' : 'Shared',
		t.author,
		t.createdAt,
		t.comments[0]?.body ?? '',
		t.comments
			.slice(1)
			.map((c) => `${c.author}${c.internal ? ' (team note)' : ''}: ${c.body}`)
			.join('\n'),
		linkFor(t)
	]);
	return [header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();
/**
 * Text people wrote (guests included), as literal Markdown text: on one line, with the characters
 * that would make links, images, HTML or formatting escaped, so a pasted export shows what was
 * written and loads nothing.
 */
export const mdText = (text: string) => oneLine(text).replace(/[\\`*_[\]<>!|~#&]/g, '\\$&');
/** A label in inline code; backticks inside would end it, so they become quotes. */
const mdCode = (text: string) => `\`${oneLine(text).replace(/`/g, "'")}\``;

export function threadsToMarkdown(
	title: string,
	threads: CanvasThread[],
	linkFor: (t: CanvasThread) => string
) {
	const pages = Map.groupBy(threads, (t) => t.pagePath);
	const out = [`# ${mdText(title)}`, ''];
	for (const [page, list] of [...pages].sort(([a], [b]) => a.localeCompare(b))) {
		out.push(`## ${mdText(page)}`, '');
		for (const t of list) {
			const facts = [
				STATUS_LABEL[t.status],
				t.priority !== 'none' ? PRIORITY_LABEL[t.priority] : null,
				t.assignee ? `@${mdText(t.assignee.name)}` : null,
				t.dueAt ? `due ${day(t.dueAt)}` : null,
				...t.labels.map(mdCode),
				t.visibility === 'internal' ? 'team only' : null
			].filter(Boolean);
			const [first, ...replies] = t.comments;
			out.push(
				`- [${t.status === 'resolved' ? 'x' : ' '}] **[#${t.number}](${linkFor(t)})** ${mdText(first?.body ?? '')} _(${mdText(t.author)}; ${facts.join(', ')})_`
			);
			for (const r of replies) {
				out.push(`  - ${mdText(r.author)}${r.internal ? ' (team note)' : ''}: ${mdText(r.body)}`);
			}
		}
		out.push('');
	}
	return out.join('\n');
}

/** Saves text as a file in the browser. */
export function download(name: string, text: string, type: string) {
	const url = URL.createObjectURL(new Blob([text], { type }));
	const a = document.createElement('a');
	a.href = url;
	a.download = name;
	a.click();
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}
