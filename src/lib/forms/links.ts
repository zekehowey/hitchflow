/** Upload ids found in a submission's values (from Hitchflow's file links). */
export function uploadIdsIn(values: unknown[]): string[] {
	const ids = new Set<string>();
	for (const value of values) {
		if (typeof value !== 'string') continue;
		for (const m of value.matchAll(/\/api\/form-uploads\/[\w-]+\/f\/([\w-]{8,64})\//g))
			ids.add(m[1]);
	}
	return [...ids];
}
