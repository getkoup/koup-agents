import { useEffect, useRef, useState } from "react";

export type Mood = "idle" | "work" | "need" | "think" | "talk" | "happy" | "off";
export const COLOURS = [["#1f8a5c", "Green"], ["#e0732b", "Orange"], ["#3b74d8", "Blue"], ["#8a4fb0", "Purple"], ["#c9a21c", "Yellow"], ["#c94f6d", "Pink"]] as const;
/** For each head: the drawing, the place of the screen with the eyes (x, y, width, height, corner) and the extras on top. */
const HEADS: Record<string, { name: string; head: string; screen: [number, number, number, number, number]; extra: string }> = {
  round: { name: "Round", head: '<rect class="m" x="46" y="26" width="108" height="90" rx="44"/>', screen: [58, 44, 84, 54, 27], extra: '<path d="M42 78V66a58 52 0 0 1 116 0v12" fill="none" stroke="var(--d)" stroke-width="7"/><rect class="dk" x="33" y="62" width="17" height="33" rx="8"/><rect class="dk" x="150" y="62" width="17" height="33" rx="8"/><path d="M41 92q2 20 24 18" fill="none" stroke="var(--d)" stroke-width="4.5"/><circle class="lt lamp" cx="67" cy="110" r="5"/>' },
  box: { name: "Screen", head: '<rect class="m" x="38" y="30" width="124" height="84" rx="15"/>', screen: [49, 41, 102, 62, 8], extra: '<path d="M74 30L64 10M126 30l10-20" stroke="var(--d)" stroke-width="5" stroke-linecap="round"/><circle class="lt lamp" cx="64" cy="9" r="6.5"/><circle class="lt lamp" cx="136" cy="9" r="6.5"/><rect class="dk" x="30" y="58" width="9" height="28" rx="4"/><rect class="dk" x="161" y="58" width="9" height="28" rx="4"/>' },
  pill: { name: "Tall", head: '<rect class="m" x="56" y="20" width="88" height="96" rx="38"/>', screen: [65, 42, 70, 46, 22], extra: '<path d="M100 20V8" stroke="var(--d)" stroke-width="5"/><circle class="lt lamp" cx="100" cy="6" r="7.5"/><rect class="dk" x="70" y="96" width="60" height="7" rx="3.5"/>' },
  dome: { name: "Dome", head: '<path class="m" d="M42 108V78a58 56 0 0 1 116 0v30a8 8 0 0 1-8 8H50a8 8 0 0 1-8-8z"/>', screen: [54, 58, 92, 44, 13], extra: '<rect class="dk" x="84" y="13" width="32" height="13" rx="6"/><rect class="lt lamp" x="91" y="5" width="18" height="11" rx="5"/><path d="M62 47q14-18 38-19" fill="none" stroke="var(--l)" stroke-width="5" stroke-linecap="round"/>' },
  bean: { name: "Cat", head: '<path class="m" d="M50 108C32 88 38 34 78 30h44c40 4 46 58 28 78-5 9-95 9-100 0z"/>', screen: [57, 48, 86, 50, 24], extra: '<path class="dk" d="M44 70L48 12q2-5 7-2l36 24zM156 70l-4-58q-2-5-7-2l-36 24z"/>' },
};
export const colourOf = (face: string) => COLOURS[Number(face.split("-")[1])]?.[0] ?? COLOURS[0][0];
const drawing = (shape: string) => {
  const { head, screen: [x, y, w, h, r], extra } = HEADS[shape] ?? HEADS.round!, eye = y + h / 2 - 4, mouth = y + h - 13;
  return { eye, mouth, body: `<g class="bob"><g class="hd0">${head}<rect class="vz" x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}"/><g class="gaze"><g class="scan"><g class="eyes"><rect class="ey" x="76" y="${eye - 10}" width="13" height="20" rx="6.5"/><rect class="ey" x="111" y="${eye - 10}" width="13" height="20" rx="6.5"/></g><g class="hap"><path class="ln" d="M74 ${eye + 4}q8-13 16 0M110 ${eye + 4}q8-13 16 0"/></g><g class="zz"><path class="ln" d="M74 ${eye}h15M111 ${eye}h15"/></g><path class="ln mouth" d="M92 ${mouth}q8 6 16 0"/><rect class="ey talk" x="91" y="${mouth - 4}" width="18" height="10" rx="5"/></g></g>${extra}</g><g class="bang"><circle cx="156" cy="22" r="17" fill="var(--amber)"/><path d="M156 13v10M156 30v.5" stroke="var(--bg)" stroke-width="5" stroke-linecap="round"/></g></g>` };
};

// The eyes follow the mouse. One listener does this for all faces.
let frame = 0;
if (typeof window !== "undefined") window.addEventListener("pointermove", ({ clientX, clientY }) => { frame ||= requestAnimationFrame(() => { frame = 0; for (const face of document.querySelectorAll<SVGElement>(".rb")) {
  const box = face.getBoundingClientRect(), x = clientX - box.left - box.width / 2, y = clientY - box.top - box.height / 2, far = Math.hypot(x, y) || 1, pull = Math.min(1, far / 160);
  face.style.setProperty("--lx", `${(x / far * 6 * pull).toFixed(1)}px`); face.style.setProperty("--ly", `${(y / far * 5 * pull).toFixed(1)}px`);
} }); }, { passive: true });

export function Face({ face, mood = "idle" }: { face: string; mood?: Mood }) {
  const { eye, mouth, body } = drawing(face.split("-")[0]!);
  return <svg className={`rb s-${mood}`} viewBox="24 0 152 122" aria-hidden="true" style={{ "--c": colourOf(face), "--eyy": `${eye}px`, "--my": `${mouth}px` } as React.CSSProperties} dangerouslySetInnerHTML={{ __html: body }} />;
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
    <div className="f">Shape<div className="chips">{Object.entries(HEADS).map(([key, { name }]) => <button key={key} type="button" className={`chip ${shape === key ? "on" : ""}`} aria-pressed={shape === key} onClick={() => onChange(`${key}-${colour}`)}>{name}</button>)}</div></div></>;
}
