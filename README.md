<h1 align="center"><img src="assets/logo/wordmark.svg" alt="tollgate" width="360"></h1>

Self-hosted hCaptcha solving with a YesCaptcha-compatible API, a stealth browser and the vision model you choose.

tollgate opens the hCaptcha widget for a site key in [Camoucat](https://github.com/daijro/camoucat) (an anti-detect Firefox build), reads each challenge round, asks an OpenAI-compatible vision model what to click or drag, carries it out with human-like mouse movement and returns the token. Clients that already speak the YesCaptcha / anti-captcha task API only need a different base URL.

- **Drop-in API.** `createTask`, `getTaskResult` and `getBalance` in the YesCaptcha format, so existing clients work unchanged.
- **Your model.** Any OpenAI-compatible Chat Completions endpoint with image input. Nothing is sent anywhere else.
- **Same IP as the caller.** `HCaptchaTask` solves through the proxy you pass, so the token comes from the IP that submits it.
- **See what happened.** Every solve saves its challenge images, the model's answer and the result under `runs/<taskId>/`.
- **Generic core.** Challenges are read into one shape (instruction, image, layout) and answered as clicks, drags or tile picks. hCaptcha is the first provider.

## Status

Early. hCaptcha only. Point (click the matching objects), drag (move a piece) and tile grid challenges are handled. hCaptcha changes its challenge types often, so expect rounds it can't read yet.

The vision model decides whether it answers. tollgate tells the model plainly that it is looking at a CAPTCHA challenge, and some hosted models decline that. If yours does, the task fails with `ERROR_CAPTCHA_UNSOLVABLE` and the model's reply in `errorDescription`. Use a model that accepts the task in that case.

Solving CAPTCHAs can break a site's terms of service. Use it for your own accounts and systems.

## Install a release

```sh
docker run -d --name tollgate -p 127.0.0.1:8000:8000 \
  -e CLIENT_KEY=$(openssl rand -hex 16) \
  -e MODEL_URL=https://your-endpoint.example/v1 \
  -e MODEL_NAME=your-vision-model \
  -e MODEL_KEY=sk-... \
  -v tollgate-data:/data \
  ghcr.io/byzeni/tollgate:latest
```

The image (amd64 and arm64, about 3 GB unpacked) contains the server bundle, the Camoucat browser with its fingerprint data and the system libraries it needs. To save about 1 GB it keeps only the fonts a Windows fingerprint uses. Build with `--build-arg BROWSER_OS=macos` (or `linux`) for another OS.

Keep the port private: anyone with the client key can spend your model budget.

## Use it from Orbiter

In Orbiter's Accounts window, Tools → Captcha solver…: pick YesCaptcha, set the API URL to tollgate (for example `http://tollgate:8000` on the same Docker network) and the API key to tollgate's `CLIENT_KEY`. Test key checks both. Orbiter then calls tollgate directly and passes each account's proxy in the task, so the solve comes from that account's IP.

## Start locally

Needs Node 24 and pnpm.

```sh
pnpm install
pnpm fetch-browser   # downloads Camoucat once
cp .env.example .env # then fill in CLIENT_KEY and the MODEL_* values
pnpm start
```

It listens on `http://127.0.0.1:8000`.

## Configuration

| Variable | Default | |
| --- | --- | --- |
| `CLIENT_KEY` | (required) | The key callers send as `clientKey`. |
| `MODEL_URL` | (required) | OpenAI-compatible base URL, including `/v1`. |
| `MODEL_NAME` | (required) | A model that accepts images. |
| `MODEL_KEY` | (required) | API key for that endpoint. |
| `VISION_SYSTEM_PROMPT` | (built in) | Replaces the vision step's system prompt. The answer formats in it must stay, since the answer is parsed as that JSON. |
| `HOST` | `127.0.0.1` (`0.0.0.0` in the image) | Listen address. |
| `PORT` | `8000` | Listen port. |
| `LOCALE` | `de-DE` | Browser locale and challenge language. The browser's timezone is the host's (`TZ`): no GeoIP lookup of the proxy's exit IP, so keep both matching the proxies' country. |
| `BROWSER_OS` | `windows` | The OS the browser fingerprint claims to be (`windows`, `macos`, `linux`). The image only ships the fonts for its build-time `BROWSER_OS`. |
| `HEADLESS` | `true` | `false` shows the browser window (local runs). |
| `BROWSER_IDLE` | `5 minutes` | An unused browser closes after this and frees its memory. The next solve starts a new one, which takes a few seconds. |
| `CONCURRENCY` | `2` | Solves at once. More wait in line. |
| `SOLVE_TIMEOUT` | `170 seconds` | Per solve, then `ERROR_CAPTCHA_TIMEOUT`. |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error`. `debug` adds every HTTP request and the model's answers. |
| `LOG_FORMAT` | `logfmt` | One line per entry: `logfmt` or `json`. `pretty` is easier to read in a terminal. |
| `RUNS_DIR` | `runs` (`/data/runs` in the image) | Where each solve's images and answers go. |

## API

All endpoints take and return JSON. Errors come back with HTTP 200 and `errorId: 1`, as YesCaptcha clients expect.

### `POST /createTask`

```json
{
  "clientKey": "…",
  "task": {
    "type": "HCaptchaTaskProxyless",
    "websiteURL": "https://www.example.com/",
    "websiteKey": "00000000-0000-0000-0000-000000000000",
    "isInvisible": false,
    "enterprisePayload": { "rqdata": "…" }
  }
}
```

`isInvisible` and `enterprisePayload` are optional. For `"type": "HCaptchaTask"`, add `proxyType` (`http`, `socks5`), `proxyAddress`, `proxyPort` and optionally `proxyLogin` and `proxyPassword`. The browser then goes through that proxy.

Answer: `{ "errorId": 0, "taskId": "…" }`.

### `POST /getTaskResult`

`{ "clientKey": "…", "taskId": "…" }`. While solving: `{ "errorId": 0, "status": "processing" }`. Done:

```json
{
  "errorId": 0,
  "status": "ready",
  "solution": { "gRecaptchaResponse": "P1_…", "token": "P1_…", "userAgent": "Mozilla/5.0 …" }
}
```

Submit the token with the same user agent (and from the same IP, if you passed a proxy). Results are kept for 10 minutes.

Error codes: `ERROR_KEY_DOES_NOT_EXIST`, `ERROR_TASK_NOT_SUPPORTED`, `ERROR_BAD_PARAMETERS`, `ERROR_NO_SUCH_CAPCHA_ID`, `ERROR_CAPTCHA_UNSOLVABLE`, `ERROR_CAPTCHA_TIMEOUT`, `ERROR_PROXY_CONNECT_REFUSED`.

### `POST /getBalance`, `GET /health`

`getBalance` answers `{ "errorId": 0, "balance": 0 }` for a valid key (clients use it to test the key). `health` answers `{ "status": "ok" }`.

## How a solve works

1. A fresh browser context (its own fingerprint, and the task's proxy) opens `websiteURL`. tollgate answers that request itself with a page holding only the widget for `websiteKey`, so hCaptcha sees the real origin without the site's scripts, banners or overlays.
2. It clicks the checkbox (or runs an invisible widget) and waits for a challenge. If the widget doesn't load, the page is opened again, up to three times.
3. Each round: the instruction is read as text and the challenge picture is cut out below hCaptcha's instruction banner. Both go to the model, which answers with points to click, drags, or tile indices.
4. The answer is mapped from image pixels to the page and carried out, then the round is submitted. This repeats until hCaptcha hands out a token, reports an error, or 8 rounds pass.

`runs/<taskId>/` holds `0-page.png`, and per round `<n>-challenge.png`, `<n>-answer.json` and `<n>-clicked.png`.

## Development

```sh
pnpm check   # typecheck, tests and the bundle
```

Locally the code runs as TypeScript directly on Node 24 (type stripping). `pnpm build` bundles it into `dist/main.js` with esbuild, which is what the image runs, so only `camoucore` and `playwright-core` are runtime dependencies. Built with [Effect 4](https://effect.website). `src/providers/hcaptcha.ts` is the widget logic, `src/vision.ts` the model call, `src/tasks.ts` the queue and `src/main.ts` the HTTP API.

Releases use [Release Please](https://github.com/googleapis/release-please): conventional commits on `main` open a release PR. Merging it tags the version, publishes the GitHub release and pushes `ghcr.io/byzeni/tollgate:<version>` and `:latest`.

## License

[MIT](LICENSE)
