# The edge

One Caddy per host, in front of every Nexus deployment on it. It answers the
deployments' own names on port 443 and gets their certificates from Let's
Encrypt through a DNS-01 challenge in Google Cloud DNS, so a name that points
at a private tailnet address still gets a real certificate.

Two kinds of name:

- **Tailnet-only** (`import tailnet_only`): the app, its Convex API, its HTTP
  actions, its dashboard. DNS points them at the host's tailnet address, and
  Caddy drops any request that does not come from the tailnet or the host's own
  containers, whatever its Host header says.
- **Public** (`import mcp_only <upstream>`): an app's MCP door. Only `/mcp`, the
  two OAuth discovery documents and `/api/auth/mcp/*` reach the app; everything
  else is 404. DNS points it at the host's public address, and the host's
  firewall must allow tcp 443.

## Setup

```bash
mkdir -p ~/deployments/edge/sites
cat > ~/deployments/edge/.env <<'ENV'
GCP_PROJECT=<project holding the Cloud DNS zone>
GCP_DNS_KEYFILE=<service-account key with roles/dns.admin there>
ENV
# one site file per deployment, e.g. ~/deployments/edge/sites/myapp.caddy:
#   app.example.com     { import tailnet_only
#                         reverse_proxy 127.0.0.1:13000 }
#   mcp.example.com     { import mcp_only 127.0.0.1:13211 }
infra/edge/edge -d ~/deployments/edge up -d --build
```

DNS records: `tools/cloud_dns.py` upserts A records in the zone.

Certificates renew themselves (Caddy, 30 days before expiry). A new site file
needs `edge -d … restart`.
