/** A text field from a form submission; files and missing fields become ''. */
export function formText(form: FormData, key: string): string {
	const value = form.get(key);
	return typeof value === 'string' ? value : '';
}
