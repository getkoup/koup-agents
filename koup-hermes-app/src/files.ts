import { closeSync, constants, existsSync, fstatSync, ftruncateSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync, statSync, unlinkSync, writeSync } from "node:fs";
import { basename, extname, join, sep } from "node:path";
import { config } from "./config.ts";
import type { User } from "./db.ts";
import { filesDir, profileDir } from "./hermes.ts";

/** Opens a file and then checks where it really is, so a link made by an agent cannot lead out of the person's folder. */
function openInside(user: User, path: string, flags: number) {
  const root = realpathSync(filesDir(user));
  const fd = openSync(path, flags | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
  const real = readlinkSync(`/proc/self/fd/${fd}`);
  if (!real.startsWith(root + sep) || !fstatSync(fd).isFile()) { closeSync(fd); throw new Error("File not found"); }
  return fd;
}

export async function saveUpload(user: User, file: File) {
  if (file.size > config.maxUploadBytes) throw new Error("Files can be up to 25 MB.");
  const folder = join(filesDir(user), "uploads");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (realpathSync(folder) !== join(realpathSync(filesDir(user)), "uploads")) throw new Error("The uploads folder is not usable.");
  const clean = basename(file.name).replace(/\s+/g, "-").replace(/[^\p{L}\p{N}._-]/gu, "_").replace(/^\.+/, "").slice(-100) || "file";
  const ext = extname(clean), name = `${clean.slice(0, clean.length - ext.length)}-${crypto.randomUUID().slice(0, 6)}${ext}`;
  const bytes = new Uint8Array(await file.arrayBuffer());
  const fd = openInside(user, join(folder, name), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL);
  try { writeSync(fd, bytes); } finally { closeSync(fd); }
  return `/workspace/uploads/${name}`;
}

const inWorkspace = (path: string) => path.startsWith("/workspace/") && !path.split("/").includes("..");
/** Reads a file the agent made. */
export function readWorkspace(user: User, path: string) {
  if (!inWorkspace(path)) throw new Error("The file must be in /workspace.");
  let fd: number;
  try { fd = openInside(user, join(filesDir(user), path.slice("/workspace/".length)), constants.O_RDONLY); } catch { throw new Error(`There is no file at ${path}.`); }
  try { if (fstatSync(fd).size > config.maxUploadBytes) throw new Error("The file is over 25 MB."); return readFileSync(fd); } finally { closeSync(fd); }
}
/** Saves a file where the agent can change it. */
export function writeWorkspace(user: User, folderName: string, name: string, body: Uint8Array) {
  const folder = join(filesDir(user), folderName);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (realpathSync(folder) !== join(realpathSync(filesDir(user)), folderName)) throw new Error(`The ${folderName} folder is not usable.`);
  const fd = openInside(user, join(folder, name), constants.O_WRONLY | constants.O_CREAT);
  try { ftruncateSync(fd, 0); writeSync(fd, body); } finally { closeSync(fd); }
  return `/workspace/${folderName}/${name}`;
}

/** Copies the pictures Hermes made a moment ago to where the person and the bot can use them. The bot cannot write in the folder of Hermes. */
export function keepPictures(user: User) {
  const from = join(profileDir(user), "cache/generated/images");
  let names: string[];
  try { names = readdirSync(from); } catch { return; }
  for (const name of names) try {
    const file = join(from, name), made = statSync(file);
    if (!/^[\w.-]+\.(png|jpe?g|webp|gif)$/i.test(name) || Date.now() - made.mtimeMs > 3_600_000 || existsSync(join(filesDir(user), "images", name))) continue;
    writeWorkspace(user, "images", name, readFileSync(file));
  } catch (error) { console.error(`picture of ${user.profile}: ${(error as Error).message}`); }
}

/** Deletes old pictures from one folder. It works on the opened folder, so a link made by an agent cannot lead it elsewhere. */
export function deleteOld(user: User, folderName: string, age: number) {
  let fd: number;
  try { fd = openSync(join(filesDir(user), folderName), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW); } catch { return; }
  try {
    const folder = `/proc/self/fd/${fd}`;
    if (readlinkSync(folder) !== join(realpathSync(filesDir(user)), folderName)) return;
    for (const name of readdirSync(folder)) if (name.endsWith(".png") && Date.now() - statSync(`${folder}/${name}`).mtimeMs > age) unlinkSync(`${folder}/${name}`);
  } finally { closeSync(fd); }
}

const TYPES: Record<string, string> = { ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };
export function serveFile(user: User, path: string, range: string | null = null) {
  if (!inWorkspace(path)) return new Response("File not found", { status: 404 });
  try {
    const fd = openInside(user, join(filesDir(user), path.slice("/workspace/".length)), constants.O_RDONLY);
    try {
      const type = TYPES[extname(path).toLowerCase()];
      const body = readFileSync(fd), asked = type?.startsWith("video/") ? range?.match(/^bytes=(\d+)-(\d*)$/) : null;
      // Phones only play a video when they can ask for parts of it.
      const from = asked ? Number(asked[1]) : 0, to = asked ? Math.min(asked[2] ? Number(asked[2]) : body.length - 1, body.length - 1) : body.length - 1;
      if (asked && from > to) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${body.length}` } });
      return new Response(asked ? body.subarray(from, to + 1) : body, { status: asked ? 206 : 200, headers: {
        ...(type?.startsWith("video/") ? { "Accept-Ranges": "bytes" } : {}), ...(asked ? { "Content-Range": `bytes ${from}-${to}/${body.length}` } : {}),
        "Content-Type": type ?? "application/octet-stream", "Cache-Control": "private, no-cache", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox; default-src 'none'; media-src 'self'",
        "Content-Disposition": `${type ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(basename(path))}`,
      } });
    } finally { closeSync(fd); }
  } catch { return new Response("File not found", { status: 404 }); }
}
