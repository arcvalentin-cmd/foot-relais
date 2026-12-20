// TESTS — résultats de la Coupe de France via ESPN et rotation des coupes / dates (branche resultats-cdf-espn).
//     node tests/espn.mjs
// Hors ligne : aucun appel réseau réel (fetch remplacé), aucune écriture hors de la mémoire du test.
// Fixture réelle : tests/espn/scoreboard-2026-12-18-reel.json (réponse ESPN des 9 matchs du 18/12/2026, obtenue par Val dans Safari).
// Les cas FT / AET / PEN / 90+ / incohérents sont des VARIANTES de ces vrais événements, modifiées ici même, champ par champ (voir variante()).
import {readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {dirname, join} from "node:path";
import vm from "node:vm";
import {fauxKV} from "./outils.mjs";

const ICI = dirname(fileURLToPath(import.meta.url)), RACINE = join(ICI,"..");
const E = await import("../espn.js"), PS = await import("../pronos-store.js"), PR = await import("../pronos.js");
const REEL = JSON.parse(readFileSync(join(ICI,"espn","scoreboard-2026-12-18-reel.json"),"utf8"));

// nsim : la VRAIE fonction du relais, extraite de worker.js sans le modifier (mêmes lignes que celles empreintées par tests/lancer.mjs)
const W = readFileSync(join(RACINE,"worker.js"),"utf8");
const src = ["const STOP","function toks","function pm","function sim","function nsim"].map(d => W.split("\n").filter(l => l.startsWith(d))[0]).join("\n");
const ctx = {}; vm.createContext(ctx); vm.runInContext(src + "\nthis.nsim = nsim;",ctx); const nsim = ctx.nsim;

const OK = [], ECHECS = [];
const verif = (nom,cond,detail) => (cond ? OK : ECHECS).push(nom + (cond || !detail ? "" : " — " + detail));
const copie = x => JSON.parse(JSON.stringify(x));
const ev = id => copie(REEL.events.filter(e => e.id === id)[0]);
const variante = (id,f) => { const e = ev(id); f(e.competitions[0],e); return e; };
const but = (team,minute,value,o) => Object.assign({type:{id:"70",text:"Goal"},clock:{value,displayValue:minute},team:{id:team},scoreValue:1,scoringPlay:true,redCard:false,yellowCard:false,penaltyKick:false,ownGoal:false,shootout:false,athletesInvolved:[{id:"1",team:{id:team}}]},o || {});

/* ---------- 1. Les 9 matchs réels du 18 décembre ---------- */
const ATTENDU = {
  "401937565":{h:"Nice",a:"Toulouse",gh:3,ga:1,mode:"regulation",k:"H"},
  "401937562":{h:"Nimes",a:"AS Cannes",gh:1,ga:1,mode:"penalties",k:"D",tab:"8-7"},
  "401937597":{h:"Stade de Reims",a:"Rouen",gh:2,ga:2,mode:"penalties",k:"D",tab:"5-3"},
  "401937569":{h:"Bayonne",a:"Angers",gh:3,ga:0,mode:"regulation",k:"H"},
  "401937571":{h:"Clermont Foot",a:"Red Star FC 93",gh:6,ga:1,mode:"regulation",k:"H"},
  "401937581":{h:"Oberlauterbach",a:"Strasbourg",gh:0,ga:8,mode:"regulation",k:"A"},
  "401937579":{h:"Stade Bordelais",a:"Lorient",gh:1,ga:5,mode:"regulation",k:"A"},
  "401937593":{h:"Versailles 78",a:"Nantes",gh:3,ga:0,mode:"regulation",k:"H"},
  "401937563":{h:"Pontarlier",a:"Saint-Étienne",gh:1,ga:2,mode:"regulation",k:"A"}
};
const sb = E.lireScoreboardESPN(REEL);
verif("Réel 18/12 : 9 matchs lus, 9 acceptés, 0 refus",sb.ok && sb.acceptes.length === 9 && sb.refus.length === 0,JSON.stringify(sb.refus));
for (const x of sb.acceptes) {
  const a = ATTENDU[x.id];
  verif("Réel 18/12 : " + a.h + " – " + a.a + " → " + a.gh + "-" + a.ga + " (" + a.mode + ", 1N2 " + a.k + ")",
    a && x.h === a.h && x.a === a.a && x.gh === a.gh && x.ga === a.ga && x.mode === a.mode && PR.issue(x.gh,x.ga) === a.k && (x.tab || null) === (a.tab || null),JSON.stringify(x));
}
verif("Réel 18/12 : tirs au but jamais ajoutés au score (Nîmes–Cannes 1-1, Reims–Rouen 2-2)",
  sb.acceptes.filter(x => x.mode === "penalties").every(x => x.gh === x.ga && x.final === x.gh + "-" + x.ga));
verif("Réel 18/12 : but contre son camp (Versailles–Nantes, 64') compté pour le bénéficiaire",sb.acceptes.filter(x => x.id === "401937593")[0].gh === 3);
verif("Réel 18/12 : buts du temps additionnel comptés (Nice 90'+3', Clermont 90'+3', Clermont 45'+1')",
  sb.acceptes.filter(x => x.id === "401937565")[0].gh === 3 && sb.acceptes.filter(x => x.id === "401937571")[0].gh === 6);
verif("Réel 18/12 : penalty pendant le match (Strasbourg 19') compté, ce n'est pas un tir au but",sb.acceptes.filter(x => x.id === "401937581")[0].ga === 8);

/* ---------- 2. Minutes et périodes ---------- */
const P = (d,v) => E.periodeBut({displayValue:d,value:v});
verif("Minute : 41' → temps réglementaire",P("41'",2447) === "reg");
verif("Minute : 45'+1' → temps réglementaire (temps additionnel de la 1re mi-temps)",P("45'+1'",2700) === "reg");
verif("Minute : 90'+7' → temps réglementaire (temps additionnel)",P("90'+7'",5400) === "reg");
verif("Minute : 91' → prolongation",P("91'",5460) === "ap");
verif("Minute : 105'+2' → prolongation",P("105'+2'",6300) === "ap");
verif("Minute : 120'+1' → prolongation",P("120'+1'",7200) === "ap");
verif("Minute : 95' affichée mais horloge à 90 min → incohérent",P("95'",5400) === null);
verif("Minute : 88' affichée mais horloge en prolongation → incohérent",P("88'",5600) === null);
verif("Minute : 60'+2' (temps additionnel impossible) → incohérent",P("60'+2'",3600) === null);
verif("Minute : 121' → incohérent",P("121'",7260) === null);
verif("Minute : format inconnu → incohérent",P("HT",2700) === null && E.periodeBut(null) === null && E.periodeBut({displayValue:"10'"}) === null);

/* ---------- 3. Variantes FT / AET / PEN / incohérentes ---------- */
const lit = e => E.lireMatchESPN(e);
const refuse = (nom,e,motif) => { const r = lit(e); verif(nom + " → refusé" + (motif ? " (" + motif + ")" : ""),r.ok === false && (!motif || r.raison.indexOf(motif) >= 0),JSON.stringify(r)); };

// FT
verif("FT : Nice–Toulouse réel accepté",lit(ev("401937565")).ok === true);
refuse("FT : score modifié 4-1 sans but correspondant",variante("401937565",c => { c.competitors[0].score = "4"; }),"recomptage");
refuse("FT : but supplémentaire listé (5 buts pour un 3-1)",variante("401937565",c => { c.details.push(but("2502","80'",4800)); }),"recomptage");
refuse("FT : but en prolongation pour un match fini en temps réglementaire",variante("401937565",c => { c.details.push(but("2502","100'",6000)); c.competitors[0].score = "4"; }),"prolongation");
refuse("FT : tirs au but présents pour un match fini en temps réglementaire",variante("401937565",c => { c.competitors[0].shootoutScore = 4; c.competitors[1].shootoutScore = 3; }),"tirs au but");
refuse("FT : période finale 4",variante("401937565",c => { c.status.period = 4; }),"période");
refuse("FT : but annulé listé (« Goal - Disallowed »)",variante("401937565",c => { c.details.push(Object.assign(but("179","80'",4800),{type:{id:"999",text:"Goal - Disallowed"},scoringPlay:false})); }),"annulé");
refuse("FT : but contre son camp où le joueur est de l'équipe créditée (ambigu)",variante("401937593",c => { const og = c.details.filter(d => d.ownGoal)[0]; og.athletesInvolved[0].team.id = "10675"; }),"contre son camp");
refuse("FT : but attribué à une équipe inconnue",variante("401937565",c => { c.details[0].team.id = "999999"; }),"inconnue");
refuse("FT : valeur de but 2",variante("401937565",c => { c.details[0].scoreValue = 2; }),"valeur");
refuse("FT : indicateur tirs au but absent sur un but",variante("401937565",c => { delete c.details[0].shootout; }),"indicateur");
refuse("FT : liste des événements absente",variante("401937565",c => { delete c.details; }),"événements");
refuse("FT : score non numérique",variante("401937565",c => { c.competitors[0].score = "3 (a.p.)"; }),"score");
refuse("FT : domicile / extérieur ambigu",variante("401937565",c => { c.competitors[1].homeAway = "home"; }),"ambigu");
refuse("FT : format réglementaire de 3 périodes",variante("401937565",c => { c.format.regulation.periods = 3; }),"format");
// 90+
verif("90+ : but à 90'+5' (horloge 5400) compté dans le temps réglementaire",
  lit(variante("401937565",c => { c.details.push(but("179","90'+5'",5400)); c.competitors[1].score = "2"; })).ga === 2);
// statuts non retenus / non terminés
for (const [nom,s] of [["abandonné","STATUS_ABANDONED"],["reporté","STATUS_POSTPONED"],["annulé","STATUS_CANCELED"],["suspendu","STATUS_SUSPENDED"],["en cours","STATUS_SECOND_HALF"],["programmé","STATUS_SCHEDULED"],["statut générique « final »","STATUS_FINAL"],["après prolongation, nom approximatif","STATUS_FINAL_ET"]])
  refuse("Statut " + nom,variante("401937565",c => { c.status.type.name = s; }),"statut non retenu");
refuse("FT : completed = false",variante("401937565",c => { c.status.type.completed = false; }),"non terminé");
refuse("FT : state = in",variante("401937565",c => { c.status.type.state = "in"; }),"non terminé");
// PEN
verif("PEN : Nîmes–Cannes réel accepté, 1N2 nul",(r => r.ok && PR.issue(r.gh,r.ga) === "D")(lit(ev("401937562"))));
refuse("PEN : score de la séance absent",variante("401937562",c => { delete c.competitors[0].shootoutScore; }),"tirs au but");
refuse("PEN : score de la séance nul (8-8)",variante("401937562",c => { c.competitors[1].shootoutScore = 8; }),"tirs au but");
refuse("PEN : tirs listés différents du score de la séance",variante("401937562",c => { c.competitors[0].shootoutScore = 9; }),"listés");
refuse("PEN : pas d'égalité à 90 minutes (2-1 puis tirs au but)",variante("401937562",c => { c.details.push(but("7730","80'",4800)); c.competitors[0].score = "2"; }),"égalité");
verif("PEN avec prolongation : 1-1 à 90 min, 2-2 après prolongation, tirs au but → score 90 min 1-1, nul",
  (r => r.ok && r.gh === 1 && r.ga === 1 && r.final === "2-2" && PR.issue(r.gh,r.ga) === "D")(lit(variante("401937562",c => { c.details.push(but("7730","100'",6000),but("21306","115'",6900)); c.competitors[0].score = "2"; c.competitors[1].score = "2"; }))));
refuse("PEN : but de prolongation non reflété dans le score",variante("401937562",c => { c.details.push(but("7730","100'",6000)); }),"recomptage");
// AET (variante construite : aucun exemple réel disponible au 20/12/2026)
const aet = variante("401937565",c => {
  c.status.type.name = "STATUS_FINAL_AET"; c.status.type.description = "Final Score - After Extra Time"; c.status.period = 4;
  c.details = [but("2502","41'",2447),but("179","69'",4106),but("2502","104'",6240)]; c.competitors[0].score = "2"; c.competitors[1].score = "1";
});
verif("AET : 1-1 à 90 min, 2-1 après prolongation → score 90 min 1-1, 1N2 nul",(r => r.ok && r.gh === 1 && r.ga === 1 && r.final === "2-1" && r.mode === "extra_time" && PR.issue(r.gh,r.ga) === "D")(lit(aet)),JSON.stringify(lit(aet)));
refuse("AET : pas d'égalité à 90 min",variante("401937565",c => { c.status.type.name = "STATUS_FINAL_AET"; c.details.push(but("2502","100'",6000)); c.competitors[0].score = "4"; }),"égalité");
refuse("AET : égalité après prolongation sans tirs au but",(() => { const e = copie(aet); e.competitions[0].competitors[0].score = "1"; e.competitions[0].details.pop(); return e; })(),"égalité");
refuse("AET : tirs au but présents",(() => { const e = copie(aet); e.competitions[0].competitors[0].shootoutScore = 4; e.competitions[0].competitors[1].shootoutScore = 3; return e; })(),"tirs au but");
refuse("Réponse illisible",null,"illisible");
verif("Scoreboard illisible → rien d'accepté",E.lireScoreboardESPN({}).acceptes.length === 0 && E.lireScoreboardESPN(null).ok === false);

/* ---------- 4. Rapprochement des équipes (vraie fonction nsim du relais) ---------- */
// Noms The Odds API vus dans Pronos IA pour ces matchs (captures du 18-20/12) et noms plausibles pour les autres.
const KO = "2026-12-18T17:00:00Z", KO2 = "2026-12-18T19:45:00Z";
const R = (h,a,ko) => E.rapprocherESPN({h,a,ko},sb.acceptes,nsim,new Set());
const RAP = [["Nice","Toulouse",KO,"401937565"],["Stade de Reims","FC Rouen",KO,"401937597"],["Nîmes Olympique","Cannes",KO,"401937562"],
  ["Clermont Foot","Red Star",KO2,"401937571"],["Bayonne","Angers",KO2,"401937569"],["Versailles","Nantes",KO2,"401937593"],
  ["Pontarlier","Saint Etienne","2026-12-18T20:00:00Z","401937563"],["Stade Bordelais","Lorient",KO2,"401937579"],["Oberlauterbach","Strasbourg",KO2,"401937581"],
  ["Nimes","AS Cannes",KO,"401937562"],["Reims","Rouen",KO,"401937597"],["Clermont","Red Star FC 93",KO2,"401937571"]];
for (const [h,a,ko,id] of RAP) { const x = R(h,a,ko); verif("Rapprochement : « " + h + " – " + a + " » → ESPN " + id,x && x.id === id,x ? x.h + " – " + x.a : "aucun"); }
verif("Rapprochement : domicile/extérieur inversés (« Toulouse – Nice ») → aucun",R("Toulouse","Nice",KO) === null);
verif("Rapprochement : coup d'envoi à plus de 36 h → aucun",R("Nice","Toulouse","2026-12-20T12:00:00Z") === null);
verif("Rapprochement : une seule équipe reconnue (« Nice – Lyon ») → aucun",R("Nice","Lyon",KO) === null);
verif("Rapprochement : équipe absente du programme (« Lens – Le Mans ») → aucun",R("Lens","Le Mans",KO) === null);
verif("Rapprochement : un match ESPN déjà attribué n'est pas réattribué",E.rapprocherESPN({h:"Nice",a:"Toulouse",ko:KO},sb.acceptes,nsim,new Set(["401937565"])) === null);
const dbl = sb.acceptes.concat([Object.assign({},sb.acceptes.filter(x => x.id === "401937565")[0],{id:"double"})]);
verif("Rapprochement : deux candidats ESPN identiques (doublon) → aucun (ambigu)",E.rapprocherESPN({h:"Nice",a:"Toulouse",ko:KO},dbl,nsim,new Set()) === null);

/* ---------- 5. Dates interrogées ---------- */
verif("Dates ESPN : 18/12 18:00 Paris → 20261218",JSON.stringify(E.joursESPN("2026-12-18T17:00:00Z")) === '["20261218"]');
verif("Dates ESPN : 19/12 01:30 Paris → 20261218 (New York) et 20261219 (Paris)",JSON.stringify(E.joursESPN("2026-12-19T00:30:00Z")) === '["20261218","20261219"]');
verif("Dates ESPN : date illisible → aucune",E.joursESPN("x").length === 0);

/* ---------- 6. Rotation des coupes et des dates, budget ---------- */
const H0 = Date.parse("2026-12-20T00:00:00Z");
const J = n => Array.from({length:n},(_,i) => "2026-12-" + String(10 + i).padStart(2,"0"));
function couverture(jpc,heures){                       // pour chaque (coupe, date) : heures où elle est interrogée ; et contrôle par passage
  const vus = new Map(), parPasse = [];
  Object.keys(jpc).forEach(c => [...new Set(jpc[c])].forEach(d => vus.set(c + "|" + d,[])));
  for (let h = 0; h < heures; h++) { const L = PS.choisirLots(jpc,H0 + h*3600e3); parPasse.push({lots:L.length,dates:L.reduce((a,l) => a + l.jours.length,0)}); L.forEach(l => l.jours.forEach(d => vus.get(l.code + "|" + d).push(h))); }
  const ecart = [...vus.values()].map(l => l.length < 2 ? 999 : Math.max(l[0] + 1,...l.slice(1).map((x,i) => x - l[i]))).reduce((a,b) => Math.max(a,b),0);
  return {ecart, maxLots:Math.max(...parPasse.map(x => x.lots)), maxDates:Math.max(...parPasse.map(x => x.dates))};
}
for (const [nom,jpc] of [
  ["2 coupes, 2 dates chacune",{XCDF:J(2),XCDR:J(2)}],
  ["5 coupes, 2 dates chacune",{XCDF:J(2),XCDR:J(2),XEFL:J(2),XCIT:J(2),XDFB:J(2)}],
  ["5 coupes, 8 dates chacune (7 jours en attente)",{XCDF:J(8),XCDR:J(8),XEFL:J(8),XCIT:J(8),XDFB:J(8)}],
  ["Coupe de France seule, 6 dates",{XCDF:J(6)}],
  ["3 coupes, 1, 5 et 9 dates",{XCDF:J(1),XCDR:J(5),XEFL:J(9)}]]) {
  const nLots = Object.values(jpc).reduce((a,l) => a + Math.ceil(new Set(l).size / 4),0), borne = Math.ceil(nLots / 2);
  const r = couverture(jpc,72);
  verif("Rotation : " + nom + " → chaque coupe et chaque date interrogée au moins toutes les " + r.ecart + " h (borne ⌈" + nLots + "/2⌉ = " + borne + " h)",r.ecart <= borne);
  verif("Rotation : " + nom + " → au plus 2 lots et 8 dates par passage (observé " + r.maxLots + " lots, " + r.maxDates + " dates)",r.maxLots <= 2 && r.maxDates <= PS.MAX_REQ_COUPES);
}
verif("Rotation : choix indépendant de l'ordre d'arrivée des matchs et des dates",
  JSON.stringify(PS.choisirLots({XEFL:J(3),XCDF:J(5).reverse(),XCDR:J(2)},H0)) === JSON.stringify(PS.choisirLots({XCDR:J(2).reverse(),XCDF:J(5),XEFL:J(3)},H0)));
verif("Rotation : dates triées chronologiquement dans chaque lot",PS.choisirLots({XCDF:J(3).reverse()},H0)[0].jours.join() === J(3).join());

/* ---------- 7. Bout en bout : resoudre() avec un faux KV — écriture unique, aucun écrasement, budget ---------- */
function envAvec(matchs){
  const KV = fauxKV();
  for (const m of matchs) KV.M.set("pr:1x2:" + m.id + ":v1",{v:"{}",meta:{v:1,m:"1x2",ver:1,id:m.id,t:Date.parse(m.ko) - 86400e3,ko:m.ko,lc:m.lc,lg:m.lc,h:m.h,a:m.a,pick:"H",p:[0.4,0.3,0.3],nv:"f",ref:1,o:2,bk:"betclic_fr",c:0}});
  return {FOOT:KV};
}
const appels = [];
globalThis.fetch = async u => { const url = new URL(u); appels.push(url.host + url.pathname + url.search);
  if (url.host === "site.api.espn.com") return new Response(JSON.stringify(url.searchParams.get("dates") === "20261218" ? REEL : {events:[]}),{status:200});
  if (url.host === "api.api-ninjas.com") return new Response("[]",{status:200});
  throw new Error("appel non prévu : " + url.href); };
const D = {nsim, fd:async () => ({matches:[]})};
const CDF = [{id:"cdf-nice-tou",lc:"XCDF",h:"Nice",a:"Toulouse",ko:KO},{id:"cdf-rei-rou",lc:"XCDF",h:"Stade de Reims",a:"FC Rouen",ko:KO},
  {id:"cdf-nim-can",lc:"XCDF",h:"Nîmes Olympique",a:"Cannes",ko:KO},{id:"cdf-cle-rs",lc:"XCDF",h:"Clermont Foot",a:"Red Star",ko:KO2}];
const T1 = Date.parse("2026-12-20T18:05:00Z");          // minute < 15 : passage horaire des coupes
{ const env = envAvec(CDF); appels.length = 0;
  const n = await PS.resoudre(env,D,T1);
  const res = id => env.FOOT.M.get("pres:" + id) && JSON.parse(env.FOOT.M.get("pres:" + id).v);
  verif("Bout en bout : 4 matchs de Coupe de France en attente → 4 résultats écrits",n === 4,String(n));
  verif("Bout en bout : Nice–Toulouse 3-1 (H, regulation, espn)",(r => r && r.score === "3-1" && r.k === "H" && r.src === "espn" && r.mode === "regulation")(res("cdf-nice-tou")));
  verif("Bout en bout : Reims–Rouen 2-2 aux tirs au but → D, tirs au but à part (5-3)",(r => r && r.score === "2-2" && r.k === "D" && r.tab === "5-3")(res("cdf-rei-rou")));
  verif("Bout en bout : Nîmes–Cannes 1-1 aux tirs au but → D (8-7 à part)",(r => r && r.score === "1-1" && r.k === "D" && r.tab === "8-7")(res("cdf-nim-can")));
  verif("Bout en bout : Clermont–Red Star 6-1 → H",(r => r && r.score === "6-1" && r.k === "H")(res("cdf-cle-rs")));
  verif("Bout en bout : Coupe de France → uniquement ESPN, aucun appel API Ninjas",appels.every(a => a.startsWith("site.api.espn.com/")),appels.join(" | "));
  verif("Bout en bout : 1 seule requête ESPN pour 4 matchs du même jour",appels.length === 1,appels.join(" | "));
  // aucun écrasement : un résultat déjà présent (même différent) n'est jamais réécrit
  const avant = env.FOOT.copie("pres:");
  const env2 = envAvec(CDF); env2.FOOT.M.set("pres:cdf-nice-tou",{v:JSON.stringify({gh:0,ga:0,k:"D",score:"0-0",t:1,src:"test"}),meta:null});
  const n2 = await PS.resoudre(env2,D,T1);
  verif("Aucun écrasement : un résultat déjà présent (0-0 fictif) reste à l'identique, les 3 autres sont écrits",n2 === 3 && JSON.parse(env2.FOOT.M.get("pres:cdf-nice-tou").v).score === "0-0",String(n2));
  const n3 = await PS.resoudre(env,D,T1 + 3600e3);
  verif("Aucun écrasement : second passage → 0 écriture de résultat, valeurs identiques",n3 === 0 && JSON.stringify(env.FOOT.copie("pres:")) === JSON.stringify(avant),String(n3));
  verif("Aucune clé KV nouvelle : seules pres:* et leurs traces plog:* (déjà existantes) sont écrites",env.FOOT.ecritures.every(k => /^(pres|plog):/.test(k)),env.FOOT.ecritures.join(" | "));
}
{ // budget : 5 coupes, beaucoup de dates → jamais plus de 8 requêtes par passage
  const M = []; let i = 0;
  for (const lc of ["XCDF","XCDR","XEFL","XCIT","XDFB"]) for (let j = 0; j < 6; j++) M.push({id:"b" + (i++),lc,h:"Equipe A" + j,a:"Equipe B" + j,ko:new Date(T1 - (1 + j) * 864e5).toISOString()});
  const envB = envAvec(M); envB.NINJAS_KEY = "test"; let maxi = 0;
  for (let h = 0; h < 10; h++) { appels.length = 0; await PS.resoudre(envB,D,Date.parse("2026-12-20T00:05:00Z") + h*3600e3); maxi = Math.max(maxi,appels.length); }
  verif("Budget : 5 coupes × 6 dates en attente → au plus " + PS.MAX_REQ_COUPES + " requêtes par passage (max observé " + maxi + ")",maxi <= PS.MAX_REQ_COUPES);
  appels.length = 0; await PS.resoudre(envB,D,Date.parse("2026-12-20T00:20:00Z"));
  verif("Budget : hors passage horaire (minute ≥ 15) → aucune requête de coupe",appels.length === 0,appels.join(" | "));
}
{ // ESPN en panne ou réponse invalide → rien n'est écrit
  for (const [nom,rep] of [["erreur 500",new Response("x",{status:500})],["JSON invalide",new Response("{",{status:200})],["format inattendu",new Response(JSON.stringify({foo:1}),{status:200})]]) {
    const env = envAvec(CDF); globalThis.fetch = async () => rep.clone();
    const n = await PS.resoudre(env,D,T1);
    verif("Panne ESPN (" + nom + ") → aucun résultat écrit, aucune erreur",n === 0 && env.FOOT.copie("pres:") && Object.keys(env.FOOT.copie("pres:")).length === 0);
  }
}

console.log("\n=== Tests ESPN / rotation des coupes ===");
console.log(OK.length + " vérifications réussies, " + ECHECS.length + " échec(s).");
if (process.argv.includes("--detail")) OK.forEach(x => console.log("  ✓ " + x));
if (ECHECS.length) { console.log("\nÉCHECS :"); ECHECS.forEach(x => console.log("  ✗ " + x)); process.exit(1); }
