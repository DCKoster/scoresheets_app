# Scoresheets MCP

A local MCP server that lets an AI assistant read and record scores in your private Scoresheets groups. It signs in to the existing `/api` with your username and login code, so it has the same access as your account. **Local scoresheets** live only in the browser and are not available.

## Set up

Requires Node.js 22.12 or later.

```sh
cd mcp
npm ci
claude mcp add scoresheets --scope user \
  -e SCORESHEETS_USERNAME=<username> -e SCORESHEETS_CODE=<login-code> \
  -- node "$PWD/src/index.js"
```

Set `SCORESHEETS_URL` to use another deployment. The default is `https://scoresheet.dckoster.com`. The login code is stored in your MCP client's configuration in plain text.

## Tools

| Tool | Purpose |
| --- | --- |
| `list_groups` | Your account and groups |
| `get_group` | Context for recording: members, known guests, games and their scoring, Mario Kart 8 tracks and rules |
| `list_sessions`, `get_session` | Full history with filters and paging, or one scorecard |
| `get_statistics` | Wins and averages per game, and head-to-head |
| `get_elo` | Mario Kart 8 Elo standings |
| `record_session` | Save a new session |
| `update_session` | Append rounds or races, or replace the scores |
| `delete_session` | Delete a session |

Managing members, login codes and game templates stays in the app.

## Test

`npm test` runs the unit tests. For the end-to-end check, start the backend and create an owner as described in the [main README](../README.md#private-groups-on-cloudflare), then run:

```sh
npm run verify -- http://localhost:8787 /tmp/scoresheets-owner.json
```
