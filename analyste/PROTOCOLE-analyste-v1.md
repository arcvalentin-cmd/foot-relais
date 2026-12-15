# Pronos IA — Analyste indépendant : protocole statistique figé, version 1

Ce protocole est **distinct** du protocole CLV gelé dans `stats.js`, qui n'est ni remplacé ni modifié. Il est gelé dans le fichier PROTOCOLE-analyste-v1.md, dont l'empreinte est publiée à part (8.12). Le code le reprendra dans un fichier séparé (`analyste/protocole.js`), sans rien y changer. `stats.js` reste intact : ses fonctions de bootstrap et de Holm peuvent seulement être appelées en lecture, et son empreinte est contrôlée par les tests.

### 8.1 Données

- **Fichiers** : football-data.co.uk, 5 championnats (Premier League, Liga, Serie A, Bundesliga, Ligue 1), saisons **2017-18 à 2025-26, toutes terminées**, plus **2026-27 en cours**, en couverture partielle. Les fichiers des saisons terminées sont figés par leur empreinte SHA-256 inscrite dans le protocole. Ceux de 2026-27 changent chaque semaine : ils sont datés et ne servent qu'à la vérification de fidélité (8.6).
- **Colonnes utilisées** : date et heure, équipes, buts, tirs cadrés (HST/AST), cotes Pinnacle non finales (PSH/PSD/PSA, relevées par football-data.co.uk à un instant qui lui est propre : ni nécessairement l'ouverture, ni nos relevés de 7 h et 19 h) et de clôture (PSCH/PSCD/PSCA). Leur présence a été vérifiée sur la Premier League 2018-19 et 2019-20, et sur la Ligue 1 2025-26. La couverture complète est **mesurée**, pas supposée (8.4).
- **Téléchargement** : par un automatisme GitHub lancé à la main (8.9).

### 8.2 Découpage chronologique

| Saisons | Rôle | Règle |
| --- | --- | --- |
| 2017-18 | Démarrage | sert seulement à initialiser les forces ; aucune évaluation |
| 2018-19 à 2021-22 | Apprentissage | réglages des modèles et poids de M4 ; 2019-20 (interruption) et 2020-21 (huis clos) signalées, avec un contrôle sans elles |
| 2022-23 et 2023-24 | Validation | choix des variantes retenues ; regardées une fois, après gel des réglages |
| **2024-25 et 2025-26** | **Test scellé** | deux saisons terminées (environ 3 500 matchs), évaluées une seule fois, à la fin, sur les comparaisons déclarées d'avance |
| 2026-27 (en cours, partielle) | Fidélité | sert uniquement à comparer le M1 hors ligne au M1 de production (8.6) ; aucune conclusion de performance |

**Prévision pas à pas** : pour chaque match, le modèle n’utilise que les matchs terminés à une **date strictement antérieure**. Les matchs du même jour ne se servent jamais entre eux.

### 8.3 Modèles et facteurs, testés un par un

| Code | Contenu | Rôle |
| --- | --- | --- |
| M0c | Pinnacle **clôture**, marge retirée (méthode proportionnelle, comme en production) | référence de recherche |
| M0o | Pinnacle **d'avant clôture**, marge retirée | proxy historique d'un relevé antérieur à la clôture ; ne reproduit pas les relevés de Pronos IA |
| M1 | modèle de buts actuel, **mêmes fonctions** que le relais (lues dans `worker.js`) | point de départ |
| M1+D | M1 + avantage du terrain propre à chaque équipe (ramené vers la moyenne) | facteur isolé |
| M1+T | M1 + tirs cadrés (mélange buts / tirs cadrés, proportion réglée sur l'échantillon T de l'apprentissage) | facteur isolé |
| M1+R | M1 + écart de jours de repos | facteur isolé, **partiel** (voir 8.8) |
| M2 | M1 + D + T + R, **composition fixée dès maintenant** | combinaison des trois facteurs |
| M4c(M1), M4c(M2) | modèle + M0c, poids appris sur l'apprentissage | **recherche** : le modèle ajoute-t-il de l'information au marché final ? |
| M4o(M1), M4o(M2) | modèle + M0o, poids appris sur l'apprentissage | **proxy opérationnel historique : approche, sans la reproduire, une décision prise avant la clôture** |

M2 est fixé à l'avance (les trois facteurs ensemble) plutôt que composé d'après la validation. Sinon, la même saison servirait à choisir M2 puis à le juger.

Aucune cote n'entre dans M1, M1+D, M1+T, M1+R ni M2. Les cotes n'entrent que dans M0 et M4, et seulement celles connues avant le coup d'envoi : la clôture pour M0c et M4c, l'avant-clôture pour M0o et M4o.

### 8.3 bis Formules exactes des facteurs (fixées avant toute validation)

**Base commune : le M1 hors ligne.** Pour un match joué le jour J, on prend les matchs du même championnat terminés **avant le jour J** (le jour J est exclu), de la saison en cours (poids 1) et de la précédente (poids 0,6). Chaque match reçoit le poids w = poids de saison × 2^(−âge / 180), l'âge étant compté en jours jusqu'à J à 00 h 00 UTC. On applique ensuite `fit` et `predict` exactement comme en production : g, ha, att, def, K = 3, 25 itérations, loi de Poisson, ρ = −0,06, scores de 0 à 9. On note λ₁ et μ₁ les buts attendus à domicile et à l'extérieur.

**Un seul paramètre par facteur.** Il est choisi sur les seules saisons d'apprentissage (prévisions pas à pas de 2018-19 à 2021-22), dans une grille déclarée ici, par le log-loss moyen le plus bas, **sur la population où le facteur sera évalué**.

- **K\_D (D) et β (R)** : réglés sur l'ensemble commun des saisons d'apprentissage.
- **φ (T)** : réglé sur l'**échantillon T** des saisons d'apprentissage (même définition qu'en 8.4), puisque M1+T et M2 sont jugés sur l'échantillon T. Le réglage et l'évaluation portent donc sur la même population.
- Chaque grille contient la valeur neutre, qui redonne exactement M1 : K\_D = ∞, φ = 0 ou β = 0.
- **Valeur neutre** : le facteur n'est pas calculé du tout, et la prévision est celle de M1 à l'octet près. Pour K\_D = ∞, la formule de δ n'est pas évaluée : on pose δ\_i = 1 pour toutes les équipes, sans normalisation, dans M1+D comme dans M2.
- En cas d'égalité à 10⁻⁶ près, on retient la valeur la plus proche de M1.
- Les valeurs retenues sont inscrites dans l'avenant A1 (voir l'annexe), avec son empreinte, avant toute ouverture de la validation. Elles ne sont plus jamais modifiées.

**Deux ensembles distincts, à ne jamais confondre**

- **Historique préquentiel** : il sert seulement à construire D et M2.
  - Il contient une prévision M1, et une prévision M1+T pour chaque valeur de φ de la grille, pour **chaque match** des données dont la date, les équipes et les buts sont valides, dès que les deux équipes ont au moins un match antérieur dans la fenêtre de ce jour.
  - Aucune condition de cotes ni de 10 matchs antérieurs ne s'applique.
  - Chaque prévision est produite avec les seuls matchs terminés **avant le jour du match concerné**.
  - Elle est archivée dans un fichier figé : identifiant du match, date, λ, μ, modèle et paramètre, nombre de matchs utilisés, empreinte de la liste de ces matchs et empreinte des fichiers sources.
- **Échantillon d'évaluation** : il sert seulement à juger les modèles. C'est le sous-ensemble défini en 8.4 (10 matchs antérieurs, cotes valides, etc.). Il ne restreint jamais l'historique préquentiel.
- **Conséquence** : un match exclu de l'évaluation contribue normalement à D et à M2 dès qu'il a une prévision préquentielle valide. C'est le cas d'un match sans cotes Pinnacle, ou d'un match d'une équipe promue qui a moins de 10 matchs.

**M1+D : avantage du terrain propre à chaque équipe**

- **Prévisions historiques propres** : pour chaque ancien match m de la fenêtre, λ₁(m) et μ₁(m) sont lus dans l'**historique préquentiel**. C'est la prévision faite pour m, le jour de m, avec les seuls matchs terminés avant ce jour. Elle n'est jamais recalculée avec l'ajustement du jour J.
- Un ancien match sans prévision préquentielle est exclu de S, C, Ŝ et Ĉ, et il est compté. C'est le cas quand une équipe n'a aucun match antérieur à sa date, tout au début des données, ou quand les données du match sont invalides. **Être exclu de l'évaluation n'exclut pas de l'historique.**
- Pour chaque équipe i, sur ses matchs **à domicile** de la fenêtre (jour J exclu) :
  - buts marqués S = Σ w·buts, contre Ŝ = Σ w·λ₁(m) prévus ;
  - buts encaissés C = Σ w·buts, contre Ĉ = Σ w·μ₁(m) prévus.
  - Les poids w et g sont ceux de l'ajustement de M1 au jour J, qui n'utilise que des matchs antérieurs à J.
- a\_i = (S + K\_D·g) / (Ŝ + K\_D·g) ; b\_i = (C + K\_D·g) / (Ĉ + K\_D·g) ; δ\_i = √(a\_i / b\_i).
- **Garantie temporelle** : δ ne contient que des écarts entre un résultat et une prévision faite **avant** ce résultat. Aucune prévision historique ne voit son propre match ni un match postérieur à sa date (contrôle en 8.6).
- **Régularisation** : K\_D revient à ajouter K\_D matchs « moyens » à chaque équipe, ce qui tire δ vers 1. Grille : K\_D ∈ {5 ; 10 ; 20 ; 40 ; 80 ; ∞}. Si K\_D = ∞, la formule n'est pas calculée : δ\_i = 1 pour toutes les équipes, ce qui redonne exactement M1.
- **Normalisation** : les δ\_i sont divisés par leur moyenne géométrique, calculée sur les équipes qui ont au moins un match à domicile retenu dans la fenêtre. L'avantage moyen du championnat reste donc celui de M1.
- **Prévision** : λ = λ₁·δ\_dom et μ = μ₁ / δ\_dom. Seul δ de l'équipe qui reçoit intervient.
- Une équipe sans match à domicile retenu dans la fenêtre a δ = 1.

**M1+T : tirs cadrés**

- **Taux de conversion du championnat** : c = Σ w·buts / Σ w·tirs cadrés. Il est calculé sur les matchs de la fenêtre dont les tirs cadrés des deux équipes sont valides.
- **Mélange** : dans chaque match d'entraînement valide, les buts de chaque équipe sont remplacés par x = (1 − φ)·buts + φ·c·tirs cadrés. Un match d'entraînement dont les tirs sont absents ou incohérents garde x = buts. Rien n'est imputé.
- **Ajustement** : `fit` est appliqué tel quel aux x, ce qui recalcule g, ha, att et def. `predict` reste identique. Les x servent seulement à estimer les forces : la cible évaluée reste toujours le résultat réel (1, N ou 2).
- **Grille** : φ ∈ {0 ; 0,25 ; 0,5 ; 0,75}, réglé sur l'échantillon T des saisons d'apprentissage. Si φ = 0, M1+T n'est pas calculé : c'est M1.
- Si la fenêtre compte moins de 200 matchs aux tirs valides, c n'est pas calculé et M1+T = M1 pour ce match. Ces cas sont comptés et publiés.

**M1+R : jours de repos**

- **Repos** : r = nombre de jours entre J et le match de championnat précédent de l'équipe dans les données, plafonné à 10. S'il n'y a pas de match précédent dans les 10 jours (début de saison, trêve, donnée absente), r = 10. Le repos n'est donc jamais manquant.
- Δ = r\_dom − r\_ext.
- **Prévision** : λ = λ₁·e^(β·Δ/2) et μ = μ₁·e^(−β·Δ/2).
- **Sens fixé à l'avance** : β ≥ 0, c'est-à-dire que plus de repos ne peut qu'aider. Grille : β ∈ {0 ; 0,005 ; 0,01 ; 0,02 ; 0,03}. Si β = 0, M1+R n'est pas calculé : c'est M1.
- Seules les dates du calendrier sont utilisées. Elles sont connues avant le match et ne contiennent jamais un résultat.
- **Limite** (voir 8.8) : les coupes et les matchs européens sont absents, donc le repos est surestimé pour les équipes qui jouent en semaine.

**M2 : les trois facteurs ensemble, sans réglage conjoint**

- λ = λ\_T·δ\_dom·e^(β·Δ/2) et μ = (μ\_T / δ\_dom)·e^(−β·Δ/2).
- λ\_T et μ\_T viennent de M1+T. Les δ suivent la même règle que pour D, avec les prévisions M1+T de l'**historique préquentiel** : λ\_T(m) et μ\_T(m), produites le jour de chaque ancien match m avec le φ retenu, et comparées aux buts réels.
- φ, K\_D et β gardent les valeurs retenues séparément pour T, D et R. Rien n'est réglé de nouveau pour M2.

**Valeurs absentes ou incohérentes (règles générales)**

- **Date, équipes ou buts** absents, ou buts non entiers : le match est exclu de l'entraînement et de l'évaluation. Il est compté dans le rapport.
- **Tirs cadrés** (HST, AST) : ils sont traités comme absents s'ils sont vides, non entiers, négatifs ou supérieurs à 40, s'ils dépassent les tirs (HS, AS) quand ceux-ci existent, ou si les buts de l'équipe les dépassent de plus de 3 (au-delà des buts contre son camp plausibles). Ils ne sont jamais corrigés ni imputés. Leur nombre est publié par championnat et par saison.
- **Repos** : jamais manquant (plafond à 10).
- **Cotes** : règle de 8.4.
- **Prévision** qui ne passe pas les contrôles de 8.5 ter : rejetée et comptée, jamais corrigée.

### 8.4 Échantillons et couverture

- **Ensemble d'évaluation commun** : un match compte seulement si les deux équipes ont au moins 10 matchs antérieurs dans les données, si ses cotes Pinnacle de clôture sont valides et si son résultat est connu. **Les comparaisons sans tirs cadrés ni M0o sont jugées sur exactement cette liste ; les autres, sur les échantillons ci-dessous.** Son empreinte (liste des identifiants de matchs) est imprimée avec chaque résultat.
- **Échantillon propre à M0o** : quand une comparaison fait intervenir M0o, elle se fait sur le sous-ensemble où les cotes Pinnacle d'avant clôture sont valides. Sa couverture est publiée, et M0c et les autres modèles y sont **recalculés** sur ce même sous-ensemble.
- **Tirs cadrés : jamais ceux du match prédit.** Une prévision n'utilise que des matchs terminés avant le jour du match. Les tirs cadrés du match à prédire ne servent donc jamais à sa propre prévision, pas plus que ceux des autres matchs du même jour ou des jours suivants. Ils servent seulement à entraîner les prévisions ultérieures (contrôle en 8.6). Comme la prévision ne dépend que de l'historique, l'**échantillon T** est défini à partir de lui. Un match y entre si, dans la fenêtre utilisée, au moins 80 % des matchs de chacune des deux équipes ont des tirs valides, et si c est calculable. Tout modèle qui contient T (M1+T, M2, M4c(M2), M4o(M2)) est jugé sur cet échantillon, et sa référence y est recalculée. Il n'y a jamais de comparaison entre deux échantillons différents.
- **Validité d'une cote** : valeurs supérieures à 1, marge Pinnacle entre 0 % et 10 %. Hors de ces bornes, la cote est exclue et comptée dans la couverture.
- **Tableau de couverture** publié avant tout résultat : par championnat et par saison, le nombre de matchs, et le pourcentage avec PSCH valide, avec PSH valide, avec tirs cadrés, et éligibles.

### 8.5 Critères et décisions

- **Mesure** : pour chaque match i, d\_i = perte(variante) − perte(référence), où perte = −ln(probabilité donnée à l'issue réelle). Critère principal : D, la moyenne des d\_i sur les n matchs de l'échantillon (log-loss). Critère secondaire : la même chose avec le Brier.
- **Famille confirmatoire de 8 comparaisons**, déclarées avant tout calcul :
  1. M1+D contre M1 ;
  2. M1+T contre M1 ;
  3. M1+R contre M1 ;
  4. M2 contre M1 ;
  5. M4c(M1) contre M0c ;
  6. M4c(M2) contre M0c ;
  7. M4o(M1) contre M0o, sur l'échantillon où l'avant-clôture est valide ;
  8. M4o(M2) contre M0o, sur l'échantillon M0o ∩ T.
- **Hors famille, descriptif seulement** : M1 contre M0c, M1 contre M0o, M0o contre M0c. Ils sont publiés avec leur intervalle, sans test ni conclusion.
- **Test unilatéral** par comparaison : H0 « la variante n'améliore pas » (D ≥ 0), contre H1 « elle améliore » (D < 0).
- **Journée** = championnat × saison × semaine ISO (du lundi au dimanche) de la date du match. Deux semaines de saisons différentes ne sont jamais mélangées.
- **Bootstrap par journées, pondéré par les matchs** : 10 000 tirages, graine fixe. À chaque tirage, on tire J journées avec remise, J étant le nombre de journées de l'échantillon. D\* = (somme des d\_i de tous les matchs tirés) / (nombre de matchs tirés). Chaque match pèse donc le même poids, quelle que soit la taille de sa journée ; ce n'est pas une moyenne des moyennes de journées.
- **p-value** : on recentre (D\* − D) pour simuler H0. p = (1 + nombre de tirages où D\* − D ≤ D) / (10 000 + 1).
- **Correction de Holm** sur les 8 p-values, au risque familial α = 5 %. On les trie p(1) ≤ … ≤ p(8), et p(k) est rejetée si p(j) ≤ 0,05 / (8 − j + 1) pour tous les j ≤ k. Le calcul utilise la fonction `holm` de `stats.js`, appelée sans la modifier.
- **Intervalles affichés** : intervalles simultanés de Bonferroni au niveau 1 − 0,05/8 (environ 99,4 %), par percentiles du même bootstrap pondéré. La décision repose sur les p-values ajustées de Holm ; les intervalles servent à montrer l'ampleur.
- **Un facteur ou une combinaison « apporte quelque chose »** seulement s'il est rejeté par Holm en validation, **puis** confirmé sur le test scellé. Sur le test scellé, seules les comparaisons retenues en validation sont reprises, avec un nouveau Holm sur cette famille réduite. Sinon, c'est « non démontré », pas « faux ».
- **Lecture des résultats** :
  - M4c répond à « le modèle contient-il une information que le marché final n'a pas ? », c'est-à-dire la recherche ;
  - M4o est un proxy opérationnel historique : il dit si une combinaison fait mieux qu'un marché antérieur à la clôture. Comme ses cotes ne sont pas celles que Pronos IA relève à 7 h et 19 h, il ne prouve rien sur l'application elle-même ;
  - un succès confirmé de M4o ne suffirait pas : il faudrait ensuite une validation opérationnelle réelle (8.11), puis une nouvelle décision, avant toute utilisation dans Pronos IA.
- **Calibration** par tranches pour chaque modèle, M0c et M0o compris : mesurée et publiée, jamais supposée, jamais bloquante.
- Les résultats sont donnés en valeur absolue (« −0,003 de log-loss ») avec leur intervalle, jamais en pourcentage flatteur.

**Taille réelle de chaque comparaison**, publiée avec chaque résultat : pour chacune des 8 comparaisons, le rapport donne le nombre exact de matchs et de journées, par championnat et au total, ainsi que l'empreinte de la liste des matchs.

| Comparaison | Échantillon |
| --- | --- |
| M1+D, M1+R contre M1 ; M4c(M1) contre M0c | ensemble commun |
| M1+T, M2 contre M1 ; M4c(M2) contre M0c | échantillon T |
| M4o(M1) contre M0o | échantillon M0o |
| M4o(M2) contre M0o | échantillon M0o ∩ échantillon T |

Le rapport donne aussi, pour chaque comparaison, l'erreur type bootstrap de l'écart et l'effet minimal détectable approché : (z au seuil corrigé + 0,84) × erreur type, soit une puissance de 80 %. Un échantillon réduit n'est jamais présenté avec la taille de l'ensemble commun.

### 8.5 bis Méthode de M4 (fixée avant tout calcul)

- **Quatre combinaisons distinctes** : M4c(M1), M4c(M2), M4o(M1) et M4o(M2). Chacune a ses propres poids, appris séparément.
- **Forme** : un « pool logarithmique » des deux avis. Pour chaque issue k ∈ {1, N, 2} : s\_k = a · ln q\_k + b · ln m\_k, où q est le marché (M0c pour M4c, M0o pour M4o) et m le modèle (M1 ou M2). La probabilité finale est p\_k = exp(s\_k) / (exp(s\_1) + exp(s\_N) + exp(s\_2)) : la normalisation est explicite et donne toujours un total de 1.
- **Paramètres** : seulement deux, a (poids du marché) et b (poids du modèle). Aucune constante par issue, pour limiter le surapprentissage.
- **Bornes** : 0 ≤ a ≤ 2 et 0 ≤ b ≤ 2. a = 1 et b = 0 redonne exactement le marché de référence.
- **Fonction de perte** : le log-loss moyen sur les prévisions pas à pas des saisons d'apprentissage (2018-19 à 2021-22) uniquement. Chaque M4 apprend sur les matchs d'apprentissage de la population où il sera jugé : ensemble commun pour M4c(M1), échantillon T pour M4c(M2), échantillon M0o pour M4o(M1), échantillon M0o ∩ T pour M4o(M2).
- **Recherche** : une grille complète et déterministe, par pas de 0,01 sur a et sur b (40 401 couples). Pas d'optimiseur aléatoire, pas de minimum local.
- **Égalités** : à perte égale (à 10⁻¹² près), on prend le plus petit b, donc l'avis du modèle le plus faible, puis le a le plus proche de 1.
- **Comparaison** : chaque M4 est jugé contre **sa propre** référence, sur **le même échantillon**. M4c(M1) contre M0c sur l'ensemble commun, M4c(M2) contre M0c sur l'échantillon T, M4o(M1) contre M0o sur l'échantillon M0o, M4o(M2) contre M0o sur l'échantillon M0o ∩ T, avec la couverture publiée (tableau de 8.5).
- **Gel** : les poids sont inscrits dans le protocole avant que la validation ne soit regardée, puis ne changent plus.
- **Rapport** : les poids sont publiés avec leur variabilité, obtenue par un bootstrap des journées d'apprentissage. C'est descriptif et ne change pas les poids gelés.

### 8.5 ter Contrôles avant tout calcul de log-loss et de Brier

Chaque prévision (trois probabilités) d'un match doit passer ces contrôles, pour **chaque** modèle :

1. trois nombres finis, sans valeur manquante ;
2. chaque probabilité strictement positive, au moins 10⁻¹², et au plus 1 ;
3. un total égal à 1 à 10⁻⁹ près. Un total s'en écartant de moins de 10⁻⁶ (arrondi) est renormalisé, et le nombre de cas est publié. Au-delà, la prévision est **rejetée** ;
4. un résultat réel valide (1, N ou 2).

Aucune probabilité n'est jamais bornée ou « rabotée » en silence. Un match rejeté pour **un** modèle est retiré de la comparaison pour **tous** les modèles concernés, pour garder le même échantillon. Les rejets sont listés par modèle, championnat et saison. Le log-loss utilise le logarithme népérien ; le Brier est la somme des trois carrés des écarts (entre 0 et 2).

### 8.6 Tests prévus (avant toute exécution sur la validation et le test)

1. **Étanchéité** : trois contrôles distincts, à 50 dates J tirées au sort (graine fixe).
   - **M1, M1+D, M1+T, M1+R et M2** : on remplace par des valeurs aléatoires les buts, les tirs cadrés et les cotes du match prédit, des autres matchs du jour J et de tous les matchs postérieurs. Toutes les prévisions de ces modèles, pour le jour J et pour les jours antérieurs, doivent rester identiques à l'octet près.
   - **M4** : sa seule entrée autorisée propre au match est la cote de marché de ce match (M0c ou M0o).
     - Modifier cette cote **peut et doit** changer la prévision M4 de ce match. Le test le vérifie, pour s'assurer que la bonne cote est utilisée.
     - Modifier le résultat ou les tirs du match prédit ne change pas sa prévision M4.
     - Modifier la cote d'un match ne change la prévision M4 d'aucun autre match, même du même jour.
     - Modifier les résultats, les tirs ou les cotes de matchs postérieurs ne change aucune prévision M4 antérieure.
     - Les poids de M4 sont figés après l'apprentissage (contrôle « Poids de M4 »).
   - **Historique préquentiel** : à 200 anciens matchs tirés au sort, λ₁(m), μ₁(m), λ\_T(m) et μ\_T(m) sont recalculés à partir des seules données antérieures au jour de m. Ils doivent être identiques à l'octet près aux valeurs archivées. Et modifier un match joué le jour t ne doit changer aucune prévision archivée pour un match du jour t ou antérieur.
   - **Historique contre évaluation**, sur un petit championnat synthétique. Il contient un match X sans cotes Pinnacle, un match Y d'une équipe promue qui a moins de 10 matchs, et un match Z aux buts invalides. Le test vérifie que :
     - X et Y sont absents de la liste évaluée, mais présents dans l'historique préquentiel, avec une prévision calculée sur les seuls matchs antérieurs à leur date ;
     - au jour suivant, δ de l'équipe qui reçoit en X (puis en Y) est égal au calcul fait à la main avec S, Ŝ, C et Ĉ, et il change si on retire X (ou Y) de l'historique : le match contribue bien ;
     - modifier les cotes de X ne change ni sa prévision préquentielle, ni δ ;
     - Z n'a pas de prévision, n'entre pas dans δ, et il est compté.
   - **Valeurs neutres** : avec K\_D = ∞, φ = 0 ou β = 0, les prévisions de M1+D, M1+T et M1+R sont identiques à l'octet près à celles de M1, sur toutes les saisons. M2 avec les trois valeurs neutres l'est aussi. Avec K\_D fini mais très grand (10⁶), tous les δ sont à moins de 10⁻⁴ de 1 : la formule tend bien vers la valeur neutre.
2. **Fidélité du M1, partie 1 (code)** : le M1 hors ligne appelle les fonctions `fit` et `predict` lues telles quelles dans `foot-relais/worker.js`, avec empreinte vérifiée. Il n'en existe aucune copie modifiée.
3. **Fidélité du M1, partie 2 (données)** : pour un match du jour J, la production entraîne le modèle sur la saison en cours (poids 1) et la précédente (poids 0,6), avec une demi-vie de 180 jours. Le M1 hors ligne reproduit exactement cette règle avec la référence « maintenant = début du jour J », en ne gardant que les matchs terminés **avant J** : il n'y a donc pas de fuite. Test : sur un jeu de matchs fictif, la fonction de production et le M1 hors ligne donnent des probabilités identiques.
4. **Fidélité du M1, partie 3 (constat)** : sur les matchs de 2026-27 déjà enregistrés par Pronos IA, on compare le M1 hors ligne au champ `pm` de production. C'est un rapport descriptif : écart moyen, écart maximal et cause probable (source football-data.org contre football-data.co.uk, heure de mise à jour). Il ne bloque rien et ne sert à aucune conclusion de performance.
5. **Aucune cote dans les modèles** : contrôle du code, et suppression des colonnes de cotes avant l'appel des modèles M1 à M2.
6. **Poids de M4** : modifier les résultats de la validation ou du test ne change pas les poids appris.
7. **Mêmes matchs** : empreinte identique de la liste évaluée pour chaque comparaison, et contrôle des sous-ensembles signalés (M0o, tirs cadrés).
8. **Reproductibilité** : deux exécutions donnent des résultats identiques.
9. **Repères de calcul** : une prévision uniforme donne un log-loss de ln 3 (≈ 1,0986) ; une prévision parfaite donne 0.
10. **Données figées** : un fichier modifié (empreinte différente) est signalé et bloque le calcul.
11. **Production intacte** : le relais n'importe pas `analyste/` ; les empreintes du moteur Value et de `stats.js` sont inchangées ; les 233 vérifications actuelles restent vertes.

### 8.8 Limites connues dès maintenant

- **Repos** : football-data.co.uk ne contient que les matchs de championnat. Les matchs de coupe et d'Europe en milieu de semaine manquent, donc le repos sera **surestimé** pour les équipes qui jouent aussi en semaine (leur dernier match connu est plus ancien que le vrai). Le facteur R sera interprété avec prudence.
- **Saisons atypiques** : 2019-20 (interruption) et 2020-21 (huis clos) font partie de l'apprentissage. Un contrôle refait le choix des paramètres sans elles (grilles de D, T et R, poids de M4), puis publie les valeurs obtenues et leurs résultats. Ce contrôle est **descriptif seulement**. Il ne peut ni remplacer les paramètres retenus, ni ajouter une variante, ni modifier la famille des 8 comparaisons.
- **Puissance statistique** : environ 1 750 matchs par saison sur les 5 championnats, mais moins pour les échantillons T et M0o. Les tailles exactes sont publiées pour chaque comparaison (8.5). Un gain réel de 0,001 à 0,002 de log-loss pourrait rester indétectable : « non démontré » est un résultat possible et honnête.

### 8.11 Validation opérationnelle réelle (plus tard, hors périmètre actuel)

M4o reste un proxy historique. Pour savoir si une combinaison aide **vraiment** Pronos IA, il faudra comparer, sur les mêmes matchs et aux **mêmes instants** horodatés que les relevés réels de l'application (7 h et 19 h, cotes Pinnacle enregistrées dans les relevés), la combinaison contre le marché seul. Cela supposerait le mode ombre de l'étape 4, donc une modification du relais après la fin de l'observation 1N2 et une décision explicite. Rien de cela n'est prévu dans les étapes 0 à 2.

### Annexe — règles de gel et références

**Règles de gel**

- Ce fichier est la seule référence du protocole. Son empreinte SHA-256 est publiée à part (le fichier ne peut pas contenir sa propre empreinte).
- **Avenant A1** : les valeurs retenues sur l'apprentissage (K_D, φ, β et les poids a, b des quatre M4) seront inscrites dans un avenant séparé, avec sa propre empreinte, **avant** toute ouverture de la validation. L'avenant ne contient que ces valeurs et les tailles d'échantillon de l'apprentissage. Il ne peut rien modifier d'autre.
- **Avenant A2** : les comparaisons retenues en validation, inscrites avant toute ouverture du test scellé, avec leur empreinte.
- Toute autre modification crée une **version 2**, avec une nouvelle empreinte. Elle doit être justifiée par écrit et validée avant tout calcul. Si la validation ou le test scellé ont déjà été ouverts, les résultats obtenus sous la version 1 restent publiés tels quels.
- Chaque rapport de résultats cite l'empreinte de ce fichier et celles des avenants utilisés.

**Fichiers de référence**

| Fichier | Rôle | SHA-256 |
| --- | --- | --- |
| `foot-relais/worker.js` | fonctions fit et predict de M1 | `4d8db7c409c9c8e23f582b048a282c35fc1f99fc31813ea91ec9812f70a46590` |
| `foot-relais/stats.js` | bootstrap et Holm, appelés sans modification | `65cffc5164cb8b164ec12effbc4cbbc5a4fc792a2fa80fd28e1ee2f3ba136ae7` |
| `foot-relais/lib.js` | moteur Value, qui doit rester intact | `690085ce062ef2351770b9a2e45cabea75fe4c2c2eb31833bde24bb6b064d8c9` |
| `.github/workflows/donnees-analyste.yml` | workflow de téléchargement (non installé) | `6d9bd67c22387413c4e7bed123d9da1deda8bf348493ba87747c5ba890da01e6` |
| `analyste/outils/verifier-liste.sh` | contrôle de fichiers.txt | `29c161e26a0fd08ae0c1182062c621d5e9281996a58285a4ba012be1fd9e8081` |
| `analyste/outils/verifier-donnees.sh` | contrôle du registre et des empreintes | `5619d1cee64a97a37ec516f70880fd205a152d822875e1fc6ea5a273602c950d` |
| `analyste/outils/verifier-changements.sh` | garde-fous avant enregistrement | `7eafdfbd79bea20dd84ffddfbe456489bbea147ad780ecf0f26edfe5f513cc8d` |
| `analyste/tests/test-workflow.sh` | tests du workflow | `892e6ce82a9e8857768f9ef224699acfe72edcf4a8343e1d1ffb1c694e63530b` |

Les trois fichiers `foot-relais` sont ceux du commit `bc1a13ca3c99884f63f0c9479f77c062342878f6` (branche main, version en production), dont les 233 vérifications de régression passent.

**État des tests à la date du gel**

- **Workflow de téléchargement** : 73 vérifications écrites et exécutées, toutes réussies, confirmées par une exécution indépendante. Elles ne valident que le téléchargement et l'intégrité des fichiers. Elles ne valident aucun calcul statistique.
- **Tests statistiques de 8.6** : décrits, **ni écrits ni exécutés**. Ils seront écrits avec le code de l'analyste et devront tous passer avant le premier calcul d'apprentissage.
- **Non vérifiés** : l'exécution réelle sur GitHub Actions et le réglage Cloudflare (les chemins exclus du déploiement automatique).
