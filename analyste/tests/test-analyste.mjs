// Tests de l'analyste (protocole v1, section 8.6). Hors ligne, sur un championnat FABRIQUÉ uniquement :
// aucune donnée réelle, aucun appel réseau, aucune saison de validation ou de test réelle.
// Usage : node analyste/tests/test-analyste.mjs [--sans-relais]
import {readFileSync, writeFileSync, mkdtempSync, rmSync, unlinkSync, readdirSync} from "node:fs";
import {tmpdir} from "node:os";
import {join, dirname} from "node:path";
import {fileURLToPath} from "node:url";
import {spawnSync} from "node:child_process";
import vm from "node:vm";
import {generer, perturber, rng, ROLES} from "./synthetique.mjs";
import {chargerM1, extraireM1, sha256, EMPREINTE_FONCTIONS} from "../m1.js";
import {creerContexte, prevoir, deltas, entreeHistorique, archiverHistorique, fenetre, ajusterM1, sansDonneesExternes, MODELES, P} from "../modeles.js";
import {M0c, M0o, issue, vecteur, combiner, apprendreM4, echantillons, comparer, controler, logloss, brier, verifierFiges, empreinteListe} from "../marche.js";

const ICI = dirname(fileURLToPath(import.meta.url)), RACINE = join(ICI, "..", ".."), ANALYSTE = join(ICI, "..");
const ANNEXE = {"worker.js": "4d8db7c409c9c8e23f582b048a282c35fc1f99fc31813ea91ec9812f70a46590",
  "stats.js": "65cffc5164cb8b164ec12effbc4cbbc5a4fc792a2fa80fd28e1ee2f3ba136ae7", "lib.js": "690085ce062ef2351770b9a2e45cabea75fe4c2c2eb31833bde24bb6b064d8c9"};
const V = {phi: 0.5, K: 20, beta: 0.02};   // valeurs NON neutres, pour que chaque facteur agisse vraiment pendant les tests
const debut = Date.now(); let OK = 0, KO = 0; const NON_EXECUTES = [];
const verif = (nom, cond, detail) => { if (cond) { OK++; console.log("  ✓ " + nom); } else { KO++; console.log("  ✗ " + nom + (detail ? " — " + detail : "")); } };
const titre = t => { console.log("\n" + t); process.stderr.write("[" + Math.round((Date.now() - debut)/1000) + " s] " + t.split(" (")[0] + "\n"); };
const avance = (i, n) => { if (i % 10 === 0) process.stderr.write("    … " + i + "/" + n + "\n"); };
const essai = (nom, f) => { let r; try { r = f(); } catch (e) { return verif(nom, false, "erreur : " + e.message); } verif(nom, r); };
const js = x => JSON.stringify(x);
const D0 = generer(), BRUTS = D0.matchs, ctx0 = creerContexte(BRUTS), parIdBrut = new Map(BRUTS.map(m => [m.id, m]));
const saisonDe = r => ctx0.valides.filter(m => ROLES[r].includes(m.saison));
const ordreDates = [...new Set(ctx0.valides.map(m => m.date))].sort();
const tirer = (r, liste, n) => { const c = liste.slice(), o = []; while (o.length < n && c.length) o.push(c.splice(Math.floor(r()*c.length), 1)[0]); return o; };

console.log("=== Tests de l'analyste (8.6), championnat fabriqué : " + BRUTS.length + " matchs, saisons " + Object.values(ROLES).flat().join(", ") + " ===");

/* ======================= 1. ÉTANCHÉITÉ ======================= */
titre("1a. Étanchéité de M1, M1+D, M1+T, M1+R et M2 (50 dates J ; données du jour J et après remplacées au hasard)");
{
  const r = rng(101), candidats = ordreDates.filter(d => d >= "2018-09-01"), dates = tirer(r, candidats, 50);
  let comparaisons = 0, ecarts = [], sensibles = 0, nJour = 0;
  for (const [i, J] of dates.entries()) {
    avance(i, 50);
    const D1 = perturber(BRUTS, m => m.date >= J, 1000 + comparaisons), ctx1 = creerContexte(D1);
    const duJour = ctx0.valides.filter(m => m.date === J), avant = tirer(r, ctx0.valides.filter(m => m.date < J && m.saison >= "1819"), 3);
    nJour += duJour.length;
    for (const m of [...duJour, ...avant]) for (const [nom, f] of Object.entries(MODELES)) {
      const a = js(prevoir(ctx0, m, f(V))), b = js(prevoir(ctx1, ctx1.parId.get(m.id), f(V)));
      comparaisons++; if (a !== b) ecarts.push(m.id + " " + nom);
    }
    const apres = ctx0.valides.find(m => m.date > J && m.saison === (duJour[0] || {}).saison && Date.parse(m.date) - Date.parse(J) > 6*864e5);
    if (apres && js(prevoir(ctx0, apres, MODELES.M2(V))) !== js(prevoir(ctx1, ctx1.parId.get(apres.id), MODELES.M2(V)))) sensibles++;
  }
  verif("50 dates tirées au sort, " + nJour + " matchs du jour J et 150 matchs antérieurs, 5 modèles : " + comparaisons + " prévisions identiques à l'octet près", ecarts.length === 0 && comparaisons >= 5*(nJour + 100), ecarts.slice(0, 5).join(" ; "));
  verif("contre-épreuve : la perturbation agit bien sur les prévisions postérieures (" + sensibles + " dates sur 50)", sensibles >= 40);
}

titre("1b. Étanchéité de M4, 50 dates J de la validation et du test (la cote du match est sa seule entrée propre autorisée)");
// M4 n'est produit que pour la validation et le test ; ses poids viennent de l'apprentissage seul.
let lignesIncompletes = 0;
const lignesM4 = (ctx, bruts, liste, cle, base) => liste.map(id => { const m = ctx.parId.get(id), b = bruts.get(id); return {q: (cle === "c" ? M0c : M0o)(b), m: vecteur(prevoir(ctx, m, base)), y: issue(m)}; })
  .filter(r => (r.q && r.m) || (lignesIncompletes++, false));
// apprendreM4 est une fonction pure : mêmes lignes (q, m, y), au bit près, donc même résultat.
// Les lignes sont TOUJOURS reconstruites à partir des données ; seule la grille est réutilisée quand
// leur contenu exact (JSON, nombres à pleine précision) a déjà été vu. Contrôlé plus bas par un recalcul complet.
const memoM4 = new Map(), statM4 = {calculs: 0, reutilisations: 0};
const apprendre = lignes => { const k = sha256(js(lignes)); if (memoM4.has(k)) { statM4.reutilisations++; return memoM4.get(k); } statM4.calculs++; const r = apprendreM4(lignes); memoM4.set(k, r); return r; };
function poidsM4(ctx, bruts, f = apprendre){
  const ap = ctx.valides.filter(m => ROLES.apprentissage.includes(m.saison)).map(m => m.id), E = echantillons(ctx, [...bruts.values()], ap);
  return {"M4c(M1)": f(lignesM4(ctx, bruts, E.commun, "c", {})), "M4c(M2)": f(lignesM4(ctx, bruts, E.T, "c", V)),
    "M4o(M1)": f(lignesM4(ctx, bruts, E.M0o, "o", {})), "M4o(M2)": f(lignesM4(ctx, bruts, E.M0oT, "o", V))};
}
{
  const E = echantillons(ctx0, BRUTS, ctx0.valides.map(m => m.id));
  verif("échantillons : chaque match de l'ensemble commun a une clôture valide, chaque match de M0o une avant-clôture valide",
    E.commun.every(id => M0c(parIdBrut.get(id))) && E.M0o.every(id => M0o(parIdBrut.get(id))) && E.M0oT.every(id => M0o(parIdBrut.get(id))));
}
const W0 = poidsM4(ctx0, parIdBrut);
verif("apprentissage de M4 : aucune ligne sans cote ou sans prévision", lignesIncompletes === 0, lignesIncompletes + " ligne(s) incomplète(s)");
const m4 = (ctx, bruts, W, id, type) => {
  const m = ctx.parId.get(id), b = bruts.get(id), q = (type[2] === "c" ? M0c : M0o)(b), p = prevoir(ctx, m, type.includes("M2") ? V : {});
  return q && p ? combiner(W[type].a, W[type].b, q, vecteur(p)) : null;
};
console.log("  poids appris (apprentissage seulement) : " + Object.entries(W0).map(([k, w]) => k + " a=" + w.a + " b=" + w.b).join(" ; "));
{
  const r = rng(202), cand = ordreDates.filter(d => d >= "2019-08-25" && ctx0.valides.filter(m => m.date === d).length >= 2), dates = tirer(r, cand, 50), types = Object.keys(W0);
  let propre = 0, propreTotal = 0, autres = [], resultat = [], futur = [], poidsStables = true;
  for (const [i, J] of dates.entries()) {
    avance(i, 50);
    const duJour = ctx0.valides.filter(m => m.date === J && M0c(parIdBrut.get(m.id)) && M0o(parIdBrut.get(m.id)));
    if (duJour.length < 2) continue;
    const k = duJour[0];
    // (a) sa propre cote change → sa prévision M4 change
    const Dc = BRUTS.map(m => m.id !== k.id ? m : Object.assign({}, m, {cotes: Object.assign({}, m.cotes, {psch: +(m.cotes.psch*1.08).toFixed(2), psca: +(m.cotes.psca/1.05).toFixed(2), psh: +(m.cotes.psh*1.08).toFixed(2), psa: +(m.cotes.psa/1.05).toFixed(2)})}));
    const bc = new Map(Dc.map(m => [m.id, m])), ctxc = creerContexte(Dc);
    for (const t of types) { propreTotal++; if (js(m4(ctx0, parIdBrut, W0, k.id, t)) !== js(m4(ctxc, bc, W0, k.id, t))) propre++; }
    // (b) la cote d'un match ne change la prévision d'aucun autre match du même jour
    for (const o of duJour.slice(1)) for (const t of types) if (js(m4(ctx0, parIdBrut, W0, o.id, t)) !== js(m4(ctxc, bc, W0, o.id, t))) autres.push(o.id + " " + t);
    // (c) son résultat et ses tirs ne changent pas sa prévision M4
    const Dr = BRUTS.map(m => m.id !== k.id ? m : Object.assign({}, m, {gh: m.gh + 3, ga: 0, hst: 14, ast: 2})), br = new Map(Dr.map(m => [m.id, m])), ctxr = creerContexte(Dr);
    for (const t of types) if (js(m4(ctx0, parIdBrut, W0, k.id, t)) !== js(m4(ctxr, br, W0, k.id, t))) resultat.push(k.id + " " + t);
    // (d) tout changer après J (résultats, tirs, cotes) ne change ni les poids ni aucune prévision M4 du jour J ou antérieure
    const Df = perturber(BRUTS, m => m.date > J, 3000 + propreTotal), bf = new Map(Df.map(m => [m.id, m])), ctxf = creerContexte(Df), Wf = poidsM4(ctxf, bf);
    if (js(Wf) !== js(W0)) poidsStables = false;
    const ant = ctx0.valides.filter(m => m.date <= J && m.date >= "2019-08-10" && M0c(parIdBrut.get(m.id)) && M0o(parIdBrut.get(m.id))).slice(-12);
    for (const o of ant) for (const t of types) if (js(m4(ctx0, parIdBrut, W0, o.id, t)) !== js(m4(ctxf, bf, Wf, o.id, t))) futur.push(o.id + " " + t);
  }
  verif("modifier la cote d'un match change sa propre prévision M4 (" + propre + "/" + propreTotal + ", " + propreTotal/4 + " dates)", propreTotal >= 4*45 && propre === propreTotal);
  verif("modifier la cote d'un match ne change la prévision M4 d'aucun autre match du même jour", autres.length === 0, autres.slice(0, 3).join(" ; "));
  verif("modifier le résultat et les tirs du match prédit ne change pas sa prévision M4", resultat.length === 0, resultat.slice(0, 3).join(" ; "));
  verif("tout modifier après J ne change pas les poids appris de M4 (" + statM4.reutilisations + " grilles réutilisées sur lignes identiques au bit près, " + statM4.calculs + " calculées)", poidsStables);
  const Dl = perturber(BRUTS, m => m.date > dates[dates.length - 1], 9009), bl = new Map(Dl.map(m => [m.id, m]));
  verif("contrôle de la réutilisation : recalcul complet des 4 grilles, sans aucune réutilisation, identique", js(poidsM4(creerContexte(Dl), bl, apprendreM4)) === js(W0));
  verif("tout modifier après J ne change aucune prévision M4 du jour J ou antérieure", futur.length === 0, futur.slice(0, 3).join(" ; "));
}

titre("1c. Historique préquentiel");
const ARCHIVE = archiverHistorique(ctx0, [0.5]);
{
  const r = rng(303), choix = tirer(r, ARCHIVE, 200); let egaux = 0, diff = [];
  for (const e of choix) {
    const m = ctx0.parId.get(e.id), tronque = creerContexte(BRUTS.filter(x => x.date < m.date || x.id === m.id));
    const re = entreeHistorique(tronque, e.id, e.phi);
    if (js(re) === js(e)) egaux++; else diff.push(e.id);
  }
  verif("200 entrées tirées au sort, recalculées avec les seules données antérieures au jour du match : identiques à l'octet près (" + egaux + "/200)", egaux === 200, diff.slice(0, 3).join(" ; "));
  const par = A => new Map(A.map(e => [e.id + "|" + e.phi, js(e)])), p0 = par(ARCHIVE);
  let changeAvant = 0, nAvant = 0, changeApres = 0;
  for (const t of tirer(rng(313), ordreDates.filter(d => d >= "2018-09-01" && d < "2020-12-01"), 10)) {
    const cible = ctx0.valides.find(m => m.date === t);
    const Dm = BRUTS.map(m => m.id !== cible.id ? m : Object.assign({}, m, {gh: m.gh + 4, hst: (m.hst || 0) + 4})), p1 = par(archiverHistorique(creerContexte(Dm), [0.5]));
    for (const e of ARCHIVE) { const diff = p1.get(e.id + "|" + e.phi) !== p0.get(e.id + "|" + e.phi); if (e.date <= t) { nAvant++; if (diff) changeAvant++; } else if (diff) changeApres++; }
  }
  verif("10 jours t : modifier un match du jour t ne change aucune entrée du jour t ou antérieure (" + nAvant + " entrées comparées)", changeAvant === 0 && nAvant > 0);
  const apres = {length: changeApres};
  verif("contre-épreuve : il change bien des entrées postérieures (" + apres.length + ")", apres.length > 0);
}

titre("1d. Historique contre évaluation (X sans cotes de clôture, Y équipe promue, Z buts invalides)");
{
  const tous = ctx0.valides.map(m => m.id), E = echantillons(ctx0, BRUTS, tous);
  verif("X et Y sont absents de l'échantillon d'évaluation commun", !E.commun.includes(D0.X) && !E.commun.includes(D0.Y));
  const Y = ctx0.parId.get(D0.Y);
  verif("Y a bien moins de 10 matchs antérieurs (équipe promue)", ctx0.datesEquipe.get("E0|Promu").filter(d => d < Y.date).length < P.MIN_ANTERIEURS);
  for (const [nom, id] of [["X", D0.X], ["Y", D0.Y]]) {
    const m = ctx0.parId.get(id), e = entreeHistorique(ctx0, id, 0), tr = entreeHistorique(creerContexte(BRUTS.filter(x => x.date < m.date || x.id === id)), id, 0);
    verif(nom + " est dans l'historique préquentiel, calculé sur les seuls matchs antérieurs (" + (e && e.n) + " matchs)", !!e && e.n > 0 && js(e) === js(tr));
    const J = ordreDates.find(d => d > m.date), D = deltas(ctx0, m.champ, m.saison, J, V.K, 0);
    // calcul à la main, indépendant de deltas() : sommes S, Ŝ, C, Ĉ puis δ normalisé
    const now = Date.parse(J + "T00:00:00Z"), g = ajusterM1(ctx0, m.champ, m.saison, J).g, s = new Map();
    for (const k of ctx0.valides) {
      if (k.champ !== m.champ || k.date >= J || (k.saison !== m.saison && k.saison !== String(+m.saison.slice(0, 2) - 1).padStart(2, "0") + String(+m.saison.slice(2) - 1).padStart(2, "0"))) continue;
      const h = entreeHistorique(ctx0, k.id, 0); if (!h) continue;
      const w = (k.saison === m.saison ? 1 : 0.6)*Math.exp(-Math.LN2*(now - k.t)/864e5/180), x = s.get(k.h) || {S: 0, Sp: 0, C: 0, Cp: 0};
      x.S += w*k.gh; x.Sp += w*h.l; x.C += w*k.ga; x.Cp += w*h.u; s.set(k.h, x);
    }
    const brut = new Map([...s].map(([i, x]) => [i, Math.sqrt(((x.S + V.K*g)/(x.Sp + V.K*g))/((x.C + V.K*g)/(x.Cp + V.K*g)))]));
    const gm = Math.exp([...brut.values()].reduce((a, v) => a + Math.log(v), 0)/brut.size), main = brut.get(m.h)/gm;
    verif(nom + " : δ de l'équipe qui reçoit, au jour suivant, égal au calcul à la main (" + main.toFixed(6) + ")", Math.abs(D.delta.get(m.h) - main) < 1e-12);
    const sans = creerContexte(BRUTS); sans.cache.set("H|" + id + "|0", null);
    const Ds = deltas(sans, m.champ, m.saison, J, V.K, 0);
    verif(nom + " contribue bien : le retirer de l'historique change δ (" + D.delta.get(m.h).toFixed(6) + " → " + Ds.delta.get(m.h).toFixed(6) + ")", Math.abs(Ds.delta.get(m.h) - D.delta.get(m.h)) > 1e-9);
  }
  const X = ctx0.parId.get(D0.X), Jx = ordreDates.find(d => d > X.date);
  const Dx = BRUTS.map(m => m.id !== D0.X ? m : Object.assign({}, m, {cotes: {psch: 1.5, pscd: 4, psca: 7, psh: 1.6, psd: 3.9, psa: 6}})), cx = creerContexte(Dx);
  verif("modifier les cotes de X ne change ni sa prévision préquentielle ni δ", js(entreeHistorique(cx, D0.X, 0)) === js(entreeHistorique(ctx0, D0.X, 0))
    && js([...deltas(cx, X.champ, X.saison, Jx, V.K, 0).delta]) === js([...deltas(ctx0, X.champ, X.saison, Jx, V.K, 0).delta]));
  const Z = parIdBrut.get(D0.Z);
  verif("Z (buts invalides) est compté parmi les matchs écartés, n'a pas de prévision et n'entre dans aucune fenêtre", ctx0.invalides.includes(D0.Z) && entreeHistorique(ctx0, D0.Z, 0) === null
    && !fenetre(ctx0, Z.champ, Z.saison, ordreDates[ordreDates.length - 1]).some(x => x.m.id === D0.Z));
}

titre("1e. Valeurs neutres");
{
  const cibles = ctx0.valides.filter(m => m.saison >= "1819"); let diff = [];
  for (const m of cibles) {
    const ref = js(prevoir(ctx0, m, {}));
    for (const [nom, v] of [["K=∞", {K: Infinity}], ["φ=0", {phi: 0}], ["β=0", {beta: 0}], ["M2 neutre", {phi: 0, K: Infinity, beta: 0}]]) if (js(prevoir(ctx0, m, v)) !== ref) diff.push(m.id + " " + nom);
  }
  verif("K_D = ∞, φ = 0, β = 0 et M2 neutre : prévisions identiques à M1 à l'octet près (" + cibles.length + " matchs × 4)", diff.length === 0, diff.slice(0, 3).join(" ; "));
  const dates = tirer(rng(404), ordreDates.filter(d => d >= "2018-09-01"), 30); let ecartMax = 0;
  for (const J of dates) { const m = ctx0.valides.find(x => x.date === J), D = deltas(ctx0, m.champ, m.saison, J, 1e6, 0); for (const v of D.delta.values()) ecartMax = Math.max(ecartMax, Math.abs(v - 1)); }
  verif("K_D = 10⁶ : tous les δ à moins de 10⁻⁴ de 1 (écart maximal " + ecartMax.toExponential(2) + ")", ecartMax < 1e-4 && ecartMax > 0);
  verif("K_D = ∞ ne calcule rien (aucun δ produit)", deltas(ctx0, "E0", "1920", "2019-12-01", Infinity, 0) === null);
}

/* ======================= 2 à 4. FIDÉLITÉ DU M1 ======================= */
titre("2. Fidélité du M1, partie 1 (code)");
{
  const texte = readFileSync(join(RACINE, "worker.js"), "utf8");
  verif("worker.js a l'empreinte de l'annexe du protocole", sha256(readFileSync(join(RACINE, "worker.js"))) === ANNEXE["worker.js"]);
  verif("fit, pois et predict extraits de worker.js ont l'empreinte enregistrée", sha256(extraireM1(texte)) === EMPREINTE_FONCTIONS);
  let refus = false; try { chargerM1(texte.replace("rho = -0.06", "rho = -0.07")); } catch (e) { refus = true; }
  verif("si le relais change ces fonctions (ρ modifié), l'analyste refuse de démarrer", refus);
  const fichiers = readdirSync(ANALYSTE).filter(f => f.endsWith(".js"));
  verif("aucune copie de fit, pois ou predict dans analyste/ (" + fichiers.join(", ") + ")", fichiers.every(f => !/^\s*(async\s+)?function\s+(fit|pois|predict)\s*\(/m.test(readFileSync(join(ANALYSTE, f), "utf8"))));
}

titre("3. Fidélité du M1, partie 2 (données) : modelFor() de production contre le M1 hors ligne");
{
  const texte = readFileSync(join(RACINE, "worker.js"), "utf8"), a = texte.indexOf("async function modelFor(env,code){"), b = texte.indexOf("/* ---------- tâches");
  const prod = vm.createContext({});
  vm.runInContext(texte.split("\n").filter(l => /^async function k(get|put)\(/.test(l)).join("\n") + "\nasync function fd(){ throw new Error('réseau interdit'); }\n" + extraireM1(texte) + texte.slice(a, b) + "\nglobalThis.__p = {modelFor, predict};", prod);
  const r = rng(505), cibles = tirer(r, ctx0.valides.filter(m => m.saison >= "1819"), 30); let egaux = 0, diff = [];
  for (const m of cibles) {
    const now = Date.parse(m.date + "T00:00:00Z"), prec = String(+m.saison.slice(0, 2) - 1).padStart(2, "0") + String(+m.saison.slice(2) - 1).padStart(2, "0"), ms = [];
    for (const [s, sw] of [[m.saison, 1], [prec, 0.6]]) for (const k of ctx0.valides) if (k.champ === m.champ && k.saison === s && k.date < m.date) ms.push({h: k.h, a: k.a, gh: k.gh, ga: k.ga, t: k.t, sw});
    const kv = {async get(k){ return k === "res:E0" ? {t: now - 1000, ms, teams: {}, emblem: null} : null; }, async put(){ throw new Error("écriture interdite"); }};
    vm.runInContext("Date.now = () => " + now + ";", prod);
    const {M} = await prod.__p.modelFor({FOOT: kv}, "E0"), p = prod.__p.predict(M, m.h, m.a), o = prevoir(ctx0, m, {});
    if (js({H: p.H, D: p.D, A: p.A, l: p.l, u: p.u}) === js(o)) egaux++; else diff.push(m.id);
  }
  verif("30 matchs : la vraie fonction modelFor() du relais (horloge au début du jour J, aucun réseau) et le M1 hors ligne donnent des probabilités identiques à l'octet près (" + egaux + "/30)", egaux === 30, diff.slice(0, 3).join(" ; "));
}
titre("4. Fidélité du M1, partie 3 (constat sur 2026-27)");
NON_EXECUTES.push("4. Fidélité du M1, partie 3 : nécessite les matchs réels de 2026-27 et les champs pm de production. Non exécuté : aucun téléchargement n'est autorisé.");
console.log("  – NON EXÉCUTÉ : nécessite des données réelles (téléchargement non autorisé). Ce n'est pas un succès.");

/* ======================= 5. AUCUNE COTE DANS LES MODÈLES ======================= */
titre("5. Aucune cote dans les modèles");
{
  const interdit = /cote|odds|ps[ch][hda]?\b|psc|pinnacle|march[eé]|bookmaker/i;
  for (const f of ["modeles.js", "m1.js"]) verif(f + " ne mentionne aucune cote", !interdit.test(readFileSync(join(ANALYSTE, f), "utf8")));
  verif("les modèles ne reçoivent que date, équipes, buts et tirs", js(Object.keys(sansDonneesExternes([BRUTS[0]])[0]).sort()) === js(["a", "ast", "atir", "champ", "date", "ga", "gh", "h", "hst", "htir", "id", "saison", "t"]));
  const Dr = BRUTS.map((m, i) => Object.assign({}, m, {cotes: {psch: 1.1 + i%7, pscd: 3, psca: 9, psh: 2, psd: 2, psa: 2}})), cr = creerContexte(Dr);
  const cibles = tirer(rng(606), ctx0.valides.filter(m => m.saison >= "1819"), 60); let diff = 0;
  for (const m of cibles) for (const f of Object.values(MODELES)) if (js(prevoir(ctx0, m, f(V))) !== js(prevoir(cr, cr.parId.get(m.id), f(V)))) diff++;
  verif("toutes les cotes remplacées : 60 matchs × 5 modèles, prévisions identiques", diff === 0);
  verif("toutes les cotes remplacées : historique préquentiel identique", js(archiverHistorique(cr, [0.5])) === js(ARCHIVE));
}

/* ======================= 6. POIDS DE M4 ======================= */
titre("6. Poids de M4");
{
  const Dv = perturber(BRUTS, m => ROLES.validation.includes(m.saison) || ROLES.test.includes(m.saison), 6006), bv = new Map(Dv.map(m => [m.id, m]));
  verif("résultats, tirs et cotes de la validation et du test remplacés : les 4 couples (a, b) sont inchangés", js(poidsM4(creerContexte(Dv), bv)) === js(W0));
  verif("contre-épreuve : modifier l'apprentissage change bien au moins un couple", js(poidsM4(creerContexte(perturber(BRUTS, m => ROLES.apprentissage.includes(m.saison), 6007)), new Map(perturber(BRUTS, m => ROLES.apprentissage.includes(m.saison), 6007).map(m => [m.id, m])))) !== js(W0));
  verif("bornes et grille : a et b dans [0 ; 2], multiples de 0,01", Object.values(W0).every(w => w.a >= 0 && w.a <= 2 && w.b >= 0 && w.b <= 2 && Math.abs(w.a*100 - Math.round(w.a*100)) < 1e-9 && Math.abs(w.b*100 - Math.round(w.b*100)) < 1e-9));
  const eg = apprendreM4([{q: [0.5, 0.3, 0.2], m: [0.5, 0.3, 0.2], y: 0}, {q: [0.5, 0.3, 0.2], m: [0.5, 0.3, 0.2], y: 1}]);
  verif("règle d'égalité : modèle identique au marché → b = 0 retenu (le plus petit), a = " + eg.a, eg.b === 0);
}

/* ======================= 7. MÊMES MATCHS ======================= */
titre("7. Mêmes matchs pour chaque comparaison");
{
  const val = saisonDe("validation").map(m => m.id), E = echantillons(ctx0, BRUTS, val), inclus = (x, y) => x.every(i => y.includes(i));
  verif("T ⊆ commun, M0o ⊆ commun, M0o∩T = intersection exacte", inclus(E.T, E.commun) && inclus(E.M0o, E.commun) && js(E.M0oT) === js(E.T.filter(i => E.M0o.includes(i))));
  const iss = id => issue(ctx0.parId.get(id)), P1 = id => vecteur(prevoir(ctx0, ctx0.parId.get(id), {})), Pv = v => id => vecteur(prevoir(ctx0, ctx0.parId.get(id), v));
  const fm4 = t => id => m4(ctx0, parIdBrut, W0, id, t), mc = id => M0c(parIdBrut.get(id)), mo = id => M0o(parIdBrut.get(id));
  const comps = [["1. M1+D / M1", E.commun, Pv({K: V.K}), P1], ["2. M1+T / M1", E.T, Pv({phi: V.phi}), P1], ["3. M1+R / M1", E.commun, Pv({beta: V.beta}), P1], ["4. M2 / M1", E.T, Pv(V), P1],
    ["5. M4c(M1) / M0c", E.commun, fm4("M4c(M1)"), mc], ["6. M4c(M2) / M0c", E.T, fm4("M4c(M2)"), mc], ["7. M4o(M1) / M0o", E.M0o, fm4("M4o(M1)"), mo], ["8. M4o(M2) / M0o", E.M0oT, fm4("M4o(M2)"), mo]];
  let ok = true; const lignes = [];
  for (const [nom, liste, fv, fr] of comps) {
    const R1 = comparer(liste, fv, fr, iss), R2 = comparer(liste, fv, fr, iss);
    if (!(R1.n === liste.length && R1.empreinte === empreinteListe(liste) && R1.empreinte === R2.empreinte)) ok = false;
    lignes.push("    " + nom + " : " + R1.n + " matchs, empreinte " + R1.empreinte.slice(0, 12));
  }
  console.log(lignes.join("\n"));
  verif("8 comparaisons : variante et référence jugées sur la même liste, empreinte stable et égale à celle de l'échantillon", ok);
  verif("tailles d'échantillon distinctes et publiées (commun " + E.commun.length + ", T " + E.T.length + ", M0o " + E.M0o.length + ", M0o∩T " + E.M0oT.length + ")", E.T.length < E.commun.length && E.M0oT.length <= Math.min(E.T.length, E.M0o.length));
  const victime = E.commun[3];
  essai("une prévision rejetée (8.5 ter) retire le match pour les DEUX modèles", () => { const R = comparer(E.commun, id => id === victime ? [NaN, 0.5, 0.5] : P1(id), P1, iss); return R.n === E.commun.length - 1 && !R.ids.includes(victime) && R.rejets.length === 1; });
}

/* ======================= 8. REPRODUCTIBILITÉ ======================= */
titre("8. Reproductibilité");
function executer(){
  const ctx = creerContexte(generer().matchs), bruts = new Map(generer().matchs.map(m => [m.id, m])), W = poidsM4(ctx, bruts, apprendreM4);   // sans réutilisation : exécutions réellement indépendantes
  const val = ctx.valides.filter(m => ROLES.validation.includes(m.saison)).map(m => m.id), E = echantillons(ctx, [...bruts.values()], val);
  const prev = val.map(id => [id, ...Object.values(MODELES).map(f => prevoir(ctx, ctx.parId.get(id), f(V)))]);
  return sha256(js({archive: archiverHistorique(ctx, [0.25, 0.5, 0.75]), W, E, prev}));
}
const R1 = executer(), R2 = executer();
verif("deux exécutions complètes indépendantes donnent le même résultat (empreinte " + R1.slice(0, 16) + "…)", R1 === R2);

/* ======================= 9. REPÈRES DE CALCUL ======================= */
titre("9. Repères de calcul et contrôles 8.5 ter");
verif("prévision uniforme : log-loss = ln 3 (1,0986…)", Math.abs(logloss([1/3, 1/3, 1/3], 0) - Math.log(3)) < 1e-15);
verif("prévision parfaite : log-loss = 0, Brier = 0", logloss([1, 0, 0], 0) === 0 && brier([1, 0, 0], 0) === 0);
verif("prévision uniforme : Brier = 2/3", Math.abs(brier([1/3, 1/3, 1/3], 1) - 2/3) < 1e-15);
verif("contrôles : valeur non finie, probabilité nulle et total faux rejetés ; écart < 1e-6 renormalisé",
  !!controler([NaN, .5, .5]).rejet && !!controler([0, .5, .5]).rejet && !!controler([.5, .3, .21]).rejet && controler([.5, .3, .2 + 5e-7]).renormalise === true && !controler([.5, .3, .2]).renormalise);

/* ======================= 10. DONNÉES FIGÉES ======================= */
titre("10. Données figées");
{
  const d = mkdtempSync(join(tmpdir(), "figes-"));
  writeFileSync(join(d, "1819-E0.csv"), "Div,Date\nE0,1\n"); writeFileSync(join(d, "1920-E0.csv"), "Div,Date\nE0,2\n");
  writeFileSync(join(d, "SHA256SUMS"), ["1819-E0.csv", "1920-E0.csv"].map(f => sha256(readFileSync(join(d, f))) + "  " + f).join("\n") + "\n");
  const bloque = f => { try { f(); return false; } catch (e) { return true; } };
  verif("fichiers intacts : acceptés", !bloque(() => verifierFiges(d)));
  writeFileSync(join(d, "1920-E0.csv"), "Div,Date\nE0,3\n");
  verif("fichier modifié (empreinte différente) : calcul bloqué", bloque(() => verifierFiges(d)));
  unlinkSync(join(d, "1920-E0.csv"));
  verif("fichier manquant : calcul bloqué", bloque(() => verifierFiges(d)));
  unlinkSync(join(d, "SHA256SUMS"));
  verif("SHA256SUMS absent : calcul bloqué", bloque(() => verifierFiges(d)));
  rmSync(d, {recursive: true});
}

/* ======================= 11. PRODUCTION INTACTE ======================= */
titre("11. Production intacte");
for (const f of ["stats.js", "lib.js"]) verif(f + (f === "lib.js" ? " (moteur Value)" : "") + " a l'empreinte de l'annexe", sha256(readFileSync(join(RACINE, f))) === ANNEXE[f]);
verif("aucun fichier du relais n'importe analyste/", readdirSync(RACINE).filter(f => f.endsWith(".js")).every(f => !/(import|require)\b[^;\n]*analyste/.test(readFileSync(join(RACINE, f), "utf8"))));
if (process.argv.includes("--sans-relais")) { NON_EXECUTES.push("11. Tests de régression du relais : ignorés à la demande (--sans-relais)."); console.log("  – NON EXÉCUTÉ : tests du relais ignorés (--sans-relais)"); }
else {
  const s = spawnSync(process.execPath, [join(RACINE, "tests", "lancer.mjs")], {cwd: RACINE, encoding: "utf8"});
  const l = (s.stdout || "").split("\n").find(x => /vérifications réussies/.test(x)) || "";
  verif("tests de régression du relais : " + (l.trim() || "aucun résultat"), /^233 vérifications réussies, 0 échec/.test(l.trim()));
}

console.log("\n" + OK + " vérifications réussies, " + KO + " échec(s). Durée : " + Math.round((Date.now() - debut)/1000) + " s.");
if (NON_EXECUTES.length) { console.log("Non exécutés (ce ne sont pas des succès) :"); NON_EXECUTES.forEach(x => console.log("  – " + x)); }
console.log("Empreinte de reproductibilité : " + R1);
process.exit(KO ? 1 : 0);
