#!/usr/bin/env bash
# Vérifie analyste/fichiers.txt AVANT tout appel réseau. Lecture seule. Code de sortie 1 au moindre écart.
# Format strict d'une entrée : « SAISON CHAMPIONNAT STATUT », un seul espace entre les champs, rien d'autre.
# Seules les lignes vides et les lignes commençant par « # » sont ignorées.
set -uo pipefail
L=${1:-analyste/fichiers.txt}; err=0; n=0; i=0; declare -A vus=()
PREMIERE=1718; COURANTE=2627          # saisons autorisées : 2017-18 à 2026-27 ; seule la saison en cours est partielle
e(){ echo "ERREUR : $*"; err=1; }
[ -f "$L" ] || { echo "ERREUR : $L absent. Rien n'est téléchargé."; exit 1; }
[ ! -s "$L" ] || [ "$(tail -c1 "$L" | od -An -c | tr -d ' ')" = '\n' ] || e "dernière ligne sans fin de ligne"
grep -q $'\r' "$L" && e "fins de ligne Windows (CR) interdites"
while IFS= read -r l || [ -n "$l" ]; do i=$((i+1))
  case "$l" in ''|'#'*) continue;; esac
  if [[ "$l" =~ ^([0-9]{2})([0-9]{2})\ (E0|SP1|I1|D1|F1)\ (fige|partiel)$ ]]; then
    s="${BASH_REMATCH[1]}${BASH_REMATCH[2]}"; c=${BASH_REMATCH[3]}; st=${BASH_REMATCH[4]}
    a=$((10#${BASH_REMATCH[1]})); b=$((10#${BASH_REMATCH[2]}))
    if [ "$b" -ne $(( (a+1) % 100 )) ] || [[ "$s" < "$PREMIERE" ]] || [[ "$s" > "$COURANTE" ]]; then e "ligne $i : saison non autorisée : $s"
    elif [ "$s" = "$COURANTE" ] && [ "$st" != partiel ]; then e "ligne $i : la saison en cours $s doit être « partiel »"
    elif [ "$s" != "$COURANTE" ] && [ "$st" != fige ]; then e "ligne $i : la saison terminée $s doit être « fige »"; fi
    k="$s $c"; [ -n "${vus[$k]:-}" ] && e "ligne $i : entrée en double ($k, déjà ligne ${vus[$k]})"; vus[$k]=$i; n=$((n+1))
  else e "ligne $i mal formée : « $l » (attendu : SAISON CHAMPIONNAT fige|partiel)"; fi
done < "$L"
[ "$n" -gt 0 ] || e "aucune entrée"
[ "$err" = 0 ] && echo "fichiers.txt : $n entrée(s) conforme(s)." || echo "ARRÊT : fichiers.txt non conforme. Rien n'est téléchargé."
exit "$err"
