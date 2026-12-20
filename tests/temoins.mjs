// Matchs « témoins » FICTIFS (équipes réelles, cotes et scores inventés) : ils ne servent qu'aux tests.
// Chaque match couvre un cas précis ; les horodatages des cotes sont relatifs à l'heure de la collecte simulée.
import {H} from "./outils.mjs";

export const T0 = Date.parse("2026-12-15T09:00:00Z");       // mardi 15 décembre 2026, 10 h à Paris
const h = x => new Date(T0 + x*3600e3).toISOString();
const FRN = {betclic_fr:"Betclic",winamax_fr:"Winamax",unibet_fr:"Unibet",netbet_fr:"NetBet",pmu_fr:"PMU"};

// b(clé, [1, N, 2], âge en minutes) ; opts : {sansMarche:true} = horodatage du marché absent, {aucun:true} = aucun horodatage, {sansNul:true}
const b = (key,o,age,opts) => ({key,o,age,opts:opts || {}});
const P = (o,age) => b("pinnacle",o,age == null ? 6 : age);

/* ---------- Ligue 1 : un match = un cas ---------- */
export const L1 = [
  {id:"fl1-psg-nan", ko:h(10), dom:"Paris Saint Germain", ext:"Nantes", cas:"grand favori, 5 bookmakers, cotes fraîches → fiabilité élevée attendue",
   bk:[P([1.30,6.20,10.5]),b("betclic_fr",[1.27,5.6,9.0],12),b("winamax_fr",[1.28,5.7,9.5],9),b("unibet_fr",[1.26,5.5,9.2],15),b("netbet_fr",[1.27,5.4,9.0],20),b("pmu_fr",[1.25,5.5,8.8],18,{sansMarche:true})],
   score:[3,0]},
  {id:"fl1-om-ol", ko:h(11), dom:"Marseille", ext:"Lyon", cas:"match serré → plafonné à « faible »",
   bk:[P([2.45,3.40,2.95]),b("betclic_fr",[2.35,3.25,2.85],10),b("winamax_fr",[2.40,3.20,2.80],10),b("unibet_fr",[2.38,3.30,2.82],11),b("pmu_fr",[2.33,3.25,2.85],14)],
   score:[1,1]},
  {id:"fl1-asm-losc", ko:h(26), dom:"AS Monaco", ext:"Lille", cas:"un bookmaker en désaccord → pénalité de dispersion",
   bk:[P([1.95,3.60,4.00]),b("betclic_fr",[1.85,3.50,3.90],8),b("winamax_fr",[1.88,3.45,3.85],9),b("unibet_fr",[2.30,3.20,3.10],10),b("netbet_fr",[1.86,3.40,3.90],12)],
   score:[0,2]},
  {id:"fl1-ren-nic", ko:h(27), dom:"Rennes", ext:"Nice", cas:"seulement 2 bookmakers français → pénalité",
   bk:[P([1.75,3.80,4.80]),b("betclic_fr",[1.70,3.60,4.50],7),b("pmu_fr",[1.68,3.65,4.60],9)],
   score:[2,1]},
  {id:"fl1-lens-bre", ko:h(30), dom:"RC Lens", ext:"Brest", cas:"pas de Pinnacle → référence = moyenne française, pénalité ; moteur Value : refus",
   bk:[b("betclic_fr",[1.70,3.70,5.00],8),b("winamax_fr",[1.72,3.60,4.90],8),b("unibet_fr",[1.69,3.75,5.10],9),b("netbet_fr",[1.71,3.65,4.95],10)],
   score:[1,0]},
  {id:"fl1-nic-lens", ko:h(34), dom:"Nice", ext:"RC Lens", cas:"VALUE : Winamax au-dessus de la cote juste Pinnacle, cotes fraîches → proposition du moteur Value",
   bk:[P([2.10,3.40,3.70],8),b("betclic_fr",[2.05,3.30,3.50],10),b("winamax_fr",[2.30,3.20,3.30],10),b("unibet_fr",[2.02,3.35,3.55],12),b("netbet_fr",[2.04,3.30,3.45],12)],
   score:[0,0]},
  {id:"fl1-losc-ren", ko:h(36), dom:"Lille", ext:"Rennes", cas:"value réelle mais cote NetBet vieille de 5 h → refus pour fraîcheur",
   bk:[P([2.00,3.50,3.90],7),b("betclic_fr",[1.95,3.40,3.70],9),b("winamax_fr",[1.96,3.35,3.75],9),b("netbet_fr",[2.20,3.20,3.40],300),b("pmu_fr",[1.94,3.40,3.70],11,{aucun:true})],
   score:[2,2]},
  {id:"fl1-bre-asm", ko:h(40), dom:"Brest", ext:"AS Monaco", cas:"un bookmaker sans la cote du nul → ce bookmaker est ignoré",
   bk:[P([2.90,3.10,2.60]),b("betclic_fr",[2.80,3.00,2.50],9),b("winamax_fr",[2.85,2.95,2.48],9),b("unibet_fr",[2.75,3.0,2.55],9,{sansNul:true}),b("netbet_fr",[2.78,3.02,2.50],10),b("pmu_fr",[2.80,2.98,2.52],10)],
   score:[1,3]},
  {id:"fl1-nan-om", ko:h(80), dom:"Nantes", ext:"Marseille", cas:"au-delà de 72 h → ignoré",
   bk:[P([3.40,3.40,2.15]),b("betclic_fr",[3.30,3.30,2.05],10),b("winamax_fr",[3.25,3.35,2.08],10),b("unibet_fr",[3.30,3.20,2.06],10)]},
  {id:"fl1-ol-psg", ko:h(-2), dom:"Lyon", ext:"Paris Saint Germain", cas:"déjà commencé → ignoré",
   bk:[P([4.10,3.90,1.85]),b("betclic_fr",[3.90,3.80,1.80],10),b("winamax_fr",[4.00,3.70,1.82],10),b("unibet_fr",[3.95,3.75,1.81],10)]},
  {id:"fl1-nic-losc", ko:h(0.33), dom:"Nice", ext:"Lille", cas:"coup d'envoi dans 20 min → affiché mais jamais enregistré (moins de 30 min)",
   bk:[P([2.60,3.30,2.80]),b("betclic_fr",[2.50,3.20,2.70],5),b("winamax_fr",[2.52,3.15,2.72],5),b("unibet_fr",[2.48,3.20,2.70],5)],
   score:[2,0]},
  {id:"fl1-pin-seul", ko:h(30), dom:"Lyon", ext:"Lille", cas:"aucun bookmaker français → aucune analyse",
   bk:[P([2.30,3.40,3.10])]}
];

/* ---------- Coupes ---------- */
export const COUPES_T = {
  soccer_france_coupe_de_france: [
    {id:"cdf-psg-lemans", ko:h(50), dom:"Paris Saint Germain", ext:"Le Mans", cas:"coupe : équipe de L1 contre équipe de division inférieure (sans forme connue)",
     bk:[P([1.18,7.50,15.0]),b("betclic_fr",[1.15,7.0,13.0],10),b("winamax_fr",[1.16,6.8,13.5],10),b("unibet_fr",[1.15,7.0,12.5],10),b("pmu_fr",[1.14,7.0,13.0],10)],
     nj:{status:"final",decided_in:"penalties",home_score:1,away_score:1,period_scores:{home:[1,0,0,0],away:[0,1,0,0]},penalty_scores:{home:4,away:3}},
     // depuis le 20/12/2026, la Coupe de France est résolue par ESPN : même match, même issue (1-1, tirs au but 4-3), au format ESPN réel
     espn:{statut:"STATUS_FINAL_PEN",periode:5,score:[1,1],tab:[4,3],buts:[["h","23'",1380],["a","61'",3660]]}},
    {id:"cdf-lens-aub", ko:h(52), dom:"RC Lens", ext:"Aubagne", cas:"coupe sans bookmaker français → listé « sans cotes », aucun pronostic",
     bk:[P([1.25,6.0,11.0])]}
  ],
  soccer_spain_copa_del_rey: [
    {id:"cdr-rm-tal", ko:h(30), dom:"Real Madrid", ext:"Talavera", cas:"coupe : résultat incohérent dans la source → rien n'est écrit, reste en attente",
     bk:[P([1.10,10.0,23.0]),b("betclic_fr",[1.08,9.0,20.0],10),b("winamax_fr",[1.09,9.5,21.0],10),b("unibet_fr",[1.08,9.0,19.0],10)],
     nj:{status:"final",decided_in:"regulation",home_score:3,away_score:1,period_scores:{home:[1,1],away:[0,1]}}}
  ],
  soccer_italy_coppa_italia: []
};
export const SPORTS = [
  {key:"soccer_france_ligue_one",title:"Ligue 1 - France",active:true},
  {key:"soccer_epl",title:"EPL",active:true},{key:"soccer_spain_la_liga",title:"La Liga - Spain",active:true},
  {key:"soccer_italy_serie_a",title:"Serie A - Italy",active:true},{key:"soccer_germany_bundesliga",title:"Bundesliga - Germany",active:true},
  {key:"soccer_uefa_champs_league",title:"UEFA Champions League",active:true},
  {key:"soccer_france_coupe_de_france",title:"Coupe de France",active:true},
  {key:"soccer_spain_copa_del_rey",title:"Copa del Rey - Spain",active:true},
  {key:"soccer_italy_coppa_italia",title:"Coppa Italia",active:true},
  {key:"soccer_england_efl_cup",title:"EFL Cup",active:false},
  {key:"basketball_nba",title:"NBA",active:true}
];
const NJ_LIGUE = {copadelrey:"soccer_spain_copa_del_rey",coupedefrance:"soccer_france_coupe_de_france",coppaitalia:"soccer_italy_coppa_italia",eflcup:null,dfbpokal:null};

/* ---------- football-data : 10 équipes, saison passée simulée (pour le modèle et le contexte) ---------- */
const EQ = [[1,"Paris Saint-Germain FC","PSG"],[2,"Olympique de Marseille","Marseille"],[3,"Olympique Lyonnais","Lyon"],[4,"AS Monaco FC","Monaco"],[5,"Lille OSC","Lille"],
  [6,"Stade Rennais FC 1901","Rennes"],[7,"OGC Nice","Nice"],[8,"Racing Club de Lens","RC Lens"],[9,"Stade Brestois 29","Brest"],[10,"FC Nantes","Nantes"]];
const FORCE = {1:1.9,2:1.35,3:1.25,4:1.3,5:1.2,6:1.05,7:1.1,8:1.15,9:0.95,10:0.8};
const team = i => { const e = EQ[i-1]; return {id:e[0],name:e[1],shortName:e[2],crest:"https://crests.test/" + e[0] + ".png"}; };
function historique(){
  let s = 7; const r = () => { s = (s*16807) % 2147483647; return s/2147483647; };
  const pois = l => { let k = 0, p = Math.exp(-l), c = p; const u = r(); while (u > c && k < 9) { k++; p *= l/k; c += p; } return k; };
  const out = []; let j = 0;
  for (let a = 1; a <= 10; a++) for (let c = 1; c <= 10; c++) { if (a === c) continue; j++;
    const t = T0 - (120 - j)*864e5/1.0 - 3*864e5;
    out.push({id:5000 + j,utcDate:new Date(t).toISOString(),status:"FINISHED",homeTeam:team(a),awayTeam:team(c),score:{fullTime:{home:pois(1.45*FORCE[a]/FORCE[c]),away:pois(1.1*FORCE[c]/FORCE[a])}}}); }
  return out;
}
const HIST = historique();
const IDN = {"Paris Saint Germain":1,"Marseille":2,"Lyon":3,"AS Monaco":4,"Lille":5,"Rennes":6,"Nice":7,"RC Lens":8,"Brest":9,"Nantes":10};

/* ---------- conversion au format The Odds API, au moment de l'appel ---------- */
function versOdds(m,sport){
  return {id:m.id,sport_key:sport,commence_time:m.ko,home_team:m.dom,away_team:m.ext,
    bookmakers:m.bk.map(x => {
      const lu = x.opts.aucun ? undefined : new Date(H.t - x.age*60e3).toISOString(), oc = [{name:m.dom,price:x.o[0]},{name:"Draw",price:x.o[1]},{name:m.ext,price:x.o[2]}];
      return {key:x.key,title:x.key === "pinnacle" ? "Pinnacle" : FRN[x.key],last_update:lu,
        markets:[{key:"h2h",last_update:x.opts.sansMarche || x.opts.aucun ? undefined : lu,outcomes:x.opts.sansNul ? oc.filter(o => o.name !== "Draw") : oc}]};
    })};
}
const EVTS = sport => sport === "soccer_france_ligue_one" ? L1 : (COUPES_T[sport] || (SPORTS.some(s => s.key === sport) ? [] : null));

/* ---------- routeur du faux réseau ---------- */
export function routeur(url,opts,J){
  const q = url.searchParams, p = url.pathname;
  if (url.host === "api.the-odds-api.com") {
    if (p === "/v4/sports") return {json:SPORTS};
    let m = /^\/v4\/sports\/([^/]+)\/events$/.exec(p);
    if (m) { const L = EVTS(m[1]); return L ? {json:L.map(e => ({id:e.id,sport_key:m[1],commence_time:e.ko,home_team:e.dom,away_team:e.ext}))} : {status:404,json:{message:"inconnu"}}; }
    m = /^\/v4\/sports\/([^/]+)\/odds\/?$/.exec(p);
    if (m) { const L = EVTS(m[1]); if (!L) return {status:404,json:{message:"inconnu"}};
      if (q.get("markets") !== "h2h") return null;           // tout autre marché = dépense non prévue
      J.credits++; return {json:L.map(e => versOdds(e,m[1])),headers:{"x-requests-remaining":String(500 - J.credits)}}; }
    return null;
  }
  if (url.host === "api.football-data.org") {
    const m = /^\/v4\/competitions\/([A-Z0-9]+)\/matches$/.exec(p); if (!m) return null;
    if (m[1] !== "FL1") return {json:{matches:[]}};
    if (q.get("season") === "2025") return {json:{matches:[]}};
    if (q.get("status") === "FINISHED" && !q.get("dateFrom")) return {json:{competition:{emblem:"https://crests.test/fl1.png"},matches:HIST}};
    if (q.get("dateFrom")) {
      const d1 = Date.parse(q.get("dateFrom")), d2 = Date.parse(q.get("dateTo")) + 864e5;
      const fin = L1.filter(e => e.score && Date.parse(e.ko) >= d1 && Date.parse(e.ko) < d2 && Date.parse(e.ko) + 2*3600e3 < H.t).map((e,i) => ({id:9000 + i,utcDate:e.ko,status:"FINISHED",homeTeam:team(IDN[e.dom]),awayTeam:team(IDN[e.ext]),score:{fullTime:{home:e.score[0],away:e.score[1]}}}));
      return {json:{matches:q.get("status") === "FINISHED" ? fin : fin}};
    }
    return {json:{matches:[]}};
  }
  if (url.host === "site.api.espn.com" && p === "/apis/site/v2/sports/soccer/fra.coupe_de_france/scoreboard") {
    const jour = q.get("dates"), L = COUPES_T.soccer_france_coupe_de_france || [];
    const ny = t => new Intl.DateTimeFormat("en-CA",{timeZone:"America/New_York",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(t)).replace(/-/g,"");
    return {json:{events:L.filter(e => e.espn && ny(e.ko) === jour && Date.parse(e.ko) + 3*3600e3 < H.t).map(e => {
      const X = e.espn, eq = s2 => s2 === "h" ? "t1" : "t2", tirs = [];
      for (let i = 0; i < X.tab[0] + X.tab[1]; i++) tirs.push({team:{id:i < X.tab[0] ? "t1" : "t2"},clock:{value:5500 + i,displayValue:"92'"},scoreValue:1,scoringPlay:true,shootout:true,ownGoal:false,type:{text:"Penalty - Scored"}});
      return {id:"espn-" + e.id,date:e.ko,competitions:[{id:"espn-" + e.id,date:e.ko,format:{regulation:{periods:2}},
        status:{period:X.periode,type:{name:X.statut,state:"post",completed:true}},
        competitors:[{id:"t1",homeAway:"home",score:String(X.score[0]),shootoutScore:X.tab[0],team:{displayName:e.dom}},{id:"t2",homeAway:"away",score:String(X.score[1]),shootoutScore:X.tab[1],team:{displayName:e.ext}}],
        details:X.buts.map(b2 => ({team:{id:eq(b2[0])},clock:{value:b2[2],displayValue:b2[1]},scoreValue:1,scoringPlay:true,shootout:false,ownGoal:false,type:{text:"Goal"}})).concat(tirs)}]};
    })}};
  }
  if (url.host === "api.api-ninjas.com" && p === "/v1/soccermatches") {
    const sport = NJ_LIGUE[q.get("league")]; const L = sport ? (COUPES_T[sport] || []) : [];
    const jour = q.get("date");
    return {json:L.filter(e => e.nj && e.ko.slice(0,10) === jour && Date.parse(e.ko) + 3*3600e3 < H.t)
      .map((e,i) => Object.assign({game_id:"nj-" + e.id,start_time:e.ko,home_team:{name:e.dom},away_team:{name:e.ext}},e.nj))};
  }
  return null;
}
