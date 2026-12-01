<!-- A site role: one of the presets, or one of the site's custom roles. -->
<script lang="ts">
	import * as NativeSelect from '#lib/components/ui/native-select/index.js';
	import { SITE_ROLES } from '#lib/access.js';
	import type { SiteRole } from '#lib/types.js';

	let {
		value = $bindable(),
		roleId = $bindable(null),
		roles = [],
		id,
		disabled = false,
		size = 'default',
		onchange
	}: {
		value: SiteRole;
		/** A custom role, used instead of the preset `value` when set. */
		roleId?: string | null;
		roles?: { id: string; name: string; base: SiteRole }[];
		id?: string;
		disabled?: boolean;
		size?: 'sm' | 'default';
		onchange?: (role: SiteRole, roleId: string | null) => void;
	} = $props();

	const selected = $derived(roleId ? `custom:${roleId}` : value);

	function choose(raw: string) {
		if (raw.startsWith('custom:')) {
			const role = roles.find((r) => r.id === raw.slice('custom:'.length));
			if (!role) return;
			value = role.base;
			roleId = role.id;
		} else {
			value = raw as SiteRole;
			roleId = null;
		}
		onchange?.(value, roleId);
	}
</script>

<NativeSelect.Root
	{id}
	{disabled}
	{size}
	value={selected}
	onchange={(e: Event) => choose((e.currentTarget as HTMLSelectElement).value)}
>
	{#if roles.length}
		<NativeSelect.OptGroup label="Presets">
			{#each SITE_ROLES as role (role.value)}
				<NativeSelect.Option value={role.value}>{role.label}</NativeSelect.Option>
			{/each}
		</NativeSelect.OptGroup>
		<NativeSelect.OptGroup label="This site's roles">
			{#each roles as role (role.id)}
				<NativeSelect.Option value="custom:{role.id}">{role.name}</NativeSelect.Option>
			{/each}
		</NativeSelect.OptGroup>
	{:else}
		{#each SITE_ROLES as role (role.value)}
			<NativeSelect.Option value={role.value}>{role.label}</NativeSelect.Option>
		{/each}
	{/if}
</NativeSelect.Root>
