# Observer

Polls the five checks for both sides and shows them as stage lights. Node 24, built-in
modules only (the real checks bring the AWS SDK from `../package.json`).

## Run

```bash
# real race (from 98-ai-race/, after `npm ci` and an SSO login on the host)
AWS_PROFILE=race-observer node observer/server.mjs

# simulation: no AWS, fake race in ~1–2 min; --speed 10 = ten times faster
node observer/server.mjs --simulate
node observer/server.mjs --simulate --speed 10     # or SIMULATE=1 SPEED=10
```

Open <http://127.0.0.1:8787/>. Env: `PORT` (default `8787`), `HOST` (default `127.0.0.1`).
State changes (light green/red, finish, start, reset) are logged to stdout.

Start and reset from the host shell instead of the keys: `scripts/race-start` and
`scripts/race-start --reset` (target `OBSERVER_URL`, default `http://127.0.0.1:8787`).

Checks run only after start, every 3 s, both sides in parallel and independently. If a
side's previous check is still running, that side skips the tick. If `checks/checks.mjs`
can't be loaded, every light shows the error and the import is retried on the next tick.

## Keys

| Key | |
|---|---|
| `s` | start the race (`POST /start`) |
| `d` | debug view: check detail, first-green time per light, last check, key hints |
| `t` | timeline for the reveal: first-green time per wave, both sides on one time axis (`Esc` back) |
| `r` `r` | reset: press `r` twice within 3 s |

## Lights

| Look | Meaning |
|---|---|
| hollow grey ring | pending: not green yet |
| green disc ✓ | check passes |
| red disc ✗ | failing: was green before and now fails (e.g. a resource being replaced), or E2E fails while API is green |
| amber dashed ring ? | unknown: the check itself failed (credentials, AWS throttling), so the observer can't tell |

A banner above the lights says why: red "observer can't see AWS: credentials expired?" for
credential errors (re-login: `aws login --profile race-observer`; the lights recover on the
next tick), amber "checks failing" for anything else. The server log shows `ALERT` lines. An
unreachable API endpoint (fresh DNS name) counts as red, not as unknown.

The timer runs from start and freezes when E2E first turns green (`finishedAt` latches; a later
red E2E shows red but does not restart the timer). The header then turns green, and 🏆
marks the side that finished first.

## Endpoints

| | |
|---|---|
| `GET /` | dashboard (`public/`) |
| `GET /status` | `{ startedAt, now, mode, sides: { tf, pulumi } }`, see [CONTRACT](../CONTRACT.md#observer-http-api) |
| `POST /start` | start, if not started yet → `204` |
| `POST /reset` | clear everything → `204` |

```bash
curl -X POST localhost:8787/start
curl -s localhost:8787/status | jq '.sides[] | {label, finishedAt, lights: [.lights[] | .ok]}'
curl -X POST localhost:8787/reset
```

`/status` carries two fields beyond the contract: `mode` (`real` or `simulate`) and
`sides.*.checkedAt` (time of the last finished check).
