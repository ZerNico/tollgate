// Deletes the Camoucat font groups a fingerprint OS never reads (about 1 GB for Windows).
// Camoucat stores each font once, in a folder named after the OSes that use it, and fonts/groups.json
// lists which folders each OS reads. Usage: node scripts/prune-fonts.ts windows|macos|linux
import { readdirSync, readFileSync, rmSync, statSync } from "node:fs"
import { dirname, join } from "node:path"
import { launchPath } from "camoucore/camoucat/pkgman.js"

const os = process.argv[2]
const key = ({ windows: "win", macos: "mac", linux: "lin" } as Record<string, string>)[os ?? ""]
if (!key) throw new Error("usage: prune-fonts.ts windows|macos|linux")

const fonts = join(dirname(launchPath()), "fonts")
const readBy: string[] = JSON.parse(readFileSync(join(fonts, "groups.json"), "utf8")).readBy?.[key] ?? []
if (readBy.length === 0) throw new Error(`groups.json lists no font groups for ${os}`)

for (const group of readdirSync(fonts)) {
  const path = join(fonts, group)
  if (statSync(path).isDirectory() && !readBy.includes(group)) {
    rmSync(path, { recursive: true })
    console.log(`removed fonts/${group}`)
  }
}
console.log(`kept ${readBy.join(", ")} for ${os}`)
