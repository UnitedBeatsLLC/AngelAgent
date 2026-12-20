#!/bin/bash
set -euo pipefail
# AngelAgent -> Hetzner deploy (pm2 + Nginx, the host's established convention).
#
# Usage:  ./deploy/deploy-hetzner.sh [domain]        (default: unitedbeats.net)
#   HOST=hetzner PORT=4173 DEST=/var/www/angelagent ./deploy/deploy-hetzner.sh
#
# What it does:
#   1. tar-over-ssh the whole repo (minus .git/node_modules/heavy runner
#      artifacts - see the excludes) to DEST, so deploy/ tools and docs land
#      on the host alongside backend/ + frontend/ + VERSION.md (the boot
#      version source)
#   2. pm2 process 'angelagent' on 127.0.0.1:PORT with prod env
#      (secrets are read ON the host - never from this repo)
#   3. Nginx vhost for $DOMAIN -> the backend, SSE/stream-friendly
#   4. smoke check
#
# Inference wiring: provider.kind 'litellm' -> FreeLLM proxy (aimm-freellm.service,
# 127.0.0.1:4000) which fronts BOTH the ChatGPT (OpenAI) and OpenRouter keys.
# Flip the unit's keys or the tenant provider model to change channels.

HOST="${HOST:-hetzner}"
DOMAIN="${1:-unitedbeats.net}"
PORT="${PORT:-4173}"
DEST="${DEST:-/var/www/angelagent}"
PM2_NAME="angelagent"
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"

echo "== 1/4 sync source -> $HOST:$DEST"
# tar-over-ssh: portable across Git Bash / cwRsync quirks; no rsync path parsing
ssh "$HOST" "mkdir -p $DEST"
tar -czf - \
	--exclude='./.git' --exclude='./node_modules' --exclude='./HyperNexus' \
	--exclude='./logs' --exclude='./backend/data' --exclude='./deploy/vm' \
	--exclude='./.pi' --exclude='*.log' \
	--exclude='./deploy/embed-model-runner/node_modules' \
	--exclude='./deploy/embed-model-runner/models' \
	--exclude='./deploy/embed-model-runner/.warmup.out' \
	-C "$REPO_ROOT" . | ssh "$HOST" "tar -xzf - -C $DEST"

echo "== 2/4 pm2 process '$PM2_NAME' on :$PORT"
ssh "$HOST" bash -s <<REMOTE
set -euo pipefail
cd $DEST

# Secrets live on the host only: FreeLLM's OpenAI channel key (also valid for
# its OpenRouter routes) + a gateway token minted on first deploy.
FREELLM_KEY="\$(grep -oP 'Environment=OPENAI_API_KEY=\\K.*' /etc/systemd/system/aimm-freellm.service | head -1)"
test -n "\$FREELLM_KEY" || { echo 'FATAL: no FreeLLM key on host'; exit 1; }
TOKEN_FILE=/root/.angelagent-gateway-token
if [ ! -f \$TOKEN_FILE ]; then openssl rand -hex 24 > \$TOKEN_FILE; chmod 600 \$TOKEN_FILE; fi
GATEWAY_TOKEN="\$(cat \$TOKEN_FILE)"

# FreeLLM must be up (the inference front door).
systemctl is-active aimm-freellm.service >/dev/null || systemctl start aimm-freellm.service

cat > /etc/angelagent.env <<ENV
ANGELAGENT_STORE=sqlite
ANGELAGENT_DB=$DEST/backend/data/angelagent.db
ANGELAGENT_AUTH_TOKEN=\$GATEWAY_TOKEN
ANGELAGENT_SCHEDULER_MS=60000
ANGELAGENT_A2A_TENANTS=unitedbeats
LITELLM_BASE_URL=http://127.0.0.1:4000/v1
LITELLM_API_KEY=\$FREELLM_KEY
ANGELAGENT_SANDBOX_DRIVER=workspace
NODE_ENV=production
PORT=$PORT
ENV
chmod 600 /etc/angelagent.env

mkdir -p backend/data
pm2 delete $PM2_NAME >/dev/null 2>&1 || true
# pm2 reads the ecosystem file; /etc/angelagent.env feeds the secret values
cat > $DEST/ecosystem.config.cjs <<'ECO'
module.exports = {
  apps: [{
    name: '$PM2_NAME',
    cwd: '$DEST',
    script: 'backend/src/server.js',
    node_args: '--max-old-space-size=512',
    env: {
      NODE_ENV: 'production',
      PORT: '$PORT',
      ANGELAGENT_STORE: 'sqlite',
      ANGELAGENT_DB: '$DEST/backend/data/angelagent.db',
      ANGELAGENT_SCHEDULER_MS: '60000',
      ANGELAGENT_SANDBOX_DRIVER: 'workspace',
      ANGELAGENT_AUTH_TOKEN: process.env.ANGELAGENT_AUTH_TOKEN,
      ANGELAGENT_A2A_TENANTS: process.env.ANGELAGENT_A2A_TENANTS || '',
      LITELLM_BASE_URL: 'http://127.0.0.1:4000/v1',
      LITELLM_API_KEY: process.env.LITELLM_API_KEY,
    },
  }],
};
ECO
# env file feeds the ecosystem values that must not be in git
set -a; . /etc/angelagent.env; set +a
pm2 start $DEST/ecosystem.config.cjs --update-env >/dev/null
pm2 save >/dev/null 2>&1 || true
echo "pm2 up:"
pm2 ls | grep $PM2_NAME || true
REMOTE

echo "== 3/4 nginx vhost for $DOMAIN"
ssh "$HOST" bash -s <<REMOTE
set -euo pipefail
CONF=/etc/nginx/sites-available/$DOMAIN
if [ -f \$CONF ] && ! grep -q 'angelagent' \$CONF; then
  cp \$CONF \$CONF.bak-\$(date +%Y%m%d-%H%M%S)
  echo "backed up existing vhost"
fi
cat > \$CONF <<'NGINX'
# Managed by AngelAgent deploy/deploy-hetzner.sh
server {
    server_name $DOMAIN www.$DOMAIN;
    # ads.txt (AdSense) - baked in 2026-12-17 so redeploys keep it. The
    # live vhost gained this block by hand on 2026-12-17 and a regen
    # would have silently dropped it.
    location = /ads.txt {
        default_type text/plain;
        return 200 "google.com, pub-1203453275296694, DIRECT, f08c47fec0942fa0\n";
    }
    location / {
        proxy_pass http://127.0.0.1:$PORT;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        # SSE / streaming chat support
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        proxy_set_header Connection '';
        chunked_transfer_encoding on;
        client_max_body_size 25m;
    }
    # Header dedup (2026-12-08 audit): X-Frame-Options/X-Content-Type-Options
    # were sent TWICE with CONFLICTING values (app: DENY + nosniff, this
    # vhost: SAMEORIGIN + nosniff). The app is the security floor (it also
    # covers direct :4173), so the duplicates are gone; HSTS belongs at the
    # TLS terminator.
    add_header Strict-Transport-Security "max-age=31536000" always;
    add_header X-Forwarded-Proto \$scheme always;
    # Stale-client fix (2026-12-06): the SPA was served without cache headers,
    # so external browsers/proxies kept old app.js builds after deploys.
    add_header Cache-Control "no-cache" always;

    listen [::]:443 ssl;
    listen 443 ssl;
    # SAN cert covers unitedbeats.org/.net (valid to 2027-02-26)
    ssl_certificate /etc/letsencrypt/live/unitedbeats.org/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/unitedbeats.org/privkey.pem;
    include /etc/letsencrypt/options-ssl-nginx.conf;
    ssl_dhparam /etc/letsencrypt/ssl-dhparams.pem;
}
server {
    if (\$host = www.$DOMAIN) { return 301 https://\$host\$request_uri; }
    if (\$host = $DOMAIN) { return 301 https://\$host\$request_uri; }
    listen 80;
    listen [::]:80;
    server_name $DOMAIN www.$DOMAIN;
    return 301 https://\$host\$request_uri;
}
NGINX
ln -sf \$CONF /etc/nginx/sites-enabled/$DOMAIN
nginx -t >/dev/null 2>&1 && systemctl reload nginx
echo "nginx ok"
REMOTE

echo "== 4/4 smoke"
ssh "$HOST" "sleep 2; curl -s -o /dev/null -w 'local :$PORT -> HTTP %{http_code}\n' http://127.0.0.1:$PORT/; curl -s -o /dev/null -w 'https://$DOMAIN -> HTTP %{http_code}\n' https://$DOMAIN/ --resolve $DOMAIN:443:127.0.0.1 -k"
echo "done. gateway token: on host at /root/.angelagent-gateway-token"
