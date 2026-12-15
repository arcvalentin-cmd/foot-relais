#!/usr/bin/env bash
# Vérifie la structure et l'intégrité des données figées et des versions conservées.
# Lecture seule : ne modifie, ne répare et ne télécharge rien. Code de sortie 1 au moindre écart.
set -uo pipefail
D=${1:-analyste/donnees}; V=$D/versions; T=$'\t'; err=0
e(){ echo "ERREUR : $*"; err=1; }
NOM='[0-9]{4}-[A-Z0-9]{1,4}'; DATE='[0-9]{4}-[0-9]{2}-[0-9]{2}'; H='[0-9a-f]{64}'

# --- SHA256SUMS : « empreinte, deux espaces, nom », une ligne par fichier figé ---
S=$D/SHA256SUMS
if [ -e "$S" ]; then
  [ ! -s "$S" ] || [ "$(tail -c1 "$S" | od -An -c | tr -d ' ')" = '\n' ] || e "SHA256SUMS : dernière ligne sans fin de ligne"
  grep -nvE "^$H  $NOM\.csv\$" "$S" | sed 's/^/SHA256SUMS ligne mal formée : /' | grep . && err=1
  cut -c67- "$S" | sort | uniq -d | sed 's/^/SHA256SUMS : nom en double : /' | grep . && err=1
  [ ! -s "$S" ] || ( cd "$D" && sha256sum --check --strict --quiet SHA256SUMS ) || e "SHA256SUMS : un fichier figé manque ou ne correspond plus à son empreinte"
fi
for f in "$D"/*.csv; do [ -e "$f" ] || continue; n=${f##*/}
  grep -qE "^$H  ${n//./\\.}\$" "$S" 2>/dev/null || e "fichier figé sans empreinte enregistrée : $n"; done

# --- versions/REGISTRE.tsv : date, nom logique, empreinte, fichier conservé, statut ---
R=$V/REGISTRE.tsv
if [ -e "$R" ]; then
  [ ! -s "$R" ] || [ "$(tail -c1 "$R" | od -An -c | tr -d ' ')" = '\n' ] || e "REGISTRE : dernière ligne sans fin de ligne"
  awk -F'\t' 'NF!=5{print "REGISTRE ligne " NR " : " NF " colonnes au lieu de 5"}' "$R" | grep . && err=1
  # le nom du fichier conservé doit être exactement nom.date.empreinte.csv, avec la date et l'empreinte de la même ligne
  grep -nvE "^($DATE)$T($NOM)\.csv$T($H)$T\2\.\1\.\3\.csv$T(partiel|different_du_fige:$H)\$" "$R" | sed 's/^/REGISTRE ligne mal formée : /' | grep . && err=1
  cut -f2,3 "$R" | sort | uniq -d | sed 's/^/REGISTRE : entrée en double (nom + empreinte) : /' | grep . && err=1
  cut -f4 "$R" | sort | uniq -d | sed 's/^/REGISTRE : fichier conservé cité deux fois : /' | grep . && err=1
  awk -F'\t' 'NF==5{print $3"  "$4}' "$R" > "${TMPDIR:-/tmp}/versions.sha.$$"
  [ ! -s "$R" ] || ( cd "$V" && sha256sum --check --strict --quiet "${TMPDIR:-/tmp}/versions.sha.$$" ) || e "REGISTRE : une version conservée manque ou est altérée"
  rm -f "${TMPDIR:-/tmp}/versions.sha.$$"
  # chaque date doit être une date réelle du calendrier, et pas dans le futur
  auj=$(date -u +%F)
  while IFS= read -r dt; do
    [ "$(date -u -d "$dt" +%F 2>/dev/null)" = "$dt" ] || e "REGISTRE : date impossible : $dt"
    [[ "$dt" > "$auj" ]] && e "REGISTRE : date dans le futur : $dt"
  done < <(cut -f1 "$R" | grep -E "^$DATE\$")
  # une version « différente du figé » doit citer l'empreinte réellement enregistrée pour ce figé
  while IFS="$T" read -r _ n _ _ st; do case "$st" in different_du_fige:*)
    grep -qxF "${st#different_du_fige:}  $n" "$S" 2>/dev/null || e "REGISTRE : $n cite une empreinte figée qui n'est pas celle de SHA256SUMS";; esac
  done < <(grep -E "different_du_fige" "$R")
fi
if [ -d "$V" ]; then for f in "$V"/*; do [ -e "$f" ] || continue; n=${f##*/}; [ "$n" = REGISTRE.tsv ] && continue
  cut -f4 "$R" 2>/dev/null | grep -qxF "$n" || e "fichier présent dans versions/ mais absent du registre : $n"; done; fi

# --- rapports/ : uniquement rapport-AAAA-MM-JJTHHMMSSZ.md (ou -N.md), avec une date et une heure réelles ---
if [ -d "$D/rapports" ]; then for f in "$D/rapports"/* "$D/rapports"/.[!.]*; do [ -e "$f" ] || continue; n=${f##*/}
  if [[ "$n" =~ ^rapport-([0-9]{4}-[0-9]{2}-[0-9]{2})T([0-9]{2})([0-9]{2})([0-9]{2})Z(-[1-9][0-9]*)?\.md$ ]]; then
    m=("${BASH_REMATCH[@]}"); [ "$(date -u -d "${m[1]} ${m[2]}:${m[3]}:${m[4]}" +%FT%H%M%SZ 2>/dev/null)" = "${m[1]}T${m[2]}${m[3]}${m[4]}Z" ] || e "rapport à la date ou à l'heure impossible : $n"
  else e "fichier inattendu dans rapports/ : $n"; fi; done; fi

[ "$err" = 0 ] && echo "Structure et intégrité : conformes." || echo "ARRÊT : données non conformes, rien n'est réparé."
exit "$err"
