import { closeSync, constants, fstatSync, mkdirSync, openSync, readFileSync, readlinkSync, realpathSync, writeSync } from "node:fs";
import { basename, extname, join, sep } from "node:path";
import { config } from "./config.ts";
import type { User } from "./db.ts";
import { filesDir } from "./hermes.ts";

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
  const clean = basename(file.name).replace(/[^\p{L}\p{N}._ -]/gu, "_").replace(/^\.+/, "").slice(-100) || "file";
  const ext = extname(clean), name = `${clean.slice(0, clean.length - ext.length)}-${crypto.randomUUID().slice(0, 6)}${ext}`;
  const bytes = new Uint8Array(await file.arrayBuffer());
  const fd = openInside(user, join(folder, name), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL);
  try { writeSync(fd, bytes); } finally { closeSync(fd); }
  return `/workspace/uploads/${name}`;
}

const IMAGES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };
export function serveFile(user: User, path: string) {
  if (!path.startsWith("/workspace/") || path.split("/").includes("..")) return new Response("File not found", { status: 404 });
  try {
    const fd = openInside(user, join(filesDir(user), path.slice("/workspace/".length)), constants.O_RDONLY);
    try {
      const type = IMAGES[extname(path).toLowerCase()];
      return new Response(readFileSync(fd), { headers: {
        "Content-Type": type ?? "application/octet-stream", "Cache-Control": "private, no-cache", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox; default-src 'none'",
        "Content-Disposition": `${type ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(basename(path))}`,
      } });
    } finally { closeSync(fd); }
  } catch { return new Response("File not found", { status: 404 }); }
}
