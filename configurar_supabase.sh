#!/bin/bash
# Conecta The Arena con tu proyecto de Supabase. Se corre UNA vez.
#
#   1. Entra a https://supabase.com, crea un proyecto (gratis).
#   2. SQL Editor -> pega arena_esquema.sql entero -> Run.
#   3. Project Settings -> API: copia la "Project URL" y la clave "service_role".
#   4. Corre este script y pegalas cuando las pida.
#
# La clave queda en supabase.json con permisos 600 (solo tu usuario la lee) y
# fuera de git. NUNCA va a la pagina: con esa clave se puede borrar la base.
set -eu
cd "$(dirname "$0")"
read -r -p "Project URL (https://xxxx.supabase.co): " URL
read -r -s -p "Clave service_role: " CLAVE; echo
umask 077
python3 - "$URL" "$CLAVE" <<'PY'
import json, sys, urllib.request
url, clave = sys.argv[1].strip().rstrip("/"), sys.argv[2].strip()
req = urllib.request.Request(f"{url}/rest/v1/arena_jugadores?select=token&limit=1",
                             headers={"apikey": clave, "Authorization": f"Bearer {clave}"})
try:
    urllib.request.urlopen(req, timeout=10).read()
except Exception as e:
    sys.exit(f"Supabase no acepto la conexion ({e}). ¿Corriste arena_esquema.sql?")
json.dump({"url": url, "clave": clave}, open("supabase.json", "w"))
print("Conectado. Reiniciando el servidor del juego...")
PY
chmod 600 supabase.json
launchctl kickstart -k "gui/$(id -u)/com.smith.juego.servidor" && echo "Listo: The Arena guarda en Supabase."
