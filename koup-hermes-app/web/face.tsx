import { useEffect, useRef, useState } from "react";
import { furOf, FUR_AT } from "./fur.ts";

export type Mood = "idle" | "work" | "need" | "think" | "talk" | "happy" | "off";
export const COLOURS = [["#55c078", "Green"], ["#ee7a35", "Orange"], ["#3f83f0", "Blue"], ["#8b63f2", "Purple"], ["#e9b13a", "Yellow"], ["#e84f94", "Pink"], ["#f4f4f4", "White"], ["#8d949b", "Grey"]] as const;
/** Koup's own simple characters, drawn with fur by fur.ts. The names of the shapes are older than the drawings, so looks people already picked stay valid. */
const HEADS: Record<string, { name: string; head: string }> = {
  round: { name: "Pebble", head: '<path d="M24 5c12 0 19 7 19 18S36 43 23 43 5 35 5 24 12 5 24 5z"/>' },
  box: { name: "Soft", head: '<rect x="6" y="6" width="36" height="36" rx="13"/>' },
  pill: { name: "Bean", head: '<rect x="3" y="10" width="42" height="29" rx="14.5"/>' },
  dome: { name: "Peak", head: '<path d="M24 4c5 0 7 5 11 12s9 12 9 17-5 10-20 10S4 38 4 33s5-10 9-17S19 4 24 4z"/>' },
  bean: { name: "Clover", head: '<path d="M16 5a11 11 0 0 1 8 3.500A11 11 0 0 1 39.500 24 11 11 0 0 1 24 39.500 11 11 0 0 1 8.500 24 11 11 0 0 1 16 5z"/>' },
};
export const colourOf = (face: string) => COLOURS[Number(face.split("-")[1])]?.[0] ?? COLOURS[0][0];
const shapeOf = (face: string) => HEADS[face.split("-")[0]!] ?? HEADS.round!;
const drawing = (shape: string, fur: string) => {
  const y = shape === "dome" ? 24 : 20.5, eye = (x: number) => `<ellipse cx="${x}" cy="${y}" rx="2.8" ry="4.1"/><circle class="gl" cx="${x - .8}" cy="${y - 1.6}" r=".95"/>`;
  return `<g class="bob"><g class="hd0">${fur ? `<image href="${fur}" x="${FUR_AT}" y="${FUR_AT}" width="${48 - 2 * FUR_AT}" height="${48 - 2 * FUR_AT}"/>` : `<g class="m">${(HEADS[shape] ?? HEADS.round!).head}</g>`}<g class="gaze"><g class="scan"><g class="eyes">${eye(19.5)}${eye(29.5)}</g><g class="hap"><path class="ln" d="M16.5 ${y + 1}q3-5 6 0M26.5 ${y + 1}q3-5 6 0"/></g><g class="zz"><path class="ln" d="M17 ${y}h5M27 ${y}h5"/></g><ellipse class="talk" cx="24.5" cy="${y + 9}" rx="3" ry="2.4"/></g></g></g><g class="bang"><circle cx="41" cy="8" r="6.5" fill="var(--amber)"/><path d="M41 4.5v4M41 11.3v.2" stroke="#141414" stroke-width="2" stroke-linecap="round"/></g></g>`;
};
/** The picture of the fur. It is drawn once for each shape and colour, one after the other, and until then the flat shape is shown. */
function useFur(face: string) {
  const colour = colourOf(face), head = shapeOf(face).head, [made, setMade] = useState(() => furOf.ready(head, colour));
  useEffect(() => { let on = true; const ready = furOf.ready(head, colour); setMade(ready); if (!ready) void furOf.draw(head, colour).then((picture) => { if (on) setMade(picture); }); return () => { on = false; }; }, [head, colour]);
  return made;
}

// The eyes follow the mouse and the body leans to it. One listener does this for all faces.
let frame = 0;
if (typeof window !== "undefined") window.addEventListener("pointermove", ({ clientX, clientY }) => { frame ||= requestAnimationFrame(() => { frame = 0; for (const face of document.querySelectorAll<SVGElement>(".rb")) {
  const box = face.getBoundingClientRect(), x = clientX - box.left - box.width / 2, y = clientY - box.top - box.height / 2, far = Math.hypot(x, y) || 1, pull = Math.min(1, far / 160);
  face.style.setProperty("--lx", (x / far * pull).toFixed(2)); face.style.setProperty("--ly", (y / far * pull).toFixed(2));
} }); }, { passive: true });

export function Face({ face, mood = "idle" }: { face: string; mood?: Mood }) {
  const fur = useFur(face);
  return <svg className={`rb s-${mood}`} viewBox="0 0 48 48" aria-hidden="true" style={{ "--c": colourOf(face) } as React.CSSProperties} dangerouslySetInnerHTML={{ __html: drawing(face.split("-")[0]!, fur) }} />;
}
/** A bigger face on its own colour that hops when it is clicked, or when its look changes. */
export function Hello({ face, mood = "idle", name }: { face: string; mood?: Mood; name: string }) {
  const [happy, setHappy] = useState(false), first = useRef(true);
  useEffect(() => { if (first.current) first.current = false; else if (mood !== "off") setHappy(true); }, [face]);
  useEffect(() => { if (!happy) return; const timer = setTimeout(() => setHappy(false), 1100); return () => clearTimeout(timer); }, [happy]);
  return <button type="button" className="stand" style={{ "--c": colourOf(face) } as React.CSSProperties} aria-label={`Say hello to ${name}`} onClick={() => mood !== "off" && setHappy(true)}><Face face={face} mood={happy ? "happy" : mood} /></button>;
}
export function LookPick({ face, onChange }: { face: string; onChange: (face: string) => void }) {
  const [shape, colour] = face.split("-") as [string, string];
  return <><div className="f">Colour<div className="chips">{COLOURS.map(([paint, name], i) => <button key={name} type="button" className={`paint ${colour === String(i) ? "on" : ""}`} style={{ background: paint }} aria-label={name} title={name} aria-pressed={colour === String(i)} onClick={() => onChange(`${shape}-${i}`)} />)}</div></div>
    <div className="f">Shape<div className="chips">{Object.entries(HEADS).map(([key, { name }]) => <button key={key} type="button" className={`shape ${shape === key ? "on" : ""}`} aria-label={name} title={name} aria-pressed={shape === key} onClick={() => onChange(`${key}-${colour}`)}><Face face={`${key}-${colour}`} mood="off" /></button>)}</div></div></>;
}
