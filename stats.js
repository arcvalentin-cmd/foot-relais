// Statistiques de validation. Fonctions pures, sans dépendance, en LECTURE SEULE sur les données :
// elles ne touchent jamais au journal ni aux décisions de production.
// Testées dans tests/lancer.mjs ; recopiées telles quelles dans validation.html.
//
// Unité d'analyse : une proposition (un match, une issue). Grappe (« journée indépendante ») :
// la date UTC du coup d'envoi. Les paris d'une même journée partagent la forme des équipes, la
// météo du marché, etc. : on rééchantillonne donc des journées entières, jamais des paris isolés.

/* ---------- protocole GELÉ le 2026-12-12, avant tout examen de résultats réels ---------- */
const gelerProfond = o => { Object.values(o).forEach(v => { if (v && typeof v === "object") gelerProfond(v); }); return Object.freeze(o); };
export const PROTOCOLE = gelerProfond({
  gele_le: "2026-12-12",
  note: "Ces règles sont fixées avant d'avoir regardé le moindre résultat réel. On ne les ajuste pas après coup ; toute modification doit être datée et justifiée à part.",
  unite: "une proposition = un match, une issue ; grappe = jour UTC du coup d'envoi",
  ic: {niveau: 0.95, methode: "bootstrap par grappes (journées), percentiles", B: 10000, graine: 20261212},
  test: {nom: "randomisation par inversion de signe des grappes", B: 20000, exact_si_grappes_max: 14, bilateral: true},
  exploratoire: {
    n_min: 300, jours_min: 60, demi_largeur_clv_max: 0.015,
    precision: "300 propositions est un minimum exploratoire, jamais une preuve : il faut aussi ≥ 60 journées indépendantes et un intervalle de confiance de CLV dont la demi-largeur est ≤ 1,5 point."
  },
  critere_principal: "CLV moyenne (prix obtenu face à la clôture Pinnacle, marge retirée proportionnellement) de la variante de production",
  famille_multiple: {variantes: 6, correction: "Holm (contrôle du risque d'erreur global à 5 %)", exploratoire: "sous-groupes par bookmaker et par championnat : Benjamini-Hochberg, étiquetés exploratoires"},
  blocs_temporels: {k: 3, regle: "3 blocs chronologiques d'effectif de journées égal, sans couper une journée", exigence: "CLV moyenne > 0 dans au moins 2 blocs sur 3 et aucun bloc dont l'intervalle de confiance est entièrement < 0"},
  calibration: {
    bornes_pente: [0.7, 1.3], bornes_ordonnee: [-0.25, 0.25],
    largeur_max_pente: 0.6, largeur_max_ordonnee: 0.5,
    regle: "Acceptable seulement si l'intervalle de confiance de la pente est INCLUS dans les bornes ET celui de l'ordonnée à l'origine aussi, ET si les intervalles sont assez étroits. Sinon : « imprécis » (pas de conclusion). Un intervalle simplement « contenant 1 » ne suffit pas.",
    bins: [0, 0.2, 0.3, 0.4, 0.5, 0.6, 0.8, 1]
  },
  robustesse: [
    "seuil de value relevé à 2,5 % (le seuil ne peut pas être abaissé sous 2 % : les candidates en dessous ne sont pas enregistrées)",
    "retrait du décile des cotes les plus hautes",
    "exclusion des cotes françaises vieilles de plus de 60 min au moment de la collecte",
    "marge retirée par Shin et par la méthode puissance pour la référence de clôture"
  ],
  roi: "affiché avec intervalle de confiance, jamais utilisé comme critère de validation",
  biais_meilleure_cote: {
    ecarts: [0.02, 0.05],
    regle: "Écart relatif entre la meilleure cote française et la deuxième meilleure : <2 %, 2 à 5 %, ≥5 %. Hypothèse à tester : plus l'écart est grand, plus la meilleure cote est probablement une cote en retard (CLV plus faible, disparition avant la clôture).",
    cote_en_retard: "âge de la meilleure cote ≥ âge médian des autres cotes françaises + 30 min"
  },
  clv_scindee: {
    prix: "qualité du prix : cote prise × probabilité de clôture Pinnacle − 1",
    disponibilite: "disponibilité : cote de clôture du même bookmaker / cote prise − 1 ; et part des cas où la meilleure cote française de clôture reste ≥ 98 % de la cote prise"
  },
  statuts: ["Non concluant", "Indices favorables, non démontré", "Critères du protocole remplis (à confirmer sur de nouvelles données)", "Indices défavorables"]
});

/* ---------- utilitaires ---------- */
export function rng(seed){          // mulberry32
  let a = seed >>> 0;
  return function(){ a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export function mean(a){ return a.length ? a.reduce((s,x) => s + x,0)/a.length : null; }
export function sd(a){ if (a.length < 2) return null; const m = mean(a); return Math.sqrt(a.reduce((s,x) => s + (x-m)*(x-m),0)/(a.length-1)); }
export function quantile(sorted,q){ if (!sorted.length) return null; const i = (sorted.length-1)*q, lo = Math.floor(i), hi = Math.ceil(i); return sorted[lo] + (sorted[hi]-sorted[lo])*(i-lo); }
const Z975 = 1.959963984540054;
export function tcrit(df){ const z = Z975; if (!(df >= 1)) return null; return z + (z**3+z)/(4*df) + (5*z**5+16*z**3+3*z)/(96*df*df); }   // approx. de Cornish-Fisher (df ≥ 2)

// Regroupe des observations {x, g} en grappes : renvoie {ids, sum:[], cnt:[]}
export function grouper(obs){
  const m = new Map();
  obs.forEach(o => { let c = m.get(o.g); if (!c) { c = {s:0,n:0}; m.set(o.g,c); } c.s += o.x; c.n++; });
  const ids = [...m.keys()].sort();
  return {ids, sum: ids.map(i => m.get(i).s), cnt: ids.map(i => m.get(i).n)};
}

/* ---------- moyenne avec intervalle de confiance par grappes ---------- */
// Renvoie {n, G, mean, se_naif, se_grappes, n_eff, lo, hi} ; null si aucune observation.
export function moyenneGrappes(obs, P){
  P = P || PROTOCOLE.ic;
  const n = obs.length; if (!n) return null;
  const C = grouper(obs), G = C.ids.length, N = C.cnt.reduce((s,x) => s+x,0), S = C.sum.reduce((s,x) => s+x,0), m = S/N;
  const xs = obs.map(o => o.x), sdn = sd(xs), se_naif = sdn == null ? null : sdn/Math.sqrt(n);
  // écart-type robuste par grappes (estimateur ratio), correction G/(G-1)
  let se_g = null;
  if (G >= 2) { let v = 0; for (let i = 0; i < G; i++) { const r = C.sum[i] - m*C.cnt[i]; v += r*r; } se_g = Math.sqrt(v*G/(G-1))/N; }
  const n_eff = se_g && sdn != null && se_g > 0 ? Math.min(n,(sdn*sdn)/(se_g*se_g)) : null;
  let lo = null, hi = null;
  if (G >= 2) {
    const r = rng(P.graine), B = P.B, bs = new Array(B);
    for (let b = 0; b < B; b++) { let s = 0, c = 0; for (let k = 0; k < G; k++) { const j = Math.floor(r()*G); s += C.sum[j]; c += C.cnt[j]; } bs[b] = s/c; }
    bs.sort((a,b) => a-b); lo = quantile(bs,(1-P.niveau)/2); hi = quantile(bs,1-(1-P.niveau)/2);
  }
  return {n, G, mean:m, se_naif, se_grappes:se_g, n_eff, lo, hi};
}

/* ---------- test de randomisation par inversion de signe des grappes (H0 : moyenne = 0) ---------- */
export function testSigne(obs, P){
  P = P || PROTOCOLE.test;
  const C = grouper(obs), G = C.ids.length; if (G < 2) return null;
  const N = C.cnt.reduce((s,x) => s+x,0), T = Math.abs(C.sum.reduce((s,x) => s+x,0)/N);
  let ge = 0, tot = 0;
  if (G <= P.exact_si_grappes_max) {
    tot = 1 << G;
    for (let mask = 0; mask < tot; mask++) { let s = 0; for (let i = 0; i < G; i++) s += (mask >> i & 1) ? -C.sum[i] : C.sum[i]; if (Math.abs(s/N) >= T - 1e-15) ge++; }
    return {p: ge/tot, exact: true, G};
  }
  const r = rng(20261213); tot = P.B;
  for (let b = 0; b < tot; b++) { let s = 0; for (let i = 0; i < G; i++) s += r() < 0.5 ? -C.sum[i] : C.sum[i]; if (Math.abs(s/N) >= T - 1e-15) ge++; }
  return {p: (ge+1)/(tot+1), exact: false, G};
}

/* ---------- différence de deux groupes (grappes rééchantillonnées sur l'union des journées) ---------- */
export function diffGrappes(A, B, P){
  P = P || PROTOCOLE.ic;
  if (!A.length || !B.length) return null;
  const ca = grouper(A), cb = grouper(B), ids = [...new Set(ca.ids.concat(cb.ids))].sort(), G = ids.length;
  const ia = new Map(ca.ids.map((x,i) => [x,i])), ib = new Map(cb.ids.map((x,i) => [x,i]));
  const sa = ids.map(i => ia.has(i) ? ca.sum[ia.get(i)] : 0), na = ids.map(i => ia.has(i) ? ca.cnt[ia.get(i)] : 0);
  const sb = ids.map(i => ib.has(i) ? cb.sum[ib.get(i)] : 0), nb = ids.map(i => ib.has(i) ? cb.cnt[ib.get(i)] : 0);
  const d = mean(A.map(o => o.x)) - mean(B.map(o => o.x));
  const r = rng(P.graine), out = [];
  for (let b = 0; b < P.B; b++) {
    let SA = 0, NA = 0, SB = 0, NB = 0;
    for (let k = 0; k < G; k++) { const j = Math.floor(r()*G); SA += sa[j]; NA += na[j]; SB += sb[j]; NB += nb[j]; }
    if (NA && NB) out.push(SA/NA - SB/NB);
  }
  out.sort((a,b) => a-b);
  return {diff: d, lo: quantile(out,0.025), hi: quantile(out,0.975), G, nA: A.length, nB: B.length};
}

/* ---------- proportion : intervalle de Wilson ---------- */
export function wilson(k, n, z){
  z = z || Z975; if (!n) return null;
  const p = k/n, d = 1 + z*z/n, c = p + z*z/(2*n), h = z*Math.sqrt(p*(1-p)/n + z*z/(4*n*n));
  return {p, lo: Math.max(0,(c-h)/d), hi: Math.min(1,(c+h)/d), n, k};
}

/* ---------- corrections de comparaisons multiples ---------- */
export function holm(ps){            // renvoie les p ajustés dans l'ordre d'origine
  const idx = ps.map((p,i) => [p,i]).sort((a,b) => a[0]-b[0]), m = ps.length, out = new Array(m);
  let run = 0;
  idx.forEach((e,k) => { run = Math.max(run, Math.min(1,(m-k)*e[0])); out[e[1]] = run; });
  return out;
}
export function benjaminiHochberg(ps){
  const idx = ps.map((p,i) => [p,i]).sort((a,b) => a[0]-b[0]), m = ps.length, out = new Array(m);
  let run = 1;
  for (let k = m-1; k >= 0; k--) { run = Math.min(run, idx[k][0]*m/(k+1)); out[idx[k][1]] = Math.min(1,run); }
  return out;
}

/* ---------- calibration ---------- */
const lg = p => Math.log(p/(1-p)), sig = z => 1/(1+Math.exp(-z));
const clip = p => Math.min(1-1e-6, Math.max(1e-6, p));
function inv2(a,b,c,d){ const det = a*d - b*c; if (!(Math.abs(det) > 1e-14)) return null; return [d/det,-b/det,-c/det,a/det]; }
// Régression logistique y ~ a + b·logit(p). Variance robuste par grappes. obs = [{p,y,g}]
export function calibration(obs){
  const n = obs.length; if (n < 30) return {ok:false, reason:"moins de 30 observations", n};
  const x = obs.map(o => lg(clip(o.p))), y = obs.map(o => o.y), g = obs.map(o => o.g);
  const sx = sd(x), ys = y.reduce((s,v) => s+v,0);
  if (!(sx > 1e-6)) return {ok:false, reason:"probabilités quasi identiques : pente non identifiable", n};
  if (ys === 0 || ys === n) return {ok:false, reason:"un seul résultat observé", n};
  let a = 0, b = 1, conv = false;
  for (let it = 0; it < 60; it++) {
    let h00 = 0, h01 = 0, h11 = 0, g0 = 0, g1 = 0;
    for (let i = 0; i < n; i++) { const mu = sig(a + b*x[i]), w = mu*(1-mu); h00 += w; h01 += w*x[i]; h11 += w*x[i]*x[i]; g0 += y[i]-mu; g1 += (y[i]-mu)*x[i]; }
    const iv = inv2(h00,h01,h01,h11); if (!iv) return {ok:false, reason:"matrice singulière", n};
    const da = iv[0]*g0 + iv[1]*g1, db = iv[2]*g0 + iv[3]*g1; a += da; b += db;
    if (Math.abs(a) > 30 || Math.abs(b) > 30) return {ok:false, reason:"séparation quasi parfaite", n};
    if (Math.abs(da) + Math.abs(db) < 1e-10) { conv = true; break; }
  }
  if (!conv) return {ok:false, reason:"non convergence", n};
  let h00 = 0, h01 = 0, h11 = 0; const gs = new Map();
  for (let i = 0; i < n; i++) {
    const mu = sig(a + b*x[i]), w = mu*(1-mu); h00 += w; h01 += w*x[i]; h11 += w*x[i]*x[i];
    let s = gs.get(g[i]); if (!s) { s = [0,0]; gs.set(g[i],s); } s[0] += y[i]-mu; s[1] += (y[i]-mu)*x[i];
  }
  const iv = inv2(h00,h01,h01,h11), G = gs.size; let m00 = 0, m01 = 0, m11 = 0;
  gs.forEach(s => { m00 += s[0]*s[0]; m01 += s[0]*s[1]; m11 += s[1]*s[1]; });
  // V = bread · meat · bread × G/(G-1)
  const f = G > 1 ? G/(G-1) : 1;
  const B00 = iv[0]*m00 + iv[1]*m01, B01 = iv[0]*m01 + iv[1]*m11, B10 = iv[2]*m00 + iv[3]*m01, B11 = iv[2]*m01 + iv[3]*m11;
  const v00 = (B00*iv[0] + B01*iv[1])*f, v11 = (B10*iv[2] + B11*iv[3])*f;
  const seA = Math.sqrt(Math.max(v00,0)), seB = Math.sqrt(Math.max(v11,0)), tc = G >= 3 ? tcrit(G-1) : null;
  const ci = (est,se) => tc == null || !isFinite(se) ? [null,null] : [est - tc*se, est + tc*se];
  // calibration globale (pente fixée à 1) : ordonnée seule
  let a1 = 0;
  for (let it = 0; it < 60; it++) { let h = 0, gr = 0; for (let i = 0; i < n; i++) { const mu = sig(a1 + x[i]); h += mu*(1-mu); gr += y[i]-mu; } if (!(h > 0)) break; const d = gr/h; a1 += d; if (Math.abs(d) < 1e-10) break; }
  const pm = mean(obs.map(o => o.p)), fm = ys/n;
  return {ok:true, n, G, ordonnee:a, pente:b, ic_ordonnee:ci(a,seA), ic_pente:ci(b,seB), se_ordonnee:seA, se_pente:seB, ordonnee_pente1:a1, p_moyenne:pm, f_observee:fm};
}
// Courbe de fiabilité : intervalles de Wilson par tranche fixe.
export function fiabilite(obs, edges){
  edges = edges || PROTOCOLE.calibration.bins;
  const out = [];
  for (let i = 0; i < edges.length-1; i++) {
    const s = obs.filter(o => o.p >= edges[i] && (o.p < edges[i+1] || (i === edges.length-2 && o.p <= edges[i+1])));
    if (!s.length) { out.push({lo_bin:edges[i], hi_bin:edges[i+1], n:0}); continue; }
    const k = s.reduce((t,o) => t+o.y,0), w = wilson(k,s.length);
    out.push({lo_bin:edges[i], hi_bin:edges[i+1], n:s.length, p_prevue:mean(s.map(o => o.p)), f_observee:w.p, lo:w.lo, hi:w.hi});
  }
  return out;
}
export function verdictCalibration(c, P){
  P = P || PROTOCOLE.calibration;
  if (!c || !c.ok) return {statut:"Non concluant", raison: c ? c.reason : "aucune donnée"};
  const [al,ah] = c.ic_ordonnee, [bl,bh] = c.ic_pente;
  if (al == null || bl == null) return {statut:"Non concluant", raison:"trop peu de journées pour un intervalle fiable"};
  const larges = (bh-bl) > P.largeur_max_pente || (ah-al) > P.largeur_max_ordonnee;
  const dedans = bl >= P.bornes_pente[0] && bh <= P.bornes_pente[1] && al >= P.bornes_ordonnee[0] && ah <= P.bornes_ordonnee[1];
  const dehors = bh < P.bornes_pente[0] || bl > P.bornes_pente[1] || ah < P.bornes_ordonnee[0] || al > P.bornes_ordonnee[1];
  if (dehors) return {statut:"Indices défavorables", raison:"pente ou ordonnée significativement hors des bornes"};
  if (larges) return {statut:"Non concluant", raison:"intervalles trop larges (imprécis), même si 1 est dedans"};
  return dedans ? {statut:"Critères du protocole remplis (à confirmer sur de nouvelles données)", raison:"pente et ordonnée dans les bornes avec intervalles étroits"} : {statut:"Non concluant", raison:"intervalles étroits mais qui débordent des bornes"};
}

/* ---------- blocs chronologiques ---------- */
// obs : [{x,g,t}] ; découpe par journées (g = 'YYYY-MM-DD') en k blocs de nombre de journées égal.
export function blocs(obs, k){
  k = k || PROTOCOLE.blocs_temporels.k;
  const days = [...new Set(obs.map(o => o.g))].sort(), out = [];
  for (let b = 0; b < k; b++) {
    const a = Math.floor(days.length*b/k), z = Math.floor(days.length*(b+1)/k), set = new Set(days.slice(a,z));
    out.push({du: days[a] || null, au: days[z-1] || null, obs: obs.filter(o => set.has(o.g))});
  }
  return out;
}

/* ---------- statut du critère principal ---------- */
// x = CLV par proposition. p_holm : p ajusté (Holm) ou null.
export function statutPrincipal(obs, p_holm, P){
  P = P || PROTOCOLE;
  const m = moyenneGrappes(obs);
  if (!m) return {statut:"Non concluant", raisons:["aucune proposition avec clôture"], m:null};
  const raisons = [], G = m.G, n = m.n;
  const explo = n >= P.exploratoire.n_min && G >= P.exploratoire.jours_min && m.hi != null && (m.hi - m.lo)/2 <= P.exploratoire.demi_largeur_clv_max;
  if (n < P.exploratoire.n_min) raisons.push(n + " propositions sur " + P.exploratoire.n_min + " (minimum exploratoire)");
  if (G < P.exploratoire.jours_min) raisons.push(G + " journées indépendantes sur " + P.exploratoire.jours_min);
  if (m.hi != null && (m.hi - m.lo)/2 > P.exploratoire.demi_largeur_clv_max) raisons.push("intervalle de confiance trop large (± " + ((m.hi-m.lo)/2*100).toFixed(1).replace(".",",") + " pts, limite ± " + (P.exploratoire.demi_largeur_clv_max*100).toFixed(1).replace(".",",") + ")");
  if (!explo) {
    if (m.hi != null && m.hi < 0) return {statut:"Indices défavorables", raisons:raisons.concat(["l'intervalle de confiance est entièrement négatif"]), m};
    return {statut: m.lo != null && m.lo > 0 ? "Indices favorables, non démontré" : "Non concluant", raisons, m};
  }
  const bl = blocs(obs).map(b => moyenneGrappes(b.obs));
  const pos = bl.filter(b => b && b.mean > 0).length, neg = bl.filter(b => b && b.hi != null && b.hi < 0).length;
  const stable = pos >= 2 && neg === 0;
  if (!stable) raisons.push("instable dans le temps (" + pos + " bloc(s) positif(s) sur 3" + (neg ? ", " + neg + " nettement négatif(s)" : "") + ")");
  const sign = p_holm != null && p_holm < 0.05;
  if (!sign) raisons.push("non significatif après correction de Holm (p ajusté " + (p_holm == null ? "?" : p_holm.toFixed(3).replace(".",",")) + ")");
  if (!(m.lo > 0)) raisons.push("borne basse de l'intervalle ≤ 0");
  if (m.lo > 0 && sign && stable) return {statut:"Critères du protocole remplis (à confirmer sur de nouvelles données)", raisons:["tous les critères principaux sont remplis ; la robustesse reste à vérifier"], m};
  return {statut: m.hi < 0 ? "Indices défavorables" : (m.lo > 0 ? "Indices favorables, non démontré" : "Non concluant"), raisons, m};
}
