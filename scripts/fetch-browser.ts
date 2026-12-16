// Downloads the Camoucat browser (and its fingerprint data) by starting it once, so the first solve
// doesn't wait for it. Run in the Docker build and after `pnpm install`.
import { Camoucat } from "camoucore/camoucat"
import { ensureCamoucatInstalled } from "camoucore/camoucat/pkgman.js"

console.log(`Camoucat at ${await ensureCamoucatInstalled()}`)
const browser = await Camoucat({ headless: true, i_know_what_im_doing: true })
console.log(`Camoucat ${browser.version()} starts`)
await browser.close()
