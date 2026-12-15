# foot-relais

Relais Cloudflare Worker de Foot Analyst et de Pronos IA. Ce dépôt est le code réellement en ligne : il est déployé automatiquement par Cloudflare (Workers Builds) à chaque envoi sur `main`.

- `worker.js` : relais, tâches planifiées (toutes les 15 min), **moteur Value** de Foot Analyst (figé)
- `lib.js` : retrait de marge, fraîcheur des cotes (moteur Value)
- `pronos.js`, `pronos-store.js`, `contexte.js` : **Pronos IA** (pronostics 1N2, historique immuable, coupes, contexte), indépendant du moteur Value
- `stats.js` : statistiques du protocole de validation
- `tests/` : tests de régression hors ligne (`node tests/lancer.mjs`), voir `tests/LISEZMOI.md`
- `wrangler.jsonc` : configuration (base KV, cron). Les clés API sont des secrets Cloudflare, jamais dans ce dépôt.

Site associé : dépôt `Plaisir` (https://arcvalentin-cmd.github.io/Plaisir/).
