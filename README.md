# TunnelDock

TunnelDock automatically manages Cloudflare Tunnel configurations for Docker containers. It monitors container state changes and configures Cloudflare Tunnels and DNS records accordingly.

## Features

- Automatic Cloudflare Tunnel configuration for Docker containers
- DNS record management via Cloudflare API
- Container state monitoring
- Configurable via Docker labels
- Every published hostname is protected by Cloudflare Access by default

## Prerequisites

- Docker and Docker Compose
- A Cloudflare account with:
  - API token (see [Required API Token Permissions](#required-api-token-permissions) below)
  - Account ID
  - Zone ID
  - Cloudflare Tunnel already created, remotely-managed (i.e. configured
    via the Cloudflare dashboard/API, not a local `config.yml`) -- this
    tool updates the tunnel's ingress configuration through the API, so
    a locally-managed `cloudflared` instance will not pick up the changes

### Required API Token Permissions

TunnelDock's Cloudflare API calls (see `src/services/cloudflare.ts`)
need a custom API token with the following permissions:

| Scope   | Permission              | Why it's needed |
|---------|--------------------------|------------------|
| Account | Account Settings: Read   | `initialize()` validates the account via `accounts.get()` on startup |
| Zone    | Zone: Read               | `initialize()` fetches the zone (for the domain name) via `zones.get()` |
| Zone    | DNS: Edit                | `manageDNSRecord()` / `deleteTunnelConfig()` create, update and delete CNAME records |
| Account | Access: Apps and Policies: Edit | `ensureAccessApp()` / `deleteAccessApp()` list, create, update and delete Access applications (only needed while Access is enabled) |
| Account | Cloudflare Tunnel: Edit  | `updateTunnelConfig()` / `deleteTunnelConfig()` read and write the tunnel's ingress configuration (in newer Cloudflare dashboards this permission may be labeled "Cloudflare One Connector: cloudflared") |

When creating the token (My Profile → API Tokens → Create Token →
Custom Token), scope **Zone** resources to the specific zone(s) you'll
be managing, and **Account** resources to your account -- there's no
need to grant "All zones" or account-wide edit access.

A token missing any of the above will typically fail on startup with a
`403 Unauthorized to access requested resource` (Cloudflare error code
`9109`) during the `initialize()` step, since the account/zone/tunnel
checks run before any DNS or ingress operations.

## Setup Instructions

1. Clone the repository:
   ```sh
   git clone https://github.com/yourusername/tunneldock.git
   cd tunneldock
   ```

2. Create a `.env` file with your Cloudflare credentials:
   ```env
   CF_API_TOKEN=your_api_token
   CF_API_EMAIL=your_email
   CF_ACCOUNT_ID=your_account_id
   CF_ZONE_ID=your_zone_id
   CF_TUNNEL_ID=your_tunnel_id
   # Optional configurations
   TUNNELDOCK_WATCH_INTERVAL=1000
   LOG_LEVEL=info
   ```

3. Start TunnelDock using Docker Compose:
   ```sh
   docker compose up -d
   ```

That's it! TunnelDock will now monitor your Docker containers and manage Cloudflare Tunnel configurations automatically.

## Environment Variables

Required:
- `CF_API_TOKEN`: Your Cloudflare API token
- `CF_API_EMAIL`: Your Cloudflare account email
- `CF_ACCOUNT_ID`: Your Cloudflare account ID
- `CF_ZONE_ID`: Your Cloudflare zone ID
- `CF_TUNNEL_ID`: Your Cloudflare Tunnel ID

Optional:
- `TUNNELDOCK_WATCH_INTERVAL`: Container watch interval in milliseconds (default: 1000)
- `LOG_LEVEL`: Log level (default: 'info')

Cloudflare Access (optional, but on by default):
- `TUNNELDOCK_ACCESS_DEFAULT`: Protect every published container with Cloudflare Access unless it opts out (default: `true`)
- `CF_ACCESS_POLICY_IDS`: Comma-separated IDs of existing reusable Access policies to attach to each Access application. Without it (and without the `tunneldock.access.policies` label) a container with Access enabled is **not published at all**.
- `CF_ACCESS_SESSION_DURATION`: Access session duration (default: `24h`)
- `CF_ACCESS_ALLOWED_IDPS`: Comma-separated identity provider IDs allowed for every Access application TunnelDock manages (e.g. only Google). If set, "Accept all available identity providers" is off. If empty, all identity providers are accepted. See [Finding identity provider IDs](#finding-identity-provider-ids).
- `CF_ACCESS_INSTANT_AUTH`: "Apply instant authentication" (skip the identity provider selection page). Default: on when exactly one identity provider is allowed, otherwise off. Cloudflare only allows it with exactly one identity provider, so `true` with zero or several providers is ignored with a warning.
- `CF_ACCESS_TEAM_NAME`: Your Zero Trust team name (`<team>` in `<team>.cloudflareaccess.com`). If set, the ingress rule also gets `originRequest.access` so cloudflared itself rejects requests without a valid Access token.

## Configuration

TunnelDock is configured via Docker labels. The following labels are supported:

- `tunneldock.assign`: Set to `true` to enable TunnelDock for the container
- `tunneldock.hostname`: The hostname for the DNS record (default: `containerName.CF_DOMAIN`)
- `tunneldock.service.protocol`: Protocol for the service (default: 'http')
- `tunneldock.service.port`: Port number for the service (default: first public port or 80)
- `tunneldock.service.path`: Path to append to the service URL (optional)
- `tunneldock.originRequest`: Configure tunnel origin request settings
  - `tunneldock.originRequest.http2Origin`: Enable/disable HTTP/2 (boolean)
  - `tunneldock.originRequest.noTLSVerify`: Disable TLS verification (boolean)
  - `tunneldock.originRequest.disableChunkedEncoding`: Disable chunked encoding (boolean)
  - `tunneldock.originRequest.noHappyEyeballs`: Disable Happy Eyeballs (boolean)
  - `tunneldock.originRequest.connectTimeout`: Connection timeout in seconds (number)
  - `tunneldock.originRequest.keepAliveConnections`: Keep-alive connections (number)
  - `tunneldock.originRequest.keepAliveTimeout`: Keep-alive timeout in seconds (number)
  - `tunneldock.originRequest.tcpKeepAlive`: TCP keep-alive in seconds (number)
  - `tunneldock.originRequest.tlsTimeout`: TLS timeout in seconds (number)
  - `tunneldock.originRequest.httpHostHeader`: Custom host header
  - `tunneldock.originRequest.originServerName`: Origin server name
  - `tunneldock.originRequest.proxyType`: Proxy type (empty for regular proxy, "socks" for SOCKS5)

### Cloudflare Access

For every published hostname TunnelDock creates a self-hosted Access application (named after the container) with the configured policies:

- `tunneldock.access.enabled`: `false` to publish this container without Access (default: `TUNNELDOCK_ACCESS_DEFAULT`)
- `tunneldock.access.policies`: Comma-separated reusable policy IDs, overrides `CF_ACCESS_POLICY_IDS`
- `tunneldock.access.name`: Name of the Access application (default: container name)
- `tunneldock.access.sessionDuration`: Overrides `CF_ACCESS_SESSION_DURATION`
- `tunneldock.access.idps`: Comma-separated identity provider IDs, overrides `CF_ACCESS_ALLOWED_IDPS`
- `tunneldock.access.instantAuth`: `true`/`false`, overrides `CF_ACCESS_INSTANT_AUTH`

Behaviour:
- **Fail closed:** the Access application is created first, then the ingress rule and DNS record. If the Access application can't be created, the container is not published.
- When a container stops, its DNS record and ingress rule are removed first, then its Access application.
- If a hostname is already protected by an Access application TunnelDock did not create, that application is left untouched; TunnelDock only reads its audience tag. TunnelDock remembers the applications it created in `data/tunneldock.json`. If that file is lost, its own applications look foreign and have to be deleted manually.

Applications TunnelDock created are updated on every sync (TunnelDock start or container start), so changed settings such as `CF_ACCESS_ALLOWED_IDPS` reach existing applications after a TunnelDock restart.

#### Finding identity provider IDs

```sh
set -a; . ./.env; set +a
curl -s "https://api.cloudflare.com/client/v4/accounts/$CF_ACCOUNT_ID/access/identity_providers" \
  -H "Authorization: Bearer $CF_API_TOKEN" | jq '.result[] | {id, name, type}'
```

Put the `id` of the provider (e.g. the one with `"type": "google"`) into `CF_ACCESS_ALLOWED_IDPS`. This lookup needs the account permission *Access: Organizations, Identity Providers, and Groups: Read* (or *Access: Identity Providers: Read*); TunnelDock itself doesn't call this endpoint. Alternatively copy the ID from the Zero Trust dashboard (Settings → Authentication → Login methods).

Example container labels:
```yaml
labels:
  tunneldock.assign: "true"
  tunneldock.hostname: "myapp"
  tunneldock.service.protocol: "http"
  tunneldock.service.port: "8080"
  tunneldock.service.path: "/api"
  tunneldock.originRequest.http2Origin: "true"
  tunneldock.originRequest.noTLSVerify: "false"
  tunneldock.originRequest.tcpKeepAlive: "30"
```