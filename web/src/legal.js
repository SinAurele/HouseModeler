import { h } from './ui.js';
const P = (t) => h('p', {}, t), H = (t) => h('h2', {}, t), L = (...i) => h('ul', {}, i.map((t) => h('li', {}, t)));
/** Textes affichés à l'utilisateur. L'exploitant du site renseigne son identité par variables d'environnement. */
export function legalContent(cfg, app) {
  const g = cfg?.legal ?? {}, todo = '[à renseigner par l’exploitant du site]';
  return h('div', { class: 'legal' },
    app && [
      H('Application mobile'),
      P('Sans compte, tout reste dans votre téléphone : photos, modèles 3D et mesures ne sont envoyés nulle part. L’envoi vers un serveur n’a lieu que si vous vous connectez et lancez une synchronisation. L’application ne contient ni publicité, ni mesure d’audience.'),
      P('Cette application fonctionne avec les services Google Play pour la RA (ARCore), fournis par Google LLC et régis par les règles de confidentialité de Google : https://policies.google.com/privacy'),
      L('Caméra : prendre les photos et mesurer la pièce, uniquement pendant une capture.', 'Capteurs de mouvement : orienter les photos et guider la prise de vue.', 'Aucune géolocalisation : la position GPS n’est ni demandée ni enregistrée.'),
    ],
    H('Mentions légales'),
    P(`Éditeur : ${g.publisher || todo}`), P(`Adresse : ${g.address || todo}`), P(`Contact et signalement d’un contenu : ${g.contact || todo}`), P(`Hébergeur : ${g.host || todo}`),
    H('Données personnelles'),
    P(`Responsable du traitement : ${g.publisher || todo}. Seules les données nécessaires au service sont traitées.`),
    L('Compte : adresse e-mail et empreinte du mot de passe (jamais le mot de passe lui-même). Base légale : exécution du contrat.',
      'Projets : photos, cartes de profondeur, plans et noms de pièces. Ils sont privés par défaut. Base légale : exécution du contrat.',
      'Journal de sécurité : date, adresse IP et type d’événement (inscription, connexion, partage, suppression). Base légale : obligation légale et sécurité du service. Durée : un an.'),
    P('Les métadonnées des photos (position GPS, modèle d’appareil) sont supprimées à la réception. Aucune donnée n’est vendue, ni transmise à un tiers, ni utilisée pour de la publicité. Aucun service externe n’est appelé par le site.'),
    P('Les projets sont conservés tant que le compte existe. La suppression d’un projet ou du compte est immédiate ; les copies de sauvegarde éventuelles disparaissent selon leur cycle de rotation.'),
    H('Vos droits'),
    P('Accès, rectification, effacement, limitation, opposition et portabilité : l’export complet et la suppression sont disponibles dans « Mon compte ». Pour toute demande, écrivez au contact ci-dessus. Vous pouvez aussi saisir la CNIL (www.cnil.fr).'),
    H('Cookies'),
    P('Un seul cookie, strictement nécessaire à la connexion, est déposé. Il n’y a aucun traceur, donc aucun bandeau de consentement.'),
    H('Conditions d’utilisation'),
    L('Ne photographiez que des lieux où vous en avez le droit. Pour un logement occupé, obtenez l’accord de l’occupant avant la prise de vue et avant tout partage.',
      'Évitez les personnes, documents, écrans et objets révélant la vie privée. Vérifiez la visite avant de partager un lien.',
      'Un lien de visite donne accès au projet à toute personne qui le possède, jusqu’à son expiration ou sa révocation.',
      'Les contenus illicites sont interdits et retirés après signalement.',
      'Les mesures sont indicatives. Elles ne remplacent pas un mesurage certifié (loi Carrez, surface habitable), un diagnostic ou un relevé de géomètre, et ne doivent pas servir à des travaux touchant la structure.'));
}
