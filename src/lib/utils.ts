export { cn } from 'cn';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type WithoutChild<T> = T extends { child?: any } ? Omit<T, 'child'> : T;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type WithoutChildren<T> = T extends { children?: any } ? Omit<T, 'children'> : T;
export type WithoutChildrenOrChild<T> = WithoutChildren<WithoutChild<T>>;
// Unconstrained `U`: under TypeScript 6 DOM types HTMLSelectElement no longer satisfies `extends HTMLElement`.
export type WithElementRef<T, U = HTMLElement> = T & { ref?: U | null };

/** The value of the input, select or textarea an event came from. */
export const eventValue = (event: Event) =>
	(event.currentTarget as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement).value;
