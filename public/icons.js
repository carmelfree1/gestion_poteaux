// Jeu d'icônes SVG (trait, 24 px) : aucune dépendance. Elles héritent de la couleur du texte (currentColor).
const P = {
  dashboard: '<rect x="3" y="3" width="7" height="9"/><rect x="14" y="3" width="7" height="5"/><rect x="14" y="12" width="7" height="9"/><rect x="3" y="16" width="7" height="5"/>',
  package: '<path d="M21 8 12 3 3 8v8l9 5 9-5z"/><path d="m3 8 9 5 9-5M12 13v8"/>',
  refresh: '<path d="M20.5 12a8.5 8.5 0 0 1-14.6 5.9M3.5 12a8.5 8.5 0 0 1 14.6-5.9"/><path d="M18.5 2.5v4h-4M5.5 21.5v-4h4"/>',
  pin: '<path d="M12 21s7-6.2 7-11.2a7 7 0 0 0-14 0C5 14.800 12 21 12 21z"/><circle cx="12" cy="10" r="2.5"/>',
  truck: '<path d="M2 6.500h11v10H2zM13 9.500h4l4 3.500v3.500h-8z"/><circle cx="6.500" cy="18.500" r="2"/><circle cx="17.500" cy="18.500" r="2"/>',
  swap: '<path d="M4 8h15m-4-4 4 4-4 4M20 16H5m4-4-4 4 4 4"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.300 21a1.900 1.900 0 0 0 3.400 0"/>',
  'bell-ring': '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.300 21a1.900 1.900 0 0 0 3.400 0M2 8c.5-2.200 1.800-4 3.500-5M22 8c-.5-2.200-1.800-4-3.500-5"/>',
  history: '<path d="M3 12a9 9 0 1 0 3-6.700L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/>',
  sliders: '<path d="M4 6h8M18 6h2M4 12h2M12 12h8M4 18h10M20 18h0"/><circle cx="15" cy="6" r="2.500"/><circle cx="9" cy="12" r="2.500"/><circle cx="17" cy="18" r="2.500"/>',
  shield: '<path d="M12 3 4 6v6c0 5 3.500 8 8 9 4.500-1 8-4 8-9V6z"/><path d="m9 12 2 2 4-4"/>',
  'log-out': '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  'user-plus': '<circle cx="10" cy="8" r="4"/><path d="M2 21a8 8 0 0 1 16 0M19 8v6M16 11h6"/>',
  users: '<circle cx="9" cy="8" r="3.500"/><path d="M2 20a7 7 0 0 1 14 0M16 4.500a3.500 3.500 0 0 1 0 7M18 14a7 7 0 0 1 4 6"/>',
  building: '<path d="M4 21V5l8-2 8 2v16M9 9h1m4 0h1M9 13h1m4 0h1M9 17h6"/>',
  monitor: '<rect x="3" y="4" width="18" height="12" rx="1"/><path d="M8 21h8M12 16v5"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="1"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  'arrow-up-right': '<path d="M7 17 17 7M8 7h9v9"/>',
  'trending-up': '<path d="m3 17 6-6 4 4 8-8M15 7h6v6"/>',
  eye: '<path d="M2 12s3.600-7 10-7 10 7 10 7-3.600 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>',
  file: '<path d="M6 3h9l4 4v14H6zM14 3v5h5M9 13h7M9 17h7"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9M16 7l3 3M14 9l2 2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  check: '<path d="m5 12.500 4.500 4.500L19 7.500"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 21h16"/>',
  pencil: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.500 6.500 4 4"/>',
  send: '<path d="M21 3 10 14M21 3l-7 18-4-7-7-4z"/>',
  ban: '<circle cx="12" cy="12" r="9"/><path d="m6 6 12 12"/>',
  rotate: '<path d="M3 12a9 9 0 0 1 15-6.700L21 8M21 3v5h-5M21 12a9 9 0 0 1-15 6.700L3 16M3 21v-5h5"/>',
  volume: '<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16.500 8.500a5 5 0 0 1 0 7M19 6a8.500 8.500 0 0 1 0 12"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="1"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  chart: '<path d="M4 20V4M4 20h16"/><path d="M8 16v-5M12 16V7M16 16v-8"/>',
  gauge: '<path d="M4 7h16M4 12h10M4 17h13"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5z"/><path d="m3 13 9 5 9-5"/>',
  database: '<ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v12c0 1.700 3.600 3 8 3s8-1.300 8-3V6M4 12c0 1.700 3.600 3 8 3s8-1.300 8-3"/>',
  smartphone: '<rect x="7" y="2" width="10" height="20" rx="2"/><path d="M11 18h2"/>',
  alert: '<path d="M12 3.500 2.500 20h19z"/><path d="M12 10v4.500M12 17.500v.01"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8v.01"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  more: '<circle cx="5" cy="12" r="1.500"/><circle cx="12" cy="12" r="1.500"/><circle cx="19" cy="12" r="1.500"/>',
  'chevron-right': '<path d="m9 6 6 6-6 6"/>',
  'chevron-left': '<path d="m15 6-6 6 6 6"/>',
  minus: '<path d="M5 12h14"/>',
  home: '<path d="m3 11 9-8 9 8"/><path d="M5 10v10h5v-6h4v6h5V10"/>',
  laptop: '<rect x="4" y="5" width="16" height="11" rx="1"/><path d="M2 20h20"/>',
  toggle: '<rect x="2" y="7" width="20" height="10" rx="5"/><circle cx="16" cy="12" r="2.500"/>',
};

export const ico = (nom, cls = '') => `<svg class="i ${cls}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${P[nom] || ''}</svg>`;
export const avec = (nom, texte) => `${ico(nom)}<span>${texte}</span>`;

// Icônes des boutons / liens / titres, déduites de leur texte : les gabarits restent lisibles et tout est cohérent.
const BOUTONS = [
  [/^(Se connecter)/, 'lock'], [/^(Déconnecter|Déconnexion)/, 'log-out'], [/^Nouveau mot de passe/, 'key'],
  [/^(Valider|Enregistrer|Créer)/, 'check'], [/^(Ajouter|Nouveau|\+)/, 'plus'], [/^Annuler/, 'x'],
  [/^Exporter/, 'download'], [/^Désactiver/, 'ban'], [/^Réactiver/, 'rotate'], [/^Activer/, 'bell-ring'],
  [/^Envoyer/, 'send'], [/^(Renommer|Modifier)/, 'pencil'], [/^Restitution/, 'undo'],
];
const TITRES = [
  [/^Stock par prestataire/, 'gauge'], [/^Implantations des/, 'chart'], [/^Dernières opérations/, 'history'],
  [/^Notifications sur cet appareil/, 'smartphone'], [/^Seuils/, 'sliders'], [/^Prestataires/, 'building'],
  [/^Détail des envois/, 'send'], [/^Nouveau (prêt|compte)|^Nouvelle demande|^Nouvel/, 'plus'], [/^Attribuer /, 'send'], [/^MISE À JOUR/, 'refresh'],
  [/^Historique des références/, 'history'], [/^Prêt/, 'undo'], [/^Implantation journalière/, 'pin'],
  [/^Ravitaillement/, 'truck'], [/^Transfert/, 'swap'],
];

function placer(el, regles) {
  if (el.dataset.d) return; el.dataset.d = '1';
  if (el.querySelector(':scope > svg')) return; // déjà une icône (interface mobile, gabarits explicites)
  const t = el.textContent.trim();
  const r = regles.find(([re]) => re.test(t)); if (!r) return;
  el.insertAdjacentHTML('afterbegin', ico(r[1]));
}
function decorer(racine) {
  racine.querySelectorAll('button:not([data-d]), a[href*="/api/export"]:not([data-d])').forEach((b) => placer(b, BOUTONS));
  racine.querySelectorAll('main h3:not([data-d]), main h2:not([data-d]):not(#titre)').forEach((h) => placer(h, TITRES));
}
// Les pages sont reconstruites à chaque synchronisation : on redécore ce qui est nouveau (une seule fois par image).
export function demarrerDecoration(racine) {
  let attente = false;
  new MutationObserver(() => { if (attente) return; attente = true; requestAnimationFrame(() => { attente = false; decorer(racine); }); })
    .observe(racine, { childList: true, subtree: true });
  decorer(racine);
}
