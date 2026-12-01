// Small date helpers shared by screens.
import { createSubscriber } from 'svelte/reactivity';

const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
const STEPS: [Intl.RelativeTimeFormatUnit, number][] = [
	['second', 60],
	['minute', 60],
	['hour', 24],
	['day', 7],
	['week', 4.35],
	['month', 12],
	['year', Infinity]
];

/** "3 minutes ago", "yesterday", "in 2 days". */
export function timeAgo(iso: string | null | undefined, now = Date.now()): string {
	if (!iso) return '';
	let value = (new Date(iso).getTime() - now) / 1000;
	if (Math.abs(value) < 45) return 'just now';
	for (const [unit, size] of STEPS) {
		if (Math.abs(value) < size) return relative.format(Math.round(value), unit);
		value /= size;
	}
	return '';
}

export const formatDate = (iso: string | null | undefined) =>
	iso ? new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '';

export const formatDateTime = (iso: string | null | undefined) =>
	iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '';

/** A reactive clock for relative times: reading `clock.now` in a template re-renders it every 30s. */
const tick = createSubscriber((update) => {
	const timer = setInterval(update, 30_000);
	return () => clearInterval(timer);
});
export const clock = {
	get now() {
		tick();
		return Date.now();
	}
};
