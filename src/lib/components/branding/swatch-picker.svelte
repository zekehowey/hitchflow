<script lang="ts">
	import * as ToggleGroup from '#lib/components/ui/toggle-group/index.js';
	import * as Tooltip from '#lib/components/ui/tooltip/index.js';

	let {
		value = $bindable(),
		options,
		label
	}: {
		value: string;
		options: { name: string; title: string; swatch: string }[];
		label: string;
	} = $props();
</script>

<ToggleGroup.Root
	type="single"
	aria-label={label}
	{value}
	onValueChange={(v: string) => v && (value = v)}
	class="flex flex-wrap gap-1.5"
	spacing={1}
>
	{#each options as option (option.name)}
		<Tooltip.Root>
			<Tooltip.Trigger>
				{#snippet child({ props })}
					<ToggleGroup.Item
						{...props}
						value={option.name}
						aria-label={option.title}
						class="size-8 rounded-full p-0 data-[state=on]:ring-2 data-[state=on]:ring-ring data-[state=on]:ring-offset-2 data-[state=on]:ring-offset-background"
					>
						<span
							class="size-6 rounded-full border border-black/10"
							style="background:{option.swatch}"
						></span>
					</ToggleGroup.Item>
				{/snippet}
			</Tooltip.Trigger>
			<Tooltip.Content>{option.title}</Tooltip.Content>
		</Tooltip.Root>
	{/each}
</ToggleGroup.Root>
