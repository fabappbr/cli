# Changelog

## 0.4.0

**A deploy stops on a secret key in the app's code.** When the platform finds one, `fabapp deploy` lists each finding
with its file and id, publishes nothing and exits with an error. Remove the key, or name the ids you accept:
`fabapp deploy --accept-findings <id,id>`. There is no option to accept everything, and an id stops being valid when
its file changes. In the MCP server, `fabapp_deploy` answers `status: "blocked"` with the findings and takes the ids
in `acknowledged_findings`. An older server does not run this check and the command behaves as before.

**A deploy that saved and did not publish remembers what it saved.** A new backend function corrected after a refused
publish goes up on the next `fabapp deploy`; before, it was taken for one the workspace never recorded and stayed home.

**The Dev plan includes the CLI.** It works on the Dev plan, or Builder and higher. Free and Starter do not include it.

## 0.3.0

**Images travel with the app.** `fabapp deploy` sends the images in the workspace's `public/` (png, jpg, gif, webp,
avif, up to 10 MB each) to the platform's storage before it saves the code, and `fabapp upload` does only that part.
The public address of each one goes into `src/cdn-assets.json`, keyed by the path you wrote: `assets["/img/hero.webp"]`.
Only new or changed images are sent, and the same bytes are never stored twice. If the server refuses an
image, nothing is saved or published; an image over 10 MB, or whose content is not what its name says, is named and left
home. `--no-images` skips it.

What it will not do: follow a symbolic link, send a file whose content is not the image its name says, or delete
anything. The address is public: anybody who has it can open the image, published or not. Fonts, video and SVG are as
before (an SVG is text and goes up with the code).

**A link that leaves the project is refused.** `deploy` and `upload` stop, before sending anything, when a symbolic
link in the workspace points outside the project, to a hidden file or folder (`.env`, `.git`) or to nothing; before, its
content went up as code. `push` does not send through such a link and `pull` does not write through one. A link to a
place inside the project works as before, except that hidden files under it stay home.

## 0.2.1

**The workspace brings the app's backend functions.** `fabapp dev` now writes `functions/*.ts` into a new
`.fabapp/workspace` (the export package left them out, while `fab.functions.json` came along), so they can be read
and edited like the rest of the code. `fabapp deploy` will not put a function the workspace never recorded over the
server's copy: it says so and keeps the server's (`fabapp dev --reset` starts from it). A deploy still never deletes
a function that is missing here. `fabapp pull` → `fabapp push` of an app config that carries the app's subdomain
works again (the server accepts the unchanged value and still refuses a changed one).

## 0.2.0

**Fabapp Agents from the terminal and from Claude Code.** `fabapp agents` creates and edits the account's AI agents,
grants them apps (`grant`, defaulting to the app linked to the folder), sets when they work (`schedule` hourly, daily,
on weekdays, on chosen days, monthly, every N minutes or once; `watch` for a change in a table; `trigger … on|off|remove`),
talks to them (`ask`, `run`, following the run step by step) and reads what they did (`runs`). Listings page 50 at a
time. The MCP server gains the same capabilities as 17 `fabapp_*agent*` tools. Approving an action an agent paused on
stays in the Studio, by a person: `ask` and `run` stop with the link, and there is no approve tool. A customer
conversation waiting for the app's user to confirm says so instead of sending you to the Studio, and a run waiting on
another agent is followed until it ends. Webhook triggers, MCP servers and agent-to-agent access are set up in the
Studio. Fabapp Agents is in beta: on an account that does not have it yet, the commands say so in one line.

## 0.1.9

**Partners work on their clients' apps from the terminal.** `fabapp projects` lists what you can open, the apps of
the clients your agency manages included, each with the account it belongs to. `fabapp create "<name>" --account
<client>` creates the app in the client's account (by id, or by a name no other account shares); the app counts
against the client's plan, and the AI credits it spends come out of the client's account. `fabapp dev`, `deploy`,
`pull` and `push` work on a client's app once the folder is linked to it. In the MCP server, `fabapp_list_projects`
returns the clients' projects with an `accounts` map, and `fabapp_create_project` takes an optional `account_id`.
Requires the platform release of 2026-10-08; an older server refuses the client account and the CLI says so.

## 0.1.8

**`deploy` says what will fail at runtime.** The server now answers the code upload with `warnings`: a
`callFunction('x')` whose `functions/x.ts` does not exist (a 404 on the first click), and an
`integrations.call('<provider>')` on a provider the platform does not have — `'maps'` above all, which is not a
provider and answered 422 on every call. The save still goes through, because a partial push is legitimate; the
warnings are printed before `Publishing…`, where you can still stop. Requires the platform release of 2026-10-03;
an older server answers no `warnings` and the command behaves as before.

## 0.1.7

**A file that is not text no longer goes up corrupted.** `deploy` read every changed file as UTF-8, and Node does
not fail on a PNG or a font: it swaps each invalid byte for U+FFFD and says nothing. The server stored the result,
the build copied it, and the published app served an image that no longer opened, with no error at any step. The
app's code is UTF-8 strings inside JSON, on the server and in the build, so there is no representation for a binary
there; images, fonts and media go through the platform's storage (Brand, uploads) and are referenced by URL.

`deploy` now decides from the bytes (a NUL byte, or a strict UTF-8 decode that fails), never from the extension,
leaves those files home and names each one with the road that works. The two other text reads of the command (the
root manifest comparison and the `@plugin` scan) stopped assuming text as well.

## 0.1.6

**`deploy` sends the dependencies you added.** `package.json` lives outside `src/`, and the fingerprint that decides
what changed only ever looked at `src/`, `functions/` and `public/`. So an `npm install` in the workspace went
nowhere: the import reached the build with nothing declared for it, and the build failed with "failed to resolve
import" on an app that ran fine under `fabapp dev`. The workspace now records the dependencies it came with, and
`deploy` sends the difference, merged into the app's own `package.json` on the server rather than replacing it.

A new version of a platform package (react, vite, tailwindcss, Radix) is named and not sent: the build installs its
own version of those whatever the app pins, so the pin would be saved and never obeyed. A removed dependency is
reported and not applied, the same rule as a removed file.

**And it says what the platform ignores, before uploading.** An edit to `vite.config.ts` or the other root files the
platform rewrites on every build, a `postcss.config.js` or `tailwind.config.js`, an `@plugin` line in a stylesheet:
each of these worked locally and did nothing in the build, silently. Build plugins are now enabled by declaring an
allowed package (see `fabapp_docs`), and the warning says so.

**`fabapp_deploy` tells the two refusals apart.** `account_builds_busy` (409) is retried; `build_failed` (422) carries
the file, line and column and must not be, since every attempt pays for a full build.

Requires a control-plane from 2026-09-23 or later, which derives dependencies from the imports on every save and
knows the allowed plugins. A workspace assembled by an older CLI does not record its dependencies: `deploy` says so,
and `fabapp dev --reset` fixes it.

## 0.1.5

**Fixed — `deploy` left the root manifests behind.** `fab.functions.json` and `fab.agents.json` live at the root of
the app code, and the platform documents both as going up with `fabapp deploy`. The workspace walk only looked inside
`src/`, `functions/` and `public/`, so they never left the machine: every function deployed from the CLI ran under the
fail-closed default (`"user"`) whatever its manifest said, and agents declared here did not exist on the server.

A workspace assembled by an earlier CLI already has those files on disk (the export brought them) and no record of
them in its stamp. They are NOT treated as yours: when the server holds the same path, the local copy stays home
(with a warning when the two differ) instead of an export-time manifest being put over what the Studio has now.

## 0.1.4

**The docs stop being a suggestion.** 0.1.3 added `fabapp_docs` and asked the agent, in the MCP `instructions`, to
call it first. An instruction is something a model is free to skip, and the cost of skipping this one is a schema
with an invented field type, or access rules that lock every user out of their own records — which fails closed and
silently rather than loudly.

`fabapp_write_definition` now REFUSES until `fabapp_docs` has been called in the session. It does not check that the
agent understood anything; it checks that the contract entered its context before it wrote a schema, which is the
most a server can enforce and the thing that was missing.

Only that tool is gated. Reading, deploying and creating a project encode no part of the contract, and a gate there
would be friction bought with nothing.

**And the closed field-type list now travels in the tool description itself.** A tool description is the one text
every MCP client puts in front of the model — read even by an agent that skipped the docs and the instructions — so
the part that is most often guessed wrong (`select` is not a type; `enum` is) belongs there too.

## 0.1.3

**`fabapp_docs`** — the platform's own contract, as an MCP tool, and the opening now tells the agent to read it first.

An agent arriving through this server knew nothing about the platform it had just been given write access to. It got
`Account <id> · scope: read write` and seven tool descriptions: no field types (a closed list — anything else is
refused), no access grammar (the only gate on an app's data), no project layout. The documentation was published and
good; nothing pointed at it, so the agent had to already know it existed.

It is fetched LIVE from the host rather than shipped as a copy in this package. A copy goes stale against a contract
that changes, and an agent reading a stale copy writes a schema the server then refuses — which reads as the platform
being broken rather than as the docs being old.

Requires a control-plane from 2026-08-26 or later, where the docs also gained the access grammar in full
(`owner_field`, `owner_in`, `owner_via`, the closed defaults). Before that the tool works but the corpus it returns
describes ownership in three sentences.

## 0.1.2

**`fabapp create "<name>"`** — a project and its first surface, without a browser.

This was the last human-only step in a chain that is otherwise open to machines. A token granted `write` could
write the schema, write the code and publish, but not create the container to put any of it in, so every agent
workflow began with "now go and click New project in the Studio".

The MCP server gains `fabapp_create_project` (write scope) for the same reason.

**Fixed — `fabapp deploy` never worked.** `PUT /code` accepted a machine and `GET /code` did not, and deploy reads
the current set *first*, so it can lay your local edits over whatever the server has now rather than over a stale
workspace. That read answered 401 before the write was ever attempted. Nobody had hit it because until the Studio's
`/cli` approval screen shipped, no CLI token existed to try it with. Both sides of the compare-and-swap now take
the same credential.

**A surface that fails leaves the project alive.** Creating is two calls. If the second one fails, the project is
reported with its id and kept — deleting somebody's just-created project because a follow-up call failed is a worse
outcome than an empty project they can finish by hand.

Requires a control-plane from 2026-08-26 or later.

## 0.1.1

**0.1.0 did not work when installed.** npm publishes the `bin` as a SYMLINK
(`node_modules/.bin/fabapp -> ../@fabappai/cli/src/index.mjs`), and the "am I the main module" guard compared
`import.meta.url` against `process.argv[1]` — which through the link is the LINK's path, not the file's. They never
matched, `main()` never ran, and the command exited with code **0 printing nothing**, which is the quietest
possible way to fail: it looks like it worked.

The whole suite passed because it ran `node src/index.mjs`, the DIRECT path, where the comparison holds. Testing
the file is not testing the artifact.

⚠️ **This version was published BY HAND, so it carries no provenance attestation.** Publishing by hand was the
trade: 0.1.0 was live and broken, and every `npx @fabappai/cli` was failing silently while the pipeline was stuck.

The pipeline was stuck on a one-word mismatch worth writing down, because the error names neither field. The
Trusted Publisher entry for this package had its **GitHub organisation set to `fabappai`** — which is the *npm*
scope — while the repository lives at `fabappbr/cli`. Actions signs a claim saying `fabappbr/cli`, npm compares it
against `fabappai/cli`, and an identity it does not recognise is refused as **`404 Not Found - PUT`**, not as a 403.
So it reads exactly like "this package does not exist", which sends you looking at the package, the scope and the
token — everywhere except the one field that is wrong. The two orgs being near-homographs is what made it survive
three attempts. Corrected to `fabappbr`; the next release goes through the pipeline and carries provenance again.

The guard now resolves the symlink with `realpathSync`, and there are three tests that **pack, install and call the
binary** — what a user does. Mutation-verified: I reintroduced 0.1.0's exact defect and all three failed. CI and
publish no longer check `node src/index.mjs`.

## 0.1.0

The first release. Seven commands and an MCP server.

    fabapp login    authorises the machine through the device flow (RFC 8628)
    fabapp link     links a directory to a project
    fabapp pull     brings the definition down to disk
    fabapp push     sends back what is on disk
    fabapp dev      runs the app locally, on the platform's template
    fabapp deploy   uploads what you edited and publishes
    fabapp status   which account and which project
    fabapp logout   forgets the token on this machine
    fabapp mcp      MCP server over stdio

**Zero dependencies, and that is a security decision.** It holds a credential and talks to your backend; every
package in the graph could reach both. The system keychain is reached through the binary the OS already ships
(`security` on macOS, `secret-tool` on Linux) rather than a native npm package — a credential vault is the last
place you want compiled code from a registry.

**Two things it will not do**, and they are the ones with mutation-verified tests: `link` checks access BEFORE
writing, and `pull`/`deploy` REPORT a file that disappeared instead of deleting it. A sync that destroys work
nobody asked it to manage is worse than no sync at all.

Requires the Dev plan, or Builder and higher.
