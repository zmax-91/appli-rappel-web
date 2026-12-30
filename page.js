// Page blanche (dessin, texte, tableaux) faite sur le téléphone : lue et montrée ici, sans y écrire.
// Même format que data/Page.kt et mêmes mesures que ui/PageDessin.kt : modifier les deux.
const LARGEUR = 1000, PAS = 60, PREMIERE = 100, TAILLE = 36, TAILLE_CASE = 32, PAS_CASE = 44, MARGE = 10, FINESSE = 4;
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
  c.font = `${TAILLE_CASE}px ${POLICE}`;
  const tableaux = (p.tableaux || []).filter(t => t.r[0]?.length).map(t => {
    const lc = t.l / t.r[0].length, r = t.r.map(x => x.map(v => lignes(c, v, lc - 2 * MARGE)));
    return { ...t, lc, r, h: r.map(x => Math.max(...x.map(v => v.length)) * PAS_CASE + 2 * MARGE) };
  });
  const bas = traits.reduce((m, t) => t.pts.reduce((a, q) => Math.max(a, q[1]), m), 0);
  const h = Math.max(400, bas + 60, ...textes.map(t => t.y + t.l.length * PAS + 60), ...tableaux.map(t => t.y + t.h.reduce((a, b) => a + b, 0) + 60));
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
  c.font = `${TAILLE_CASE}px ${POLICE}`; c.fillStyle = '#0B1118';
  tableaux.forEach(t => { let y = t.y; t.r.forEach((r, i) => { r.forEach((v, j) => {
    c.strokeStyle = '#8FB0D3'; c.lineWidth = 2; c.strokeRect(t.x + j * t.lc, y, t.lc, t.h[i]);
    v.forEach((l, n) => c.fillText(l, t.x + j * t.lc + MARGE, y + MARGE + (n + 0.5) * PAS_CASE + 2));
  }); y += t.h[i]; }); });
  traits.filter(t => !t.s).forEach(tracer);
}
