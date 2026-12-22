// tests/contract.test.ts
import { createRequire } from "node:module"
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { run, assert, assertEqual } from "./harness.js"
import { isDesktopHostModule } from "./gui-shared-modules.js"

const require = createRequire(import.meta.url)
const pkg = require("../package.json") as {
  engines?: Record<string, string>
  exports?: Record<string, string>
  files?: string[]
}

async function load(): Promise<Record<string, unknown>> {
  const mod = await import("../dist/index.js")
  return mod as Record<string, unknown>
}

async function loadTui(): Promise<Record<string, unknown>> {
  const mod = await import("../dist/tui.js")
  return mod as Record<string, unknown>
}

function listJsFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const file = join(dir, entry)
    if (statSync(file).isDirectory()) {
      out.push(...listJsFiles(file))
    } else if (entry.endsWith(".js")) {
      out.push(file)
    }
  }
  return out
}

run([
  [
    "package.json never declares engines.opencode (compatibility gate)",
    () => {
      assertEqual(pkg.engines?.opencode, undefined)
    },
  ],
  [
    "exports exposes main and ./server entries",
    () => {
      assert(typeof pkg.exports?.["."] === "string")
      assert(typeof pkg.exports?.["./server"] === "string")
    },
  ],
  [
    "exports exposes ./tui entry pointing to dist/tui.js",
    () => {
      assertEqual(pkg.exports?.["./tui"], "./dist/tui.js")
    },
  ],
  [
    "exports exposes ./gui-experimental entry pointing to the Psychoscript plugin.toml manifest",
    () => {
      // OpenCode Desktop 2.6 (Rune/Psychoscript, ADR-0026) resolves
      // `./gui-experimental` to a `plugin.toml` manifest; legacy Electron
      // `.cjs` GUI bundles are rejected by the server.
      assertEqual(pkg.exports?.["./gui-experimental"], "./dist/gui/plugin.toml")
    },
  ],
  [
    "dist/gui/plugin.toml and init.js exist and require only host-injected modules",
    () => {
      // The deep host-evaluation lives in tests/gui-panel.test.ts; this is the
      // wiring pin: the manifest and entry exist, the manifest names the
      // contract's fixed fields, and the entry's require targets are exactly
      // the modules the desktop host injects (@opencode/*, @rune/*) — never a
      // node builtin or an npm package.
      const dir = join(fileURLToPath(new URL("../dist", import.meta.url)), "gui")
      const manifest = join(dir, "plugin.toml")
      const entry = join(dir, "init.js")
      assert(existsSync(manifest), `missing ${manifest} — run npm run build:gui`)
      assert(existsSync(entry), `missing ${entry} — run npm run build:gui`)
      const toml = readFileSync(manifest, "utf-8")
      assert(/^id = "commandcode"$/m.test(toml), "manifest declares the plugin id")
      assert(/^entry = "init.js"$/m.test(toml), "manifest names the entry module")
      assert(/^capabilities = \[[^\]]*"server-rpc"/m.test(toml), "manifest requests server-rpc")
      const code = readFileSync(entry, "utf-8")
      const targets = [...code.matchAll(/require\("([^"]+)"\)/g)].map((match) => match[1])
      assert(
        targets.length > 0,
        "the GUI entry must require the host modules (@opencode/plugin, @opencode/ui)",
      )
      const foreign = targets.filter((target) => !isDesktopHostModule(target))
      assertEqual(
        foreign,
        [],
        `the GUI bundle requires modules the desktop host does not inject: ${foreign.join(", ")}`,
      )
    },
  ],
  [
    "files includes dist so published artifact contains server and tui",
    () => {
      assert(Array.isArray(pkg.files), "package.json files must be an array")
      const includesDist = pkg.files?.some(
        (f) => f === "dist" || f === "dist/tui.js" || f === "./dist/tui.js",
      )
      assert(includesDist, "files must include dist or dist/tui.js")
      // tsc emits dist/tui.js via bun build; contract fails fast if missing before npm pack check
      assert(typeof pkg.exports?.["./tui"] === "string")
    },
  ],
  [
    "dist/tui.js exists and re-exports the Rates & usage TUI plugin",
    async () => {
      const mod = await loadTui()
      const def = mod.default as { id?: unknown; tui?: unknown }
      assert(typeof def === "object" && def !== null)
      assertEqual(def.id, "commandcode.rates-usage")
      assert(typeof def.tui === "function")
    },
  ],
  [
    "dist/tui.js default export satisfies both TUI host contracts",
    async () => {
      // One default export, two TUI loaders (ADR-0010), mirroring the server
      // entry's dual shape:
      //  - v1's reader (`readV1Plugin` with kind "tui", strict) requires a
      //    function `tui` and *rejects* a module carrying both `server()` and
      //    `tui()`;
      //  - v2's TUI loader validates `id` (non-empty string) + `setup`
      //    (function) and throws "Invalid V2 TUI plugin module" otherwise.
      // Shipping only the v1 half let v2 load dist/tui.js and
      // dropped it — the sidebar never appeared on v2 and no v1 behaviour
      // noticed. Pin both halves here.
      const mod = await loadTui()
      const def = mod.default as {
        id?: unknown
        tui?: unknown
        setup?: unknown
        server?: unknown
      }
      assertEqual(def.id, "commandcode.rates-usage")
      assert(typeof def.tui === "function", "v1 needs tui(api)")
      assert(typeof def.setup === "function", "v2 needs setup(context)")
      assertEqual(def.server, undefined, "v1 rejects a module with both server() and tui()")
    },
  ],
  [
    "index.ts exports exactly one create* function",
    async () => {
      const mod = await load()
      const createKeys = Object.keys(mod).filter((key) => key.startsWith("create"))
      assertEqual(createKeys, ["createCommandCode"])
      assert(typeof mod.createCommandCode === "function")
    },
  ],
  [
    "default export is a dual OpenCode plugin module { id, server, setup }",
    async () => {
      // One default export, two loaders (ADR-0010). v1 (`readV1Plugin`, detect
      // mode) only inspects id/server/tui, so the extra `setup` is invisible to
      // it; v2 decodes the export against `{ id, setup }` and strips unknown
      // keys, so the extra `server` is invisible to it. Both halves must stay.
      const mod = await load()
      const def = mod.default as { id?: unknown; server?: unknown; setup?: unknown }
      assert(typeof def === "object" && def !== null)
      assertEqual(def.id, "commandcode")
      assert(typeof def.server === "function", "v1 needs server()")
      assert(typeof def.setup === "function", "v2 needs setup(context)")
    },
  ],
  [
    "built bundle has no runtime imports of optional peer deps (@opencode-ai/*)",
    () => {
      // A runtime `import ... from "@opencode-ai/*"` in the published bundle is a
      // load-time landmine: `@opencode-ai/plugin` is an optional peer dependency,
      // so `opencode plugin <pkg>` does not install it next to the plugin and the
      // whole server plugin fails to import (ERR_MODULE_NOT_FOUND) — which silently
      // drops auto-registration and /connect. Only `import type` (erased by tsc/bun)
      // may reference these packages.
      const offenders: string[] = []
      for (const file of listJsFiles(new URL("../dist", import.meta.url).pathname)) {
        const text = readFileSync(file, "utf-8")
        if (/^\s*import\s.*from\s+["']@opencode-ai\//m.test(text)) {
          offenders.push(file)
        }
      }
      assert(
        offenders.length === 0,
        `runtime @opencode-ai/* imports found in built bundle: ${offenders.join(", ")}`,
      )
    },
  ],
  [
    "built bundle never runtime-imports the v2 host packages either",
    () => {
      // The v2 plugin context is *injected* by the host, so `@opencode/plugin`
      // is never imported — not even by the v2 half (ADR-0010). A runtime
      // import would make the package depend on a module only the installed
      // opencode release provides, breaking the v1 host that shares this file.
      const offenders: string[] = []
      for (const file of listJsFiles(new URL("../dist", import.meta.url).pathname)) {
        const text = readFileSync(file, "utf-8")
        if (/^\s*import\s.*from\s+["']@opencode\//m.test(text)) {
          offenders.push(file)
        }
      }
      assert(
        offenders.length === 0,
        `runtime @opencode/* imports found in built bundle: ${offenders.join(", ")}`,
      )
    },
  ],
  [
    "Core never imports the excisable Rates & usage slice (ADR-0004, ADR-0011)",
    () => {
      // Deleting src/rates-usage/ plus the registration lines in
      // src/plugin/index.ts must leave Core (provider, catalog, env, the rest
      // of the plugin) intact. Plan identity lives in src/catalog/plans.ts
      // precisely so transport selection can read an explicit plan pin without
      // reaching into the slice — a Core → Rates & usage import is what this pins out.
      const dist = new URL("../dist", import.meta.url).pathname
      const coreFiles = [
        ...listJsFiles(join(dist, "src/provider")),
        ...listJsFiles(join(dist, "src/catalog")),
        // src/plugin is Core too, except its entry point: index.js is the
        // registration seam the invariant explicitly allows to import the slice.
        ...listJsFiles(join(dist, "src/plugin")).filter(
          (file) => !file.endsWith("/plugin/index.js"),
        ),
        join(dist, "src/env.js"),
      ]
      assert(
        coreFiles.some((file) => file.endsWith("command-code-model.js")),
        "the Core file list must contain the provider model (guard against a vacuous scan)",
      )
      const offenders = coreFiles.filter((file) =>
        /from\s+["'][^"']*\bdeals\//.test(readFileSync(file, "utf-8")),
      )
      assert(
        offenders.length === 0,
        `Core imports the Rates & usage slice: ${offenders.join(", ")}`,
      )
    },
  ],
])
