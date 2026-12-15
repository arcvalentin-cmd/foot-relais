// Outils des tests de régression : horloge contrôlée, hasard reproductible, faux stockage Cloudflare KV,
// faux réseau (aucun appel réel, aucun crédit). Rien ici n'est utilisé par le relais en production.

/* ---------- horloge et hasard figés ---------- */
export const H = {t:0};
export function installer(t0){
  H.t = t0;
  Date.now = () => H.t;
  let a = 20261215 >>> 0;                           // mulberry32 : mêmes « nombres au hasard » à chaque lancement
  Math.random = () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const st = globalThis.setTimeout;
  globalThis.setTimeout = (fn,ms,...r) => st(fn,0,...r);   // la pause de 6,5 s entre deux appels football-data n'attend pas pendant les tests
}
export const avancer = ms => { H.t += ms; };

/* ---------- faux Cloudflare KV (même comportement : get/put/list paginé/delete, métadonnées) ---------- */
export function fauxKV(){
  const M = new Map(), ecritures = [], suppressions = [];
  const PAGE = 7;                                      // petite page volontaire : vérifie que la lecture paginée (curseur) ne perd rien
  return {
    M, ecritures, suppressions,
    async get(k,type){ const x = M.get(k); if (!x) return null; return type === "json" ? JSON.parse(x.v) : x.v; },
    async put(k,v,o){ ecritures.push(k); M.set(k,{v:String(v),meta:o && o.metadata !== undefined ? JSON.parse(JSON.stringify(o.metadata)) : null}); },
    async delete(k){ suppressions.push(k); M.delete(k); },
    async list({prefix,cursor}){
      const all = [...M.keys()].filter(k => !prefix || k.startsWith(prefix)).sort(), d = cursor ? +cursor : 0, page = all.slice(d,d + PAGE);
      const fin = d + PAGE >= all.length;
      return {keys:page.map(name => ({name,metadata:M.get(name).meta})),list_complete:fin,cursor:fin ? undefined : String(d + PAGE)};
    },
    copie(prefixe){ const o = {}; [...M.keys()].sort().forEach(k => { if (!prefixe || k.startsWith(prefixe)) o[k] = M.get(k).v; }); return o; }
  };
}

/* ---------- faux réseau ---------- */
export function fauxReseau(routeur){
  const journal = {appels:[],credits:0,imprevus:[]};
  globalThis.fetch = async (u,opts) => {
    const url = new URL(typeof u === "string" ? u : u.url);
    journal.appels.push(url.host + url.pathname);
    const r = routeur(url,opts || {},journal);
    if (!r) { journal.imprevus.push(url.href.replace(/apiKey=[^&]+/,"apiKey=***")); throw new Error("appel réseau non prévu par les tests : " + url.host + url.pathname); }
    return new Response(JSON.stringify(r.json),{status:r.status || 200,headers:Object.assign({"Content-Type":"application/json"},r.headers || {})});
  };
  return journal;
}

/* ---------- normalisation et comparaison de la photo de référence ---------- */
export function normaliser(x){
  if (typeof x === "number") return Number.isInteger(x) || !Number.isFinite(x) ? x : Number(x.toPrecision(12));
  if (Array.isArray(x)) return x.map(normaliser);
  if (x && typeof x === "object") { const o = {}; Object.keys(x).sort().forEach(k => { if (x[k] !== undefined) o[k] = normaliser(x[k]); }); return o; }
  return x;
}
export function differences(a,b,chemin,out){
  out = out || []; chemin = chemin || "";
  if (out.length >= 40) return out;
  if (typeof a !== typeof b || Array.isArray(a) !== Array.isArray(b) || (a === null) !== (b === null)) { out.push({chemin,avant:a,maintenant:b}); return out; }
  if (a && typeof a === "object") {
    const ks = [...new Set(Object.keys(a).concat(Object.keys(b)))].sort();
    for (const k of ks) {
      if (!(k in a)) out.push({chemin:chemin + "/" + k,avant:"(absent)",maintenant:b[k]});
      else if (!(k in b)) out.push({chemin:chemin + "/" + k,avant:a[k],maintenant:"(absent)"});
      else differences(a[k],b[k],chemin + "/" + k,out);
    }
    return out;
  }
  if (typeof a === "number" && typeof b === "number") { if (!(a === b || Math.abs(a - b) <= 1e-9 * Math.max(1,Math.abs(a)))) out.push({chemin,avant:a,maintenant:b}); return out; }
  if (a !== b) out.push({chemin,avant:a,maintenant:b});
  return out;
}
