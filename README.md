# HouseModeler

Modélisez une pièce en 3D avec un téléphone, assemblez les pièces d'un bâtiment, prenez des mesures, puis visitez le tout en ligne ou avec un casque de réalité virtuelle.

- **Application Android** : fonctionne hors ligne et sans compte.
- **Site web** : compte personnel, visite 3D et VR, liens de partage, capture depuis un iPhone.
- **Serveur** : à héberger soi-même avec Docker, sans service tiers.

## Essayer

### Sur le téléphone

Installez `HouseModeler.apk` depuis la page [Releases](https://github.com/SinAurele/HouseModeler/releases). Android demande d'autoriser l'installation depuis le navigateur. Android 8 ou plus récent est nécessaire.

« Créer un projet de démonstration » montre le résultat sans rien photographier.

### Sur un PC

Avec [Node.js](https://nodejs.org) 22.13 ou plus récent :

```
npm install
npm start
```

Le terminal affiche les adresses à utiliser :

| Appareil | Adresse |
|---|---|
| Ce PC | `http://localhost:8420` |
| Application Android (même Wi-Fi), dans « Mon compte » | `http://<ip du PC>:8420` |
| Casque VR ou iPhone (même Wi-Fi) | `https://<ip du PC>:8443` |

Si un port est occupé, le suivant est utilisé : fiez-vous à l'adresse affichée. Pour arrêter le site, faites Ctrl+C dans le terminal.

Pour le casque et l'iPhone, le certificat est un certificat de test : le navigateur affiche un avertissement à accepter. Au premier lancement, autorisez Node.js dans le pare-feu Windows pour les réseaux privés.

### Mettre à jour

- **Application** : « Mon compte », puis « Rechercher une mise à jour ». La nouvelle version est téléchargée depuis GitHub, vérifiée, puis Android demande de confirmer.
- **Site sur un PC** : `npm run update`, puis relancez `npm start`. Vos données sont sauvegardées avant, dans `data/backups`.

Le propriétaire du dépôt doit d'abord avoir créé une clé de signature stable avec `scripts/creer-cle-signature.ps1`. Sans elle, Android refuse d'installer une version par-dessus l'autre.

## Relever une pièce

1. **Sol** : l'application le détecte pendant que vous balayez la pièce.
2. **Coins** : visez chaque angle et touchez « Marquer ». Si un meuble cache l'angle, visez-le au plafond.
3. **Portes, fenêtres, toit** : facultatif. Une ouverture se trace entre deux angles opposés. Sous toiture, « Toit en pente » demande le pied de la pente, puis l'endroit où elle s'arrête, visé sur un mur voisin.
4. **Photos** : placez-vous sur le cercle bleu proposé, puis amenez le viseur sur les points orange. La photo part toute seule. Passez ensuite en « Photos libres » : déplacez-vous autour des meubles et visez les poutres, l'application photographie chaque nouvelle vue.

Si le cercle bleu est inaccessible (table, canapé…), « Commencer ici » démarre les photos là où vous êtes. Si le téléphone perd sa position, l'application le signale, puis demande si les lignes suivent encore les murs : « Recaler » remet tout en place en visant deux coins. Si la position ne revient pas, « Repartir d'ici » relance le suivi en gardant la pièce et les photos. Un plafond uni fait perdre la position : gardez toujours un mur ou une poutre dans l'image.

« Pièce suivante » enchaîne sans perdre la position : les pièces se placent seules sur le plan. Une pièce existante peut recevoir des vues supplémentaires ou être mise à jour après un changement de meubles.

### Capteurs utilisés

| Téléphone | Méthode |
|---|---|
| Compatible ARCore | Caméra, gyroscope et accéléromètre fusionnés : position réelle du téléphone, sol et murs détectés |
| ARCore avec capteur de profondeur (ToF) | Idem, plus le capteur pour les volumes |
| Sans ARCore, ou iPhone (Safari) | Gyroscope, accéléromètre et hauteur du téléphone. Moins précis, sans volumes de meubles |

La précision réelle dépend du téléphone et de la pièce. **« Étalonner »** corrige toute la pièce à partir d'une longueur mesurée au mètre ou au télémètre laser. Les mesures sont indicatives et ne remplacent pas un mesurage certifié (loi Carrez).

## Visiter

- **Maquette** : vue d'ensemble. **Visite** : glisser pour regarder, toucher le sol pour avancer (ou ZQSD / flèches).
- **Mesurer** : deux points, avec accrochage aux coins et aux arêtes.
- **VR** : gâchette pour se téléporter, joystick pour tourner et marcher, bouton A ou X pour changer de pièce.
- Export GLB (Blender, Unity, SketchUp) et export ZIP complet du projet.

## Déployer

Voir [docs/deploiement.md](docs/deploiement.md). Sécurité et données personnelles : [docs/securite-et-rgpd.md](docs/securite-et-rgpd.md).

## Développer

| Dossier | Contenu |
|---|---|
| `shared/` | Géométrie, format de projet et validation, communs au site et au serveur |
| `web/` | Interface et moteur 3D (three.js, WebXR), embarqués aussi dans l'application |
| `server/` | API Node.js (Fastify, SQLite) |
| `android/` | Coque Android et capture ARCore (Kotlin) |

`npm test` lance les tests, `npm run test:e2e` le parcours complet dans Chrome. L'APK est compilé par GitHub Actions ; en local, lancez `npm run build:android` puis ouvrez `android/` dans Android Studio.

## Limites connues

- **Version d'essai** : le relevé en réalité augmentée n'a pas encore été vérifié du début à la fin sur un vrai téléphone, ni la visite VR sur un vrai casque.
- Pas d'application iPhone native : l'iPhone passe par le site, en mode capteurs.
- Les murs sont verticaux et les pentes de toit planes : pas de lucarne, de voûte ni d'escalier. Une fenêtre de toit apparaît sur les photos, sans être mesurée comme une ouverture.
- En mode capteurs (sans ARCore), les meubles et les poutres n'ont pas de volume.
- Les volumes de meubles sont approximatifs ; les surfaces brillantes ou transparentes se reconstruisent mal.
- Pas de floutage automatique des visages.
- Pas d'e-mail de réinitialisation du mot de passe : l'administrateur s'en charge en ligne de commande.
