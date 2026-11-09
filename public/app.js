import { ico, avec, demarrerDecoration } from './icons.js';
const ICONE_MENU = { dashboard: 'dashboard', stocks: 'package', villes: 'building', odoo: 'refresh', implantations: 'pin', ravitaillements: 'truck', transferts: 'swap', prets: 'undo', demandes: 'send', alertes: 'bell', historique: 'history', admin: 'sliders', import: 'database', super: 'shield' };
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const today = () => new Date().toISOString().slice(0, 10);
const uuid = () => crypto.randomUUID();
const fmtTs = (t) => (t ? new Date(t).toLocaleString('fr-FR') : '—');
const TYPES = { RAVITAILLEMENT: 'Ravitaillement', IMPLANTATION: 'Implantation', TRANSFERT: 'Transfert', PRET: 'Prêt', RETOUR_PRET: 'Retour de prêt', ATTRIBUTION: 'Attribution', REGUL_TERRAIN: 'Régul. terrain', REGUL_ODOO: 'Régul. Odoo', MAJ_ODOO: 'MAJ stock Odoo', STOCK_INITIAL: 'Stock d\'ouverture', CONTREPASSATION: 'Correction (contrepassation)', REPORT_RAPPROCHEMENT: 'Report rapprochement', RAVITAILLEMENT_VILLE: 'Ravitaillement (ville)', IMPLANTATION_VILLE: 'Implantation (ville)' };

let me = null, page = 'dashboard', live = false, cache = {}, mobile = null;
let sonOn = true;

// Les lectures déclenchées par le temps réel (autoJusqua) sont signalées « automatiques » : elles ne prolongent pas la session (seule l'activité de l'utilisateur le fait).
let autoJusqua = 0, messageLogin = '';
async function api(path, opt = {}) {
  const r = await fetch('/api' + path, {
    method: opt.method || 'GET', credentials: 'same-origin',
    headers: { ...(opt.body ? { 'Content-Type': 'application/json' } : {}), ...(Date.now() < autoJusqua ? { 'X-Auto': '1' } : {}) },
    body: opt.body ? JSON.stringify(opt.body) : undefined,
  });
  const ct = r.headers.get('content-type') || '';
  const data = ct.includes('json') ? await r.json() : await r.text();
  if (r.status === 401 && path !== '/login') { if (me) { messageLogin = data.code === 'SESSION_INACTIVE' ? data.erreur : ''; es?.close(); me = null; render(); } throw new Error(data.erreur || 'Session expirée'); }
  if (!r.ok) { const e = new Error(data.erreur || 'Erreur'); e.data = data; throw e; }
  return data;
}

function toast(msg, alerte = false) {
  const d = document.createElement('div'); if (alerte) d.className = 'a'; d.textContent = msg;
  $('#toast').append(d); setTimeout(() => d.remove(), alerte ? 12000 : 4500);
}
function beep() {
  if (!sonOn) return;
  try {
    const c = new (window.AudioContext || window.webkitAudioContext)(); const o = c.createOscillator(), g = c.createGain();
    o.type = 'square'; o.frequency.value = 880; o.connect(g); g.connect(c.destination); g.gain.value = 0.15;
    o.start(); setTimeout(() => { o.frequency.value = 660; }, 180); setTimeout(() => { o.stop(); c.close(); }, 380);
  } catch {}
}

// ---------- Temps reel (SSE) ----------
let es;
function connectEvents() {
  if (es) es.close();
  es = new EventSource('/api/events');
  es.onopen = () => { live = true; setLive(); };
  es.onerror = () => { live = false; setLive(); };
  es.addEventListener('change', () => { autoJusqua = Date.now() + 8000; mobile ? mobile.rafraichir() : refreshPage(); });
  es.addEventListener('alerte', (e) => {
    const a = JSON.parse(e.data); toast('🚨 ' + a.message, true); beep();
    if ('Notification' in window && Notification.permission === 'granted') new Notification('Stock critique – ' + a.nom, { body: a.message, silent: !sonOn });
  });
  es.addEventListener('securite', (e) => {
    const a = JSON.parse(e.data); toast('🔒 ' + a.message, true); beep();
    if ('Notification' in window && Notification.permission === 'granted') new Notification('Tentative de connexion', { body: a.message, silent: !sonOn });
  });
}
const setLive = () => { mobile?.live(live); const l = $('.live'); if (l) { l.className = 'live' + (live ? '' : ' off'); l.innerHTML = `<i></i>${live ? 'Synchronisé en direct' : 'Hors ligne – reconnexion…'}`; } };
let timer;
function refreshPage() { clearTimeout(timer); timer = setTimeout(() => { if (me) majPastille(); if (me && ['dashboard', 'stocks', 'prets', 'alertes'].includes(page) && !document.activeElement?.closest('form')) showPage(true); }, 150); }

// ---------- Squelette ----------
const MENU = [
  ['dashboard', 'Tableau de bord'], ['stocks', 'Stocks prestataires'], ['villes', 'Villes de l\'intérieur'], ['odoo', 'Mise à jour du stock Odoo', 'odoo_ref'],
  ['implantations', 'Implantations journalières', 'implantation'], ['ravitaillements', 'Ravitaillements', 'ravitaillement'],
  ['transferts', 'Transferts', 'transfert'], ['prets', 'Prêts et restitutions'], ['demandes', 'Demandes et attributions'], ['alertes', 'Alertes'],
  ['historique', 'Historique'], ['admin', 'Paramètres', 'admin'], ['import', 'Import Excel', 'admin'], ['super', 'Super administration', 'super'],
];
// ---------- Version téléphone ----------
// Petit écran => application mobile (barre d'onglets, saisie plein écran). ?m=0 force l'ordinateur, ?m=1 force le mobile.
function estMobile() {
  const q = new URLSearchParams(location.search).get('m');
  try { if (q === '1') localStorage.setItem('vue', 'mobile'); if (q === '0') localStorage.setItem('vue', 'pc'); } catch {}
  let pref = null; try { pref = localStorage.getItem('vue'); } catch {}
  if (pref === 'pc') return false;
  if (pref === 'mobile') return true;
  return matchMedia('(max-width: 820px)').matches;
}
async function monterMobile() {
  document.body.classList.add('mobile');
  mobile ??= await import('./mobile.js');
  mobile.monter({
    api, toast, uuid, today, fmtTs, TYPES,
    get me() { return me; }, get page() { return page; },
    getSon: () => sonOn,
    setSon: async (v) => { sonOn = v; await api('/me/prefs', { method: 'PATCH', body: { son: v } }); },
    deconnecter: async () => { await api('/logout', { method: 'POST' }); me = null; es?.close(); render(); },
    push: { supportPush, estIOS, installee, enregistrerSW, b64ToBytes },
  });
  mobile.live(live);
}
matchMedia('(max-width: 820px)').addEventListener('change', () => { try { if (localStorage.getItem('vue')) return; } catch {} if (me) location.reload(); });

// Menu principal (groupe « Menu ») ; le reste forme le groupe « Général ».
const GROUPE_MENU = ['dashboard', 'stocks', 'villes', 'odoo', 'implantations', 'ravitaillements', 'transferts', 'prets', 'demandes', 'alertes', 'historique'];
const SOUS_TITRE = {
  dashboard: 'Vue d\'ensemble des stocks de poteaux, en direct.', stocks: 'Stock disponible chez chaque prestataire.', odoo: 'Référence du stock Odoo et son historique.',
  implantations: 'Les poteaux posés sont déduits du stock du prestataire.', ravitaillements: 'Livraisons de poteaux aux prestataires.', transferts: 'Mouvements de poteaux entre prestataires.',
  prets: 'Prêts aux superviseurs et restitutions.', demandes: 'Demandes des superviseurs et attributions de poteaux aux prestataires (sans retour).',
  alertes: 'Alertes de stock critique et notifications.', historique: 'Journal complet et immuable des opérations.',
  admin: 'Seuils d\'alerte et paramètres.', import: 'Importer des classeurs Excel.', super: 'Comptes, prestataires et audit.',
  villes: 'Stock des villes de l\'intérieur, séparé de celui des prestataires.',
};
const initiales = (nom) => String(nom || '').split(/\s+/).filter(Boolean).slice(0, 2).map((m) => m[0]).join('').toUpperCase() || '?';

function render() {
  document.body.classList.toggle('page-connexion', !me); // fond sombre de la page de connexion sur toute la fenêtre
  if (!me) return renderLogin();
  if (estMobile()) return monterMobile();
  document.body.classList.remove('mobile');
  const droits = new Set(me.droits);
  const visibles = MENU.filter((m) => !m[2] || droits.has(m[2]));
  const lien = ([k, t]) => `<a data-p="${k}" href="/?p=${k}" class="${k === page ? 'on' : ''}"${k === page ? ' aria-current="page"' : ''}>${avec(ICONE_MENU[k], t)}${k === 'alertes' ? '<b class="pastille" id="pastille" hidden></b>' : ''}</a>`;
  const general = visibles.filter((m) => !GROUPE_MENU.includes(m[0]));
  $('#app').innerHTML = `<div class="shell"><nav aria-label="Navigation principale">
    <h1><img class="marque logo-theme" src="/logo-symbole.png" alt="Côte d'Ivoire Cables" width="36" height="36"><span>Stocks poteaux<small>Côte d'Ivoire Cables</small></span></h1>
    <p class="groupe">Menu</p>${visibles.filter((m) => GROUPE_MENU.includes(m[0])).map(lien).join('')}
    <p class="groupe">Général</p>${general.map(lien).join('')}
    <a class="vm" href="/?m=1">${avec('smartphone', 'Version mobile')}</a>
    <label class="son">${ico('volume')}<span>Son des alertes</span><input type="checkbox" id="son" ${sonOn ? 'checked' : ''}></label>
    <button class="nl" id="out">${avec('log-out', 'Déconnexion')}</button>
  </nav><main>
    <header class="barre">
      <form class="recherche" id="rf" role="search"><span class="loupe">${ico('search')}</span><input id="rech" type="search" placeholder="Rechercher : prestataire, référence, n°…" aria-label="Rechercher dans l'historique des opérations" autocomplete="off"><kbd aria-hidden="true">/</kbd></form>
      <span class="live"></span>
      <button class="rond" id="cloche" aria-label="Voir les alertes">${ico('bell')}<i class="point" id="point" hidden></i></button>
      <div class="qui"><span class="avatar" aria-hidden="true">${esc(initiales(me.nom))}</span><span class="qui-t">${esc(me.nom)}<small>${me.role === 'super_admin' ? 'Super administrateur' : 'Administrateur'}</small></span></div>
    </header>
    <div class="entete"><div><h2 id="titre"></h2><p class="sous" id="sous"></p></div><div class="actions" id="actions"></div></div>
    <div id="page"></div></main></div>`;
  document.querySelectorAll('nav a[data-p]').forEach((a) => (a.onclick = (e) => { e.preventDefault(); page = a.dataset.p; render(); }));
  $('#out').onclick = async () => { await api('/logout', { method: 'POST' }); me = null; es?.close(); render(); };
  $('#son').onchange = async (e) => { sonOn = e.target.checked; await api('/me/prefs', { method: 'PATCH', body: { son: sonOn } }); };
  $('#cloche').onclick = () => { page = 'alertes'; render(); };
  $('#rf').onsubmit = (e) => { e.preventDefault(); allerHistorique({ q: $('#rech').value.trim() }); }; // la recherche ouvre l'historique, déjà filtré
  setLive(); showPage(); majPastille();
}
// Raccourci « / » : place le curseur dans la recherche (comme sur les sites modernes), sauf pendant une saisie.
addEventListener('keydown', (e) => {
  if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) || !$('#rech')) return;
  e.preventDefault(); $('#rech').focus();
});
// Pastille « stocks critiques » (menu Alertes et cloche), mise à jour à chaque synchronisation.
async function majPastille() {
  try {
    const n = (await api('/stocks')).filter((s) => s.etat === 'CRITIQUE' || s.etat === 'ANOMALIE').length;
    const p = $('#pastille'), pt = $('#point');
    if (p) { p.textContent = n; p.hidden = !n; }
    if (pt) pt.hidden = !n;
  } catch { /* hors ligne : on garde l'état précédent */ }
}
// Titre, sous-titre et boutons d'action de la page courante.
function entetePage() {
  const m = MENU.find((x) => x[0] === page);
  $('#titre').innerHTML = m ? avec(ICONE_MENU[m[0]], m[1]) : '';
  $('#sous').textContent = SOUS_TITRE[page] || '';
  const a = [];
  if (page === 'dashboard') {
    if (me.droits.includes('implantation')) a.push(`<button class="pri" data-go="implantations">${ico('plus')}Nouvelle implantation</button>`);
    if (me.droits.includes('admin')) a.push(`<button data-go="import">${ico('file')}Importer un Excel</button>`);
  }
  $('#actions').innerHTML = a.join('');
  liensInternes($('#actions'));
}
// Éléments [data-go="page"] : ouvrent une autre page de l'application. [data-hist] : ouvrent l'Historique avec ces filtres (JSON). [data-presta] : mouvements d'un prestataire.
function liensInternes(racine) {
  racine.querySelectorAll('[data-go]').forEach((b) => (b.onclick = () => { page = b.dataset.go; render(); }));
  racine.querySelectorAll('[data-hist]').forEach((b) => (b.onclick = () => allerHistorique(JSON.parse(b.dataset.hist))));
  racine.querySelectorAll('[data-presta]').forEach((b) => (b.onclick = () => allerHistorique({ prestataire_id: b.dataset.presta })));
}
// Ouvre l'Historique avec des filtres déjà choisis (tuile du tableau de bord, recherche) : les filtres restent affichés et combinables.
function allerHistorique(filtres) { cache.histFiltres = filtres; page = 'historique'; render(); }

function renderLogin() {
  document.body.classList.remove('mobile');
  $('#app').innerHTML = `<main class="cx"><form class="cx-form" id="lf">
    <img class="cx-logo" src="/logo-symbole.png" alt="Côte d'Ivoire Cables" width="84" height="84">
    <h1 class="cx-titre">Connexion</h1>
    <p class="cx-sous">Gestion des stocks de poteaux</p>
    <div class="cx-champ"><label class="cx-lib" for="cx-email">Adresse e-mail</label>
      <span class="cx-badge" aria-hidden="true">${ico('user')}</span>
      <input id="cx-email" name="email" type="email" required placeholder="Adresse e-mail" autocomplete="username" autocapitalize="off" spellcheck="false"></div>
    <div class="cx-champ"><label class="cx-lib" for="cx-mdp">Mot de passe</label>
      <input id="cx-mdp" name="mot_de_passe" type="password" required placeholder="Mot de passe" autocomplete="current-password">
      <button type="button" class="cx-badge" id="cx-voir" aria-label="Afficher le mot de passe" aria-pressed="false">${ico('lock')}</button></div>
    <p class="cx-err" id="le" role="alert"></p>
    <button class="cx-go" id="cx-go" data-d="1">Se connecter</button></form></main>`;
  if (messageLogin) { $('#le').textContent = messageLogin; messageLogin = ''; }
  // Le badge cadenas affiche / masque le mot de passe (utile sur téléphone).
  $('#cx-voir').onclick = () => {
    const champ = $('#cx-mdp'), visible = champ.type === 'password';
    champ.type = visible ? 'text' : 'password';
    $('#cx-voir').setAttribute('aria-pressed', String(visible));
    $('#cx-voir').setAttribute('aria-label', visible ? 'Masquer le mot de passe' : 'Afficher le mot de passe');
    $('#cx-voir').innerHTML = ico(visible ? 'eye' : 'lock');
  };
  $('#lf').onsubmit = async (e) => {
    e.preventDefault();
    const bouton = $('#cx-go'); bouton.disabled = true; $('#le').textContent = '';
    try { await api('/login', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); await boot(); }
    catch (er) { $('#le').textContent = er.message; bouton.disabled = false; $('#cx-mdp').select(); }
  };
  if (!matchMedia('(pointer: coarse)').matches) $('#cx-email').focus(); // pas de clavier à l'écran qui surgit sur téléphone
}

// ---------- Aides UI ----------
const tagEtat = (e) => `<span class="tag ${e}">${{ CONFORME: 'Conforme', VIGILANCE: 'Vigilance', CRITIQUE: 'Critique', ANOMALIE: 'Anomalie' }[e] || e}</span>`;
function table(cols, rows, empty = 'Aucune donnée.') {
  return `<div class="tw"><table><thead><tr>${cols.map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>${
    rows.length ? rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('') : `<tr><td colspan="${cols.length}">${empty}</td></tr>`}</tbody></table></div>`;
}
function prestOptions(list, sel) { return list.map((p) => `<option value="${p.id}" ${p.id == sel ? 'selected' : ''}>${esc(p.nom)}${p.stock !== undefined ? ` (${p.stock})` : ''}</option>`).join(''); }
// Pagination côté client (la liste est déjà chargée) : évite les longs défilements sans complexifier le serveur.
// `cle` identifie la pagination (une par tableau) ; le numéro de page courant est gardé en mémoire le temps de la session.
function pager(liste, cle, taille = 20) {
  const n = Math.max(1, Math.ceil(liste.length / taille));
  const p = Math.min(Math.max(1, cache[cle] || 1), n); cache[cle] = p;
  const nav = n > 1 ? `<div class="pagin"><button type="button" data-pp="${cle}:-1" ${p <= 1 ? 'disabled' : ''} aria-label="Page précédente">${ico('chevron-left')}</button><span>Page ${p} / ${n} · ${liste.length} au total</span><button type="button" data-pp="${cle}:1" ${p >= n ? 'disabled' : ''} aria-label="Page suivante">${ico('chevron-right')}</button></div>` : '';
  return { page: liste.slice((p - 1) * taille, p * taille), nav };
}
// Relie les boutons [data-pp="cle:±1"] d'une pagination au rechargement de son tableau.
function bindPager(racine, recharger) {
  racine.querySelectorAll('[data-pp]').forEach((b) => (b.onclick = () => { const [cle, sens] = b.dataset.pp.split(':'); cache[cle] = (cache[cle] || 1) + Number(sens); recharger(); }));
}
const ETAT_TXT = { CONFORME: 'Conforme', VIGILANCE: 'Vigilance', CRITIQUE: 'Critique', ANOMALIE: 'Anomalie (négatif)' };
let jaugesAnimees = false; // l'animation d'entrée ne joue qu'une fois, pas à chaque synchronisation
function evolution(ev) {
  // Série complète des 30 derniers jours (les jours sans implantation comptent 0), une barre par jour.
  const par = new Map(ev.map((e) => [e.d, e.q])), jours = [];
  for (let i = 29; i >= 0; i--) { const j = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10); jours.push({ d: j, q: par.get(j) || 0 }); }
  const total = jours.reduce((a, j) => a + j.q, 0), max = Math.max(...jours.map((j) => j.q), 1);
  if (!total) return '<p class="live">Aucune implantation sur 30 jours.</p>';
  return `<div class="evol" role="img" aria-label="Implantations par jour sur 30 jours : ${total} au total, maximum ${max} par jour">${
    jours.map((j) => `<i class="${j.q ? '' : 'zero'}" style="height:${Math.max(j.q / max * 100, 3)}%" title="${j.d} : ${j.q}"></i>`).join('')}</div>
    <p class="live evol-pied"><span>${jours[0].d.slice(5)}</span><span>Total ${total} · max ${max} par jour</span><span>${jours.at(-1).d.slice(5)}</span></p>`;
}

// ---------- Notifications push (arriere-plan) ----------
const supportPush = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const estIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent);
const installee = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const b64ToBytes = (b64) => { const p = '='.repeat((4 - (b64.length % 4)) % 4), r = atob((b64 + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(r, (c) => c.charCodeAt(0)); };

async function enregistrerSW() {
  if (!('serviceWorker' in navigator)) return null;
  try {
    const reg = await navigator.serviceWorker.register('/sw.js');
    await Promise.race([navigator.serviceWorker.ready, new Promise((r) => setTimeout(r, 4000))]); // ne jamais bloquer la page si le service worker tarde
    return reg;
  } catch { return null; }
}
async function renderPush() {
  const box = $('#pushbox'); if (!box) return;
  const info = await api('/push/cle');
  const lignes = [];
  let sub = null, perm = 'Notification' in window ? Notification.permission : 'indisponible';
  if (supportPush()) { const reg = await enregistrerSW(); sub = reg ? await reg.pushManager.getSubscription() : null; }
  const etat = !supportPush() ? 'Non pris en charge par ce navigateur'
    : !info.configure ? 'Serveur non configuré (clés VAPID absentes du .env)'
    : perm === 'denied' ? 'Bloqué dans les réglages du navigateur'
    : sub ? 'Activé sur cet appareil' : 'Non activé sur cet appareil';
  if (estIOS() && !installee()) lignes.push('<div class="warn">iPhone / iPad : installez d\'abord l\'application (Partager → « Sur l\'écran d\'accueil »), puis ouvrez-la depuis l\'icône. iOS 16.4 minimum, et adresse en HTTPS.</div>');
  box.innerHTML = `<h3>Notifications sur cet appareil</h3><p><b>${esc(etat)}</b></p>${lignes.join('')}
    <div class="filters" style="margin:8px 0 0">
      <button class="pri" id="pOn" ${!supportPush() || !info.configure || sub ? 'disabled' : ''}>Activer les notifications</button>
      <button id="pOff" ${sub ? '' : 'disabled'}>Désactiver sur cet appareil</button>
      <button id="pTest" ${sub ? '' : 'disabled'}>Envoyer une notification de test</button>
    </div><p class="live">Destinataires : comptes dont l'option « Reçoit les alertes » est cochée (Super administration → Comptes). Le son d'une notification dépend du téléphone (réglages du système) ; l'option « Son des alertes » du menu coupe le son pour ce compte.</p>`;
  $('#pOn').onclick = async () => {
    try {
      if (await Notification.requestPermission() !== 'granted') { toast('Autorisation refusée : autorisez les notifications dans le navigateur.'); return renderPush(); }
      const reg = await enregistrerSW();
      const s2 = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(info.cle) });
      await api('/push/abonner', { method: 'POST', body: { subscription: s2.toJSON() } });
      toast('Notifications activées sur cet appareil.');
    } catch (e) { toast('Activation impossible : ' + e.message); }
    renderPush();
  };
  $('#pOff').onclick = async () => {
    try { const reg = await enregistrerSW(); const s2 = await reg.pushManager.getSubscription(); if (s2) { await api('/push/desabonner', { method: 'POST', body: { endpoint: s2.endpoint } }); await s2.unsubscribe(); } toast('Notifications désactivées sur cet appareil.'); } catch (e) { toast(e.message); }
    renderPush();
  };
  $('#pTest').onclick = async () => {
    try { const r = await api('/push/test', { method: 'POST', body: {} }); toast(`Test envoyé : ${r.ok}/${r.appareils} appareil(s)${r.echecs ? ', ' + r.echecs + ' échec(s)' : ''}.`); } catch (e) { toast(e.message); }
  };
}

// ---------- Pages ----------
// Histogramme vertical : une colonne par prestataire, colorée selon son état ; les seuils sont des lignes pointillées communes.
function barres(stocks, seuils) {
  const max = Math.max(seuils.vigilance * 1.6, ...stocks.map((s) => s.stock), 1), haut = Math.ceil(max / 50) * 50;
  const pos = (v) => Math.min(100, Math.max(0, v / haut * 100));
  const graduations = [0, 0.25, 0.5, 0.75, 1].map((k) => `<span style="bottom:${k * 100}%">${Math.round(haut * k)}</span>`).join('');
  const anime = jaugesAnimees ? '' : ' anime'; jaugesAnimees = true;
  return `<div class="barres${anime}" role="group" aria-label="Stock par prestataire, avec les seuils critique (${seuils.critique}) et vigilance (${seuils.vigilance})">
    <div class="plan"><div class="graduations" aria-hidden="true">${graduations}</div>
      <i class="seuil crit" style="bottom:${pos(seuils.critique)}%"><b>${seuils.critique}</b></i><i class="seuil vig" style="bottom:${pos(seuils.vigilance)}%"><b>${seuils.vigilance}</b></i>
      <div class="cols">${stocks.map((s) => `<button type="button" class="col etat-${s.etat}" data-presta="${s.id}" title="${esc(s.nom)} : ${s.stock} poteaux, ${ETAT_TXT[s.etat]} · voir les mouvements"><span class="v">${s.stock}</span><i style="height:${pos(Math.max(s.stock, 0))}%"></i></button>`).join('')}</div></div>
    <div class="noms">${stocks.map((s) => `<span title="${esc(s.nom)}">${esc(s.nom)}</span>`).join('')}</div>
    <p class="live legende-b"><span class="pt etat-CONFORME"></span>Conforme <span class="pt etat-VIGILANCE"></span>Vigilance (jusqu'à ${seuils.vigilance}) <span class="pt etat-CRITIQUE"></span>Critique (jusqu'à ${seuils.critique})</p></div>
    ${tableImplDossiers(stocks, 'Prestataire')}`;
}
// Détail par ligne (prestataire ou ville) des poteaux implantés et dossiers traités DU JOUR (pas le cumul total), sous chaque histogramme.
function tableImplDossiers(stocks, colonne) {
  return table([colonne, 'Poteaux implantés aujourd\'hui', 'Dossiers traités aujourd\'hui'],
    stocks.map((s) => [esc(s.nom), s.implantes ?? 0, s.dossiers ?? 0]));
}
// Même principe que barres(), pour les villes de l'intérieur (stock totalement séparé des prestataires) : aucune navigation
// vers l'historique des prestataires (data-ville, pas data-presta), ouvre juste la page Villes de l'intérieur.
function barresVilles(stocks, seuils) {
  const max = Math.max(seuils.vigilance * 1.6, ...stocks.map((s) => s.stock), 1), haut = Math.ceil(max / 50) * 50;
  const pos = (v) => Math.min(100, Math.max(0, v / haut * 100));
  const graduations = [0, 0.25, 0.5, 0.75, 1].map((k) => `<span style="bottom:${k * 100}%">${Math.round(haut * k)}</span>`).join('');
  return `<div class="barres" role="group" aria-label="Stock par ville de l'intérieur, avec les seuils critique (${seuils.critique}) et vigilance (${seuils.vigilance})">
    <div class="plan"><div class="graduations" aria-hidden="true">${graduations}</div>
      <i class="seuil crit" style="bottom:${pos(seuils.critique)}%"><b>${seuils.critique}</b></i><i class="seuil vig" style="bottom:${pos(seuils.vigilance)}%"><b>${seuils.vigilance}</b></i>
      <div class="cols">${stocks.map((s) => `<button type="button" class="col etat-${s.etat}" data-go="villes" title="${esc(s.nom)} : ${s.stock} poteaux, ${ETAT_TXT[s.etat]} · voir les villes de l'intérieur"><span class="v">${s.stock}</span><i style="height:${pos(Math.max(s.stock, 0))}%"></i></button>`).join('')}</div></div>
    <div class="noms">${stocks.map((s) => `<span title="${esc(s.nom)}">${esc(s.nom)}</span>`).join('')}</div>
    <p class="live legende-b"><span class="pt etat-CONFORME"></span>Conforme <span class="pt etat-VIGILANCE"></span>Vigilance (jusqu'à ${seuils.vigilance}) <span class="pt etat-CRITIQUE"></span>Critique (jusqu'à ${seuils.critique})</p></div>
    ${tableImplDossiers(stocks, 'Ville')}`;
}
// Anneau des états : part des prestataires conformes / en vigilance / critiques.
function anneau(stocks) {
  const n = stocks.length, c = (e) => stocks.filter((s) => s.etat === e).length;
  const ok = c('CONFORME'), vig = c('VIGILANCE'), crit = n - ok - vig;
  const a = n ? ok / n * 100 : 0, b = n ? (ok + vig) / n * 100 : 0;
  return `<div class="anneau" role="img" aria-label="${ok} prestataire(s) conforme(s) sur ${n}, ${vig} en vigilance, ${crit} critique(s)" style="--a:${a}%;--b:${b}%"><div><b>${ok}<small>/${n}</small></b><span>conformes</span></div></div>
    <ul class="legende"><li class="etat-CONFORME"><i></i>Conforme<b>${ok}</b></li><li class="etat-VIGILANCE"><i></i>Vigilance<b>${vig}</b></li><li class="etat-CRITIQUE"><i></i>Critique<b>${crit}</b></li></ul>`;
}
const ICONE_OPERATION = { IMPLANTATION: 'pin', RAVITAILLEMENT: 'truck', TRANSFERT: 'swap', PRET: 'undo', RETOUR_PRET: 'undo', ATTRIBUTION: 'send', MAJ_ODOO: 'refresh', REGUL_TERRAIN: 'sliders', REGUL_ODOO: 'sliders', CONTREPASSATION: 'x', STOCK_INITIAL: 'package', RAVITAILLEMENT_VILLE: 'truck', IMPLANTATION_VILLE: 'pin' };

const PAGES_DASHBOARD = async () => {
  const d = await api('/dashboard');
  const o = d.odoo, ind = d.indicateurs, critiques = d.stocks.filter((s) => s.etat === 'CRITIQUE' || s.etat === 'ANOMALIE');
  const kpi = (cls, titre, valeur, pied, vers, icone = 'arrow-up-right') => `<article class="kpi ${cls}"><header><h3>${titre}</h3>${vers ? `<button class="rond" data-go="${vers}" aria-label="Ouvrir : ${titre}">${ico(icone)}</button>` : ''}</header><p class="chiffre">${valeur}</p><p class="pied">${pied}</p></article>`;
  const alertes = critiques.length
    ? `<ul class="liste-al">${critiques.slice(0, 5).map((s) => `<li class="etat-${s.etat}"><span class="pt"></span><div><b>${esc(s.nom)}</b><small>${s.stock} poteau${s.stock > 1 ? 'x' : ''} restant${s.stock > 1 ? 's' : ''}</small></div>${tagEtat(s.etat)}</li>`).join('')}</ul>
       ${me.droits.includes('ravitaillement') ? `<button class="pri large" data-go="ravitaillements">${ico('truck')}Planifier un ravitaillement</button>` : ''}`
    : `<p class="vide-ok">${ico('check')}<span>Aucun stock critique.<small>Tous les prestataires sont au-dessus du seuil de ${d.seuils.critique} poteaux.</small></span></p>`;
  const operations = d.dernieres.slice(0, 6).map((x) => `<li><span class="tuile">${ico(ICONE_OPERATION[x.type] || 'file')}</span>
      <div><b>${esc(TYPES[x.type] || x.type)}</b><small>${x.lignes.map((l) => `${esc(l.prestataire || l.ville || 'Odoo')} ${l.delta > 0 ? '+' : ''}${l.delta}`).join(' · ') || '—'}</small><small>${esc(x.date_op)} · ${esc(x.user_nom || '')}</small></div>
      <span class="tag ${x.statut}">${x.statut === 'ANNULE' ? 'Annulée' : 'Valide'}</span></li>`).join('');
  const aujourdhui = new Date().toISOString().slice(0, 10);
  const activite = [
    ['pin', 'implantés aujourd\'hui', ind.aujourdhui, { type: 'IMPLANTATION', from: aujourdhui, to: aujourdhui }],
    ['calendar', 'cette semaine', ind.semaine, { type: 'IMPLANTATION' }], ['calendar', 'ce mois', ind.mois, { type: 'IMPLANTATION' }],
    ['check', 'posés au total', d.terrain.implantations, { type: 'IMPLANTATION' }], ['truck', 'ravitaillés au total', d.terrain.ravitaillements, { type: 'RAVITAILLEMENT' }],
    ['swap', 'transferts', d.terrain.transferts, { type: 'TRANSFERT' }], ['send', 'poteaux attribués', ind.attribue_total, { type: 'ATTRIBUTION' }],
  ].map(([i, l, v, filtre]) => `<button type="button" class="mini" data-hist='${JSON.stringify(filtre)}' title="Voir le détail"><span class="tuile">${ico(i)}</span><b>${v}</b><small>${l}</small></button>`).join('')
    + `<button type="button" class="mini" data-go="demandes"><span class="tuile">${ico('send')}</span><b>${ind.demandes_en_cours}</b><small>demandes en cours</small></button>`
    + `<div class="mini" title="Cumul des implantations prestataires et villes de l'intérieur"><span class="tuile">${ico('file')}</span><b>${ind.dossiers_traites_total}</b><small>dossiers traités</small></div>`;
  return `<div class="kpis">
      ${kpi('kpi-pri', 'Stock total', d.total.valeur ?? '—', d.total.valeur == null ? 'À additionner : voir Paramètres' : `${ico('trending-up')}Odoo + prestataires + villes`, 'stocks')}
      ${kpi('', 'Stock Odoo', o ? o.disponible : '—', o ? `Référence ${o.reference} au ${esc(o.date_releve)}` : 'Aucune référence saisie', 'odoo')}
      ${kpi('', 'Chez les prestataires', d.terrain.total, `${d.stocks.length} prestataire${d.stocks.length > 1 ? 's' : ''} suivis`, 'stocks')}
      ${kpi('', 'Stock total Abidjan', o ? o.disponible + d.terrain.total : '—', o ? 'Odoo + prestataires' : 'Stock Odoo non renseigné', 'stocks')}
      ${kpi(critiques.length ? 'kpi-alerte' : '', 'Stocks critiques', d.terrain.critiques, critiques.length ? 'À ravitailler en priorité' : 'Tout est conforme', 'alertes')}
      ${kpi('', 'Villes de l\'intérieur', d.villes.total, `${d.villes.stocks.length} ville${d.villes.stocks.length > 1 ? 's' : ''} suivie${d.villes.stocks.length > 1 ? 's' : ''}`, 'villes')}
      ${kpi('', 'Dossiers traités', ind.dossiers_traites_total, 'Prestataires + villes de l\'intérieur')}
    </div>
    ${d.total.avertissement ? `<div class="warn">${esc(d.total.avertissement)}</div>` : ''}
    <div class="dash">
      <section class="carte c-graph"><header><h3>${ico('gauge')}Stock par prestataire</h3></header>${barres(d.stocks, d.seuils)}</section>
      <section class="carte c-alertes"><header><h3>${ico('bell')}Alertes de stock</h3><button data-go="alertes">Tout voir</button></header>${alertes}</section>
      <section class="carte c-ops"><header><h3>${ico('history')}Dernières opérations</h3><button data-go="historique">Historique</button></header>${operations ? `<ul class="liste-ops">${operations}</ul>` : '<p class="live">Aucune opération pour l\'instant.</p>'}</section>
      <section class="carte c-evol"><header><h3>${ico('chart')}Implantations, 30 jours</h3></header>${evolution(d.evolution)}</section>
      <section class="carte c-etats"><header><h3>${ico('layers')}États des stocks</h3></header>${anneau(d.stocks)}</section>
      <section class="carte sombre c-prets"><header><h3>${ico('undo')}Prêts en cours</h3><button class="rond clair" data-go="prets" aria-label="Ouvrir les prêts et restitutions">${ico('arrow-up-right')}</button></header>
        <p class="chiffre">${ind.prets_en_cours}</p><p class="pied">${ind.reste_a_restituer} poteau${ind.reste_a_restituer > 1 ? 'x' : ''} à restituer</p><div class="vague" aria-hidden="true"></div></section>
      <section class="carte c-villes"><header><h3>${ico('building')}Stock par ville de l'intérieur</h3><button class="rond" data-go="villes" aria-label="Ouvrir Villes de l'intérieur">${ico('arrow-up-right')}</button></header>
        <div class="kpis kpis-villes">
          <p class="chiffre">${d.villes.total}<small>poteaux, ${d.villes.stocks.length} ville${d.villes.stocks.length > 1 ? 's' : ''} suivie${d.villes.stocks.length > 1 ? 's' : ''}${d.villes.critiques ? ` · ${d.villes.critiques} critique${d.villes.critiques > 1 ? 's' : ''}` : ''}</small></p>
        </div>
        ${d.villes.stocks.length ? barresVilles(d.villes.stocks, d.seuils) : '<p class="live">Aucune ville enregistrée pour l\'instant.</p>'}</section>
      <section class="carte c-activite"><header><h3>${ico('calendar')}Activité</h3></header><div class="minis">${activite}</div></section>
    </div>`;
};

const PAGES = {
  async dashboard() { return PAGES_DASHBOARD(); },

  async stocks(el) {
    const s = await api('/stocks'), peutAjuster = me.droits.includes('regul_terrain');
    const { page, nav } = pager(s, 'pStocks');
    el.innerHTML = table(['Prestataire', 'Stock disponible', 'État', 'Dernier ravitaillement', ...(peutAjuster ? ['Ajuster'] : [])],
      page.map((x) => [`<b>${esc(x.nom)}</b>`, x.stock, tagEtat(x.etat), esc(x.dernier_ravitaillement || '—'),
        ...(peutAjuster ? [`<button class="rond" data-ajuste="${x.id}" data-sens="1" title="Ajouter des poteaux à ${esc(x.nom)}" aria-label="Ajouter des poteaux à ${esc(x.nom)}">${ico('plus')}</button> <button class="rond" data-ajuste="${x.id}" data-sens="-1" title="Retirer des poteaux à ${esc(x.nom)}" aria-label="Retirer des poteaux à ${esc(x.nom)}">${ico('minus')}</button>`] : [])])) + nav
      + (me.droits.includes('admin') ? '<p><a href="/api/export/stocks.csv">Exporter en CSV</a></p>' : '');
    bindPager(el, () => PAGES.stocks(el));
    if (!peutAjuster) return;
    el.querySelectorAll('[data-ajuste]').forEach((b) => (b.onclick = () => {
      const x = s.find((p) => String(p.id) === b.dataset.ajuste);
      ajusterStock(x, Number(b.dataset.sens)).catch((er) => toast(er.message));
    }));
  },

  // Villes de l'intérieur : stock totalement séparé de celui des prestataires (aucun rapprochement entre les deux).
  async villes(el) {
    const vs = await api('/villes/stocks'), peutAjuster = me.droits.includes('regul_terrain');
    const canRav = me.droits.includes('ravitaillement'), canImp = me.droits.includes('implantation');
    const actions = [...(canRav ? [['ravitaillement', 'Ravitaillement : livraison à une ville']] : []), ...(canImp ? [['implantation', 'Implantation : poteaux posés']] : [])];
    const { page, nav } = pager(vs, 'pVilles');
    el.innerHTML = (actions.length ? `<form class="form" id="f"><h3>Ravitaillement ou implantation</h3>
      <label>Action</label><select name="action" id="act">${actions.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>
      <div class="row"><div><label>Date</label><input name="date" type="date" value="${today()}" required></div><div><label>Quantité</label><input name="quantite" type="number" min="1" required></div></div>
      <label>Ville</label><select name="ville_id" required><option value="">— choisir —</option>${vs.map((v) => `<option value="${v.id}">${esc(v.nom)} (${v.stock})</option>`).join('')}</select>
      <div id="b-dossiers" hidden><label>Dossiers traités</label><input name="dossiers_traites" type="number" min="0" step="1"></div>
      <label>Commentaire</label><input name="commentaire">
      <p class="err" id="e"></p><button class="pri" id="fb">Enregistrer</button></form><br>` : '')
      + table(['Ville', 'Stock disponible', 'État', ...(peutAjuster ? ['Ajuster'] : [])], page.map((v) => [`<b>${esc(v.nom)}</b>`, v.stock, tagEtat(v.etat),
        ...(peutAjuster ? [`<button class="rond" data-ajuste-ville="${v.id}" data-sens="1" title="Ajouter des poteaux à ${esc(v.nom)}" aria-label="Ajouter des poteaux à ${esc(v.nom)}">${ico('plus')}</button> <button class="rond" data-ajuste-ville="${v.id}" data-sens="-1" title="Retirer des poteaux à ${esc(v.nom)}" aria-label="Retirer des poteaux à ${esc(v.nom)}">${ico('minus')}</button>`] : [])]), 'Aucune ville enregistrée. Un super administrateur peut en ajouter dans Super administration.') + nav;
    bindPager(el, () => PAGES.villes(el));
    if (peutAjuster) {
      el.querySelectorAll('[data-ajuste-ville]').forEach((b) => (b.onclick = () => {
        const v = vs.find((x) => String(x.id) === b.dataset.ajusteVille);
        ajusterStock(v, Number(b.dataset.sens), 'VILLE').catch((er) => toast(er.message));
      }));
    }
    const f = $('#f');
    if (!f) return;
    const act = $('#act'), bd = $('#b-dossiers'), bdInput = bd.querySelector('input');
    const bascule = () => { const impl = act.value === 'implantation'; bd.hidden = !impl; bdInput.required = impl; if (!impl) bdInput.value = ''; };
    act.onchange = bascule; bascule();
    let cle = uuid();
    f.onsubmit = async (e) => {
      e.preventDefault(); $('#e').textContent = '';
      const b = Object.fromEntries(new FormData(f)); b.quantite = Number(b.quantite); b.cle = cle;
      if (b.dossiers_traites === '') delete b.dossiers_traites; else if (b.dossiers_traites !== undefined) b.dossiers_traites = Number(b.dossiers_traites);
      const action = $('#act').value, villeNom = vs.find((v) => String(v.id) === b.ville_id)?.nom;
      if (!confirm(`${action === 'ravitaillement' ? 'Ravitailler' : 'Implanter'} ${b.quantite} poteau(x) ${action === 'ravitaillement' ? 'à' : 'pour'} ${villeNom} ?`)) return;
      const btn = $('#fb'); btn.disabled = true;
      try {
        const r = await enregistrerControlantDoublon(action === 'ravitaillement' ? '/villes/ravitaillements' : '/villes/implantations', b);
        if (!r) { btn.disabled = false; return; }
        toast(r.doublon ? 'Déjà enregistré (doublon ignoré).' : 'Opération enregistrée.'); cle = uuid(); showPage();
      } catch (er) { $('#e').textContent = er.message; btn.disabled = false; }
    };
    if (!canImp) return;
    const z = document.createElement('section'); z.className = 'form'; z.style.marginTop = '18px'; el.append(z);
    pageImportExcel(z, { type: 'implantations', cible: 'villes' });
  },

  async odoo(el) {
    const [refs, d] = await Promise.all([api('/odoo/refs'), api('/dashboard')]);
    const o = d.odoo; const { page, nav } = pager(refs, 'pOdoo');
    el.innerHTML = `<div class="warn">Saisissez ici la quantité <b>réelle</b> affichée dans Odoo. Elle devient le nouveau point de référence ; l'ancienne valeur est conservée et aucun mouvement antérieur n'est supprimé ni déduit une seconde fois.</div>
    <form class="form" id="f"><h3>MISE À JOUR DU STOCK ODOO</h3>
      <p>Stock Odoo actuellement calculé : <b>${o ? o.disponible : '—'}</b></p>
      <div class="row"><div><label>Date du relevé</label><input name="date_releve" type="date" value="${today()}" required></div>
      <div><label>Heure du relevé (facultatif)</label><input name="heure_releve" type="time"></div></div>
      <label>Nouveau nombre de poteaux disponible dans Odoo</label><input name="valeur" type="number" min="0" step="1" required>
      <label>Motif / commentaire</label><input name="motif">
      <div id="rapp" hidden class="warn"></div><p class="err" id="e"></p>
      <button class="pri">Valider la nouvelle référence</button></form>
    <h3 style="margin:16px 0 8px">Historique des références</h3>
    ${table(['Date relevé', 'Valeur saisie', 'Ancienne valeur calculée', 'Écart', 'Utilisateur', 'Enregistré le', 'Motif'],
      page.map((r) => [r.date_releve, `<b>${r.valeur}</b>`, r.ancienne_valeur ?? '—', r.ecart ?? '—', esc(r.user_nom), fmtTs(r.ts), esc(r.motif || '')])) + nav}`;
    bindPager(el, () => PAGES.odoo(el));
    const f = $('#f'); let cle = uuid();
    f.onsubmit = async (e) => {
      e.preventDefault(); $('#e').textContent = '';
      const b = Object.fromEntries(new FormData(f)); b.valeur = Number(b.valeur); b.cle = cle;
      if (!b.heure_releve) delete b.heure_releve;
      const dec = f.querySelector('[name=rapprochement]'); if (dec) b.rapprochement = dec.value;
      if (!confirm(`Confirmer le nouveau stock de référence Odoo : ${b.valeur} ?`)) return;
      try { const r = await api('/odoo', { method: 'POST', body: b }); toast(`Référence enregistrée. Stock Odoo disponible : ${r.disponible}`); cle = uuid(); showPage(); }
      catch (er) {
        $('#e').textContent = er.message;
        if (er.data?.code === 'RAPPROCHEMENT') {
          $('#rapp').hidden = false;
          $('#rapp').innerHTML = `<b>Rapprochement nécessaire</b><br>${er.data.mouvements.length} mouvement(s) Odoo enregistré(s) après l'heure du relevé :<br>${er.data.mouvements.map((m) => `• ${esc(TYPES[m.type] || m.type)} ${m.delta > 0 ? '+' : ''}${m.delta}`).join('<br>')}<br>
          <label>Ces mouvements sont-ils :</label><select name="rapprochement"><option value="inclus">déjà inclus dans la nouvelle valeur (ne pas les redéduire)</option><option value="posterieurs">postérieurs au relevé (les appliquer en plus)</option></select><br>Validez à nouveau.`;
        }
      }
    };
  },

  async implantations(el) {
    await simpleForm(el, 'Implantation journalière', '/implantations', [['date'], ['prestataire', 'prestataire_id', true], ['quantite', 'Nombre de poteaux implantés'], ['dossiers'], ['commentaire']], 'implantation', 'Enregistrer l\'implantation');
    if (!me.droits.includes('implantation')) return;
    const z = document.createElement('section'); z.className = 'form'; z.style.marginTop = '18px'; el.append(z);
    pageImportExcel(z, { type: 'implantations' });
  },
  async ravitaillements(el) {
    return simpleForm(el, 'Ravitaillement', '/ravitaillements', [['date'], ['source'], ['prestataire', 'prestataire_id', true], ['quantite', 'Quantité livrée'], ['reference', 'Référence du bon (facultatif)'], ['commentaire']], 'ravitaillement', 'Enregistrer le ravitaillement');
  },
  async transferts(el) {
    return simpleForm(el, 'Transfert entre prestataires', '/transferts', [['date'], ['prestataire', 'donneur_id', true, 'Prestataire donneur'], ['prestataire', 'receveur_id', true, 'Prestataire receveur'], ['quantite'], ['reference', 'Référence (facultatif)'], ['commentaire', 'Motif (facultatif)']], 'transfert', 'Enregistrer le transfert');
  },

  async prets(el) {
    const [prets, activites] = await Promise.all([api('/prets'), api('/activites')]);
    const canPret = me.droits.includes('pret'), canRet = me.droits.includes('retour');
    const dossier = cache.pretDossier || null; // nom du superviseur ouvert, ou null pour la liste des dossiers
    const ouvertsTous = prets.filter((p) => p.statut === 'EN COURS');
    const ouverts = dossier ? ouvertsTous.filter((p) => p.beneficiaire === dossier) : ouvertsTous;
    const noms = [...new Set(prets.map((p) => p.beneficiaire))].sort((a, b) => a.localeCompare(b));
    const actions = [...(canPret ? [['pret', 'Prêt : sortie de poteaux']] : []), ...(canRet ? [['retour', 'Restitution : retour de poteaux']] : [])];
    const form = actions.length ? `<form class="form" id="f"><h3 id="ft">Prêt ou restitution</h3>
      <label>Action</label><select name="action" id="act">${actions.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>
      <div id="b-pret">
        <div class="row"><div><label>Date</label><input name="date" type="date" value="${today()}" required></div><div><label>Quantité</label><input name="quantite" type="number" min="1" required></div></div>
        <label>Bénéficiaire (superviseur)</label><input name="beneficiaire" list="pret-sup-liste" value="${esc(dossier || '')}" required><datalist id="pret-sup-liste">${noms.map((n) => `<option value="${esc(n)}">`).join('')}</datalist>
        <label>Activité</label><select name="activite" required><option value="">Choisir l'activité…</option>${activites.map((a) => `<option>${esc(a)}</option>`).join('')}</select>
        <label>Source du stock</label><select name="source"><option value="ODOO">Stock Odoo (déduit d'Odoo)</option><option value="AUTRE">Autre (aucun effet sur les stocks suivis)</option></select>
        <label>Commentaire</label><input name="commentaire">
      </div>
      <div id="b-retour" hidden>
        ${ouverts.length ? `<label>Prêt concerné</label><select name="pret_id" id="rp" required>${ouverts.map((p) => `<option value="${p.id}" data-reste="${p.reste}">${esc(p.ref)} · ${esc(p.beneficiaire)}${p.activite ? ' · ' + esc(p.activite) : ''} · reste ${p.reste}</option>`).join('')}</select>
        <div class="row"><div><label>Date de restitution</label><input name="r_date" type="date" value="${today()}" required></div><div><label id="rq-l">Quantité restituée</label><input name="r_quantite" id="rq" type="number" min="1" required></div></div>
        <label>Commentaire</label><input name="r_commentaire">` : '<p class="live">Aucun prêt en cours : il n\'y a rien à restituer.</p>'}
      </div>
      <p class="err" id="e"></p><button class="pri" id="fb">Enregistrer le prêt</button></form><br>` : '';

    if (!dossier) {
      // ---------- Liste des dossiers (un par superviseur) ----------
      const parSuperviseur = new Map();
      for (const p of prets) {
        const d = parSuperviseur.get(p.beneficiaire) ?? { nom: p.beneficiaire, n: 0, prete: 0, restitue: 0, reste: 0, derniere: p.date_pret };
        d.n++; d.prete += p.quantite; d.restitue += p.restitue; d.reste += p.reste;
        if (p.date_pret > d.derniere) d.derniere = p.date_pret;
        parSuperviseur.set(p.beneficiaire, d);
      }
      const dossiers = [...parSuperviseur.values()].sort((a, b) => b.reste - a.reste || a.nom.localeCompare(b.nom));
      const totalReste = dossiers.reduce((s, d) => s + d.reste, 0);
      const { page, nav } = pager(dossiers, 'pPretsDossiers');
      el.innerHTML = form
        + (totalReste ? `<p class="live">${dossiers.filter((d) => d.reste > 0).length} superviseur(s) avec un solde en cours · <b>${totalReste}</b> poteau(x) au total à restituer.</p>` : '<p class="live">Aucun solde en cours : tous les prêts sont soldés.</p>')
        + table(['Superviseur', 'Prêts', 'Prêté', 'Restitué', 'Reste à restituer', 'Dernier prêt', ''],
          page.map((d) => [esc(d.nom), d.n, d.prete, d.restitue, d.reste > 0 ? `<b>${d.reste}</b>` : '0', d.derniere, `<button data-dossier="${esc(d.nom)}">${ico('file')}Ouvrir le dossier</button>`]), 'Aucun prêt enregistré.')
        + nav;
      bindPager(el, () => PAGES.prets(el));
      el.querySelectorAll('[data-dossier]').forEach((b) => (b.onclick = () => { cache.pretDossier = b.dataset.dossier; cache.pPrets = 1; showPage(); }));
    } else {
      // ---------- Dossier d'un superviseur ----------
      const mesPrets = prets.filter((p) => p.beneficiaire === dossier);
      const totaux = mesPrets.reduce((a, p) => ({ prete: a.prete + p.quantite, restitue: a.restitue + p.restitue, reste: a.reste + p.reste }), { prete: 0, restitue: 0, reste: 0 });
      const { page, nav } = pager(mesPrets, 'pPrets');
      el.innerHTML = `<button type="button" id="pret-retour">${ico('chevron-left')}Tous les superviseurs</button>
        <h3 style="margin:10px 0 0">${esc(dossier)}</h3>
        <dl class="faits"><div><dd>${totaux.prete}</dd><dt>${ico('truck')}poteaux prêtés</dt></div><div><dd>${totaux.restitue}</dd><dt>${ico('undo')}poteaux restitués</dt></div><div><dd${totaux.reste > 0 ? ' style="color:var(--bad)"' : ''}>${totaux.reste}</dd><dt>${ico('alert')}reste à restituer</dt></div></dl>
        ` + form
        + table(['Référence', 'Date', 'Activité', 'Prêté', 'Restitué', 'Reste à restituer', 'Statut', 'Actions'],
          page.map((p) => [p.ref, p.date_pret, esc(p.activite || ''), p.quantite, p.restitue, `<b>${p.reste}</b>`, p.statut,
            canRet && p.statut === 'EN COURS' ? `<button data-r="${p.id}">Restitution</button>` : '']))
        + nav;
      bindPager(el, () => PAGES.prets(el));
      $('#pret-retour').onclick = () => { cache.pretDossier = null; showPage(); };
    }

    const f = $('#f');
    if (!f) return;
    const act = $('#act'), rp = $('#rp'), rq = $('#rq');
    // Chaque action n'affiche et ne valide que ses propres champs (les champs de l'autre action sont désactivés).
    const bascule = () => {
      const retour = act.value === 'retour';
      $('#b-pret').hidden = retour; $('#b-retour').hidden = !retour;
      $('#b-pret').querySelectorAll('input,select').forEach((i) => (i.disabled = retour));
      $('#b-retour').querySelectorAll('input,select').forEach((i) => (i.disabled = !retour));
      $('#fb').textContent = retour ? 'Enregistrer la restitution' : 'Enregistrer le prêt';
      $('#fb').disabled = retour && !ouverts.length;
      $('#e').textContent = '';
    };
    const maxRestitution = () => { const r = Number(rp?.selectedOptions[0]?.dataset.reste || 0); if (rq) { rq.max = r; $('#rq-l').textContent = `Quantité restituée (maximum ${r})`; } };
    act.onchange = bascule; rp?.addEventListener('change', maxRestitution);
    bascule(); maxRestitution();
    let clePret = uuid(), cleRetour = uuid();
    f.onsubmit = async (e) => {
      e.preventDefault(); $('#e').textContent = '';
      const b = Object.fromEntries(new FormData(f));
      try {
        if (act.value === 'retour') {
          const q = Number(b.r_quantite);
          if (!confirm(`Enregistrer la restitution de ${q} poteau(x) pour « ${rp.selectedOptions[0].textContent} » ?`)) return;
          await api(`/prets/${b.pret_id}/retour`, { method: 'POST', body: { quantite: q, date: b.r_date, commentaire: b.r_commentaire, cle: cleRetour } });
          toast('Restitution enregistrée.'); cleRetour = uuid();
        } else {
          const body = { date: b.date, quantite: Number(b.quantite), beneficiaire: b.beneficiaire, activite: b.activite, source: b.source, commentaire: b.commentaire, cle: clePret };
          if (!confirm(`Prêter ${body.quantite} poteau(x) à ${body.beneficiaire} (${body.activite}) ?`)) return;
          if (!(await enregistrerControlantDoublon('/prets', body))) return;
          toast('Prêt enregistré.'); clePret = uuid();
        }
        showPage();
      } catch (er) { $('#e').textContent = er.message; }
    };
    // Le bouton « Restitution » d'une ligne préremplit le formulaire.
    el.querySelectorAll('[data-r]').forEach((b) => (b.onclick = () => {
      act.value = 'retour'; bascule(); rp.value = b.dataset.r; maxRestitution(); rq.value = ''; f.scrollIntoView({ behavior: 'smooth' }); rq.focus();
    }));
  },

  async demandes(el) {
    const [st, demandesAll, superviseurs] = await Promise.all([api('/stocks'), api('/demandes'), api('/superviseurs')]);
    const filtres = cache.demFiltres || {};
    const peutDemander = me.droits.includes('pret'), peutAttribuer = peutDemander;
    el.innerHTML = (peutDemander ? `<form class="form" id="df"><h3>Nouvelle demande</h3>
      <div class="row"><div><label>Date</label><input name="date" type="date" value="${today()}" required></div><div><label>Prestataire bénéficiaire</label><select name="prestataire_id" required><option value="">— choisir —</option>${prestOptions(st)}</select></div></div>
      <label>Superviseur demandeur</label><input name="superviseur" list="sup-liste" required placeholder="Nom du superviseur"><datalist id="sup-liste">${superviseurs.map((s) => `<option value="${esc(s)}">`).join('')}</datalist>
      <label>Motif</label><input name="motif" maxlength="200" placeholder="Ex. chantier, remplacement de poteaux…">
      <label>Quantité demandée</label><input name="quantite" type="number" min="1" step="1" required>
      <label>Commentaire (facultatif)</label><input name="commentaire">
      <p class="err" id="de"></p><button class="pri">Enregistrer la demande</button></form><br>` : '')
      + `<form class="filters" id="dff"><select name="superviseur"><option value="">Tous les superviseurs</option>${superviseurs.map((s) => `<option ${s === filtres.superviseur ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select>
      <select name="prestataire_id"><option value="">Tous prestataires</option>${prestOptions(st, filtres.prestataire_id)}</select>
      <select name="statut"><option value="">Tous statuts</option>${['EN_ATTENTE', 'PARTIELLE', 'EXECUTEE', 'ANNULEE'].map((s) => `<option ${s === filtres.statut ? 'selected' : ''}>${s}</option>`).join('')}</select></form>
      <div id="dl"></div>`;
    const f = $('#df');
    if (f) {
      let cle = uuid();
      f.onsubmit = async (e) => {
        e.preventDefault(); $('#de').textContent = '';
        const b = Object.fromEntries(new FormData(f)); b.quantite = Number(b.quantite); b.cle = cle;
        if (!confirm(`Enregistrer la demande de ${b.quantite} poteau(x) pour ${f.superviseur.value} ?`)) return;
        try { await api('/demandes', { method: 'POST', body: b }); toast('Demande enregistrée.'); cle = uuid(); PAGES.demandes(el); }
        catch (er) { $('#de').textContent = er.message; }
      };
    }
    const charger = async () => {
      const p = new URLSearchParams([...new FormData($('#dff'))].filter(([, v]) => v));
      cache.demFiltres = Object.fromEntries(p);
      const demandes = await api('/demandes?' + p);
      const { page, nav } = pager(demandes, 'pDem');
      $('#dl').innerHTML = table(['Référence', 'Date', 'Superviseur', 'Prestataire', 'Motif', 'Demandé', 'Attribué', 'Reste', 'Statut', 'Attributions', 'Actions'],
        page.map((d) => [d.ref, d.date_demande, esc(d.superviseur), esc(d.prestataire), esc(d.motif || ''), d.quantite_demandee, d.attribue, `<b>${d.reste}</b>`,
          `<span class="tag ${{ EN_ATTENTE: 'VIGILANCE', PARTIELLE: 'VIGILANCE', EXECUTEE: 'CONFORME', ANNULEE: 'ANNULE' }[d.statut]}">${{ EN_ATTENTE: 'En attente', PARTIELLE: 'Partielle', EXECUTEE: 'Exécutée', ANNULEE: 'Annulée' }[d.statut]}</span>`,
          d.attributions.map((a) => `<button class="lien-att" data-att="${a.id}">${esc(a.ref)}</button>`).join(' ') || '—',
          [peutAttribuer && !['EXECUTEE', 'ANNULEE'].includes(d.statut) ? `<button data-attribuer="${d.id}">Attribuer</button>` : '',
            peutAttribuer && d.statut === 'EN_ATTENTE' ? `<button class="del" data-annuler-dem="${d.id}">Annuler</button>` : ''].join(' ')]),
        'Aucune demande pour ces filtres.') + nav;
      bindPager($('#dl'), charger);
      const parDemande = new Map(demandes.map((d) => [d.id, d]));
      $('#dl').querySelectorAll('[data-attribuer]').forEach((b) => (b.onclick = () => attribuerDemande(parDemande.get(Number(b.dataset.attribuer))).catch((er) => toast(er.message))));
      $('#dl').querySelectorAll('[data-annuler-dem]').forEach((b) => (b.onclick = async () => {
        const motif = prompt('Motif de l\'annulation (obligatoire) :'); if (!motif) return;
        try { await api(`/demandes/${b.dataset.annulerDem}/annuler`, { method: 'POST', body: { motif } }); toast('Demande annulée.'); charger(); } catch (er) { toast(er.message); }
      }));
      $('#dl').querySelectorAll('[data-att]').forEach((b) => (b.onclick = () => {
        const d = demandes.find((x) => x.attributions.some((a) => a.id === Number(b.dataset.att))), a = d.attributions.find((x) => x.id === Number(b.dataset.att));
        alert(`Attribution ${a.ref}\nDemande d'origine : ${d.ref}\nSuperviseur : ${d.superviseur}\nPrestataire : ${d.prestataire}\nMotif de la demande : ${d.motif || '—'}\nQuantité demandée : ${d.quantite_demandee}\nQuantité de cette attribution : ${a.quantite}\nDate : ${a.date_op}${a.statut === 'ANNULE' ? '\n(attribution annulée)' : ''}`);
      }));
    };
    $('#dff').oninput = () => { cache.pDem = 1; charger(); }; await charger();
  },
  async alertes(el) {
    const a = await api('/alertes');
    const { page, nav } = pager(a, 'pAlertes');
    el.innerHTML = `<div class="card" id="pushbox" style="margin-bottom:14px"></div>`
      + table(['Date', 'Prestataire', 'Stock', 'Seuil', 'Message', 'Envoi'], page.map((x) => [fmtTs(x.ts), `<b>${esc(x.prestataire)}</b>`, x.stock, x.seuil, esc(x.message), esc(x.statut_envoi)]), 'Aucune alerte.') + nav
      + (me.role === 'super_admin' ? '<h3 style="margin:16px 0 8px">Détail des envois push</h3><div id="envois"></div>' : '');
    bindPager(el, () => PAGES.alertes(el));
    await renderPush();
    if (me.role === 'super_admin') {
      const e = await api('/push/envois');
      const pe = pager(e, 'pEnvois');
      $('#envois').innerHTML = table(['Date', 'Utilisateur', 'Appareil', 'Résultat', 'Tentatives', 'Erreur'], pe.page.map((x) => [fmtTs(x.ts), esc(x.user_nom || ''), `<small>${esc(x.appareil || '')}</small>`, `<span class="tag ${x.statut === 'OK' ? 'CONFORME' : 'CRITIQUE'}">${x.statut}</span>`, x.tentatives, esc(x.erreur || '')]), 'Aucun envoi.') + pe.nav;
      bindPager($('#envois'), () => PAGES.alertes(el));
    }
  },

  async historique(el) {
    const f0 = cache.histFiltres || {}; delete cache.histFiltres; // recherche ou tuile du tableau de bord : filtres déjà choisis, conservés ici
    const [pr, us] = await Promise.all([api('/prestataires'), me.droits.includes('super') ? api('/utilisateurs') : []]);
    // Suivi quotidien : pas de champ ni de filtre superviseur ici (c'est le journal des opérations de stock, pas des demandes).
    el.innerHTML = `<form class="filters" id="hf"><input type="date" name="from" id="hfrom" title="Date (ou début de période)" value="${esc(f0.from || '')}"><input type="date" name="to" id="hto" title="Au (laisser vide pour un seul jour)" value="${esc(f0.to || '')}">
      <select name="prestataire_id"><option value="">Tous prestataires</option>${prestOptions(pr, f0.prestataire_id)}</select>
      <select name="type"><option value="">Tous types</option>${Object.entries(TYPES).map(([k, v]) => `<option value="${k}" ${k === f0.type ? 'selected' : ''}>${v}</option>`).join('')}</select>
      ${us.length ? `<select name="user_id"><option value="">Tous utilisateurs</option>${us.map((u) => `<option value="${u.id}">${esc(u.nom)}</option>`).join('')}</select>` : ''}
      <input name="q" placeholder="Prestataire, référence, commentaire, n°" value="${esc(f0.q || '')}"></form>
      <div class="faits" id="hk" style="margin:0 0 14px"></div><div id="hl"></div>
      ${me.droits.includes('admin') ? '<p><a href="/api/export/historique.csv">Exporter en CSV</a></p>' : ''}`;
    // Choisir seulement une date de début règle aussi la fin : on consulte une journée précise en un geste.
    $('#hfrom').onchange = () => { if (!$('#hto').value) $('#hto').value = $('#hfrom').value; };
    const load = async () => {
      const p = new URLSearchParams([...new FormData($('#hf'))].filter(([, v]) => v));
      const ops = await api('/historique?' + p);
      const valides = ops.filter((o) => o.statut === 'VALIDE');
      const poteaux = valides.reduce((s, o) => s + o.lignes.filter((l) => l.scope === 'TERRAIN').reduce((a, l) => a + Math.abs(l.delta), 0), 0);
      $('#hk').innerHTML = `<div><dd>${valides.length}</dd><dt>${ico('file')}dossier${valides.length > 1 ? 's' : ''} (opérations valides)</dt></div><div><dd>${poteaux}</dd><dt>${ico('package')}poteau${poteaux > 1 ? 'x' : ''} au total</dt></div>`;
      const { page, nav } = pager(ops, 'pHist');
      $('#hl').innerHTML = ops.length ? histTable(page, true) + nav : `<p class="live">${p.get('from') || p.get('to') ? `Aucune activité enregistrée pour ${p.get('from') === p.get('to') && p.get('from') ? 'le ' + p.get('from') : 'cette période'}.` : 'Aucune opération pour ces filtres.'}</p>`;
      bindCancel(); bindPager($('#hl'), load);
      // Chaque ligne ouvre une fiche de détail (sauf un clic sur Modifier/Annuler, qui garde son propre comportement).
      $('#hl').querySelectorAll('tbody tr').forEach((tr, i) => { if (!page[i]) return; tr.style.cursor = 'pointer'; tr.onclick = (e) => { if (e.target.closest('button')) return; detailOperation(page[i]); }; });
    };
    $('#hf').oninput = () => { cache.pHist = 1; load(); }; await load();
  },

  async admin(el) {
    const pa = await api('/parametres');
    el.innerHTML = `<h3>Seuils et rapprochement</h3><form class="form" id="pf"><div class="row"><div><label>Seuil critique (≤)</label><input name="seuil_critique" type="number" min="0" value="${pa.critique}"></div>
      <div><label>Seuil vigilance (≤)</label><input name="seuil_vigilance" type="number" min="0" value="${pa.vigilance}"></div></div>
      <label>Stock Odoo et stock terrain sont des stocks physiques distincts ?</label><select name="odoo_terrain_distincts"><option value="non" ${pa.odoo_terrain_distincts !== 'oui' ? 'selected' : ''}>Non confirmé (total masqué)</option><option value="oui" ${pa.odoo_terrain_distincts === 'oui' ? 'selected' : ''}>Confirmé distincts (total affiché)</option></select>
      <p class="err" id="pe"></p><button class="pri">Enregistrer</button></form>
      <h3 style="margin-top:22px">Mon mot de passe</h3>
      <form class="form" id="mf"><label>Mot de passe actuel</label><input name="actuel" type="password" autocomplete="current-password" required>
        <label>Nouveau mot de passe (10 caractères minimum)</label><input name="nouveau" type="password" autocomplete="new-password" minlength="10" required>
        <label>Confirmer le nouveau mot de passe</label><input name="confirmation" type="password" autocomplete="new-password" required>
        <p class="err" id="me"></p><button class="pri">Changer mon mot de passe</button></form>
      <p class="live">Les comptes, les prestataires et l'audit de connexion sont gérés par le super administrateur.</p>`;
    $('#mf').onsubmit = async (e) => {
      e.preventDefault(); $('#me').textContent = '';
      const v = Object.fromEntries(new FormData(e.target));
      if (v.nouveau !== v.confirmation) { $('#me').textContent = 'Les deux nouveaux mots de passe ne sont pas identiques.'; return; }
      try { await api('/me/mot-de-passe', { method: 'POST', body: { actuel: v.actuel, nouveau: v.nouveau } }); e.target.reset(); toast('Mot de passe changé. Vos autres appareils sont déconnectés.'); }
      catch (er) { $('#me').textContent = er.message; }
    };
    $('#pf').onsubmit = async (e) => { e.preventDefault(); try { await api('/parametres', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); toast('Paramètres enregistrés.'); } catch (er) { $('#pe').textContent = er.message; } };
  },

  async import(el) { pageImportExcel(el); },
  async super(el) {
    const tab = cache.superTab || 'comptes';
    el.innerHTML = `<div class="filters" id="tabs">${[['comptes', 'users', 'Comptes'], ['prestataires', 'building', 'Prestataires'], ['villes', 'building', 'Villes de l\'intérieur'], ['sessions', 'monitor', 'Sessions actives'], ['connexions', 'lock', 'Audit des connexions'], ['actions', 'file', 'Journal des actions']]
      .map(([k, i, t]) => `<button data-t="${k}" class="${k === tab ? 'pri' : ''}">${ico(i)}${t}</button>`).join('')}</div><div id="sp"></div>`;
    el.querySelectorAll('[data-t]').forEach((b) => (b.onclick = () => { cache.superTab = b.dataset.t; PAGES.super(el); }));
    const sp = $('#sp'), roles = ['super_admin', 'admin'];
    if (tab === 'comptes') {
      const us = await api('/utilisateurs'); const { page: pus, nav: nus } = pager(us, 'pComptes');
      sp.innerHTML = table(['Nom', 'E-mail', 'Rôle', 'Actif', 'Reçoit les alertes', 'Appareils push', 'Dernière connexion', 'Sessions', 'Actions'],
        pus.map((u) => [esc(u.nom), esc(u.email), `<select data-u="${u.id}" data-k="role">${roles.map((r) => `<option ${r === u.role ? 'selected' : ''}>${r}</option>`).join('')}</select>`,
          `<input type="checkbox" data-u="${u.id}" data-k="actif" ${u.actif ? 'checked' : ''}>`, `<input type="checkbox" data-u="${u.id}" data-k="alertes" ${u.alertes ? 'checked' : ''}>`, u.push_appareils, fmtTs(u.derniere_connexion), u.sessions_actives,
          `<button data-pw="${u.id}" title="Nouveau mot de passe" aria-label="Nouveau mot de passe">${ico('key')}</button> <button data-rv="${u.id}" title="Fermer les sessions" aria-label="Fermer les sessions">${ico('log-out')}</button>`])) + nus
        + `<form class="form" id="uf" style="margin-top:12px"><h3>Nouveau compte</h3><label>Nom</label><input name="nom" required><label>E-mail</label><input name="email" type="email" required>
        <label>Rôle</label><select name="role">${roles.map((r) => `<option ${r === 'admin' ? 'selected' : ''}>${r}</option>`).join('')}</select><label>Mot de passe (10 caractères min.)</label><input name="mot_de_passe" type="password" minlength="8" required autocomplete="new-password">
        <p class="err" id="ue"></p><button class="pri">Créer le compte</button></form>`;
      bindPager(sp, () => PAGES.super(el));
      $('#uf').onsubmit = async (e) => { e.preventDefault(); try { await api('/utilisateurs', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); toast('Compte créé.'); PAGES.super(el); } catch (er) { $('#ue').textContent = er.message; } };
      sp.querySelectorAll('[data-u]').forEach((i) => (i.onchange = async () => { try { await api('/utilisateurs/' + i.dataset.u, { method: 'PATCH', body: { [i.dataset.k]: i.type === 'checkbox' ? i.checked : i.value } }); toast('Compte mis à jour.'); PAGES.super(el); } catch (er) { toast(er.message); PAGES.super(el); } }));
      sp.querySelectorAll('[data-pw]').forEach((b) => (b.onclick = async () => { const pw = prompt('Nouveau mot de passe (10 caractères minimum) :'); if (!pw) return; try { await api('/utilisateurs/' + b.dataset.pw, { method: 'PATCH', body: { mot_de_passe: pw } }); toast('Mot de passe modifié.'); } catch (er) { toast(er.message); } }));
      sp.querySelectorAll('[data-rv]').forEach((b) => (b.onclick = async () => { if (!confirm('Fermer toutes les sessions de ce compte ?')) return; const r = await api(`/utilisateurs/${b.dataset.rv}/revoquer`, { method: 'POST', body: {} }); toast(`${r.revoquees} session(s) fermée(s).`); PAGES.super(el); }));
    } else if (tab === 'prestataires') {
      const pr = await api('/prestataires'); const { page: ppr, nav: npr } = pager(pr, 'pPrestas');
      sp.innerHTML = table(['Nom', 'Actif', ''], ppr.map((p) => [esc(p.nom), p.actif ? 'oui' : 'non', `<button data-pa="${p.id}" data-v="${p.actif ? 0 : 1}">${p.actif ? 'Désactiver' : 'Réactiver'}</button> <button data-pn="${p.id}" data-nom="${esc(p.nom)}">Renommer</button>`])) + npr
        + `<form class="filters" id="np" style="margin-top:10px"><input name="nom" placeholder="Nouveau prestataire" required><button class="pri">Ajouter</button></form><p class="live">Un prestataire ne peut être désactivé que si son stock est à zéro. Rien n'est supprimé.</p>`;
      bindPager(sp, () => PAGES.super(el));
      $('#np').onsubmit = async (e) => { e.preventDefault(); try { await api('/prestataires', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); toast('Prestataire ajouté.'); PAGES.super(el); } catch (er) { toast(er.message); } };
      sp.querySelectorAll('[data-pa]').forEach((b) => (b.onclick = async () => { try { await api('/prestataires/' + b.dataset.pa, { method: 'PATCH', body: { actif: b.dataset.v === '1' } }); PAGES.super(el); } catch (er) { toast(er.message); } }));
      sp.querySelectorAll('[data-pn]').forEach((b) => (b.onclick = async () => { const n = prompt('Nouveau nom :', b.dataset.nom); if (!n) return; try { await api('/prestataires/' + b.dataset.pn, { method: 'PATCH', body: { nom: n } }); PAGES.super(el); } catch (er) { toast(er.message); } }));
    } else if (tab === 'villes') {
      const vl = await api('/villes'); const { page: pvl, nav: nvl } = pager(vl, 'pVillesAdmin');
      sp.innerHTML = table(['Nom', 'Actif', ''], pvl.map((v) => [esc(v.nom), v.actif ? 'oui' : 'non', `<button data-va="${v.id}" data-v="${v.actif ? 0 : 1}">${v.actif ? 'Désactiver' : 'Réactiver'}</button> <button data-vn="${v.id}" data-nom="${esc(v.nom)}">Renommer</button>`])) + nvl
        + `<form class="filters" id="nv" style="margin-top:10px"><input name="nom" placeholder="Nouvelle ville" required><button class="pri">Ajouter</button></form><p class="live">Stock totalement séparé de celui des prestataires. Une ville ne peut être désactivée que si son stock est à zéro. Rien n'est supprimé.</p>`;
      bindPager(sp, () => PAGES.super(el));
      $('#nv').onsubmit = async (e) => { e.preventDefault(); try { await api('/villes', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); toast('Ville ajoutée.'); PAGES.super(el); } catch (er) { toast(er.message); } };
      sp.querySelectorAll('[data-va]').forEach((b) => (b.onclick = async () => { try { await api('/villes/' + b.dataset.va, { method: 'PATCH', body: { actif: b.dataset.v === '1' } }); PAGES.super(el); } catch (er) { toast(er.message); } }));
      sp.querySelectorAll('[data-vn]').forEach((b) => (b.onclick = async () => { const n = prompt('Nouveau nom :', b.dataset.nom); if (!n) return; try { await api('/villes/' + b.dataset.vn, { method: 'PATCH', body: { nom: n } }); PAGES.super(el); } catch (er) { toast(er.message); } }));
    } else if (tab === 'sessions') {
      const ss = await api('/audit/sessions'); const { page: pss, nav: nss } = pager(ss, 'pSessions');
      sp.innerHTML = table(['Utilisateur', 'E-mail', 'Rôle', 'Sessions', 'Expire'], pss.map((x) => [esc(x.nom), esc(x.email), esc(x.role), x.sessions, fmtTs(x.expires)]), 'Aucune session active.') + nss;
      bindPager(sp, () => PAGES.super(el));
    } else if (tab === 'connexions') {
      sp.innerHTML = `<form class="filters" id="cf"><select name="evenement"><option value="">Tous événements</option><option>CONNEXION</option><option>ECHEC</option><option>DECONNEXION</option><option>SESSION_REVOQUEE</option><option>BLOQUE</option><option>EXPIRATION</option></select><input name="q" placeholder="E-mail ou adresse IP"></form><div id="cl"></div>`;
      const load = async () => { const p = new URLSearchParams([...new FormData($('#cf'))].filter(([, v]) => v));
        const c = await api('/audit/connexions?' + p); const { page, nav } = pager(c, 'pConnexions');
        $('#cl').innerHTML = table(['Date', 'Événement', 'E-mail', 'Utilisateur', 'Adresse IP', 'Appareil', 'Détail'],
          page.map((x) => [fmtTs(x.ts), `<span class="tag ${x.evenement === 'CONNEXION' || x.evenement === 'DECONNEXION' ? 'CONFORME' : x.evenement === 'ECHEC' || x.evenement === 'BLOQUE' ? 'CRITIQUE' : 'VIGILANCE'}">${x.evenement}</span>`, esc(x.email), esc(x.user_nom || ''), esc(x.ip), `<small>${esc(x.appareil)}</small>`, esc(x.detail || '')]), 'Aucun événement.') + nav;
        bindPager($('#cl'), load); };
      $('#cf').oninput = () => { cache.pConnexions = 1; load(); }; await load();
    } else {
      const a = await api('/audit/actions'); const { page, nav } = pager(a, 'pActions');
      sp.innerHTML = table(['Date', 'Utilisateur', 'Action', 'Détail'], page.map((x) => [fmtTs(x.ts), esc(x.user_nom || ''), esc(x.action), `<small>${esc(x.detail)}</small>`]), 'Aucune action.') + nav;
      bindPager(sp, () => PAGES.super(el));
    }
  },
};

// --- Import Excel (administrateurs) : analyse sans rien écrire, puis import après confirmation ---
// options.type = 'implantations' : fichier d'implantations journalières (déduites du stock de chaque prestataire), depuis la page Implantations.
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
async function envoyerExcel(fichier, mode, options = {}) {
  const q = new URLSearchParams({ mode });
  if (options.type) q.set('type', options.type);
  if (options.date) q.set('date', options.date);
  if (options.cible) q.set('cible', options.cible);
  if (options.autoriserAnomalies) q.set('autoriser_anomalies', '1');
  const r = await fetch('/api/import/excel?' + q, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': XLSX_TYPE }, body: fichier });
  const data = await r.json().catch(() => ({}));
  if (r.status === 401) { me = null; render(); throw new Error('Session expirée'); }
  if (!r.ok) throw new Error(data.erreur || "Erreur pendant l'import");
  return data;
}
const STATUT_IMPORT = { ok: ['À importer', 'CONFORME'], ok_anomalie: ['Importé – anomalie connue (stock négatif)', 'VIGILANCE'], deja_importe: ['Déjà importé', 'VIGILANCE'], doublon_fichier: ['Doublon dans le fichier', 'VIGILANCE'], prestataire_inconnu: ['Prestataire inconnu', 'CRITIQUE'], ville_inconnue: ['Ville inconnue', 'CRITIQUE'], stock_insuffisant: ['Stock insuffisant', 'CRITIQUE'], invalide: ['Valeur invalide', 'CRITIQUE'], ignore_a_des_mouvements: ['Ignoré (a déjà des mouvements)', 'VIGILANCE'] };
const tagImport = (s) => { const [t, c] = STATUT_IMPORT[s] || [s, 'VIGILANCE']; return `<span class="tag ${c}">${esc(t)}</span>`; };
function pageImportExcel(sp, options = {}) {
  const impl = options.type === 'implantations', villes = impl && options.cible === 'villes', peutForcer = impl && me.droits.includes('modifier');
  const entiteLabel = villes ? 'Ville' : 'Prestataire', entiteCle = villes ? 'ville' : 'prestataire';
  sp.innerHTML = impl
    ? `<h3>Importer les implantations depuis Excel</h3><p class="live">Colonnes : <b>${entiteLabel}</b>, <b>Poteaux implantés</b> (ou Quantité), <b>Dossiers traités</b> (obligatoire), et facultativement <b>Date</b> et <b>Commentaire</b>. Les poteaux implantés sont <b>déduits automatiquement du stock</b> de ${villes ? 'chaque ville' : 'chaque prestataire'}. Les lignes d'une même ${villes ? 'ville' : 'un même prestataire'} et d'une même date sont additionnées (dossiers traités compris) ; une quantité vide ou à 0 est ignorée. Le fichier est d'abord analysé <b>sans rien écrire</b> ; réimporter le même fichier ne déduit rien deux fois.</p>
      <form class="filters" id="xf"><input type="file" id="xfile" accept=".xlsx" required><label>Date par défaut <input type="date" id="xdate" value="${today()}" title="Utilisée pour les lignes sans date"></label><button class="pri">${ico('search')}Analyser le fichier</button></form>
      ${peutForcer ? `<label class="live" style="display:flex;align-items:flex-start;gap:8px;margin-top:8px"><input type="checkbox" id="xforcer" style="margin-top:3px"><span>Import de rattrapage (données anciennes) : autoriser les lignes qui feraient passer un stock sous zéro — importées quand même comme <b>anomalie connue</b>, tracée et à rapprocher plus tard.</span></label>` : ''}
      <div id="xr"></div>`
    : `<p class="live">Importez un classeur Excel (.xlsx, 5 Mo maximum) : feuille <b>MOUVEMENTS</b> (Date, Prestataire, Type = Ravitaillement ou Implantation, Quantité, Commentaire) et/ou feuille <b>STOCKS PRESTATAIRES</b> (Partenaire, Stock initial, Stock Odoo total, Date du relevé). Le fichier est d'abord <b>analysé sans rien écrire</b> ; vous confirmez ensuite. Réimporter le même fichier ne crée aucun doublon.</p>
      <form class="filters" id="xf"><input type="file" id="xfile" accept=".xlsx" required><button class="pri">${ico('search')}Analyser le fichier</button></form><div id="xr"></div>`;
  const zone = sp.querySelector('#xr'), opt = () => (impl ? { type: 'implantations', cible: villes ? 'villes' : undefined, date: sp.querySelector('#xdate').value || undefined, autoriserAnomalies: peutForcer && sp.querySelector('#xforcer').checked } : {});
  sp.querySelector('#xf').onsubmit = async (e) => {
    e.preventDefault(); const f = sp.querySelector('#xfile').files[0]; if (!f) return;
    zone.innerHTML = '<p class="live">Analyse en cours…</p>';
    try {
      const a = await envoyerExcel(f, 'apercu', opt()), r = a.resume;
      const aImporter = r.a_importer + a.prestataires.filter((p) => p.statut === 'ok').length + (a.odoo?.statut === 'ok' ? 1 : 0);
      const colStock = a.mouvements.some((m) => m.stock_apres !== undefined);
      zone.innerHTML = `<h3 style="margin:14px 0 6px">Résultat de l'analyse</h3>
        <p>${a.mouvements_total} ${impl ? 'implantation(s)' : 'mouvement(s)'} lu(s) : <b>${r.a_importer}</b> à importer${r.anomalies_stock ? ` (dont <b>${r.anomalies_stock}</b> en anomalie de stock connue)` : ''}, ${r.deja_importes} déjà importé(s), ${r.doublons_fichier} doublon(s) dans le fichier, ${r.prestataire_inconnu} ${villes ? 'ville(s) inconnue(s)' : 'prestataire(s) inconnu(s)'}, ${r.stock_insuffisant ? `<b>${r.stock_insuffisant}</b> refusée(s) pour stock insuffisant, ` : ''}<b>${r.anomalies}</b> ligne(s) en anomalie.
        ${a.ignorees.length ? `<br><small>Feuilles ignorées : ${a.ignorees.map(esc).join(', ')}${a.prets_non_importes ? ` (dont ${a.prets_non_importes} ligne(s) de prêts, non importées)` : ''}.</small>` : ''}</p>
        ${a.prestataires.length ? '<h4 style="margin:12px 0 4px">Prestataires et stocks initiaux</h4>' + table(['Prestataire', 'Stock initial', 'Dans l’application', 'État'], a.prestataires.map((p) => [esc(p.nom), p.stock_initial ?? '—', p.nouveau ? 'nouveau' : 'existant', tagImport(p.statut)])) : ''}
        ${a.odoo ? `<h4 style="margin:12px 0 4px">Stock Odoo</h4><p>${a.odoo.valeur ?? '—'} poteaux au ${esc(a.odoo.date_releve || '—')} ${a.odoo.statut === 'incomplet' ? '<span class="tag CRITIQUE">valeur ou date manquante : ignoré</span>' : tagImport(a.odoo.statut)}</p>` : ''}
        ${a.mouvements.length ? `<h4 style="margin:12px 0 4px">${impl ? 'Implantations' : 'Mouvements'}${a.mouvements_total > a.mouvements.length ? ` (${a.mouvements.length} premières sur ${a.mouvements_total})` : ''}</h4>` + table(['Ligne', 'Date', entiteLabel, ...(impl ? [] : ['Type']), 'Quantité', ...(impl ? ['Dossiers'] : []), ...(colStock ? ['Stock restant'] : []), 'Commentaire', 'État'],
          a.mouvements.map((m) => [m.ligne, esc(m.date), esc(m[entiteCle] ?? m.prestataire ?? m.ville), ...(impl ? [] : [esc(m.type)]), m.quantite, ...(impl ? [m.dossiers_traites ?? '—'] : []), ...(colStock ? [m.stock_apres ?? '—'] : []), esc(m.commentaire || ''), tagImport(m.statut)])) : ''}
        ${a.anomalies.length ? '<h4 style="margin:12px 0 4px">Anomalies (non importées)</h4>' + table(['Feuille', 'Ligne', 'Problème'], a.anomalies.map((x) => [esc(x.feuille || ''), x.ligne ?? '—', esc(x.raison)])) : ''}
        <div class="filters" style="margin-top:12px"><button class="pri" id="ximp" ${aImporter ? '' : 'disabled'}>${ico('check')}Importer (${aImporter} élément(s))</button></div>
        <p class="live">${impl ? `Chaque implantation importée est <b>déduite du stock</b> ${villes ? 'de la ville' : 'du prestataire'}, apparaît dans l'historique et peut être annulée (contrepassation). Un stock qui passe sous le seuil critique déclenche l'alerte habituelle.` : 'Les ravitaillements importés sont traités comme venant d\'une source <b>externe</b> : le stock Odoo n\'est pas déduit. Chaque élément importé reste dans l\'historique et dans l\'audit.'}</p>`;
      const b = zone.querySelector('#ximp'); if (!b || b.disabled) return;
      b.onclick = async () => {
        if (!confirm(`Importer ${aImporter} élément(s) depuis « ${f.name} » ?${impl ? ` Les poteaux implantés seront déduits du stock ${villes ? 'des villes' : 'des prestataires'}.` : ''}${r.anomalies_stock ? ` ${r.anomalies_stock} ligne(s) seront importées malgré un stock négatif (anomalie connue, à rapprocher).` : ''}`)) return;
        b.disabled = true;
        try {
          const rp = await envoyerExcel(f, 'importer', opt()), s = rp.resume;
          zone.innerHTML = `<h3 style="margin:14px 0 6px">Import terminé</h3><p><b>${s.importees}</b> ${impl ? 'implantation(s) importée(s) et déduite(s) du stock' : 'mouvement(s) importé(s)'}${impl ? '' : `, ${s.prestataires} prestataire(s) créé(s), ${s.stocks_initiaux} stock(s) initial(aux), Odoo : ${esc(s.odoo ?? 'inchangé')}`}, ${s.doublons} doublon(s) ignoré(s), <b>${s.rejetees}</b> rejeté(s).</p>
            ${rp.rejetees.length ? table(['Élément', 'Raison'], rp.rejetees.map((x) => [esc(x.element || 'ligne ' + x.ligne), esc(x.raison)])) : ''}`;
          toast('Import terminé.');
        } catch (er) { b.disabled = false; toast(er.message, true); }
      };
    } catch (er) { zone.innerHTML = `<p class="err">${esc(er.message)}</p>`; }
  };
}

// Opérations dont l'enregistrement peut être modifié (réservé au compte administrateur désigné : droit « modifier »).
const MODIFIABLES = ['IMPLANTATION', 'RAVITAILLEMENT', 'TRANSFERT'];
const opsVues = new Map();
// Une modification (bouton « Modifier ») annule l'ancien enregistrement par contrepassation puis crée le nouveau (journal immuable : rien n'est jamais
// réécrit). Vu en brut, la contrepassation ressemble à un ajout (« +50 ») et peut donner l'impression que l'ancien enregistrement est « complété » au lieu
// d'être remplacé. On la reconnaît à son commentaire et on l'affiche en retrait, avec un lien explicite vers la correction qui la remplace vraiment.
const RE_CONTREPASSATION_MODIF = /^Modification de l'opération n°(\d+) : /;
function histTable(ops, withActions) {
  ops.forEach((o) => opsVues.set(o.id, o));
  const annulable = (o) => withActions && o.statut === 'VALIDE' && !['STOCK_INITIAL', 'MAJ_ODOO', 'CONTREPASSATION', 'REPORT_RAPPROCHEMENT'].includes(o.type) && me.droits.length > 0;
  const modifiable = (o) => annulable(o) && me.droits.includes('modifier') && MODIFIABLES.includes(o.type);
  // Pour chaque opération remplacée par une modification, on retrouve sa correction (même op_origine, pas la contrepassation elle-même) et son ancienne valeur.
  const correctionDe = (id) => ops.find((x) => x.op_origine === id && x.type !== 'CONTREPASSATION');
  const ancienneValeur = (o) => { const orig = ops.find((x) => x.id === o.op_origine); return orig ? new Map(orig.lignes.map((l) => [`${l.scope}:${l.prestataire_id ?? ''}`, l.delta])) : null; };
  const cleLigne = (l) => `${l.scope}:${l.prestataire_id ?? ''}`;
  // La correction et son annulation technique s'appliquent dans un ordre choisi pour ne jamais passer un stock sous zéro (parfois la correction d'abord,
  // parfois l'annulation d'abord) : l'avant/après de CHACUNE prise seule n'est donc qu'une étape intermédiaire, pas le vrai résultat de la modification.
  // On calcule ici le vrai avant → après global (avant de la première étape exécutée → après de la seconde), pour ne jamais donner l'impression que le
  // stock « augmente » alors que son solde net a bien pris la nouvelle valeur.
  const avantApresGlobal = (o) => {
    const paire = ops.find((x) => x.op_origine === o.op_origine && x.type === 'CONTREPASSATION' && x.id !== o.id);
    if (!paire) return null;
    const [premiere, seconde] = o.id < paire.id ? [o, paire] : [paire, o];
    const avantMap = new Map(premiere.lignes.map((l) => [cleLigne(l), l.avant])), apresMap = new Map(seconde.lignes.map((l) => [cleLigne(l), l.apres]));
    return o.lignes.map((l) => `${avantMap.get(cleLigne(l)) ?? l.avant} → ${apresMap.get(cleLigne(l)) ?? l.apres}`).join('<br>') || '—';
  };
  return table(['N°', 'Date', 'Type', 'Détail', 'Avant → Après', 'Utilisateur', 'Statut', 'Commentaire', ''],
    ops.map((o) => {
      const technique = o.type === 'CONTREPASSATION' && RE_CONTREPASSATION_MODIF.test(o.commentaire || '');
      const corrige = o.op_origine && o.type !== 'CONTREPASSATION';
      const avant = corrige ? ancienneValeur(o) : null;
      const remplaceePar = !corrige && !technique ? correctionDe(o.id) : null;
      const ligne = [o.id, `${esc(o.date_op)}<br><small>${fmtTs(o.ts)}</small>`, technique ? '<small>Annulation technique</small>' : esc(TYPES[o.type] || o.type),
        o.lignes.map((l) => {
          const anc = avant?.get(`${l.scope}:${l.prestataire_id ?? ''}`);
          return `${esc(l.prestataire || l.ville || 'Odoo')} ${l.delta > 0 ? '+' : ''}${l.delta}${anc !== undefined && anc !== l.delta ? ` <small>(était ${anc > 0 ? '+' : ''}${anc})</small>` : ''}`;
        }).join('<br>') || '—',
        (corrige && avantApresGlobal(o)) || o.lignes.map((l) => `${l.avant} → ${l.apres}`).join('<br>') || '—', esc(o.user_nom || ''), `<span class="tag ${o.statut}">${o.statut}</span>`,
        (corrige ? `<b>Enregistrement modifié</b><br>` : '') + esc(technique ? '' : o.commentaire || '')
          + (corrige ? `<small>Remplace l'opération n°${o.op_origine}</small>` : technique ? `<small>Annule temporairement n°${RE_CONTREPASSATION_MODIF.exec(o.commentaire)[1]} avant sa correction</small>` : remplaceePar ? `<br><small>Remplacée par la correction n°${remplaceePar.id}</small>` : ''),
        [modifiable(o) ? `<button data-m="${o.id}">Modifier</button>` : '', annulable(o) ? `<button class="del" data-c="${o.id}">Annuler</button>` : ''].join(' ')];
      return technique ? ligne.map((c, i) => i === 8 ? c : `<span class="att">${c}</span>`) : ligne;
    }));
}
function bindCancel() {
  document.querySelectorAll('[data-c]').forEach((b) => (b.onclick = async () => {
    const motif = prompt('Motif de la correction (obligatoire) :'); if (!motif) return;
    try { await api(`/operations/${b.dataset.c}/annuler`, { method: 'POST', body: { motif } }); toast('Opération annulée par contrepassation.'); } catch (er) { toast(er.message); }
  }));
  document.querySelectorAll('[data-m]').forEach((b) => (b.onclick = () => modifierOperation(opsVues.get(Number(b.dataset.m))).catch((er) => toast(er.message))));
}

// Fiche de détail d'une opération (Suivi quotidien / Historique) : lecture seule, aucune donnée inventée, uniquement ce qui est réellement enregistré.
function detailOperation(o) {
  const poteaux = o.lignes.filter((l) => l.scope === 'TERRAIN' || l.scope === 'VILLE').reduce((a, l) => a + Math.abs(l.delta), 0);
  const dlg = document.createElement('dialog');
  dlg.className = 'dlg-mod';
  dlg.innerHTML = `<div class="form"><h3>Opération n°${o.id} · ${esc(TYPES[o.type] || o.type)}</h3>
    <dl class="fiche"><dt>Date réelle</dt><dd>${esc(o.date_op)}</dd><dt>Enregistrée le</dt><dd>${esc(fmtTs(o.ts))}</dd>
      <dt>Statut</dt><dd><span class="tag ${o.statut}">${o.statut}</span></dd>
      <dt>Total poteaux</dt><dd><b>${poteaux}</b></dd>
      ${o.dossiers_traites != null ? `<dt>Dossiers traités</dt><dd><b>${o.dossiers_traites}</b></dd>` : ''}
      ${o.reference_doc ? `<dt>Référence</dt><dd>${esc(o.reference_doc)}</dd>` : ''}
      <dt>Enregistrée par</dt><dd>${esc(o.user_nom || '—')}</dd>
      ${o.commentaire ? `<dt>Commentaire</dt><dd>${esc(o.commentaire)}</dd>` : ''}</dl>
    <h3 style="margin-top:14px">Détail par prestataire</h3>
    ${table(['Prestataire', 'Variation', 'Avant', 'Après'], o.lignes.map((l) => [esc(l.prestataire || l.ville || 'Odoo'), `${l.delta > 0 ? '+' : ''}${l.delta}`, l.avant, l.apres]))}
    <div class="filters" style="margin-top:14px"><button type="button" id="dfx">Fermer</button></div></div>`;
  document.body.append(dlg); dlg.showModal();
  dlg.querySelector('#dfx').onclick = () => { dlg.close(); dlg.remove(); };
  dlg.addEventListener('close', () => dlg.remove());
}

// Fenêtre d'attribution : crédite le stock du prestataire bénéficiaire de la demande (comme un ravitaillement), jamais plus que le reste à attribuer.
function attribuerDemande(d) {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'dlg-mod';
    dlg.innerHTML = `<form class="form" id="atf"><h3>Attribuer des poteaux · ${esc(d.ref)}</h3>
      <p class="live">${esc(d.superviseur)} → ${esc(d.prestataire)} · demandé : <b>${d.quantite_demandee}</b> · déjà attribué : <b>${d.attribue}</b> · reste : <b>${d.reste}</b></p>
      <label>Date</label><input name="date" type="date" value="${today()}" required>
      <label>Quantité à attribuer (maximum ${d.reste})</label><input name="quantite" type="number" min="1" max="${d.reste}" step="1" required>
      <label>Commentaire (facultatif)</label><input name="commentaire">
      <p class="err" id="ate"></p><button class="pri">Attribuer</button></form>`;
    document.body.append(dlg); dlg.showModal();
    const fermer = () => { dlg.close(); dlg.remove(); };
    dlg.addEventListener('cancel', () => resolve());
    dlg.querySelector('#atf').onsubmit = async (e) => {
      e.preventDefault(); dlg.querySelector('#ate').textContent = '';
      const b = Object.fromEntries(new FormData(e.target)), q = Number(b.quantite);
      if (!confirm(`Attribuer ${q} poteau(x) à ${d.prestataire} pour la demande ${d.ref} ?`)) return;
      try { const r = await api(`/demandes/${d.id}/attribuer`, { method: 'POST', body: { ...b, quantite: q, cle: uuid() } }); toast(`Attribution ${r.ref} enregistrée.`); fermer(); showPage(true); resolve(); }
      catch (er) { dlg.querySelector('#ate').textContent = er.message; }
    };
  });
}

// Fenêtre d'ajustement rapide du stock d'un prestataire ou d'une ville (+ ou −) : une régularisation simple, avec motif obligatoire, tracée dans l'historique.
function ajusterStock(cibleObj, sens, cible = 'TERRAIN') {
  return new Promise((resolve, reject) => {
    const isVille = cible === 'VILLE';
    const dlg = document.createElement('dialog');
    dlg.className = 'dlg-mod';
    dlg.innerHTML = `<form class="form" id="af"><h3>${sens > 0 ? 'Ajouter' : 'Retirer'} des poteaux · ${esc(cibleObj.nom)}</h3>
      <p class="live">Stock actuel : <b>${cibleObj.stock}</b></p>
      <label>Quantité ${sens > 0 ? 'à ajouter' : 'à retirer'}</label><input name="quantite" type="number" min="1" step="1" required autofocus>
      <label>Motif (obligatoire)</label><input name="motif" required placeholder="Ex. inventaire physique, poteaux cassés…">
      <p class="err" id="ae"></p>
      <div class="filters"><button class="pri">${sens > 0 ? "Ajouter au stock" : "Retirer du stock"}</button><button type="button" id="ax">Annuler</button></div></form>`;
    document.body.append(dlg); dlg.showModal();
    const fermer = () => { dlg.close(); dlg.remove(); };
    dlg.querySelector('#ax').onclick = () => { fermer(); resolve(); };
    dlg.addEventListener('cancel', () => resolve());
    dlg.querySelector('#af').onsubmit = async (e) => {
      e.preventDefault(); dlg.querySelector('#ae').textContent = '';
      const b = Object.fromEntries(new FormData(e.target)), q = Number(b.quantite);
      if (!confirm(`${sens > 0 ? 'Ajouter' : 'Retirer'} ${q} poteau(x) ${sens > 0 ? 'à' : 'de'} ${cibleObj.nom} ? Stock actuel : ${cibleObj.stock}, nouveau stock : ${cibleObj.stock + sens * q}.`)) return;
      try {
        const corps = isVille
          ? { cible: 'VILLE', ville_id: cibleObj.id, delta: sens * q, motif: b.motif, cle: uuid() }
          : { cible: 'TERRAIN', prestataire_id: cibleObj.id, delta: sens * q, motif: b.motif, cle: uuid() };
        await api('/regularisations', { method: 'POST', body: corps });
        toast(`Stock ${sens > 0 ? 'augmenté' : 'diminué'} de ${q} poteau(x).`); fermer(); showPage(true); resolve();
      } catch (er) { dlg.querySelector('#ae').textContent = er.message; }
    };
  });
}

// Fenêtre de modification d'un enregistrement : l'original reste dans l'historique (annulé par contrepassation), la version corrigée est créée et tracée avec le motif.
async function modifierOperation(o) {
  const st = await api('/stocks');
  const terr = o.lignes.filter((l) => l.scope === 'TERRAIN'), odoo = o.lignes.some((l) => l.scope === 'ODOO');
  const opts = (sel) => '<option value="">— choisir —</option>' + st.map((s) => `<option value="${s.id}" ${String(s.id) === String(sel) ? 'selected' : ''}>${esc(s.nom)}</option>`).join('');
  const quantite = o.type === 'IMPLANTATION' ? -terr[0].delta : o.type === 'RAVITAILLEMENT' ? terr[0].delta : terr.find((l) => l.delta > 0).delta;
  const prestataires = o.type === 'TRANSFERT'
    ? `<label>Prestataire donneur</label><select name="donneur_id" required>${opts(terr.find((l) => l.delta < 0)?.prestataire_id)}</select><label>Prestataire receveur</label><select name="receveur_id" required>${opts(terr.find((l) => l.delta > 0)?.prestataire_id)}</select>`
    : `<label>Prestataire</label><select name="prestataire_id" required>${opts(terr[0]?.prestataire_id)}</select>`;
  const source = o.type === 'RAVITAILLEMENT' ? `<label>Source du stock</label><select name="source"><option value="EXTERNE">Source externe (Odoo inchangé)</option><option value="ODOO" ${odoo ? 'selected' : ''}>Stock Odoo (déduit d'Odoo)</option></select>` : '';
  const reference = o.type === 'IMPLANTATION' ? '' : `<label>Référence (facultatif)</label><input name="reference" value="${esc(o.reference_doc || '')}">`;
  const dlg = document.createElement('dialog');
  dlg.className = 'dlg-mod';
  dlg.innerHTML = `<form class="form" id="mf"><h3>Modifier l'opération n°${o.id} · ${esc(TYPES[o.type] || o.type)}</h3>
    <label>Date</label><input name="date" type="date" value="${esc(o.date_op)}" required>${source}${prestataires}
    <label>Quantité</label><input name="quantite" type="number" min="1" step="1" value="${quantite}" required>${reference}
    <label>Commentaire (facultatif)</label><input name="commentaire" value="${esc(o.commentaire || '')}">
    <label>Motif de la modification (obligatoire)</label><input name="motif" required placeholder="Ex. erreur de saisie sur la quantité">
    <p class="err" id="me"></p>
    <div class="filters"><button class="pri">Enregistrer la modification</button><button type="button" id="mx">Fermer</button></div>
    <p class="live">L'enregistrement d'origine reste dans l'historique (statut ANNULE) ; la version corrigée apparaît à la suite, avec votre motif dans le journal d'audit.</p></form>`;
  document.body.append(dlg); dlg.showModal();
  const fermer = () => { dlg.close(); dlg.remove(); };
  dlg.querySelector('#mx').onclick = fermer; dlg.addEventListener('cancel', () => dlg.remove());
  let cle = uuid();
  dlg.querySelector('#mf').onsubmit = async (e) => {
    e.preventDefault(); dlg.querySelector('#me').textContent = '';
    const b = Object.fromEntries(new FormData(e.target));
    for (const k of ['quantite', 'prestataire_id', 'donneur_id', 'receveur_id']) if (b[k] !== undefined) b[k] = Number(b[k]);
    try { await api(`/operations/${o.id}`, { method: 'PATCH', body: { ...b, cle } }); toast('Enregistrement modifié.'); fermer(); showPage(true); }
    catch (er) { dlg.querySelector('#me').textContent = er.message; }
  };
}

// Doublon probable : le serveur refuse (409 DOUBLON_PROBABLE) une opération identique à une opération récente ; on affiche laquelle, et l'utilisateur décide.
const horodatage = (ts) => new Date(ts).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
function texteDoublon(d) {
  const l = (d.similaires || []).map((s) => `• n°${s.id}${s.ref ? ` (${s.ref})` : ''} enregistrée le ${horodatage(s.ts)} par ${s.user_nom || 'un utilisateur'}`).join('\n');
  return `Une opération identique a déjà été enregistrée :\n${l}\n\nIl peut s'agir d'un doublon. L'enregistrer quand même ?`;
}
async function enregistrerControlantDoublon(endpoint, corps) {
  try { return await api(endpoint, { method: 'POST', body: corps }); }
  catch (er) {
    if (er.data?.code !== 'DOUBLON_PROBABLE') throw er;
    if (!confirm(texteDoublon(er.data))) return null; // l'utilisateur renonce : rien n'est enregistré
    return api(endpoint, { method: 'POST', body: { ...corps, doublon_confirme: true } });
  }
}

// Formulaire generique
async function simpleForm(el, titre, endpoint, fields, droit, bouton) {
  if (!me.droits.includes(droit)) { el.innerHTML = '<p>Accès en lecture seule.</p>'; return; }
  const st = await api('/stocks');
  const lab = { quantite: 'Quantité', commentaire: 'Commentaire (facultatif)', date: 'Date', reference: 'Référence' };
  const html = fields.map(([t, name, , label]) => {
    if (t === 'date') return `<label>Date</label><input name="date" type="date" value="${today()}" required>`;
    if (t === 'prestataire') return `<label>${label || 'Prestataire'}</label><select name="${name}" required><option value="">— choisir —</option>${prestOptions(st)}</select>`;
    if (t === 'source') return `<label>Source du stock</label><select name="source"><option value="EXTERNE">Source externe (Odoo inchangé)</option><option value="ODOO">Stock Odoo (déduit d'Odoo)</option></select>`;
    if (t === 'quantite') return `<label>${name || lab.quantite}</label><input name="quantite" type="number" min="1" step="1" required>`;
    if (t === 'dossiers') return `<label>Dossiers traités</label><input name="dossiers_traites" type="number" min="0" step="1" required>`;
    return `<label>${name || lab[t]}</label><input name="${t}">`;
  }).join('');
  el.innerHTML = `<form class="form" id="f"><h3>${titre}</h3>${html}<p class="err" id="e"></p><button class="pri">${bouton}</button></form>`;
  let cle = uuid();
  $('#f').onsubmit = async (e) => {
    e.preventDefault(); $('#e').textContent = '';
    const b = Object.fromEntries(new FormData(e.target)); b.quantite = Number(b.quantite); b.cle = cle;
    if (b.dossiers_traites === '') delete b.dossiers_traites; else if (b.dossiers_traites !== undefined) b.dossiers_traites = Number(b.dossiers_traites);
    if (!confirm(`${titre} : ${b.quantite} poteau(x). Confirmer ?`)) return;
    const btn = e.target.querySelector('button'); btn.disabled = true;
    try { const r = await enregistrerControlantDoublon(endpoint, b); if (!r) { btn.disabled = false; return; } toast(r.doublon ? 'Déjà enregistré (doublon ignoré).' : 'Opération enregistrée.'); cle = uuid(); e.target.reset(); e.target.date.value = today(); }
    catch (er) { $('#e').textContent = er.message; }
    btn.disabled = false;
  };
}

async function showPage(silent) {
  const box = $('#page'); if (!box) return;
  if (!silent) entetePage();
  try {
    const out = await PAGES[page](box);
    if (typeof out === 'string') {
      box.innerHTML = out; liensInternes(box);
      if (page === 'historique') bindCancel();
    }
  } catch (e) { if (!silent) box.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}

navigator.serviceWorker?.addEventListener('message', (e) => { if (e.data?.type === 'alerte-push' && !e.data.silencieux) beep(); });

async function boot() {
  const demande = new URLSearchParams(location.search).get('p');
  if (demande && MENU.some((m) => m[0] === demande)) page = demande;
  enregistrerSW();
  try { me = await api('/me'); sonOn = !!me.son; dernierGeste = Date.now(); connectEvents(); } catch { me = null; }
  render();
}
window.addEventListener('online', () => me && connectEvents());

// ---------- Inactivité : déconnexion automatique (30 min par défaut, réglage du serveur) ----------
// Le serveur reste maître (il ferme la session et renvoie 401). Ici : on signale l'activité réelle (clic, saisie, toucher), et on retire l'écran dès le délai atteint.
let dernierGeste = Date.now(), dernierSignal = 0;
// Signal d'activité au plus une fois par minute, et jamais plus lent que le quart du délai d'inactivité.
function geste() {
  dernierGeste = Date.now();
  if (me && dernierGeste - dernierSignal > Math.min(60000, (me.inactivite_min || 30) * 15000)) { dernierSignal = dernierGeste; api('/activite', { method: 'POST', body: {} }).catch(() => {}); }
}
for (const evt of ['pointerdown', 'keydown', 'touchstart', 'wheel']) addEventListener(evt, geste, { passive: true, capture: true });
async function verifierInactivite() {
  if (!me || Date.now() - dernierGeste <= (me.inactivite_min || 30) * 60000) return;
  const min = me.inactivite_min || 30;
  try { await api('/logout', { method: 'POST' }); } catch {}
  if (me) { messageLogin = `Session expirée après ${min} minute${min > 1 ? 's' : ''} d'inactivité. Reconnectez-vous.`; es?.close(); me = null; render(); }
}
setInterval(verifierInactivite, 20000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) verifierInactivite(); }); // réveil d'un ordinateur ou d'un téléphone en veille
boot();
demarrerDecoration($('#app')); // icônes des boutons et des titres
