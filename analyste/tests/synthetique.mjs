// Championnat FABRIQUÉ pour les tests de l'analyste : aucune donnée réelle, aucun appel réseau.
// Tirage déterministe (graine fixe) : chaque exécution produit exactement les mêmes matchs.
export function rng(seed){
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export function poisson(r, l){ const L = Math.exp(-l); let k = 0, p = 1; do { k++; p *= r(); } while (p > L); return k - 1; }
const normal = r => Math.sqrt(-2*Math.log(r() || 1e-12))*Math.cos(2*Math.PI*r());
function proba1N2(l, u){
  const pf = (x, k) => { let p = Math.exp(-x); for (let i = 1; i <= k; i++) p *= x/i; return p; };
  let H = 0, D = 0, A = 0;
  for (let x = 0; x <= 10; x++) for (let y = 0; y <= 10; y++) { const p = pf(l, x)*pf(u, y); if (x > y) H += p; else if (x === y) D += p; else A += p; }
  const s = H + D + A; return [H/s, D/s, A/s];
}
const cotes = (p, marge) => p.map(x => +(1/(x*(1 + marge))).toFixed(2));
const bruit = (r, p, s) => { const q = p.map(x => x*Math.exp(s*normal(r))), t = q[0] + q[1] + q[2]; return q.map(x => x/t); };
const jour = (d0, n) => new Date(Date.parse(d0 + "T00:00:00Z") + n*864e5).toISOString().slice(0, 10);

export const SAISONS = [["1718", "2017-08-12"], ["1819", "2018-08-11"], ["1920", "2019-08-10"], ["2021", "2020-08-15"]];
export const ROLES = Object.freeze({demarrage: ["1718"], apprentissage: ["1819"], validation: ["1920"], test: ["2021"]});

// 16 équipes ; en 1920, « Promu » remplace « E16 » (équipe sans passé : cas Y du protocole).
export function generer(seed = 20261215){
  const r = rng(seed), forces = {};
  const equipe = n => forces[n] || (forces[n] = {att: Math.exp(0.25*normal(r)), def: Math.exp(0.2*normal(r))});
  const matchs = [];
  for (const [saison, debut] of SAISONS) {
    const noms = Array.from({length: 16}, (_, i) => "E" + String(i + 1).padStart(2, "0"));
    if (saison >= "1920") noms[15] = "Promu";
    noms.forEach(equipe);
    const n = noms.length, tours = [];
    const rot = noms.slice(1);
    for (let k = 0; k < n - 1; k++) {
      const liste = [noms[0], ...rot], t = [];
      for (let i = 0; i < n/2; i++) { const x = liste[i], y = liste[n - 1 - i]; t.push(k % 2 ? [y, x] : [x, y]); }
      tours.push(t); rot.unshift(rot.pop());
    }
    tours.push(...tours.map(t => t.map(([x, y]) => [y, x])));
    let decalage = 0;
    tours.forEach((t, k) => {
      if (k) decalage += [7, 7, 4, 3, 7][k % 5];
      t.forEach(([h, a], i) => {
        const date = jour(debut, decalage + (i < n/4 ? 0 : 1)), tt = Date.parse(date + "T00:00:00Z") + (i < n/4 ? 15 : 14)*3600e3;
        const l = 1.3*forces[h].att*forces[a].def*1.2, u = 1.3*forces[a].att*forces[h].def;
        const gh = poisson(r, l), ga = poisson(r, u);
        const hst = gh + poisson(r, 2.6), ast = ga + poisson(r, 2.2);
        const p = proba1N2(l, u), pc = bruit(r, p, 0.04), po = bruit(r, p, 0.10);
        const [psch, pscd, psca] = cotes(pc, 0.025), [psh, psd, psa] = cotes(po, 0.03);
        const m = {id: saison + "-" + String(matchs.length + 1).padStart(4, "0"), champ: "E0", saison, date, t: tt, h, a, gh, ga,
          hst, ast, htir: hst + poisson(r, 5), atir: ast + poisson(r, 4), cotes: {psch, pscd, psca, psh, psd, psa}};
        const x = r();
        if (x < 0.03 || (saison === "1920" && (h === "E05" || a === "E05") && x < 0.45)) { m.hst = null; m.ast = null; }   // tirs absents (souvent pour E05 en 1920 : échantillon T réduit)
        else if (x < 0.04) m.hst = 50;                           // tirs incohérents
        if (r() < 0.05) { m.cotes.psh = null; m.cotes.psd = null; m.cotes.psa = null; }   // pas d'avant-clôture
        matchs.push(m);
      });
    });
    for (const e of Object.values(forces)) { e.att *= Math.exp(0.08*normal(r)); e.def *= Math.exp(0.06*normal(r)); }
  }
  // Cas imposés par le protocole (8.6, « historique contre évaluation »)
  const X = matchs.find(m => m.saison === "1819" && m.date >= "2018-11-03");               // sans cotes Pinnacle de clôture
  X.cotes.psch = X.cotes.pscd = X.cotes.psca = null;
  const Y = matchs.find(m => m.saison === "1920" && m.h === "Promu" && m.date >= "2019-08-24"); // équipe promue, moins de 10 matchs
  const Z = matchs.find(m => m.saison === "1819" && m.date >= "2018-12-01" && m.h !== X.h);    // buts invalides
  Z.gh = 1.5;
  return {matchs, X: X.id, Y: Y.id, Z: Z.id};
}

// Remplace par des valeurs au hasard buts, tirs et cotes des matchs choisis (ceux du jour J et après, en général).
export function perturber(matchs, choisir, seed = 7){
  const r = rng(seed);
  return matchs.map(m => {
    if (!choisir(m)) return m;
    const c = () => +(1.2 + 8*r()).toFixed(2);
    return Object.assign({}, m, {gh: Math.floor(6*r()), ga: Math.floor(6*r()), hst: 6 + Math.floor(10*r()), ast: 6 + Math.floor(10*r()), htir: 20, atir: 20,
      cotes: {psch: c(), pscd: c(), psca: c(), psh: c(), psd: c(), psa: c()}});
  });
}
