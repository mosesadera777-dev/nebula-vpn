# NebulaVPN

A free, self-hostable VPN platform that costs **$0/month to run**. It uses only open-source
software and permanently free cloud tiers.

- **Users** sign up with an email and a password, add a device, and scan a QR code. They get
  **WireGuard** for speed or **VLESS + Reality** on port 443 for networks that block VPNs.
- **Operators** deploy the dashboard to Cloudflare Workers, use a free Postgres database, and
  turn any free VPS (Oracle Cloud Always Free recommended) into a VPN node with one command.

There is no billing code, and no paid SaaS or paid API is needed anywhere.

```
 ┌───────────────────────────┐        HTTPS + HMAC-signed requests       ┌──────────────────────────────┐
 │ Cloudflare Workers (free) │ ────────────────────────────────────────▶ │ VPN node (Oracle Always Free) │
 │  Next.js 16 dashboard/API │   provision · revoke · usage · health     │  nebula-agent (Node.js)       │
 │  via OpenNext             │                                           │  ├─ WireGuard  UDP 51820      │
 └─────────────┬─────────────┘                                           │  ├─ Xray VLESS+Reality TCP 443│
               │ SQL                                                     │  └─ Caddy HTTPS :8443 → agent │
 ┌─────────────▼─────────────┐                                           └──────────────────────────────┘
 │ Neon or Supabase Postgres │◀── browsers ping each node's /healthz directly for "your ping"
 │        (free tier)        │
 └───────────────────────────┘
```

| Piece | Free tier used | Notes |
| --- | --- | --- |
| Dashboard + API | Cloudflare Workers Free (100k requests/day) | Worker bundle is about 1 MiB gzipped (limit: 3 MiB) |
| Database | Neon Free or Supabase Free | Neon uses its HTTP driver. Anything else uses `postgres.js` over TCP |
| VPN nodes | Oracle Cloud Always Free | Up to 4 Ampere OCPUs, 24 GB RAM, 10 TB/month egress |
| Agent TLS | Let's Encrypt via Caddy + `sslip.io` | No domain needed. Your own domain or a Cloudflare Tunnel also works |
| Bot protection (optional) | Cloudflare Turnstile | Turned off unless its keys are set |
| CI | GitHub Actions (free for public repos) | lint, typecheck, unit + integration tests, builds, shellcheck |

---

## Features

**For users**
- Instant free accounts. No trial, card or upsell.
- **WireGuard** configs: the key pair is generated *in the browser*, so the server only ever sees
  the public key. You get a QR code for the mobile apps, a one-click copy, and a `.conf` download.
- **VLESS + Reality** share links with QR codes for v2rayNG, Streisand, Hiddify, v2rayN, V2Box and
  FoXray. On the wire it looks like ordinary TLS to a real website, which helps on hotel, school
  and office Wi-Fi and on restrictive mobile networks.
- Live server status: online/offline, server load, and *your own* latency measured from the
  browser.
- A per-device usage bar showing the monthly fair-use allowance.
- Revoke a device in one click. "Sign out everywhere" revokes every session.
- Setup guides for Android, iOS, Windows, macOS and Linux.

**For operators**
- `scripts/setup-free-node.sh` is a single installer you can re-run safely. It sets up WireGuard,
  NAT and UFW, Xray (VLESS + Reality), the node agent, Caddy HTTPS and automatic registration.
- The node agent has no dependencies. It allocates IPs, hot-adds and removes peers, enforces
  monthly quotas per device, and resets them on the 1st of each month.
- `nebula-node` CLI on each node: `add-wg`, `add-vless`, `list`, `remove`, `status`, `register`.

---

## Deploy it (about 30 minutes, $0)

### 0. Prerequisites
- Node.js 20+ and npm on your computer.
- Free accounts on **Cloudflare**, **Neon** (or Supabase) and **Oracle Cloud**.
- A fork or clone of this repository.

```bash
git clone https://github.com/mosesadera777-dev/nebula-vpn.git
```

```bash
cd nebula-vpn && npm ci
```

### 1. Create the database (Neon or Supabase)

**Neon (recommended):** create a project at <https://console.neon.tech> and copy the connection
string (`postgresql://…neon.tech/neondb?sslmode=require`).

**Supabase:** create a project. Under *Connect → Transaction pooler*, copy the connection string
(port `6543`).

Then apply the schema from your computer:

```bash
DATABASE_URL='postgresql://…' npm run db:migrate
```

The migrations can be re-run safely. They also upgrade databases created by the previous
version of this app, and existing users keep their passwords.

### 2. Deploy the dashboard to Cloudflare Workers

There are two ways: let GitHub Actions deploy it (no tools on your computer), or deploy from your
own machine with Wrangler. Either way, first open **Workers & Pages** once in the Cloudflare
dashboard so your free `<you>.workers.dev` subdomain exists.

#### Option A: automatic deploys from GitHub Actions

Fork or push this repository to GitHub, then add these under **Settings → Secrets and variables →
Actions → New repository secret**:

| Secret | Value |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | Cloudflare → My Profile → API Tokens → Create Token → template **Edit Cloudflare Workers** |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare → Workers & Pages → **Account ID** (right-hand side) |
| `DATABASE_URL` | The connection string from step 1 |
| `JWT_SECRET` | Output of `openssl rand -hex 32` |
| `NODE_API_SECRET` | Output of `openssl rand -hex 32`. Keep a copy: every node installer needs it |

Then open **Actions → Deploy → Run workflow**. The workflow migrates the database, builds the
Worker, uploads it with its secrets and checks `/api/health`. The run summary shows your
dashboard URL. After that, every push to `main` redeploys. Until the secrets exist, the workflow
skips itself and lists what is missing. Optional extras: a `TURNSTILE_SECRET_KEY` secret, plus
`TURNSTILE_SITE_KEY` and `APP_ORIGIN` as repository **variables**.

#### Option B: deploy from your machine

```bash
npx wrangler login
```

Generate two secrets and keep them somewhere safe. You need `NODE_API_SECRET` again in step 3.

```bash
openssl rand -hex 32   # → JWT_SECRET
```

```bash
openssl rand -hex 32   # → NODE_API_SECRET
```

Store the secrets in Cloudflare. Each command prompts for the value, so nothing lands in your
shell history:

```bash
npx wrangler secret put DATABASE_URL
```

```bash
npx wrangler secret put JWT_SECRET
```

```bash
npx wrangler secret put NODE_API_SECRET
```

Deploy:

```bash
npm run deploy
```

Wrangler prints your URL, for example `https://nebula-vpn.<you>.workers.dev`. Open it and you
should see the landing page with "No servers are registered yet".

The non-secret limits (`MAX_DEVICES_PER_USER`, `DEVICE_MONTHLY_QUOTA_GB`, `SIGNUPS_ENABLED`) live
in `wrangler.jsonc` under `vars`. To use Cloudflare Pages instead of a `workers.dev` subdomain,
attach a custom domain to the Worker. If you do, also set `APP_ORIGIN`.

**Optional: Turnstile bot check for sign-ups.** Create a free widget in the Cloudflare dashboard,
then:

```bash
npx wrangler secret put TURNSTILE_SECRET_KEY
```

Add `"TURNSTILE_SITE_KEY": "<site key>"` to `vars` in `wrangler.jsonc` and redeploy.

### 3. Create a free VPN node on Oracle Cloud

1. In the OCI console, go to **Compute → Instances → Create instance**.
   - **Image:** Canonical Ubuntu 24.04.
   - **Shape:** `VM.Standard.A1.Flex` (Ampere, Always Free eligible), for example 2 OCPUs / 12 GB.
     If A1 capacity is unavailable in your region, `VM.Standard.E2.1.Micro` also works.
   - Add your SSH public key. For the hands-free install described in step 3, paste the cloud-init
     script now. Create the instance and note its **public IP**.
2. Open the ports in the cloud firewall. Go to **Networking → Virtual cloud networks → your VCN
   → Security Lists → Default Security List → Add Ingress Rules** (source `0.0.0.0/0`):

   | Protocol | Port | Purpose |
   | --- | --- | --- |
   | UDP | 51820 | WireGuard |
   | TCP | 443 | VLESS + Reality |
   | TCP | 80 | Let's Encrypt HTTP-01 for the agent certificate |
   | TCP | 8443 | Node agent API (HTTPS, every request signed) |

   Or do the same from **Cloud Shell** (the `>_` icon in the console header; `oci` and `jq` are
   preinstalled). Paste your instance OCID (Instance details → OCID → Copy) into the first command.
   The script keeps your existing rules (SSH included) and only adds the missing ones:

   ```bash
   INSTANCE_ID=ocid1.instance.oc1..paste-yours-here
   ```

   ```bash
   SUBNET_ID=$(oci compute instance list-vnics --instance-id "$INSTANCE_ID" --query 'data[0]."subnet-id"' --raw-output)
   SL_ID=$(oci network subnet get --subnet-id "$SUBNET_ID" --query 'data."security-list-ids"[0]' --raw-output)
   oci network security-list get --security-list-id "$SL_ID" --query 'data."ingress-security-rules"' \
     | jq 'def camel: gsub("-(?<c>[a-z])"; .c | ascii_upcase);
           def ck: if type == "object" then with_entries((.key |= camel) | (.value |= ck))
                   elif type == "array" then map(ck) else . end;
           def rule(p; port): {protocol: p, source: "0.0.0.0/0", sourceType: "CIDR_BLOCK", isStateless: false}
             + (if p == "6" then {tcpOptions: {destinationPortRange: {min: port, max: port}}}
                else {udpOptions: {destinationPortRange: {min: port, max: port}}} end);
           (del(.. | nulls) | ck) as $old
           | $old + ([rule("17"; 51820), rule("6"; 443), rule("6"; 80), rule("6"; 8443)] - $old)' \
     > ingress.json
   oci network security-list update --security-list-id "$SL_ID" --ingress-security-rules file://ingress.json --force
   ```

   The update replaces the whole rule list, which is why the script reads the current rules
   first. Check `ingress.json` before running the last line if you have custom rules.

3. Install the node. **Either** let it install itself at first boot: when creating the instance,
   open **Show advanced options → Management → Paste cloud-init script**, paste
   [`scripts/oracle-cloud-init.sh`](scripts/oracle-cloud-init.sh) and fill in the values at its
   top (`CONTROL_PLANE_URL`, `NODE_API_SECRET`, node id/name/location). The node shows up in the
   dashboard about 5 minutes after boot; the log is in `/var/log/nebula-setup.log`. You still need
   the ports from step 2. Cloud-init data stays readable from the instance metadata service inside
   the server, so if you prefer that the secret is never stored there, use SSH instead.

   **Or** SSH in and run the installer with the same `NODE_API_SECRET` as the dashboard:

   ```bash
   ssh ubuntu@<public-ip>
   ```

   ```bash
   git clone https://github.com/mosesadera777-dev/nebula-vpn.git && cd nebula-vpn
   ```

   ```bash
   sudo CONTROL_PLANE_URL=https://nebula-vpn.<you>.workers.dev \
        NODE_API_SECRET=<the secret from step 2> \
        NODE_ID=fra-1 NODE_NAME="Frankfurt 1" NODE_CITY=Frankfurt NODE_COUNTRY_CODE=DE \
        bash scripts/setup-free-node.sh
   ```

The installer:
- installs WireGuard, UFW, Node.js, qrencode, Xray-core (official installer) and Caddy
- enables IP forwarding and BBR, and adds NAT plus UFW rules. VPN clients can reach the internet
  but not private ranges, the cloud metadata service or each other.
- disables Oracle's default `netfilter-persistent` REJECT rules (it backs them up to
  `/etc/iptables/rules.v4.nebula-backup`) so that UFW is the single firewall
- generates WireGuard and Reality keys once and keeps them on re-runs
- installs the agent as a hardened systemd service behind `https://<ip>.sslip.io:8443`
- registers the node with your dashboard
- creates a first WireGuard client for you and prints its QR code
  (`/root/nebula-clients/admin.conf`)

Refresh the dashboard and the node appears as **Online**. Repeat on more instances to add
regions. Every Oracle account gets the same Always Free allowance, so a single A1 instance is
usually plenty.

### 4. Use it

Open the dashboard, create an account, add a device, then scan the QR code with:

- **WireGuard:** the official WireGuard app (Android, iOS, Windows, macOS, Linux)
- **VLESS + Reality:** v2rayNG (Android), Streisand / V2Box / Hiddify (iOS), Hiddify / v2rayN
  (Windows), Hiddify / FoXray (macOS)

---

## Node installer reference

Every setting is an environment variable. Values from a previous run are kept in
`/etc/nebula-agent/agent.env` (mode `600`), so a re-run only needs the values you want to change.

| Variable | Default | Description |
| --- | --- | --- |
| `CONTROL_PLANE_URL` | — | Dashboard URL. When set, the node registers itself |
| `NODE_API_SECRET` | generated | Must match the dashboard's secret |
| `NODE_ID` / `NODE_NAME` | hostname | Slug (`a-z0-9-`) and display name |
| `NODE_CITY` / `NODE_COUNTRY_CODE` | — | Shown in the dashboard (`DE`, `US`, …) |
| `PUBLIC_HOST` | auto-detected IPv4 | Address that clients connect to |
| `AGENT_EXPOSE` | `caddy` | `caddy` (HTTPS on `:8443`), `tunnel` (Cloudflare Tunnel) or `none` |
| `NODE_HOSTNAME` | `<ip-with-dashes>.sslip.io` | TLS hostname for the agent. Use your own domain if you have one |
| `ACME_EMAIL` | — | Optional contact address for Let's Encrypt expiry notices |
| `ACME_CA` / `ACME_CA_ROOT` | Let's Encrypt | Another ACME server for the agent certificate, such as Let's Encrypt staging (`https://acme-staging-v02.api.letsencrypt.org/directory`). `ACME_CA_ROOT` is a PEM file to trust for a private ACME server |
| `CF_TUNNEL_TOKEN`, `AGENT_PUBLIC_URL` | — | For `AGENT_EXPOSE=tunnel`. Route the public hostname to `http://localhost:7070` |
| `WG_PORT` / `WG_SUBNET` | `51820` / `10.66.0.0/22` | 1,021 client addresses per node |
| `ENABLE_XRAY` / `VLESS_PORT` | `true` / `443` | VLESS + Reality listener |
| `XRAY_VERSION` / `XRAY_UPGRADE` | latest / `false` | Pin an Xray-core release (`v26.11.9`), or set `XRAY_UPGRADE=true` to reinstall on a re-run |
| `REALITY_SNI` / `REALITY_DEST` | `dl.google.com` / `<sni>:443` | The site Reality impersonates. Ideally pick a TLS 1.3 + HTTP/2 site hosted near your node. Avoid overused targets like `www.microsoft.com` or `www.apple.com`, which Xray warns about |
| `USAGE_POLL_SECONDS` | `60` | How often the agent reads traffic counters and enforces quotas |
| `ADMIN_CLIENT` | `wg` | First client to create: `wg`, `vless` or `none` |
| `NEBULA_AGENT_SOURCE`, `NEBULA_AGENT_SHA256` | repo copy | Where to get the agent if the script runs outside a checkout |

Day-to-day operations on a node:

```bash
sudo nebula-node status
```

```bash
sudo nebula-node add-wg "my laptop"
```

```bash
sudo nebula-node add-vless phone
```

```bash
sudo nebula-node list
```

```bash
sudo nebula-node remove <device-id>
```

```bash
sudo journalctl -u nebula-agent -f
```

The node's state file (`/var/lib/nebula-agent/state.json`) decides which peers exist. On every
start the agent applies it to WireGuard and Xray and removes any peer it doesn't know about.

---

## Security model

- **Agent API authentication:** each request from the dashboard to a node carries
  `HMAC-SHA256(NODE_API_SECRET, timestamp ‖ nonce ‖ method ‖ path ‖ sha256(body))`. The secret
  never travels over the network. Requests are rejected if they are more than 5 minutes old or
  reuse a nonce. After repeated failures the agent throttles the caller. The agent listens on
  `127.0.0.1` only, and Caddy terminates TLS in front of it. Node registration uses the same
  scheme in the other direction, with nonces kept in Postgres.
- **No command injection:** the agent never uses a shell. It calls `wg`/`xray`/`systemctl` through
  `execFile` with strictly validated arguments: keys, UUIDs and IPs it allocates itself.
- **Sessions:** HS256 JWT in an `HttpOnly`, `Secure`, `SameSite=Lax` cookie with a 14-day TTL.
  Each request re-checks the user's `token_version`, which "Sign out everywhere" increments.
- **Passwords:** PBKDF2-SHA256 with 100k iterations (the Workers maximum) and a per-user salt,
  compared in constant time. Logins for unknown emails still run a dummy hash so response timing
  doesn't reveal whether an account exists. Old hashes are upgraded automatically at login.
- **CSRF:** state-changing requests must come from the same origin (`Origin` checked against the
  request host and `APP_ORIGIN`).
- **Rate limiting:** fixed windows stored in Postgres, so they hold across all Worker isolates.
  Limits apply to sign-up per IP, login per IP and per email, device changes per user, the node
  list per IP and node registration per IP.
- **Headers:** a strict CSP, HSTS, `X-Frame-Options: DENY`, `nosniff`, a locked-down
  `Permissions-Policy`, and no `X-Powered-By`.
- **SSRF:** the Worker runs with `global_fetch_strictly_public`. Node URLs must be `https://`
  (validated in code and enforced by a DB constraint). Xray and WireGuard clients can't reach
  private ranges or `169.254.169.254`.
- **Secrets:** stored only in Wrangler secrets and the node's `agent.env` (mode `600`). Nothing
  secret is committed (`.env*` and `.dev.vars*` are git-ignored).
- **Privacy:** nodes keep per-device byte counters for quotas and nothing else. Xray access logs
  are turned off.

---

## Local development

```bash
cp .env.example .env.local     # fill in DATABASE_URL, JWT_SECRET, NODE_API_SECRET
npm run db:migrate
npm run dev                    # http://localhost:3000
```

To run the real Workers runtime locally:

```bash
cp .env.example .dev.vars
npm run preview
```

Checks (the same ones CI runs):

```bash
npm run lint && npm run typecheck && npm test && npm run build && npm run build:cf
```

The integration tests (real Postgres, real route handlers, real agent HTTP server with WireGuard
and Xray faked) run when `TEST_DATABASE_URL` is set:

```bash
TEST_DATABASE_URL=postgres://user:pass@localhost:5432/nebula_test npm test
```

`TEST_DATABASE_URL` is wiped, so never point it at real data.

### Project layout

```
src/app/              Next.js pages and API routes (auth, session, nodes, devices, health)
src/lib/              server and shared logic (db, auth, signing, rate limiting, validation, configs)
src/components/       dashboard UI (status grid, auth, device cards, setup guides)
node-agent/           nebula-agent.mjs: zero-dependency node agent and `nebula-node` CLI
scripts/              setup-free-node.sh (node installer), migrate.mjs (DB migrations)
migrations/           SQL schema
tests/                Vitest unit and integration tests
```

---

## Operating notes and limits

- **Fair use:** `DEVICE_MONTHLY_QUOTA_GB × expected active devices` should stay below your nodes'
  free egress (Oracle: 10 TB/month per tenancy). A device that hits its cap is paused until the
  1st of next month (UTC).
- **Oracle idle reclamation:** Oracle may reclaim Always Free instances that stay almost idle for
  7 days. A busy VPN node normally isn't idle. Converting the account to Pay-As-You-Go still
  costs $0 inside Always Free limits and removes reclamation, but it requires a card on file.
- **Workers CPU:** password hashing is the most expensive operation. If sign-ins ever fail with
  Cloudflare error 1102 on the free plan, lower `PASSWORD_HASH_ITERATIONS`. Existing hashes keep
  working and are re-hashed at the next login.
- **Changing a node's keys** (for example by reinstalling the OS) invalidates its existing
  device configs. Users can revoke and recreate them in one click.
- Use this responsibly, follow your providers' terms (Oracle and Cloudflare acceptable use) and
  local law. BitTorrent is blocked on VLESS nodes by default.

## License

[MIT](LICENSE). WireGuard, Xray-core, Caddy and the other tools the installer downloads keep
their own licenses.
