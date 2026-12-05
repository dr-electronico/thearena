"""El mundo de The Arena, del lado del servidor.

Los bots tienen que chocar con los MISMOS arboles que ve cada jugador. Antes el
bosque salia de Math.random() y cada navegador plantaba el suyo; con varias
personas en la misma arena, uno se escondia detras de un pino que el otro no
tenia. Ahora el servidor sortea una SEMILLA por partida y la manda, y los dos
lados siembran con el mismo generador (mulberry32) y en el mismo orden.

Dos formulas que "tienen que dar lo mismo" terminan no dandolo (paso en Frente
de Batalla), asi que test_arena.py corre el generador de la pagina con jsc y lo
compara arbol por arbol con este.
"""

import math

RADIO_ARENA = 600.0
ARBOLES = 3500
RADIO_ARBOL = 0.8

# La cornucopia: las mismas cajas que arma createCornucopia() en la pagina.
OX, OZ = 0.0, -45.0
CAJAS = [
    (OX - 10, OX + 10, OZ - 5.4, OZ - 4.6),
    (OX - 10, OX + 10, OZ + 4.6, OZ + 5.4),
    (OX + 8.0, OX + 10, OZ - 6, OZ + 6),
    (OX - 10.2, OX - 9.0, OZ - 5.6, OZ - 4.4),
    (OX - 10.2, OX - 9.0, OZ + 4.4, OZ + 5.6),
]

# Los 24 pedestales donde arranca cada tributo.
PEDESTALES = [(math.cos(i / 24 * math.pi * 2) * 15, math.sin(i / 24 * math.pi * 2) * 15)
              for i in range(24)]


def _imul(a, b):
    return (a * b) & 0xFFFFFFFF


def mulberry32(semilla):
    """El mismo generador que `azarConSemilla` en realWorldSim.js."""
    estado = [semilla & 0xFFFFFFFF]

    def siguiente():
        a = (estado[0] + 0x6D2B79F5) & 0xFFFFFFFF
        estado[0] = a
        t = _imul(a ^ (a >> 15), 1 | a)
        t = ((t + _imul(t ^ (t >> 7), 61 | t)) & 0xFFFFFFFF) ^ t
        return ((t ^ (t >> 14)) & 0xFFFFFFFF) / 4294967296

    return siguiente


def centro_rio(x):
    return math.sin(x / 150) * 120 + 350


def _suave(t):
    t = min(1.0, max(0.0, t))
    return t * t * (3 - 2 * t)


def altura(x, z):
    """El relieve: la MISMA formula que alturaTerreno() en realWorldSim.js.

    Colinas de hasta ~25 m, planas en el centro (pedestales y cornucopia) y a
    lo largo del rio (el cauce esta excavado a y=0), y subiendo contra la
    muralla. Es una formula y no una grilla porque la pagina y el servidor la
    tienen que calcular igual en cualquier punto; test_arena.py las compara.
    """
    r = math.sqrt(x * x + z * z)
    rio = abs(z - centro_rio(x))
    lejos_centro = _suave((r - 80) / 100)
    lejos_rio = _suave((rio - 62) / 70)
    colinas = (math.sin(x / 97 + 1.3) * math.cos(z / 113 - 0.6) * 7
               + math.sin((x + z) / 61 + 2.1) * 3
               + math.cos((x - z) / 47 - 0.4) * 1.6
               + math.sin(x / 211 + z / 173 + 4.2) * 6)
    borde = _suave((r - 480) / 120) * 12
    return (max(0.0, colinas + 7.5) * lejos_centro * lejos_rio + borde * lejos_rio) * 1.6


def bosque(semilla):
    """[(x, z, alto, es_pino)] en el mismo orden que createForest()."""
    azar = mulberry32(semilla)
    arboles = []
    while len(arboles) < ARBOLES:
        angulo = azar() * math.pi * 2
        distancia = 40 + azar() * (RADIO_ARENA - 80)
        x, z = math.cos(angulo) * distancia, math.sin(angulo) * distancia
        if abs(z - centro_rio(x)) < 60:
            continue
        es_pino = azar() > 0.5
        alto = 15 + azar() * 10 if es_pino else 5.0 + azar() * 10.0
        arboles.append((x, z, alto, es_pino))
    return arboles


class Mundo:
    """Lo que un bot necesita saber para no caminar a traves de las cosas."""

    CELDA = 20.0

    def __init__(self, semilla):
        self.semilla = semilla
        self.arboles = bosque(semilla)
        self.grilla = {}
        for x, z, alto, pino in self.arboles:
            clave = (int(math.floor(x / self.CELDA)), int(math.floor(z / self.CELDA)))
            self.grilla.setdefault(clave, []).append((x, z, alto, pino))

    def arboles_cerca(self, x, z, completos=False):
        cx, cz = int(math.floor(x / self.CELDA)), int(math.floor(z / self.CELDA))
        for ix in (-1, 0, 1):
            for iz in (-1, 0, 1):
                for arbol in self.grilla.get((cx + ix, cz + iz), ()):
                    yield arbol if completos else arbol[:2]

    def arbol_mas_cercano(self, x, z):
        mejor, mejor_d = None, 1e9
        for arbol in self.arboles_cerca(x, z, completos=True):
            d = (arbol[0] - x) ** 2 + (arbol[1] - z) ** 2
            if d < mejor_d:
                mejor, mejor_d = arbol, d
        return mejor

    def altura(self, x, z):
        return altura(x, z)

    def en_rio(self, x, z, margen=0.0):
        return abs(z - centro_rio(x)) < 35 + margen

    def choca(self, x, z, radio=0.45):
        if x * x + z * z > (RADIO_ARENA - 2) ** 2:
            return True
        for ax, az in self.arboles_cerca(x, z):
            if (x - ax) ** 2 + (z - az) ** 2 < (RADIO_ARBOL + radio) ** 2:
                return True
        for x1, x2, z1, z2 in CAJAS:
            if x1 - radio <= x <= x2 + radio and z1 - radio <= z <= z2 + radio:
                return True
        return False

    def tronco_en(self, x, y, z):
        """Una flecha a esta altura y en este punto, ¿se clava en un arbol?"""
        if y - altura(x, z) > 7:
            return False
        for ax, az in self.arboles_cerca(x, z):
            if (x - ax) ** 2 + (z - az) ** 2 < 0.36 * 0.36:
                return True
        return False

    def hay_vista(self, x1, z1, x2, z2):
        """Linea libre de troncos entre dos puntos (se mira cada 2 m)."""
        d = math.hypot(x2 - x1, z2 - z1)
        pasos = max(1, int(d / 2))
        for i in range(1, pasos):
            t = i / pasos
            x, z = x1 + (x2 - x1) * t, z1 + (z2 - z1) * t
            for ax, az in self.arboles_cerca(x, z):
                if (x - ax) ** 2 + (z - az) ** 2 < 0.55 * 0.55:
                    return False
        return True
