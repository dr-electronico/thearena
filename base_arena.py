"""La base de datos de The Arena: en Supabase, no en esta Mac.

Lo que se guarda: el perfil de cada tributo (nombre, aspecto, cuantas partidas
jugo, gano y cuantas bajas hizo), su lista de amigos y el resumen de cada
partida. Antes todo eso vivia en el localStorage del navegador: se perdia al
cambiar de computadora, y "nombre ya tomado" era una simulacion que miraba tu
propia lista de amigos.

Por que el SERVIDOR habla con Supabase y no la pagina: la clave con la que se
escribe (service_role) salta todas las reglas de la base. Puesta en la pagina,
cualquiera que abre la consola la copia y borra la tabla entera. Asi, la clave
vive en `supabase.json` (permisos 600, fuera de git) y la pagina solo le pide
cosas al servidor.

En el navegador queda UNA sola cosa: un token al azar que dice "este perfil es
mio". No es informacion del jugador; es la llave de su fila en la base.

Sin Supabase configurado (todavia no hay cuenta), se usa `Memoria`: la misma
interfaz, guardada en RAM. Se pierde al reiniciar el servidor, a proposito: la
condicion era que nada quede en el disco de esta computadora.
"""

import json
import os
import queue
import re
import secrets
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

BASE = os.path.dirname(os.path.abspath(__file__))
ARCHIVO_CLAVES = os.path.join(BASE, "supabase.json")

# Cualquier nombre, repetido o no, con emojis y simbolos (el  del teclado de
# Mac incluido). Lo unico que no pasa: vacio, mas de 16 caracteres, saltos de
# linea y caracteres de control. Los nombres NUNCA se meten crudos en el html
# (la pagina los escapa y los carteles 3D los dibujan en un canvas).
LARGO_NOMBRE = 16
TOKEN_VALIDO = re.compile(r"^[A-Za-z0-9_\-]{20,64}$")


def nombre_ok(nombre):
    if not isinstance(nombre, str) or not nombre.strip() or nombre.strip() != nombre:
        return False
    if len(nombre) > LARGO_NOMBRE:
        return False
    return all(ord(c) >= 32 and ord(c) != 127 for c in nombre)


def token_ok(token):
    return bool(token) and bool(TOKEN_VALIDO.match(token))


def nuevo_token():
    return secrets.token_urlsafe(24)


class NombreTomado(Exception):
    pass


# --- Supabase ------------------------------------------------------------------
class Supabase:
    """Supabase por su API REST (PostgREST), con la biblioteca estandar."""

    tipo = "supabase"

    def __init__(self, url, clave, tiempo=8.0):
        self.url = url.rstrip("/") + "/rest/v1"
        self.clave = clave
        self.tiempo = tiempo
        self.error = None

    def _pedir(self, metodo, tabla, consulta=None, cuerpo=None, prefer=None):
        url = f"{self.url}/{tabla}"
        if consulta:
            url += "?" + urllib.parse.urlencode(consulta, safe=",.*()")
        cabeceras = {"apikey": self.clave, "Authorization": f"Bearer {self.clave}",
                     "Content-Type": "application/json", "Accept": "application/json"}
        if prefer:
            cabeceras["Prefer"] = prefer
        datos = json.dumps(cuerpo).encode() if cuerpo is not None else None
        req = urllib.request.Request(url, data=datos, method=metodo, headers=cabeceras)
        try:
            with urllib.request.urlopen(req, timeout=self.tiempo) as r:
                texto = r.read().decode() or "null"
                self.error = None
                return json.loads(texto)
        except urllib.error.HTTPError as e:
            detalle = e.read().decode(errors="replace")
            if e.code == 409 or "23505" in detalle:        # clave unica repetida
                raise NombreTomado() from e
            self.error = f"{e.code}: {detalle[:200]}"
            raise
        except (urllib.error.URLError, OSError) as e:
            self.error = str(e)
            raise

    def perfil(self, token):
        filas = self._pedir("GET", "arena_jugadores", {"token": f"eq.{token}", "select": "*"})
        return filas[0] if filas else None

    def dueno_del_nombre(self, nombre):
        filas = self._pedir("GET", "arena_jugadores",
                            {"nombre_min": f"eq.{nombre.lower()}", "select": "token"})
        return filas[0]["token"] if filas else None

    def guardar_perfil(self, token, nombre, genero, colores):
        fila = {"token": token, "nombre": nombre, "nombre_min": nombre.lower(),
                "genero": genero, "colores": colores,
                "visto": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
        self._pedir("POST", "arena_jugadores", {"on_conflict": "token"}, fila,
                    prefer="resolution=merge-duplicates,return=minimal")

    def sumar(self, token, partidas=0, victorias=0, bajas=0, muertes=0):
        p = self.perfil(token)
        if not p:
            return
        self._pedir("PATCH", "arena_jugadores", {"token": f"eq.{token}"}, {
            "partidas": p["partidas"] + partidas, "victorias": p["victorias"] + victorias,
            "bajas": p["bajas"] + bajas, "muertes": p["muertes"] + muertes,
        }, prefer="return=minimal")

    def amigos(self, token):
        filas = self._pedir("GET", "arena_amigos",
                            {"token": f"eq.{token}", "select": "amigo", "order": "amigo"})
        return [f["amigo"] for f in filas]

    def agregar_amigo(self, token, amigo):
        self._pedir("POST", "arena_amigos", {"on_conflict": "token,amigo"},
                    {"token": token, "amigo": amigo},
                    prefer="resolution=ignore-duplicates,return=minimal")

    def guardar_partida(self, resumen):
        self._pedir("POST", "arena_partidas", None, resumen, prefer="return=minimal")

    def ranking(self, cuantos=10):
        return self._pedir("GET", "arena_jugadores", {
            "select": "nombre,victorias,bajas,partidas",
            "order": "victorias.desc,bajas.desc", "limit": str(cuantos)})


# --- En memoria (mientras no hay Supabase) ---------------------------------------
class Memoria:
    tipo = "memoria"

    def __init__(self):
        self.jugadores = {}
        self.amistades = {}
        self.partidas = []
        self.error = None
        self.cerrojo = threading.Lock()

    def perfil(self, token):
        with self.cerrojo:
            p = self.jugadores.get(token)
            return dict(p) if p else None

    def dueno_del_nombre(self, nombre):
        with self.cerrojo:
            for t, p in self.jugadores.items():
                if p["nombre_min"] == nombre.lower():
                    return t
        return None

    def guardar_perfil(self, token, nombre, genero, colores):
        with self.cerrojo:
            p = self.jugadores.setdefault(token, {"token": token, "partidas": 0,
                                                  "victorias": 0, "bajas": 0, "muertes": 0})
            p.update(nombre=nombre, nombre_min=nombre.lower(), genero=genero, colores=colores)

    def sumar(self, token, partidas=0, victorias=0, bajas=0, muertes=0):
        with self.cerrojo:
            p = self.jugadores.get(token)
            if p:
                p["partidas"] += partidas; p["victorias"] += victorias
                p["bajas"] += bajas; p["muertes"] += muertes

    def amigos(self, token):
        with self.cerrojo:
            return sorted(self.amistades.get(token, set()))

    def agregar_amigo(self, token, amigo):
        with self.cerrojo:
            self.amistades.setdefault(token, set()).add(amigo)

    def guardar_partida(self, resumen):
        with self.cerrojo:
            self.partidas.append(resumen)
            del self.partidas[:-200]

    def ranking(self, cuantos=10):
        with self.cerrojo:
            filas = sorted(self.jugadores.values(),
                           key=lambda p: (-p["victorias"], -p["bajas"]))[:cuantos]
            return [{k: p[k] for k in ("nombre", "victorias", "bajas", "partidas")} for p in filas]


def abrir():
    """Supabase si hay claves (supabase.json o el entorno), si no, memoria."""
    url = os.environ.get("SUPABASE_URL", "")
    clave = os.environ.get("SUPABASE_SERVICE_KEY", "")
    if not (url and clave) and os.path.exists(ARCHIVO_CLAVES):
        try:
            os.chmod(ARCHIVO_CLAVES, 0o600)
            with open(ARCHIVO_CLAVES) as f:
                datos = json.load(f)
            url, clave = datos.get("url", ""), datos.get("clave", "")
        except (OSError, ValueError) as e:
            print(f"supabase.json no se pudo leer: {e}", flush=True)
    if url and clave:
        return Supabase(url, clave)
    return Memoria()


# --- Escrituras de fondo -----------------------------------------------------------
class Escritor:
    """Las escrituras del juego (bajas, partidas) salen de un hilo aparte.

    Un pedido a Supabase tarda 200-800 ms; hecho en el reloj de la partida, que
    da 20 vueltas por segundo, congelaria a todos los tributos a la vez.
    """

    def __init__(self, base):
        self.base = base
        self.cola = queue.Queue(maxsize=2000)
        self.perdidas = 0
        threading.Thread(target=self._trabajar, daemon=True).start()

    def encargar(self, metodo, *args, **kw):
        try:
            self.cola.put_nowait((metodo, args, kw))
        except queue.Full:
            self.perdidas += 1

    def _trabajar(self):
        while True:
            metodo, args, kw = self.cola.get()
            for intento in range(3):
                try:
                    getattr(self.base, metodo)(*args, **kw)
                    break
                except NombreTomado:
                    break
                except Exception as e:
                    if intento == 2:
                        self.perdidas += 1
                        print(f"base: no pude {metodo}: {e}", flush=True)
                    time.sleep(1 + intento * 2)
