#!/usr/bin/env python3
"""Tests de The Arena en linea.

1. El bosque de la pagina y el del servidor son el MISMO, arbol por arbol (se
   corre createForest() de verdad con jsc, con un three.js de mentira).
2. La base de datos: el adaptador de Supabase contra un PostgREST falso.
3. El servidor entero: paginas permitidas, perfiles, salas, rondas y bots,
   hablando por WebSocket como lo hace el navegador.

Correr con:  /opt/homebrew/bin/python3 test_arena.py
"""

import base64
import http.client
import json
import os
import random
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

AQUI = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, AQUI)
import base_arena
import mundo_arena

JSC = "/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc"
fallos = []


def cumple(que, condicion, detalle=""):
    print(("  ok   " if condicion else "  FALLA ") + que)
    if not condicion:
        fallos.append(f"{que}: {detalle}")


# --- 1. el mismo bosque ------------------------------------------------------------
print("1. el bosque")
SEMILLA = 987654321
guion = f"""
const THREE = {{
  CylinderGeometry: function(){{}}, ConeGeometry: function(){{}}, SphereGeometry: function(){{}},
  MeshStandardMaterial: function(){{}},
  InstancedMesh: function(){{ this.setMatrixAt = function(){{}}; }},
  Object3D: function(){{ const v = () => ({{ set(){{}} }}); this.position = v(); this.scale = v(); this.rotation = v();
                         this.updateMatrix = function(){{}}; this.matrix = {{ clone(){{ return null; }} }}; }},
}};
{open(os.path.join(AQUI, 'realWorldSim.js')).read()}
const falso = {{ semilla: {SEMILLA}, arenaRadius: 600, forestData: [], addToSpatialHash(){{}}, repartirEnParcelas(){{}},
                scene: {{ add(){{}} }} }};
RealWorldSim.prototype.createForest.call(falso, null);
print(JSON.stringify({{ primero: azarConSemilla(1)(), arboles: falso.forestData.map(t => [t.x, t.z, t.h, t.isPine]) }}));
"""
with tempfile.NamedTemporaryFile("w", suffix=".js", delete=False) as f:
    f.write(guion)
salida = subprocess.run([JSC, f.name], capture_output=True, text=True)
os.unlink(f.name)
try:
    js = json.loads(salida.stdout.strip().splitlines()[-1])
except Exception:
    js = None
    cumple("jsc corre createForest", False, salida.stderr[-500:])
if js:
    py = mundo_arena.bosque(SEMILLA)
    cumple("el generador da lo mismo (semilla 1)", abs(js["primero"] - mundo_arena.mulberry32(1)()) < 1e-15)
    cumple("la misma cantidad de arboles", len(js["arboles"]) == len(py), f"{len(js['arboles'])} vs {len(py)}")
    peor = max(max(abs(a[0] - b[0]), abs(a[1] - b[1]), abs(a[2] - b[2])) for a, b in zip(js["arboles"], py))
    pinos = all(a[3] == b[3] for a, b in zip(js["arboles"], py))
    cumple("cada arbol en el mismo lugar (menos de 1 micron)", peor < 1e-6, f"diferencia {peor}")
    cumple("cada arbol del mismo tipo", pinos)
    otro = mundo_arena.bosque(SEMILLA + 1)
    cumple("otra semilla, otro bosque", otro[0] != py[0])


# --- 1b. el mismo relieve ------------------------------------------------------------
print("1b. el relieve")
puntos = [(random.uniform(-600, 600), random.uniform(-600, 600)) for _ in range(3000)]
guion = open(os.path.join(AQUI, 'realWorldSim.js')).read() + "\nprint(JSON.stringify(" + json.dumps(puntos) + ".map(([x, z]) => alturaTerreno(x, z))));"
with tempfile.NamedTemporaryFile("w", suffix=".js", delete=False) as f:
    f.write("const THREE = {};\n" + guion)
salida = subprocess.run([JSC, f.name], capture_output=True, text=True)
os.unlink(f.name)
try:
    alturas_js = json.loads(salida.stdout.strip().splitlines()[-1])
    peor = max(abs(a - mundo_arena.altura(x, z)) for a, (x, z) in zip(alturas_js, puntos))
    cumple("la altura del suelo es la misma en 3000 puntos (menos de 1 micron)", peor < 1e-6, peor)
except Exception as e:
    cumple("jsc calcula alturaTerreno", False, f"{e} {salida.stderr[-300:]}")
cumple("el centro de la arena es plano (pedestales)", all(mundo_arena.altura(x, z) == 0 for x, z in mundo_arena.PEDESTALES))
cumple("la orilla del rio es plana (el cauce esta excavado a 0)", mundo_arena.altura(100, mundo_arena.centro_rio(100) + 40) == 0)
cumple("pero hay colinas", max(mundo_arena.altura(x, z) for x, z in puntos if x * x + z * z < 550 ** 2) > 15)


# --- 1c. los bots sobreviven ----------------------------------------------------------
print("1c. los bots sobreviven (reloj acelerado, sin peleas)")
os.environ.setdefault("SUPABASE_URL", "")
import servidor as sv
import collections
reloj = [5000.0]
sv.time.monotonic = lambda: reloj[0]
random.seed(7)
sala_sim = sv.Sala("SIM", privada=True, con_bots=True, modo="bots")
sala_sim.completar_bots()
sala_sim.mundo.hay_vista = lambda *a, **k: False
sala_sim.empezar_cuenta(reloj[0])
vistos, bajo_tierra, fogatas_max, alto_max = collections.Counter(), 0, 0, 0
for _ in range(int(300 / 0.05)):
    reloj[0] += 0.05
    sala_sim.paso(0.05, reloj[0])
    fogatas_max = max(fogatas_max, len(sala_sim.fogatas))
    for b in sala_sim.tributos.values():
        if b.tarea:
            vistos[b.tarea["tipo"] + ":" + b.tarea["fase"]] += 1
        if b.y < mundo_arena.altura(b.x, b.z) - 0.05:
            bajo_tierra += 1
        if b.tarea and b.tarea["tipo"] == "trepar":
            alto_max = max(alto_max, b.y - mundo_arena.altura(b.x, b.z))
cumple("toman agua en el rio", vistos["beber:tomando"] > 0, vistos)
cumple("arman fogatas", fogatas_max > 0 and vistos["comer:fogata"] > 0)
cumple("comen", vistos["comer:comiendo"] > 0)
cumple("trepan arboles (mas de 5 m)", alto_max > 5, alto_max)
cumple("nunca quedan bajo tierra en las colinas", bajo_tierra == 0, bajo_tierra)
cumple("ninguno se murio de sed o hambre", all(b.vivo for b in sala_sim.tributos.values()))
sv.time.monotonic = time.monotonic
random.seed()


# --- 2. la base de datos -------------------------------------------------------------
print("2. la base de datos (Supabase falso)")


class PostgRESTFalso(BaseHTTPRequestHandler):
    tablas = {"arena_jugadores": [], "arena_amigos": [], "arena_partidas": []}
    claves_vistas = set()

    def log_message(self, *a):
        pass

    def _filtrar(self, filas, q):
        for k, v in q.items():
            if k in ("select", "order", "limit", "on_conflict"):
                continue
            filas = [f for f in filas if v.startswith("eq.") and str(f.get(k)) == v[3:]]
        return filas

    def _responder(self, codigo, datos=None):
        cuerpo = json.dumps(datos).encode() if datos is not None else b""
        self.send_response(codigo)
        self.send_header("Content-Length", str(len(cuerpo)))
        self.end_headers()
        self.wfile.write(cuerpo)

    def _tabla(self):
        u = urlparse(self.path)
        PostgRESTFalso.claves_vistas.add(self.headers.get("apikey"))
        return u.path.split("/")[-1], {k: v[0] for k, v in parse_qs(u.query).items()}

    def do_GET(self):
        tabla, q = self._tabla()
        self._responder(200, self._filtrar(self.tablas[tabla], q))

    def do_POST(self):
        tabla, q = self._tabla()
        fila = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        filas = self.tablas[tabla]
        if tabla == "arena_jugadores":
            existente = next((f for f in filas if f["token"] == fila["token"]), None)
            if existente:
                existente.update(fila)
            else:
                filas.append({"partidas": 0, "victorias": 0, "bajas": 0, "muertes": 0, **fila})
        else:
            if fila not in filas:
                filas.append(fila)
        self._responder(201)

    def do_PATCH(self):
        tabla, q = self._tabla()
        cambios = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        for f in self._filtrar(self.tablas[tabla], q):
            f.update(cambios)
        self._responder(204)


falso = ThreadingHTTPServer(("127.0.0.1", 0), PostgRESTFalso)
threading.Thread(target=falso.serve_forever, daemon=True).start()
sb = base_arena.Supabase(f"http://127.0.0.1:{falso.server_address[1]}", "clave-secreta")
t1, t2 = base_arena.nuevo_token(), base_arena.nuevo_token()
sb.guardar_perfil(t1, "Katniss", "female", {"hair": "#2a1a0a"})
cumple("el perfil se guarda y se lee", sb.perfil(t1)["nombre"] == "Katniss")
sb.guardar_perfil(t2, "Katniss", "male", {})
cumple("otra persona puede usar el mismo nombre", sb.perfil(t2)["nombre"] == "Katniss" and sb.perfil(t1)["nombre"] == "Katniss")
sb.guardar_perfil(t1, "Katniss E", "female", {})
cumple("renombrarse a uno mismo anda", sb.perfil(t1)["nombre"] == "Katniss E")
sb.sumar(t1, partidas=1, victorias=1, bajas=3)
p = sb.perfil(t1)
cumple("las estadisticas se suman", (p["partidas"], p["victorias"], p["bajas"]) == (1, 1, 3), p)
sb.agregar_amigo(t1, "Peeta")
cumple("los amigos se guardan", sb.amigos(t1) == ["Peeta"])
cumple("la clave va en cada pedido", PostgRESTFalso.claves_vistas == {"clave-secreta"})
falso.shutdown()


# --- 3. el servidor entero -------------------------------------------------------------
print("3. el servidor")


def puerto_libre():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class ClienteWS:
    def __init__(self, puerto):
        self.s = socket.create_connection(("127.0.0.1", puerto), timeout=10)
        clave = base64.b64encode(os.urandom(16)).decode()
        self.s.sendall((f"GET /ws HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\n"
                        f"Connection: Upgrade\r\nSec-WebSocket-Key: {clave}\r\n"
                        f"Sec-WebSocket-Version: 13\r\n\r\n").encode())
        resp = b""
        while b"\r\n\r\n" not in resp:
            resp += self.s.recv(1)
        assert b"101" in resp.split(b"\r\n")[0]
        self.mensajes = []
        self.vivo = True
        threading.Thread(target=self._leer, daemon=True).start()

    def _exacto(self, n):
        d = b""
        while len(d) < n:
            t = self.s.recv(n - len(d))
            if not t:
                raise ConnectionError
            d += t
        return d

    def _leer(self):
        try:
            while True:
                b1, b2 = self._exacto(2)
                largo = b2 & 0x7F
                if largo == 126:
                    largo = struct.unpack("!H", self._exacto(2))[0]
                elif largo == 127:
                    largo = struct.unpack("!Q", self._exacto(8))[0]
                datos = self._exacto(largo)
                if b1 & 0x0F == 1:
                    self.mensajes.append(json.loads(datos))
        except Exception:
            self.vivo = False

    def enviar(self, obj):
        datos = json.dumps(obj).encode()
        mascara = os.urandom(4)
        cab = struct.pack("!BB", 0x81, 0x80 | len(datos)) if len(datos) < 126 else \
            struct.pack("!BBH", 0x81, 0x80 | 126, len(datos))
        self.s.sendall(cab + mascara + bytes(b ^ mascara[i % 4] for i, b in enumerate(datos)))

    def esperar(self, condicion, segundos=10):
        fin = time.time() + segundos
        while time.time() < fin:
            for m in list(self.mensajes):
                if condicion(m):
                    return m
            time.sleep(0.05)
        return None


PUERTO = puerto_libre()
entorno = dict(os.environ, PUERTO_ARENA=str(PUERTO), ARENA_CUENTA="1", ARENA_DESCANSO="2",
               SUPABASE_URL="", SUPABASE_SERVICE_KEY="")
# supabase.json de verdad no se usa en los tests: se mueve el directorio de trabajo
srv = subprocess.Popen([sys.executable, os.path.join(AQUI, "servidor.py")], env=entorno,
                       stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)


def pedir(metodo, ruta, cuerpo=None):
    c = http.client.HTTPConnection("127.0.0.1", PUERTO, timeout=10)
    c.request(metodo, ruta, body=json.dumps(cuerpo) if cuerpo is not None else None,
              headers={"Content-Type": "application/json"} if cuerpo is not None else {})
    r = c.getresponse()
    d = r.read()
    c.close()
    return r.status, d


try:
    for _ in range(50):
        try:
            pedir("GET", "/api/salud")
            break
        except OSError:
            time.sleep(0.2)

    cumple("la pagina se entrega", pedir("GET", "/")[0] == 200)
    cumple("three.js local se entrega", pedir("GET", "/lib/three.global.js")[0] == 200)
    cumple("el codigo del servidor NO se entrega", pedir("GET", "/servidor.py")[0] == 404)
    cumple("supabase.json NO se entrega", pedir("GET", "/supabase.json")[0] == 404)
    cumple("los registros NO se entregan", pedir("GET", "/servidor.log")[0] == 404)

    st, d = pedir("POST", "/api/perfil", {"nombre": "Rue", "genero": "female", "colores": {"skin": "#8d5524"}})
    token = json.loads(d).get("token", "")
    cumple("un perfil nuevo recibe token", st == 200 and base_arena.token_ok(token), d)
    st, d = pedir("POST", "/api/perfil", {"nombre": "Rue", "genero": "male"})
    cumple("otra persona puede llamarse igual", st == 200 and json.loads(d)["token"] != token, (st, d))
    st, d = pedir("POST", "/api/perfil", {"nombre": "Lauti\uf8ff", "genero": "male"})
    cumple("un nombre con el logo de Apple se acepta (el caso de Lauti)", st == 200, (st, d))
    cumple("un nombre con emoji se acepta", pedir("POST", "/api/perfil", {"nombre": "Rue 🏹"})[0] == 200)
    cumple("un nombre con salto de linea no pasa", pedir("POST", "/api/perfil", {"nombre": "a\nb"})[0] == 400)
    cumple("un nombre de 17 caracteres no pasa", pedir("POST", "/api/perfil", {"nombre": "x" * 17})[0] == 400)
    pedir("POST", "/api/amigos", {"token": token, "amigo": "Thresh"})
    amigos = json.loads(pedir("GET", f"/api/amigos?token={token}")[1])["amigos"]
    cumple("los amigos se leen con su estado", amigos == [{"nombre": "Thresh", "online": False}], amigos)

    # -- partida con amigos --
    a = ClienteWS(PUERTO)
    a.enviar({"t": "entrar", "modo": "crear", "nombre": "Rue", "genero": "female", "token": token})
    bien = a.esperar(lambda m: m["t"] == "bienvenida")
    cumple("crear partida devuelve codigo y semilla", bien and len(bien["codigo"]) == 4 and bien["semilla"] > 0, bien)
    b = ClienteWS(PUERTO)
    b.enviar({"t": "entrar", "modo": "unirse", "codigo": bien["codigo"].lower(), "nombre": "Thresh"})
    e = ClienteWS(PUERTO)
    e.enviar({"t": "entrar", "modo": "unirse", "codigo": bien["codigo"], "nombre": "Rue"})
    bien_e = e.esperar(lambda m: m["t"] == "bienvenida")
    cumple("dos 'Rue' en la misma partida, con el nombre tal cual", bien_e and bien_e["nombre"] == "Rue", bien_e)
    e.s.close()
    bien_b = b.esperar(lambda m: m["t"] == "bienvenida")
    cumple("un amigo entra con el codigo (en minusculas tambien)",
           bien_b and bien_b["codigo"] == bien["codigo"] and bien_b["semilla"] == bien["semilla"], bien_b)
    c = ClienteWS(PUERTO)
    c.enviar({"t": "entrar", "modo": "unirse", "codigo": "ZZZZ", "nombre": "Nadie"})
    cumple("un codigo que no existe avisa", c.esperar(lambda m: m["t"] == "sin-sala") is not None)
    amigos = json.loads(pedir("GET", f"/api/amigos?token={token}")[1])["amigos"]
    cumple("el amigo conectado figura online", amigos == [{"nombre": "Thresh", "online": True}], amigos)

    # La partida privada NO arranca sola: la larga el que la creo.
    time.sleep(0.6)
    cumple("con dos personas la partida espera al que la creo",
           not any(m["t"] == "ronda" for m in a.mensajes))
    b.enviar({"t": "empezar"})
    time.sleep(0.6)
    cumple("el invitado no puede empezar la partida",
           not any(m["t"] == "ronda" for m in a.mensajes))
    cumple("todos saben quien es el dueño de la partida",
           all(m.get("d") == bien["id"] for m in a.mensajes if m["t"] == "m"))
    a.enviar({"t": "empezar"})
    cuenta = a.esperar(lambda m: m["t"] == "ronda" and m["f"] == "cuenta")
    cumple("el que creo la partida la larga", cuenta is not None)
    cumple("cada uno recibe su pedestal", cuenta and str(bien["id"]) in cuenta["u"] and str(bien_b["id"]) in cuenta["u"])
    juego = a.esperar(lambda m: m["t"] == "ronda" and m["f"] == "juego", 5)
    cumple("despues de la cuenta empiezan los juegos", juego is not None)

    # Thresh se para al lado de Rue y la acuchilla hasta que cae
    px, pz = cuenta["u"][str(bien["id"])][:2]
    a.enviar({"t": "yo", "x": px, "y": 0.6, "z": pz, "ry": 0, "f": 0, "a": "Knife"})
    for _ in range(8):
        b.enviar({"t": "yo", "x": px, "y": 0.6, "z": pz + 1.2, "ry": 0, "f": 0, "a": "Knife"})
        b.enviar({"t": "golpe", "k": "Knife"})
        time.sleep(0.45)
    baja = a.esperar(lambda m: m["t"] == "baja" and m["a"] == bien["id"], 5)
    cumple("el cuchillo lastima y el servidor decide la muerte", baja is not None and baja["por"] == bien_b["id"], baja)
    fin = a.esperar(lambda m: m["t"] == "ronda" and m["f"] == "fin", 5)
    cumple("el ultimo en pie gana la ronda", fin is not None and fin["g"] == "Thresh", fin)
    time.sleep(1.0)
    perfil = json.loads(pedir("GET", f"/api/perfil?token={token}")[1])["perfil"]
    cumple("la partida se anota en la base (Rue: 1 partida, 1 muerte)",
           perfil and perfil["partidas"] == 1 and perfil["muertes"] == 1, perfil)

    # un tiro que sale de otro lado que el tirador se ignora
    otra = a.esperar(lambda m: m["t"] == "ronda" and m["f"] == "juego" and m is not juego, 8)
    a.mensajes.clear(); b.mensajes.clear()
    if otra:
        b.enviar({"t": "tiro", "k": "Bow", "p": [300, 1.5, 300], "v": [0, 0, -50]})
        time.sleep(0.5)
        cumple("un tiro disparado lejos del tirador no existe",
               not any(m["t"] == "tiro" for m in a.mensajes))
    for cl in (a, b, c):
        cl.s.close()

    # -- equipos: tres tributos, dos de un lado --
    e1 = ClienteWS(PUERTO)
    e1.enviar({"t": "entrar", "modo": "crear", "nombre": "Uno"})
    bien_e1 = e1.esperar(lambda m: m["t"] == "bienvenida")
    companeros = []
    for nombre in ("Dos", "Tres"):
        cl = ClienteWS(PUERTO)
        cl.enviar({"t": "entrar", "modo": "unirse", "codigo": bien_e1["codigo"], "nombre": nombre})
        cl.esperar(lambda m: m["t"] == "bienvenida")
        companeros.append(cl)
    e1.enviar({"t": "empezar"})
    cuenta_e = e1.esperar(lambda m: m["t"] == "ronda" and m["f"] == "cuenta", 5)
    # el plantel de la ronda que ya arranco (en "espera" todavia no hay equipos)
    plantel = e1.esperar(lambda m: m["t"] == "m" and m["f"] in ("cuenta", "juego")
                         and m.get("pl") and len(m["pl"]) == 3, 5)
    equipos = {f["id"]: f["e"] for f in plantel["pl"]} if plantel else {}
    cumple("cada tributo sale con un equipo", len(equipos) == 3 and set(equipos.values()) == {1, 2}, equipos)
    juntos = [i for i, e in equipos.items() if list(equipos.values()).count(e) == 2]
    cumple("con tres tributos quedan dos de un lado y uno del otro", len(juntos) == 2, equipos)
    e1.esperar(lambda m: m["t"] == "ronda" and m["f"] == "juego", 6)
    # los dos del mismo equipo, pegados, uno acuchillando al otro: no pasa nada
    clientes = {bien_e1["id"]: e1}
    for cl in companeros:
        bienvenida = next(m for m in cl.mensajes if m["t"] == "bienvenida")
        clientes[bienvenida["id"]] = cl
    if len(juntos) == 2:
        victima, atacante = juntos[0], juntos[1]
        px, pz = cuenta_e["u"][str(victima)][:2]
        for _ in range(6):
            clientes[victima].enviar({"t": "yo", "x": px, "y": 0.6, "z": pz, "ry": 0, "f": 0, "a": "Knife"})
            clientes[atacante].enviar({"t": "yo", "x": px, "y": 0.6, "z": pz + 1.2, "ry": 0, "f": 0, "a": "Knife"})
            clientes[atacante].enviar({"t": "golpe", "k": "Knife"})
            time.sleep(0.4)
        cumple("entre compañeros no se hacen daño",
               not any(m["t"] == "dano" and m["a"] == victima for m in e1.mensajes))
    for cl in (e1, *companeros):
        cl.s.close()

    # -- batalla online: solo personas --
    o1 = ClienteWS(PUERTO)
    o1.enviar({"t": "entrar", "modo": "online", "nombre": "Primo"})
    bien_o1 = o1.esperar(lambda m: m["t"] == "bienvenida")
    estado_o = o1.esperar(lambda m: m["t"] == "m", 3)
    cumple("online: sin bots (solo quien entro)", estado_o is not None and len(estado_o["j"]) == 1, estado_o and len(estado_o["j"]))
    time.sleep(1)
    cumple("online: solo, espera a otra persona", not any(m["t"] == "ronda" for m in o1.mensajes))
    o2 = ClienteWS(PUERTO)
    o2.enviar({"t": "entrar", "modo": "online", "nombre": "Segunda"})
    bien_o2 = o2.esperar(lambda m: m["t"] == "bienvenida")
    cumple("online: con la segunda persona arranca la ronda",
           o1.esperar(lambda m: m["t"] == "ronda" and m["f"] == "cuenta", 5) is not None)
    ultimo_o = o2.esperar(lambda m: m["t"] == "m" and len(m["j"]) >= 2, 3)
    cumple("online: siguen siendo solo las dos personas", ultimo_o and len(ultimo_o["j"]) == 2, ultimo_o and len(ultimo_o["j"]))
    o1.s.close(); o2.s.close()

    # -- partida con amigos sin bots: nunca aparecen bots --
    h = ClienteWS(PUERTO)
    h.enviar({"t": "entrar", "modo": "crear", "nombre": "Anfitrion", "bots": False})
    h.esperar(lambda m: m["t"] == "bienvenida")
    h.enviar({"t": "con_bots"})
    h.enviar({"t": "empezar"})
    time.sleep(1.5)
    cumple("crear sin bots: ni pidiendolo aparecen bots",
           all(len(m["j"]) == 1 for m in h.mensajes if m["t"] == "m") and not any(m["t"] == "ronda" for m in h.mensajes))
    cumple("solo en la arena no se puede empezar (se ganaria en el pedestal)",
           not any(m["t"] == "ronda" for m in h.mensajes))
    h.s.close()

    # -- contra bots --
    d = ClienteWS(PUERTO)
    d.enviar({"t": "entrar", "modo": "bots", "nombre": "Cato"})
    bien_d = d.esperar(lambda m: m["t"] == "bienvenida")
    estado = d.esperar(lambda m: m["t"] == "m" and len(m["j"]) >= 12, 5)
    cumple("contra bots: once bots y vos", estado is not None and len(estado["j"]) == 12,
           estado and len(estado["j"]))
    time.sleep(0.6)
    cumple("contra bots tambien espera el boton",
           not any(m["t"] == "ronda" for m in d.mensajes))
    d.enviar({"t": "empezar"})
    juego = d.esperar(lambda m: m["t"] == "ronda" and m["f"] == "juego", 6)
    cumple("la ronda con bots arranca cuando se la larga", juego is not None)
    inicio = {}
    primera = d.esperar(lambda m: m["t"] == "m" and m["f"] == "juego", 3)
    if primera:
        inicio = {j[0]: (j[1], j[3]) for j in primera["j"]}
    # Cato se esconde lejos, pegado al borde, para dejar pelear a los bots
    d.enviar({"t": "yo", "x": 0, "y": 0, "z": -590, "ry": 0, "f": 0, "a": ""})
    time.sleep(6)
    ultimo = [m for m in d.mensajes if m["t"] == "m"][-1]
    movidos = sum(1 for j in ultimo["j"] if j[0] in inicio and j[0] != bien_d["id"]
                  and ((j[1] - inicio[j[0]][0]) ** 2 + (j[3] - inicio[j[0]][1]) ** 2) ** 0.5 > 5)
    cumple("los bots se mueven", movidos >= 6, f"se movieron {movidos}")
    mundo = mundo_arena.Mundo(bien_d["semilla"])
    adentro = [j for j in ultimo["j"] if j[0] != bien_d["id"] and mundo.choca(j[1], j[3], 0.2)]
    cumple("ningun bot quedo adentro de un arbol", not adentro, adentro)
    d.enviar({"t": "yo", "x": 0, "y": 0, "z": -590, "ry": 0, "f": 0, "a": ""})
    pelea = d.esperar(lambda m: m["t"] in ("dano", "baja"), 40)
    cumple("los bots se pelean entre ellos", pelea is not None)
    bajas = d.esperar(lambda m: m["t"] == "baja", 60)
    cumple("y alguno cae", bajas is not None)
    d.s.close()
finally:
    srv.terminate()
    salida_srv = srv.communicate(timeout=5)[0]

if "Traceback" in salida_srv:
    cumple("el servidor corrio sin errores", False, salida_srv[-1500:])
if fallos:
    print("\nFALLAN:\n- " + "\n- ".join(fallos))
    sys.exit(1)
print("\nthe arena: todo en orden")
