// Downloads the Camoucat browser, its fingerprint data and its GeoIP database, so the first solve
// doesn't wait for them. Run in the Docker build and after `pnpm install`. The GeoIP data matches a
// proxied browser's timezone and location to the proxy's exit IP, and is otherwise fetched on the
// first solve through a proxy.
import { Camoucat } from "camoucore/camoucat"
import { ensureCamoucatInstalled } from "camoucore/camoucat/pkgman.js"
import { downloadMmdb } from "camoucore/geolocation.js"

console.log(`Camoucat at ${await ensureCamoucatInstalled()}`)
await downloadMmdb()
console.log("GeoIP database downloaded")
const browser = await Camoucat({ headless: true, i_know_what_im_doing: true })
console.log(`Camoucat ${browser.version()} starts`)
await browser.close()
