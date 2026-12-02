<script lang="ts">
	import { untrack } from 'svelte';
	import { toast } from 'svelte-sonner';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as NativeSelect from '#lib/components/ui/native-select/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { eventValue } from '#lib/utils.js';
	import type { EmailMode } from '#lib/notifications.js';
	import {
		notificationSettings,
		saveNotificationSettings
	} from '#lib/remote/notifications.remote.js';

	const settings = notificationSettings();
	let prefs = $state<Record<string, { inApp: boolean; email: EmailMode }> | null>(null);
	let digestHour = $state(8);
	$effect(() => {
		const s = settings.current;
		if (s && !untrack(() => prefs)) {
			prefs = Object.fromEntries(s.kinds.map((k) => [k.kind, { inApp: k.inApp, email: k.email }]));
			digestHour = s.digestHour;
		}
	});
	/** The digest hour is stored in UTC; people pick it in their own time. */
	const offsetHours = -new Date().getTimezoneOffset() / 60;
	const localHour = $derived((((digestHour + offsetHours) % 24) + 24) % 24);
	const hourLabel = (h: number) =>
		new Date(2026, 0, 1, Math.floor(h), (h % 1) * 60).toLocaleTimeString([], {
			hour: 'numeric',
			minute: h % 1 ? '2-digit' : undefined
		});

	let saving = $state(false);
	async function save() {
		if (!prefs) return;
		saving = true;
		try {
			await saveNotificationSettings({
				prefs: prefs,
				digestHour: Math.round(digestHour) % 24
			});
			toast.success('Saved.');
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			saving = false;
		}
	}
</script>

<PageHeader title="Notifications" crumbs={[{ label: 'Account', href: '/account' }]} />
<div class="flex max-w-3xl flex-col gap-6 p-4 md:p-6">
	{#if settings.error}
		<p class="text-sm text-destructive">{errorMessage(settings.error)}</p>
	{:else if !settings.current || !prefs}
		<Skeleton class="h-80 w-full" />
	{:else}
		{#if !settings.current.email}
			<p class="rounded-lg border bg-muted/40 p-3 text-sm text-muted-foreground">
				Email isn't set up for this deployment, so notifications appear in the app only. An admin
				can add RESEND_API_KEY and EMAIL_FROM to send them by email too.
			</p>
		{/if}
		<Card.Root>
			<Card.Header>
				<Card.Title>What you hear about</Card.Title>
				<Card.Description>
					Choose per kind: in the app (the bell), and by email right away or in a daily digest.
				</Card.Description>
			</Card.Header>
			<Card.Content>
				<Table.Root>
					<Table.Header>
						<Table.Row>
							<Table.Head>Kind</Table.Head>
							<Table.Head class="w-24">In the app</Table.Head>
							<Table.Head class="w-40">Email</Table.Head>
						</Table.Row>
					</Table.Header>
					<Table.Body>
						{#each settings.current.kinds as k (k.kind)}
							<Table.Row>
								<Table.Cell>
									<p class="text-sm font-medium">{k.label}</p>
									<p class="text-xs text-muted-foreground">{k.description}</p>
								</Table.Cell>
								<Table.Cell>
									<Switch aria-label={`${k.label} in the app`} bind:checked={prefs[k.kind].inApp} />
								</Table.Cell>
								<Table.Cell>
									<NativeSelect.Root
										class="h-8"
										aria-label={`${k.label} by email`}
										value={prefs[k.kind].email}
										disabled={!settings.current.email}
										onchange={(e: Event) => (prefs![k.kind].email = eventValue(e) as EmailMode)}
									>
										<NativeSelect.Option value="off">Off</NativeSelect.Option>
										<NativeSelect.Option value="instant">Right away</NativeSelect.Option>
										<NativeSelect.Option value="digest">Daily digest</NativeSelect.Option>
									</NativeSelect.Root>
								</Table.Cell>
							</Table.Row>
						{/each}
					</Table.Body>
				</Table.Root>
			</Card.Content>
		</Card.Root>
		<Card.Root>
			<Card.Header>
				<Card.Title>Daily digest</Card.Title>
				<Card.Description>
					Sent once a day, around this time, if there is anything new.
				</Card.Description>
			</Card.Header>
			<Card.Content>
				<NativeSelect.Root
					class="h-9 w-40"
					aria-label="Digest time"
					value={String(localHour)}
					onchange={(e: Event) => {
						const local = Number(eventValue(e));
						digestHour = (((local - offsetHours) % 24) + 24) % 24;
					}}
				>
					{#each Array.from({ length: 24 }, (_, h) => h) as h (h)}
						<NativeSelect.Option value={String(h)}>{hourLabel(h)}</NativeSelect.Option>
					{/each}
				</NativeSelect.Root>
			</Card.Content>
		</Card.Root>
		<Button class="self-start" onclick={save} disabled={saving}>Save</Button>
	{/if}
</div>
