#!/usr/bin/env bash
# Tests hors ligne du workflow « Données analyste » : aucun accès réseau (téléchargements simulés), aucune écriture hors d'un dossier temporaire.
set -euo pipefail
ICI=$(cd "$(dirname "$0")/../.." && pwd); W="$ICI/.github/workflows/donnees-analyste.yml"; Z=$(mktemp -d)
etape(){ python3 -c "import yaml,sys;print(yaml.safe_load(open('$W'))['jobs']['telecharger']['steps'][$1]['run'])" > "$Z/e$1.sh"; }
etape 1; etape 2; etape 3; etape 4; etape 5; sed -i 's/^git push$/true/' "$Z/e4.sh"   # étape 4 sans envoi
COND=$(python3 -c "import yaml;print(yaml.safe_load(open('$W'))['jobs']['telecharger']['steps'][5]['if'])")
mkdir -p "$Z/bin" "$Z/srv/1718" "$Z/srv/2627"
cat > "$Z/bin/curl" <<C
#!/bin/bash
for a in "\$@"; do case "\$a" in http*) u="\$a";; esac; done; while [ \$# -gt 0 ]; do [ "\$1" = -o ] && o="\$2"; shift; done
echo "\$u" >> "$Z/appels.log"; f="$Z/srv/\${u#https://www.football-data.co.uk/mmz4281/}"; [ -f "\$f" ] || exit 22; cp "\$f" "\$o"
C
chmod +x "$Z/bin/curl"; export PATH="$Z/bin:$PATH" GITHUB_STEP_SUMMARY="$Z/sum" GITHUB_ENV="$Z/env"
OK=0; KO=0; verif(){ if eval "$2"; then OK=$((OK+1)); echo "  ✓ $1"; else KO=$((KO+1)); echo "  ✗ $1"; fi; }
G(){ git -c user.name=t -c user.email=t@t "$@"; }
nouveau_depot(){ rm -rf "$Z/r"; mkdir -p "$Z/r/analyste"; cd "$Z/r"; git init -q; cp -r "$ICI/analyste/outils" analyste/; printf '%b' "$1" > analyste/fichiers.txt; echo x > README.md; G add -A; G commit -qm init; : > "$Z/appels.log"; : > "$Z/env"; }
remettre(){ git reset -q --hard; git clean -fdq; }
lancer(){ bash "$Z/e1.sh" >/dev/null 2>&1 && bash "$Z/e2.sh" >/dev/null 2>&1; }
csv(){ printf 'Div,Date,Time,HomeTeam,AwayTeam,FTHG,FTAG\n%s\n' "$2" > "$Z/srv/$1"; }
rapport(){ cat analyste/donnees/rapports/*.md; }

echo "1. Doublons : arrêt au contrôle préalable sans appel réseau ; contrôle de secours dans l'étape de téléchargement"
csv 1718/E0.csv "E0,01/01/18,15:00,A,B,1,0"; rm -f "$Z/srv/1718/SP1.csv"
nouveau_depot '1718 E0 fige\n1718 E0 fige\n1718 SP1 fige\n1718 SP1 fige\n'
verif "contrôle préalable : arrêt" '! bash "$Z/e1.sh" >/dev/null 2>&1'
verif "aucun appel réseau" '[ ! -s "$Z/appels.log" ]'
bash "$Z/e2.sh" >/dev/null 2>&1   # contrôle préalable contourné exprès : le garde-fou interne doit tenir seul
verif "secours : E0 téléchargé une seule fois" '[ "$(grep -c 1718/E0 "$Z/appels.log")" = 1 ]'
verif "secours : SP1 (échec) téléchargé une seule fois" '[ "$(grep -c 1718/SP1 "$Z/appels.log")" = 1 ]'
verif "secours : les deux doublons sont refusés" '[ "$(rapport | grep -c "déclaré deux fois")" = 2 ]'
verif "secours : le workflow s'arrêtera" 'grep -q "ARRET=3" "$Z/env"'

echo "2. Fichier figé modifié à la source : jamais écrasé, nouvelle version conservée avec le SHA-256 complet"
nouveau_depot '1718 E0 fige\n'; lancer; git add -A; G commit -qm a
avant=$(sha256sum analyste/donnees/1718-E0.csv); csv 1718/E0.csv "E0,01/01/18,15:00,A,B,9,9"; lancer
verif "fichier figé intact" '[ "$(sha256sum analyste/donnees/1718-E0.csv)" = "$avant" ]'
verif "version conservée nommée avec le SHA-256 complet (64 caractères)" 'ls analyste/donnees/versions/ | grep -Eq "^1718-E0\.[0-9-]{10}\.[0-9a-f]{64}\.csv$"'
verif "arrêt demandé" 'grep -q "ARRET=1" "$Z/env"'
verif "garde-fous satisfaits (ajouts seulement, rapport précédent non écrasé)" 'bash "$Z/e3.sh" >/dev/null 2>&1' 
bash "$Z/e4.sh" >/dev/null 2>&1
verif "preuves enregistrées : nouvelle version, registre et rapport dans le commit" 'git show --name-only --format= HEAD | grep -q "^analyste/donnees/versions/1718-E0\." && git show --name-only --format= HEAD | grep -q REGISTRE.tsv && git show --name-only --format= HEAD | grep -q "rapports/rapport-"'
verif "fichier figé absent du commit et identique dans l'historique" '! git show --name-only --format= HEAD | grep -qx analyste/donnees/1718-E0.csv && [ "$(git show HEAD:analyste/donnees/1718-E0.csv | sha256sum | cut -d" " -f1)" = "${avant%% *}" ]'
verif "dernière étape : se déclenche (ARRET ≠ 0) et finit en échec" '[ "$COND" = "env.ARRET != '"'"'0'"'"'" ] && ! bash "$Z/e5.sh" >/dev/null 2>&1' 

echo "3. Contrôle préalable : figé altéré, figé manquant, version altérée → arrêt sans téléchargement"
git add -A; G commit -qm b --allow-empty
echo x >> analyste/donnees/1718-E0.csv; : > "$Z/appels.log"
verif "figé altéré → arrêt" '! bash "$Z/e1.sh" >/dev/null 2>&1'; git checkout -q analyste/donnees/1718-E0.csv
rm analyste/donnees/1718-E0.csv; verif "figé manquant → arrêt" '! bash "$Z/e1.sh" >/dev/null 2>&1'; git checkout -q analyste/donnees/1718-E0.csv
v=$(ls analyste/donnees/versions/*.csv | head -1); echo y >> "$v"; verif "version conservée altérée → arrêt" '! bash "$Z/e1.sh" >/dev/null 2>&1'; git checkout -q "$v"
verif "aucun téléchargement pendant ces contrôles" '[ ! -s "$Z/appels.log" ]'

echo "4. Partiels : deux fichiers distincts au contenu identique ne sont pas confondus"
csv 2627/F1.csv "X,1,1,P,Q,0,0"; cp "$Z/srv/2627/F1.csv" "$Z/srv/2627/D1.csv"
nouveau_depot '2627 F1 partiel\n2627 D1 partiel\n'; lancer
verif "deux versions conservées (F1 et D1)" '[ "$(ls analyste/donnees/versions/*.csv | wc -l)" = 2 ]'
lancer; verif "relance : reconnues par nom ET empreinte, rien de dupliqué" '[ "$(ls analyste/donnees/versions/*.csv | wc -l)" = 2 ] && [ "$(wc -l < analyste/donnees/versions/REGISTRE.tsv)" = 2 ]'

echo "5. Format : page d'erreur et colonne manquante refusées"
printf '<html>erreur</html>\n' > "$Z/srv/1718/I1.csv"; printf 'Div,Date,HomeTeam,AwayTeam,FTHG\n' > "$Z/srv/1718/D1.csv"
nouveau_depot '1718 I1 fige\n1718 D1 fige\n'; lancer
verif "aucun des deux n'est enregistré" '[ ! -e analyste/donnees/1718-I1.csv ] && [ ! -e analyste/donnees/1718-D1.csv ]'
verif "motifs indiqués dans le rapport" 'rapport | grep -q "en-tête inattendu" && rapport | grep -q "colonnes absentes : FTAG"' 
bash "$Z/e3.sh" >/dev/null 2>&1 && bash "$Z/e4.sh" >/dev/null 2>&1
verif "source refusée : rapport enregistré, aucun CSV enregistré, échec final" 'git show --name-only --format= HEAD | grep -q "rapports/rapport-" && ! git show --name-only --format= HEAD | grep -q "\.csv$" && grep -q "ARRET=2" "$Z/env"' 

echo "6. Structure du registre et des empreintes : chaque écart arrête tout avant téléchargement"
csv 1718/E0.csv "E0,01/01/18,15:00,A,B,1,0"; csv 2627/F1.csv "F1,01/09/26,20:00,P,Q,2,2"
nouveau_depot '1718 E0 fige\n2627 F1 partiel\n'; lancer; G add -A; G commit -qm etat
verif "état conforme accepté" 'bash "$Z/e1.sh" >/dev/null 2>&1'
R=analyste/donnees/versions/REGISTRE.tsv; S=analyste/donnees/SHA256SUMS; v1=$(cut -f4 $R | head -1)
casser(){ : > "$Z/appels.log"; eval "$2"; verif "$1 → arrêt" '! bash "$Z/e1.sh" >/dev/null 2>&1'; remettre; }
casser "registre : 4 colonnes au lieu de 5" 'sed -i "s/\tpartiel$//" $R'
casser "registre : 6 colonnes" 'sed -i "s/partiel$/partiel\tx/" $R'
casser "registre : entrée en double" 'head -1 $R >> $R'
casser "registre : fichier référencé absent" 'rm analyste/donnees/versions/$v1'
casser "registre : nom du fichier conservé incohérent avec la ligne" 'sed -i "s/\t2627-F1\.csv\t/\t2627-D1.csv\t/" $R'
casser "registre : statut inconnu" 'sed -i "s/partiel$/brouillon/" $R'
casser "registre : « différent du figé » citant une autre empreinte" 'sed -i "s/partiel$/different_du_fige:$(printf "0%.0s" {1..64})/" $R'
casser "versions/ : fichier orphelin hors registre" 'echo z > analyste/donnees/versions/intrus.csv'
casser "SHA256SUMS : nom en double" 'head -1 $S >> $S'
casser "SHA256SUMS : ligne mal formée" 'echo "abc 1718-E0.csv" >> $S'
casser "fichier figé sans empreinte" 'cp analyste/donnees/1718-E0.csv analyste/donnees/1718-D1.csv'
l1=$(head -1 $R); d1=$(cut -f1 <<<"$l1")
dater(){ sed -i "1s/$d1/$1/g" $R; mv analyste/donnees/versions/$v1 analyste/donnees/versions/${v1/$d1/$1}; }
casser "registre : date impossible (30 février), ligne par ailleurs cohérente" 'dater 2026-02-30'
casser "registre : date dans le futur" 'dater 2099-01-01'
casser "rapports/ : nom inattendu" 'echo r > analyste/donnees/rapports/rapport-final.md'
casser "rapports/ : heure impossible dans le nom" 'echo r > analyste/donnees/rapports/rapport-2026-12-15T256000Z.md'
casser "rapports/ : fichier caché" 'echo r > analyste/donnees/rapports/.notes'
verif "aucun téléchargement pendant ces contrôles" '[ ! -s "$Z/appels.log" ]'

echo "7. Changements inattendus avant enregistrement : seuls les ajouts prévus passent"
csv 2627/F1.csv "F1,01/09/26,20:00,P,Q,2,2\nF1,08/09/26,20:00,Q,P,0,1"
saboter(){ lancer; eval "$2"; verif "$1 → refusé" '! bash "$Z/e3.sh" >/dev/null 2>&1'; remettre; }
lancer; verif "ajouts prévus (nouvelle version, ligne de registre, rapport) → acceptés" 'bash "$Z/e3.sh" >/dev/null 2>&1'
verif "index final : ajouts et fin des empreintes seulement → enregistré" 'bash "$Z/e4.sh" >/dev/null 2>&1 && [ "$(git log --oneline | wc -l)" = 3 ]'
git reset -q --hard HEAD~1; git clean -fdq
saboter "suppression d'un fichier figé" 'rm analyste/donnees/1718-E0.csv'
saboter "modification d'une version conservée" 'echo y >> analyste/donnees/versions/$v1'
saboter "réécriture d'une ligne existante de SHA256SUMS" 'sed -i "1s/^./0/" $S'
saboter "suppression d'une ligne du registre" 'sed -i 1d $R'
saboter "fichier inattendu dans les données" 'echo n > analyste/donnees/notes.txt'
saboter "changement hors des données" 'echo y >> README.md'
saboter "fichier figé ajouté sans ligne d'empreinte" 'cp analyste/donnees/1718-E0.csv analyste/donnees/1718-D1.csv'
saboter "ligne de registre ajoutée sans fichier" 'printf "2026-01-01\t2627-D1.csv\t%s\t2627-D1.2026-01-01.%s.csv\tpartiel\n" $(printf "a%.0s" {1..64}) $(printf "a%.0s" {1..64}) >> $R'
saboter "rapport supplémentaire au nom inattendu" 'echo r > analyste/donnees/rapports/bilan.md'
saboter "fichier de version ajouté sans ligne de registre" 'echo z > analyste/donnees/versions/2627-D1.2026-01-01.$(printf "b%.0s" {1..64}).csv'

echo "8. fichiers.txt : toute ligne invalide arrête tout avant le moindre appel réseau"
nouveau_depot '# commentaire\n\n1718 E0 fige\n2526 SP1 fige\n2627 F1 partiel\n'
verif "liste conforme, avec commentaire et ligne vide → acceptée" 'bash "$Z/e1.sh" >/dev/null 2>&1'
liste(){ printf '%b' "$2" > analyste/fichiers.txt; : > "$Z/appels.log"; verif "$1 → arrêt sans appel réseau" '! bash "$Z/e1.sh" >/dev/null 2>&1 && [ ! -s "$Z/appels.log" ]'; }
liste "saison non consécutive (1820)" '1820 E0 fige\n'
liste "saison hors plage (1617)" '1617 E0 fige\n'
liste "saison future (2728)" '2728 E0 partiel\n'
liste "saison à 5 chiffres" '17181 E0 fige\n'
liste "championnat non autorisé (E1)" '1718 E1 fige\n'
liste "championnat en minuscules (e0)" '1718 e0 fige\n'
liste "statut inconnu (figé avec accent)" '1718 E0 figé\n'
liste "saison terminée marquée partiel" '2526 E0 partiel\n'
liste "saison en cours marquée fige" '2627 E0 fige\n'
liste "2 champs" '1718 E0\n'
liste "4 champs" '1718 E0 fige x\n'
liste "tabulation au lieu d'un espace" '1718\tE0 fige\n'
liste "double espace" '1718  E0 fige\n'
liste "espace en fin de ligne" '1718 E0 fige \n'
liste "espace en début de ligne" ' 1718 E0 fige\n'
liste "fin de ligne Windows" '1718 E0 fige\r\n'
liste "dernière ligne sans fin de ligne" '1718 E0 fige'
liste "aucune entrée (commentaires seulement)" '# rien\n'
liste "une seule ligne invalide parmi des valides" '1718 E0 fige\n1718 XX fige\n1819 E0 fige\n'
rm analyste/fichiers.txt; : > "$Z/appels.log"; verif "fichiers.txt absent → arrêt sans appel réseau" '! bash "$Z/e1.sh" >/dev/null 2>&1 && [ ! -s "$Z/appels.log" ]'

echo; echo "$OK vérifications réussies, $KO échec(s)."; rm -rf "$Z"; [ "$KO" = 0 ]
