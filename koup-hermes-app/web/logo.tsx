import { useEffect, useRef, useState } from "react";
import { furOf, FUR_AT } from "./fur.ts";

/** Koup's logo: two chat bubbles with eyes. The space between them is cut out, so it fits on any background. */
const BACK = "M14 2h14a14 14 0 0 1 14 14v12a14 14 0 0 1-14 14h-25a3 3 0 0 1-3-3v-23a14 14 0 0 1 14-14z", FRONT = "M37 24h13a14 14 0 0 1 14 14v21a3 3 0 0 1-3 3h-24a14 14 0 0 1-14-14v-10a14 14 0 0 1 14-14z";
const EYES = [[8, 8, 6, 12], [20, 8, 6, 12], [33.75, 35, 6.5, 14], [46.75, 35, 6.5, 14]] as const;
const eye = ([x, y, w, h]: (typeof EYES)[number]) => <rect key={x} x={x} y={y} width={w} height={h} rx={w / 2} />;
// The fur is drawn in a field of 48 by 48, so the shapes are made smaller for it and the picture bigger again.
const small = (path: string) => path.replace(/[a-zA-Z][^a-zA-Z]*/g, (part) => part[0] + (part.slice(1).match(/-?[\d.]+/g) ?? []).map((one, i) => part[0] === "a" && (i === 3 || i === 4) ? one : Number(one) * .75).join(" "));
const FUR_BACK = `<path d="${small(BACK)}" data-cut="${small(FRONT)}"/>`, FUR_FRONT = `<path d="${small(FRONT)}"/>`, AT = FUR_AT / .75, WIDE = 64 - 2 * AT;
/** The bubbles have a short fur in the colours of this person. Until it is drawn, the flat shapes are shown. */
export function Logo({ className = "" }: { className?: string }) {
  const own = useRef<SVGSVGElement>(null), [fur, setFur] = useState<[string, string]>();
  useEffect(() => {
    let on = true; const colour = (name: string) => getComputedStyle(own.current!.querySelector(name)!).fill;
    void Promise.all([furOf.draw(FUR_BACK, colour(".lb"), 1.5), furOf.draw(FUR_FRONT, colour(".lf"), 1.5)]).then((made) => { if (on && made[0] && made[1]) setFur(made); });
    return () => { on = false; };
  }, []);
  const coat = (at: 0 | 1) => fur && <image href={fur[at]} x={AT} y={AT} width={WIDE} height={WIDE} />, flat = { visibility: fur ? "hidden" : undefined } as const;
  return <svg ref={own} className={`koup ${className}`} viewBox="0 0 64 64" aria-hidden="true">
    <mask id="koup-cut"><path d="M-9-9h82v82H-9z" fill="#fff" /><path d={FRONT} fill="#000" stroke="#000" strokeWidth="6" /></mask>
    <g className="l1"><g mask="url(#koup-cut)"><path className="lb" d={BACK} style={flat} /></g>{coat(0)}<g className="le">{EYES.slice(0, 2).map(eye)}</g></g><g className="l2"><path className="lf" d={FRONT} style={flat} />{coat(1)}<g className="le">{EYES.slice(2).map(eye)}</g></g></svg>;
}
/** The same logo for the browser tab, in the colours of this person. */
export const tabIcon = (front: string, back: string, eyes: string) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'><mask id='c'><path d='M0 0h64v64H0z' fill='#fff'/><path d='${FRONT}' stroke='#000' stroke-width='6'/></mask><path mask='url(#c)' d='${BACK}' fill='${back}'/><path d='${FRONT}' fill='${front}'/><g fill='${eyes}'>${EYES.map(([x, y, w, h]) => `<rect x='${x}' y='${y}' width='${w}' height='${h}' rx='${w / 2}'/>`).join("")}</g></svg>`)}`;

/** How full the bar is: fast to 80%, then slower and slower. Nobody knows how long it takes, so only Koup's answer fills it. */
const full = (time: number) => time < 1400 ? 80 * (1 - (1 - time / 1400) ** 3) : 80 + 16 * (1 - Math.exp((1400 - time) / 14_000));
/** Lies over the whole window while a new version of Koup starts. What was open stays below, also a message that is being written. */
export function Updating({ boot, onBack }: { /** The Koup that is going away. Another one has started when this changes. */ boot?: string; onBack: () => void }) {
  const [long, setLong] = useState(false), [done, setDone] = useState(false), bar = useRef<HTMLElement>(null);
  useEffect(() => {
    const start = Date.now(), timers: Timer[] = [];
    let frame = 0, over = false, same = 0;
    const draw = () => { if (over) return; if (bar.current) bar.current.style.width = `${full(Date.now() - start)}%`; frame = requestAnimationFrame(draw); };
    const look = async () => {
      const now = await fetch("/api/health", { cache: "no-store", signal: AbortSignal.timeout(5000) }).then(async (response) => response.ok ? (await response.json()).boot as string : null, () => null).catch(() => null);
      if (over) return;
      // The old Koup may still answer for a moment. If it goes on answering, it did not stop after all.
      if (now && (now !== boot || ++same > 8)) { over = true; if (bar.current) bar.current.style.width = "100%"; setDone(true); timers.push(setTimeout(onBack, 900)); return; }
      if (Date.now() - start > 60_000) setLong(true);
      timers.push(setTimeout(look, 1000));
    };
    draw(); timers.push(setTimeout(look, 700));
    return () => { over = true; cancelAnimationFrame(frame); timers.forEach(clearTimeout); };
  }, []);
  return <div className={`updating ${done ? "done" : ""}`} role="status"><Logo /><div className="ubar"><i ref={bar} /></div><h1>{done ? "Ready" : long ? "This is taking longer than usual" : "Updating"}</h1><p>{done ? "Welcome back." : long ? "Koup opens by itself when it is ready." : "One minute, please."}</p></div>;
}
