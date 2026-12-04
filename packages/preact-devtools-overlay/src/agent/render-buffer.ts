/**
 * Pushes render log entries into the ring buffer, collapsing repeats: a
 * component rendering again for the same reasons becomes one entry with a
 * `repeat` count instead of hundreds of identical lines. A render loop then
 * can't evict the history that led to it.
 */
import type { RingBuffer } from "./ring-buffer.js";
import type { Change, RenderLogEntry } from "./render-types.js";

/** How far back (in buffered entries) a repeat may be merged into. */
const WINDOW = 50;
/** Renders with the same changes but new values merge only when this close (a loop, not typing). */
const FAST_MS = 100;
/** Collapsed renders remembered individually (as [seq, commit, time]). */
const MAX_OCCURRENCES = 1000;

function changeKeys(changes: Change[] | undefined, withValues: boolean): string {
	if (!changes) return "";
	return changes.map(c => (withValues ? `${c.key}=${safe(c.prev)}>${safe(c.next)}` : c.key)).join(",");
}

function safe(value: unknown): string {
	try {
		return JSON.stringify(value) ?? "undefined";
	} catch {
		return "?";
	}
}

function signature(e: RenderLogEntry, withValues: boolean): string {
	return [
		e.name,
		e.reasons.join("+"),
		changeKeys(e.signals, withValues),
		changeKeys(e.hooks, withValues),
		changeKeys(e.state, withValues),
		changeKeys(e.props, withValues),
		changeKeys(e.context, withValues),
		e.effects?.map(r => `${r.hook}${r.index}:${r.deps === "none" ? "none" : changeKeys(r.deps, withValues)}`).join(",") ?? "",
		e.cause ? `${e.cause.name}.${e.cause.effect}` : "",
		e.indexKey ?? "",
	].join("|");
}

interface Last {
	seq: number;
	exact: string;
	shape: string;
	commit: number;
	time: number;
}

export function createRenderSink(buffer: RingBuffer<RenderLogEntry>) {
	const last = new WeakMap<object, Last>();
	return (entry: RenderLogEntry) => {
		const component = entry.component?.deref();
		if (!component || entry.reason === "mount") {
			const seq = buffer.push(entry);
			if (component) {
				last.set(component, {
					seq,
					exact: signature(entry, true),
					shape: signature(entry, false),
					commit: entry.commit,
					time: entry.time,
				});
			}
			return;
		}
		const exact = signature(entry, true);
		const shape = signature(entry, false);
		const prev = last.get(component);
		let seq: number | null = null;
		if (prev && prev.shape === shape) {
			const same = prev.exact === exact;
			// Same changes with different values: merge only in quick
			// succession (a loop), so typing "a", "ab", "abc" stays readable.
			const quick = entry.commit - prev.commit <= 2 && entry.time - prev.time < FAST_MS;
			if (same || quick) {
				const next = prev.seq;
				let merged: RenderLogEntry | null = null;
				seq = buffer.bump(
					next,
					old => {
						const occurrences = old.occurrences ?? [prev.seq, old.commit, old.time];
						merged = {
							...entry,
							repeat: (old.repeat ?? 1) + 1,
							firstCommit: old.firstCommit ?? old.commit,
							firstTime: old.firstTime ?? old.time,
							...(old.valuesVary || !same ? { valuesVary: true } : {}),
							durationMs: Math.max(old.durationMs, entry.durationMs),
							occurrences,
						};
						return merged;
					},
					WINDOW,
				);
				if (seq !== null && merged) {
					const occurrences = (merged as RenderLogEntry).occurrences!;
					occurrences.push(seq, entry.commit, entry.time);
					if (occurrences.length > MAX_OCCURRENCES * 3) occurrences.splice(0, 3);
				}
			}
		}
		if (seq === null) seq = buffer.push(entry);
		last.set(component, { seq, exact, shape, commit: entry.commit, time: entry.time });
	};
}
