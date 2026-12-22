import { useLayoutEffect } from "react";

/** The two panels a person can make wider: the menu on the left and the artifact on the right. Each width is remembered on this device. */
const PANELS = { side: { key: "koup-side-2", box: ".side", label: "Change the width of the menu", min: 190 }, view: { key: "koup-view", box: ".view", label: "Change the width", min: 320 } } as const;
type Panel = keyof typeof PANELS;
/** What always stays free for the chat between them. */
const CHAT = 360;
const read = (panel: Panel) => { try { return Number(localStorage.getItem(PANELS[panel].key)) || 0; } catch { return 0; } };
const app = () => document.querySelector<HTMLElement>(".app");

/** Puts the remembered widths on the screen. They are set on the panels themselves and not through React, so nothing else is drawn again while dragging. */
export function fitPanels() {
  const box = app(), menu = box?.querySelector<HTMLElement>(".side"), open = box?.querySelector<HTMLElement>(".view");
  if (!box) return;
  const total = box.clientWidth, side = Math.min(read("side") || 280, Math.max(190, Math.round(total * 0.4))), view = read("view");
  if (menu) menu.style.width = `${side}px`;
  if (open) { open.style.width = view ? `${view}px` : ""; open.style.setProperty("--sw", `${side}px`); }
  // With a very wide artifact the menu makes room. The menu button brings it back. Smaller screens always do this.
  box.toggleAttribute("data-tight", Boolean(open && !open.classList.contains("full") && view && total > 1080 && total - Math.min(view, total - CHAT) - side < CHAT));
}

/** The edge of a panel. Drag it, or use the arrow keys. A double click puts it back. */
export function Grip({ panel }: { panel: Panel }) {
  const { key, box, label, min } = PANELS[panel], left = panel === "side";
  const real = (grip: Element) => Math.round(grip.closest(box)!.getBoundingClientRect().width);
  const most = () => Math.max(min, left ? Math.round(app()!.clientWidth * 0.4) : app()!.clientWidth - CHAT);
  const set = (width: number) => { try { if (width) localStorage.setItem(key, String(Math.round(Math.min(most(), Math.max(min, width))))); else localStorage.removeItem(key); } catch { /* private window */ } fitPanels(); };
  useLayoutEffect(fitPanels, []);
  let start = 0, from = 0, next = 0, frame = 0;
  const move = () => { frame = 0; set(next); };
  return <div className={`grip ${left ? "grip-r" : ""}`} role="separator" aria-orientation="vertical" aria-label={label} title="Drag to change the width. Double-click to put it back." tabIndex={0}
    onPointerDown={(event) => { event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); start = event.clientX; from = real(event.currentTarget); next = 0; document.body.classList.add("dragging"); }}
    onPointerMove={(event) => { if (!event.currentTarget.hasPointerCapture(event.pointerId) || (!next && Math.abs(event.clientX - start) < 3)) return; next = from + (event.clientX - start) * (left ? 1 : -1); frame ||= requestAnimationFrame(move); }}
    onLostPointerCapture={() => { if (frame) { cancelAnimationFrame(frame); move(); } document.body.classList.remove("dragging"); }} onDoubleClick={() => set(0)}
    onKeyDown={(event) => { const step = (event.key === "ArrowLeft" ? -40 : event.key === "ArrowRight" ? 40 : 0) * (left ? 1 : -1); if (step) { event.preventDefault(); set(real(event.currentTarget) + step); } }} />;
}
