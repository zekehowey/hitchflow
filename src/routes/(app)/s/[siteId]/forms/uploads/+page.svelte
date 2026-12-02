<script lang="ts">
	import { page } from '$app/state';
	import { untrack } from 'svelte';
	import { toast } from 'svelte-sonner';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { timeAgo } from '#lib/time.js';
	import { formatBytes } from '#lib/review/upload.js';
	import { getRealtime, live } from '#lib/realtime/connection.svelte.js';
	import { topics } from '#lib/realtime/protocol.js';
	import {
		checkInstall,
		recentUploads,
		saveUploadSettings,
		uploadSettings
	} from '#lib/remote/form-uploads.remote.js';
	import { installUploadScript, uploadScriptStatus } from '#lib/remote/custom-code.remote.js';

	const siteId = $derived(page.params.siteId!);
	const data = $derived(uploadSettings(siteId));
	// Whether the Webflow app can add the script to the site instead of pasting it.
	const appQ = $derived(uploadScriptStatus(siteId));
	let installing = $state(false);

	async function install() {
		installing = true;
		try {
			await installUploadScript(siteId);
			toast.success(
				'Added to the end of every page. It goes live the next time the site is published.'
			);
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			installing = false;
		}
	}
	const recent = $derived(recentUploads(siteId));
	const realtime = getRealtime();
	live(
		() => realtime.site,
		() => [topics.forms(siteId)],
		() => recent.refresh()
	);

	type Form = {
		enabled: boolean;
		maxMb: number;
		kinds: string[];
		retentionDays: number | null;
		perForm: Record<string, { maxMb?: number; kinds?: string[] }>;
		extraOrigins: string;
	};
	let form = $state<Form | null>(null);
	$effect(() => {
		const s = data.current?.settings;
		if (s && !untrack(() => form)) {
			form = { ...s, kinds: [...s.kinds], extraOrigins: s.extraOrigins.join('\n') };
		}
	});
	let saving = $state(false);
	async function save(event: SubmitEvent) {
		event.preventDefault();
		if (!form) return;
		saving = true;
		try {
			await saveUploadSettings({
				siteId,
				enabled: form.enabled,
				maxMb: Number(form.maxMb),
				kinds: form.kinds as never,
				retentionDays: form.retentionDays ? Number(form.retentionDays) : null,
				perForm: Object.fromEntries(
					Object.entries(form.perForm).filter(([, v]) => v.maxMb || v.kinds?.length)
				) as never,
				extraOrigins: form.extraOrigins
					.split(/\s+/)
					.map((o) => o.trim())
					.filter(Boolean)
			});
			toast.success(form.enabled ? 'Saved. Uploads are on.' : 'Saved.');
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			saving = false;
		}
	}
	function toggleKind(list: string[], kind: string, on: boolean) {
		return on ? [...new Set([...list, kind])] : list.filter((k) => k !== kind);
	}

	let checkUrl = $state('');
	let checking = $state(false);
	let checks = $state<{ url: string; state: string }[] | null>(null);
	async function check() {
		checking = true;
		try {
			checks = (await checkInstall({ siteId, url: checkUrl.trim() || undefined })).results;
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			checking = false;
		}
	}
	const STATE: Record<string, string> = {
		found: 'Installed',
		missing: 'Not found on this page',
		unreachable: "Couldn't load the page",
		'not-allowed': 'Not an allowed origin'
	};
	const copy = (text: string) =>
		void navigator.clipboard.writeText(text).then(() => toast.success('Copied'));
	const inputExample = '<input type="file" name="Attachment" data-hitchflow-upload>';
</script>

<PageHeader
	title="File uploads"
	crumbs={[{ label: 'Forms', href: `/s/${siteId}/forms` }]}
	description="Let visitors attach files to the site's forms, on any Webflow plan. Files are stored here; the form submits links to them."
/>

<div class="flex flex-col gap-4 p-4 md:p-6">
	{#if data.error}
		<p class="text-sm text-destructive">{errorMessage(data.error)}</p>
	{:else if !data.current || !form}
		<Skeleton class="h-96 w-full" />
	{:else}
		{@const d = data.current}
		<div class="grid gap-4 xl:grid-cols-2">
			<form onsubmit={save} class="flex flex-col gap-4">
				<Card.Root>
					<Card.Header>
						<Card.Title>Settings</Card.Title>
						{#if !d.canEdit}<Card.Description>
								Only site managers and admins can change these.
							</Card.Description>{/if}
					</Card.Header>
					<Card.Content>
						<fieldset disabled={!d.canEdit} class="contents">
							<Field.Group>
								<Field.Field orientation="horizontal">
									<Switch id="uploads-enabled" bind:checked={form.enabled} disabled={!d.canEdit} />
									<Field.Label for="uploads-enabled">Accept uploads</Field.Label>
								</Field.Field>
								<Field.Field>
									<Field.Label for="uploads-max">Largest file (MB)</Field.Label>
									<Input
										id="uploads-max"
										type="number"
										min="1"
										max={d.maxAllowedMb}
										bind:value={form.maxMb}
										class="w-32"
									/>
								</Field.Field>
								<Field.Set>
									<Field.Legend variant="label">Allowed files</Field.Legend>
									<div class="grid gap-2 sm:grid-cols-2">
										{#each d.kinds as k (k.id)}
											<label class="flex items-center gap-2 text-sm">
												<Checkbox
													checked={form.kinds.includes(k.id)}
													onCheckedChange={(v) =>
														(form!.kinds = toggleKind(form!.kinds, k.id, !!v))}
													disabled={!d.canEdit}
												/>
												{k.label}
											</label>
										{/each}
									</div>
									<Field.Description>
										Each file's contents are checked against its type, not just its name.
									</Field.Description>
								</Field.Set>
								<Field.Field>
									<Field.Label for="uploads-retention">Delete files after (days)</Field.Label>
									<Input
										id="uploads-retention"
										type="number"
										min="1"
										placeholder="Keep"
										bind:value={form.retentionDays}
										class="w-32"
									/>
									<Field.Description>
										Leave empty to keep files. Files from forms that were never sent are deleted
										after a day.
									</Field.Description>
								</Field.Field>
								<Field.Field>
									<Field.Label for="uploads-origins">Other pages allowed to upload</Field.Label>
									<Textarea
										id="uploads-origins"
										rows={2}
										bind:value={form.extraOrigins}
										placeholder="https://staging.example.com"
									/>
									<Field.Description>
										Already allowed: {d.origins.length
											? d.origins.join(', ')
											: "the site's domains"}.
									</Field.Description>
								</Field.Field>
								{#if d.forms.length}
									<Field.Set>
										<Field.Legend variant="label">Stricter limits per form</Field.Legend>
										<div class="flex flex-col gap-2">
											{#each d.forms as name (name)}
												<div class="flex flex-wrap items-center gap-2 text-sm">
													<span class="w-32 truncate">{name}</span>
													<Input
														type="number"
														min="1"
														max={d.maxAllowedMb}
														class="h-8 w-24"
														placeholder="MB"
														aria-label={`Largest file for ${name}`}
														value={form.perForm[name]?.maxMb ?? ''}
														oninput={(e: Event) => {
															const n = Number((e.currentTarget as HTMLInputElement).value);
															form!.perForm = {
																...form!.perForm,
																[name]: { ...form!.perForm[name], maxMb: n || undefined }
															};
														}}
													/>
													{#each d.kinds.filter((k) => form!.kinds.includes(k.id)) as k (k.id)}
														<label class="flex items-center gap-1 text-xs">
															<Checkbox
																aria-label={`${k.label} for ${name}`}
																checked={form.perForm[name]?.kinds?.includes(k.id) ?? false}
																onCheckedChange={(v) =>
																	(form!.perForm = {
																		...form!.perForm,
																		[name]: {
																			...form!.perForm[name],
																			kinds: toggleKind(form!.perForm[name]?.kinds ?? [], k.id, !!v)
																		}
																	})}
															/>
															{k.label}
														</label>
													{/each}
												</div>
											{/each}
											<Field.Description>
												Ticked kinds narrow what the site allows for that form; none ticked means
												the site's choice.
											</Field.Description>
										</div>
									</Field.Set>
								{/if}
								{#if d.canEdit}
									<Button type="submit" class="self-start" disabled={saving}>Save</Button>
								{/if}
							</Field.Group>
						</fieldset>
					</Card.Content>
				</Card.Root>
			</form>

			<div class="flex flex-col gap-4">
				<Card.Root>
					<Card.Header>
						<Card.Title>Add it to the site</Card.Title>
						<Card.Description>Once per site. Works on every Webflow plan.</Card.Description>
					</Card.Header>
					<Card.Content class="flex flex-col gap-3 text-sm">
						{#if d.scriptPath}
							{@const snippet = `<script src="${page.url.origin}${d.scriptPath}" defer></${'script'}>`}
							{@const app = appQ.current}
							{#if app?.installed}
								<p class="flex items-start gap-2">
									<Icon name="CircleCheckIcon" class="mt-0.5 size-4 shrink-0 text-emerald-600" />
									<span>
										The script is on every page through the Webflow app (live once the site is
										published), so step 1 is done.
									</span>
								</p>
							{:else if app?.connected && app.canInstall}
								<div class="flex flex-wrap items-center gap-3 rounded-md border p-3">
									<span class="min-w-0 flex-1">
										The Webflow app can add the script to every page for you, instead of step 1.
									</span>
									<Button size="sm" onclick={install} disabled={installing}>
										<Icon name="CodeIcon" />{installing ? 'Adding…' : 'Add it with the app'}
									</Button>
								</div>
							{/if}
							<ol class="flex list-decimal flex-col gap-3 ps-5">
								<li>
									Paste this into <strong>Site settings › Custom code › Footer</strong> (or an Embed
									on the page with the form):
									<div class="mt-1.5 flex gap-2">
										<Input
											readonly
											value={snippet}
											class="font-mono text-xs"
											aria-label="Script tag"
										/>
										<Button size="sm" variant="outline" onclick={() => copy(snippet)}>
											<Icon name="CopyIcon" />Copy
										</Button>
									</div>
								</li>
								<li>
									In the form, add an Embed with a file input marked for Hitchflow:
									<div class="mt-1.5 flex gap-2">
										<Input
											readonly
											value={inputExample}
											class="font-mono text-xs"
											aria-label="File input"
										/>
										<Button size="sm" variant="outline" onclick={() => copy(inputExample)}>
											<Icon name="CopyIcon" />Copy
										</Button>
									</div>
									<p class="mt-1 text-xs text-muted-foreground">
										<code>name</code> becomes the field in the submission. Add <code>required</code>
										or
										<code>multiple</code> as usual.
									</p>
								</li>
								<li>Publish the site.</li>
							</ol>
							<div class="flex flex-wrap items-end gap-2 border-t pt-3">
								<Field.Field class="min-w-56 flex-1">
									<Field.Label for="check-url">Check a page (optional)</Field.Label>
									<Input
										id="check-url"
										bind:value={checkUrl}
										placeholder="https://www.example.com/contact"
									/>
								</Field.Field>
								<Button size="sm" variant="outline" onclick={check} disabled={checking}>
									{checking ? 'Checking…' : 'Check installation'}
								</Button>
							</div>
							{#if checks}
								<ul class="flex flex-col gap-1 text-xs">
									{#each checks as c (c.url)}
										<li class="flex items-center gap-2">
											<Icon
												name={c.state === 'found' ? 'CheckIcon' : 'XIcon'}
												class={c.state === 'found'
													? 'size-3.5 text-emerald-600'
													: 'size-3.5 text-muted-foreground'}
											/>
											<span class="truncate font-mono">{c.url}</span>
											<span class="text-muted-foreground">{STATE[c.state]}</span>
										</li>
									{:else}
										<li class="text-muted-foreground">
											The site has no published domains to check. Enter a page.
										</li>
									{/each}
								</ul>
							{/if}
						{:else}
							<p class="text-muted-foreground">
								Save the settings to get the script for this site.
							</p>
						{/if}
						{#if !d.turnstile}
							<p class="text-xs text-muted-foreground">
								Tip: add Cloudflare Turnstile keys to the deployment (TURNSTILE_SITE_KEY and
								TURNSTILE_SECRET_KEY) to stop bots from uploading.
							</p>
						{:else}
							<Badge variant="outline" class="self-start">Turnstile on</Badge>
						{/if}
					</Card.Content>
				</Card.Root>

				<Card.Root>
					<Card.Header><Card.Title>Recent uploads</Card.Title></Card.Header>
					<Card.Content>
						{#if !recent.current}
							<Skeleton class="h-24 w-full" />
						{:else if recent.current.length === 0}
							<p class="text-sm text-muted-foreground">None yet.</p>
						{:else}
							<Table.Root>
								<Table.Body>
									{#each recent.current as f (f.id)}
										<Table.Row>
											<Table.Cell class="max-w-48 truncate text-sm">
												{#if f.url}<a
														href={f.url}
														target="_blank"
														rel="noopener"
														class="hover:underline"
													>
														{f.name}
													</a>{:else}{f.name}{/if}
											</Table.Cell>
											<Table.Cell class="text-xs text-muted-foreground">
												{f.formName ?? ''}
											</Table.Cell>
											<Table.Cell class="text-xs text-muted-foreground">
												{formatBytes(f.size)}
											</Table.Cell>
											<Table.Cell>
												<Badge
													variant={f.status === 'submitted' ? 'secondary' : 'outline'}
													class="text-[0.6rem]"
												>
													{f.status === 'submitted'
														? 'Sent'
														: f.status === 'deleted'
															? 'Deleted'
															: 'Not sent yet'}
												</Badge>
											</Table.Cell>
											<Table.Cell class="text-end text-xs text-muted-foreground">
												{timeAgo(f.createdAt)}
											</Table.Cell>
										</Table.Row>
									{/each}
								</Table.Body>
							</Table.Root>
						{/if}
					</Card.Content>
				</Card.Root>
			</div>
		</div>
	{/if}
</div>
