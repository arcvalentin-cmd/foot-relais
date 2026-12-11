// Fonctions pures : retrait de marge, fraîcheur des cotes, évaluation des variantes.
// Aucune dépendance au Worker : testable seule (voir tests.mjs).

export const KS = ["H","D","A"];
export const METHODS = ["prop","shin","power"];
export const METHOD_LABEL = {prop:"Proportionnelle",shin:"Shin",power:"Puissance"};

export const DEFAULT_CFG = {
  method: "prop",          // méthode utilisée en production
  thr: 0.02,               // value minimale
  minOdds: 1.3, maxOdds: 8,
  minP: 0.2,               // probabilité minimale de l'issue selon Pinnacle
  fresh: {
    enabled: true,
    maxAgeFr: 180,         // minutes : âge maximal de la cote française
    maxAgePin: 180,        // minutes : âge maximal de la cote Pinnacle
    maxGap: 60,            // minutes : écart maximal entre les deux horodatages
    allowUnknown: false,   // fraîcheur inconnue = refus
    maxFuture: 5           // minutes : tolérance d'horloge pour un horodatage dans le futur
  }
};

/* ---------- configuration ---------- */
function num(v,def,min,max){ const x = Number(v); return Number.isFinite(x) && x >= min && x <= max ? x : def; }
export function mergeCfg(c){
  c = c || {}; const d = DEFAULT_CFG, f = c.fresh || {};
  return {
    method: METHODS.indexOf(c.method) > -1 ? c.method : d.method,
    thr: num(c.thr,d.thr,0,0.5),
    minOdds: num(c.minOdds,d.minOdds,1.01,100), maxOdds: num(c.maxOdds,d.maxOdds,1.01,1000),
    minP: num(c.minP,d.minP,0,0.9),
    fresh: {
      enabled: typeof f.enabled === "boolean" ? f.enabled : d.fresh.enabled,
      maxAgeFr: num(f.maxAgeFr,d.fresh.maxAgeFr,1,100000),
      maxAgePin: num(f.maxAgePin,d.fresh.maxAgePin,1,100000),
      maxGap: num(f.maxGap,d.fresh.maxGap,1,100000),
      allowUnknown: typeof f.allowUnknown === "boolean" ? f.allowUnknown : d.fresh.allowUnknown,
      maxFuture: num(f.maxFuture,d.fresh.maxFuture,0,1440)
    }
  };
}

/* ---------- retrait de marge (marché 1N2) ---------- */
// odds = {H,D,A} (cotes décimales). Renvoie {ok,method,p,margin,iters,resid,param,warn[]} ou {ok:false,reason}.
export function devig(odds, method){
  method = method || "prop";
  if (METHODS.indexOf(method) < 0) return {ok:false,reason:"méthode inconnue : " + method};
  if (!odds || typeof odds !== "object") return {ok:false,reason:"cotes absentes"};
  const q = {};
  for (const k of KS) {
    const o = odds[k];
    if (typeof o !== "number" || !Number.isFinite(o)) return {ok:false,reason:"cote invalide (" + k + ")"};
    if (o <= 1) return {ok:false,reason:"cote ≤ 1 (" + k + ")"};
    if (o > 1000) return {ok:false,reason:"cote aberrante (" + k + ")"};
    q[k] = 1 / o;
  }
  const s = q.H + q.D + q.A, margin = s - 1;
  if (margin < -1e-9) return {ok:false,reason:"somme des probabilités implicites < 100 % (cotes incohérentes)"};
  if (margin > 0.5) return {ok:false,reason:"marge anormale (" + (margin*100).toFixed(1) + " %)"};
  const out = {ok:true,method,margin,iters:0,resid:0,param:null,warn:[]};
  if (Math.abs(margin) <= 1e-9) { out.p = {H:q.H,D:q.D,A:q.A}; out.warn.push("marge nulle : aucune correction"); return out; }

  let p = null;
  if (method === "prop") {
    p = {H:q.H/s,D:q.D/s,A:q.A/s};
  } else if (method === "power") {
    // trouver k > 1 tel que somme(q^k) = 1 ; f décroît avec k
    const f = k => q.H**k + q.D**k + q.A**k - 1;
    let lo = 1, hi = 2, n = 0;
    while (f(hi) > 0 && n++ < 60) { lo = hi; hi *= 2; }
    if (f(hi) > 0) return {ok:false,reason:"puissance : pas de racine trouvée"};
    for (let i = 0; i < 300; i++) {
      out.iters++; const mid = (lo + hi) / 2, v = f(mid);
      if (v > 0) lo = mid; else hi = mid;
      if (Math.abs(v) < 1e-15 || hi - lo < 1e-15) break;
    }
    const k = (lo + hi) / 2; out.param = k;
    p = {H:q.H**k,D:q.D**k,A:q.A**k};
  } else {
    // Shin : p_i(z) = (sqrt(z² + 4(1−z) q_i² / s) − z) / (2(1−z)) ; trouver z ∈ [0,1) tel que somme(p) = 1
    const P = (z,k) => (Math.sqrt(z*z + 4*(1-z)*q[k]*q[k]/s) - z) / (2*(1-z));
    const g = z => P(z,"H") + P(z,"D") + P(z,"A") - 1;
    let lo = 0, hi = 1 - 1e-9;
    if (!(g(lo) > 0) || !(g(hi) < 0)) return {ok:false,reason:"Shin : pas de racine encadrée"};
    for (let i = 0; i < 300; i++) {
      out.iters++; const mid = (lo + hi) / 2, v = g(mid);
      if (v > 0) lo = mid; else hi = mid;
      if (Math.abs(v) < 1e-15 || hi - lo < 1e-15) break;
    }
    const z = (lo + hi) / 2; out.param = z;
    p = {H:P(z,"H"),D:P(z,"D"),A:P(z,"A")};
  }
  const sum = p.H + p.D + p.A; out.resid = Math.abs(sum - 1);
  if (!(out.resid < 1e-9)) return {ok:false,reason:"non convergé (résidu " + out.resid.toExponential(1) + ")"};
  for (const k of KS) if (!(p[k] > 0 && p[k] < 1)) return {ok:false,reason:"probabilité hors de ]0 ; 1["};
  // l'ordre des issues doit être conservé
  for (const a of KS) for (const b of KS) if (q[a] > q[b] + 1e-12 && !(p[a] > p[b] - 1e-12)) return {ok:false,reason:"ordre des issues non conservé"};
  out.p = p; return out;
}

/* ---------- fraîcheur ---------- */
export function parseTs(x){ if (x == null || x === "") return null; const t = typeof x === "number" ? x : Date.parse(x); return Number.isFinite(t) ? t : null; }
// Horodatage « réel » d'une cote : celui du marché si fourni, sinon celui du bookmaker.
export function tsOf(book){
  const m = parseTs(book && book.um), b = parseTs(book && book.ub);
  if (m != null) return {ts:m,src:"marché"};
  if (b != null) return {ts:b,src:"bookmaker"};
  return {ts:null,src:null};
}
// Contrôle de fraîcheur d'une paire (Pinnacle, bookmaker français) à l'instant de collecte « now ».
export function checkFresh(now, pin, fr, cfg){
  const F = (cfg && cfg.fresh) || DEFAULT_CFG.fresh, reasons = [];
  const age = ts => ts == null ? null : (now - ts) / 60000;
  const out = {enabled:F.enabled,pin:{ts:pin.ts,src:pin.src,age:age(pin.ts)},fr:{ts:fr.ts,src:fr.src,age:age(fr.ts)},gap:null,ok:true,status:"ok",reasons};
  if (pin.ts != null && fr.ts != null) out.gap = Math.abs(pin.ts - fr.ts) / 60000;
  if (!F.enabled) { out.status = "off"; return out; }
  const bad = (st,msg) => { out.ok = false; if (out.status === "ok") out.status = st; reasons.push(msg); };
  if (pin.ts == null) { if (!F.allowUnknown) bad("unknown_pin","fraîcheur de Pinnacle inconnue"); }
  else if (out.pin.age < -F.maxFuture) bad("invalid","horodatage de Pinnacle dans le futur");
  else if (out.pin.age > F.maxAgePin) bad("stale_pin","cote Pinnacle trop ancienne");
  if (fr.ts == null) { if (!F.allowUnknown) bad("unknown_fr","fraîcheur de la cote française inconnue"); }
  else if (out.fr.age < -F.maxFuture) bad("invalid","horodatage de la cote française dans le futur");
  else if (out.fr.age > F.maxAgeFr) bad("stale_fr","cote française trop ancienne");
  if (out.gap != null && out.gap > F.maxGap) bad("gap","écart trop grand entre les deux sources");
  return out;
}
export function fmtAge(m){
  if (m == null) return "inconnu";
  if (m < 1) return "à l’instant";
  if (m < 90) return Math.round(m) + " min";
  if (m < 2880) return Math.round(m/6)/10 + " h";
  return Math.round(m/144)/10 + " j";
}

/* ---------- évaluation ---------- */
// a = {books:[{key,name,o,um,ub,upd}], play:[…bookmakers français…]}
export function evaluate(a, cfg, now){
  cfg = mergeCfg(cfg);
  const pinBook = (a.books || []).filter(b => b.key === "pinnacle")[0];
  if (!pinBook) return {ok:false,reason:"Pas de cote Pinnacle de référence pour ce match."};
  const pin = tsOf(pinBook), ev = {ok:true,cfg,pinBook,pin,methods:{},issues:{}};
  METHODS.forEach(m => { ev.methods[m] = devig(pinBook.o,m); });
  KS.forEach(k => {
    let bestAll = null, bestFresh = null;
    (a.play || []).forEach(b => {
      const o = b.o && b.o[k]; if (typeof o !== "number" || !(o > 1)) return;
      const c = checkFresh(now,pin,tsOf(b),cfg), it = {book:b,o,fresh:c};
      if (!bestAll || o > bestAll.o) bestAll = it;
      if (c.ok && (!bestFresh || o > bestFresh.o)) bestFresh = it;
    });
    ev.issues[k] = {bestAll,bestFresh};
  });
  return ev;
}
// Meilleure issue pour (méthode, avec/sans filtre de fraîcheur). Renvoie null s'il n'y a rien à proposer.
export function pick(ev, method, fresh){
  if (!ev.ok) return null;
  const dv = ev.methods[method], cfg = ev.cfg; if (!dv || !dv.ok) return null;
  let best = null;
  KS.forEach(k => {
    const p = dv.p[k]; if (p < cfg.minP) return;
    const it = fresh ? ev.issues[k].bestFresh : ev.issues[k].bestAll; if (!it) return;
    const v = p * it.o - 1;
    if (!best || v > best.v) best = {k,o:it.o,v,p,item:it};
  });
  if (!best) return null;
  if (best.v < cfg.thr || best.o < cfg.minOdds || best.o > cfg.maxOdds) return null;
  return best;
}
// Meilleure valeur observée, même sous le seuil (pour expliquer un NO BET).
export function bestValue(ev, method, fresh){
  const dv = ev.methods[method]; if (!dv || !dv.ok) return null;
  let best = null;
  KS.forEach(k => {
    if (dv.p[k] < ev.cfg.minP) return;
    const it = fresh ? ev.issues[k].bestFresh : ev.issues[k].bestAll; if (!it) return;
    const v = dv.p[k] * it.o - 1;
    if (!best || v > best.v) best = {k,o:it.o,v,p:dv.p[k],item:it};
  });
  return best;
}
export const VARIANTS = [];
METHODS.forEach(m => [false,true].forEach(f => VARIANTS.push({id:m + "|" + (f ? "fresh" : "nofresh"),method:m,fresh:f})));
