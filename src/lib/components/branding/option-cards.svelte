<script lang="ts">
	import * as RadioGroup from '#lib/components/ui/radio-group/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import { cn } from '#lib/utils.js';

	let {
		value = $bindable(),
		options,
		name,
		columns = 2,
		isDisabled
	}: {
		value: string;
		options: readonly { value: string; title: string; description?: string }[];
		name: string;
		columns?: number;
		isDisabled?: (value: string) => boolean;
	} = $props();
</script>

<RadioGroup.Root
	bind:value
	{name}
	class={cn(
		'grid gap-2',
		columns === 2 ? 'sm:grid-cols-2' : columns === 3 ? 'grid-cols-3' : 'grid-cols-2 sm:grid-cols-4'
	)}
>
	{#each options as option (option.value)}
		{@const disabled = isDisabled?.(option.value) ?? false}
		<Field.Label for="{name}-{option.value}" class={cn(disabled && 'opacity-50')}>
			<Field.Field orientation="horizontal">
				<Field.Content>
					<Field.Title>{option.title}</Field.Title>
					{#if option.description}<Field.Description>{option.description}</Field.Description>{/if}
				</Field.Content>
				<RadioGroup.Item value={option.value} id="{name}-{option.value}" {disabled} />
			</Field.Field>
		</Field.Label>
	{/each}
</RadioGroup.Root>
