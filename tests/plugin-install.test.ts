// tests/plugin-install.test.ts — verifies zero-step delivery:
// `opencode plugin <pkg>` detects server + tui targets from
// package.json exports["./tui"] and writes both opencode.json(c) and tui.json
// with the same spec. Uses a local file:// spec so it runs without network
// and without publishing.
//
// That command is the **v1** project-local installer. V2 replaced it with
// `opencode plugin add`, which accepts only npm registry or Git specifiers and
// writes the global `plugins` entry — so this leg skips on a v2 binary instead
// of asserting an install step that host does not have (ADR-0010).
import { spawnSync } from "node:child_process"
import { mkdtempSync, existsSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { run, assert, assertEqual } from "./harness.js"

const hasOpenCode = spawnSync("which", ["opencode"]).status === 0
// Isolated HOME: a bare `opencode --version` writes its log under
// $XDG_DATA_HOME and prints nothing when that is unwritable.
function probeVersion(): string {
  if (!hasOpenCode) return ""
  const home = mkdtempSync(join(tmpdir(), "oc-install-probe-"))
  const result = spawnSync("opencode", ["--version"], {
    encoding: "utf-8",
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: home,
      XDG_CONFIG_HOME: join(home, ".config"),
      XDG_DATA_HOME: join(home, ".data"),
      XDG_CACHE_HOME: join(home, ".cache"),
      OPENCODE_DISABLE_AUTOUPDATE: "1",
    },
  })
  return `${result.stdout ?? ""}${result.stderr ?? ""}`.trim()
}
const opencodeVersion = probeVersion()
const isV2 = /\bv2\./.test(opencodeVersion)

run([
  [
    "opencode plugin file://<pkg> creates both opencode.json and tui.json with same spec",
    () => {
      if (!hasOpenCode) {
        console.log("skip - opencode not on PATH")
        return
      }
      if (isV2) {
        console.log(
          `skip - opencode is v2 (${opencodeVersion}): no project-local \`opencode plugin <spec>\` install`,
        )
        return
      }
      const home = mkdtempSync(join(tmpdir(), "oc-install-home-"))
      const proj = mkdtempSync(join(tmpdir(), "oc-install-proj-"))
      const isoEnv = {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        HOME: home,
        XDG_CONFIG_HOME: join(home, ".config"),
        XDG_DATA_HOME: join(home, ".data"),
        XDG_CACHE_HOME: join(home, ".cache"),
        OPENCODE_DISABLE_AUTOUPDATE: "1",
      }
      const pkgPath = resolve(import.meta.dirname, "..")
      const spec = `file://${pkgPath}`

      const result = spawnSync("opencode", ["plugin", spec], {
        cwd: proj,
        env: isoEnv,
        encoding: "utf-8",
        timeout: 30_000,
      })
      assertEqual(result.status, 0, `opencode plugin failed: ${result.stderr || result.stdout}`)

      // Installer writes to <proj>/.opencode/* when inside a project dir
      const serverPath = join(proj, ".opencode", "opencode.json")
      const tuiPath = join(proj, ".opencode", "tui.json")
      assert(existsSync(serverPath), `missing ${serverPath}`)
      assert(
        existsSync(tuiPath),
        `missing ${tuiPath} — server+tui targets not detected from exports["./tui"]`,
      )

      const server = JSON.parse(readFileSync(serverPath, "utf-8")) as { plugin?: string[] }
      const tui = JSON.parse(readFileSync(tuiPath, "utf-8")) as { plugin?: string[] }
      assert(Array.isArray(server.plugin), "opencode.json plugin must be an array")
      assert(Array.isArray(tui.plugin), "tui.json plugin must be an array")
      assertEqual(server.plugin, tui.plugin, "both configs must carry the same spec")
      assert(server.plugin[0] === spec, `expected spec ${spec}, got ${server.plugin[0]}`)

      // Global HOME stays at empty opencode.jsonc (project-local install)
      // and no stray tui.json in global config
      const globalTui = join(home, ".config", "opencode", "tui.json")
      assert(
        !existsSync(globalTui),
        "global tui.json must not be created for project-local install",
      )
    },
  ],
  [
    "published artifact would contain server, tui and gui (npm pack dry-run)",
    () => {
      // Validate via npm pack --dry-run that the three host bundles are included.
      // `npm pack` writes scratch files into the npm cache, so point it at a
      // throwaway one: the assertion is about the packed file list, and a
      // read-only or shared ambient cache must not turn that into a failure.
      const cache = mkdtempSync(join(tmpdir(), "oc-install-npm-"))
      const packed = spawnSync("npm", ["pack", "--dry-run"], {
        encoding: "utf-8",
        timeout: 15_000,
        env: { ...process.env, npm_config_cache: cache },
      })
      const out = (packed.stdout || "") + (packed.stderr || "")
      assert(out.includes("dist/tui.js"), "npm pack must include dist/tui.js")
      assert(out.includes("dist/index.js"), "npm pack must include dist/index.js")
      assert(
        out.includes("dist/gui/plugin.toml"),
        "npm pack must include the GUI plugin manifest dist/gui/plugin.toml",
      )
      assert(
        out.includes("dist/gui/init.js"),
        "npm pack must include the GUI bundle dist/gui/init.js",
      )
    },
  ],
  [
    "bare opencode TUI sidebar renders Rates & usage without manual tui.json (zero-step)",
    async () => {
      // Server plugin enriches the selected model with options.cmd via snapshot+deals;
      // TUI plugin's ratesUsageRows then renders Tier/allowance etc. without any hand-written tui.json.
      const { MODEL_SNAPSHOT } = await import("../src/catalog/snapshot.js")
      const { autoRegister } = await import("../src/plugin/models.js")
      const { resolveProviderNpm } = await import("../src/plugin/version.js")
      const { enrichCommandCodeModels } = await import("../src/rates-usage/index.js")
      const { ratesUsageRows } = await import("../src/rates-usage/tui.js")
      // Simulate the config hook's auto-registration + enrichment pipeline,
      // provider specifier included, so the simulation cannot drift from the
      // entry (issue #152).
      const config: any = {}
      autoRegister(config, MODEL_SNAPSHOT, {
        npm: resolveProviderNpm(),
        name: "Command Code",
        baseURL: "http://test",
      })
      enrichCommandCodeModels(config)
      // Pick a model known to have deals data (claude-sonnet-5 has premium tier + pro allowance)
      const model = config.provider?.commandcode?.models?.["claude-sonnet-5"]
      assert(model, "enriched config must contain claude-sonnet-5")
      assert(model.options?.cmd, "model.options.cmd must be injected by enrichment")
      const rows = ratesUsageRows(model)
      assert(rows.length > 0, "ratesUsageRows must return visible rows without manual tui.json")
      const labels = rows.map(([k]) => k)
      assert(labels.includes("Tier"), "ratesUsageRows must include Tier when TUI is auto-delivered")
      // When catalog is unavailable the banner still makes the panel visible
      const emptyRows = ratesUsageRows({ options: { cmd: { unavailable: true } } } as any)
      assert(
        emptyRows.some(([k]) => k.startsWith("Deals unavailable")),
        "unavailable banner must keep panel visible",
      )
    },
  ],
])
