#!/usr/bin/env bash
# Painel de acompanhamento do desenvolvimento do Octopus pelo terminal.
#
#   ./scripts/acompanhar.sh            painel ao vivo (ondas + agentes + prazos + últimos eventos), atualiza a cada 2s
#   ./scripts/acompanhar.sh log        linha do tempo completa, em modo "tail -f"
#   ./scripts/acompanhar.sh uma-vez    imprime o painel uma única vez
#   ./scripts/acompanhar.sh agentes    só a tabela de agentes (todas as ondas)
#
# Variáveis opcionais: LINHAS=14 (quantos eventos mostrar), INTERVALO=2 (segundos),
#                      TODOS=1 (mostra agentes de todas as ondas, não só os da onda em andamento)
#
# Os dados ficam em .progresso/ e são gravados por scripts/progresso.sh (coordenação e agentes).

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIR="$ROOT/.progresso"

# "dd/mm HH:MM" -> segundos desde a época (ano corrente). Vazio se o formato não bater.
prazo_epoch() {
  local d m hm
  IFS='/ ' read -r d m hm <<<"$1"
  [[ "$d" =~ ^[0-9]{1,2}$ && "$m" =~ ^[0-9]{1,2}$ && "$hm" =~ ^[0-9]{1,2}:[0-9]{2}$ ]] || return 0
  date -d "$(date +%Y)-$m-$d $hm" +%s 2>/dev/null
}

# Diferença em minutos, em texto: "faltam 25 min", "faltam 1h10", "atrasado 8 min".
folga() {
  local alvo="$1" agora min
  agora=$(date +%s)
  min=$(((alvo - agora) / 60))
  if [ "$min" -ge 0 ]; then
    if [ "$min" -ge 60 ]; then printf 'faltam %dh%02d' $((min / 60)) $((min % 60)); else printf 'faltam %d min' "$min"; fi
  else
    min=$((-min))
    if [ "$min" -ge 60 ]; then printf 'atrasado %dh%02d' $((min / 60)) $((min % 60)); else printf 'atrasado %d min' "$min"; fi
  fi
}

# Ondas que aparecem na tabela de agentes: a(s) em andamento; se nenhuma, a última com agentes.
ondas_visiveis() {
  if [ "${TODOS:-0}" = "1" ]; then awk -F'\t' '{ print $2 }' "$DIR/agentes.tsv" 2>/dev/null | sort -u; return; fi
  local ativas
  ativas=$(awk -F'\t' '$3 == "andamento" { print $1 }' "$DIR/etapas.tsv" 2>/dev/null)
  if [ -n "$ativas" ]; then printf '%s\n' "$ativas"; else awk -F'\t' '{ u = $2 } END { if (u != "") print u }' "$DIR/agentes.tsv" 2>/dev/null; fi
}

agentes() {
  local visiveis linhas=0
  visiveis=" $(ondas_visiveis | tr '\n' ' ')"
  printf '\n\033[1m Agentes\033[0m\033[2m (onda em andamento · todos: ./scripts/acompanhar.sh agentes)\033[0m\n'
  printf '\033[2m     ONDA  AGENTE              SITUAÇÃO     PRAZO        FOLGA             TAREFA / ÚLTIMO REGISTRO\033[0m\n'
  while IFS=$'\t' read -r nome onda st prazo tarefa atualizado nota; do
    [ -n "$nome" ] || continue
    case "$visiveis" in *" $onda "*) ;; *) continue ;; esac
    local ic='[ ]' cor='\033[2m' extra='' alvo
    case "$st" in
      trabalhando) ic='[>]'; cor='\033[1;33m' ;;
      revisao)     ic='[~]'; cor='\033[36m' ;;
      concluido)   ic='[x]'; cor='\033[32m' ;;
      falhou)      ic='[!]'; cor='\033[31m' ;;
    esac
    if [ "$st" = "trabalhando" ] || [ "$st" = "aguardando" ] || [ "$st" = "revisao" ]; then
      alvo=$(prazo_epoch "$prazo")
      if [ -n "$alvo" ]; then
        extra=$(folga "$alvo")
        case "$extra" in atrasado*) [ "$st" = "aguardando" ] || cor='\033[1;31m' ;; esac
      fi
    fi
    printf " ${cor}%s %-5s %-19s %-12s %-12s %-17s %s\033[0m\n" "$ic" "$onda" "$nome" "$st" "$prazo" "$extra" "$tarefa"
    if [ -n "$nota" ]; then printf '\033[2m                                                                          └ %s %s\033[0m\n' "$atualizado" "$nota"; fi
    linhas=$((linhas + 1))
  done <"$DIR/agentes.tsv" 2>/dev/null
  [ "$linhas" -gt 0 ] || printf '  \033[2m(nenhum agente em execução nesta onda)\033[0m\n'
}

painel() {
  printf '\033[1m Octopus — um vídeo, todos os perfis · desenvolvimento em ondas com multiagentes\033[0m\n'
  printf ' %s\n\n' "$(date '+%d/%m/%Y %H:%M:%S')"
  printf '\033[2m     ONDA  SITUAÇÃO   PROGRESSO         PRAZO          DESCRIÇÃO\033[0m\n'
  awk -F'\t' '
    function barra(p,   i, n, b) { n = int(p / 10 + 0.5); b = ""; for (i = 1; i <= 10; i++) b = b (i <= n ? "█" : "░"); return b }
    {
      ic = "[ ]"; cor = "\033[2m"
      if ($3 == "andamento")      { ic = "[>]"; cor = "\033[1;33m" }
      else if ($3 == "concluida") { ic = "[x]"; cor = "\033[32m" }
      else if ($3 == "bloqueada") { ic = "[!]"; cor = "\033[31m" }
      p = ($6 == "" ? 0 : $6 + 0); if ($3 == "concluida") p = 100
      soma += p; n++
      printf " %s%s %-5s %-10s %s %3d%%  %-14s %s\033[0m", cor, ic, $1, $3, barra(p), p, $5, $2
      if ($4 != "") printf "\033[2m — %s\033[0m", $4
      printf "\n"
    }
    END { if (n > 0) { t = soma / n; printf "\n \033[1mPROGRESSO GERAL:\033[0m \033[1;36m%s %3d%%\033[0m\n", barra(t), int(t + 0.5) } }
  ' "$DIR/etapas.tsv" 2>/dev/null
  printf '\n\033[1m Conclusão prevista:\033[0m \033[1;36m%s\033[0m\n' "$(cat "$DIR/previsao.txt" 2>/dev/null || echo 'a definir')"
  printf '\033[1m Agora:\033[0m %s\n' "$(cat "$DIR/agora.txt" 2>/dev/null)"
  if [ -s "$DIR/ambiente.txt" ]; then
    printf '\033[1m Ambiente local:\033[0m %s\n' "$(cat "$DIR/ambiente.txt")"
  fi
  agentes
  printf '\n\033[1m Últimos eventos\033[0m\033[2m (linha do tempo completa: ./scripts/acompanhar.sh log)\033[0m\n'
  tail -n "${LINHAS:-14}" "$DIR/progresso.log" 2>/dev/null
}

case "${1:-painel}" in
  log)
    exec tail -n 200 -F "$DIR/progresso.log"
    ;;
  uma-vez)
    painel
    ;;
  agentes)
    TODOS=1 agentes
    ;;
  *)
    trap 'printf "\033[?25h"; exit 0' INT TERM
    printf '\033[?25l'
    while true; do
      saida="$(painel)"
      clear
      printf '%s\n' "$saida"
      sleep "${INTERVALO:-2}"
    done
    ;;
esac
