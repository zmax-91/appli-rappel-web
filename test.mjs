// Vérifie que la page PC lit ce que l'appli Android écrit (vecteur produit par SynchroTest).
import { readFileSync } from 'node:fs';
import { clesDepuisPhrase, clesEnTexte, clesDepuisTexte } from './crypto.js';
const v = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const c = await clesDepuisPhrase(v.phrase);
if (c.coffre !== v.coffre) throw new Error('coffre différent');
if (await c.idElement('f:abc123') !== v.id) throw new Error('id différent');
const t = await c.dechiffrer(v.doc.d, v.doc.iv);
if ((await c.hmac(t)).slice(0, 32) !== v.doc.h) throw new Error('empreinte différente');
const c2 = await clesDepuisTexte(clesEnTexte(c));
const e = await c2.chiffrer('é ok'); if (await c.dechiffrer(e.d, e.iv) !== 'é ok') throw new Error('aller-retour');
console.log('OK', JSON.parse(t).titre);
