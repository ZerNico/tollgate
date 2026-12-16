import type { Task } from "./api.ts"
import type { Proxy } from "./browser.ts"

/** The caller's proxy from an `HCaptchaTask`, as a Playwright proxy. None for proxyless tasks. */
export const proxyOf = (task: Task): Proxy | undefined => {
  if (task.type !== "HCaptchaTask" || !task.proxyAddress || task.proxyPort === undefined) return undefined
  const scheme = (task.proxyType ?? "http").toLowerCase()
  return {
    server: `${scheme}://${task.proxyAddress}:${task.proxyPort}`,
    username: task.proxyLogin,
    password: task.proxyPassword,
  }
}
