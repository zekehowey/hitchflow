<script lang="ts">
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { ORDER_STATUS_LABEL, type OrderStatus } from '#lib/ecommerce.js';

	let { status }: { status: OrderStatus } = $props();

	const tone: Record<OrderStatus, string> = {
		pending: 'border-muted-foreground/30 text-muted-foreground',
		unfulfilled: 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300',
		fulfilled: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300',
		refunded: 'border-muted-foreground/30 text-muted-foreground',
		disputed: 'border-destructive/40 bg-destructive/10 text-destructive',
		'dispute-lost': 'border-destructive/40 bg-destructive/10 text-destructive'
	};
</script>

<Badge variant="outline" class="font-normal whitespace-nowrap {tone[status] ?? ''}">
	{ORDER_STATUS_LABEL[status] ?? status}
</Badge>
