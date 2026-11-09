// Application mobile : même serveur et mêmes données que la version ordinateur, interface pensée pour le téléphone.
// Barre d'onglets en bas, saisie en plein écran, listes tactiles. Chargée seulement sur petit écran.
import { ico } from './icons.js';

let C = null;          // contexte fourni par app.js (api, me, toast, ...)
let racine = null;     // élément #app
let etat = { onglet: 'accueil', pile: [], superOnglet: 'comptes' };
let generation = 0;    // ignore les rendus asynchrones périmés
let enDirect = false;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = (s, r = racine) => r.querySelector(s);
const droit = (d) => C.me.droits.includes(d);
const ICONE_OP = { IMPLANTATION: 'pin', RAVITAILLEMENT: 'truck', TRANSFERT: 'swap', PRET: 'undo', RETOUR_PRET: 'undo', ATTRIBUTION: 'send', MAJ_ODOO: 'refresh', REGUL_TERRAIN: 'sliders', REGUL_ODOO: 'sliders', CONTREPASSATION: 'x', STOCK_INITIAL: 'package', REPORT_RAPPROCHEMENT: 'refresh' };
const ETAT_TXT = { CONFORME: 'Conforme', VIGILANCE: 'Vigilance', CRITIQUE: 'Critique', ANOMALIE: 'Anomalie' };
const vibrer = (m) => { try { navigator.vibrate?.(m); } catch {} };

// ---------- Utilitaires d'interface ----------
function jauge(stock, seuils, max) {
  const pos = (v) => Math.min(100, Math.max(0, v / max * 100));
  return `<span class="m-piste" aria-hidden="true"><i style="width:${pos(Math.max(stock, 0))}%"></i><b style="left:${pos(seuils.critique)}%"></b><b style="left:${pos(seuils.vigilance)}%"></b></span>`;
}
const echelleMax = (stocks, seuils) => Math.max(seuils.vigilance * 1.6, ...stocks.map((s) => s.stock), 1);
const vide = (msg, icone = 'info') => `<p class="m-vide">${ico(icone)}<span>${msg}</span></p>`;
// Anneau des états (donut) : même composant que sur ordinateur, adapté en carte mobile.
function anneauMobile(stocks) {
  const n = stocks.length, c = (e) => stocks.filter((s) => s.etat === e).length;
  const ok = c('CONFORME'), vig = c('VIGILANCE'), crit = n - ok - vig;
  const a = n ? ok / n * 100 : 0, b = n ? (ok + vig) / n * 100 : 0;
  return `<h2 class="m-h" style="margin-top:0">${ico('layers')}États des stocks</h2>
    <div class="m-anneau" role="img" aria-label="${ok} prestataire(s) conforme(s) sur ${n}, ${vig} en vigilance, ${crit} critique(s)" style="--a:${a}%;--b:${b}%"><div><b>${ok}<small>/${n}</small></b><span>conformes</span></div></div>
    <ul class="m-legende"><li class="etat-CONFORME"><i></i>Conforme<b>${ok}</b></li><li class="etat-VIGILANCE"><i></i>Vigilance<b>${vig}</b></li><li class="etat-CRITIQUE"><i></i>Critique<b>${crit}</b></li></ul>`;
}
// Une modification (bouton « Modifier ») annule l'ancien enregistrement par contrepassation puis crée le nouveau (journal immuable). Vu en brut, la
// contrepassation ressemble à un ajout (« +50 ») et peut laisser croire que l'ancien enregistrement est « complété » au lieu d'être remplacé : on
// l'affiche en retrait avec un libellé explicite. `ops`, quand fourni (page Historique), permet de retrouver l'ancienne valeur et la correction liée.
const RE_CONTREPASSATION_MODIF = /^Modification de l'opération n°(\d+) : /;
const ligneOp = (o, ops) => {
  const technique = o.type === 'CONTREPASSATION' && RE_CONTREPASSATION_MODIF.test(o.commentaire || '');
  const corrige = o.op_origine && o.type !== 'CONTREPASSATION';
  const avant = corrige && ops ? new Map((ops.find((x) => x.id === o.op_origine)?.lignes ?? []).map((l) => [`${l.scope}:${l.prestataire_id ?? ''}`, l.delta])) : null;
  const detail = o.lignes.map((l) => {
    const anc = avant?.get(`${l.scope}:${l.prestataire_id ?? ''}`);
    return `${esc(l.prestataire || l.ville || 'Odoo')} ${l.delta > 0 ? '+' : ''}${l.delta}${anc !== undefined && anc !== l.delta ? ` (était ${anc > 0 ? '+' : ''}${anc})` : ''}`;
  }).join(' · ') || '—';
  return `<li class="m-op ${o.statut === 'ANNULE' ? 'annule' : ''} ${technique ? 'technique' : ''}" data-op="${o.id}"><span class="m-op-i">${ico(technique ? 'x' : ICONE_OP[o.type] || 'file')}</span>
    <div><b>${technique ? 'Annulation technique' : esc(C.TYPES[o.type] || o.type) + (corrige ? ' (modifiée)' : '') + (o.statut === 'ANNULE' ? ' (annulée)' : '')}</b><span>${detail}</span>
      <small>${esc(o.date_op)} · ${esc(o.user_nom || '')}${corrige ? ` · remplace n°${o.op_origine}` : technique ? ` · avant correction de n°${RE_CONTREPASSATION_MODIF.exec(o.commentaire)[1]}` : ''}</small></div></li>`;
};

function feuille(html, lier) {
  const s = $('#m-feuille');
  s.innerHTML = `<div class="m-fond"></div><div class="m-panneau" role="dialog" aria-modal="true"><div class="m-poignee"></div>${html}</div>`;
  s.classList.add('on');
  const fermer = () => { s.classList.remove('on'); s.innerHTML = ''; };
  s.querySelector('.m-fond').onclick = fermer;
  lier?.(s.querySelector('.m-panneau'), fermer);
  return fermer;
}
const demander = (titre, { type = 'text', bouton = 'Valider', valeur = '', aide = '' } = {}) => new Promise((ok) => {
  feuille(`<h2>${esc(titre)}</h2>${aide ? `<p class="m-aide">${esc(aide)}</p>` : ''}<input id="m-q" type="${type}" value="${esc(valeur)}" autocomplete="off" autocapitalize="off"><div class="m-duo"><button class="m-bouton" id="m-non">Annuler</button><button class="m-bouton pri" id="m-oui">${esc(bouton)}</button></div>`, (p, fermer) => {
    const q = p.querySelector('#m-q'); setTimeout(() => q.focus(), 50);
    p.querySelector('#m-non').onclick = () => { fermer(); ok(null); };
    p.querySelector('#m-oui').onclick = () => { fermer(); ok(q.value.trim() || null); };
    q.onkeydown = (e) => { if (e.key === 'Enter') p.querySelector('#m-oui').click(); };
  });
});

// ---------- Doublon probable : écran d'avertissement (le serveur a refusé une opération identique à une opération récente) ----------
function avertirDoublon(d, enregistrer) {
  const heure = (ts) => new Date(ts).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  feuille(`<h2>${ico('alert')} Opération identique déjà enregistrée</h2>
    <ul class="m-resume">${(d.similaires || []).map((s) => `<li>n°${s.id}${s.ref ? ` (${esc(s.ref)})` : ''} · ${esc(heure(s.ts))} · ${esc(s.user_nom || 'un utilisateur')}</li>`).join('')}</ul>
    <p class="m-note">Il peut s'agir d'un doublon. Deux équipes peuvent pourtant faire la même opération le même jour : à vous de décider.</p>
    <p class="m-err" id="m-derr" role="alert"></p>
    <div class="m-duo"><button class="m-bouton" id="m-dnon">Annuler</button><button class="m-bouton pri" id="m-doui">Enregistrer quand même</button></div>`, (p, fermer) => {
    p.querySelector('#m-dnon').onclick = fermer;
    p.querySelector('#m-doui').onclick = async () => {
      const bt = p.querySelector('#m-doui'); bt.disabled = true;
      try { await enregistrer(); fermer(); }
      catch (er) { bt.disabled = false; p.querySelector('#m-derr').textContent = er.message; vibrer([30, 40, 30]); }
    };
  });
}

// ---------- Ajustement rapide du stock (+ ou −) : une régularisation simple, motif obligatoire, tracée dans l'historique ----------
function ajusterStock(entite, sens, cible = 'TERRAIN') {
  return new Promise((resolve, reject) => {
    const isVille = cible === 'VILLE';
    feuille(`<h2>${sens > 0 ? 'Ajouter' : 'Retirer'} des poteaux</h2><p class="m-note">${esc(entite.nom)} · stock actuel : <b>${entite.stock}</b></p>
      <div class="m-champ"><label for="m-aq">Quantité ${sens > 0 ? 'à ajouter' : 'à retirer'}</label><input id="m-aq" type="number" inputmode="numeric" min="1" step="1"></div>
      <div class="m-champ"><label for="m-am">Motif (obligatoire)</label><input id="m-am" placeholder="Ex. inventaire physique, poteaux cassés…"></div>
      <p class="m-err" id="m-aerr" role="alert"></p>
      <div class="m-duo"><button class="m-bouton" id="m-anon">Annuler</button><button class="m-bouton pri" id="m-aoui">${sens > 0 ? 'Ajouter' : 'Retirer'}</button></div>`, (p, fermer) => {
      p.querySelector('#m-anon').onclick = () => { fermer(); resolve(); };
      p.querySelector('#m-aoui').onclick = async () => {
        const q = parseInt(p.querySelector('#m-aq').value, 10), motif = p.querySelector('#m-am').value.trim();
        if (!(q > 0)) { p.querySelector('#m-aerr').textContent = 'Saisissez une quantité supérieure à 0.'; vibrer([30, 40, 30]); return; }
        if (!motif) { p.querySelector('#m-aerr').textContent = 'Le motif est obligatoire.'; vibrer([30, 40, 30]); return; }
        const bt = p.querySelector('#m-aoui'); bt.disabled = true;
        try {
          const corps = isVille
            ? { cible: 'VILLE', ville_id: entite.id, delta: sens * q, motif, cle: C.uuid() }
            : { cible: 'TERRAIN', prestataire_id: entite.id, delta: sens * q, motif, cle: C.uuid() };
          await C.api('/regularisations', { method: 'POST', body: corps });
          vibrer(40); C.toast(`Stock ${sens > 0 ? 'augmenté' : 'diminué'} de ${q} poteau(x).`); fermer(); afficher(true); resolve();
        } catch (er) { bt.disabled = false; p.querySelector('#m-aerr').textContent = er.message; vibrer([30, 40, 30]); }
      };
    });
  });
}

// ---------- Formulaire générique (plein écran) ----------
function champ(f) {
  const id = `f-${f.nom}`;
  if (f.type === 'quantite') return `<div class="m-champ"><label for="${id}">${esc(f.label)}</label><div class="m-pas"><button type="button" data-pas="-1" aria-label="Retirer 1">${ico('minus')}</button><input id="${id}" name="${f.nom}" type="number" inputmode="numeric" min="1" step="1" value="${esc(f.valeur ?? '')}" placeholder="0"><button type="button" data-pas="1" aria-label="Ajouter 1">${ico('plus')}</button></div><div class="m-rapides">${[5, 10, 20, 50].map((n) => `<button type="button" data-set="${n}">${n}</button>`).join('')}</div></div>`;
  if (f.type === 'select') return `<div class="m-champ"><label for="${id}">${esc(f.label)}</label><select id="${id}" name="${f.nom}"><option value="">Choisir…</option>${f.options.map((o) => `<option value="${esc(o.v)}" ${String(o.v) === String(f.valeur) ? 'selected' : ''}>${esc(o.l)}</option>`).join('')}</select></div>`;
  if (f.type === 'segment') return `<div class="m-champ ${f.cache ? 'cache' : ''}" id="seg-${f.nom}"><span class="m-lab">${esc(f.label)}</span><div class="m-seg" role="radiogroup">${f.options.map((o) => `<button type="button" role="radio" data-seg="${f.nom}" data-v="${esc(o.v)}" class="${o.v === (f.valeur ?? f.options[0].v) ? 'on' : ''}" aria-checked="${o.v === (f.valeur ?? f.options[0].v)}">${esc(o.l)}</button>`).join('')}</div><input type="hidden" name="${f.nom}" value="${esc(f.valeur ?? f.options[0].v)}"></div>`;
  const t = { date: 'date', heure: 'time', nombre: 'number', motdepasse: 'password', email: 'email' }[f.type] || 'text';
  return `<div class="m-champ"><label for="${id}">${esc(f.label)}</label><input id="${id}" name="${f.nom}" type="${t}" ${t === 'number' ? 'inputmode="numeric"' : ''} ${f.type === 'email' ? 'autocapitalize="off" autocomplete="off"' : ''} value="${esc(f.valeur ?? '')}" ${f.requis ? 'required' : ''}></div>`;
}

function formulaire(def) {
  const cle = C.uuid();
  return {
    titre: def.titre, plein: true,
    html: `<form class="m-form" id="m-form" novalidate>${def.intro ? `<p class="m-aide">${def.intro}</p>` : ''}${def.champs.map(champ).join('')}<div id="m-apercu" class="m-apercu" aria-live="polite"></div><p class="m-err" id="m-err" role="alert"></p></form>
      <div class="m-barre"><button class="m-bouton pri grand" id="m-ok">${esc(def.bouton || 'Valider')}</button></div>`,
    lier(z) {
      const form = $('#m-form', z), vals = () => Object.fromEntries(new FormData(form));
      const maj = () => { const a = def.apercu?.(vals()); $('#m-apercu', z).innerHTML = a ? `<div class="${a.alerte ? 'bad' : ''}">${a.html}</div>` : ''; };
      form.addEventListener('input', maj);
      form.addEventListener('click', (e) => {
        const b = e.target.closest('button'); if (!b) return;
        const q = form.elements.quantite;
        if (b.dataset.pas) { q.value = Math.max(0, (parseInt(q.value, 10) || 0) + Number(b.dataset.pas)); vibrer(8); maj(); }
        if (b.dataset.set) { q.value = (parseInt(q.value, 10) || 0) + Number(b.dataset.set); vibrer(8); maj(); }
        if (b.dataset.seg) {
          form.querySelectorAll(`[data-seg="${b.dataset.seg}"]`).forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-checked', x === b); });
          form.elements[b.dataset.seg].value = b.dataset.v; maj();
        }
      });
      maj();
      $('#m-ok', z).onclick = () => {
        $('#m-err', z).textContent = '';
        const v = vals(), manque = def.valider?.(v);
        if (manque) { $('#m-err', z).textContent = manque; vibrer([30, 40, 30]); return; }
        feuille(`<h2>Confirmer</h2><ul class="m-resume">${def.resume(v).map((l) => `<li>${l}</li>`).join('')}</ul><p class="m-err" id="m-err2" role="alert"></p>
          <div class="m-duo"><button class="m-bouton" id="m-non">Modifier</button><button class="m-bouton pri" id="m-oui">Confirmer</button></div>`, (p, fermer) => {
          p.querySelector('#m-non').onclick = fermer;
          p.querySelector('#m-oui').onclick = async () => {
            const bt = p.querySelector('#m-oui'); bt.disabled = true;
            try {
              const r = await C.api(def.endpoint(v), { method: 'POST', body: { ...def.corps(v), cle } });
              fermer(); vibrer(60); C.toast(r.doublon ? 'Déjà enregistré (doublon ignoré).' : def.succes || 'Enregistré.');
              retour();
            } catch (er) {
              bt.disabled = false;
              if (er.data?.code === 'DOUBLON_PROBABLE') {
                fermer();
                avertirDoublon(er.data, async () => {
                  const r = await C.api(def.endpoint(v), { method: 'POST', body: { ...def.corps(v), cle, doublon_confirme: true } });
                  vibrer(60); C.toast(r.doublon ? 'Déjà enregistré (doublon ignoré).' : def.succes || 'Enregistré.'); retour();
                });
                return;
              }
              if (def.surErreur?.(er, form)) { fermer(); $('#m-err', z).textContent = er.message; return; }
              p.querySelector('#m-err2').textContent = er.message; vibrer([30, 40, 30]);
            }
          };
        });
      };
    },
  };
}

// ---------- Fiche de détail d'une opération (Historique) : lecture seule, uniquement les données réellement enregistrées ----------
function detailOperationMobile(o) {
  if (!o) return;
  const poteaux = o.lignes.filter((l) => l.scope === 'TERRAIN' || l.scope === 'VILLE').reduce((a, l) => a + Math.abs(l.delta), 0);
  feuille(`<h2>Opération n°${o.id}</h2><p class="m-note">${esc(C.TYPES[o.type] || o.type)} · ${esc(o.statut)}</p>
    <ul class="m-resume"><li>Date réelle : <b>${esc(o.date_op)}</b></li><li>Enregistrée le : ${esc(C.fmtTs(o.ts))}</li><li>Total poteaux : <b>${poteaux}</b></li>
      ${o.dossiers_traites != null ? `<li>Dossiers traités : <b>${o.dossiers_traites}</b></li>` : ''}
      ${o.reference_doc ? `<li>Référence : ${esc(o.reference_doc)}</li>` : ''}<li>Enregistrée par : ${esc(o.user_nom || '—')}</li>
      ${o.commentaire ? `<li>Commentaire : ${esc(o.commentaire)}</li>` : ''}</ul>
    <h2 class="m-h">${ico('building')}Détail par prestataire</h2>
    <ul class="m-ops">${o.lignes.map((l) => `<li class="m-op"><span class="m-op-i">${ico('building')}</span><div><b>${esc(l.prestataire || l.ville || 'Odoo')} : ${l.delta > 0 ? '+' : ''}${l.delta}</b><span>${l.avant} → ${l.apres}</span></div></li>`).join('')}</ul>
    <div class="m-duo"><button class="m-bouton pri" id="m-dfx" style="grid-column:1/-1">Fermer</button></div>`, (p, fermer) => { p.querySelector('#m-dfx').onclick = fermer; });
}

// ---------- Attribution d'une demande : crédite le stock du prestataire bénéficiaire, jamais plus que le reste à attribuer ----------
function attribuerMobile(d) {
  return new Promise((resolve) => {
    feuille(`<h2>Attribuer · ${esc(d.ref)}</h2><p class="m-note">${esc(d.superviseur)} → ${esc(d.prestataire)} · demandé ${d.quantite_demandee} · déjà attribué ${d.attribue} · reste ${d.reste}</p>
      <div class="m-champ"><label for="m-atq">Quantité à attribuer (maximum ${d.reste})</label><input id="m-atq" type="number" inputmode="numeric" min="1" max="${d.reste}" step="1"></div>
      <div class="m-champ"><label for="m-atc">Commentaire (facultatif)</label><input id="m-atc"></div>
      <p class="m-err" id="m-aterr" role="alert"></p>
      <div class="m-duo"><button class="m-bouton" id="m-atnon">Annuler</button><button class="m-bouton pri" id="m-atoui">Attribuer</button></div>`, (p, fermer) => {
      p.querySelector('#m-atnon').onclick = () => { fermer(); resolve(); };
      p.querySelector('#m-atoui').onclick = async () => {
        const q = parseInt(p.querySelector('#m-atq').value, 10);
        if (!(q > 0) || q > d.reste) { p.querySelector('#m-aterr').textContent = `Saisissez une quantité entre 1 et ${d.reste}.`; vibrer([30, 40, 30]); return; }
        const bt = p.querySelector('#m-atoui'); bt.disabled = true;
        try {
          const r = await C.api(`/demandes/${d.id}/attribuer`, { method: 'POST', body: { quantite: q, date: C.today(), commentaire: p.querySelector('#m-atc').value, cle: C.uuid() } });
          vibrer(40); C.toast(`Attribution ${r.ref} enregistrée.`); fermer(); afficher(true); resolve();
        } catch (er) { bt.disabled = false; p.querySelector('#m-aterr').textContent = er.message; vibrer([30, 40, 30]); }
      };
    });
  });
}

// ---------- Modification d'un enregistrement (compte administrateur désigné uniquement) ----------
// L'original reste dans l'historique (annulé par contrepassation) ; la version corrigée est créée et tracée avec le motif.
async function modifierMobile(o) {
  const st = await C.api('/stocks');
  const terr = o.lignes.filter((l) => l.scope === 'TERRAIN'), odoo = o.lignes.some((l) => l.scope === 'ODOO');
  const opts = (sel) => '<option value="">Choisir…</option>' + st.map((s) => `<option value="${s.id}" ${String(s.id) === String(sel) ? 'selected' : ''}>${esc(s.nom)}</option>`).join('');
  const quantite = o.type === 'IMPLANTATION' ? -terr[0].delta : o.type === 'RAVITAILLEMENT' ? terr[0].delta : terr.find((l) => l.delta > 0).delta;
  const bloc = (label, html) => `<div class="m-champ"><label>${label}</label>${html}</div>`;
  const presta = o.type === 'TRANSFERT'
    ? bloc('Prestataire donneur', `<select name="donneur_id">${opts(terr.find((l) => l.delta < 0)?.prestataire_id)}</select>`) + bloc('Prestataire receveur', `<select name="receveur_id">${opts(terr.find((l) => l.delta > 0)?.prestataire_id)}</select>`)
    : bloc('Prestataire', `<select name="prestataire_id">${opts(terr[0]?.prestataire_id)}</select>`);
  const source = o.type === 'RAVITAILLEMENT' ? bloc('Source du stock', `<select name="source"><option value="EXTERNE">Source externe (Odoo inchangé)</option><option value="ODOO" ${odoo ? 'selected' : ''}>Stock Odoo (déduit d'Odoo)</option></select>`) : '';
  const reference = o.type === 'IMPLANTATION' ? '' : bloc('Référence (facultatif)', `<input name="reference" value="${esc(o.reference_doc || '')}">`);
  feuille(`<h2>Modifier l'opération n°${o.id}</h2><p class="m-note">${esc(C.TYPES[o.type] || o.type)} · l'original reste dans l'historique (annulé), la correction est tracée avec votre motif.</p>
    <form id="m-mf">${bloc('Date', `<input name="date" type="date" value="${esc(o.date_op)}">`)}${source}${presta}${bloc('Quantité', `<input name="quantite" type="number" inputmode="numeric" min="1" step="1" value="${quantite}">`)}${reference}
      ${bloc('Commentaire (facultatif)', `<input name="commentaire" value="${esc(o.commentaire || '')}">`)}${bloc('Motif de la modification (obligatoire)', '<input name="motif" placeholder="Ex. erreur de saisie">')}
      <p class="m-err" id="m-merr" role="alert"></p>
      <div class="m-duo"><button type="button" class="m-bouton" id="m-mnon">Fermer</button><button class="m-bouton pri" id="m-moui">Enregistrer</button></div></form>`, (p, fermer) => {
    p.querySelector('#m-mnon').onclick = fermer;
    const cle = C.uuid();
    p.querySelector('#m-mf').onsubmit = async (e) => {
      e.preventDefault();
      const b = Object.fromEntries(new FormData(e.target));
      for (const k of ['quantite', 'prestataire_id', 'donneur_id', 'receveur_id']) if (b[k] !== undefined) b[k] = Number(b[k]);
      const bt = p.querySelector('#m-moui'); bt.disabled = true;
      try { await C.api(`/operations/${o.id}`, { method: 'PATCH', body: { ...b, cle } }); vibrer(40); C.toast('Enregistrement modifié.'); fermer(); afficher(true); }
      catch (er) { bt.disabled = false; p.querySelector('#m-merr').textContent = er.message; vibrer([30, 40, 30]); }
    };
  });
}

// ---------- Navigation ----------
const vueCourante = () => etat.pile.at(-1) || { nom: etat.onglet };
function ouvrir(nom, params = {}) { etat.pile.push({ nom, params }); history.pushState({ m: 1 }, ''); afficher(); window.scrollTo(0, 0); }
function retour() { if (etat.pile.length) history.back(); } // le gestionnaire popstate dépile : le bouton Retour d'Android fait pareil
function aller(onglet) { etat.onglet = onglet; etat.pile = []; afficher(); window.scrollTo(0, 0); }

const COMPTE_STOCK = (st, id) => st.find((s) => String(s.id) === String(id));

// ---------- Vues ----------
const VUES = {
  async accueil() {
    const d = await C.api('/dashboard'), o = d.odoo, max = echelleMax(d.stocks, d.seuils), ind = d.indicateurs;
    const critiques = d.stocks.filter((s) => s.etat === 'CRITIQUE' || s.etat === 'ANOMALIE');
    const faits = [['Aujourd\'hui', ind.aujourdhui, { date: C.today(), type: 'IMPLANTATION' }], ['Semaine', ind.semaine, null], ['Mois', ind.mois, null],
      ['Attribués', ind.attribue_total, { type: 'ATTRIBUTION' }], ['Prêts en cours', ind.prets_en_cours, null], ['À restituer', ind.reste_a_restituer, null],
      ['Dossiers traités', ind.dossiers_traites_total, null]];
    const kpi = (cls, icone, titre, valeur, pied) => `<div class="m-kpi ${cls}"><span class="m-kpi-i">${ico(icone)}</span><b>${valeur}</b><span>${titre}</span>${pied ? `<small>${pied}</small>` : ''}</div>`;
    return {
      titre: 'Accueil',
      html: `<div class="m-kpis">
          ${kpi('pri', 'layers', 'Stock total', d.total.valeur ?? '—', d.total.valeur == null ? 'À additionner' : 'Odoo + prestataires + villes')}
          ${kpi('', 'database', 'Stock Odoo', o ? o.disponible : '—', o ? `Au ${esc(o.date_releve)}` : 'Non renseigné')}
          ${kpi('', 'building', 'Prestataires', d.terrain.total, `${d.stocks.length} suivis`)}
          ${kpi('', 'layers', 'Stock total Abidjan', o ? o.disponible + d.terrain.total : '—', o ? 'Odoo + prestataires' : 'Stock Odoo non renseigné')}
          ${kpi(critiques.length ? 'alerte' : '', 'alert', 'Critiques', d.terrain.critiques, critiques.length ? 'À ravitailler' : 'Tout conforme')}
          ${kpi('', 'building', 'Villes de l\'intérieur', d.villes.total, `${d.villes.stocks.length} suivie${d.villes.stocks.length > 1 ? 's' : ''}`)}
          ${kpi('', 'file', 'Dossiers traités', ind.dossiers_traites_total, 'Prestataires + villes')}
        </div>
        ${d.total.avertissement ? `<p class="m-note">${esc(d.total.avertissement)}</p>` : ''}

        <section class="m-carte"><h2 class="m-h" style="margin-top:0">${ico('bell')}Alertes de stock</h2>
          ${critiques.length ? `<ul class="m-liste-al">${critiques.slice(0, 5).map((s) => `<li class="etat-${s.etat}"><span class="m-pt"></span><b>${esc(s.nom)}</b><span>${s.stock} restant${s.stock > 1 ? 's' : ''}</span></li>`).join('')}</ul>
            <button class="m-bouton pri grand" data-form="ravitaillement">${ico('truck')}Planifier un ravitaillement</button>`
            : `<p class="m-note">${ico('check')} Tous les prestataires sont au-dessus du seuil de ${d.seuils.critique} poteaux.</p>`}</section>

        <section class="m-carte"><h2 class="m-h" style="margin-top:0">${ico('gauge')}Stock par prestataire</h2>
          <ul class="m-liste">${d.stocks.map((s) => `<li><button class="m-ligne etat-${s.etat}" data-presta="${s.id}"><span class="m-nom">${esc(s.nom)}</span><b class="m-val">${s.stock}</b>${jauge(s.stock, d.seuils, max)}<span class="m-etat etat-txt">${ETAT_TXT[s.etat]}</span></button><small class="m-sous">Aujourd'hui : ${s.implantes ?? 0} implanté${(s.implantes ?? 0) > 1 ? 's' : ''} · ${s.dossiers ?? 0} dossier${(s.dossiers ?? 0) > 1 ? 's' : ''} traité${(s.dossiers ?? 0) > 1 ? 's' : ''}</small></li>`).join('')}</ul>
          <p class="m-note">Repères : critique jusqu'à ${d.seuils.critique}, vigilance jusqu'à ${d.seuils.vigilance}.</p></section>

        <section class="m-carte">${anneauMobile(d.stocks)}</section>

        ${ind.prets_en_cours || ind.reste_a_restituer ? `<section class="m-carte sombre" data-ouvrir="prets"><h2 class="m-h" style="margin-top:0">${ico('undo')}Prêts en cours</h2>
          <b class="m-chiffre">${ind.prets_en_cours}</b><p>${ind.reste_a_restituer} poteau${ind.reste_a_restituer > 1 ? 'x' : ''} à restituer</p></section>` : ''}

        <section class="m-carte" data-ouvrir="villes"><h2 class="m-h" style="margin-top:0">${ico('building')}Villes de l'intérieur</h2>
          <b class="m-chiffre">${d.villes.total}</b><p>${d.villes.stocks.length} ville${d.villes.stocks.length > 1 ? 's' : ''} suivie${d.villes.stocks.length > 1 ? 's' : ''}${d.villes.critiques ? ` · ${d.villes.critiques} critique${d.villes.critiques > 1 ? 's' : ''}` : ''}</p></section>

        <h2 class="m-h">${ico('calendar')}Activité</h2>
        <div class="m-faits">${faits.map(([l, v, filtre]) => filtre ? `<button type="button" class="m-fait-b" data-hist='${JSON.stringify(filtre)}'><b>${v}</b><span>${l}</span></button>` : `<div><b>${v}</b><span>${l}</span></div>`).join('')}</div>

        <section class="m-carte"><h2 class="m-h" style="margin-top:0">${ico('history')}Dernières opérations</h2>
          <ul class="m-ops">${d.dernieres.slice(0, 6).map(ligneOp).join('') || ''}</ul>${d.dernieres.length ? '' : vide('Aucune opération pour l\'instant.')}</section>`,
      lier(z) {
        z.querySelectorAll('[data-presta]').forEach((b) => (b.onclick = () => ouvrir('prestataire', { id: b.dataset.presta })));
        z.querySelectorAll('[data-ouvrir]').forEach((b) => (b.onclick = () => ouvrir(b.dataset.ouvrir)));
        z.querySelectorAll('[data-form]').forEach((b) => (b.onclick = () => ouvrir('form', { type: b.dataset.form })));
        z.querySelectorAll('[data-hist]').forEach((b) => (b.onclick = () => ouvrir('historique', JSON.parse(b.dataset.hist))));
      },
    };
  },

  async stocks() {
    const [st, d] = await Promise.all([C.api('/stocks'), C.api('/dashboard')]);
    const max = echelleMax(st, d.seuils), tri = [...st].sort((a, b) => a.stock - b.stock);
    return {
      titre: 'Stocks',
      html: `<p class="m-aide">Du plus bas au plus haut. Touchez un prestataire pour voir son détail.</p>
        <ul class="m-liste">${tri.map((s) => `<li><button class="m-carte-presta etat-${s.etat}" data-presta="${s.id}"><span class="m-bloc"><span class="m-nom">${esc(s.nom)}</span><span class="m-etat etat-txt">${ETAT_TXT[s.etat]}${s.dernier_ravitaillement ? ` · ravitaillé le ${esc(s.dernier_ravitaillement)}` : ''}</span></span><b class="m-val">${s.stock}</b>${jauge(s.stock, d.seuils, max)}</button></li>`).join('')}</ul>
        ${st.length ? '' : vide('Aucun prestataire.')}
        ${C.me.role === 'super_admin' ? `<a class="m-lien" href="/api/export/stocks.csv">${ico('download')}Exporter en CSV</a>` : ''}`,
      lier: (z) => z.querySelectorAll('[data-presta]').forEach((b) => (b.onclick = () => ouvrir('prestataire', { id: b.dataset.presta }))),
    };
  },

  // Villes de l'intérieur : stock totalement séparé de celui des prestataires.
  async villes() {
    const [vs, d] = await Promise.all([C.api('/villes/stocks'), C.api('/dashboard')]);
    const max = echelleMax(vs, d.seuils), tri = [...vs].sort((a, b) => a.stock - b.stock), peutAjuster = droit('regul_terrain');
    return {
      titre: 'Villes de l\'intérieur',
      html: `<div class="m-actions">${droit('ravitaillement') ? `<button class="m-bouton pri" id="m-rv">${ico('truck')}Ravitailler</button>` : ''}${droit('implantation') ? `<button class="m-bouton" id="m-iv">${ico('pin')}Implanter</button>` : ''}${droit('implantation') ? `<button class="m-bouton" id="m-ix">${ico('file')}Import Excel</button>` : ''}</div>
        <ul class="m-liste">${tri.map((v) => `<li><button class="m-ligne etat-${v.etat}"><span class="m-nom">${esc(v.nom)}</span><b class="m-val">${v.stock}</b>${jauge(v.stock, d.seuils, max)}<span class="m-etat etat-txt">${ETAT_TXT[v.etat]}</span></button><small class="m-sous">Aujourd'hui : ${v.implantes ?? 0} implanté${(v.implantes ?? 0) > 1 ? 's' : ''} · ${v.dossiers ?? 0} dossier${(v.dossiers ?? 0) > 1 ? 's' : ''} traité${(v.dossiers ?? 0) > 1 ? 's' : ''}</small>${peutAjuster ? `<div class="m-ajuste" style="margin-top:-2px;margin-bottom:12px"><button class="m-bouton" data-ajuste-ville="${v.id}" data-sens="-1">${ico('minus')}Retirer</button><button class="m-bouton" data-ajuste-ville="${v.id}" data-sens="1">${ico('plus')}Ajouter</button></div>` : ''}</li>`).join('')}</ul>
        ${vs.length ? '' : vide('Aucune ville enregistrée.')}`,
      lier(z) {
        z.querySelector('#m-rv')?.addEventListener('click', () => ouvrir('form', { type: 'ravitaillement_ville' }));
        z.querySelector('#m-iv')?.addEventListener('click', () => ouvrir('form', { type: 'implantation_ville' }));
        z.querySelector('#m-ix')?.addEventListener('click', () => ouvrir('import', { type: 'implantations', cible: 'villes' }));
        if (peutAjuster) {
          z.querySelectorAll('[data-ajuste-ville]').forEach((b) => (b.onclick = () => {
            const v = vs.find((x) => String(x.id) === b.dataset.ajusteVille);
            ajusterStock(v, Number(b.dataset.sens), 'VILLE').catch((er) => C.toast(er.message));
          }));
        }
      },
    };
  },

  async prestataire({ id }) {
    const [st, d, h] = await Promise.all([C.api('/stocks'), C.api('/dashboard'), C.api(`/historique?prestataire_id=${encodeURIComponent(id)}&limit=30`)]);
    const s = COMPTE_STOCK(st, id); if (!s) return { titre: 'Prestataire', html: vide('Prestataire introuvable.') };
    return {
      titre: s.nom,
      html: `<section class="m-hero etat-${s.etat}"><span class="m-hero-l">${ico('building')}Stock disponible</span><b class="m-hero-n">${s.stock}</b>
          ${jauge(s.stock, d.seuils, echelleMax(st, d.seuils))}<span class="m-etat etat-txt grand">${ETAT_TXT[s.etat]}</span>
          ${droit('regul_terrain') ? `<div class="m-ajuste"><button class="m-bouton" data-ajuste="-1">${ico('minus')}Retirer</button><button class="m-bouton" data-ajuste="1">${ico('plus')}Ajouter</button></div>` : ''}</section>
        <div class="m-actions">${droit('implantation') ? `<button class="m-bouton pri" data-a="implantation">${ico('pin')}Implanter</button>` : ''}${droit('ravitaillement') ? `<button class="m-bouton" data-a="ravitaillement">${ico('truck')}Ravitailler</button>` : ''}${droit('transfert') ? `<button class="m-bouton" data-a="transfert">${ico('swap')}Transférer</button>` : ''}</div>
        <h2 class="m-h">${ico('history')}Mouvements récents</h2>
        <ul class="m-ops">${h.map((o) => ligneOp(o, h)).join('')}</ul>${h.length ? '' : vide('Aucun mouvement.')}`,
      lier: (z) => {
        z.querySelectorAll('[data-a]').forEach((b) => (b.onclick = () => ouvrir('form', { type: b.dataset.a, presta: id })));
        z.querySelectorAll('[data-ajuste]').forEach((b) => (b.onclick = () => ajusterStock(s, Number(b.dataset.ajuste)).catch((er) => C.toast(er.message))));
      },
    };
  },

  async saisie() {
    const tuiles = [['implantation', 'pin', 'Implantation', 'Poteaux posés aujourd\'hui', 'implantation'], ['ravitaillement', 'truck', 'Ravitaillement', 'Livraison à un prestataire', 'ravitaillement'],
      ['transfert', 'swap', 'Transfert', 'Entre deux prestataires', 'transfert'], ['pret', 'undo', 'Prêt', 'Poteaux prêtés à un superviseur', 'pret'],
      ['demande', 'send', 'Demande', 'Attribution à un prestataire, sans retour', 'pret'],
      ['retour', 'rotate', 'Retour de prêt', 'Restitution physique', 'retour'], ['import_impl', 'file', 'Import Excel', 'Implantations depuis un fichier', 'implantation'], ['odoo', 'refresh', 'Stock Odoo', 'Nouvelle référence', 'odoo_ref']].filter((t) => droit(t[4]));
    return {
      titre: 'Saisie',
      html: `<p class="m-aide">Que voulez-vous enregistrer ?</p><div class="m-tuiles">${tuiles.map(([k, i, t, s]) => `<button class="m-tuile" data-f="${k}">${ico(i)}<b>${t}</b><span>${s}</span></button>`).join('')}</div>${tuiles.length ? '' : vide('Votre compte ne permet pas de saisir des opérations.')}`,
      lier: (z) => z.querySelectorAll('[data-f]').forEach((b) => (b.onclick = () => (b.dataset.f === 'import_impl' ? ouvrir('import', { type: 'implantations' }) : ouvrir(b.dataset.f === 'odoo' ? 'odoo' : 'form', { type: b.dataset.f })))),
    };
  },

  async form({ type, presta, pret, benef }) {
    const [st, d, activites] = await Promise.all([C.api('/stocks'), C.api('/dashboard'), type === 'pret' ? C.api('/activites') : []]);
    const opts = st.map((s) => ({ v: s.id, l: `${s.nom} (${s.stock})` })), odooDispo = d.odoo ? d.odoo.disponible : null;
    const n = (v) => parseInt(v.quantite, 10) || 0;
    const nomDe = (id) => COMPTE_STOCK(st, id)?.nom || '?';
    const stockDe = (id) => COMPTE_STOCK(st, id)?.stock;
    const posQ = (v) => (n(v) > 0 ? '' : 'Saisissez une quantité supérieure à 0.');
    const defs = {
      implantation: () => ({ titre: 'Implantation', endpoint: () => '/implantations', succes: 'Implantation enregistrée.',
        champs: [{ nom: 'date', type: 'date', label: 'Date', valeur: C.today() }, { nom: 'prestataire_id', type: 'select', label: 'Prestataire', options: opts, valeur: presta }, { nom: 'quantite', type: 'quantite', label: 'Poteaux implantés' }, { nom: 'dossiers_traites', type: 'nombre', label: 'Dossiers traités', requis: true }, { nom: 'commentaire', type: 'texte', label: 'Commentaire (facultatif)' }],
        valider: (v) => (!v.prestataire_id ? 'Choisissez un prestataire.' : v.dossiers_traites === '' || v.dossiers_traites == null ? 'Indiquez le nombre de dossiers traités.' : posQ(v) || (n(v) > stockDe(v.prestataire_id) ? `Stock insuffisant : ${stockDe(v.prestataire_id)} disponible(s).` : '')),
        apercu: (v) => { if (!v.prestataire_id || !n(v)) return null; const r = stockDe(v.prestataire_id) - n(v); return { alerte: r < 0, html: `${esc(nomDe(v.prestataire_id))} : ${stockDe(v.prestataire_id)} → <b>${r}</b>` }; },
        corps: (v) => ({ date: v.date, prestataire_id: Number(v.prestataire_id), quantite: n(v), dossiers_traites: Number(v.dossiers_traites), commentaire: v.commentaire }),
        resume: (v) => [`<b>${n(v)}</b> poteaux implantés`, `Prestataire : ${esc(nomDe(v.prestataire_id))}`, `Stock après : ${stockDe(v.prestataire_id) - n(v)}`] }),
      ravitaillement: () => ({ titre: 'Ravitaillement', endpoint: () => '/ravitaillements', succes: 'Ravitaillement enregistré.',
        champs: [{ nom: 'date', type: 'date', label: 'Date', valeur: C.today() }, { nom: 'source', type: 'segment', label: 'Source du stock', options: [{ v: 'EXTERNE', l: 'Externe' }, { v: 'ODOO', l: 'Stock Odoo' }] }, { nom: 'prestataire_id', type: 'select', label: 'Prestataire', options: opts, valeur: presta }, { nom: 'quantite', type: 'quantite', label: 'Quantité livrée' }, { nom: 'reference', type: 'texte', label: 'Référence du bon (facultatif)' }, { nom: 'commentaire', type: 'texte', label: 'Commentaire (facultatif)' }],
        valider: (v) => (!v.prestataire_id ? 'Choisissez un prestataire.' : posQ(v) || (v.source === 'ODOO' && (odooDispo == null || n(v) > odooDispo) ? `Stock Odoo insuffisant : ${odooDispo ?? 'aucune référence'}.` : '')),
        apercu: (v) => { if (!v.prestataire_id || !n(v)) return null; return { html: `${esc(nomDe(v.prestataire_id))} : ${stockDe(v.prestataire_id)} → <b>${stockDe(v.prestataire_id) + n(v)}</b>${v.source === 'ODOO' && odooDispo != null ? `<br>Odoo : ${odooDispo} → <b>${odooDispo - n(v)}</b>` : ''}` }; },
        corps: (v) => ({ date: v.date, source: v.source, prestataire_id: Number(v.prestataire_id), quantite: n(v), reference: v.reference, commentaire: v.commentaire }),
        resume: (v) => [`<b>${n(v)}</b> poteaux livrés`, `Prestataire : ${esc(nomDe(v.prestataire_id))}`, v.source === 'ODOO' ? 'Déduit du stock Odoo' : 'Source externe (Odoo inchangé)'] }),
      transfert: () => ({ titre: 'Transfert', endpoint: () => '/transferts', succes: 'Transfert enregistré.',
        champs: [{ nom: 'date', type: 'date', label: 'Date', valeur: C.today() }, { nom: 'donneur_id', type: 'select', label: 'Prestataire donneur', options: opts, valeur: presta }, { nom: 'receveur_id', type: 'select', label: 'Prestataire receveur', options: opts }, { nom: 'quantite', type: 'quantite', label: 'Quantité' }, { nom: 'commentaire', type: 'texte', label: 'Motif (facultatif)' }],
        valider: (v) => (!v.donneur_id || !v.receveur_id ? 'Choisissez les deux prestataires.' : v.donneur_id === v.receveur_id ? 'Le donneur et le receveur doivent être différents.' : posQ(v) || (n(v) > stockDe(v.donneur_id) ? `Stock insuffisant : ${stockDe(v.donneur_id)} disponible(s).` : '')),
        apercu: (v) => { if (!v.donneur_id || !v.receveur_id || !n(v) || v.donneur_id === v.receveur_id) return null; const r = stockDe(v.donneur_id) - n(v); return { alerte: r < 0, html: `${esc(nomDe(v.donneur_id))} : ${stockDe(v.donneur_id)} → <b>${r}</b><br>${esc(nomDe(v.receveur_id))} : ${stockDe(v.receveur_id)} → <b>${stockDe(v.receveur_id) + n(v)}</b>` }; },
        corps: (v) => ({ date: v.date, donneur_id: Number(v.donneur_id), receveur_id: Number(v.receveur_id), quantite: n(v), commentaire: v.commentaire }),
        resume: (v) => [`<b>${n(v)}</b> poteaux`, `De ${esc(nomDe(v.donneur_id))} vers ${esc(nomDe(v.receveur_id))}`] }),
      pret: () => ({ titre: 'Nouveau prêt', endpoint: () => '/prets', succes: 'Prêt enregistré.',
        champs: [{ nom: 'date', type: 'date', label: 'Date', valeur: C.today() }, { nom: 'beneficiaire', type: 'texte', label: 'Bénéficiaire (superviseur)', valeur: benef, requis: true }, { nom: 'activite', type: 'select', label: 'Activité', options: activites.map((a) => ({ v: a, l: a })) }, { nom: 'source', type: 'segment', label: 'Source du stock', options: [{ v: 'ODOO', l: 'Stock Odoo' }, { v: 'AUTRE', l: 'Autre' }] }, { nom: 'quantite', type: 'quantite', label: 'Quantité prêtée' }, { nom: 'commentaire', type: 'texte', label: 'Commentaire (facultatif)' }],
        valider: (v) => (!v.beneficiaire?.trim() ? 'Indiquez le bénéficiaire.' : !v.activite ? 'Choisissez l\'activité.' : posQ(v) || (v.source === 'ODOO' && (odooDispo == null || n(v) > odooDispo) ? `Stock Odoo insuffisant : ${odooDispo ?? 'aucune référence'}.` : '')),
        apercu: (v) => (v.source === 'ODOO' && n(v) && odooDispo != null ? { alerte: n(v) > odooDispo, html: `Odoo : ${odooDispo} → <b>${odooDispo - n(v)}</b>` } : null),
        corps: (v) => ({ date: v.date, beneficiaire: v.beneficiaire, activite: v.activite, source: v.source, quantite: n(v), commentaire: v.commentaire }),
        resume: (v) => [`<b>${n(v)}</b> poteaux prêtés à ${esc(v.beneficiaire)}`, v.source === 'ODOO' ? 'Déduit du stock Odoo' : 'Hors stocks suivis'] }),
      demande: () => ({ titre: 'Demande de poteaux', endpoint: () => '/demandes', succes: 'Demande enregistrée.',
        champs: [{ nom: 'date', type: 'date', label: 'Date', valeur: C.today() }, { nom: 'prestataire_id', type: 'select', label: 'Prestataire bénéficiaire', options: opts, valeur: presta },
          { nom: 'superviseur', type: 'texte', label: 'Superviseur demandeur', requis: true }, { nom: 'motif', type: 'texte', label: 'Motif (facultatif)' },
          { nom: 'quantite', type: 'quantite', label: 'Quantité demandée' }, { nom: 'commentaire', type: 'texte', label: 'Commentaire (facultatif)' }],
        valider: (v) => (!v.prestataire_id ? 'Choisissez un prestataire.' : !v.superviseur?.trim() ? 'Indiquez le superviseur.' : posQ(v)),
        apercu: () => ({ html: 'Aucun effet sur le stock tant que la demande n\'est pas attribuée.' }),
        corps: (v) => ({ date: v.date, prestataire_id: Number(v.prestataire_id), superviseur: v.superviseur, motif: v.motif, quantite: n(v), commentaire: v.commentaire }),
        resume: (v) => [`<b>${n(v)}</b> poteaux demandés`, `Pour ${esc(nomDe(v.prestataire_id))}`, `Superviseur : ${esc(v.superviseur)}`] }),
    };
    if (type === 'retour') {
      const prets = (await C.api('/prets')).filter((p) => p.statut === 'EN COURS');
      if (!prets.length) return { titre: 'Retour de prêt', html: vide('Aucun prêt en cours.', 'check') };
      const sel = pret ?? prets[0].id;
      const reste = (id) => prets.find((p) => String(p.id) === String(id))?.reste ?? 0;
      defs.retour = () => ({ titre: 'Retour de prêt', endpoint: (v) => `/prets/${v.pret_id}/retour`, succes: 'Restitution enregistrée.',
        champs: [{ nom: 'pret_id', type: 'select', label: 'Prêt', options: prets.map((p) => ({ v: p.id, l: `${p.ref} · ${p.beneficiaire} · reste ${p.reste}` })), valeur: sel }, { nom: 'quantite', type: 'quantite', label: 'Quantité restituée' }],
        valider: (v) => (!v.pret_id ? 'Choisissez un prêt.' : posQ(v) || (n(v) > reste(v.pret_id) ? `Maximum : ${reste(v.pret_id)}.` : '')),
        apercu: (v) => (v.pret_id && n(v) ? { alerte: n(v) > reste(v.pret_id), html: `Reste à restituer : ${reste(v.pret_id)} → <b>${reste(v.pret_id) - n(v)}</b>` } : null),
        corps: (v) => ({ quantite: n(v) }), resume: (v) => [`<b>${n(v)}</b> poteaux restitués`, `Prêt ${esc(prets.find((p) => String(p.id) === String(v.pret_id))?.ref)}`] });
    }
    if (type === 'ravitaillement_ville' || type === 'implantation_ville') {
      // Villes de l'intérieur : stock totalement séparé de celui des prestataires.
      const villes = await C.api('/villes/stocks');
      const villeDe = (id) => villes.find((x) => String(x.id) === String(id));
      const villeOpts = villes.map((x) => ({ v: x.id, l: `${x.nom} (${x.stock})` }));
      if (type === 'ravitaillement_ville') defs.ravitaillement_ville = () => ({ titre: 'Ravitaillement (ville)', endpoint: () => '/villes/ravitaillements', succes: 'Ravitaillement enregistré.',
        champs: [{ nom: 'date', type: 'date', label: 'Date', valeur: C.today() }, { nom: 'ville_id', type: 'select', label: 'Ville', options: villeOpts }, { nom: 'quantite', type: 'quantite', label: 'Quantité livrée' }, { nom: 'commentaire', type: 'texte', label: 'Commentaire (facultatif)' }],
        valider: (v) => (!v.ville_id ? 'Choisissez une ville.' : posQ(v)),
        apercu: (v) => { const vi = villeDe(v.ville_id); if (!vi || !n(v)) return null; return { html: `${esc(vi.nom)} : ${vi.stock} → <b>${vi.stock + n(v)}</b>` }; },
        corps: (v) => ({ date: v.date, ville_id: Number(v.ville_id), quantite: n(v), commentaire: v.commentaire }),
        resume: (v) => [`<b>${n(v)}</b> poteaux livrés`, `Ville : ${esc(villeDe(v.ville_id)?.nom)}`] });
      else defs.implantation_ville = () => ({ titre: 'Implantation (ville)', endpoint: () => '/villes/implantations', succes: 'Implantation enregistrée.',
        champs: [{ nom: 'date', type: 'date', label: 'Date', valeur: C.today() }, { nom: 'ville_id', type: 'select', label: 'Ville', options: villeOpts }, { nom: 'quantite', type: 'quantite', label: 'Poteaux implantés' }, { nom: 'dossiers_traites', type: 'nombre', label: 'Dossiers traités', requis: true }, { nom: 'commentaire', type: 'texte', label: 'Commentaire (facultatif)' }],
        valider: (v) => { const vi = villeDe(v.ville_id); return !v.ville_id ? 'Choisissez une ville.' : v.dossiers_traites === '' || v.dossiers_traites == null ? 'Indiquez le nombre de dossiers traités.' : posQ(v) || (vi && n(v) > vi.stock ? `Stock insuffisant : ${vi.stock} disponible(s).` : ''); },
        apercu: (v) => { const vi = villeDe(v.ville_id); if (!vi || !n(v)) return null; const r = vi.stock - n(v); return { alerte: r < 0, html: `${esc(vi.nom)} : ${vi.stock} → <b>${r}</b>` }; },
        corps: (v) => ({ date: v.date, ville_id: Number(v.ville_id), quantite: n(v), dossiers_traites: Number(v.dossiers_traites), commentaire: v.commentaire }),
        resume: (v) => [`<b>${n(v)}</b> poteaux implantés`, `Ville : ${esc(villeDe(v.ville_id)?.nom)}`] });
    }
    return formulaire(defs[type]());
  },

  async odoo() {
    const [refs, d] = await Promise.all([C.api('/odoo/refs'), C.api('/dashboard')]);
    const o = d.odoo, canEdit = droit('odoo_ref');
    return {
      titre: 'Stock Odoo',
      html: `<section class="m-hero"><span class="m-hero-l">${ico('database')}Stock Odoo disponible</span><b class="m-hero-n">${o ? o.disponible : '—'}</b>
          ${o ? `<p class="m-note">Référence ${o.reference} au ${esc(o.date_releve)} · +${o.entrees} −${o.sorties} depuis</p>` : '<p class="m-note">Aucune référence saisie.</p>'}</section>
        ${canEdit ? `<button class="m-bouton pri grand" id="m-maj">${ico('refresh')}Mettre à jour le stock Odoo</button>` : ''}
        <h2 class="m-h">${ico('history')}Historique des références</h2>
        <ul class="m-ops">${refs.map((r) => `<li class="m-op"><span class="m-op-i">${ico('refresh')}</span><div><b>${r.valeur} poteaux</b><span>${r.ancienne_valeur == null ? 'Première référence' : `Calculé ${r.ancienne_valeur}, écart ${r.ecart > 0 ? '+' : ''}${r.ecart}`}</span><small>${esc(r.date_releve)} · ${esc(r.user_nom || '')}${r.motif ? ' · ' + esc(r.motif) : ''}</small></div></li>`).join('')}</ul>${refs.length ? '' : vide('Aucune référence.')}`,
      lier: (z) => z.querySelector('#m-maj')?.addEventListener('click', () => ouvrir('odoo-form')),
    };
  },

  async 'odoo-form'() {
    const f = formulaire({ titre: 'Nouvelle référence Odoo', intro: 'Saisissez la quantité <b>réelle</b> affichée dans Odoo. L\'ancienne valeur est conservée dans l\'historique.', endpoint: () => '/odoo', succes: 'Référence enregistrée.',
      champs: [{ nom: 'valeur', type: 'nombre', label: 'Poteaux disponibles dans Odoo', requis: true }, { nom: 'date_releve', type: 'date', label: 'Date du relevé', valeur: C.today() }, { nom: 'heure_releve', type: 'heure', label: 'Heure du relevé (facultatif)' }, { nom: 'motif', type: 'texte', label: 'Motif (facultatif)' },
        { nom: 'rapprochement', type: 'segment', label: 'Mouvements postérieurs au relevé', cache: true, options: [{ v: 'inclus', l: 'Déjà inclus' }, { v: 'posterieurs', l: 'Postérieurs' }] }],
      valider: (v) => (v.valeur === '' || Number(v.valeur) < 0 || !Number.isInteger(Number(v.valeur)) ? 'Saisissez un nombre entier positif ou nul.' : ''),
      corps: (v) => ({ valeur: Number(v.valeur), date_releve: v.date_releve, heure_releve: v.heure_releve || undefined, motif: v.motif, rapprochement: v.heure_releve ? v.rapprochement : undefined }),
      resume: (v) => [`Nouveau stock de référence : <b>${Number(v.valeur)}</b>`, `Relevé du ${esc(v.date_releve)}`],
      surErreur: (er, form) => { if (er.data?.code !== 'RAPPROCHEMENT') return false; form.querySelector('#seg-rapprochement').classList.remove('cache'); return true; } });
    return f;
  },

  async alertes() {
    const a = await C.api('/alertes');
    return {
      titre: 'Alertes',
      html: `<section class="m-notifs" id="m-notifs"><p class="m-note">Vérification des notifications…</p></section>
        <h2 class="m-h">${ico('bell')}Historique</h2>
        <ul class="m-ops">${a.map((x) => `<li class="m-op alerte"><span class="m-op-i">${ico('alert')}</span><div><b>${esc(x.prestataire)} : ${x.stock} restants</b><span>${esc(x.statut_envoi)}</span><small>${esc(C.fmtTs(x.ts))} · seuil ${x.seuil}</small></div></li>`).join('')}</ul>${a.length ? '' : vide('Aucune alerte. Tout va bien.', 'check')}`,
      lier: (z) => carteNotifs($('#m-notifs', z)),
    };
  },

  async plus() {
    const rows = [['historique', 'history', 'Historique', null], ['prets', 'undo', 'Prêts et restitutions', null], ['demandes', 'send', 'Demandes et attributions', null], ['villes', 'building', 'Villes de l\'intérieur', null], ['odoo', 'refresh', 'Stock Odoo', null], ['parametres', 'sliders', 'Paramètres', 'admin'], ['import', 'database', 'Import Excel', 'admin'], ['super', 'shield', 'Super administration', 'super'], ['compte', 'user', 'Mon compte', null]]
      .filter((r) => !r[3] || droit(r[3]));
    return {
      titre: 'Plus',
      html: `<ul class="m-menu">${rows.map(([k, i, t]) => `<li><button class="m-ligne-menu" data-v="${k}">${ico(i)}<span>${t}</span>${ico('chevron-right')}</button></li>`).join('')}</ul>`,
      lier: (z) => z.querySelectorAll('[data-v]').forEach((b) => (b.onclick = () => ouvrir(b.dataset.v))),
    };
  },

  async historique({ date = '', type = '', presta = '', q = '' } = {}) {
    const [st] = await Promise.all([C.api('/stocks')]);
    const p = new URLSearchParams(); if (date) { p.set('from', date); p.set('to', date); } if (type) p.set('type', type); if (presta) p.set('prestataire_id', presta); if (q) p.set('q', q); p.set('limit', '60');
    const h = await C.api('/historique?' + p);
    const valides = h.filter((o) => o.statut === 'VALIDE'), poteaux = valides.reduce((s, o) => s + o.lignes.filter((l) => l.scope === 'TERRAIN').reduce((a, l) => a + Math.abs(l.delta), 0), 0);
    return {
      titre: 'Historique',
      html: `<form class="m-filtres" id="m-f"><input type="date" name="date" aria-label="Date" value="${esc(date)}">
          <select name="type" aria-label="Type"><option value="">Tous les types</option>${Object.entries(C.TYPES).map(([k, v]) => `<option value="${k}" ${k === type ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select>
          <select name="presta" aria-label="Prestataire"><option value="">Tous les prestataires</option>${st.map((s) => `<option value="${s.id}" ${String(s.id) === String(presta) ? 'selected' : ''}>${esc(s.nom)}</option>`).join('')}</select>
          <input name="q" type="search" placeholder="Référence ou commentaire" value="${esc(q)}"></form>
        <div class="m-faits grille"><div><b>${valides.length}</b><span>dossier${valides.length > 1 ? 's' : ''}</span></div><div><b>${poteaux}</b><span>poteau${poteaux > 1 ? 'x' : ''} au total</span></div></div>
        <ul class="m-ops">${h.map((o) => `${ligneOp(o, h)}${o.statut === 'VALIDE' && !['STOCK_INITIAL', 'MAJ_ODOO', 'CONTREPASSATION', 'REPORT_RAPPROCHEMENT'].includes(o.type) && C.me.droits.length ? `<li class="m-op-act">${C.me.droits.includes('modifier') && ['IMPLANTATION', 'RAVITAILLEMENT', 'TRANSFERT'].includes(o.type) ? `<button class="m-lien" data-m="${o.id}">${ico('pencil')}Modifier</button> ` : ''}<button class="m-lien del" data-c="${o.id}">${ico('x')}Annuler cette opération</button></li>` : ''}`).join('')}</ul>${h.length ? '' : vide(date ? `Aucune activité enregistrée pour le ${date}.` : 'Aucune opération pour ces filtres.', 'search')}`,
      lier(z) {
        const f = $('#m-f', z); let t;
        f.addEventListener('change', () => { const v = Object.fromEntries(new FormData(f)); etat.pile[etat.pile.length - 1].params = v; afficher(true); });
        f.elements.q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => f.dispatchEvent(new Event('change')), 500); });
        z.querySelectorAll('.m-op').forEach((li) => (li.onclick = (e) => { if (e.target.closest('button')) return; detailOperationMobile(h.find((o) => o.id === Number(li.dataset.op))); }));
        z.querySelectorAll('[data-m]').forEach((b) => (b.onclick = () => modifierMobile(h.find((o) => String(o.id) === b.dataset.m)).catch((er) => C.toast(er.message))));
        z.querySelectorAll('[data-c]').forEach((b) => (b.onclick = async () => {
          const motif = await demander('Motif de la correction', { bouton: 'Annuler l\'opération', aide: 'Le motif est obligatoire et conservé dans l\'historique.' }); if (!motif) return;
          try { await C.api(`/operations/${b.dataset.c}/annuler`, { method: 'POST', body: { motif } }); vibrer(60); C.toast('Opération annulée par contrepassation.'); afficher(true); } catch (er) { C.toast(er.message); }
        }));
      },
    };
  },

  // Un dossier par superviseur (regroupe ses prêts) plutôt qu'une liste plate : plus propre dès qu'il y en a plusieurs.
  async prets() {
    const prets = await C.api('/prets');
    const parSuperviseur = new Map();
    for (const p of prets) {
      const d = parSuperviseur.get(p.beneficiaire) ?? { nom: p.beneficiaire, n: 0, prete: 0, restitue: 0, reste: 0 };
      d.n++; d.prete += p.quantite; d.restitue += p.restitue; d.reste += p.reste;
      parSuperviseur.set(p.beneficiaire, d);
    }
    const dossiers = [...parSuperviseur.values()].sort((a, b) => b.reste - a.reste || a.nom.localeCompare(b.nom));
    return {
      titre: 'Prêts',
      html: `<div class="m-actions">${droit('pret') ? `<button class="m-bouton pri" id="m-np">${ico('plus')}Nouveau prêt</button>` : ''}${droit('retour') && prets.some((p) => p.statut === 'EN COURS') ? `<button class="m-bouton" id="m-nr">${ico('rotate')}Restitution</button>` : ''}</div>
        <ul class="m-liste">${dossiers.map((d) => `<li class="m-pret ${d.reste > 0 ? '' : 'clos'}" data-dossier="${esc(d.nom)}"><div class="m-pret-t"><b>${esc(d.nom)}</b><span>${d.n} prêt${d.n > 1 ? 's' : ''}</span></div>
          <div class="m-barre-p"><i style="width:${d.prete ? d.restitue / d.prete * 100 : 0}%"></i></div>
          <div class="m-pret-n"><span>${d.restitue} / ${d.prete} restitués</span><b>${d.reste > 0 ? `reste ${d.reste}` : 'Soldé'}</b></div></li>`).join('')}</ul>${dossiers.length ? '' : vide('Aucun prêt enregistré.')}`,
      lier(z) {
        z.querySelector('#m-np')?.addEventListener('click', () => ouvrir('form', { type: 'pret' }));
        z.querySelector('#m-nr')?.addEventListener('click', () => ouvrir('form', { type: 'retour' }));
        z.querySelectorAll('[data-dossier]').forEach((b) => (b.onclick = () => ouvrir('pretDossier', { nom: b.dataset.dossier })));
      },
    };
  },

  // Dossier d'un superviseur : ses prêts regroupés, avec les totaux et les mêmes actions que la liste générale.
  async pretDossier({ nom }) {
    const tous = await C.api('/prets');
    const mesPrets = tous.filter((p) => p.beneficiaire === nom);
    const totaux = mesPrets.reduce((a, p) => ({ prete: a.prete + p.quantite, restitue: a.restitue + p.restitue, reste: a.reste + p.reste }), { prete: 0, restitue: 0, reste: 0 });
    if (!mesPrets.length) return { titre: 'Prêts', html: vide('Dossier introuvable.') };
    return {
      titre: nom,
      html: `<div class="m-kpis"><div class="m-kpi"><span class="m-kpi-i">${ico('truck')}</span><b>${totaux.prete}</b><span>prêtés</span></div><div class="m-kpi"><span class="m-kpi-i">${ico('undo')}</span><b>${totaux.restitue}</b><span>restitués</span></div><div class="m-kpi ${totaux.reste > 0 ? 'alerte' : ''}"><span class="m-kpi-i">${ico('alert')}</span><b>${totaux.reste}</b><span>reste à restituer</span></div></div>
        <div class="m-actions">${droit('pret') ? `<button class="m-bouton pri" id="m-np">${ico('plus')}Nouveau prêt</button>` : ''}${droit('retour') && totaux.reste > 0 ? `<button class="m-bouton" id="m-nr">${ico('rotate')}Restitution</button>` : ''}</div>
        <ul class="m-liste">${mesPrets.map((p) => `<li class="m-pret ${p.statut === 'EN COURS' ? '' : 'clos'}"><div class="m-pret-t"><b>${esc(p.ref)}</b><span>${esc(p.date_pret)}${p.activite ? ' · ' + esc(p.activite) : ''}</span></div>
          <div class="m-barre-p"><i style="width:${p.quantite ? p.restitue / p.quantite * 100 : 0}%"></i></div>
          <div class="m-pret-n"><span>${p.restitue} / ${p.quantite} restitués</span><b>${p.statut === 'EN COURS' ? `reste ${p.reste}` : esc(p.statut)}</b></div>
          ${p.statut === 'EN COURS' && droit('retour') ? `<button class="m-bouton" data-r="${p.id}">${ico('rotate')}Restituer</button>` : ''}</li>`).join('')}</ul>`,
      lier(z) {
        z.querySelector('#m-np')?.addEventListener('click', () => ouvrir('form', { type: 'pret', benef: nom }));
        z.querySelector('#m-nr')?.addEventListener('click', () => ouvrir('form', { type: 'retour', pret: mesPrets.find((p) => p.statut === 'EN COURS')?.id }));
        z.querySelectorAll('[data-r]').forEach((b) => (b.onclick = () => ouvrir('form', { type: 'retour', pret: b.dataset.r })));
      },
    };
  },

  async demandes({ superviseur = '' } = {}) {
    const [demandes, superviseurs] = await Promise.all([C.api('/demandes' + (superviseur ? '?superviseur=' + encodeURIComponent(superviseur) : '')), C.api('/superviseurs')]);
    const STATUT_TXT = { EN_ATTENTE: 'En attente', PARTIELLE: 'Partielle', EXECUTEE: 'Exécutée', ANNULEE: 'Annulée' };
    return {
      titre: 'Demandes',
      html: `${droit('pret') ? `<button class="m-bouton pri grand" id="m-nd">${ico('plus')}Nouvelle demande</button>` : ''}
        <select id="m-fsup" aria-label="Superviseur"><option value="">Tous les superviseurs</option>${superviseurs.map((s) => `<option ${s === superviseur ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select>
        <ul class="m-liste">${demandes.map((d) => `<li class="m-pret ${['EXECUTEE', 'ANNULEE'].includes(d.statut) ? 'clos' : ''}"><div class="m-pret-t"><b>${esc(d.ref)} · ${esc(d.superviseur)}</b><span>${esc(d.prestataire)} · ${esc(d.date_demande)}${d.motif ? ' · ' + esc(d.motif) : ''}</span></div>
          <div class="m-barre-p"><i style="width:${d.quantite_demandee ? d.attribue / d.quantite_demandee * 100 : 0}%"></i></div>
          <div class="m-pret-n"><span>${d.attribue} / ${d.quantite_demandee} attribués</span><b>${STATUT_TXT[d.statut]}</b></div>
          ${d.attributions.length ? `<p class="m-note">Attributions : ${d.attributions.map((a) => esc(a.ref)).join(', ')}</p>` : ''}
          ${droit('pret') && !['EXECUTEE', 'ANNULEE'].includes(d.statut) ? `<button class="m-bouton" data-attr="${d.id}">${ico('send')}Attribuer (reste ${d.reste})</button>` : ''}</li>`).join('')}</ul>${demandes.length ? '' : vide('Aucune demande pour ce filtre.')}`,
      lier(z) {
        z.querySelector('#m-nd')?.addEventListener('click', () => ouvrir('form', { type: 'demande' }));
        z.querySelector('#m-fsup').addEventListener('change', (e) => { etat.pile[etat.pile.length - 1].params = { superviseur: e.target.value }; afficher(); });
        z.querySelectorAll('[data-attr]').forEach((b) => (b.onclick = () => attribuerMobile(demandes.find((d) => d.id === Number(b.dataset.attr))).catch((er) => C.toast(er.message))));
      },
    };
  },

  // Import d'un classeur Excel (administrateurs) : analyse sans rien écrire, puis import après confirmation.
  async import({ type, cible } = {}) {
    const impl = type === 'implantations', villes = impl && cible === 'villes';
    const entiteLabel = villes ? 'Ville' : 'Prestataire', entiteCle = villes ? 'ville' : 'prestataire';
    const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    const STATUT = { ok: ['À importer', 'ok'], deja_importe: ['Déjà importé', 'vig'], doublon_fichier: ['Doublon dans le fichier', 'vig'], prestataire_inconnu: [villes ? 'Ville inconnue' : 'Prestataire inconnu', 'mal'], stock_insuffisant: ['Stock insuffisant', 'mal'], invalide: ['Valeur invalide', 'mal'], ignore_a_des_mouvements: ['Ignoré : a déjà des mouvements', 'vig'] };
    const pastille = (st) => { const [t, c] = STATUT[st] || [st, 'vig']; return `<span class="m-pastille ${c}">${esc(t)}</span>`; };
    const envoyer = async (fichier, mode, date) => {
      const q = new URLSearchParams({ mode }); if (impl) q.set('type', 'implantations'); if (villes) q.set('cible', 'villes'); if (date) q.set('date', date);
      const r = await fetch('/api/import/excel?' + q, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': XLSX_TYPE }, body: fichier });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.erreur || "Erreur pendant l'import");
      return data;
    };
    return {
      titre: impl ? (villes ? 'Import implantations (villes)' : 'Import implantations') : 'Import Excel',
      html: `<p class="m-aide carte">${ico('info')}<span>${impl ? `Choisissez un classeur Excel avec les colonnes <b>${entiteLabel}</b>, <b>Poteaux implantés</b> et <b>Dossiers traités</b> (obligatoire), facultatif : <b>Date</b>, <b>Commentaire</b>. Les poteaux implantés sont <b>déduits automatiquement du stock</b> de ${villes ? 'chaque ville' : 'chaque prestataire'}. Analyse d'abord sans rien écrire ; réimporter le même fichier ne déduit rien deux fois.` :'Choisissez un classeur Excel (.xlsx, 5 Mo maximum) avec la feuille <b>MOUVEMENTS</b> et/ou <b>STOCKS PRESTATAIRES</b>. Il est d\'abord <b>analysé sans rien écrire</b> ; vous confirmez ensuite. Réimporter le même fichier ne crée aucun doublon.'}</span></p>
        <label class="m-bouton grand" for="m-xfichier">${ico('file')}<span id="m-xnom">Choisir un fichier Excel</span></label>
        <input type="file" id="m-xfichier" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden>
        ${impl ? `<div class="m-champ"><label for="m-xdate">Date par défaut (lignes sans date)</label><input id="m-xdate" type="date" value="${C.today()}"></div>` : ''}
        <button class="m-bouton pri grand" id="m-xanalyser" disabled>${ico('search')}Analyser le fichier</button>
        <div id="m-xres"></div>`,
      lier(z) {
        const input = z.querySelector('#m-xfichier'), btn = z.querySelector('#m-xanalyser'), res = z.querySelector('#m-xres');
        input.onchange = () => { z.querySelector('#m-xnom').textContent = input.files[0]?.name || 'Choisir un fichier Excel'; btn.disabled = !input.files[0]; res.innerHTML = ''; };
        btn.onclick = async () => {
          const f = input.files[0]; if (!f) return;
          btn.disabled = true; res.innerHTML = vide('Analyse en cours…', 'refresh');
          try {
            const date = z.querySelector('#m-xdate')?.value || undefined, a = await envoyer(f, 'apercu', date), r = a.resume;
            const aImporter = r.a_importer + a.prestataires.filter((p) => p.statut === 'ok').length + (a.odoo?.statut === 'ok' ? 1 : 0);
            res.innerHTML = `<h2 class="m-h">${ico('check')}Résultat de l'analyse</h2>
              <div class="m-faits grille"><div><b>${r.a_importer}</b><span>à importer</span></div><div><b>${r.deja_importes + r.doublons_fichier}</b><span>déjà vus</span></div><div><b>${r.prestataire_inconnu}</b><span>${villes ? 'ville inconnue' : 'prestataire inconnu'}</span></div>${r.stock_insuffisant ? `<div><b>${r.stock_insuffisant}</b><span>stock insuffisant</span></div>` : ''}<div><b>${r.anomalies}</b><span>anomalies</span></div></div>
              ${a.ignorees.length ? `<p class="m-note">Feuilles ignorées : ${a.ignorees.map(esc).join(', ')}${a.prets_non_importes ? ` (dont ${a.prets_non_importes} ligne(s) de prêts, non importées)` : ''}.</p>` : ''}
              ${a.prestataires.length ? `<h2 class="m-h">${ico('building')}Stocks initiaux</h2><ul class="m-ops">${a.prestataires.map((p) => `<li class="m-op"><span class="m-op-i">${ico('building')}</span><div><b>${esc(p.nom)} : ${p.stock_initial ?? '—'}</b><span>${p.nouveau ? 'nouveau prestataire' : 'prestataire existant'}</span>${pastille(p.statut)}</div></li>`).join('')}</ul>` : ''}
              ${a.odoo ? `<h2 class="m-h">${ico('database')}Stock Odoo</h2><p>${a.odoo.valeur ?? '—'} poteaux au ${esc(a.odoo.date_releve || '—')} ${a.odoo.statut === 'incomplet' ? '<span class="m-pastille mal">valeur ou date manquante : ignoré</span>' : pastille(a.odoo.statut)}</p>` : ''}
              ${a.mouvements.length ? `<h2 class="m-h">${ico('history')}${impl ? 'Implantations' : 'Mouvements'}${a.mouvements_total > a.mouvements.length ? ` (${a.mouvements.length} premiers sur ${a.mouvements_total})` : ''}</h2><ul class="m-ops">${a.mouvements.map((m) => `<li class="m-op"><span class="m-op-i">${ico(ICONE_OP[m.type] || 'file')}</span><div><b>${esc(m[entiteCle] ?? m.prestataire ?? m.ville)} · ${m.type === 'RAVITAILLEMENT' ? 'Ravitaillement' : 'Implantation'} ${m.quantite}</b><span>${esc(m.date)} · ligne ${m.ligne}${impl && m.dossiers_traites !== undefined ? ' · ' + m.dossiers_traites + ' dossier(s)' : ''}${m.stock_apres !== undefined ? ' · stock restant ' + m.stock_apres : ''}${m.commentaire ? ' · ' + esc(m.commentaire) : ''}</span>${pastille(m.statut)}</div></li>`).join('')}</ul>` : ''}
              ${a.anomalies.length ? `<h2 class="m-h">${ico('alert')}Anomalies (non importées)</h2><ul class="m-ops">${a.anomalies.map((x) => `<li class="m-op annule"><span class="m-op-i">${ico('alert')}</span><div><b>${x.ligne ? 'Ligne ' + x.ligne : esc(x.feuille || '')}</b><span>${esc(x.raison)}</span></div></li>`).join('')}</ul>` : ''}
              <button class="m-bouton pri grand" id="m-ximporter" ${aImporter ? '' : 'disabled'}>${ico('check')}Importer (${aImporter} élément${aImporter > 1 ? 's' : ''})</button>
              <p class="m-note">${impl ? `Chaque implantation importée est <b>déduite du stock</b> ${villes ? 'de la ville' : 'du prestataire'} et reste dans l'historique (annulable). Un stock sous le seuil critique déclenche l'alerte habituelle.` : 'Les ravitaillements importés sont traités comme venant d\'une source <b>externe</b> : le stock Odoo n\'est pas déduit. Tout reste dans l\'historique et dans l\'audit.'}</p>`;
            const b = res.querySelector('#m-ximporter');
            btn.disabled = false;
            if (!b || b.disabled) return;
            b.onclick = async () => {
              if (!confirm(`Importer ${aImporter} élément(s) depuis « ${f.name} » ?`)) return;
              b.disabled = true;
              try {
                const rp = await envoyer(f, 'importer', date), t = rp.resume;
                vibrer(30); C.toast('Import terminé.');
                res.innerHTML = `<h2 class="m-h">${ico('check')}Import terminé</h2><p><b>${t.importees}</b> ${impl ? 'implantation(s) importée(s) et déduite(s) du stock' : `mouvement(s) importé(s), ${t.prestataires} prestataire(s) créé(s), ${t.stocks_initiaux} stock(s) initial(aux), Odoo : ${esc(t.odoo ?? 'inchangé')}`}, ${t.doublons} doublon(s) ignoré(s), <b>${t.rejetees}</b> rejeté(s).</p>
                  ${rp.rejetees.length ? `<ul class="m-ops">${rp.rejetees.map((x) => `<li class="m-op annule"><span class="m-op-i">${ico('alert')}</span><div><b>${esc(x.element || 'Ligne ' + x.ligne)}</b><span>${esc(x.raison)}</span></div></li>`).join('')}</ul>` : ''}`;
                input.value = ''; z.querySelector('#m-xnom').textContent = 'Choisir un fichier Excel'; btn.disabled = true;
              } catch (er) { b.disabled = false; C.toast(er.message, true); }
            };
          } catch (er) { res.innerHTML = vide(esc(er.message), 'alert'); btn.disabled = false; }
        };
      },
    };
  },

  async parametres() {
    const pa = await C.api('/parametres');
    const f = formulaire({ titre: 'Paramètres', endpoint: () => '/parametres', succes: 'Paramètres enregistrés.', bouton: 'Enregistrer',
      champs: [{ nom: 'seuil_critique', type: 'nombre', label: 'Seuil critique (jusqu\'à)', valeur: pa.critique }, { nom: 'seuil_vigilance', type: 'nombre', label: 'Seuil de vigilance (jusqu\'à)', valeur: pa.vigilance },
        { nom: 'odoo_terrain_distincts', type: 'segment', label: 'Stock Odoo et stock terrain distincts ?', valeur: pa.odoo_terrain_distincts === 'oui' ? 'oui' : 'non', options: [{ v: 'non', l: 'Non confirmé' }, { v: 'oui', l: 'Confirmé distincts' }] }],
      valider: (v) => (Number(v.seuil_critique) >= Number(v.seuil_vigilance) ? 'Le seuil critique doit être inférieur au seuil de vigilance.' : ''),
      corps: (v) => ({ seuil_critique: Number(v.seuil_critique), seuil_vigilance: Number(v.seuil_vigilance), odoo_terrain_distincts: v.odoo_terrain_distincts }),
      resume: (v) => [`Critique : jusqu'à ${v.seuil_critique}`, `Vigilance : jusqu'à ${v.seuil_vigilance}`, v.odoo_terrain_distincts === 'oui' ? 'Stocks Odoo et terrain distincts (total affiché)' : 'Total masqué'] });
    return f;
  },

  async super() {
    const onglets = [['comptes', 'users', 'Comptes'], ['prestataires', 'building', 'Prestataires'], ['villes', 'building', 'Villes'], ['sessions', 'monitor', 'Sessions'], ['connexions', 'lock', 'Connexions'], ['actions', 'file', 'Actions']];
    const o = etat.superOnglet;
    const tete = `<div class="m-onglets" role="tablist">${onglets.map(([k, i, t]) => `<button role="tab" aria-selected="${k === o}" data-o="${k}" class="${k === o ? 'on' : ''}">${ico(i)}${t}</button>`).join('')}</div>`;
    let corps = '', lierCorps = () => {};
    if (o === 'comptes') {
      const us = await C.api('/utilisateurs');
      corps = `<button class="m-bouton pri grand" id="m-nc">${ico('user-plus')}Nouveau compte</button><ul class="m-liste">${us.map((u) => `<li class="m-compte"><div class="m-compte-t"><b>${esc(u.nom)}</b><span>${esc(u.email)}</span></div>
        <label class="m-lig"><span>Rôle</span><select data-u="${u.id}" data-k="role"><option ${u.role === 'super_admin' ? 'selected' : ''}>super_admin</option><option ${u.role === 'admin' ? 'selected' : ''}>admin</option></select></label>
        <label class="m-lig"><span>Compte actif</span><input type="checkbox" role="switch" data-u="${u.id}" data-k="actif" ${u.actif ? 'checked' : ''}></label>
        <label class="m-lig"><span>Reçoit les alertes</span><input type="checkbox" role="switch" data-u="${u.id}" data-k="alertes" ${u.alertes ? 'checked' : ''}></label>
        <small>Dernière connexion : ${esc(C.fmtTs(u.derniere_connexion))} · ${u.sessions_actives} session(s) · ${u.push_appareils} appareil(s) push</small>
        <div class="m-duo"><button class="m-bouton" data-pw="${u.id}">${ico('key')}Mot de passe</button><button class="m-bouton" data-rv="${u.id}">${ico('log-out')}Fermer les sessions</button></div></li>`).join('')}</ul>`;
      lierCorps = (z) => {
        z.querySelector('#m-nc').onclick = () => ouvrir('compte-nouveau');
        z.querySelectorAll('[data-u]').forEach((i) => (i.onchange = async () => { try { await C.api('/utilisateurs/' + i.dataset.u, { method: 'PATCH', body: { [i.dataset.k]: i.type === 'checkbox' ? i.checked : i.value } }); C.toast('Compte mis à jour.'); } catch (er) { C.toast(er.message); afficher(true); } }));
        z.querySelectorAll('[data-pw]').forEach((b) => (b.onclick = async () => { const pw = await demander('Nouveau mot de passe', { type: 'password', aide: '10 caractères minimum.' }); if (!pw) return; try { await C.api('/utilisateurs/' + b.dataset.pw, { method: 'PATCH', body: { mot_de_passe: pw } }); C.toast('Mot de passe modifié.'); } catch (er) { C.toast(er.message); } }));
        z.querySelectorAll('[data-rv]').forEach((b) => (b.onclick = async () => { try { const r = await C.api(`/utilisateurs/${b.dataset.rv}/revoquer`, { method: 'POST', body: {} }); C.toast(`${r.revoquees} session(s) fermée(s).`); afficher(true); } catch (er) { C.toast(er.message); } }));
      };
    } else if (o === 'prestataires') {
      const pr = await C.api('/prestataires');
      corps = `<form class="m-ajout" id="m-ap"><input name="nom" placeholder="Nouveau prestataire" required autocapitalize="characters"><button class="m-bouton pri">${ico('plus')}Ajouter</button></form>
        <ul class="m-liste">${pr.map((p) => `<li class="m-compte ${p.actif ? '' : 'clos'}"><div class="m-compte-t"><b>${esc(p.nom)}</b><span>${p.actif ? 'Actif' : 'Désactivé'}</span></div><div class="m-duo"><button class="m-bouton" data-rn="${p.id}" data-nom="${esc(p.nom)}">${ico('pencil')}Renommer</button><button class="m-bouton" data-ac="${p.id}" data-v="${p.actif ? 0 : 1}">${ico(p.actif ? 'ban' : 'rotate')}${p.actif ? 'Désactiver' : 'Réactiver'}</button></div></li>`).join('')}</ul>
        <p class="m-note">Un prestataire ne peut être désactivé que si son stock est à zéro. Rien n'est supprimé.</p>`;
      lierCorps = (z) => {
        z.querySelector('#m-ap').onsubmit = async (e) => { e.preventDefault(); try { await C.api('/prestataires', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); vibrer(40); C.toast('Prestataire ajouté.'); afficher(true); } catch (er) { C.toast(er.message); } };
        z.querySelectorAll('[data-ac]').forEach((b) => (b.onclick = async () => { try { await C.api('/prestataires/' + b.dataset.ac, { method: 'PATCH', body: { actif: b.dataset.v === '1' } }); afficher(true); } catch (er) { C.toast(er.message); } }));
        z.querySelectorAll('[data-rn]').forEach((b) => (b.onclick = async () => { const n = await demander('Nouveau nom', { valeur: b.dataset.nom, bouton: 'Renommer' }); if (!n) return; try { await C.api('/prestataires/' + b.dataset.rn, { method: 'PATCH', body: { nom: n } }); afficher(true); } catch (er) { C.toast(er.message); } }));
      };
    } else if (o === 'villes') {
      const vl = await C.api('/villes');
      corps = `<form class="m-ajout" id="m-av"><input name="nom" placeholder="Nouvelle ville" required autocapitalize="characters"><button class="m-bouton pri">${ico('plus')}Ajouter</button></form>
        <ul class="m-liste">${vl.map((v) => `<li class="m-compte ${v.actif ? '' : 'clos'}"><div class="m-compte-t"><b>${esc(v.nom)}</b><span>${v.actif ? 'Actif' : 'Désactivé'}</span></div><div class="m-duo"><button class="m-bouton" data-rn="${v.id}" data-nom="${esc(v.nom)}">${ico('pencil')}Renommer</button><button class="m-bouton" data-ac="${v.id}" data-v="${v.actif ? 0 : 1}">${ico(v.actif ? 'ban' : 'rotate')}${v.actif ? 'Désactiver' : 'Réactiver'}</button></div></li>`).join('')}</ul>
        <p class="m-note">Stock totalement séparé de celui des prestataires. Une ville ne peut être désactivée que si son stock est à zéro. Rien n'est supprimé.</p>`;
      lierCorps = (z) => {
        z.querySelector('#m-av').onsubmit = async (e) => { e.preventDefault(); try { await C.api('/villes', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); vibrer(40); C.toast('Ville ajoutée.'); afficher(true); } catch (er) { C.toast(er.message); } };
        z.querySelectorAll('[data-ac]').forEach((b) => (b.onclick = async () => { try { await C.api('/villes/' + b.dataset.ac, { method: 'PATCH', body: { actif: b.dataset.v === '1' } }); afficher(true); } catch (er) { C.toast(er.message); } }));
        z.querySelectorAll('[data-rn]').forEach((b) => (b.onclick = async () => { const n = await demander('Nouveau nom', { valeur: b.dataset.nom, bouton: 'Renommer' }); if (!n) return; try { await C.api('/villes/' + b.dataset.rn, { method: 'PATCH', body: { nom: n } }); afficher(true); } catch (er) { C.toast(er.message); } }));
      };
    } else if (o === 'sessions') {
      const ss = await C.api('/audit/sessions');
      corps = `<ul class="m-ops">${ss.map((x) => `<li class="m-op"><span class="m-op-i">${ico('monitor')}</span><div><b>${esc(x.nom)}</b><span>${esc(x.email)} · ${esc(x.role)}</span><small>${x.sessions} session(s) · expire ${esc(C.fmtTs(x.expires))}</small></div></li>`).join('')}</ul>${ss.length ? '' : vide('Aucune session active.')}`;
    } else if (o === 'connexions') {
      const ev = etat.filtreConnexions || '';
      const c = await C.api('/audit/connexions' + (ev ? `?evenement=${ev}` : ''));
      const classe = (e) => (e === 'CONNEXION' || e === 'DECONNEXION' ? 'CONFORME' : e === 'ECHEC' || e === 'BLOQUE' ? 'CRITIQUE' : 'VIGILANCE');
      corps = `<select id="m-ev" aria-label="Événement" class="m-select"><option value="">Tous les événements</option>${['CONNEXION', 'ECHEC', 'DECONNEXION', 'SESSION_REVOQUEE', 'BLOQUE', 'EXPIRATION'].map((e) => `<option ${e === ev ? 'selected' : ''}>${e}</option>`).join('')}</select>
        <ul class="m-ops">${c.map((x) => `<li class="m-op"><span class="m-op-i etat-${classe(x.evenement)}">${ico(classe(x.evenement) === 'CRITIQUE' ? 'alert' : 'check')}</span><div><b>${esc(x.evenement)} · ${esc(x.email)}</b><span>IP ${esc(x.ip)}${x.detail ? ' · ' + esc(x.detail) : ''}</span><small>${esc(C.fmtTs(x.ts))}</small></div></li>`).join('')}</ul>${c.length ? '' : vide('Aucun événement.')}`;
      lierCorps = (z) => { z.querySelector('#m-ev').onchange = (e) => { etat.filtreConnexions = e.target.value; afficher(true); }; };
    } else {
      const a = await C.api('/audit/actions');
      corps = `<ul class="m-ops">${a.map((x) => `<li class="m-op"><span class="m-op-i">${ico('file')}</span><div><b>${esc(x.action)}</b><span>${esc(x.user_nom || '')}</span><small>${esc(C.fmtTs(x.ts))}</small></div></li>`).join('')}</ul>${a.length ? '' : vide('Aucune action.')}`;
    }
    return { titre: 'Super administration', html: tete + corps, lier(z) { z.querySelectorAll('[data-o]').forEach((b) => (b.onclick = () => { etat.superOnglet = b.dataset.o; afficher(); })); lierCorps(z); } };
  },

  async 'compte-nouveau'() {
    return { ...formulaire({ titre: 'Nouveau compte', bouton: 'Créer le compte', endpoint: () => '/utilisateurs', succes: 'Compte créé.',
      champs: [{ nom: 'nom', type: 'texte', label: 'Nom', requis: true }, { nom: 'email', type: 'email', label: 'E-mail', requis: true }, { nom: 'role', type: 'segment', label: 'Rôle', options: [{ v: 'admin', l: 'Administrateur' }, { v: 'super_admin', l: 'Super admin' }] }, { nom: 'mot_de_passe', type: 'motdepasse', label: 'Mot de passe (10 caractères min.)', requis: true }],
      valider: (v) => (!v.nom?.trim() || !v.email?.trim() ? 'Nom et e-mail obligatoires.' : (v.mot_de_passe || '').length < 10 ? 'Mot de passe : 10 caractères minimum.' : ''),
      corps: (v) => v, resume: (v) => [`<b>${esc(v.nom)}</b>`, esc(v.email), `Rôle : ${esc(v.role)}`] }) };
  },

  async compte() {
    return {
      titre: 'Mon compte',
      html: `<section class="m-hero"><span class="m-hero-l">${ico('user')}Connecté</span><b class="m-hero-t">${esc(C.me.nom)}</b><p class="m-note">${esc(C.me.email)} · ${esc(C.me.role)}</p></section>
        <label class="m-lig carte"><span>${ico('volume')}Son des alertes</span><input type="checkbox" role="switch" id="m-son" ${C.getSon() ? 'checked' : ''}></label>
        ${C.push.installee() ? '' : `<p class="m-aide carte">${ico('smartphone')}<span>Installez l'application : menu du navigateur, puis « Ajouter à l'écran d'accueil ». Elle s'ouvrira en plein écran, comme une vraie application.</span></p>`}
        <button class="m-bouton grand" id="m-mdp">${ico('key')}Changer mon mot de passe</button>
        <button class="m-bouton grand" id="m-pc">${ico('laptop')}Passer à la version ordinateur</button>
        <button class="m-bouton grand del" id="m-out">${ico('log-out')}Déconnexion</button>`,
      lier(z) {
        $('#m-son', z).onchange = (e) => C.setSon(e.target.checked);
        $('#m-mdp', z).onclick = () => feuille(`<h2>Changer mon mot de passe</h2>
          <div class="m-champ"><label for="mp-a">Mot de passe actuel</label><input id="mp-a" type="password" autocomplete="current-password"></div>
          <div class="m-champ"><label for="mp-n">Nouveau mot de passe (10 caractères minimum)</label><input id="mp-n" type="password" autocomplete="new-password"></div>
          <div class="m-champ"><label for="mp-c">Confirmer le nouveau mot de passe</label><input id="mp-c" type="password" autocomplete="new-password"></div>
          <p class="m-err" id="mp-e" role="alert"></p>
          <div class="m-duo"><button class="m-bouton" id="mp-non">Annuler</button><button class="m-bouton pri" id="mp-ok">Changer</button></div>`, (p, fermer) => {
          p.querySelector('#mp-non').onclick = fermer;
          p.querySelector('#mp-ok').onclick = async () => {
            const a = p.querySelector('#mp-a').value, n = p.querySelector('#mp-n').value, c = p.querySelector('#mp-c').value, err = p.querySelector('#mp-e');
            err.textContent = '';
            if (n !== c) { err.textContent = 'Les deux nouveaux mots de passe ne sont pas identiques.'; return; }
            try { await C.api('/me/mot-de-passe', { method: 'POST', body: { actuel: a, nouveau: n } }); fermer(); vibrer(60); C.toast('Mot de passe changé. Vos autres appareils sont déconnectés.'); }
            catch (er) { err.textContent = er.message; vibrer([30, 40, 30]); }
          };
        });
        $('#m-pc', z).onclick = () => { try { localStorage.setItem('vue', 'pc'); } catch {} location.href = '/?m=0'; };
        $('#m-out', z).onclick = () => C.deconnecter();
      },
    };
  },
};

// ---------- Notifications push (carte de la page Alertes) ----------
async function carteNotifs(box) {
  if (!box) return;
  const P = C.push, info = await C.api('/push/cle');
  let sub = null; const perm = 'Notification' in window ? Notification.permission : 'indisponible';
  if (P.supportPush()) { const reg = await P.enregistrerSW(); sub = reg ? await reg.pushManager.getSubscription() : null; }
  const etatTxt = !P.supportPush() ? 'Non pris en charge par ce navigateur' : !info.configure ? 'Serveur non configuré (clés VAPID)' : perm === 'denied' ? 'Bloqué dans les réglages du navigateur' : sub ? 'Activé sur cet appareil' : 'Non activé sur cet appareil';
  box.innerHTML = `<h2 class="m-h">${ico('smartphone')}Notifications</h2><p class="m-etatpush ${sub ? 'ok' : ''}">${ico(sub ? 'check' : 'bell')}<b>${esc(etatTxt)}</b></p>
    ${P.estIOS() && !P.installee() ? `<p class="m-note">iPhone : installez d'abord l'application (Partager, puis « Sur l'écran d'accueil »), iOS 16.4 minimum.</p>` : ''}
    <div class="m-duo"><button class="m-bouton pri" id="m-on" ${!P.supportPush() || !info.configure || sub ? 'disabled' : ''}>${ico('bell-ring')}Activer</button><button class="m-bouton" id="m-test" ${sub ? '' : 'disabled'}>${ico('send')}Tester</button></div>
    ${sub ? `<button class="m-lien" id="m-off">${ico('ban')}Désactiver sur cet appareil</button>` : ''}`;
  $('#m-on', box).onclick = async () => {
    try {
      if (await Notification.requestPermission() !== 'granted') { C.toast('Autorisation refusée : autorisez les notifications dans le navigateur.'); return carteNotifs(box); }
      const reg = await P.enregistrerSW();
      const s2 = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: P.b64ToBytes(info.cle) });
      await C.api('/push/abonner', { method: 'POST', body: { subscription: s2.toJSON() } }); vibrer(60); C.toast('Notifications activées.');
    } catch (e) { C.toast('Activation impossible : ' + e.message); }
    carteNotifs(box);
  };
  $('#m-test', box).onclick = async () => { try { const r = await C.api('/push/test', { method: 'POST', body: {} }); C.toast(`Test envoyé : ${r.ok}/${r.appareils} appareil(s).`); } catch (e) { C.toast(e.message); } };
  $('#m-off', box)?.addEventListener('click', async () => { try { const reg = await P.enregistrerSW(); const s2 = await reg.pushManager.getSubscription(); if (s2) { await C.api('/push/desabonner', { method: 'POST', body: { endpoint: s2.endpoint } }); await s2.unsubscribe(); } C.toast('Notifications désactivées.'); } catch (e) { C.toast(e.message); } carteNotifs(box); });
}

// ---------- Rendu ----------
const TITRES_PAGE = { accueil: 'Accueil', stocks: 'Stocks', saisie: 'Saisie', alertes: 'Alertes', plus: 'Plus' };
async function afficher(silencieux = false) {
  const g = ++generation, v = vueCourante(), zone = $('#m-vue'); if (!zone) return;
  const y = window.scrollY;
  try {
    const r = await VUES[v.nom](v.params || {});
    if (g !== generation) return;
    zone.innerHTML = r.html; r.lier?.(zone);
    $('.m-top h1').textContent = r.titre || TITRES_PAGE[v.nom] || '';
    $('.m-app').classList.toggle('plein', !!r.plein);
    if (silencieux) window.scrollTo(0, y);
  } catch (e) { if (g === generation && !silencieux) zone.innerHTML = vide(esc(e.message), 'alert'); }
  const sousVue = etat.pile.length > 0;
  $('#m-retour').hidden = !sousVue;
  $('.m-logo').hidden = sousVue;
  racine.querySelectorAll('.m-tab').forEach((t) => { const on = t.dataset.t === etat.onglet; t.classList.toggle('on', on); t.setAttribute('aria-current', on ? 'page' : 'false'); });
  majBadge();
}
async function majBadge() {
  try { const st = await C.api('/stocks'); const n = st.filter((s) => s.etat === 'CRITIQUE' || s.etat === 'ANOMALIE').length; const b = $('#m-badge'); if (b) { b.textContent = n; b.hidden = n === 0; } } catch {}
}
function montrerLive() { const l = $('.m-live'); if (l) { l.className = 'm-live' + (enDirect ? '' : ' off'); l.title = enDirect ? 'Synchronisé en direct' : 'Hors ligne, reconnexion…'; l.setAttribute('aria-label', l.title); } }

let ecouteurs = false;
export function monter(ctx) {
  C = ctx; racine = document.querySelector('#app');
  const demande = ctx.page;
  etat = { onglet: ['stocks', 'alertes'].includes(demande) ? demande : 'accueil', pile: [], superOnglet: 'comptes' };
  const saisie = ['implantation', 'ravitaillement', 'transfert', 'pret', 'retour', 'odoo_ref'].some(droit);
  racine.innerHTML = `<div class="m-app"><header class="m-top"><img class="m-logo logo-theme" src="/logo-symbole.png" alt="Côte d'Ivoire Cables" width="30" height="30"><button id="m-retour" class="m-icone" aria-label="Retour" hidden>${ico('chevron-left')}</button><h1></h1><span class="m-live off" role="status"></span></header>
    <main class="m-main" id="m-vue"></main>
    <nav class="m-tabs" aria-label="Navigation principale">
      <button class="m-tab" data-t="accueil">${ico('home')}<span>Accueil</span></button>
      <button class="m-tab" data-t="stocks">${ico('package')}<span>Stocks</span></button>
      ${saisie ? `<button class="m-tab m-fab" data-t="saisie" aria-label="Saisie">${ico('plus')}</button>` : '<span></span>'}
      <button class="m-tab" data-t="alertes">${ico('bell')}<span>Alertes</span><i id="m-badge" hidden></i></button>
      <button class="m-tab" data-t="plus">${ico('menu')}<span>Plus</span></button>
    </nav><div id="m-feuille"></div></div>`;
  racine.querySelectorAll('.m-tab').forEach((t) => (t.onclick = () => aller(t.dataset.t)));
  $('#m-retour').onclick = retour;
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('#m-feuille')?.classList.contains('on')) $('.m-fond')?.click(); });
  if (!ecouteurs) { ecouteurs = true; window.addEventListener('popstate', () => { if (racine?.querySelector('.m-app') && etat.pile.length) { etat.pile.pop(); afficher(); } }); }
  montrerLive(); afficher();
}
export const live = (v) => { enDirect = v; montrerLive(); };
export function rafraichir() {
  const nom = vueCourante().nom;
  if (!['accueil', 'stocks', 'alertes', 'prestataire', 'prets', 'odoo', 'historique'].includes(nom)) { majBadge(); return; }
  if ($('#m-feuille')?.classList.contains('on') || document.activeElement?.closest('form, input, select')) return;
  afficher(true);
}
