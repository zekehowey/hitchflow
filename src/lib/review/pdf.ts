// PDF.js, loaded only when a PDF is opened in a review (it is large). Pages render to canvases.
import type { PDFDocumentProxy } from 'pdfjs-dist';

let lib: Promise<typeof import('pdfjs-dist')> | undefined;

function pdfjs() {
	return (lib ??= Promise.all([
		import('pdfjs-dist'),
		import('pdfjs-dist/build/pdf.worker.min.mjs?url')
	]).then(([m, worker]) => {
		m.GlobalWorkerOptions.workerSrc = worker.default;
		return m;
	}));
}

/** Opens a PDF (static rendering only: no XFA forms). */
export async function openPdf(url: string): Promise<PDFDocumentProxy> {
	const m = await pdfjs();
	return m.getDocument({ url, enableXfa: false }).promise;
}

export type { PDFDocumentProxy };
