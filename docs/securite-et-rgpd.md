# Sécurité et données personnelles

## Mesures en place

- **Mots de passe** : 12 caractères minimum, empreinte scrypt salée ; compte bloqué 15 minutes après 10 échecs, limite par adresse IP.
- **Sessions** : jetons aléatoires de 256 bits, stockés sous forme d'empreinte. Cookie inaccessible au JavaScript sur le site ; jeton chiffré par Android Keystore dans l'application.
- **Navigateur** : politique de contenu stricte, aucun script ou service externe, protection CSRF par origine et `SameSite=Strict`.
- **Cloisonnement** : un projet n'est lisible que par son propriétaire ou par un lien de partage limité dans le temps et révocable. Le jeton du lien ne figure pas dans les journaux du serveur.
- **Fichiers** : structure JPEG vérifiée, métadonnées (GPS compris) supprimées, images jamais décodées par le serveur, quota par compte.
- **Application** : l'interface embarquée ne peut contacter aucun site. HTTPS est obligatoire, sauf vers une adresse du réseau local. Pas de sauvegarde automatique vers Google.

## RGPD

| Exigence | Réponse |
|---|---|
| Minimisation | E-mail et projets seulement ; ni localisation, ni mesure d'audience |
| Information | Page « Informations légales », acceptation horodatée à l'inscription |
| Accès et portabilité | Export du compte (JSON) et des projets (ZIP, GLB) |
| Effacement | Suppression immédiate du compte, des projets et des liens |
| Conservation | Journal de sécurité purgé après un an |
| Traceurs | Aucun ; un seul cookie, nécessaire à la connexion |

## Ce qui reste à la charge de l'exploitant

Le logiciel aide à respecter la loi mais ne la garantit pas à lui seul. Avant une ouverture au public :

- compléter les mentions légales dans `.env` ;
- tenir un registre des traitements et choisir une durée de conservation des sauvegardes ;
- chiffrer le disque du serveur et tenir le système à jour ;
- prévoir le traitement des signalements et la notification à la CNIL sous 72 h en cas de violation de données ;
- faire relire les textes légaux par un professionnel, surtout pour un usage commercial.

L'intérieur d'un logement relève de la vie privée : l'accord de l'occupant est nécessaire avant de photographier et de partager.

## Mises à jour

L'application ne contacte GitHub que si l'on touche « Rechercher une mise à jour » : GitHub reçoit alors l'adresse IP du téléphone, mais aucune donnée du compte ni des projets. L'empreinte et la signature du fichier sont vérifiées avant l'installation.

## Signaler une faille

Utilisez l'onglet *Security* du dépôt GitHub (signalement privé) plutôt qu'une issue publique.
