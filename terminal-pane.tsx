import { Button } from "@earendil-works/elanor-react";
import { ConfirmPopover, RowNote } from "@earendil-works/pi-roam/v1/web";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef, useState } from "react";
import type { PaneProps } from "./panes.tsx";
import type { TerminalAction, TerminalResult } from "./terminal-protocol.ts";

type Screen = Extract<TerminalResult, { kind: "screen" }>;
type State = "connecting" | "empty" | "unavailable" | "lost" | "running" | "ended";

// Pi allows CSSOM sheets but not inline <style>. Collect only the renderer’s own
// styles before mounting it, then follow its theme and cell-size updates.
function mount(tty: Terminal, element: HTMLElement) {
	const holder = document.createElement("div");
	holder.style.height = "100%";
	tty.open(holder);
	const styles = [...holder.querySelectorAll("style")];
	const sheet = new CSSStyleSheet();
	const update = () => sheet.replaceSync(styles.map((style) => style.textContent).join("\n"));
	const observer = new MutationObserver(update);
	for (const style of styles) {
		style.remove();
		observer.observe(style, { childList: true });
	}
	update();
	document.adoptedStyleSheets.push(sheet);
	element.append(holder);
	return () => {
		observer.disconnect();
		document.adoptedStyleSheets = document.adoptedStyleSheets.filter((current) => current !== sheet);
		tty.dispose();
		holder.remove();
	};
}

export function TerminalPane({ session, call, peer }: PaneProps) {
	const viewport = useRef<HTMLDivElement>(null);
	const [state, setState] = useState<State>("connecting");
	const [request, connect] = useState<{ kind: "attach" | "start" }>({ kind: "attach" });
	const [screen, setScreen] = useState<Screen>();

	useEffect(() => {
		const tty = new Terminal({
			cursorBlink: true, fontSize: 13, scrollback: 3000, disableStdin: true,
			fontFamily: 'ui-monospace, Menlo, monospace', theme: { background: "#151515" },
			linkHandler: { activate: () => {} },
		});
		const fit = new FitAddon();
		tty.loadAddon(fit);
		const element = viewport.current!;
		const dispose = mount(tty, element);
		let active = true;
		let busy = false;
		let timer: number | undefined;
		let id = "";
		let offset = 0;
		let input = "";
		let resize = false;
		const size = () => ({ cols: Math.min(tty.cols, 500), rows: Math.min(tty.rows, 200) });

		function schedule(delay: number) {
			if (!active || busy || !id) return;
			window.clearTimeout(timer);
			timer = window.setTimeout(() => {
				if (document.hidden) return;
				// Never replay input on a connection failure. The command might already have run.
				const chunk = input.slice(0, 16384);
				input = input.slice(chunk.length);
				const dimensions = resize ? size() : undefined;
				resize = false;
				void exchange({ kind: "sync", id, offset, input: chunk || undefined, size: dimensions });
			}, delay);
		}

		async function exchange(action: TerminalAction) {
			busy = true;
			const reply = await call({ op: "terminal", session, action }).catch(() => undefined);
			if (!active) return;
			if (reply?.kind !== "terminal") {
				setState("lost");
				return;
			}
			if (reply.result.kind !== "screen") {
				setState(reply.result.kind);
				return;
			}
			const result = reply.result;
			const initial = !id;
			if (initial || result.exit !== undefined) setScreen(result);
			if (result.from !== offset) {
				tty.reset();
				tty.writeln("[Earlier output no longer available]");
			}
			const bytes = Uint8Array.from(atob(result.data), (c) => c.charCodeAt(0));
			offset = result.from + bytes.length;
			if (bytes.length) await new Promise<void>((done) => tty.write(bytes, done));
			if (!active) return;
			if (result.exit !== undefined) {
				tty.options.disableStdin = true;
				setState("ended");
				return;
			}
			if (initial) {
				id = result.id;
				tty.options.disableStdin = false;
				// Replaying output on reattach must not send old terminal query replies back to the program.
				tty.onData((data) => {
					input += data;
					schedule(10);
				});
				resize = true;
				setState("running");
				requestAnimationFrame(() => { if (active) tty.focus(); });
			}
			busy = false;
			schedule(input || resize ? 0 : bytes.length || (action.kind === "sync" && action.input) ? 70 : 450);
		}

		const resume = () => { if (!document.hidden) schedule(0); };
		const observer = new ResizeObserver(() => fit.fit());
		observer.observe(element);
		fit.fit();
		tty.onResize(() => { resize = true; schedule(50); });
		document.addEventListener("visibilitychange", resume);
		setState("connecting");
		setScreen(undefined);
		void exchange(request.kind === "start" ? { kind: "start", size: size() } : { kind: "attach" });
		return () => {
			active = false;
			window.clearTimeout(timer);
			document.removeEventListener("visibilitychange", resume);
			observer.disconnect();
			dispose();
		};
	}, [session, call, request]);

	const open = state === "running" || state === "ended";
	return <>
		<div style={{ padding: 8, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
			<RowNote>{state === "empty" ? `Run a shell in this session on ${peer.name}.`
				: state === "lost" ? "Connection interrupted. Check the shell before resending input."
				: state === "unavailable" ? "This machine cannot open a terminal here."
				: state === "connecting" ? "Connecting…"
				: state === "ended" ? `Exited (${screen?.exit})` : `Shell · ${peer.name}`}</RowNote>
			{state === "empty" && <Button onClick={() => connect({ kind: "start" })}>Start terminal</Button>}
			{(state === "lost" || state === "unavailable") && <Button onClick={() => connect({ kind: "attach" })}>Reconnect</Button>}
			{screen && open && <ConfirmPopover trigger={<Button hierarchy="secondary">End terminal</Button>}
				title="End this terminal?" text="This closes the shell and stops its running job." act="End shell"
				onConfirm={async () => {
					const reply = await call({ op: "terminal", session, action: { kind: "close", id: screen.id } });
					if (reply.kind === "terminal") connect({ kind: "attach" });
					else setState("lost");
				}} />}
		</div>
		<div ref={viewport} data-remote-terminal="" style={{
			flex: 1, minHeight: 0, overflow: "hidden", background: "#151515", padding: 6, visibility: open ? "visible" : "hidden",
		}} />
	</>;
}
