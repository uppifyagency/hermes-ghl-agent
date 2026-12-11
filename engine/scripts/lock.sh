#!/bin/bash
# Il lock del cron, in quattro sottocomandi che l'agent puo' eseguire senza farsi bloccare.
#
#   scripts/cron-lock.sh take <slug|-> <fase>    prende il lock, o dice perche' no
#   scripts/cron-lock.sh phase <slug|-> <fase>   aggiorna slug e fase (deve essere tuo)
#   scripts/cron-lock.sh heartbeat                rinnova timestamp, solo se tuo
#   scripts/cron-lock.sh release                 cancella il lock, solo se tuo
#   scripts/cron-lock.sh show                    stampa lo stato, senza toccare niente
#
# La presa usa mkdir: la directory e' il compare-and-swap del filesystem. Il file di
# stato viene scritto in modo atomico dentro la directory, quindi due worker non possono
# entrambi vedere "assente" e diventare proprietari. Il vecchio file `.cron.lock` viene
# letto solo per compatibilita' e non viene piu' creato dai nuovi take.
set -u
cd "$(dirname "$0")/.." || exit 1

LOCK="${GHL_CRON_LOCK_FILE:-.cron.lock}"
LOCK_DIR="${LOCK}.d"
LOCK_STATE="$LOCK_DIR/state"
STALE_AFTER=14400          # 4 ore: oltre, la run precedente e' morta a meta'
OWNER="${GHL_CRON_OWNER:-}"
WORKER_PID="${GHL_CRON_WORKER_PID:-}"
WORKER_START=''

process_start() {
  case "$1" in ''|*[!0-9]*) return 1 ;; esac
  [ -r "/proc/$1/stat" ] || return 1
  # Riga 6 del lock: token leggibile dai vecchi worker; riga 7: starttime canonico.
  awk '{print $22; sub(/^.*\) /, ""); print $20}' "/proc/$1/stat"
}

stesso_processo() {
  local pid="$1" salvato="$2" attuale
  [ -n "$pid" ] && [ -n "$salvato" ] || return 1
  attuale=$(process_start "$pid") || return 1
  [[ "${attuale##*$'\n'}" == "${salvato##*$'\n'}" ]] && return 0
  # I record a sei righe usavano il campo di awk anche con spazi nel comm.
  [[ "$salvato" != *$'\n'* && "${attuale%%$'\n'*}" == "$salvato" ]]
}

# Una lettura JS ha trovato una directory senza state. Rileggi sotto lo stesso mutex:
# 20 = uno scrittore può ancora pubblicare state, 11 = la transazione è già finita.
if [ "${1:-}" = snapshot ]; then
  if [ -e "${LOCK}.mutex" ]; then
    exec 9<"${LOCK}.mutex" || exit 1
    flock -s -n -E 20 9 || exit "$?"
  fi
  if [ -d "$LOCK_DIR" ]; then
    [ -s "$LOCK_STATE" ] || exit 11
    cat "$LOCK_STATE"
  elif [ -f "$LOCK" ]; then
    cat "$LOCK"
  fi
  exit "$?"
fi

# I lock per cliente e gli slot stanno in .locks/: la cartella nasce alla prima presa.
mkdir -p "$(dirname "$LOCK")" || { echo "LOCK_MKDIR_FAILED"; exit 1; }

# Serializza ogni operazione sul lock, inclusi reclaim e release. Senza questo
# mutex, un worker vecchio poteva controllare il nonce e subito dopo cancellare
# o sovrascrivere il lock del nuovo proprietario.
exec 9>"${LOCK}.mutex" || { echo "LOCK_MUTEX_FAILED"; exit 1; }
flock -x 9 || { echo "LOCK_MUTEX_FAILED"; exit 1; }

if [ -z "$OWNER" ]; then
  echo "GHL_CRON_OWNER non impostato. Scegli un valore per questo turno e riusalo:"
  echo "  export GHL_CRON_OWNER=<id di sessione>"
  exit 2
fi

leggi() {
  PID=''; TS=''; SLUG=''; FASE=''
  WORKER_PID=''; WORKER_START=''
  if [ -d "$LOCK_DIR" ]; then
    if [ -s "$LOCK_STATE" ]; then
      { read -r PID; read -r TS; read -r SLUG; read -r FASE; } < "$LOCK_STATE" 2>/dev/null || return 1
      WORKER_PID=$(sed -n '5p' "$LOCK_STATE"); WORKER_START=$(sed -n '6,7p' "$LOCK_STATE")
    else
      # Abbiamo il flock esclusivo: nessuno sta più inizializzando questa directory.
      PID=''; TS=''; SLUG='-'; FASE='incompleto'
    fi
    return 0
  fi
  # Compatibilita' con un lock creato dalla versione precedente.
  [ -f "$LOCK" ] || return 1
  { read -r PID; read -r TS; read -r SLUG; read -r FASE; } < "$LOCK" 2>/dev/null
  return 0
}

eta() {
  # Una data illeggibile e' vecchissima; una data futura vale eta' zero.
  local t="$1" now then age
  [ -n "$t" ] || { echo 999999; return; }
  now=$(date +%s)
  then=$(date -d "$t" +%s 2>/dev/null) || { echo 999999; return; }
  [ -n "$then" ] || { echo 999999; return; }
  age=$((now - then))
  [ "$age" -lt 0 ] && age=0
  echo "$age"
}

scrivi_dir() {
  local slug="$1" fase="$2" tmp
  tmp="$LOCK_DIR/state.tmp.${BASHPID:-$$}"
  ( umask 077; printf '%s\n%s\n%s\n%s\n%s\n%s\n' "$OWNER" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$slug" "$fase" "$WORKER_PID" "$WORKER_START" > "$tmp" ) || return 1
  chmod 600 "$tmp" 2>/dev/null || true
  mv -f "$tmp" "$LOCK_STATE" || { rm -f "$tmp"; return 1; }
}

scrivi_legacy() {
  local slug="$1" fase="$2" tmp
  tmp="${LOCK}.tmp.${BASHPID:-$$}"
  ( umask 077; printf '%s\n%s\n%s\n%s\n' "$OWNER" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$slug" "$fase" > "$tmp" ) || return 1
  chmod 600 "$tmp" 2>/dev/null || true
  mv -f "$tmp" "$LOCK" || { rm -f "$tmp"; return 1; }
}

prendi_da_stale() {
  local slug="$1" fase="$2" reclaim
  reclaim="${LOCK_DIR}.reclaim.${OWNER}.${BASHPID:-$$}"
  if [ -d "$LOCK_DIR" ]; then
    mv "$LOCK_DIR" "$reclaim" 2>/dev/null || return 1
    if ! mkdir "$LOCK_DIR" 2>/dev/null; then
      rm -rf "$reclaim"
      return 1
    fi
    if ! scrivi_dir "$slug" "$fase"; then
      rm -rf "$LOCK_DIR"
      mv "$reclaim" "$LOCK_DIR" 2>/dev/null || true
      return 1
    fi
    rm -rf "$reclaim"
    return 0
  fi

  # Vecchio lock-file: lo spostiamo prima di creare la directory nuova.
  reclaim="${LOCK}.reclaim.${OWNER}.${BASHPID:-$$}"
  mv "$LOCK" "$reclaim" 2>/dev/null || return 1
  if ! mkdir "$LOCK_DIR" 2>/dev/null; then
    mv "$reclaim" "$LOCK" 2>/dev/null || true
    return 1
  fi
  if ! scrivi_dir "$slug" "$fase"; then
    rm -rf "$LOCK_DIR"
    mv "$reclaim" "$LOCK" 2>/dev/null || true
    return 1
  fi
  rm -f "$reclaim"
  return 0
}

case "${1:-}" in
  take)
    slug="${2:--}"; fase="${3:-raccolta}"
    if [ ! -f "$LOCK" ] && mkdir "$LOCK_DIR" 2>/dev/null; then
      if [ -n "$WORKER_PID" ]; then WORKER_START=$(process_start "$WORKER_PID") || { rmdir "$LOCK_DIR"; echo "WORKER_INVALID"; exit 1; }; fi
      if ! scrivi_dir "$slug" "$fase"; then
        rm -rf "$LOCK_DIR"
        echo "LOCK_WRITE_FAILED"
        exit 1
      fi
      echo "LOCK_TAKEN owner=$OWNER slug=$slug fase=$fase"
      exit 0
    fi
    if leggi; then
      age=$(eta "$TS")
      if [ "$PID" = "$OWNER" ]; then
        echo "LOCK_MINE_RESUME owner=$PID slug=$SLUG fase=$FASE age=$age"
        exit 10
      fi
      if stesso_processo "$WORKER_PID" "$WORKER_START"; then
        echo "LOCK_BUSY owner=$PID slug=$SLUG fase=$FASE age=$age worker=$WORKER_PID"
        exit 20
      fi
      # Un lock di manutenzione non scade: lo rilascia una persona (FASE_MANUTENZIONE in turno-tick.mjs).
      if [[ "$FASE" == manutenzione* ]]; then
        echo "LOCK_BUSY owner=$PID slug=$SLUG fase=$FASE age=$age manutenzione=held"
        exit 20
      fi
      # Gli slot contano processi vivi: un pid registrato e morto libera lo slot subito.
      morto=0
      if [ "${GHL_CRON_RECLAIM_DEAD:-}" = "1" ] && [ -n "$WORKER_PID" ]; then morto=1; fi
      if [ "$morto" = "0" ] && [ "$age" -lt "$STALE_AFTER" ]; then
        echo "LOCK_BUSY owner=$PID slug=$SLUG fase=$FASE age=$age"
        exit 20
      fi
      # Il worker puo' morire lasciando vivo il suo implement (lanciato detached): riprendere
      # il lock cancellerebbe implement.pid, e il prossimo implement scriverebbe insieme a lui.
      impl=$(sed -n 1p "$LOCK_DIR/implement.pid" 2>/dev/null); impl_avvio=$(sed -n 4p "$LOCK_DIR/implement.pid" 2>/dev/null)
      if stesso_processo "$impl" "$impl_avvio"; then
        echo "LOCK_BUSY owner=$PID slug=$SLUG fase=$FASE age=$age implement=$impl"
        exit 20
      fi
      if [ -z "$PID" ] && [ "$FASE" = incompleto ]; then
        if [ -e "$LOCK_DIR/implement.pid" ] && ! [[ "$impl" =~ ^[1-9][0-9]*$ && "$impl_avvio" =~ ^[0-9]+$ ]]; then
          echo "LOCK_BUSY implement=marcatore-illeggibile"
          exit 20
        fi
        WORKER_PID="${GHL_CRON_WORKER_PID:-}"; WORKER_START=''
        if [ -n "$WORKER_PID" ]; then WORKER_START=$(process_start "$WORKER_PID") || { echo "WORKER_INVALID"; exit 1; }; fi
        scrivi_dir "$slug" "$fase" || { echo "LOCK_WRITE_FAILED"; exit 1; }
        echo "LOCK_TAKEN_FROM_INCOMPLETE owner=$OWNER"
        # take non era arrivato al commit, oppure release aveva già rimosso state.
        exit 0
      fi
      if [ "${GHL_CRON_NO_RECLAIM:-}" = "1" ]; then
        echo "LOCK_BUSY owner=$PID slug=$SLUG fase=$FASE age=$age reclaim=disabled"
        exit 20
      fi
      echo "LOCK_STALE owner=$PID slug=$SLUG fase=$FASE age=$age"
      WORKER_PID="${GHL_CRON_WORKER_PID:-}"; WORKER_START=''
      if [ -n "$WORKER_PID" ]; then WORKER_START=$(process_start "$WORKER_PID") || { echo "WORKER_INVALID"; exit 1; }; fi
      if prendi_da_stale "$slug" "$fase"; then
        echo "LOCK_TAKEN_FROM_STALE owner=$OWNER"
        exit 11
      fi
      echo "LOCK_BUSY owner=$PID slug=$SLUG fase=$FASE reclaim=failed"
      exit 20
    fi
    # Directory appena comparsa ma stato non ancora riletto: fail closed.
    echo "LOCK_BUSY owner=__INITIALIZING__ slug=- fase=initializing age=0"
    exit 20
    ;;
  worker)
    target="${2:-}"
    start=$(process_start "$target") || { echo "WORKER_INVALID"; exit 1; }
    leggi || { echo "LOCK_MISSING"; exit 1; }
    [ "$PID" = "$OWNER" ] || { echo "LOCK_NOT_MINE owner=$PID expected=$OWNER"; exit 1; }
    if stesso_processo "$WORKER_PID" "$WORKER_START" && [ "$WORKER_PID" != "$target" ]; then echo "WORKER_BUSY worker=$WORKER_PID"; exit 1; fi
    [ -d "$LOCK_DIR" ] || { echo "WORKER_REQUIRES_DIRECTORY_LOCK"; exit 1; }
    WORKER_PID="$target"; WORKER_START="$start"
    scrivi_dir "$SLUG" "$FASE" || { echo "LOCK_WRITE_FAILED"; exit 1; }
    echo "WORKER owner=$OWNER pid=$WORKER_PID"
    ;;
  phase)
    slug="${2:--}"; fase="${3:-}"
    if [ -z "$fase" ]; then echo "uso: cron-lock.sh phase <slug|-> <fase>"; exit 2; fi
    leggi || { echo "LOCK_MISSING"; exit 1; }
    [ "$PID" = "$OWNER" ] || { echo "LOCK_NOT_MINE owner=$PID expected=$OWNER"; exit 1; }
    if [ -d "$LOCK_DIR" ]; then
      scrivi_dir "$slug" "$fase" || { echo "LOCK_WRITE_FAILED"; exit 1; }
    else
      scrivi_legacy "$slug" "$fase" || { echo "LOCK_WRITE_FAILED"; exit 1; }
    fi
    echo "PHASE owner=$OWNER slug=$slug fase=$fase"
    ;;
  heartbeat)
    leggi || { echo "LOCK_MISSING"; exit 1; }
    [ "$PID" = "$OWNER" ] || { echo "LOCK_NOT_MINE owner=$PID expected=$OWNER"; exit 1; }
    if [ -d "$LOCK_DIR" ]; then
      scrivi_dir "$SLUG" "$FASE" || { echo "LOCK_WRITE_FAILED"; exit 1; }
    else
      scrivi_legacy "$SLUG" "$FASE" || { echo "LOCK_WRITE_FAILED"; exit 1; }
    fi
    echo "HEARTBEAT owner=$OWNER slug=$SLUG fase=$FASE"
    ;;
  release)
    leggi || { echo "LOCK_ALREADY_GONE"; exit 0; }
    [ "$PID" = "$OWNER" ] || { echo "LOCK_NOT_MINE owner=$PID expected=$OWNER"; exit 1; }
    if [ -d "$LOCK_DIR" ]; then
      rm -rf "$LOCK_DIR" || { echo "LOCK_RELEASE_FAILED"; exit 1; }
    else
      rm -f "$LOCK" || { echo "LOCK_RELEASE_FAILED"; exit 1; }
    fi
    if [ -e "$LOCK_DIR" ] || [ -e "$LOCK" ]; then echo "LOCK_RELEASE_FAILED"; exit 1; fi
    echo "RELEASED owner=$OWNER"
    ;;
  show)
    leggi || { echo "LOCK_ABSENT"; exit 0; }
    echo "LOCK owner=$PID slug=$SLUG fase=$FASE age=$(eta "$TS")"
    ;;
  *)
    echo "uso: cron-lock.sh {take <slug> <fase>|phase <slug> <fase>|heartbeat|release|show}"
    exit 2
    ;;
esac
