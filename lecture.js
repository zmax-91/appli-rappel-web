// Lecture d'un document (photo ou PDF) dans le navigateur : le fichier n'est envoyé nulle part.
// « analyser » est jumelle de util/Lecture.kt (téléphone) : garder les mêmes règles des deux côtés.
const ici = f => new URL('./lecture/' + f, import.meta.url).href;

// ---------- Du fichier au texte ----------
async function pagesPdf(fichier) {
  const pdf = await import('./lecture/pdf.min.mjs');
  pdf.GlobalWorkerOptions.workerSrc = ici('pdf.worker.min.mjs');
  const doc = await pdf.getDocument({ data: await fichier.arrayBuffer(), isEvalSupported: false }).promise, pages = [];
  for (let n = 1; n <= Math.min(doc.numPages, 3); n++) {
    const p = await doc.getPage(n), mots = (await p.getTextContent()).items.filter(x => x.str?.trim());
    if (mots.reduce((s, x) => s + x.str.length, 0) > 40) { pages.push({ lignes: rangees(mots) }); continue; }   // vrai texte : pas besoin de lire l'image
    const v1 = p.getViewport({ scale: 1 }), v = p.getViewport({ scale: 2200 / Math.max(v1.width, v1.height) }), toile = document.createElement('canvas');
    toile.width = v.width; toile.height = v.height;
    await p.render({ canvas: toile, canvasContext: toile.getContext('2d'), viewport: v }).promise;
    pages.push({ toile });
  }
  return pages;
}
// Ce qui est à la même hauteur (« Total » … « 45,90 ») est remis sur une ligne.
function rangees(mots) {
  const r = [];
  [...mots].sort((a, b) => b.transform[5] - a.transform[5]).forEach(m => {
    const d = r.at(-1), h = m.height || 8;
    if (d && Math.abs(d[0].transform[5] - m.transform[5]) < h * 0.5) d.push(m); else r.push([m]);
  });
  return r.map(l => l.sort((a, b) => a.transform[4] - b.transform[4]).map(m => m.str).join(' '));
}
async function pageImage(fichier) {
  const img = await createImageBitmap(fichier, { imageOrientation: 'from-image' }), e = Math.min(1, 2600 / Math.max(img.width, img.height)), toile = document.createElement('canvas');
  toile.width = Math.round(img.width * e); toile.height = Math.round(img.height * e);
  toile.getContext('2d').drawImage(img, 0, 0, toile.width, toile.height);
  return [{ toile }];
}
export async function lireFichier(fichier, avancement = () => {}) {
  const pages = /pdf$/i.test(fichier.type) || /\.pdf$/i.test(fichier.name) ? await pagesPdf(fichier) : await pageImage(fichier);
  const lignes = [];
  let lecteur = null;
  try {
    for (const p of pages) {
      if (p.lignes) { lignes.push(...p.lignes); continue; }
      if (!lecteur) {
        const T = (await import('./lecture/tesseract.esm.min.js')).default;
        lecteur = await T.createWorker('fra', 1, { workerPath: ici('worker.min.js'), corePath: ici('').replace(/\/$/, ''), langPath: ici('').replace(/\/$/, ''), workerBlobURL: false, gzip: true,
          logger: m => { if (m.status === 'recognizing text') avancement(Math.round(m.progress * 100)); } });
      }
      lignes.push(...(await lecteur.recognize(p.toile)).data.text.split('\n'));
    }
  } finally { await lecteur?.terminate(); }
  return analyser(lignes);
}

// ---------- Du texte aux données ----------
const D = '[0-9OQDILSBZG]', MOIS = ['janv', 'fevr', 'mars', 'avr', 'mai', 'juin', 'juil', 'aout', 'sept', 'oct', 'nov', 'dec'];
const sans = s => s.normalize('NFD').replace(/\p{Mn}+/gu, '').toLowerCase();
const RE_DATE = /(?<!\d)(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4}|\d{2})(?!\d)|(?<!\d)(\d{2}) (\d{2}) ((?:19|20)\d{2})(?!\d)/g;
const RE_LETTRES = /(?<!\d)(\d{1,2})(?:er)? (janv|fevr|mars|avr|mai|juin|juil|aout|sept|oct|nov|dec)[a-z]*\.? (\d{4})/g;
function jma(j, m, a) {
  a = +a < 100 ? 2000 + +a : +a; const d = new Date(a, m - 1, +j, 12);
  return a >= 1900 && a <= 2100 && d.getMonth() === m - 1 && d.getDate() === +j ? `${String(j).padStart(2, '0')}/${String(m).padStart(2, '0')}/${a}` : '';
}
export function date(s) {
  const b = sans(s);
  for (const g of b.matchAll(RE_DATE)) { const i = g[1] ? 1 : 4, d = jma(g[i], +g[i + 1], g[i + 2]); if (d) return d; }
  for (const g of b.matchAll(RE_LETTRES)) { const d = jma(g[1], MOIS.indexOf(g[2]) + 1, g[3]); if (d) return d; }
  return '';
}
export const montants = s => [...s.matchAll(/(?<![\d.,/])(?:\d{1,3}(?:[ .]\d{3})+|\d+) ?[,.] ?\d{2}(?![\d%]|[.,/]\d| %)/g)].map(m => { const n = m[0].replace(/\D/g, ''); return (n.slice(0, -2).replace(/^0+/, '') || '0') + ',' + n.slice(-2); });
const chiffres = s => s.replace(/[OQD]/g, '0').replace(/[IL]/g, '1').replace(/Z/g, '2').replace(/S/g, '5').replace(/G/g, '6').replace(/B/g, '8');
const cle = s => [...s].reduce((t, c, i) => t + (/\d/.test(c) ? +c : /[A-Z]/.test(c) ? c.charCodeAt(0) - 55 : 0) * [7, 3, 1][i % 3], 0) % 10;
const verifie = (s, c) => chiffres(c) === String(cle(s));
function dateMrz(s, naissance) { const c = chiffres(s), a = +c.slice(0, 2); return jma(c.slice(4, 6), +c.slice(2, 4), naissance && a > new Date().getFullYear() % 100 ? 1900 + a : 2000 + a); }
const casse = s => s.toLowerCase().replace(/(^|[ -])(\p{L})/gu, (_, a, b) => a + b.toUpperCase());
const secuOk = n => n.length === 15 && 97 - Number(n.slice(0, 13).replace('2A', '19').replace('2B', '18')) % 97 === +n.slice(-2);
const ibanOk = s => [...[...(s.slice(4) + s.slice(0, 4))].map(c => /\d/.test(c) ? c : String(c.charCodeAt(0) - 55)).join('')].reduce((r, c) => (r * 10 + +c) % 97, 0) === 1;
const PAYS = { FR: 27, MC: 27, BE: 16, DE: 22, ES: 24, IT: 27, LU: 20, PT: 25, MA: 28, GB: 22, NL: 18, CH: 21, IE: 22, LT: 20 };
const ENSEIGNES = Object.entries({
  Courses: "E.Leclerc|Leclerc|Carrefour|Auchan|Lidl|Aldi|Intermarché|Super U|Hyper U|Monoprix|Franprix|Casino|Picard|Grand Frais|Costco|Action|Cora|Biocoop",
  Logement: 'Leroy Merlin|Castorama|Brico Dépôt|Bricomarché|Bricorama|Ikea|Conforama|But|Truffaut|Jardiland',
  'Transport, essence': 'TotalEnergies|Esso|Shell|Norauto|Feu Vert|Speedy|Midas|Euromaster|Oscaro|SNCF|RATP|Vinci Autoroutes',
  'Internet, téléphone': 'Orange|SFR|Bouygues Telecom|Free Mobile|Sosh|RED by SFR',
  'Énergie, eau': 'EDF|Engie|Veolia|Suez|Eni|Ekwateur|Octopus Energy',
  'Santé': 'Pharmacie|Optic 2000|Krys|Afflelou|Laboratoire',
  'Enfants, école': 'King Jouet|JouéClub|La Grande Récré|Kiabi|Bureau Vallée',
  'Loisirs, resto': "Decathlon|Intersport|McDonald's|Burger King|KFC|Quick|Fnac|Cultura|UGC|Pathé|Restaurant",
  Autre: 'Darty|Boulanger|Amazon|Cdiscount|Yves Rocher|Sephora|Zara|H&M|Miss Numérique|Digit-Photo|Back Market',
}).flatMap(([c, l]) => l.split('|').map(n => [n, c]));
const BANQUES = ['Crédit Mutuel', 'Crédit Agricole', 'BNP Paribas', 'Société Générale', 'LCL', 'La Banque Postale', "Caisse d'Épargne", 'CIC', 'BoursoBank', 'Boursorama', 'Fortuneo', 'Hello bank', 'Revolut', 'N26', 'Banque Populaire', 'Monabanq', 'Attijariwafa', 'CCF'];
const ANGLAIS = 'surname|given names?|place of birth|height|colou?r of eyes|authority|date of issue|date of expiry|expiry date|date of birth|nationality|sex|residence|address';
const RUE = /\b(rue|avenue|av|boulevard|bd|chemin|allee|place|impasse|route|residence|lotissement|quai|square|cours|lieu.dit)\b/;
const litteral = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const luhn = n => [...n].reverse().reduce((s, c, i) => { let x = +c; if (i % 2) { x *= 2; if (x > 9) x -= 9; } return s + x; }, 0) % 10 === 0;

export function analyser(brutes) {
  const l = brutes.map(x => x.normalize('NFC').replace(/\s+/g, ' ').replaceAll('’', "'").trim()).filter(Boolean), b = l.map(sans), tout = b.join('\n'), e = [];
  const poser = (quoi, libelle, v, sur = false) => { const x = (v || '').trim().replace(/^[:\-,/ ]+|[:\-,/ ]+$/g, ''); if (x && !e.some(y => y.quoi === quoi)) e.push({ quoi, libelle, valeur: x, sur: !!sur }); };
  const apres = re => { const r = new RegExp(`(?:^|[^a-z])(?:${re})(?![a-z])`);
    for (let i = 0; i < b.length; i++) { const m = r.exec(b[i]); if (!m) continue;
      const reste = l[i].slice(m.index + m[0].length).replace(new RegExp(`^[^\\p{L}\\d]*(?:(?:${ANGLAIS})[^\\p{L}\\d]*)*`, 'iu'), '');
      return reste.trim() ? reste : l[i + 1] || ''; }
    return ''; };
  const dateApres = re => { const r = new RegExp(re), i = b.findIndex(x => r.test(x)); if (i < 0) return '';
    const m = r.exec(b[i]); return [l[i].slice(m.index + m[0].length), ...l.slice(i + 1, i + 3)].map(date).find(Boolean) || ''; };
  // Lignes codées « <<< »
  const z = l.map(x => x.toUpperCase().replace(/[«‹]/g, '<').replaceAll(' ', '')).filter(x => (x.includes('<') && x.length >= 20) || /^[A-Z0-9<]{28,46}$/.test(x));
  const lu = re => { const r = new RegExp(re); for (const x of z) { const m = r.exec(x); if (m) return m; } return null; };
  let nom = '', prenoms = '', type = null;
  const noms = s => { const p = s.split('<<').filter(x => x.replaceAll('<', '')); nom = (p[0] || '').replaceAll('<', ' ').trim(); prenoms = (p[1] || '').replaceAll('<', ' ').trim(); };
  const pass = lu('^P[A-Z<][A-Z]{3}([A-Z<]+)'), p2 = lu(`^([A-Z0-9<]{9})(${D})[A-Z<]{3}(${D}{6})(${D})[MFX<](${D}{6})(${D})`);
  let c1 = lu(`^[IAC][A-Z<][A-Z]{3}([A-Z0-9<]{9})(${D})`); if (c1 && !verifie(c1[1], c1[2])) c1 = null;
  const c2 = lu(`^(${D}{6})(${D})[MFX<](${D}{6})(${D})[A-Z]{3}`), v1 = lu('^IDFRA([A-Z<]+)'), v2 = lu(`^(${D}{4}[A-Z0-9]{3}${D}{5})(${D})([A-Z<]{14})(${D}{6})(${D})[MF]`);
  const dates = (n, nc, x, xc) => { poser('naissance', 'Né(e) le', dateMrz(n, true), verifie(chiffres(n), nc)); if (x) poser('expire', 'Expire le', dateMrz(x, false), verifie(chiffres(x), xc)); };
  if (pass || p2) { type = 'Passeport'; if (pass) noms(pass[1]); if (p2) { poser('numero', 'Numéro', p2[1].replaceAll('<', ''), verifie(p2[1], p2[2])); dates(p2[3], p2[4], p2[5], p2[6]); } }
  else if (c1 || c2) { type = "Carte d'identité"; const n = lu('^([A-Z]+(?:<[A-Z]+)*<<[A-Z<]+)$'); if (n) noms(n[1]); if (c1) poser('numero', 'Numéro', c1[1].replaceAll('<', ''), true); if (c2) dates(c2[1], c2[2], c2[3], c2[4]); }
  else if (v2) { type = "Carte d'identité"; nom = (v1?.[1] || '').split('<<')[0].replaceAll('<', ' ').trim(); prenoms = v2[3].replace(/<+/g, ' ').trim(); poser('numero', 'Numéro', v2[1], verifie(v2[1], v2[2])); dates(v2[4], v2[5]); }
  const facture = !type && /\bfacture|ticket de caisse|total ttc|net a payer|\btva\b/.test(tout);
  if (!type) type = facture ? 'Facture' : /passeport|passport/.test(tout) ? 'Passeport' : /carte nationale d.identite|identity card|carte d.identite/.test(tout) ? "Carte d'identité" : /permis de conduire|driving licen/.test(tout) ? 'Permis de conduire'
    : /vitale|assurance maladie|securite sociale/.test(tout) ? 'Sécurité sociale' : /certificat d.immatriculation/.test(tout) ? 'Carte grise' : /releve d.identite bancaire|\brib\b|\biban\b/.test(tout) ? 'RIB' : null;
  const identite = ['Passeport', "Carte d'identité", 'Permis de conduire', 'Sécurité sociale'].includes(type);
  for (const m of l.join('\n').matchAll(/(?<!\d)([12])[ .]?(\d{2})[ .]?(\d{2})[ .]?(\d{2}|2[ABab])[ .]?(\d{3})[ .]?(\d{3})(?:[ .]{0,3}(\d{2}))?(?!\d)/g)) {
    const g = m.slice(1).filter(Boolean), ok = secuOk(g.join('').toUpperCase()), mois = +m[3];
    if (ok || (type === 'Sécurité sociale' && ((mois >= 1 && mois <= 12) || mois >= 20))) poser('secu', 'N° de sécurité sociale', g.join(' ').toUpperCase(), ok);
  }
  for (const x of l) for (const m of x.toUpperCase().matchAll(/(?<![A-Z0-9])([A-Z]{2}) ?(\d{2}(?: ?[A-Z0-9])+)/g)) {
    const s = m[0].replaceAll(' ', ''), n = PAYS[s.slice(0, 2)];
    if (n && s.length >= n) { const i = s.slice(0, n); if (ibanOk(i) || /iban/.test(tout)) poser('iban', 'IBAN', i.match(/.{1,4}/g).join(' '), ibanOk(i)); }
  }
  if (type === 'RIB' || e.some(x => x.quoi === 'iban')) {
    const i = b.findIndex(x => /\bbic\b|swift/.test(x));
    if (i >= 0) for (const x of l.slice(i, i + 2)) { const m = /\b[A-Z]{4}(?:FR|MA|BE|LU|DE|ES|IT|MC|LT|GB|NL|PT|CH|IE)[A-Z0-9]{2}(?:[A-Z0-9]{3})?\b/.exec(x); if (m) { poser('bic', 'BIC', m[0]); break; } }
    poser('banque', 'Banque', BANQUES.find(n => new RegExp(`\\b${litteral(sans(n))}\\b`).test(tout)));
    if (type === 'RIB') poser('titulaire', 'Titulaire', apres('titulaires?(?: du compte)?|intitule du compte'));
  }
  if (identite) {
    const permis = type === 'Permis de conduire', mots = s => /\d/.test(s) ? '' : s;
    nom ||= mots(apres('nom(?: de famille| de naissance)?(?! d)' + (permis ? '|1\\.' : ''))); prenoms ||= mots(apres('prenoms?(?:\\(s\\))?' + (permis ? '|2\\.' : '')));
    if (type === 'Sécurité sociale' && !nom) { const i = l.findIndex(x => x.replace(/\D/g, '').length >= 13); if (i > 0) nom = l.slice(0, i).filter(x => /^[\p{L}' \-]{4,}$/u.test(x) && !/vitale|carte|assurance|identif|emise|social|numero/.test(sans(x))).slice(-2).join(' '); }
    poser('titulaire', 'Titulaire', [casse(prenoms.replaceAll(',', '')), nom.toUpperCase()].filter(x => x.trim()).join(' '));
    poser('naissance', 'Né(e) le', dateApres('date de naissance|ne\\(?e?\\)? le|birth|^3\\.'));
    poser('lieu', 'Lieu de naissance', apres('lieu de naissance').replace(RE_DATE, ''));
    const h = /\b([12]) ?[,.m] ?(\d{2}) ?m?\b/.exec(apres('taille')); if (h) poser('taille', 'Taille', `${h[1]},${h[2]} m`);
    const y = apres('couleur des yeux|yeux'); if (y.length < 20) poser('yeux', 'Couleur des yeux', y);
    poser('delivre', 'Délivré le', dateApres('date de delivrance|delivre\\(?e?\\)? le|date of issue|4a\\.?'));
    poser('expire', 'Expire le', dateApres('date d.expiration|expire le|valable jusqu|date of expiry|expiry|4b\\.?'));
    poser('autorite', 'Délivré par', apres('autorite|delivre(?:e)? par|4c'));
    if (type !== 'Sécurité sociale') poser('numero', 'Numéro', /\b(?=[A-Z0-9]*\d)[A-Z0-9]{8,12}\b/.exec(apres('passeport n.{0,2}|n° du document|carte n.{0,2}|document no|numero' + (permis ? '|5\\.' : '')))?.[0]);
  }
  l.forEach((x, i) => { const m = /\b\d{5} +\p{Lu}[\p{L}' \-]+/u.exec(x); if (!m) return;
    const devant = x.slice(0, m.index).replace(/[ ,\-]+$/, ''), rue = RUE.test(sans(devant)) ? devant : l[i - 1] && RUE.test(sans(l[i - 1])) ? l[i - 1] : '';
    if (rue) poser('adresse', facture ? 'Adresse lue' : 'Adresse', rue.replace(/^(adresse|domicile) ?:? ?/i, '') + ', ' + m[0]); });
  if (!identite && type !== 'RIB') {
    let m = '';
    for (const re of [/total ttc|net a payer|montant ttc|total a payer|a payer|montant du\b|montant total/, /^\W*total\b/, /\bcb\b|carte bancaire|especes|montant|\bpaye\b/]) {
      for (let i = 0; i < b.length && !m; i++) if (re.test(b[i]) && (!/\bht\b|\btva\b|sous.?total|remise/.test(b[i]) || b[i].includes('ttc'))) m = montants(l[i]).at(-1) || montants(l[i + 1] || '').at(-1) || '';
      if (m) break;
    }
    m ||= l.filter(x => /€|eur/i.test(x)).flatMap(montants).sort((x, y) => parseFloat(y.replace(',', '.')) - parseFloat(x.replace(',', '.')))[0] || '';
    poser('montant', 'Montant (€)', m);
    if (facture || m) {
      const haut = b.slice(0, 12).join('\n'), ens = ENSEIGNES.find(([n]) => new RegExp(`(?<![a-z])${litteral(sans(n))}(?![a-z])`).test(haut));
      poser('magasin', 'Magasin', ens?.[0] || l.slice(0, 6).find(x => (x.match(/\p{L}/gu) || []).length >= 3 && !/facture|ticket|date|\btel|www|http|@|client|page|\d{5}/.test(sans(x)))?.slice(0, 50));
      if (ens) poser('categorie', 'Catégorie', ens[1]);
      poser('date', 'Date', dateApres('date de (?:la )?facture|date d.emission|facture du|emise? le|date d.achat|^date\\b|\\ble\\b') || l.filter((_, i) => !/echeance|limite|naissance|valable/.test(b[i])).map(date).find(Boolean));
      poser('expire', 'Échéance', dateApres('date d.echeance|date limite|echeance|a payer avant|preleve(?:ment)? le'));
    }
  }
  if (!identite) b.forEach((x, i) => { for (const m of x.matchAll(/\b(facture|commande|contrat|client|dossier|reference|ref)\b\.?\s*(?:n[°ºo]?\.?|numero|num\.?|#)?\s*:?\s*([a-z0-9][a-z0-9\-/]{3,})/g)) {
    if (/\d/.test(m[2]) && !date(m[2])) poser(m[1] === 'facture' || !facture ? 'reference' : 'ref_' + m[1], ('N° de ' + m[1]).replace('N° de ref', 'Réf'), l[i].slice(m.index + m[0].length - m[2].length, m.index + m[0].length)); } });
  const texte = l.join('\n');
  poser('telephone', 'Téléphone', /(?<!\d)(?:(?:\+|00)33[ .\-]?|0)[1-9](?:[ .\-]?\d{2}){4}(?!\d)/.exec(texte)?.[0]);
  poser('email', 'Mail', /[\w.+\-]+@[\w\-]+(?:\.[\w\-]+)+/.exec(texte)?.[0]);
  poser('siret', 'SIRET', [...texte.matchAll(/(?<!\d)\d{3} ?\d{3} ?\d{3} ?\d{5}(?!\d)/g)].map(m => m[0]).find(s => luhn(s.replace(/\D/g, ''))), true);
  poser('immat', 'Immatriculation', /\b[A-HJ-NP-TV-Z]{2}[\- ]\d{3}[\- ][A-HJ-NP-TV-Z]{2}\b/.exec(texte)?.[0].replaceAll(' ', '-'));
  const v = q => e.find(x => x.quoi === q)?.valeur;
  if (type) e.unshift({ quoi: 'type', libelle: 'Type', valeur: type, sur: false });
  poser('titre', 'Titre', !type ? v('magasin') : facture ? v('magasin') || 'Facture' : type === 'RIB' ? [v('banque') || 'RIB', v('titulaire')].filter(Boolean).join(' – ')
    : identite ? [type, casse(prenoms.split(' ')[0]) || v('titulaire')].filter(Boolean).join(' ') : type);
  return { type, elements: e, lignes: l };
}

// ---------- Des données aux champs de la fiche ----------
const CIBLES = {
  montant: /^(montant|prix|somme)/, magasin: /^(magasin|achete chez|fournisseur|operateur|organisme|garage)/, date: /^(date d.achat|date|achete le)$/, reference: /reference|^n° de (contrat|dossier|ligne)/,
  titulaire: /^(titulaire|pour qui|nom)$/, naissance: /ne\(e\) le|naissance$/, lieu: /lieu de naissance/, taille: /^taille$/, yeux: /yeux/, adresse: /^adresse$|^adresse pour/, delivre: /^delivre le/,
  expire: /^(expire|fin de validite|echeance)/, autorite: /^delivre par/, numero: /^numero$/, secu: /secu/, iban: /^iban/, bic: /^bic/, banque: /^banque/, telephone: /telephone/, email: /mail/, ref_client: /^n° client/, ref_contrat: /^n° de (contrat|ligne)/, siret: /siret/, immat: /immatriculation/,
};
const EN_NOTE = ['reference', 'ref_client', 'ref_contrat', 'ref_commande', 'ref_dossier', 'naissance', 'secu', 'iban', 'bic', 'immat', 'expire'];
/** Où va chaque donnée : clé d'un champ, « @titre », « @note » ou « » (pas gardée). */
export function placer(t, r, titreVide) {
  const pris = new Set(), champ = f => t.champs.find(f);
  return r.elements.map(({ quoi }) => {
    if (quoi === 'titre') return titreVide ? '@titre' : '';
    const c = quoi === 'type' ? t.code === 'PAPIER' && champ(x => x.cle === 'type') : quoi === 'categorie' ? t.code === 'BUDGET' && champ(x => x.cle === 'categorie') : quoi === 'secu' && t.code === 'PAPIER' ? champ(x => x.cle === 'numero')
      : CIBLES[quoi] && champ(x => !pris.has(x.cle) && ['date', 'naissance', 'delivre', 'expire'].includes(quoi) === (x.type === 'DATE') && CIBLES[quoi].test(sans(x.libelle.split(' (')[0])));
    if (c && !pris.has(c.cle)) { pris.add(c.cle); return c.cle; }
    return EN_NOTE.includes(quoi) ? '@note' : '';
  });
}
