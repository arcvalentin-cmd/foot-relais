// Relais + analyste automatique (Cloudflare Worker)
import {devig,evaluate,pick,bestValue,mergeCfg,fmtAge,checkFresh,tsOf,VARIANTS,METHODS,METHOD_LABEL,KS} from "./lib.js";
import {cycle,cycleCoupes,routePronos,tachePronos,servirJetonPronos} from "./pronos-store.js";
const ORIGIN = "https://arcvalentin-cmd.github.io";
const LG = [["FL1","Ligue 1","soccer_france_ligue_one"],["PL","Premier League","soccer_epl"],["PD","Liga","soccer_spain_la_liga"],["SA","Serie A","soccer_italy_serie_a"],["BL1","Bundesliga","soccer_germany_bundesliga"],["CL","Ligue des champions","soccer_uefa_champs_league"]];
const FR = ["betclic_fr","winamax_fr","unibet_fr","netbet_fr","pmu_fr"];
const BK = "pinnacle," + FR.join(",");
const OD = "https://api.the-odds-api.com/v4";
const W_MODEL = 0.3, HORIZON = 72*3600e3, MIN_GAP = 25*60e3;
const LAB = {H:"Domicile",D:"Nul",A:"Extérieur"}, KEY = {"Domicile":"H","Nul":"D","Extérieur":"A"};
const f = (n,d) => n.toLocaleString("fr-FR",{minimumFractionDigits:d,maximumFractionDigits:d});
const pct = x => f(x*100,0) + " %";

/* ---------- utilitaires ---------- */
async function kget(env,k,def){ const v = await env.FOOT.get(k,"json"); return v == null ? def : v; }
async function kput(env,k,v){ await env.FOOT.put(k,JSON.stringify(v)); }
async function getJSON(url,headers){
  const r = await fetch(url,{headers:headers||{}});
  let j = null; try { j = await r.json(); } catch(e) {}
  return {ok:r.ok,status:r.status,json:j,rem:r.headers.get("x-requests-remaining")};
}
let lastFD = 0;
async function fd(env,path){
  const w = lastFD + 6500 - Date.now();
  if (w > 0) await new Promise(r => setTimeout(r,w));
  lastFD = Date.now();
  return getJSON("https://api.football-data.org/v4" + path,{"X-Auth-Token":env.FD_KEY});
}

/* ---------- journal en écriture seule : une clé par pari (j:<id>), jamais réécrite ---------- */
const META_FIELDS = ["id","t","ligue","match","coup","pari","cote","bookmaker","cote_maj","p_modele","p_finale","p_implicite","value","confiance","modele","auto"];
function compact(j){
  const m = {}; META_FIELDS.forEach(k => { if (j[k] !== undefined) m[k] = j[k]; });
  if (JSON.stringify(m).length > 950) m.match = String(m.match).slice(0,40);
  return m;
}
async function listAll(env,prefix){
  const out = []; let cursor;
  do { const r = await env.FOOT.list({prefix,cursor}); out.push(...r.keys); cursor = r.list_complete ? undefined : r.cursor; } while (cursor);
  return out;
}
async function addEntry(env,j){
  const key = "j:" + j.id;
  if (await env.FOOT.get(key)) return false;
  await env.FOOT.put(key,JSON.stringify(j),{metadata:compact(j)});
  return true;
}
async function putSuivi(env,id,v){ await env.FOOT.put("s:"+id,JSON.stringify(v),{metadata:v}); }
async function migrate(env){
  if (await env.FOOT.get("migrated")) return;
  const J = await kget(env,"journal",[]), S = await kget(env,"suivi",{});
  let ops = 0;
  for (const j of J) { if (!j || !j.id) continue; if (ops >= 60) return; await addEntry(env,j); ops++; }
  for (const id of Object.keys(S)) { if (ops >= 60) return; if (!(await env.FOOT.get("s:"+id))) await putSuivi(env,id,S[id]); ops++; }
  await env.FOOT.put("migrated","1");
}
async function loadJournal(env){
  await migrate(env);
  return (await listAll(env,"j:")).map(k => k.metadata).filter(Boolean).sort((a,b) => a.t - b.t);
}
async function loadSuivi(env){
  const S = {}; (await listAll(env,"s:")).forEach(k => { if (k.metadata) S[k.name.slice(2)] = k.metadata; });
  return S;
}
async function loadMyBets(env){
  const B = {}; (await listAll(env,"b:")).forEach(k => { if (k.metadata) B[k.name.slice(2)] = k.metadata; });
  return B;
}
async function getCfg(env){ return mergeCfg(await kget(env,"cfg",null)); }
const r4 = x => x == null ? null : Math.round(x*1e4)/1e4;
function candMeta(c){
  const m = {id:c.id,t:c.t,ligue:c.ligue,match:c.match,coup:c.coup,pari:c.pari,var:c.var,oa:c.oa,ba:c.ba,of:c.of,bf:c.bf,p:c.p,v:c.v,ag:c.ag,po:c.po,bo:c.bo};
  if (JSON.stringify(m).length > 980) m.match = String(m.match).slice(0,36);
  return m;
}
async function addCand(env,c){
  const key = "c:" + c.id;
  if (await env.FOOT.get(key)) return false;
  await env.FOOT.put(key,JSON.stringify(c),{metadata:candMeta(c)}); return true;
}
async function loadCands(env){ return (await listAll(env,"c:")).map(k => k.metadata).filter(Boolean).sort((a,b) => a.t - b.t); }
async function setCredits(env,rem){ if (rem != null && rem !== "") await kput(env,"credits",{rem:+rem,t:Date.now()}); }
async function creditGuard(env,manual){
  const c = await kget(env,"credits",null), min = manual ? 10 : 30;
  if (c && c.rem != null && c.rem < min) throw new Error("crédits The Odds API presque épuisés (" + c.rem + " restants)");
}

/* ---------- cotes ---------- */
function analyse(e){
  const books = [];
  (e.bookmakers||[]).forEach(b => {
    const m = (b.markets||[]).filter(x => x.key === "h2h")[0];
    if (!m) return;
    const o = {H:null,D:null,A:null};
    m.outcomes.forEach(x => {
      if (x.name === e.home_team) o.H = x.price;
      else if (x.name === e.away_team) o.A = x.price;
      else if (x.name === "Draw") o.D = x.price;
    });
    if (!o.H || !o.D || !o.A) return;
    const r = {H:1/o.H,D:1/o.D,A:1/o.A}, s = r.H + r.D + r.A;
    books.push({key:b.key,name:b.title,upd:m.last_update||b.last_update,um:m.last_update||null,ub:b.last_update||null,o,p:{H:r.H/s,D:r.D/s,A:r.A/s}});
  });
  const play = books.filter(b => FR.indexOf(b.key) > -1);
  if (!play.length) return null;
  const ref = books.filter(b => b.key === "pinnacle")[0];
  const res = {books,play,cons:{},best:{},refName:ref?"Pinnacle":"moyenne FR"};
  ["H","D","A"].forEach(k => {
    let bb = null, sum = 0;
    play.forEach(b => { sum += b.p[k]; if (!bb || b.o[k] > bb.o[k]) bb = b; });
    res.cons[k] = ref ? ref.p[k] : sum / play.length;
    res.best[k] = {price:bb.o[k],name:bb.name,upd:bb.upd,um:bb.um,ub:bb.ub};
  });
  return res;
}

/* ---------- noms d'équipes ---------- */
const STOP = new Set("fc ac as sc rc aj ogc afc cf us ss sco osc de le la club racing stade olympique real sv fsv vfb vfl tsg rb ssc calcio fk".split(" "));
function toks(s){ return s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/[^a-z0-9 ]/g," ").split(/\s+/).filter(w => w && !STOP.has(w) && !/^\d+$/.test(w)); }
function pm(x,y){ return x.slice(0,4) === y.slice(0,4) && Math.min(x.length,y.length) >= 4 || x === y; }
function sim(a,b){ let m = 0; a.forEach(x => { if (b.some(y => pm(x,y))) m++; }); return m ? m/(a.length+b.length-m) : 0; }
function nsim(name,t){ const a = toks(name); return Math.max(sim(a,toks(t.name||"")),sim(a,toks(t.shortName||""))); }
function findTeam(name,teams){
  const t = toks(name); let best = null, bs = 0.2;
  Object.keys(teams).forEach(id => teams[id].names.forEach(n => { const s = sim(t,toks(n)); if (s > bs) { bs = s; best = id; } }));
  return best;
}

/* ---------- modèle ---------- */
function fit(ms){
  const id = {}, cnt = []; let n = 0, i;
  ms.forEach(m => { [m.h,m.a].forEach(t => { if (!(t in id)) { id[t] = n++; cnt.push(0); } }); cnt[id[m.h]]++; cnt[id[m.a]]++; });
  const att = [], def = []; for (i = 0; i < n; i++) { att.push(1); def.push(1); }
  let W = 0, GH = 0, GA = 0; ms.forEach(m => { W += m.w; GH += m.w*m.gh; GA += m.w*m.ga; });
  const g = GA/W, ha = GH/GA, K = 3;
  for (let it = 0; it < 25; it++) {
    const gf = [], ex = [], gc = [], ed = []; let ma = 0;
    for (i = 0; i < n; i++) { gf.push(0); ex.push(0); gc.push(0); ed.push(0); }
    ms.forEach(m => { const h = id[m.h], a = id[m.a]; gf[h] += m.w*m.gh; ex[h] += m.w*g*def[a]*ha; gf[a] += m.w*m.ga; ex[a] += m.w*g*def[h]; });
    for (i = 0; i < n; i++) { att[i] = (gf[i]+K*g)/(ex[i]+K*g); ma += att[i]; }
    ma /= n; for (i = 0; i < n; i++) att[i] /= ma;
    ms.forEach(m => { const h = id[m.h], a = id[m.a]; gc[a] += m.w*m.gh; ed[a] += m.w*g*att[h]*ha; gc[h] += m.w*m.ga; ed[h] += m.w*g*att[a]; });
    for (i = 0; i < n; i++) def[i] = (gc[i]+K*g)/(ed[i]+K*g);
  }
  return {id,att,def,g,ha,cnt};
}
function pois(l,k){ let p = Math.exp(-l); for (let i = 1; i <= k; i++) p *= l/i; return p; }
function predict(M,h,a){
  const hi = M.id[h], ai = M.id[a];
  if (hi === undefined || ai === undefined) return null;
  const l = M.g*M.att[hi]*M.def[ai]*M.ha, u = M.g*M.att[ai]*M.def[hi], rho = -0.06;
  const P = {H:0,D:0,A:0}; let o25 = 0, bt = 0, tot = 0;
  for (let x = 0; x <= 9; x++) for (let y = 0; y <= 9; y++) {
    let p = pois(l,x)*pois(u,y);
    if (x===0&&y===0) p *= 1-l*u*rho; else if (x===0&&y===1) p *= 1+l*rho; else if (x===1&&y===0) p *= 1+u*rho; else if (x===1&&y===1) p *= 1-rho;
    tot += p; if (x>y) P.H += p; else if (x===y) P.D += p; else P.A += p;
    if (x+y >= 3) o25 += p; if (x>0 && y>0) bt += p;
  }
  return {H:P.H/tot,D:P.D/tot,A:P.A/tot,o25:o25/tot,bt:bt/tot,l,u,ah:M.att[hi],dh:M.def[hi],aa:M.att[ai],da:M.def[ai],n:Math.min(M.cnt[hi],M.cnt[ai])};
}
function freshInfo(it){ const c = it.fresh; return {bk:it.book.name,fr:{ts:c.fr.ts,src:c.fr.src,age:c.fr.age},pin:{ts:c.pin.ts,src:c.pin.src,age:c.pin.age},gap:c.gap,status:c.status,reasons:c.reasons,enabled:c.enabled}; }
function cmpInfo(ev,k,o){ const r = {}; METHODS.forEach(m => { const d = ev.methods[m]; r[m] = d && d.ok ? {p:d.p[k],v:d.p[k]*o-1} : null; }); return r; }
function decide(a,pr,cfg,ev){
  if (!ev.ok) return {no:ev.reason};
  const m = cfg.method, dv = ev.methods[m], F = cfg.fresh;
  if (!dv.ok) return {no:"Retrait de marge impossible (" + dv.reason + ")."};
  const sel = pick(ev,m,F.enabled), all = pick(ev,m,false), bv = bestValue(ev,m,false);
  if (!bv) return {no:"Aucune issue n’a plus de " + f(cfg.minP*100,0) + " % de probabilité selon le marché."};
  const ref = dv.p, tv = pr ? (Math.abs(pr.H-ref.H)+Math.abs(pr.D-ref.D)+Math.abs(pr.A-ref.A))/2 : null;
  const mk = (x) => {
    const it = x.item, B = {k:x.k,o:x.o,pm:pr?pr[x.k]:null,pf:x.p,imp:1/x.o,vm:pr?pr[x.k]*x.o-1:null,vf:x.v,bk:it.book.name,upd:it.book.um||it.book.ub||null};
    const conf = Math.round(100*Math.min(1,a.play.length/3)*Math.min(1,Math.max(0,x.v)/0.05));
    return {best:B,tv,conf,fresh:freshInfo(it),cmp:cmpInfo(ev,x.k,x.o),method:m};
  };
  if (sel) return mk(sel);
  if (all) {      // une value existe, mais la fraîcheur l'interdit
    const r = mk(all), q = r.fresh, why = q.reasons.join(" ; ");
    r.no = "Value de +" + f(all.v*100,1) + " % (" + LAB[all.k] + " à " + f(all.o,2) + " chez " + q.bk + ") refusée : " + why + ". Cote " + q.bk + " : " + (q.fr.age == null ? "fraîcheur inconnue" : "relevée il y a " + fmtAge(q.fr.age)) + " (limite " + f(F.maxAgeFr,0) + " min) ; Pinnacle : " + (q.pin.age == null ? "fraîcheur inconnue" : "il y a " + fmtAge(q.pin.age)) + " (limite " + f(F.maxAgePin,0) + " min) ; écart " + (q.gap == null ? "inconnu" : fmtAge(q.gap)) + " (limite " + f(F.maxGap,0) + " min).";
    r.refus = "fraicheur"; return r;
  }
  const r = mk(bv);
  if (bv.v < cfg.thr) r.no = "Aucune cote française ne dépasse assez la cote juste de Pinnacle (la meilleure : " + LAB[bv.k] + ", " + (bv.v>0?"+":"") + f(bv.v*100,1) + " %).";
  else r.no = "Cote hors de la zone analysée (" + f(cfg.minOdds,2) + " à " + f(cfg.maxOdds,0) + ").";
  return r;
}
function evalEv(e,a,mdl,cfg,ev){
  let pr = null;
  if (mdl) {
    const hid = findTeam(e.home_team,mdl.teams), aid = findTeam(e.away_team,mdl.teams);
    if (hid && aid && hid !== aid) pr = predict(mdl.M,+hid,+aid);
  }
  return {pr,d:decide(a,pr,cfg,ev)};
}
async function modelFor(env,code){
  let c = await kget(env,"res:"+code,null);
  if (!c || c.emblem === undefined || Date.now() - c.t > 6*3600e3) {
    const ms = [], teams = {}; let emblem = null;
    for (const [q,sw] of [["",1],["&season=2025",0.6]]) {
      const r = await fd(env,"/competitions/"+code+"/matches?status=FINISHED"+q);
      if (!r.ok || !r.json || !r.json.matches) { if (!q) throw new Error((r.json&&r.json.message)||("football-data code "+r.status)); continue; }
      if (r.json.competition && r.json.competition.emblem) emblem = r.json.competition.emblem;
      r.json.matches.forEach(m => {
        const ft = m.score && m.score.fullTime; if (!ft || ft.home == null || ft.away == null) return;
        ms.push({h:m.homeTeam.id,a:m.awayTeam.id,gh:ft.home,ga:ft.away,t:Date.parse(m.utcDate),sw});
        [m.homeTeam,m.awayTeam].forEach(t => { teams[t.id] = {names:[t.name,t.shortName||t.name],crest:t.crest||null}; });
      });
    }
    if (ms.length < 20) throw new Error("pas assez de matchs terminés (" + ms.length + ")");
    c = {t:Date.now(),ms,teams,emblem}; await kput(env,"res:"+code,c);
  }
  const now = Date.now();
  return {M:fit(c.ms.map(m => ({h:m.h,a:m.a,gh:m.gh,ga:m.ga,w:m.sw*Math.exp(-Math.LN2*(now-m.t)/864e5/180)}))),teams:c.teams,emblem:c.emblem||null};
}

/* ---------- tâches ---------- */
async function analyseLeague(env,lg,manual){
  const prev = await kget(env,"snap:"+lg[0],null);
  if (prev && prev.emblem !== undefined && Date.now() - prev.t < MIN_GAP) return {skipped:true};
  await creditGuard(env,manual);
  const cfg = await getCfg(env);
  const now = Date.now(), lim = now + HORIZON;
  const ev = await getJSON(OD+"/sports/"+lg[2]+"/events?apiKey="+env.ODDS_KEY);
  if (!ev.ok || !Array.isArray(ev.json)) throw new Error("événements : " + ((ev.json&&ev.json.message)||ev.status));
  if (!ev.json.some(e => { const t = Date.parse(e.commence_time); return t > now && t < lim; })) {
    await kput(env,"snap:"+lg[0],{t:now,name:lg[1],events:[],rem:null}); return {events:0};
  }
  const od = await getJSON(OD+"/sports/"+lg[2]+"/odds/?bookmakers="+BK+"&markets=h2h&oddsFormat=decimal&apiKey="+env.ODDS_KEY);
  const tCollect = Date.now();      // heure de collecte : fin de la réponse de l'API
  if (!od.ok || !Array.isArray(od.json)) throw new Error("cotes : " + ((od.json&&od.json.message)||od.status));
  if (od.json[0]) await kput(env,"rawsample",{sport:lg[2],collecte:new Date(tCollect).toISOString(),evenement:{id:od.json[0].id,commence_time:od.json[0].commence_time,cles:Object.keys(od.json[0]),bookmakers:(od.json[0].bookmakers||[]).map(b => ({key:b.key,last_update_bookmaker:b.last_update===undefined?"(absent)":b.last_update,marches:(b.markets||[]).map(m => ({key:m.key,last_update_marche:m.last_update===undefined?"(absent)":m.last_update,cles:Object.keys(m)}))}))}});
  let mdl = null, merr = null;
  try { mdl = await modelFor(env,lg[0]); } catch(e) { merr = String(e.message||e); }
  let added = 0, cands = 0, refused = 0; const out = [], hist = await kget(env,"h:"+lg[0],{}), samples = [];
  for (const e of od.json) {
    const t = Date.parse(e.commence_time); if (!(t > now && t < lim)) continue;
    const a = analyse(e); if (!a) continue;
    const pe = evaluate(a,cfg,tCollect);
    const r = evalEv(e,a,mdl,cfg,pe);
    let hc = null, ac = null;
    if (mdl) { const hi = findTeam(e.home_team,mdl.teams), ai = findTeam(e.away_team,mdl.teams); hc = hi && mdl.teams[hi].crest || null; ac = ai && mdl.teams[ai].crest || null; }
    out.push({e:{id:e.id,home_team:e.home_team,away_team:e.away_team,commence_time:e.commence_time},a,pr:r.pr,d:r.d,hc,ac});
    const hh = hist[e.id] = hist[e.id] || {c:e.commence_time,h:[]};
    const pin = a.books.filter(b => b.key === "pinnacle")[0];
    hh.h.push({t:tCollect,p:pin?pin.p:null,b:{H:a.best.H.price,D:a.best.D.price,A:a.best.A.price}}); if (hh.h.length > 60) hh.h.shift();
    if (r.d.refus === "fraicheur") refused++;
    if (pe.ok) {
      // échantillon d'âges (pour calibrer les seuils)
      a.play.forEach(b => { const c = checkFresh(tCollect,pe.pin,tsOf(b),cfg); if (c.pin.age != null && c.fr.age != null) samples.push([Math.round(c.pin.age),Math.round(c.fr.age),c.gap == null ? null : Math.round(c.gap)]); });
      // journal fantôme : toute issue retenue par au moins une des six variantes
      const flags = {};
      VARIANTS.forEach(v => { const x = pick(pe,v.method,v.fresh); if (x) { (flags[x.k] = flags[x.k] || {})[v.id] = x; } });
      for (const k of Object.keys(flags)) {
        const ia = pe.issues[k].bestAll, ifr = pe.issues[k].bestFresh, P = {}, V = {};
        METHODS.forEach(m => { const d = pe.methods[m]; P[m] = d.ok ? r4(d.p[k]) : null; V[m] = d.ok && ia ? r4(d.p[k]*ia.o-1) : null; });
        const c = {id:e.id+"|"+k,t:Date.now(),tc:tCollect,ligue:lg[1],match:e.home_team+" - "+e.away_team,coup:e.commence_time,pari:LAB[k],
          var:VARIANTS.map(v => flags[k][v.id] ? 1 : 0).join(""),
          oa:ia?ia.o:null,ba:ia?ia.book.name:null,of:ifr?ifr.o:null,bf:ifr?ifr.book.name:null,p:P,v:V,
          ag:{pin:r4(ia&&ia.fresh.pin.age),fr:r4(ia&&ia.fresh.fr.age),gap:r4(ia&&ia.fresh.gap)},
          po:{H:pe.pinBook.o.H,D:pe.pinBook.o.D,A:pe.pinBook.o.A},
          bo:a.play.map(b => { const q = tsOf(b); return [b.key,b.o[k],q.ts == null ? null : Math.round((tCollect-q.ts)/6e3)/10]; }),cfg:{method:cfg.method,thr:cfg.thr,fresh:cfg.fresh}};
        if (await addCand(env,c)) cands++;
      }
    }
    if (!r.d.no) {
      const B = r.d.best, id = e.id + "|" + B.k, F = r.d.fresh;
      const entry = {id,t:Date.now(),t_collecte:tCollect,ligue:lg[1],match:e.home_team+" - "+e.away_team,coup:e.commence_time,pari:LAB[B.k],cote:B.o,bookmaker:B.bk,cote_maj:B.upd,p_modele:B.pm,p_finale:B.pf,p_implicite:B.imp,value:B.vf,confiance:r.d.conf,modele:"v2.1-strict",auto:true,
        methode_marge:cfg.method,regle:{thr:cfg.thr,fresh:cfg.fresh},
        fraicheur:{pinnacle:F.pin,francais:{bookmaker:F.bk,ts:F.fr.ts,src:F.fr.src,age:F.fr.age},ecart:F.gap},
        comparaison_methodes:r.d.cmp,
        odds:a.books.map(b => ({bk:b.name,key:b.key,o:b.o,u:b.upd,um:b.um,ub:b.ub}))};
      if (await addEntry(env,entry)) added++;
    }
  }
  Object.keys(hist).forEach(id => { if (Date.parse(hist[id].c) < now - 2*864e5) delete hist[id]; });
  await kput(env,"h:"+lg[0],hist); await setCredits(env,od.rem);
  if (samples.length) { const old = await kget(env,"fsamples",[]); await kput(env,"fsamples",old.concat(samples).slice(-1500)); }
  await kput(env,"snap:"+lg[0],{t:tCollect,name:lg[1],rem:od.rem,events:out,merr,emblem:mdl&&mdl.emblem||null});
  return {events:out.length,added,cands,refusFraicheur:refused,merr};
}
async function closing(env,now,all){
  const J = await loadJournal(env); if (!J.length) return 0;
  const due = J.filter(j => { const t = Date.parse(j.coup); return t > now && (all || t <= now + 20*60e3); });
  if (!due.length) return 0;
  const S = await loadSuivi(env); let n = 0;
  // suivi étendu aux candidats « fantômes » : mêmes appels, aucun crédit en plus
  const C = await loadCands(env), seen = new Set(J.map(j => j.id));
  const tracked = J.concat(C.filter(c => !seen.has(c.id)));
  for (const name of [...new Set(due.map(j => j.ligue))]) {
    const lg = LG.filter(l => l[1] === name)[0]; if (!lg) continue;
    const od = await getJSON(OD+"/sports/"+lg[2]+"/odds/?bookmakers="+BK+"&markets=h2h&oddsFormat=decimal&apiKey="+env.ODDS_KEY);
    if (!Array.isArray(od.json)) continue;
    await setCredits(env,od.rem);
    const dueT = tracked.filter(x => x.ligue === name && Date.parse(x.coup) > now && (all || Date.parse(x.coup) <= now + 20*60e3) && !(S[x.id] && S[x.id].close));
    for (const j of dueT) {
      const e = od.json.filter(x => x.id === j.id.split("|")[0])[0]; if (!e) continue;
      const b = (e.bookmakers||[]).filter(x => x.key === "pinnacle")[0], m = b && b.markets.filter(x => x.key === "h2h")[0]; if (!m) continue;
      const o = {}; m.outcomes.forEach(x => { if (x.name === e.home_team) o.H = x.price; else if (x.name === e.away_team) o.A = x.price; else o.D = x.price; });
      if (!o.H || !o.D || !o.A) continue;
      const sm = 1/o.H + 1/o.D + 1/o.A;
      // cotes de clôture des bookmakers français (information seule, jamais utilisée pour décider)
      const fr = {};
      (e.bookmakers||[]).filter(x => FR.indexOf(x.key) > -1).forEach(x => {
        const mk = (x.markets||[]).filter(y => y.key === "h2h")[0]; if (!mk) return;
        const q = {}; mk.outcomes.forEach(y => { if (y.name === e.home_team) q.H = y.price; else if (y.name === e.away_team) q.A = y.price; else if (y.name === "Draw") q.D = y.price; });
        if (q.H && q.D && q.A) fr[x.key] = [q.H,q.D,q.A,Date.parse(mk.last_update||x.last_update)||null];
      });
      const clo = {t:now,o,p:{H:1/o.H/sm,D:1/o.D/sm,A:1/o.A/sm},tp:Date.parse(m.last_update||b.last_update)||null};
      if (Object.keys(fr).length) clo.fr = fr;
      await putSuivi(env,j.id,Object.assign({},S[j.id],{close:clo})); n++;
    }
  }
  return n;
}
async function results(env,now,force){
  if (!force && now - await kget(env,"lastres",0) < 3600e3) return 0;
  const J0 = await loadJournal(env), S = await loadSuivi(env), C0 = await loadCands(env), seen0 = new Set(J0.map(j => j.id));
  const J = J0.concat(C0.filter(c => !seen0.has(c.id)));
  const pend = J.filter(j => !(S[j.id] && S[j.id].res) && Date.parse(j.coup) + 3*3600e3 < now);
  if (!pend.length) return 0;
  await kput(env,"lastres",now);
  const day = t => new Date(t).toISOString().slice(0,10); let n = 0;
  for (const name of [...new Set(pend.map(j => j.ligue))]) {
    const lg = LG.filter(l => l[1] === name)[0]; if (!lg) continue;
    const mine = pend.filter(j => j.ligue === name), ts = mine.map(j => Date.parse(j.coup));
    const r = await fd(env,"/competitions/"+lg[0]+"/matches?status=FINISHED&dateFrom="+day(Math.min(...ts)-864e5)+"&dateTo="+day(Math.max(...ts)+864e5));
    if (!r.ok || !r.json || !r.json.matches) continue;
    for (const j of mine) {
      const nm = j.match.split(" - "); let best = null, bs = 0.4;
      r.json.matches.forEach(m => {
        if (Math.abs(Date.parse(m.utcDate) - Date.parse(j.coup)) > 36*3600e3) return;
        const s = Math.min(nsim(nm[0],m.homeTeam),nsim(nm[1],m.awayTeam)); if (s > bs) { bs = s; best = m; }
      });
      const ft = best && best.score && best.score.fullTime; if (!ft || ft.home == null) continue;
      await putSuivi(env,j.id,Object.assign({},S[j.id],{res:{k:ft.home>ft.away?"H":(ft.home===ft.away?"D":"A"),score:ft.home+"-"+ft.away}})); n++;
    }
  }
  return n;
}
async function liveTask(env,now){
  const J = await loadJournal(env);
  const S = await loadSuivi(env);
  const todo = J.filter(j => { const t = Date.parse(j.coup); return t <= now + 5*60e3 && t > now - 4*3600e3 && !(S[j.id] && S[j.id].res); });
  const live = await kget(env,"live",{});
  if (!todo.length) { if (Object.keys(live).length) await kput(env,"live",{}); return 0; }
  const day = t => new Date(t).toISOString().slice(0,10); let n = 0, fin = 0;
  for (const name of [...new Set(todo.map(j => j.ligue))]) {
    const lg = LG.filter(l => l[1] === name)[0]; if (!lg) continue;
    const mine = todo.filter(j => j.ligue === name), ts = mine.map(j => Date.parse(j.coup));
    const r = await fd(env,"/competitions/"+lg[0]+"/matches?dateFrom="+day(Math.min(...ts)-864e5)+"&dateTo="+day(Math.max(...ts)+864e5));
    if (!r.ok || !r.json || !r.json.matches) continue;
    for (const j of mine) {
      const nm = j.match.split(" - "); let best = null, bs = 0.4;
      r.json.matches.forEach(m => {
        if (Math.abs(Date.parse(m.utcDate) - Date.parse(j.coup)) > 36*3600e3) return;
        const sc = Math.min(nsim(nm[0],m.homeTeam),nsim(nm[1],m.awayTeam)); if (sc > bs) { bs = sc; best = m; }
      });
      if (!best) continue;
      const ft = (best.score && best.score.fullTime) || {};
      if (best.status === "FINISHED" && ft.home != null) {
        await putSuivi(env,j.id,Object.assign({},S[j.id],{res:{k:ft.home>ft.away?"H":(ft.home===ft.away?"D":"A"),score:ft.home+"-"+ft.away}}));
        delete live[j.id]; fin++;
      } else if (best.status === "IN_PLAY" || best.status === "PAUSED") {
        live[j.id] = {st:best.status,h:ft.home==null?null:ft.home,a:ft.away==null?null:ft.away,min:best.minute||null,t:now}; n++;
      } else delete live[j.id];
    }
  }
  await kput(env,"live",live); return {live:n,finished:fin};
}
const PD = {LG,HORIZON,fd,nsim,analyse:analyseLeague,analyseCote:analyse,BK,OD};      // dépendances fournies au module des pronostics (indépendant du moteur Value)
async function tick(env){
  const now = Date.now(), day = new Date(now).toISOString().slice(0,10);
  let q = await kget(env,"queue",{day:"",todo:[]});
  // deux relevés par jour : dès 06:00 UTC, puis dès 18:00 UTC (19 h à Paris en hiver). Même file, mêmes ligues, même analyse.
  const hUTC = new Date(now).getUTCHours(), slot = day + (hUTC >= 18 ? "b" : "");
  if (hUTC >= 6 && q.day !== slot) q = {day:slot,todo:LG.map(l => l[0])};
  const log = {t:now};
  try { log.closed = await closing(env,now,false); } catch(e) { log.errClose = String(e.message||e); }
  try { log.live = await liveTask(env,now); } catch(e) { log.errLive = String(e.message||e); }
  try { log.results = await results(env,now,false); } catch(e) { log.errRes = String(e.message||e); }
  let analysed = false;
  // Compétitions sans match dans les 72 h (ou déjà relevées récemment) : vérifiées d'un coup avec l'appel gratuit « events » (0 crédit), jusqu'à 4 par passage ;
  // on s'arrête dès qu'une compétition demande un vrai relevé de cotes (1 crédit) ou échoue. Mêmes analyses, même ordre, mêmes calculs.
  for (let i = 0; i < 4 && q.todo.length; i++) {
    const code = q.todo.shift(); analysed = true;
    try {
      log.analyse = code; const r = await analyseLeague(env,LG.filter(l => l[0] === code)[0]); log.res = r;
      const vide = r && (r.skipped || (r.events === 0 && Object.keys(r).length === 1));
      if (!vide) break;
    } catch(e) { log.errAna = code + " : " + String(e.message||e); break; }
  }
  // pronostics : uniquement sur un tick sans analyse (budget d'appels séparé), isolés par try/catch ; aucune écriture dans « queue »
  if (!analysed) { try { log.pron = await cycle(env,PD,now); } catch(e) { log.errPron = String(e.message||e); } }
  else { try { log.pronCoupe = await cycleCoupes(env,PD,now); } catch(e) { log.errPron = String(e.message||e); } }      // coupes : une par passage, aussi pendant l'analyse des championnats (aucun effet sur le moteur Value)
  await kput(env,"queue",q); await kput(env,"lastTick",log);
}

/* ---------- HTTP ---------- */
export default {
  async fetch(request,env) {
    const cors = {"Access-Control-Allow-Origin":ORIGIN,"Access-Control-Allow-Headers":"X-Auth-Token, X-Token, Content-Type","Access-Control-Allow-Methods":"GET, POST, OPTIONS","Vary":"Origin"};
    const json = (o,s) => new Response(JSON.stringify(o),{status:s||200,headers:Object.assign({"Content-Type":"application/json"},cors)});
    if (request.method === "OPTIONS") return new Response(null,{headers:cors});
    if (request.headers.get("Origin") !== ORIGIN) return new Response("Interdit",{status:403,headers:cors});
    const url = new URL(request.url);
    if (url.pathname.startsWith("/v4/")) {
      if (request.method !== "GET") return json({error:"méthode"},405);
      const key = env.FD_KEY || request.headers.get("X-Auth-Token") || "";
      const r = await fetch("https://api.football-data.org" + url.pathname + url.search,{headers:{"X-Auth-Token":key}});
      const h = new Headers(cors); h.set("Content-Type",r.headers.get("Content-Type")||"application/json");
      return new Response(r.body,{status:r.status,headers:h});
    }
    const hm = url.pathname.match(/^\/hist\/(\d{4})\/(E0|SP1|I1|D1|F1)$/);
    if (hm) {
      const r = await fetch("https://www.football-data.co.uk/mmz4281/" + hm[1] + "/" + hm[2] + ".csv",{cf:{cacheTtl:86400,cacheEverything:true}});
      const h = new Headers(cors); h.set("Content-Type","text/plain; charset=utf-8");
      return new Response(r.ok ? await r.text() : "",{status:r.ok?200:r.status,headers:h});
    }
    if (!url.pathname.startsWith("/api/")) return json({error:"chemin"},400);
    { const rs = await servirJetonPronos(url,request,env,PD,json); if (rs) return rs; }   // jeton « Pronos IA » : lecture des pronostics seulement
    if (!env.APP_TOKEN || request.headers.get("X-Token") !== env.APP_TOKEN) return json({error:"code d’accès refusé"},401);
    if (!env.FOOT) return json({error:"stockage KV absent"},500);
    try {
      const p = url.pathname;
      { const rp = await routePronos(p,url,request,env,PD,json); if (rp) return rp; }
      if (p === "/api/snapshot") {
        const leagues = [];
        for (const l of LG) { const s = await kget(env,"snap:"+l[0],null); if (s) leagues.push(Object.assign({code:l[0]},s)); }
        await migrate(env);
        return json({leagues,mybets:await loadMyBets(env),live:await kget(env,"live",{}),journalCount:(await listAll(env,"j:")).length,credits:await kget(env,"credits",null),tick:await kget(env,"lastTick",null)});
      }
      if (p === "/api/journal") return json({journal:await loadJournal(env),suivi:await loadSuivi(env),live:await kget(env,"live",{})});
      if (p === "/api/mybets") return json(await loadMyBets(env));
      if (p === "/api/mybet" && request.method === "POST") {
        const b = await request.json(), id = String(b.id||""), stake = +b.stake, odds = +b.odds;
        if (!id || !(await env.FOOT.get("j:"+id))) return json({error:"proposition inconnue"},404);
        if (stake === 0) { await env.FOOT.delete("b:"+id); return json({removed:true}); }
        if (!(stake > 0 && stake <= 100000) || !(odds > 1 && odds < 1000)) return json({error:"mise ou cote invalide"},400);
        const v = {id,stake:Math.round(stake*100)/100,odds,t:Date.now()};
        await env.FOOT.put("b:"+id,JSON.stringify(v),{metadata:v});
        return json(v);
      }
      if (p === "/api/config") {
        if (request.method === "POST") {
          const b = await request.json(), cur = await getCfg(env), nx = mergeCfg(Object.assign({},cur,b,{fresh:Object.assign({},cur.fresh,b.fresh||{})}));
          await kput(env,"cfg",nx); return json(nx);
        }
        return json({cfg:await getCfg(env),defaut:mergeCfg(null),methodes:METHOD_LABEL});
      }
      if (p === "/api/shadow") return json({cands:await loadCands(env),suivi:await loadSuivi(env),variantes:VARIANTS.map(v => ({id:v.id,method:v.method,fresh:v.fresh})),cfg:await getCfg(env)});
      if (p === "/api/rawsample") return json(await kget(env,"rawsample",{vide:"aucune analyse depuis le déploiement"}));
      if (p === "/api/fresh-stats") {
        const sm = await kget(env,"fsamples",[]), q = (a,x) => { if (!a.length) return null; const b = a.slice().sort((m,n) => m-n); return b[Math.min(b.length-1,Math.floor(x*b.length))]; };
        const col = i => sm.map(r => r[i]).filter(x => x != null);
        const st = a => ({n:a.length,p50:q(a,.5),p90:q(a,.9),p99:q(a,.99),max:a.length?Math.max(...a):null});
        return json({n:sm.length,pinnacle:st(col(0)),francais:st(col(1)),ecart:st(col(2)),unite:"minutes"});
      }
      if (p === "/api/entry") { const v = await kget(env,"j:"+url.searchParams.get("id"),null); return v ? json(v) : json({error:"introuvable"},404); }
      if (p === "/api/history") return json(await kget(env,"h:"+url.searchParams.get("code"),{}));
      if (p === "/api/import" && request.method === "POST") {
        const b = await request.json(); let n = 0;
        for (const j of (b.journal||[])) { if (j && j.id && await addEntry(env,j)) n++; }
        for (const id of Object.keys(b.suivi||{})) { if (!(await env.FOOT.get("s:"+id))) await putSuivi(env,id,b.suivi[id]); }
        return json({imported:n});
      }
      if (p === "/api/run" && request.method === "POST") {
        const task = url.searchParams.get("task"), now = Date.now();
        { const rt = await tachePronos(task,env,PD,now); if (rt) return json(rt); }
        if (task === "analyse") {
          const lg = LG.filter(l => l[0] === url.searchParams.get("code"))[0];
          if (!lg) return json({error:"compétition inconnue"},400);
          return json(await analyseLeague(env,lg,true));
        }
        if (task === "live") return json({live:await liveTask(env,now)});
        if (task === "close") return json({closed:await closing(env,now,true)});
        if (task === "results") return json({results:await results(env,now,true)});
      }
      return json({error:"route inconnue"},404);
    } catch(e) { return json({error:String(e.message||e)},500); }
  },
  async scheduled(event,env,ctx) { ctx.waitUntil(tick(env)); }
};
