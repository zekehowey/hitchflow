// Reading and writing CSV files (RFC 4180), for CMS import and export. Browser and server.

/** Cells starting with these could run as a formula when the file is opened in a spreadsheet. */
const FORMULA_START = /^[=+\-@\t\r]/;

/**
 * Makes text safe to open in Excel, Numbers or Google Sheets: a cell that would start a formula
 * gets a leading apostrophe, which spreadsheets show as text. `readCell` takes it off again.
 */
export function safeCell(text: string): string {
	return FORMULA_START.test(text) ? `'${text}` : text;
}

/** Undoes `safeCell`: an apostrophe in front of a formula character came from an export. */
export function readCell(text: string): string {
	return text.length > 1 && text[0] === "'" && FORMULA_START.test(text.slice(1))
		? text.slice(1)
		: text;
}

function quote(cell: string): string {
	return /[",\r\n]/.test(cell) || /^\s|\s$/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell;
}

/** One CSV line (without the line break). */
export function csvLine(cells: string[]): string {
	return cells.map(quote).join(',');
}

/** A whole CSV file, with CRLF line breaks as RFC 4180 and Excel expect. */
export function toCsv(rows: string[][]): string {
	return rows.map(csvLine).join('\r\n') + (rows.length ? '\r\n' : '');
}

/** The separator a file uses: commas, or semicolons or tabs (spreadsheets in some locales). */
export function detectDelimiter(text: string): ',' | ';' | '\t' {
	const counts = { ',': 0, ';': 0, '\t': 0 };
	let quoted = false;
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (c === '"') quoted = !quoted;
		else if (!quoted && (c === '\n' || c === '\r')) break;
		else if (!quoted && c in counts) counts[c as keyof typeof counts]++;
	}
	if (counts[';'] > counts[','] && counts[';'] >= counts['\t']) return ';';
	if (counts['\t'] > counts[','] && counts['\t'] > counts[';']) return '\t';
	return ',';
}

/**
 * Parses CSV text into rows of cells. Handles quoted cells with commas, quotes and line breaks,
 * CRLF or LF line endings, a byte-order mark, and a missing final line break. Blank lines are
 * dropped.
 */
export function parseCsv(input: string, delimiter = detectDelimiter(input)): string[][] {
	const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
	const rows: string[][] = [];
	let row: string[] = [];
	let cell = '';
	let quoted = false;
	let i = 0;
	const endRow = () => {
		row.push(cell);
		cell = '';
		if (row.length > 1 || row[0] !== '') rows.push(row);
		row = [];
	};
	while (i < text.length) {
		const c = text[i];
		if (quoted) {
			if (c === '"') {
				if (text[i + 1] === '"') {
					cell += '"';
					i += 2;
					continue;
				}
				quoted = false;
			} else {
				cell += c;
			}
			i++;
			continue;
		}
		if (c === '"' && cell === '') {
			quoted = true;
		} else if (c === delimiter) {
			row.push(cell);
			cell = '';
		} else if (c === '\r' || c === '\n') {
			endRow();
			if (c === '\r' && text[i + 1] === '\n') i++;
		} else {
			cell += c;
		}
		i++;
	}
	if (cell !== '' || row.length) endRow();
	return rows;
}
