import { homedir } from "node:os";
import { join } from "node:path";

const root = process.env.KOUP_HERMES_ROOT ?? join(homedir(), ".local/share/koup-hermes");

export const config = {
  port: Number(process.env.KOUP_PORT ?? 4500),
  /** 0.0.0.0 also lets phones on the same Wi-Fi open the app. Use 127.0.0.1 for this computer only. */
  host: process.env.KOUP_HOST ?? "0.0.0.0",
  publicUrl: process.env.KOUP_PUBLIC_URL ?? `http://localhost:${process.env.KOUP_PORT ?? 4500}`,
  root,
  hermesUrl: process.env.KOUP_HERMES_URL ?? "http://127.0.0.1:4520",
  hermesCommand: join(root, "h"),
  profilesDir: join(root, "data/profiles"),
  dataDir: process.env.KOUP_DATA_DIR ?? join(root, "koup"),
  /** Holds the read-only login for the Koup Platform database. Only names may ever be printed. */
  liveEnvFile: process.env.KOUP_LIVE_ENV ?? join(homedir(), ".config/koup-agents/production-live.env"),
  timezone: "Asia/Kolkata",
  sandboxImage: "koup-agents-sandbox:1",
  /** The hidden browser that takes pictures of artifacts. It is built from browser/Dockerfile. */
  browserImage: "koup-browser:1",
  maxUploadBytes: 25 * 1024 * 1024,
};

/** Models that were checked against the ChatGPT login. */
export const MODELS = [
  { id: "gpt-6.2-sol", label: "Strong", hint: "GPT-6.2 Sol. Best for hard work" },
  { id: "gpt-6-luna", label: "Fast", hint: "GPT-6 Luna. Quick, short answers" },
] as const;
export const EFFORTS = ["low", "medium", "high"] as const;

/** Hermes toolsets a person can have. Browser and Hermes's own MCP installer are left out: both run outside Docker. */
export const TOOLS = [
  { id: "terminal", label: "Terminal and code", sets: ["terminal", "code_execution"] },
  { id: "file", label: "Files", sets: ["file"] },
  { id: "web", label: "Web search", sets: ["web"] },
  { id: "images", label: "Images", sets: ["vision", "image_gen"] },
  { id: "memory", label: "Memory and past chats", sets: ["memory", "session_search"] },
  { id: "skills", label: "Skills", sets: ["skills"] },
  { id: "schedules", label: "Schedules", sets: ["cronjob"] },
  { id: "helpers", label: "Helper agents", sets: ["delegation"] },
] as const;
