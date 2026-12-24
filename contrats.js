// Lien entre le Budget et « Abonnement & Échéances » : mêmes règles que data/Contrats.kt, modifier les deux.
// La ligne du Budget garde l'identifiant de sa fiche contrat (champ « contrat ») ; le montant reste dans le Budget.
import { uidImport } from './echange.js?v=29';

export const AUCUN = '-';        // lien retiré à la main : on n'en refait pas un tout seul
/** Catégories liées à un organisme : la fiche se crée toute seule. Pour les autres, un bouton. */
const EVIDENTES = ['Logement', 'Énergie, eau', 'Internet, téléphone', 'Assurances', 'Crédit', 'Transport, essence', 'Enfants, école', 'Santé', 'Abonnements', 'Impôts', 'CAF, aides'];
const VIDES = ['les', 'des', 'pour', 'par', 'avec', 'sur', 'une', 'aux', 'mois', 'an', 'ans', 'frais', 'facture', 'compte', 'abonnement', 'contrat'];

const norm = s => (s || '').normalize('NFD').replace(/\p{Mn}+/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const mots = (...s) => s.flatMap(x => norm(x).split(' ')).filter(x => x.length >= 3 && !VIDES.includes(x));
const champ = (f, k) => f.champs?.[k] || '', aMoi = f => !f.champs?._auteur;

export const concerne = f => f.tiroir === 'BUDGET' && aMoi(f) && ['Charge fixe', 'Revenu fixe'].includes(champ(f, 'nature'));
export const contrats = toutes => toutes.filter(f => f.tiroir === 'ABONNEMENT' && aMoi(f));
export const contratDe = (b, toutes) => champ(b, 'contrat').length > 1 ? contrats(toutes).find(f => f.u === b.champs.contrat) : undefined;
export const lignesDe = (c, toutes) => c.tiroir === 'ABONNEMENT' ? toutes.filter(f => f.tiroir === 'BUDGET' && champ(f, 'contrat') === c.u) : [];
export const uidContrat = b => uidImport('contrat', b.u);

/** Ce qu'il faut faire de chaque ligne du Budget qui n'a pas encore été reliée. */
export function plan(toutes) {
  const fs = contrats(toutes).filter(f => !champ(f, 'archive')), lies = new Set(toutes.filter(f => f.tiroir === 'BUDGET').map(f => champ(f, 'contrat')));
  const lignes = toutes.filter(f => concerne(f) && !champ(f, 'archive') && !champ(f, 'contrat').trim());
  const memeNom = (b, f) => { const n = norm(f.titre); return !!n && (n === norm(b.titre) || n === norm(champ(b, 'magasin'))); };
  return lignes.map(b => {
    const fortes = fs.filter(f => memeNom(b, f)), m = mots(b.titre, champ(b, 'magasin'));
    const sure = fortes.length === 1 && !lies.has(fortes[0].u) && lignes.filter(x => memeNom(x, fortes[0])).length === 1 ? fortes[0] : null;
    const faibles = fs.filter(f => !fortes.includes(f) && !lies.has(f.u) && mots(f.titre, champ(f, 'operateur')).some(x => m.includes(x)));
    const propositions = [...fortes, ...faibles], evidente = EVIDENTES.includes(champ(b, 'categorie'));
    return { budget: b, sure, propositions, aCreer: evidente && !propositions.length, aRelier: evidente && !sure && propositions.length > 0 };
  });
}

export async function neuve(b, toutes) {
  // Rangée par sorte (« Énergie », « Assurances »…), dans le groupe du même nom s'il existe déjà.
  const sorte = champ(b, 'categorie').split(',')[0], groupe = contrats(toutes).map(f => champ(f, 'operateur').trim()).find(g => g && norm(g) === norm(sorte)) || sorte;
  const qui = champ(b, 'budget'), champs = { ...(groupe ? { operateur: groupe } : {}), ...(qui && qui !== 'Foyer' ? { titulaire: qui } : {}) };
  return { t: 'fiche', u: await uidContrat(b), tiroir: 'ABONNEMENT', titre: b.titre, contenu: '', champs, parent: '', epingle: false, ordre: 0, creeLe: Date.now(), modifieLe: Date.now() };
}

/** Relie ce qui est sûr, crée ce qui est évident. [toutes] : fiches hors corbeille ; [els] : tout. Peut être relancé sans risque. */
export async function completer(toutes, els) {
  const ecritures = []; let creees = 0, reliees = 0, choix = 0;
  for (const l of plan(toutes)) {
    const u = await uidContrat(l.budget), ici = els.get('f:' + u);
    const lier = x => ecritures.push(['f:' + l.budget.u, { ...l.budget, champs: { ...l.budget.champs, contrat: x }, modifieLe: Date.now() }]);
    if (ici && ici.tiroir !== 'CORBEILLE') { lier(u); reliees++; }
    else if (l.sure) { lier(l.sure.u); reliees++; }
    else if (l.aCreer) {
      if (!ici) { ecritures.push(['f:' + u, await neuve(l.budget, toutes)]); creees++; }     // supprimée : elle reste à la corbeille
      lier(u);
    } else if (l.aRelier) choix++;
  }
  return { ecritures, creees, reliees, choix };
}
