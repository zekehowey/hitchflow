<script lang="ts">
	import { page } from '$app/state';

	let { value, compact = false }: { value: unknown; compact?: boolean } = $props();
	const text = $derived(
		value == null ? '' : typeof value === 'string' ? value : JSON.stringify(value)
	);
	/** Split into plain text and http(s) links (e.g. files uploaded through Hitchflow). */
	const parts = $derived(
		text
			.split(/(https?:\/\/[^\s,]+)/g)
			.filter(Boolean)
			.map((t) => ({ t, link: /^https?:\/\//.test(t) }))
	);
	/**
	 * Visitors write submissions, so a link's text never hides where it goes: only Hitchflow's own
	 * upload links are shortened to a file name. Others show their host.
	 */
	const label = (url: string) => {
		try {
			const u = new URL(url);
			const file = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() ?? '');
			if (u.origin === page.url.origin && u.pathname.startsWith('/api/form-uploads/')) {
				return file || url;
			}
			return compact ? (file ? `${u.host} · ${file}` : u.host) : url;
		} catch {
			return url;
		}
	};
</script>

{#each parts as part, i (i)}{#if part.link}<a
			href={part.t}
			target="_blank"
			rel="noopener noreferrer"
			class="text-primary underline underline-offset-2"
			onclick={(e) => e.stopPropagation()}
		>
			{label(part.t)}
		</a>{:else}{part.t}{/if}{/each}
