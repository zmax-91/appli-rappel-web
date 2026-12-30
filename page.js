// Page blanche (dessin, texte, tableaux) faite sur le téléphone : lue et montrée ici, sans y écrire.
// Même format que data/Page.kt et mêmes mesures que ui/PageDessin.kt : modifier les deux.
const LARGEUR = 1000, PAS = 60, PREMIERE = 100, TAILLE = 36, INTERLIGNE = 1.375, FINESSE = 4, TITRE = '#CFE2FB';
const POLICE = 'Roboto, "Segoe UI", Arial, sans-serif';

async function decoder(code) {
  const o = Uint8Array.from(atob(code), c => c.charCodeAt(0));
  return JSON.parse(await new Response(new Blob([o]).stream().pipeThrough(new DecompressionStream('gzip'))).text());
}

function lignes(c, texte, largeur) {
  const l = [];
  for (const p of (texte || '').split('\n')) {
    let ligne = '';
    for (let mot of p.split(/(?<=\s)/)) {
      if (ligne && c.measureText((ligne + mot).trimEnd()).width > largeur) { l.push(ligne); ligne = ''; }
      while (c.measureText(mot.trimEnd()).width > largeur && mot.length > 1) {      // mot plus long que la ligne
        let n = mot.length - 1; while (n > 1 && c.measureText(mot.slice(0, n)).width > largeur) n--;
        l.push(mot.slice(0, n)); mot = mot.slice(n);
      }
      ligne += mot;
    }
    l.push(ligne);
  }
  return l;
}

// ---------- Tableaux : mêmes règles que data/Tableau.kt ----------
const nombre = t => { const n = (t || '').replace(/[\s\u00A0\u202F€]/g, '').replace(',', '.'); return /^[+-]?(\d+\.?\d*|\.\d+)$/.test(n) ? parseFloat(n) : null; };
const ecrire = (n, format) => format === 'euros' ? n.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + '\u00A0€' : n.toLocaleString('fr-FR', { maximumFractionDigits: 2 });
const date = t => { const m = /^(\d{1,2})[/.\- ](\d{1,2})[/.\- ](\d{4}|\d{2})$/.exec(t.trim()); return m && `${m[1].padStart(2, '0')}/${m[2].padStart(2, '0')}/${m[3].length === 2 ? '20' + m[3] : m[3]}`; };

function preparer(c, t) {
  const n = t.r[0].length, lc = t.lc?.length === n ? t.lc : Array(n).fill(t.l / n), fus = t.fu || [], styles = {};
  (t.s || []).forEach(s => { styles[s.a + ',' + s.b] = s; });
  const fusion = (i, j) => fus.find(([a, b, rs, cs]) => i >= a && i < a + rs && j >= b && j < b + cs);
  const couverte = (i, j) => { const f = fusion(i, j); return !!f && (f[0] !== i || f[1] !== j); };
  const st = (i, j) => styles[i + ',' + j] || {};
  const affiche = (i, j) => {
    const s = st(i, j), v = t.r[i][j];
    if (s.k) {
      const l = []; for (let a = t.ti ? 1 : 0; a < i; a++) if (!couverte(a, j) && !st(a, j).k) { const x = nombre(t.r[a][j]); if (x !== null) l.push(x); }
      if (!l.length) return '';
      const total = l.reduce((a, b) => a + b, 0); return ecrire(s.k === 'total' ? total : total / l.length, s.m);
    }
    if (s.m === 'date') return date(v) || v;
    return s.m && nombre(v) !== null ? ecrire(nombre(v), s.m) : v;
  };
  const cases = [], somme = l => l.reduce((a, b) => a + b, 0);
  const h = t.r.map((_, i) => Math.max(t.hl?.[i] || 0, 24));
  t.r.forEach((r, i) => r.forEach((_, j) => {
    if (couverte(i, j)) return;
    const f = fusion(i, j) || [i, j, 1, 1], s = st(i, j), large = somme(lc.slice(j, j + f[3])), marge = Math.min(10, large * 0.1);
    const taille = t.un ? Math.min(s.t || 32, Math.max(10, Math.trunc(large * 0.72))) : s.t || 32, titre = t.ti && i === 0;
    const police = `${s.i ? 'italic ' : ''}${s.g || titre ? 'bold ' : ''}${taille}px ${POLICE}`; c.font = police;
    const texte = affiche(i, j), l = lignes(c, texte, large - 2 * marge), besoin = l.length * taille * INTERLIGNE + 2 * marge;
    if (f[2] === 1) h[i] = Math.max(h[i], besoin);
    cases.push({ i, j, rs: f[2], s, large, marge, taille, police, l, besoin, fins: finsParagraphes(l, texte), fond: s.f || (titre ? TITRE : '') });
  }));
  cases.filter(x => x.rs > 1).forEach(x => { const m = x.besoin - somme(h.slice(x.i, x.i + x.rs)); if (m > 0) h[x.i + x.rs - 1] += m; });
  cases.forEach(x => { x.x = t.x + somme(lc.slice(0, x.j)); x.y = t.y + somme(h.slice(0, x.i)); x.haut = somme(h.slice(x.i, x.i + x.rs)); });
  return { y: t.y, haut: somme(h), cases };
}

// Une ligne justifiée ne s'étire pas si elle termine un paragraphe.
function finsParagraphes(l, texte) {
  const fins = new Set(); let n = 0;
  for (const p of texte.split('\n')) { let reste = p.length; do { reste -= l[n].length; n++; } while (reste > 0 && n < l.length); fins.add(n - 1); }
  return fins;
}

function dessinerCase(c, x) {
  if (x.fond) { c.fillStyle = x.fond; c.fillRect(x.x, x.y, x.large, x.haut); }
  c.strokeStyle = '#8FB0D3'; c.lineWidth = 2; c.strokeRect(x.x, x.y, x.large, x.haut);
  c.font = x.police; c.fillStyle = x.s.c || '#0B1118';
  const pas = x.taille * INTERLIGNE, reste = x.haut - x.besoin, dispo = x.large - 2 * x.marge, h = x.s.h || 'g';
  const y0 = x.y + x.marge + (x.s.v === 'm' ? reste / 2 : x.s.v === 'b' ? reste : 0);
  x.l.forEach((brut, n) => {
    const l = brut.trimEnd(), y = y0 + (n + 0.5) * pas + 2, w = c.measureText(l).width;
    let g = x.x + x.marge + (h === 'c' ? (dispo - w) / 2 : h === 'd' ? dispo - w : 0), large = w;
    const mots = l.split(' ');
    if (h === 'j' && mots.length > 1 && !x.fins.has(n)) {
      const vide = (dispo - mots.reduce((a, m) => a + c.measureText(m).width, 0)) / (mots.length - 1); let p = g;
      mots.forEach(m => { c.fillText(m, p, y); p += c.measureText(m).width + vide; }); large = dispo;
    } else c.fillText(l, g, y);
    if (x.s.u && l) c.fillRect(g, y + x.taille * 0.42, large, Math.max(1.5, x.taille / 16));
  });
}

/** Dessine la page dans [toile]. */
export async function dessinerPage(toile, code) {
  const p = await decoder(code), c = toile.getContext('2d');
  const traits = (p.traits || []).map(t => {
    const n = t.p.split(' ').map(Number), pts = []; let x = 0, y = 0;
    for (let i = 0; i + 1 < n.length; i += 2) { x += n[i]; y += n[i + 1]; pts.push([x / FINESSE, y / FINESSE]); }
    return { ...t, pts };
  }).filter(t => t.pts.length);
  c.font = `${TAILLE}px ${POLICE}`;
  const textes = (p.textes || []).map(t => ({ ...t, l: lignes(c, t.t, t.l) }));
  const tableaux = (p.tableaux || []).filter(t => t.r[0]?.length).map(t => preparer(c, t));
  const bas = traits.reduce((m, t) => t.pts.reduce((a, q) => Math.max(a, q[1]), m), 0);
  const h = Math.max(400, bas + 60, ...textes.map(t => t.y + t.l.length * PAS + 60), ...tableaux.map(t => t.y + t.haut + 60));
  const k = Math.min(1.6, 16000 / h);
  toile.width = LARGEUR * k; toile.height = h * k; c.scale(k, k);
  c.fillStyle = p.papier || '#fff'; c.fillRect(0, 0, LARGEUR, h);
  c.strokeStyle = '#C9DDF2'; c.lineWidth = 1.6; c.beginPath();
  if (p.fond !== 'blanc') for (let y = p.fond === 'carreaux' ? PREMIERE - PAS : PREMIERE; y < h; y += PAS) { c.moveTo(0, y); c.lineTo(LARGEUR, y); }
  if (p.fond === 'carreaux') for (let x = 20; x < LARGEUR; x += PAS) { c.moveTo(x, 0); c.lineTo(x, h); }
  c.stroke();
  const tracer = t => {
    c.globalAlpha = t.s ? 90 / 255 : 1; c.strokeStyle = t.c; c.lineWidth = t.e; c.lineCap = c.lineJoin = 'round'; c.beginPath();
    const q = t.pts; c.moveTo(...q[0]); if (q.length === 1) c.lineTo(q[0][0] + 0.1, q[0][1]);
    for (let i = 1; i < q.length; i++) c.quadraticCurveTo(...q[i - 1], (q[i - 1][0] + q[i][0]) / 2, (q[i - 1][1] + q[i][1]) / 2);
    if (q.length > 1) c.lineTo(...q.at(-1));
    c.stroke(); c.globalAlpha = 1;
  };
  traits.filter(t => t.s).forEach(tracer);
  c.textBaseline = 'middle';
  c.font = `${TAILLE}px ${POLICE}`;
  textes.forEach(t => { c.fillStyle = t.c; t.l.forEach((l, i) => c.fillText(l, t.x, t.y + (i + 0.5) * PAS + 2)); });
  tableaux.forEach(t => t.cases.forEach(x => dessinerCase(c, x)));
  traits.filter(t => !t.s).forEach(tracer);
}
