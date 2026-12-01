<!-- Who else is looking at this page right now, live. -->
<script lang="ts">
	import { page } from '$app/state';
	import * as Tooltip from '#lib/components/ui/tooltip/index.js';
	import { getRealtime } from '#lib/realtime/connection.svelte.js';

	const realtime = getRealtime();
	const connection = $derived(realtime.site ?? realtime.deployment);
	const others = $derived(connection.others(page.url.pathname));
	const initials = (name: string) =>
		name
			.split(/\s+/)
			.map((p) => p[0])
			.join('')
			.slice(0, 2)
			.toUpperCase();
</script>

{#if others.length}
	<div class="flex -space-x-1.5" aria-label="Also on this page">
		{#each others.slice(0, 5) as person (person.userId)}
			<Tooltip.Root>
				<Tooltip.Trigger>
					{#snippet child({ props })}
						<span
							{...props}
							class="flex size-6 items-center justify-center rounded-full text-[0.625rem] font-semibold text-white ring-2 ring-background"
							style="background:{person.color}"
						>
							{initials(person.name)}
						</span>
					{/snippet}
				</Tooltip.Trigger>
				<Tooltip.Content>{person.name} is here</Tooltip.Content>
			</Tooltip.Root>
		{/each}
		{#if others.length > 5}
			<span
				class="flex size-6 items-center justify-center rounded-full bg-muted text-[0.625rem] ring-2 ring-background"
			>
				+{others.length - 5}
			</span>
		{/if}
	</div>
{/if}
