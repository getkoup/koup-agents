// Used by the server and by the screens, so it has no imports.
const END = /\.[A-Za-z0-9]{1,8}$/;
/** A name with spaces is only sure when something marks where it ends: code marks or a link. */
const whole = (path: string) => END.test(path) && path.split("/workspace/").length === 2 && !END.test(path.split(/\s/)[0]!) && !/[\n<>|*]/.test(path);
const decode = (path: string) => { try { return decodeURIComponent(path); } catch { return path; } };
const MADE = /(?:\/[^\s`"'<>()[\]*|]*)?\/cache\/generated\/images\/([\w.-]+\.(?:png|jpe?g|webp|gif))/g;
/** The pictures Hermes made, by the path where Koup puts them for the person and the bot. */
export const madePictures = (text: string) => [...new Set([...text.matchAll(MADE)].map((hit) => `/workspace/images/${hit[1]}`))];
/** Hermes keeps pictures in a folder of its own. A text that names that folder names Koup's copy instead. */
export const withPictures = (text: string) => text.replace(MADE, "/workspace/images/$1");
/** The files a text names, in the order of the text. */
export function filesIn(text: string) {
  const found: { at: number; path: string }[] = [], add = (at: number, path: string) => found.push({ at, path });
  // What is taken here is blanked out, so the simple search does not find a part of it again.
  const rest = text.replace(/`(\/workspace\/[^`\n]*\s[^`\n]*)`|\]\(<?(\/workspace\/[^)>\n]*(?:\s|%)[^)>\n]*)>?\)/g, (all, code: string | undefined, link: string | undefined, at: number) => {
    const path = code ?? decode(link!.replace(/\s+"[^"]*"$/, ""));
    if (!(/\s/.test(path) ? whole(path) : END.test(path))) return all;
    add(at, path); return " ".repeat(all.length);
  });
  for (const hit of rest.matchAll(/\/workspace\/[^\s`"'<>()[\]*|]+\.[A-Za-z0-9]{1,8}(?![A-Za-z0-9/])/g)) add(hit.index, hit[0]);
  return [...new Set(found.sort((a, b) => a.at - b.at).map((item) => item.path))];
}
