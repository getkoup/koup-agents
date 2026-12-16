#!/bin/bash
# Terminals may reach the internet, but not AWS's internal address, this server, its private network or each other.
# Only the networks of Koup Agents get rules. Nothing of Koup Platform is touched. Safe to run again.
set -euo pipefail
docker network inspect koup-terminals >/dev/null 2>&1 || docker network create --driver bridge -o com.docker.network.bridge.name=koup-term -o com.docker.network.bridge.enable_icc=false koup-terminals >/dev/null
PRIVATE="${KOUP_PRIVATE_NET:-172.26.0.0/16}"
add() { local chain=$1; shift; iptables -C "$chain" "$@" 2>/dev/null || iptables -I "$chain" "$@"; }
for bridge in koup-term koup-in; do
  add DOCKER-USER -i $bridge -d "$PRIVATE" -p tcp ! --dport 5432 -j DROP
  add DOCKER-USER -i $bridge -d "$PRIVATE" -p udp -j DROP
  add DOCKER-USER -i $bridge -d 169.254.0.0/16 -j DROP
  add INPUT -i $bridge -j DROP
done
