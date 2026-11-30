/** Symbolic links: one that leaves the project is never read, sent or written through. One that stays inside works. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { deploy } from "../src/commands/deploy.mjs";
import { pull, push } from "../src/commands/sync.mjs";
import { upload } from "../src/commands/upload.mjs";
import { fingerprint, refuseLinksOut, walkWorkspace, writeStamp } from "../src/workspace.mjs";

const quiet = () => {};
const SECRET = "SECRET TEXT";

function project() {
  const root = mkdtempSync(join(tmpdir(), "fab-link-"));
  const ws = join(root, ".fabapp", "workspace");
  for (const d of ["src", "public"]) mkdirSync(join(ws, d), { recursive: true });
  writeFileSync(join(ws, "package.json"), "{}");
  writeFileSync(join(ws, "src", "App.tsx"), "// app");
  writeStamp(root, { app_id: "a1", template: "t", files: fingerprint(ws) });
  return { root, ws };
}

function secret() {
  const dir = mkdtempSync(join(tmpdir(), "fab-out-"));
  const file = join(dir, "credentials.json");
  writeFileSync(file, SECRET);
  return { dir, file };
}

async function api(t, files = []) {
  const bodies = [];
  const srv = createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    bodies.push(raw);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ files, code_rev: 1 }));
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  t.after(() => srv.close());
  return { host: `http://127.0.0.1:${srv.address().port}`, bodies };
}

const places = {
  "a file": (ws, out) => symlinkSync(out.file, join(ws, "src", "x.ts")),
  "a folder": (ws, out) => symlinkSync(out.dir, join(ws, "src", "lib")),
  "a root manifest": (ws, out) => symlinkSync(out.file, join(ws, "fab.functions.json")),
  "a whole root": (ws, out) => symlinkSync(out.dir, join(ws, "functions")),
  "the image map": (ws, out) => symlinkSync(out.file, join(ws, "src", "cdn-assets.json")),
  "a link to nothing": (ws, out) => symlinkSync(join(out.dir, "gone"), join(ws, "src", "gone.ts")),
  "a hidden file of the project": (ws) => { writeFileSync(join(ws, "..", "..", ".env"), SECRET); symlinkSync(join(ws, "..", "..", ".env"), join(ws, "src", "env.ts")); },
  "the project itself": (ws) => symlinkSync(join(ws, "..", ".."), join(ws, "src", "all")),
};
for (const [what, link] of Object.entries(places)) {
  test(`deploy and upload stop at a link that leaves: ${what}`, async (t) => {
    const p = project();
    const s = await api(t);
    link(p.ws, secret());
    const args = { host: s.host, token: "t", projectId: "p1", root: p.root, log: quiet };
    await assert.rejects(deploy({ ...args, publish: false, images: false }), /outside the project/);
    await assert.rejects(upload(args), /outside the project/);
    assert.equal(s.bodies.length, 0);
  });
}

test("a link inside the project is followed, without its hidden files, and a loop ends", () => {
  const p = project();
  mkdirSync(join(p.root, "shared"));
  writeFileSync(join(p.root, "shared", "a.ts"), "// a");
  writeFileSync(join(p.root, "shared", ".env"), SECRET);
  symlinkSync(join(p.root, "shared"), join(p.root, "shared", "again"));
  symlinkSync(join(p.root, "shared"), join(p.ws, "src", "shared"));
  symlinkSync(join(p.ws, "src", "App.tsx"), join(p.ws, "src", "Same.tsx"));
  refuseLinksOut(p.ws);
  assert.deepEqual(walkWorkspace(p.ws), ["src/App.tsx", "src/Same.tsx", "src/shared/a.ts"]);
});

test("a workspace that is itself a link out of the project is refused", () => {
  const p = project();
  const other = mkdtempSync(join(tmpdir(), "fab-link-"));
  mkdirSync(join(other, ".fabapp"));
  symlinkSync(p.ws, join(other, ".fabapp", "workspace"));
  assert.throws(() => refuseLinksOut(join(other, ".fabapp", "workspace")), /outside the project/);
});

test("push does not send what a link points at outside", async (t) => {
  const p = project();
  const s = await api(t);
  writeFileSync(join(p.root, "fab.schema.json"), "{}");
  mkdirSync(join(p.root, "apps", "web"), { recursive: true });
  symlinkSync(secret().file, join(p.root, "apps", "web", "fab.config.json"));
  await push({ host: s.host, token: "t", projectId: "p1", root: p.root, log: quiet });
  assert.ok(s.bodies[0].includes("fab.schema.json"));
  assert.ok(!s.bodies.some((b) => b.includes(SECRET)));
});

test("pull does not write through a link that leaves", async (t) => {
  for (const [path, at] of [["fab.schema.json", (root, out) => symlinkSync(out.file, join(root, "fab.schema.json"))],
                            ["apps/new/fab.config.json", (root, out) => symlinkSync(out.dir, join(root, "apps"))]]) {
    const p = project();
    const out = secret();
    const s = await api(t, [{ path, content: "{}" }]);
    at(p.root, out);
    await assert.rejects(pull({ host: s.host, token: "t", projectId: "p1", root: p.root, log: quiet }), /leaves the project/);
    assert.equal(readFileSync(out.file, "utf8"), SECRET);
  }
});

test("pull still creates the folders it needs", async (t) => {
  const p = project();
  const s = await api(t, [{ path: "apps/new/fab.config.json", content: "{}" }]);
  await pull({ host: s.host, token: "t", projectId: "p1", root: p.root, log: quiet });
  assert.equal(readFileSync(join(p.root, "apps", "new", "fab.config.json"), "utf8"), "{}");
});

test("pull writes the definition and nothing else", async (t) => {
  for (const path of [".git/hooks/pre-commit", "package.json", "apps/web/.env", "apps/../package.json", ".env", "apps/web/x.mjs"]) {
    const p = project();
    const s = await api(t, [{ path, content: "x" }]);
    await assert.rejects(pull({ host: s.host, token: "t", projectId: "p1", root: p.root, log: quiet }), /definition|escapes/);
  }
});
