// TESTS DE RÉGRESSION de Pronos IA et du relais. Une seule commande :
//     node tests/lancer.mjs                      → compare à la photo de référence (tests/reference.json)
//     node tests/lancer.mjs --nouvelle-reference → refait la photo (uniquement après un changement VOULU et vérifié)
// Aucun appel réseau réel, aucun crédit, aucune écriture hors de la mémoire du test. Le code du relais n'est pas modifié :
// il est chargé tel quel (worker.js, lib.js, pronos.js, pronos-store.js, contexte.js, stats.js) et le site (index.html du dépôt Plaisir) est relu.
import {readFileSync, writeFileSync, existsSync} from "node:fs";
import {createHash} from "node:crypto";
import {fileURLToPath} from "node:url";
import {dirname, join} from "node:path";
import vm from "node:vm";
import {execFileSync} from "node:child_process";
import {mkdtempSync} from "node:fs";
import {tmpdir} from "node:os";
import {installer, H, avancer, fauxKV, fauxReseau, normaliser, differences} from "./outils.mjs";
import {T0, L1, routeur} from "./temoins.mjs";

const ICI = dirname(fileURLToPath(import.meta.url)), RACINE = join(ICI,".."), REF = join(ICI,"reference.json");
const SITE = process.env.PLAISIR || join(RACINE,"..","plaisir","index.html");
const MAJ = process.argv.includes("--nouvelle-reference");

installer(T0);
const NET = fauxReseau(routeur);
const W = (await import("../worker.js")).default;
const lib = await import("../lib.js"), PR = await import("../pronos.js"), PS = await import("../pronos-store.js"), ST = await import("../stats.js"), CX = await import("../contexte.js");

/* ---------- petits outils ---------- */
const OK = [], KO = [], NONFAIT = [], PHOTO = {};
function verif(nom,cond,detail){ if (cond) OK.push(nom); else KO.push(nom + (detail ? " — " + detail : "")); }
const ORIGIN = "https://arcvalentin-cmd.github.io";
const KV = fauxKV();
const env = {FOOT:KV,ODDS_KEY:"cle-odds",FD_KEY:"cle-fd",NINJAS_KEY:"cle-ninjas",APP_TOKEN:"jeton-admin",PRONOS_TOKEN:"jeton-pronos"};
await KV.put("credits",JSON.stringify({rem:480,t:T0 - 3600e3}));
// ANCIEN pronostic (format p1.1 d'avant le 15/12 : sans « jouable » ni état des cotes) et son résultat, déposés tels quels : ils ne doivent jamais être réécrits
const ANCIEN = {v:"p1.1",m:"1x2",type:"simple",ver:1,id:"ancien-ol-asm",t:T0 - 3*864e5,gen:new Date(T0 - 3*864e5).toISOString(),st:T0 - 3*864e5 - 3600e3,ko:new Date(T0 - 2*864e5).toISOString(),lc:"FL1",lg:"Ligue 1",home:"Lyon",away:"AS Monaco",
  pick:"H",p:{H:0.4876,D:0.2702,A:0.2422},pm:null,ref:"pinnacle",niveau:"modérée",statutFiabilite:"provisoire",raisons:["Probabilité de l’issue : 49 % (Pinnacle, marge retirée)."],
  best:{H:{o:1.95,bk:"Unibet",maj:null},D:{o:3.5,bk:"Betclic",maj:null},A:{o:3.9,bk:"Winamax",maj:null}},cout:{H:0.0492,D:0.0543,A:0.0554},moinsCher:"H",nFR:4,disp:0.012,ecart:0.2174,sources:{ref:"Pinnacle",pinMaj:null,bookmakers:[],modele:null},seuils:PR.FIAB};
const ANCIEN_META = {v:"p1.1",m:"1x2",ver:1,id:ANCIEN.id,t:ANCIEN.t,ko:ANCIEN.ko,lc:"FL1",lg:"Ligue 1",h:"Lyon",a:"AS Monaco",pick:"H",p:[0.4876,0.2702,0.2422],nv:"m",ref:1,o:1.95,bk:"Unibet",c:0.0492};
await KV.put("pr:1x2:ancien-ol-asm:v1",JSON.stringify(ANCIEN),{metadata:ANCIEN_META});
await KV.put("pres:ancien-ol-asm",JSON.stringify({gh:2,ga:1,k:"H",score:"2-1",t:T0 - 2*864e5 + 3*3600e3}),{metadata:{gh:2,ga:1,k:"H",score:"2-1",t:T0 - 2*864e5 + 3*3600e3}});
const ANCIEN_OCTETS = KV.M.get("pr:1x2:ancien-ol-asm:v1").v, ANCIEN_META_OCTETS = JSON.stringify(KV.M.get("pr:1x2:ancien-ol-asm:v1").meta), ANCIEN_RES = KV.M.get("pres:ancien-ol-asm").v;
async function api(path,{methode,jeton,corps,origine}={}){
  const r = await W.fetch(new Request("https://relais.test" + path,{method:methode || "GET",headers:Object.assign({Origin:origine || ORIGIN,"X-Token":jeton || ""},corps ? {"Content-Type":"application/json"} : {}),body:corps ? JSON.stringify(corps) : undefined}),env);
  let j = null; try { j = await r.json(); } catch(e) {}
  return {s:r.status,j};
}
const lirePronos = p => api(p,{jeton:env.PRONOS_TOKEN});
async function tick(){ const w = []; await W.scheduled({},env,{waitUntil:p => w.push(p)}); await Promise.all(w); return JSON.parse(KV.M.get("lastTick").v); }
const Q = 15*60e3, sommeP = p => p.H + p.D + p.A;

/* =========================================================================
   1. EMPREINTE DU MOTEUR VALUE (doit rester identique à l'octet près)
   ========================================================================= */
const hash = s => createHash("sha256").update(s).digest("hex").slice(0,16);
const srcW = readFileSync(join(RACINE,"worker.js"),"utf8"), morceaux = {};
{ let nom = null, buf = [];
  const fin = () => { if (nom) morceaux[nom] = (morceaux[nom] || "") + buf.join("\n"); };
  for (const l of srcW.split("\n")) {
    const m = /^(?:async function|function|const|let)\s+([A-Za-z_$][\w$]*)/.exec(l);
    if (m || /^(export default|\/\*)/.test(l)) { fin(); nom = m ? m[1] : null; buf = []; }
    buf.push(l);
  }
  fin(); }
const MOTEUR = ["LG","FR","BK","OD","W_MODEL","getJSON","fd","META_FIELDS","compact","addEntry","putSuivi","getCfg","r4","candMeta","addCand","setCredits","creditGuard",
  "analyse","STOP","toks","pm","sim","nsim","findTeam","fit","pois","predict","freshInfo","cmpInfo","decide","evalEv","modelFor","analyseLeague","closing","results","liveTask"];
PHOTO.empreinte_moteur_value = {"lib.js":hash(readFileSync(join(RACINE,"lib.js"),"utf8"))};
MOTEUR.forEach(n => { PHOTO.empreinte_moteur_value["worker.js:" + n] = morceaux[n] ? hash(morceaux[n]) : "ABSENT"; });
verif("Empreinte du moteur Value : toutes les fonctions retrouvées dans worker.js",MOTEUR.every(n => morceaux[n]),MOTEUR.filter(n => !morceaux[n]).join(", "));
PHOTO.empreinte_statistiques = {"stats.js":hash(readFileSync(join(RACINE,"stats.js"),"utf8"))};      // code des calculs statistiques du protocole : figé pendant l'observation
PHOTO.protocole_et_seuils = {FIAB:PR.FIAB,FRAICH:PR.FRAICH,PRONOS_VERSION:PR.PRONOS_VERSION,STATUT:PR.STATUT_FIABILITE,MARCHES:Object.fromEntries(Object.entries(PR.MARCHES).map(([k,v]) => [k,{actif:v.actif,issues:v.issues}])),PROTOCOLE:ST.PROTOCOLE,DEFAULT_CFG:lib.DEFAULT_CFG};

/* ---------- indépendance des modules (lecture du code) ---------- */
const imports = f => [...readFileSync(join(RACINE,f),"utf8").matchAll(/^import .* from "(.+)";/gm)].map(m => m[1]).sort();
verif("Pronos IA indépendant du moteur Value : pronos-store.js n'importe que contexte.js, espn.js et pronos.js",JSON.stringify(imports("pronos-store.js")) === JSON.stringify(["./contexte.js","./espn.js","./pronos.js"]),imports("pronos-store.js").join(", "));
verif("Pronos IA indépendant du moteur Value : espn.js n'importe aucun module",imports("espn.js").length === 0,imports("espn.js").join(", "));
verif("pronos.js, contexte.js, stats.js et lib.js n'importent rien",["pronos.js","contexte.js","stats.js","lib.js"].every(f => !imports(f).length));
verif("Aucune route de suppression dans le relais (hors « mes paris » du moteur Value)",(srcW.match(/FOOT\.delete\(/g) || []).length === 1 && !/FOOT\.delete/.test(readFileSync(join(RACINE,"pronos-store.js"),"utf8")));

/* =========================================================================
   2. FONCTIONS DE CALCUL, cas par cas
   ========================================================================= */
const COTES = [[1.30,6.20,10.5],[2.45,3.40,2.95],[1.95,3.60,4.00],[2.10,3.40,3.70],[3.0,3.0,3.0],[1.01,25,40],[2.9,3.1,2.6],[1.5,4,7.5]];
PHOTO.marge = COTES.map(o => { const r = {}; lib.METHODS.forEach(m => { const d = lib.devig({H:o[0],D:o[1],A:o[2]},m); r[m] = d.ok ? {p:d.p,marge:d.margin} : {refus:d.reason}; }); return {cotes:o,r}; });
PHOTO.marge_refus = [{H:1,D:3,A:3},{H:"2",D:3,A:3},{H:2.5,D:3.5,A:4.5},null,{H:1.05,D:1.5,A:1.6}].map(o => lib.devig(o,"prop").reason || "accepté");
PHOTO.marge.forEach(x => lib.METHODS.forEach(m => { const r = x.r[m]; if (r.p) verif("Marge retirée (" + m + ", cotes " + x.cotes.join("/") + ") : probabilités = 100 %",Math.abs(sommeP(r.p) - 1) < 1e-9); }));
{ const now = T0, pin = {ts:now - 10*60e3,src:"marché"};
  PHOTO.fraicheur_cotes = [["fraîches",{ts:now - 20*60e3,src:"marché"}],["vieille de 4 h",{ts:now - 240*60e3,src:"marché"}],["inconnue",{ts:null,src:null}],["dans le futur",{ts:now + 20*60e3,src:"marché"}],["écart de 2 h avec Pinnacle",{ts:now - 130*60e3,src:"bookmaker"}]]
    .map(([n,fr]) => { const c = lib.checkFresh(now,pin,fr,lib.mergeCfg(null)); return {cas:n,ok:c.ok,statut:c.status,raisons:c.reasons}; }); }
PHOTO.fraicheur_pronos = [0,1,12*3600e3,12*3600e3 + 1,30*3600e3,30*3600e3 + 1,-5].map(a => ({age_ms:a,niveau:PR.fraicheur(a < 0 ? T0 + 5 : T0 - a,T0).niveau}));
PHOTO.score_90_min = [
  {status:"final",decided_in:"regulation",home_score:2,away_score:1,period_scores:{home:[1,1],away:[1,0]}},
  {status:"final",decided_in:"extra_time",home_score:2,away_score:1,period_scores:{home:[1,0,1,0],away:[0,1,0,0]}},
  {status:"final",decided_in:"penalties",home_score:0,away_score:0,period_scores:{home:[0,0,0,0],away:[0,0,0,0]}},
  {status:"final",decided_in:"regulation",home_score:3,away_score:1,period_scores:{home:[1,1],away:[0,1]}},
  {status:"live",decided_in:"regulation",home_score:1,away_score:0,period_scores:{home:[1],away:[0]}},
  {status:"final",decided_in:"inconnu",home_score:1,away_score:0,period_scores:{home:[1,0],away:[0,0]}}
].map(x => PS.score90Ninjas(x));
verif("Coupe : score incohérent dans la source → refusé (rien n'est écrit)",PHOTO.score_90_min[3] === null);
verif("Coupe : prolongations → seul le score à 90 min compte (1-1 → nul)",PHOTO.score_90_min[1] && PHOTO.score_90_min[1].gh === 1 && PHOTO.score_90_min[1].ga === 1);
{ const SP = [{key:"soccer_spain_copa_del_rey",title:"Copa del Rey - Spain",active:true},{key:"soccer_england_efl_cup",title:"EFL Cup",active:false},{key:"soccer_france_coupe_de_france",title:"Coupe de France",active:true}];
  PHOTO.reconnaissance_coupes = PS.COUPES.map(c => [c[1],PS.cleCoupe(SP,c[2])]); }
{ const vs = [{ver:1,t:T0 - 5e6},{ver:2,t:T0 - 1e6},{ver:3,t:T0 + 1e6}];
  PHOTO.version_retenue = {correction_avant_match:PR.versionRetenue(vs,new Date(T0).toISOString()).ver,toutes_apres:PR.versionRetenue([{ver:1,t:T0 + 1},{ver:2,t:T0 + 2}],new Date(T0).toISOString()).ver}; }
verif("Une correction faite après le coup d'envoi n'est jamais retenue",PHOTO.version_retenue.correction_avant_match === 2);
// contexte (forme, classement)
{ const ms = [], tms = {1:{names:["A FC","A"]},2:{names:["B FC","B"]},3:{names:["C FC","C"]}};
  [[1,2,2,0],[2,3,1,1],[3,1,0,3],[1,3,1,2],[2,1,0,0],[3,2,2,2],[1,2,4,1]].forEach((m,i) => ms.push({h:m[0],a:m[1],gh:m[2],ga:m[3],t:T0 - (10 - i)*864e5,sw:1}));
  const tab = CX.tableau(ms,tms);
  PHOTO.contexte_calcul = {classement:tab.lignes.map(l => [l.id,l.pts,l.gf,l.ga,l.rang]),forme1:CX.forme(ms,1),forme2:CX.forme(ms,2),forme3:CX.forme(ms,3),equipe1:CX.contexteEquipe(ms,tab,1)}; }
// statistiques (données simulées reproductibles)
{ const r = ST.rng(42), obs = [], cal = [];
  for (let i = 0; i < 240; i++) { const g = "2026-" + String(1 + (i % 12)).padStart(2,"0") + "-" + String(1 + Math.floor(i/12)).padStart(2,"0"); obs.push({x:(r() - 0.47)*0.2,g}); const p = 0.2 + 0.6*r(); cal.push({p,y:r() < p ? 1 : 0,g}); }
  const P2 = {niveau:0.95,B:2000,graine:20261212};
  const c = ST.calibration(cal);
  PHOTO.statistiques = {moyenne:ST.moyenneGrappes(obs,P2),test:ST.testSigne(obs.slice(0,60),{B:4000,exact_si_grappes_max:14}),test_exact:ST.testSigne(obs.slice(0,12).map((o,i) => ({x:o.x,g:"j" + i})),{B:100,exact_si_grappes_max:14}),
    difference:ST.diffGrappes(obs.slice(0,120),obs.slice(120),P2),wilson:[ST.wilson(0,10),ST.wilson(7,10),ST.wilson(33,100)],holm:ST.holm([0.01,0.04,0.03,0.2,0.005]),bh:ST.benjaminiHochberg([0.01,0.04,0.03,0.2,0.005]),
    calibration:c,verdict:ST.verdictCalibration(c),fiabilite:ST.fiabilite(cal),blocs:ST.blocs(obs).map(b => [b.du,b.au,b.obs.length]),statut:ST.statutPrincipal(obs.slice(0,100),0.5),
    bilan:PR.bilan(cal.slice(0,90).map((o,i) => ({niveau:PR.NIVEAUX[i % 3],pick:"H",p:[o.p,(1 - o.p)/2,(1 - o.p)/2],res:i % 9 === 0 ? null : (o.y ? "H" : (i % 2 ? "D" : "A"))})))}; }

/* ---------- cotes affichées : toutes les combinaisons Betclic / Winamax (absent, incomplet, complet) ----------
   Passe par la vraie fonction analyse() de worker.js (lue telle quelle) puis par pronostiquer() : même chemin qu'en production. */
{ const analyseRelais = vm.runInNewContext(morceaux.FR + "\n" + morceaux.analyse + "\nanalyse;",{});
  const lu = "2026-12-15T08:50:00Z", bk = (key,title,o,sansNul) => ({key,title,last_update:lu,markets:[{key:"h2h",last_update:lu,outcomes:[{name:"Rennes",price:o[0]},{name:"Draw",price:o[1]},{name:"Nice",price:o[2]}].filter(x => !(sansNul && x.name === "Draw"))}]});
  const autres = [bk("pinnacle","Pinnacle",[1.75,3.80,4.80]),bk("unibet_fr","Unibet",[1.70,3.60,4.50]),bk("netbet_fr","NetBet",[1.69,3.62,4.55]),bk("pmu_fr","PMU",[1.70,3.58,4.50])];
  const ETATS = ["absent","incomplet","complet"], res = [], ref = {};
  for (const eb of ETATS) for (const ew of ETATS) {
    const books = autres.slice();
    if (eb !== "absent") books.push(bk("betclic_fr","Betclic",[1.71,3.65,4.60],eb === "incomplet"));
    if (ew !== "absent") books.push(bk("winamax_fr","Winamax",[1.72,3.55,4.65],ew === "incomplet"));
    const e = {id:"combi",home_team:"Rennes",away_team:"Nice",commence_time:"2026-12-16T20:00:00Z",bookmakers:books};
    const a = analyseRelais(e), p = PR.pronostiquer({e,a,pr:null},"1x2");
    const att = {H:null,D:null,A:null};      // attendu : meilleure cote parmi les bookmakers principaux COMPLETS, sinon « non coté »
    [["H",0],["D",1],["A",2]].forEach(([k,i]) => { const c = []; if (eb === "complet") c.push(["Betclic",[1.71,3.65,4.60][i]]); if (ew === "complet") c.push(["Winamax",[1.72,3.55,4.65][i]]); c.sort((x,y) => y[1] - x[1]); att[k] = c[0] ? c[0][0] + " " + c[0][1] : null; });
    const vu = {H:null,D:null,A:null}; ["H","D","A"].forEach(k => { vu[k] = p.jouable[k] ? p.jouable[k].bk + " " + p.jouable[k].o : null; });
    const cas = "Betclic " + eb + " / Winamax " + ew;
    verif("Cotes affichées, " + cas + " : bookmaker et cote attendus",JSON.stringify(vu) === JSON.stringify(att),JSON.stringify(vu) + " au lieu de " + JSON.stringify(att));
    const noyau = {pick:p.pick,p:p.p,niveau:p.niveau,ref:p.ref,ecart:p.ecart};
    if (!ref.noyau) ref.noyau = noyau;
    verif("Cotes affichées, " + cas + " : pronostic, probabilités et fiabilité identiques aux autres combinaisons",JSON.stringify(noyau) === JSON.stringify(ref.noyau),JSON.stringify(noyau));
    verif("Cotes affichées, " + cas + " : heure d'observation = heure du marché",["H","D","A"].every(k => p.jouable[k] === null || p.jouable[k].vu === lu));
    verif("Cotes affichées, " + cas + " : un bookmaker incomplet est écarté de tous les calculs",!p.sources.bookmakers.some(b => (b.key === "betclic_fr" && eb !== "complet") || (b.key === "winamax_fr" && ew !== "complet")));
    res.push({cas,affiche:vu,nFR:p.nFR,niveau:p.niveau,cout:p.cout});
  }
  PHOTO.combinaisons_betclic_winamax = res;
  /* heure d'observation : JAMAIS l'heure du bookmaker (ub) à la place de celle du marché (um) ; maj garde son comportement d'origine */
  const HB = "2026-12-15T07:00:00Z", HM = "2026-12-15T08:55:00Z", variantes = {}, noyaux = {};
  for (const [nom,mlu] of [["marché présent",HM],["marché absent",undefined],["marché invalide","pas-une-date"]]) {
    const w = {key:"winamax_fr",title:"Winamax",last_update:HB,markets:[{key:"h2h",last_update:mlu,outcomes:[{name:"Rennes",price:1.72},{name:"Draw",price:3.55},{name:"Nice",price:4.65}]}]};
    const e = {id:"vu",home_team:"Rennes",away_team:"Nice",commence_time:"2026-12-16T20:00:00Z",bookmakers:autres.concat([w])};
    const a = analyseRelais(e), p = PR.pronostiquer({e,a,pr:null},"1x2"), wb = a.play.find(b => b.key === "winamax_fr");
    variantes[nom] = {vu:p.jouable.H.vu,maj:p.jouable.H.maj,upd_relais:wb.upd};
    noyaux[nom] = JSON.stringify({pick:p.pick,p:p.p,niveau:p.niveau,cout:p.cout,best:{H:p.best.H.o,D:p.best.D.o,A:p.best.A.o},ecart:p.ecart,disp:p.disp,nFR:p.nFR,moinsCher:p.moinsCher});
  }
  verif("Heure d'observation : marché présent → affichée (heure du marché)",variantes["marché présent"].vu === HM);
  verif("Heure d'observation : marché absent → « indisponible », JAMAIS l'heure du bookmaker",variantes["marché absent"].vu === null,JSON.stringify(variantes["marché absent"]));
  verif("Heure d'observation : heure du marché invalide → « indisponible », jamais l'heure du bookmaker",variantes["marché invalide"].vu === null,JSON.stringify(variantes["marché invalide"]));
  verif("Champ maj : comportement d'origine conservé (heure du marché, sinon celle du bookmaker, comme le relais)",Object.values(variantes).every(v => v.maj === (v.upd_relais || null)) && variantes["marché absent"].maj === HB && variantes["marché présent"].maj === HM);
  verif("Heure d'observation : pronostic, probabilités, fiabilité, coût et cotes identiques quel que soit l'horodatage",new Set(Object.values(noyaux)).size === 1);
  PHOTO.heure_observation = variantes; }
{ const code = f => readFileSync(join(RACINE,f),"utf8").split("\n").map(l => l.replace(/\/\/.*$/,"")).join("\n");
  const nP = (code("pronos.js").match(/\bvu\b/g) || []).length, autres = ["pronos-store.js","contexte.js","stats.js","worker.js","lib.js"].filter(f => /\.vu\b|\bvu\s*:/.test(code(f)));
  verif("« vu » informatif : utilisé à un seul endroit de pronos.js (sa création), lu par aucun calcul ni aucun autre fichier du relais",nP === 1 && !autres.length,"pronos.js : " + nP + " ; autres : " + autres.join(", "));
  verif("« vu » absent des métadonnées de l'historique (aucun usage dans le bilan ni les statistiques)",!/\bvu\b/.test(PR.metaPron.toString()) && !/\bvu\b/.test(PR.bilan.toString())); }

/* =========================================================================
   3. SCÉNARIO COMPLET : 3 heures de fonctionnement du relais (cron toutes les 15 min)
   ========================================================================= */
const ticks1 = [];
for (let i = 0; i < 12; i++) { const L = await tick(); ticks1.push({h:new Date(H.t).toISOString().slice(11,16),analyse:L.analyse || null,res:L.res || null,pron:L.pron || null,pronCoupe:L.pronCoupe || null,err:[L.errAna,L.errPron,L.errClose,L.errLive,L.errRes].filter(Boolean)}); avancer(Q); }
PHOTO.passages_cron_jour1 = ticks1;
verif("Cron : aucune erreur pendant 12 passages",ticks1.every(t => !t.err.length),JSON.stringify(ticks1.filter(t => t.err.length)));
const tApres = H.t;

// --- moteur Value : propositions, candidats, instantané
const jv = k => JSON.parse(KV.M.get(k).v);
PHOTO.moteur_value = {
  journal:Object.keys(KV.copie("j:")).map(k => { const j = jv(k); return {id:j.id,pari:j.pari,cote:j.cote,bk:j.bookmaker,value:j.value,p:j.p_finale,conf:j.confiance,modele:j.modele,fraicheur:j.fraicheur}; }),
  candidats:Object.keys(KV.copie("c:")).map(k => { const c = jv(k); return {id:c.id,var:c.var,oa:c.oa,ba:c.ba,of:c.of,bf:c.bf,p:c.p,v:c.v}; }),
  decisions:jv("snap:FL1").events.map(x => ({id:x.e.id,cons:x.a.cons,ref:x.a.refName,nFR:x.a.play.length,pr:x.pr ? {H:x.pr.H,D:x.pr.D,A:x.pr.A} : null,non:x.d.no || null,refus:x.d.refus || null,best:x.d.best ? {k:x.d.best.k,o:x.d.best.o,vf:x.d.best.vf} : null}))
};
verif("Moteur Value : la value fraîche de Winamax (Nice – Lens) est proposée",PHOTO.moteur_value.journal.some(j => j.id === "fl1-nic-lens|H" && j.bk === "Winamax"));
verif("Moteur Value : la value à cote périmée (Lille – Rennes) est refusée pour fraîcheur",PHOTO.moteur_value.decisions.some(d => d.id === "fl1-losc-ren" && d.refus === "fraicheur") && !PHOTO.moteur_value.journal.some(j => j.id.startsWith("fl1-losc-ren")));
verif("Moteur Value : pas de Pinnacle → aucune proposition",PHOTO.moteur_value.decisions.some(d => d.id === "fl1-lens-bre" && d.non) && !PHOTO.moteur_value.journal.some(j => j.id.startsWith("fl1-lens-bre")));

// --- Pronos IA : écran Pronostics
const up = await lirePronos("/api/pronos");
verif("Écran Pronostics : lecture avec le code Pronos IA",up.s === 200,"statut " + up.s);
PHOTO.ecran_pronostics = {upcoming:up.j.upcoming.map(p => { const c = Object.assign({},p); delete c.raisons; return Object.assign(c,{raisons:p.raisons}); }),sansCotes:up.j.sansCotes,credits:up.j.credits,verif:up.j.verif};
for (const p of up.j.upcoming) {
  verif("Pronostic " + p.id + " : probabilités = 100 %",Math.abs(p.p.H + p.p.D + p.p.A - 1) < 3e-4,JSON.stringify(p.p));
  verif("Pronostic " + p.id + " : l'issue choisie est la plus probable",["H","D","A"].every(k => p.p[p.pick] >= p.p[k]));
  verif("Pronostic " + p.id + " : cote réelle d'un bookmaker français",["H","D","A"].every(k => p.best[k].o > 1 && ["Betclic","Winamax","Unibet","NetBet","PMU"].includes(p.best[k].bk)),JSON.stringify(p.best));
  verif("Pronostic " + p.id + " : niveau de fiabilité valide",PR.NIVEAUX.includes(p.niveau));
  verif("Pronostic " + p.id + " : cotes affichées uniquement Betclic ou Winamax, jamais au-dessus de la meilleure cote française",p.jouable && ["H","D","A"].every(k => p.jouable[k] === null || (["Betclic","Winamax"].includes(p.jouable[k].bk) && p.jouable[k].o <= p.best[k].o)),JSON.stringify(p.jouable));
}
{ const e = {e:{id:"x",home_team:"A",away_team:"B",commence_time:new Date(T0 + 864e5).toISOString()},pr:null,a:{refName:"Pinnacle",cons:{H:0.5,D:0.3,A:0.2},
    books:[{key:"pinnacle"}],play:[{key:"unibet_fr",name:"Unibet",o:{H:1.9,D:3.2,A:4.6},p:{H:0.5,D:0.3,A:0.2}}],best:{H:{price:1.9,name:"Unibet"},D:{price:3.2,name:"Unibet"},A:{price:4.6,name:"Unibet"}}}};
  const x = PR.pronostiquer(e,"1x2");
  verif("Sans Betclic ni Winamax : aucune cote affichée inventée, pronostic inchangé",x && x.pick === "H" && x.jouable.H === null && x.jouable.D === null && x.jouable.A === null); }
const ids = up.j.upcoming.map(p => p.id);
verif("Écran Pronostics : matchs hors 72 h, déjà commencés ou sans bookmaker français absents",!ids.some(i => ["fl1-nan-om","fl1-ol-psg","fl1-pin-seul","cdf-lens-aub"].includes(i)),ids.join(", "));
verif("Écran Pronostics : coupe sans cotes françaises listée « sans cotes »",up.j.sansCotes.some(x => x.h === "RC Lens" && x.a === "Aubagne"));
const niv = Object.fromEntries(up.j.upcoming.map(p => [p.id,p.niveau]));
verif("Fiabilité : grand favori bien coté → « élevée »",niv["fl1-psg-nan"] === "élevée",niv["fl1-psg-nan"]);
verif("Fiabilité : match serré → plafonné à « faible »",niv["fl1-om-ol"] === "faible",niv["fl1-om-ol"]);
verif("Fiabilité : 2 bookmakers seulement → pénalité signalée",up.j.upcoming.find(p => p.id === "fl1-ren-nic").raisons.some(r => /moins de 3 bookmakers/.test(r)));
verif("Fiabilité : désaccord des bookmakers → pénalité signalée",up.j.upcoming.find(p => p.id === "fl1-asm-losc").raisons.some(r => /pas d’accord/.test(r)));
verif("Fiabilité : sans Pinnacle → pénalité signalée",up.j.upcoming.find(p => p.id === "fl1-lens-bre").raisons.some(r => /pas de cote Pinnacle/.test(r)));

// --- contexte
const ctx = await lirePronos("/api/pronos/contexte");
PHOTO.contexte = ctx.j;
verif("Contexte : forme V/N/D présente pour les matchs de Ligue 1",ctx.j.matchs["fl1-psg-nan"] && ctx.j.matchs["fl1-psg-nan"].h.f.length === 5);
verif("Contexte coupe : forme reprise du championnat pour le PSG, rien pour Le Mans",ctx.j.matchs["cdf-psg-lemans"] && ctx.j.matchs["cdf-psg-lemans"].h && ctx.j.matchs["cdf-psg-lemans"].a === null);

// --- historique : enregistrements
const hist1 = await lirePronos("/api/pronos/history");
const enreg = hist1.j.records.map(r => r.id).sort();
PHOTO.enregistres_jour1 = enreg;
verif("Historique : les 8 matchs de L1 valides et les 2 coupes avec cotes sont enregistrés (plus l'ancien pronostic)",JSON.stringify(enreg) === JSON.stringify(["ancien-ol-asm","cdf-psg-lemans","cdr-rm-tal","fl1-asm-losc","fl1-bre-asm","fl1-lens-bre","fl1-nic-lens","fl1-losc-ren","fl1-om-ol","fl1-psg-nan","fl1-ren-nic"].sort()),enreg.join(", "));
verif("Historique : match à moins de 30 min du coup d'envoi jamais enregistré",!enreg.includes("fl1-nic-losc"));
verif("Historique : statut « provisoire » écrit dans chaque pronostic",Object.keys(KV.copie("pr:")).every(k => JSON.parse(KV.M.get(k).v).statutFiabilite === "provisoire"));
const v1Avant = KV.copie("pr:");

// --- immuabilité
{ const n0 = KV.ecritures.length, r = await api("/api/run?task=pronos-record",{methode:"POST",jeton:env.APP_TOKEN});
  verif("Immuabilité : un 2e enregistrement ne réécrit rien",r.j && r.j.recorded === 0 && !KV.ecritures.slice(n0).some(k => k.startsWith("pr:")),JSON.stringify(r.j)); }
{ const a = await api("/api/pronos/version",{methode:"POST",jeton:env.APP_TOKEN,corps:{id:"fl1-bre-asm",changes:{niveau:"modérée"},raison:"test : correction avant le match"}});
  const b = await api("/api/pronos/version",{methode:"POST",jeton:env.APP_TOKEN,corps:{id:"fl1-bre-asm",changes:{niveau:"élevée"}}});
  const c = await api("/api/pronos/version",{methode:"POST",jeton:env.APP_TOKEN,corps:{id:"fl1-bre-asm",changes:{ko:"2027-01-01"},raison:"test : champ interdit"}});
  const d = await api("/api/pronos/version",{methode:"POST",jeton:env.PRONOS_TOKEN,corps:{id:"fl1-bre-asm",changes:{niveau:"faible"},raison:"test : jeton lecture seule"}});
  PHOTO.corrections = [a,b,c,d].map(x => [x.s,x.j]);
  verif("Correction : crée une version 2, la version 1 reste intacte",a.j && a.j.ver === 2 && KV.M.get("pr:1x2:fl1-bre-asm:v1").v === v1Avant["pr:1x2:fl1-bre-asm:v1"]);
  verif("Correction : refusée sans raison, sur un champ interdit, ou avec le code Pronos IA",b.s === 400 && c.s === 400 && d.s === 405,[b.s,c.s,d.s].join("/")); }

// --- accès
{ const t = [
    ["code Pronos IA → journal du moteur Value",await api("/api/journal",{jeton:env.PRONOS_TOKEN}),403],
    ["code admin → lecture des pronostics (code distinct exigé)",await api("/api/pronos",{jeton:env.APP_TOKEN}),403],
    ["mauvais code",await api("/api/pronos",{jeton:"faux"}),401],
    ["autre site (origine)",await api("/api/pronos",{jeton:env.PRONOS_TOKEN,origine:"https://pirate.test"}),403],
    ["code Pronos IA → suppression",await api("/api/pronos/history",{jeton:env.PRONOS_TOKEN,methode:"DELETE"}),405],
    ["code Pronos IA → lancement de tâche",await api("/api/run?task=pronos-record",{jeton:env.PRONOS_TOKEN,methode:"POST"}),403]];
  t.forEach(([n,r,att]) => verif("Accès refusé : " + n,r.s === att,"statut " + r.s + " au lieu de " + att));
  PHOTO.acces = t.map(([n,r]) => [n,r.s]); }

// --- collecte manuelle (bouton « Collecter les cotes maintenant ») et garde-fous
{ const P = (q) => api("/api/pronos/actualiser?" + q,{methode:"POST",jeton:env.PRONOS_TOKEN}), journalColl = [];
  const c0 = NET.credits;
  const d1 = await P("etape=debut"); journalColl.push(["début",d1.s,d1.j && (d1.j.refus || "ok")]);
  for (const [code] of (d1.j.ligues || [])) { const r = await P("etape=x&code=" + code); journalColl.push([code,r.s,r.j && r.j.ok ? JSON.stringify(r.j.res) : r.j && r.j.erreur]); }
  const f1 = await P("etape=fin"); journalColl.push(["fin",f1.s,f1.j && f1.j.enregistres]);
  const d2 = await P("etape=debut"); journalColl.push(["relance immédiate",d2.s,d2.j.refus]);
  avancer(31*60e3); const d3 = await P("etape=debut"); journalColl.push(["2e collecte (+31 min)",d3.s,d3.j.refus || "ok"]);
  avancer(31*60e3); const d4 = await P("etape=debut"); journalColl.push(["3e collecte (+31 min)",d4.s,d4.j.refus || "ok"]);
  avancer(31*60e3); const d5 = await P("etape=debut"); journalColl.push(["4e collecte du jour",d5.s,d5.j.refus || "ok"]);
  avancer(16*60e3); const f2 = await P("etape=fin"); journalColl.push(["fin hors délai",f2.s,f2.j.refus]);
  const cr = KV.M.get("credits").v; await KV.put("credits",JSON.stringify({rem:40,t:H.t})); avancer(24*3600e3);
  const d6 = await P("etape=debut"); journalColl.push(["crédits bas (40)",d6.s,d6.j.refus]); await KV.put("credits",cr);
  PHOTO.collecte_manuelle = {etapes:journalColl,credits_depenses:NET.credits - c0};
  verif("Collecte manuelle : fonctionne de bout en bout",d1.j.ok && f1.j.ok);
  verif("Collecte manuelle : 30 min minimum entre deux lancements",d2.j.refus === "attente");
  verif("Collecte manuelle : 3 lancements par jour maximum",d3.j.ok && d4.j.ok && d5.j.refus === "quota",[d3.j.refus,d4.j.refus,d5.j.refus].join("/"));
  verif("Collecte manuelle : bloquée si moins de 50 crédits",d6.j.refus === "credits");
  verif("Collecte manuelle : étape finale refusée hors délai",f2.s === 403);
  verif("Collecte manuelle : les pronostics déjà enregistrés ne changent pas",Object.keys(v1Avant).every(k => KV.M.get(k).v === v1Avant[k])); }

/* =========================================================================
   4. QUATRE JOURS PLUS TARD : résultats
   ========================================================================= */
H.t = T0 + 4*864e5;
{ const a = await api("/api/pronos/version",{methode:"POST",jeton:env.APP_TOKEN,corps:{id:"fl1-psg-nan",changes:{pick:"A"},raison:"test : correction après le match"}});
  verif("Correction après le match : enregistrée comme version 2",a.j && a.j.ver === 2); }
const nEcr = KV.ecritures.length, ticks2 = [];
for (let i = 0; i < 6; i++) { const L = await tick(); ticks2.push({h:new Date(H.t).toISOString().slice(11,16),analyse:L.analyse || null,pron:L.pron || null,pronCoupe:L.pronCoupe || null,results:L.results,err:[L.errAna,L.errPron,L.errClose,L.errLive,L.errRes].filter(Boolean)}); avancer(Q); }
PHOTO.passages_cron_jour5 = ticks2;
verif("Cron (jour 5) : aucune erreur",ticks2.every(t => !t.err.length),JSON.stringify(ticks2.filter(t => t.err.length)));
{ const autorise = /^(pr:|pres:|plog:|pconf:|lastrec$|pact$|pcq$|snap:|h:|credits$|queue$|lastTick$|res:|s:|lastres$|live$|fsamples$|rawsample$|c:|j:|migrated$)/;
  const hors = KV.ecritures.slice(nEcr).filter(k => !autorise.test(k));
  verif("Stockage : aucune écriture dans une clé inattendue",!hors.length,hors.join(", ")); }
verif("Stockage : aucune suppression de pronostic ni de résultat",!KV.suppressions.some(k => /^(pr|pres):/.test(k)));
verif("Immuabilité : toutes les versions 1 sont restées identiques à l'octet près",Object.keys(v1Avant).every(k => KV.M.get(k).v === v1Avant[k]));
const hist = await lirePronos("/api/pronos/history");
PHOTO.historique = {records:hist.j.records,res:hist.j.res};
const resIds = Object.keys(hist.j.res).sort();
verif("Résultats : tous les matchs de L1 et la coupe cohérente sont résolus",JSON.stringify(resIds) === JSON.stringify(["ancien-ol-asm","cdf-psg-lemans","fl1-asm-losc","fl1-bre-asm","fl1-lens-bre","fl1-nic-lens","fl1-losc-ren","fl1-om-ol","fl1-psg-nan","fl1-ren-nic"].sort()),resIds.join(", "));
verif("Résultats : coupe aux tirs au but → nul à 90 min",hist.j.res["cdf-psg-lemans"] && hist.j.res["cdf-psg-lemans"].k === "D");
verif("Résultats : coupe à score incohérent → reste en attente",!hist.j.res["cdr-rm-tal"]);
{ const psg = hist.j.records.find(r => r.id === "fl1-psg-nan"), bre = hist.j.records.find(r => r.id === "fl1-bre-asm");
  verif("Historique : la correction faite après le match n'est pas retenue (avis initial conservé)",psg.ver === 1 && psg.pick === "H" && psg.nver === 2,JSON.stringify([psg.ver,psg.pick,psg.nver]));
  verif("Historique : la correction faite avant le match est retenue",bre.ver === 2); }
{ const A = hist.j.records.find(r => r.id === "ancien-ol-asm");
  verif("Ancien pronostic : jamais réécrit (contenu, métadonnées et résultat identiques à l'octet près)",KV.M.get("pr:1x2:ancien-ol-asm:v1").v === ANCIEN_OCTETS && JSON.stringify(KV.M.get("pr:1x2:ancien-ol-asm:v1").meta) === ANCIEN_META_OCTETS && KV.M.get("pres:ancien-ol-asm").v === ANCIEN_RES);
  verif("Ancien pronostic : servi tel quel par l'historique, sans cote Betclic / Winamax ajoutée après coup",A && A.o === 1.95 && A.bk === "Unibet" && A.oj === undefined && A.bj === undefined && A.fc === undefined,JSON.stringify(A));
  verif("Ancien pronostic : compté dans le taux de réussite avec son résultat",hist.j.res["ancien-ol-asm"] && hist.j.res["ancien-ol-asm"].k === "H"); }
const audit = await lirePronos("/api/pronos/audit");
PHOTO.audit = {ok:audit.j.ok,anomalies:audit.j.anomalies,informations:audit.j.informations,pronostics:audit.j.pronostics,resultats:audit.j.resultats};
verif("Audit : aucune anomalie (doublon, version manquante, chevauchement)",audit.j.ok === true,JSON.stringify(audit.j.anomalies));
// --- état de production (lecture seule)
let ETAT = null;
{ const n0 = KV.ecritures.length, e1 = await lirePronos("/api/pronos/etat");
  ETAT = e1.j;
  verif("État de production : lisible avec le code Pronos IA, sans aucune écriture",e1.s === 200 && KV.ecritures.length === n0,"statut " + e1.s + ", écritures " + (KV.ecritures.length - n0));
  verif("État de production : version et commit « indisponibles » quand Cloudflare ne les fournit pas (rien d'inventé)",e1.j.relais.version === null && e1.j.relais.commit === null);
  verif("État de production : dernier passage, crédits, audit et collectes présents avec leur heure",e1.j.passage && e1.j.passage.t > 0 && e1.j.credits && typeof e1.j.credits.rem === "number" && e1.j.credits.t > 0 && e1.j.audit.ok === true && e1.j.collectes.length === 11 && e1.j.collectes.every(c => c.t === null || c.t > 0));
  verif("État de production : une compétition jamais relevée est « indisponible », pas « 0 »",e1.j.collectes.some(c => c.t === null && c.matchs === null));
  env.CF_VERSION_METADATA = {id:"2a4edd44-0000-4000-8000-000000000000",tag:"",timestamp:"2026-12-15T10:20:00.000Z"}; env.COMMIT = "c0ffee1234567890c0ffee1234567890c0ffee12";
  const e2 = await lirePronos("/api/pronos/etat"); delete env.CF_VERSION_METADATA; delete env.COMMIT;
  verif("État de production : version Cloudflare et commit transmis tels quels quand ils existent",e2.j.relais.version && e2.j.relais.version.id === "2a4edd44-0000-4000-8000-000000000000" && e2.j.relais.version.date === "2026-12-15T10:20:00.000Z" && e2.j.relais.commit === "c0ffee1234567890c0ffee1234567890c0ffee12");
  PHOTO.etat_production = e1.j; }
{ const jr = await api("/api/journal",{jeton:env.APP_TOKEN});
  PHOTO.moteur_value_suivi = jr.j.suivi; }

/* =========================================================================
   5. LE SITE (index.html du dépôt Plaisir) calcule-t-il comme le relais ?
   ========================================================================= */
if (existsSync(SITE)) {
  const html = readFileSync(SITE,"utf8"), a = html.indexOf("function wilson("), z = html.indexOf("var $=");
  const nivl = /NIVL=(\{[^}]*\});/.exec(html), fr = /^function fraich\(p\)\{.*\}$/m.exec(html);
  verif("Site : fonctions de bilan retrouvées dans index.html",a > 0 && z > a && nivl && fr);
  const sb = {K3:["H","D","A"],Date,DATA:{up:{fraich:PR.FRAICH}}};
  vm.runInNewContext(html.slice(a,z) + "\nvar NIVL=" + nivl[1] + ";\n" + fr[0],sb);
  const R = hist.j.records.filter(r => r.m === "1x2"), items = R.map(r => ({niveau:sb.NIVL[r.nv],pick:r.pick,p:r.p,res:hist.j.res[r.id] ? hist.j.res[r.id].k : null}));
  const bSite = JSON.parse(JSON.stringify(sb.bilan(items))), bRelais = JSON.parse(JSON.stringify(PR.bilan(items)));
  PHOTO.bilan_affiche = bSite;
  verif("Site : le taux de réussite, le Brier et les intervalles affichés = ceux du relais",!differences(normaliser(bRelais),normaliser(bSite)).length);
  const fs = [0,12*3600e3,12*3600e3 + 1,30*3600e3,30*3600e3 + 1].map(x => sb.fraich({st:H.t - x}).n), fb = [0,12*3600e3,12*3600e3 + 1,30*3600e3,30*3600e3 + 1].map(x => PR.fraicheur(H.t - x,H.t).niveau);
  verif("Site : l'état des cotes (actuelle / ancienne / périmée) = celui du relais",JSON.stringify(fs) === JSON.stringify(fb),fs + " ≠ " + fb);
  verif("Site : un seul taux de réussite, championnats et coupes mélangés",R.some(r => /^X/.test(r.lc)) && bSite.global.n === items.filter(i => i.res).length);
  // rendu RÉEL du site (navigateur sans écran), réseau simulé : regles = code JS qui peut répondre à une adresse avant les réponses par défaut
  const CHROME = [process.env.CHROME,"/usr/bin/google-chrome","/usr/bin/chromium","/usr/bin/chromium-browser"].filter(Boolean).find(x => existsSync(x));
  let DOM = "";
  const afficher = (donnees,regles,fin,tPage,largeur) => {
    const D = mkdtempSync(join(tmpdir(),"pronos-site-"));
    const inj = "<script>(function(){var T=" + (tPage || H.t) + ",D=" + JSON.stringify(donnees).replace(/</g,"\\u003c") + ";Date.now=function(){return T};try{localStorage.setItem('pl_tok','test')}catch(e){}" +
      "var rep=function(o){return Promise.resolve(new Response(typeof o==='string'?o:JSON.stringify(o),{status:200,headers:{'Content-Type':'application/json'}}))};" +
      "window.fetch=function(u){u=String(u&&u.url||u);" + (regles || "") + "var k=u.indexOf('/api/pronos/history')>-1?'history':(u.indexOf('/api/pronos/contexte')>-1?'contexte':'pronos');return rep(D[k])};" +
      "addEventListener('load',function(){setTimeout(function(){" + fin + "},300)})})();</script>";
    writeFileSync(join(D,"index.html"),html.replace("<script>",inj + "<script>"));
    // Chrome sans écran refuse une fenêtre de moins d'environ 500 px : la page est alors chargée dans un cadre (iframe) de la largeur exacte,
    // qui est le véritable écran de la page (les règles « petits écrans » s'y appliquent) ; le résultat de la sonde remonte dans la page parente.
    let cible = join(D,"index.html");
    if (largeur) { writeFileSync(join(D,"cadre.html"),"<!doctype html><html><body style='margin:0'><iframe src='index.html' style='width:" + largeur + "px;height:900px;border:0'></iframe></body></html>"); cible = join(D,"cadre.html"); }
    let dom = "";
    try { dom = execFileSync(CHROME,["--headless=new","--no-sandbox","--disable-gpu","--no-first-run","--disable-component-update","--disable-features=Translate,OptimizationHints,MediaRouter","--blink-settings=imagesEnabled=false","--allow-file-access-from-files","--virtual-time-budget=6000","--window-size=800,1000","--dump-dom","file://" + cible],{encoding:"utf8",timeout:60000,stdio:["ignore","pipe","ignore"]}); } catch(e) { dom = ""; }
    DOM = dom || "";
    return dom ? dom.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi," ").replace(/<[^>]+>/g," ").replace(/&nbsp;|\u202f|\u00a0/g," ").replace(/&amp;/g,"&").replace(/\s+/g," ") : null;
  };
  if (!CHROME) NONFAIT.push("Affichage réel du site (Historique, État de production) : aucun navigateur Chrome/Chromium trouvé (variable CHROME pour en indiquer un)");
  else {
    const texte = afficher({pronos:up.j,history:hist.j,contexte:ctx.j},"","TAB='histo';render()");
    if (!texte) NONFAIT.push("Affichage réel de l'Historique : le navigateur n'a rien renvoyé");
    else {
      verif("Site, Historique affiché : l'ancien pronostic montre sa cote d'origine (1,95), sans bookmaker ajouté",/AS Monaco ✓ 2-1 1 Victoire Lyon Modérée 49 % cote 1,95(?! ?(Betclic|Winamax|Unibet))/.test(texte),(texte.match(/Victoire Lyon[^✓✗]{0,60}/) || ["(introuvable)"])[0]);
      verif("Site, Historique affiché : les nouveaux pronostics montrent la cote Betclic / Winamax enregistrée",/1 Victoire AS Monaco Faible 49 % cote 1,88 Winamax/.test(texte),(texte.match(/Victoire AS Monaco Faible[^✓✗]{0,40}/) || ["(introuvable)"])[0]);      // Monaco – Lille : meilleure cote française = Unibet 2,30, mais on doit voir Winamax 1,88
      verif("Site, Historique affiché : aucune erreur d'affichage (pas de « undefined » ni « NaN »)",!/undefined|NaN/.test(texte));
      { const NV = {f:"Faible",m:"Modérée","é":"Élevée"}, R1 = hist.j.records.filter(r => r.m === "1x2"), cd = k => k === "H" ? "1" : (k === "D" ? "N" : "2");
        const lb = r => r.pick === "H" ? "Victoire " + r.h : (r.pick === "A" ? "Victoire " + r.a : "Match nul"), pc = x => Math.round(x*100).toLocaleString("fr-FR") + " %";
        const ko = R1.filter(r => { const pp = r.p[r.pick === "H" ? 0 : (r.pick === "D" ? 1 : 2)], c = r.oj ? r.oj.toLocaleString("fr-FR",{minimumFractionDigits:2}) + " " + r.bj : r.o.toLocaleString("fr-FR",{minimumFractionDigits:2}), rs = hist.j.res[r.id];
          return !texte.includes(r.a + " " + (rs ? (rs.k === r.pick ? "✓ " : "✗ ") + rs.score : "en attente") + " " + cd(r.pick) + " " + lb(r) + " " + NV[r.nv] + " " + pc(pp) + " cote " + c); });
        verif("Site, Historique affiché : chaque ligne (issue, fiabilité, probabilité, cote, résultat) identique aux données du relais (" + R1.length + " lignes)",!ko.length,ko.map(r => r.id).join(", ")); }
    }
    // cartes Pronostics : heure d'observation affichée depuis « vu » uniquement ; « vu » manquant (alors que maj existe) → « indisponible »
    { const upm = JSON.parse(JSON.stringify(up.j)), psg = upm.upcoming.find(p => p.id === "fl1-psg-nan");
      psg.jouable.H.vu = null;      // maj reste renseigné : l'affichage ne doit PAS s'en servir
      const t = afficher({pronos:upm,history:hist.j,contexte:ctx.j},"","TAB='pronos';render()",tApres);
      if (!t) NONFAIT.push("Affichage réel des cartes : le navigateur n'a rien renvoyé");
      else {
        const nInd = (t.match(/heure d’observation indisponible/g) || []).length; if (process.env.DEBUG) writeFileSync("/tmp/cartes.txt",t);
        verif("Site, cartes : « vu » absent → « heure d’observation indisponible » (tuile et note), sans repli sur l'heure du bookmaker",nInd === 2 && /Cote du pronostic : heure d’observation indisponible\. C’est la dernière fois/.test(t),nInd + " occurrence(s)");
        const t2 = afficher({pronos:up.j,history:hist.j,contexte:ctx.j},"","TAB='pronos';render();JOUR='Demain';render()",tApres) || "";
        verif("Site, cartes : formulation « Vue par The Odds API il y a … » avec la précision « pas l’heure de sa modification chez le bookmaker »",/Vue par The Odds API il y a \d+ (h \d+ )?min \(cote du pronostic\)\. C’est la dernière fois que The Odds API a observé cette cote, pas l’heure de sa modification chez le bookmaker/.test(t2));
        verif("Site, cartes : aucune valeur « undefined » ou « NaN »",!/undefined|NaN/.test(t) && !/undefined|NaN/.test(t2));
        // nouvelle présentation : chiffres affichés = chiffres du relais, rien d'ajouté
        const fr0 = x => Math.round(x*100).toLocaleString("fr-FR") + " %", fr2 = x => x.toLocaleString("fr-FR",{minimumFractionDigits:2,maximumFractionDigits:2});
        const code = k => k === "H" ? "1" : (k === "D" ? "N" : "2"), lab = p => p.pick === "H" ? "Victoire " + p.home : (p.pick === "A" ? "Victoire " + p.away : "Match nul"), Nv = n => n[0].toUpperCase() + n.slice(1);
        const jj = d => { const x = new Date(d); return x.getFullYear() + "-" + x.getMonth() + "-" + x.getDate(); }, demain = jj(tApres + 864e5);
        const L = up.j.upcoming.filter(p => jj(p.ko) === demain), top = L.reduce((a,p) => p.p[p.pick] > a.p[a.pick] ? p : a,L[0]), esc = x => x.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
        verif("Site, carte principale : pronostic, fiabilité et probabilité identiques au relais",new RegExp("Pronostic " + code(top.pick) + " " + esc(lab(top)) + " Fiabilité " + Nv(top.niveau) + " Probabilité " + esc(fr0(top.p[top.pick]))).test(t2),top.id);
        verif("Site, carte principale : barre 1/N/2 avec les pourcentages exacts du relais",t2.includes("1 · " + fr0(top.p.H) + " N · " + fr0(top.p.D) + " 2 · " + fr0(top.p.A)));
        verif("Site, carte principale : probabilités présentées comme celles du marché (pas d'un « modèle »)",/Probabilités du marché (Pinnacle|moyenne des bookmakers français), marge retirée/.test(t2) && !/Probabilités du modèle/.test(t2));
        const DOM2 = DOM, segs = DOM2.split('class="lr v3"').slice(1).map(x => x.split('class="lr v3"')[0]);
        const lignes = L.filter(p => p !== top), ok = lignes.filter(p => { const j = p.jouable && p.jouable[p.pick];
          if (!t2.includes(Nv(p.niveau) + " " + p.home + " " + p.away + " " + code(p.pick) + " " + fr0(p.p[p.pick]) + " " + (j ? fr2(j.o) + " " + j.bk : "non coté"))) return false;
          const sg = segs.find(x => x.includes(">" + p.home + "<") && x.includes(">" + p.away + "<")); if (!sg) return false;
          const pk = [...sg.matchAll(/class="eq pk">.*?<span>([^<]*)<\/span>/g)].map(m => m[1]);
          const attendu = p.pick === "H" ? [p.home] : (p.pick === "A" ? [p.away] : []);
          return JSON.stringify(pk) === JSON.stringify(attendu) && sg.includes("pronostic " + lab(p).replace(/&/g,"&amp;")); });
        verif("Site, cartes compactes : issue, probabilité, fiabilité, cote et bookmaker identiques au relais ; seule l'équipe pronostiquée en gras / liseré or ; pronostic lisible par VoiceOver (" + lignes.length + " lignes)",lignes.length > 0 && ok.length === lignes.length,lignes.filter(p => !ok.includes(p)).map(p => p.id).join(", "));
        verif("Site : aucune rubrique « Mes paris », aucune « valeur » ni mise affichée",!/Mes paris|Valeur estimée|\bmises?\b(?! à jour)/i.test(t + " " + t2));
        verif("Site : sélecteur de jours et résumé du jour cohérents avec les pronostics du relais",new RegExp("Demain " + L.length + " matchs? .*" + L.length + " pronostics? " + L.filter(p => p.niveau === "élevée").length + " élevée " + L.filter(p => p.niveau === "modérée").length + " modérée " + L.filter(p => p.niveau === "faible").length + " faible").test(t2));
      } }
    // débordements : petites largeurs, noms longs, coupes, nul
    { const upl = JSON.parse(JSON.stringify(up.j)), REN = {"fl1-asm-losc":["Atlético Madrid","Getafe","Copa del Rey"],"fl1-ren-nic":["Deportivo Alavés","Rayo Vallecano","Copa del Rey"],"fl1-lens-bre":["Borussia Mönchengladbach","1. FC Heidenheim 1846","DFB-Pokal"],"fl1-nic-lens":["Wolverhampton Wanderers","Nottingham Forest","EFL Cup"]};
      upl.upcoming.forEach(p => { const r = REN[p.id]; if (r) { p.home = r[0]; p.away = r[1]; p.lg = r[2]; p.coupe = true; } });
      const sonde = "setTimeout(function(){var v=document.documentElement.clientWidth,pb=[];document.querySelectorAll('#out *, .top *, .nav *').forEach(function(e){var r=e.getBoundingClientRect();if(r.width&&(r.right>v+0.5||r.left<-0.5))pb.push((e.className||e.tagName)+':'+Math.round(r.right)+':'+String(e.textContent).slice(0,25))});" +
        "if(document.documentElement.scrollWidth>v)pb.push('page:'+document.documentElement.scrollWidth);" +
        "document.querySelectorAll('.lr.v3').forEach(function(l){var m=l.querySelector('.meta');if(m&&m.getBoundingClientRect().height>30)pb.push('meta sur plusieurs lignes');var c=l.querySelectorAll('.eq .cr, .eq .ini');if(c.length===2){var a=c[0].getBoundingClientRect(),b=c[1].getBoundingClientRect();if(a.bottom>b.top+0.5)pb.push('pastilles superposées')}});" +
        "var cible=window.parent!==window?window.parent.document.body:document.body;cible.setAttribute('data-debord',pb.slice(0,8).join(' | ')||'aucun');cible.setAttribute('data-largeur',String(v))},400)";
      for (const larg of [320,375,390]) for (const [onglet,fin] of [["Pronostics","TAB='pronos';render();JOUR='Demain';render();"],["Historique","TAB='histo';render();"],["Aide","TAB='aide';render();"]]) {
        const tx = afficher({pronos:upl,history:hist.j,contexte:ctx.j},"",fin + sonde,tApres,larg), m = /data-debord="([^"]*)"/.exec(DOM);
        if (!m) { NONFAIT.push("Débordement " + onglet + " à " + larg + " px : le navigateur n'a rien renvoyé"); continue; }
        const lv = /data-largeur="(\d+)"/.exec(DOM);
        verif("Site, " + onglet + " à " + larg + " px : rien ne déborde de l'écran" + (onglet === "Pronostics" ? ", compétition sur une ligne, pastilles non superposées" : ""),m[1] === "aucun" && lv && Math.abs(+lv[1] - larg) <= 16,m[1] + " (largeur mesurée " + (lv ? lv[1] : "?") + " px)");
      } }
    // écran État de production, 3 situations : tout indisponible / tout identique / tout différent
    const GH = "f2ba8f84ab5c1bce84a7b441cb1959cfc7093b7f";      // empreinte git du contenu « abc » (git hash-object)
    const vers = {id:"2a4edd44-0000-4000-8000-000000000000",tag:null,date:"2026-12-15T10:20:00.000Z"}, COM = "c0ffee1234567890c0ffee1234567890c0ffee12";
    const etatAvec = (v,c) => Object.assign({},ETAT,{relais:Object.assign({},ETAT.relais,{version:v,commit:c})});
    const cas = [
      ["indisponible",etatAvec(null,null),"if(u.indexOf('api.github.com')>-1||u.indexOf('file:')===0)return Promise.reject(new Error('hors ligne'));"],
      ["identique",etatAvec(vers,COM),"if(u.indexOf('file:')===0)return rep('abc');if(u.indexOf('/contents/index.html')>-1)return rep({sha:'" + GH + "'});if(u.indexOf('/commits/main')>-1)return rep({sha:'" + COM + "'});"],
      ["différent",etatAvec(vers,COM),"if(u.indexOf('file:')===0)return rep('abcd');if(u.indexOf('/contents/index.html')>-1)return rep({sha:'" + GH + "'});if(u.indexOf('/commits/main')>-1)return rep({sha:'0123456789abcdef0123456789abcdef01234567'});"]];
    for (const [nom,etat,regles] of cas) {
      const t = afficher({pronos:up.j,history:hist.j,contexte:ctx.j,etat},"if(u.indexOf('/api/pronos/etat')>-1)return rep(D.etat);" + regles,"TAB='aide';render();verifierProd()");
      if (!t) { NONFAIT.push("Affichage réel de l'État de production (" + nom + ") : le navigateur n'a rien renvoyé"); continue; }
      const bloc = (t.match(/État de production.*?Vérifié à/) || [""])[0];
      if (nom === "indisponible") verif("Site, État de production : sans source, chaque information est « indisponible » (site, version, code)",/Site indisponible/.test(bloc) && /Relais : version Cloudflare indisponible/.test(bloc) && /Relais : code indisponible \(le relais ne reçoit pas/.test(bloc),bloc.slice(0,300));
      if (nom === "identique") verif("Site, État de production : site et relais reconnus identiques à GitHub, version Cloudflare affichée",/Site identique à GitHub \(version f2ba8f8\)/.test(bloc) && /Relais : code identique au dernier envoi GitHub \(c0ffee1\)/.test(bloc) && /2a4edd44/.test(bloc),bloc.slice(0,300));
      if (nom === "différent") verif("Site, État de production : un écart avec GitHub est signalé « DIFFÉRENT »",/Site DIFFÉRENT de GitHub/.test(bloc) && /Relais : code DIFFÉRENT du dernier envoi GitHub \(en ligne c0ffee1, GitHub 0123456\)/.test(bloc),bloc.slice(0,300));
      if (nom === "identique") verif("Site, État de production : dernier passage, collecte, audit et crédits affichés avec leur source",/Dernier passage du relais il y a .* sans erreur/.test(bloc) && /Dernière collecte des cotes il y a/.test(bloc) && /Audit de l’historique aucune anomalie/.test(bloc) && /Crédits The Odds API restants \d+ \(relevé du/.test(bloc) && (bloc.match(/Source :/g) || []).length === 7,bloc.slice(0,400));
      verif("Site, État de production (" + nom + ") : aucune valeur « undefined » ou « NaN »",bloc.length > 0 && !/undefined|NaN/.test(bloc));
    }
  }
} else KO.push("Site introuvable (" + SITE + ") : vérifications du site non faites");

// option : node tests/lancer.mjs --export DOSSIER → réponses du relais simulé (pour afficher le site sur les matchs témoins)
{ const i = process.argv.indexOf("--export"); if (i > -1) { const D = process.argv[i + 1];
    writeFileSync(join(D,"pronos.json"),JSON.stringify(up.j)); writeFileSync(join(D,"contexte.json"),JSON.stringify(ctx.j)); writeFileSync(join(D,"history.json"),JSON.stringify(hist.j)); writeFileSync(join(D,"etat.json"),JSON.stringify(Object.assign({},ETAT,{relais:Object.assign({},ETAT.relais,{version:{id:"2a4edd44-0000-4000-8000-000000000000",tag:null,date:"2026-12-15T10:20:00.000Z"},commit:null})}))); } }

/* =========================================================================
   5 bis. COMPTEUR DE CRÉDITS après une collecte de COUPE (clé « credits », partagée avec le moteur Value)
   Base et réseau isolés : chaque cas part d'un compteur connu et d'une réponse The Odds API choisie.
   ========================================================================= */
{ const analyseCote = vm.runInNewContext(morceaux.FR + "\n" + morceaux.analyse + "\nanalyse;",{}), fetchScenario = globalThis.fetch;
  const ko = new Date(H.t + 30*3600e3).toISOString(), lu = new Date(H.t - 5*60e3).toISOString();
  const cote = (key,title,o) => ({key,title,last_update:lu,markets:[{key:"h2h",last_update:lu,outcomes:[{name:"Real Madrid",price:o[0]},{name:"Draw",price:o[1]},{name:"Talavera",price:o[2]}]}]});
  const evt = {id:"cdr-test",sport_key:"soccer_spain_copa_del_rey",commence_time:ko,home_team:"Real Madrid",away_team:"Talavera",bookmakers:[cote("pinnacle","Pinnacle",[1.1,10,23]),cote("betclic_fr","Betclic",[1.08,9,20]),cote("winamax_fr","Winamax",[1.09,9.5,21]),cote("unibet_fr","Unibet",[1.08,9,19])]};
  const D2 = {LG:[],HORIZON:72*3600e3,nsim:() => 0,analyseCote,BK:"pinnacle,betclic_fr,winamax_fr,unibet_fr,netbet_fr,pmu_fr"};
  // entete : valeur de x-requests-remaining (undefined = en-tête absent) ; renvoie {res, credits après, nombre d'appels /odds}
  const collecter = async (avant,entete,{manuel=false,code="XCDR",decalage=0}={}) => {
    const K = fauxKV(), e = {FOOT:K,ODDS_KEY:"cle"}; let appelsOdds = 0;
    if (avant !== undefined) await K.put("credits",typeof avant === "string" ? avant : JSON.stringify(avant));
    globalThis.fetch = async u => { const url = new URL(String(u)), p = url.pathname;
      if (p === "/v4/sports") return new Response(JSON.stringify([{key:"soccer_spain_copa_del_rey",title:"Copa del Rey",active:true},{key:"soccer_france_coupe_de_france",title:"Coupe de France",active:true}]));
      if (/\/events$/.test(p)) return new Response(JSON.stringify([{id:evt.id,commence_time:ko,home_team:evt.home_team,away_team:evt.away_team}]));
      if (/\/odds\/?$/.test(p)) { appelsOdds++; return new Response(JSON.stringify([evt]),{headers:entete === undefined ? {} : {"x-requests-remaining":entete}}); }
      throw new Error("appel non prévu " + p); };
    try { H.t += decalage; const res = await PS.collecterCoupe(e,D2,code,H.t,manuel); return {res,apres:K.M.has("credits") ? K.M.get("credits").v : null,appelsOdds,K}; }
    finally { H.t -= decalage; globalThis.fetch = fetchScenario; }
  };
  const lire = x => { try { return JSON.parse(x); } catch(e) { return null; } };
  const ancien = {rem:300,t:H.t - 2*3600e3}, ancienTxt = JSON.stringify(ancien), C = [];
  let r = await collecter(ancien,"287"); C.push(["en-tête valide",r.apres]);
  verif("Crédits (coupe) : en-tête valide → compteur mis à jour avec la valeur renvoyée et l'heure de la réponse",(lire(r.apres) || {}).rem === 287 && (lire(r.apres) || {}).t === H.t && r.appelsOdds === 1,r.apres);
  for (const [nom,ent] of [["en-tête absent",undefined],["en-tête vide",""],["texte","abc"],["négatif","-5"],["notation scientifique","1e3"],["infini","Infinity"],["avec unité","287 crédits"]]) {
    r = await collecter(ancien,ent); C.push([nom,r.apres]);
    verif("Crédits (coupe) : " + nom + " → compteur valide conservé à l'identique",r.apres === ancienTxt,r.apres);
  }
  r = await collecter({rem:300,t:H.t + 60e3},"280"); C.push(["lecture plus ancienne que le compteur",r.apres]);
  verif("Crédits (coupe) : lecture plus ancienne que le compteur enregistré → ignorée",(lire(r.apres) || {}).rem === 300);
  r = await collecter({rem:300,t:H.t - 10*60e3},"310"); C.push(["hausse 10 min après",r.apres]);
  verif("Crédits (coupe) : hausse dans l'heure (lecture périmée) → la valeur la plus basse est gardée, jamais de remontée",(lire(r.apres) || {}).rem === 300);
  r = await collecter({rem:120,t:H.t - 3*864e5},"500"); C.push(["renouvellement du forfait",r.apres]);
  verif("Crédits (coupe) : hausse plus d'une heure après (renouvellement du forfait) → acceptée",(lire(r.apres) || {}).rem === 500);
  r = await collecter('{"rem":null,"t":5}',"250"); C.push(["compteur enregistré illisible",r.apres]);
  verif("Crédits (coupe) : compteur enregistré illisible → remplacé par une lecture valide",(lire(r.apres) || {}).rem === 250);
  r = await collecter(undefined,"420"); C.push(["aucun compteur",r.apres]);
  verif("Crédits (coupe) : aucun compteur enregistré → créé avec la lecture valide",(lire(r.apres) || {}).rem === 420);
  // seuils de sécurité, avec le compteur ACTUALISÉ
  r = await collecter({rem:99,t:H.t - 3600e3},"95");
  verif("Seuil coupe automatique : 99 crédits → aucun relevé payant",r.res.saute === "crédits" && r.appelsOdds === 0,JSON.stringify(r.res));
  r = await collecter({rem:100,t:H.t - 3600e3},"96");
  verif("Seuil coupe automatique : 100 crédits → relevé fait",r.res.events === 1 && r.appelsOdds === 1);
  { const K = r.K, e = {FOOT:K,ODDS_KEY:"cle"}; let n = 0;
    globalThis.fetch = async u => { const p = new URL(String(u)).pathname; if (/\/odds\/?$/.test(p)) n++; return new Response(p === "/v4/sports" ? JSON.stringify([{key:"soccer_france_coupe_de_france",title:"Coupe de France",active:true}]) : "[]"); };
    try { const r2 = await PS.collecterCoupe(e,D2,"XCDF",H.t + 60e3,false); verif("Seuil coupe automatique : le compteur actualisé (96) bloque la coupe suivante",r2.saute === "crédits" && r2.rem === 96 && n === 0,JSON.stringify(r2)); }
    finally { globalThis.fetch = fetchScenario; } }
  r = await collecter({rem:50,t:H.t - 3600e3},"49",{manuel:true});
  verif("Seuil collecte manuelle (coupe) : 50 crédits → relevé fait, compteur actualisé à 49",r.res.events === 1 && (lire(r.apres) || {}).rem === 49);
  r = await collecter({rem:49,t:H.t - 3600e3},"40",{manuel:true});
  verif("Seuil collecte manuelle (coupe) : 49 crédits → aucun relevé payant",r.res.saute === "crédits" && r.appelsOdds === 0);
  { const K = fauxKV(), e = Object.assign({},env,{FOOT:K}); await K.put("credits",JSON.stringify({rem:49,t:H.t}));
    const d = await W.fetch(new Request("https://relais.test/api/pronos/actualiser?etape=debut",{method:"POST",headers:{Origin:ORIGIN,"X-Token":env.PRONOS_TOKEN}}),e), j = await d.json();
    verif("Seuil bouton « Collecter les cotes » : 49 crédits dans le compteur → refusé",j.refus === "credits" && j.rem === 49,JSON.stringify(j)); }
  // moteur Value : il lit la même clé, au même format ; son garde-fou réagit au compteur actualisé par une coupe
  { const K = fauxKV(), e = Object.assign({},env,{FOOT:K}); await K.put("credits",JSON.stringify({rem:5,t:H.t}));
    const d = await W.fetch(new Request("https://relais.test/api/run?task=analyse&code=FL1",{method:"POST",headers:{Origin:ORIGIN,"X-Token":env.APP_TOKEN}}),e), j = await d.json();
    verif("Moteur Value : son garde-fou lit le même compteur (5 crédits → analyse refusée, comportement d'origine)",d.status === 500 && /presque épuisés \(5 restants\)/.test(j.error || ""),JSON.stringify(j)); }
  verif("Crédits : seul pronos-store.js (fonction majCredits) peut écrire « credits » côté Pronos IA",(readFileSync(join(RACINE,"pronos-store.js"),"utf8").match(/put\("credits"/g) || []).length === 1);
  PHOTO.compteur_credits_coupes = C.map(([n,v]) => [n,v && JSON.parse(v)]);
}

/* =========================================================================
   6. RÉSEAU ET CRÉDITS
   ========================================================================= */
PHOTO.reseau = {credits_odds:NET.credits,appels:NET.appels.reduce((o,x) => { o[x] = (o[x] || 0) + 1; return o; },{})};
verif("Réseau : aucun appel non prévu (aucun accès réel à Internet)",!NET.imprevus.length,NET.imprevus.slice(0,5).join(" | "));
verif("Crédits : seuls des appels « cotes 1N2 » consomment des crédits",Object.keys(PHOTO.reseau.appels).filter(k => /\/odds/.test(k)).every(k => /^api\.the-odds-api\.com\/v4\/sports\/[^/]+\/odds\/$/.test(k)));

/* =========================================================================
   7. COMPARAISON AVEC LA PHOTO DE RÉFÉRENCE
   ========================================================================= */
const photo = normaliser(PHOTO);
let diffs = [];
if (MAJ || !existsSync(REF)) {
  writeFileSync(REF,JSON.stringify(photo,null,1) + "\n");
  console.log(MAJ ? "Nouvelle photo de référence enregistrée." : "Aucune référence : photo de référence créée (tests/reference.json).");
} else {
  const ref = JSON.parse(readFileSync(REF,"utf8"));
  for (const s of [...new Set(Object.keys(ref).concat(Object.keys(photo)))]) {
    const d = differences(ref[s],photo[s],s);
    if (d.length) diffs.push([s,d]);
  }
  verif("Photo de référence : résultats identiques à la version validée",!diffs.length,diffs.map(d => d[0]).join(", "));
}

/* ---------- compte rendu ---------- */
console.log("\n=== Tests de régression Pronos IA / relais ===");
console.log(OK.length + " vérifications réussies, " + KO.length + " échec(s).");
if (KO.length) { console.log("\nÉCHECS :"); KO.forEach(x => console.log("  ✗ " + x)); }
if (NONFAIT.length) { console.log("\nNON VÉRIFIÉ (ni réussi, ni échoué) :"); NONFAIT.forEach(x => console.log("  ? " + x)); }
if (diffs.length) {
  console.log("\nCe qui a changé par rapport à la référence :");
  diffs.forEach(([s,d]) => { console.log("  • " + s + (s === "empreinte_moteur_value" ? "   ← LE MOTEUR VALUE A ÉTÉ MODIFIÉ" : "")); d.slice(0,8).forEach(x => console.log("      " + x.chemin + " : " + JSON.stringify(x.avant) + " → " + JSON.stringify(x.maintenant))); if (d.length > 8) console.log("      … (" + (d.length - 8) + " autres)"); });
}
if (process.argv.includes("--detail")) OK.forEach(x => console.log("  ✓ " + x));
process.exit(KO.length ? 1 : 0);
