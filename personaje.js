// El cuerpo de un tributo y como se mueve. UNO solo para todo: el jugador en
// tercera persona, los demas tributos en linea y la vista previa del menu.
// Antes eran tres: el del juego, el de red.js (prestado con un truco) y un
// muñeco de cajas en el personalizador que no se parecia a ninguno.
//
// Todo en espacio local con los pies en y=0 y la cabeza terminando en y≈1.0;
// el grupo se escala a 1.7 (la altura del jugador). Adelante es +Z.
//
// Articulaciones: cadera -> muslo -> rodilla -> tobillo, y torso -> hombro ->
// codo -> mano. Con una sola pieza por miembro no hay forma de doblar una
// rodilla al correr ni de que un tajo se lea como un tajo.

const Personaje = (() => {
    // --- lo que se puede elegir -------------------------------------------------
    const OPCIONES = {
        peinado: [['corto', 'Corto'], ['largo', 'Largo'], ['trenza', 'Trenza'], ['coleta', 'Coleta'],
            ['rodete', 'Rodete'], ['cresta', 'Cresta'], ['rapado', 'Rapado']],
        ropa: [['chaqueta', 'Chaqueta'], ['remera', 'Remera'], ['tunica', 'Túnica'], ['armadura', 'Armadura']],
        accesorio: [['ninguno', 'Nada'], ['capa', 'Capa'], ['carcaj', 'Carcaj'], ['mochila', 'Mochila'],
            ['bufanda', 'Bufanda']],
        barba: [['ninguna', 'Sin barba'], ['sombra', 'Sombra'], ['completa', 'Completa']],
    };
    const COLORES = ['skin', 'hair', 'clothes', 'pants', 'boots', 'eyes', 'capa'];

    function defectos(genero) {
        const mujer = genero === 'female';
        return {
            skin: mujer ? '#f0c8a0' : '#e8b882', hair: mujer ? '#2a1a0a' : '#1a1008',
            clothes: mujer ? '#2d4a1e' : '#3d5a28', pants: '#4a3c2a', boots: '#3a2616',
            eyes: '#3b2a1a', capa: '#7b241c',
            peinado: mujer ? 'trenza' : 'corto', ropa: 'chaqueta', accesorio: 'ninguno', barba: 'ninguna',
        };
    }

    // Lo que llega de afuera (la base, otro jugador) se filtra: solo claves
    // conocidas, colores con forma de color y opciones que existen.
    function limpiar(apariencia, genero) {
        const a = defectos(genero);
        if (!apariencia || typeof apariencia !== 'object') return a;
        for (const k of COLORES) {
            if (typeof apariencia[k] === 'string' && /^#[0-9a-fA-F]{6}$/.test(apariencia[k])) a[k] = apariencia[k];
        }
        for (const k of Object.keys(OPCIONES)) {
            if (OPCIONES[k].some(([v]) => v === apariencia[k])) a[k] = apariencia[k];
        }
        return a;
    }

    // --- piezas compartidas -------------------------------------------------------
    // Con veinte tributos en pantalla, crear la misma capsula y el mismo
    // material veinte veces es memoria de video tirada: se reusan.
    const geos = new Map(), mats = new Map();
    const geo = (clave, hacer) => { if (!geos.has(clave)) geos.set(clave, hacer()); return geos.get(clave); };
    const cap = (r, l) => geo(`c${r}_${l}`, () => new THREE.CapsuleGeometry(r, l, 5, 12));
    const esfera = (r, a = 16, b = 12) => geo(`e${r}_${a}_${b}`, () => new THREE.SphereGeometry(r, a, b));
    const caja = (x, y, z) => geo(`b${x}_${y}_${z}`, () => new THREE.BoxGeometry(x, y, z));
    const cil = (r1, r2, h, n = 14, abierto = false) => geo(`y${r1}_${r2}_${h}_${n}_${abierto}`,
        () => new THREE.CylinderGeometry(r1, r2, h, n, 1, abierto));
    const mat = (color, rugoso = 0.85, metal = 0, lados = THREE.FrontSide) => {
        const k = `${color}|${rugoso}|${metal}|${lados}`;
        if (!mats.has(k)) mats.set(k, new THREE.MeshStandardMaterial({ color, roughness: rugoso, metalness: metal, side: lados }));
        return mats.get(k);
    };
    const oscurecer = (hex, f) => '#' + new THREE.Color(hex).multiplyScalar(f).getHexString();
    const malla = (g, m, x = 0, y = 0, z = 0) => {
        const o = new THREE.Mesh(g, m);
        o.position.set(x, y, z);
        o.castShadow = true;
        return o;
    };
    const grupo = (padre, x = 0, y = 0, z = 0) => {
        const g = new THREE.Group();
        g.position.set(x, y, z);
        if (padre) padre.add(g);
        return g;
    };

    // --- el cuerpo --------------------------------------------------------------------
    function crear(apariencia, genero = 'male') {
        const a = limpiar(apariencia, genero);
        const mujer = genero === 'female';
        const piel = mat(a.skin, 0.62);
        const pielSombra = mat(oscurecer(a.skin, 0.82), 0.7);
        const ropa = mat(a.clothes, 0.9);
        const ropaOscura = mat(oscurecer(a.clothes, 0.6), 0.9);
        const pantalon = mat(a.pants, 0.92);
        const botas = mat(a.boots, 0.7);
        const suela = mat('#151008', 0.95);
        const cuero = mat('#5a3a22', 0.75);
        const metal = mat('#9aa3ad', 0.35, 0.75);
        const pelo = mat(a.hair, 0.95);
        const mangaLarga = a.ropa === 'chaqueta' || a.ropa === 'armadura';

        const raiz = new THREE.Group();
        const cadera = grupo(raiz, 0, 0.525, 0);

        // cadera y cinturon
        const pelvis = malla(cap(0.072, 0.05), pantalon, 0, 0.005, 0);
        pelvis.scale.set(mujer ? 1.32 : 1.22, 1, 0.82);
        cadera.add(pelvis);
        const cinturon = malla(cil(0.087, 0.09, 0.028), cuero, 0, 0.052, 0);
        cinturon.scale.z = 0.76;
        cadera.add(cinturon, malla(caja(0.03, 0.022, 0.012), metal, 0, 0.052, 0.068));
        if (a.ropa === 'tunica') {
            // la pollera de la tunica cuelga de la cadera y no del torso: si no,
            // al inclinarse para correr se levantaria con el pecho.
            const falda = malla(cil(0.09, 0.125, 0.2, 16, true), mat(a.clothes, 0.9, 0, THREE.DoubleSide), 0, -0.06, 0);
            falda.scale.z = 0.8;
            cadera.add(falda);
        }

        // piernas: muslo -> rodilla -> tobillo
        const pierna = (lado) => {
            const muslo = grupo(cadera, lado * (mujer ? 0.078 : 0.074), -0.012, 0);
            const carneMuslo = malla(cap(0.052, 0.16), pantalon, 0, -0.112, 0);
            carneMuslo.scale.z = 0.95;
            muslo.add(carneMuslo);
            const rodilla = grupo(muslo, 0, -0.232, 0);
            rodilla.add(malla(cap(0.042, 0.15), pantalon, 0, -0.1, -0.004));
            const tobillo = grupo(rodilla, 0, -0.236, 0);
            // bota: caña, empeine y suela
            tobillo.add(malla(cap(0.05, 0.06), botas, 0, 0.035, 0));
            const pie = malla(cap(0.041, 0.085), botas, 0, -0.012, 0.03);
            pie.rotation.x = Math.PI / 2;
            pie.scale.set(1.05, 1, 0.78);
            tobillo.add(pie, malla(caja(0.088, 0.014, 0.165), suela, 0, -0.038, 0.03));
            return { muslo, rodilla, tobillo };
        };
        const piernaL = pierna(1), piernaR = pierna(-1);

        // torso
        const torso = grupo(cadera, 0, 0, 0);
        const cintura = malla(cap(0.07, 0.1), ropa, 0, 0.1, 0);
        cintura.scale.set(mujer ? 1.02 : 1.1, 1, 0.72);
        const pecho = malla(cap(0.097, 0.1), ropa, 0, 0.205, 0);
        pecho.scale.set(mujer ? 1.12 : 1.24, 1, mujer ? 0.74 : 0.68);
        torso.add(cintura, pecho);
        if (a.ropa === 'chaqueta' || a.ropa === 'armadura') {
            // cierre y cuello de la chaqueta del distrito
            torso.add(malla(caja(0.012, 0.22, 0.008), ropaOscura, 0, 0.16, 0.073));
            const cuelloRopa = malla(geo('cuelloRopa', () => new THREE.TorusGeometry(0.042, 0.011, 8, 20)), ropaOscura, 0, 0.322, -0.006);
            cuelloRopa.rotation.x = Math.PI / 2;
            torso.add(cuelloRopa);
        }
        if (a.ropa === 'remera') {
            const escote = malla(geo('escote', () => new THREE.TorusGeometry(0.04, 0.008, 6, 16)), ropaOscura, 0, 0.312, 0.012);
            escote.rotation.x = Math.PI / 2.3;
            torso.add(escote);
        }
        if (a.ropa === 'armadura') {
            // peto de cuero con remaches
            const peto = malla(cap(0.101, 0.07), cuero, 0, 0.2, 0.012);
            peto.scale.set(1.26, 1.02, 0.66);
            torso.add(peto);
            for (const [x, y] of [[-0.07, 0.25], [0.07, 0.25], [-0.07, 0.14], [0.07, 0.14]]) {
                torso.add(malla(esfera(0.007, 6, 5), metal, x, y, 0.078));
            }
        }

        // cuello y cabeza
        const cuello = grupo(torso, 0, 0.35, 0);
        cuello.add(malla(cap(0.03, 0.05), piel, 0, 0, 0));
        const cabeza = grupo(torso, 0, 0.432, 0);
        cabeza.scale.setScalar(0.88);   // siete cabezas y media, no seis
        const craneo = malla(esfera(0.077, 20, 16), piel);
        craneo.scale.set(0.92, 1.06, 0.97);
        const menton = malla(esfera(0.054, 14, 12), piel, 0, -0.036, 0.014);
        menton.scale.set(mujer ? 0.88 : 0.97, 0.85, 1);
        const nariz = malla(cap(0.011, 0.022), piel, 0, -0.008, 0.071);
        nariz.rotation.x = -0.35;
        nariz.scale.set(0.9, 1, 1.15);
        cabeza.add(craneo, menton, nariz);
        for (const lado of [-1, 1]) {
            const oreja = malla(esfera(0.02, 8, 8), pielSombra, lado * 0.07, -0.004, -0.004);
            oreja.scale.set(0.45, 1, 0.75);
            const blanco = malla(esfera(0.0118, 12, 10), mat('#ece6de', 0.35), lado * 0.027, 0.01, 0.061);
            blanco.scale.set(1.15, 0.8, 0.7);
            const iris = malla(esfera(0.0068, 10, 8), mat(a.eyes, 0.25), lado * 0.027, 0.01, 0.0685);
            const pupila = malla(esfera(0.0032, 8, 6), mat('#050505', 0.2), lado * 0.027, 0.01, 0.0738);
            // parpado: la mitad de arriba del ojo tapada con piel, asi no mira asustado
            const parpado = malla(geo('parpado', () => new THREE.SphereGeometry(0.0125, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.42)), piel, lado * 0.027, 0.0115, 0.0605);
            parpado.scale.set(1.2, 0.9, 0.78);
            const ceja = malla(caja(0.03, 0.0065, 0.01), pelo, lado * 0.029, 0.036, 0.07);
            ceja.rotation.z = lado * (mujer ? 0.14 : 0.06);
            cabeza.add(oreja, blanco, iris, pupila, parpado, ceja);
        }
        const labios = malla(caja(0.03, 0.0065, 0.008), mat(oscurecer(a.skin, 0.62), 0.5), 0, -0.042, 0.066);
        cabeza.add(labios);
        if (!mujer && a.barba !== 'ninguna') {
            // media esfera que cubre mandibula y menton, por debajo de la boca
            const completa = a.barba === 'completa';
            const barba = malla(geo('barba' + completa, () => new THREE.SphereGeometry(0.068, 28, 18,
                Math.PI * 0.08, Math.PI * 0.84, Math.PI * 0.56, Math.PI * (completa ? 0.36 : 0.24))),
                completa ? pelo : mat(a.hair, 1), 0, -0.018, 0.004);
            barba.rotation.y = Math.PI;   // el hueco de la esfera va atras, contra el cuello
            barba.scale.set(1.0, completa ? 1.3 : 1.05, 1.0);
            cabeza.add(barba);
        }

        // pelo
        const pelado = grupo(cabeza, 0, 0, 0);
        const casco = (hasta, radio = 0.082) => {
            const m = malla(geo(`casco${hasta}_${radio}`, () => new THREE.SphereGeometry(radio, 24, 16, 0, Math.PI * 2, 0, Math.PI * hasta)), pelo, 0, 0.004, -0.006);
            m.scale.set(0.96, 1.05, 1.02);
            m.rotation.x = -0.32;     // frente despejada, nuca cubierta
            return m;
        };
        switch (a.peinado) {
            case 'rapado':
                pelado.add(casco(0.5, 0.0785));
                break;
            case 'cresta': {
                pelado.add(casco(0.36, 0.079));
                const cresta = malla(caja(0.022, 0.05, 0.15), pelo, 0, 0.083, -0.005);
                pelado.add(cresta);
                break;
            }
            case 'largo': {
                pelado.add(casco(0.47));
                const espalda = malla(cap(0.058, 0.13), pelo, 0, -0.085, -0.045);
                espalda.scale.set(1.3, 1, 0.55);
                pelado.add(espalda);
                for (const lado of [-1, 1]) {
                    const costado = malla(cap(0.02, 0.1), pelo, lado * 0.066, -0.05, 0.0);
                    pelado.add(costado);
                }
                break;
            }
            case 'trenza': {
                pelado.add(casco(0.46));
                for (let i = 0; i < 6; i++) {
                    const r = 0.022 - i * 0.0022;
                    pelado.add(malla(esfera(r, 8, 6), pelo, 0, -0.06 - i * 0.034, -0.083 - i * 0.004));
                }
                break;
            }
            case 'coleta': {
                pelado.add(casco(0.46));
                const lazo = malla(esfera(0.022, 8, 6), pelo, 0, 0.035, -0.08);
                const cola = malla(cap(0.024, 0.11), pelo, 0, -0.035, -0.1);
                cola.rotation.x = 0.35;
                pelado.add(lazo, cola);
                break;
            }
            case 'rodete':
                pelado.add(casco(0.47), malla(esfera(0.038, 12, 10), pelo, 0, 0.066, -0.052));
                break;
            default: {   // corto, con un poco de volumen arriba
                pelado.add(casco(0.45));
                const copete = malla(esfera(0.05, 14, 10), pelo, 0, 0.056, 0.022);
                copete.scale.set(1.25, 0.5, 1.0);
                pelado.add(copete);
            }
        }

        // brazos: hombro -> codo -> mano
        const anchoHombro = mujer ? 0.108 : 0.123;
        const brazo = (lado) => {
            const hombro = grupo(torso, lado * anchoHombro, 0.265, 0);
            hombro.rotation.z = lado * 0.07;
            if (a.ropa === 'remera' || a.ropa === 'tunica') {
                hombro.add(malla(cap(0.041, 0.035), ropa, 0, -0.03, 0));
                hombro.add(malla(cap(0.034, 0.1), piel, 0, -0.1, 0));
            } else {
                hombro.add(malla(cap(0.039, 0.13), ropa, 0, -0.085, 0));
            }
            if (a.ropa === 'armadura') {
                const hombrera = malla(esfera(0.052, 12, 8), cuero, 0, 0.005, 0);
                hombrera.scale.set(1, 0.62, 1.05);
                hombro.add(hombrera);
            }
            const codo = grupo(hombro, 0, -0.172, 0);
            codo.add(malla(cap(0.031, 0.115), mangaLarga ? ropa : piel, 0, -0.072, 0));
            if (mangaLarga) codo.add(malla(cil(0.034, 0.034, 0.018, 12), ropaOscura, 0, -0.13, 0));
            const mano = grupo(codo, 0, -0.158, 0);
            const palma = malla(esfera(0.034, 10, 8), piel, 0, -0.022, 0.004);
            palma.scale.set(0.8, 1.15, 0.62);
            const pulgar = malla(cap(0.0105, 0.026), piel, -lado * 0.022, -0.008, 0.018);
            pulgar.rotation.z = lado * 0.6;
            mano.add(palma, pulgar);
            return { hombro, codo, mano };
        };
        const brazoL = brazo(1), brazoR = brazo(-1);

        // accesorios
        let capa = null;
        if (a.accesorio === 'capa') {
            capa = grupo(torso, 0, 0.3, -0.07);
            const telaMat = mat(a.capa, 0.95, 0, THREE.DoubleSide);
            capa.add(malla(caja(0.25, 0.26, 0.012), telaMat, 0, -0.13, 0));
            const bajo = grupo(capa, 0, -0.26, 0);        // la mitad de abajo cuelga de la de arriba
            bajo.add(malla(caja(0.26, 0.25, 0.012), telaMat, 0, -0.125, 0));
            capa.userData.bajo = bajo;
            for (const lado of [-1, 1]) capa.add(malla(esfera(0.014, 8, 6), metal, lado * 0.09, 0.01, 0.05));
        } else if (a.accesorio === 'carcaj') {
            const carcaj = grupo(torso, 0.04, 0.2, -0.085);
            carcaj.rotation.z = -0.45;
            carcaj.add(malla(cil(0.032, 0.028, 0.26, 12), cuero, 0, 0, 0));
            for (let i = 0; i < 4; i++) {
                const x = (i - 1.5) * 0.013;
                carcaj.add(malla(cil(0.003, 0.003, 0.08, 4), mat('#c9a36a', 0.8), x, 0.16, 0));
                carcaj.add(malla(caja(0.012, 0.03, 0.002), mat('#c0392b', 0.9), x, 0.19, 0));
            }
            const correaFrente = malla(caja(0.02, 0.3, 0.006), cuero, 0, 0.2, 0.074);
            correaFrente.rotation.z = -0.75;
            torso.add(correaFrente);
        } else if (a.accesorio === 'mochila') {
            torso.add(malla(caja(0.17, 0.19, 0.08), mat('#6b4f2a', 0.9), 0, 0.2, -0.105));
            torso.add(malla(caja(0.15, 0.06, 0.02), mat('#5a4020', 0.9), 0, 0.14, -0.15));
            for (const lado of [-1, 1]) torso.add(malla(caja(0.016, 0.2, 0.006), cuero, lado * 0.06, 0.2, 0.072));
        } else if (a.accesorio === 'bufanda') {
            const vuelta = malla(geo('bufanda', () => new THREE.TorusGeometry(0.046, 0.022, 8, 18)), mat(a.capa, 0.95), 0, 0.33, 0);
            vuelta.rotation.x = Math.PI / 2;
            const punta = malla(caja(0.035, 0.12, 0.012), mat(a.capa, 0.95), 0.03, 0.26, 0.07);
            punta.rotation.z = 0.15;
            torso.add(vuelta, punta);
        }

        fundirPorArticulacion(raiz);
        raiz.scale.setScalar(1.7);
        const real = cuerpoReal(raiz, a, mujer);
        return {
            raiz, cadera, torso, cuello, cabeza, pelo: pelado, capa, piernaL, piernaR, brazoL, brazoR,
            genero, apariencia: a, real,
            anim: { fase: 0, mover: 0, correr: 0, agache: 0, aire: 0, nado: 0, respira: Math.random() * 6,
                    accion: null, tAccion: 0, golpe: 0, muerte: 0, capa: 0 },
        };
    }

    // --- el cuerpo de verdad (personas.js) ---------------------------------------------
    // El muñeco de capsulas sigue armado pero invisible: sus articulaciones son
    // las que mueven el arma en la mano (tajos, arco, lanza) y las que usa el
    // resto del juego. Lo que se ve es una persona real con animaciones de
    // verdad (quieto, camina, corre). Si los modelos no cargan, vuelve el muñeco.
    const sinCargar = new Set();
    let cargaPedida = false;
    function cuerpoReal(raiz, a, mujer) {
        if (!window.Personas) return null;
        if (!cargaPedida) {
            cargaPedida = true;
            Personas.iniciar(THREE).then(() => sinCargar.clear()).catch(() => {
                for (const v of sinCargar) {
                    v.raiz.traverse(o => { if (o.isMesh && o !== v.real) o.visible = true; });
                    v.real.visible = false;
                }
                sinCargar.clear();
            });
        }
        const viejas = [];
        raiz.traverse(o => { if (o.isMesh) { o.visible = false; viejas.push(o); } });
        // la ropa elegida tiñe el modelo (aclarada: el tinte multiplica la textura)
        const ropa = new THREE.Color(a.clothes).lerp(new THREE.Color(0xffffff), 0.55);
        const pielCol = new THREE.Color(a.skin);
        const luz = 0.3 * pielCol.r + 0.59 * pielCol.g + 0.11 * pielCol.b;
        let semilla = 0;
        for (const c of JSON.stringify(a)) semilla = (semilla * 31 + c.charCodeAt(0)) % 100000;
        const real = Personas.crear({
            tipo: mujer ? 'mujer' : 'hombre', altura: mujer ? 0.97 : 1.0,   // el grupo ya va escalado a 1.7
            ropa: ropa.getHex(), piel: Math.max(0, Math.min(1, (luz - 0.25) / 0.55)), semilla,
            listo: g => {
                g.traverse(o => {
                    if (!o.isMesh) return;
                    o.frustumCulled = true;          // con veinte tributos, no dibujar los que no se ven
                    o.castShadow = raiz.userData.conSombra !== false;
                });
            },
        });
        raiz.add(real);
        if (!Personas.listo) sinCargar.add({ raiz, real });
        return real;
    }

    // --- menos llamadas de dibujo ----------------------------------------------------
    // Un cuerpo armado pieza por pieza son ~45 mallas, y cada una se dibuja dos
    // veces (imagen y sombra): con doce tributos cerca eran 1.700 dibujos por
    // cuadro y en una compu comun el juego se trababa apenas aparecia alguien.
    // Las piezas que cuelgan de la MISMA articulacion no se mueven entre si, asi
    // que se funden en una sola malla, con el color de cada pieza guardado en sus
    // vertices. El cuerpo sigue articulado igual (los grupos quedan), pero pasa a
    // ~17 dibujos.
    const materialFundido = {};
    function materialDe(doble) {
        const k = doble ? 'doble' : 'simple';
        if (!materialFundido[k]) {
            materialFundido[k] = new THREE.MeshStandardMaterial({
                vertexColors: true, roughness: 0.82, side: doble ? THREE.DoubleSide : THREE.FrontSide,
            });
        }
        return materialFundido[k];
    }

    function fundir(mallas, doble) {
        let vertices = 0, indices = 0;
        for (const m of mallas) {
            const g = m.geometry;
            vertices += g.attributes.position.count;
            indices += g.index ? g.index.count : g.attributes.position.count;
        }
        const pos = new Float32Array(vertices * 3), nor = new Float32Array(vertices * 3), col = new Float32Array(vertices * 3);
        const idx = vertices > 65535 ? new Uint32Array(indices) : new Uint16Array(indices);
        const v = new THREE.Vector3(), n = new THREE.Vector3(), normal = new THREE.Matrix3();
        let vo = 0, io = 0;
        for (const m of mallas) {
            const g = m.geometry, cuantos = g.attributes.position.count;
            m.updateMatrix();
            normal.getNormalMatrix(m.matrix);
            const c = m.material.color;
            for (let i = 0; i < cuantos; i++) {
                v.fromBufferAttribute(g.attributes.position, i).applyMatrix4(m.matrix);
                n.fromBufferAttribute(g.attributes.normal, i).applyMatrix3(normal).normalize();
                pos[(vo + i) * 3] = v.x; pos[(vo + i) * 3 + 1] = v.y; pos[(vo + i) * 3 + 2] = v.z;
                nor[(vo + i) * 3] = n.x; nor[(vo + i) * 3 + 1] = n.y; nor[(vo + i) * 3 + 2] = n.z;
                col[(vo + i) * 3] = c.r; col[(vo + i) * 3 + 1] = c.g; col[(vo + i) * 3 + 2] = c.b;
            }
            if (g.index) for (let k = 0; k < g.index.count; k++) idx[io++] = g.index.getX(k) + vo;
            else for (let k = 0; k < cuantos; k++) idx[io++] = k + vo;
            vo += cuantos;
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
        geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
        geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
        geo.setIndex(new THREE.BufferAttribute(idx, 1));
        geo.computeBoundingSphere();
        const malla = new THREE.Mesh(geo, materialDe(doble));
        malla.castShadow = true;
        return malla;
    }

    function fundirPorArticulacion(nodo) {
        for (const hijo of [...nodo.children]) if (!hijo.isMesh) fundirPorArticulacion(hijo);
        const mallas = nodo.children.filter(h => h.isMesh);
        if (!mallas.length) return;
        for (const doble of [false, true]) {
            const grupo = mallas.filter(m => (m.material.side === THREE.DoubleSide) === doble);
            if (!grupo.length) continue;
            for (const m of grupo) nodo.remove(m);
            nodo.add(fundir(grupo, doble));
        }
    }

    // Sombra solo de cerca: a 40 m una sombra de persona son dos pixeles y
    // costaria redibujar el cuerpo entero otra vez.
    function sombra(p, prender) {
        if (p.conSombra === prender) return;
        p.conSombra = prender;
        p.raiz.userData.conSombra = prender;
        p.raiz.traverse(o => { if (o.isMesh) o.castShadow = prender; });
    }

    // --- el movimiento ------------------------------------------------------------------
    // `e`: { mueve, corre, agachado, nadando, enAire, cargando, arma, muerto }
    // Las acciones de un golpe (`tajo`, `tiro`) y el retroceso por una herida se
    // disparan aparte, con `accion()` y `herido()`.
    const suave = t => t * t * (3 - 2 * t);

    function animar(p, e, dt) {
        const s = p.anim;
        dt = Math.min(dt, 0.1);
        const acercar = (actual, meta, vel) => actual + (meta - actual) * Math.min(1, dt * vel);
        s.mover = acercar(s.mover, e.mueve ? 1 : 0, 8);
        s.correr = acercar(s.correr, e.mueve && e.corre ? 1 : 0, 6);
        s.agache = acercar(s.agache, e.agachado ? 1 : 0, 10);
        s.aire = acercar(s.aire, e.enAire ? 1 : 0, 12);
        s.nado = acercar(s.nado, e.nadando ? 1 : 0, 5);
        s.muerte = acercar(s.muerte, e.muerto ? 1 : 0, 3.5);
        s.golpe = Math.max(0, s.golpe - dt * 4);
        s.respira += dt * 2.1;
        if (e.mueve) s.fase += dt * (e.nadando ? 5 : e.corre ? 11.5 : e.agachado ? 5.5 : 7.8);

        const sn = Math.sin(s.fase), cs = Math.cos(s.fase);
        const paso = s.mover * (0.42 + 0.3 * s.correr) * (1 - 0.35 * s.agache) * (1 - s.nado);
        const rodillaPaso = s.mover * (0.55 + 0.75 * s.correr) * (1 - s.nado);

        // piernas
        const pL = p.piernaL, pR = p.piernaR;
        pL.muslo.rotation.x = -sn * paso - 0.85 * s.agache - 0.55 * s.aire;
        pR.muslo.rotation.x = sn * paso - 0.85 * s.agache - 0.55 * s.aire;
        pL.rodilla.rotation.x = Math.max(0, cs) * rodillaPaso + 0.12 * s.mover + 1.35 * s.agache + 1.0 * s.aire;
        pR.rodilla.rotation.x = Math.max(0, -cs) * rodillaPaso + 0.12 * s.mover + 1.35 * s.agache + 1.0 * s.aire;
        pL.tobillo.rotation.x = -pL.rodilla.rotation.x * 0.35 + (-pL.muslo.rotation.x) * 0.25;
        pR.tobillo.rotation.x = -pR.rodilla.rotation.x * 0.35 + (-pR.muslo.rotation.x) * 0.25;

        // nadar: patada corta y alternada
        if (s.nado > 0.01) {
            const patada = Math.sin(s.fase * 2) * 0.3 * s.nado;
            pL.muslo.rotation.x += patada; pR.muslo.rotation.x -= patada;
        }

        // cadera: sube y baja con cada paso, y baja entera al agacharse
        const rebote = Math.abs(cs) * 0.014 * s.mover * (1 + s.correr) * (1 - s.nado);
        p.cadera.position.y = 0.525 - 0.13 * s.agache + rebote - 0.02 * s.aire;

        // torso: se inclina al correr y al agacharse, gira un poco con los brazos
        const respiro = Math.sin(s.respira) * 0.012 * (1 - s.mover);
        p.torso.rotation.x = 0.2 * s.correr * s.mover + 0.32 * s.agache + respiro - 0.3 * s.golpe;
        p.torso.rotation.y = sn * 0.09 * s.mover * (1 - s.nado);
        p.cabeza.rotation.x = -p.torso.rotation.x * 0.55 + 0.15 * s.golpe;
        p.cabeza.rotation.y = -p.torso.rotation.y * 0.7;

        // brazos: balanceo opuesto a las piernas
        const bL = p.brazoL, bR = p.brazoR;
        const vaiven = s.mover * (0.38 + 0.4 * s.correr) * (1 - s.nado);
        let hL = sn * vaiven + 0.35 * s.aire * -1, hR = -sn * vaiven - 0.35 * s.aire;
        let cL = -(0.18 + 0.2 * s.mover + 0.95 * s.correr * s.mover), cR = cL;
        let zL = 0.07 + 0.25 * s.aire + Math.sin(s.respira * 0.5) * 0.015, zR = -zL;
        let giroTorso = 0;

        // nadar: crol
        if (s.nado > 0.01) {
            const brazada = s.fase * 0.9;
            hL = hL * (1 - s.nado) + Math.sin(brazada) * 1.9 * s.nado;
            hR = hR * (1 - s.nado) + Math.sin(brazada + Math.PI) * 1.9 * s.nado;
        }

        // con un arma en la mano, se lleva lista
        const arma = e.arma || '';
        if ((arma === 'Sword' || arma === 'Knife') && s.nado < 0.5) {
            hR = hR * 0.4 - 0.45; cR = -1.05;
        }
        // tensando el arco o cargando la lanza
        if (e.cargando && s.nado < 0.5) {
            if (arma === 'Bow') {
                hR = -1.5; cR = -0.05; zR = -0.1;
                hL = -1.35; cL = -1.75; zL = 0.35;
                giroTorso = 0.35;
            } else if (arma === 'Spear') {
                hR = -2.7; cR = -0.55; zR = -0.25;
                hL = -0.9; cL = -0.3;
                giroTorso = 0.3;
            }
        }
        // golpes de una sola vez
        if (s.accion) {
            s.tAccion += dt;
            const dur = s.accion === 'tajo' ? 0.38 : 0.3;
            const u = Math.min(1, s.tAccion / dur);
            if (s.accion === 'tajo') {
                // arriba (primer tercio) y abajo cruzando el cuerpo
                const subir = suave(Math.min(1, u / 0.3)), bajar = suave(Math.max(0, (u - 0.3) / 0.7));
                hR = -2.5 * subir * (1 - bajar) + 0.25 * bajar - 0.2;
                cR = -0.9 * (1 - bajar) - 0.2;
                zR = -0.2 - 0.5 * bajar;
                giroTorso = 0.35 * subir - 0.55 * bajar;
            } else if (s.accion === 'tiro') {
                if (arma === 'Spear') {
                    hR = -2.7 + 2.0 * suave(u); cR = -0.55 * (1 - u);
                    giroTorso = 0.3 - 0.6 * suave(u);
                } else {
                    hR = -1.5; cR = -0.05; hL = -1.35; cL = -1.75 + 1.3 * suave(u); zL = 0.35 - 0.2 * u;
                    giroTorso = 0.35 * (1 - u);
                }
            }
            if (u >= 1) { s.accion = null; s.tAccion = 0; }
        }
        p.torso.rotation.y += giroTorso;

        // Lo que hacen para sobrevivir (los bots, y quien los mira): arrodillarse
        // a tomar agua del rio, comer sentado junto al fuego, armar la fogata y
        // trepar un tronco. Pisan la pose de caminar entera.
        s.reloj = (s.reloj || 0) + dt;
        const ciclo = Math.sin(s.reloj * 5);
        const rodillas = (muslo, rodilla, altoCadera, torso) => {
            pL.muslo.rotation.x = pR.muslo.rotation.x = muslo;
            pL.rodilla.rotation.x = pR.rodilla.rotation.x = rodilla;
            pL.tobillo.rotation.x = pR.tobillo.rotation.x = -rodilla * 0.45;
            p.cadera.position.y = 0.525 - altoCadera;
            p.torso.rotation.x = torso;
            p.torso.rotation.y = 0;
        };
        if (e.bebe) {
            rodillas(-1.25, 2.0, 0.26, 1.0);
            p.cabeza.rotation.x = -0.3;
            hR = -0.9 + ciclo * 0.35; cR = -0.4 - Math.max(0, ciclo) * 0.8; zR = -0.1;
            hL = -0.4; cL = -0.3; zL = 0.25;
        } else if (e.come) {
            rodillas(-1.45, 2.35, 0.3, 0.12);
            p.cabeza.rotation.x = 0.05;
            hR = -1.25 - Math.max(0, ciclo) * 0.35; cR = -2.25; zR = -0.25;
            hL = -0.7; cL = -1.2; zL = 0.15;
        } else if (e.fogata) {
            rodillas(-1.0, 1.7, 0.2, 0.75);
            p.cabeza.rotation.x = -0.25;
            hL = -1.0 + ciclo * 0.45; hR = -1.0 - ciclo * 0.45;
            cL = cR = -0.5; zL = 0.1; zR = -0.1;
        } else if (e.trepa) {
            const paso = Math.sin(s.reloj * 4.5);
            pL.muslo.rotation.x = -0.8 - paso * 0.5; pR.muslo.rotation.x = -0.8 + paso * 0.5;
            pL.rodilla.rotation.x = 1.2 + paso * 0.4; pR.rodilla.rotation.x = 1.2 - paso * 0.4;
            p.cadera.position.y = 0.525;
            p.torso.rotation.x = 0.15; p.torso.rotation.y = 0;
            hL = -2.7 + paso * 0.35; hR = -2.7 - paso * 0.35;
            cL = cR = -0.45; zL = 0.25; zR = -0.25;
        }

        bL.hombro.rotation.x = hL; bR.hombro.rotation.x = hR;
        bL.hombro.rotation.z = zL; bR.hombro.rotation.z = zR;
        bL.codo.rotation.x = cL; bR.codo.rotation.x = cR;

        // capa: flamea hacia atras con la velocidad
        if (p.capa) {
            // positivo = hacia atras; el tramo de abajo vuelve un poco hacia el piso
            s.capa = acercar(s.capa, 0.08 + 0.3 * s.mover + 0.3 * s.correr + 0.35 * s.aire, 4);
            p.capa.rotation.x = s.capa + p.torso.rotation.x * -0.6 + Math.sin(s.respira * 3 + s.fase) * 0.05 * s.mover;
            if (p.capa.userData.bajo) p.capa.userData.bajo.rotation.x = s.capa * 0.6 + Math.sin(s.fase * 2) * 0.08 * s.mover;
        }

        // caer muerto de espaldas / nadar acostado
        // (el grupo va rotado entero; quien lo ubica en el mundo pone la y)
        p.raiz.rotation.x = -Math.max(s.nado * (Math.PI / 2.2), suave(s.muerte) * (Math.PI / 2));
        if (s.muerte > 0.01) {
            bL.hombro.rotation.z = zL + 0.9 * s.muerte; bR.hombro.rotation.z = zR - 0.9 * s.muerte;
        }
        animarReal(p, e, s, dt);
    }

    // El cuerpo de verdad solo trae quieto / camina / corre. Lo demas se arma
    // con el grupo entero: agacharse y arrodillarse lo bajan y lo inclinan, los
    // golpes giran un poco el pecho, y morir o nadar ya acuestan la raiz.
    function animarReal(p, e, s, dt) {
        const per = p.real && p.real.persona;
        if (!per) return;
        const quieto = e.muerto || e.bebe || e.come || e.fogata;
        let estado = 'quieto', vel = 1;
        if (!quieto && (e.mueve || e.trepa)) {
            if (e.nadando || e.trepa) { estado = 'camina'; vel = 0.7; }
            else if (e.corre && !e.agachado) estado = 'corre';
            else { estado = 'camina'; vel = e.agachado ? 0.65 : 1; }
        }
        per.animar(estado, vel);
        if (per.mixer) per.mixer.update(dt);
        const r = p.real;
        // arrodillado (tomar agua, comer, fogata) o agachado
        const rodilla = (e.bebe || e.come || e.fogata) ? 1 : 0;
        s.rodilla = (s.rodilla || 0) + (rodilla - (s.rodilla || 0)) * Math.min(1, dt * 8);
        const bajo = Math.max(s.agache * 0.7, s.rodilla) * (1 - s.nado);
        r.scale.y = 1 - 0.3 * bajo;
        r.rotation.x = 0.35 * bajo + (e.bebe ? 0.3 * s.rodilla : 0);
        // el giro del pecho de un tajo o un tiro, en chico
        r.rotation.y = s.accion || e.cargando ? p.torso.rotation.y * 0.6 : 0;
        manoAlCuerpo(p, per, s, e, dt);
    }

    // El arma cuelga de la mano del muñeco invisible. Caminando o quieto, el
    // brazo invisible se corre entero hasta que su mano cae en la mano real
    // (el arma conserva su giro). En un tajo, un tiro o tensando el arco se
    // suelta poco a poco, para que el movimiento del golpe se siga viendo.
    const vA = new THREE.Vector3(), vB = new THREE.Vector3();
    function manoAlCuerpo(p, per, s, e, dt) {
        const hombro = p.brazoR.hombro, mano = p.brazoR.mano;
        if (!hombro.userData.base) hombro.userData.base = hombro.position.clone();
        const conArma = mano.children.some(c => c.visible);
        if (!conArma || !per.cuerpo) { hombro.position.copy(hombro.userData.base); return; }
        if (!per.manoReal) per.manoReal = per.cuerpo.getObjectByName('mixamorigRightHand');
        if (!per.manoReal) return;
        const meta = (s.accion || e.cargando || s.muerte > 0.05 || s.nado > 0.1) ? 0 : 1;
        s.pegaMano = (s.pegaMano || 0) + (meta - (s.pegaMano || 0)) * Math.min(1, dt * 10);
        hombro.position.copy(hombro.userData.base);
        if (s.pegaMano < 0.01) return;
        p.raiz.updateMatrixWorld(true);
        const padre = hombro.parent;
        padre.worldToLocal(per.manoReal.getWorldPosition(vA));
        padre.worldToLocal(mano.getWorldPosition(vB));
        hombro.position.addScaledVector(vA.sub(vB), s.pegaMano);
    }

    return {
        OPCIONES, COLORES, defectos, limpiar, crear, animar, sombra,
        // Para fundir otras cosas armadas con muchas piezas (armas, flechas).
        fundir: fundirPorArticulacion,
        accion(p, nombre) { p.anim.accion = nombre; p.anim.tAccion = 0; },
        herido(p) { p.anim.golpe = 1; },
    };
})();
