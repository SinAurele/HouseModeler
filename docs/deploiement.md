# Déploiement

Il faut un serveur Linux avec Docker, les ports 80 et 443 ouverts, et un nom de domaine qui pointe vers lui.

```
git clone https://github.com/SinAurele/HouseModeler.git
cd HouseModeler
cp .env.example .env      # renseigner DOMAIN et les mentions légales
docker compose up -d --build
```

Le certificat HTTPS est obtenu et renouvelé automatiquement.

## Compartimentage

| Conteneur | Rôle | Isolation |
|---|---|---|
| `proxy` (Caddy) | HTTPS, seul exposé à Internet | Lecture seule, une seule capacité système |
| `app` (Node.js) | Site et API | Sans accès sortant, lecture seule, utilisateur non root, aucune capacité, mémoire et processeur limités |

Les données sont dans le volume `data`. Une panne, une mise à jour ou une saturation de HouseModeler n'affecte pas les autres services du serveur. Si un autre proxy occupe déjà les ports 80 et 443, supprimez le service `proxy`, rattachez `app` au réseau de votre proxy et faites-lui remplacer l'en-tête `X-Forwarded-For`.

## Exploitation

```
docker compose exec app node server/admin.js backup /data/backups      # sauvegarde cohérente à chaud
docker compose cp app:/data/backups ./backups                          # à copier ensuite hors du serveur
git pull && docker compose up -d --build                               # mise à jour
docker compose exec app node server/admin.js users
docker compose exec app node server/admin.js reset-password nom@exemple.fr
```

Faites une sauvegarde avant chaque mise à jour. Pour revenir en arrière : `git checkout <version>` puis `docker compose up -d --build`. Pour un usage privé, définissez `SIGNUP_CODE` ou `ALLOW_SIGNUP=0`.
