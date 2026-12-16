import { describe, expect, it } from "@effect/vitest"
import { proxyOf } from "../src/proxy.ts"

describe("proxyOf", () => {
  it("builds the proxy of an HCaptchaTask", () => {
    expect(proxyOf({
      type: "HCaptchaTask",
      proxyType: "HTTP",
      proxyAddress: "10.0.0.2",
      proxyPort: 8888,
      proxyLogin: "u",
      proxyPassword: "p",
    })).toEqual({ server: "http://10.0.0.2:8888", username: "u", password: "p" })
  })

  it("has none for proxyless tasks or a missing address", () => {
    expect(proxyOf({ type: "HCaptchaTaskProxyless", proxyAddress: "10.0.0.2", proxyPort: 1 })).toBeUndefined()
    expect(proxyOf({ type: "HCaptchaTask", proxyPort: 1 })).toBeUndefined()
  })
})
