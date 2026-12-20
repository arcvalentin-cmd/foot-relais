/* ---------- Résultats de la Coupe de France via ESPN (source complémentaire, Coupe de France UNIQUEMENT) ----------
   Point d'accès public, sans clé, non officiel : site.api.espn.com/apis/site/v2/sports/soccer/fra.coupe_de_france/scoreboard?dates=AAAAMMJJ
   Règles métier (validées le 20/12/2026, à auditer avant déploiement) :
   1. Fin en temps réglementaire (STATUS_FULL_TIME) : score ESPN, accepté seulement si le recomptage des buts horodatés le confirme.
   2. Fin aux tirs au but (STATUS_FINAL_PEN) : résultat 1N2 = nul. Les tirs au but ne sont JAMAIS ajoutés au score du match.
   3. Fin après prolongation (STATUS_FINAL_AET) : résultat 1N2 = nul (égalité à 90 min exigée par le recomptage).
   4. Tout autre statut, ou toute donnée manquante, ambiguë ou incohérente : RIEN n'est renvoyé (le match reste « en attente »).
   Ce module ne fait aucun appel réseau et n'écrit rien : il lit une réponse déjà reçue et décide. */

export const ESPN_URL = "https://site.api.espn.com/apis/site/v2/sports/soccer/fra.coupe_de_france/scoreboard";
export const ESPN_STATUTS = {STATUS_FULL_TIME:"regulation", STATUS_FINAL_PEN:"penalties", STATUS_FINAL_AET:"extra_time"};
const FIN_90 = 5400, FIN_120 = 7200;                    // horloge ESPN en secondes : 90 min (temps additionnel compris, l'horloge reste à 5400) ; 120 min
const DOUTEUX = /disallow|annul|cancel|overturn|no goal|reversed|rescind/i;   // tout événement de ce type → refus (but annulé ou corrigé)

const entier = v => { if (typeof v === "number") return Number.isInteger(v) && v >= 0 ? v : null; if (typeof v === "string" && /^\d{1,3}$/.test(v.trim())) return Number(v.trim()); return null; };

/* Minute affichée : "41'" → {min:41, add:0} ; "90'+3'" → {min:90, add:3} ; "105'+1'" → {min:105, add:1}. Sinon null. */
export function minuteESPN(txt){
  const m = /^\s*(\d{1,3})'(?:\s*\+\s*(\d{1,2})')?\s*$/.exec(String(txt || ""));
  return m ? {min:Number(m[1]), add:m[2] ? Number(m[2]) : 0} : null;
}

/* Classe un but hors tirs au but : "reg" (temps réglementaire, temps additionnel compris), "ap" (prolongation) ou null (incohérent).
   Exige que la minute affichée ET l'horloge en secondes disent la même chose. */
export function periodeBut(clock){
  if (!clock || typeof clock.value !== "number" || !Number.isFinite(clock.value) || clock.value < 0) return null;
  const mn = minuteESPN(clock.displayValue); if (!mn) return null;
  const v = clock.value;
  if (mn.min <= 90 && v <= FIN_90) { if (mn.min < 90 && mn.add > 0 && mn.min !== 45) return null; return "reg"; }   // temps additionnel seulement après 45' ou 90'
  if (mn.min >= 91 && mn.min <= 120 && v > FIN_90 && v <= FIN_120) { if (mn.add > 0 && mn.min !== 105 && mn.min !== 120) return null; return "ap"; }
  return null;
}

/* Lit UN événement ESPN et décide. Renvoie {ok:true, ...} ou {ok:false, raison}. */
export function lireMatchESPN(ev){
  const non = raison => ({ok:false, raison, id:ev && ev.id ? String(ev.id) : null});
  if (!ev || typeof ev !== "object") return non("événement illisible");
  const c = Array.isArray(ev.competitions) && ev.competitions.length === 1 ? ev.competitions[0] : null;
  if (!c) return non("compétition absente ou multiple");
  const st = c.status && c.status.type;
  if (!st || typeof st.name !== "string") return non("statut absent");
  const mode = ESPN_STATUTS[st.name];
  if (!mode) return non("statut non retenu : " + st.name);
  if (st.completed !== true || st.state !== "post") return non("match non terminé selon ESPN");
  if (c.format && c.format.regulation && c.format.regulation.periods !== undefined && c.format.regulation.periods !== 2) return non("format réglementaire inattendu");
  if (!Array.isArray(c.competitors) || c.competitors.length !== 2) return non("équipes absentes");
  const dom = c.competitors.filter(x => x && x.homeAway === "home"), ext = c.competitors.filter(x => x && x.homeAway === "away");
  if (dom.length !== 1 || ext.length !== 1) return non("domicile / extérieur ambigu");
  const H = dom[0], A = ext[0];
  const idH = H.id != null ? String(H.id) : null, idA = A.id != null ? String(A.id) : null;
  if (!idH || !idA || idH === idA) return non("identifiants d'équipe absents");
  const nomH = H.team && (H.team.displayName || H.team.name), nomA = A.team && (A.team.displayName || A.team.name);
  if (!nomH || !nomA) return non("noms d'équipe absents");
  const sH = entier(H.score), sA = entier(A.score);
  if (sH === null || sA === null) return non("score absent ou non numérique");
  const date = Date.parse(c.date || ev.date); if (!Number.isFinite(date)) return non("date absente");

  // recomptage des buts : temps réglementaire / prolongation / tirs au but, par équipe
  if (!Array.isArray(c.details)) return non("liste des événements absente");
  const reg = {[idH]:0,[idA]:0}, ap = {[idH]:0,[idA]:0}, tab = {[idH]:0,[idA]:0};
  for (const d of c.details) {
    if (!d || typeof d !== "object") return non("événement de match illisible");
    const txt = d.type && d.type.text ? String(d.type.text) : "";
    if (DOUTEUX.test(txt)) return non("événement annulé ou corrigé : " + txt);
    if (d.scoringPlay !== true) continue;
    const eq = d.team && d.team.id != null ? String(d.team.id) : null;
    if (eq !== idH && eq !== idA) return non("but attribué à une équipe inconnue");
    if (d.scoreValue !== 1) return non("valeur de but inattendue");
    if (d.shootout === true) { tab[eq]++; continue; }
    if (d.shootout !== false) return non("indicateur tirs au but absent");
    if (d.ownGoal === true) {                         // contre son camp : compté pour l'équipe indiquée par ESPN (bénéficiaire), qui doit différer de celle du joueur
      const j = Array.isArray(d.athletesInvolved) && d.athletesInvolved[0] && d.athletesInvolved[0].team && d.athletesInvolved[0].team.id != null ? String(d.athletesInvolved[0].team.id) : null;
      if (j !== null && j === eq) return non("but contre son camp ambigu");
    }
    const p = periodeBut(d.clock); if (!p) return non("minute du but incohérente");
    (p === "reg" ? reg : ap)[eq]++;
  }
  const gh = reg[idH], ga = reg[idA], toth = gh + ap[idH], tota = ga + ap[idA];
  const shH = H.shootoutScore, shA = A.shootoutScore;
  const res = {ok:true, id:String(ev.id || c.id || ""), date, h:nomH, a:nomA, hCourt:H.team.shortDisplayName || null, aCourt:A.team.shortDisplayName || null};

  if (mode === "regulation") {
    if (ap[idH] + ap[idA] > 0) return non("but en prolongation pour un match fini en temps réglementaire");
    if (tab[idH] + tab[idA] > 0 || shH !== undefined || shA !== undefined) return non("tirs au but pour un match fini en temps réglementaire");
    if (c.status.period !== undefined && c.status.period !== 2) return non("période finale inattendue");
    if (gh !== sH || ga !== sA) return non("recomptage des buts différent du score");
    return Object.assign(res,{gh, ga, mode, final:sH + "-" + sA});
  }
  // tirs au but ou prolongation : le recomptage complet doit égaler le score, et le score à 90 min doit être une égalité
  if (toth !== sH || tota !== sA) return non("recomptage des buts différent du score");
  if (gh !== ga) return non("pas d'égalité à 90 minutes");
  if (mode === "penalties") {
    const pH = entier(shH), pA = entier(shA);
    if (pH === null || pA === null || pH === pA) return non("score des tirs au but absent ou nul");
    if (tab[idH] !== pH || tab[idA] !== pA) return non("tirs au but listés différents du score de la séance");
    if (sH !== sA) return non("score non nul avant les tirs au but");
    return Object.assign(res,{gh, ga, mode, final:sH + "-" + sA, tab:pH + "-" + pA});
  }
  // prolongation (STATUS_FINAL_AET)
  if (tab[idH] + tab[idA] > 0 || shH !== undefined || shA !== undefined) return non("tirs au but pour un match fini après prolongation");
  if (sH === sA) return non("égalité après prolongation sans tirs au but");
  return Object.assign(res,{gh, ga, mode, final:sH + "-" + sA});
}

/* Lit une réponse scoreboard complète : liste des événements acceptés et des refus (avec raison). */
export function lireScoreboardESPN(json){
  if (!json || !Array.isArray(json.events)) return {ok:false, acceptes:[], refus:[{raison:"réponse ESPN illisible"}]};
  const acceptes = [], refus = [];
  for (const ev of json.events) { const r = lireMatchESPN(ev); (r.ok ? acceptes : refus).push(r); }
  return {ok:true, acceptes, refus};
}

/* Date du paramètre « dates » d'ESPN : jour du coup d'envoi à New York (calendrier ESPN) et à Paris, sans doublon. */
export function joursESPN(ko){
  const t = Date.parse(ko); if (!Number.isFinite(t)) return [];
  const f = tz => new Intl.DateTimeFormat("en-CA",{timeZone:tz,year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(t)).replace(/-/g,"");
  return [...new Set([f("America/New_York"), f("Europe/Paris")])];
}

/* Rapprochement d'un match en attente (noms The Odds API) avec un match ESPN accepté.
   Exige : coup d'envoi à moins de 36 h, domicile ↔ domicile et extérieur ↔ extérieur, similarité ≥ 0,4 sur les DEUX équipes
   (même méthode et même seuil que pour API Ninjas), et un seul meilleur candidat (égalité → refus). */
export function rapprocherESPN(m,acceptes,nsim,pris){
  let best = null, bs = 0.4, ex = false;
  for (const x of acceptes) {
    if (pris && pris.has(x.id)) continue;
    if (Math.abs(x.date - Date.parse(m.ko)) > 36*3600e3) continue;
    const sh = Math.max(nsim(m.h,{name:x.h,shortName:x.hCourt || x.h}),0), sa = Math.max(nsim(m.a,{name:x.a,shortName:x.aCourt || x.a}),0);
    const sc = Math.min(sh,sa);
    if (sc > bs) { bs = sc; best = x; ex = false; } else if (best && sc === bs) ex = true;
  }
  return ex ? null : best;
}
