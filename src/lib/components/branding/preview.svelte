<!-- A sampler of components, so every dial's effect is visible at a glance. -->
<script lang="ts">
	import * as Card from '#lib/components/ui/card/index.js';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import * as Tabs from '#lib/components/ui/tabs/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { Progress } from '#lib/components/ui/progress/index.js';
	import Icon from '#lib/components/icon.svelte';
	import BrandLogo from '#lib/components/brand-logo.svelte';
</script>

<div class="flex flex-col gap-4">
	<Card.Root>
		<Card.Header>
			<Card.Title><BrandLogo /></Card.Title>
			<Card.Description>This is how your clients will see the portal.</Card.Description>
		</Card.Header>
		<Card.Content class="flex flex-col gap-4">
			<h2 class="cn-font-heading text-xl font-semibold">Spring campaign landing page</h2>
			<Tabs.Root value="content">
				<Tabs.List>
					<Tabs.Trigger value="content">Content</Tabs.Trigger>
					<Tabs.Trigger value="seo">SEO</Tabs.Trigger>
					<Tabs.Trigger value="history">History</Tabs.Trigger>
				</Tabs.List>
			</Tabs.Root>
			<Field.Group>
				<Field.Field>
					<Field.Label for="preview-title">Headline</Field.Label>
					<Input id="preview-title" value="Fresh looks for a new season" />
					<Field.Description>Shown at the top of the page.</Field.Description>
				</Field.Field>
				<Field.Field orientation="horizontal">
					<Switch id="preview-featured" checked />
					<Field.Label for="preview-featured">Featured</Field.Label>
				</Field.Field>
				<Field.Field orientation="horizontal">
					<Checkbox id="preview-approve" checked />
					<Field.Label for="preview-approve">Request approval before publishing</Field.Label>
				</Field.Field>
			</Field.Group>
			<Progress value={64} />
		</Card.Content>
		<Card.Footer class="flex flex-wrap gap-2">
			<Button><Icon name="CheckIcon" />Publish</Button>
			<Button variant="outline">Save draft</Button>
			<DropdownMenu.Root>
				<DropdownMenu.Trigger>
					{#snippet child({ props })}
						<Button variant="ghost" {...props}>More<Icon name="ChevronsUpDownIcon" /></Button>
					{/snippet}
				</DropdownMenu.Trigger>
				<DropdownMenu.Content align="end" class="w-48">
					<DropdownMenu.Label>Item actions</DropdownMenu.Label>
					<DropdownMenu.Item><Icon name="CopyIcon" />Duplicate</DropdownMenu.Item>
					<DropdownMenu.Item><Icon name="ExternalLinkIcon" />Open live page</DropdownMenu.Item>
					<DropdownMenu.Separator />
					<DropdownMenu.Item variant="destructive">
						<Icon name="Trash2Icon" />Delete
					</DropdownMenu.Item>
				</DropdownMenu.Content>
			</DropdownMenu.Root>
			<Badge>Published</Badge>
			<Badge variant="secondary">Draft</Badge>
			<Badge variant="outline">Needs review</Badge>
		</Card.Footer>
	</Card.Root>
	<Card.Root size="sm">
		<Card.Header>
			<Card.Title>Chart colors</Card.Title>
		</Card.Header>
		<Card.Content>
			<div class="flex h-20 items-end gap-2">
				{#each [60, 85, 45, 100, 70] as h, i (i)}
					<div
						class="flex-1 rounded-t-sm"
						style="height:{h}%;background:var(--chart-{i + 1})"
					></div>
				{/each}
			</div>
		</Card.Content>
	</Card.Root>
</div>
