// Import et sauvegarde, mêmes règles que data/Echange.kt et data/Budget.kt : modifier les deux.
// Rien n'est envoyé d'ici : `importer` rend la liste des éléments à écrire, app.js les chiffre et les enregistre.

/** Même contenu importé = même identifiant, sur téléphone et PC : la synchro n'en garde qu'un. */
export async function uidImport(...morceaux) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(morceaux.join('\u0001')));
  return [...new Uint8Array(h)].slice(0, 16).map(x => x.toString(16).padStart(2, '0')).join('');
}
const texte = v => v === null || v === undefined ? '' : String(v);
const propres = m => Object.fromEntries(Object.entries(m || {}).map(([k, v]) => [k, texte(v)]).filter(([, v]) => v.trim()));
const jourFr = s => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(texte(s)); return m ? `${m[3]}/${m[2]}/${m[1]}` : ''; };

/** Ce que fait `preparee` sur le téléphone : anciens contrats, garantie de 2 ans des objets. */
function preparer(f) {
  const c = Object.fromEntries(Object.entries(propres(f.champs)).map(([k, v]) => [k, v.trim()]));
  if (f.tiroir === 'CONTRAT') {
    const op = c.fournisseur || (c.type || '').split(' (')[0]; delete c.fournisseur; if (op) c.operateur = op;
    if (c.echeance) { c.engagement = c.echeance; delete c.echeance; }
    return { ...f, tiroir: 'ABONNEMENT', champs: c };
  }
  if (f.tiroir === 'OBJET' && !c.garantie && c.achat) {
    const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(c.achat) || (/^\d{4}-/.test(c.achat) ? /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(jourFr(c.achat)) : null);
    if (m) c.garantie = `${m[1] === '29' && +m[2] === 2 ? '28' : m[1].padStart(2, '0')}/${m[2].padStart(2, '0')}/${+m[3] + 2}`;
  }
  return { ...f, champs: c };
}
const memeTitre = (a, b) => a.titre.trim().toLowerCase() === b.titre.trim().toLowerCase();
/** Vrai si [a] contient déjà tout ce qu'apporte [n] (Doublons.contient). */
const contient = (a, n) => a.tiroir === n.tiroir && (a.parent || '') === n.parent && memeTitre(a, n) &&
  Object.entries(n.champs).every(([k, v]) => (a.champs?.[k] || '').trim() === v) && (!n.contenu.trim() || (a.contenu || '').includes(n.contenu.trim()));

const fiche = (u, tiroir, titre, contenu, champs, parent = '') => preparer({ t: 'fiche', u, tiroir, titre, contenu, champs, parent, epingle: false, ordre: 0, creeLe: Date.now(), modifieLe: Date.now() });

/** [els] : tout ce que contient le coffre ; [codes] : rubriques connues. Rend { ecritures, message }. */
export async function importer(racine, els, codes) {
  if (!racine || typeof racine !== 'object') throw new Error('ce fichier ne vient ni de Foyer Mazouz, ni d\'Appli Rappel');
  if (racine.bud_tx || racine.bud_fixed) return importerFoyer(racine, els, codes);
  const liste = racine.fiches || [];
  if (!liste.length && !racine.boutons && !racine.journees) throw new Error('ce fichier ne vient ni de Foyer Mazouz, ni d\'Appli Rappel');
  const inconnus = [...(racine.tiroirs || []).map(t => t.code), ...liste.map(o => o.tiroir || 'NOTE')].filter(c => !codes.has(c));
  if (inconnus.length) throw new Error('ce fichier crée de nouvelles rubriques : importe-le sur le téléphone, elles arriveront ici à la synchro');
  const toutes = [...els].filter(([k]) => k.startsWith('f:')).map(([, o]) => o), connues = toutes.filter(f => f.tiroir !== 'CORBEILLE');
  const parUid = new Map(toutes.map(f => [f.u, f])), refs = {}, jetees = new Set(), ecritures = new Map();
  let nb = 0, fusions = 0, deja = 0, corbeille = 0;
  const poser = f => { ecritures.set('f:' + f.u, f); parUid.set(f.u, f); const i = connues.findIndex(x => x.u === f.u); if (i < 0) connues.push(f); else connues[i] = f; };
  for (const o of [...liste].sort((a, b) => ('parent' in a) - ('parent' in b))) {     // les fiches principales d'abord
    const tiroir = o.tiroir || 'NOTE', titre = texte(o.titre ?? 'Sans titre'), contenu = texte(o.contenu), champs = propres(o.champs), parent = refs[o.parent] || '';
    const uid = o.uid || await uidImport('fiche', tiroir, titre, contenu, parent, ...Object.keys(champs).sort().map(k => `${k}=${champs[k]}`));
    const noter = u => { if (o.ref) refs[o.ref] = u; };
    const connue = parUid.get(uid);
    // Supprimée (ou sa fiche principale) : elle reste dans la corbeille, d'où on peut la restaurer.
    if (jetees.has(o.parent) || connue?.tiroir === 'CORBEILLE') { if (o.ref) jetees.add(o.ref); corbeille++; continue; }
    if (connue) { noter(uid); deja++; continue; }
    if (o.fusionner) {
      const cible = connues.find(f => f.tiroir === tiroir && memeTitre(f, { titre }) && !f.champs?._auteur);
      if (cible) {
        const c = { ...cible.champs }; for (const [k, v] of Object.entries(champs)) if (!(c[k] || '').trim()) c[k] = v;
        const ancien = cible.contenu || '';
        poser(preparer({ ...cible, champs: c, contenu: !contenu.trim() || ancien.includes(contenu) ? ancien : [ancien, contenu].filter(x => x.trim()).join('\n\n'), modifieLe: Date.now() }));
        noter(cible.u); fusions++; continue;
      }
    }
    const f = fiche(uid, tiroir, titre, contenu, champs, parent), jumelle = connues.find(x => contient(x, f));
    if (jumelle) { noter(jumelle.u); deja++; continue; }
    poser(f); noter(uid); nb++;
  }
  const boutons = new Set([...els].filter(([k]) => k.startsWith('b:')).map(([, b]) => b.libelle.toLowerCase()));
  for (const [i, b] of (racine.boutons || []).entries()) {
    const lib = texte(b.libelle); if (!lib.trim() || boutons.has(lib.toLowerCase())) continue;
    boutons.add(lib.toLowerCase());
    const u = await uidImport('bouton', lib); ecritures.set('b:' + u, { t: 'bouton', u, libelle: lib, jours: b.jours || 0, ordre: i, groupe: texte(b.groupe) });
  }
  let jours = 0;
  for (const j of racine.journees || []) {        // une journée déjà remplie n'est jamais remplacée
    const ici = els.get('j:' + j.date); if (!/^\d{4}-\d{2}-\d{2}$/.test(j.date) || ici?.libelles || ici?.note) continue;
    if (!j.libelles && !j.note) continue;
    ecritures.set('j:' + j.date, { t: 'jour', u: j.date, date: j.date, libelles: texte(j.libelles), note: texte(j.note) }); jours++;
  }
  return { ecritures: [...ecritures], message: `${nb} fiches ajoutées, ${fusions} complétées, ${deja} déjà présentes (ignorées)${corbeille ? `, ${corbeille} laissées dans la corbeille` : ''}${jours ? `, ${jours} journées ajoutées au Journal` : ''}.` };
}

// ---------- Foyer Mazouz : seul le budget est lu ----------
const CATS = { logement: 'Logement', energie: 'Énergie, eau', telecom: 'Internet, téléphone', assurance: 'Assurances', credit: 'Crédit', transport: 'Transport, essence', courses: 'Courses',
  enfants: 'Enfants, école', sante: 'Santé', loisirs: 'Loisirs, resto', abos: 'Abonnements', impots: 'Impôts', epargne: 'Épargne', autre: 'Autre' };
const CATS_REVENUS = { salaire: 'Salaire', aides: 'CAF, aides', autre: 'Autre revenu' };

async function importerFoyer(racine, els, codes) {
  if (!codes.has('BUDGET')) throw new Error('la rubrique Budget n\'est pas encore arrivée ici : installe la dernière version sur le téléphone, puis Réglages › Synchroniser maintenant');
  const connus = new Set([...els].filter(([k, o]) => k.startsWith('f:') && o.champs?.foyer).map(([, o]) => o.champs.foyer)), ecritures = [];
  let deja = 0, laissees = 0;
  const table = n => (Array.isArray(racine[n]) ? racine[n] : []).filter(o => o && typeof o === 'object');
  const nb = v => { const s = texte(v).trim(); return s && Number.isFinite(+s) ? (+s).toFixed(2).replace('.', ',') : ''; };
  const qui = o => !texte(o.owner).trim() || o.owner === 'commun' ? 'Foyer' : texte(o.owner);
  const categorie = (o, revenu) => revenu ? CATS_REVENUS[o.category] || 'Autre revenu' : CATS[o.category] || 'Autre';
  const separe = table('settings')[0]?.bud_mode === 'separe';
  const garder = o => separe || qui(o) === 'Foyer' || (laissees++, false);     // budget unique : les anciens budgets personnels sont cachés là-bas aussi
  const poser = async (ref, titre, champs, contenu = '') => {
    const u = await uidImport('foyer', ref);
    if (connus.has(ref) || els.has('f:' + u)) { deja++; return; }
    connus.add(ref); ecritures.push(['f:' + u, fiche(u, 'BUDGET', titre, contenu, { ...champs, foyer: ref })]);
  };
  for (const o of table('bud_fixed').filter(garder)) {
    const rev = o.kind === 'revenu', payes = table('bud_paid').filter(p => texte(p.fixed_id) === texte(o.id)).map(p => texte(p.ym)).sort();
    await poser('fixe:' + texte(o.id), texte(o.name).trim() ? texte(o.name) : categorie(o, rev), { nature: rev ? 'Revenu fixe' : 'Charge fixe', montant: nb(o.amount), categorie: categorie(o, rev),
      frequence: o.freq === 'an' ? 'Une fois par an' : 'Chaque mois', jour: o.day, mois: o.month, payepar: o.paid_by, budget: qui(o), payes: payes.map(x => `${x.slice(5)}/${x.slice(0, 4)}`).join(', ') },
      (Array.isArray(o.lines) ? o.lines : []).filter(Boolean).map(l => [texte(l.label), texte(l.who), nb(l.amount) + ' €'].filter(x => x.trim()).join(' | ')).join('\n'));
  }
  for (const o of table('bud_tx').filter(x => texte(x.kind).startsWith('poche') || garder(x))) {
    const k = texte(o.kind), rev = k === 'revenu', poche = k.startsWith('poche'), cat = poche ? (k === 'poche_in' ? 'Versé' : 'Dépensé') : categorie(o, rev);
    await poser('mvt:' + texte(o.id), texte(o.label).trim() ? texte(o.label) : cat, { nature: poche ? 'Argent de poche' : rev ? 'Rentrée' : 'Dépense', montant: nb(o.amount), categorie: cat, date: jourFr(o.day), payepar: o.paid_by, budget: qui(o) });
  }
  for (const o of table('bud_goals').filter(garder)) await poser('obj:' + texte(o.id), texte(o.name), { nature: "Objectif d'épargne", montant: nb(o.target), epargne: nb(o.saved), date: jourFr(o.due), budget: qui(o) });
  for (const o of table('bud_caps').filter(garder)) { const c = categorie(o, false); await poser(`plafond:${texte(o.owner)}:${texte(o.category)}`, c, { nature: 'Plafond par mois', montant: nb(o.amount), categorie: c, budget: qui(o) }); }
  for (const o of table('bud_pocket')) await poser('poche:' + texte(o.member), 'Argent de poche de ' + texte(o.member), { nature: 'Argent de poche', montant: nb(o.amount), categorie: 'Réglage', frequence: 'Par ' + (texte(o.freq).trim() ? o.freq : 'semaine'), budget: o.member });
  return { ecritures, message: `Budget de Foyer Mazouz : ${ecritures.length} fiches ajoutées, ${deja} déjà présentes${laissees ? `, ${laissees} d'un ancien budget personnel laissées de côté` : ''}. Le reste du fichier n'a pas été lu.` };
}

/** Même format que la sauvegarde du téléphone : l'un relit celle de l'autre. */
export function sauvegarde(els) {
  const de = p => [...els].filter(([k]) => k.startsWith(p)).map(([, o]) => o);
  return { version: 1,
    fiches: de('f:').filter(f => f.tiroir !== 'CORBEILLE' && !f.champs?._auteur).map(f => ({ ref: f.u, uid: f.u, tiroir: f.tiroir, titre: f.titre, contenu: f.contenu || '', champs: f.champs || {}, ...(f.parent ? { parent: f.parent } : {}) })),
    boutons: de('b:').map(b => ({ libelle: b.libelle, jours: b.jours, groupe: b.groupe || '' })),
    journees: de('j:').map(j => ({ date: j.date, libelles: j.libelles, note: j.note })) };
}
