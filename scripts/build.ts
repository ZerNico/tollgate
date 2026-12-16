// Bundles the server into dist/main.js. Effect and the rest are inlined. camoucore and
// playwright-core stay external, since they load their own data files at runtime.
import { build } from "esbuild"

await build({
  entryPoints: ["src/main.ts"],
  outfile: "dist/main.js",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  external: ["camoucore", "camoucore/*", "playwright-core"],
  // Some bundled dependencies are CommonJS and call require().
  banner: { js: "import { createRequire as __tgCreateRequire } from 'node:module'; const require = __tgCreateRequire(import.meta.url);" },
  logLevel: "info",
})
