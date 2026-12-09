// The Arena en linea: la conexion con el servidor, los otros tributos y las
// rondas. El juego de siempre (realWorldSim.js) no sabe de redes: llama a
// `this.red` en cuatro lugares (tiro, golpe, herida, cuadro) y nada mas.

class RedArena {
    // Los dos equipos de cada ronda. En el mundo, a los tributos se los marca
    // verde (compañero) o rojo (rival), que es lo que hace falta saber con una
    // flecha en el aire; el nombre del equipo aparece en los carteles.
    static EQUIPOS = { 1: { nombre: 'Rojo', color: '#e74c3c' }, 2: { nombre: 'Azul', color: '#3498db' } };
    static COMPA = '#2ecc71';
    static RIVAL = '#ff3b2f';

    // Ya no hay servidor en la Mac: el árbitro (servidor.js, lo que antes era
    // servidor.py) corre en un Web Worker en el navegador del que abre la sala, y
    // los demás se le conectan directo por WebRTC. SocketP2P (red-p2p.js, en
    // la-ultima-chance.vercel.app) hace de WebSocket, así que acá casi nada cambió.
    // Cómo va cada modo del menú:
    //   'bots'   -> corre todo en esta compu, sin red (anda sin internet)
    //   'crear'  -> abre una sala con código; el código lo pone la API
    //   'unirse' -> la sala de ese código
    //   'online' -> la batalla pública más llena, o abre una
    static rutaDe(msg) {
        const modo = String(msg.modo || '');
        if (modo === 'bots' || modo === 'solo') return { tipo: 'solo' };
        if (modo === 'crear') return { tipo: 'crear' };
        if (modo === 'unirse') return { tipo: 'unirse', codigo: String(msg.codigo || '').toUpperCase().trim() };
        return { tipo: 'publica' };
    }

    // Conecta y espera la bienvenida, que trae la semilla del bosque: el mundo
    // no se puede armar antes de saberla.
    static conectar(opciones) {
        return new Promise((resolver, rechazar) => {
            if (typeof SocketP2P === 'undefined') { rechazar(new Error('No cargó la red (red-p2p.js). Revisá la conexión y recargá.')); return; }
            const ws = new SocketP2P({ juego: 'the-arena', servidor: 'servidor.js', cupo: 24, ruta: RedArena.rutaDe });
            const red = new RedArena(ws, opciones);
            // Entrar como invitado es más lento que antes: hay que encontrar al
            // anfitrión (hasta 15 s por intento, y la pública prueba hasta tres).
            const plazo = setTimeout(() => { ws.close(); rechazar(new Error('La arena no contesta. Probá de nuevo.')); }, 50000);
            let listo = false;
            ws.onopen = () => ws.send(JSON.stringify({
                t: 'entrar', modo: opciones.modo, codigo: opciones.codigo || '', bots: !!opciones.bots,
                nombre: opciones.nombre, genero: opciones.genero, colores: opciones.colores,
                token: opciones.token || '',
            }));
            ws.onerror = () => { };
            // Antes de la bienvenida, un corte es "no me pude conectar" (el anfitrión
            // no contesta, o la red no deja). Después, lo maneja `cortado`.
            ws.onclose = (ev) => {
                if (listo) return;
                clearTimeout(plazo);
                rechazar(new Error('No me pude conectar a la arena. Probá de nuevo.'));
            };
            ws.onmessage = (ev) => {
                const msg = JSON.parse(ev.data);
                if (msg.t === 'sin-sala') { clearTimeout(plazo); listo = true; ws.close(); rechazar(new Error(`No existe la partida ${msg.codigo}`)); return; }
                if (msg.t === 'llena') { clearTimeout(plazo); listo = true; ws.close(); rechazar(new Error('La partida está llena')); return; }
                if (msg.t !== 'bienvenida') return;
                clearTimeout(plazo);
                listo = true;
                red.bienvenida(msg);
                ws.onmessage = (e) => red.recibir(JSON.parse(e.data));
                ws.onclose = (e) => red.cortado(e && e.reason);
                red.empezarLatido();
                resolver(red);
            };
        });
    }

    constructor(ws, opciones) {
        this.ws = ws;
        this.opciones = opciones;
        this.juego = null;
        this.id = null;
        this.otros = new Map();        // id -> { cuerpo, ficha, muestras, arma }
        this.fichas = new Map();       // id -> { n, b, g, c, k, m }
        this.fase = 'espera';
        this.restante = 0;
        this.quedan = 0;
        this.dueno = null;             // id del que creo la partida: el que la larga
        this.cantidad = 0;             // tributos en la sala (personas + bots)
        this.pedido = false;           // ya apreto "Empezar partida"

        this.mirando = false;          // true = cayo o llego tarde: mira hasta la ronda siguiente
        this.ultimoEnvio = 0;
        this.avisos = [];
    }

    bienvenida(msg) {
        this.id = msg.id;
        this.codigo = msg.codigo;
        this.privada = msg.privada;
        this.semilla = msg.semilla;
        this.fase = msg.fase;
        this.mirando = !msg.enRonda;
        this.nombre = msg.nombre;
        this.conBots = msg.bots;
        this.solo = !!msg.solo;        // contra bots: el árbitro corre acá y no entra nadie más
        this.dueno = msg.dueno;
        this.posInicial = msg.pos;
    }

    // "Estoy jugando", cada 30 s: así tus amigos te ven online en el menú. Antes
    // lo sabía el servidor (veía quién estaba conectado); ahora no hay servidor.
    empezarLatido() {
        const latir = () => { if (this.ws.readyState === 1) Perfil.latido(); };
        latir();
        this.latido = setInterval(latir, 30000);
    }

    // El juego ya esta armado: se enganchan la pantalla y los controles.
    enganchar(juego) {
        this.juego = juego;
        // Si entro en el lugar de un bot, aparece donde estaba el bot.
        if (this.posInicial && !this.mirando && this.fase !== 'espera') {
            const [x, y, z, ry] = this.posInicial;
            juego.player.position.set(x, y + juego.player.height, z);
            juego.player.rotationY = ry;
        }
        this.crearInterfaz();
        if (this.mirando) this.aviso('Hay una ronda en curso: mirás hasta la próxima', 6000);
        addEventListener('keydown', (e) => {
            if (e.key === 'Tab') { e.preventDefault(); this.tabla.style.display = 'block'; this.pintarTabla(); }
            // Enter larga la partida sin buscar el boton con el mouse (en la
            // espera el puntero esta tomado por el juego).
            if (e.key === 'Enter') this.empezarPartida();
        });
        addEventListener('keyup', (e) => { if (e.key === 'Tab') this.tabla.style.display = 'none'; });
    }

    enviar(obj) {
        if (this.ws.readyState === 1) this.ws.send(JSON.stringify(obj));
    }

    // -- lo que manda el juego --
    tiro(tipo, pos, vel) {
        if (this.mirando) return;
        this.enviar({ t: 'tiro', k: tipo, p: [pos.x, pos.y, pos.z], v: [vel.x, vel.y, vel.z] });
    }
    golpe(tipo) { if (!this.mirando) this.enviar({ t: 'golpe', k: tipo }); }
    herida(cuanto) { this.enviar({ t: 'herida', v: Math.round(cuanto) }); }

    // Cada cuadro: mandar la posicion (15 veces por segundo) y mover a los demas.
    cuadro() {
        const j = this.juego;
        if (!j) return;
        const ahora = performance.now();
        if (ahora - this.ultimoEnvio > 45) {
            this.ultimoEnvio = ahora;
            const alto = j.player.isCrouching ? j.player.crouchHeight : j.player.height;
            const item = j.inventory[j.activeSlot];
            const moviendo = ['w', 'a', 's', 'd'].some(k => j.keys[k]);
            this.enviar({
                t: 'yo', x: j.player.position.x, y: j.player.position.y - alto, z: j.player.position.z,
                ry: j.player.rotationY, rx: j.player.rotationX,
                f: (moviendo ? 1 : 0) | (j.player.isCrouching ? 2 : 0) | (j.player.isSwimming ? 4 : 0) | (j.isSprinting ? 8 : 0)
                    | (j.isCharging ? 16 : 0) | (!j.player.isOnGround && !j.player.isSwimming ? 32 : 0),
                a: item ? item.type : '',
            });
        }
        // Se dibuja a los demas un poco en el pasado, entre las dos muestras que
        // rodean ese instante: los mensajes llegan a los saltos por el tunel y,
        // sin esto, los otros tributos se mueven a tirones.
        //
        // El instante que se dibuja NO es "ahora - 120": es un reloj propio que
        // avanza parejo y se acomoda de a poco al ultimo dato que llego. Con
        // "ahora - 120" cada mensaje que se atrasaba o se adelantaba movia el
        // instante de golpe, y los demas caminaban a tirones aunque las muestras
        // estuvieran completas.
        const atras = this.relojDeRed(ahora);
        for (const [id, o] of this.otros) {
            const m = o.muestras;
            if (!m.length) continue;
            let a = m[0], b = m[m.length - 1];
            for (let i = 0; i < m.length - 1; i++) {
                if (m[i].t <= atras && m[i + 1].t >= atras) { a = m[i]; b = m[i + 1]; break; }
            }
            const u = b.t > a.t ? Math.max(0, Math.min(1, (atras - a.t) / (b.t - a.t))) : 1;
            const g = o.cuerpo.grupo;
            g.position.set(a.x + (b.x - a.x) * u, a.y + (b.y - a.y) * u, a.z + (b.z - a.z) * u);
            let dRy = b.ry - a.ry;
            while (dRy > Math.PI) dRy -= Math.PI * 2;
            while (dRy < -Math.PI) dRy += Math.PI * 2;
            g.rotation.y = a.ry + dRy * u + Math.PI;
            // Lejos: sin sombra, y la animacion cada tres cuadros (de a 80 m no
            // se distingue una rodilla, y animar son muchas cuentas por cuerpo).
            const yo = this.juego.player.position;
            const distancia = Math.hypot(g.position.x - yo.x, g.position.z - yo.z);
            Personaje.sombra(o.cuerpo.pj, distancia < 40);
            o.cuadros = (o.cuadros || 0) + 1;
            if (distancia < 80 || o.cuadros % 3 === 0) {
                this.animar(o, b.f, (ahora - (o.ultimoCuadro || ahora)) / 1000);
                o.ultimoCuadro = ahora;
            }
            this.moverMarca(o, ahora, id);
        }
        this.pintarDireccion(ahora);
        this.animarFogatas(ahora);
        this.pintarInterfaz(ahora);
    }

    // Reloj de reproduccion: avanza con el tiempo real y se corrige un poco por
    // cuadro hacia "la muestra mas nueva menos RETRASO". Si se desfasa mucho
    // (una pestaña que estuvo dormida, o un corte), reengancha de una.
    relojDeRed(ahora) {
        const RETRASO = 130;
        let nueva = 0;
        for (const o of this.otros.values()) {
            const m = o.muestras;
            if (m.length) nueva = Math.max(nueva, m[m.length - 1].t);
        }
        const objetivo = (nueva || ahora) - RETRASO;
        const dt = Math.min(200, ahora - (this.relojVisto || ahora));
        this.relojVisto = ahora;
        if (this.reloj === undefined || Math.abs(objetivo - this.reloj) > 500) this.reloj = objetivo;
        else this.reloj += dt + (objetivo - this.reloj) * Math.min(1, dt / 400);
        return this.reloj;
    }

    animar(o, banderas, dt) {
        Personaje.animar(o.cuerpo.pj, {
            mueve: banderas & 1, agachado: (banderas & 2) && !(banderas & 256), nadando: banderas & 4, corre: banderas & 8,
            cargando: banderas & 16, enAire: banderas & 32, arma: o.arma, muerto: o.muerto,
            bebe: banderas & 64, come: banderas & 128, trepa: banderas & 256, fogata: banderas & 512,
        }, dt);
    }

    // --- las fogatas que arman los bots ---------------------------------------------
    // Leña cruzada, piedras alrededor y fuego que titila. Solo la mas cercana
    // lleva luz de verdad: una PointLight por fogata, con doce bots cocinando,
    // es recompilar todos los materiales de la escena cada vez que cambia.
    actualizarFogatas(lista) {
        this.fogatas = this.fogatas || new Map();
        const vistas = new Set();
        for (const [id, x, y, z] of lista) {
            vistas.add(id);
            if (this.fogatas.has(id)) continue;
            const g = new THREE.Group();
            const lena = new THREE.MeshStandardMaterial({ color: 0x4a2e16, roughness: 1 });
            for (let i = 0; i < 4; i++) {
                const tronco = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.07, 0.9, 6), lena);
                tronco.rotation.z = Math.PI / 2 - 0.35;
                tronco.rotation.y = i * Math.PI / 2;
                tronco.position.y = 0.18;
                g.add(tronco);
            }
            const piedra = new THREE.MeshStandardMaterial({ color: 0x6b6b66, roughness: 1 });
            for (let i = 0; i < 8; i++) {
                const a = i / 8 * Math.PI * 2;
                const p = new THREE.Mesh(new THREE.DodecahedronGeometry(0.12, 0), piedra);
                p.position.set(Math.cos(a) * 0.55, 0.06, Math.sin(a) * 0.55);
                g.add(p);
            }
            let llama = new THREE.Mesh(new THREE.ConeGeometry(0.28, 0.9, 8),
                new THREE.MeshBasicMaterial({ color: 0xff8a1f, transparent: true, opacity: 0.85 }));
            llama.position.y = 0.55;
            let nucleo = new THREE.Mesh(new THREE.ConeGeometry(0.15, 0.55, 8),
                new THREE.MeshBasicMaterial({ color: 0xffe066 }));
            nucleo.position.y = 0.42;
            g.add(llama, nucleo);
            // Con reales.js: fogon de piedras y lena de verdad, y llamas de sprites
            const AR = window.ArenaReal;
            if (AR) {
                const fuera = g.children.slice();
                llama = AR.llama(0.8, 1.2, 4); llama.position.y = 0.1;
                nucleo = AR.llama(0.4, 0.6, 2, 0x8a6a34); nucleo.position.y = 0.1;
                g.add(llama, nucleo);
                Promise.all([AR.pieza('fogon'), AR.pieza('rama')]).then(([pf, pr]) => {
                    for (const o of fuera) o.visible = false;
                    const anillo = AR.copia(pf);
                    anillo.scale.setScalar(1.4 / Math.max(pf.tam.x, pf.tam.z));
                    g.add(anillo);
                    const kr = 0.9 / Math.max(pr.tam.x, pr.tam.y, pr.tam.z);
                    for (let i = 0; i < 4; i++) {
                        const r = AR.copia(pr), palo = new THREE.Group();
                        palo.add(r); palo.scale.setScalar(kr);
                        palo.rotation.order = 'YXZ';   // la rama viene a lo largo de Z: se gira y se inclina
                        palo.rotation.set(0.45, i * Math.PI / 2, 0);
                        palo.position.y = 0.05;
                        g.add(palo);
                    }
                }).catch(() => {});
            }
            g.position.set(x, y, z);
            this.juego.scene.add(g);
            this.fogatas.set(id, { g, llama, nucleo, x, y, z });
        }
        for (const [id, f] of this.fogatas) {
            if (!vistas.has(id)) { this.juego.scene.remove(f.g); this.fogatas.delete(id); }
        }
    }

    animarFogatas(ahora) {
        if (!this.fogatas || !this.fogatas.size) { if (this.luzFogata) this.luzFogata.intensity = 0; return; }
        const yo = this.juego.player.position;
        let cercana = null, dMin = 60;
        for (const f of this.fogatas.values()) {
            const t = ahora / 1000 + f.x;
            const v = 1 + Math.sin(t * 13) * 0.12 + Math.sin(t * 7.3) * 0.1;
            f.llama.scale.set(1, v, 1);
            f.nucleo.scale.set(1, 2 - v, 1);
            const d = Math.hypot(f.x - yo.x, f.z - yo.z);
            if (d < dMin) { dMin = d; cercana = f; }
        }
        if (!this.luzFogata) {
            this.luzFogata = new THREE.PointLight(0xff8a30, 0, 18, 1.6);
            this.juego.scene.add(this.luzFogata);
        }
        if (cercana) {
            this.luzFogata.position.set(cercana.x, cercana.y + 1.1, cercana.z);
            this.luzFogata.intensity = 3.5 + Math.sin(ahora / 70) * 0.6;
        } else this.luzFogata.intensity = 0;
    }

    // --- que se vea quien te tira -----------------------------------------------
    // Un bot vestido de verde, a 50 metros, entre pinos y de noche, es invisible:
    // "me disparaban y no habia nadie". Cada tributo lleva una marca roja chica
    // encima que se ve A TRAVES de los arboles (no se tapa), del mismo tamaño en
    // pantalla a cualquier distancia.
    crearMarca() {
        if (!RedArena.texturaMarca) {
            const c = document.createElement('canvas');
            c.width = c.height = 64;
            const x = c.getContext('2d');
            // blanca a proposito: el color se lo pone el material segun el
            // equipo (verde compañero, rojo rival), y cambia en cada ronda
            x.fillStyle = '#ffffff'; x.strokeStyle = '#1a0000'; x.lineWidth = 6;
            x.beginPath(); x.moveTo(10, 14); x.lineTo(54, 14); x.lineTo(32, 52); x.closePath();
            x.stroke(); x.fill();
            RedArena.texturaMarca = new THREE.CanvasTexture(c);
        }
        const m = new THREE.Sprite(new THREE.SpriteMaterial({
            map: RedArena.texturaMarca, depthTest: false, depthWrite: false, transparent: true, sizeAttenuation: false,
        }));
        m.renderOrder = 999;
        m.scale.set(0.022, 0.022, 1);
        this.juego.scene.add(m);
        return m;
    }

    moverMarca(o, ahora, id) {
        const m = o.marca;
        if (!m) return;
        m.material.color.set(this.colorDe(id));
        const p = o.cuerpo.grupo.position, yo = this.juego.player.position;
        const d = Math.hypot(p.x - yo.x, p.z - yo.z);
        m.position.set(p.x, p.y + 2.35, p.z);
        // lejos de 110 m no se marca (seria saber donde esta todo el mundo);
        // cerca de 6 m tampoco hace falta: ya se lo ve y tiene su cartel.
        m.visible = !o.muerto && d < 110 && d > 6;
        const acusado = o.meTiroHasta && ahora < o.meTiroHasta;
        const pulso = acusado ? 1.5 + Math.sin(ahora / 80) * 0.4 : 1;
        m.scale.set(0.022 * pulso, 0.022 * pulso, 1);
        m.material.opacity = acusado ? 1 : Math.max(0.35, 1 - d / 140);
    }

    // La flecha roja al borde de la pantalla que apunta a quien te pego.
    marcarDireccion(idAtacante) {
        const o = this.otros.get(idAtacante);
        if (!o) return;
        o.meTiroHasta = performance.now() + 4000;
        this.direccion = { de: o, hasta: performance.now() + 2200 };
    }

    pintarDireccion(ahora) {
        if (!this.indicador) {
            this.indicador = document.createElement('div');
            this.indicador.id = 'red-direccion';
            this.indicador.innerHTML = '<div></div>';
            document.body.appendChild(this.indicador);
        }
        const d = this.direccion;
        if (!d || ahora > d.hasta) { this.indicador.style.opacity = '0'; return; }
        const j = this.juego, p = d.de.cuerpo.grupo.position;
        const dx = p.x - j.player.position.x, dz = p.z - j.player.position.z;
        // angulo del atacante relativo a hacia donde mira la camara (0 = adelante)
        const alAtacante = Math.atan2(-dx, -dz);
        const relativo = alAtacante - j.player.rotationY;
        this.indicador.style.opacity = String(Math.min(1, (d.hasta - ahora) / 600));
        this.indicador.firstChild.style.transform = `rotate(${-relativo}rad)`;
    }

    ponerArma(o, tipo) {
        if (o.arma === tipo) return;
        o.arma = tipo;
        if (o.armaMalla) { o.armaMalla.parent?.remove(o.armaMalla); o.armaMalla = null; }
        if (!tipo) return;
        const wm = this.juego.createWeaponMesh(tipo);
        if (!wm) return;
        const pose = RealWorldSim.POSE_ARMA_EN_MANO[tipo] || RealWorldSim.POSE_ARMA_EN_MANO.otro;
        wm.position.set(...pose[0]); wm.rotation.set(...pose[1]); wm.scale.setScalar(pose[2]);
        Personaje.fundir(wm);             // un arco eran veinte piezas
        o.cuerpo.pj.conSombra = undefined; // que la sombra se vuelva a decidir con el arma puesta
        o.cuerpo.pj.brazoR.mano.add(wm);
        o.armaMalla = wm;
    }

    // -- lo que manda el servidor --
    recibir(msg) {
        switch (msg.t) {
            case 'm': return this.estado(msg);
            case 'tiro':
                this.accionDe(msg.de, 'tiro');
                return this.juego && this.juego.tiroAjeno(msg.k, msg.p, msg.v);
            case 'golpe': return this.accionDe(msg.de, 'tajo');
            case 'dano': return this.dano(msg);
            case 'baja': return this.baja(msg);
            case 'ronda': return this.ronda(msg);
        }
    }

    accionDe(id, accion) {
        const o = this.otros.get(id);
        if (o) Personaje.accion(o.cuerpo.pj, accion);
    }

    estado(msg) {
        if (!this.juego) return;
        const faseAnterior = this.fase;
        this.fase = msg.f;
        this.restante = msg.s;
        this.quedan = msg.q || 0;
        this.dueno = msg.d === undefined ? this.dueno : msg.d;
        this.cantidad = msg.j.length;
        if (faseAnterior !== 'espera' && this.fase === 'espera') this.pedido = false;
        if (msg.pl) {
            this.fichas.clear();
            for (const f of msg.pl) this.fichas.set(f.id, f);
        }
        const ahora = performance.now();
        const presentes = new Set();
        for (const [id, x, y, z, ry, f, arma, vida, enRonda] of msg.j) {
            if (id === this.id) {
                this.miVida = vida;
                continue;
            }
            // Los que miran (cayeron o llegaron tarde) no se ven: son fantasmas.
            // El que acaba de caer queda tirado unos segundos (ver `baja`).
            if (!enRonda || vida <= 0) {
                if (this.otros.get(id)?.muerto) presentes.add(id);
                continue;
            }
            presentes.add(id);
            let o = this.otros.get(id);
            if (o && o.muerto) {           // volvio en la ronda siguiente
                this.juego.scene.remove(o.cuerpo.grupo);
                if (o.marca) this.juego.scene.remove(o.marca);
                this.otros.delete(id);
                o = null;
            }
            if (!o) {
                const ficha = this.fichas.get(id) || { n: 'Tributo', g: 'male', c: {} };
                const cuerpo = this.juego.construirCuerpo(ficha.g, ficha.c, ficha.b ? `${ficha.n} 🤖` : ficha.n);
                o = { cuerpo, muestras: [], marca: this.crearMarca() };
                this.otros.set(id, o);
            }
            o.muestras.push({ t: ahora, x, y, z, ry, f });
            if (o.muestras.length > 14) o.muestras.shift();
            this.ponerArma(o, arma);
        }
        this.actualizarFogatas(msg.fg || []);
        for (const [id, o] of this.otros) {
            if (o.muerto && performance.now() > o.quitarEn) presentes.delete(id);
            if (!presentes.has(id)) {
                this.juego.scene.remove(o.cuerpo.grupo);
                if (o.marca) this.juego.scene.remove(o.marca);
                this.otros.delete(id);
            }
        }
    }

    dano(msg) {
        const j = this.juego;
        if (msg.a !== this.id) {
            const o = this.otros.get(msg.a);
            if (o) Personaje.herido(o.cuerpo.pj);
            return;
        }
        if (!j) return;
        if (msg.de && msg.de !== this.id) this.marcarDireccion(msg.de);
        const antes = j.health;
        j.health = msg.v;
        j.updateHUD();
        if (msg.v < antes) { j.triggerDamageFlash(); j.playSound && j.playSound('damage', 0.8); }
    }

    baja(msg) {
        const muerto = this.nombreDe(msg.a), asesino = msg.por ? this.nombreDe(msg.por) : null;
        const arma = { Bow: '🏹', Spear: '🗡️', Sword: '⚔️', Knife: '🔪', supervivencia: '☠️' }[msg.k] || '💀';
        this.avisos.unshift({ texto: asesino ? `${asesino} ${arma} ${muerto}` : `${arma} ${muerto}`, hasta: performance.now() + 7000 });
        this.avisos.length = Math.min(this.avisos.length, 6);
        // El cañonazo de los Juegos: suena por cada tributo que cae.
        if (this.juego && this.juego.playSound) this.juego.playSound('fire', 0.9);
        const caido = this.otros.get(msg.a);
        if (caido) { caido.muerto = true; caido.quitarEn = performance.now() + 4000; }
        if (msg.a === this.id) {
            this.mirando = true;
            this.juego.health = 0;
            this.juego.updateHUD();
            this.aviso(asesino ? `Caíste. Te eliminó ${asesino}` : 'Caíste', 5000, true);
            // El cuerpo propio no se usa mientras se mira: seguis caminando como
            // un fantasma que nadie ve, hasta la ronda siguiente.
            setTimeout(() => {
                if (this.mirando && this.juego) {
                    this.juego.health = 100;
                    this.juego.updateHUD();
                    this.aviso('Mirás hasta la próxima ronda (nadie te ve)', 5000);
                }
            }, 3500);
        } else if (msg.por === this.id) {
            this.aviso(`Eliminaste a ${muerto}`, 2500);
        }
    }

    ronda(msg) {
        const j = this.juego;
        if (!j) return;
        if (msg.f === 'cuenta') {
            this.mirando = false;
            const u = msg.u && msg.u[this.id];
            j.health = 100; j.hunger = 100; j.hydration = 100;
            if (u) {
                j.player.position.set(u[0], 0.6 + j.player.height, u[1]);
                j.player.verticalVelocity = 0;
                j.player.rotationY = u[2];
                if (j.isClimbing) j.exitClimb();
            }
            j.updateHUD();
            j.countdown = Math.round(msg.s);
            j.isCountdownActive = true;
            const pantalla = document.getElementById('countdown-screen');
            const numero = document.getElementById('countdown-number');
            if (pantalla && numero) {
                pantalla.style.display = 'flex';
                numero.textContent = j.countdown;
                clearInterval(this.intervaloCuenta);
                this.intervaloCuenta = setInterval(() => {
                    j.countdown--;
                    numero.textContent = Math.max(0, j.countdown);
                    if (j.countdown <= 0) clearInterval(this.intervaloCuenta);
                }, 1000);
            }
            this.aviso(`Ronda ${msg.r}: a los pedestales`, 3000);
            this.firmaEquipos = null;       // se redibuja con los equipos nuevos
        } else if (msg.f === 'juego') {
            clearInterval(this.intervaloCuenta);
            const pantalla = document.getElementById('countdown-screen');
            if (pantalla) pantalla.style.display = 'none';
            j.isCountdownActive = false;
            j.showItemMsg('¡QUE COMIENCEN LOS JUEGOS!');
            j.playSound && j.playSound('fire', 1.0);
        } else if (msg.f === 'fin') {
            const miEquipo = this.miEquipo();
            const yo = msg.eq ? msg.eq === miEquipo : msg.gid === this.id;
            const datos = RedArena.EQUIPOS[msg.eq];
            const texto = yo
                ? (msg.gid === this.id ? '🏆 ¡GANASTE LOS JUEGOS!' : `🏆 ¡Ganó tu equipo${datos ? ' ' + datos.nombre : ''}!`)
                : msg.g ? `🏆 Ganó ${msg.g}` : 'Terminó la ronda';
            this.aviso(texto, 7000, true);
        } else if (msg.f === 'espera') {
            this.mirando = false;
        }
    }

    // Se cortó. Ahora lo normal es que el ANFITRIÓN (el que corría el árbitro en
    // su navegador) cerró la pestaña: con él se va la sala entera. En la batalla
    // pública se busca otra sola (se recarga y se vuelve a entrar, porque la otra
    // sala tiene otro bosque); en una partida con código se vuelve al menú.
    cortado(razon) {
        clearInterval(this.latido);
        if (this.yaCortado) return;
        this.yaCortado = true;
        const seFue = razon === 'se fue el anfitrión';
        if (!this.privada) {
            this.aviso(seFue ? 'El anfitrión de la batalla se fue. Buscando otra…' : 'Se cortó la conexión. Buscando otra batalla…', 600000, true);
            try { sessionStorage.setItem('thearena_volver', 'online'); } catch (e) { }
            setTimeout(() => location.reload(), 3000);
        } else {
            this.aviso(seFue ? 'El anfitrión cerró la partida. Volvés al menú…' : 'Se cortó la conexión. Volvés al menú…', 600000, true);
            setTimeout(() => location.reload(), 5000);
        }
    }

    nombreDe(id) {
        if (id === this.id) return 'Vos';
        const f = this.fichas.get(id);
        return f ? f.n : 'Un tributo';
    }

    // -- minimapa --
    dibujarEnMinimapa(ctx, aPantalla) {
        for (const [id, o] of this.otros) {
            const p = o.cuerpo.grupo.position;
            const s = aPantalla(p.x, p.z);
            const ficha = this.fichas.get(id);
            ctx.beginPath();
            ctx.arc(s.x, s.y, 3.5, 0, Math.PI * 2);
            ctx.fillStyle = this.esCompa(id) ? RedArena.COMPA : (ficha && ficha.b ? '#f39c12' : '#e74c3c');
            ctx.fill();
            ctx.strokeStyle = '#000'; ctx.lineWidth = 1; ctx.stroke();
        }
    }

    // -- pantalla --
    crearInterfaz() {
        const estilo = document.createElement('style');
        estilo.textContent = `
          #red-barra{position:fixed;top:150px;left:50%;transform:translateX(-50%);z-index:50;pointer-events:none;
            font:600 14px Inter,system-ui,sans-serif;color:#fff;background:rgba(10,10,10,.62);border:1px solid rgba(231,76,60,.5);
            border-radius:8px;padding:6px 14px;letter-spacing:.04em;white-space:nowrap}
          #red-barra b{color:#f39c12}
          #red-avisos{position:fixed;top:230px;right:16px;z-index:50;pointer-events:none;font:600 13px Inter,system-ui,sans-serif;
            display:flex;flex-direction:column;gap:4px;align-items:flex-end}
          #red-avisos div{background:rgba(10,10,10,.65);color:#fff;padding:4px 10px;border-radius:6px;border-left:3px solid #e74c3c}
          #red-grande{position:fixed;top:30%;left:50%;transform:translateX(-50%);z-index:60;pointer-events:none;text-align:center;
            font:700 38px Cinzel,serif;color:#fff;text-shadow:0 3px 14px #000;transition:opacity .4s}
          #red-grande.chico{font:600 20px Inter,system-ui,sans-serif}
          #red-tabla{position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);z-index:70;display:none;pointer-events:none;
            background:rgba(10,10,10,.88);border:1px solid rgba(231,76,60,.6);border-radius:10px;padding:16px 22px;min-width:360px;
            font:14px Inter,system-ui,sans-serif;color:#eee}
          #red-tabla h3{margin:0 0 10px;font:700 18px Cinzel,serif;color:#e74c3c;text-align:center}
          #red-tabla table{width:100%;border-collapse:collapse} #red-tabla td,#red-tabla th{padding:4px 8px;text-align:left}
          #red-tabla th{color:#999;font-weight:600;border-bottom:1px solid #333} #red-tabla .yo{color:#f39c12}
          #red-tabla .caido{opacity:.45}
          #red-espera{position:fixed;top:56%;left:50%;transform:translate(-50%,-50%);z-index:80;text-align:center;
            background:rgba(10,10,10,.9);border:1px solid rgba(231,76,60,.7);border-radius:14px;padding:26px 36px;
            font:15px Inter,system-ui,sans-serif;color:#ddd;box-shadow:0 20px 60px rgba(0,0,0,.6)}
          #red-espera .titulo{font:700 16px Cinzel,serif;color:#e74c3c;letter-spacing:.2em;text-transform:uppercase}
          #red-espera .codigo{font:700 64px Cinzel,serif;color:#fff;letter-spacing:.25em;margin:8px 0 6px}
          #red-espera .texto{line-height:1.5;margin-bottom:16px}
          #red-espera button{font:700 15px Inter,system-ui,sans-serif;background:#c0392b;color:#fff;border:0;
            border-radius:8px;padding:12px 20px;cursor:pointer}
          #red-espera button:disabled{opacity:.6;cursor:default}
          #red-espera .tecla{margin-top:8px;font-size:12px;color:#999;letter-spacing:.05em}
          #red-espera .quieto{margin-top:16px;padding-top:12px;border-top:1px solid #333;font-size:12px;color:#8fa3b0}
          /* a la izquierda y arriba: en el medio lo tapa el numero gigante de la
             cuenta regresiva, y abajo el inventario */
          #red-equipos{position:fixed;top:104px;left:16px;z-index:75;display:none;pointer-events:none;
            background:rgba(10,10,10,.86);border:1px solid rgba(231,76,60,.5);border-radius:12px;padding:12px 16px;
            font:13px Inter,system-ui,sans-serif;color:#eee;text-align:center;width:330px}
          #red-equipos .cab{font:700 15px Cinzel,serif;letter-spacing:.1em;text-transform:uppercase;margin-bottom:8px}
          #red-equipos .dos{display:flex;gap:10px;justify-content:center;font-size:12px}
          #red-equipos .col{flex:1;border-top:3px solid;border-radius:6px;background:rgba(255,255,255,.04);padding:8px 10px}
          #red-equipos h4{margin:0 0 6px;font:700 12px Inter,sans-serif;letter-spacing:.08em;text-transform:uppercase}
          #red-equipos ul{list-style:none;margin:0;padding:0;line-height:1.6}
          #red-equipos li.yo{color:#f39c12;font-weight:700}
          #red-equipos .pie{margin-top:10px;font-size:11px;color:#8fa3b0}
          #red-direccion{position:fixed;inset:0;pointer-events:none;z-index:45;opacity:0;transition:opacity .2s}
          #red-direccion div{position:absolute;left:50%;top:50%;width:0;height:0}
          #red-direccion div::before{content:'';position:absolute;left:-70px;top:-240px;width:140px;height:60px;
            background:radial-gradient(ellipse at 50% 100%,rgba(255,40,30,.95),rgba(255,40,30,0) 70%);
            clip-path:polygon(50% 0,100% 100%,0 100%)}`;
        document.head.appendChild(estilo);
        this.barra = Object.assign(document.createElement('div'), { id: 'red-barra' });
        this.cajaAvisos = Object.assign(document.createElement('div'), { id: 'red-avisos' });
        this.grande = Object.assign(document.createElement('div'), { id: 'red-grande' });
        this.tabla = Object.assign(document.createElement('div'), { id: 'red-tabla' });
        document.body.append(this.barra, this.cajaAvisos, this.grande, this.tabla);
        this.pintarEquipos();
    }

    aviso(texto, ms = 3000, grande = false) {
        this.grande.textContent = texto;
        this.grande.className = grande ? '' : 'chico';
        this.grande.style.opacity = '1';
        clearTimeout(this.plazoAviso);
        this.plazoAviso = setTimeout(() => { this.grande.style.opacity = '0'; }, ms);
    }

    // Cartel de espera. La partida privada NO arranca sola: la larga el que la
    // creo, con el boton o con Enter. Mientras tanto el mundo esta congelado
    // (ver `mundoCongelado` en realWorldSim.js), asi nadie llega a la ronda con
    // hambre ni de noche por haber esperado a un amigo.
    soyDueno() { return this.privada && this.dueno === this.id; }

    miEquipo() { const f = this.fichas.get(this.id); return f ? f.e : 0; }
    equipoDe(id) { const f = this.fichas.get(id); return f ? f.e : 0; }
    esCompa(id) { const mio = this.miEquipo(); return !!mio && this.equipoDe(id) === mio; }
    colorDe(id) { return this.esCompa(id) ? RedArena.COMPA : RedArena.RIVAL; }

    empezarPartida() {
        if (this.fase !== 'espera' || !this.soyDueno() || this.cantidad < 2) return;
        this.pedido = true;
        this.enviar({ t: 'empezar' });
        this.pintarEspera();
    }

    pintarEspera() {
        const esperando = this.fase === 'espera';
        if (!this.cartelEspera) {
            if (!esperando) return;
            this.cartelEspera = document.createElement('div');
            this.cartelEspera.id = 'red-espera';
            document.body.appendChild(this.cartelEspera);
        }
        this.cartelEspera.style.display = esperando ? 'block' : 'none';
        if (!esperando) { this.firmaEspera = null; return; }
        // Redibujar en cada cuadro pisaria el boton mientras se lo aprieta.
        const firma = [this.soyDueno(), this.cantidad, this.pedido, this.dueno].join('|');
        if (firma === this.firmaEspera) return;
        this.firmaEspera = firma;

        const quietos = '<div class="quieto">🧊 La arena está quieta: el sol, los animales y vos.</div>';
        if (this.solo) {
            // Contra bots corre en esta compu: no hay código para pasar
            const boton = this.pedido
                ? '<button disabled>Largando la partida…</button>'
                : '<button>⚔️ Empezar partida</button><div class="tecla">o apretá <b>Enter</b></div>';
            this.cartelEspera.innerHTML = `
              <div class="titulo">Contra bots</div>
              <div class="codigo" style="font-size:40px;letter-spacing:.1em">${escaparHtml(String(this.cantidad))} tributos</div>
              <div class="texto">Vos contra los tributos del Capitolio. Gana el último equipo en pie.</div>
              ${boton}${quietos}`;
            const b = this.cartelEspera.querySelector('button');
            if (b) b.onclick = () => this.empezarPartida();
        } else if (!this.privada) {
            this.cartelEspera.innerHTML = `
              <div class="titulo">Batalla online · solo personas</div>
              <div class="codigo" style="font-size:40px;letter-spacing:.1em">Esperando rival</div>
              <div class="texto">La ronda empieza sola cuando entra otro tributo.<br>
                Pasale el link a un amigo.</div>${quietos}`;
        } else if (!this.soyDueno()) {
            this.cartelEspera.innerHTML = `
              <div class="titulo">Partida ${this.conBots ? '· con bots' : '· sin bots'}</div>
              <div class="codigo">${escaparHtml(this.codigo)}</div>
              <div class="texto">Ya estás adentro. Empieza cuando <b>${escaparHtml(this.nombreDe(this.dueno))}</b>,
                que creó la partida, dé la orden.</div>${quietos}`;
        } else {
            const faltan = this.cantidad < 2;
            const boton = this.pedido
                ? '<button disabled>Largando la partida…</button>'
                : `<button ${faltan ? 'disabled' : ''}>${faltan ? 'Falta que entre alguien' : '⚔️ Empezar partida'}</button>
                   <div class="tecla">${faltan ? 'Pasá el código y volvé' : 'o apretá <b>Enter</b>'}</div>`;
            this.cartelEspera.innerHTML = `
              <div class="titulo">Partida creada · ${this.conBots ? 'con bots' : 'sin bots'}</div>
              <div class="codigo">${escaparHtml(this.codigo)}</div>
              <div class="texto">Pasale este código a tus amigos: entran con <b>Unirse a partida</b>.<br>
                ${escaparHtml(String(this.cantidad))} tributo${this.cantidad === 1 ? '' : 's'} en la arena.</div>
              ${boton}${quietos}`;
            const b = this.cartelEspera.querySelector('button');
            if (b) b.onclick = () => this.empezarPartida();
        }
    }

    // "Con quien juego": al empezar la ronda, mientras corre la cuenta, la lista
    // de los tuyos y la de enfrente. Se dibuja cuando ya llegaron las fichas con
    // el equipo de cada uno (llegan un instante despues del aviso de la ronda).
    pintarEquipos() {
        if (!this.cartelEquipos) {
            this.cartelEquipos = document.createElement('div');
            this.cartelEquipos.id = 'red-equipos';
            document.body.appendChild(this.cartelEquipos);
        }
        const mostrar = this.fase === 'cuenta' && this.miEquipo() > 0;
        this.cartelEquipos.style.display = mostrar ? 'block' : 'none';
        if (!mostrar) { this.firmaEquipos = null; return; }
        const mio = this.miEquipo();
        const firma = [...this.fichas.values()].map(f => `${f.id}:${f.e}`).join(',');
        if (firma === this.firmaEquipos) return;
        this.firmaEquipos = firma;
        const lista = (equipo) => [...this.fichas.values()].filter(f => f.e === equipo)
            .map(f => `<li class="${f.id === this.id ? 'yo' : ''}">${escaparHtml(f.n)}${f.b ? ' 🤖' : ''}${f.id === this.id ? ' (vos)' : ''}</li>`).join('') || '<li>—</li>';
        const otro = mio === 1 ? 2 : 1;
        const nombre = (e) => RedArena.EQUIPOS[e] ? RedArena.EQUIPOS[e].nombre : e;
        const color = (e) => RedArena.EQUIPOS[e] ? RedArena.EQUIPOS[e].color : '#888';
        this.cartelEquipos.innerHTML = `
          <div class="cab">Tu equipo: <b style="color:${color(mio)}">${nombre(mio)}</b></div>
          <div class="dos">
            <div class="col" style="border-color:${color(mio)}">
              <h4 style="color:${color(mio)}">Con vos</h4><ul>${lista(mio)}</ul></div>
            <div class="col" style="border-color:${color(otro)}">
              <h4 style="color:${color(otro)}">Enfrente · ${nombre(otro)}</h4><ul>${lista(otro)}</ul></div>
          </div>
          <div class="pie">Entre compañeros no se hacen daño. Gana el último equipo en pie.</div>`;
    }

    pintarInterfaz(ahora) {
        if (!this.barra) return;
        this.pintarEspera();
        this.pintarEquipos();
        if (!this.ultimaPintura || ahora - this.ultimaPintura > 200) {
            this.ultimaPintura = ahora;
            const sala = this.solo ? 'Contra bots' : this.privada ? `Partida <b>${this.codigo}</b>` : 'Batalla online';
            const gente = [...this.fichas.values()];
            const humanos = gente.filter(f => !f.b).length;
            let estado = '';
            if (this.fase === 'espera') estado = this.privada
                ? (this.soyDueno() ? 'Apretá <b>Enter</b> para empezar' : 'Esperando al anfitrión')
                : `Esperando tributos (${gente.length}/2 para empezar)`;
            else if (this.fase === 'cuenta') estado = `Empieza en <b>${Math.ceil(this.restante)}</b>`;
            else if (this.fase === 'juego') estado = `Quedan <b>${this.quedan}</b> tributos`;
            else if (this.fase === 'fin') estado = `Próxima ronda en <b>${Math.ceil(this.restante)}</b>`;
            const mira = this.mirando ? ' · 👻 mirando' : '';
            this.barra.innerHTML = `${sala} · ${estado} · 👥 ${humanos}${mira} · <span style="opacity:.6">TAB: tabla</span>`;
            this.avisos = this.avisos.filter(a => a.hasta > ahora);
            this.cajaAvisos.innerHTML = this.avisos.map(a => `<div>${escaparHtml(a.texto)}</div>`).join('');
        }
    }

    pintarTabla() {
        // Por equipos, el tuyo arriba: en una pelea de a ocho, "quien es de los
        // mios" se mira mas veces que las bajas de cada uno.
        const mio = this.miEquipo();
        const equipos = [...new Set([...this.fichas.values()].map(f => f.e))].sort((a, b) => (b === mio) - (a === mio));
        const fila = (f) => `<tr class="${f.id === this.id ? 'yo' : ''}"><td>${escaparHtml(f.n)}${f.b ? ' 🤖' : ''}</td><td>${f.k}</td><td>${f.m}</td></tr>`;
        const bloque = (e) => {
            const datos = RedArena.EQUIPOS[e] || { nombre: e, color: '#999' };
            const filas = [...this.fichas.values()].filter(f => f.e === e).sort((a, b) => b.k - a.k);
            return `<tr><th colspan="3" style="color:${datos.color};padding-top:8px">
                      Equipo ${datos.nombre}${e === mio ? ' · el tuyo' : ''}</th></tr>${filas.map(fila).join('')}`;
        };
        this.tabla.innerHTML = `<h3>${this.solo ? 'Contra bots' : this.privada ? 'Partida ' + escaparHtml(this.codigo) : 'Batalla online'}</h3>
          <table><tr><th>Tributo</th><th>Bajas</th><th>Caídas</th></tr>
          ${equipos.map(bloque).join('')}
          </table>`;
    }
}

function escaparHtml(t) {
    return String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// --- La base de datos (api/arena.js, en la-ultima-chance.vercel.app) -------------------
// En el navegador queda solo el token: "este perfil es mio". El nombre, el
// aspecto, los amigos y las estadisticas viven en la base (Neon, en Vercel; antes
// en la memoria del servidor de la Mac, que se borraba al reiniciarlo).
// Ademas del token hay un "publico": es lo que se le pasa al arbitro de la
// partida para que anote tus bajas y victorias. El arbitro ahora corre en la
// compu del anfitrion (otra persona), y con el publico no se puede tocar tu perfil.
const API_ARENA = 'https://la-ultima-chance.vercel.app/api/arena';
const Perfil = {
    token() { return localStorage.getItem('thearena_token') || ''; },
    publico() { return localStorage.getItem('thearena_publico') || ''; },

    // Copia del perfil en esta computadora. No reemplaza a la base: es para que
    // el nombre NO se vuelva a pedir aunque la base no conteste (o aunque el
    // token sea del servidor viejo de la Mac, que no paso a la base nueva).
    // Se escribe sola cada vez que se guarda el perfil de verdad.
    local() {
        try { return JSON.parse(localStorage.getItem('thearena_perfil') || 'null'); }
        catch (e) { return null; }
    },
    guardarLocal(perfil) {
        try { localStorage.setItem('thearena_perfil', JSON.stringify(perfil)); } catch (e) { }
    },
    olvidar() {
        try { localStorage.removeItem('thearena_perfil'); } catch (e) { }
    },

    // GET a la API con los mismos datos que antes iban a /api/<que>
    async pedir(accion, datos = {}) {
        const r = await fetch(`${API_ARENA}?${new URLSearchParams({ accion, ...datos })}`);
        if (!r.ok) throw new Error('base');
        return r.json();
    },
    // POST como text/plain: asi el navegador no pregunta antes (CORS) y sale un pedido solo
    async mandar(datos) {
        const r = await fetch(API_ARENA, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(datos) });
        return r.json();
    },

    async cargar() {
        const guardado = this.local();
        const t = this.token();
        if (!t) return guardado;
        try {
            const perfil = (await this.pedir('perfil', { token: t })).perfil;
            if (perfil) {
                if (perfil.publico) localStorage.setItem('thearena_publico', perfil.publico);
                this.guardarLocal({ nombre: perfil.nombre, genero: perfil.genero, colores: perfil.colores });
                return perfil;
            }
        } catch (e) {
            console.warn('La base no contesta: uso el perfil guardado acá', e);
        }
        return guardado;
    },
    async nombreLibre(nombre) {
        return (await this.pedir('nombre', { nombre, token: this.token() })).libre;
    },
    async guardar(nombre, genero, colores) {
        const d = await this.mandar({ accion: 'perfil', token: this.token(), nombre, genero, colores });
        if (d.ok) {
            localStorage.setItem('thearena_token', d.token);
            localStorage.setItem('thearena_publico', d.publico);
            this.guardarLocal({ nombre, genero, colores });
        }
        return d;
    },
    async amigos() {
        if (!this.token()) return [];
        return (await this.pedir('amigos', { token: this.token() })).amigos || [];
    },
    async agregarAmigo(amigo) {
        return (await this.mandar({ accion: 'amigos', token: this.token(), amigo })).ok;
    },
    // "Estoy en una partida": para que los amigos te vean online
    latido() {
        if (!this.token()) return;
        fetch(API_ARENA, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ accion: 'latido', token: this.token() }) })
            .catch(() => { });
    },
    async ranking() {
        return (await this.pedir('ranking')).ranking || [];
    },
};
