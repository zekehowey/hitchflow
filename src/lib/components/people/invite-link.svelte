<!-- Shows a freshly created invite link once, with copy. Links are not stored, only their hash. -->
<script lang="ts">
	import { toast } from 'svelte-sonner';
	import * as Alert from '#lib/components/ui/alert/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import Icon from '#lib/components/icon.svelte';

	let { url, email }: { url: string; email: string } = $props();
</script>

<Alert.Root>
	<Icon name="LinkIcon" />
	<Alert.Title>Send this link to {email}</Alert.Title>
	<Alert.Description class="flex flex-col gap-2">
		<span>
			It works once and expires in 14 days. It won't be shown again, but you can make a new one.
		</span>
		<div class="flex w-full gap-2">
			<Input
				readonly
				value={url}
				class="font-mono text-xs"
				onfocus={(e: FocusEvent) => (e.currentTarget as HTMLInputElement).select()}
			/>
			<Button
				variant="outline"
				onclick={() =>
					void navigator.clipboard.writeText(url).then(() => toast.success('Link copied'))}
			>
				<Icon name="CopyIcon" />Copy
			</Button>
		</div>
	</Alert.Description>
</Alert.Root>
