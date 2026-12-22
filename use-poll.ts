import { useCallback, useEffect, useState } from "react";

// A fresh read on reconnect or return to the page. A late answer from the previous visit can't replace it.
export function usePoll(enabled: boolean, read: (current: () => boolean) => Promise<void>, delay: number) {
	const [revision, setRevision] = useState(0);
	const refresh = useCallback(() => setRevision((value) => value + 1), []);
	useEffect(() => {
		if (!enabled) return;
		let active = true;
		let timer: number;
		async function poll() {
			if (document.hidden) return;
			await read(() => active);
			if (active) timer = window.setTimeout(poll, delay);
		}
		void poll();
		document.addEventListener("visibilitychange", refresh);
		return () => {
			active = false;
			window.clearTimeout(timer);
			document.removeEventListener("visibilitychange", refresh);
		};
	}, [enabled, read, delay, revision, refresh]);
	return refresh;
}
