/**
 * Shared singleton IntersectionObserver factory for lazy thumbnails (batch strips, GIF frames).
 * Avoids creating one IntersectionObserver per item.
 */
const observers = new Map<string, { observer: IntersectionObserver; callbacks: WeakMap<Element, () => void> }>();

export function observeVisible(element: Element, onVisible: () => void, rootMargin = '200px'): () => void {
	let entry = observers.get(rootMargin);
	if (!entry) {
		const callbacks = new WeakMap<Element, () => void>();
		const observer = new IntersectionObserver(
			(records) => {
				for (const record of records) {
					if (!record.isIntersecting) continue;
					const cb = callbacks.get(record.target);
					if (!cb) continue;
					observer.unobserve(record.target);
					callbacks.delete(record.target);
					cb();
				}
			},
			{ rootMargin },
		);
		entry = { observer, callbacks };
		observers.set(rootMargin, entry);
	}
	entry.callbacks.set(element, onVisible);
	entry.observer.observe(element);
	return () => {
		entry.observer.unobserve(element);
		entry.callbacks.delete(element);
	};
}
