#!/usr/bin/env python3
"""The Arena en linea: salas, rondas, bots y el arbitro de los golpes.

Lo mismo que Frente de Batalla, pensado para los Juegos del Hambre:

  - Batalla online: la sala publica. Tributos de verdad contra tributos de
    verdad; la ronda arranca cuando hay al menos dos.
  - Partida con amigos: una sala privada con un codigo de 4 letras para
    pasarle a quien quieras, con o sin bots.
  - Contra bots: una sala privada llena de bots, para jugar solo.

Cada ronda es como en el libro: todos arrancan en los 24 pedestales, cuenta
regresiva de 10, y el ultimo en pie gana. El que cae (o llega tarde) mira como
sigue hasta la ronda siguiente.

Quien decide que es lo que pasa: el SERVIDOR decide los golpes y las muertes
(la vida de cada tributo esta aca, no en su navegador); el navegador decide por
donde camina, para que moverse no se sienta pegajoso. Una flecha la tira el
navegador, pero su vuelo y a quien le pega lo calcula el servidor.

Correr con:  /opt/homebrew/bin/python3 servidor.py
"""

import json
import math
import os
import random
import secrets
import socket
import struct
import threading
import time
from base64 import b64encode
from hashlib import sha1
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

import base_arena
import mundo_arena

PUERTO = int(os.environ.get("PUERTO_ARENA", "8767"))
BASE = os.path.dirname(os.path.abspath(__file__))

TICK = 1 / 20
VIDA_MAX = 100
MAX_TRIBUTOS = 24               # uno por pedestal
BOTS_EN_PARTIDA_SOLO = 11       # doce distritos: vos y once mas
# La batalla online se completa con bots hasta este total mientras no haya
# gente suficiente. Sin esto, el primero que entraba se quedaba solo "esperando
# tributos" y el modo parecia roto. Cada persona que llega toma el lugar de un bot.
RELLENO_ONLINE = 8
# Dos equipos, sorteados en cada ronda (los colores estan en red.js).
NOMBRE_EQUIPO = {1: "Rojo", 2: "Azul"}
CUENTA_REGRESIVA = float(os.environ.get("ARENA_CUENTA", "10"))
DESCANSO = float(os.environ.get("ARENA_DESCANSO", "8"))   # festejo entre ronda y ronda
RONDA_MAXIMA = 8 * 60.0         # si nadie gana antes, gana el que mas bajas hizo

GRAVEDAD = 9.0                  # la misma que updateProjectiles() en la pagina
ARMAS = {
    # velocidad a carga completa (igual que fireWeapon), daño a carga completa
    "Bow": {"vel": 52.0, "dano": 55, "minimo": 15},
    "Spear": {"vel": 38.0, "dano": 75, "minimo": 25},
}
CUERPO_A_CUERPO = {"Sword": {"alcance": 3.5, "dano": 40}, "Knife": {"alcance": 2.2, "dano": 25}}
RADIO_CUERPO = 0.5
ALTO_CUERPO = 1.9

BOT_CAMINA = 6.5
BOT_CORRE = 9.5
BOT_VISTA = 70.0
# Lo que hace justo a un bot contra una persona. Sin esto, parado en el pedestal
# se moria a los cinco segundos de entrar, y "no anda" era la unica lectura.
BOT_TREGUA = 8.0          # segundos al empezar la ronda sin que los bots ataquen
BOT_REACCION = 1.0        # desde que ve a alguien hasta que le tira
BOT_DANO_A_PERSONAS = 0.6

# Supervivencia de los bots: por segundo. Con 0,45 de sed a los ~2 minutos van
# al rio; con 0,3 de hambre a los ~3 cazan, arman una fogata y comen.
BOT_SED = 0.45
BOT_HAMBRE = 0.3
BOT_NECESIDAD = 45            # por debajo de esto dejan lo que estan haciendo
# Banderas extra que solo usan los bots (las de una persona llegan hasta 32).
BEBE, COME, TREPA, FOGATA = 64, 128, 256, 512


def angulo_corto(a):
    return (a + math.pi) % (2 * math.pi) - math.pi


# --- Un tributo ----------------------------------------------------------------
class Tributo:
    def __init__(self, ident, nombre, bot, genero="male", colores=None, token=None):
        self.id = ident
        self.nombre = nombre
        self.bot = bot
        self.genero = genero if genero in ("male", "female") else "male"
        self.colores = colores or {}
        self.token = token
        self.cliente = None
        self.x, self.y, self.z = 15.0, 0.0, 0.0
        self.ry = 0.0              # hacia donde mira (0 = hacia -Z, como en la pagina)
        self.rx = 0.0
        self.banderas = 0          # 1 camina, 2 agachado, 4 nadando, 8 corre
        self.arma = "Knife"
        self.vida = VIDA_MAX
        self.equipo = 1            # 1 = rojo, 2 = azul (se sortea en cada ronda)
        self.en_ronda = False      # False = mirando (llego tarde o ya cayo)
        self.bajas = 0
        self.muertes = 0
        self.ultimo_mensaje = time.monotonic()
        # cerebro de bot
        self.objetivo = None
        self.destino = None
        self.cambiar_destino = 0.0
        self.proximo_ataque = 0.0
        self.proxima_mirada = 0.0
        self.lado = random.choice((-1, 1))
        self.puntera = random.uniform(0.03, 0.09)   # cuanto le erra, en radianes
        self.sed = random.uniform(70, 100)
        self.hambre = random.uniform(70, 100)
        # La mitad son cautelosos: no salen a buscar pelea, solo se defienden o
        # atacan a quien tienen muy cerca. Si todos cazaban a todos, en dos
        # minutos quedaba uno y nunca se los veia tomar agua ni comer.
        self.cauteloso = random.random() < 0.5
        self.tarea = None
        self.proxima_trepada = time.monotonic() + random.uniform(20, 60)
        self.dano_necesidad = 0.0

    @property
    def vivo(self):
        return self.en_ronda and self.vida > 0

    def fila(self):
        return [self.id, round(self.x, 2), round(self.y, 2), round(self.z, 2),
                round(self.ry, 3), self.banderas, self.arma, round(self.vida),
                1 if self.en_ronda else 0]

    def ficha(self):
        return {"id": self.id, "n": self.nombre, "b": self.bot, "g": self.genero,
                "c": self.colores, "k": self.bajas, "m": self.muertes, "e": self.equipo}


# --- Una sala ------------------------------------------------------------------
class Sala:
    def __init__(self, codigo, privada, con_bots, modo, relleno=False):
        self.codigo = codigo
        self.privada = privada
        self.con_bots = con_bots
        self.relleno = relleno
        self.modo = modo
        self.semilla = random.randrange(1, 2 ** 31)
        self.mundo = mundo_arena.Mundo(self.semilla)
        self.tributos = {}
        self.flechas = []
        self.fogatas = []          # {id, x, z, y, hasta}: las que arman los bots
        self.proxima_fogata = 1
        self.fase = "espera"
        # Las partidas privadas no arrancan solas: las larga el que las creo
        # (el dueño) con el boton "Empezar partida". Hasta entonces el mundo de
        # todos esta quieto, asi que nadie pierde vida esperando a un amigo.
        self.dueno = None
        self.empezar_pedido = False
        self.fin_fase = 0.0
        self.inicio_ronda = 0.0
        self.ronda = 0
        self.ganador = None
        self.proximo_id = 1
        self.version_plantel = 0
        self.vacia_desde = time.monotonic()
        self.cerrojo = threading.RLock()

    # -- gente --
    def humanos(self):
        return [t for t in self.tributos.values() if not t.bot]

    def hay_lugar(self):
        return len(self.humanos()) < MAX_TRIBUTOS

    def entrar(self, cliente, nombre, genero, colores, token):
        with self.cerrojo:
            # Dos "Lauti" en la misma partida es valido: cada tributo tiene su id.
            t = Tributo(self.proximo_id, nombre, False, genero, colores, token)
            self.proximo_id += 1
            t.cliente = cliente
            t.en_ronda = self.fase == "espera"
            t.x, t.z = random.uniform(-6, 6), random.uniform(12, 20)
            # Una persona reemplaza a un bot, no se suma. Si la ronda ya empezo y
            # hay un bot vivo, entra EN SU LUGAR (donde estaba, con vida llena):
            # asi en la batalla online se juega enseguida y no se mira desde afuera.
            bots_vivos = [b for b in self.tributos.values() if b.bot and b.vivo]
            if self.fase in ("juego", "cuenta") and bots_vivos and (self.relleno or self.con_bots):
                b = random.choice(bots_vivos)
                t.x, t.y, t.z, t.ry = b.x, b.y, b.z, b.ry
                t.equipo = b.equipo          # hereda el equipo del bot que reemplaza
                t.en_ronda = True
                del self.tributos[b.id]
            elif len(self.tributos) >= MAX_TRIBUTOS:
                bot = next((b for b in self.tributos.values() if b.bot and not b.vivo), None) \
                    or next((b for b in self.tributos.values() if b.bot), None)
                if bot:
                    del self.tributos[bot.id]
            self.tributos[t.id] = t
            if self.dueno is None:
                self.dueno = t.id
            self.version_plantel += 1
            self.completar_bots()
            return t

    def salir(self, t):
        with self.cerrojo:
            self.tributos.pop(t.id, None)
            if self.dueno == t.id:
                otros = self.humanos()
                self.dueno = otros[0].id if otros else None
            self.version_plantel += 1
            if not self.humanos():
                self.vacia_desde = time.monotonic()

    def completar_bots(self, sobrantes=True):
        if self.relleno:
            objetivo = max(RELLENO_ONLINE, len(self.humanos()))
        elif self.con_bots:
            objetivo = max(len(self.humanos()) + BOTS_EN_PARTIDA_SOLO, 12)
        else:
            objetivo = len(self.humanos())
        objetivo = min(objetivo, MAX_TRIBUTOS)
        # Bots de mas (entro gente): se van primero los que ya cayeron. En medio
        # de una ronda no se saca a ninguno vivo, se espera a la proxima.
        if sobrantes:
            bots = sorted((t for t in self.tributos.values() if t.bot), key=lambda t: t.vivo)
            while len(self.tributos) > objetivo and bots:
                b = bots.pop(0)
                if b.vivo and self.fase == "juego":
                    break
                del self.tributos[b.id]
                self.version_plantel += 1
        distrito = 1
        while len(self.tributos) < objetivo:
            usados = {t.nombre for t in self.tributos.values()}
            while f"Distrito {distrito}" in usados:
                distrito += 1
            bot = Tributo(self.proximo_id, f"Distrito {distrito}", True,
                          random.choice(("male", "female")), colores_de_bot())
            self.proximo_id += 1
            bot.en_ronda = self.fase == "espera"
            bot.x, bot.z = random.uniform(-40, 40), random.uniform(10, 40)
            self.tributos[bot.id] = bot
            self.version_plantel += 1

    # -- rondas --
    def paso(self, dt, ahora):
        with self.cerrojo:
            if self.fase == "espera":
                listos = len(self.tributos)
                # La publica sigue arrancando sola (no hay dueño: el que entro
                # primero no es anfitrion de nadie); la privada espera el boton.
                if listos >= 2 and (not self.privada or self.empezar_pedido):
                    self.empezar_cuenta(ahora)
            elif self.fase == "cuenta":
                if ahora >= self.fin_fase:
                    self.fase = "juego"
                    self.inicio_ronda = ahora
                    self.avisar({"t": "ronda", "f": "juego", "r": self.ronda})
            elif self.fase == "juego":
                vivos = [t for t in self.tributos.values() if t.vivo]
                humanos_vivos = [t for t in vivos if not t.bot]
                # En una partida con bots, si todas las personas ya cayeron no
                # tiene sentido hacerlas mirar diez minutos a los bots.
                solo_quedan_bots = self.con_bots and self.humanos() and not humanos_vivos
                un_solo_equipo = len({t.equipo for t in vivos}) <= 1
                if un_solo_equipo or ahora - self.inicio_ronda > RONDA_MAXIMA or solo_quedan_bots:
                    self.terminar_ronda(ahora, vivos)
            elif self.fase == "fin":
                if ahora >= self.fin_fase:
                    if len(self.tributos) >= 2:
                        self.empezar_cuenta(ahora)
                    else:
                        self.fase = "espera"
                        for t in self.tributos.values():
                            t.en_ronda, t.vida = True, VIDA_MAX
                        self.avisar({"t": "ronda", "f": "espera"})

            for t in list(self.tributos.values()):
                if t.bot:
                    self.pensar_bot(t, dt, ahora)
            self.mover_flechas(dt, ahora)
            if self.fogatas:
                self.fogatas = [f for f in self.fogatas if f["hasta"] > ahora]

    def empezar_cuenta(self, ahora):
        self.fase = "cuenta"
        self.empezar_pedido = False
        self.ronda += 1
        self.fin_fase = ahora + CUENTA_REGRESIVA
        self.ganador = None
        self.flechas.clear()
        self.fogatas.clear()
        self.completar_bots()
        # Dos equipos sorteados de nuevo en cada ronda. Cada uno arranca en
        # pedestales SEGUIDOS (un arco del circulo) y no salteados: si no, uno
        # no sabia quien era su compañero hasta que le erraba un flechazo.
        gente = list(self.tributos.values())
        random.shuffle(gente)
        mitad = (len(gente) + 1) // 2
        cuantos_lugares = len(mundo_arena.PEDESTALES)
        inicio = random.randrange(cuantos_lugares)
        paso = max(1, cuantos_lugares // max(1, len(gente)))
        lugares = [(inicio + i * paso) % cuantos_lugares for i in range(len(gente))]
        ubicaciones = {}
        for i, (t, lugar) in enumerate(zip(gente, lugares)):
            t.equipo = 1 if i < mitad else 2
            px, pz = mundo_arena.PEDESTALES[lugar]
            t.x, t.y, t.z = px, 0.6, pz
            # mirando hacia la cornucopia
            t.ry = math.atan2(-(0 - px), -(-45 - pz))
            t.vida, t.en_ronda = VIDA_MAX, True
            t.objetivo, t.destino, t.tarea = None, None, None
            t.sed, t.hambre = random.uniform(55, 90), random.uniform(60, 95)
            if t.bot:
                t.arma = random.choice(("Bow", "Bow", "Spear", "Sword", "Knife"))
            ubicaciones[t.id] = [round(px, 2), round(pz, 2), round(t.ry, 3)]
        self.version_plantel += 1
        self.avisar({"t": "ronda", "f": "cuenta", "s": CUENTA_REGRESIVA, "r": self.ronda,
                     "u": ubicaciones})

    def pedir_empezar(self, t):
        """El dueño apreto "Empezar partida" (o Enter)."""
        with self.cerrojo:
            if self.fase != "espera" or t.id != self.dueno:
                return
            # Solo: la ronda se ganaria en el pedestal, sin pelear.
            if len(self.tributos) < 2:
                return
            self.empezar_pedido = True

    def terminar_ronda(self, ahora, vivos):
        # Gana el ultimo EQUIPO en pie. Si se acabo el tiempo con los dos vivos,
        # gana el que hizo mas bajas entre todos sus tributos.
        equipos_vivos = {t.equipo for t in vivos}
        if len(equipos_vivos) == 1:
            equipo_ganador = equipos_vivos.pop()
        else:
            bajas = {}
            for t in self.tributos.values():
                bajas[t.equipo] = bajas.get(t.equipo, 0) + t.bajas
            equipo_ganador = max(bajas, key=bajas.get) if bajas else None
        del equipos_vivos
        ganadores = [t for t in self.tributos.values() if t.equipo == equipo_ganador]
        ganador = None
        if len(vivos) == 1:
            ganador = vivos[0]
        elif ganadores:
            ganador = max(ganadores, key=lambda t: t.bajas)
        # El nombre que se guarda: el ultimo en pie, o el equipo entero.
        if len(vivos) == 1 and ganador:
            self.ganador = ganador.nombre
        elif equipo_ganador:
            self.ganador = f"Equipo {NOMBRE_EQUIPO.get(equipo_ganador, equipo_ganador)}"
        else:
            self.ganador = None
        self.fase = "fin"
        self.fin_fase = ahora + DESCANSO
        self.avisar({"t": "ronda", "f": "fin", "g": self.ganador,
                     "eq": equipo_ganador, "gid": ganador.id if ganador else None,
                     "ganadores": [t.id for t in ganadores], "s": DESCANSO})
        # A la base: el resumen de la partida y lo de cada persona.
        humanos = [t for t in self.tributos.values() if not t.bot]
        for t in humanos:
            if t.token:
                ESCRITOR.encargar("sumar", t.token, partidas=1,
                                  victorias=1 if t.equipo == equipo_ganador else 0)
        ESCRITOR.encargar("guardar_partida", {
            "sala": "publica" if not self.privada else "privada", "modo": self.modo,
            "ganador": self.ganador, "duracion_s": int(ahora - self.inicio_ronda),
            "jugadores": [{"n": t.nombre, "bot": t.bot, "bajas": t.bajas, "equipo": t.equipo}
                          for t in self.tributos.values()],
        })

    # -- combate --
    def tiro(self, t, tipo, x, y, z, vx, vy, vz, ahora):
        if not t.vivo or self.fase != "juego" or tipo not in ARMAS:
            return
        # El tiro sale de donde esta el tributo, no de donde el navegador diga.
        if math.hypot(x - t.x, z - t.z) > 4 or abs(y - t.y) > 4:
            return
        vel = math.sqrt(vx * vx + vy * vy + vz * vz)
        tope = ARMAS[tipo]["vel"] * 1.05
        if vel < 1 or vel > tope:
            escala = min(1.0, tope / max(vel, 1e-6))
            vx, vy, vz = vx * escala, vy * escala, vz * escala
            vel = min(vel, tope)
        potencia = vel / ARMAS[tipo]["vel"]
        self.flechas.append({"de": t.id, "tipo": tipo, "x": x, "y": y, "z": z,
                             "vx": vx, "vy": vy, "vz": vz, "vida": 6.0,
                             "dano": max(ARMAS[tipo]["minimo"], ARMAS[tipo]["dano"] * potencia)})
        self.avisar({"t": "tiro", "de": t.id, "k": tipo, "p": [round(x, 2), round(y, 2), round(z, 2)],
                     "v": [round(vx, 2), round(vy, 2), round(vz, 2)]}, salvo=t)

    def golpe(self, t, tipo, ahora):
        if not t.vivo or self.fase != "juego" or tipo not in CUERPO_A_CUERPO:
            return
        if ahora < t.proximo_ataque:
            return
        t.proximo_ataque = ahora + 0.35
        arma = CUERPO_A_CUERPO[tipo]
        fx, fz = -math.sin(t.ry), -math.cos(t.ry)
        mejor, mejor_d = None, arma["alcance"] + RADIO_CUERPO
        for otro in self.tributos.values():
            if otro is t or not otro.vivo or otro.equipo == t.equipo:
                continue
            dx, dz = otro.x - t.x, otro.z - t.z
            d = math.hypot(dx, dz)
            if d < mejor_d and d > 1e-3 and (dx * fx + dz * fz) / d > 0.4 and abs(otro.y - t.y) < 2:
                mejor, mejor_d = otro, d
        # el tajo se ve aunque no le pegue a nadie
        self.avisar({"t": "golpe", "de": t.id}, salvo=t)
        if mejor:
            self.herir(mejor, arma["dano"], t, tipo, ahora)

    def herir(self, victima, cuanto, atacante, arma, ahora):
        if not victima.vivo:
            return
        # Entre compañeros no se hacen daño (ni queriendo): la flecha o el tajo
        # pasan de largo. Lo propio (hambre, sed, ahogo) viene sin atacante.
        if atacante is not None and atacante is not victima and atacante.equipo == victima.equipo:
            return
        if atacante and atacante.bot and not victima.bot:
            cuanto *= BOT_DANO_A_PERSONAS
        victima.vida = max(0, victima.vida - cuanto)
        self.avisar({"t": "dano", "a": victima.id, "v": round(victima.vida),
                     "de": atacante.id if atacante else None})
        if victima.bot and atacante and not victima.objetivo:
            victima.objetivo = atacante.id      # un bot se da vuelta al que le pego
            victima.objetivo_desde = ahora
        if victima.vida <= 0:
            victima.en_ronda = False
            victima.muertes += 1
            if atacante and atacante is not victima:
                atacante.bajas += 1
                if atacante.token:
                    ESCRITOR.encargar("sumar", atacante.token, bajas=1)
            if victima.token:
                ESCRITOR.encargar("sumar", victima.token, muertes=1)
            self.version_plantel += 1
            vivos = sum(1 for t in self.tributos.values() if t.vivo)
            self.avisar({"t": "baja", "a": victima.id, "por": atacante.id if atacante else None,
                         "k": arma, "q": vivos})

    def mover_flechas(self, dt, ahora):
        quedan = []
        for f in self.flechas:
            f["vida"] -= dt
            pasos = 6
            h = dt / pasos
            termino = False
            for _ in range(pasos):
                f["vy"] -= GRAVEDAD * h
                f["x"] += f["vx"] * h
                f["y"] += f["vy"] * h
                f["z"] += f["vz"] * h
                x, y, z = f["x"], f["y"], f["z"]
                if y <= mundo_arena.altura(x, z) + 0.05 or f["vida"] <= 0 or self.mundo.tronco_en(x, y, z):
                    termino = True
                    break
                tirador = self.tributos.get(f["de"])
                for t in self.tributos.values():
                    if t.id == f["de"] or not t.vivo:
                        continue
                    if tirador is not None and t.equipo == tirador.equipo:
                        continue
                    if (x - t.x) ** 2 + (z - t.z) ** 2 < RADIO_CUERPO ** 2 and t.y - 0.1 < y < t.y + ALTO_CUERPO:
                        self.herir(t, f["dano"], self.tributos.get(f["de"]), f["tipo"], ahora)
                        termino = True
                        break
                if termino:
                    break
            if not termino:
                quedan.append(f)
        self.flechas = quedan

    def dano_propio(self, t, cuanto, ahora):
        """Hambre, sed o ahogo: lo decide el navegador y lo aplica el servidor."""
        if not t.vivo or self.fase != "juego":
            return
        self.herir(t, max(0, min(20, cuanto)), None, "supervivencia", ahora)

    # -- bots --
    def pensar_bot(self, b, dt, ahora):
        if not b.vivo or self.fase in ("cuenta", "fin"):
            b.banderas = 0
            return
        combate = self.fase == "juego"

        # Cada medio segundo mira alrededor: buscar blanco en cada vuelta, con
        # 24 tributos y la vista entre arboles, es la mitad del procesador.
        if ahora >= b.proxima_mirada:
            b.proxima_mirada = ahora + random.uniform(0.4, 0.7)
            actual = self.tributos.get(b.objetivo) if b.objetivo else None
            if not actual or not actual.vivo or math.hypot(actual.x - b.x, actual.z - b.z) > BOT_VISTA * 1.3:
                b.objetivo = None
                if combate:
                    mejor, mejor_d = None, (22.0 if b.cauteloso else BOT_VISTA)
                    for otro in self.tributos.values():
                        if otro is b or not otro.vivo or otro.equipo == b.equipo:
                            continue
                        d = math.hypot(otro.x - b.x, otro.z - b.z)
                        if d < mejor_d and self.mundo.hay_vista(b.x, b.z, otro.x, otro.z):
                            mejor, mejor_d = otro, d
                    b.objetivo = mejor.id if mejor else None
                    b.objetivo_desde = ahora

        blanco = self.tributos.get(b.objetivo) if b.objetivo else None
        if combate:
            self.necesidades(b, dt, ahora)
            if b.vida <= 0:
                return

        # Lo que esta haciendo para sobrevivir (tomar agua, comer, trepar). Un
        # enemigo encima lo corta; arriba de un arbol, en cambio, pelea desde ahi.
        if b.tarea:
            cerca = blanco and math.hypot(blanco.x - b.x, blanco.z - b.z) < 18
            if cerca and b.tarea["tipo"] != "trepar":
                b.tarea = None
            else:
                self.hacer_tarea(b, blanco, dt, ahora)
                return
        elif combate and not (blanco and math.hypot(blanco.x - b.x, blanco.z - b.z) < 35):
            b.tarea = self.elegir_tarea(b, ahora)
            if b.tarea:
                self.hacer_tarea(b, blanco, dt, ahora)
                return

        mover_x = mover_z = 0.0
        velocidad = BOT_CAMINA
        if blanco and combate:
            dx, dz = blanco.x - b.x, blanco.z - b.z
            d = math.hypot(dx, dz) or 1e-3
            b.ry = math.atan2(-dx, -dz)
            ideal = {"Bow": 24.0, "Spear": 15.0}.get(b.arma, 1.6)
            if d > ideal + 3:
                mover_x, mover_z = dx / d, dz / d
                velocidad = BOT_CORRE if d > 30 else BOT_CAMINA
            elif d < ideal - 6 and b.arma in ARMAS:
                mover_x, mover_z = -dx / d, -dz / d
            elif b.arma in ARMAS:
                # de costado, para no ser un blanco quieto
                mover_x, mover_z = -dz / d * b.lado * 0.7, dx / d * b.lado * 0.7
                if random.random() < dt * 0.4:
                    b.lado = -b.lado
            self.atacar_bot(b, blanco, d, ahora)
        else:
            if not b.destino or ahora > b.cambiar_destino or math.hypot(b.destino[0] - b.x, b.destino[1] - b.z) < 4:
                b.destino = self.lugar_para_pasear()
                b.cambiar_destino = ahora + random.uniform(12, 25)
            dx, dz = b.destino[0] - b.x, b.destino[1] - b.z
            d = math.hypot(dx, dz) or 1e-3
            mover_x, mover_z = dx / d, dz / d
            b.ry = math.atan2(-dx, -dz)

        if mover_x or mover_z:
            self.caminar(b, mover_x, mover_z, velocidad * dt)
            b.banderas = 1 | (8 if velocidad > BOT_CAMINA else 0)
        else:
            b.banderas = 0

    # -- sobrevivir --
    def necesidades(self, b, dt, ahora):
        b.sed = max(0.0, b.sed - BOT_SED * dt)
        b.hambre = max(0.0, b.hambre - BOT_HAMBRE * dt)
        if b.sed <= 0 or b.hambre <= 0:
            b.dano_necesidad += dt * 2
            if b.dano_necesidad >= 5:
                self.herir(b, int(b.dano_necesidad), None, "supervivencia", ahora)
                b.dano_necesidad = 0.0

    def elegir_tarea(self, b, ahora):
        if b.sed < BOT_NECESIDAD:
            rz = mundo_arena.centro_rio(b.x)
            lado = 1 if b.z >= rz else -1
            return {"tipo": "beber", "fase": "ir", "x": b.x, "z": rz + lado * 36.5}
        if b.hambre < BOT_NECESIDAD:
            for _ in range(10):
                a, r = random.uniform(0, math.tau), random.uniform(15, 35)
                x, z = b.x + math.cos(a) * r, b.z + math.sin(a) * r
                if x * x + z * z < 560 ** 2 and not self.mundo.en_rio(x, z, 20) and not self.mundo.choca(x, z, 1.5):
                    return {"tipo": "comer", "fase": "cazar", "x": x, "z": z}
        herido = b.vida < 35
        if (herido or (b.arma == "Bow" and ahora > b.proxima_trepada)):
            b.proxima_trepada = ahora + random.uniform(45, 90)
            if herido or random.random() < 0.45:
                arbol = self.mundo.arbol_mas_cercano(b.x, b.z)
                if arbol and math.hypot(arbol[0] - b.x, arbol[1] - b.z) < 40:
                    ax, az, alto, pino = arbol
                    d = math.hypot(b.x - ax, b.z - az) or 1
                    return {"tipo": "trepar", "fase": "ir", "arbol": arbol,
                            "x": ax + (b.x - ax) / d * 0.9, "z": az + (b.z - az) / d * 0.9,
                            "tope": mundo_arena.altura(ax, az) + alto - (4.8 if pino else 1.8) - 1.7}
        return None

    def llegar(self, b, x, z, dt, vel=BOT_CAMINA):
        dx, dz = x - b.x, z - b.z
        d = math.hypot(dx, dz)
        if d < 1.2:
            return True
        b.ry = math.atan2(-dx, -dz)
        self.caminar(b, dx / d, dz / d, min(d, vel * dt))
        b.banderas = 1
        return False

    def hacer_tarea(self, b, blanco, dt, ahora):
        t = b.tarea
        if t["tipo"] == "beber":
            if t["fase"] == "ir":
                if self.llegar(b, t["x"], t["z"], dt, BOT_CORRE) or ahora > t.get("plazo", ahora + 60):
                    t["fase"], t["fin"] = "tomando", ahora + 4
                t.setdefault("plazo", ahora + 60)
            else:
                b.banderas = BEBE
                if ahora > t["fin"]:
                    b.sed, b.tarea = 100.0, None
        elif t["tipo"] == "comer":
            if t["fase"] == "cazar":
                t.setdefault("plazo", ahora + 40)
                if self.llegar(b, t["x"], t["z"], dt, BOT_CORRE) or ahora > t["plazo"]:
                    t["fase"], t["fin"] = "fogata", ahora + 4
            elif t["fase"] == "fogata":
                b.banderas = FOGATA
                if ahora > t["fin"]:
                    fx, fz = b.x - math.sin(b.ry) * 1.2, b.z - math.cos(b.ry) * 1.2
                    self.fogatas.append({"id": self.proxima_fogata, "x": fx, "z": fz,
                                         "y": mundo_arena.altura(fx, fz), "hasta": ahora + 120})
                    self.proxima_fogata += 1
                    t["fase"], t["fin"] = "comiendo", ahora + 5
            else:
                b.banderas = COME
                if ahora > t["fin"]:
                    b.hambre, b.tarea = 100.0, None
        elif t["tipo"] == "trepar":
            base = mundo_arena.altura(t["x"], t["z"])
            if t["fase"] == "ir":
                t.setdefault("plazo", ahora + 25)
                if self.llegar(b, t["x"], t["z"], dt, BOT_CORRE):
                    t["fase"] = "subir"
                elif ahora > t["plazo"]:
                    b.tarea = None
            elif t["fase"] == "subir":
                b.x, b.z = t["x"], t["z"]
                # pegarse al tronco en una ladera puede dejarlo mas abajo que el
                # suelo de ese punto: se arranca desde el suelo, nunca por debajo
                b.y = min(t["tope"], max(b.y, base) + 2.4 * dt)
                b.banderas = TREPA
                b.ry = math.atan2(-(t["arbol"][0] - b.x), -(t["arbol"][1] - b.z))
                if b.y >= t["tope"]:
                    t["fase"], t["fin"] = "arriba", ahora + random.uniform(15, 30)
            elif t["fase"] == "arriba":
                b.banderas = TREPA | 2
                if blanco and blanco.vivo and b.arma in ARMAS:
                    d = math.hypot(blanco.x - b.x, blanco.z - b.z)
                    b.ry = math.atan2(-(blanco.x - b.x), -(blanco.z - b.z))
                    self.atacar_bot(b, blanco, d, ahora)
                if ahora > t["fin"] or b.sed < 20 or b.hambre < 20:
                    t["fase"] = "bajar"
            else:   # bajar
                b.y = max(base, b.y - 3.5 * dt)
                b.banderas = TREPA
                if b.y <= base + 0.01:
                    b.tarea = None

    def lugar_para_pasear(self):
        for _ in range(20):
            a, r = random.uniform(0, math.tau), random.uniform(20, 420)
            x, z = math.cos(a) * r, math.sin(a) * r
            if not self.mundo.en_rio(x, z, 15) and not self.mundo.choca(x, z, 1.0):
                return (x, z)
        return (0.0, 20.0)

    def caminar(self, b, mx, mz, paso):
        # Se prueba derecho y, si hay un arbol, abriendose de a 35 grados.
        base = math.atan2(mx, mz)
        for giro in (0, 0.6, -0.6, 1.2, -1.2, 1.8, -1.8, 2.6, -2.6):
            a = base + giro * b.lado
            nx, nz = b.x + math.sin(a) * paso, b.z + math.cos(a) * paso
            if self.mundo.choca(nx, nz):
                continue
            # al rio no se mete: se nada lento y es un blanco facil
            if self.mundo.en_rio(nx, nz, 4) and not self.mundo.en_rio(b.x, b.z, 4):
                continue
            b.x, b.z = nx, nz
            b.y = mundo_arena.altura(nx, nz)
            return
        b.lado = -b.lado

    def atacar_bot(self, b, blanco, d, ahora):
        if ahora < b.proximo_ataque:
            return
        if ahora - self.inicio_ronda < BOT_TREGUA or ahora - getattr(b, "objetivo_desde", 0) < BOT_REACCION:
            return
        if b.arma in ARMAS:
            if d > 55 or d < 3:
                return
            if not self.mundo.hay_vista(b.x, b.z, blanco.x, blanco.z):
                return
            vel = ARMAS[b.arma]["vel"] * random.uniform(0.85, 1.0)
            ox, oy, oz = b.x, b.y + 1.5, b.z
            tx, ty, tz = blanco.x, blanco.y + 1.2, blanco.z
            horizontal = math.hypot(tx - ox, tz - oz)
            vuelo = horizontal / (vel * 0.95)
            direccion = math.atan2(tx - ox, tz - oz) + random.gauss(0, b.puntera)
            vh = horizontal / vuelo
            vy = (ty - oy + 0.5 * GRAVEDAD * vuelo * vuelo) / vuelo + random.gauss(0, 0.6)
            vx, vz = math.sin(direccion) * vh, math.cos(direccion) * vh
            escala = min(1.0, vel / math.sqrt(vx * vx + vy * vy + vz * vz))
            b.proximo_ataque = ahora + (random.uniform(1.4, 2.4) if b.arma == "Bow" else random.uniform(2.2, 3.2))
            self.tiro(b, b.arma, ox, oy, oz, vx * escala, vy * escala, vz * escala, ahora)
        elif d < CUERPO_A_CUERPO[b.arma]["alcance"]:
            self.golpe(b, b.arma, ahora)
            # un bot pega mas despacio que una persona apurada: si no, es imbatible
            b.proximo_ataque = ahora + random.uniform(0.7, 1.1)

    # -- mensajes --
    def avisar(self, datos, salvo=None):
        texto = json.dumps(datos, separators=(",", ":"))
        for t in list(self.tributos.values()):
            if t.cliente and t is not salvo:
                t.cliente.enviar(texto)

    def estado(self, ahora, con_plantel):
        restante = max(0.0, self.fin_fase - ahora) if self.fase in ("cuenta", "fin") else 0.0
        datos = {"t": "m", "f": self.fase, "s": round(restante, 1), "d": self.dueno,
                 "j": [t.fila() for t in self.tributos.values()]}
        if self.fase == "juego":
            datos["q"] = sum(1 for t in self.tributos.values() if t.vivo)
            datos["tr"] = round(ahora - self.inicio_ronda)
        if con_plantel:
            datos["pl"] = [t.ficha() for t in self.tributos.values()]
        if self.fogatas:
            datos["fg"] = [[f["id"], round(f["x"], 1), round(f["y"], 2), round(f["z"], 1)] for f in self.fogatas]
        return datos


# Lo que se puede elegir del aspecto: lo mismo que Personaje.OPCIONES en
# personaje.js. Lo que llega con otra clave o valor se descarta.
APARIENCIA_COLORES = ("skin", "hair", "clothes", "pants", "boots", "eyes", "capa")
APARIENCIA_OPCIONES = {
    "peinado": ("corto", "largo", "trenza", "coleta", "rodete", "cresta", "rapado"),
    "ropa": ("chaqueta", "remera", "tunica", "armadura"),
    "accesorio": ("ninguno", "capa", "carcaj", "mochila", "bufanda"),
    "barba": ("ninguna", "sombra", "completa"),
}


def limpiar_apariencia(dato):
    if not isinstance(dato, dict):
        return {}
    limpia = {}
    for k in APARIENCIA_COLORES:
        v = dato.get(k)
        if isinstance(v, str) and len(v) == 7 and v[0] == "#" and all(c in "0123456789abcdefABCDEF" for c in v[1:]):
            limpia[k] = v
    for k, validos in APARIENCIA_OPCIONES.items():
        if dato.get(k) in validos:
            limpia[k] = dato[k]
    return limpia


def colores_de_bot():
    return {"skin": random.choice(["#f0c8a0", "#e8b882", "#d0a070", "#a6734a", "#70411a"]),
            "hair": random.choice(["#1a1008", "#5c3317", "#f1c40f", "#c0392b", "#404040"]),
            # Colores de distrito, fuertes: vestidos de verde oscuro los bots se
            # perdian en el bosque y disparaban "desde la nada".
            "clothes": random.choice(["#c0392b", "#2980b9", "#8e44ad", "#d35400", "#f1c40f", "#16a085", "#e67e22"]),
            "pants": random.choice(["#4a3c2a", "#2c3e50", "#1a1008", "#7f8c8d"]),
            "boots": random.choice(["#3a2616", "#1a1a1a", "#5c4033"]),
            "capa": random.choice(["#7b241c", "#1f3a5f", "#2d4a1e", "#4a235a"]),
            "peinado": random.choice(APARIENCIA_OPCIONES["peinado"]),
            "ropa": random.choice(APARIENCIA_OPCIONES["ropa"]),
            "accesorio": random.choice(APARIENCIA_OPCIONES["accesorio"]),
            "barba": random.choice(APARIENCIA_OPCIONES["barba"])}


# --- Todas las salas -------------------------------------------------------------
SALAS = {}
SALAS_CERROJO = threading.RLock()
LETRAS_CODIGO = "BCDFGHJKLMNPQRSTVWXZ23456789"   # sin vocales: nunca sale una palabra
VIDA_SALA_VACIA = 600.0


def nuevo_codigo():
    while True:
        codigo = "".join(secrets.choice(LETRAS_CODIGO) for _ in range(4))
        if codigo not in SALAS:
            return codigo


def sala_publica():
    with SALAS_CERROJO:
        publicas = [s for s in SALAS.values() if not s.privada and s.hay_lugar()]
        publicas.sort(key=lambda s: -len(s.humanos()))
        if publicas:
            return publicas[0]
        codigo = "publica" if "publica" not in SALAS else f"publica-{len(SALAS) + 1}"
        # Solo personas: Lauti lo pidio asi ("online, sin bots"). El relleno con
        # bots sigue existiendo en Sala, pero ninguna sala publica lo usa.
        SALAS[codigo] = Sala(codigo, privada=False, con_bots=False, modo="online")
        return SALAS[codigo]


def crear_sala(con_bots, modo):
    with SALAS_CERROJO:
        codigo = nuevo_codigo()
        SALAS[codigo] = Sala(codigo, privada=True, con_bots=con_bots, modo=modo)
        return SALAS[codigo]


def buscar_sala(codigo):
    with SALAS_CERROJO:
        s = SALAS.get(codigo.upper())
        return s if s and s.privada else None


def limpiar_salas(ahora):
    with SALAS_CERROJO:
        for codigo, s in list(SALAS.items()):
            if s.humanos():
                continue
            if codigo == "publica":
                continue
            if ahora - s.vacia_desde > (VIDA_SALA_VACIA if s.privada else 60):
                del SALAS[codigo]


def conectados():
    """Nombre (en minuscula) de cada persona conectada ahora, para 'online'."""
    with SALAS_CERROJO:
        return {t.nombre.lower() for s in SALAS.values() for t in s.humanos()}


BASE_DATOS = base_arena.abrir()
ESCRITOR = base_arena.Escritor(BASE_DATOS)


# --- WebSocket, a mano (el mismo de Frente de Batalla) -----------------------------
MAGICO = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"


class Cliente:
    def __init__(self, sock, rfile):
        self.sock = sock
        self.rfile = rfile
        self.lapiz = threading.Lock()
        self.vivo = True
        self.tributo = None
        self.sala = None
        self.tiros = []            # para frenar a quien manda mil tiros por segundo

    def enviar(self, texto):
        datos = texto.encode("utf-8")
        n = len(datos)
        if n < 126:
            cabeza = struct.pack("!BB", 0x81, n)
        elif n < 65536:
            cabeza = struct.pack("!BBH", 0x81, 126, n)
        else:
            cabeza = struct.pack("!BBQ", 0x81, 127, n)
        try:
            with self.lapiz:
                self.sock.sendall(cabeza + datos)
        except OSError:
            self.vivo = False

    def _leer(self, n):
        datos = b""
        while len(datos) < n:
            trozo = self.rfile.read(n - len(datos))
            if not trozo:
                raise ConnectionError("se corto")
            datos += trozo
        return datos

    def recibir(self):
        partes = []
        while True:
            b1, b2 = self._leer(2)
            fin, codigo = b1 & 0x80, b1 & 0x0F
            enmascarado, largo = b2 & 0x80, b2 & 0x7F
            if largo == 126:
                largo = struct.unpack("!H", self._leer(2))[0]
            elif largo == 127:
                largo = struct.unpack("!Q", self._leer(8))[0]
            if largo > 1 << 16:
                return None
            mascara = self._leer(4) if enmascarado else b"\0\0\0\0"
            cuerpo = bytearray(self._leer(largo))
            if enmascarado:
                for i in range(largo):
                    cuerpo[i] ^= mascara[i % 4]
            if codigo == 0x8:
                return None
            if codigo == 0x9:
                try:
                    with self.lapiz:
                        self.sock.sendall(struct.pack("!BB", 0x8A, len(cuerpo)) + bytes(cuerpo))
                except OSError:
                    return None
                continue
            if codigo == 0xA:
                continue
            partes.append(bytes(cuerpo))
            if fin:
                return b"".join(partes).decode("utf-8", "replace")


CLIENTES = set()
CLIENTES_CERROJO = threading.Lock()


def numero(valor, defecto=0.0, tope=1e5):
    try:
        v = float(valor)
    except (TypeError, ValueError):
        return defecto
    if not math.isfinite(v):
        return defecto
    return max(-tope, min(tope, v))


class Manejador(SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 60

    # Lo UNICO que se entrega. Sin esta lista, http.server regala la carpeta
    # entera: el codigo del arbitro, los registros y supabase.json con la clave.
    PERMITIDOS = {"/", "/index.html", "/realWorldSim.js", "/red.js", "/personaje.js",
                  "/lib/three.global.js", "/favicon.ico"}
    # El banco de pruebas (mirar_arena.py) levanta SU servidor con esta variable
    # y mira una copia con sondas; el servidor de verdad nunca la entrega.
    if os.environ.get("ARENA_PRUEBAS"):
        PERMITIDOS = PERMITIDOS | {"/_prueba.html"}

    def __init__(self, *a, **kw):
        super().__init__(*a, directory=BASE, **kw)

    def log_message(self, *a):
        pass

    def handle_one_request(self):
        try:
            super().handle_one_request()
        except (BrokenPipeError, ConnectionResetError):
            self.close_connection = True

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def responder(self, datos, codigo=200):
        cuerpo = json.dumps(datos, ensure_ascii=False).encode()
        self.send_response(codigo)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(cuerpo)))
        self.end_headers()
        self.wfile.write(cuerpo)

    def cuerpo_json(self):
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            n = 0
        if n <= 0 or n > 16 * 1024:
            return {}
        try:
            return json.loads(self.rfile.read(n))
        except ValueError:
            return {}

    def do_GET(self):
        if self.headers.get("Upgrade", "").lower() == "websocket":
            return self.tomar_websocket()
        url = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(url.query).items()}
        ruta = url.path
        try:
            if ruta == "/api/salud":
                with SALAS_CERROJO:
                    salas = list(SALAS.values())
                return self.responder({
                    "ok": True, "base": BASE_DATOS.tipo,
                    "base_error": bool(BASE_DATOS.error),
                    "online": sum(len(s.humanos()) for s in salas),
                    "partidas": sum(1 for s in salas if s.privada)})
            if ruta == "/api/nombre":
                nombre, token = q.get("nombre", "").strip(), q.get("token", "")
                # Los nombres se pueden repetir: solo se revisa que sea valido.
                return self.responder({"libre": base_arena.nombre_ok(nombre)})
            if ruta == "/api/perfil":
                token = q.get("token", "")
                if not base_arena.token_ok(token):
                    return self.responder({"perfil": None})
                p = BASE_DATOS.perfil(token)
                if p:
                    p = {k: p.get(k) for k in ("nombre", "genero", "colores", "partidas",
                                                 "victorias", "bajas", "muertes")}
                return self.responder({"perfil": p})
            if ruta == "/api/amigos":
                token = q.get("token", "")
                if not base_arena.token_ok(token):
                    return self.responder({"amigos": []})
                en_linea = conectados()
                return self.responder({"amigos": [
                    {"nombre": a, "online": a.lower() in en_linea}
                    for a in BASE_DATOS.amigos(token)]})
            if ruta == "/api/ranking":
                return self.responder({"ranking": BASE_DATOS.ranking()})
        except Exception as e:
            print(f"api {ruta}: {e}", flush=True)
            return self.responder({"error": "la base de datos no contesta"}, 503)
        if ruta not in self.PERMITIDOS:
            self.send_error(404, "No hay nada ahi")
            return
        if ruta == "/":
            self.path = "/index.html"
        else:
            self.path = ruta
        super().do_GET()

    def do_POST(self):
        ruta = urlparse(self.path).path
        d = self.cuerpo_json()
        try:
            if ruta == "/api/perfil":
                token = d.get("token") if base_arena.token_ok(d.get("token", "")) else base_arena.nuevo_token()
                nombre = str(d.get("nombre", "")).strip()
                if not base_arena.nombre_ok(nombre):
                    return self.responder({"ok": False, "motivo": "nombre invalido"}, 400)
                nombre = nombre[:base_arena.LARGO_NOMBRE]
                colores = limpiar_apariencia(d.get("colores"))
                genero = d.get("genero") if d.get("genero") in ("male", "female") else "male"
                BASE_DATOS.guardar_perfil(token, nombre, genero, colores)
                return self.responder({"ok": True, "token": token})
            if ruta == "/api/amigos":
                token, amigo = d.get("token", ""), str(d.get("amigo", "")).strip()
                if not base_arena.token_ok(token) or not base_arena.nombre_ok(amigo):
                    return self.responder({"ok": False}, 400)
                if not BASE_DATOS.perfil(token):
                    return self.responder({"ok": False, "motivo": "sin perfil"}, 400)
                BASE_DATOS.agregar_amigo(token, amigo)
                return self.responder({"ok": True})
        except Exception as e:
            print(f"api {ruta}: {e}", flush=True)
            return self.responder({"error": "la base de datos no contesta"}, 503)
        self.send_error(404, "No hay nada ahi")

    def tomar_websocket(self):
        clave = self.headers.get("Sec-WebSocket-Key", "")
        acepta = b64encode(sha1((clave + MAGICO).encode()).digest()).decode()
        self.connection.sendall(
            ("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
             f"Sec-WebSocket-Accept: {acepta}\r\n\r\n").encode())
        self.connection.settimeout(None)
        try:
            self.connection.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        except OSError:
            pass
        cliente = Cliente(self.connection, self.rfile)
        with CLIENTES_CERROJO:
            CLIENTES.add(cliente)
        try:
            while True:
                texto = cliente.recibir()
                if texto is None:
                    break
                self.atender(cliente, texto)
        except (ConnectionError, OSError, ValueError):
            pass
        finally:
            cliente.vivo = False
            with CLIENTES_CERROJO:
                CLIENTES.discard(cliente)
            if cliente.tributo and cliente.sala:
                cliente.sala.salir(cliente.tributo)
        self.close_connection = True

    def atender(self, cliente, texto):
        try:
            msg = json.loads(texto)
        except ValueError:
            return
        if not isinstance(msg, dict):
            return
        tipo = msg.get("t")
        ahora = time.monotonic()

        if tipo == "entrar" and cliente.tributo is None:
            nombre = str(msg.get("nombre", "")).strip()[:base_arena.LARGO_NOMBRE].strip()
            if not base_arena.nombre_ok(nombre):
                nombre = "Tributo"
            modo = str(msg.get("modo", "online"))
            if modo == "bots":
                sala = crear_sala(con_bots=True, modo="bots")
            elif modo == "crear":
                sala = crear_sala(con_bots=bool(msg.get("bots")), modo="amigos")
            elif modo == "unirse":
                sala = buscar_sala(str(msg.get("codigo", ""))[:8])
                if sala is None:
                    cliente.enviar(json.dumps({"t": "sin-sala", "codigo": str(msg.get("codigo", ""))[:8].upper()}))
                    return
                if not sala.hay_lugar():
                    cliente.enviar(json.dumps({"t": "llena"}))
                    return
            else:
                sala = sala_publica()
            colores = limpiar_apariencia(msg.get("colores"))
            token = msg.get("token") if base_arena.token_ok(str(msg.get("token", ""))) else None
            cliente.sala = sala
            t = sala.entrar(cliente, nombre, msg.get("genero"), colores, token)
            cliente.tributo = t
            cliente.enviar(json.dumps({
                "t": "bienvenida", "id": t.id, "nombre": t.nombre, "codigo": sala.codigo,
                "privada": sala.privada, "bots": sala.con_bots, "semilla": sala.semilla,
                "dueno": sala.dueno,
                "fase": sala.fase, "enRonda": t.en_ronda, "pos": [round(t.x, 2), round(t.y, 2), round(t.z, 2), round(t.ry, 3)],
            }, separators=(",", ":")))
            return

        t, sala = cliente.tributo, cliente.sala
        if t is None or sala is None:
            return
        t.ultimo_mensaje = ahora

        if tipo == "yo":
            with sala.cerrojo:
                if sala.fase == "cuenta" and t.en_ronda:
                    t.ry = numero(msg.get("ry"), t.ry, 100)
                    return      # en el pedestal no se mueve nadie
                nx, ny, nz = numero(msg.get("x"), t.x), numero(msg.get("y"), t.y), numero(msg.get("z"), t.z)
                if nx * nx + nz * nz > mundo_arena.RADIO_ARENA ** 2:
                    return
                t.x, t.y, t.z = nx, ny, nz
                t.ry = numero(msg.get("ry"), t.ry, 100)
                t.rx = numero(msg.get("rx"), t.rx, 2)
                t.banderas = int(numero(msg.get("f"), 0, 255))
                arma = str(msg.get("a", ""))[:12]
                t.arma = arma if arma in ("Bow", "Spear", "Sword", "Knife", "Bottle",
                                          "Lighter", "Rama", "Muslo", "Costilla") else ""
        elif tipo == "tiro":
            cliente.tiros = [x for x in cliente.tiros if ahora - x < 1.0]
            if len(cliente.tiros) >= 4:
                return
            cliente.tiros.append(ahora)
            p, v = msg.get("p") or [], msg.get("v") or []
            if len(p) == 3 and len(v) == 3:
                with sala.cerrojo:
                    sala.tiro(t, str(msg.get("k")), *(numero(a) for a in p), *(numero(a, 0, 200) for a in v), ahora)
        elif tipo == "golpe":
            with sala.cerrojo:
                sala.golpe(t, str(msg.get("k")), ahora)
        elif tipo == "empezar":
            sala.pedir_empezar(t)
        elif tipo == "herida":
            with sala.cerrojo:
                sala.dano_propio(t, numero(msg.get("v"), 0, 20), ahora)


def bucle():
    anterior = time.monotonic()
    while True:
        ahora = time.monotonic()
        dt = min(0.25, ahora - anterior)
        anterior = ahora
        try:
            with SALAS_CERROJO:
                salas = list(SALAS.values())
            for sala in salas:
                gente = sala.humanos()
                if not gente:
                    continue      # una sala sin personas no corre: nadie la mira
                sala.paso(dt, ahora)
                con_plantel = sala.version_plantel != getattr(sala, "plantel_enviado", -1)
                sala.plantel_enviado = sala.version_plantel
                with sala.cerrojo:
                    texto = json.dumps(sala.estado(ahora, con_plantel), separators=(",", ":"))
                for t in gente:
                    if t.cliente:
                        t.cliente.enviar(texto)
            limpiar_salas(ahora)
        except Exception as e:
            import traceback
            traceback.print_exc()
            print("error en la vuelta:", e, flush=True)
        dormir = TICK - (time.monotonic() - ahora)
        if dormir > 0:
            time.sleep(dormir)


def main():
    threading.Thread(target=bucle, daemon=True).start()
    servidor = ThreadingHTTPServer(("127.0.0.1", PUERTO), Manejador)
    servidor.daemon_threads = True
    print(f"The Arena escuchando en http://127.0.0.1:{PUERTO}", flush=True)
    if BASE_DATOS.tipo == "memoria":
        print("OJO: sin Supabase configurado. Perfiles y partidas viven en memoria y se "
              "pierden al reiniciar. Para guardarlos en Supabase: ./configurar_supabase.sh", flush=True)
    else:
        print("Base de datos: Supabase", flush=True)
    try:
        servidor.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
