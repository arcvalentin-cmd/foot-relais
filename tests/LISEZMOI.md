# Tests de régression (Pronos IA et relais)

Ces tests vérifient, avant chaque modification, que ce qui fonctionne aujourd'hui n'a pas été cassé.

- Ils tournent **hors ligne** : aucun appel réel aux API, aucun crédit consommé, rien n'est écrit chez Cloudflare.
- Ils chargent le **vrai code** du relais, sans le modifier, et relisent le site (`index.html` du dépôt Plaisir, placé à côté).
- Cloudflare ne les utilise pas. Ils n'ont aucun effet sur le relais en ligne.

## Lancer

```
node tests/lancer.mjs                       # compare à la photo de référence
node tests/lancer.mjs --detail              # affiche aussi chaque vérification réussie
node tests/lancer.mjs --nouvelle-reference  # refait la photo (seulement après un changement VOULU et vérifié)
```

## Ce qui est vérifié

1. **Empreinte du moteur Value** : `lib.js` et chaque fonction du moteur dans `worker.js`. Le moindre octet modifié est signalé.
2. **Calculs** : retrait de marge (3 méthodes), fraîcheur des cotes, score à 90 min des coupes, reconnaissance des coupes, version retenue, forme et classement, statistiques du protocole.
3. **Scénario complet** sur des matchs témoins fictifs (`temoins.mjs`) : 3 heures de cron puis, 4 jours plus tard, les résultats. Le scénario couvre aussi les pronostics, les niveaux de fiabilité, les coupes, le contexte, l'historique, les corrections, les accès et la collecte manuelle avec ses garde-fous.
4. **Règles absolues**, vérifiées à chaque fois :
   - probabilités = 100 % ;
   - cotes réelles uniquement ;
   - historique immuable, sans suppression ;
   - indépendance du moteur Value ;
   - aucun appel réseau imprévu.
5. **Site** : le taux de réussite, le Brier, les intervalles et l'état des cotes affichés sont calculés comme dans le relais.
6. **Photo de référence** (`reference.json`) : tout résultat différent de la version validée est listé.
