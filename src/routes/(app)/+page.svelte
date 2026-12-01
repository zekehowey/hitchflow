<script lang="ts">
	import * as Empty from '#lib/components/ui/empty/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<PageHeader title="Welcome" />
<div class="flex flex-1 items-center justify-center p-6">
	<Empty.Root>
		<Empty.Header>
			<Empty.Media variant="icon"><Icon name="GlobeIcon" /></Empty.Media>
			{#if data.isAdmin}
				<Empty.Title>Connect your first Webflow site</Empty.Title>
				<Empty.Description>
					Paste a Webflow site API token to start managing that site here.
				</Empty.Description>
			{:else}
				<Empty.Title>No sites yet</Empty.Title>
				<Empty.Description>
					You haven't been added to any sites. Ask whoever invited you to give you access.
				</Empty.Description>
			{/if}
		</Empty.Header>
		{#if data.isAdmin}
			<Empty.Content>
				<Button href="/sites"><Icon name="PlusIcon" />Connect a site</Button>
			</Empty.Content>
		{/if}
	</Empty.Root>
</div>
