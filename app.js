// Appli Rappel, version PC. Lit et écrit les mêmes données que le téléphone, chiffrées de bout en bout.
// Le serveur (Firestore) ne reçoit que du texte chiffré : la phrase secrète ne quitte jamais ce navigateur.
import { PROJET, CLE_API, API } from './config.js';
import { clesDepuisPhrase, clesDepuisTexte, clesEnTexte } from './crypto.js';

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const RACINE = `projects/${PROJET}/databases/(default)/documents`;


let cles = null;
const els = new Map();          // cle ("f:uid", "b:uid", "j:date", "m:tiroirs") → objet déchiffré
let vue = { type: 'tiroir', code: null }, choisie = null, edition = false, onglet = null;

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

async function ecrire(liste) {           // liste de [cle, objet | null (= supprimer)]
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
  for (const [cle, o] of liste) o ? els.set(cle, o) : els.delete(cle);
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
const tiroir = code => meta()?.tiroirs.find(t => t.code === code) || { code, nom: code, icone: '📄', couleur: '#60A5FA', champs: [], libelleContenu: 'Notes' };
const fiches = () => [...els.entries()].filter(([k]) => k.startsWith('f:')).map(([, o]) => o);
const enfants = u => fiches().filter(f => f.parent === u).sort((a, b) => (a.ordre - b.ordre) || (b.creeLe - a.creeLe));
const pale = hex => hex + '33';
const nomLigne = (f, t) => (t.champLigne && f.champs?.[t.champLigne]) || f.titre || 'Sans titre';
const tri = (a, b) => (b.epingle - a.epingle) || ((a.ordre || 0) - (b.ordre || 0)) || a.titre.localeCompare(b.titre, 'fr', { sensitivity: 'base' });

function resume(f, t) {
  const c = f.champs || {}, nom = nomLigne(f, t);
  const parts = t.champs.filter(x => x.cle !== t.champCopie && x.cle !== t.champGroupe && x.cle !== t.champLigne && c[x.cle])
    .slice(0, 3).map(x => c[x.cle]);
  if (nom !== f.titre && f.titre) parts.unshift(f.titre);
  const premiere = (f.contenu || '').split('\n').find(l => l.trim() && !l.includes('|'));
  if (premiere) parts.push(premiere.trim());
  return parts.join(' · ');
}

// ---------- Affichage ----------
function rubriques() {
  const m = meta();
  const liste = (m?.accueil || []).filter(a => a.code !== 'BILAN');
  if (!liste.some(a => a.code === 'JOURNAL')) liste.unshift({ code: 'JOURNAL', nom: 'Journal du jour' });
  $('rubriques').innerHTML = liste.map(a => {
    const t = a.code === 'JOURNAL' ? { icone: '📅', couleur: '#38BDF8' } : tiroir(a.code);
    const n = a.code === 'JOURNAL' ? '' : fiches().filter(f => f.tiroir === a.code && !f.parent).length || '';
    const actif = vue.type === 'journal' ? a.code === 'JOURNAL' : vue.code === a.code;
    return `<button data-code="${esc(a.code)}" class="${actif ? 'actif' : ''}" style="--c:${esc(pale(t.couleur))}">
      <span>${esc(t.icone)}</span><span>${esc(a.nom)}</span><span class="n">${n}</span></button>`;
  }).join('');
}

function ligneHtml(f, t, sur = '') {
  const c = f.champs || {}, nom = nomLigne(f, t), val = t.champCopie ? c[t.champCopie] : '';
  return `<div class="ligne ${choisie === f.u ? 'actif' : ''}" data-u="${esc(f.u)}">
    <div class="txt">${sur ? `<div class="sur">${esc(sur)}</div>` : ''}<div class="t">${esc(nom)}</div>
    ${val && val !== nom ? `<div class="val">${esc(val)}</div>` : ''}<div class="det">${esc(resume(f, t))}</div></div>
    ${val ? `<button class="copie" data-copie="${esc(val)}" title="Copier" aria-label="Copier ${esc(nom)}">⧉</button>` : ''}</div>`;
}

function afficherListe() {
  const q = $('cherche').value.trim().toLowerCase();
  if (!meta()) {
    $('liste').innerHTML = `<p class="vide">Rien encore ici. Sur le téléphone : Réglages › Version PC › Synchroniser maintenant.</p>`;
    return;
  }
  if (q) {
    const r = fiches().filter(f => (f.titre + ' ' + f.contenu + ' ' + Object.values(f.champs || {}).join(' ')).toLowerCase().includes(q))
      .sort(tri).slice(0, 200);
    $('liste').innerHTML = `<div class="titre-liste"><h2>${r.length} résultat${r.length > 1 ? 's' : ''}</h2></div>` +
      (r.map(f => { const t = tiroir(f.tiroir); return ligneHtml(f, t, t.icone + ' ' + t.nom); }).join('') || '<p class="vide">Rien trouvé.</p>');
    return;
  }
  if (vue.type === 'journal') { afficherJournal(); return; }
  const t = tiroir(vue.code);
  const liste = fiches().filter(f => f.tiroir === t.code && !f.parent).sort(tri);
  let html = `<div class="titre-liste"><h2>${esc(t.icone)} ${esc(t.nom)}</h2><button id="nouvelle">+ Ajouter</button></div>`;
  if (!liste.length) html += '<p class="vide">Aucune fiche pour l\'instant.</p>';
  else if (!t.champGroupe) html += liste.map(f => ligneHtml(f, t)).join('');
  else {
    const groupes = new Map();
    liste.forEach(f => { const g = (f.champs?.[t.champGroupe] || '').trim(); groupes.set(g, [...(groupes.get(g) || []), f]); });
    const noms = [...groupes.keys()].sort((a, b) => (!a) - (!b) || a.localeCompare(b, 'fr'));
    html += noms.map(g => {
      const fs = groupes.get(g);
      if (fs.length === 1 && g) return ligneHtml(fs[0], t, g);
      return `<details class="groupe" open><summary>${esc(g || 'Sans groupe')}<span class="n">${fs.length}</span></summary>${fs.map(f => ligneHtml(f, t)).join('')}</details>`;
    }).join('');
  }
  $('liste').innerHTML = html;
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

function afficherDetail() {
  const d = $('detail');
  const f = choisie && els.get('f:' + choisie);
  if (!f) { d.innerHTML = vue.type === 'journal' ? '' : '<p class="vide">Choisis une fiche à gauche.</p>'; return; }
  const t = tiroir(f.tiroir);
  if (edition) { d.innerHTML = formulaire(f, t); return; }
  const c = f.champs || {};
  const notes = t.libelleContenu === 'Notes' ? 'Notes & photos' : t.libelleContenu;
  const ongs = [...new Set(t.champs.filter(x => c[x.cle]).map(x => x.onglet))];
  if (f.contenu?.trim() && !ongs.includes(notes)) ongs.push(notes);
  if (!ongs.includes(onglet)) onglet = ongs[0];
  const parent = f.parent && els.get('f:' + f.parent);
  let html = `<div class="fiche">${parent ? `<a href="#" data-u="${esc(parent.u)}" class="retour-parent">‹ ${esc(parent.titre)}</a>` : ''}
    <h2>${esc(t.icone)} ${esc(f.titre || 'Sans titre')}</h2>
    <div class="actions"><button id="modifier">Modifier</button><button class="second" id="tout-copier">Tout copier</button>
    ${matchMedia('(max-width:1000px)').matches ? '<button class="second" id="retour">‹ Retour</button>' : ''}<button class="danger" id="supprimer">Supprimer</button></div>`;
  if (ongs.length > 1) html += `<div class="onglets">${ongs.map(o => `<button data-onglet="${esc(o)}" class="${o === onglet ? 'actif' : ''}">${esc(o)}</button>`).join('')}</div>`;
  html += t.champs.filter(x => c[x.cle] && x.onglet === onglet).map(x =>
    `<div class="champ"><span class="l">${esc(x.libelle)}</span><span class="v">${esc(c[x.cle])}</span>
     <button class="copie" data-copie="${esc(c[x.cle])}" title="Copier" aria-label="Copier ${esc(x.libelle)}">⧉</button></div>`).join('');
  if (onglet === notes && f.contenu?.trim()) html += contenuHtml(f.contenu);
  for (const te of meta().tiroirs.filter(x => x.enfantDe === t.code)) {
    const es = enfants(f.u).filter(e => e.tiroir === te.code);
    html += `<div class="enfants"><h3>${esc(te.icone)} ${esc(te.nom)} <span class="note-info">${es.length}</span>
      <button data-enfant="${esc(te.code)}">+ Ajouter</button></h3>${es.map(e => ligneHtml(e, te)).join('') || '<p class="vide">Rien pour l\'instant.</p>'}</div>`;
  }
  d.innerHTML = html + '</div>';
}

function formulaire(f, t) {
  const c = f.champs || {};
  const champ = x => {
    const v = esc(c[x.cle] || ''), id = 'c-' + x.cle;
    const input = x.type === 'LONG' ? `<textarea id="${id}" style="min-height:90px">${v}</textarea>`
      : `<input id="${id}" value="${v}" ${x.type === 'DATE' ? 'placeholder="jj/mm/aaaa"' : ''} ${x.type === 'NOMBRE' ? 'inputmode="decimal"' : ''}>`;
    return `<label>${esc(x.libelle)}${input}</label>`;
  };
  return `<form class="form fiche" id="f-fiche"><h2>${f.titre ? 'Modifier' : 'Nouvelle fiche'} · ${esc(t.nom)}</h2>
    <label>Titre<input id="c--titre" value="${esc(f.titre)}" required></label>
    ${t.champs.map(champ).join('')}
    <label>${esc(t.libelleContenu)}<textarea id="c--contenu">${esc(f.contenu)}</textarea></label>
    <p class="note-info">Astuce : une ligne « a | b | c » s'affiche en tableau.</p>
    <div class="boutons"><button type="submit">Enregistrer</button><button type="button" class="second" id="annuler">Annuler</button></div></form>`;
}

// ---------- Journal ----------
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
    <input type="date" id="j-date" value="${jour}"><button class="second" id="j-apres" aria-label="Jour suivant">›</button></div>
    <p class="note-info">Clic : ajoute le mot dans la note. Clic droit : le met dans le titre de l'agenda.</p>
    ${[...groupes].map(([g, bs]) => `<div class="note-info">${esc(g)}</div><div class="pilules">${bs.map(b =>
      `<button class="pilule ${titres.includes(b.libelle) ? 'on' : ''}" data-mot="${esc(b.libelle)}">${esc(b.libelle)}</button>`).join('')}</div>`).join('')}
    <label class="note-info">Titre agenda : <strong id="j-titres">${esc(titres.join(', ') || '—')}</strong></label>
    <textarea id="j-note" placeholder="Note du jour">${esc(j.note)}</textarea>
    <div class="boutons"><button id="j-enregistrer">Enregistrer la journée</button></div>
    <p class="note-info">L'événement Google Agenda est créé par le téléphone à la prochaine synchro, quand tu valides la journée.</p>`;
  $('detail').innerHTML = '';
}

function decalerJour(n) { const d = new Date(jour + 'T12:00'); d.setDate(d.getDate() + n); jour = d.toISOString().slice(0, 10); afficherJournal(); }

// ---------- Événements ----------
function toast(t) { const e = $('toast'); e.textContent = t; e.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => e.hidden = true, 2500); }
async function copier(t) { try { await navigator.clipboard.writeText(t); toast('Copié'); } catch { toast('Copie impossible'); } }
function tout() { rubriques(); afficherListe(); afficherDetail(); }
function ouvrir(u) { choisie = u; edition = false; onglet = null; $('appli').classList.add('voir-detail'); afficherListe(); afficherDetail(); }

document.addEventListener('click', async e => {
  const b = e.target.closest('button, .ligne, a.retour-parent');
  if (!b) return;
  if (b.dataset.copie !== undefined) { e.stopPropagation(); return copier(b.dataset.copie); }
  if (b.closest('#rubriques') && b.dataset.code) {
    vue = b.dataset.code === 'JOURNAL' ? { type: 'journal' } : { type: 'tiroir', code: b.dataset.code };
    choisie = null; $('cherche').value = ''; $('rubriques').classList.remove('ouvert'); $('appli').classList.remove('voir-detail');
    return tout();
  }
  if (b.dataset.u) { e.preventDefault(); return ouvrir(b.dataset.u); }
  if (b.dataset.onglet) { onglet = b.dataset.onglet; return afficherDetail(); }
  if (b.dataset.mot !== undefined) {
    const n = $('j-note'), mot = b.dataset.mot, p = n.selectionStart ?? n.value.length;
    const avant = n.value.slice(0, p).replace(/[\s,]*$/, ''), apres = n.value.slice(p);
    n.value = (avant ? avant + ', ' : '') + mot + apres; n.focus(); n.selectionStart = n.selectionEnd = (avant ? avant.length + 2 : 0) + mot.length;
    return;
  }
  const f = choisie && els.get('f:' + choisie);
  switch (b.id) {
    case 'menu': return $('rubriques').classList.toggle('ouvert');
    case 'retour': $('appli').classList.remove('voir-detail'); return;
    case 'actualiser': return actualiser();
    case 'fermer': localStorage.removeItem('appli-rappel-cles'); location.reload(); return;
    case 'nouvelle': {
      const n = { t: 'fiche', u: crypto.randomUUID().replaceAll('-', ''), tiroir: vue.code, titre: '', contenu: '', champs: {}, parent: '', epingle: false, ordre: 0, creeLe: Date.now(), modifieLe: Date.now() };
      nouvelle = n; choisie = null; edition = true; $('appli').classList.add('voir-detail'); $('detail').innerHTML = formulaire(n, tiroir(n.tiroir)); return;
    }
    case 'modifier': edition = true; nouvelle = null; return afficherDetail();
    case 'annuler': edition = false; nouvelle = null; return afficherDetail();
    case 'tout-copier': {
      const t = tiroir(f.tiroir);
      return copier([f.titre, ...t.champs.filter(x => f.champs?.[x.cle]).map(x => `${x.libelle} : ${f.champs[x.cle]}`), f.contenu?.trim()].filter(Boolean).join('\n'));
    }
    case 'supprimer':
      if (b.dataset.ok !== '1') { b.dataset.ok = '1'; b.textContent = 'Confirmer la suppression'; return; }
      await sauver([['f:' + f.u, null], ...enfants(f.u).map(x => ['f:' + x.u, null])]);
      choisie = f.parent || null; return tout();
    case 'j-avant': return decalerJour(-1);
    case 'j-apres': return decalerJour(1);
    case 'j-enregistrer': {
      const j = els.get('j:' + jour) || { t: 'jour', u: jour, date: jour, libelles: '', note: '' };
      await sauver([['j:' + jour, { ...j, note: $('j-note').value }]]); toast('Journée enregistrée'); return;
    }
  }
  if (b.dataset.enfant) {
    nouvelle = { t: 'fiche', u: crypto.randomUUID().replaceAll('-', ''), tiroir: b.dataset.enfant, titre: '', contenu: '', champs: {}, parent: f.u, epingle: false, ordre: 0, creeLe: Date.now(), modifieLe: Date.now() };
    edition = true; $('detail').innerHTML = formulaire(nouvelle, tiroir(nouvelle.tiroir));
  }
});

document.addEventListener('contextmenu', async e => {
  const b = e.target.closest('[data-mot]');
  if (!b) return;
  e.preventDefault();
  const j = els.get('j:' + jour) || { t: 'jour', u: jour, date: jour, libelles: '', note: '' };
  const t = j.libelles ? j.libelles.split('|').filter(Boolean) : [];
  const n = t.includes(b.dataset.mot) ? t.filter(x => x !== b.dataset.mot) : [...t, b.dataset.mot];
  await sauver([['j:' + jour, { ...j, note: $('j-note').value, libelles: n.join('|') }]]);
  afficherJournal();
});

let nouvelle = null;
document.addEventListener('submit', async e => {
  e.preventDefault();
  if (e.target.id === 'f-verrou') return deverrouiller();
  if (e.target.id !== 'f-fiche') return;
  const base = nouvelle || els.get('f:' + choisie);
  const t = tiroir(base.tiroir), champs = { ...(base.champs || {}) };
  t.champs.forEach(x => { const v = $('c-' + x.cle).value.trim(); if (v) champs[x.cle] = v; else delete champs[x.cle]; });
  const o = { ...base, titre: $('c--titre').value.trim(), contenu: $('c--contenu').value, champs, modifieLe: Date.now() };
  await sauver([['f:' + o.u, o]]);
  choisie = o.u; nouvelle = null; edition = false; tout(); toast('Enregistré');
});

document.addEventListener('change', e => { if (e.target.id === 'j-date' && e.target.value) { jour = e.target.value; afficherJournal(); } });
$('cherche').addEventListener('input', () => { $('appli').classList.remove('voir-detail'); afficherListe(); });

async function sauver(liste) {
  try { await ecrire(liste); } catch (err) { toast('Pas enregistré : ' + err.message); throw err; }
}

async function actualiser() {
  if (edition) return;
  try { await charger(); tout(); } catch (err) { $('etat').textContent = 'Hors ligne'; }
}

// ---------- Ouverture ----------
async function demarrer() {
  $('verrou').hidden = true; $('appli').hidden = false;
  await charger();
  if (!vue.code && meta()) vue = { type: 'tiroir', code: (meta().accueil.find(a => !['JOURNAL', 'BILAN'].includes(a.code)) || { code: 'NOTE' }).code };
  tout();
  setInterval(() => { if (document.visibilityState === 'visible') actualiser(); }, 60000);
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
