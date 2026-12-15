// Références M0c / M0o, combinaison M4, échantillons d'évaluation, mesures et contrôles (protocole v1, 8.4, 8.5, 8.5 bis, 8.5 ter).
// Seul fichier de l'analyste qui lit des cotes. Les modèles (modeles.js) n'y ont jamais accès.
import {readFileSync, existsSync} from "node:fs";
import {join} from "node:path";
import {sha256} from "./m1.js";
import {fenetre, tirsValides, nAnterieurs, P} from "./modeles.js";

/* ---------- marché sans marge (méthode proportionnelle) ---------- */
export function probaMarche(c){
  if (!Array.isArray(c) || c.length !== 3 || !c.every(o => Number.isFinite(o) && o > 1)) return null;
  const inv = c.map(o => 1/o), s = inv[0] + inv[1] + inv[2], marge = s - 1;
  if (!(marge >= 0 && marge <= 0.10)) return null;
  return inv.map(x => x/s);
}
export const M0c = m => probaMarche(m.cotes ? [m.cotes.psch, m.cotes.pscd, m.cotes.psca] : null);
export const M0o = m => probaMarche(m.cotes ? [m.cotes.psh, m.cotes.psd, m.cotes.psa] : null);
export const issue = m => m.gh > m.ga ? 0 : m.gh === m.ga ? 1 : 2;
export const vecteur = p => p && [p.H, p.D, p.A];

/* ---------- M4 : pool logarithmique p_k ∝ q_k^a · m_k^b ---------- */
export function combiner(a, b, q, m){
  const s = [0, 1, 2].map(k => a*Math.log(q[k]) + b*Math.log(m[k])), mx = Math.max(...s), e = s.map(x => Math.exp(x - mx)), t = e[0] + e[1] + e[2];
  return e.map(x => x/t);
}
// Grille complète a, b ∈ [0 ; 2] par pas de 0,01. Égalité à 1e-12 : plus petit b, puis a le plus proche de 1.
export function apprendreM4(lignes){
  if (!lignes.length) throw new Error("M4 : aucune ligne d'apprentissage");
  const n = lignes.length, lq = lignes.map(r => r.q.map(Math.log)), lm = lignes.map(r => r.m.map(Math.log)), y = lignes.map(r => r.y);
  let best = null;
  for (let ib = 0; ib <= 200; ib++) for (let ia = 0; ia <= 200; ia++) {
    const a = ia/100, b = ib/100; let L = 0;
    for (let i = 0; i < n; i++) {
      const s0 = a*lq[i][0] + b*lm[i][0], s1 = a*lq[i][1] + b*lm[i][1], s2 = a*lq[i][2] + b*lm[i][2], mx = Math.max(s0, s1, s2);
      L += mx + Math.log(Math.exp(s0 - mx) + Math.exp(s1 - mx) + Math.exp(s2 - mx)) - (y[i] === 0 ? s0 : y[i] === 1 ? s1 : s2);
    }
    L /= n;
    if (!best || L < best.L - 1e-12 || (Math.abs(L - best.L) <= 1e-12 && (b < best.b || (b === best.b && Math.abs(a - 1) < Math.abs(best.a - 1))))) best = {a, b, L};
  }
  return best;
}

/* ---------- échantillons (8.4) ---------- */
export function couvertureT(ctx, m){
  const F = fenetre(ctx, m.champ, m.saison, m.date);
  let nT = 0; const eq = {[m.h]: [0, 0], [m.a]: [0, 0]};
  for (const {m: k} of F) {
    const v = tirsValides(k); if (v) nT++;
    for (const e of [k.h, k.a]) if (eq[e]) { eq[e][0]++; if (v) eq[e][1]++; }
  }
  const part = e => eq[e][0] ? eq[e][1]/eq[e][0] : 0;
  return nT >= P.MIN_T && part(m.h) >= P.COUVERTURE_T && part(m.a) >= P.COUVERTURE_T;
}
// ctx : contexte des modèles (sans cotes) ; bruts : matchs complets, pour lire les cotes ; ids : candidats.
export function echantillons(ctx, bruts, ids){
  const parId = new Map(bruts.map(m => [m.id, m])), out = {commun: [], T: [], M0o: [], M0oT: []};
  for (const id of [...ids].sort()) {
    const m = ctx.parId.get(id), b = parId.get(id);
    if (!m || !b) continue;
    if (nAnterieurs(ctx, m.champ, m.h, m.date) < P.MIN_ANTERIEURS || nAnterieurs(ctx, m.champ, m.a, m.date) < P.MIN_ANTERIEURS || !M0c(b)) continue;
    out.commun.push(id);
    const t = couvertureT(ctx, m), o = !!M0o(b);
    if (t) out.T.push(id);
    if (o) out.M0o.push(id);
    if (t && o) out.M0oT.push(id);
  }
  return out;
}
export const empreinteListe = ids => sha256([...ids].sort().join("\n"));

/* ---------- contrôles avant tout calcul (8.5 ter) et mesures ---------- */
export function controler(p){
  if (!Array.isArray(p) || p.length !== 3 || !p.every(Number.isFinite)) return {rejet: "valeur manquante ou non finie"};
  if (!p.every(x => x >= 1e-12 && x <= 1)) return {rejet: "probabilité hors de [1e-12 ; 1]"};
  const s = p[0] + p[1] + p[2], e = Math.abs(s - 1);
  if (e <= 1e-9) return {p};
  if (e < 1e-6) return {p: p.map(x => x/s), renormalise: true};
  return {rejet: "total différent de 1"};
}
export const logloss = (p, y) => -Math.log(p[y]);
export const brier = (p, y) => p.reduce((s, x, k) => s + (x - (k === y ? 1 : 0))**2, 0);
// Comparaison d'une variante à sa référence sur une liste : un rejet de l'une retire le match pour les deux.
export function comparer(ids, fVar, fRef, fIssue){
  const gardes = [], rejets = []; let somme = 0, sommeB = 0, renorm = 0;
  for (const id of [...ids].sort()) {
    const v = controler(fVar(id)), r = controler(fRef(id));
    if (v.rejet || r.rejet) { rejets.push({id, variante: v.rejet || null, reference: r.rejet || null}); continue; }
    if (v.renormalise) renorm++; if (r.renormalise) renorm++;
    const y = fIssue(id);
    somme += logloss(v.p, y) - logloss(r.p, y); sommeB += brier(v.p, y) - brier(r.p, y); gardes.push(id);
  }
  return {n: gardes.length, empreinte: empreinteListe(gardes), D: gardes.length ? somme/gardes.length : null, DBrier: gardes.length ? sommeB/gardes.length : null, rejets, renormalisations: renorm, ids: gardes};
}

/* ---------- données figées : chaque fichier doit correspondre à SHA256SUMS, sinon arrêt ---------- */
export function verifierFiges(dossier){
  const f = join(dossier, "SHA256SUMS");
  if (!existsSync(f)) throw new Error("SHA256SUMS absent : calcul bloqué");
  const lignes = readFileSync(f, "utf8").split("\n").filter(Boolean), vus = [];
  for (const l of lignes) {
    const m = /^([0-9a-f]{64})  (\S+)$/.exec(l); if (!m) throw new Error("ligne d'empreinte mal formée : calcul bloqué");
    const p = join(dossier, m[2]);
    if (!existsSync(p)) throw new Error("fichier figé manquant : " + m[2] + " : calcul bloqué");
    if (sha256(readFileSync(p)) !== m[1]) throw new Error("fichier figé modifié : " + m[2] + " : calcul bloqué");
    vus.push(m[2]);
  }
  return vus;
}
