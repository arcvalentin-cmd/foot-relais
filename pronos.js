// Pronostics 1N2 : fonctions PURES (aucune dépendance, aucun accès au stockage).
// Ne touche ni au moteur strict, ni au journal, ni aux seuils de production. Testé dans tests/lancer.mjs.
// Un pronostic = l'issue la plus probable selon le marché (Pinnacle sans sa marge). Ce n'est PAS une value bet :
// le coût attendu (marge payée en jouant la meilleure cote française) est toujours affiché à côté.

export const PRONOS_VERSION = "p1.1";
export const TYPE_SIMPLE = "simple";   // les combinés auront leur propre préfixe de stockage (pc:) et leurs propres règles : jamais mélangés aux simples
export const STATUT_FIABILITE = "provisoire";   // reste « provisoire » tant qu'un protocole statistique ne l'a pas validé : écrit dans chaque enregistrement
// Registre des marchés. Ajouter un marché = ajouter une entrée avec sa fonction de pronostic (generer) et sa règle de résultat (resultat),
// puis passer actif à true. Ni le relais (worker.js), ni le moteur Value, ni le stockage n'ont à changer (prouvé par un test).
// generer(ev) → pronostic ou null ; resultat({gh,ga,k}) → issue du marché. Les fonctions sont assignées plus bas pour le 1N2.
export const MARCHES = {
  "1x2": {actif:true,  libelle:"1N2",               issues:["H","D","A"], donnees:"h2h (déjà collecté, aucun crédit en plus)"},
  "dc":  {actif:false, libelle:"Double chance",     issues:["1X","12","X2"], donnees:"à définir : cotes non collectées aujourd'hui"},
  "ou25":{actif:false, libelle:"Plus/moins 2,5 buts", issues:["O","U"],    donnees:"totals : un crédit de plus par rafraîchissement, à décider"},
  "btts":{actif:false, libelle:"Les deux équipes marquent", issues:["Y","N"], donnees:"requête par match : coût élevé, à décider"}
};
// Seuils FIGÉS : changer un seuil = nouvelle version (les anciens pronostics gardent la leur).
export const FIAB = Object.freeze({
  haute: 0.60,       // probabilité minimale du niveau « élevée » (avant pénalités)
  moyenne: 0.45,     // probabilité minimale du niveau « modérée » (avant pénalités)
  ecartMin: 0.08,    // écart minimal entre les deux premières issues ; en dessous : plafonné à « faible »
  dispersion: 0.05,  // écart (en probabilité) entre un bookmaker français et la référence au-delà duquel on pénalise
  minFR: 3,          // nombre minimal de bookmakers français cotant le match
  penaliteMax: 2     // nombre maximal de niveaux perdus par pénalités
});
export const NIVEAUX = ["faible","modérée","élevée"];
export const LAB = {H:"Domicile",D:"Nul",A:"Extérieur"};
const K3 = ["H","D","A"];
// Bookmakers où l'utilisateur joue réellement : leurs cotes sont AFFICHÉES (champ « jouable »). Information seulement :
// le choix du pronostic, la fiabilité, le coût (« cout ») et les statistiques restent calculés sur l'ensemble des bookmakers français.
export const PRINCIPAUX = Object.freeze(["betclic_fr","winamax_fr"]);
const r4 = x => x == null ? null : Math.round(x*1e4)/1e4;

const heureMarche = x => (typeof x === "string" || typeof x === "number") && x !== "" && Number.isFinite(typeof x === "number" ? x : Date.parse(x)) ? x : null;
function argmax(p){ let b = null; K3.forEach(k => { if (p[k] != null && (b === null || p[k] > p[b])) b = k; }); return b; }

/* ---------- pronostic d'un match à partir d'une analyse de cotes ---------- */
// ev = {e:{id,home_team,away_team,commence_time}, a:{books,play,cons,best,refName}, pr:{H,D,A}|null}
export function pronostiquer(ev, marche){
  marche = marche || "1x2";
  const M = MARCHES[marche];
  if (!M || !M.actif || typeof M.generer !== "function") return null;      // marché non encore implémenté : refus explicite
  return M.generer(ev);
}
function pronostiquer1x2(ev){
  if (!ev || !ev.a || !ev.e) return null;
  const a = ev.a, p = {};
  for (const k of K3) { if (!a.cons || !(a.cons[k] > 0 && a.cons[k] < 1)) return null; p[k] = a.cons[k]; }
  const s = p.H + p.D + p.A; if (!(Math.abs(s - 1) < 1e-6)) return null;
  const pick = argmax(p), tri = K3.slice().sort((x,y) => p[y] - p[x]), ecart = p[tri[0]] - p[tri[1]];
  const ref = a.refName === "Pinnacle" ? "pinnacle" : "fr";
  const best = {}, cout = {};
  for (const k of K3) {
    const b = a.best && a.best[k]; if (!b || !(b.price > 1)) return null;
    best[k] = {o:b.price, bk:b.name, maj:b.upd || null}; cout[k] = 1 - p[k]*b.price;
  }
  // niveau de départ : selon la probabilité
  let niv = p[pick] >= FIAB.haute ? 2 : (p[pick] >= FIAB.moyenne ? 1 : 0), perdus = 0;
  const raisons = ["Probabilité de l’issue : " + Math.round(p[pick]*100) + " % (" + (ref === "pinnacle" ? "Pinnacle, marge retirée" : "moyenne des bookmakers français, marge retirée") + ")."];
  const pen = (txt) => { if (perdus < FIAB.penaliteMax && niv > 0) { niv--; perdus++; raisons.push("− 1 niveau : " + txt); } else raisons.push("(à noter : " + txt + ")"); };
  // 1. le modèle statistique (Poisson) est-il d'accord ?
  const pm = ev.pr && K3.every(k => ev.pr[k] > 0) ? ev.pr : null, mpick = pm ? argmax(pm) : null;
  if (pm && mpick !== pick) pen("le modèle statistique préfère " + LAB[mpick] + ".");
  // 2. les bookmakers français sont-ils d'accord avec la référence ?
  const play = a.play || [];
  let disp = 0; play.forEach(b => { if (b.p && b.p[pick] != null) disp = Math.max(disp, Math.abs(b.p[pick] - p[pick])); });
  if (disp > FIAB.dispersion) pen("les bookmakers ne sont pas d’accord entre eux (écart de " + (disp*100).toFixed(1).replace(".",",") + " points).");
  // 3. assez de bookmakers, et une vraie référence ?
  if (play.length < FIAB.minFR) pen("moins de " + FIAB.minFR + " bookmakers français cotent ce match.");
  if (ref !== "pinnacle") pen("pas de cote Pinnacle : référence moins fiable.");
  // 4. match trop serré : plafond « faible »
  if (ecart < FIAB.ecartMin && niv > 0) { niv = 0; raisons.push("Plafonné à « faible » : match très serré (écart de " + (ecart*100).toFixed(1).replace(".",",") + " points entre les deux premières issues)."); }
  const moins = K3.slice().sort((x,y) => cout[x] - cout[y])[0];
  const jouable = {};      // meilleure cote Betclic / Winamax par issue (null si aucun des deux ne cote l'issue)
  // vu = heure du MARCHÉ seule (champ um du relais : « dernière fois que The Odds API a vu cette cote »), jamais l'heure du bookmaker (ub, obsolète) ;
  // null si absente ou invalide. INFORMATIF : aucun calcul, aucune sélection, aucun filtre ne l'utilise. maj garde son comportement d'origine.
  for (const k of K3) { let j = null; play.forEach(b => { if (PRINCIPAUX.indexOf(b.key) > -1 && b.o && b.o[k] > 1 && (!j || b.o[k] > j.o)) j = {o:b.o[k], bk:b.name, maj:b.upd || null, vu:heureMarche(b.um)}; }); jouable[k] = j; }
  const pin = (a.books || []).filter(b => b.key === "pinnacle")[0];
  const sources = {ref:ref === "pinnacle" ? "Pinnacle (marge retirée, méthode proportionnelle)" : "moyenne des bookmakers français (marge retirée)", pinMaj:pin ? (pin.upd || null) : null,
    bookmakers:play.map(b => ({key:b.key, nom:b.name, maj:b.upd || null})), modele:pm ? "modèle statistique de buts (Poisson), utilisé seulement comme second avis" : null};
  return {id:ev.e.id, ko:ev.e.commence_time, home:ev.e.home_team, away:ev.e.away_team, pick, p:{H:r4(p.H),D:r4(p.D),A:r4(p.A)},
    pm: pm ? {H:r4(pm.H),D:r4(pm.D),A:r4(pm.A)} : null, ref, niveau:NIVEAUX[niv], raisons, best, cout:{H:r4(cout.H),D:r4(cout.D),A:r4(cout.A)},
    moinsCher:moins, jouable, nFR:play.length, disp:r4(disp), ecart:r4(ecart), sources};
}

MARCHES["1x2"].generer = pronostiquer1x2;
MARCHES["1x2"].resultat = res => res.k;

/* ---------- fraîcheur des cotes ---------- */
// Âge = temps écoulé depuis la collecte des cotes (st). Règle FIGÉE (la changer = nouvelle version du protocole) :
//   « actuelle » jusqu'à 12 h ; « ancienne » de 12 h à 30 h (à revérifier chez le bookmaker, jamais présentée comme actuelle) ;
//   « périmée » au-delà de 30 h : l'avis n'est plus une proposition, il n'est pas enregistré et n'est plus jouable dans l'appli.
export const FRAICH = Object.freeze({actuelle:12*3600e3, limite:30*3600e3});
export function fraicheur(st, now){
  if (!(st > 0) || !(now >= st)) return {age:null, niveau:"inconnue"};
  const age = now - st;
  return {age, niveau: age <= FRAICH.actuelle ? "actuelle" : (age <= FRAICH.limite ? "ancienne" : "périmée")};
}

/* ---------- enregistrement figé (append-only côté relais, jamais modifié ni supprimé) ---------- */
// ctx = {t: date de génération (ms), st: date de collecte des cotes (ms), lc, lg, m: marché, ver: n° de version (1 = avis initial)}
export function enregistrement(pron, ctx){
  return {v:PRONOS_VERSION, m:ctx.m || "1x2", type:TYPE_SIMPLE, ver:ctx.ver || 1, id:pron.id,
    t:ctx.t, gen:new Date(ctx.t).toISOString(), st:ctx.st || null, fraicheurCreation:fraicheur(ctx.st || null,ctx.t).niveau, ageCotes:fraicheur(ctx.st || null,ctx.t).age, ko:pron.ko, lc:ctx.lc, lg:ctx.lg, home:pron.home, away:pron.away,
    pick:pron.pick, p:pron.p, pm:pron.pm, ref:pron.ref, niveau:pron.niveau, statutFiabilite:STATUT_FIABILITE, raisons:pron.raisons,
    best:pron.best, jouable:pron.jouable || null, cout:pron.cout, moinsCher:pron.moinsCher, nFR:pron.nFR, disp:pron.disp, ecart:pron.ecart, sources:pron.sources, seuils:FIAB};
}
const FC_LETTRE = {"actuelle":"a","ancienne":"n","périmée":"p","inconnue":"i"};
// version compacte (< 1024 octets) stockée en métadonnée de la clé : permet de tout lister sans lire chaque valeur
export function metaPron(rec){
  const m = {v:rec.v, m:rec.m, ver:rec.ver, id:rec.id, t:rec.t, ko:rec.ko, lc:rec.lc, lg:rec.lg, h:String(rec.home).slice(0,28), a:String(rec.away).slice(0,28),
    pick:rec.pick, p:((MARCHES[rec.m] || MARCHES["1x2"]).issues).map(k => rec.p[k]), nv:rec.niveau[0], ref:rec.ref === "pinnacle" ? 1 : 0,
    o:rec.best[rec.pick].o, bk:String(rec.best[rec.pick].bk).slice(0,16), c:rec.cout[rec.pick]};
  if (rec.fraicheurCreation) m.fc = FC_LETTRE[rec.fraicheurCreation] || "i";   // état des cotes AU MOMENT de la génération : toutes les générations sont conservées et comptées
  if (rec.pm) m.pm = [rec.pm.H,rec.pm.D,rec.pm.A];
  if (rec.jouable && rec.jouable[rec.pick]) { m.oj = rec.jouable[rec.pick].o; m.bj = String(rec.jouable[rec.pick].bk).slice(0,16); }      // cote Betclic / Winamax de l'issue choisie (affichage)
  if (rec.corr) m.corr = String(rec.corr).slice(0,60);
  if (JSON.stringify(m).length > 980) { m.h = m.h.slice(0,14); m.a = m.a.slice(0,14); }
  return m;
}
const NIV_DE = {f:"faible", m:"modérée", "é":"élevée"};
export function niveauDe(m){ return NIV_DE[m.nv] || null; }
export const cleStockage = (m, id, ver) => "pr:" + m + ":" + id + ":v" + ver;
export function lireCle(nom){ const x = /^pr:([a-z0-9]+):(.+):v(\d+)$/.exec(nom); return x ? {m:x[1], id:x[2], ver:+x[3]} : null; }
// Version retenue pour le bilan : la dernière créée AVANT le coup d'envoi (une correction tardive n'efface jamais l'avis initial).
export function versionRetenue(versions, ko){
  const t0 = Date.parse(ko), avant = versions.filter(v => v.t <= t0).sort((a,b) => b.ver - a.ver);
  return avant[0] || versions.slice().sort((a,b) => a.ver - b.ver)[0] || null;
}

/* ---------- résultat et bilan ---------- */
export function issue(gh, ga){ return gh > ga ? "H" : (gh === ga ? "D" : "A"); }
// le résultat d'un match est stocké une fois (score) ; chaque marché en déduit l'issue qui le concerne
export function issueMarche(marche, res){
  const M = MARCHES[marche]; return M && typeof M.resultat === "function" ? M.resultat(res) : null;
}
function wilson(k, n){
  if (!n) return null; const z = 1.959964, ph = k/n, d = 1 + z*z/n, c = ph + z*z/(2*n), w = z*Math.sqrt(ph*(1-ph)/n + z*z/(4*n*n));
  return {p:ph, lo:(c - w)/d, hi:(c + w)/d};
}
// items : [{niveau, pick, p:[H,D,A], res:"H|D|A"|null}]. Seuls les pronostics résolus comptent.
export function bilan(items){
  const out = {total:items.length, resolus:0, parNiveau:{}, global:null};
  const mk = () => ({n:0, ok:0, somP:0, brier:0});
  const acc = {faible:mk(), "modérée":mk(), "élevée":mk(), tous:mk()};
  for (const it of items) {
    if (!it.res) continue; out.resolus++;
    const pk = {H:it.p[0], D:it.p[1], A:it.p[2]}, hit = it.res === it.pick ? 1 : 0;
    let br = 0; K3.forEach(k => { const o = it.res === k ? 1 : 0; br += (pk[k] - o) ** 2; });
    for (const g of [it.niveau, "tous"]) { const a = acc[g]; if (!a) continue; a.n++; a.ok += hit; a.somP += pk[it.pick]; a.brier += br; }
  }
  for (const g of Object.keys(acc)) {
    const a = acc[g];
    out.parNiveau[g] = {n:a.n, ok:a.ok, taux:a.n ? a.ok/a.n : null, ic:wilson(a.ok,a.n), probMoy:a.n ? a.somP/a.n : null, brier:a.n ? a.brier/a.n : null};
  }
  out.global = out.parNiveau.tous;
  // étiquettes lisibles : « provisoire » tant qu'un niveau a moins de 30 pronostics résolus
  out.provisoire = ["faible","modérée","élevée"].some(g => out.parNiveau[g].n < 30);
  out.ordreOk = (() => {            // les niveaux se suivent-ils dans le bon ordre ? (seulement si assez de données)
    const t = ["faible","modérée","élevée"].map(g => out.parNiveau[g]); if (t.some(x => x.n < 30)) return null;
    return t[0].taux <= t[1].taux && t[1].taux <= t[2].taux;
  })();
  return out;
}
