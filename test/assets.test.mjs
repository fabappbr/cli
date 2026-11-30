/**
 * The image upload. What matters most is what it must NOT do: leave `public/`, send something that is not an image,
 * give the token to the storage, or publish an app whose photos did not go up.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { MAX_BYTES, findImages, markSent, mergeMap, sniff, syncImages } from "../src/assets.mjs";
import { write } from "../src/config.mjs";
import { deploy } from "../src/commands/deploy.mjs";
import { upload } from "../src/commands/upload.mjs";
import { fingerprint, writeStamp } from "../src/workspace.mjs";

const quiet = () => {};
const noWait = async () => {};
const PNG = (n = 0) => Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), Buffer.alloc(32, n)]);

function workspace(host = "http://x") {
  const root = mkdtempSync(join(tmpdir(), "fab-img-"));
  const ws = join(root, ".fabapp", "workspace");
  mkdirSync(join(ws, "src"), { recursive: true });
  mkdirSync(join(ws, "public", "img"), { recursive: true });
  writeFileSync(join(ws, "package.json"), "{}");
  writeFileSync(join(ws, "src", "App.tsx"), "// app");
  write(root, { host, project_id: "p1" });
  writeStamp(root, { app_id: "a1", template: "t", files: fingerprint(ws) });
  return { root, ws, put: (p, b) => { mkdirSync(join(ws, "public", p, ".."), { recursive: true }); writeFileSync(join(ws, "public", p), b); } };
}

/** An API and a storage that behave like the real ones; `over` answers first when it returns something. */
async function cloud(t, over = () => null) {
  const calls = [];
  const stored = new Map();
  const pending = new Map();
  const srv = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks);
    const c = { method: req.method, url: req.url, auth: req.headers.authorization, type: req.headers["content-type"], raw };
    calls.push(c);
    const send = (status, body, headers = {}) => { res.writeHead(status, { "content-type": "application/json", ...headers }); res.end(JSON.stringify(body)); };
    const o = over(c, calls);
    if (o) return send(o.status ?? 200, o.body ?? {}, o.headers);
    if (req.method === "PUT" && req.url.startsWith("/storage/")) { pending.get(req.url.slice(9)).got = raw; return send(200, {}); }
    if (req.url.endsWith("/assets")) {
      const b = JSON.parse(raw);
      if (stored.has(b.sha256)) return send(200, { status: "exists", url: stored.get(b.sha256) });
      const id = `f${pending.size}`;
      pending.set(id, b);
      return send(200, { status: "upload", file_id: id, upload_url: `${host}/storage/${id}`, content_type: "image/png" });
    }
    const m = req.url.match(/assets\/(f\d+)\/complete$/);
    if (m) {
      const b = pending.get(m[1]);
      assert.equal(createHash("sha256").update(b.got).digest("hex"), b.sha256);
      stored.set(b.sha256, `https://cdn.test/${b.sha256.slice(0, 8)}/${b.filename}`);
      return send(200, { url: stored.get(b.sha256) });
    }
    if (req.url.endsWith("/code")) return send(200, req.method === "PUT" ? { code_rev: 2 } : { files: [], code_rev: 1 });
    if (req.url.endsWith("/publish")) return send(200, { bundle_url: "https://live" });
    send(404, { detail: "Not Found" });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  t.after(() => { srv.closeAllConnections?.(); srv.close(); });
  const host = `http://127.0.0.1:${srv.address().port}`;
  return { host, calls, begins: () => calls.filter((c) => c.url.endsWith("/assets")).length };
}

const run = (c, w, extra = {}) => syncImages({ host: c.host, token: "SECRET", projectId: "p1", appId: "a1", root: w.root, log: quiet, wait: noWait, ...extra });
const mapOf = (w) => JSON.parse(readFileSync(join(w.ws, "src", "cdn-assets.json"), "utf8"));

test("uploads what is in public/ and maps the path you wrote to its address", async (t) => {
  const c = await cloud(t);
  const w = workspace();
  w.put("img/hero.png", PNG(1)); w.put("img/deep/two.png", PNG(2)); w.put("robots.txt", "hi");
  const r = await run(c, w);
  assert.equal(r.uploaded, 2);
  const map = mapOf(w);
  assert.deepEqual(Object.keys(map), ["/img/deep/two.png", "/img/hero.png"]);
  assert.match(map["/img/hero.png"], /^https:\/\/cdn\.test\//);
});

test("the storage gets the bytes and never the token", async (t) => {
  const c = await cloud(t);
  const w = workspace();
  w.put("a.png", PNG());
  await run(c, w);
  const put = c.calls.find((x) => x.method === "PUT");
  assert.equal(put.auth, undefined);
  assert.equal(put.type, "image/png");
  assert.deepEqual(put.raw, PNG());
  assert.ok(c.calls.filter((x) => x !== put).every((x) => x.auth === "Bearer SECRET"));
});

test("the storage cannot redirect the bytes somewhere else", async (t) => {
  const c = await cloud(t, (x) => (x.url.startsWith("/storage/") ? { status: 307, headers: { location: "/elsewhere" } } : null));
  const w = workspace();
  w.put("a.png", PNG());
  await assert.rejects(() => run(c, w));
  assert.ok(!c.calls.some((x) => x.url === "/elsewhere"));
});

test("an upload address that is not https is refused", async (t) => {
  const c = await cloud(t, (x) => (x.url.endsWith("/assets") ? { body: { status: "upload", file_id: "f", upload_url: "http://evil.test/x", content_type: "image/png" } } : null));
  const w = workspace();
  w.put("a.png", PNG());
  await assert.rejects(() => run(c, w), /not https/);
});

test("a second run uploads nothing and asks nothing", async (t) => {
  const c = await cloud(t);
  const w = workspace();
  w.put("a.png", PNG());
  await run(c, w);
  const before = c.calls.length;
  assert.deepEqual([(await run(c, w)).uploaded, c.calls.length], [0, before]);
  w.put("a.png", PNG(9));
  assert.equal((await run(c, w)).uploaded, 1);
});

test("a symlink is not followed, whether it is the file, a folder or public itself", async () => {
  const outside = mkdtempSync(join(tmpdir(), "fab-out-"));
  writeFileSync(join(outside, "private.png"), PNG(7));
  const w = workspace();
  symlinkSync(join(outside, "private.png"), join(w.ws, "public", "link.png"));
  symlinkSync(outside, join(w.ws, "public", "folder"));
  const r = findImages(w.ws);
  assert.deepEqual(r.images, []);
  assert.deepEqual(r.skipped.map((s) => s.path), ["/link.png"]);
  const ws2 = mkdtempSync(join(tmpdir(), "fab-ws-"));
  symlinkSync(outside, join(ws2, "public"));
  assert.deepEqual(findImages(ws2).images, []);
});

test("only real images leave: the content decides, dotfiles and big files stay", () => {
  const w = workspace();
  w.put("page.png", "<html><script>alert(1)</script></html>");
  w.put("photo.jpg", PNG());                       // a png named jpg
  w.put("big.png", Buffer.concat([PNG(), Buffer.alloc(MAX_BYTES)]));
  w.put("empty.png", "");
  w.put(".hidden.png", PNG()); w.put("logo.svg", "<svg/>"); w.put("clip.mp4", "x"); w.put("ok.png", PNG());
  const r = findImages(w.ws);
  assert.deepEqual(r.images.map((i) => i.path), ["/ok.png"]);
  assert.deepEqual(r.skipped.map((s) => s.path), ["/big.png", "/empty.png", "/page.png", "/photo.jpg"]);
});

test("sniff", () => {
  assert.equal(sniff(Buffer.from("\x00\x00\x00\x1cftypmif1\x00\x00\x00\x00mif1avif", "latin1")), "image/avif");
  assert.equal(sniff(Buffer.from("\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isommp41avif", "latin1")), null);
  assert.equal(sniff(Buffer.from("RIFF\x00\x00\x00\x00WEBPVP8 ", "latin1")), "image/webp");
  for (const junk of ["", "ftyp", "\x89PNG", "<svg"]) assert.equal(sniff(Buffer.from(junk, "latin1")), null);
});

test("the minute's limit is waited out; a daily limit and a hard refusal are not", async (t) => {
  let left = 2;
  const c = await cloud(t, (x) => (x.url.endsWith("/assets") && left-- > 0 ? { status: 429, body: { detail: "muitas requisições — tente novamente em instantes" } } : null));
  const w = workspace();
  w.put("a.png", PNG());
  let waits = 0;
  assert.equal((await run(c, w, { wait: async () => { waits++; } })).uploaded, 1);
  assert.equal(waits, 2);
  for (const detail of ["limite diário atingido — tente novamente amanhã", { error: "too_many_pending", message: "too many" }]) {
    const d = await cloud(t, (x) => (x.url.endsWith("/assets") ? { status: 429, body: { detail } } : null));
    const w2 = workspace();
    w2.put("a.png", PNG());
    await assert.rejects(() => run(d, w2));
    assert.equal(d.begins(), 1);
  }
});

test("a refusal that applies to every image costs one request, and nothing is mapped", async (t) => {
  const c = await cloud(t, (x) => (x.url.endsWith("/assets") ? { status: 403, body: { detail: { error: "insufficient_scope", message: "no" } } } : null));
  const w = workspace();
  for (let i = 0; i < 9; i++) w.put(`${i}.png`, PNG(i));
  await assert.rejects(() => run(c, w));
  assert.equal(c.begins(), 1);
});

test("a run that stopped half way continues from there", async (t) => {
  let broken = true;
  const c = await cloud(t, (x, all) => (broken && x.url.startsWith("/storage/") && all.filter((y) => y.url.startsWith("/storage/")).length > 3 ? { status: 500 } : null));
  const w = workspace();
  for (let i = 0; i < 8; i++) w.put(`${i}.png`, PNG(i));
  await assert.rejects(() => run(c, w), /run it again/);
  const done = Object.keys(mapOf(w)).length;
  assert.ok(done >= 1 && done < 8);
  broken = false;
  assert.equal((await run(c, w)).uploaded, 8 - done);
});

test("deploy sends the images first, and the map goes up with the code", async (t) => {
  const c = await cloud(t);
  const w = workspace(c.host);
  w.put("img/hero.png", PNG());
  const lines = [];
  await deploy({ host: c.host, token: "t", projectId: "p1", root: w.root, log: (l) => lines.push(l), wait: noWait });
  const code = JSON.parse(c.calls.find((x) => x.method === "PUT" && x.url.endsWith("/code")).raw);
  assert.deepEqual(code.files.map((f) => f.path), ["src/cdn-assets.json"]);
  assert.ok(!lines.some((l) => l.includes("NOT uploaded")));
});

test("deploy publishes nothing when an image is refused", async (t) => {
  const c = await cloud(t, (x) => (x.url.endsWith("/complete") ? { status: 415, body: { detail: { error: "not_an_image", message: "nope" } } } : null));
  const w = workspace(c.host);
  w.put("img/hero.png", PNG());
  await assert.rejects(() => deploy({ host: c.host, token: "t", projectId: "p1", root: w.root, log: quiet, wait: noWait }), /nope/);
  assert.ok(!c.calls.some((x) => x.url.endsWith("/publish") || (x.method === "PUT" && x.url.endsWith("/code"))));
});

test("against a server without the route, deploy behaves as before and upload says so", async (t) => {
  const c = await cloud(t, (x) => (x.url.endsWith("/assets") ? { status: 404, body: { detail: "Not Found" } } : null));
  const w = workspace(c.host);
  w.put("img/hero.png", PNG());
  writeFileSync(join(w.ws, "src", "App.tsx"), "// edited");
  const lines = [];
  await deploy({ host: c.host, token: "t", projectId: "p1", root: w.root, log: (l) => lines.push(l), publish: false, wait: noWait });
  assert.ok(lines.some((l) => l.includes("NOT uploaded")) && lines.some((l) => l.includes("public/img/hero.png")));
  await assert.rejects(() => upload({ host: c.host, token: "t", projectId: "p1", root: w.root, log: quiet, wait: noWait }), /does not take image uploads/);
});

test("--no-images leaves them alone", async (t) => {
  const c = await cloud(t);
  const w = workspace(c.host);
  w.put("a.png", PNG());
  writeFileSync(join(w.ws, "src", "App.tsx"), "// edited");
  await deploy({ host: c.host, token: "t", projectId: "p1", root: w.root, log: quiet, publish: false, images: false });
  assert.equal(c.begins(), 0);
});

test("the same photo under several names is one upload, and every name is mapped", async (t) => {
  const c = await cloud(t);
  const w = workspace();
  w.put("a.png", PNG(0));
  for (const n of ["b", "c", "d", "e"]) w.put(`${n}.png`, PNG(1));
  assert.equal((await run(c, w)).uploaded, 2);
  assert.equal(c.begins(), 2);
  const map = mapOf(w);
  assert.equal(Object.keys(map).length, 5);
  assert.equal(new Set(["b", "c", "d", "e"].map((n) => map[`/${n}.png`])).size, 1);
});

test("a map that does not parse is an error, and is not written over", async (t) => {
  const c = await cloud(t);
  const w = workspace();
  w.put("a.png", PNG());
  const broken = '<<<<<<< HEAD\n{"/old.png": "https://cdn.test/old.png"}';
  writeFileSync(join(w.ws, "src", "cdn-assets.json"), broken);
  await assert.rejects(() => run(c, w), /not a JSON object/);
  assert.equal(readFileSync(join(w.ws, "src", "cdn-assets.json"), "utf8"), broken);
  assert.equal(c.calls.length, 0);
});

test("a remote API cannot point the upload at a port of this machine", async (t) => {
  const c = await cloud(t);
  const w = workspace();
  w.put("a.png", PNG());
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  const urls = [];
  globalThis.fetch = async (url) => {
    urls.push(String(url));
    return new Response(JSON.stringify({ status: "upload", file_id: "f", upload_url: `${c.host}/storage/x`, content_type: "image/png" }));
  };
  await assert.rejects(() => run({ ...c, host: "https://api.test" }, w), /not https/);
  assert.equal(urls.length, 1);
});

test("the temporary file is not written through a link, and nothing is left in src/", async (t) => {
  const c = await cloud(t);
  const w = workspace();
  w.put("a.png", PNG());
  const victim = join(mkdtempSync(join(tmpdir(), "fab-out-")), "victim");
  writeFileSync(victim, "mine");
  symlinkSync(victim, join(w.root, ".fabapp", "cdn-assets.json.tmp"));
  await run(c, w);
  assert.equal(readFileSync(victim, "utf8"), "mine");
  assert.deepEqual(readdirSync(join(w.ws, "src")).sort(), ["App.tsx", "cdn-assets.json"]);
  assert.ok(!existsSync(join(w.root, ".fabapp", "cdn-assets.json.tmp")));
});

test("deploy keeps the addresses a teammate published", async (t) => {
  const theirs = { "/team.png": "https://cdn.test/team2.png", "/new.png": "https://cdn.test/new.png" };
  const c = await cloud(t, (x) => (x.method === "GET" && x.url.endsWith("/code")
    ? { body: { files: [{ path: "src/cdn-assets.json", content: JSON.stringify(theirs) }], code_rev: 1 } } : null));
  const w = workspace(c.host);
  writeFileSync(join(w.ws, "src", "cdn-assets.json"), JSON.stringify({ "/team.png": "https://cdn.test/team1.png" }));
  w.put("mine.png", PNG());
  await deploy({ host: c.host, token: "t", projectId: "p1", root: w.root, log: quiet, publish: false, wait: noWait });
  const sent = JSON.parse(c.calls.find((x) => x.method === "PUT" && x.url.endsWith("/code")).raw);
  const map = JSON.parse(sent.files.find((f) => f.path === "src/cdn-assets.json").content);
  assert.deepEqual(Object.keys(map), ["/mine.png", "/new.png", "/team.png"]);
  assert.equal(map["/team.png"], theirs["/team.png"]);
  assert.equal(mergeMap({ root: w.root, appId: "a1", local: "{}", server: "broken" }), "{}");
});

test("what is left home does not go up as code: the target of a link named .png stays here", async (t) => {
  const c = await cloud(t);
  const w = workspace(c.host);
  const outside = join(mkdtempSync(join(tmpdir(), "fab-out-")), "key.txt");
  writeFileSync(outside, "SECRET TEXT");
  symlinkSync(outside, join(w.ws, "public", "link.png"));
  writeFileSync(join(w.ws, "src", "App.tsx"), "// edited");
  await assert.rejects(deploy({ host: c.host, token: "t", projectId: "p1", root: w.root, log: quiet, publish: false, wait: noWait }), /outside the project/);
  assert.equal(c.calls.length, 0);
});

test("a text file named .png does not go up as code", async (t) => {
  const bodies = [];
  const c = await cloud(t, (x) => { if (x.method === "PUT" && x.url.endsWith("/code")) bodies.push(String(x.raw)); return null; });
  const w = workspace(c.host);
  w.put("page.png", Buffer.from("<html>SECRET TEXT</html>"));
  writeFileSync(join(w.ws, "src", "App.tsx"), "// edited");
  await deploy({ host: c.host, token: "t", projectId: "p1", root: w.root, log: quiet, publish: false, wait: noWait });
  assert.equal(bodies.length, 1);
  assert.ok(bodies[0].includes("// edited") && !bodies[0].includes("SECRET TEXT"));
});

test("only an address not sent yet wins over the server's, and it is sent once", () => {
  const w = workspace();
  const cache = join(w.root, ".fabapp", "assets.json");
  const entry = (url, unsent) => ({ app: "a1", sha256: "x", url, ...(unsent && { unsent }) });
  writeFileSync(cache, JSON.stringify({ "/old.png": entry("u/old-1"), "/new.png": entry("u/new-2", true) }));
  const args = { root: w.root, appId: "a1", local: '{"/old.png":"u/old-1","/new.png":"u/new-2"}',
                 server: '{"/old.png":"u/team-2","/new.png":"u/new-1"}' };
  assert.deepEqual(JSON.parse(mergeMap(args)), { "/new.png": "u/new-2", "/old.png": "u/team-2" });
  markSent(w.root);
  assert.equal(JSON.parse(mergeMap(args))["/new.png"], "u/new-1");
});

test("the deploy that could not send an image says how to go without it, and the cache stays out of git", async (t) => {
  const c = await cloud(t, (x) => (x.url.endsWith("/assets") ? { status: 503, body: { detail: { error: "assets_disabled", message: "off" } } } : null));
  const w = workspace(c.host);
  w.put("a.png", PNG());
  writeFileSync(join(w.root, ".fabapp", ".gitignore"), "workspace/");
  await assert.rejects(deploy({ host: c.host, token: "t", projectId: "p1", root: w.root, log: quiet, wait: noWait }), /--no-images/);
  assert.equal(readFileSync(join(w.root, ".fabapp", ".gitignore"), "utf8"), "workspace/\nassets.json\n");
});
