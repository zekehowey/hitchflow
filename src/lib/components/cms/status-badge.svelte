<script lang="ts">
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { STATUS_LABELS, type ItemStatus } from '#lib/cms/types.js';
	import { cn } from '#lib/utils.js';

	let { status, class: className }: { status: ItemStatus; class?: string } = $props();

	const dot: Record<ItemStatus, string> = {
		published: 'bg-emerald-500',
		changes: 'bg-amber-500',
		draft: 'bg-muted-foreground/50',
		queued: 'bg-sky-500',
		archived: 'bg-muted-foreground/30'
	};
</script>

<Badge variant="outline" class={cn('gap-1.5 font-normal', className)}>
	<span class={cn('size-1.5 rounded-full', dot[status])} aria-hidden="true"></span>
	{STATUS_LABELS[status]}
</Badge>
