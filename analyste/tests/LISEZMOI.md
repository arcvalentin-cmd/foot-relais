# Tests de l'analyste

Deux scripts, tous deux **hors ligne** :

- `test-workflow.sh` : le workflow de téléchargement (73 vérifications). Il ne teste aucun calcul.
- `test-analyste.mjs` : les tests statistiques de la section 8.6 du protocole v1. Ils tournent sur un championnat **fabriqué** (`synthetique.mjs` : 16 équipes, 4 saisons, graine fixe). Aucune donnée réelle n'est lue, aucun appel réseau n'est fait, et aucune saison réelle de validation ou de test n'est utilisée.

```
node analyste/tests/test-analyste.mjs            # complet, avec les 233 tests du relais (Chrome nécessaire)
node analyste/tests/test-analyste.mjs --sans-relais
```

Le script affiche à la fin une **empreinte de reproductibilité**. Deux exécutions, sur n'importe quelle machine, doivent donner la même.

Un test est volontairement **non exécuté** : la partie 3 de la fidélité du M1, qui demande les matchs réels de 2026-27. Il est signalé comme tel, et ce n'est pas un succès.

Les modèles (`modeles.js`) ne reçoivent jamais de cotes. `fit`, `pois` et `predict` ne sont pas recopiés : `m1.js` les lit dans `worker.js` et vérifie leur empreinte avant de les utiliser.

## Audit de l'étape 3 (15/12/2026) et ses réserves

Audit indépendant favorable sur la version 2 (environnement `environnement-audit-etape3-v2.zip`, SHA-256 `f4a9ed23c415173a578d01e23033f5906679adedafc197df50885460eba9b05f`) : 73/73 tests du workflow et tests de l'analyste reproduits, même empreinte de reproductibilité (`8561e2306d08673c0b3eeece52c25f164f165f33bce624dbf7c4e274cbc5d896`).

Réserves, à conserver :

- **La fidélité du M1 sur les données réelles 2026-27 (test 4) n'est pas testée.** Elle demande un téléchargement, qui n'est pas autorisé.
- **Les 233 tests de régression du relais** ont été exécutés seulement par Claude, pas reproduits par l'auditeur.
- **Aucune qualité prédictive n'est démontrée.** Ces tests vérifient la cohérence du code, l'absence de fuite de données et la reproductibilité sur un championnat fabriqué. Mesurer les performances sur de vrais matchs est une étape distincte, qui demande une décision explicite.
