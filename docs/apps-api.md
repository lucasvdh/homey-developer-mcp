# Athom apps API

What this server uses of Athom's apps API, and what we learned about it. The API is not documented for third parties; this is based on its public specification and on real responses.

- Base URL: `https://apps-api.athom.com/api/v1`
- Specification (Swagger 2.0, public): `https://apps-api.athom.com/api/v1/specification.json`

## Authentication

1. Take the account's **Personal Access Token** (starts with `pat-`, shown on [tools.developer.homey.app/me](https://tools.developer.homey.app/me)).
2. `POST https://api.athom.com/delegation/token?audience=apps` with `Authorization: Bearer <PAT>`. The body of the response is a JSON string: a JWT.
3. Call the apps API with `Authorization: Bearer <JWT>`.

The JWT expires; `AthomApi` reads `exp` from its payload and requests a new one a minute before. On a 401 or 403 it drops the cached JWT. The delegation request can redirect, which is why `AthomApi` uses `follow-redirects`.

## Endpoints in use

| Endpoint | Used for |
|---|---|
| `GET /app/me` | The account's own apps |
| `GET /org`, `GET /org/{orgId}` | Developer Organizations and their apps (as ids or full objects) |
| `GET /app/{appId}` | An organization app that is listed only by id |
| `GET /app/{appId}/build` | Builds, with `crashes` (without diagnostic reports) and `installs` per build |
| `GET /app/{appId}/build/{buildId}/crash` | Crashes, unhandled rejections and diagnostic reports |
| `GET /app/{appId}/install/stats` | Installs per day |
| `GET /app/{appId}/drivers/stats` | Installs per driver per day |
| `GET /app/{appId}/build/{buildId}` | State of a build, with `stateMeta` explaining a failed processing |
| `GET /app/{appId}/build/{buildId}/submission/comment` | The reviewer's comments |
| `GET /app/{appId}/build/{buildId}/agent-review` | Athom's AI review of the build |

Write endpoints, only with `HOMEY_MCP_ALLOW_WRITE`. They answer `204 No Content`.

| Endpoint | Body | Used for |
|---|---|---|
| `POST /app/{appId}/build/{buildId}/channel` | `{"channel": "test"}` or `{"channel": "live"}` | Releasing a build. Live is only accepted after approval. |
| `POST /app/{appId}/build/{buildId}/submission` | `{"autoRelease": false}` | Submitting for certification. The developer site defaults `autoRelease` to `true`. |
| `POST /app/{appId}/build/{buildId}/submission/retract` | none | Withdrawing from review |

The channel values come from the developer site's bundle (`handlePublishToTest` and `handlePublishToLive`); the specification only says `channel` is a string.

## Build states

From the developer site's bundle: `waiting_for_files` → `processing` (or `processing_failed`) → `draft` → `test` → `in_review` → `reviewed_approved` or `reviewed_rejected` → `live` → `superseded`. The developer site shows `stateMeta` as the reason when processing failed. The site polls the AI review every 30 seconds while a build page is open.

A build's `crashes` count does not include diagnostic reports: a build with `crashes: 0` can still return reports from its crash endpoint.

## The crash endpoint

`GET /app/{appId}/build/{buildId}/crash` returns an array of:

```json
{
  "count": 39,
  "homeyVersion": "10.0.8",
  "stack": "…",
  "createdAt": "2023-10-14T15:38:20.180Z",
  "updatedAt": "2023-10-14T16:16:32.062Z"
}
```

`count` is how often this exact `stack` occurred; `createdAt` is the first and `updatedAt` the last time. Three kinds of entries share this shape, told apart by how `stack` opens.

### Diagnostic report

Sent by a user with *Create diagnostics report* in the app's settings. Always `count: 1`.

```text
Note: this log has been manually submitted by a user.
    Log ID: <uuid>

    User Message:
    <what the user typed, may span lines and contain blank lines and other ids>

    stdout:
    <the app's stdout>

    stderr:
    <the app's stderr, or n/a>
```

The Log ID is the one the user is shown and the one in the report e-mail. `parseDiagnosticReport` takes it from above the user message, also accepts `---- stdout ----` and `---- stderr ----` as section headers, treats `n/a` as empty and copes with a missing section.

### Unhandled rejection

```text
Note: this e-mail is sent because an unhandledRejection occurred in your app. Make sure to catch all errors, this might crash your app in the future. Stack trace attached below:

  Error: device_not_found
    at Remote Process
    at …
```

The process did not necessarily crash. Counts can run into the tens of thousands because every rejection is counted.

### Crash

Anything else: the stack trace itself, starting with the error line.

### Stack paths differ per Homey version

The same error can come with differently shaped paths, depending on the Homey version that reported it:

- SDK frames: `/node_modules/@athombv/homey-apps-sdk-v3/lib/Device.js:358:23` or `/opt/homey-client/system/manager/ManagerApps/AppProcess/node_modules/…/Device.js:1:4367` (minified, so different line and column numbers).
- App frames: `/app/drivers/remote/device.js:95:22` or `/drivers/remote/device.js:95:22`.

## What is not there

- **No id per crash entry.** The specification has `POST /app/crash/{crashId}/reply` (body: `subject`, `body`, `from`), but the crash response has no `_id`, so there is nothing to pass. Whether the Log ID of a diagnostic report works as `crashId` is unknown.
- **No separate endpoint for diagnostic reports.** They are only in the crash endpoint (see above).
- **No filter or pagination** on the crash endpoint; it returns all entries of a build.

## Related: the Homey (on-device) API

Not used by this server, but useful context. The bundle of tools.developer.homey.app contains the specification of the API every Homey serves:

- `POST /app/:id/crashlog` (`getAppStd`, scope `homey.app.readonly`): what *Create diagnostics report* calls on the user's Homey. Its result ends up in the crash endpoint above.
- `GET /std/:session` (`ManagerDevkit.getAppStdOut`): live output of an app run with the CLI.
- `POST /journalctl` (`ManagerSystem.sendLog`): the Homey's own diagnostics report, not an app's.

These run on a specific Homey and need a token for that Homey, not the apps API JWT.
