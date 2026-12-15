// Modèles de l'analyste : M1, M1+D, M1+T, M1+R, M2 et historique préquentiel (protocole v1, section 8.3 bis).
// Ce fichier ne reçoit que des matchs filtrés par sansDonneesExternes() : date, équipes, buts, tirs.
// Aucune autre colonne n'y entre ; un test le vérifie dans le texte de ce fichier et par l'exécution.
import {chargerM1, sha256} from "./m1.js";

const {fit, predict} = chargerM1();
export const P = Object.freeze({MIN_T: 200, COUVERTURE_T: 0.8, PLAFOND_R: 10, MIN_ANTERIEURS: 10});
export const GRILLES = Object.freeze({K: [5, 10, 20, 40, 80, Infinity], phi: [0, 0.25, 0.5, 0.75], beta: [0, 0.005, 0.01, 0.02, 0.03]});
const CHAMPS = ["id", "champ", "saison", "date", "t", "h", "a", "gh", "ga", "hst", "ast", "htir", "atir"];

/* ---------- données admises ---------- */
export function sansDonneesExternes(matchs){
  return matchs.map(m => { const o = {}; for (const k of CHAMPS) if (m[k] !== undefined) o[k] = m[k]; return o; });
}
const entierPositif = x => Number.isInteger(x) && x >= 0;
const minuit = d => Date.parse(d + "T00:00:00Z");
export function dateReelle(d){ return typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(minuit(d)) && new Date(minuit(d)).toISOString().slice(0, 10) === d; }
export function matchValide(m){
  return !!m && typeof m.id === "string" && typeof m.champ === "string" && /^\d{4}$/.test(m.saison || "") && dateReelle(m.date) && Number.isFinite(m.t)
    && typeof m.h === "string" && m.h !== "" && typeof m.a === "string" && m.a !== "" && m.h !== m.a && entierPositif(m.gh) && entierPositif(m.ga);
}
export function tirsValides(m){
  const ok = (st, tot, buts) => Number.isInteger(st) && st >= 0 && st <= 40 && (tot == null || (Number.isInteger(tot) && st <= tot)) && buts <= st + 3;
  return ok(m.hst, m.htir, m.gh) && ok(m.ast, m.atir, m.ga);
}
export const saisonPrec = s => String(+s.slice(0, 2) - 1).padStart(2, "0") + String(+s.slice(2) - 1).padStart(2, "0");

/* ---------- contexte : données triées, caches, comptages ---------- */
export function creerContexte(matchs){
  const ms = sansDonneesExternes(matchs), valides = [], invalides = [];
  for (const m of ms) (matchValide(m) ? valides : invalides).push(m);
  valides.sort((x, y) => x.t - y.t || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
  const parCle = new Map(), parId = new Map(), datesEquipe = new Map();
  for (const m of valides) {
    if (parId.has(m.id)) throw new Error("identifiant de match en double : " + m.id);
    parId.set(m.id, m);
    const k = m.champ + "|" + m.saison; if (!parCle.has(k)) parCle.set(k, []); parCle.get(k).push(m);
    for (const e of [m.h, m.a]) { const c = m.champ + "|" + e; if (!datesEquipe.has(c)) datesEquipe.set(c, []); datesEquipe.get(c).push(m.date); }
  }
  for (const v of datesEquipe.values()) v.sort();
  return {valides, invalides: invalides.map(m => m.id ?? null), parCle, parId, datesEquipe, cache: new Map()};
}
function memo(ctx, cle, f){ if (!ctx.cache.has(cle)) ctx.cache.set(cle, f()); return ctx.cache.get(cle); }

/* ---------- fenêtre du jour J : saison en cours (poids 1) puis précédente (0,6), matchs avant J ----------
   Même ordre et même expression de poids que modelFor() en production. */
export function fenetre(ctx, champ, saison, J){
  return memo(ctx, "F|" + champ + "|" + saison + "|" + J, () => {
    const now = minuit(J), out = [];
    for (const [s, sw] of [[saison, 1], [saisonPrec(saison), 0.6]])
      for (const m of ctx.parCle.get(champ + "|" + s) || []) if (m.date < J) out.push({m, w: sw*Math.exp(-Math.LN2*(now-m.t)/864e5/180)});
    return out;
  });
}
export function empreinteFenetre(ctx, champ, saison, J){
  return memo(ctx, "E|" + champ + "|" + saison + "|" + J, () => sha256(fenetre(ctx, champ, saison, J).map(x => x.m.id).join("\n")));
}
export function ajusterM1(ctx, champ, saison, J){
  return memo(ctx, "M1|" + champ + "|" + saison + "|" + J, () => {
    const F = fenetre(ctx, champ, saison, J);
    return F.length ? fit(F.map(x => ({h: x.m.h, a: x.m.a, gh: x.m.gh, ga: x.m.ga, w: x.w}))) : null;
  });
}
// M1+T : buts remplacés par x = (1 − φ)·buts + φ·c·tirs cadrés ; c = taux de conversion de la fenêtre.
export function ajusterT(ctx, champ, saison, J, phi){
  if (!(phi > 0)) throw new Error("ajusterT : φ doit être > 0 (φ = 0 est la valeur neutre, sans calcul)");
  return memo(ctx, "T|" + champ + "|" + saison + "|" + J + "|" + phi, () => {
    const F = fenetre(ctx, champ, saison, J);
    let nT = 0, B = 0, Tc = 0;
    for (const {m, w} of F) if (tirsValides(m)) { nT++; B += w*(m.gh + m.ga); Tc += w*(m.hst + m.ast); }
    if (nT < P.MIN_T || !(Tc > 0)) return {repli: true, nT};
    const c = B/Tc;
    const M = fit(F.map(({m, w}) => tirsValides(m)
      ? {h: m.h, a: m.a, gh: (1 - phi)*m.gh + phi*c*m.hst, ga: (1 - phi)*m.ga + phi*c*m.ast, w}
      : {h: m.h, a: m.a, gh: m.gh, ga: m.ga, w}));
    return {repli: false, nT, c, M};
  });
}

/* ---------- historique préquentiel : la prévision de chaque match, faite le jour du match ---------- */
export function entreeHistorique(ctx, id, phi){
  return memo(ctx, "H|" + id + "|" + (phi || 0), () => {
    const m = ctx.parId.get(id); if (!m) return null;
    const M1 = ajusterM1(ctx, m.champ, m.saison, m.date); if (!M1) return null;
    let M = M1, repli = false;
    if (phi > 0) { const T = ajusterT(ctx, m.champ, m.saison, m.date, phi); if (T.repli) repli = true; else M = T.M; }
    const p = predict(M, m.h, m.a); if (!p) return null;
    return {id, date: m.date, l: p.l, u: p.u, phi: phi || 0, repli, n: fenetre(ctx, m.champ, m.saison, m.date).length, fenetre: empreinteFenetre(ctx, m.champ, m.saison, m.date)};
  });
}
export function archiverHistorique(ctx, phis){
  const out = [];
  for (const m of ctx.valides) for (const phi of [0, ...phis.filter(x => x > 0)]) { const e = entreeHistorique(ctx, m.id, phi); if (e) out.push(e); }
  return out;
}

/* ---------- D : avantage du terrain par équipe, à partir de l'historique préquentiel ---------- */
export function deltas(ctx, champ, saison, J, K, phi){
  if (K === Infinity) return null;                          // valeur neutre : rien n'est calculé, δ = 1
  if (!(K > 0)) throw new Error("K_D doit être > 0");
  const F = fenetre(ctx, champ, saison, J), M1 = ajusterM1(ctx, champ, saison, J);
  if (!M1) return null;
  const g = M1.g, acc = new Map(); let exclus = 0;
  for (const {m, w} of F) {
    const e = entreeHistorique(ctx, m.id, phi || 0);
    if (!e) { exclus++; continue; }
    let s = acc.get(m.h); if (!s) { s = {S: 0, Sp: 0, C: 0, Cp: 0, n: 0}; acc.set(m.h, s); }
    s.S += w*m.gh; s.Sp += w*e.l; s.C += w*m.ga; s.Cp += w*e.u; s.n++;
  }
  const delta = new Map(); let somme = 0;
  for (const [i, s] of acc) { const v = Math.sqrt(((s.S + K*g)/(s.Sp + K*g)) / ((s.C + K*g)/(s.Cp + K*g))); delta.set(i, v); somme += Math.log(v); }
  const gm = acc.size ? Math.exp(somme/acc.size) : 1;
  for (const [i, v] of delta) delta.set(i, v/gm);
  return {delta, exclus, sommes: acc, g};
}

/* ---------- R : jours de repos ---------- */
export function repos(ctx, champ, equipe, J){
  const d = ctx.datesEquipe.get(champ + "|" + equipe) || [];
  let lo = 0, hi = d.length; while (lo < hi) { const mi = (lo + hi) >> 1; if (d[mi] < J) lo = mi + 1; else hi = mi; }
  if (lo === 0) return P.PLAFOND_R;
  return Math.min(P.PLAFOND_R, Math.round((minuit(J) - minuit(d[lo - 1]))/864e5));
}
export function nAnterieurs(ctx, champ, equipe, J){
  const d = ctx.datesEquipe.get(champ + "|" + equipe) || [];
  let lo = 0, hi = d.length; while (lo < hi) { const mi = (lo + hi) >> 1; if (d[mi] < J) lo = mi + 1; else hi = mi; }
  return lo;
}

/* ---------- prévision d'un match par M1, M1+D, M1+T, M1+R ou M2 ----------
   Paramètres absents = valeurs neutres (φ = 0, K = ∞, β = 0). Une valeur neutre ne déclenche aucun calcul. */
export function prevoir(ctx, m, {phi = 0, K = Infinity, beta = 0} = {}){
  const J = m.date, M1 = ajusterM1(ctx, m.champ, m.saison, J);
  if (!M1) return null;
  let M = M1;
  if (phi > 0) { const T = ajusterT(ctx, m.champ, m.saison, J, phi); if (!T.repli) M = T.M; }
  const hi = M.id[m.h];
  if (hi === undefined || M.id[m.a] === undefined) return null;
  let copie = null; const modifiable = () => copie || (copie = Object.assign({}, M, {att: M.att.slice(), def: M.def.slice()}));
  if (K !== Infinity) {
    const D = deltas(ctx, m.champ, m.saison, J, K, phi);
    const dh = D && D.delta.get(m.h);
    if (dh !== undefined && dh !== null) { const X = modifiable(); X.att[hi] *= dh; X.def[hi] /= dh; }
  }
  if (beta !== 0) {
    const ecart = repos(ctx, m.champ, m.h, J) - repos(ctx, m.champ, m.a, J);
    if (ecart !== 0) { const X = modifiable(); X.att[hi] *= Math.exp(beta*ecart/2); X.def[hi] *= Math.exp(-beta*ecart/2); }
  }
  const p = predict(copie || M, m.h, m.a);
  return p && {H: p.H, D: p.D, A: p.A, l: p.l, u: p.u};
}
export const MODELES = Object.freeze({
  M1: () => ({}),
  "M1+D": v => ({K: v.K}),
  "M1+T": v => ({phi: v.phi}),
  "M1+R": v => ({beta: v.beta}),
  M2: v => ({phi: v.phi, K: v.K, beta: v.beta})
});
