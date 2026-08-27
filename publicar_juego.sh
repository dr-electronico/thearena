#!/bin/bash
# Pone The Arena en internet, con HTTPS y su propia direccion.
#
#   ./publicar_juego.sh          -> lo publica y te da el link
#   ./publicar_juego.sh --parar  -> lo saca de internet
#   ./publicar_juego.sh --estado -> dice si esta publicado y donde
#
# El juego son archivos sueltos (un html y un js), asi que alcanza con un
# servidor que los entregue. No hace falta nada mas: toda la logica corre en el
# navegador de quien juega, no aca.
#
# El https es obligatorio y no un lujo: sin el, el navegador no da bloqueo de
# puntero (el mouse capturado para mirar alrededor) en ninguna direccion que no
# sea localhost, y sin eso el juego no se puede jugar.
#
# El reenvio va en el INDICE 2, y eso no es un detalle. srv.us arma la direccion
# a partir de la clave SSH Y del numero de reenvio: con "-R 1:" devuelve siempre
# la misma que usa Smith, sin importar a que puerto local apunte. Publicando el
# juego en el indice 1 se le robaba la direccion a Smith -- el ultimo que se
# conecta gana -- y Smith se caia para todos. Paso, en esta misma sesion.
#
# Con "-R 2:" devuelve otra direccion distinta, y los dos conviven.

set -u

BASE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PUERTO=8767
LOG="$BASE/juego_servidor.log"
LOG_TUNEL="$BASE/juego_tunel.log"
URL_GUARDADA="$BASE/url_juego.txt"
MARCA="ARENA_TUNEL=$PUERTO"

servidor_vivo() { pgrep -f "http.server $PUERTO" > /dev/null 2>&1; }
tunel_vivo() { pgrep -f "ssh .*2:localhost:$PUERTO srv.us" > /dev/null 2>&1 || pgrep -f "$MARCA" > /dev/null 2>&1; }

parar() {
    pkill -f "$MARCA" 2> /dev/null
    sleep 1
    pkill -f "ssh .*2:localhost:$PUERTO srv.us" 2> /dev/null
    pkill -f "http.server $PUERTO" 2> /dev/null
    sleep 1
}

if [ "${1:-}" = "--parar" ]; then
    if servidor_vivo || tunel_vivo; then
        parar; rm -f "$URL_GUARDADA"
        echo "El juego ya no esta en internet."
    else
        echo "No estaba publicado."
    fi
    exit 0
fi

if [ "${1:-}" = "--estado" ]; then
    if servidor_vivo && tunel_vivo; then
        echo "Publicado en: $(cat "$URL_GUARDADA" 2> /dev/null || echo '(mira juego_tunel.log)')"
    else
        echo "No esta publicado."
    fi
    exit 0
fi

parar

# --- El servidor -------------------------------------------------------------
# Solo escucha en 127.0.0.1: lo unico que mira a internet es el tunel, igual que
# con Smith. Asi no queda un servidor abierto a toda la red de casa.
echo "Levantando el servidor del juego..."
cd "$BASE"
nohup python3 -m http.server "$PUERTO" --bind 127.0.0.1 > "$LOG" 2>&1 < /dev/null &
disown

for _ in $(seq 1 20); do
    sleep 0.5
    curl -s -m 2 -o /dev/null "http://localhost:$PUERTO/index.html" && break
done

if ! curl -s -m 3 -o /dev/null "http://localhost:$PUERTO/index.html"; then
    echo "El servidor no levanto. Mira $LOG"
    exit 1
fi

# --- El tunel ----------------------------------------------------------------
echo "Publicando..."
: > "$LOG_TUNEL"
nohup bash -c "export $MARCA; \
    while true; do \
        ssh -T \
            -o StrictHostKeyChecking=accept-new \
            -o ExitOnForwardFailure=yes \
            -o ConnectTimeout=15 \
            -o ServerAliveInterval=30 \
            -o ServerAliveCountMax=3 \
            -R 2:localhost:$PUERTO srv.us; \
        echo '[tunel caido, reconectando]'; \
        sleep 5; \
    done" > "$LOG_TUNEL" 2>&1 < /dev/null &
disown

URL=""
for _ in $(seq 1 30); do
    sleep 1
    URL="$(grep -oE 'https://[a-z0-9]+\.srv\.us' "$LOG_TUNEL" | head -1)"
    [ -n "$URL" ] && break
done

if [ -z "$URL" ]; then
    echo "No me dieron direccion. Mira $LOG_TUNEL"
    exit 1
fi

echo "$URL" > "$URL_GUARDADA"

echo "Probando..."
CODIGO=""
for _ in $(seq 1 15); do
    CODIGO="$(curl -s -o /dev/null -m 20 -w '%{http_code}' "$URL/index.html" 2> /dev/null)"
    [ "$CODIGO" = "200" ] && break
    sleep 2
done

echo
if [ "$CODIGO" = "200" ]; then
    echo "  The Arena esta en internet:"
else
    echo "  Publicado, pero todavia no contesta (${CODIGO:-sin respuesta}). Probalo en un minuto:"
fi
echo
echo "      $URL/index.html"
echo
command -v pbcopy > /dev/null 2>&1 && printf '%s' "$URL/index.html" | pbcopy && echo "  (copiado al portapapeles)" && echo
echo "  Para sacarlo:  ./publicar_juego.sh --parar"
echo
echo "  Tener en cuenta:"
echo "    - Mientras esta Mac este despierta, el link anda. Dormida, no."
echo "    - El juego corre en la computadora de quien juega, no en esta: podes"
echo "      cerrar el navegador de aca y los demas siguen jugando."
