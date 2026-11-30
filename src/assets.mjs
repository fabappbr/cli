/**
 * The images in the workspace's `public/`, and where they live once uploaded.
 *
 * The app's code carries text only, so a photo cannot travel inside it. It goes to the platform's storage, and
 * `src/cdn-assets.json` maps the path you wrote (`/img/hero.webp`) to its public address. The app reads that map.
 *
 * What this will not do, because it runs with a credential on somebody's machine:
 *   - leave `public/`: a symlink (the file itself or any folder above it) is skipped, not followed;
 *   - upload what is not an image: the bytes decide, not the extension. The server decides again;
 *   - hand the token to anyone but the API: the storage gets the bytes, on a link that is good for that one file.
 */
import { createHash } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readFileSync, readdirSync, renameSync,
         rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

import { ApiError, request } from "./api.mjs";

export const MAP_PATH = "src/cdn-assets.json";
export const MAX_BYTES = 10 * 1024 * 1024;
const TYPES = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
                avif: "image/avif" };
const PARALLEL = 4;
const RETRIES = 5;

const extension = (name) => (name.includes(".") ? name.split(".").pop().toLowerCase() : "");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const ascii = (buf, a, b) => buf.subarray(a, b).toString("latin1");

/** The image type the BYTES are, or null. The same formats the server accepts. */
export function sniff(buf) {
  if (ascii(buf, 0, 8) === "\x89PNG\r\n\x1a\n") return "image/png";
  if (ascii(buf, 0, 3) === "\xff\xd8\xff") return "image/jpeg";
  if (["GIF87a", "GIF89a"].includes(ascii(buf, 0, 6))) return "image/gif";
  if (ascii(buf, 0, 4) === "RIFF" && ascii(buf, 8, 12) === "WEBP") return "image/webp";
  if (ascii(buf, 4, 8) === "ftyp") {
    const end = Math.min(buf.readUInt32BE(0), 256, buf.length);
    for (let i = 8; i + 4 <= end; i += i === 8 ? 8 : 4) if (["avif", "avis"].includes(ascii(buf, i, i + 4))) return "image/avif";
  }
  return null;
}

/** Reads a REGULAR file, refusing a symlink put there between the listing and the read. */
function readPlain(full) {
  const fd = openSync(full, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    if (!fstatSync(fd).isFile()) throw new Error("not a regular file");
    return readFileSync(fd);
  } finally { closeSync(fd); }
}

/** The images under `public/`, plus what looked like one and is left home, with the reason. */
export function findImages(ws) {
  const images = [];
  const skipped = [];
  const visit = (dir, rel) => {
    for (const name of readdirSync(dir).sort()) {
      if (name.startsWith(".")) continue;
      const full = join(dir, name);
      const path = `${rel}/${name}`;
      const st = lstatSync(full);
      if (st.isSymbolicLink()) { if (extension(name) in TYPES) skipped.push({ path, why: "it is a symbolic link" }); continue; }
      if (st.isDirectory()) { visit(full, path); continue; }
      const type = TYPES[extension(name)];
      if (!type || !st.isFile()) continue;
      if (st.size > MAX_BYTES) { skipped.push({ path, why: `it is over ${MAX_BYTES / 1024 / 1024} MB` }); continue; }
      const bytes = readPlain(full);
      if (!bytes.length || sniff(bytes) !== type) { skipped.push({ path, why: "its content is not the image its name says" }); continue; }
      // The bytes are read again to be sent: a folder of photos does not fit in memory all at once.
      images.push({ path, name, full, size: bytes.length, type, sha256: sha256(bytes) });
    }
  };
  const root = join(ws, "public");
  // `public` itself may not be a link out of the workspace either.
  if (existsSync(root) && lstatSync(root).isDirectory()) visit(root, "");
  return { images, skipped };
}

const readJson = (file) => {
  try { const v = JSON.parse(readFileSync(file, "utf8")); return v && typeof v === "object" && !Array.isArray(v) ? v : {}; }
  catch { return {}; }
};

/** The map in the workspace. Unreadable is an error and not an empty map: writing over it would lose its entries. */
function readMap(file) {
  if (!existsSync(file)) return {};
  let v = null;
  try { v = JSON.parse(readFileSync(file, "utf8")); } catch { /* said below */ }
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error(`${MAP_PATH} is not a JSON object (a merge conflict?): fix it and run again`);
  return v;
}

const serialize = (value) => JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))), null, 2) + "\n";

/** The temporary file stays in `.fabapp/`, never in `src/`, where a run that died would leave it to be deployed as
 *  code. It is created new (`wx`), so a link left under its name is not written through. */
function writeJson(root, file, value) {
  const tmp = join(root, ".fabapp", `${basename(file)}.tmp`);
  rmSync(tmp, { force: true });
  writeFileSync(tmp, serialize(value), { flag: "wx" });
  // On Windows a watcher (`fabapp dev`) that is reading the file makes the rename fail for an instant.
  for (let i = 0; ; i++) {
    try { return renameSync(tmp, file); } catch (e) {
      if (!["EPERM", "EBUSY", "EACCES"].includes(e.code) || i >= 5) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 * (i + 1));
    }
  }
}

/**
 * The map as `deploy` sends it: the server's, plus what THIS machine uploaded and has not sent yet. The images of a
 * teammate are not in this workspace, so sending the local file as it is would drop (or roll back) the addresses their
 * pages use; and an image sent in an earlier deploy may have been replaced by them since.
 */
export function mergeMap({ root, appId, local, server }) {
  let mine; let theirs;
  try { mine = JSON.parse(local); theirs = JSON.parse(server); } catch { return local; }
  if ([mine, theirs].some((v) => !v || typeof v !== "object" || Array.isArray(v))) return local;
  const cache = readJson(join(root, ".fabapp", "assets.json"));
  const uploaded = Object.entries(mine).filter(([p, url]) => cache[p]?.app === appId && cache[p]?.url === url && cache[p].unsent);
  return serialize({ ...mine, ...theirs, ...Object.fromEntries(uploaded) });
}

/** The cache is this machine's. Projects linked by an earlier CLI have an ignore file that does not name it. */
function keepCacheOutOfGit(root) {
  const file = join(root, ".fabapp", ".gitignore");
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return;
  const now = readFileSync(file, "utf8");
  if (!now.split(/\r?\n/).includes("assets.json")) writeFileSync(file, now + (now && !now.endsWith("\n") ? "\n" : "") + "assets.json\n");
}

/** The map went up: from here on, the server's addresses win over these. */
export function markSent(root) {
  const file = join(root, ".fabapp", "assets.json");
  if (!existsSync(file)) return;
  const cache = readJson(file);
  for (const entry of Object.values(cache)) if (entry && typeof entry === "object") delete entry.unsent;
  writeJson(root, file, cache);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The minute's limit is waited out; the day's is not, and neither is any other refusal. */
async function patient(call, wait) {
  for (let i = 0; ; i++) {
    try { return await call(); } catch (e) {
      const code = e.body?.detail?.error;
      const daily = /diário|daily|tomorrow|amanhã/i.test(e.message);
      if (!(e instanceof ApiError) || e.status !== 429 || code || daily || i >= RETRIES) throw e;
      await wait(15_000);
    }
  }
}

const isLoopback = (url) => ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);

/** One image: ask, send, confirm. Returns its public URL. */
async function uploadOne({ host, token, base, image, wait }) {
  const bytes = readPlain(image.full);
  if (sha256(bytes) !== image.sha256) throw new Error("it changed while being uploaded; run it again");
  const began = await patient(() => request(host, `${base}/assets`, {
    method: "POST", token, body: { filename: image.name, sha256: image.sha256, size_bytes: image.size } }), wait);
  if (began.status === "exists") return { url: began.url, sent: false };
  const to = new URL(began.upload_url);
  // Plain http only for local development, where the API itself is on this machine: a remote server does not get to
  // point the upload at a port of the person's computer.
  if (to.protocol !== "https:" && !(to.protocol === "http:" && isLoopback(to) && isLoopback(new URL(host)))) {
    throw new Error("the server answered with an upload address that is not https");
  }
  // No Authorization here, and no redirect followed: this host gets the bytes and nothing else.
  const put = await fetch(to, { method: "PUT", redirect: "error", headers: { "content-type": began.content_type }, body: bytes });
  if (!put.ok) throw new Error(`the storage answered ${put.status}`);
  const done = await patient(() => request(host, `${base}/assets/${encodeURIComponent(began.file_id)}/complete`, { method: "POST", token }), wait);
  return { url: done.url, sent: true };
}

/**
 * Uploads what is new in `public/` and updates the map. Returns `{uploaded, kept, skipped, available}`.
 *
 * `available: false` = a server that does not know this route yet; the caller decides what that means. An entry is
 * never removed from the map: a page still published may be using it. Progress is saved image by image, so a run
 * that stopped half way continues from there.
 */
export async function syncImages({ host, token, projectId, appId, root, log, wait = sleep }) {
  const ws = join(root, ".fabapp", "workspace");
  const { images, skipped } = findImages(ws);
  const cacheFile = join(root, ".fabapp", "assets.json");
  const mapFile = join(ws, ...MAP_PATH.split("/"));
  const cache = readJson(cacheFile);
  const map = images.length ? readMap(mapFile) : {};
  const base = `/projects/${encodeURIComponent(projectId)}/apps/${encodeURIComponent(appId)}`;
  const isCurrent = (i) => cache[i.path]?.app === appId && cache[i.path]?.sha256 === i.sha256 && map[i.path] === cache[i.path]?.url;
  const todo = images.filter((i) => !isCurrent(i));
  let uploaded = 0;
  let stop = null;
  if (todo.length) keepCacheOutOfGit(root);

  // One upload per CONTENT: the same photo under two names is one object, and two uploads of it at the same time would
  // cancel each other's slot on the server.
  const byContent = new Map();
  for (const i of todo) byContent.set(i.sha256, [...(byContent.get(i.sha256) ?? []), i]);
  const next = [...byContent.values()];
  const worker = async () => {
    while (next.length && !stop) {
      const same = next.shift();
      const image = same[0];
      try {
        const { url, sent } = await uploadOne({ host, token, base, image, wait });
        if (typeof url !== "string" || !/^https?:\/\//.test(url)) throw new Error("the server answered without an address");
        for (const i of same) {
          map[i.path] = url;
          cache[i.path] = { app: appId, sha256: i.sha256, url, unsent: true };
        }
        writeJson(root, mapFile, map);
        writeJson(root, cacheFile, cache);
        if (sent) { uploaded++; log(`    ↑ ${image.path}`); }
      } catch (e) { stop ??= { e, image }; }
    }
  };
  // The first one alone: a refusal that applies to all of them (plan, scope, switch) costs one request, not four.
  if (next.length) {
    const rest = next.splice(1);
    await worker();
    next.push(...rest);
  }
  if (!stop) await Promise.all(Array.from({ length: PARALLEL }, worker));
  if (stop) {
    const routeMissing = stop.e instanceof ApiError && stop.e.status === 404 && stop.e.body?.detail === "Not Found";
    if (routeMissing && !uploaded) return { uploaded: 0, kept: 0, skipped, available: false, images };
    throw new Error(`${stop.image.path}: ${stop.e.message}` + (uploaded ? ` (${uploaded} uploaded before this; run it again to continue)` : ""));
  }
  return { uploaded, kept: images.length - uploaded, skipped, available: true, images };
}
