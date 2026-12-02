// Small helpers shared by the charts: round axis ticks and short dates.

/** Round tick values from 0 up past `max`, about `count` of them (0, 250, 500, 750, 1,000). */
export function niceTicks(max: number, count = 4): number[] {
	if (!(max > 0)) return [0, 1];
	const raw = max / count;
	const power = 10 ** Math.floor(Math.log10(raw));
	const step = ([1, 2, 2.5, 5, 10].find((m) => m * power >= raw) ?? 10) * power;
	const ticks: number[] = [];
	for (let t = 0; t < max + step / 2; t += step) ticks.push(Number(t.toPrecision(12)));
	if (ticks.at(-1)! < max) ticks.push(Number((ticks.at(-1)! + step).toPrecision(12)));
	return ticks;
}

/** Axis numbers: in full under 10,000 (1,250) and compact from there (12K). */
export function axisNumber(n: number): string {
	return new Intl.NumberFormat(undefined, {
		notation: Math.abs(n) >= 10_000 ? 'compact' : 'standard',
		maximumFractionDigits: Math.abs(n) >= 10_000 ? 1 : 2
	}).format(n);
}

/** "Nov 3" in the time zone the report was counted in. */
export function shortDate(iso: string, timeZone?: string): string {
	return new Date(iso).toLocaleDateString(undefined, {
		month: 'short',
		day: 'numeric',
		timeZone
	});
}

/** "Tue, Nov 3" for a tooltip. */
export function longDate(iso: string, timeZone?: string): string {
	return new Date(iso).toLocaleDateString(undefined, {
		weekday: 'short',
		month: 'short',
		day: 'numeric',
		timeZone
	});
}

/** A categorical series color, in a fixed order (see --viz-* in app.css). */
export const seriesColor = (i: number) => `var(--viz-${(i % 5) + 1})`;
