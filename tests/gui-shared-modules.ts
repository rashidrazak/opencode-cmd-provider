// tests/gui-shared-modules.ts — the OpenCode Desktop Psychoscript host's
// injected-module allowlist (contract 1.22, ADR-0026): a plugin bundle may
// require only the modules the host injects — `@opencode/plugin`,
// `@opencode/ui`, `@rune/ui`, and `@rune/signal` (the host also resolves
// `@self/*` for its own local-module loader, which our esbuild bundle does not
// use). A require of anything else fails the load. Two guards use this
// predicate:
//
//   - tests/gui-panel.test.ts evaluates the built bundle through a `require`
//     that serves only host modules and fails on any other require;
//   - tests/contract.test.ts scans the artifact's require targets textually.
//
// scripts/build-gui.mjs keeps `@opencode/*` and `@rune/*` external, so the
// bundle's require set is exactly the host-module set its code imports.
const DESKTOP_HOST_MODULES: readonly string[] = [
  "@opencode/plugin",
  "@opencode/ui",
  "@rune/ui",
  "@rune/signal",
]

export function isDesktopHostModule(id: string): boolean {
  return DESKTOP_HOST_MODULES.includes(id)
}
