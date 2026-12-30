#!/usr/bin/env bash
# Construit et démarre le déploiement réel, puis vérifie HTTPS, isolation, persistance et sauvegarde.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] && { echo "Un fichier .env existe déjà : test annulé pour ne pas y toucher."; exit 1; }
trap 'docker compose logs --tail 40; docker compose down -v; rm -f .env' EXIT
echo DOMAIN=localhost > .env
docker compose build
up() { docker compose up -d --wait --wait-timeout 90; }
# Le port 443 est parfois encore occupé au démarrage de la machine de test : on l'affiche et on réessaie une fois.
up || { sudo ss -ltnp 'sport = :443' || true; docker compose down; sleep 10; up; }
J='Content-Type: application/json'; U=https://localhost
for _ in $(seq 20); do curl -sk $U/healthz | grep -q ok && break; sleep 1; done
curl -skf $U/ | grep -q HouseModeler
curl -skI $U/ | grep -qi strict-transport-security
curl -skf -c jar -H "$J" -d '{"email":"a@exemple.fr","password":"phrase de test 42","terms":"2026-12"}' $U/api/auth/register | grep -q a@exemple.fr
grep -q __Host-hm jar
test "$(curl -sk -o /dev/null -w '%{http_code}' -b jar -X DELETE -H 'Origin: https://pirate.example' $U/api/projects/aaaaaaaa)" = 403
test "$(docker compose exec -T app id -u)" != 0
! docker compose exec -T app touch /app/x 2>/dev/null
! docker compose exec -T app wget -qT 4 -O- https://example.com >/dev/null 2>&1
docker compose exec -T app node server/admin.js backup /data/backups | grep -q créée
docker compose up -d --force-recreate --wait app
curl -skf -b jar $U/api/me | grep -q a@exemple.fr
rm -f jar; echo "Déploiement validé"
