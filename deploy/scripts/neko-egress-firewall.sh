#!/usr/bin/env bash
# Idempotent host firewall setup for Fauve on Oracle Ubuntu ARM64.
# Preserves all existing Oracle iptables rules and NEVER enables UFW.
# 1. Blocks Neko sandbox containers (subnet 172.28.0.0/24, excluding fauve-app) from
#    initiating outbound connections to Cloud Metadata (169.254.0.0/16),
#    RFC1918/CGNAT internal networks, and host VM ports while keeping return traffic
#    and public internet working.
# 2. Opens Coturn ports (3478/udp, 3478/tcp, 49152:49200/udp) in INPUT.

set -euo pipefail

NEKO_SUBNET="172.28.0.0/24"
BLOCKED_CIDRS=(
  "169.254.0.0/16"
  "10.0.0.0/8"
  "172.16.0.0/12"
  "192.168.0.0/16"
  "100.64.0.0/10"
)

FAUVE_APP_NEKO_IP=""
if command -v docker >/dev/null 2>&1; then
  FAUVE_APP_NEKO_IP=$(docker inspect -f '{{if index .NetworkSettings.Networks "deploy_fauve_neko"}}{{(index .NetworkSettings.Networks "deploy_fauve_neko").IPAddress}}{{end}}' fauve-app 2>/dev/null || true)
fi
FAUVE_APP_NEKO_IP="${FAUVE_APP_NEKO_IP:-172.28.0.2}"

ensure_input_rule_before_reject() {
  if iptables -C INPUT "$@" 2>/dev/null; then
    return 0
  fi
  local reject_line
  reject_line=$(iptables -L INPUT --line-numbers -n | awk 'NR>2 && ($2=="REJECT" || $2=="DROP") && $5=="0.0.0.0/0" {print $1; exit}')
  if [ -n "${reject_line:-}" ]; then
    iptables -I INPUT "$reject_line" "$@"
  else
    iptables -A INPUT "$@"
  fi
}

# Remove older DOCKER-USER rules touching 172.28.0.0/24 or fauve-app Neko IP so order is clean
while iptables -S DOCKER-USER 2>/dev/null | grep -qE "172\.28\.0\."; do
  rule_args=$(iptables -S DOCKER-USER | grep -E "172\.28\.0\." | head -n 1 | sed 's/^-A DOCKER-USER //')
  eval "iptables -D DOCKER-USER $rule_args"
done

# Drop NEW outbound packets from Neko subnet to metadata/private/CGNAT ranges
for cidr in "${BLOCKED_CIDRS[@]}"; do
  iptables -I DOCKER-USER 1 -s "$NEKO_SUBNET" -d "$cidr" -m conntrack --ctstate NEW -j DROP
done

# Allow return traffic for established/related connections
iptables -I DOCKER-USER 1 -s "$NEKO_SUBNET" -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT

# Allow fauve-app (on deploy_fauve_neko) to talk to Neko containers
if [ -n "$FAUVE_APP_NEKO_IP" ]; then
  iptables -I DOCKER-USER 1 -s "$FAUVE_APP_NEKO_IP" -d "$NEKO_SUBNET" -j ACCEPT
fi

# Open Coturn STUN/TURN ports on host INPUT before inserting top Neko DROP rules
ensure_input_rule_before_reject -p udp --dport 3478 -j ACCEPT
ensure_input_rule_before_reject -p tcp --dport 3478 -j ACCEPT
ensure_input_rule_before_reject -p udp --dport 49152:49200 -j ACCEPT

# Block NEW connections initiated by Neko containers targeting the host VM itself (e.g. 172.28.0.1:8080/3001/22)
while iptables -S INPUT 2>/dev/null | grep -qE "172\.28\.0\."; do
  rule_args=$(iptables -S INPUT | grep -E "172\.28\.0\." | head -n 1 | sed 's/^-A INPUT //')
  eval "iptables -D INPUT $rule_args"
done
iptables -I INPUT 1 -s "$NEKO_SUBNET" -m conntrack --ctstate NEW -j DROP
iptables -I INPUT 1 -s "$NEKO_SUBNET" -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT
if [ -n "$FAUVE_APP_NEKO_IP" ]; then
  iptables -I INPUT 1 -s "$FAUVE_APP_NEKO_IP" -j ACCEPT
fi

if command -v netfilter-persistent >/dev/null 2>&1; then
  netfilter-persistent save >/dev/null 2>&1 || true
fi

echo "Fauve Neko egress SSRF firewall (fauve-app=${FAUVE_APP_NEKO_IP:-unknown}) & Coturn INPUT rules applied."
