#!/usr/bin/env bash
# Avant enregistrement : n'accepte que les changements prévus par le téléchargement.
# Autorisé : nouveaux fichiers figés, nouvelles versions, un nouveau rapport, et des AJOUTS en fin de SHA256SUMS / REGISTRE.tsv.
# Refusé : toute suppression, tout renommage, toute modification d'un fichier existant, tout fichier inattendu, tout changement hors des données.
set -uo pipefail
D=analyste/donnees; V=$D/versions; err=0; T=$'\t'
e(){ echo "REFUS : $*"; err=1; }
Z=$(mktemp -d); trap 'rm -rf "$Z"' EXIT
ajoutees(){ # écrit dans $2 les lignes ajoutées en fin de $1 ; refuse si le début diffère de la version enregistrée
  : > "$2"; [ -e "$1" ] || return 0
  if git cat-file -e "HEAD:$1" 2>/dev/null; then
    git show "HEAD:$1" > "$Z/avant"; n=$(wc -c < "$Z/avant")
    if [ "$(wc -c < "$1")" -lt "$n" ] || ! cmp -s -n "$n" "$Z/avant" "$1"; then e "$1 : contenu existant modifié ou retiré (seul l'ajout en fin est permis)"; return 0; fi
    tail -c +"$((n+1))" "$1" > "$2"
  else cat "$1" > "$2"; fi; }

figes=(); versions=(); rapports=()
while IFS= read -r l; do
  x=${l:0:2}; p=${l:3}
  case "$x|$p" in
    "??|$D/SHA256SUMS"|" M|$D/SHA256SUMS"|"??|$V/REGISTRE.tsv"|" M|$V/REGISTRE.tsv") ;;
    "??|$D/rapports/"*) [[ "${p##*/}" =~ ^rapport-[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{6}Z(-[1-9][0-9]*)?\.md$ ]] && rapports+=("$p") || e "nom de rapport inattendu : $p";;
    "??|$V/"*.csv) versions+=("${p##*/}");;
    "??|$D/"*.csv) [ "${p%/*}" = "$D" ] && figes+=("${p##*/}") || e "fichier inattendu : $p";;
    *) e "changement inattendu ($x) : $p";;
  esac
done < <(git status --porcelain=v1 --untracked-files=all --no-renames)

ajoutees "$D/SHA256SUMS" "$Z/s"; ajoutees "$V/REGISTRE.tsv" "$Z/r"
nf=$(cut -c67- "$Z/s" | sort); nv=$(cut -f4 "$Z/r" | sort)
[ "$nf" = "$(printf '%s\n' "${figes[@]+"${figes[@]}"}" | grep . | sort)" ] || e "les nouveaux fichiers figés ne correspondent pas exactement aux lignes ajoutées dans SHA256SUMS"
[ "$nv" = "$(printf '%s\n' "${versions[@]+"${versions[@]}"}" | grep . | sort)" ] || e "les nouvelles versions ne correspondent pas exactement aux lignes ajoutées au registre"
[ "${#rapports[@]}" -le 1 ] || e "plus d'un nouveau rapport"

bash "$(dirname "$0")/verifier-donnees.sh" "$D" >/dev/null || e "structure ou intégrité non conforme après téléchargement"
[ "$err" = 0 ] && echo "Changements conformes : ajouts uniquement." || echo "ARRÊT : rien n'est enregistré."
exit "$err"
