// Appli Rappel, version PC. Lit et écrit les mêmes données que le téléphone, chiffrées de bout en bout.
// Le serveur (Firestore) ne reçoit que du texte chiffré : la phrase secrète ne quitte jamais ce navigateur.
import { PROJET, CLE_API, API } from './config.js';
import { lireFichier, placer, date as dateLue, montants } from './lecture.js?v=33';
import { importer, sauvegarde } from './echange.js?v=33';
import { AUCUN, completer, concerne, contratDe, contrats, lignesDe, neuve, plan, uidContrat } from './contrats.js?v=33';
import { clesDepuisPhrase, clesDepuisTexte, clesEnTexte } from './crypto.js?v=33';
import { dessinerPage } from './page.js?v=33';
import { adresse, envoyer as envoyerFichier, estPdf, nomLisible } from './photos.js?v=33';

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const RACINE = `projects/${PROJET}/databases/(default)/documents`;


let cles = null;
const els = new Map();          // cle ("f:uid", "b:uid", "j:date", "m:tiroirs") → objet déchiffré
let vue = { type: 'tiroir', code: null }, choisie = null, edition = false, onglet = null;
let archives = false;           // onglet « Archives » ouvert dans la liste
let modifie = false;            // saisie en cours pas encore enregistrée
let deplies = new Set();        // fiches dépliées sur place
let lundi = null, moisEcole = null;
const memoire = (k, d) => { try { return JSON.parse(localStorage.getItem('ar-' + k)) ?? d; } catch { return d; } };
const retenir = (k, v) => localStorage.setItem('ar-' + k, JSON.stringify(v));

// ---------- Serveur ----------
async function lister() {
  const tout = []; let page = '';
  do {
    const r = await fetch(`${API}${RACINE}/coffres/${cles.coffre}/elements?pageSize=300&key=${CLE_API}${page ? '&pageToken=' + page : ''}`);
    if (!r.ok) throw new Error('serveur ' + r.status);
    const o = await r.json();
    for (const d of o.documents || []) {
      const f = d.fields || {};
      tout.push({ id: d.name.split('/').pop(), d: f.d?.stringValue || '', iv: f.iv?.stringValue || '', h: f.h?.stringValue || '' });
    }
    page = o.nextPageToken || '';
  } while (page);
  return tout;
}

async function ecrire(liste) {           // liste de [cle, objet | null (= supprimer)], envoyée par paquets de 200
  for (let i = 0; i < liste.length; i += 200) await ecrirePaquet(liste.slice(i, i + 200));
}
async function ecrirePaquet(liste) {
  const writes = [];
  for (const [cle, o] of liste) {
    const id = await cles.idElement(cle);
    let champs;
    if (o) {
      const t = JSON.stringify(o), e = await cles.chiffrer(t);
      champs = { d: { stringValue: e.d }, iv: { stringValue: e.iv }, h: { stringValue: (await cles.hmac(t)).slice(0, 32) } };
    } else champs = { d: { stringValue: '' }, iv: { stringValue: '' }, h: { stringValue: 'x' } };
    champs.maj = { integerValue: String(Date.now()) };
    writes.push({ update: { name: `${RACINE}/coffres/${cles.coffre}/elements/${id}`, fields: champs } });
  }
  const r = await fetch(`${API}${RACINE}:commit?key=${CLE_API}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ writes }) });
  if (!r.ok) throw new Error('enregistrement impossible (' + r.status + ')');
  for (const [cle, o] of liste) {
    if (enCours && !enCours.avant.has(cle)) enCours.avant.set(cle, els.get(cle) ?? null);
    o ? els.set(cle, o) : els.delete(cle);
  }
}

// « Annuler la dernière manipulation » : chaque action garde l'état d'avant de ce qu'elle change (jusqu'à la fermeture de la page).
const historique = []; let enCours = null;
async function operation(libelle, faire, muet = false) {
  if (enCours) return faire();          // déjà dans une action plus grande
  enCours = { libelle, avant: new Map() };
  try { return await faire(); } finally {
    const o = enCours; enCours = null;
    if (o.avant.size) { historique.push(o); if (historique.length > 20) historique.shift(); $('annuler-action').hidden = false; if (!muet) toast(libelle, true); }
  }
}
async function annulerDerniere() {
  const o = historique.at(-1); if (!o) return;
  const l = [...o.avant].filter(([cle, a]) => a || cle === CHOIX).map(([cle, a]) => {
    if (cle !== CHOIX) return [cle, cle.startsWith('f:') ? { ...a, modifieLe: Date.now() } : a];
    const ici = els.get(CHOIX), valeurs = { ...ici.valeurs };      // chaque réglage revient avec une date neuve, sinon le téléphone garderait le sien
    for (const k of Object.keys(valeurs)) { const v = a?.valeurs?.[k]?.v || ''; if (v !== (valeurs[k].v || '')) valeurs[k] = { v, q: Date.now() }; }
    return [cle, { ...ici, valeurs }];
  });
  await sauver(l); historique.pop(); $('annuler-action').hidden = !historique.length;
  tout(); toast('Annulé : ' + o.libelle);
}

async function charger() {
  $('etat').textContent = 'Chargement…';
  const docs = await lister();
  els.clear();
  await Promise.all(docs.filter(d => d.h !== 'x').map(async d => {
    try {
      const o = JSON.parse(await cles.dechiffrer(d.d, d.iv));
      const p = { fiche: 'f', bouton: 'b', jour: 'j', meta: 'm' }[o.t];
      if (p) els.set(p + ':' + o.u, o);
    } catch { /* élément d'une autre phrase : ignoré */ }
  }));
  $('etat').textContent = 'À jour à ' + new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
}

// ---------- Données ----------
const meta = () => els.get('m:tiroirs');
const tiroir = code => {
  const t = meta()?.tiroirs.find(x => x.code === code);
  // Humeur et école de 1 à 5 : retirées, même si le téléphone n'est pas encore à jour.
  if (t && code === 'DOSSIER' && !t.champs.some(x => x.cle === 'moyen')) {      // téléphone pas encore à jour
    const i = t.champs.findIndex(x => x.cle === 'relance') + 1;
    return { ...t, nom: nomMenu(t), champs: [...t.champs.slice(0, i), { cle: 'moyen', libelle: 'Relancer par', type: 'TEXTE', onglet: 'Suivi' }, ...t.champs.slice(i)] };
  }
  if (t && code === 'ABONNEMENT' && !t.champs.some(x => x.cle === 'client')) {   // téléphone pas encore à jour
    const i = t.champs.findIndex(x => x.cle === 'numero') + 1, tel = t.champs.find(x => x.cle === 'telephone'), plus = (cle, libelle) => ({ cle, libelle, type: 'TEXTE', onglet: t.champs[0].onglet });
    const reste = t.champs.filter(x => x !== tel);
    return { ...t, nom: nomMenu(t), principaux: ['titulaire', 'numero', 'client', 'telephone', 'mail', 'prix', 'engagement'],
      champs: [...reste.slice(0, i), plus('client', 'N° client'), tel || plus('telephone', 'Téléphone service client'), plus('mail', 'Mail'), ...reste.slice(i)] };
  }
  return t ? (code === 'PORTRAIT' ? { ...t, champs: t.champs.filter(x => !['humeur', 'ecole'].includes(x.cle)) } : { ...t, nom: nomMenu(t) }) : tiroirVide(code);
};
// Noms et couleurs choisis, partagés avec le téléphone (data/Choix.kt) : le plus récent l'emporte.
const CHOIX = 'm:reglages';
const choix = cle => els.get(CHOIX)?.valeurs?.[cle]?.v || '';
const teinteOk = v => /^#[0-9a-f]{6}$/i.test(v || '') ? v : '';
const couleurChoisie = cle => teinteOk(choix(cle));
const nomMenu = b => choix('n:' + b.code) || b.nom;
async function poserChoix(l) {           // { cle: valeur } ; valeur vide = réglage d'origine
  if (!Object.keys(l).length) return;
  const avant = els.get(CHOIX) || { t: 'meta', u: 'reglages' }, valeurs = { ...avant.valeurs };
  for (const [k, v] of Object.entries(l)) valeurs[k] = { v, q: Date.now() };
  await sauver([[CHOIX, { ...avant, valeurs }]]);
}
// Espace du magasin (bloc Yves Rocher) : mêmes champs et mêmes écrans que le perso (data/Tiroirs.kt).
const MAGASIN = 'Yves Rocher';
const modele = code => ({ YR_DOSSIER: 'DOSSIER', YR_TACHE: 'TACHE', YR_APPELS: 'APPELS' }[code] || code);
const duMagasin = code => modele(code) !== code;
const nomEspace = t => t.nom + (duMagasin(t.code) ? ' · ' + MAGASIN : '');
const jumelle = code => blocs().some(b => b.boutons.some(x => x.code === 'YR_DOSSIER') || b.code === 'YR_DOSSIER')
  ? { DOSSIER: 'YR_DOSSIER', TACHE: 'YR_TACHE', YR_DOSSIER: 'DOSSIER', YR_TACHE: 'TACHE' }[code] : null;
const tiroirVide = code => ({ code, nom: code, icone: '📄', couleur: '#60A5FA', champs: [], libelleContenu: 'Notes' });
const toutesFiches = () => [...els.entries()].filter(([k]) => k.startsWith('f:')).map(([, o]) => o);
const fiches = () => toutesFiches().filter(f => f.tiroir !== 'CORBEILLE');
// Corbeille (mêmes règles que data/Corbeille.kt) : la fiche change de tiroir pendant 30 jours ; le téléphone efface ensuite.
const JOURS_CORBEILLE = 30;
const corbeille = () => toutesFiches().filter(f => f.tiroir === 'CORBEILLE').sort((a, b) => b.champs._jete - a.champs._jete);
const dansCorbeille = () => corbeille().filter(f => !f.champs._avec);
async function jeter(l) {
  return operation(l.length === 1 ? `« ${l[0].titre || 'Sans titre'} » supprimée` : `${l.length} fiches supprimées`, async () => {
  const q = Date.now(), un = (f, avec) => ['f:' + f.u, { ...f, tiroir: 'CORBEILLE', modifieLe: q, champs: { ...f.champs, _de: f.tiroir, _jete: String(q), ...(avec ? { _avec: avec } : {}) } }];
  await sauver(l.filter(f => !recue(f)).flatMap(f => [...enfants(f.u).filter(x => !recue(x)).map(x => un(x, f.u)), un(f)]));
  });
}
async function restaurer(f) {
  const toutes = corbeille(), l = new Map();
  const ajouter = x => { l.set(x.u, x); toutes.filter(y => y.champs._avec === x.u).forEach(y => l.set(y.u, y)); };
  ajouter(f);
  const parent = toutes.find(x => x.u === f.parent); if (parent) ajouter(parent);      // une sous-fiche seule ne se verrait pas
  await sauver([...l.values()].map(x => { const { _de, _jete, _avec, ...champs } = x.champs; return ['f:' + x.u, { ...x, tiroir: _de || 'NOTE', champs, modifieLe: Date.now() }]; }));
}
const effacer = l => sauver([...new Set(l.flatMap(f => [f.u, ...toutesFiches().filter(x => x.parent === f.u).map(x => x.u)]))].map(u => ['f:' + u, null]));
const lireDate = v => { if (/^\d{8}$/.test((v || '').trim())) v = masque(v); const m = /(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/.exec(v || '') || /(\d{4})-(\d{2})-(\d{2})/.exec(v || ''); if (!m) return 0; return m[1].length === 4 ? +(m[1] + m[2] + m[3]) : +(m[3] + m[2].padStart(2, '0') + m[1].padStart(2, '0')); };
// Ajoute les barres pendant la frappe : 26052026 → 26/05/2026.
const masque = v => { const c = v.replace(/\D/g, '').slice(0, 8); return [c.slice(0, 2), c.slice(2, 4), c.slice(4)].filter(Boolean).join('/'); };
const afficheDate = v => { const n = String(lireDate(v)); return n.length === 8 ? `${n.slice(6)}/${n.slice(4, 6)}/${n.slice(0, 4)}` : v; };
const enDate = v => { const n = String(lireDate(v)); return n.length === 8 ? new Date(+n.slice(0, 4), +n.slice(4, 6) - 1, +n.slice(6), 12) : null; };
// Partage en famille (réglé sur le téléphone, data/Famille.kt) : une fiche reçue porte son auteur et ne se modifie pas ici.
const recue = f => !!f.champs?._auteur;
const auteur = f => recue(f) ? f.champs._nom || '?' : null;
const partagee = f => (meta()?.partagees || []).includes(f.u);
const pastille = f => recue(f) ? `<span class="pastille">${esc(auteur(f))}</span>` : partagee(f) ? '<span class="pastille moi">Moi</span>' : '';
let filtre = '';                // '' = tous, 'moi', sinon un prénom
const garder = f => !filtre || (filtre === 'moi' ? !recue(f) : auteur(f) === filtre);
const filtreAuteur = l => { const noms = [...new Set(l.map(auteur).filter(Boolean))].sort();
  return noms.length ? `<div class="pilules">${[['', 'Tous'], ['moi', 'Moi'], ...noms.map(n => [n, n])].map(([k, n]) => `<button class="pilule ${filtre === k ? 'on' : ''}" data-filtre="${esc(k)}">${esc(n)}</button>`).join('')}</div>` : ''; };
const archivee = f => !!f.champs?.archive;
const valeur = (x, v) => x.type === 'DATE' ? afficheDate(v) : v;
const frDate = (d = new Date()) => `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
const parDateEchange = (a, b) => (lireDate(b.champs?.date) - lireDate(a.champs?.date)) || String(b.champs?.heure || '').localeCompare(String(a.champs?.heure || '')) || (b.creeLe - a.creeLe);
const enfants = u => fiches().filter(f => f.parent === u).sort((a, b) => a.tiroir === 'ECHANGE' && b.tiroir === 'ECHANGE' ? parDateEchange(a, b) : (a.ordre - b.ordre) || (b.creeLe - a.creeLe));
const OPTIONS = { 'DOSSIER.statut': ['En cours', 'En attente', 'Terminé'], 'DOSSIER.type': ['Abonnement', 'Assurance', 'Garage', 'Réclamation', 'Administration', 'Autre'], 'BUDGET.nature': ['Dépense', 'Rentrée', 'Charge fixe', 'Revenu fixe', "Objectif d'épargne", 'Plafond par mois', 'Argent de poche'],
  'BUDGET.categorie': ['Logement', 'Énergie, eau', 'Internet, téléphone', 'Assurances', 'Crédit', 'Transport, essence', 'Courses', 'Enfants, école', 'Santé', 'Loisirs, resto', 'Abonnements', 'Impôts', 'Épargne', 'Autre', 'Salaire', 'CAF, aides', 'Autre revenu'],
  'BUDGET.frequence': ['Chaque mois', 'Une fois par an'], 'ECHANGE.nature': ['Appel', 'Mail', 'Courrier', 'Rendez-vous', 'SMS'] };
const MOYENS = ['Mail', 'Téléphone', 'Courrier'];
const PIECES = { Abonnement: ['RIB', "Pièce d'identité", 'Justificatif de domicile'], Assurance: ["Pièce d'identité", "Relevé d'information", 'RIB', 'Constat ou déclaration', 'Photos', 'Factures'], Garage: ['Carte grise', 'Devis', 'Facture', 'Photos'], 'Réclamation': ['Contrat ou facture', 'Preuves (photos, captures)', 'Courrier de réclamation'], Administration: ["Pièce d'identité", 'Justificatif de domicile', "Avis d'imposition", 'Livret de famille'] };
const pieces = t => (t || '').split('\n').filter(l => l.trim()).map(l => { const x = l.trim(), ok = x.startsWith('☑'); let nom = x.replace(/^[☑☐]\s*/, ''); const d = /\((\d{2}\/\d{2}\/\d{4})\)$/.exec(nom); nom = nom.replace(/\s*\(\d{2}\/\d{2}\/\d{4}\)$/, ''); return { nom, ok, date: d ? d[1] : '' }; });
const ecrirePieces = l => l.map(p => p.ok ? `☑ ${p.nom}${p.date ? ` (${p.date})` : ''}` : `☐ ${p.nom}`).join('\n');
function ligneEchange(e) {
  const m = e.champs || {};
  let s = '• ' + (m.nature || 'Échange') + (m.numero ? ` n° ${m.numero}` : '') + (m.date ? ` du ${m.date}` : '') + (m.heure ? ` à ${m.heure}` : '') + (m.interlocuteur ? ` avec ${m.interlocuteur}` : '') + (m.duree ? ` (${m.duree})` : '');
  if (e.contenu?.trim()) s += ' : ' + e.contenu.trim();
  if (m.envoye) s += `\n  Envoyé : ${m.envoye}`; if (m.recu) s += `\n  Reçu : ${m.recu}`; if (m.promesse) s += `\n  Promis : ${m.promesse}`;
  return s;
}
function recap(d) {
  const t = tiroir('DOSSIER'), m = d.champs || {}, ch = enfants(d.u).filter(e => e.tiroir === 'ECHANGE').reverse();
  let s = d.titre + t.champs.filter(x => x.cle !== 'pieces' && m[x.cle]).map(x => `\n${x.libelle.split(' (')[0]} : ${m[x.cle]}`).join('');
  if (ch.length) s += `\n\nHistorique (${ch.length} échange(s), dont ${ch.filter(e => (e.champs?.nature || '').toLowerCase() === 'appel').length} appel(s)) :\n\n` + ch.map(ligneEchange).join('\n\n');
  const p = pieces(m.pieces); if (p.length) s += '\n\nPièces :' + p.map(x => `\n- ${x.nom} : ${x.ok ? 'envoyée' + (x.date ? ' le ' + x.date : '') : 'à fournir'}`).join('');
  if (d.contenu?.trim()) s += '\n\nNotes :\n' + d.contenu.trim();
  return s;
}
function courrier(type, d) {
  const m = d.champs || {}, org = m.organisme || d.titre, ch = enfants(d.u).filter(e => e.tiroir === 'ECHANGE').reverse();
  const hist = ch.length ? "\n\nPour rappel, voici l'historique de nos échanges :\n\n" + ch.map(ligneEchange).join('\n') : '';
  const prom = ch.map(e => e.champs?.promesse).filter(Boolean);
  const corps = {
    'Résiliation': `Je vous informe par la présente de ma décision de résilier mon contrat${m.forfait ? ` (${m.forfait})` : ''}${m.reference ? `, référence ${m.reference}` : ''}. Je vous remercie de bien vouloir prendre en compte cette résiliation dans les délais prévus par le contrat et de m'en adresser la confirmation écrite, ainsi que le solde de tout compte.${hist}`,
    'Mise en demeure': `Malgré mes nombreuses démarches, ma demande n'a toujours pas été traitée.${prom.length ? ` Vous vous étiez pourtant engagés à : ${prom.join(' ; ')}.` : ''}${hist}\n\nPar la présente, je vous mets en demeure de régulariser la situation dans un délai de 15 jours à compter de la réception de ce courrier${m.montant ? `, notamment le règlement de ${m.montant} €` : ''}. À défaut, je me réserve le droit de saisir le médiateur ou la juridiction compétente.`,
    'Relance': `Je me permets de revenir vers vous au sujet de ma demande, restée sans réponse à ce jour.${hist}\n\nJe vous remercie de bien vouloir me tenir informé(e) de la suite donnée dans les meilleurs délais.`,
    'Réclamation': `Je souhaite vous faire part de ma réclamation concernant ${m.forfait ? 'mon offre ' + m.forfait : 'mon dossier'}.${hist}\n\n${prom.length ? `Vous vous étiez engagés à : ${prom.join(' ; ')}. Ces engagements n'ont pas été tenus.\n\n` : ''}Je vous demande de bien vouloir traiter ma demande et de m'apporter une réponse écrite.`,
  }[type];
  return `[Prénom Nom]\n[Adresse]\n\n${org}\n${m.adresse || ''}\n\nLe ${frDate()}\n\nObjet : ${type} – ${d.titre}${m.reference ? `\nRéférence : ${m.reference}` : ''}\n${type === 'Mise en demeure' || type === 'Résiliation' ? 'Lettre recommandée avec accusé de réception\n' : ''}\nMadame, Monsieur,\n\n${corps}\n\nJe vous prie d'agréer, Madame, Monsieur, l'expression de mes salutations distinguées.\n\n[Signature]`;
}
const nouvelleFiche = (tiroirCode, parent = '') => {
  const n = { t: 'fiche', u: crypto.randomUUID().replaceAll('-', ''), tiroir: tiroirCode, titre: '', contenu: '', champs: {}, parent, epingle: false, ordre: 0, creeLe: Date.now(), modifieLe: Date.now() };
  if (tiroirCode === 'ECHANGE') n.champs = { nature: 'Appel', date: frDate(), numero: String(enfants(parent).filter(e => e.tiroir === 'ECHANGE' && (e.champs?.nature || '') === 'Appel').length + 1) };
  if (tiroirCode === 'BUDGET') n.champs = { nature: 'Dépense', date: frDate() };
  if (modele(tiroirCode) === 'DOSSIER') n.champs = { statut: 'En cours', ouvert: frDate() };
  return n;
};
// Couleurs froides, claires et lumineuses : les mêmes, dans le même ordre, que sur le téléphone (ui/Theme.kt).
const FROIDES = ['#3B82F6', '#8B78F6', '#14B8A6', '#4AC86E', '#06BEE1', '#6366F1', '#10B981', '#A855F7'];
// Blocs du menu : version 2 choisie par Rachid (mêmes valeurs que Perso.lot12), même si le téléphone n'est pas encore à jour.
const DOUCES = { 'GR:enfants': '#8B78F6', 'GR:demarches': '#14B8A6', 'GR:argent': '#3B82F6', 'GR:maison': '#4AC86E', 'GR:sante': '#06BEE1', 'GR:yvesrocher': '#E16EC8' };
const couleurGroupe = i => FROIDES[i % FROIDES.length];
const teinteGroupe = (t, nom, i) => couleurChoisie(`g:${t.code}/${nom}`) || couleurGroupe(i);
const nomGroupe = v => { const n = (v || '').trim().split(' (')[0]; return n ? n[0].toUpperCase() + n.slice(1) : 'Autres'; };
// Groupes créés avec « + Nouveau groupe » : gardés même vides (clé « v:TIROIR/Groupe », comme sur le téléphone).
const groupesCrees = (t, dans = []) => { const debut = 'v:' + [t.code, ...dans].join('/') + '/';
  return Object.entries(els.get(CHOIX)?.valeurs || {}).filter(([k, x]) => x.v && k.startsWith(debut)).map(([k]) => k.slice(debut.length)).filter(n => !n.includes('/')); };
// Chemin d'une fiche : son groupe, le sous-groupe du modèle s'il y en a un (ex. le meuble), puis `_sous` (« A/B »). Comme Groupes dans ui/Tiroir.kt.
const nomPropre = v => { const n = nomGroupe((v || '').replaceAll('/', '-')); return n === 'Autres' ? '' : n; };
function cheminDe(t, c = {}) {
  if (!t.champGroupe) return [];
  const s = t.champSousGroupe ? nomGroupe(c[t.champSousGroupe]) : 'Autres';
  return [nomGroupe(c[t.champGroupe]), ...(s === 'Autres' ? [] : [s]), ...(c._sous || '').split('/').filter(x => x.trim()).map(nomGroupe)];
}
function avecChemin(t, champs, chemin) {
  const m = { ...champs }; let reste = chemin.slice(1);
  if (nomGroupe(m[t.champGroupe]) !== chemin[0]) m[t.champGroupe] = chemin[0] === 'Autres' ? '' : chemin[0];
  if (t.champSousGroupe) {
    if (!reste.length) m[t.champSousGroupe] = ''; else if (nomGroupe(m[t.champSousGroupe]) !== reste[0]) m[t.champSousGroupe] = reste[0];
    reste = reste.slice(1);
  }
  m._sous = reste.join('/');
  for (const k of [t.champGroupe, t.champSousGroupe, '_sous']) if (k && !m[k]) delete m[k];
  return m;
}
const commencePar = (c, p) => p.every((x, i) => c[i] === x);
const ordreGroupes = (t, dans) => choix('o:' + [t.code, ...dans].join('/')).split('\n').filter(Boolean);
/** Groupes et sous-groupes : { chemin, nom, fiches (en tout), directes, sous, rang, cree }. */
function arbre(t, liste, vides, dans = [], l = liste.map(f => [f, cheminDe(t, f.champs)])) {
  const crees = groupesCrees(t, dans), n0 = dans.length, pleins = new Map();
  l.filter(([, c]) => c.length > n0).forEach(x => pleins.set(x[1][n0], [...(pleins.get(x[1][n0]) || []), x]));
  const premiers = n0 ? [] : t.groupesEnPremier || [], rang = n => { const i = premiers.indexOf(n); return i < 0 ? 99 : i; };
  const noms = [...new Set([...pleins.keys(), ...(vides ? crees : [])])].sort((a, b) => rang(a) - rang(b) || (a === 'Autres') - (b === 'Autres') || (a.toLowerCase() < b.toLowerCase() ? -1 : 1));
  const ordre = ordreGroupes(t, dans), place = n => { const i = ordre.indexOf(n); return i < 0 ? 999 : i; };
  return noms.map((nom, i) => { const chemin = [...dans, nom], ici = pleins.get(nom) || [];      // la couleur suit le rang d'origine
    return { chemin, nom, rang: i, cree: crees.includes(nom), fiches: ici.map(x => x[0]), directes: ici.filter(x => x[1].length === chemin.length).map(x => x[0]), sous: arbre(t, null, vides, chemin, ici) };
  }).sort((a, b) => place(a.nom) - place(b.nom));
}
const aplatir = l => l.flatMap(n => [n, ...aplatir(n.sous)]);
const fichesDu = t => fiches().filter(f => f.tiroir === t.code && !f.parent);
const dedans = (t, chemin) => fichesDu(t).filter(f => !recue(f) && commencePar(cheminDe(t, f.champs), chemin));
const avatar = (f, grand = '') => { const a = f.champs?.avatar;
  return `<span class="avatar ${grand}">${a && /^[A-Za-z0-9+/=]+$/.test(a) ? `<img alt="" src="data:image/jpeg;base64,${a}">` : esc((f.titre || '?')[0])}</span>`; };
// 1re ligne : toujours le titre tapé. 2e ligne : titulaire et numéro, s'ils ne sont pas déjà dans le titre, sinon un résumé.
const nomLigne = (f, t) => (f.titre !== 'Sans titre' && f.titre) || (t.champLigne && f.champs?.[t.champLigne]) || 'Sans titre';
const secondeLigne = (f, t, sur = '') => { const c = f.champs || {}, nom = nomLigne(f, t).toLowerCase();
  return [...new Set([sur, c[t.champLigne], c[t.champCopie]].map(x => (x || '').trim()))].filter(x => x && !nom.includes(x.toLowerCase())).join(' · ') || resume(f, t); };
const tri = (a, b) => (b.epingle - a.epingle) || ((a.ordre || 0) - (b.ordre || 0)) || a.titre.localeCompare(b.titre, 'fr', { sensitivity: 'base' });

const nbNotes = f => { const n = enfants(f.u).filter(e => e.tiroir === 'PORTRAIT').length; return `${n} note${n > 1 ? 's' : ''}`; };

function resume(f, t) {
  const c = f.champs || {};
  if (t.code === 'BUDGET') return [c.montant && euros(nombreFr(c.montant)), c.epargne && `déjà ${c.epargne} €`, c.categorie, c.date && afficheDate(c.date), c.jour && `le ${c.jour} du mois`, c.frequence === 'Une fois par an' && c.frequence, c.payepar].filter(Boolean).join(' · ');
  if (t.code === 'ECHANGE') return [c.interlocuteur, c.duree, (f.contenu || '').split('\n').find(l => l.trim())].filter(Boolean).join(' · ');
  if (modele(t.code) === 'DOSSIER') return [c.organisme, c.etape && 'à faire : ' + c.etape, c.relance && `relancer ${c.moyen ? 'par ' + c.moyen.toLowerCase() + ' ' : ''}le ${afficheDate(c.relance)}`].filter(Boolean).join(' · ');
  const parts = t.champs.filter(x => x.cle !== t.champCopie && x.cle !== t.champGroupe && x.cle !== t.champLigne && c[x.cle])
    .slice(0, 3).map(x => valeur(x, c[x.cle]));
  if (t.code === 'ENFANT') return [afficheDate(c.naissance), nbNotes(f)].filter(Boolean).join(' · ');
  const premiere = (f.contenu || '').split('\n').find(l => l.trim() && !l.includes('|'));
  if (premiere) parts.push(premiere.trim()); else if (c._page) parts.push('✍️ Page manuscrite');
  return parts.join(' · ');
}

// ---------- Affichage ----------
function blocs() {
  const m = meta();
  if (!m) return [{ code: 'JOURNAL', nom: 'Journal du jour', icone: '📅', boutons: [] }];
  if (m.blocs) return m.blocs.map(b => ({ ...b, nom: nomMenu(b), boutons: b.boutons.map(x => ({ ...x, nom: nomMenu(x) })) }));
  // Téléphone pas encore à jour : tous les boutons à la suite.
  return m.accueil.map(a => ({ ...a, boutons: [], icone: { JOURNAL: '📅', APPELS: '📞', BILAN: '📊' }[a.code] || tiroir(a.code).icone }));
}

function rubriques() {
  const m = meta()?.blocs, actif = c => vue.type === 'journal' ? c === 'JOURNAL' : vue.type === 'bilan' ? c === 'BILAN' : vue.code === c;
  const nb = c => ['JOURNAL', 'APPELS', 'BILAN'].includes(modele(c)) ? '' : fiches().filter(f => f.tiroir === c && !f.parent && !archivee(f) && !(modele(c) === 'TACHE' && f.champs?.fait)).length || '';
  const crayon = a => `<button class="crayon" data-menu="${esc(a.code)}" title="Nom et couleur" aria-label="Nom et couleur de ${esc(a.nom)}">✎</button>`;
  const bouton = a => { const c = couleurChoisie('c:' + a.code);
    return `<div class="entree"><button data-code="${esc(a.code)}" class="${actif(a.code) ? 'actif' : ''} ${c ? 'teintee' : ''}" ${c ? `style="--c:${c}"` : ''}><span>${esc(a.icone)}</span><span class="nom">${esc(a.nom)}</span><span class="n">${nb(a.code)}</span></button>${m ? crayon(a) : ''}</div>`; };
  let html = '', seuls = [];
  const vider = () => { if (seuls.length) html += `<div class="seuls">${seuls.join('')}</div>`; seuls = []; };
  const tous = blocs();
  tous.filter(b => !b.boutons.length && !b.groupe).forEach(b => seuls.push(bouton(b)));
  vider();
  for (const b of tous.filter(x => x.boutons.length)) {
    const titre = `<span>${esc(b.icone)}</span><span class="nom">${esc(b.nom)}</span>`;
    html += `<section class="menu" style="--c:${esc(couleurChoisie('c:' + b.code) || DOUCES[b.code] || b.couleur)}"><div class="bande">${b.groupe ? titre : `<button class="tete" data-code="${esc(b.code)}">${titre}<span class="n">Ouvrir ›</span></button>`}${crayon(b)}</div>
      <div class="dedans">${b.boutons.map(bouton).join('')}</div></section>`;
  }
  const n = dansCorbeille().length;
  if (n || vue.type === 'corbeille') html += `<div class="seuls"><div class="entree"><button data-code="CORBEILLE" class="${vue.type === 'corbeille' ? 'actif' : ''}"><span>🗑️</span><span class="nom">Corbeille</span><span class="n">${n || ''}</span></button></div></div>`;
  html += `<div class="seuls"><div class="entree"><button data-code="REGLAGES" class="${vue.type === 'reglages' ? 'actif' : ''}"><span>⚙️</span><span class="nom">Réglages</span><span class="n"></span></button></div></div>`;
  $('rubriques').innerHTML = html; majCloche();
}

// ---------- Réglages ----------
let bilanImport = '';
function afficherReglages() {
  const bloc = (titre, html) => `<section class="reglages"><h3>${titre}</h3>${html}</section>`;
  $('liste').innerHTML = `<div class="titre-liste"><h2>⚙️ Réglages</h2></div>` +
    bloc('Importer un fichier (.json)', `<label class="bouton">Choisir le fichier<input type="file" id="import" accept=".json,application/json" hidden></label>
      <p class="note-info" id="import-etat">${esc(bilanImport)}</p>
      <p class="note-info"><strong>Budget de Foyer Mazouz</strong> : dans Foyer Mazouz, Score › « Télécharger une sauvegarde de tout », puis choisis ce fichier ici. Seul le budget est lu.</p>
      <p class="note-info">Marche aussi avec les fichiers d'import et les sauvegardes d'Appli Rappel. Ce qui est déjà là n'est pas ajouté une deuxième fois. Supprime ensuite le fichier de ce PC.</p>`) +
    bloc('Sauvegarde', `<button id="sauvegarder">Faire une sauvegarde</button><p class="note-info">Un fichier avec tes fiches et ton journal, sans les photos ni les PDF. Il se relit ici ou sur le téléphone. Il contient tes papiers en clair : ne le partage pas.</p>`) +
    bloc('Synchronisation', `<button class="second" id="actualiser">Actualiser maintenant</button><p class="note-info">Cette page relit tout seule les données toutes les 5 minutes.</p>`) +
    bloc('Corbeille', `<button class="second" data-code="CORBEILLE" data-aller>Ouvrir la corbeille (${dansCorbeille().length})</button>`) +
    bloc('Ce PC', `<button class="second" id="fermer">Verrouiller et oublier la phrase sur ce PC</button>`) +
    bloc('Noms et couleurs', `<p class="note-info">Le ✎ à côté de chaque menu, et le ⋮ de chaque groupe.</p>`) +
    bloc('Sur le téléphone seulement', `<p class="note-info">Choix de l'agenda Google, rappel du soir et notifications, empreinte, notes après un appel, partage en famille, ordre et boutons de l'accueil, phrase secrète, et « Nettoyer les doublons » (il réunit aussi les photos).</p>`);
}
async function importerFichier(fichier) {
  const etat = m => { bilanImport = m; if ($('import-etat')) $('import-etat').textContent = m; };
  etat('Import en cours…');
  try {
    let racine; try { racine = JSON.parse((await fichier.text()).replace(/^\uFEFF/, '')); } catch { throw new Error('ce fichier n\'est pas un .json lisible'); }
    await charger();                     // l'état le plus récent, téléphone compris
    if (!meta()) throw new Error('synchronise d\'abord le téléphone (Réglages › Version PC)');
    const r = await importer(racine, els, new Set(meta().tiroirs.map(t => t.code)));
    if (r.ecritures.length) await ecrire(r.ecritures);
    bilanImport = '✓ ' + r.message + await relierContrats();
  } catch (err) { bilanImport = 'Import impossible : ' + err.message + '. Tu peux recommencer sans créer de doublons.'; }
  rubriques(); if (vue.type === 'reglages') afficherReglages(); else toast(bilanImport);
}
function telechargerSauvegarde() {
  const s = sauvegarde(els), a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(s, null, 2)], { type: 'application/json' }));
  a.download = `appli-rappel-${aujourdhui()}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  toast(`Sauvegarde : ${s.fiches.length} fiches`);
}

function afficherCorbeille() {
  const l = dansCorbeille(), reste = f => Math.max(0, JOURS_CORBEILLE - Math.floor((Date.now() - f.champs._jete) / 86400000));
  $('liste').innerHTML = `<div class="titre-liste"><h2>🗑️ Corbeille</h2>${l.length ? '<button class="second" id="vider-corbeille">Vider</button>' : ''}</div>
    <p class="note-info">${l.length ? `Une fiche supprimée reste ici ${JOURS_CORBEILLE} jours, puis s'efface toute seule.` : 'La corbeille est vide.'}</p>` +
    l.map(f => { const t = tiroir(f.champs._de); return `<div class="carte"><div class="ligne"><div class="txt"><div class="t">${esc(nomLigne(f, t))}</div><div class="det">${esc(t.icone)} ${esc(nomEspace(t))} · encore ${reste(f)} j</div></div>
      <button class="second" data-restaurer="${esc(f.u)}">Restaurer</button><button class="second" data-effacer="${esc(f.u)}" title="Effacer pour de bon">Effacer</button></div></div>`; }).join('');
}

// ---------- Budget (mêmes calculs que data/Budget.kt, repris de Foyer Mazouz) ----------
const euros = n => n.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
const nombreFr = s => parseFloat(String(s || '').replace(/[^\d,.\-]/g, '').replace(',', '.')) || 0;
let moisBudget = null, detailBudget = false;
const moisDe = v => Math.floor(lireDate(v) / 100);          // AAAAMM, 0 sans date
const moisVu = () => moisBudget ??= +frDate().slice(6) * 100 + +frDate().slice(3, 5);
const duMois = f => !['Dépense', 'Rentrée', 'Argent de poche'].includes(f.champs?.nature) || !moisDe(f.champs.date) || moisDe(f.champs.date) === moisVu();
function bilanBudget(l) {
  const ym = moisVu(), par = {}; let rev = 0, ch = 0, dep = 0;
  const cs = l.map(f => f.champs || {}).filter(c => !c.budget || c.budget === 'Foyer'), cat = (c, n) => { const k = c.categorie || 'Autre'; par[k] = (par[k] || 0) + n; };
  cs.forEach(c => { const n = nombreFr(c.montant), an = c.frequence === 'Une fois par an';
    if (c.nature === 'Charge fixe') { const x = an ? n / 12 : n; ch += x; cat(c, x); }
    else if (c.nature === 'Revenu fixe') { if (!an || +c.mois === ym % 100) rev += n; }
    else if (moisDe(c.date) === ym) { if (c.nature === 'Dépense') { dep += n; cat(c, n); } else if (c.nature === 'Rentrée') rev += n; } });
  const plafond = Object.fromEntries(cs.filter(c => c.nature === 'Plafond par mois').map(c => [c.categorie, nombreFr(c.montant)]));
  const ligne = (a, n, gras) => `<div class="b-ligne ${gras ? 'gras' : ''}"><span>${esc(a)}</span><span>${euros(n)}</span></div>`;
  return `<section class="bilan-budget"><div class="jour-nav"><button class="second" data-mois-budget="-1" aria-label="Mois précédent">‹</button><strong>${esc(new Date(Math.floor(ym / 100), ym % 100 - 1, 15).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' }))}</strong><button class="second" data-mois-budget="1" aria-label="Mois suivant">›</button></div>
    ${ligne('Revenus', rev)}${ligne('Charges fixes', ch)}${ligne('Dépenses', dep)}${ligne('Reste', rev - ch - dep, true)}
    ${Object.keys(par).length ? `<button class="lien" id="detail-budget" aria-expanded="${detailBudget}">${detailBudget ? '⌄' : '›'} Où part l'argent</button>` : ''}
    ${detailBudget ? Object.entries(par).sort((a, b) => b[1] - a[1]).map(([k, n]) => ligne(k + (plafond[k] ? ` (plafond ${euros(plafond[k])}${n > plafond[k] ? ', dépassé' : ''})` : ''), n, plafond[k] && n > plafond[k])).join('') : ''}</section>`;
}

// Page blanche écrite sur le téléphone (page.js) : la toile se remplit une fois affichée, par l'observateur plus bas.
const pageHtml = f => `<canvas class="page" data-page="${esc(f.u)}" role="img" aria-label="${esc('Page : ' + (f.contenu?.trim() || f.titre))}"></canvas>`;
new MutationObserver(() => document.querySelectorAll('canvas[data-page]:not([data-vue])').forEach(async e => {
  e.dataset.vue = '1';
  try { await dessinerPage(e, els.get('f:' + e.dataset.page).champs._page); }
  catch { e.outerHTML = '<p class="note-info">Cette page n\'a pas pu être affichée : mets ton navigateur à jour, ou ouvre-la sur le téléphone.</p>'; }
})).observe(document.body, { childList: true, subtree: true });

function details(f, t) {
  const c = f.champs || {};
  return `<div class="details">${t.champs.filter(x => c[x.cle] && x.cle !== t.champGroupe && x.cle !== t.champSousGroupe).map(x =>
    `<div class="champ"><span class="l">${esc(x.libelle.split(' (')[0])}</span><span class="v">${esc(valeur(x, c[x.cle]))}</span>
     <button class="copie" data-copie="${esc(valeur(x, c[x.cle]))}" title="Copier" aria-label="Copier ${esc(x.libelle)}">⧉</button></div>`).join('')}
    ${c._page ? pageHtml(f) : f.contenu?.trim() ? contenuHtml(f.contenu) : ''}${f.photos?.length ? `<p class="note-info">📷 ${f.photos.length} photo(s) ou fichier(s)</p>` : ''}<button class="lien" data-u="${esc(f.u)}">Ouvrir la fiche ›</button></div>`;
}

// Une fiche = une carte blanche : flèche à gauche pour déplier, titre en gras, une ligne utile, Copier à droite.
function ligneHtml(f, t, sur = '') {
  const c = f.champs || {}, nom = nomLigne(f, t), val = t.champCopie ? c[t.champCopie] : '', ouvert = deplies.has(f.u);
  const seconde = secondeLigne(f, t, sur);
  const coche = modele(t.code) === 'TACHE' ? `<input type="checkbox" class="coche" data-cocher="${esc(f.u)}" ${c.fait ? 'checked' : ''} ${recue(f) ? 'disabled' : ''} aria-label="Fait : ${esc(nom)}">` : '';
  const teinte = teinteOk(c.teinte);
  const mienne = !recue(f), nomArch = archivee(f) ? 'Désarchiver' : 'Archiver';
  return `<div data-f="${esc(f.u)}" class="carte ${choisie === f.u ? 'actif' : ''} ${teinte ? 'teintee' : ''}" ${teinte ? `style="--c:${teinte}"` : ''}><div class="ligne ${modele(t.code) === 'TACHE' && c.fait ? 'faite' : ''}" data-u="${esc(f.u)}" ${mienne && !['ECHANGE', 'PORTRAIT'].includes(t.code) ? 'draggable="true"' : ''}>
    <button class="fleche" data-deplier="${esc(f.u)}" aria-expanded="${ouvert}" aria-label="${ouvert ? 'Replier' : 'Déplier'} ${esc(nom)}">${ouvert ? '⌄' : '›'}</button>${coche}${t.code === 'ENFANT' ? avatar(f) : ''}
    <div class="txt"><div class="t">${esc(nom)}</div>${seconde ? `<div class="det">${esc(seconde)}</div>` : ''}</div>${pastille(f)}
    ${val ? `<button class="copie" data-copie="${esc(val)}" title="Copier" aria-label="Copier ${esc(nom)}">⧉</button>` : ''}
    ${mienne ? `${modele(t.code) === 'TACHE' && !archivee(f) ? '' : `<button class="copie petit" data-archiver="${esc(f.u)}" title="${nomArch}" aria-label="${nomArch} ${esc(nom)}">${archivee(f) ? '📤' : '🗄️'}</button>`}<button class="copie petit" data-menu-fiche="${esc(f.u)}" title="Menu : supprimer, ranger…" aria-label="Menu de ${esc(nom)}">⋮</button>` : ''}</div>${ouvert ? details(f, t) : ''}</div>`;
}

const ongletsArchives = (n, a, noms = ['En cours', 'Archives']) => `<div class="deux-onglets">
  <button data-archives="0" class="${archives ? '' : 'actif'}">${noms[0]} (${n})</button><button data-archives="1" class="${archives ? 'actif' : ''}">${noms[1]} (${a})</button></div>`;

function blocGroupe(t, n, couleur) {
  const cle = n.chemin.join('/'), ferme = replies(t.code).includes(cle);
  const dansBloc = () => n.sous.map(s =>
    // Un meuble (ou autre sous-groupe du modèle) avec une seule fiche : son nom passe en 2e ligne, sans bloc.
    t.champSousGroupe && s.chemin.length === 2 && s.fiches.length === 1 && !s.sous.length && !s.cree ? ligneHtml(s.fiches[0], t, s.nom)
      : blocGroupe(t, s, couleurChoisie(`g:${t.code}/${s.chemin.join('/')}`) || couleur)).join('') + n.directes.map(f => ligneHtml(f, t)).join('') +
    (n.fiches.length || n.sous.length ? '' : '<p class="note-info">Vide pour l\'instant : « + Fiche » pour en ajouter une.</p>') +
    (archives ? '' : '<button class="lien sous-groupe" data-sous-groupe>+ Sous-groupe</button>');
  return `<section class="groupe ${n.chemin.length > 1 ? 'sous' : ''}" data-chemin="${esc(JSON.stringify(n.chemin))}" style="--c:${couleur}"><div class="bande" draggable="true">
    <div class="tete" role="button" tabindex="0" data-groupe="${esc(cle)}" aria-expanded="${!ferme}"><span class="f">${ferme ? '›' : '⌄'}</span><span class="nom">${esc(n.nom)}</span><span class="n">${n.fiches.length}</span></div>
    <button class="crayon" data-menu-groupe title="Menu du groupe : supprimer, nom, couleur, sous-groupe…" aria-label="Menu du groupe ${esc(n.nom)}">⋮</button>${archives ? '' : `<button class="plus-fiche" data-ajout>+ Fiche</button>`}</div>
    ${ferme ? '' : `<div class="dedans">${dansBloc()}</div>`}</section>`;
}
// Groupes repliés : retenus sur ce PC ; au départ, tout est replié dans les longues listes (comme sur le téléphone).
function replies(code) {
  const m = memoire('replies', {});
  if (m[code]) return m[code];
  const t = tiroir(code), l = fiches().filter(f => f.tiroir === code && !f.parent && !archivee(f));
  return l.length > 8 && t.champGroupe ? arbre(t, l, false).map(n => n.nom).filter(n => n !== (t.groupesEnPremier || [])[0]) : [];
}

function afficherListe() {
  const q = $('cherche').value.trim().toLowerCase();
  if (vue.type === 'reglages' && !q) { afficherReglages(); return; }
  if (!meta()) {
    $('liste').innerHTML = `<p class="vide">Rien encore ici. Sur le téléphone : Réglages › Version PC › Synchroniser maintenant.</p>`;
    return;
  }
  if (q) {
    const texte = f => (f.titre + ' ' + f.contenu + ' ' + Object.entries(f.champs || {}).filter(([k]) => k !== 'avatar' && k !== '_page' && k !== 'teinte' && k !== 'contrat' && !k.startsWith('evt') && k !== '_auteur').map(([, v]) => v).join(' ')).toLowerCase();
    const r = fiches().filter(f => texte(f).includes(q)).sort(tri).slice(0, 200);
    $('liste').innerHTML = `<div class="titre-liste"><h2>${r.length} résultat${r.length > 1 ? 's' : ''}</h2></div>` +
      (r.map(f => { const t = tiroir(f.tiroir); return ligneHtml(f, t, t.icone + ' ' + nomEspace(t) + (archivee(f) ? ' · archivée' : '')); }).join('') || '<p class="vide">Rien trouvé.</p>');
    return;
  }
  if (vue.type === 'journal') { afficherJournal(); return; }
  if (vue.type === 'bilan') { afficherBilan(); return; }
  if (vue.type === 'corbeille') { afficherCorbeille(); return; }
  if (modele(vue.code) === 'APPELS') {
    const mag = duMagasin(vue.code), ici = f => { const p = els.get('f:' + f.parent); return p ? duMagasin(p.tiroir) === mag : !mag; };
    const te = tiroir('ECHANGE'), l = fiches().filter(f => f.tiroir === 'ECHANGE' && ici(f) && (f.champs?.nature || '').toLowerCase() === 'appel').sort(parDateEchange);
    $('liste').innerHTML = `<div class="titre-liste"><h2>📞 ${esc(nomMenu({ code: vue.code, nom: "Carnet d'appels" }))}${mag ? ' · ' + MAGASIN : ''}</h2></div><p class="note-info">${l.length} appel(s) noté(s) dans ${mag ? 'les dossiers ' + MAGASIN : 'tes dossiers'}.</p>` +
      (l.map(f => ligneHtml(f, te, els.get('f:' + f.parent)?.titre || '')).join('') || '<p class="vide">Aucun appel noté pour l\'instant.</p>');
    return;
  }
  const t = tiroir(vue.code), tache = modele(t.code) === 'TACHE';
  const brutes = fiches().filter(f => f.tiroir === t.code && !f.parent);
  if (filtre && filtre !== 'moi' && !brutes.some(f => auteur(f) === filtre)) filtre = '';
  const toutes = brutes.filter(garder).sort(tache
    ? (a, b) => ((a.ordre || 0) - (b.ordre || 0)) || ((lireDate(a.champs?.echeance) || 99999999) - (lireDate(b.champs?.echeance) || 99999999)) || tri(a, b)
    : tri);
  const rangee = f => archivee(f) || (tache && !!f.champs?.fait);
  const enCours = toutes.filter(f => rangee(f) === archives), liste = t.code === 'BUDGET' && !archives ? enCours.filter(duMois) : enCours, nArch = toutes.filter(rangee).length;
  let html = `<div class="titre-liste"><h2>${esc(t.icone)} ${esc(nomEspace(t))}</h2><button id="nouvelle">+ Ajouter</button></div>` +
    ongletsArchives(toutes.length - nArch, nArch, tache ? ['À faire', 'Faites'] : undefined) + filtreAuteur(brutes);
  if (t.code === 'BUDGET' && !archives) html += bilanBudget(enCours) + aRelierHtml();
  if (t.code === 'ECOLE' && !archives) html += calendrierEcole(liste);
  const groupes = t.champGroupe ? arbre(t, liste, !archives && !filtre) : [];
  if (!liste.length && !groupes.length) html += `<p class="vide">${archives ? (tache ? 'Aucune tâche faite.' : 'Aucune fiche archivée. Le bouton 🗄️ au bout de chaque fiche l\'archive.') : tache ? 'Rien à faire. 🎉' : 'Aucune fiche pour l\'instant.'}</p>`;
  else if (!groupes.length || (groupes.length === 1 && groupes[0].nom === 'Autres' && !groupes[0].sous.length)) html += `<div>${liste.map(f => ligneHtml(f, t)).join('')}</div>`;
  else html += `<div>${groupes.map(n => blocGroupe(t, n, teinteGroupe(t, n.nom, n.rang))).join('')}</div>`;
  if (t.champGroupe && !archives) html += '<button class="second" id="nouveau-groupe">+ Nouveau groupe</button>';
  $('liste').innerHTML = html;
}

// ---------- Calendrier de l'école ----------
function periode(f) {
  const c = f.champs || {}, debut = enDate(c.debut), vac = /vacance/i.test(c.type || ''), notee = enDate(c.fin);
  if (!debut) return null;
  let fin = notee || (vac && debut.getMonth() === 6 ? new Date(debut.getFullYear(), 7, 31, 12) : debut);
  if (vac && notee && notee > debut) { fin = new Date(notee); fin.setDate(fin.getDate() - 1); }   // la fin notée est le jour de reprise
  return { f, debut, fin, vac };
}
function calendrierEcole(l) {
  const m = moisEcole || new Date(new Date().getFullYear(), new Date().getMonth(), 1, 12);
  const ps = l.map(periode).filter(Boolean), nb = new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate();
  const ferme = memoire('calendrier-ferme', false), titre = m.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
  const jours = [...Array(nb)].map((_, i) => { const d = new Date(m.getFullYear(), m.getMonth(), i + 1, 12), ici = ps.filter(p => d >= p.debut && d <= p.fin);
    return `<span class="${ici.some(p => p.vac) ? 'vac' : ''} ${ici.some(p => !p.vac) ? 'date' : ''} ${d.toDateString() === new Date().toDateString() ? 'auj' : ''}" title="${esc(ici.map(p => p.f.titre).join(', '))}">${i + 1}</span>`; }).join('');
  const premier = new Date(m), dernier = new Date(m.getFullYear(), m.getMonth(), nb, 12);
  return `<div class="calendrier"><div class="cal-tete"><button class="fleche" data-cal="replier" aria-label="${ferme ? 'Afficher' : 'Masquer'} le calendrier">${ferme ? '›' : '⌄'}</button>
    <strong>${esc(titre[0].toUpperCase() + titre.slice(1))}</strong><button class="second" data-cal="-1" aria-label="Mois précédent">‹</button><button class="second" data-cal="1" aria-label="Mois suivant">›</button></div>
    ${ferme ? '' : `<div class="cal-jours">${['L', 'M', 'M', 'J', 'V', 'S', 'D'].map(j => `<b>${j}</b>`).join('')}${'<i></i>'.repeat((premier.getDay() + 6) % 7)}${jours}</div>
    ${ps.filter(p => p.fin >= premier && p.debut <= dernier).sort((a, b) => a.debut - b.debut).map(p => `<div class="note-info">${p.vac ? '🟦' : '•'} ${esc(p.f.titre)} : ${p.debut.getTime() === p.fin.getTime() ? frDate(p.debut) : `du ${frDate(p.debut)} au ${frDate(p.fin)}`}</div>`).join('')}`}</div>`;
}

// ---------- Bilan de la semaine (mêmes règles que ui/Bilan.kt) ----------
function afficherBilan() {
  if (!lundi) { lundi = new Date(); lundi.setHours(12, 0, 0, 0); lundi.setDate(lundi.getDate() - (lundi.getDay() + 6) % 7); }
  const plus = n => { const d = new Date(lundi); d.setDate(d.getDate() + n); return d; };
  const num = d => d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
  const dans = (n, a, b) => n >= num(plus(a)) && n <= num(plus(b));
  const court = d => d.toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' });
  const jours = [...els].filter(([k]) => k.startsWith('j:')).map(([, o]) => o).filter(j => dans(lireDate(j.date), 0, 6) && (j.libelles || j.note)).sort((a, b) => a.date < b.date ? -1 : 1);
  const toutes = fiches();
  const faites = toutes.filter(f => modele(f.tiroir) === 'TACHE' && dans(lireDate(f.champs?.fait), 0, 6));
  const ajoutees = toutes.filter(f => modele(f.tiroir) !== 'TACHE' && dans(num(new Date(f.creeLe)), 0, 6)).sort((a, b) => b.creeLe - a.creeLe);
  const cle = f => { const c = tiroir(f.tiroir).champDate; return c ? lireDate(f.champs?.[c]) : 0; };
  const prochaine = toutes.filter(f => !archivee(f) && !(modele(f.tiroir) === 'TACHE' && f.champs?.fait) && dans(cle(f), 7, 13)).sort((a, b) => cle(a) - cle(b));
  const lignes = l => l.map(f => ligneHtml(f, tiroir(f.tiroir))).join('') || '<p class="note-info">Rien.</p>';
  const bloc = (i, nom, n, html) => `<section class="groupe" style="--c:${couleurGroupe(i)}"><div class="bande"><span class="tete"><span class="nom">${nom}</span><span class="n">${n}</span></span></div><div class="dedans">${html}</div></section>`;
  $('liste').innerHTML = `<div class="titre-liste"><h2>📊 Bilan de la semaine</h2></div>
    <div class="jour-nav"><button class="second" data-semaine="-7" aria-label="Semaine précédente">‹</button><strong>Du ${court(lundi)} au ${court(plus(6))}</strong><button class="second" data-semaine="7" aria-label="Semaine suivante">›</button></div>` +
    bloc(0, 'Mon journal', jours.length, jours.map(j => `<div class="carte jour"><strong>${esc(court(new Date(j.date + 'T12:00')))}</strong> ${esc((j.libelles || '').split('|').filter(Boolean).join(', '))}${j.note ? `<div class="det">${esc(j.note)}</div>` : ''}</div>`).join('') || '<p class="note-info">Aucune journée notée.</p>') +
    bloc(1, 'Fait cette semaine', faites.length, lignes(faites)) + bloc(2, 'Noté cette semaine', ajoutees.length, lignes(ajoutees.slice(0, 5))) + bloc(3, 'La semaine prochaine', prochaine.length, lignes(prochaine));
}

function tableau(lignes) {
  const cel = v => { const s = v.trim(); const cl = /^\+\s?\d/.test(s) ? 'plus' : /^[-−]\s?\d/.test(s) ? 'moins' : ''; return `<td class="${cl}">${esc(s)}</td>`; };
  return `<div class="tableau"><table>${lignes.map(l => `<tr>${l.replace(/^\||\|$/g, '').split('|').map(cel).join('')}</tr>`).join('')}</table></div>`;
}

function contenuHtml(txt) {
  const out = []; let bloc = [], tab = [];
  const vider = () => { if (bloc.length) out.push(`<div>${esc(bloc.join('\n'))}</div>`); if (tab.length) out.push(tableau(tab)); bloc = []; tab = []; };
  for (const l of txt.split('\n')) {
    if (l.includes('|')) { if (bloc.length) { out.push(`<div>${esc(bloc.join('\n'))}</div>`); bloc = []; } tab.push(l); }
    else { if (tab.length) { out.push(tableau(tab)); tab = []; } bloc.push(l); }
  }
  vider();
  return `<div class="contenu">${out.join('')}</div>`;
}

// ---------- Budget et fiches contrat (contrats.js) ----------
const montantBudget = b => { const c = b.champs || {}; return [c.montant && euros(nombreFr(c.montant)), c.frequence?.toLowerCase(), c.jour && `le ${c.jour}`].filter(Boolean).join(' · '); };
const numerosContrat = f => { const c = f.champs || {}; return [c.operateur, c.titulaire, c.numero].filter(Boolean).join(' · '); };
const carteLien = (haut, titre, bas, attribut) => `<button class="lien-fiche" ${attribut}><span class="note-info">${haut}</span><strong>${esc(titre)} ›</strong>${bas ? `<span class="note-info">${esc(bas)}</span>` : ''}</button>`;
function aRelierHtml() {
  const l = plan(fiches()).filter(x => x.aRelier);
  return l.length ? `<details class="a-relier"><summary>${l.length} ligne(s) : choisir la fiche contrat</summary>${l.map(x => `<button class="lien" data-u="${esc(x.budget.u)}">${esc(x.budget.titre)} ›</button>`).join('')}</details>` : '';
}
function liensHtml(f) {
  const lignes = lignesDe(f, fiches()).map(b => carteLien('💶 Dans le Budget', b.titre, montantBudget(b), `data-u="${esc(b.u)}"`)).join('');
  if (!concerne(f)) return lignes;
  const x = contratDe(f, fiches()), c = x?.champs || {}, liste = contrats(fiches()).sort(tri);
  const choisir = `<select id="relier" aria-label="Relier à une fiche contrat"><option value="">${x ? 'Changer de fiche…' : 'Choisir une fiche…'}</option>${liste.map(a => `<option value="${esc(a.u)}">${esc([a.titre, numerosContrat(a)].filter(Boolean).join(' · '))}</option>`).join('')}${x ? `<option value="${AUCUN}">Ne plus relier (les deux fiches restent)</option>` : ''}</select>`;
  if (x) return carteLien('📱 Fiche contrat', x.titre, [c.numero, c.client && 'client ' + c.client, c.telephone].filter(Boolean).join(' · ') || 'Téléphone, mail, n° de contrat, n° client : à compléter', `data-u="${esc(x.u)}"`) + choisir;
  const p = plan(fiches()).find(l => l.budget.u === f.u), ps = p?.aRelier ? p.propositions.slice(0, 6) : [];
  return (ps.length ? `<p class="note-info">C'est peut-être l'une de ces fiches :</p>${ps.map(a => carteLien('📱 Relier à', a.titre, numerosContrat(a), `data-relier="${esc(a.u)}"`)).join('')}` : '') +
    `<div class="boutons"><button class="second" id="creer-contrat">+ Créer la fiche contrat</button>${choisir}</div>`;
}
async function relier(f, u) { await sauver([['f:' + f.u, { ...f, champs: { ...f.champs, contrat: u }, modifieLe: Date.now() }]]); toast(u === AUCUN ? 'Lien retiré' : 'Fiches reliées'); afficherSans(); }
// Relie et crée ce qui est sûr, après chaque lecture ou import. Sans réseau, ce sera pour la prochaine fois.
async function relierContrats() {
  if (!meta()?.tiroirs.some(t => t.code === 'BUDGET')) return '';
  try {
    const r = await completer(fiches(), els); if (r.ecritures.length) await ecrire(r.ecritures);
    return (r.creees + r.reliees ? ` Fiches contrat : ${r.creees} créées, ${r.reliees} reliées.` : '') + (r.choix ? ` ${r.choix} ligne(s) du Budget à relier toi-même.` : '');
  } catch { return ''; }
}

function afficherDetail() {
  const d = $('detail');
  const f = choisie && els.get('f:' + choisie);
  if (!f || f.tiroir === 'CORBEILLE') { d.innerHTML = vue.type !== 'tiroir' ? '' : '<p class="vide">Choisis une fiche à gauche.</p>'; return; }
  const t = tiroir(f.tiroir);
  if (edition) { d.innerHTML = formulaire(f, t); return; }
  const c = f.champs || {};
  const notes = t.libelleContenu === 'Notes' ? 'Notes & photos' : t.libelleContenu;
  const ongs = [...new Set(t.champs.filter(x => c[x.cle]).map(x => x.onglet))];
  if ((f.contenu?.trim() || c._page) && !ongs.includes(notes)) ongs.push(notes);
  if (!ongs.includes(onglet)) onglet = ongs[0];
  const filles = meta().tiroirs.filter(x => x.enfantDe === modele(t.code));
  const parent = f.parent && els.get('f:' + f.parent);
  let html = `<div class="fiche">${parent ? `<a href="#" data-u="${esc(parent.u)}" class="retour-parent">‹ ${esc(parent.titre)}</a>` : ''}
    <h2>${t.code === 'ENFANT' ? avatar(f, 'grand') : esc(t.icone)} ${esc(f.titre || 'Sans titre')}${archivee(f) ? ` <span class="note-info">archivée le ${esc(c.archive)}</span>` : ''}</h2>
    <div class="actions">${filles.map(te => `<button data-enfant="${esc(te.code)}">+ ${filles.length > 1 ? esc(te.nom) : 'Ajouter'}</button>`).join('')}${recue(f) ? '' : `<button id="modifier" class="${filles.length ? 'second' : ''}">Modifier</button>`}
    ${t.code === 'ENFANT' && !recue(f) ? `<label class="bouton second">${c.avatar ? 'Changer la photo' : 'Ajouter sa photo'}<input type="file" id="photo" accept="image/*" hidden></label>` : ''}
    ${!recue(f) && meta().famille ? `<button class="second" id="famille">${partagee(f) ? 'Ne plus partager' : 'Partager en famille'}</button>` : ''}${recue(f) ? '' : `<button class="second" id="archiver">${archivee(f) ? 'Désarchiver' : 'Archiver'}</button>`}${!recue(f) && jumelle(t.code) ? `<button class="second" id="deplacer">${duMagasin(t.code) ? 'Remettre dans le perso' : 'Déplacer vers ' + MAGASIN}</button>` : ''}<button class="second" id="tout-copier">Tout copier</button><button class="second" id="envoyer">Envoyer…</button>
    ${matchMedia('(max-width:1000px)').matches ? '<button class="second" id="retour">‹ Retour</button>' : ''}${recue(f) ? '' : '<button class="danger" id="supprimer">Supprimer</button>'}</div>
    ${recue(f) ? `<p class="note-info">👤 Créée par ${esc(auteur(f))} le ${frDate(new Date(f.creeLe))}. Seule cette personne peut la modifier.</p>` : partagee(f) ? `<p class="note-info">👤 Créée par moi le ${frDate(new Date(f.creeLe))}. Partagée en famille.</p>` : ''}`;
  if (ongs.length > 1) html += `<div class="onglets">${ongs.map(o => `<button data-onglet="${esc(o)}" class="${o === onglet ? 'actif' : ''}">${esc(o)}</button>`).join('')}</div>`;
  if (modele(t.code) === 'DOSSIER' && onglet === ongs[0]) html += `<div class="boutons"><button class="second" id="recap">Récapitulatif</button>
    <select id="courrier" aria-label="Préparer un courrier"><option value="">Préparer un courrier…</option>${['Réclamation', 'Résiliation', 'Mise en demeure', 'Relance'].map(x => `<option>${x}</option>`).join('')}</select></div>`;
  if (modele(t.code) === 'DOSSIER' && onglet === 'Pièces') {
    const l = pieces(c.pieces);
    html += `<p class="note-info">${l.filter(p => p.ok).length} / ${l.length} fournie(s)</p>` + l.map((p, i) => `<label class="piece"><input type="checkbox" data-piece="${i}" ${recue(f) ? 'disabled' : ''} ${p.ok ? 'checked' : ''}> <span class="${p.ok ? 'barre' : ''}">${esc(p.nom)}</span> ${p.date ? `<span class="note-info">envoyée le ${esc(p.date)}</span>` : ''}</label>`).join('');
  }
  html += t.champs.filter(x => c[x.cle] && x.onglet === onglet && !(modele(t.code) === 'DOSSIER' && x.cle === 'pieces')).map(x =>
    `<div class="champ"><span class="l">${esc(x.libelle)}</span><span class="v">${esc(valeur(x, c[x.cle]))}</span>
     <button class="copie" data-copie="${esc(valeur(x, c[x.cle]))}" title="Copier" aria-label="Copier ${esc(x.libelle)}">⧉</button></div>`).join('');
  if (onglet === notes && c._page) html += `${pageHtml(f)}<p class="note-info">On écrit sur cette page depuis le téléphone. Ici : <button class="lien" id="page-image">Télécharger l'image</button>${f.contenu?.trim() ? ` <button class="lien" data-copie="${esc(f.contenu)}">Copier le texte</button>` : ''}</p>`;
  else if (onglet === notes && f.contenu?.trim()) html += contenuHtml(f.contenu);
  if (onglet === ongs[0]) html += liensHtml(f);
  html += fichiersHtml(f);
  for (const te of filles) {
    let es = enfants(f.u).filter(e => e.tiroir === te.code);
    if (te.code === 'PORTRAIT') es = es.sort((a, b) => lireDate(b.champs?.date) - lireDate(a.champs?.date));
    const vives = es.filter(e => !archivee(e)), vieilles = es.filter(archivee);
    html += `<div class="enfants"><h3>${esc(te.icone)} ${esc(te.nom)} <span class="note-info">${vives.length}</span></h3>${vives.map(e => ligneHtml(e, te)).join('') || '<p class="vide">Rien pour l\'instant.</p>'}
      ${vieilles.length ? `<details><summary class="note-info">🗄️ Archives (${vieilles.length})</summary>${vieilles.map(e => ligneHtml(e, te)).join('')}</details>` : ''}</div>`;
  }
  d.innerHTML = html + '</div>'; chargerImages();
}

// ---------- Couleurs et dates : morceaux de formulaire ----------
// Mêmes teintes que sur le téléphone (ui/Palette.kt), toujours posées en transparence.
const PALETTE = [['#3B82F6', 'Bleu'], ['#0EA5E9', 'Bleu ciel'], ['#06BEE1', 'Cyan'], ['#14B8A6', 'Turquoise'], ['#10B981', 'Émeraude'], ['#4AC86E', 'Vert'], ['#84CC16', 'Vert tendre'],
  ['#6366F1', 'Indigo'], ['#8B78F6', 'Lavande'], ['#A855F7', 'Violet'], ['#E16EC8', 'Rose mauve'], ['#F472B6', 'Rose'], ['#64748B', 'Gris bleu']];
function palette(v) {
  const actuelle = teinteOk(v).toUpperCase(), libre = actuelle && !PALETTE.some(([c]) => c === actuelle);
  const un = (c, nom, coche) => `<label class="teinte" style="--c:${c}" title="${nom}"><input type="radio" name="teinte" value="${c}" ${coche ? 'checked' : ''} aria-label="${nom}"></label>`;
  return `<div class="palette" role="radiogroup" aria-label="Couleur"><label class="origine"><input type="radio" name="teinte" value="" ${actuelle ? '' : 'checked'}>D'origine</label>
    ${PALETTE.map(([c, nom]) => un(c, nom, c === actuelle)).join('')}${un(libre ? actuelle : '#5AA9E6', 'Autre couleur', libre).replace('class="teinte"', `class="teinte libre" ${libre ? '' : 'hidden'}`)}
    <label class="autre">Autre… <input type="color" data-autre value="${libre ? actuelle.toLowerCase() : '#5aa9e6'}"></label></div>`;
}
const teinteLue = form => form.querySelector('input[name=teinte]:checked')?.value || '';
const champDate = (id, v) => `<span class="avec-date"><input id="${id}" value="${v}" data-date placeholder="jj/mm/aaaa" inputmode="numeric" maxlength="10">
  <button type="button" class="second" data-auj title="Mettre la date d'aujourd'hui">Auj.</button><button type="button" class="second" data-calendrier title="Choisir dans le calendrier" aria-label="Choisir dans le calendrier">📅</button><input type="date" class="cache-date" tabindex="-1" aria-hidden="true"></span>`;
// Petite fenêtre « Nom et couleur » d'un menu, d'un sous-menu ou d'un groupe.
function fenetreReglage(titre, nom, couleur, valider, supprimer = null, libelle = 'Nom') {
  const d = $('reglage');
  d.innerHTML = `<form class="form" id="f-reglage"><h2>${esc(titre)}</h2>${nom === null ? '' : `<label class="large">${libelle}<input id="r-nom" value="${esc(nom)}" required></label>`}
    <div class="large">${palette(couleur)}</div><div class="boutons"><button type="submit">Enregistrer</button><button type="button" class="second" id="r-annuler">Annuler</button>${supprimer ? '<button type="button" class="danger" id="r-supprimer">Supprimer le groupe…</button>' : ''}</div></form>`;
  d.valider = valider; d.supprimer = supprimer; d.showModal();
}
// Toute suppression passe par cette fenêtre : elle nomme ce qui part, et « Annuler » est le bouton mis en avant.
function confirmer(titre, texte, bouton, faire, choix = '', fermer = 'Annuler') {
  const d = $('reglage'); if (d.open) d.close();
  d.innerHTML = `<div class="envoi"><h2>${esc(titre)}</h2>${texte ? `<p>${esc(texte)}</p>` : ''}${choix}
    <div class="boutons"><button type="button" id="r-annuler">${fermer}</button><button type="button" class="danger" id="r-confirmer">${esc(bouton)}</button></div></div>`;
  d.confirme = faire; d.showModal();
}
function reglerMenu(code) {
  const b = blocs().flatMap(x => [x, ...x.boutons]).find(x => x.code === code), avant = couleurChoisie('c:' + code);
  fenetreReglage(b.icone + ' Nom et couleur', b.nom, avant, async (nom, c) => {
    await poserChoix({ ...(nom && nom !== b.nom ? { ['n:' + code]: nom } : {}), ...(c !== avant ? { ['c:' + code]: c } : {}) });
    rubriques(); if (vue.type !== 'journal') afficherSans();
  });
}
// Renomme ou déplace un groupe : ses fiches (archives comprises), ses sous-groupes, ses couleurs et son ordre suivent.
async function changerGroupe(t, de, vers) {
  if (de.join('/') === vers.join('/') || commencePar(vers, de)) return;
  const cree = groupesCrees(t, de.slice(0, -1)).includes(de.at(-1)), l = {};
  await sauver(dedans(t, de).map(f => ['f:' + f.u, { ...f, champs: avecChemin(t, f.champs, [...vers, ...cheminDe(t, f.champs).slice(de.length)]), modifieLe: Date.now() }]));
  for (const p of ['v:', 'g:', 'o:']) { const a = p + [t.code, ...de].join('/'), b = p + [t.code, ...vers].join('/');
    for (const [k, x] of Object.entries(els.get(CHOIX)?.valeurs || {})) if (x.v && (k === a || k.startsWith(a + '/'))) { l[k] = ''; l[b + k.slice(a.length)] = x.v; } }
  if (cree) vers.forEach((_, i) => { if (i || vers[0] !== 'Autres') l['v:' + [t.code, ...vers.slice(0, i + 1)].join('/')] = '1'; });
  const dans = de.slice(0, -1), ordre = ordreGroupes(t, dans);
  if (dans.join('/') === vers.slice(0, -1).join('/') && ordre.includes(de.at(-1))) l['o:' + [t.code, ...dans].join('/')] = [...new Set(ordre.map(n => n === de.at(-1) ? vers.at(-1) : n))].join('\n');
  await poserChoix(l);
  const m = memoire('replies', {}), a = de.join('/'), b = vers.join('/');
  if (m[t.code]) { m[t.code] = m[t.code].map(x => x === a || x.startsWith(a + '/') ? b + x.slice(a.length) : x); retenir('replies', m); }
}
function reglerGroupe(t, chemin) {
  const ancien = chemin.at(-1), cle = c => 'g:' + [t.code, ...c].join('/'), avant = couleurChoisie(cle(chemin));
  fenetreReglage(`Groupe « ${ancien} »`, ancien === 'Autres' ? null : ancien, avant, async (nom, c) => operation(`Groupe « ${ancien} » modifié`, async () => {
    const vers = [...chemin.slice(0, -1), nomPropre(nom) || ancien];
    await changerGroupe(t, chemin, vers);
    if (c !== avant) await poserChoix({ [cle(vers)]: c });
    rubriques(); afficherSans();
  }), null, 'Nom du groupe');
}
// Les fiches restent (dans le groupe du dessus, ou « Autres »), sauf choix contraire ; archives comprises, sinon le groupe reviendrait avec elles.
function supprimerGroupe(t, chemin) {
  const nom = chemin.at(-1), dessus = chemin.length > 1 ? chemin.slice(0, -1) : ['Autres'], l = dedans(t, chemin);
  confirmer(`Supprimer le groupe « ${nom} » ?`, l.length ? '' : "Il est vide : aucune fiche n'est touchée.", 'Supprimer le groupe', async () => operation(`Groupe « ${nom} » supprimé`, async () => {
    if ($('reglage').querySelector('input[name=sort]:checked')?.value === 'jeter') await jeter(l);
    else if (l.length) await sauver(l.map(f => ['f:' + f.u, { ...f, champs: avecChemin(t, f.champs, dessus), modifieLe: Date.now() }]));
    const fin = [t.code, ...chemin].join('/'), r = {};
    for (const [k, x] of Object.entries(els.get(CHOIX)?.valeurs || {})) if (x.v && /^[vgo]:/.test(k) && (k.slice(2) === fin || k.slice(2).startsWith(fin + '/'))) r[k] = '';
    await poserChoix(r); rubriques(); afficherSans();
  }), l.length ? `<label class="choix-sort"><input type="radio" name="sort" value="garder" checked> Garder les fiches (${l.length}) : elles vont dans « ${esc(dessus.at(-1))} »</label>
    <label class="choix-sort"><input type="radio" name="sort" value="jeter"> Mettre aussi les fiches (${l.length}) à la corbeille</label>
    <p class="note-info">Ses sous-groupes partent avec lui. Les fiches archivées sont comptées. La corbeille garde tout ${JOURS_CORBEILLE} jours.</p>` : '');
}
const creerGroupe = (t, chemin, c = '') => poserChoix({ ...Object.fromEntries(chemin.map((_, i) => 'v:' + [t.code, ...chemin.slice(0, i + 1)].join('/')).filter(k => k !== `v:${t.code}/Autres`).map(k => [k, '1'])), ...(c ? { ['g:' + [t.code, ...chemin].join('/')]: c } : {}) });
function nouveauGroupe(t, fait, dans = []) {
  fenetreReglage(dans.length ? `Sous-groupe de « ${dans.at(-1)} »` : 'Nouveau groupe', '', '', async (nom, c) => {
    const n = nomPropre(nom);
    if (!n) return;
    await operation(`Groupe « ${n} » créé`, () => creerGroupe(t, [...dans, n], c), true);
    ouvrirGroupe(t, dans); fait([...dans, n]);
  }, null, 'Nom du groupe');
}
function ouvrirGroupe(t, chemin) { const m = memoire('replies', {}), tous = chemin.map((_, i) => chemin.slice(0, i + 1).join('/')); m[t.code] = replies(t.code).filter(x => !tous.includes(x)); retenir('replies', m); }
/** Choisir un groupe ou un sous-groupe dans une fenêtre. */
function choisirGroupe(titre, t, faire, { sauf = null, racine = false, autres = false } = {}) {
  const connus = aplatir(arbre(t, fichesDu(t), true)).map(n => n.chemin), d = $('reglage');
  const l = [...connus, ...nomsGroupes(t, '').map(([n]) => [n]).filter(c => !connus.some(x => x.length === 1 && x[0] === c[0]))]
    .filter(c => (autres || c[0] !== 'Autres' || c.length > 1) && (!sauf || (!commencePar(c, sauf) && c.join('/') !== sauf.slice(0, -1).join('/'))));
  d.innerHTML = `<div class="envoi"><h2>${esc(titre)}</h2><div class="lignes choix-groupe">${racine ? '<button type="button" class="lien" data-vers-groupe="[]">⬆ En haut de la rubrique</button>' : ''}
    ${l.map(c => `<button type="button" class="lien" style="margin-left:${(c.length - 1) * 18}px" data-vers-groupe="${esc(JSON.stringify(c))}">${c.length > 1 ? '› ' : ''}${esc(c.at(-1))}</button>`).join('')}</div>
    <div class="boutons"><button type="button" class="second" id="r-annuler">Annuler</button></div></div>`;
  d.versGroupe = faire; d.showModal();
}

// ---------- Menus ⋮ (ou clic droit) d'une fiche et d'un groupe ----------
function menuFlottant(x, y, entrees) {
  const m = $('menu-flottant'); m.actions = entrees.filter(Boolean);
  m.innerHTML = m.actions.map(([texte], i) => `<button type="button" role="menuitem" data-mi="${i}">${esc(texte)}</button>`).join('');
  m.hidden = false; m.style.left = Math.max(6, Math.min(x, innerWidth - m.offsetWidth - 6)) + 'px'; m.style.top = Math.max(6, Math.min(y, innerHeight - m.offsetHeight - 6)) + 'px';
  m.querySelector('button')?.focus();
}
function demanderArchive(f) {
  const oui = !archivee(f), nom = f.titre || 'Sans titre';
  confirmer(oui ? `Archiver « ${nom} » ?` : `Remettre « ${nom} » en cours ?`, oui ? "Elle va dans l'onglet Archives. Rien n'est supprimé, et ses rappels s'arrêtent." : 'Elle revient dans la liste.', oui ? 'Archiver' : 'Remettre en cours', () =>
    operation(oui ? `« ${nom} » archivée` : `« ${nom} » remise en cours`, async () => {
      const g = els.get('f:' + f.u), champs = { ...(g.champs || {}) };
      if (oui) champs.archive = frDate(); else delete champs.archive;
      await sauver([['f:' + f.u, { ...g, champs, modifieLe: Date.now() }]]); tout();
    }));
}
function demanderSuppression(f) {
  const n = enfants(f.u).length;
  confirmer(`Supprimer « ${f.titre || 'Sans titre'} » ?`, `Elle va à la corbeille${n ? ` avec ses ${n} sous-fiche(s)` : ''} : tu peux la restaurer pendant ${JOURS_CORBEILLE} jours.`, 'Supprimer', async () => {
    await jeter([f]); if (choisie === f.u) { choisie = f.parent || null; edition = false; if (!choisie) $('appli').classList.remove('voir-detail'); } tout(); });
}
function menuFiche(f, x, y) {
  if (recue(f)) return;
  const t = tiroir(f.tiroir), g = t.champGroupe && !f.parent, nom = f.titre || 'Sans titre';
  menuFlottant(x, y, [
    ['✎  Modifier', () => { if (!peutQuitter()) return; nouvelle = null; ouvrir(f.u); edition = true; afficherDetail(); }],
    ['🗑  Supprimer…', () => demanderSuppression(f)],
    [archivee(f) ? '📤  Désarchiver…' : '🗄️  Archiver…', () => demanderArchive(f)],
    g && ['📁  Ranger dans un groupe…', () => choisirGroupe(`Ranger « ${nom} » dans…`, t, c => operation(`« ${nom} » rangée dans ${c.at(-1)}`, async () => {
      await sauver([['f:' + f.u, { ...els.get('f:' + f.u), champs: avecChemin(t, els.get('f:' + f.u).champs, c), modifieLe: Date.now() }]]); tout(); }), { autres: true })],
    g && !archivee(f) && nomPropre(nom) && ['🗂  En faire un sous-groupe…', () => {
      const ch = cheminDe(t, f.champs), ici = ch.length === 1 && ch[0] === 'Autres' ? [] : ch, vers = [...ici, nomPropre(nom)];
      confirmer(`Faire de « ${nom} » un ${ici.length ? `sous-groupe de « ${ici.at(-1)} »` : 'groupe'} ?`, 'Le groupe porte ce nom, et la fiche est rangée dedans avec son texte et ses photos. Tu peux ensuite y ajouter d\'autres fiches avec « + Fiche ».', 'Créer', () =>
        operation(`Groupe « ${nom} » créé`, async () => { await creerGroupe(t, vers, teinteOk(f.champs?.teinte)); ouvrirGroupe(t, vers);
          await sauver([['f:' + f.u, { ...f, champs: avecChemin(t, f.champs, vers), modifieLe: Date.now() }]]); tout(); }));
    }],
    ['✉  Envoyer…', () => fenetreEnvoi([f])],
  ]);
}
function menuGroupe(chemin, x, y) {
  const t = tiroir(vue.code), nom = chemin.at(-1), autres = nom === 'Autres';
  const l = fichesDu(t).filter(f => garder(f) && archivee(f) === archives && commencePar(cheminDe(t, f.champs), chemin)).sort(tri);
  menuFlottant(x, y, [
    !autres && ['🗑  Supprimer le groupe…', () => supprimerGroupe(t, chemin)],
    ['🎨  Nom et couleur…', () => reglerGroupe(t, chemin)],
    ['📁  Ajouter un sous-groupe…', () => nouveauGroupe(t, () => afficherSans(), chemin)],
    !autres && ['↪  Déplacer dans un autre groupe…', () => choisirGroupe(`Déplacer « ${nom} » dans…`, t, c => operation(`Groupe « ${nom} » déplacé`, async () => { await changerGroupe(t, chemin, [...c, nom]); afficherSans(); }), { sauf: chemin, racine: chemin.length > 1 })],
    l.length && ['✉  Envoyer le groupe…', () => fenetreEnvoi(l, nom)],
  ]);
}

// ---------- Glisser-déposer : une fiche entre deux fiches ou sur un groupe, un groupe entre ses voisins ----------
let prise = null;
const marques = () => document.querySelectorAll('.pose-avant,.pose-apres,.pose-dedans').forEach(e => e.classList.remove('pose-avant', 'pose-apres', 'pose-dedans'));
const cheminBloc = e => { const g = e.closest('.groupe[data-chemin]'); return g ? JSON.parse(g.dataset.chemin) : null; };
document.addEventListener('dragstart', e => {
  const b = e.target.closest?.('.bande[draggable]'), l = e.target.closest?.('.ligne[draggable]');
  if (l) prise = { u: l.dataset.u, boite: l.closest('.carte').parentElement }; else if (b) prise = { chemin: cheminBloc(b), bloc: b.parentElement }; else return;
  e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', '');
});
document.addEventListener('dragend', () => { prise = null; marques(); });
function cibler(e) {
  if (!prise || (prise.u && $('liste').contains(prise.boite) && $('cherche').value.trim())) return null;      // les résultats de recherche n'ont pas d'ordre
  const moitie = x => { const r = x.getBoundingClientRect(); return e.clientY > r.top + r.height / 2; };
  if (prise.chemin) {
    const bloc = [...prise.bloc.parentElement.children].find(x => x !== prise.bloc && x.matches('.groupe[data-chemin]') && x.contains(e.target));
    return bloc ? { e: bloc, apres: moitie(bloc) } : null;
  }
  const carte = e.target.closest?.('.carte[data-f]'), liste = vue.type === 'tiroir' && !$('cherche').value.trim();
  if (carte && carte.dataset.f !== prise.u && (carte.parentElement === prise.boite || (liste && $('liste').contains(prise.boite) && $('liste').contains(carte)))) return { e: carte, apres: moitie(carte) };
  const bande = e.target.closest?.('#liste .bande[draggable]');
  return bande && liste && $('liste').contains(prise.boite) ? { e: bande, dans: cheminBloc(bande) } : null;
}
document.addEventListener('dragover', e => {
  if (!prise) { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); return; }      // un fichier lâché à côté ne doit pas remplacer la page
  const c = cibler(e); marques(); if (!c) return;
  e.preventDefault(); c.e.classList.add(c.dans ? 'pose-dedans' : c.apres ? 'pose-apres' : 'pose-avant');
});
document.addEventListener('drop', async e => {
  if (!prise) { if (e.dataTransfer.files.length) { e.preventDefault(); if (e.target.closest?.('#zone-fichiers')) ajouterFichiers([...e.dataTransfer.files]); } return; }
  const c = cibler(e), p = prise; prise = null; marques(); if (!c) return;
  e.preventDefault();
  if (p.chemin) {
    const t = tiroir(vue.code), nom = p.chemin.at(-1), l = [...p.bloc.parentElement.children].filter(x => x.matches('.groupe[data-chemin]')).map(x => cheminBloc(x).at(-1)).filter(n => n !== nom);
    l.splice(l.indexOf(cheminBloc(c.e).at(-1)) + (c.apres ? 1 : 0), 0, nom);
    await operation(`Groupe « ${nom} » déplacé`, () => poserChoix({ ['o:' + [t.code, ...p.chemin.slice(0, -1)].join('/')]: l.join('\n') })); return afficherSans();
  }
  const f = els.get('f:' + p.u), t = tiroir(f.tiroir);
  let voisines, i, chemin = null;
  if (c.dans) { chemin = c.dans; voisines = fichesDu(t).filter(x => x.u !== f.u && cheminDe(t, x.champs).join('/') === chemin.join('/')).sort(tri).map(x => x.u); i = voisines.length; }
  else { voisines = [...c.e.parentElement.children].filter(x => x.matches('.carte[data-f]')).map(x => x.dataset.f).filter(u => u !== f.u && (u === c.e.dataset.f || !recue(els.get('f:' + u)))); i = voisines.indexOf(c.e.dataset.f) + (c.apres ? 1 : 0);
    // Une fiche montrée sans son bloc (seule dans son meuble) garde le chemin de ce meuble.
    if (t.champGroupe && !f.parent) chemin = cheminDe(t, els.get('f:' + c.e.dataset.f).champs); }
  voisines.splice(i, 0, f.u);
  await operation(`« ${f.titre || 'Sans titre'} » déplacée`, () => sauver(voisines.map((u, n) => { const x = els.get('f:' + u), bouge = u === f.u;
    return recue(x) || ((x.ordre || 0) === n + 1 && !bouge) ? null : ['f:' + u, { ...x, ordre: n + 1, ...(bouge ? { champs: chemin ? avecChemin(t, x.champs, chemin) : x.champs, modifieLe: Date.now() } : {}) }]; }).filter(Boolean)));
  afficherSans();
});

// ---------- Photos et PDF d'une fiche (photos.js) ----------
function fichiersHtml(f) {
  if (recue(f)) return '';
  const l = f.photos || [];
  return `<section class="fichiers" id="zone-fichiers"><h3>Photos et fichiers</h3>${l.length ? `<div class="vignettes">${l.map(n => `<div class="vignette"><button data-fichier="${esc(n)}" title="Ouvrir">${estPdf(n) ? `📄<small>${esc(nomLisible(n))}</small>` : `<img alt="Photo" draggable="false" data-image="${esc(n)}"><small>Chargement…</small>`}</button><button class="copie petit" data-menu-fichier="${esc(n)}" title="Menu" aria-label="Menu du fichier">⋮</button></div>`).join('')}</div>` : ''}
    <label class="bouton">+ Photo ou PDF<input type="file" id="ajout-fichiers" accept="image/*,application/pdf,.pdf" multiple hidden></label> <span class="note-info" id="fichiers-etat">ou glisse-les ici</span></section>`;
}
function chargerImages() {
  document.querySelectorAll('#detail [data-image]').forEach(async img => {
    const note = img.nextElementSibling;
    try { const a = await adresse(cles, img.dataset.image); if (a) { img.src = a; note.remove(); } else note.textContent = 'Pas encore envoyée par le téléphone'; } catch { note.textContent = 'Photo non chargée : actualise la page'; }
  });
}
async function ouvrirFichier(nom) {
  let a; try { a = await adresse(cles, nom); } catch (e) { return toast('Ouverture impossible : ' + e.message); }
  if (!a) return toast('Pas encore envoyé par le téléphone : ouvre l\'appli dessus, puis actualise.');
  if (estPdf(nom)) { if (!window.open(a, '_blank')) telechargerFichier(a, nom); return; }
  const d = $('reglage'); d.innerHTML = `<div class="grande"><img src="${a}" alt="Photo"><div class="boutons"><button type="button" id="r-annuler">Fermer</button></div></div>`; d.showModal();
}
function telechargerFichier(a, nom) { const l = document.createElement('a'); l.href = a; l.download = estPdf(nom) ? nomLisible(nom) + '.pdf' : nom; l.click(); }
const poserFichiers = (u, libelle, changer) => { const f = els.get('f:' + u); return operation(`${libelle} « ${f.titre || 'Sans titre'} »`, async () => { await sauver([['f:' + u, { ...f, photos: changer(f.photos || []), modifieLe: Date.now() }]]); afficherSans(); }); };
async function ajouterFichiers(l) {
  const u = choisie, noms = [], etat = m => { if (choisie === u && $('fichiers-etat')) $('fichiers-etat').textContent = m; };
  if (!u || edition || !l.length) return;
  // Sans la version 30 sur le téléphone, la page ne connaît pas ses photos : en ajouter une ici les ferait sortir de la fiche.
  if (!els.has('m:cloche')) return toast("Installe d'abord la version 30 sur le téléphone et lance une synchronisation.");
  for (const [i, x] of l.entries()) { etat(`Envoi ${i + 1} / ${l.length}…`); try { noms.push(await envoyerFichier(cles, x)); } catch (e) { toast('Pas ajouté : ' + e.message); } }
  etat('ou glisse-les ici');
  if (noms.length) await poserFichiers(u, noms.length > 1 ? `${noms.length} fichiers ajoutés à` : 'Fichier ajouté à', p => [...p, ...noms]);
}
function menuFichier(nom, x, y) {
  const u = choisie, premier = els.get('f:' + u).photos?.[0] === nom;
  menuFlottant(x, y, [
    ['🔍  Ouvrir', () => ouvrirFichier(nom)],
    ['⬇  Télécharger', async () => { const a = await adresse(cles, nom).catch(() => null); a ? telechargerFichier(a, nom) : toast('Pas encore envoyé par le téléphone'); }],
    !premier && ['⬅  Mettre en premier', () => poserFichiers(u, 'Photo déplacée dans', p => [nom, ...p.filter(n => n !== nom)])],
    ['🗑  Supprimer…', () => confirmer(estPdf(nom) ? `Supprimer « ${nomLisible(nom)} » de la fiche ?` : 'Supprimer cette photo de la fiche ?', 'Tu pourras la remettre avec « Annuler » en haut, ou plus tard sur le téléphone avec « Photos retirées ».', 'Supprimer', () => poserFichiers(u, 'Photo supprimée de', p => p.filter(n => n !== nom)))],
  ]);
}

// ---------- Cloche : les notifications du téléphone (rappels/Cloche.kt) ----------
const avis = () => els.get('m:cloche')?.avis || [];
const nonVu = a => !a.lu && a.quand > memoire('cloche-vue', 0);
function majCloche() { const n = avis().filter(nonVu).length; $('cloche').innerHTML = `🔔${n ? `<b>${n}</b>` : ''}`; $('cloche').setAttribute('aria-label', n ? `${n} notification(s) à voir` : 'Notifications'); }
function afficherCloche() {
  const d = $('reglage');
  d.innerHTML = `<div class="envoi"><h2>Notifications</h2><div class="lignes">${avis().map(a => `<button type="button" class="avis ${nonVu(a) ? 'neuf' : ''}" data-avis="${esc(a.fiche)}" data-ecran="${esc(a.ecran)}"><strong>${esc(a.titre)}</strong><span>${esc(a.texte)}</span><span class="note-info">${new Date(a.quand).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}</span></button>`).join('') || '<p class="note-info">Aucune notification pour l\'instant.</p>'}</div>
    <div class="boutons"><button type="button" class="second" id="r-annuler">Fermer</button></div></div>`;
  retenir('cloche-vue', Date.now()); majCloche(); d.showModal();
}

// « Ranger dans » : les groupes en pastilles, un clic suffit.
const nomsGroupes = (t, actuel) => { const vus = new Map();
  [...(OPTIONS[modele(t.code) + '.' + t.champGroupe] || []), ...(t.groupesEnPremier || []),
    ...[...groupesCrees(t), ...fiches().filter(o => o.tiroir === t.code).map(o => (o.champs?.[t.champGroupe] || '').trim())].filter(Boolean).sort((a, b) => a.localeCompare(b, 'fr')), actuel]
    .filter(Boolean).forEach(n => vus.has(nomGroupe(n)) || vus.set(nomGroupe(n), n));
  return [...vus]; };
function pastillesGroupes(t, champs) {
  const actuel = (champs[t.champGroupe] || '').trim(), chemin = cheminDe(t, champs), noeuds = aplatir(arbre(t, fichesDu(t), true));
  let html = nomsGroupes(t, actuel).map(([n, brut]) => `<button type="button" class="pilule ${actuel && nomGroupe(actuel) === n ? 'on' : ''}" data-dans-groupe="${esc(brut)}">${esc(n)}</button>`).join('') + '<button type="button" class="pilule" data-dans-nouveau="[]">+ Nouveau groupe</button>';
  if (actuel || chemin.length > 1) chemin.forEach((_, i) => {
    const dans = chemin.slice(0, i + 1), sous = [...new Set([...(noeuds.find(n => n.chemin.join('/') === dans.join('/'))?.sous.map(n => n.nom) || []), chemin[i + 1]].filter(Boolean))], fin = i === chemin.length - 1;
    if (sous.length || fin) html += `<div class="pilules sous-pilules">${sous.map(n => `<button type="button" class="pilule ${chemin[i + 1] === n ? 'on' : ''}" data-dans-chemin="${esc(JSON.stringify(chemin[i + 1] === n ? dans : [...dans, n]))}">› ${esc(n)}</button>`).join('')}${fin ? `<button type="button" class="pilule" data-dans-nouveau="${esc(JSON.stringify(dans))}">+ Sous-groupe</button>` : ''}</div>`;
  });
  return html;
}
// Champs de rangement du formulaire ouvert : le groupe, le sous-groupe du modèle et `_sous`.
const champsRangement = t => ({ [t.champGroupe]: $('c-' + t.champGroupe).value, ...(t.champSousGroupe ? { [t.champSousGroupe]: $('c-' + t.champSousGroupe).value } : {}), _sous: $('c--sous').value });
function poserRangement(t, m) {
  $('c-' + t.champGroupe).value = m[t.champGroupe] || ''; if (t.champSousGroupe) $('c-' + t.champSousGroupe).value = m[t.champSousGroupe] || ''; $('c--sous').value = m._sous || '';
  $('pastilles').innerHTML = pastillesGroupes(t, m); modifie = true; majApercu();
}
const rangerDans = (t, brut) => poserRangement(t, { [t.champGroupe]: brut });      // changer de groupe fait sortir du sous-groupe

// ---------- Envoyer hors de l'appli (mêmes règles que ui/Envoi.kt) ----------
const LIBELLE_SENSIBLE = /iban|\brib\b|\bbic\b|sécu|identifiant|indice|mot de passe|\bcode\b|matricule/i;
const VALEUR_SENSIBLE = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){3,}|\b[12] ?\d{2} ?\d{2} ?\d[\dAB](?: ?\d{3}){2}|mot de passe|carte d'identité n°|passeport n°/i;
function fenetreEnvoi(l, groupe = null) {
  const d = $('reglage'), lignes = l.flatMap((f, i) => { const t = tiroir(f.tiroir), c = f.champs || {}, titre = f.titre || nomLigne(f, t);
    return [{ i, titre: true, texte: titre, sensible: VALEUR_SENSIBLE.test(titre) },
      ...t.champs.filter(x => c[x.cle] && x.cle !== 'fichier').map(x => ({ i, texte: `${x.libelle.split(' (')[0]} : ${valeur(x, c[x.cle])}`,
        sensible: LIBELLE_SENSIBLE.test(x.libelle) || VALEUR_SENSIBLE.test(c[x.cle]) || (t.code === 'PAPIER' && x.cle === 'numero') })),
      ...(f.contenu || '').split('\n').filter(x => x.trim()).map(x => ({ i, texte: x.trim(), sensible: VALEUR_SENSIBLE.test(x) || LIBELLE_SENSIBLE.test(x) }))]; });
  d.innerHTML = `<div class="envoi"><h2>${groupe ? `Envoyer « ${esc(groupe)} » (${l.length})` : 'Envoyer la fiche'}</h2>
    <p class="note-info">Décoche ce que tu ne veux pas envoyer.${lignes.some(x => x.sensible) ? ' 🔒 = numéro sensible, décoché d\'avance.' : ''}</p>
    <div class="lignes">${lignes.map((x, n) => `<label class="${x.titre ? 'titre' : ''}"><input type="checkbox" data-envoi="${n}" ${x.sensible ? '' : 'checked'}><span>${x.sensible ? '🔒 ' : ''}${esc(x.texte)}</span></label>`).join('')}</div>
    <div class="boutons"><button type="button" data-par="whatsapp">WhatsApp</button><button type="button" data-par="mail">Mail</button><button type="button" class="second" data-par="copier">Copier</button>
    ${navigator.share ? '<button type="button" class="second" data-par="autre">Autre…</button>' : ''}<button type="button" class="second" id="r-annuler">Annuler</button></div></div>`;
  d.lignes = lignes; d.groupe = groupe; d.objet = groupe || lignes[0]?.texte || ''; d.showModal();
}
async function envoyer(par) {
  const d = $('reglage'), gardees = d.lignes.filter((_, n) => d.querySelector(`[data-envoi="${n}"]`).checked);
  if (!gardees.length) return toast('Rien de coché');
  const blocs = [...new Set(gardees.map(x => x.i))].map(i => gardees.filter(x => x.i === i).map(x => (x.titre && d.groupe ? '• ' : '') + x.texte).join('\n'));
  const texte = [d.groupe?.toUpperCase(), ...blocs].filter(Boolean).join('\n\n');
  if (par === 'copier') { d.close(); return copier(texte); }
  if (par === 'autre') { try { await navigator.share({ title: d.objet, text: texte }); d.close(); } catch { /* fermé sans envoyer */ } return; }
  // Les adresses trop longues sont coupées par Windows : le texte est alors copié, à coller.
  const long = encodeURIComponent(texte).length > (par === 'mail' ? 1800 : 6000);
  if (long) { try { await navigator.clipboard.writeText(texte); } catch { return toast('Texte trop long : utilise « Copier »'); } }
  const corps = encodeURIComponent(long ? '' : texte);
  if (par === 'mail') location.href = `mailto:?subject=${encodeURIComponent(d.objet)}&body=${corps}`;
  else window.open('https://wa.me/' + (long ? '' : '?text=' + corps), '_blank', 'noopener,noreferrer');
  d.close(); if (long) toast('Texte long : il est copié, colle-le dans le message (Ctrl+V)');
}

// La carte telle qu'elle sera dans la liste, redessinée à chaque frappe.
const carteApercu = (f, t) => { const s = secondeLigne(f, t); return `<div class="carte"><div class="ligne"><div class="txt"><div class="t">${esc(nomLigne(f, t))}</div>${s ? `<div class="det">${esc(s)}</div>` : ''}</div></div></div>`; };
function majApercu() { if (!$('apercu')) return; const base = nouvelle || els.get('f:' + choisie), t = tiroir(base.tiroir); $('apercu').innerHTML = carteApercu(lireFormulaire(base, t), t); }
function lireFormulaire(base, t) {
  const champs = { ...(base.champs || {}) };
  t.champs.forEach(x => { const brut = $('c-' + x.cle).value.trim(), v = x.type === 'DATE' ? afficheDate(brut) : brut; if (v) champs[x.cle] = v; else delete champs[x.cle]; });
  if ($('c--sous')) { if ($('c--sous').value) champs._sous = $('c--sous').value; else delete champs._sous; }
  let titre = $('c--titre').value.trim();
  if (!titre && base.tiroir === 'ECHANGE') titre = `${champs.nature || 'Échange'} n° ${champs.numero || 1}${champs.date ? ' · ' + champs.date : ''}`;
  if (!titre && base.tiroir === 'BUDGET') titre = champs.magasin || champs.categorie || 'Sans titre';
  return { ...base, titre, contenu: $('c--contenu').value, champs };
}

function formulaire(f, t) {
  const c = f.champs || {}, apercu = `<div class="large apercu"><span class="note-info">Aperçu dans la liste</span><div id="apercu">${carteApercu(f, t)}</div></div>`;
  const lignes = lignesDe(f, fiches());
  const champ = x => {
    if (x.cle === 'prix' && lignes.length && !c.prix) return `<div class="note-info">Montant (dans le Budget) : ${esc(lignes.map(montantBudget).join(' + '))}<input type="hidden" id="c-prix" value=""></div>`;      // le montant ne se saisit que là-bas
    const place = x.cle === t.champLigne || x.cle === t.champCopie ? ' · 2e ligne' : '';
    const v = esc(valeur(x, c[x.cle] || '')), id = 'c-' + x.cle;
    const opts = OPTIONS[modele(t.code) + '.' + x.cle] || (x.cle === t.champGroupe || x.cle === t.champSousGroupe ? [...new Set(fiches().filter(o => o.tiroir === t.code).map(o => (o.champs?.[x.cle] || '').trim()).filter(Boolean))].sort() : null);
    const input = x.type === 'LONG' ? `<textarea id="${id}" style="min-height:90px">${v}</textarea>`
      : x.type === 'DATE' ? champDate(id, v)
      : modele(t.code) === 'DOSSIER' && x.cle === 'moyen' ? `<select id="${id}">${['', ...MOYENS, ...(c.moyen && !MOYENS.includes(c.moyen) ? [c.moyen] : [])].map(o => `<option ${o === (c.moyen || '') ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`
      : `<input id="${id}" value="${v}" ${opts ? `list="l-${x.cle}"` : ''} ${x.type === 'NOMBRE' ? 'inputmode="decimal"' : ''}>` +
        (opts ? `<datalist id="l-${x.cle}">${opts.map(o => `<option value="${esc(o)}">`).join('')}</datalist>` : '');
    return `<label class="${x.type === 'LONG' ? 'large' : ''}">${esc(x.libelle)}${place}${input}</label>`;
  };
  if (t.simple ?? (!t.enfantDe && !['VEHICULE', 'ENFANT'].includes(t.code))) {      // une page : groupe, titre, essentiel, texte, puis le reste replié
    const g = t.champs.find(x => x.cle === t.champGroupe), essentiels = (t.principaux || t.champs.filter(x => x !== g).slice(0, 4).map(x => x.cle)).map(k => t.champs.find(x => x.cle === k)).filter(Boolean);
    return `<form class="form fiche" id="f-fiche"><h2>${f.titre ? 'Modifier' : 'Nouvelle fiche'} · ${esc(nomEspace(t))}</h2>
    ${boutonLire(t)}
    ${g ? `<div class="large"><span class="note-info">Nom du groupe (où ranger la fiche)</span><div class="pilules" id="pastilles">${pastillesGroupes(t, c)}</div><input type="hidden" id="c--sous" value="${esc(c._sous || '')}"><input type="hidden" id="c-${g.cle}" value="${esc(c[g.cle] || '')}"></div>` : ''}
    ${apercu}
    <label class="large">Titre de la fiche (1re ligne)<input id="c--titre" value="${esc(f.titre)}" ${t.code === 'BUDGET' ? 'placeholder="Vide = nom du magasin"' : 'required'}></label>
    ${essentiels.map(champ).join('')}
    <label class="large" ${c._page ? 'hidden' : ''}>${t.code === 'NOTE' ? 'Ma note' : esc(t.libelleContenu)}<textarea id="c--contenu">${esc(f.contenu)}</textarea></label>${c._page ? '<p class="note-info large">Le texte et le dessin de la page se modifient sur le téléphone.</p>' : ''}
    <details class="large options" ${f.titre ? 'open' : ''}><summary>Plus d'options</summary><div class="form">
      ${t.champs.filter(x => x !== g && !essentiels.includes(x)).map(champ).join('')}
      <div class="large"><span class="note-info">Couleur de la fiche</span>${palette(c.teinte)}</div>
      <p class="note-info large">Astuce : une ligne « a | b | c » s'affiche en tableau.</p></div></details>
    <div class="boutons collant"><button type="submit">Enregistrer</button><button type="button" class="second" id="annuler">Annuler</button></div></form>`;
  }
  return `<form class="form fiche" id="f-fiche"><h2>${f.titre ? 'Modifier' : 'Nouvelle fiche'} · ${esc(nomEspace(t))}</h2>
    ${boutonLire(t)}
    ${apercu}
    <label class="large">Titre de la fiche (1re ligne)${t.code === 'ECHANGE' ? ' (facultatif : « Appel n° 2 · date » sinon)' : ''}<input id="c--titre" value="${esc(f.titre)}" ${t.code === 'ECHANGE' ? '' : 'required'}></label>
    ${t.champs.map(champ).join('')}
    <div class="large"><span class="note-info">Couleur de la fiche</span>${palette(c.teinte)}</div>
    <label class="large">${esc(t.libelleContenu)}<textarea id="c--contenu">${esc(f.contenu)}</textarea></label>
    <p class="note-info large">Astuce : une ligne « a | b | c » s'affiche en tableau.</p>
    <div class="boutons collant"><button type="submit">Enregistrer</button><button type="button" class="second" id="annuler">Annuler</button></div></form>`;
}

// ---------- Remplir depuis un document (lecture.js : tout se passe dans ce navigateur) ----------
const boutonLire = t => ['TACHE', 'ENFANT', 'PORTRAIT'].includes(modele(t.code)) ? '' : `<div class="large"><label class="lire">📄 Remplir depuis un document (photo, PDF)<input type="file" id="doc" accept="image/*,application/pdf,.pdf"></label><span class="note-info" id="doc-etat"></span></div>`;
async function lireDocument(fichier) {
  const etat = m => { if ($('doc-etat')) $('doc-etat').textContent = m; };
  etat('Lecture… (la première fois, 10 à 30 secondes)');
  let r;
  try { r = await lireFichier(fichier, p => etat(`Lecture… ${p} %`)); } catch (err) { etat(err?.name === 'PasswordException' ? 'Ce PDF est protégé par un mot de passe.' : 'Lecture impossible : ' + (err?.message || err)); return; }
  if (!$('f-fiche') || !$('doc')) return;       // fiche fermée entre-temps
  etat(''); $('doc').value = '';
  const t = tiroir((nouvelle || els.get('f:' + choisie)).tiroir), cibles = placer(t, r, !$('c--titre').value.trim()), d = $('reglage');
  const choixCible = (c, id) => `<select ${id}>${[['', 'Ne pas garder'], ['@titre', 'Titre'], ...t.champs.map(x => [x.cle, x.libelle.split(' (')[0]]), ['@note', 'Dans la note']].map(([k, n]) => `<option value="${esc(k)}" ${k === c ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>`;
  const adresse = fichier.type.startsWith('image/') ? URL.createObjectURL(fichier) : '';
  d.innerHTML = `<div class="envoi relire"><h2>Relis avant de remplir${r.type ? ' · ' + esc(r.type) : ''}</h2><p class="note-info">Corrige si besoin, et choisis à droite où ranger chaque donnée. Le document reste sur ce PC : il n'est ni envoyé, ni joint à la fiche.</p>
    <div class="lignes">${adresse ? `<img src="${adresse}" alt="Document lu">` : ''}
    ${r.elements.map((x, i) => `<div class="lu"><span class="note-info">${esc(x.libelle)}${x.sur ? ' · ✓ clé vérifiée' : ''}</span><input data-lu="${i}" value="${esc(x.valeur)}" aria-label="${esc(x.libelle)}">${choixCible(cibles[i], `data-vers="${i}" aria-label="Ranger ${esc(x.libelle)} dans"`)}</div>`).join('') || `<p>${r.lignes.length ? 'Rien reconnu d\'office : range les lignes lues toi-même.' : 'Aucun texte lu. Essaie une photo plus nette, sans reflet.'}</p>`}
    ${r.lignes.length ? `<details ${r.elements.length ? '' : 'open'}><summary>Toutes les lignes lues (${r.lignes.length})</summary>${r.lignes.map((x, i) => `<div class="lu brute"><span>${esc(x)}</span>${choixCible('', `data-ligne="${i}" aria-label="Ranger cette ligne dans"`)}</div>`).join('')}</details>` : ''}</div>
    <div class="boutons"><button type="button" id="doc-remplir">Remplir la fiche</button><button type="button" class="second" id="r-annuler">Annuler</button></div></div>`;
  d.lecture = { r, t }; d.addEventListener('close', () => { if (adresse) URL.revokeObjectURL(adresse); }, { once: true }); d.showModal();
}
function remplirDepuisLecture() {
  const d = $('reglage'), { r, t } = d.lecture, m = {}, note = []; let titre = '';
  const mettre = (c, v, libelle) => { v = v.trim(); if (!v || !c) return;
    if (c === '@titre') titre = (titre + ' ' + v).trim(); else if (c === '@note') note.push((libelle ? libelle + ' : ' : '') + v);
    else { const ty = t.champs.find(x => x.cle === c)?.type, x = ty === 'DATE' ? dateLue(v) || v : ty === 'NOMBRE' ? montants(v).at(-1) || v : v; m[c] = m[c] && ty !== 'DATE' && ty !== 'NOMBRE' ? m[c] + ' ' + x : x; } };
  r.elements.forEach((x, i) => mettre(d.querySelector(`[data-vers="${i}"]`).value, d.querySelector(`[data-lu="${i}"]`).value, x.libelle));
  r.lignes.forEach((x, i) => mettre(d.querySelector(`[data-ligne="${i}"]`)?.value, x, ''));
  d.close();
  for (const [c, v] of Object.entries(m)) { const e = $('c-' + c); if (!e) continue; e.value = v; if (c === t.champGroupe && $('pastilles')) rangerDans(t, v); }
  if (titre) $('c--titre').value = titre;
  if (note.length) $('c--contenu').value = [$('c--contenu').value.trim(), ...note].filter(Boolean).join('\n');
  const o = document.querySelector('#f-fiche details.options'); if (o) o.open = true;
  majApercu(); modifie = true; toast('Rempli : vérifie, puis « Enregistrer »');
}

// ---------- Journal ----------
// Brouillons : ce qui est tapé pour un jour sans être enregistré. Gardés sur ce PC, chiffrés, jamais envoyés à l'agenda.
let brouillons = null;
async function chargerBrouillons() {
  if (brouillons) return;
  brouillons = {};
  try { const x = memoire('brouillons', null); if (x) brouillons = JSON.parse(await cles.dechiffrer(x.d, x.iv)); } catch { /* autre phrase secrète : on repart de zéro */ }
}
async function retenirBrouillons() { retenir('brouillons', await cles.chiffrer(JSON.stringify(brouillons))); }
function garderBrouillon() {
  const v = $('j-note').value;
  if (v === (els.get('j:' + jour)?.note || '')) delete brouillons[jour]; else brouillons[jour] = v;
  retenirBrouillons(); $('j-brouillon').hidden = brouillons[jour] === undefined;
}
const aujourdhui = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
let jour = aujourdhui();

function afficherJournal() {
  const j = els.get('j:' + jour) || { t: 'jour', u: jour, date: jour, libelles: '', note: '' };
  const titres = j.libelles ? j.libelles.split('|').filter(Boolean) : [];
  const boutons = [...els.entries()].filter(([k]) => k.startsWith('b:')).map(([, o]) => o).sort((a, b) => a.ordre - b.ordre);
  const groupes = new Map();
  boutons.forEach(b => groupes.set(b.groupe || 'Autres', [...(groupes.get(b.groupe || 'Autres') || []), b]));
  $('liste').innerHTML = `<div class="titre-liste"><h2>📅 Journal</h2></div>
    <div class="jour-nav"><button class="second" id="j-avant" aria-label="Jour précédent">‹</button>
    <input type="date" id="j-date" value="${jour}"><button class="second" id="j-apres" aria-label="Jour suivant">›</button><button class="second" id="j-auj">Aujourd'hui</button></div>
    <p class="note-info">Clic : ajoute le mot dans la note. Clic droit : le met dans le titre de l'agenda.</p>
    ${[...groupes].map(([g, bs]) => `<div class="note-info">${esc(g)}</div><div class="pilules">${bs.map(b =>
      `<button class="pilule ${titres.includes(b.libelle) ? 'on' : ''}" data-mot="${esc(b.libelle)}">${esc(b.libelle)}</button>`).join('')}</div>`).join('')}
    <label class="note-info">Titre agenda : <strong id="j-titres">${esc(titres.join(', ') || '—')}</strong></label>
    <p class="note-info" id="j-brouillon" ${brouillons?.[jour] === undefined ? 'hidden' : ''}>📝 <strong>Brouillon</strong> : gardé sur ce PC, pas encore enregistré. <button class="lien" id="j-effacer">Effacer</button></p>
    <textarea id="j-note" placeholder="Note du jour">${esc(brouillons?.[jour] ?? j.note)}</textarea>
    <div class="boutons"><button id="j-enregistrer">Enregistrer la journée</button></div>
    <p class="note-info">Quand tu valides la journée, le téléphone la met dans Google Agenda à sa prochaine synchro (30 minutes environ, ou en ouvrant l'appli). Ce que tu changes dans l'agenda revient ici de la même façon.</p>
    ${Object.keys(brouillons || {}).some(d => d !== jour) ? `<div class="note-info">Brouillons à terminer</div><div class="pilules">${Object.keys(brouillons).filter(d => d !== jour).sort().reverse().map(d => `<button class="pilule" data-brouillon="${esc(d)}">📝 ${esc(d.split('-').reverse().join('/'))}</button>`).join('')}</div>` : ''}`;
  $('detail').innerHTML = '';
}

function decalerJour(n) { const d = new Date(jour + 'T12:00'); d.setDate(d.getDate() + n); jour = d.toISOString().slice(0, 10); afficherJournal(); }

// ---------- Événements ----------
function toast(t, annulable = false) { const e = $('toast'); e.innerHTML = `<span>${esc(t)}</span>${annulable ? '<button type="button" id="toast-annuler">↩ Annuler</button>' : ''}`; e.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => e.hidden = true, annulable ? 8000 : 2500); }
async function copier(t) { try { await navigator.clipboard.writeText(t); toast('Copié'); } catch { toast('Copie impossible'); } }
function tout() { modifie = false; rubriques(); afficherListe(); afficherDetail(); }
const peutQuitter = () => !modifie || (confirm('Quitter sans enregistrer ?') && ((modifie = false), true));
function ouvrir(u) { choisie = u; edition = false; onglet = null; $('appli').classList.add('voir-detail'); afficherListe(); afficherDetail(); }

document.addEventListener('keydown', e => {
  if (e.key === 'Escape') $('menu-flottant').hidden = true;
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('.tete[role=button]')) { e.preventDefault(); e.target.click(); }
});
document.addEventListener('scroll', () => { $('menu-flottant').hidden = true; }, true);
document.addEventListener('click', async e => {
  const mi = e.target.closest('[data-mi]'), flottant = $('menu-flottant'); flottant.hidden = true;
  if (mi) return flottant.actions[+mi.dataset.mi][1]();
  if (e.target.dataset?.cocher) {      // case « fait » d'une tâche : coche sans ouvrir la fiche
    e.stopPropagation();
    const f = els.get('f:' + e.target.dataset.cocher), champs = { ...(f.champs || {}) };
    if (e.target.checked) champs.fait = frDate(); else delete champs.fait;
    await operation(`« ${f.titre} » : ${champs.fait ? 'fait' : 'remis à faire'}`, () => sauver([['f:' + f.u, { ...f, champs, modifieLe: Date.now() }]]));
    rubriques(); return afficherSans();
  }
  if (e.target.dataset?.piece !== undefined) {
    const f = els.get('f:' + choisie), l = pieces(f.champs?.pieces), p = l[+e.target.dataset.piece];
    p.ok = e.target.checked; p.date = p.ok ? frDate() : '';
    await sauver([['f:' + f.u, { ...f, champs: { ...f.champs, pieces: ecrirePieces(l) }, modifieLe: Date.now() }]]);
    return afficherDetail();
  }
  const b = e.target.closest('button, .tete[role=button], .ligne, a.retour-parent');
  const sousBouton = x => { const r = x.getBoundingClientRect(); return [r.left, r.bottom + 2]; };
  if (!b) return;
  if (b.dataset.deplier) { const u = b.dataset.deplier; deplies.has(u) ? deplies.delete(u) : deplies.add(u); afficherSans(); return; }
  if (b.dataset.groupe !== undefined) {
    const m = memoire('replies', {}), l = replies(vue.code), g = b.dataset.groupe;
    m[vue.code] = l.includes(g) ? l.filter(x => x !== g) : [...l, g]; retenir('replies', m); return afficherListe();
  }
  if (b.dataset.menuGroupe !== undefined) return menuGroupe(cheminBloc(b), ...sousBouton(b));
  if (b.dataset.menuFiche) return menuFiche(els.get('f:' + b.dataset.menuFiche), ...sousBouton(b));
  if (b.dataset.menuFichier) return menuFichier(b.dataset.menuFichier, ...sousBouton(b));
  if (b.dataset.fichier) return ouvrirFichier(b.dataset.fichier);
  if (b.dataset.archiver) return demanderArchive(els.get('f:' + b.dataset.archiver));
  if (b.dataset.sousGroupe !== undefined) return nouveauGroupe(tiroir(vue.code), () => afficherSans(), cheminBloc(b));
  if (b.dataset.versGroupe) { const d = $('reglage'); d.close(); return d.versGroupe(JSON.parse(b.dataset.versGroupe)); }
  if (b.dataset.avis !== undefined) {
    const u = b.dataset.avis, ecran = b.dataset.ecran;
    if (u && !fiches().some(f => f.u === u)) return toast('Cette fiche a été supprimée.');
    if (!peutQuitter()) return;
    $('reglage').close(); edition = false; nouvelle = null; $('cherche').value = '';
    if (u) { const f = els.get('f:' + u), p = els.get('f:' + f.parent) || f; vue = { type: 'tiroir', code: p.tiroir }; archives = archivee(p); rubriques(); return ouvrir(u); }
    if (ecran === 'journal' || ecran === 'bilan') { vue = { type: ecran }; choisie = null; return tout(); }
    return toast('À ouvrir sur le téléphone.');
  }
  if (b.dataset.ajout !== undefined) {   // nouvelle fiche déjà rangée dans ce groupe
    if (!peutQuitter()) return;
    const t = tiroir(vue.code), chemin = cheminBloc(b), n = nouvelleFiche(vue.code);
    n.champs = avecChemin(t, n.champs, chemin);
    if (t.code === 'BUDGET' && !['Dépense', 'Rentrée', 'Argent de poche'].includes(chemin[0])) delete n.champs.date;
    nouvelle = n; choisie = null; edition = true; $('appli').classList.add('voir-detail'); $('detail').innerHTML = formulaire(n, t); $('c--titre').focus(); return;
  }
  if (b.dataset.restaurer) { await restaurer(els.get('f:' + b.dataset.restaurer)); toast('Fiche restaurée'); return tout(); }
  if (b.dataset.effacer) { const x = els.get('f:' + b.dataset.effacer); return confirmer(`Effacer « ${x.titre || 'Sans titre'} » pour de bon ?`, 'Impossible à récupérer ensuite, photos comprises.', 'Effacer pour de bon', async () => { await effacer([x]); tout(); }); }
  if (b.dataset.relier) return relier(els.get('f:' + choisie), b.dataset.relier);
  if (b.dataset.par) return envoyer(b.dataset.par);
  if (b.dataset.brouillon) { jour = b.dataset.brouillon; return afficherJournal(); }
  if (b.dataset.moisBudget) { const n = Math.floor(moisVu() / 100) * 12 + moisVu() % 100 - 1 + +b.dataset.moisBudget; moisBudget = Math.floor(n / 12) * 100 + n % 12 + 1; return afficherSans(); }
  if (b.dataset.dansGroupe !== undefined) return rangerDans(tiroir((nouvelle || els.get('f:' + choisie)).tiroir), b.classList.contains('on') ? '' : b.dataset.dansGroupe);
  if (b.dataset.dansChemin) { const t = tiroir((nouvelle || els.get('f:' + choisie)).tiroir); return poserRangement(t, avecChemin(t, champsRangement(t), JSON.parse(b.dataset.dansChemin))); }
  if (b.dataset.dansNouveau !== undefined) { const t = tiroir((nouvelle || els.get('f:' + choisie)).tiroir);
    return nouveauGroupe(t, c => { poserRangement(t, avecChemin(t, champsRangement(t), c)); if (vue.type === 'tiroir') afficherListe(); }, JSON.parse(b.dataset.dansNouveau)); }
  if (b.dataset.menu) return reglerMenu(b.dataset.menu);
  if (b.dataset.auj !== undefined) { b.closest('.avec-date').querySelector('[data-date]').value = frDate(); modifie = true; return; }
  if (b.dataset.calendrier !== undefined) {
    const s = b.closest('.avec-date'), cal = s.querySelector('.cache-date'), n = String(lireDate(s.querySelector('[data-date]').value));
    cal.value = n.length === 8 ? `${n.slice(0, 4)}-${n.slice(4, 6)}-${n.slice(6)}` : aujourdhui();
    try { cal.showPicker(); } catch { cal.focus(); } return;
  }
  if (b.dataset.filtre !== undefined) { filtre = b.dataset.filtre; return afficherListe(); }
  if (b.dataset.archives) { archives = b.dataset.archives === '1'; return afficherListe(); }
  if (b.dataset.semaine) { lundi.setDate(lundi.getDate() + +b.dataset.semaine); return afficherBilan(); }
  if (b.dataset.cal) {
    if (b.dataset.cal === 'replier') retenir('calendrier-ferme', !memoire('calendrier-ferme', false));
    else { const m = moisEcole || new Date(); moisEcole = new Date(m.getFullYear(), m.getMonth() + +b.dataset.cal, 1, 12); }
    return afficherListe();
  }
  if (b.dataset.copie !== undefined) { e.stopPropagation(); return copier(b.dataset.copie); }
  if ((b.closest('#rubriques, header') || b.dataset.aller !== undefined) && b.dataset.code) {
    if (!peutQuitter()) return;
    edition = false; nouvelle = null; archives = false; filtre = ''; deplies.clear();
    vue = b.dataset.code === 'JOURNAL' ? { type: 'journal' } : b.dataset.code === 'BILAN' ? { type: 'bilan' } : b.dataset.code === 'CORBEILLE' ? { type: 'corbeille' } : b.dataset.code === 'REGLAGES' ? { type: 'reglages' } : { type: 'tiroir', code: b.dataset.code };
    choisie = null; $('cherche').value = ''; $('rubriques').classList.remove('ouvert'); $('appli').classList.remove('voir-detail');
    return tout();
  }
  if (b.dataset.u) { e.preventDefault(); if (!peutQuitter()) return; nouvelle = null; return ouvrir(b.dataset.u); }
  if (b.dataset.onglet) { onglet = b.dataset.onglet; return afficherDetail(); }
  if (b.dataset.mot !== undefined) {
    const n = $('j-note'), mot = b.dataset.mot, p = n.selectionStart ?? n.value.length;
    const avant = n.value.slice(0, p).replace(/[\s,]*$/, ''), apres = n.value.slice(p);
    n.value = (avant ? avant + ', ' : '') + mot + apres; garderBrouillon(); n.focus(); n.selectionStart = n.selectionEnd = (avant ? avant.length + 2 : 0) + mot.length;
    return;
  }
  const f = choisie && els.get('f:' + choisie);
  switch (b.id) {
    case 'menu': return $('rubriques').classList.toggle('ouvert');
    case 'retour': $('appli').classList.remove('voir-detail'); return;
    case 'actualiser': return actualiser();
    case 'fermer': localStorage.removeItem('appli-rappel-cles'); location.reload(); return;
    case 'nouvelle': {
      if (!peutQuitter()) return;
      const n = nouvelleFiche(vue.code);
      nouvelle = n; choisie = null; edition = true; $('appli').classList.add('voir-detail'); $('detail').innerHTML = formulaire(n, tiroir(n.tiroir)); return;
    }
    case 'modifier': edition = true; nouvelle = null; return afficherDetail();
    case 'annuler': if (!peutQuitter()) return; edition = false; nouvelle = null; modifie = false; if (!choisie) $('appli').classList.remove('voir-detail'); return afficherDetail();
    case 'famille': {
      const oui = !partagee(f), m = meta();
      await sauver([['f:' + f.u, { ...f, champs: { ...f.champs, partage: oui ? 'oui' : 'non' }, modifieLe: Date.now() }]]);
      m.partagees = oui ? [...(m.partagees || []), f.u] : m.partagees.filter(u => u !== f.u);   // le téléphone confirme à sa prochaine synchro
      toast(oui ? 'Partagée à la prochaine synchro du téléphone' : 'Retirée à la prochaine synchro du téléphone'); return afficherSans();
    }
    case 'deplacer': {                   // dossier ou tâche : du perso au magasin, ou l'inverse ; ses échanges suivent
      const vers = jumelle(f.tiroir);
      await operation(`« ${f.titre} » déplacée`, () => sauver([['f:' + f.u, { ...f, tiroir: vers, modifieLe: Date.now() }]]));
      if (vue.code === f.tiroir) vue = { type: 'tiroir', code: vers };
      return tout();
    }
    case 'archiver': return demanderArchive(f);
    case 'annuler-action': { const o = historique.at(-1); return o && confirmer('Annuler la dernière manipulation ?', o.libelle, 'Annuler cette action', annulerDerniere, '', 'Fermer'); }
    case 'toast-annuler': $('toast').hidden = true; return annulerDerniere();
    case 'cloche': return afficherCloche();
    case 'page-image': { const l = document.createElement('a'); l.href = document.querySelector('#detail canvas[data-page]').toDataURL('image/png'); l.download = (f.titre || 'page').replace(/[\\/:*?"<>|]+/g, '-') + '.png'; l.click(); return; }
    case 'tout-copier': {
      const t = tiroir(f.tiroir);
      return copier([f.titre, ...t.champs.filter(x => f.champs?.[x.cle]).map(x => `${x.libelle} : ${valeur(x, f.champs[x.cle])}`), f.contenu?.trim()].filter(Boolean).join('\n'));
    }
    case 'supprimer': return demanderSuppression(f);
    case 'vider-corbeille': { const l = dansCorbeille(); return confirmer(`Vider la corbeille (${l.length} fiche${l.length > 1 ? 's' : ''}) ?`, 'Impossible à récupérer ensuite, photos comprises.', 'Effacer pour de bon', async () => { await effacer(l); tout(); }); }
    case 'r-confirmer': { const d = $('reglage'); b.disabled = true; try { await d.confirme(); } finally { d.close(); } return; }
    case 'recap': return copier(recap(f)).then(() => toast('Récapitulatif copié'));
    case 'j-avant': return peutQuitter() && decalerJour(-1);
    case 'j-apres': return peutQuitter() && decalerJour(1);
    case 'j-auj': if (peutQuitter()) { jour = aujourdhui(); afficherJournal(); } return;
    case 'creer-contrat': {
      const u = await uidContrat(f), ici = els.get('f:' + u);
      if (ici?.tiroir === 'CORBEILLE') await restaurer(ici);
      await sauver([...(ici ? [] : [['f:' + u, await neuve(f, fiches())]]), ['f:' + f.u, { ...f, champs: { ...f.champs, contrat: u }, modifieLe: Date.now() }]]);
      choisie = u; onglet = null; edition = true; nouvelle = null; rubriques(); afficherListe(); return afficherDetail();
    }
    case 'sauvegarder': return telechargerSauvegarde();
    case 'nouveau-groupe': return nouveauGroupe(tiroir(vue.code), () => afficherSans());
    case 'envoyer': return fenetreEnvoi([f]);
    case 'r-supprimer': return $('reglage').supprimer();
    case 'r-annuler': return $('reglage').close();
    case 'j-effacer': return confirmer(`Effacer le brouillon du ${jour.split('-').reverse().join('/')} ?`, 'Ce que tu as tapé et pas encore enregistré sera perdu.', 'Effacer', async () => { delete brouillons[jour]; await retenirBrouillons(); afficherJournal(); });
    case 'detail-budget': detailBudget = !detailBudget; return afficherSans();
    case 'doc-remplir': return remplirDepuisLecture();
    case 'j-enregistrer': {
      const j = els.get('j:' + jour) || { t: 'jour', u: jour, date: jour, libelles: '', note: '' };
      const d = jour, note = $('j-note').value, garder = async () => { await sauver([['j:' + d, { ...j, note }]]); delete brouillons[d]; await retenirBrouillons(); afficherJournal(); toast('Journée enregistrée'); };
      return j.note.trim() && !note.trim() ? confirmer(`Vider la note du ${d.split('-').reverse().join('/')} ?`, "La note enregistrée sera effacée, dans l'appli et dans l'agenda.", 'Vider la note', garder) : garder();
    }
  }
  if (b.dataset.enfant) {
    nouvelle = nouvelleFiche(b.dataset.enfant, f.u);
    edition = true; $('detail').innerHTML = formulaire(nouvelle, tiroir(nouvelle.tiroir));
  }
});

document.addEventListener('contextmenu', async e => {
  const bande = e.target.closest('.groupe[data-chemin] > .bande'), ligne = e.target.closest('.ligne[data-u]'), fichier = e.target.closest('.vignette');
  if (bande) { e.preventDefault(); return menuGroupe(cheminBloc(bande), e.clientX, e.clientY); }
  if (fichier) { e.preventDefault(); return menuFichier(fichier.querySelector('[data-fichier]').dataset.fichier, e.clientX, e.clientY); }
  if (ligne && !recue(els.get('f:' + ligne.dataset.u))) { e.preventDefault(); return menuFiche(els.get('f:' + ligne.dataset.u), e.clientX, e.clientY); }
  const b = e.target.closest('[data-mot]');
  if (!b) return;
  e.preventDefault();
  const j = els.get('j:' + jour) || { t: 'jour', u: jour, date: jour, libelles: '', note: '' };
  const t = j.libelles ? j.libelles.split('|').filter(Boolean) : [];
  const n = t.includes(b.dataset.mot) ? t.filter(x => x !== b.dataset.mot) : [...t, b.dataset.mot];
  await sauver([['j:' + jour, { ...j, libelles: n.join('|') }]]);     // la note, elle, reste en brouillon
  afficherJournal();
});

let nouvelle = null;
document.addEventListener('submit', async e => {
  e.preventDefault();
  if (e.target.id === 'f-verrou') return deverrouiller();
  if (e.target.id === 'f-reglage') {
    const nom = $('r-nom')?.value.trim() || '', c = teinteLue(e.target);
    await $('reglage').valider(nom, c); $('reglage').close(); return toast('Enregistré : le téléphone le reprend à sa prochaine synchro');
  }
  if (e.target.id !== 'f-fiche') return;
  const base = nouvelle || els.get('f:' + choisie);
  const t = tiroir(base.tiroir), o = { ...lireFormulaire(base, t), modifieLe: Date.now() }, champs = o.champs;
  const teinte = teinteLue(e.target); if (teinte) champs.teinte = teinte; else delete champs.teinte;
  if (modele(base.tiroir) === 'DOSSIER' && !champs.pieces && PIECES[champs.type]) champs.pieces = ecrirePieces(PIECES[champs.type].map(nom => ({ nom, ok: false, date: '' })));
  await operation(`Modification de « ${o.titre} »`, () => sauver([['f:' + o.u, o]]), true);
  if (concerne(o)) await relierContrats();
  choisie = o.u; nouvelle = null; edition = false; if (o.tiroir === vue.code) archives = archivee(o) && modele(o.tiroir) !== 'TACHE'; tout(); toast('Enregistré');
});

document.addEventListener('change', e => {
  if (e.target.dataset.envoi !== undefined) {      // le titre coche ou décoche toute sa fiche, sans recocher les numéros sensibles
    const d = $('reglage'), x = d.lignes[+e.target.dataset.envoi];
    if (x.titre) d.lignes.forEach((y, n) => { if (y.i === x.i && y !== x && !(e.target.checked && y.sensible)) d.querySelector(`[data-envoi="${n}"]`).checked = e.target.checked; });
    return;
  }
  if (e.target.classList.contains('cache-date') && e.target.value) { e.target.closest('.avec-date').querySelector('[data-date]').value = afficheDate(e.target.value); modifie = true; return; }
  if (e.target.id === 'relier' && e.target.value) return relier(els.get('f:' + choisie), e.target.value);
  if (e.target.id === 'import' && e.target.files[0]) return importerFichier(e.target.files[0]);
  if (e.target.id === 'doc' && e.target.files[0]) return lireDocument(e.target.files[0]);
  if (e.target.id === 'ajout-fichiers' && e.target.files.length) return ajouterFichiers([...e.target.files]);
  if (e.target.id === 'photo' && e.target.files[0]) return changerPhoto(e.target.files[0]);
  if (e.target.id === 'j-date' && e.target.value) {
    if (!peutQuitter()) { e.target.value = jour; return; }
 jour = e.target.value; afficherJournal(); }
  if (e.target.id === 'courrier' && e.target.value) {
    const f = els.get('f:' + choisie), texte = courrier(e.target.value, f);
    $('detail').insertAdjacentHTML('beforeend', `<div class="contenu" id="lettre">${esc(texte)}</div>`);
    copier(texte).then(() => toast('Courrier copié : colle-le dans Word ou Gmail'));
    e.target.value = '';
  }
  if (e.target.id === 'c-nature' && nouvelle?.tiroir === 'ECHANGE' && $('c-numero')) {
    $('c-numero').value = enfants(nouvelle.parent).filter(x => x.tiroir === 'ECHANGE' && (x.champs?.nature || '').toLowerCase() === e.target.value.toLowerCase()).length + 1;
  }
});
document.addEventListener('input', e => {
  if (e.target.dataset.autre !== undefined) {      // couleur libre : elle devient une pastille cochée
    const l = e.target.closest('.palette').querySelector('.libre'), r = l.querySelector('input');
    l.hidden = false; l.style.setProperty('--c', e.target.value); r.value = e.target.value.toUpperCase(); r.checked = true;
  }
  if (e.target.id === 'j-note') garderBrouillon();
  if (e.target.closest('#f-fiche')) { modifie = true; majApercu(); }
  if (e.target.dataset.date !== undefined && !(e.inputType || '').startsWith('delete') && e.target.selectionEnd === e.target.value.length) e.target.value = masque(e.target.value);
});
window.addEventListener('beforeunload', e => { if (modifie) e.preventDefault(); });

// Photo d'un enfant : recadrée en carré de 240 px, chiffrée avec sa fiche, visible aussi sur le téléphone.
async function changerPhoto(fichier) {
  const f = els.get('f:' + choisie);
  try {
    const img = await createImageBitmap(fichier), c = Math.min(img.width, img.height), toile = document.createElement('canvas');
    toile.width = toile.height = 240;
    toile.getContext('2d').drawImage(img, (img.width - c) / 2, (img.height - c) / 2, c, c, 0, 0, 240, 240);
    await sauver([['f:' + f.u, { ...f, champs: { ...f.champs, avatar: toile.toDataURL('image/jpeg', 0.82).split(',')[1] }, modifieLe: Date.now() }]]);
    toast('Photo enregistrée'); tout();
  } catch { toast('Photo illisible'); }
}

// Redessine la liste et le détail sans perdre la position ni une saisie en cours.
function afficherSans() { const y = $('liste').scrollTop, z = $('detail').scrollTop; if (vue.type !== 'journal') afficherListe(); if (!edition) afficherDetail(); $('liste').scrollTop = y; $('detail').scrollTop = z; }

$('cherche').addEventListener('input', () => { $('appli').classList.remove('voir-detail'); afficherListe(); });

async function sauver(liste) {
  try { await ecrire(liste); } catch (err) { toast('Pas enregistré : ' + err.message); throw err; }
}

async function actualiser() {
  // Jamais pendant une saisie : elle serait effacée.
  if (edition || modifie || $('liste').contains(document.activeElement) && document.activeElement.matches('input:not([type=checkbox]),textarea')) return;
  try { await charger(); await relierContrats(); rubriques(); if (vue.type === 'journal') afficherJournal(); else afficherSans(); } catch (err) { $('etat').textContent = 'Hors ligne'; }
}

// ---------- Ouverture ----------
async function demarrer() {
  $('verrou').hidden = true; $('appli').hidden = false;
  await chargerBrouillons();
  await charger();
  await relierContrats();
  if (!vue.code && meta()) vue = { type: 'tiroir', code: (meta().accueil.find(a => !['JOURNAL', 'BILAN'].includes(a.code)) || { code: 'NOTE' }).code };
  tout();
  // Toutes les 5 min et au retour sur la page : la page relit tout à chaque fois, et l'offre gratuite de Firestore est limitée par jour.
  let vu = Date.now();
  const relire = () => { if (document.visibilityState === 'visible' && Date.now() - vu > 60000) { vu = Date.now(); actualiser(); } };
  setInterval(relire, 300000); document.addEventListener('visibilitychange', relire);
}

async function deverrouiller() {
  const msg = $('verrou-msg'); msg.textContent = 'Ouverture… (quelques secondes)';
  try {
    cles = await clesDepuisPhrase($('phrase').value);
    if ($('souvenir').checked) localStorage.setItem('appli-rappel-cles', clesEnTexte(cles));
    await demarrer();
    if (!meta()) toast('Aucune donnée pour cette phrase. Vérifie-la, ou synchronise le téléphone.');
  } catch (err) { msg.textContent = 'Impossible d\'ouvrir : ' + err.message; $('verrou').hidden = false; $('appli').hidden = true; }
}

if (!CLE_API) $('verrou-msg').textContent = 'Configuration Firebase manquante.';
const memo = localStorage.getItem('appli-rappel-cles');
if (memo) clesDepuisTexte(memo).then(c => { cles = c; return demarrer(); }).catch(() => localStorage.removeItem('appli-rappel-cles'));
