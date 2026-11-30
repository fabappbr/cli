/** `fabapp upload` — the images in `public/`, sent to the platform's storage. Changes nothing that is live. */
import { existsSync } from "node:fs";
import { join } from "node:path";

import { MAP_PATH, syncImages } from "../assets.mjs";
import { readStamp, refuseLinksOut } from "../workspace.mjs";

export function reportSkipped(skipped, log) {
  if (!skipped.length) return;
  log("\n  ⚠ Left home:");
  for (const s of skipped) log(`    ! public${s.path}: ${s.why}`);
}

export async function upload({ host, token, projectId, root, log, wait }) {
  const stamp = readStamp(root);
  if (!existsSync(join(root, ".fabapp", "workspace", "package.json")) || !stamp?.app_id) {
    throw new Error("there is no local workspace — run `fabapp dev` first");
  }
  refuseLinksOut(join(root, ".fabapp", "workspace"));
  const r = await syncImages({ host, token, projectId, appId: stamp.app_id, root, log, wait });
  if (!r.available) throw new Error(`${host} does not take image uploads from the CLI yet`);
  log(`  ✓ ${r.uploaded} uploaded, ${r.kept} already there`);
  reportSkipped(r.skipped, log);
  if (r.images.length) {
    log(`\n  The addresses are in ${MAP_PATH}. Use them from the code:`);
    log(`    import assets from "@/cdn-assets.json";`);
    log(`    <img src={assets["${r.images[0].path}"]} />`);
  }
  return 0;
}
