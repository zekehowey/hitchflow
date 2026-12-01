<script lang="ts">
	import * as NativeSelect from '#lib/components/ui/native-select/index.js';
	import { SITE_ROLES } from '#lib/access.js';
	import type { SiteRole } from '#lib/types.js';

	let {
		value = $bindable(),
		id,
		disabled = false,
		size = 'default',
		onchange
	}: {
		value: SiteRole;
		id?: string;
		disabled?: boolean;
		size?: 'sm' | 'default';
		onchange?: (role: SiteRole) => void;
	} = $props();
</script>

<NativeSelect.Root
	{id}
	{disabled}
	{size}
	bind:value
	onchange={(e: Event) => onchange?.((e.currentTarget as HTMLSelectElement).value as SiteRole)}
>
	{#each SITE_ROLES as role (role.value)}
		<NativeSelect.Option value={role.value}>{role.label}</NativeSelect.Option>
	{/each}
</NativeSelect.Root>
