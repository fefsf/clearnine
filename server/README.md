# ClearNine Leaderboard (Windows)

Listens on `0.0.0.0:45589`. Cloudflare should send `https://c9.heezynet.com` here.

Hidden 24/7 (no console window): run once

```powershell
powershell -ExecutionPolicy Bypass -File D:\Projects\ClearNine\server\install-startup.ps1
```

Approve the administrator prompt. That registers a Task Scheduler job that starts with Windows, whether or not anyone is signed in, and checks every 5 minutes. It launches `node` hidden.

Run it again after changing the server code: it restarts a server that is already running.

Output is appended to `logs/server.log`, so what a crash printed is still there after a restart. Past 1 MB the file moves to `server.old.log`.

Foreground debug (visible window): `start.cmd`

Health: `https://c9.heezynet.com/health` → `{"ok":true,"service":"clearnine-board"}` (the port is not included).

## Submit token

`X-C9-Token` (or `Authorization: Bearer`) is a public speed bump. The same value ships in the app, so it only slows casual scripts. It is not a secret. Leave it in place so already-installed builds can still post.

## Rate limits

Score posts are limited per device id (40/hour) and per IP (60/hour). Every request except CORS preflight shares a looser per-IP cap (600/hour). Counts live in memory and reset when the process restarts.

`X-Forwarded-For` is ignored unless `C9_TRUST_PROXY=1` and the request comes from this PC or a private network address. `start.cmd` and `start-hidden.ps1` set it because the Cloudflare tunnel connects from the local network and appends the client address it saw. The limiter uses the **right-most** hop. A client that reaches the port straight from the internet cannot pick a bucket by sending the header. If Cloudflare is ever pointed at this port without a tunnel, `clientIp` in `index.mjs` must also accept Cloudflare's own addresses, or all players share its few buckets.

## Scores

`deviceId` is required (8–64 printable characters). The old shared `c9-anonymous` id is rejected. If the phone cannot persist an id, the app uses a random in-memory id for that session instead.

Posting under a new name renames that device's row on the board, even when the score is no better.

`periodKey` must be empty for classic and blitz, `YYYY-MM-DD` for daily, or `YYYY-Www` for weekly (the shapes the client sends). Dated boards are pruned to the newest 60 daily dates and 60 weekly keys. Request bodies are capped at 4 KB.

## Score files

Scores live in `data/scores.json`. Each save first keeps the previous file as `data/scores.backup.json`.

- **Damaged `scores.json`:** it is renamed to `scores.damaged-<time>.json` and the backup is loaded.
- **Damaged, with no good backup:** the server refuses to start and leaves the files alone, so a new post cannot overwrite scores that might be recovered. The reason is in `logs/server.log`. Repair or restore the file, or move it away to start empty.
- **To clear the board on purpose:** stop the server and move both files away.
