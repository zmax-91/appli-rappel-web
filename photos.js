// Photos et PDF des fiches : mêmes règles que data/PhotosSynchro.kt. Ils sont dans un coffre à part, chiffrés comme le
// reste, en morceaux ; la fiche ne porte que leurs noms. On ne les télécharge que quand une fiche les montre.
import { PROJET, CLE_API, API } from './config.js';

const RACINE = `projects/${PROJET}/databases/(default)/documents`;
const MORCEAU = 600000, MAX = 12000000, COTE = 1600;
const adresses = new Map();          // nom → promesse d'adresse locale (blob:) ou null
export const estPdf = nom => /\.pdf$/i.test(nom);
export const nomLisible = nom => nom.replace(/\.pdf$/i, '').replace(/^d_\d+_/, '').replaceAll('-', ' ');

const coffre = async cles => (await cles.hmac('coffre-photos')).slice(0, 40);
const id = (cles, nom, i) => cles.idElement(`p:${nom}:${i}`);

async function lire(cles, nom, i) {
  const r = await fetch(`${API}${RACINE}/coffres/${await coffre(cles)}/elements/${await id(cles, nom, i)}?key=${CLE_API}`);
  if (r.status === 404) return null;
  if (!r.ok) throw new Error('serveur ' + r.status);
  const f = (await r.json()).fields || {};
  return { d: f.d?.stringValue || '', iv: f.iv?.stringValue || '', h: f.h?.stringValue || '' };
}

async function telecharger(cles, nom) {
  const premier = await lire(cles, nom, 0), n = parseInt(premier?.h, 10);
  if (!n) return null;
  const morceaux = [];
  for (let i = 0; i < n; i++) {
    const x = i ? await lire(cles, nom, i) : premier;
    if (!x) return null;
    morceaux.push(await cles.dechiffrerOctets(x.d, x.iv));
  }
  return URL.createObjectURL(new Blob(morceaux, { type: estPdf(nom) ? 'application/pdf' : 'image/jpeg' }));
}

/** Adresse locale du fichier, ou null si le téléphone ne l'a pas encore envoyé. */
export function adresse(cles, nom) {
  if (!adresses.has(nom)) adresses.set(nom, telecharger(cles, nom).then(a => { if (!a) adresses.delete(nom); return a; }, e => { adresses.delete(nom); throw e; }));
  return adresses.get(nom);
}

async function reduire(fichier) {
  const img = await createImageBitmap(fichier, { imageOrientation: 'from-image' }), k = Math.min(1, COTE / Math.max(img.width, img.height));
  const toile = document.createElement('canvas'); toile.width = Math.max(1, Math.round(img.width * k)); toile.height = Math.max(1, Math.round(img.height * k));
  toile.getContext('2d').drawImage(img, 0, 0, toile.width, toile.height);
  return new Promise((ok, non) => toile.toBlob(b => b ? ok(b) : non(new Error('image illisible')), 'image/jpeg', 0.8));
}

/** Chiffre et envoie une image (réduite) ou un PDF. Renvoie le nom à mettre dans la fiche. */
export async function envoyer(cles, fichier) {
  const pdf = fichier.type === 'application/pdf' || /\.pdf$/i.test(fichier.name);
  if (!pdf && !fichier.type.startsWith('image/')) throw new Error(`« ${fichier.name} » n'est ni une photo ni un PDF`);
  const b = pdf ? fichier : await reduire(fichier);
  if (b.size > MAX) throw new Error(`« ${fichier.name} » dépasse 12 Mo`);
  const propre = fichier.name.replace(/\.[^.]*$/, '').normalize('NFD').replace(/\p{Mn}/gu, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'document';
  const nom = pdf ? `d_${Date.now()}_${propre}.pdf` : `p_${Date.now()}_${Math.floor(Math.random() * 10000)}.jpg`;
  const o = new Uint8Array(await b.arrayBuffer()), n = Math.max(1, Math.ceil(o.length / MORCEAU));
  for (let i = n - 1; i >= 0; i--) {        // le premier en dernier : sans lui, le fichier compte comme pas encore arrivé
    const e = await cles.chiffrerOctets(o.slice(i * MORCEAU, (i + 1) * MORCEAU));
    const champs = { d: { stringValue: e.d }, iv: { stringValue: e.iv }, h: { stringValue: String(n) }, maj: { integerValue: String(Date.now()) } };
    const r = await fetch(`${API}${RACINE}:commit?key=${CLE_API}`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ writes: [{ update: { name: `${RACINE}/coffres/${await coffre(cles)}/elements/${await id(cles, nom, i)}`, fields: champs } }] }) });
    if (!r.ok) throw new Error('envoi impossible (' + r.status + ')');
  }
  adresses.set(nom, Promise.resolve(URL.createObjectURL(new Blob([o], { type: pdf ? 'application/pdf' : 'image/jpeg' }))));
  return nom;
}
