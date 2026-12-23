# scoresheets_app

Scoresheets is an offline-first browser app for tracking game scores. After the app has loaded once, you can record games and browse your history offline in **Local scoresheets** without an account. Those scorecards and custom templates live in your browser.

Private groups share data through a Cloudflare D1 database under the deployment owner's Cloudflare account. The Scoresheets owner manages accounts, memberships, and group templates. If you've already loaded a group, you can save matches while offline. Pending changes sync when the same account reconnects.

See the [database and account design](docs/database-choices.md).

## Start here

Use the small browser app in [web_app](web_app).

### Web app quick run

1. Serve the app from the project root with `npm start`, then open <http://localhost:8000>.
2. Choose English or Dutch and create a session for Take 5!, Pick-omino/Regenwormen, or a custom game template.
3. Saved sessions and custom games are stored in browser local storage.

### Backup and install

In **Local scoresheets**, use **Export backup** in Session History to save your sessions and custom games as JSON. **Import backup** validates the whole file first and merges records that do not conflict with local IDs or game names. Imported records are stored in your browser.

While signed in and online, use **Copy to group** for a single local session or **Select sessions** → **Copy sessions** for a batch in **Session History**. Choose the destination group and review the player links. The app preselects unambiguous name matches and lets you use guests or choose a member. The owner can also create a new account for a player or for all unmatched players at once. Copy the displayed usernames and login codes before closing the dialog, and share them privately.

The batch uses the same player choices across the selected sessions. The app checks whether sessions fit the group limits before creating accounts for them. The group copies keep the original dates and scoring rules without changing your local history. Already copied sessions are skipped, even from overlapping backups on different devices. If some sessions fail, you can retry the remaining ones from the same dialog. If a connection drops just after an account is created, retry in the same dialog to review the matching account and confirm issuing a replacement code.

Choose **Shared seat** in the copy dialog or when picking players for a new group session. Select two group members who played one position. The session keeps one score for the pair, with no separate account and no credit to either member’s solo stats. See the [Mario Kart 8 Elo rules](docs/elo.md).

To install the app, open it through the local server (or another HTTPS/local development server) in a browser that supports PWAs and use its Install App option. After the first load, turn off the network and reload or navigate within the app to verify the offline shell works.

When changing files listed in `web_app/service-worker.js`, increment `CACHE_VERSION` so installed copies fetch the new shell on their next visit.

Run the dependency-free automated tests with `npm test`.

See [Composable Scoring Architecture](docs/composable-scoring-architecture.md) for advanced scoring ideas that remain deferred.

### Private groups on Cloudflare

The app and `/api` run on the same Workers origin. For local group development, use Node.js 22.12 or later.

1. Run `npm ci`. In an ignored `.dev.vars` file, set `OWNER_RECOVERY_KEY` to a random secret generated with `openssl rand -hex 32`.
2. Run `npm run db:local`, then `npm run dev`. Wrangler uses a local D1 database.
3. Create the first owner and save their credentials to a new private file.

   ```sh
   npm run owner:recover -- http://localhost:8787 .dev.vars /tmp/scoresheets-owner.json owner "Owner"
   ```

4. Sign in with the username and login code. In **Manage groups**, create a group and add members by username. Enter a display name for a new account and optionally an email for contact. Copy the displayed code and share it privately with the username. Adding the same username to another group keeps its code. Replacing a code signs that account out everywhere. Sessions expire after seven days.

Signing out removes cached group history from that browser profile. If there are pending changes, the app asks for confirmation and keeps those changes for the same account to upload after signing back in.

The `preview` and `production` Wrangler environments bind separate D1 databases. For preview, apply `npm run db:preview` and run `npm run deploy:preview` with authorized Wrangler credentials. The login-code migration assigns each existing account the username `account-<account ID>` and invalidates old password sessions and links. Recover the existing owner, then issue new member codes from their group's roster. Account IDs, memberships, match history, and local queues stay in place.

To recover an existing owner, set a temporary `OWNER_RECOVERY_KEY` secret in the target environment, run the command below, then delete the deployment secret. For preview, use `npx wrangler secret put OWNER_RECOVERY_KEY --env preview` and `npx wrangler secret delete OWNER_RECOVERY_KEY --env preview`. Keep version URLs disabled while provisioning the secret so a previous Worker version cannot continue to accept it. The command keeps the owner's identity and writes the replacement code to a new file with owner-only permissions.

```sh
npm run owner:recover -- <origin> <recovery-key-file> <new-owner-credentials-file>
```

Run `npm test` and `npm run build` before deployment. With a disposable backend and a file containing its recovery key, run the API and browser checks as follows. The API check rotates the owner's code. Keep the fixture file outside the repository.

```sh
npx playwright install chromium --only-shell
npm run verify:cloud -- http://localhost:8787 .dev.vars /tmp/scoresheets-fixtures.json
npm run verify:browser -- http://localhost:8787 /tmp/scoresheets-fixtures.json
```

See the [preview verification report](docs/preview-login-code-verification.md) for measured CPU and the Workers Free rollout gate.

### Read-only MCP for ChatGPT, Claude.ai and Claude Code

The Worker exposes a Streamable HTTP MCP endpoint at `/mcp`, protected by OAuth with the Scoresheets owner account. It provides eight read-only tools for synced private groups, players, game templates, saved matches, statistics, and Mario Kart Elo. The MCP and the website use the same scoring rules and data.

To enable it on an environment, apply the D1 migrations, configure the OAuth client, and deploy the Worker. Set `MCP_CLIENT_ID` to a client identifier of your choice and `MCP_CLIENT_SECRET` to a random secret of at least 32 characters (for example, generate one with `openssl rand -hex 32`). Store both as Wrangler secrets in that environment. The default exact OAuth callbacks are `https://chatgpt.com/connector_platform_oauth_redirect` (ChatGPT) and `https://claude.ai/api/mcp/auth_callback` (Claude.ai). To use other HTTPS callbacks, set `MCP_REDIRECT_URI` to a comma-separated list of exact URLs; it replaces both defaults. Native clients such as Claude Code may also use a loopback callback, `http://localhost:<port>/callback` or `http://127.0.0.1:<port>/callback`, on any port. The production resource is `https://scoresheet.dckoster.com/mcp`.

For the preview environment, run the following after configuring Wrangler access. Use `production` as the environment when deploying the verified build to production.

```sh
npx wrangler d1 migrations apply DB --env preview --remote
npx wrangler secret put MCP_CLIENT_ID --env preview
npx wrangler secret put MCP_CLIENT_SECRET --env preview
npm run deploy:preview
```

In [ChatGPT Plugins](https://chatgpt.com/plugins), add a custom MCP server with the deployed endpoint as the server URL, OAuth authentication, and the same client ID and secret. In Claude.ai, add a custom connector with the same URL, and enter the client ID and secret under advanced settings. For Claude Code, run the following; it asks for the secret (or reads it from `MCP_CLIENT_SECRET`) and keeps it in secure storage. Then run `/mcp` in Claude Code and choose Authenticate.

```sh
claude mcp add --scope user --transport http --client-id <MCP_CLIENT_ID> --client-secret scoresheets https://scoresheet.dckoster.com/mcp
```

Sign in with the Scoresheets owner username and login code when prompted. The OAuth scope is `scoresheets:read`. Connections use one-hour access tokens and rotating refresh tokens for up to 30 days. Replacing the owner's login code revokes all of the owner's MCP credentials. OAuth metadata and consent are available only when the client is configured.

Tools use stable group, session and game IDs. Competitor keys from `list_players` and session participants allow precise filtering, including guest and shared-seat identities. Date-only filters are inclusive UTC dates. `list_sessions` returns a `next` cursor for the next page. `get_elo` uses all confirmed Mario Kart history and supports optional session-specific changes and paginated race history.

For local verification, use a fresh temporary D1 database and test-only values for `OWNER_RECOVERY_KEY`, `MCP_CLIENT_ID` and `MCP_CLIENT_SECRET` in an ignored environment file. Run the existing cloud verification first to generate fixtures, then the MCP verification using the same Worker and files.

```sh
npm run verify:cloud -- http://localhost:8787 /tmp/scoresheets-test.env /tmp/scoresheets-fixtures.json
npm run verify:mcp -- http://localhost:8787 /tmp/scoresheets-test.env /tmp/scoresheets-fixtures.json
```

Both verification scripts rotate the disposable owner's login code. The MCP script also creates a Mario Kart session and verifies token exchange, permissions, history pagination and analytics through an official MCP SDK client.
