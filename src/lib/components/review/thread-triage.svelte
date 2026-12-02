<script lang="ts">
	import { eventValue } from '#lib/utils.js';
	import * as NativeSelect from '#lib/components/ui/native-select/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import Icon from '#lib/components/icon.svelte';
	import {
		PRIORITIES,
		PRIORITY_LABEL,
		type CanvasThread,
		type ReviewPerson,
		type ThreadPatch,
		type ThreadPriority
	} from '#lib/review/types.js';

	let {
		thread,
		people,
		labelSuggestions,
		update
	}: {
		thread: CanvasThread;
		people: ReviewPerson[];
		labelSuggestions: string[];
		update: (patch: ThreadPatch) => void;
	} = $props();

	let newLabel = $state('');
	const listId = $derived(`labels-${thread.id}`);
	/** yyyy-mm-dd in the viewer's time zone, for the date input. */
	const dueValue = $derived(
		thread.dueAt
			? new Date(new Date(thread.dueAt).getTime() - new Date().getTimezoneOffset() * 60_000)
					.toISOString()
					.slice(0, 10)
			: ''
	);

	function addLabel() {
		const label = newLabel.trim().slice(0, 30);
		if (!label || thread.labels.includes(label) || thread.labels.length >= 10) return;
		update({ labels: [...thread.labels, label] });
		newLabel = '';
	}
</script>

<div class="grid grid-cols-2 gap-2 text-xs">
	<label class="flex flex-col gap-1">
		<span class="text-muted-foreground">Assignee</span>
		<NativeSelect.Root
			class="h-8 text-xs"
			value={thread.assignee?.id ?? ''}
			onchange={(e: Event) => update({ assigneeUserId: eventValue(e) || null })}
		>
			<NativeSelect.Option value="">Nobody</NativeSelect.Option>
			{#each people as person (person.id)}
				<NativeSelect.Option value={person.id}>{person.name}</NativeSelect.Option>
			{/each}
		</NativeSelect.Root>
	</label>
	<label class="flex flex-col gap-1">
		<span class="text-muted-foreground">Priority</span>
		<NativeSelect.Root
			class="h-8 text-xs"
			value={thread.priority}
			onchange={(e: Event) => update({ priority: eventValue(e) as ThreadPriority })}
		>
			{#each PRIORITIES as p (p)}
				<NativeSelect.Option value={p}>{PRIORITY_LABEL[p]}</NativeSelect.Option>
			{/each}
		</NativeSelect.Root>
	</label>
	<label class="flex flex-col gap-1">
		<span class="text-muted-foreground">Due</span>
		<Input
			type="date"
			class="h-8 text-xs"
			value={dueValue}
			onchange={(e: Event) =>
				update({
					dueAt: eventValue(e) ? new Date(`${eventValue(e)}T17:00:00`).toISOString() : null
				})}
		/>
	</label>
	<form
		class="flex flex-col gap-1"
		onsubmit={(e) => {
			e.preventDefault();
			addLabel();
		}}
	>
		<span class="text-muted-foreground">Labels</span>
		<Input
			class="h-8 text-xs"
			placeholder="Add a label"
			bind:value={newLabel}
			list={listId}
			maxlength={30}
			aria-label="Add a label"
			onchange={addLabel}
		/>
		<datalist id={listId}>
			{#each labelSuggestions.filter((l) => !thread.labels.includes(l)) as l (l)}
				<option value={l}></option>
			{/each}
		</datalist>
	</form>
</div>
{#if thread.labels.length}
	<div class="flex flex-wrap gap-1">
		{#each thread.labels as label (label)}
			<Badge variant="secondary" class="gap-0.5 pe-0.5">
				{label}
				<Button
					variant="ghost"
					size="icon-xs"
					class="size-4"
					aria-label={`Remove label ${label}`}
					onclick={() => update({ labels: thread.labels.filter((l) => l !== label) })}
				>
					<Icon name="XIcon" class="size-3" />
				</Button>
			</Badge>
		{/each}
	</div>
{/if}
