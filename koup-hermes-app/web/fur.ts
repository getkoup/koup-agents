/** Draws a shape as a soft, furry body. The result is a picture, so a list with many bots stays fast. */
const WIDE = 60, SIZE = 300, GRID = WIDE * 2, HAIRS = 9500;
/** Where the picture starts, in the field of 48 by 48 of a face. The fur is a little wider than the shape. */
export const FUR_AT = -(WIDE - 48) / 2;
type Spot = { inside: boolean; deep: number; x: number; y: number; z: number };
/** Fur needs its own tones: hue, saturation and lightness. The keys are the colours in face.tsx. */
const TONES: Record<string, [number, number, number]> = { "#55c078": [139, 46, 54], "#ee7a35": [22, 84, 56], "#3f83f0": [217, 84, 58], "#8b63f2": [257, 84, 66], "#e9b13a": [41, 80, 57], "#e84f94": [333, 76, 62], "#f4f4f4": [215, 12, 92], "#8d949b": [210, 7, 60] };

const canvas = (size: number) => { const made = document.createElement("canvas"); made.width = made.height = size; return made; };
const trace = (pen: CanvasRenderingContext2D, head: string) => {
  const path = head.match(/ d="([^"]+)"/)?.[1], shape = path ? new Path2D(path) : new Path2D();
  if (!path) { const [x, y, width, height, round] = ["x", "y", "width", "height", "rx"].map((key) => Number(head.match(new RegExp(` ${key}="([^"]+)"`))?.[1] ?? 0)) as [number, number, number, number, number]; shape.roundRect(x, y, width, height, round); }
  pen.fill(shape);
};
const bodies = new Map<string, (x: number, y: number) => Spot>();
/** How deep each point lies in the shape, and which way its fur points. */
function bodyOf(head: string) {
  const known = bodies.get(head); if (known) return known;
  const pen = canvas(GRID).getContext("2d", { willReadFrequently: true })!; pen.scale(2, 2); pen.translate(-FUR_AT, -FUR_AT); trace(pen, head);
  const dots = pen.getImageData(0, 0, GRID, GRID).data, inside = (x: number, y: number) => x >= 0 && y >= 0 && x < GRID && y < GRID && dots[(y * GRID + x) * 4 + 3]! > 127, edge: [number, number][] = [], deep = new Float32Array(GRID * GRID);
  for (let y = 0; y < GRID; y++) for (let x = 0; x < GRID; x++) if (inside(x, y) && !(inside(x - 1, y) && inside(x + 1, y) && inside(x, y - 1) && inside(x, y + 1))) edge.push([x, y]);
  let most = 0;
  for (let y = 0; y < GRID; y++) for (let x = 0; x < GRID; x++) if (inside(x, y)) { let near = Infinity; for (const [ex, ey] of edge) near = Math.min(near, (ex - x) ** 2 + (ey - y) ** 2); most = Math.max(most, deep[y * GRID + x] = Math.sqrt(near) / 2 + .3); }
  // A round body: high in the middle and falling to the edge, then smoothed.
  const high = deep.map((one) => Math.sqrt(Math.max(0, 1 - (1 - one / most) ** 2)) * most);
  for (let turn = 0; turn < 5; turn++) { const old = high.slice(); for (let y = 2; y < GRID - 2; y++) for (let x = 2; x < GRID - 2; x++) { let sum = 0; for (let dy = -2; dy < 3; dy++) for (let dx = -2; dx < 3; dx++) sum += old[(y + dy) * GRID + x + dx]!; high[y * GRID + x] = sum / 25; } }
  const place = (at: number) => Math.max(1, Math.min(GRID - 2, Math.round((at - FUR_AT) * 2)));
  const body = (x: number, y: number): Spot => { const at = place(y) * GRID + place(x), dx = high[at - 1]! - high[at + 1]!, dy = high[at - GRID]! - high[at + GRID]!, long = Math.hypot(dx, dy, .9); return { inside: deep[at]! > 0, deep: deep[at]!, x: dx / long, y: dy / long, z: .9 / long }; };
  bodies.set(head, body); return body;
}
/** The same "random" numbers each time, so a bot always looks the same. */
const dice = (seed: number) => () => { seed = Math.imul(seed ^ seed >>> 15, seed | 1); seed ^= seed + Math.imul(seed ^ seed >>> 7, seed | 61); return ((seed ^ seed >>> 14) >>> 0) / 4294967296; };

function picture(head: string, colour: string) {
  const made = canvas(SIZE), pen = made.getContext("2d")!, body = bodyOf(head), roll = dice(91), [hue, sat, light] = TONES[colour] ?? TONES["#55c078"]!;
  pen.scale(SIZE / WIDE, SIZE / WIDE); pen.translate(-FUR_AT, -FUR_AT); pen.lineCap = "round";
  const base = pen.createLinearGradient(12, 4, 32, 44); base.addColorStop(0, `hsl(${hue + 4} ${sat}% ${Math.min(96, light * 1.1)}%)`); base.addColorStop(1, `hsl(${hue - 6} ${sat}% ${light * .72}%)`); pen.fillStyle = base; trace(pen, head);
  const hairs: [number, number, Spot][] = [];
  while (hairs.length < HAIRS) { const x = roll() * 48, y = roll() * 48, spot = body(x, y); if (spot.inside) hairs.push([x, y, spot]); }
  for (const [x, y, spot] of hairs.sort((a, b) => a[2].deep - b[2].deep)) {
    const long = 2.5 * (.75 + roll() * .4), bend = (roll() - .5) * .3, toX = x + (spot.x * .85 + bend) * long, toY = y + (spot.y * .7 + .42) * long, shine = light * (.77 + (-spot.x * .32 - spot.y * .6 + spot.z * .55) * .36);
    pen.strokeStyle = `hsl(${hue - spot.y * 5} ${sat}% ${Math.min(98, shine + (roll() - .5) * 4.5)}% / ${spot.deep < 1.5 ? .5 : .6})`; pen.lineWidth = .13 + roll() * .15;
    pen.beginPath(); pen.moveTo(x, y); pen.quadraticCurveTo((x + toX) / 2 + spot.x * .35, (y + toY) / 2 - .25, toX, toY); pen.stroke();
  }
  return made.toDataURL();
}

const done = new Map<string, string>(), waiting = new Map<string, Promise<string>>();
let last: Promise<unknown> = Promise.resolve();
export const furOf = {
  ready: (head: string, colour: string) => done.get(head + colour) ?? "",
  /** Draws one at a time and lets the page breathe in between. */
  draw(head: string, colour: string) {
    const key = head + colour, old = waiting.get(key); if (old) return old;
    const next = last.then(() => new Promise<string>((ok) => setTimeout(() => { let made = ""; try { made = picture(head, colour); } catch { /* The flat shape stays. */ } done.set(key, made); ok(made); })));
    last = next; waiting.set(key, next); return next;
  },
};
