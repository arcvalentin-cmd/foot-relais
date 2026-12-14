// CONTEXTE d'un match (forme, buts, classement) : INFORMATION D'AFFICHAGE UNIQUEMENT.
// Module pur, indépendant du moteur Value et du calcul des pronostics : il ne modifie ni pronostic, ni fiabilité, ni historique, ni statistiques.
// Aucune donnée nouvelle n'est collectée : il relit les résultats terminés déjà stockés par le relais (clé res:<code>, football-data.org),
// donc zéro appel supplémentaire à football-data et zéro crédit The Odds API.
//   ms    = [{h:<id équipe dom.>, a:<id ext.>, gh, ga, t:<ms>, sw}]   (sw = 1 : saison en cours ; < 1 : saison précédente)
//   teams = {<id>:{names:[nom, nom court], crest}}

const sorted = ms => ms.slice().sort((x,y) => y.t - x.t);

// classement de la saison en cours, calculé à partir des résultats (départage simplifié : points, différence de buts, buts marqués)
export function tableau(ms,teams){
  const T = {};
  const add = (id,gf,ga) => { const x = T[id] || (T[id] = {id,j:0,pts:0,gf:0,ga:0}); x.j++; x.gf += gf; x.ga += ga; x.pts += gf > ga ? 3 : (gf === ga ? 1 : 0); };
  ms.filter(m => m.sw === 1).forEach(m => { add(m.h,m.gh,m.ga); add(m.a,m.ga,m.gh); });
  const L = Object.values(T).sort((x,y) => y.pts - x.pts || (y.gf - y.ga) - (x.gf - x.ga) || y.gf - x.gf || String(x.id).localeCompare(String(y.id)));
  L.forEach((x,i) => { x.rang = i + 1; });
  return {lignes:L,equipes:L.length};
}

// forme : 5 derniers matchs du championnat (du plus ancien au plus récent), V / N / D
export function forme(ms,id,n){
  n = n || 5;
  const r = sorted(ms.filter(m => String(m.h) === String(id) || String(m.a) === String(id))).slice(0,n).reverse();
  return r.map(m => { const dom = String(m.h) === String(id), pour = dom ? m.gh : m.ga, contre = dom ? m.ga : m.gh; return pour > contre ? "V" : (pour === contre ? "N" : "D"); });
}

export function contexteEquipe(ms,tab,id){
  const f = forme(ms,id), l = tab.lignes.find(x => String(x.id) === String(id));
  if (!f.length && !l) return null;
  const bil = {V:0,N:0,D:0}; f.forEach(x => { bil[x]++; });
  return {f,v:bil.V,n:bil.N,d:bil.D,rang:l ? l.rang : null,sur:l ? tab.equipes : null,j:l ? l.j : null,bp:l ? l.gf : null,bc:l ? l.ga : null};
}

// meilleure équipe pour un nom d'équipe de l'API de cotes (même méthode de rapprochement que le reste du relais : nsim)
export function trouverEquipe(nom,teams,nsim){
  let best = null, bs = 0.2;
  Object.keys(teams).forEach(id => { const t = teams[id], s = nsim(nom,{name:t.names[0],shortName:t.names[1] || t.names[0]}); if (s > bs) { bs = s; best = id; } });
  return best;
}

export function contexteMatch(c,home,away,nsim){
  if (!c || !Array.isArray(c.ms) || !c.teams) return null;
  const tab = tableau(c.ms,c.teams), hi = trouverEquipe(home,c.teams,nsim), ai = trouverEquipe(away,c.teams,nsim);
  if (!hi || !ai || hi === ai) return null;
  const h = contexteEquipe(c.ms,tab,hi), a = contexteEquipe(c.ms,tab,ai);
  if (!h || !a) return null;
  return {h,a};
}
