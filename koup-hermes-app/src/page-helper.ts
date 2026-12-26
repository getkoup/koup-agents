/** Runs inside every artifact page. It keeps what the person types and gives the page the small `koup` functions. */
function helper(saved: Record<string, unknown>, was: Record<string, unknown>, items: { item: string; status: string; person: string; at: number }[]) {
  const orig: Record<string, unknown> = {}, same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const post = (message: object) => { if (parent !== window) parent.postMessage(message, "*"); };
  // Only what changed since the last time is sent, so two people who type at the same time do not undo each other.
  const copy = (value: Record<string, unknown>) => JSON.parse(JSON.stringify(value)) as Record<string, unknown>, touched = new Map<string, number>();
  let base = { saved: copy(saved), was: copy(was) }, applying = false;
  const save = () => {
    const set: Record<string, unknown> = {}, before: Record<string, unknown> = {}, drop = Object.keys(base.saved).filter((key) => !(key in saved));
    for (const key of Object.keys(saved)) if (!(key in base.saved) || !same(saved[key], base.saved[key]) || !same(was[key], base.was[key])) { set[key] = saved[key]; if (key in was) before[key] = was[key]; }
    base = { saved: copy(saved), was: copy(was) };
    // What the page works out from someone else's entry was already saved by them.
    if (applying) return;
    for (const key of [...Object.keys(set), ...drop]) touched.set(key, Date.now());
    if (drop.length || Object.keys(set).length) post({ koup: "save", set, was: before, drop });
  };
  const send = (koup: string, text: unknown, data: unknown) => { if (navigator.userActivation?.isActive !== false) post({ koup, text: String(text), data }); };
  const isField = (item: any) => item.matches?.("input,select,textarea");
  const keyOf = (item: any): string => isField(item) ? /^(password|file|submit|button|hidden|reset|image)$/.test(item.type) ? "" : item.type === "radio" ? item.name : item.id || item.name : item.isContentEditable ? item.id : "";
  const read = (item: any): unknown => !isField(item) ? item.textContent : item.type === "checkbox" ? item.checked : item.type === "radio" ? document.querySelector<HTMLInputElement>(`input[type=radio][name="${CSS.escape(item.name)}"]:checked`)?.value ?? "" : item.multiple && item.options ? [...item.selectedOptions].map((option: any) => option.value) : item.value;
  const write = (item: any, value: any) => {
    if (!isField(item)) item.textContent = value;
    else if (item.type === "checkbox") item.checked = Boolean(value);
    else if (item.type === "radio") item.checked = item.value === value;
    else if (item.multiple && item.options) for (const option of item.options) option.selected = value.includes?.(option.value);
    else item.value = value;
  };
  const allFields = () => [...document.querySelectorAll("input,select,textarea,[contenteditable]")].filter((item) => keyOf(item));
  const restore = () => {
    const fields = allFields();
    for (const item of fields) orig[keyOf(item)] = read(item);
    // When the agent has changed a number itself since then, the agent's newer number is the right one.
    for (const key of Object.keys(saved)) if (key in was && key in orig && !same(was[key], orig[key])) { delete saved[key]; delete was[key]; }
    for (const item of fields) {
      const key = keyOf(item);
      if (!(key in saved) || same(read(item), saved[key])) continue;
      write(item, saved[key]);
      for (const name of ["input", "change"]) item.dispatchEvent(new Event(name, { bubbles: true }));
    }
  };
  /** Someone else typed. What this person types right now stays, and is looked at again a moment later. */
  const others = (theirs: Record<string, unknown>, theirWas: Record<string, unknown>) => {
    const fields = allFields(), busy = (key: string) => Date.now() - (touched.get(key) ?? 0) < 1500, plain: string[] = [];
    let later = false;
    applying = true;
    try {
      for (const key of new Set([...Object.keys(theirs), ...Object.keys(saved)])) {
        const there = key in theirs && !(key in theirWas && key in orig && !same(theirWas[key], orig[key]));
        if (there ? key in saved && same(saved[key], theirs[key]) : !(key in saved)) continue;
        if (busy(key)) { later = true; continue; }
        if (there) { saved[key] = theirs[key]; if (key in theirWas) was[key] = theirWas[key]; else delete was[key]; } else { delete saved[key]; delete was[key]; }
        const mine = fields.filter((item) => keyOf(item) === key), value = there ? theirs[key] : orig[key];
        if (!mine.length) plain.push(key);
        for (const item of mine) if (!same(read(item), value) && value !== undefined) { write(item, value); for (const name of ["input", "change"]) item.dispatchEvent(new Event(name, { bubbles: true })); }
      }
      if (plain.length && draws.length) for (const draw of draws) draw(koup.data);
    } catch (error) { console.error(error); }
    base = { saved: copy(saved), was: copy(was) };
    applying = false;
    // A page that shows such an entry in its own way only knows it after loading again.
    if (plain.length && !draws.length) post({ koup: "stale" });
    if (later) setTimeout(() => post({ koup: "again" }), 1600);
  };
  // After the page's own scripts, so its first numbers are in place and its listeners hear the change.
  addEventListener("DOMContentLoaded", () => setTimeout(restore));

  // confirm(), alert() and prompt() of the browser look strange inside Koup, so the page gets Koup's own window.
  // These functions have to answer at once. So the click stops here, and it is done again with the answer.
  const own = { confirm: window.confirm.bind(window), prompt: window.prompt.bind(window) }, stop = {};
  type Click = { target: EventTarget; event: Event; answers: Map<string, unknown> };
  let click: Click | null = null, again: Map<string, unknown> | null = null;
  addEventListener("click", (event) => { const now = click = { target: event.target!, event, answers: again ?? new Map() }; setTimeout(() => { if (click === now) click = null; }); }, true);
  for (const name of ["error", "unhandledrejection"]) addEventListener(name, (event: any) => { if ((event.error ?? event.reason) === stop) { event.preventDefault(); event.stopImmediatePropagation(); } }, true);
  const ask = (text: string, field: string | null, sure: boolean, done: (answer: any) => void) => {
    const host = document.createElement("div"), root = host.attachShadow({ mode: "open" });
    root.innerHTML = `<style>dialog{border:1px solid var(--line);border-radius:18px;background:var(--bg);color:var(--fg);padding:18px 22px 20px;width:min(430px,calc(100vw - 28px));box-sizing:border-box;box-shadow:0 10px 32px #0003;font:14.5px/1.5 Inter,ui-sans-serif,system-ui,"Segoe UI",sans-serif}dialog::backdrop{background:#0007}p{margin:0;white-space:pre-wrap;overflow-wrap:anywhere;font-weight:500;font-size:15.5px}input{box-sizing:border-box;width:100%;height:40px;margin-top:12px;padding:0 12px;border:1px solid var(--line);border-radius:10px;background:var(--bg);color:inherit;font:inherit}div{display:flex;justify-content:flex-end;gap:8px;margin-top:18px}button{height:34px;padding:0 14px;border-radius:9px;border:1px solid var(--line);background:none;color:inherit;font:inherit;font-size:13.5px;font-weight:500;cursor:pointer}button:last-child{background:var(--acc);border-color:var(--acc);color:var(--accfg)}:focus-visible{outline:2px solid var(--acc);outline-offset:1px}</style><dialog><form method="dialog"><p></p><input><div><button type="button">Cancel</button><button>OK</button></div></form></dialog>`;
    const box = root.querySelector("dialog")!, input = root.querySelector("input")!, [no, yes] = root.querySelectorAll("button");
    root.querySelector("p")!.textContent = text;
    if (field === null) input.remove(); else input.value = field;
    if (!sure) no!.remove();
    let answer: unknown = field === null ? false : null;
    host.addEventListener("click", (event) => event.stopPropagation());
    no!.addEventListener("click", () => box.close());
    root.querySelector("form")!.addEventListener("submit", () => { answer = field === null ? true : input.value; });
    box.addEventListener("close", () => { host.remove(); setTimeout(() => done(answer)); });
    document.body.append(host); box.showModal(); (field === null ? yes! : input).focus(); input.select();
  };
  const wait = (key: string, text: string, field: string | null, native: () => unknown) => {
    if (!click) return native();
    const { target, event, answers } = click;
    if (answers.has(key)) return answers.get(key);
    event.preventDefault(); event.stopImmediatePropagation();
    ask(text, field, true, (answer) => { again = new Map(answers).set(key, answer); try { target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, composed: true })); } finally { again = null; } });
    throw stop;
  };
  window.confirm = (text = "") => Boolean(wait(`confirm ${text}`, String(text), null, () => own.confirm(text)));
  window.prompt = (text = "", field = "") => wait(`prompt ${text}`, String(text), String(field), () => own.prompt(text, field)) as string | null;
  window.alert = (text = "") => ask(String(text), null, false, () => {});

  // How far each suggestion is. Koup knows it, so the page only says where it goes.
  const WORDS: Record<string, string> = { progress: "In progress", done: "Done", declined: "Declined", failed: "Did not work", unsure: "Please check" };
  const fill = () => { for (const box of document.querySelectorAll<HTMLElement>("[data-koup-status]")) {
    const now = items.find((one) => one.item === box.dataset.koupStatus), text = now ? `${WORDS[now.status] ?? now.status} by ${now.person}, ${new Date(now.at).toLocaleString([], { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}` : "Open";
    if (box.textContent !== text) box.textContent = text;
    if (box.dataset.state !== (now?.status ?? "open")) box.dataset.state = now?.status ?? "open";
  } };
  addEventListener("DOMContentLoaded", () => { fill(); new MutationObserver(fill).observe(document.body, { childList: true, subtree: true }); });

  // New numbers arrive while the page is open. A page that gave Koup its draw function shows them without loading again.
  const draws: ((data: unknown) => void)[] = [];
  const block = () => document.querySelector('script#data[type="application/json"]');
  const parsed = () => { try { return JSON.parse(block()?.textContent ?? "null"); } catch { return null; } };
  addEventListener("message", ({ source, data: said }) => {
    if (source !== parent || !said?.koup) return;
    if (said.koup === "items") { items = said.items; fill(); }
    if (said.koup === "saved") others(said.saved, said.was);
    if (said.koup === "place") { const go = () => scrollTo(said.x, said.y); go(); setTimeout(go, 150); }
    if (said.koup !== "data" || !block() || !draws.length) return;
    const [x, y] = [scrollX, scrollY];
    block()!.textContent = JSON.stringify(said.data); koup.data = said.data;
    // As after a fresh load: the page starts from its own numbers, then what the person typed comes back.
    for (const item of allFields()) { const key = keyOf(item); if (key in saved && key in orig) write(item, orig[key]); }
    try { for (const draw of draws) draw(said.data); } catch (error) { console.error(error); return; }
    restore(); scrollTo(x, y);
    post({ koup: "shown", n: said.n });
  });
  let scrolling = 0;
  addEventListener("scroll", () => { clearTimeout(scrolling); scrolling = setTimeout(() => post({ koup: "place", x: scrollX, y: scrollY }), 120) as unknown as number; }, { passive: true });
  addEventListener("focusin", ({ target }) => { const key = keyOf(target); if (key && !(key in orig)) orig[key] = read(target); }, true);
  const typed = (event: Event) => {
    const key = keyOf(event.target);
    if (!event.isTrusted || !key) return;
    const value = read(event.target);
    if (key in orig && same(value, orig[key])) { delete saved[key]; delete was[key]; } else { saved[key] = value; if (key in orig) was[key] = orig[key]; }
    save();
  };
  addEventListener("input", typed, true); addEventListener("change", typed, true);
  const koup = (window as any).koup = {
    saved,
    data: null as unknown,
    onData(draw: (data: unknown) => void) { const start = () => { draws.push(draw); draw(koup.data = parsed()); }; if (block() || document.readyState !== "loading") start(); else addEventListener("DOMContentLoaded", start, { once: true }); },
    save(values: Record<string, unknown>) { for (const [key, value] of Object.entries(values)) if (value == null) { delete saved[key]; delete was[key]; } else saved[key] = value; save(); },
    ask: (text: unknown, data?: unknown) => send("ask", text, data),
    tell: (text: unknown, data?: unknown) => send("tell", text, data),
  };
}
const inScript = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c");
export const pageHelper = (saved: object, was: object, items: object[] = []) => `<script>(${helper.toString()})(${inScript(saved)},${inScript(was)},${inScript(items)})</script>`;
