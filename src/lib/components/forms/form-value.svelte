<script lang="ts">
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
	const label = (url: string) => {
		try {
			const u = new URL(url);
			return decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() ?? u.host);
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
			{compact || part.t.includes('/api/form-uploads/') ? label(part.t) : part.t}
		</a>{:else}{part.t}{/if}{/each}
