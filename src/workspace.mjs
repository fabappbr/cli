/**
 * The local workspace: what came from the platform, and what YOU changed.
 *
 * That distinction is what makes `deploy` safe. A workspace has both halves mixed together — your pages next to
 * the platform's 57 components — and sending all of it would push into `App.code` files the app does not own and
 * that the platform rewrites on every build. So the moment it is assembled records a FINGERPRINT of each file, and
 * from then on "what changed" is a question with an exact answer.
 */
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

const STAMP = "workspace.json";
const SKIP = new Set(["node_modules", "dist", ".git", ".vite", ".fabapp"]);
/** Where app code lives. Outside of this is build infrastructure, and has no reason to travel. */
const ROOTS = ["src", "functions", "public"];
/**
 * App code that lives at the ROOT of the workspace rather than under a folder. The platform documents both as going
 * up with `deploy`, and they are not optional: `fab.functions.json` decides who may call each function. Walking only
 * the folders left it behind, so every function deployed from here ran under the fail-closed default ("user") — a
 * `public` contact form refused visitors and a `role:<slug>` function let in any signed-in user.
 */
export const ROOT_FILES = ["fab.functions.json", "fab.agents.json"];

export function stampPath(root) { return join(root, ".fabapp", STAMP); }

export function readStamp(root) {
  try { return JSON.parse(readFileSync(stampPath(root), "utf8")); } catch { return null; }
}

export function writeStamp(root, stamp) {
  writeFileSync(stampPath(root), JSON.stringify(stamp, null, 2) + "\n");
}

export function hash(content) {
  return createHash("sha1").update(content).digest("hex").slice(0, 16);
}

/** `.native` gives the name ON DISK: on Windows `ENV~1` and `C:` / `c:` are other names for the same thing, and a
 *  check made on those would let a hidden file through or refuse the project's own folder. */
const real = (path) => { try { return realpathSync.native(path); } catch { return null; } };
const same = (path) => (process.platform === "win32" ? path.toLowerCase() : path);
const within = (path, base) => same(path) === same(base) || same(path).startsWith(same(base.endsWith(sep) ? base : base + sep));

/**
 * May this link be followed? Only to a place inside the project. A clone can carry a link to anything on the machine
 * that runs `deploy`, and what it points at would go up, and live, as if it were code. A shared folder of the project
 * is fine; what is hidden in it (`.env`, `.git`) is not, because that is where a project keeps its secrets.
 */
export function linkStaysHome(full, root, ws = null) {
  const target = real(full);
  const home = real(root);
  if (!target || !home) return false;
  const base = ws && real(ws);
  const from = base && within(base, home) && within(target, base) ? base : home;
  if (!within(target, from)) return false;
  return !relative(from, target).split(sep).some((part) => part.startsWith("."));
}

const isLink = (path) => { try { return lstatSync(path).isSymbolicLink(); } catch { return false; } };
/** The project folder a workspace belongs to. */
const projectOf = (ws) => {
  const at = resolve(ws);
  return basename(at) === "workspace" && basename(dirname(at)) === ".fabapp" ? dirname(dirname(at)) : at;
};

function walk(ws) {
  const files = [];
  const outside = [];
  const root = projectOf(ws);
  const name = (full) => relative(ws, full).split(sep).join("/");
  const visit = (full, above, linked) => {
    if (isLink(full)) {
      const target = real(full);
      // Nor a folder that holds the workspace: following it would send the whole project.
      if (!linkStaysHome(full, root, ws) || within(base, target)) { outside.push(name(full)); return; }
      linked = true;
    }
    const st = statSync(full);
    if (!st.isDirectory()) { if (st.isFile()) files.push(name(full)); return; }
    const here = realpathSync.native(full);
    if (above.includes(here)) return;                      // a link back to a folder above it
    for (const entry of readdirSync(full)) {
      if (SKIP.has(entry) || (linked && entry.startsWith("."))) continue;
      visit(join(full, entry), [...above, here], linked);
    }
  };
  const base = real(ws);
  if (!base) return { files, outside };
  if (!within(base, real(root))) return { files, outside: ["."] };
  for (const r of ROOTS) if (existsSync(join(ws, r)) || isLink(join(ws, r))) visit(join(ws, r), [], false);
  for (const f of ROOT_FILES) {
    const full = join(ws, f);
    if (isLink(full) || (existsSync(full) && statSync(full).isFile())) visit(full, [], false);
  }
  return { files: files.sort(), outside: outside.sort() };
}

/** Every code file in the workspace, as a relative path with forward slashes on any system. */
export function walkWorkspace(ws) { return walk(ws).files; }

/** Stops before anything is read or sent when the workspace links out of the project. */
export function refuseLinksOut(ws) {
  const { outside } = walk(ws);
  if (!outside.length) return;
  throw new Error("these are links to a place outside the project, to a hidden file, or to nothing, and I do not follow " +
                  `them: ${outside.join(", ")}. Replace them with the files themselves. Nothing was sent.`);
}

/** The fingerprint of the whole workspace, taken when it is born. */
export function fingerprint(ws) {
  const out = {};
  for (const p of walkWorkspace(ws)) out[p] = hash(readFileSync(join(ws, p)));
  return out;
}

/**
 * What changed since the workspace was assembled.
 *
 * `removed` is REPORTED and not applied, for the same reason as `pull`: the workspace may be stale relative to the
 * server (the AI may have edited the app in Studio meanwhile), and deleting on that side because of an absence on
 * this one destroys work nobody asked us to manage.
 */
export function changes(ws, pristine) {
  const now = walkWorkspace(ws);
  const changed = [];
  const added = [];
  for (const p of now) {
    const h = hash(readFileSync(join(ws, p)));
    if (!(p in pristine)) added.push(p);
    else if (pristine[p] !== h) changed.push(p);
  }
  const present = new Set(now);
  const removed = Object.keys(pristine).filter((p) => !present.has(p));
  return { changed, added, removed };
}


/**
 * The workspace's DEPENDENCIES, `dependencies` and `devDependencies` together. The platform installs both the same
 * way (an SPA bundle has no use for the split), and `npm i -D` is how most plugin READMEs say to install one.
 */
export function readDeps(ws) {
  try {
    const pkg = JSON.parse(readFileSync(join(ws, "package.json"), "utf8")) || {};
    return { ...(pkg.devDependencies || {}), ...(pkg.dependencies || {}) };
  } catch { return {}; }
}

/** What moved in the dependencies since the workspace was assembled. `removed` is reported and never applied, for
 *  the same reason as a removed file (see `changes`). */
export function depChanges(pristine, now) {
  const added = {};
  const changed = {};
  for (const [name, version] of Object.entries(now)) {
    if (!(name in pristine)) added[name] = version;
    else if (pristine[name] !== version) changed[name] = version;
  }
  const removed = Object.keys(pristine).filter((name) => !(name in now));
  return { added, changed, removed };
}

/**
 * The platform's files at the workspace root. They are rewritten from the template on every build, so an edit to one
 * of them never reaches the app; fingerprinting them is what lets `deploy` say so instead of letting it look sent.
 */
export const PLATFORM_ROOT = ["vite.config.ts", "index.html", "tsconfig.json", "tsconfig.node.json", "lazy-routes.ts",
                              "fab-plugins.ts", "fab-plugins.json"];
export function platformFingerprint(ws) {
  const out = {};
  for (const p of PLATFORM_ROOT) if (existsSync(join(ws, p))) out[p] = hash(readFileSync(join(ws, p)));
  return out;
}

/** A build tool's config at the workspace root, which the platform never runs (the build config is its own). The same
 *  names the server refuses; `vite.config.ts` is the platform's and is covered by `platformFingerprint`. */
const BUILD_CONFIG = /^(?:(?:vite|vitest|postcss|tailwind|babel|svgr)\.config\.(?:[cm]?[jt]s|json)|\.postcssrc(?:\..+)?|\.babelrc(?:\..+)?|\.svgrrc(?:\..+)?)$/i;
export function strayConfigs(ws) {
  return readdirSync(ws).filter((f) => BUILD_CONFIG.test(f) && f !== "vite.config.ts").sort();
}

/** A stylesheet directive that loads a module into Tailwind. The platform strips it from the app's CSS: plugins are
 *  enabled by declaring an allowed package instead (see `fabapp_docs`). */
export const CSS_LOADER_RULE = /(^|[;{}])[ \t\r\n]*@(plugin|config)\b[^;{]*(\{[^}]*\}|;)/i;

/**
 * Is this file's content something other than text? The app's code travels as UTF-8 strings inside JSON, and a PNG
 * or a font read as text does not fail: Node swaps every invalid byte for U+FFFD and says nothing, the server stores
 * the result, the build copies it, and the published app serves a file that no longer opens. Decided from the BYTES,
 * never from the extension: an `.svg` is text, a `.txt` may not be, and the extension is whatever the author typed.
 */
const utf8 = new TextDecoder("utf-8", { fatal: true });
export function isBinary(buf) {
  if (buf.includes(0)) return true;
  try { utf8.decode(buf); return false; } catch { return true; }
}

/** The file as text, or null when it is not text (see `isBinary`). */
export function readText(ws, rel) {
  const buf = readFileSync(join(ws, ...rel.split("/")));
  return isBinary(buf) ? null : buf.toString("utf8");
}

/**
 * A path coming from the SERVER, resolved inside `root` — or an error.
 *
 * `join(root, ...'../../.ssh/authorized_keys'.split('/'))` escapes `root` and writes into somebody else's
 * directory. It takes a compromised API, or a `FABAPP_API_URL` pointing at a hostile host, to get here — and that
 * is exactly why the check exists: a sync tool that writes outside its own folder cannot be trusted on the day
 * either of those two things happens.
 */
export function safeJoin(root, relPath) {
  const target = resolve(root, ...String(relPath).split("/"));
  const base = resolve(root);
  if (target !== base && !target.startsWith(base + sep)) {
    throw new Error(`the server sent a path that escapes the project: ${relPath}`);
  }
  return target;
}
