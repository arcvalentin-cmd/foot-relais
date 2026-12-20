// Stockage et tâches des PRONOSTICS (relais). Module INDÉPENDANT du moteur Value : il n'importe rien de worker.js ni de lib.js,
// n'écrit que sous les préfixes pr:, pres:, plog:, pconf: (et les clés lastrec, pact = compteur de la collecte manuelle, pcq = file des coupes, snap:X… = instantanés des coupes, jamais lus par le moteur Value ;
// credits = compteur de crédits The Odds API, PARTAGÉ avec le moteur Value : mis à jour seulement par majCredits, voir plus bas), ne lit que les instantanés d'analyse déjà collectés
// (donc aucun crédit The Odds API en plus) et n'a aucune route de suppression ni de modification.
//   pr:<marché>:<id>:v<n>  pronostic figé. v1 = avis initial. Une correction crée v2, v3… (jamais d'écrasement).
//   pres:<id>              résultat réel du match (score), écrit une seule fois.
// D = dépendances fournies par le relais : {LG, HORIZON, fd, nsim}.
import {contexteMatch, contexteEquipe, tableau} from "./contexte.js";
import {ESPN_URL, lireScoreboardESPN, joursESPN, rapprocherESPN} from "./espn.js";
import {pronostiquer, enregistrement, metaPron, cleStockage, lireCle, versionRetenue, issue, issueMarche, fraicheur, FRAICH, MARCHES, NIVEAUX, PRONOS_VERSION, FIAB, STATUT_FIABILITE} from "./pronos.js";

const MAX_PAR_PASSE = 12, DELAI_MAX = 7*864e5, DELAI_RES = 100*60e3;     // DELAI_MAX : au-delà de 7 jours sans résultat on ne réessaie plus (match reporté…), signalé par l'audit ; DELAI_RES : 1re recherche du résultat 100 min après le coup d'envoi (la source ne renvoie que les matchs « terminés »), puis à chaque passage
async function kget(env,k,def){ const v = await env.FOOT.get(k,"json"); return v == null ? def : v; }
async function listAll(env,prefix){
  const out = []; let cursor;
  do { const r = await env.FOOT.list({prefix,cursor}); out.push(...r.keys); cursor = r.list_complete ? undefined : r.cursor; } while (cursor);
  return out;
}
// écriture « seulement si absente » : un pronostic ou un résultat déjà présent n'est jamais réécrit
// KV n'offre pas d'écriture conditionnelle atomique : deux exécutions qui se chevauchent peuvent donc toutes deux voir « absent ».
// Parade en 3 temps : (1) chaque exécution a un identifiant (run) inscrit dans l'enregistrement ; (2) elle laisse une trace
// plog:<clé>:<run> (append-only) AVANT d'écrire, donc même une exécution interrompue juste après l'écriture est tracée ; (3) elle relit la clé : si c'est le run d'une autre exécution qui y figure, elle est perdante,
// ne compte rien et consigne le chevauchement dans pconf:. Le contenu étant dérivé du même instantané de cotes, la valeur
// conservée reste un pronostic complet et valide. /api/pronos/audit liste tout chevauchement détecté.
let SEQ = 0;
export const nouveauRun = now => now.toString(36) + "-" + (++SEQ).toString(36) + "-" + Math.random().toString(36).slice(2,8);
async function putSiAbsent(env,key,val,meta,run){
  if (await env.FOOT.get(key)) return false;
  if (run) {
    val = Object.assign({},val,{run});
    await env.FOOT.put("plog:" + key + ":" + run,JSON.stringify({t:Date.now(),run}));      // la trace passe AVANT l'écriture : toute écriture a donc une trace
  }
  await env.FOOT.put(key,JSON.stringify(val),{metadata:meta});
  if (!run) return true;
  const relu = await env.FOOT.get(key,"json");
  if (relu && relu.run && relu.run !== run) {
    await env.FOOT.put("pconf:" + key + ":" + run,JSON.stringify({t:Date.now(),perdant:run,conserve:relu.run}));
    return false;
  }
  return true;
}
/* ---------- lecture groupée : une entrée par (marché, match), avec toutes ses versions ---------- */
export async function chargerGroupes(env){
  const g = new Map();
  for (const k of await listAll(env,"pr:")) {
    const c = lireCle(k.name); if (!c || !k.metadata) continue;
    const id = c.m + ":" + c.id; if (!g.has(id)) g.set(id,{m:c.m,id:c.id,versions:[]});
    g.get(id).versions.push(k.metadata);
  }
  g.forEach(x => x.versions.sort((a,b) => a.ver - b.ver));
  return g;
}

/* ---------- enregistrement automatique (premier avis sur les 72 h) ---------- */
export async function enregistrer(env,D,now){
  const connus = await chargerGroupes(env), run = nouveauRun(now); let n = 0;
  for (const m of Object.keys(MARCHES).filter(x => MARCHES[x].actif)) {
    for (const l of D.LG.concat(env.NINJAS_KEY ? COUPES.map(c => [c[0],c[1]]) : [])) {      // les coupes ne sont enregistrées que si leur source de résultat (NINJAS_KEY) existe : sinon elles resteraient « en attente » indéfiniment
      if (n >= MAX_PAR_PASSE) break;
      const s = await kget(env,"snap:"+l[0],null);
      if (!s || !Array.isArray(s.events)) continue;      // aucune génération n'est écartée : une collecte ancienne ou d'âge inconnu est enregistrée avec son statut (fraicheurCreation)
      for (const x of s.events) {
        if (n >= MAX_PAR_PASSE) break;
        const id = x && x.e && x.e.id; if (!id || connus.has(m + ":" + id)) continue;
        const ko = Date.parse(x.e.commence_time); if (!(ko > now + 30*60e3 && ko < now + D.HORIZON)) continue;
        const p = pronostiquer(x,m); if (!p) continue;
        const rec = enregistrement(p,{t:now,st:s.t,lc:l[0],lg:l[1],m,ver:1});
        if (await putSiAbsent(env,cleStockage(m,id,1),rec,metaPron(rec),run)) { connus.set(m + ":" + id,{m,id,versions:[metaPron(rec)]}); n++; }
      }
    }
  }
  return n;
}

/* ---------- cadence : appelé à chaque passage du cron (toutes les 15 min) sur les passages SANS analyse ---------- */
// - une analyse a eu lieu depuis le dernier enregistrement (planifiée OU lancée à la main) → enregistrement, répété à chaque
//   passage tant qu'il reste des pronostics à enregistrer (12 par passage au maximum) ;
// - une fois par heure (le passage de la première minute 00-14) : balayage d'enregistrement (filet de sécurité) ; à chaque passage :
//   résolution des résultats (dès 100 min après le coup d'envoi, uniquement pour les matchs « terminés »). Aucune écriture n'est nécessaire pour cadencer (pas de compteur à écrire) : les écritures KV sont comptées.
/* File des coupes : une coupe par passage, deux relevés par jour (dès 06:00 UTC et dès 18:00 UTC). Appelée aussi pendant les passages où le moteur
   analyse un championnat, pour que les coupes ne passent pas après les 6 championnats. Une seule coupe par passage, erreurs isolées. */
export async function cycleCoupes(env,D,now){
  if (env.PRONOS_OFF) return {off:true};
  const out = {}, hU = new Date(now).getUTCHours(), slot = new Date(now).toISOString().slice(0,10) + (hU >= 18 ? "b" : "");
  if (hU < 6) return out;
  try { let q = await kget(env,"pcq",{slot:"",todo:[]}); if (q.slot !== slot) q = {slot,todo:COUPES.map(c => c[0])};
    if (q.todo.length) { const cd = q.todo.shift(); out.coupe = await collecterCoupe(env,D,cd,now,false); await env.FOOT.put("pcq",JSON.stringify(q)); } } catch(e) { out.errCoupe = String(e.message || e); }
  return out;
}
export async function cycle(env,D,now){
  if (env.PRONOS_OFF) return {off:true};      // interrupteur d'urgence (variable Cloudflare) : aucune lecture ni écriture de pronostic
  const heure = new Date(now).getUTCMinutes() < 15;          // un seul passage par heure (cron */15) : cadence sans aucune écriture
  const cr = await kget(env,"credits",null), nouveau = !!(cr && cr.t > await kget(env,"lastrec",0));   // « credits » est écrit à chaque analyse (planifiée ou manuelle)
  const out = {};
  if (nouveau || heure) {
    out.rec = await enregistrer(env,D,now);
    if (nouveau && out.rec < MAX_PAR_PASSE) await env.FOOT.put("lastrec",JSON.stringify(cr.t));
  }
  { const r = await cycleCoupes(env,D,now); if (r.coupe !== undefined) out.coupe = r.coupe; if (r.errCoupe) out.errCoupe = r.errCoupe; }
  if (out.rec === undefined || out.rec < MAX_PAR_PASSE) out.res = await resoudre(env,D,now);      // à chaque passage : le résultat est inscrit dès que la source indique « terminé »
  return out;
}

/* Écussons des équipes de coupe : repris des données football-data déjà en cache pour les championnats (aucun appel, aucun crédit).
   Correspondance prudente (similarité ≥ 0,75) ; une équipe absente (ex. division inférieure) garde ses initiales. */
export async function crestsConnus(env,D){
  const liste = [];
  for (const l of D.LG) { const c = await kget(env,"res:" + l[0],null); if (c && c.teams) Object.keys(c.teams).forEach(id => { const t = c.teams[id]; if (t && t.crest && Array.isArray(t.names)) liste.push(t); }); }
  const memo = new Map();
  return {cherche(nom){
    if (!nom) return null; if (memo.has(nom)) return memo.get(nom);
    let best = null, bs = 0.75;
    for (const t of liste) for (const n of t.names) { const sc = D.nsim(nom,{name:n}); if (sc > bs) { bs = sc; best = t.crest; } }
    memo.set(nom,best); return best;
  }};
}

/* ---------- résultats des coupes : score à 90 minutes via API Ninjas ----------
   Règle : mi-temps 1 + mi-temps 2 (period_scores). Contrôles avant toute écriture : temps réglementaire → doit égaler le score final ;
   prolongations / tirs au but → la somme de toutes les périodes doit égaler le score final ; sinon RIEN n'est écrit (le match reste « en attente »).
   Le résultat est écrit une seule fois (putSiAbsent), comme pour les championnats. */
export function score90Ninjas(x){
  if (!x || x.status !== "final" || !x.period_scores || !Array.isArray(x.period_scores.home) || !Array.isArray(x.period_scores.away)) return null;
  const H = x.period_scores.home.map(Number), A = x.period_scores.away.map(Number);
  if (H.length < 2 || A.length < 2 || H.concat(A).some(v => !Number.isFinite(v)) || !Number.isFinite(x.home_score) || !Number.isFinite(x.away_score)) return null;
  const gh = H[0] + H[1], ga = A[0] + A[1], tot = a => a.reduce((p,q) => p + q,0);
  if (x.decided_in === "regulation") { if (gh !== x.home_score || ga !== x.away_score) return null; }
  else if (x.decided_in === "extra_time" || x.decided_in === "penalties") { if (tot(H) !== x.home_score || tot(A) !== x.away_score) return null; }
  else return null;
  return {gh,ga,mode:x.decided_in,final:x.home_score + "-" + x.away_score};
}
/* Rotation équitable (20/12/2026) : l'ordre des matchs en attente dépend des clés KV (identifiants The Odds API, ordre arbitraire mais fixe),
   donc l'ancien « 2 premières coupes / 4 premières dates » pouvait écarter durablement une coupe ou une date. Désormais :
   - pour chaque coupe en attente, ses dates utiles sont triées chronologiquement et découpées en lots de 4 au plus ;
   - tous les lots (coupe, dates) sont rangés dans un ordre fixe (code de coupe, puis date) ;
   - chaque passage traite 2 lots, à partir d'une position qui avance de 2 lots par heure → chaque lot est traité au moins une fois toutes les ⌈lots/2⌉ heures ;
   - plafond dur : MAX_REQ_COUPES = 8 requêtes par passage (identique à l'ancien maximum 2 coupes × 4 dates). Aucune écriture KV ajoutée. */
export const MAX_REQ_COUPES = 8, LOTS_PAR_PASSE = 2, JOURS_PAR_LOT = 4;
export function choisirLots(joursParCoupe,now){
  const lots = [];
  Object.keys(joursParCoupe).sort().forEach(code => {
    const J = [...new Set(joursParCoupe[code])].sort();
    for (let i = 0; i < J.length; i += JOURS_PAR_LOT) lots.push({code, jours:J.slice(i,i + JOURS_PAR_LOT)});
  });
  if (lots.length <= LOTS_PAR_PASSE) return lots;
  const k = (Math.floor(now / 3600e3) * LOTS_PAR_PASSE) % lots.length, out = [];
  for (let i = 0; i < LOTS_PAR_PASSE; i++) out.push(lots[(k + i) % lots.length]);
  return out;
}
async function resoudreCoupes(env,D,pend,now,run){
  if (!pend.length) return 0;
  const jour = t => new Date(t).toISOString().slice(0,10); let n = 0, req = 0;
  const joursParCoupe = {};
  for (const m of pend) {
    if (!COUPES.some(c => c[0] === m.lc)) continue;
    if (m.lc !== "XCDF" && !env.NINJAS_KEY) continue;          // sans clé API Ninjas, seules les coupes servies par ESPN sont traitées
    const t = Date.parse(m.ko), J = joursParCoupe[m.lc] || (joursParCoupe[m.lc] = []);
    if (m.lc === "XCDF") J.push(...joursESPN(m.ko)); else J.push(jour(t),jour(t + 864e5));
  }
  for (const lot of choisirLots(joursParCoupe,now)) {
    const code = lot.code, cp = COUPES.filter(c => c[0] === code)[0];
    const mine = pend.filter(m => m.lc === code), pris = new Set();
    if (code === "XCDF") {                     // Coupe de France : ESPN uniquement (API Ninjas ne couvre pas les 32es, constaté du 18 au 20/12/2026)
      const acceptes = new Map();
      for (const d of lot.jours) {
        if (req >= MAX_REQ_COUPES) break; req++;
        try { const r = await fetch(ESPN_URL + "?dates=" + d); const j = r.ok ? await r.json() : null;
          lireScoreboardESPN(j).acceptes.forEach(x => { if (x.id) acceptes.set(x.id,x); }); } catch(e) {}
      }
      for (const m of mine) {
        const best = rapprocherESPN(m,[...acceptes.values()],D.nsim,pris); if (!best) continue;
        if (best.mode !== "regulation" && issue(best.gh,best.ga) !== "D") continue;      // garde-fou : tirs au but / prolongation → toujours nul
        pris.add(best.id);
        const v = {gh:best.gh,ga:best.ga,k:issue(best.gh,best.ga),score:best.gh + "-" + best.ga,t:now,src:"espn",mode:best.mode,final:best.final,espn:best.id};
        if (best.tab) v.tab = best.tab;
        if (await putSiAbsent(env,"pres:" + m.id,v,v,run)) n++;
      }
      continue;
    }
    const vus = new Map();
    for (const d of lot.jours) {
      if (req >= MAX_REQ_COUPES) break; req++;
      try { const r = await fetch(NJ_URL + "?league=" + cp[3] + "&date=" + d + "&status=final",{headers:{"X-Api-Key":env.NINJAS_KEY}});
        const j = r.ok ? await r.json() : null; if (Array.isArray(j)) j.forEach(x => { if (x && x.game_id) vus.set(x.game_id,x); }); } catch(e) {}
    }
    for (const m of mine) {
      let best = null, bs = 0.4;
      vus.forEach(x => {
        if (pris.has(x.game_id) || !x.home_team || !x.away_team) return;
        if (Math.abs(Date.parse(x.start_time) - Date.parse(m.ko)) > 36*3600e3) return;
        const sc = Math.min(D.nsim(m.h,{name:x.home_team.name}),D.nsim(m.a,{name:x.away_team.name})); if (sc > bs) { bs = sc; best = x; }
      });
      const r90 = best && score90Ninjas(best); if (!r90) continue;
      pris.add(best.game_id);
      const v = {gh:r90.gh,ga:r90.ga,k:issue(r90.gh,r90.ga),score:r90.gh + "-" + r90.ga,t:now,src:"api-ninjas",mode:r90.mode,final:r90.final};
      if (await putSiAbsent(env,"pres:" + m.id,v,v,run)) n++;
    }
  }
  return n;
}

/* ---------- correction : crée une NOUVELLE version horodatée, l'ancienne reste intacte ---------- */
const MODIFIABLES = ["pick","p","niveau","raisons","best","cout","moinsCher","pm","sources"];
export async function ajouterVersion(env,{m,id,changes,raison},now){
  if (!MARCHES[m]) return {erreur:"marché inconnu"};
  if (!raison || String(raison).trim().length < 5) return {erreur:"raison de la correction obligatoire"};
  const groupes = await chargerGroupes(env), g = groupes.get(m + ":" + id); if (!g) return {erreur:"pronostic introuvable"};
  const der = g.versions[g.versions.length - 1], cur = await kget(env,cleStockage(m,id,der.ver),null); if (!cur) return {erreur:"version précédente illisible"};
  const rec = Object.assign({},cur);
  for (const k of Object.keys(changes || {})) { if (MODIFIABLES.indexOf(k) < 0) return {erreur:"champ non modifiable : " + k}; rec[k] = changes[k]; }
  if (changes && changes.pick && MARCHES[m].issues.indexOf(rec.pick) < 0) return {erreur:"issue invalide"};
  if (changes && changes.niveau && NIVEAUX.indexOf(rec.niveau) < 0) return {erreur:"niveau invalide"};
  Object.assign(rec,{ver:der.ver + 1, t:now, gen:new Date(now).toISOString(), corr:String(raison).trim(), corrigeDe:der.ver});
  const ok = await putSiAbsent(env,cleStockage(m,id,rec.ver),rec,metaPron(rec),nouveauRun(now));
  return ok ? {ok:true,ver:rec.ver} : {erreur:"cette version existe déjà"};
}

/* ---------- résultats : le score est écrit une fois ; il est rattaché au match par équipes ET horaire ---------- */
export async function resoudre(env,D,now){
  const G = await chargerGroupes(env); if (!G.size) return 0;
  const done = new Set((await listAll(env,"pres:")).map(k => k.name.slice(5)));
  const pend = [], vus = new Set();
  G.forEach(g => { const r = versionRetenue(g.versions,g.versions[0].ko); if (r && !done.has(g.id) && !vus.has(g.id) && Date.parse(r.ko) + DELAI_RES < now && Date.parse(r.ko) + DELAI_MAX > now) { vus.add(g.id); pend.push(r); } });
  if (!pend.length) return 0;
  const day = t => new Date(t).toISOString().slice(0,10), run = nouveauRun(now); let n = 0;
  for (const code of [...new Set(pend.filter(m => !/^X/.test(m.lc)).map(m => m.lc))].slice(0,3)) {
    const mine = pend.filter(m => m.lc === code), ts = mine.map(m => Date.parse(m.ko));
    const r = await D.fd(env,"/competitions/"+code+"/matches?status=FINISHED&dateFrom="+day(Math.min(...ts)-864e5)+"&dateTo="+day(Math.max(...ts)+864e5));
    if (!r.ok || !r.json || !r.json.matches) continue;
    const pris = new Set();       // un match terminé ne peut être attribué qu'à un seul pronostic
    for (const m of mine) {
      let best = null, bs = 0.4;
      r.json.matches.forEach(x => {
        if (pris.has(x.id != null ? x.id : x.utcDate + x.homeTeam.name)) return;
        if (Math.abs(Date.parse(x.utcDate) - Date.parse(m.ko)) > 36*3600e3) return;
        const sc = Math.min(D.nsim(m.h,x.homeTeam),D.nsim(m.a,x.awayTeam)); if (sc > bs) { bs = sc; best = x; }
      });
      const ft = best && best.score && best.score.fullTime; if (!ft || ft.home == null || ft.away == null) continue;
      pris.add(best.id != null ? best.id : best.utcDate + best.homeTeam.name);
      const v = {gh:ft.home,ga:ft.away,k:issue(ft.home,ft.away),score:ft.home+"-"+ft.away,t:now};
      if (await putSiAbsent(env,"pres:"+m.id,v,v,run)) n++;
    }
  }
  if (new Date(now).getUTCMinutes() < 15) n += await resoudreCoupes(env,D,pend.filter(m => /^X/.test(m.lc)),now,run);      // coupes : une fois par heure au plus (quota de la source)
  return n;
}

/* ---------- coupes nationales : affichage d'information seulement ----------
   Collectées comme les championnats (mêmes bookmakers, mêmes deux passages par jour). Enregistrées dans l'historique SEULEMENT si la clé NINJAS_KEY existe
   (sinon affichage d'information), dans une catégorie séparée (lc commençant par X) ; résultat = score à 90 minutes (périodes 1 + 2) fourni par API Ninjas.
   Écriture propre : snap:<code> (le moteur Value ne lit que ses six championnats) et la file pcq. Coût : /sports et /events gratuits ;
   1 crédit par coupe qui a des matchs dans les 72 h ; ignorée si moins de 100 crédits (50 en manuel). */
export const COUPES = [["XCDR","Copa del Rey","Copa del Rey","copadelrey"],["XEFL","EFL Cup","EFL Cup","eflcup"],["XCIT","Coppa Italia","Coppa Italia","coppaitalia"],["XCDF","Coupe de France","Coupe de France","coupedefrance"],["XDFB","DFB-Pokal","DFB-Pokal","dfbpokal"]];
const LGP = D => D.LG.concat(COUPES.map(c => [c[0],c[1],null,true]));      // championnats + coupes (lecture / affichage)
const OD_URL = "https://api.the-odds-api.com/v4";
async function getJ(u){ try { const r = await fetch(u); let j = null; try { j = await r.json(); } catch(e) {} return {ok:r.ok,status:r.status,json:j,rem:r.headers && typeof r.headers.get === "function" ? r.headers.get("x-requests-remaining") : null}; } catch(e) { return {ok:false,status:0,json:null,rem:null}; } }
/* ---------- compteur de crédits The Odds API (clé « credits », même format que le moteur Value : {rem, t}) ----------
   Mis à jour après chaque relevé de cotes d'une coupe (la requête qui consomme le crédit), comme pour les championnats. Règles :
   1. valeur lue dans l'en-tête x-requests-remaining : nombre ≥ 0 écrit en chiffres, sinon IGNORÉE (absente, vide, texte, négative…) ;
   2. jamais une lecture plus ancienne (ou de même heure) que le compteur enregistré ;
   3. une HAUSSE n'est acceptée que si le compteur enregistré a plus d'une heure (renouvellement mensuel du forfait) : pendant l'heure qui suit
      une lecture, le solde ne peut que baisser, donc une valeur plus haute serait une lecture périmée → on garde la plus basse (prudent pour les garde-fous) ;
   4. un compteur enregistré illisible peut être remplacé par une lecture valide. Aucun autre champ, aucune autre clé n'est touché. */
const HAUSSE_APRES = 60*60e3;
export function lireCompteur(h){ if (h == null) return null; const x = String(h).trim(); if (!/^\d+(\.\d+)?$/.test(x)) return null; const n = Number(x); return Number.isFinite(n) && n >= 0 && n < 1e9 ? n : null; }
export function nouveauCompteur(ancien,rem,t){
  if (rem == null || !(t > 0)) return null;
  if (!ancien || typeof ancien.rem !== "number" || !Number.isFinite(ancien.rem) || !(ancien.t > 0)) return {rem,t};
  if (!(t > ancien.t)) return null;
  if (rem > ancien.rem && t - ancien.t < HAUSSE_APRES) return null;
  return {rem,t};
}
async function majCredits(env,entete,t){ const rem = lireCompteur(entete); if (rem == null) return false; const n = nouveauCompteur(await kget(env,"credits",null),rem,t); if (!n) return false; await env.FOOT.put("credits",JSON.stringify(n)); return true; }
const normCp = x => String(x || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/[^a-z0-9]+/g," ").trim();
export const cleCoupe = (sports,titre) => {      // titre exact d'abord ; sinon titre contenu dans celui de la source, ou identifiant de la clé (ex. soccer_spain_copa_del_rey)
  if (!Array.isArray(sports)) return null;
  const t = normCp(titre), ok = sports.filter(x => x && x.active && /^soccer/.test(x.key));
  const e = ok.filter(x => normCp(x.title) === t)[0] || ok.filter(x => normCp(x.title).includes(t) || normCp(x.key).includes(t))[0];
  return e ? e.key : null;
};
export async function collecterCoupe(env,D,code,now,manuel){
  const cp = COUPES.filter(c => c[0] === code)[0]; if (!cp) return {erreur:"coupe inconnue"};
  if (!env.ODDS_KEY || typeof D.analyseCote !== "function" || !D.BK) return {erreur:"collecte indisponible"};
  const cr = await kget(env,"credits",null);
  if (cr && cr.rem != null && cr.rem < (manuel ? 50 : 100)) return {saute:"crédits",rem:cr.rem};
  const prev = await kget(env,"snap:" + code,null); if (prev && now - prev.t < 25*60e3) return {saute:"récent"};
  const sp = await getJ(OD_URL + "/sports?apiKey=" + env.ODDS_KEY); if (!sp.ok) return {erreur:"sports : " + sp.status};
  const cle = cleCoupe(sp.json,cp[2]); if (!cle) return {inactive:true};       // compétition hors saison : rien n'est écrit
  const lim = now + D.HORIZON, ev = await getJ(OD_URL + "/sports/" + cle + "/events?apiKey=" + env.ODDS_KEY);
  if (!ev.ok || !Array.isArray(ev.json)) return {erreur:"événements : " + ev.status};
  // fréquence adaptée : si le premier match de la coupe est dans plus de 24 h et qu'un relevé de moins de 13 h existe déjà, on ne dépense pas de crédit
  { const proches = ev.json.map(e => Date.parse(e.commence_time)).filter(t => t > now && t < now + D.HORIZON).sort((x,y) => x - y);
    if (proches.length && proches[0] > now + 24*3600e3 && prev && Array.isArray(prev.events) && prev.events.length && now - prev.t < 13*3600e3) return {saute:"loin",premier:proches[0]}; }
  if (!ev.json.some(e => { const t = Date.parse(e.commence_time); return t > now && t < lim; })) { await env.FOOT.put("snap:" + code,JSON.stringify({t:now,name:cp[1],events:[],cle})); return {events:0}; }
  const od = await getJ(OD_URL + "/sports/" + cle + "/odds/?bookmakers=" + D.BK + "&markets=h2h&oddsFormat=decimal&apiKey=" + env.ODDS_KEY), tc = Date.now();
  if (!od.ok || !Array.isArray(od.json)) return {erreur:"cotes : " + od.status};
  await majCredits(env,od.rem,tc);      // compteur renvoyé par The Odds API pour ce relevé (le seuil 100 / 50 ci-dessus le lira au prochain appel)
  const out = []; let lus = 0, sansAnalyse = 0; const ecartes = [];
  for (const e of od.json) { const t = Date.parse(e.commence_time); if (!(t > now && t < lim)) continue; lus++; const a = D.analyseCote(e); if (!a) { sansAnalyse++; if (ecartes.length < 20) ecartes.push({h:e.home_team,a:e.away_team,ko:e.commence_time,bk:(e.bookmakers || []).filter(x => (x.markets || []).some(m => m.key === "h2h")).map(x => x.key)}); continue; } out.push({e:{id:e.id,home_team:e.home_team,away_team:e.away_team,commence_time:e.commence_time},a,pr:null,d:null,hc:null,ac:null}); }
  await env.FOOT.put("snap:" + code,JSON.stringify({t:tc,name:cp[1],events:out,cle,lus,sansAnalyse,ecartes}));
  return {events:out.length,lus,sansAnalyse};
}

/* ---------- collecte manuelle depuis Pronos IA (bouton « Collecter les cotes ») ----------
   Lance la MÊME analyse que « Tout actualiser » de Foot Analyst (D.analyse = analyseLeague du relais, manual=true), ligue par ligue.
   Garde-fous côté relais : crédits restants ≥ 50, 30 min minimum entre deux lancements, 3 lancements par jour (jour UTC),
   et chaque ligue n'est acceptée que dans les 15 min qui suivent l'étape « debut ». Seule écriture propre : la clé pact (compteur).
   Aucun pronostic n'est modifié ; l'étape « fin » ne fait qu'enregistrer les nouveaux matchs (enregistrer, insert-only). */
const ACT_ATTENTE = 30*60e3, ACT_FENETRE = 15*60e3, ACT_MAX_JOUR = 3, ACT_CREDITS_MIN = 50;
async function actualiser(url,request,env,D,json){
  if (request.method !== "POST") return json({error:"méthode non autorisée : utiliser POST"},405);
  if (typeof D.analyse !== "function") return json({error:"collecte indisponible"},501);
  const now = Date.now(), jour = new Date(now).toISOString().slice(0,10), st = await kget(env,"pact",{}), etape = url.searchParams.get("etape"), code = url.searchParams.get("code");
  if (etape === "debut") {
    const cr = await kget(env,"credits",null);
    if (cr && cr.rem != null && cr.rem < ACT_CREDITS_MIN) return json({refus:"credits",rem:cr.rem,message:"Crédits The Odds API trop bas ("+cr.rem+" restants) : collecte manuelle bloquée par sécurité."});
    if (st.last && now - st.last < ACT_ATTENTE) { const m = Math.ceil((ACT_ATTENTE - (now - st.last))/60000); return json({refus:"attente",message:"Une collecte vient d’être lancée. Réessaie dans "+m+" min.",reste_min:m}); }
    const n = st.jour === jour ? (st.n || 0) : 0;
    if (n >= ACT_MAX_JOUR) return json({refus:"quota",message:"Limite de "+ACT_MAX_JOUR+" collectes manuelles par jour atteinte. Les collectes automatiques continuent (vers 7 h et 19 h)."});
    await env.FOOT.put("pact",JSON.stringify({last:now,jour,n:n+1,ouvert:now}));
    return json({ok:true,ligues:D.LG.map(l => [l[0],l[1]]).concat(COUPES.map(c => [c[0],c[1]])),rem:cr ? cr.rem : null,restantes_aujourdhui:ACT_MAX_JOUR - n - 1});
  }
  if (!st.ouvert || now - st.ouvert > ACT_FENETRE) return json({refus:"session",message:"Aucune collecte en cours : relance depuis le bouton."},403);
  if (etape === "fin") {
    const rec = await enregistrer(env,D,now);
    await env.FOOT.put("pact",JSON.stringify(Object.assign({},st,{ouvert:0})));
    return json({ok:true,enregistres:rec});
  }
  if (code && COUPES.some(c => c[0] === code)) { try { return json({code,ok:true,res:await collecterCoupe(env,D,code,now,true)}); } catch(e) { return json({code,ok:false,erreur:String(e.message || e)}); } }
  const lg = code && D.LG.filter(l => l[0] === code)[0];
  if (!lg) return json({error:"compétition inconnue"},400);
  try { const r = await D.analyse(env,lg,true); return json({code,ok:true,res:r}); }
  catch(e) { return json({code,ok:false,erreur:String(e.message || e)}); }
}

/* ---------- diagnostic (lecture seule, 0 crédit) : que voient The Odds API et football-data.org pour les 72 prochaines heures ? ----------
   The Odds API : /sports et /events ne consomment aucun crédit (aucun appel /odds ici). football-data.org : un seul appel /matches.
   Aucune écriture (ni KV, ni journal) ; la clé n'est jamais renvoyée. */
async function diagnostic(env,D,json){
  const now = Date.now(), lim = now + D.HORIZON, OD = "https://api.the-odds-api.com/v4", out = {t:now,odds:{},fd:{}};
  const get = async (u,h) => { try { const r = await fetch(u,{headers:h||{}}); let j = null; try { j = await r.json(); } catch(e) {} return {ok:r.ok,status:r.status,json:j}; } catch(e) { return {ok:false,status:0,json:null,err:String(e.message||e)}; } };
  if (!env.ODDS_KEY) out.odds = {erreur:"clé Odds API absente du relais"};
  else {
    const sp = await get(OD + "/sports?apiKey=" + env.ODDS_KEY);
    out.odds.football_actifs = sp.ok && Array.isArray(sp.json) ? sp.json.filter(x => /^soccer/.test(x.key) && x.active).map(x => ({cle:x.key,titre:x.title})) : {erreur:"sports : " + sp.status};
    const cibles = D.LG.map(l => [l[0],l[1],l[2]]).concat(COUPES.map(c => [c[0],c[1],cleCoupe(sp.json,c[2])]));
    out.odds.ligues = await Promise.all(cibles.map(async l => {
      if (!l[2]) return {code:l[0],nom:l[1],cle:null,total_a_venir:0,dans_72h:0,prochain:null,matchs_72h:[],hors_saison:true};
      const e = await get(OD + "/sports/" + l[2] + "/events?apiKey=" + env.ODDS_KEY);
      if (!e.ok || !Array.isArray(e.json)) return {code:l[0],nom:l[1],cle:l[2],erreur:"événements : " + (e.json && e.json.message || e.status)};
      const dans = e.json.filter(x => { const t = Date.parse(x.commence_time); return t > now && t < lim; }).sort((a,b) => Date.parse(a.commence_time) - Date.parse(b.commence_time));
      const tous = e.json.map(x => Date.parse(x.commence_time)).filter(t => t > now).sort((a,b) => a - b);
      const sn = await kget(env,"snap:" + l[0],null), snap = sn ? {age_min:Math.round((now - sn.t)/60e3),pronostics:Array.isArray(sn.events) ? sn.events.length : 0,cotes_lues:sn.lus == null ? null : sn.lus,sans_analyse:sn.sansAnalyse == null ? null : sn.sansAnalyse} : null;
      return {code:l[0],nom:l[1],cle:l[2],snap,total_a_venir:tous.length,dans_72h:dans.length,prochain:tous[0] ? new Date(tous[0]).toISOString() : null,matchs_72h:dans.slice(0,12).map(x => ({h:x.home_team,a:x.away_team,ko:x.commence_time}))};
    }));
  }
  if (!env.FD_KEY) out.fd = {erreur:"clé football-data absente du relais"};
  else {
    const d1 = new Date(now).toISOString().slice(0,10), d2 = new Date(lim + 864e5).toISOString().slice(0,10);
    const r = await get("https://api.football-data.org/v4/matches?dateFrom=" + d1 + "&dateTo=" + d2,{"X-Auth-Token":env.FD_KEY});
    if (!r.ok || !r.json || !Array.isArray(r.json.matches)) out.fd = {erreur:"football-data : " + (r.json && r.json.message || r.status)};
    else out.fd = {matchs:r.json.matches.filter(m => { const t = Date.parse(m.utcDate); return t > now && t < lim; }).sort((a,b) => Date.parse(a.utcDate) - Date.parse(b.utcDate)).slice(0,60).map(m => ({comp:m.competition && m.competition.name,h:m.homeTeam && (m.homeTeam.shortName || m.homeTeam.name),a:m.awayTeam && (m.awayTeam.shortName || m.awayTeam.name),ko:m.utcDate}))};
  }
  return json(out);
}

/* ---------- test de la clé API-Football (secret AF_KEY), lecture seule ----------
   Vérifie que la clé fonctionne, retrouve l'identifiant des 5 coupes et montre les derniers matchs terminés avec leur statut
   (FT, AET, PEN) et le score détaillé (90 minutes / prolongations / tirs au but). Environ 11 requêtes ; aucune écriture ; la clé n'est jamais renvoyée. */
const AF_URL = "https://v3.football.api-sports.io";
const AF_COUPES = [["Copa del Rey","Copa del Rey","Spain"],["EFL Cup","League Cup","England"],["Coppa Italia","Coppa Italia","Italy"],["Coupe de France","Coupe de France","France"],["DFB-Pokal","DFB Pokal","Germany"]];
async function diagnosticAF(env,json){
  if (!env.AF_KEY) return json({erreur:"clé API-Football (AF_KEY) absente du relais"});
  const get = async path => { try { const r = await fetch(AF_URL + path,{headers:{"x-apisports-key":env.AF_KEY}}); let j = null; try { j = await r.json(); } catch(e) {} return {ok:r.ok,status:r.status,json:j}; } catch(e) { return {ok:false,status:0,json:null}; } };
  const out = {t:Date.now(),compte:null,coupes:[]};
  const st = await get("/status");
  if (!st.ok || !st.json) return json({erreur:"API-Football : réponse " + st.status});
  const rp = st.json.response || {};
  out.compte = {offre:rp.subscription && rp.subscription.plan || null,requetes:rp.requests ? rp.requests.current + " / " + rp.requests.limit_day : null,erreurs:st.json.errors && Object.keys(st.json.errors).length ? st.json.errors : null};
  const saison = new Date().getUTCMonth() >= 6 ? new Date().getUTCFullYear() : new Date().getUTCFullYear() - 1;
  for (const [nom,terme,pays] of AF_COUPES) {
    const ligne = {nom,id:null,matchs:[]};
    const lg = await get("/leagues?search=" + encodeURIComponent(terme));
    const cands = lg.ok && lg.json && Array.isArray(lg.json.response) ? lg.json.response : [];
    ligne.candidats = cands.slice(0,4).map(x => ({id:x.league && x.league.id,nom:x.league && x.league.name,type:x.league && x.league.type,pays:x.country && x.country.name}));
    const best = cands.filter(x => x.country && x.country.name === pays && x.league && x.league.type === "Cup")[0];
    if (best) {
      ligne.id = best.league.id;
      const fx = await get("/fixtures?league=" + best.league.id + "&season=" + saison + "&last=4");
      const rows = fx.ok && fx.json && Array.isArray(fx.json.response) ? fx.json.response : [];
      ligne.matchs = rows.map(m => ({h:m.teams && m.teams.home && m.teams.home.name,a:m.teams && m.teams.away && m.teams.away.name,date:m.fixture && m.fixture.date,statut:m.fixture && m.fixture.status && m.fixture.status.short,
        score90:m.score && m.score.fulltime ? m.score.fulltime.home + "-" + m.score.fulltime.away : null,final:m.goals ? m.goals.home + "-" + m.goals.away : null,
        prolong:m.score && m.score.extratime && m.score.extratime.home != null ? m.score.extratime.home + "-" + m.score.extratime.away : null,
        tab:m.score && m.score.penalty && m.score.penalty.home != null ? m.score.penalty.home + "-" + m.score.penalty.away : null}));
      if (fx.json && fx.json.errors && Object.keys(fx.json.errors).length) ligne.erreur = JSON.stringify(fx.json.errors);
    }
    out.coupes.push(ligne);
  }
  out.saison = saison;
  return json(out);
}

/* ---------- test de la clé API Ninjas (secret NINJAS_KEY), lecture seule ----------
   5 requêtes (une par coupe, saison en cours). Montre combien de matchs sont terminés et, pour quelques-uns, la réponse brute
   (decided_in, scores, period_scores) afin de vérifier comment reconstituer le score à 90 minutes. Aucune écriture ; clé jamais renvoyée. */
const NJ_URL = "https://api.api-ninjas.com/v1/soccermatches";
const NJ_COUPES = [["Copa del Rey","copadelrey"],["EFL Cup","eflcup"],["Coppa Italia","coppaitalia"],["Coupe de France","coupedefrance"],["DFB-Pokal","dfbpokal"]];
async function diagnosticNJ(env,json){
  if (!env.NINJAS_KEY) return json({erreur:"clé API Ninjas (NINJAS_KEY) absente du relais"});
  const saison = new Date().getUTCMonth() >= 6 ? new Date().getUTCFullYear() : new Date().getUTCFullYear() - 1;
  const out = {t:Date.now(),saison,coupes:[]};
  const somme = a => Array.isArray(a) ? a.reduce((x,y) => x + (Number(y) || 0),0) : null;
  for (const [nom,code] of NJ_COUPES) {
    const l = {nom,code};
    try {
      const r = await fetch(NJ_URL + "?league=" + code + "&season=" + saison + "&status=final",{headers:{"X-Api-Key":env.NINJAS_KEY}});
      let j = null; try { j = await r.json(); } catch(e) {}
      l.http = r.status;
      if (!r.ok || !Array.isArray(j)) l.erreur = (j && (j.error || j.message)) ? String(j.error || j.message).slice(0,200) : "réponse " + r.status;
      else {
        l.total = j.length;
        l.par_mode = j.reduce((a,m) => { const k = (m && m.decided_in) || "inconnu"; a[k] = (a[k] || 0) + 1; return a; },{});
        // contrôle de cohérence : score à 90 min = mi-temps 1 + mi-temps 2 ; en temps réglementaire il doit égaler le score final
        let reg = 0, regOk = 0, prol = 0, prolOk = 0;
        const rows = j.map(m => {
          const ps = m.period_scores || {}, h90 = Array.isArray(ps.home) ? (Number(ps.home[0]) || 0) + (Number(ps.home[1]) || 0) : null, a90 = Array.isArray(ps.away) ? (Number(ps.away[0]) || 0) + (Number(ps.away[1]) || 0) : null;
          const ok90 = h90 != null && a90 != null;
          if (m.decided_in === "regulation") { reg++; if (ok90 && h90 === m.home_score && a90 === m.away_score) regOk++; }
          if (m.decided_in === "extra_time") { prol++; if (ok90 && somme(ps.home) === m.home_score && somme(ps.away) === m.away_score) prolOk++; }
          return {h:m.home_team && m.home_team.name,a:m.away_team && m.away_team.name,date:m.start_time || m.date,mode:m.decided_in || null,s90:ok90 ? h90 + "-" + a90 : null,final:m.home_score + "-" + m.away_score,tab:m.penalty_scores ? JSON.stringify(m.penalty_scores) : null,periodes:JSON.stringify(ps),tour:m.round || null};
        });
        l.coherence = {reglementaire:reg + " dont " + regOk + " cohérents",prolongations:prol + " dont " + prolOk + " cohérents (somme des périodes = score final)"};
        const exe = rows.filter(x => x.mode && x.mode !== "regulation").slice(0,3).concat(rows.filter(x => x.mode === "regulation").slice(-2));
        l.exemples = exe;
      }
    } catch(e) { l.erreur = "appel impossible"; }
    out.coupes.push(l);
  }
  return json(out);
}

/* ---------- routes HTTP (toutes en lecture, sauf la création de version corrective) ---------- */
export async function routePronos(p,url,request,env,D,json,lectureSeule){
  if (env.PRONOS_OFF && p.startsWith("/api/pronos")) return json({error:"Pronos IA désactivé (interrupteur PRONOS_OFF)"},503);
  if (p === "/api/pronos/actualiser") return actualiser(url,request,env,D,json);
  if (p === "/api/pronos/diagnostic" && request.method === "GET") return diagnostic(env,D,json);
  if (p === "/api/pronos/diagnostic-af" && request.method === "GET") return diagnosticAF(env,json);
  if (p === "/api/pronos/diagnostic-nj" && request.method === "GET") return diagnosticNJ(env,json);      // test de la clé API Ninjas (5 requêtes), lecture seule      // test de la clé API-Football (≈ 11 requêtes sur les 100 du jour), lecture seule      // lecture seule, gratuit (appels « /sports » et « /events » de The Odds API : 0 crédit)       // seule route d'écriture ouverte au jeton Pronos IA : lance la collecte existante, avec garde-fous
  if (lectureSeule && request.method !== "GET") return json({error:"ce code d'accès est en lecture seule"},405);
  // Dès que PRONOS_TOKEN est défini (et distinct), APP_TOKEN n'ouvre plus la LECTURE des pronostics : il ne garde que la correction
  // (POST /api/pronos/version, réservée à l'administrateur) et les tâches /api/run. La lecture passe par PRONOS_TOKEN.
  if (!lectureSeule && env.PRONOS_TOKEN && env.PRONOS_TOKEN !== env.APP_TOKEN && p.startsWith("/api/pronos") && !(p === "/api/pronos/version" && request.method === "POST"))
    return json({error:"la lecture des pronostics demande le code d'accès Pronos IA (PRONOS_TOKEN)"},403);
  if (p.startsWith("/api/pronos") && request.method !== "GET" && !(p === "/api/pronos/version" && request.method === "POST")) return json({error:"méthode non autorisée : l'historique est en lecture seule"},405);
  if (p === "/api/pronos") {
    const now = Date.now(), G = await chargerGroupes(env), up = []; let CRX = null;
    for (const l of LGP(D)) {
      const s = await kget(env,"snap:"+l[0],null); if (!s || !Array.isArray(s.events)) continue;
      for (const x of s.events) {
        const ko = Date.parse(x.e.commence_time); if (!(ko > now && ko < now + D.HORIZON)) continue;
        for (const m of Object.keys(MARCHES).filter(k => MARCHES[k].actif)) {
          const pr = pronostiquer(x,m); if (!pr) continue;
          const g = G.get(m + ":" + pr.id);
          const fr = fraicheur(s.t,now);
          up.push(Object.assign({},pr,{m,coupe:l[3] === true,lc:l[0],lg:l[1],st:s.t,hc:x.hc || (l[3] === true ? (CRX = CRX || await crestsConnus(env,D)).cherche(x.e.home_team) : null),ac:x.ac || (l[3] === true ? (CRX = CRX || await crestsConnus(env,D)).cherche(x.e.away_team) : null),em:s.emblem || null,age:fr.age,fraicheur:fr.niveau,initial:g?g.versions[0]:null,nver:g?g.versions.length:0}));
        }
      }
    }
    up.sort((a,b) => Date.parse(a.ko) - Date.parse(b.ko));
    const sansCotes = [];      // matchs de coupe listés mais sans cotes françaises complètes : affichés pour information, aucun pronostic
    for (const cp of COUPES) { const sn = await kget(env,"snap:" + cp[0],null); if (sn && Array.isArray(sn.ecartes)) sn.ecartes.forEach(x => { const k = Date.parse(x.ko); if (k > now && k < now + D.HORIZON) sansCotes.push({lg:cp[1],h:x.h,a:x.a,ko:x.ko,bk:x.bk}); }); }
    sansCotes.sort((x,y) => Date.parse(x.ko) - Date.parse(y.ko));
    return json({t:now,version:PRONOS_VERSION,seuils:FIAB,fraich:FRAICH,statutFiabilite:STATUT_FIABILITE,marches:MARCHES,upcoming:up,sansCotes,verif:((await kget(env,"lastTick",null)) || {}).t || null,credits:await kget(env,"credits",null)});
  }
  if (p === "/api/pronos/history") {
    const G = await chargerGroupes(env), res = {}, out = [];
    (await listAll(env,"pres:")).forEach(k => { if (k.metadata) res[k.name.slice(5)] = k.metadata; });
    G.forEach(g => { const r = versionRetenue(g.versions,g.versions[0].ko); if (r) out.push(Object.assign({},r,{nver:g.versions.length})); });
    out.sort((a,b) => Date.parse(b.ko) - Date.parse(a.ko));
    return json({version:PRONOS_VERSION,seuils:FIAB,statutFiabilite:STATUT_FIABILITE,marches:MARCHES,records:out,res});
  }
  if (p === "/api/pronos/contexte") {         // INFORMATION D'AFFICHAGE : forme, buts, classement. Lecture seule, déjà stocké, aucun appel externe ; n'influence ni pronostic ni statistique
    const now = Date.now(), out = {}; let t = 0;
    const caches = [];
    for (const l of D.LG) {
      if (l[0] === "CL") continue;            // pas de classement de championnat en coupe d'Europe
      const [s,c] = await Promise.all([kget(env,"snap:" + l[0],null),kget(env,"res:" + l[0],null)]); if (c && c.ms && c.teams) caches.push(c); if (!s || !Array.isArray(s.events) || !c) continue;
      if (c.t > t) t = c.t;
      for (const x of s.events) {
        const ko = Date.parse(x.e.commence_time); if (!(ko > now && ko < now + D.HORIZON)) continue;
        const cx = contexteMatch(c,x.e.home_team,x.e.away_team,D.nsim); if (cx) out[x.e.id] = cx;
      }
    }
    // coupes : forme (V/N/D) reprise du championnat de l'équipe quand elle y est connue (correspondance stricte, sinon rien). Pas de classement : il ne se compare pas d'une division à l'autre.
    const tabs = new Map(), trouve = nom => {
      let best = null, bs = 0.75;
      caches.forEach(c => Object.keys(c.teams).forEach(id => { const tm = c.teams[id]; if (!tm || !Array.isArray(tm.names)) return; const sc = Math.max(...tm.names.map(n => D.nsim(nom,{name:n,shortName:n}))); if (sc > bs) { bs = sc; best = {c,id}; } }));
      if (!best) return null;
      if (!tabs.has(best.c)) tabs.set(best.c,tableau(best.c.ms,best.c.teams));
      const cx = contexteEquipe(best.c.ms,tabs.get(best.c),best.id); return cx ? {f:cx.f,v:cx.v,n:cx.n,d:cx.d,rang:null,sur:null,j:null,bp:null,bc:null} : null;
    };
    for (const cp of COUPES) {
      const s = await kget(env,"snap:" + cp[0],null); if (!s || !Array.isArray(s.events)) continue;
      for (const x of s.events) {
        const ko = Date.parse(x.e.commence_time); if (!(ko > now && ko < now + D.HORIZON)) continue;
        const h = trouve(x.e.home_team), a = trouve(x.e.away_team); if (h || a) out[x.e.id] = {h,a};
      }
    }
    return json({t,info:"contexte d'affichage : non utilisé dans le pronostic, la fiabilité ni les statistiques",matchs:out});
  }
  if (p === "/api/pronos/audit") return json(await auditer(env,Date.now()));
  /* État de production (lecture seule, 0 crédit, aucune écriture). Chaque valeur vient d'une source précise ; absente → null (le site affiche « indisponible »).
     version : liaison Cloudflare CF_VERSION_METADATA (identifiant affiché aussi dans l'onglet Deployments) ; commit : variable COMMIT, seulement si la commande de déploiement la fournit ;
     passage : clé lastTick (écrite à la fin de chaque passage du cron) ; collectes : heure du relevé de chaque compétition (snap:<code>) ;
     crédits : en-tête x-requests-remaining de The Odds API lors du dernier relevé (clé credits) ; audit : calculé à l'instant (même fonction que /api/pronos/audit). */
  if (p === "/api/pronos/etat") {
    const now = Date.now(), vm = env.CF_VERSION_METADATA || null, tick = await kget(env,"lastTick",null), cr = await kget(env,"credits",null), collectes = [];
    for (const l of LGP(D)) { const s = await kget(env,"snap:" + l[0],null); collectes.push({code:l[0],nom:l[1],t:s && s.t > 0 ? s.t : null,matchs:s && Array.isArray(s.events) ? s.events.length : null}); }
    const au = await auditer(env,now);
    return json({t:now,
      relais:{version:vm && vm.id ? {id:vm.id,tag:vm.tag || null,date:vm.timestamp || null} : null,commit:env.COMMIT ? String(env.COMMIT).slice(0,40) : null,pronos:PRONOS_VERSION},
      passage:tick && tick.t > 0 ? {t:tick.t,erreurs:[tick.errAna,tick.errPron,tick.errClose,tick.errLive,tick.errRes].filter(Boolean)} : null,
      collectes,credits:cr && cr.rem != null ? {rem:cr.rem,t:cr.t || null} : null,
      audit:{t:now,ok:au.ok,anomalies:au.anomalies.length,types:[...new Set(au.anomalies.map(x => x.type))],pronostics:au.pronostics,resultats:au.resultats}});
  }
  if (p === "/api/pronos/one") {
    const m = url.searchParams.get("m") || "1x2", id = url.searchParams.get("id"), G = await chargerGroupes(env), g = G.get(m + ":" + id);
    if (!g) return json({error:"introuvable"},404);
    const ver = +url.searchParams.get("ver") || g.versions[g.versions.length - 1].ver, v = await kget(env,cleStockage(m,id,ver),null);
    return v ? json(Object.assign({versions:g.versions.map(x => ({ver:x.ver,t:x.t,corr:x.corr||null}))},v)) : json({error:"introuvable"},404);
  }
  if (p === "/api/pronos/version" && request.method === "POST") {
    const b = await request.json(); const r = await ajouterVersion(env,{m:b.m||"1x2",id:String(b.id||""),changes:b.changes,raison:b.raison},Date.now());
    return json(r,r.erreur ? 400 : 200);
  }
  return null;
}
/* ---------- audit en lecture seule : doublons, chevauchements, incohérences. Ne modifie jamais rien. ---------- */
export async function auditer(env,now){
  const G = await chargerGroupes(env), plog = await listAll(env,"plog:"), pconf = await listAll(env,"pconf:"), pres = await listAll(env,"pres:");
  const avecResSet = new Set(pres.map(k => k.name.slice(5)));
  const rap = {t:now, pronostics:G.size, resultats:pres.length, anomalies:[]};
  const an = (type,detail) => rap.anomalies.push(Object.assign({type},detail));
  // 1. versions : numérotation 1..n sans trou
  G.forEach(g => { g.versions.forEach((v,i) => { if (v.ver !== i + 1) an("version_non_contigue",{id:g.id,m:g.m,versions:g.versions.map(x => x.ver)}); }); });
  // 2. chevauchements : plusieurs exécutions ont écrit la même clé (détecté par les traces plog:)
  const parCle = new Map(); plog.forEach(k => { const x = /^plog:(.+):([^:]+)$/.exec(k.name); if (x) { if (!parCle.has(x[1])) parCle.set(x[1],[]); parCle.get(x[1]).push(x[2]); } });
  rap.informations = [];
  for (const [cle,runs] of parCle) {
    const existe = cle.startsWith("pres:") ? avecResSet.has(cle.slice(5)) : G.has(cle.replace(/^pr:/,"").replace(/:v\d+$/,""));
    if (runs.length > 1) {
      // deux traces à moins de 2 min = exécutions simultanées ; sinon = reprise après une exécution interrompue (sans gravité)
      const ts = runs.map(r => parseInt(r.split("-")[0],36)).filter(x => x > 0);      // l'identifiant d'exécution contient l'heure de départ du passage
      if (ts.length > 1 && Math.max(...ts) - Math.min(...ts) <= 120e3) an("chevauchement_detecte",{cle,executions:runs});
      else rap.informations.push({type:"reprise_apres_interruption",cle,executions:runs});
    } else if (!existe) rap.informations.push({type:"trace_sans_ecriture",cle,executions:runs});
  }
  rap.conflits_consignes = pconf.length;
  // 3. doublons de fait : même affiche (équipes + coup d'envoi à ± 3 h) enregistrée sous deux identifiants
  const aff = []; G.forEach(g => { const v = g.versions[0]; aff.push({k:g.m + "|" + v.lc,h:String(v.h).toLowerCase(),a:String(v.a).toLowerCase(),ko:Date.parse(v.ko),id:g.id}); });
  for (let i = 0; i < aff.length; i++) for (let j = i + 1; j < aff.length; j++) { const x = aff[i], y = aff[j]; if (x.k === y.k && x.h === y.h && x.a === y.a && Math.abs(x.ko - y.ko) < 3*3600e3) an("doublon_de_fait",{ids:[x.id,y.id],affiche:x.h + " - " + x.a}); }
  // 4. résultats sans pronostic, et pronostics restés sans résultat (> 7 jours)
  const ids = new Set(); G.forEach(g => ids.add(g.id));
  const avecRes = new Set(pres.map(k => k.name.slice(5)));
  avecRes.forEach(id => { if (!ids.has(id)) an("resultat_sans_pronostic",{id}); });
  G.forEach(g => { const v = g.versions[0]; if (!avecRes.has(g.id) && Date.parse(v.ko) + DELAI_MAX < now) an("sans_resultat_apres_7_jours",{id:g.id,affiche:v.h + " - " + v.a}); });
  rap.ok = rap.anomalies.length === 0;
  return rap;
}
/* ---------- jeton distinct « Pronos IA » : ouvre UNIQUEMENT la lecture des routes /api/pronos* ---------- */
// Secret facultatif PRONOS_TOKEN (Cloudflare). S'il est absent ou identique à APP_TOKEN, rien ne change : seul APP_TOKEN fonctionne.
// Avec ce jeton, tout le reste du relais (journal, suivi, clés, lancement de tâches, correction de pronostic) reste fermé.
export async function servirJetonPronos(url,request,env,D,json){
  const tok = request.headers.get("X-Token");
  if (!env.PRONOS_TOKEN || !tok || tok !== env.PRONOS_TOKEN || tok === env.APP_TOKEN) return null;
  if (!/^\/api\/pronos(\/|$)/.test(url.pathname)) return json({error:"ce code d'accès n'ouvre que les pronostics"},403);
  if (!env.FOOT) return json({error:"stockage KV absent"},500);
  try { return (await routePronos(url.pathname,url,request,env,D,json,true)) || json({error:"introuvable"},404); }
  catch(e) { return json({error:String(e.message || e)},500); }
}
export async function tachePronos(task,env,D,now){
  if (task === "pronos-record") return {recorded:await enregistrer(env,D,now)};
  if (task === "pronos-resolve") return {resolved:await resoudre(env,D,now)};
  return null;
}
