<!--
	One dashboard card fed by a query: a skeleton until its first result, the error (with a retry)
	if it fails, and while a new result loads, the last one dimmed rather than a blank card.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import * as Card from '#lib/components/ui/card/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import { errorMessage } from '#lib/errors.js';
	import { cn } from '#lib/utils.js';

	let {
		held,
		title,
		description,
		actions,
		children,
		skeleton = 200,
		class: className
	}: {
		/** A Held query; the children read its data, which is there whenever they render. */
		held: {
			readonly data: unknown;
			readonly stale: boolean;
			readonly error: unknown;
			readonly query: { refresh(): Promise<void> } | null;
		};
		title: string;
		description?: string;
		actions?: Snippet;
		children: Snippet;
		/** The placeholder's height, close to the content's, so nothing jumps. */
		skeleton?: number;
		class?: string;
	} = $props();
</script>

<Card.Root class={cn('min-w-0', className)}>
	<Card.Header>
		<Card.Title>{title}</Card.Title>
		{#if description}<Card.Description>{description}</Card.Description>{/if}
		{#if actions}<Card.Action>{@render actions()}</Card.Action>{/if}
	</Card.Header>
	<Card.Content class="min-w-0">
		{#if held.error}
			<div class="flex flex-col items-start gap-2 text-sm" role="alert">
				<p class="text-destructive">{errorMessage(held.error)}</p>
				<Button size="sm" variant="outline" onclick={() => void held.query?.refresh()}>
					Try again
				</Button>
			</div>
		{:else if held.data !== undefined}
			<div
				class={cn('transition-opacity', held.stale && 'opacity-60')}
				aria-busy={held.stale || undefined}
			>
				{@render children()}
			</div>
		{:else}
			<Skeleton class="w-full" style="height: {skeleton}px" />
		{/if}
	</Card.Content>
</Card.Root>
