<script lang="ts">
	import * as Card from '#lib/components/ui/card/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import { formatDate } from '#lib/time.js';
	import { appUpdate } from '#lib/remote/updates.remote.js';

	const update = appUpdate();
	const repo = $derived(update.current?.repository);
	const guide = $derived(repo && `https://github.com/${repo}/blob/main/docs/upgrading.md`);
</script>

<PageHeader title="About" description="Which version of Hitchflow this is, and how to update it." />
<div class="flex max-w-3xl flex-col gap-4 p-4 md:p-6">
	<Card.Root>
		<Card.Header>
			<Card.Title>Version</Card.Title>
			<Card.Description>Hitchflow releases are published on GitHub.</Card.Description>
		</Card.Header>
		<Card.Content class="flex flex-col gap-4">
			{#if !update.current}
				<Skeleton class="h-7 w-40" />
				<Skeleton class="h-5 w-72" />
			{:else}
				{@const { version, status } = update.current}
				<div class="flex flex-wrap items-center gap-3">
					<span class="text-2xl font-semibold tabular-nums">Hitchflow {version}</span>
					{#if status.state === 'available'}
						<Badge>Update available</Badge>
					{:else if status.state === 'current'}
						<Badge variant="secondary">Up to date</Badge>
					{/if}
				</div>
				{#if status.state === 'available'}
					<p class="text-sm">
						Version {status.latest.version} is out{status.latest.publishedAt
							? `, released ${formatDate(status.latest.publishedAt)}`
							: ''}.
					</p>
					<div class="flex flex-wrap gap-2">
						<Button href={status.latest.url} target="_blank" rel="noopener noreferrer">
							What's new<Icon name="ExternalLinkIcon" />
						</Button>
						{#if guide}
							<Button variant="outline" href={guide} target="_blank" rel="noopener noreferrer">
								How to update<Icon name="ExternalLinkIcon" />
							</Button>
						{/if}
					</div>
				{:else if status.state === 'current'}
					<p class="text-sm text-muted-foreground">
						This is the latest release.
						<a
							class="underline underline-offset-4"
							href={status.latest.url}
							target="_blank"
							rel="noopener noreferrer"
						>
							Release notes
						</a>
					</p>
				{:else if status.state === 'off'}
					<p class="text-sm text-muted-foreground">
						Checking for updates is turned off for this deployment (the <code>UPDATE_CHECK</code>
						variable is <code>off</code>).
					</p>
				{:else}
					<p class="text-sm text-muted-foreground">
						Couldn't check for a newer release just now.
						<a
							class="underline underline-offset-4"
							href="https://github.com/{repo}/releases"
							target="_blank"
							rel="noopener noreferrer"
						>
							See the releases on GitHub
						</a>
					</p>
				{/if}
			{/if}
		</Card.Content>
	</Card.Root>

	<Card.Root>
		<Card.Header>
			<Card.Title>Updating</Card.Title>
			<Card.Description>
				Your deployment's code lives in the GitHub repository Cloudflare created for it. Updating
				brings a release into that repository; Cloudflare then deploys it.
			</Card.Description>
		</Card.Header>
		<Card.Content>
			<ol class="flex list-decimal flex-col gap-2 ps-5 text-sm">
				<li>
					In that repository on GitHub, open <strong>Actions</strong>, choose
					<strong>Update Hitchflow</strong> and click <strong>Run workflow</strong>. It also runs by
					itself every Monday.
				</li>
				<li>
					It opens a pull request with the new release. Your Worker's name, database, file bucket
					and other Cloudflare settings stay as they are.
				</li>
				<li>
					Merge the pull request. Cloudflare builds and deploys it, and updates the database as part
					of the deploy. Everyone keeps working: there's nothing to export or import.
				</li>
			</ol>
			{#if guide}
				<p class="mt-4 text-sm text-muted-foreground">
					Details, and what to do when an update can't be merged by itself, are in
					<a
						class="underline underline-offset-4"
						href={guide}
						target="_blank"
						rel="noopener noreferrer"
					>
						the update guide
					</a>.
				</p>
			{/if}
		</Card.Content>
	</Card.Root>
</div>
