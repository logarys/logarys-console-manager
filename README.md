# Logarys Console Manager

The NestJS console API manages users and pipelines, searches MongoDB logs, produces error reports and sends authenticated HTTP maintenance requests. Ingestor and Storage Manager handle the event stream. Console Manager needs no broker connection.

## Local development and tests

Use Node.js 24, OpenSSL and Docker Compose. The development stack publishes the API on `127.0.0.1:3000` and an unauthenticated MongoDB on `127.0.0.1:27017`. Use a private development machine with disposable data.

Generate the local settings once in a new checkout. The command refuses to overwrite an existing `.env`. Keep that file private and out of Git.

```bash
npm ci --ignore-scripts
(
  set -euC
  umask 077
  jwt=$(openssl rand -hex 32)
  password=$(openssl rand -hex 32)
  sed -e "s/^JWT_SECRET=$/JWT_SECRET=$jwt/" \
      -e "s/^ADMIN_PASSWORD=$/ADMIN_PASSWORD=$password/" .env.example >.env
)
```

Export your own local file into the shell running the HTTP tests. Compose loads `.env` itself, while the host test runner reads the shell environment.

```bash
set -a
. ./.env
set +a
docker compose config --quiet
npm run dev:up
docker compose up -d --wait
npm run test:unit
npm run test:functional
LOGARYS_QUERY_TEST_URI=mongodb://127.0.0.1:27017 node --test test/*.integration.mjs
npm run dev:down
```

The partition test creates and drops its own random database. The functional suite creates users, pipelines and sample logs. Run it only against a test environment. `npm test` runs the Compose lifecycle, unit tests and HTTP suite. Use `LOGARYS_CONSOLE_URL` to change the HTTP test target. If a command fails, `npm run dev:down` stops the stack. The MongoDB volume persists, so reuse the existing administrator password on subsequent runs.

For a host development process, start only MongoDB with `docker compose up -d --wait mongo`, export the same local settings and run `npm run start:dev`. Set the UI's `PUBLIC_CONSOLE_API_URL` to `http://localhost:3000` for this stack.

## Deployment and configuration

| Setting | Behavior |
| --- | --- |
| `APP_HOST`, `APP_PORT` | Bind address and port, defaulting to `0.0.0.0` and `3000`. |
| `MONGODB_URI`, `MONGODB_DATABASE` | Use an authenticated database shared with Storage Manager. Default database is `logarys`. |
| `MONGODB_TLS_CA_FILE` | Mount the trusted CA certificate read-only and set its in-container path to enable verified TLS in Console Manager. |
| `JWT_SECRET` | Required on every replica. Generate at least 32 random bytes and use a secret store. |
| `JWT_EXPIRES_IN_SECONDS` | Integer from 1 to 86,400, default 3,600. Invalid values stop startup. |
| `CONSOLE_UI_ORIGINS` | Comma-separated exact browser origins without paths or trailing slashes. Leave empty for same-origin requests. |
| `SESSION_COOKIE_SECURE` | Cookies are secure by default. Local HTTP requires both `false` and a non-production environment. |
| `ADMIN_INIT_ENABLED`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME` | First administrator bootstrap. The local Compose stack requires a password. |
| `LOGARYS_ENABLE_TEST_DATA_ENDPOINTS` | Enables administrator-only sample data creation. Enabled in the local test stack and disabled by default in the service. |

Serve the production console over HTTPS with `NODE_ENV=production`. Put browser and API on the same site for Strict SameSite cookies. Never expose the local Compose database, test endpoints or bootstrap settings in production. `GET /health/live` checks the process. `GET /health/ready` also probes MongoDB.

On a new deployment, enable administrator initialization once. It creates an administrator only if none exists and records a persistent completion marker. Disable initialization and remove the bootstrap credentials after first sign-in. Existing passwords are never overwritten by the initializer.

## Sessions and grants

- Browser clients send `POST /auth/session` with email and password, `X-Logarys-UI: 1` and credentials enabled. The response sets an HttpOnly cookie. Include the same header and credentials on subsequent calls.
- API clients send `POST /auth/login` with email and password, then use `Authorization: Bearer <accessToken>`.
- `POST /auth/logout` revokes the active session. Password changes, disabling an account and administrator role changes revoke all of its sessions. The server retains up to 64 session IDs per user and checks current grants on every request.
- During an upgrade, users sign in again. Assign pipeline IDs explicitly to existing regular accounts before reopening access.

Administrators use `GET /users`, `POST /users`, `PATCH /users/:id`, `PATCH /users/:id/disable` and `DELETE /users/:id`. Set `pipelineIds` when creating an account or replace its grants with a patch. For example, a patch can grant two pipelines.

```json
{"pipelineIds":["checkout","payments"]}
```

Regular users see only assigned pipelines and their events. An empty or missing list grants no access. Each list accepts up to 256 IDs. Source labels do not grant access. Regular users receive restricted fields and pipeline summaries. Administrators can read all pipelines and edit configuration. Pipeline writes require an explicit `security.mode`. Prefer header authentication with a unique source token.

All users can read and update their own name, email and password through `GET /users/me` and `PATCH /users/me`. Only administrators can change roles, status or grants.

## Read logs over MCP

Console Manager serves a stateless Streamable HTTP endpoint at `/mcp` and `/api/mcp`. Use the latter when the reverse proxy routes only `/api` to the console. Keep both paths behind the console's HTTPS and network access controls. No extra service, database account or sticky session is required.

1. Give a dedicated non-administrator account access to the required pipeline IDs. Sign in through `POST /auth/login` as described above.
2. Configure a Streamable HTTP client with the endpoint URL and `Authorization: Bearer <accessToken>` on every request. Use a secret store for the token. Browser session cookies are never accepted. Deployments can also enable the Keycloak flow below. A token retains its normal API permissions outside MCP.
3. Renew the token by signing in again after expiry. Use `POST /auth/logout` to revoke it. The server checks the session and current pipeline assignments on every request, including subsequent pages. Clients that send an `Origin` header must match an entry in `CONSOLE_UI_ORIGINS`.

| Tool | Inputs and results |
| --- | --- |
| `list_pipelines` | Returns up to 100 pipeline IDs and names. Pass a non-null `nextSkip` as `skip` to continue. |
| `search_logs` | Returns newest first with `count`, `items` and `nextCursor`. Use `limit` from 1 to 100 (default 20). Pass a non-null `nextCursor` as `cursor` with unchanged filters. |
| `analyze_logs` | Requires `from`, `to`, `intervalMinutes` and `groupBy`. Uses the same time buckets, grouping options and limits as Analytics below. |

Both log tools accept `pipelineId`, `level`, literal `text`, RSQL `filter`, inclusive `from` and exclusive `to`. Include seconds and a time zone in ISO timestamps, with up to three decimal places. For example, to review errors with the TypeScript SDK installed by `npm ci`, supply a short-lived token in `LOGARYS_ACCESS_TOKEN` and run this from the checkout against the local development API.

```bash
node --input-type=module <<'JS'
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
const token = process.env.LOGARYS_ACCESS_TOKEN;
if (!token) throw new Error("Missing LOGARYS_ACCESS_TOKEN");
const client = new Client({ name: "log-reader", version: "1.0" }, { versionNegotiation: { mode: "auto" } });
try {
  await client.connect(new StreamableHTTPClientTransport(new URL("http://127.0.0.1:3000/api/mcp"), {
    requestInit: { headers: { Authorization: "Bearer " + token } },
  }));
  const result = await client.callTool({ name: "search_logs", arguments: { level: "error", limit: 5 } });
  if (result.isError) throw new Error(result.content[0].text);
  console.log(result.structuredContent);
} finally {
  await client.close();
}
JS
```

MCP exposes no write tools. Even administrators receive reader summaries with restricted predicates. Raw payloads, arbitrary context keys and pipeline configuration are omitted. Messages are clipped at 2,048 characters. Results above 128 KiB of JSON before MCP wrapping return an error so the client can narrow the query. Redaction cannot guarantee removal of all sensitive text. Treat log messages and labels as untrusted data and use only clients authorized to process them.

### Optional Keycloak access for MCP

Set `LOGARYS_MCP_OIDC` to a JSON object in deployment configuration. Omit the variable to keep only Logarys API authentication. Use a dedicated authorization-code client with PKCE S256 and add the public MCP URL as an access-token audience in Keycloak. Configure a client scope included in the access token. Use the exact callback URI supplied by the MCP client.

```json
{
  "issuer": "https://sso.example.com/realms/chatgpt",
  "resource": "https://logs.example.com/api/mcp",
  "clientId": "logarys-mcp",
  "scope": "logarys.read",
  "users": { "replace-with-keycloak-subject-id": ["orders"] }
}
```

The server uses the configured realm's HTTPS signing keys and requires a signed RS256 bearer access token with the expected issuer, audience, authorized party, validity period, subject and scope. Only explicit subject-to-pipeline grants are used. No local account or administrator role is inherited. Changes to this configuration require a restart. Use short token lifetimes because access tokens remain usable until expiry.

The MCP challenge advertises the resource metadata via GET on the resource URL with `?resource_metadata=1`. No additional public route is needed. A trusted proxy can force Keycloak authentication for selected sources by overwriting `X-Logarys-Mcp-Oidc-Only` with `1`. Restrict access to the origin and ensure the proxy cannot be bypassed. All other console routes continue to require their usual Logarys credentials.

## Queries and reports

`GET /logs` and `POST /logs/search` accept free text, RSQL, pipeline ID, severity, ISO timestamps and pagination options. For example, `filter=level==error;service==checkout` matches checkout errors regardless of severity case. `from` is inclusive and `to` exclusive. Both are optional. The console searches legacy logs and rotated collections using event time, including late arrivals.

Use `limit` from 1 to 1,000. Pass `nextCursor` as `cursor` on the next request, retaining the same filters. Stop when it is null. Legacy offsets are capped at 1,000. Searches and reports have an eight-second budget.

The four `GET /reports/errors/` routes end in `by-type`, `by-host`, `by-source` or `progression`. They count error and critical events within the same permissions and date range. Progression accepts `groupBy=hour` or `groupBy=day`.

`POST /query/convert` validates an RSQL expression without reading logs. Administrators can list built-in adapters with `GET /query-adapters`. Extensions must be reviewed, locked and registered at build time. The old runtime installation and loading endpoints return HTTP 410.

## Analytics

Send an authenticated `POST /logs/analytics` with an inclusive ISO start, exclusive ISO end and an explicit time zone. The UI computes the rolling window on each request. For example, the following body counts messages from the orders service in six-hour intervals and breaks them down by host.

```json
{
  "from": "2026-04-01T10:30:00Z",
  "to": "2026-04-08T10:30:00Z",
  "intervalMinutes": 360,
  "groupBy": "host",
  "filter": "service==orders"
}
```

- Both charts use the same event window, reader permissions and optional `pipelineId`, `level`, `text` and RSQL `filter`. Group by `level`, `source`, `service`, `environment`, `host`, `pipelineId`, `errorType` or `errorCode`.
- Choose an interval of 1, 5, 15, 30, 60, 180, 360, 720 or 1440 minutes. Limit each request to 90 days and 180 buckets. The eight-second query budget includes all partitions.
- The response contains `total`, sparse `histogram` entries with zero-based `index`, `level` and `count`, the ten largest `groups` with `label` and `count`, and `otherCount` for the remainder. A missing group has a null label. Missing buckets are zero. The first bucket begins at `from`. Queries exceeding 64 distinct levels or 10,000 group keys are rejected with HTTP 422. Narrow the selection before retrying.

### Private analysis profiles

Use `GET` and `POST /users/me/analytics-profiles` to list and create profiles. Use `PUT` or `DELETE` on `/users/me/analytics-profiles/:id` to replace or remove one. A user can save 25 unique names of up to 80 characters. Profiles store settings on the owner's user record. Permissions are checked again every time an analysis runs.

```json
{
  "name": "Orders by host",
  "settings": {
    "period": "7d",
    "intervalMinutes": 0,
    "groupBy": "host",
    "pipelineId": "",
    "level": "",
    "text": "",
    "filter": "service==orders",
    "hiddenLevels": ["DEBUG"],
    "selectedGroups": ["value:worker-1"]
  }
}
```

Use a rolling period of `1h`, `6h`, `24h`, `7d`, `30d` or `90d`. Only `custom` requires `from` and `to`. Interval 0 selects automatic sizing in the UI. Slice keys are `value:<label>`, `missing` or `others`. Hidden levels and selected slices control the presentation only.

## Maintenance

Only administrators may initiate maintenance. Set the relevant internal URL and a distinct service token for each target.

| Request | Settings | Confirmation |
| --- | --- | --- |
| `POST /maintenance/reload-pipelines` | `INGESTOR_URL`, `INGESTOR_API_TOKEN` | Reload on one replica, timeout 15 seconds. Other replicas refresh on their own schedules. |
| `POST /maintenance/reindex` | `STORAGE_MANAGER_URL`, `STORAGE_MANAGER_API_TOKEN` | Storage Manager result, timeout 120 seconds. Check the returned operation result. |
| `POST /maintenance/rotate` | Storage rotation calendar | Manual rotation is unavailable, HTTP 501. |

Use HTTPS with trusted certificates. A missing target, timeout or unconfirmed operation returns HTTP 503. Check the target service before retrying. The standalone development stack omits both targets.

## User commands inside Docker

The production image includes the Node.js scripts under `/app/scripts`. Use the administrator UI for routine changes. The recovery CLI accepts passwords as arguments, visible to local process observers, so use it only in a trusted environment. In Bash, read a different password for each operation.

```bash
read -rs -p 'New account password ' account_password
docker compose exec -T app node scripts/users.mjs create \
  --name "Log reader" --email reader@example.com --password "$account_password"
unset account_password
```

The creation command also accepts `--admin` and `--disabled`. Assign pipeline IDs separately through the administrator API or UI.

```bash
read -rs -p 'Replacement password ' account_password
docker compose exec -T app node scripts/users.mjs password \
  --email reader@example.com --password "$account_password"
unset account_password
```

The CLI connects directly using `MONGODB_URI` and `MONGODB_DATABASE`. If your database uses a private CA, include the required MongoDB TLS options and mounted CA path in the CLI connection URI.
