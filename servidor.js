// The Arena en línea: el árbitro de una sala, pasado de servidor.py a JavaScript.
//
// Antes esto corría en la Mac (servidor.py + mundo_arena.py) y todos se conectaban
// por un túnel. Ahora corre en un Web Worker en el navegador del que abre la sala
// (el ANFITRIÓN); los demás se conectan directo a él por WebRTC (red-p2p.js, en
// la-ultima-chance.vercel.app). Un Worker = una sala: lo de "todas las salas"
// (SALAS, códigos, limpiar salas vacías) ahora lo hace api/p2p.js.
//
// Lo que no cambia: el ÁRBITRO decide los golpes y las muertes (la vida de cada
// tributo está acá, no en el navegador de cada uno); cada navegador decide por
// dónde camina, para que moverse no se sienta pegajoso. Una flecha la tira el
// navegador, pero su vuelo y a quién le pega lo calcula el árbitro. Los mensajes
// son EXACTAMENTE los mismos que mandaba servidor.py: red.js casi no se tocó.
//
// Cosas de Python que en JS dan distinto y acá están a mano:
//   - round() de Python redondea al par (round(72.5) = 72): ver `redondear`.
//   - `%` con negativos: en Python da positivo, en JS no (ver `anguloCorto`).
//   - int() trunca: Math.trunc. `//` es Math.floor.
//   - los dict mantienen el orden de entrada: acá son Map, que también.
//   - max() de Python se queda con el PRIMERO de los empatados: igual acá.
//
// Protocolo con red-p2p.js. El Worker recibe:
//   {tipo:'sala', codigo, privada, publica, solo}   una vez, antes que nada
//   {tipo:'conectar', id} / {tipo:'mensaje', id, texto} / {tipo:'desconectar', id}
// y manda {tipo:'enviar', id, texto} y {tipo:'cerrar', id}. El anfitrión es 'yo'.

'use strict';

// Acá se anotan las estadísticas (partidas, victorias, bajas, muertes) y el resumen
// de cada ronda. Antes lo hacía base_arena.py desde la Mac.
const API_ARENA = 'https://la-ultima-chance.vercel.app/api/arena';

const TICK = 1 / 20;
const VIDA_MAX = 100;
const MAX_TRIBUTOS = 24;              // uno por pedestal
const BOTS_EN_PARTIDA_SOLO = 11;      // doce distritos: vos y once más
// La batalla online se completaba con bots hasta este total mientras no había
// gente. Sigue existiendo, pero ninguna sala pública lo usa (Lauti la pidió
// "online, sin bots"), igual que en servidor.py.
const RELLENO_ONLINE = 8;
const NOMBRE_EQUIPO = { 1: 'Rojo', 2: 'Azul' };
const CUENTA_REGRESIVA = 10;
const DESCANSO = 8;                   // festejo entre ronda y ronda
const RONDA_MAXIMA = 8 * 60;          // si nadie gana antes, gana el que más bajas hizo

const GRAVEDAD = 9.0;                 // la misma que updateProjectiles() en la página
const ARMAS = {
    // velocidad a carga completa (igual que fireWeapon), daño a carga completa
    Bow: { vel: 52.0, dano: 55, minimo: 15 },
    Spear: { vel: 38.0, dano: 75, minimo: 25 },
};
const CUERPO_A_CUERPO = { Sword: { alcance: 3.5, dano: 40 }, Knife: { alcance: 2.2, dano: 25 } };
const RADIO_CUERPO = 0.5;
const ALTO_CUERPO = 1.9;

const BOT_CAMINA = 6.5;
const BOT_CORRE = 9.5;
const BOT_VISTA = 70.0;
// Lo que hace justo a un bot contra una persona. Sin esto, parado en el pedestal
// se moría a los cinco segundos de entrar, y "no anda" era la única lectura.
const BOT_TREGUA = 8.0;       // segundos al empezar la ronda sin que los bots ataquen
const BOT_REACCION = 1.0;     // desde que ve a alguien hasta que le tira
const BOT_DANO_A_PERSONAS = 0.6;

// Supervivencia de los bots, por segundo. Con 0,45 de sed a los ~2 minutos van
// al río; con 0,3 de hambre a los ~3 cazan, arman una fogata y comen.
const BOT_SED = 0.45;
const BOT_HAMBRE = 0.3;
const BOT_NECESIDAD = 45;     // por debajo de esto dejan lo que están haciendo
// Banderas extra que solo usan los bots (las de una persona llegan hasta 32).
const BEBE = 64, COME = 128, TREPA = 256, FOGATA = 512;

// --- lo de Python, a mano ------------------------------------------------------------
// round() de Python: al par cuando cae justo en el medio (y simétrico con negativos).
function redondear(x, n = 0) {
    const f = 10 ** n, v = x * f;
    let r = Math.round(v);
    if (Math.abs(v % 1) === 0.5) r = 2 * Math.round(v / 2);
    return r / f;
}
const azar = Math.random;
const uniforme = (a, b) => a + (b - a) * Math.random();
const unoDe = (lista) => lista[Math.floor(Math.random() * lista.length)];
// random.gauss: Box-Muller (1 - random para no hacer log(0))
function gauss(mu, sigma) {
    const u = 1 - Math.random(), v = Math.random();
    return mu + sigma * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
function mezclar(lista) {
    for (let i = lista.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [lista[i], lista[j]] = [lista[j], lista[i]];
    }
    return lista;
}
const TAU = Math.PI * 2;
// (a + pi) % 2pi en Python siempre da positivo; en JS hay que forzarlo
function anguloCorto(a) {
    return (((a + Math.PI) % TAU) + TAU) % TAU - Math.PI;
}
const ahoraSeg = () => performance.now() / 1000;


// --- El mundo (mundo_arena.py) ----------------------------------------------------------
// Los bots tienen que chocar con los MISMOS árboles que ve cada jugador: la sala
// sortea una semilla, la manda en la bienvenida y los dos lados siembran con el
// mismo generador (mulberry32) y en el mismo orden que createForest().
const RADIO_ARENA = 600.0;
const ARBOLES = 3500;
const RADIO_ARBOL = 0.8;

// La cornucopia: las mismas cajas que arma createCornucopia() en la página.
const OX = 0.0, OZ = -45.0;
const CAJAS = [
    [OX - 10, OX + 10, OZ - 5.4, OZ - 4.6],
    [OX - 10, OX + 10, OZ + 4.6, OZ + 5.4],
    [OX + 8.0, OX + 10, OZ - 6, OZ + 6],
    [OX - 10.2, OX - 9.0, OZ - 5.6, OZ - 4.4],
    [OX - 10.2, OX - 9.0, OZ + 4.4, OZ + 5.6],
];

// Los 24 pedestales donde arranca cada tributo.
const PEDESTALES = Array.from({ length: 24 }, (_, i) =>
    [Math.cos(i / 24 * Math.PI * 2) * 15, Math.sin(i / 24 * Math.PI * 2) * 15]);

// El mismo generador que azarConSemilla() en realWorldSim.js (copiado tal cual)
function mulberry32(semilla) {
    let a = semilla >>> 0;
    return function () {
        a |= 0; a = a + 0x6D2B79F5 | 0;
        let t = Math.imul(a ^ a >>> 15, 1 | a);
        t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
        return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
}

const centroRio = (x) => Math.sin(x / 150) * 120 + 350;

// El relieve: la MISMA fórmula que alturaTerreno() en realWorldSim.js.
function altura(x, z) {
    const suave = (t) => { t = Math.min(1, Math.max(0, t)); return t * t * (3 - 2 * t); };
    const r = Math.sqrt(x * x + z * z);
    const rio = Math.abs(z - centroRio(x));
    const lejosCentro = suave((r - 80) / 100);
    const lejosRio = suave((rio - 62) / 70);
    const colinas = Math.sin(x / 97 + 1.3) * Math.cos(z / 113 - 0.6) * 7
        + Math.sin((x + z) / 61 + 2.1) * 3
        + Math.cos((x - z) / 47 - 0.4) * 1.6
        + Math.sin(x / 211 + z / 173 + 4.2) * 6;
    const borde = suave((r - 480) / 120) * 12;
    return (Math.max(0, colinas + 7.5) * lejosCentro * lejosRio + borde * lejosRio) * 1.6;
}

// [[x, z, alto, esPino]] en el mismo orden que createForest(). OJO: el orden de
// las llamadas a azar() es parte del formato.
function bosque(semilla) {
    const r = mulberry32(semilla);
    const arboles = [];
    while (arboles.length < ARBOLES) {
        const angulo = r() * Math.PI * 2;
        const distancia = 40 + r() * (RADIO_ARENA - 80);
        const x = Math.cos(angulo) * distancia, z = Math.sin(angulo) * distancia;
        if (Math.abs(z - centroRio(x)) < 60) continue;
        const esPino = r() > 0.5;
        const alto = esPino ? 15 + r() * 10 : 5.0 + r() * 10.0;
        arboles.push([x, z, alto, esPino]);
    }
    return arboles;
}

// Lo que un bot necesita saber para no caminar a través de las cosas.
class Mundo {
    constructor(semilla) {
        this.semilla = semilla;
        this.arboles = bosque(semilla);
        this.grilla = new Map();
        for (const a of this.arboles) {
            const k = Mundo.clave(Math.floor(a[0] / Mundo.CELDA), Math.floor(a[1] / Mundo.CELDA));
            let celda = this.grilla.get(k);
            if (!celda) this.grilla.set(k, celda = []);
            celda.push(a);
        }
    }
    static clave(cx, cz) { return cx * 100003 + cz; }   // un número: más rápido que un texto

    // Recorre los árboles de las 9 celdas de alrededor. Si `cada` devuelve true, corta.
    arbolesCerca(x, z, cada) {
        const cx = Math.floor(x / Mundo.CELDA), cz = Math.floor(z / Mundo.CELDA);
        for (let ix = -1; ix <= 1; ix++) {
            for (let iz = -1; iz <= 1; iz++) {
                const celda = this.grilla.get(Mundo.clave(cx + ix, cz + iz));
                if (!celda) continue;
                for (const a of celda) if (cada(a)) return true;
            }
        }
        return false;
    }

    arbolMasCercano(x, z) {
        let mejor = null, mejorD = 1e9;
        this.arbolesCerca(x, z, (a) => {
            const d = (a[0] - x) ** 2 + (a[1] - z) ** 2;
            if (d < mejorD) { mejor = a; mejorD = d; }
            return false;
        });
        return mejor;
    }

    enRio(x, z, margen = 0) { return Math.abs(z - centroRio(x)) < 35 + margen; }

    choca(x, z, radio = 0.45) {
        if (x * x + z * z > (RADIO_ARENA - 2) ** 2) return true;
        const lim = (RADIO_ARBOL + radio) ** 2;
        if (this.arbolesCerca(x, z, (a) => (x - a[0]) ** 2 + (z - a[1]) ** 2 < lim)) return true;
        for (const [x1, x2, z1, z2] of CAJAS) {
            if (x1 - radio <= x && x <= x2 + radio && z1 - radio <= z && z <= z2 + radio) return true;
        }
        return false;
    }

    // Una flecha a esta altura y en este punto, ¿se clava en un árbol?
    troncoEn(x, y, z) {
        if (y - altura(x, z) > 7) return false;
        return this.arbolesCerca(x, z, (a) => (x - a[0]) ** 2 + (z - a[1]) ** 2 < 0.36 * 0.36);
    }

    // Línea libre de troncos entre dos puntos (se mira cada 2 m).
    hayVista(x1, z1, x2, z2) {
        const d = Math.hypot(x2 - x1, z2 - z1);
        const pasos = Math.max(1, Math.trunc(d / 2));
        for (let i = 1; i < pasos; i++) {
            const t = i / pasos;
            const x = x1 + (x2 - x1) * t, z = z1 + (z2 - z1) * t;
            if (this.arbolesCerca(x, z, (a) => (x - a[0]) ** 2 + (z - a[1]) ** 2 < 0.55 * 0.55)) return false;
        }
        return true;
    }
}
Mundo.CELDA = 20.0;


// --- Nombres y aspecto (base_arena.py / servidor.py) -------------------------------------
// Cualquier nombre, repetido o no, con emojis y símbolos (el  del teclado de Mac
// incluido). Lo único que no pasa: vacío, más de 16 caracteres, saltos de línea y
// caracteres de control. Se cuentan como Python: por letra, no por mitades UTF-16.
const LARGO_NOMBRE = 16;
const TOKEN_VALIDO = /^[A-Za-z0-9_\-]{20,64}$/;
function nombreOk(nombre) {
    if (typeof nombre !== 'string' || !nombre.trim() || nombre.trim() !== nombre) return false;
    const letras = [...nombre];
    if (letras.length > LARGO_NOMBRE) return false;
    return letras.every(c => c.codePointAt(0) >= 32 && c.codePointAt(0) !== 127);
}
const tokenOk = (t) => !!t && TOKEN_VALIDO.test(t);

// Lo que se puede elegir del aspecto: lo mismo que Personaje.OPCIONES en
// personaje.js. Lo que llega con otra clave o valor se descarta.
const APARIENCIA_COLORES = ['skin', 'hair', 'clothes', 'pants', 'boots', 'eyes', 'capa'];
const APARIENCIA_OPCIONES = {
    peinado: ['corto', 'largo', 'trenza', 'coleta', 'rodete', 'cresta', 'rapado'],
    ropa: ['chaqueta', 'remera', 'tunica', 'armadura'],
    accesorio: ['ninguno', 'capa', 'carcaj', 'mochila', 'bufanda'],
    barba: ['ninguna', 'sombra', 'completa'],
};
function limpiarApariencia(dato) {
    if (!dato || typeof dato !== 'object' || Array.isArray(dato)) return {};
    const limpia = {};
    for (const k of APARIENCIA_COLORES) {
        const v = dato[k];
        if (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v)) limpia[k] = v;
    }
    for (const [k, validos] of Object.entries(APARIENCIA_OPCIONES)) {
        if (validos.includes(dato[k])) limpia[k] = dato[k];
    }
    return limpia;
}

function coloresDeBot() {
    return {
        skin: unoDe(['#f0c8a0', '#e8b882', '#d0a070', '#a6734a', '#70411a']),
        hair: unoDe(['#1a1008', '#5c3317', '#f1c40f', '#c0392b', '#404040']),
        // Colores de distrito, fuertes: vestidos de verde oscuro los bots se
        // perdían en el bosque y disparaban "desde la nada".
        clothes: unoDe(['#c0392b', '#2980b9', '#8e44ad', '#d35400', '#f1c40f', '#16a085', '#e67e22']),
        pants: unoDe(['#4a3c2a', '#2c3e50', '#1a1008', '#7f8c8d']),
        boots: unoDe(['#3a2616', '#1a1a1a', '#5c4033']),
        capa: unoDe(['#7b241c', '#1f3a5f', '#2d4a1e', '#4a235a']),
        peinado: unoDe(APARIENCIA_OPCIONES.peinado),
        ropa: unoDe(APARIENCIA_OPCIONES.ropa),
        accesorio: unoDe(APARIENCIA_OPCIONES.accesorio),
        barba: unoDe(APARIENCIA_OPCIONES.barba),
    };
}

// Lo que llega de un navegador como número: si no es un número de verdad, el de
// defecto; y nunca más allá del tope (el float() de servidor.py).
function numero(valor, defecto = 0, tope = 1e5) {
    let v;
    if (typeof valor === 'number') v = valor;
    else if (typeof valor === 'boolean') v = valor ? 1 : 0;
    else if (typeof valor === 'string' && valor.trim()) v = Number(valor.trim());
    else return defecto;
    if (!Number.isFinite(v)) return defecto;
    return Math.max(-tope, Math.min(tope, v));
}


// --- Las estadísticas, a la base (antes: el Escritor de base_arena.py) -------------------
// No se manda cada baja apenas pasa: se juntan por jugador y salen todas juntas al
// terminar la ronda (y, por las dudas, cada minuto). Un pedido por baja con 24
// tributos peleando sería un montón de pedidos para nada.
// Los jugadores vienen identificados por su "público" (ver api/arena.js): la llave
// de verdad (el token) no sale del navegador de cada uno, porque este árbitro corre
// en la compu de OTRA persona.
const Anotador = {
    pendientes: new Map(),        // publico -> {partidas, victorias, bajas, muertes}
    partidas: [],
    ultimo: 0,
    sumar(publico, cuanto) {
        if (!publico) return;
        let p = this.pendientes.get(publico);
        if (!p) this.pendientes.set(publico, p = { partidas: 0, victorias: 0, bajas: 0, muertes: 0 });
        for (const k in cuanto) p[k] += cuanto[k];
    },
    partida(resumen) { this.partidas.push(resumen); this.partidas.splice(0, this.partidas.length - 5); },
    vaciar(ahora) {
        this.ultimo = ahora;
        if (!this.pendientes.size && !this.partidas.length) return;
        const lote = [...this.pendientes].slice(0, 30).map(([publico, p]) => ({ publico, ...p }));
        const partidas = this.partidas.splice(0);
        this.pendientes.clear();
        this.mandar({ accion: 'sumar', lote, partidas }, 0);
    },
    mandar(datos, intento) {
        if (typeof fetch !== 'function') return;
        fetch(API_ARENA, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify(datos), keepalive: true })
            .then(r => { if (!r.ok && r.status >= 500) throw new Error('base ' + r.status); })
            .catch(e => {
                // Sin internet (contra bots en un avión) no pasa nada: se pierde la anotación, no el juego
                if (intento < 2) setTimeout(() => this.mandar(datos, intento + 1), 1000 + intento * 2000);
                else console.warn('[arena] no pude anotar las estadísticas:', e.message);
            });
    },
};


// --- Un tributo ------------------------------------------------------------------------
class Tributo {
    constructor(ident, nombre, bot, genero = 'male', colores = null, token = null) {
        this.id = ident;
        this.nombre = nombre;
        this.bot = bot;
        this.genero = genero === 'male' || genero === 'female' ? genero : 'male';
        this.colores = colores || {};
        this.token = token;           // el "público" del perfil, para las estadísticas
        this.cliente = null;
        this.x = 15.0; this.y = 0.0; this.z = 0.0;
        this.ry = 0.0;                // hacia dónde mira (0 = hacia -Z, como en la página)
        this.rx = 0.0;
        this.banderas = 0;            // 1 camina, 2 agachado, 4 nadando, 8 corre
        this.arma = 'Knife';
        this.vida = VIDA_MAX;
        this.equipo = 1;              // 1 = rojo, 2 = azul (se sortea en cada ronda)
        this.enRonda = false;         // false = mirando (llegó tarde o ya cayó)
        this.bajas = 0;
        this.muertes = 0;
        this.ultimoMensaje = ahoraSeg();
        // cerebro de bot
        this.objetivo = null;
        this.objetivoDesde = 0;       // getattr(b, "objetivo_desde", 0) en Python
        this.destino = null;
        this.cambiarDestino = 0.0;
        this.proximoAtaque = 0.0;
        this.proximaMirada = 0.0;
        this.lado = unoDe([-1, 1]);
        this.puntera = uniforme(0.03, 0.09);    // cuánto le erra, en radianes
        this.sed = uniforme(70, 100);
        this.hambre = uniforme(70, 100);
        // La mitad son cautelosos: no salen a buscar pelea, solo se defienden o
        // atacan a quien tienen muy cerca. Si todos cazaban a todos, en dos
        // minutos quedaba uno y nunca se los veía tomar agua ni comer.
        this.cauteloso = azar() < 0.5;
        this.tarea = null;
        this.proximaTrepada = ahoraSeg() + uniforme(20, 60);
        this.danoNecesidad = 0.0;
    }

    get vivo() { return this.enRonda && this.vida > 0; }

    fila() {
        return [this.id, redondear(this.x, 2), redondear(this.y, 2), redondear(this.z, 2),
            redondear(this.ry, 3), this.banderas, this.arma, redondear(this.vida),
            this.enRonda ? 1 : 0];
    }

    ficha() {
        return { id: this.id, n: this.nombre, b: this.bot, g: this.genero,
            c: this.colores, k: this.bajas, m: this.muertes, e: this.equipo };
    }
}


// --- La sala -----------------------------------------------------------------------------
class Sala {
    constructor(codigo, privada, conBots, modo, relleno = false) {
        this.codigo = codigo;
        this.privada = privada;
        this.conBots = conBots;
        this.relleno = relleno;
        this.modo = modo;
        this.solo = false;
        this.semilla = 1 + Math.floor(Math.random() * (2 ** 31 - 1));
        this.mundo = new Mundo(this.semilla);
        this.tributos = new Map();
        this.flechas = [];
        this.fogatas = [];            // {id, x, z, y, hasta}: las que arman los bots
        this.proximaFogata = 1;
        this.fase = 'espera';
        // Las partidas privadas no arrancan solas: las larga el que las creó (el
        // dueño) con el botón "Empezar partida". Hasta entonces el mundo de todos
        // está quieto, así que nadie pierde vida esperando a un amigo.
        this.dueno = null;
        this.empezarPedido = false;
        this.finFase = 0.0;
        this.inicioRonda = 0.0;
        this.ronda = 0;
        this.ganador = null;
        this.proximoId = 1;
        this.versionPlantel = 0;
        this.plantelEnviado = -1;
    }

    // -- gente --
    humanos() { return [...this.tributos.values()].filter(t => !t.bot); }
    hayLugar() { return this.humanos().length < MAX_TRIBUTOS; }

    entrar(cliente, nombre, genero, colores, token) {
        // Dos "Lauti" en la misma partida es válido: cada tributo tiene su id.
        const t = new Tributo(this.proximoId++, nombre, false, genero, colores, token);
        t.cliente = cliente;
        t.enRonda = this.fase === 'espera';
        t.x = uniforme(-6, 6); t.z = uniforme(12, 20);
        // Una persona reemplaza a un bot, no se suma. Si la ronda ya empezó y hay
        // un bot vivo, entra EN SU LUGAR (donde estaba, con vida llena).
        const botsVivos = [...this.tributos.values()].filter(b => b.bot && b.vivo);
        if ((this.fase === 'juego' || this.fase === 'cuenta') && botsVivos.length && (this.relleno || this.conBots)) {
            const b = unoDe(botsVivos);
            t.x = b.x; t.y = b.y; t.z = b.z; t.ry = b.ry;
            t.equipo = b.equipo;          // hereda el equipo del bot que reemplaza
            t.enRonda = true;
            this.tributos.delete(b.id);
        } else if (this.tributos.size >= MAX_TRIBUTOS) {
            const todos = [...this.tributos.values()];
            const bot = todos.find(b => b.bot && !b.vivo) || todos.find(b => b.bot);
            if (bot) this.tributos.delete(bot.id);
        }
        this.tributos.set(t.id, t);
        if (this.dueno === null) this.dueno = t.id;
        this.versionPlantel++;
        this.completarBots();
        return t;
    }

    salir(t) {
        this.tributos.delete(t.id);
        if (this.dueno === t.id) {
            const otros = this.humanos();
            this.dueno = otros.length ? otros[0].id : null;
        }
        this.versionPlantel++;
    }

    completarBots(sobrantes = true) {
        let objetivo;
        if (this.relleno) objetivo = Math.max(RELLENO_ONLINE, this.humanos().length);
        else if (this.conBots) objetivo = Math.max(this.humanos().length + BOTS_EN_PARTIDA_SOLO, 12);
        else objetivo = this.humanos().length;
        objetivo = Math.min(objetivo, MAX_TRIBUTOS);
        // Bots de más (entró gente): se van primero los que ya cayeron. En medio de
        // una ronda no se saca a ninguno vivo, se espera a la próxima.
        if (sobrantes) {
            const bots = [...this.tributos.values()].filter(t => t.bot);
            // sorted(key=vivo) de Python: estable, los caídos (False) primero
            bots.sort((a, b) => (a.vivo ? 1 : 0) - (b.vivo ? 1 : 0));
            while (this.tributos.size > objetivo && bots.length) {
                const b = bots.shift();
                if (b.vivo && this.fase === 'juego') break;
                this.tributos.delete(b.id);
                this.versionPlantel++;
            }
        }
        let distrito = 1;
        while (this.tributos.size < objetivo) {
            const usados = new Set([...this.tributos.values()].map(t => t.nombre));
            while (usados.has(`Distrito ${distrito}`)) distrito++;
            const bot = new Tributo(this.proximoId++, `Distrito ${distrito}`, true,
                unoDe(['male', 'female']), coloresDeBot());
            bot.enRonda = this.fase === 'espera';
            bot.x = uniforme(-40, 40); bot.z = uniforme(10, 40);
            this.tributos.set(bot.id, bot);
            this.versionPlantel++;
        }
    }

    // -- rondas --
    paso(dt, ahora) {
        if (this.fase === 'espera') {
            const listos = this.tributos.size;
            // La pública arranca sola (no hay dueño); la privada espera el botón.
            if (listos >= 2 && (!this.privada || this.empezarPedido)) this.empezarCuenta(ahora);
        } else if (this.fase === 'cuenta') {
            if (ahora >= this.finFase) {
                this.fase = 'juego';
                this.inicioRonda = ahora;
                this.avisar({ t: 'ronda', f: 'juego', r: this.ronda });
            }
        } else if (this.fase === 'juego') {
            const vivos = [...this.tributos.values()].filter(t => t.vivo);
            const humanosVivos = vivos.filter(t => !t.bot);
            // En una partida con bots, si todas las personas ya cayeron no tiene
            // sentido hacerlas mirar diez minutos a los bots.
            const soloQuedanBots = this.conBots && this.humanos().length > 0 && !humanosVivos.length;
            const unSoloEquipo = new Set(vivos.map(t => t.equipo)).size <= 1;
            if (unSoloEquipo || ahora - this.inicioRonda > RONDA_MAXIMA || soloQuedanBots) this.terminarRonda(ahora, vivos);
        } else if (this.fase === 'fin') {
            if (ahora >= this.finFase) {
                if (this.tributos.size >= 2) this.empezarCuenta(ahora);
                else {
                    this.fase = 'espera';
                    for (const t of this.tributos.values()) { t.enRonda = true; t.vida = VIDA_MAX; }
                    this.avisar({ t: 'ronda', f: 'espera' });
                }
            }
        }

        for (const t of [...this.tributos.values()]) if (t.bot) this.pensarBot(t, dt, ahora);
        this.moverFlechas(dt, ahora);
        if (this.fogatas.length) this.fogatas = this.fogatas.filter(f => f.hasta > ahora);
    }

    empezarCuenta(ahora) {
        this.fase = 'cuenta';
        this.empezarPedido = false;
        this.ronda++;
        this.finFase = ahora + CUENTA_REGRESIVA;
        this.ganador = null;
        this.flechas = [];
        this.fogatas = [];
        this.completarBots();
        // Dos equipos sorteados de nuevo en cada ronda. Cada uno arranca en
        // pedestales SEGUIDOS (un arco del círculo) y no salteados: si no, uno no
        // sabía quién era su compañero hasta que le erraba un flechazo.
        const gente = mezclar([...this.tributos.values()]);
        const mitad = Math.floor((gente.length + 1) / 2);
        const cuantosLugares = PEDESTALES.length;
        const inicio = Math.floor(Math.random() * cuantosLugares);
        const paso = Math.max(1, Math.floor(cuantosLugares / Math.max(1, gente.length)));
        const ubicaciones = {};
        gente.forEach((t, i) => {
            const lugar = (inicio + i * paso) % cuantosLugares;
            t.equipo = i < mitad ? 1 : 2;
            const [px, pz] = PEDESTALES[lugar];
            t.x = px; t.y = 0.6; t.z = pz;
            // mirando hacia la cornucopia
            t.ry = Math.atan2(-(0 - px), -(-45 - pz));
            t.vida = VIDA_MAX; t.enRonda = true;
            t.objetivo = null; t.destino = null; t.tarea = null;
            t.sed = uniforme(55, 90); t.hambre = uniforme(60, 95);
            if (t.bot) t.arma = unoDe(['Bow', 'Bow', 'Spear', 'Sword', 'Knife']);
            ubicaciones[t.id] = [redondear(px, 2), redondear(pz, 2), redondear(t.ry, 3)];
        });
        this.versionPlantel++;
        this.avisar({ t: 'ronda', f: 'cuenta', s: CUENTA_REGRESIVA, r: this.ronda, u: ubicaciones });
    }

    // El dueño apretó "Empezar partida" (o Enter).
    pedirEmpezar(t) {
        if (this.fase !== 'espera' || t.id !== this.dueno) return;
        // Solo: la ronda se ganaría en el pedestal, sin pelear.
        if (this.tributos.size < 2) return;
        this.empezarPedido = true;
    }

    terminarRonda(ahora, vivos) {
        // Gana el último EQUIPO en pie. Si se acabó el tiempo con los dos vivos,
        // gana el que hizo más bajas entre todos sus tributos.
        const equiposVivos = new Set(vivos.map(t => t.equipo));
        let equipoGanador = null;
        if (equiposVivos.size === 1) equipoGanador = [...equiposVivos][0];
        else {
            const bajas = new Map();
            for (const t of this.tributos.values()) bajas.set(t.equipo, (bajas.get(t.equipo) || 0) + t.bajas);
            let mejor = -Infinity;
            for (const [e, k] of bajas) if (k > mejor) { mejor = k; equipoGanador = e; }
        }
        const ganadores = [...this.tributos.values()].filter(t => t.equipo === equipoGanador);
        let ganador = null;
        if (vivos.length === 1) ganador = vivos[0];
        else if (ganadores.length) ganador = ganadores.reduce((m, t) => t.bajas > m.bajas ? t : m);
        // El nombre que se guarda: el último en pie, o el equipo entero.
        if (vivos.length === 1 && ganador) this.ganador = ganador.nombre;
        else if (equipoGanador) this.ganador = `Equipo ${NOMBRE_EQUIPO[equipoGanador] || equipoGanador}`;
        else this.ganador = null;
        this.fase = 'fin';
        this.finFase = ahora + DESCANSO;
        this.avisar({ t: 'ronda', f: 'fin', g: this.ganador, eq: equipoGanador, gid: ganador ? ganador.id : null,
            ganadores: ganadores.map(t => t.id), s: DESCANSO });
        // A la base: el resumen de la partida y lo de cada persona.
        for (const t of this.humanos()) {
            if (t.token) Anotador.sumar(t.token, { partidas: 1, victorias: t.equipo === equipoGanador ? 1 : 0 });
        }
        Anotador.partida({
            sala: this.privada ? 'privada' : 'publica', modo: this.modo,
            ganador: this.ganador, duracion_s: Math.trunc(ahora - this.inicioRonda),
            jugadores: [...this.tributos.values()].map(t => ({ n: t.nombre, bot: t.bot, bajas: t.bajas, equipo: t.equipo })),
        });
        Anotador.vaciar(ahora);
    }

    // -- combate --
    tiro(t, tipo, x, y, z, vx, vy, vz, ahora) {
        if (!t.vivo || this.fase !== 'juego' || !(tipo in ARMAS)) return;
        // El tiro sale de donde está el tributo, no de donde el navegador diga.
        if (Math.hypot(x - t.x, z - t.z) > 4 || Math.abs(y - t.y) > 4) return;
        let vel = Math.sqrt(vx * vx + vy * vy + vz * vz);
        const tope = ARMAS[tipo].vel * 1.05;
        if (vel < 1 || vel > tope) {
            const escala = Math.min(1.0, tope / Math.max(vel, 1e-6));
            vx *= escala; vy *= escala; vz *= escala;
            vel = Math.min(vel, tope);
        }
        const potencia = vel / ARMAS[tipo].vel;
        this.flechas.push({ de: t.id, tipo, x, y, z, vx, vy, vz, vida: 6.0,
            dano: Math.max(ARMAS[tipo].minimo, ARMAS[tipo].dano * potencia) });
        this.avisar({ t: 'tiro', de: t.id, k: tipo, p: [redondear(x, 2), redondear(y, 2), redondear(z, 2)],
            v: [redondear(vx, 2), redondear(vy, 2), redondear(vz, 2)] }, t);
    }

    golpe(t, tipo, ahora) {
        if (!t.vivo || this.fase !== 'juego' || !(tipo in CUERPO_A_CUERPO)) return;
        if (ahora < t.proximoAtaque) return;
        t.proximoAtaque = ahora + 0.35;
        const arma = CUERPO_A_CUERPO[tipo];
        const fx = -Math.sin(t.ry), fz = -Math.cos(t.ry);
        let mejor = null, mejorD = arma.alcance + RADIO_CUERPO;
        for (const otro of this.tributos.values()) {
            if (otro === t || !otro.vivo || otro.equipo === t.equipo) continue;
            const dx = otro.x - t.x, dz = otro.z - t.z;
            const d = Math.hypot(dx, dz);
            if (d < mejorD && d > 1e-3 && (dx * fx + dz * fz) / d > 0.4 && Math.abs(otro.y - t.y) < 2) { mejor = otro; mejorD = d; }
        }
        // el tajo se ve aunque no le pegue a nadie
        this.avisar({ t: 'golpe', de: t.id }, t);
        if (mejor) this.herir(mejor, arma.dano, t, tipo, ahora);
    }

    herir(victima, cuanto, atacante, arma, ahora) {
        if (!victima.vivo) return;
        // Entre compañeros no se hacen daño (ni queriendo): la flecha o el tajo
        // pasan de largo. Lo propio (hambre, sed, ahogo) viene sin atacante.
        if (atacante && atacante !== victima && atacante.equipo === victima.equipo) return;
        if (atacante && atacante.bot && !victima.bot) cuanto *= BOT_DANO_A_PERSONAS;
        victima.vida = Math.max(0, victima.vida - cuanto);
        this.avisar({ t: 'dano', a: victima.id, v: redondear(victima.vida), de: atacante ? atacante.id : null });
        if (victima.bot && atacante && !victima.objetivo) {
            victima.objetivo = atacante.id;      // un bot se da vuelta al que le pegó
            victima.objetivoDesde = ahora;
        }
        if (victima.vida <= 0) {
            victima.enRonda = false;
            victima.muertes++;
            if (atacante && atacante !== victima) {
                atacante.bajas++;
                if (atacante.token) Anotador.sumar(atacante.token, { bajas: 1 });
            }
            if (victima.token) Anotador.sumar(victima.token, { muertes: 1 });
            this.versionPlantel++;
            let vivos = 0;
            for (const t of this.tributos.values()) if (t.vivo) vivos++;
            this.avisar({ t: 'baja', a: victima.id, por: atacante ? atacante.id : null, k: arma, q: vivos });
        }
    }

    moverFlechas(dt, ahora) {
        const quedan = [];
        for (const f of this.flechas) {
            f.vida -= dt;
            const pasos = 6, h = dt / pasos;
            let termino = false;
            for (let p = 0; p < pasos; p++) {
                f.vy -= GRAVEDAD * h;
                f.x += f.vx * h; f.y += f.vy * h; f.z += f.vz * h;
                const x = f.x, y = f.y, z = f.z;
                if (y <= altura(x, z) + 0.05 || f.vida <= 0 || this.mundo.troncoEn(x, y, z)) { termino = true; break; }
                const tirador = this.tributos.get(f.de);
                for (const t of this.tributos.values()) {
                    if (t.id === f.de || !t.vivo) continue;
                    if (tirador && t.equipo === tirador.equipo) continue;
                    if ((x - t.x) ** 2 + (z - t.z) ** 2 < RADIO_CUERPO ** 2 && t.y - 0.1 < y && y < t.y + ALTO_CUERPO) {
                        this.herir(t, f.dano, this.tributos.get(f.de) || null, f.tipo, ahora);
                        termino = true;
                        break;
                    }
                }
                if (termino) break;
            }
            if (!termino) quedan.push(f);
        }
        this.flechas = quedan;
    }

    // Hambre, sed o ahogo: lo decide el navegador y lo aplica el árbitro.
    danoPropio(t, cuanto, ahora) {
        if (!t.vivo || this.fase !== 'juego') return;
        this.herir(t, Math.max(0, Math.min(20, cuanto)), null, 'supervivencia', ahora);
    }

    // -- bots --
    pensarBot(b, dt, ahora) {
        if (!b.vivo || this.fase === 'cuenta' || this.fase === 'fin') { b.banderas = 0; return; }
        const combate = this.fase === 'juego';

        // Cada medio segundo mira alrededor: buscar blanco en cada vuelta, con 24
        // tributos y la vista entre árboles, es la mitad del procesador.
        if (ahora >= b.proximaMirada) {
            b.proximaMirada = ahora + uniforme(0.4, 0.7);
            const actual = b.objetivo ? this.tributos.get(b.objetivo) : null;
            if (!actual || !actual.vivo || Math.hypot(actual.x - b.x, actual.z - b.z) > BOT_VISTA * 1.3) {
                b.objetivo = null;
                if (combate) {
                    let mejor = null, mejorD = b.cauteloso ? 22.0 : BOT_VISTA;
                    for (const otro of this.tributos.values()) {
                        if (otro === b || !otro.vivo || otro.equipo === b.equipo) continue;
                        const d = Math.hypot(otro.x - b.x, otro.z - b.z);
                        if (d < mejorD && this.mundo.hayVista(b.x, b.z, otro.x, otro.z)) { mejor = otro; mejorD = d; }
                    }
                    b.objetivo = mejor ? mejor.id : null;
                    b.objetivoDesde = ahora;
                }
            }
        }

        const blanco = b.objetivo ? this.tributos.get(b.objetivo) || null : null;
        if (combate) {
            this.necesidades(b, dt, ahora);
            if (b.vida <= 0) return;
        }

        // Lo que está haciendo para sobrevivir (tomar agua, comer, trepar). Un
        // enemigo encima lo corta; arriba de un árbol, en cambio, pelea desde ahí.
        if (b.tarea) {
            const cerca = blanco && Math.hypot(blanco.x - b.x, blanco.z - b.z) < 18;
            if (cerca && b.tarea.tipo !== 'trepar') b.tarea = null;
            else { this.hacerTarea(b, blanco, dt, ahora); return; }
        } else if (combate && !(blanco && Math.hypot(blanco.x - b.x, blanco.z - b.z) < 35)) {
            b.tarea = this.elegirTarea(b, ahora);
            if (b.tarea) { this.hacerTarea(b, blanco, dt, ahora); return; }
        }

        let moverX = 0, moverZ = 0;
        let velocidad = BOT_CAMINA;
        if (blanco && combate) {
            const dx = blanco.x - b.x, dz = blanco.z - b.z;
            const d = Math.hypot(dx, dz) || 1e-3;
            b.ry = Math.atan2(-dx, -dz);
            const ideal = { Bow: 24.0, Spear: 15.0 }[b.arma] ?? 1.6;
            if (d > ideal + 3) {
                moverX = dx / d; moverZ = dz / d;
                velocidad = d > 30 ? BOT_CORRE : BOT_CAMINA;
            } else if (d < ideal - 6 && b.arma in ARMAS) {
                moverX = -dx / d; moverZ = -dz / d;
            } else if (b.arma in ARMAS) {
                // de costado, para no ser un blanco quieto
                moverX = -dz / d * b.lado * 0.7; moverZ = dx / d * b.lado * 0.7;
                if (azar() < dt * 0.4) b.lado = -b.lado;
            }
            this.atacarBot(b, blanco, d, ahora);
        } else {
            if (!b.destino || ahora > b.cambiarDestino || Math.hypot(b.destino[0] - b.x, b.destino[1] - b.z) < 4) {
                b.destino = this.lugarParaPasear();
                b.cambiarDestino = ahora + uniforme(12, 25);
            }
            const dx = b.destino[0] - b.x, dz = b.destino[1] - b.z;
            const d = Math.hypot(dx, dz) || 1e-3;
            moverX = dx / d; moverZ = dz / d;
            b.ry = Math.atan2(-dx, -dz);
        }

        if (moverX || moverZ) {
            this.caminar(b, moverX, moverZ, velocidad * dt);
            b.banderas = 1 | (velocidad > BOT_CAMINA ? 8 : 0);
        } else b.banderas = 0;
    }

    // -- sobrevivir --
    necesidades(b, dt, ahora) {
        b.sed = Math.max(0, b.sed - BOT_SED * dt);
        b.hambre = Math.max(0, b.hambre - BOT_HAMBRE * dt);
        if (b.sed <= 0 || b.hambre <= 0) {
            b.danoNecesidad += dt * 2;
            if (b.danoNecesidad >= 5) {
                this.herir(b, Math.trunc(b.danoNecesidad), null, 'supervivencia', ahora);
                b.danoNecesidad = 0;
            }
        }
    }

    elegirTarea(b, ahora) {
        if (b.sed < BOT_NECESIDAD) {
            const rz = centroRio(b.x);
            const lado = b.z >= rz ? 1 : -1;
            return { tipo: 'beber', fase: 'ir', x: b.x, z: rz + lado * 36.5 };
        }
        if (b.hambre < BOT_NECESIDAD) {
            for (let i = 0; i < 10; i++) {
                const a = uniforme(0, TAU), r = uniforme(15, 35);
                const x = b.x + Math.cos(a) * r, z = b.z + Math.sin(a) * r;
                if (x * x + z * z < 560 ** 2 && !this.mundo.enRio(x, z, 20) && !this.mundo.choca(x, z, 1.5)) {
                    return { tipo: 'comer', fase: 'cazar', x, z };
                }
            }
        }
        const herido = b.vida < 35;
        if (herido || (b.arma === 'Bow' && ahora > b.proximaTrepada)) {
            b.proximaTrepada = ahora + uniforme(45, 90);
            if (herido || azar() < 0.45) {
                const arbol = this.mundo.arbolMasCercano(b.x, b.z);
                if (arbol && Math.hypot(arbol[0] - b.x, arbol[1] - b.z) < 40) {
                    const [ax, az, alto, pino] = arbol;
                    const d = Math.hypot(b.x - ax, b.z - az) || 1;
                    return { tipo: 'trepar', fase: 'ir', arbol,
                        x: ax + (b.x - ax) / d * 0.9, z: az + (b.z - az) / d * 0.9,
                        tope: altura(ax, az) + alto - (pino ? 4.8 : 1.8) - 1.7 };
                }
            }
        }
        return null;
    }

    llegar(b, x, z, dt, vel = BOT_CAMINA) {
        const dx = x - b.x, dz = z - b.z;
        const d = Math.hypot(dx, dz);
        if (d < 1.2) return true;
        b.ry = Math.atan2(-dx, -dz);
        this.caminar(b, dx / d, dz / d, Math.min(d, vel * dt));
        b.banderas = 1;
        return false;
    }

    hacerTarea(b, blanco, dt, ahora) {
        const t = b.tarea;
        if (t.tipo === 'beber') {
            if (t.fase === 'ir') {
                // como t.get("plazo", ahora + 60) y después setdefault: la primera vez no vence
                const llego = this.llegar(b, t.x, t.z, dt, BOT_CORRE);
                if (llego || ahora > (t.plazo ?? ahora + 60)) { t.fase = 'tomando'; t.fin = ahora + 4; }
                if (t.plazo === undefined) t.plazo = ahora + 60;
            } else {
                b.banderas = BEBE;
                if (ahora > t.fin) { b.sed = 100.0; b.tarea = null; }
            }
        } else if (t.tipo === 'comer') {
            if (t.fase === 'cazar') {
                if (t.plazo === undefined) t.plazo = ahora + 40;
                if (this.llegar(b, t.x, t.z, dt, BOT_CORRE) || ahora > t.plazo) { t.fase = 'fogata'; t.fin = ahora + 4; }
            } else if (t.fase === 'fogata') {
                b.banderas = FOGATA;
                if (ahora > t.fin) {
                    const fx = b.x - Math.sin(b.ry) * 1.2, fz = b.z - Math.cos(b.ry) * 1.2;
                    this.fogatas.push({ id: this.proximaFogata++, x: fx, z: fz, y: altura(fx, fz), hasta: ahora + 120 });
                    t.fase = 'comiendo'; t.fin = ahora + 5;
                }
            } else {
                b.banderas = COME;
                if (ahora > t.fin) { b.hambre = 100.0; b.tarea = null; }
            }
        } else if (t.tipo === 'trepar') {
            const base = altura(t.x, t.z);
            if (t.fase === 'ir') {
                if (t.plazo === undefined) t.plazo = ahora + 25;
                if (this.llegar(b, t.x, t.z, dt, BOT_CORRE)) t.fase = 'subir';
                else if (ahora > t.plazo) b.tarea = null;
            } else if (t.fase === 'subir') {
                b.x = t.x; b.z = t.z;
                // pegarse al tronco en una ladera puede dejarlo más abajo que el
                // suelo de ese punto: se arranca desde el suelo, nunca por debajo
                b.y = Math.min(t.tope, Math.max(b.y, base) + 2.4 * dt);
                b.banderas = TREPA;
                b.ry = Math.atan2(-(t.arbol[0] - b.x), -(t.arbol[1] - b.z));
                if (b.y >= t.tope) { t.fase = 'arriba'; t.fin = ahora + uniforme(15, 30); }
            } else if (t.fase === 'arriba') {
                b.banderas = TREPA | 2;
                if (blanco && blanco.vivo && b.arma in ARMAS) {
                    const d = Math.hypot(blanco.x - b.x, blanco.z - b.z);
                    b.ry = Math.atan2(-(blanco.x - b.x), -(blanco.z - b.z));
                    this.atacarBot(b, blanco, d, ahora);
                }
                if (ahora > t.fin || b.sed < 20 || b.hambre < 20) t.fase = 'bajar';
            } else {   // bajar
                b.y = Math.max(base, b.y - 3.5 * dt);
                b.banderas = TREPA;
                if (b.y <= base + 0.01) b.tarea = null;
            }
        }
    }

    lugarParaPasear() {
        for (let i = 0; i < 20; i++) {
            const a = uniforme(0, TAU), r = uniforme(20, 420);
            const x = Math.cos(a) * r, z = Math.sin(a) * r;
            if (!this.mundo.enRio(x, z, 15) && !this.mundo.choca(x, z, 1.0)) return [x, z];
        }
        return [0.0, 20.0];
    }

    caminar(b, mx, mz, paso) {
        // Se prueba derecho y, si hay un árbol, abriéndose de a 35 grados.
        const base = Math.atan2(mx, mz);
        for (const giro of [0, 0.6, -0.6, 1.2, -1.2, 1.8, -1.8, 2.6, -2.6]) {
            const a = base + giro * b.lado;
            const nx = b.x + Math.sin(a) * paso, nz = b.z + Math.cos(a) * paso;
            if (this.mundo.choca(nx, nz)) continue;
            // al río no se mete: se nada lento y es un blanco fácil
            if (this.mundo.enRio(nx, nz, 4) && !this.mundo.enRio(b.x, b.z, 4)) continue;
            b.x = nx; b.z = nz;
            b.y = altura(nx, nz);
            return;
        }
        b.lado = -b.lado;
    }

    atacarBot(b, blanco, d, ahora) {
        if (ahora < b.proximoAtaque) return;
        if (ahora - this.inicioRonda < BOT_TREGUA || ahora - b.objetivoDesde < BOT_REACCION) return;
        if (b.arma in ARMAS) {
            if (d > 55 || d < 3) return;
            if (!this.mundo.hayVista(b.x, b.z, blanco.x, blanco.z)) return;
            const vel = ARMAS[b.arma].vel * uniforme(0.85, 1.0);
            const ox = b.x, oy = b.y + 1.5, oz = b.z;
            const tx = blanco.x, ty = blanco.y + 1.2, tz = blanco.z;
            const horizontal = Math.hypot(tx - ox, tz - oz);
            const vuelo = horizontal / (vel * 0.95);
            const direccion = Math.atan2(tx - ox, tz - oz) + gauss(0, b.puntera);
            const vh = horizontal / vuelo;
            const vy = (ty - oy + 0.5 * GRAVEDAD * vuelo * vuelo) / vuelo + gauss(0, 0.6);
            const vx = Math.sin(direccion) * vh, vz = Math.cos(direccion) * vh;
            const escala = Math.min(1.0, vel / Math.sqrt(vx * vx + vy * vy + vz * vz));
            b.proximoAtaque = ahora + (b.arma === 'Bow' ? uniforme(1.4, 2.4) : uniforme(2.2, 3.2));
            this.tiro(b, b.arma, ox, oy, oz, vx * escala, vy * escala, vz * escala, ahora);
        } else if (d < CUERPO_A_CUERPO[b.arma].alcance) {
            this.golpe(b, b.arma, ahora);
            // un bot pega más despacio que una persona apurada: si no, es imbatible
            b.proximoAtaque = ahora + uniforme(0.7, 1.1);
        }
    }

    // -- mensajes --
    avisar(datos, salvo = null) {
        const texto = JSON.stringify(datos);
        for (const t of [...this.tributos.values()]) {
            if (t.cliente && t !== salvo) t.cliente.enviar(texto);
        }
    }

    estado(ahora, conPlantel) {
        const restante = this.fase === 'cuenta' || this.fase === 'fin' ? Math.max(0, this.finFase - ahora) : 0;
        const datos = { t: 'm', f: this.fase, s: redondear(restante, 1), d: this.dueno,
            j: [...this.tributos.values()].map(t => t.fila()) };
        if (this.fase === 'juego') {
            let q = 0;
            for (const t of this.tributos.values()) if (t.vivo) q++;
            datos.q = q;
            datos.tr = redondear(ahora - this.inicioRonda);
        }
        if (conPlantel) datos.pl = [...this.tributos.values()].map(t => t.ficha());
        if (this.fogatas.length) datos.fg = this.fogatas.map(f => [f.id, redondear(f.x, 1), redondear(f.y, 2), redondear(f.z, 1)]);
        return datos;
    }
}


// --- La conexión con cada jugador (antes: el WebSocket hecho a mano) -----------------------
let mandarAfuera = (m) => self.postMessage(m);

class Cliente {
    constructor(id) {
        this.id = id;
        this.vivo = true;
        this.tributo = null;
        this.sala = null;
        this.tiros = [];              // para frenar a quien manda mil tiros por segundo
    }
    enviar(texto) { if (this.vivo) mandarAfuera({ tipo: 'enviar', id: this.id, texto }); }
}

let infoSala = { codigo: 'SALA', privada: true, publica: false, solo: false };
let SALA = null;                      // la única sala de este Worker
const clientes = new Map();
let reloj = null;

// La sala se arma con el primer "entrar", que es el del anfitrión: su modo dice
// qué clase de sala es (lo mismo que crear_sala / sala_publica en servidor.py).
function armarSala(msg) {
    const modo = String(msg.modo ?? 'online');
    let sala;
    if (modo === 'bots') sala = new Sala(infoSala.codigo, true, true, 'bots');
    else if (modo === 'crear') sala = new Sala(infoSala.codigo, true, !!msg.bots, 'amigos');
    // Pública: solo personas (Lauti lo pidió así: "online, sin bots")
    else sala = new Sala(infoSala.codigo, !!infoSala.privada && !infoSala.publica, false, infoSala.publica ? 'online' : 'amigos');
    sala.solo = !!infoSala.solo;
    return sala;
}

function atender(cliente, texto) {
    let msg;
    try { msg = JSON.parse(texto); } catch (e) { return; }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return;
    const tipo = msg.t;
    const ahora = ahoraSeg();

    if (tipo === 'entrar' && cliente.tributo === null) {
        let nombre = [...String(msg.nombre ?? '').trim()].slice(0, LARGO_NOMBRE).join('').trim();
        if (!nombreOk(nombre)) nombre = 'Tributo';
        if (!SALA) { SALA = armarSala(msg); arrancarReloj(); }
        const sala = SALA;
        if (!sala.hayLugar()) { cliente.enviar(JSON.stringify({ t: 'llena' })); return; }
        const colores = limpiarApariencia(msg.colores);
        const token = tokenOk(String(msg.token ?? '')) ? msg.token : null;
        cliente.sala = sala;
        const t = sala.entrar(cliente, nombre, msg.genero, colores, token);
        cliente.tributo = t;
        cliente.enviar(JSON.stringify({
            t: 'bienvenida', id: t.id, nombre: t.nombre, codigo: sala.codigo,
            privada: sala.privada, bots: sala.conBots, semilla: sala.semilla,
            dueno: sala.dueno, solo: sala.solo,
            fase: sala.fase, enRonda: t.enRonda, pos: [redondear(t.x, 2), redondear(t.y, 2), redondear(t.z, 2), redondear(t.ry, 3)],
        }));
        return;
    }

    const t = cliente.tributo, sala = cliente.sala;
    if (!t || !sala) return;
    t.ultimoMensaje = ahora;

    if (tipo === 'yo') {
        if (sala.fase === 'cuenta' && t.enRonda) {
            t.ry = numero(msg.ry, t.ry, 100);
            return;           // en el pedestal no se mueve nadie
        }
        const nx = numero(msg.x, t.x), ny = numero(msg.y, t.y), nz = numero(msg.z, t.z);
        if (nx * nx + nz * nz > RADIO_ARENA ** 2) return;
        t.x = nx; t.y = ny; t.z = nz;
        t.ry = numero(msg.ry, t.ry, 100);
        t.rx = numero(msg.rx, t.rx, 2);
        t.banderas = Math.trunc(numero(msg.f, 0, 255));
        const arma = String(msg.a ?? '').slice(0, 12);
        t.arma = ['Bow', 'Spear', 'Sword', 'Knife', 'Bottle', 'Lighter', 'Rama', 'Muslo', 'Costilla'].includes(arma) ? arma : '';
    } else if (tipo === 'tiro') {
        cliente.tiros = cliente.tiros.filter(x => ahora - x < 1.0);
        if (cliente.tiros.length >= 4) return;
        cliente.tiros.push(ahora);
        const p = Array.isArray(msg.p) ? msg.p : [], v = Array.isArray(msg.v) ? msg.v : [];
        if (p.length === 3 && v.length === 3) {
            sala.tiro(t, String(msg.k), ...p.map(a => numero(a)), ...v.map(a => numero(a, 0, 200)), ahora);
        }
    } else if (tipo === 'golpe') {
        sala.golpe(t, String(msg.k), ahora);
    } else if (tipo === 'empezar') {
        sala.pedirEmpezar(t);
    } else if (tipo === 'herida') {
        sala.danoPropio(t, numero(msg.v, 0, 20), ahora);
    }
}

function vuelta(ahora, dt) {
    const sala = SALA;
    if (!sala) return;
    const gente = sala.humanos();
    if (!gente.length) return;        // una sala sin personas no corre: nadie la mira
    sala.paso(dt, ahora);
    const conPlantel = sala.versionPlantel !== sala.plantelEnviado;
    sala.plantelEnviado = sala.versionPlantel;
    const texto = JSON.stringify(sala.estado(ahora, conPlantel));
    for (const t of gente) if (t.cliente) t.cliente.enviar(texto);
    // por si alguien se va en medio de una ronda larga: lo anotado no espera al final
    if (ahora - Anotador.ultimo > 60) Anotador.vaciar(ahora);
}

function arrancarReloj() {
    if (reloj) return;
    let anterior = ahoraSeg();
    Anotador.ultimo = anterior;
    reloj = setInterval(() => {
        const ahora = ahoraSeg();
        const dt = Math.min(0.25, ahora - anterior);
        anterior = ahora;
        try { vuelta(ahora, dt); }
        catch (e) { console.error('[arena] error en la vuelta:', e); }
    }, TICK * 1000);
}

function alRecibir(m) {
    if (!m || typeof m !== 'object') return;
    if (m.tipo === 'sala') {
        infoSala = { codigo: String(m.codigo || 'SALA'), privada: !!m.privada, publica: !!m.publica, solo: !!m.solo };
    } else if (m.tipo === 'conectar') {
        const viejo = clientes.get(m.id);
        if (viejo) desconectar(m.id);
        clientes.set(m.id, new Cliente(m.id));
    } else if (m.tipo === 'mensaje') {
        const c = clientes.get(m.id);
        if (c) atender(c, m.texto);
    } else if (m.tipo === 'desconectar') {
        desconectar(m.id);
    }
}

function desconectar(id) {
    const c = clientes.get(id);
    if (!c) return;
    clientes.delete(id);
    c.vivo = false;
    if (c.tributo && c.sala) c.sala.salir(c.tributo);
}

if (typeof self !== 'undefined' && typeof self.postMessage === 'function' && typeof module === 'undefined') {
    self.onmessage = (e) => alRecibir(e.data);
}

// Para las pruebas en Node (no se usa en el navegador)
if (typeof module !== 'undefined') {
    module.exports = {
        Sala, Tributo, Mundo, Anotador, bosque, altura, mulberry32, PEDESTALES, redondear, anguloCorto,
        nombreOk, limpiarApariencia, numero, alRecibir, vuelta,
        get SALA() { return SALA; },
        reiniciar() { SALA = null; clientes.clear(); if (reloj) clearInterval(reloj); reloj = null; },
        conSalida(f) { mandarAfuera = f; },
    };
}
