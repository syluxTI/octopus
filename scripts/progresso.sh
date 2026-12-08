#!/usr/bin/env bash
# Registra o andamento do desenvolvimento em .progresso/
# (para acompanhar, use ./scripts/acompanhar.sh)
#
#   scripts/progresso.sh log        <quem> <mensagem...>          acrescenta uma linha na linha do tempo
#                                                                  (se <quem> for um agente cadastrado, atualiza o "último registro" dele)
#   scripts/progresso.sh etapa      <n> <pendente|andamento|concluida|bloqueada> [nota...]
#   scripts/progresso.sh previsao   <n> <janela>                   prazo de uma onda (ex.: "17:15–18:15")
#   scripts/progresso.sh percentual <n> <0-100>                    percentual concluído de uma onda
#   scripts/progresso.sh agente-novo <nome> <onda> <prazo> <tarefa...>
#                                                                  cadastra um agente (prazo no formato "dd/mm HH:MM")
#   scripts/progresso.sh agente     <nome> <aguardando|trabalhando|revisao|concluido|falhou> [nota...]
#   scripts/progresso.sh conclusao  <texto...>                     previsão de conclusão geral
#   scripts/progresso.sh agora      <texto...>                     o que está sendo feito neste momento
#   scripts/progresso.sh ambiente   <texto...>                     endereços do ambiente local no ar
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIR="$ROOT/.progresso"
LOG="$DIR/progresso.log"
ETAPAS="$DIR/etapas.tsv"
AGENTES="$DIR/agentes.tsv"
mkdir -p "$DIR"
touch "$ETAPAS" "$AGENTES"

ts() { date '+%d/%m %H:%M:%S'; }
# Tabulações e quebras de linha virariam colunas/linhas novas nos .tsv: troca por espaço.
limpo() { printf '%s' "$*" | tr '\t\n\r' '   '; }

# Altera a coluna <col> da linha cuja 1ª coluna é <chave>, no arquivo <arq> com <ncols> colunas.
# O valor vai por variável de ambiente (awk -v interpretaria barras invertidas).
set_col() {
  local arq="$1" chave="$2" col="$3" val="$4" ncols="$5"
  (
    flock 9
    CHAVE="$chave" VAL="$val" awk -F'\t' -v OFS='\t' -v col="$col" -v ncols="$ncols" \
      '{ while (NF < ncols) $(NF + 1) = "" } $1 == ENVIRON["CHAVE"] { $col = ENVIRON["VAL"] } { print }' \
      "$arq" >"$arq.tmp"
    mv "$arq.tmp" "$arq"
  ) 9>"$DIR/.lock"
}

existe() { awk -F'\t' -v k="$2" '$1 == k { achou = 1 } END { exit achou ? 0 : 1 }' "$1"; }

cmd="${1:-}"
shift || true

case "$cmd" in
  log)
    quem="${1:?informe quem está registrando}"
    shift
    msg="$(limpo "$*")"
    printf '%s | %-20s | %s\n' "$(ts)" "$quem" "$msg" >>"$LOG"
    # Colunas de agentes.tsv: 1 nome, 2 onda, 3 situação, 4 prazo, 5 tarefa, 6 atualizado, 7 último registro.
    if existe "$AGENTES" "$quem"; then
      set_col "$AGENTES" "$quem" 6 "$(date '+%H:%M')" 7
      set_col "$AGENTES" "$quem" 7 "$msg" 7
    fi
    ;;
  etapa)
    n="${1:?informe o número da onda}"
    st="${2:?informe a situação}"
    shift 2
    nota="$(limpo "$*")"
    # Colunas de etapas.tsv: 1 nº, 2 nome, 3 situação, 4 nota, 5 prazo, 6 percentual.
    set_col "$ETAPAS" "$n" 3 "$st" 6
    set_col "$ETAPAS" "$n" 4 "$nota" 6
    printf '%s | %-20s | ONDA %s -> %s%s\n' "$(ts)" "coordenacao" "$n" "$st" "${nota:+ — $nota}" >>"$LOG"
    ;;
  previsao)
    n="${1:?informe o número da onda}"
    shift
    set_col "$ETAPAS" "$n" 5 "$(limpo "$*")" 6
    ;;
  percentual)
    n="${1:?informe o número da onda}"
    pct="${2:?informe o percentual (0-100)}"
    set_col "$ETAPAS" "$n" 6 "$pct" 6
    ;;
  agente-novo)
    nome="${1:?informe o nome do agente}"
    onda="${2:?informe a onda}"
    prazo="${3:?informe o prazo (dd/mm HH:MM)}"
    shift 3
    tarefa="$(limpo "$*")"
    (
      flock 9
      NOME="$nome" awk -F'\t' '$1 != ENVIRON["NOME"]' "$AGENTES" >"$AGENTES.tmp"
      printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$nome" "$onda" "aguardando" "$prazo" "$tarefa" "" "" >>"$AGENTES.tmp"
      mv "$AGENTES.tmp" "$AGENTES"
    ) 9>"$DIR/.lock"
    ;;
  agente)
    nome="${1:?informe o nome do agente}"
    st="${2:?informe a situação}"
    shift 2
    nota="$(limpo "$*")"
    existe "$AGENTES" "$nome" || { echo "agente não cadastrado: $nome (use agente-novo)" >&2; exit 2; }
    set_col "$AGENTES" "$nome" 3 "$st" 7
    set_col "$AGENTES" "$nome" 6 "$(date '+%H:%M')" 7
    if [ -n "$nota" ]; then set_col "$AGENTES" "$nome" 7 "$nota" 7; fi
    printf '%s | %-20s | %s%s\n' "$(ts)" "$nome" "$st" "${nota:+ — $nota}" >>"$LOG"
    ;;
  conclusao)
    printf '%s\n' "$*" >"$DIR/previsao.txt"
    printf '%s | %-20s | Previsão de conclusão: %s\n' "$(ts)" "coordenacao" "$*" >>"$LOG"
    ;;
  agora)
    printf '%s\n' "$*" >"$DIR/agora.txt"
    ;;
  ambiente)
    printf '%s\n' "$*" >"$DIR/ambiente.txt"
    printf '%s | %-20s | Ambiente local: %s\n' "$(ts)" "coordenacao" "$*" >>"$LOG"
    ;;
  *)
    echo "uso: progresso.sh log|etapa|previsao|percentual|agente-novo|agente|conclusao|agora|ambiente ..." >&2
    exit 2
    ;;
esac
