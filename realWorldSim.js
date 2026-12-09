// HungerGamesSim - Hunger Games style forest arena using Three.js
// Features: Dense forest, winding river, central pedestals, circular arena,
//           1st/3rd person camera, male/female character model.

// El generador con semilla (mulberry32). El bosque sale de aca y no de
// Math.random(): con varias personas en la misma arena, cada navegador plantaba
// sus propios arboles y uno se escondia detras de un pino que el otro no tenia.
// mundo_arena.py tiene el MISMO generador, para que los bots choquen con los
// mismos arboles (test_arena.py compara los dos).
// Las grabaciones que usa la arena (Google Sound Library, CC BY 4.0): donde
// empieza cada toma dentro del archivo y cuanto dura. Se sortea una por vez.
const RWS_TOMAS = {
    'foley/walk_dirt':                     { en: [0.52, 1.07, 1.67, 2.22, 2.87, 3.57, 4.07, 4.62, 5.17], dura: 0.35 },
    'weapons/howitzer_cannon_fire':        { en: [0.2, 3.95, 6.45], dura: 2.3 },
    'impacts/body_punch_series':           { en: [0.13, 1.68, 3.63, 5.18, 7.53, 9.43], dura: 0.45 },
    'human_voices/death_impact_yell_single': { en: [0.18, 1.85, 3.45, 5.05, 6.65], dura: 0.8 },
    'foley/rake_swing_whoosh_close':       { en: [0.1], dura: 0.8 },
    'foley/swoosh':                        { en: [0.08], dura: 0.9 },
    'horror/meat_stick_hit':               { en: [0.88, 3.08, 5.73, 9.23, 11.93, 14.68], dura: 0.6 },
    'foley/knife_chop_on_wood':            { en: [3.23, 8.28, 13.58, 19.13], dura: 0.5 },
    'foley/tamping_soil':                  { en: [0.18, 0.73, 1.23, 1.73, 2.63, 3.13, 3.63, 4.08], dura: 0.3 },
};

function azarConSemilla(semilla) {
    let a = semilla >>> 0;
    return function () {
        a |= 0; a = a + 0x6D2B79F5 | 0;
        let t = Math.imul(a ^ a >>> 15, 1 | a);
        t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
        return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
}

// El relieve: la MISMA formula que mundo_arena.altura() en el servidor (los
// bots caminan por estas colinas). Plano en el centro y a lo largo del rio,
// colinas de hasta ~50 m y subiendo contra la muralla. test_arena.py compara
// las dos en miles de puntos.
function alturaTerreno(x, z) {
    const suave = (t) => { t = Math.min(1, Math.max(0, t)); return t * t * (3 - 2 * t); };
    const r = Math.sqrt(x * x + z * z);
    const rio = Math.abs(z - (Math.sin(x / 150) * 120 + 350));
    const lejosCentro = suave((r - 80) / 100);
    const lejosRio = suave((rio - 62) / 70);
    const colinas = Math.sin(x / 97 + 1.3) * Math.cos(z / 113 - 0.6) * 7
        + Math.sin((x + z) / 61 + 2.1) * 3
        + Math.cos((x - z) / 47 - 0.4) * 1.6
        + Math.sin(x / 211 + z / 173 + 4.2) * 6;
    const borde = suave((r - 480) / 120) * 12;
    return (Math.max(0, colinas + 7.5) * lejosCentro * lejosRio + borde * lejosRio) * 1.6;
}

class RealWorldSim {
    // Como se lleva cada cosa en la mano en tercera persona (posicion, giro,
    // escala). La usan el jugador y los demas tributos (red.js).
    static MAX_ANIMALES = 260;

    static POSE_ARMA_EN_MANO = {
        Bow: [[0, -0.03, 0.02], [0, 0, -0.2], 0.75],
        Spear: [[0, -0.03, 0.02], [-0.25, 0, 0.1], 0.75],
        Knife: [[0, -0.03, 0.02], [-0.35, 0, 0.05], 1.0],
        Sword: [[0, -0.03, 0.02], [-0.35, 0, 0.05], 0.7],
        otro: [[0, -0.03, 0.02], [-0.3, 0, 0.1], 0.9],
    };

    // Primera persona con brazos de verdad: las cosas van a tamaño real y lo
    // bastante cerca para que la mano llegue. [agarre (en el arma), donde va el
    // agarre (en la camara), giro, escala]. Sin brazos se usan las poses de antes.
    static POSE_FP = {
        Sword: [[0, -0.05, 0], [0.25, -0.3, -0.5], [0.25, -0.3, 0.06], 1],
        Knife: [[0, -0.06, 0], [0.24, -0.3, -0.46], [0.2, -0.25, 0.05], 1],
        Spear: [[0, -0.3, 0], [0.22, -0.3, -0.38], [-Math.PI / 2 + 0.22, 0.12, -0.1], 1],
        Bow: [[0, 0, 0], [-0.17, -0.2, -0.55], [0.12, Math.PI * 0.5, -0.16], 0.8],
        Bottle: [[0, 0, 0], [0.26, -0.34, -0.55], [0.1, -0.2, 0.15], 1],
        Rama: [[0, 0, 0], [0.22, -0.27, -0.5], [0.5, -0.9, 0.35], 1],
        Muslo: [[0, 0, 0], [0.22, -0.28, -0.42], [0.1, 0, 0], 1],
        Costilla: [[0, 0, 0], [0.22, -0.28, -0.42], [-0.2, 0.4, 0.1], 1],
        Lighter: [[0, -0.03, 0], [0.2, -0.25, -0.4], [-0.1, -0.2, 0.1], 1],
    };
    // Como agarra cada mano (en el espacio del arma): en = el punto que agarra,
    // f = para donde apuntan los nudillos, palma = para donde mira la palma.
    static MANOS_FP = {
        Sword: { der: { en: 'agarre', f: [0, 0, -1], palma: [-1, 0, 0], dedos: 1.35 } },
        Knife: { der: { en: 'agarre', f: [0, 0, -1], palma: [-1, 0, 0], dedos: 1.35 } },
        Spear: { der: { en: 'agarre', f: [-1, 0, 0], palma: [0, 0, 1], dedos: 1.35 } },
        Bow: {
            izq: { en: [0, 0, 0], f: [1, 0, 0], palma: [0, 0, 1], dedos: 1.35 },
            der: { en: [-0.12, 0, 0], f: [1, 0, 0], palma: [0, 0, -1], dedos: 0.9, tira: true },
        },
        otro: { der: { en: 'agarre', f: [0, 0, -1], palma: [-1, 0, 0], dedos: 1.15 } },
    };

    constructor(gender = 'male', playerName = 'Katniss', shouldLoad = false, customColors = null, opciones = {}) {
        // En linea la semilla la manda el servidor (el mismo bosque para todos);
        // sin conexion, cualquiera.
        this.semilla = opciones.semilla || Math.floor(Math.random() * 2147483646) + 1;
        this.red = opciones.red || null;
        this.scene = null;
        this.camera = null;
        this.renderer = null;
        this.ground = null;

        this.gender = gender;
        this.playerName = playerName;
        this.shouldLoad = shouldLoad;
        this.customColors = customColors; // Store customization
        this.keys = {};
        this.mouse = { x: 0, y: 0 };
        this.clock = new THREE.Clock();

        // Camera modes: 'first' | 'third'
        this.cameraMode = 'first';
        this.thirdPersonOffset = new THREE.Vector3(0, 3, 6);

        this.player = {
            position: new THREE.Vector3(15, 2.3, 0),
            speed: 0.16,
            rotationX: 0,
            rotationY: 0,
            height: 1.7,
            crouchHeight: 1.0,
            verticalVelocity: 0,
            isOnGround: true,
            isCrouching: false
        };

        this.playerMesh = null;
        this.meshParts = {};

        this.forestData = [];
        this.rockData = [];
        this.spatialHash = {};
        this.cellSize = 20;
        this.pedestals = [];
        this.arenaRadius = 600;
        this.simulationRunning = true;
        this.riverCurve = null;
        this.sonidoApagado = (() => {
            try { return localStorage.getItem('thearena_sonido') === 'off'; } catch (e) { return false; }
        })();

        // Animation
        this.animTime = 0;
        this.isSprinting = false;
        this.lastWTap = 0;
        this.doubleTapWindow = 300;

        // Survival stats (0–100)
        this.health = 100;
        this.hydration = 100;
        this.hunger = 100;
        this.survivalTimer = 0;

        // Inventory (7 slots)
        this.inventory = [null, null, null, null, null, null, null];

        // ── Countdown System ──
        this.countdown = 10;
        this.isCountdownActive = true;
        this.underwaterTimer = 0;
        this.activeSlot = 0;
        this.heldWeaponMesh = null;
        this.weaponItems = [];
        this.bottleWater = 0;   // 0-100 — current water level in the canteen

        // ── Drink animation ──────────────────────────
        // phase: 'idle' | 'raising' | 'drinking' | 'lowering'
        this.drinkAnim = {
            phase: 'idle',
            t: 0,               // 0→1 progress within current phase
            // saved resting transform of the held weapon
            restPos: null,      // THREE.Vector3
            restRot: null,      // THREE.Euler
            restScale: null,    // number
        };

        // Cornucopia solid walls (AABB boxes)
        this.solidBoxes = [];

        // ── Combat system ───────────────────────────
        this.isCharging = false;    // LMB held
        this.chargeStart = 0;
        this.chargeAmount = 0;        // 0‥1
        this.maxChargeTime = 0.7;      // seconds to 100% (FASTER)
        this.projectiles = [];       // flying arrows / spears
        this.weaponRecoil = 0;        // transient kick value

        // ── Aim / zoom ───────────────────────────────
        this.isAiming = false;
        this.normalFOV = 75;
        this.aimFOV = 32;
        this.currentFOV = 75;

        // ── SAVE SYSTEM ─────────────────────────────
        this.saveTimer = 0;
        this.saveInterval = 5.0; // Seconds between autosaves
        this.animalSpawnTimer = 0; // Timer for periodic spawning

        // ── Animals & World Pop ─────────────────────
        this.animals = [];      // { mesh, type, state, t, targetVel, targetRot }
        this.environmentMeshData = {
            bushes: [],         // InstancedMesh data
            twigs: []           // Metadata for picking up
        };
        this.twigInst = null;   // Reference to the mesh for updates

        this.campfires = [];    // { mesh, sticks: 0, isLit: false }
        this.isClimbing = false;
        this.climbingTreePos = null;

        // ── Audio System ─────────────────────────────
        this.audioCtx = null;
        this.audioInited = false;
        this.audioSources = {
            river: null,
            fire: null,
            gainRiver: null,
            gainFire: null
        };
        this.footstepTime = 0;

        // Day/Night Cycle
        // Arranca de MAÑANA, no en la oscuridad.
        //
        // Con 0 el ciclo empieza justo en el punto en que el sol esta bajo el
        // horizonte: se entraba a la arena de noche cerrada, sin ver un arbol, y
        // parecia que el juego no habia cargado. Con 45 de 240 el sol esta alto
        // pero no a plomo, que es cuando mejor se ven los relieves y las
        // sombras tienen direccion.
        this.dayCycleTime = 45;
        this.totalCycleDuration = 240; // 4 minutes total (2 min day / 2 min night)
        this.ambientLight = null;
        this.hemiLight = null;

        this.init();

        // El perfil ya se cargo y guardo en el menu (Perfil, en red.js).
    }

    // ─────────────────────────────────────────────
    // PERSISTENCE
    // ─────────────────────────────────────────────
    // El perfil vive en la base de datos (a traves del servidor), no en el
    // localStorage: se guarda cuando se renombra al tributo. Sin conexion con
    // el servidor no se guarda nada, y el juego sigue igual.
    saveData() {
        if (!this.playerName || typeof Perfil === 'undefined' || !Perfil.token()) return;
        Perfil.guardar(this.playerName, this.gender, this.customColors || {}).catch(() => { });
    }

    loadData() { }

    setPlayerName(newName) {
        if (!newName) return;
        this.playerName = newName;
        // 1. Update HUD
        const nameEl = document.getElementById('hud-player-name');
        if (nameEl) nameEl.textContent = this.playerName;

        // 2. Update 3D Name Tag
        if (this.meshParts && this.meshParts.nameTag) {
            const sprite = this.meshParts.nameTag;
            const canvas = document.createElement('canvas');
            canvas.width = 512;
            canvas.height = 128;
            this.drawNameTagCanvas(canvas, this.playerName);

            const oldMap = sprite.material.map;
            sprite.material.map = new THREE.CanvasTexture(canvas);
            if (oldMap) oldMap.dispose();
        }

        // 3. Save
        this.saveData();
    }

    updateHUD() {
        // 1. Survival Bars
        const setBar = (id, val, valId) => {
            const el = document.getElementById(id);
            const ve = document.getElementById(valId);
            if (el) el.style.width = Math.max(0, val) + '%';
            if (ve) ve.textContent = Math.ceil(Math.max(0, val));
        };
        setBar('bar-health', this.health, 'val-health');
        setBar('bar-hydration', this.hydration, 'val-hydration');
        setBar('bar-hunger', this.hunger, 'val-hunger');

        // 2. Inventory Slots
        for (let i = 0; i < this.inventory.length; i++) {
            this.refreshInventorySlot(i);
        }

        // 3. Identity (Sync from JS to HUD just in case)
        const nameEl = document.getElementById('hud-player-name');
        if (nameEl && nameEl.textContent !== this.playerName) {
            nameEl.textContent = this.playerName;
        }
    }

    init() {
        if (typeof THREE === 'undefined') { console.error('Three.js not loaded'); return; }
        this.setupScene();
        if (this.calidad) this.aplicarCalidad(this.calidad.nivel);
        this.setupControls();
        this.createWorld();
        this.createPlayerMesh();
        this.crearBrazosFP();
        this.setupMinimap();
        this.setupStartingInventory();

        // ── Resume audio on first interaction ────────
        const unlock = () => {
            if (this.audioInited) return;
            this.initAudio();
            window.removeEventListener('mousedown', unlock);
            window.removeEventListener('keydown', unlock);
        };
        window.addEventListener('mousedown', unlock);
        window.addEventListener('keydown', unlock);

        this.runCountdown();
        this.loop();
    }

    runCountdown() {
        // En linea no hay cuenta al entrar: la ronda la arranca el servidor
        // cuando hay tributos suficientes (ver red.js, "ronda").
        if (this.red) { this.isCountdownActive = false; return; }
        const screen = document.getElementById('countdown-screen');
        const number = document.getElementById('countdown-number');
        if (!screen || !number) return;

        screen.style.display = 'flex';

        const interval = setInterval(() => {
            this.countdown--;
            number.textContent = this.countdown;

            if (this.countdown <= 0) {
                clearInterval(interval);
                screen.style.display = 'none';
                this.isCountdownActive = false;
                this.showItemMsg("THE GAMES HAVE BEGUN!");
                this.playSound('fire', 1.0); // Cannon sound
            }
        }, 1000);
    }

    // ─────────────────────────────────────────────
    // AUDIO ENGINE (Procedural)
    // ─────────────────────────────────────────────
    // Apagar y prender el sonido. Queda guardado: al que lo apaga no hay que
    // hacerlo apagarlo otra vez en cada partida.
    silenciar(apagar) {
        this.sonidoApagado = apagar === undefined ? !this.sonidoApagado : !!apagar;
        if (this.audioMaster) {
            this.audioMaster.gain.setTargetAtTime(this.sonidoApagado ? 0 : 1, this.audioCtx.currentTime, 0.02);
        }
        try { localStorage.setItem('thearena_sonido', this.sonidoApagado ? 'off' : 'on'); } catch (e) { }
        const b = document.getElementById('btn-sonido');
        if (b) { b.textContent = this.sonidoApagado ? '🔇' : '🔊'; b.classList.toggle('apagado', this.sonidoApagado); }
        if (!this.sonidoApagado) this.showItemMsg('🔊 Sonido');
        else this.showItemMsg('🔇 Silencio');
        return this.sonidoApagado;
    }

    initAudio() {
        if (this.audioInited) return;
        this.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        this.audioInited = true;
        // TODO el sonido pasa por aca: es lo que permite apagarlo con una
        // perilla sola (el boton 🔊 o la tecla M) en vez de tener que tocar
        // cada sonido. Arranca como quedo la ultima vez.
        this.audioMaster = this.audioCtx.createGain();
        this.audioMaster.gain.value = this.sonidoApagado ? 0 : 1;
        this.audioMaster.connect(this.audioCtx.destination);

        // ── Shared Buffers ──
        const bufferSize = this.audioCtx.sampleRate * 2;
        const noiseBuffer = this.audioCtx.createBuffer(1, bufferSize, this.audioCtx.sampleRate);
        const output = noiseBuffer.getChannelData(0);
        for (let i = 0; i < bufferSize; i++) output[i] = Math.random() * 2 - 1;

        // ── Loop: River ──
        this.audioSources.river = this.audioCtx.createBufferSource();
        this.audioSources.river.buffer = noiseBuffer;
        this.audioSources.river.loop = true;
        this.audioSources.gainRiver = this.audioCtx.createGain();
        this.audioSources.gainRiver.gain.value = 0;

        const riverFilter = this.audioCtx.createBiquadFilter();
        riverFilter.type = 'lowpass';
        riverFilter.frequency.value = 400;

        this.audioSources.river.connect(riverFilter);
        riverFilter.connect(this.audioSources.gainRiver);
        this.audioSources.gainRiver.connect(this.audioMaster);
        this.audioSources.river.start();

        // ── Loop: Fire (Rumble/Roar) ──
        this.audioSources.fire = this.audioCtx.createBufferSource();
        this.audioSources.fire.buffer = noiseBuffer;
        this.audioSources.fire.loop = true;
        this.audioSources.gainFire = this.audioCtx.createGain();
        this.audioSources.gainFire.gain.value = 0;

        const fireFilter = this.audioCtx.createBiquadFilter();
        fireFilter.type = 'lowpass';
        fireFilter.frequency.value = 120; // Deep rumble

        this.audioSources.fire.connect(fireFilter);
        fireFilter.connect(this.audioSources.gainFire);
        this.audioSources.gainFire.connect(this.audioMaster);
        this.audioSources.fire.start();

        // ── Sonidos grabados (Google Sound Library, CC BY 4.0, via sonidos.js) ──
        // Si todavia no llegaron, o el navegador no lee .ogg, suena lo sintetizado.
        this.snd = (window.Sonidos && Sonidos.soportado) ? Sonidos : null;
        this.sndCopias = {};
        this.sndLazos = {};
        if (this.snd) {
            this.snd.iniciar(this.audioCtx, this.audioMaster);
            this.snd.cargar(Object.keys(RWS_TOMAS));
            // El rio y el bosque: un bucle armado a mano sobre el tramo parejo
            // (las grabaciones empiezan y terminan en silencio).
            const lazo = (nombre, a, b) => this.snd.cargar([nombre]).then(([buf]) => {
                if (!buf) return null;
                const s = this.audioCtx.createBufferSource(), g = this.audioCtx.createGain();
                s.buffer = buf; s.loop = true; s.loopStart = a; s.loopEnd = Math.min(b, buf.duration - 0.1);
                g.gain.value = 0;
                s.connect(g); g.connect(this.audioMaster);
                s.start(0, a + Math.random() * (s.loopEnd - a));
                return { s, g };
            });
            lazo('water/small_stream_flowing', 1.0, 77.0).then(l => { if (l) this.sndLazos.rio = l; });
            lazo('ambiences/summer_forest', 1.0, 40.0).then(l => { if (l) this.sndLazos.bosque = l; });
        }
    }

    // Toca una toma (sorteada) de una grabacion. false si no esta todavia.
    tocarReal(n, vol = 1, vel = 1) {
        if (!this.snd) return false;
        if (!this.snd.listo(n)) { this.snd.cargar(n); return false; }
        if ((this.sndCopias[n] || 0) >= 5) return true;   // ya suenan bastantes
        const t = RWS_TOMAS[n] || { en: [0], dura: 0 };
        const desde = t.en[(Math.random() * t.en.length) | 0];
        vel *= 0.93 + Math.random() * 0.14;
        const ok = this.snd.tocar(n, { vol: vol * (0.88 + Math.random() * 0.24), vel, desde, dura: t.dura });
        if (ok) {
            this.sndCopias[n] = (this.sndCopias[n] || 0) + 1;
            setTimeout(() => { this.sndCopias[n]--; }, (t.dura || 1.5) * 1000 / vel + 60);
        }
        return ok;
    }

    sonarReal(type, volume) {
        switch (type) {
            case 'step': return this.tocarReal('foley/walk_dirt', volume * 1.6, volume > 0.3 ? 1.1 : 1);
            case 'fire': return this.tocarReal('weapons/howitzer_cannon_fire', volume * 0.8);   // el canonazo
            case 'damage': {
                const ok = this.tocarReal('impacts/body_punch_series', volume * 0.9, 0.8);
                if (ok && Math.random() < 0.6) this.tocarReal('human_voices/death_impact_yell_single', volume * 0.3, 1.1);
                return ok;
            }
            case 'swing': return this.tocarReal('foley/rake_swing_whoosh_close', volume * 0.8, 1.15);
            case 'throw': return this.tocarReal('foley/rake_swing_whoosh_close', volume * 0.8, 0.8);
            case 'bow': return this.tocarReal('foley/swoosh', volume * 0.5, 1.3);   // la flecha que sale (la cuerda es sintetizada)
            case 'hitFlesh': return this.tocarReal('horror/meat_stick_hit', volume);
            case 'hitWood': return this.tocarReal('foley/knife_chop_on_wood', volume * 1.2, 1.1);
            case 'hitGround': return this.tocarReal('foley/tamping_soil', volume * 1.1, 1.1);
        }
        return false;
    }

    playSound(type, volume = 0.5, pos = null) {
        if (!this.audioInited) return;
        if (pos && this.player) {
            // Lo que pasa lejos se oye menos (flechas clavandose, tiros de otros)
            const d = this.player.position.distanceTo(pos);
            volume *= Math.max(0, 1 - d / 45);
            if (volume < 0.02) return;
        }
        // La cuerda del arco no esta grabada en la biblioteca: siempre sintetizada, mas el silbido real
        if (type === 'bow') this.cuerdaArco(volume);
        if (this.sonarReal(type, volume)) return;
        const ctx = this.audioCtx;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        gain.connect(this.audioMaster);

        if (type === 'step') {
            osc.className = 'step';
            osc.type = 'triangle';
            osc.frequency.setValueAtTime(60, ctx.currentTime);
            osc.frequency.exponentialRampToValueAtTime(10, ctx.currentTime + 0.1);
            gain.gain.setValueAtTime(volume * 0.3, ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.1);
            osc.start();
            osc.stop(ctx.currentTime + 0.1);
            osc.connect(gain);
        } else if (type === 'fire') {
            osc.type = 'square';
            osc.frequency.setValueAtTime(400, ctx.currentTime);
            osc.frequency.exponentialRampToValueAtTime(50, ctx.currentTime + 0.2);
            gain.gain.setValueAtTime(volume * 0.4, ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.2);
            osc.start();
            osc.stop(ctx.currentTime + 0.2);
            osc.connect(gain);
        } else if (type === 'damage') {
            osc.type = 'sine';
            osc.frequency.setValueAtTime(100, ctx.currentTime);
            osc.frequency.linearRampToValueAtTime(40, ctx.currentTime + 0.3);
            gain.gain.setValueAtTime(volume * 0.8, ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.3);
            osc.start();
            osc.stop(ctx.currentTime + 0.3);
            osc.connect(gain);
        } else if (type === 'crackle') {
            // Short burst of filtered noise
            const bufSize = ctx.sampleRate * 0.05;
            const buf = ctx.createBuffer(1, bufSize, ctx.sampleRate);
            const data = buf.getChannelData(0);
            for (let i = 0; i < bufSize; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / bufSize);

            const noise = ctx.createBufferSource();
            noise.buffer = buf;
            const filter = ctx.createBiquadFilter();
            filter.type = 'highpass';
            filter.frequency.value = 2000 + Math.random() * 3000;

            const g = ctx.createGain();
            g.gain.setValueAtTime(volume * 0.2, ctx.currentTime);
            g.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.04);

            noise.connect(filter);
            filter.connect(g);
            g.connect(this.audioMaster);
            noise.start();
        } else if (type === 'swing' || type === 'throw' || type === 'hitFlesh' || type === 'hitWood' || type === 'hitGround') {
            // Respaldo sintetizado de los golpes nuevos (mientras no llega la grabacion)
            const largo = type === 'swing' || type === 'throw' ? 0.18 : 0.08;
            const bufSize = Math.floor(ctx.sampleRate * largo);
            const buf = ctx.createBuffer(1, bufSize, ctx.sampleRate);
            const data = buf.getChannelData(0);
            for (let i = 0; i < bufSize; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / bufSize);
            const noise = ctx.createBufferSource();
            noise.buffer = buf;
            const filter = ctx.createBiquadFilter();
            filter.type = type === 'swing' || type === 'throw' ? 'bandpass' : 'lowpass';
            filter.frequency.value = type === 'hitWood' ? 900 : type === 'hitGround' ? 400 : type === 'hitFlesh' ? 600 : 1500;
            const g = ctx.createGain();
            g.gain.value = volume * 0.5;
            noise.connect(filter); filter.connect(g); g.connect(this.audioMaster);
            noise.start();
        }
    }

    // La cuerda del arco: un golpe grave y corto con un zumbido que se apaga
    cuerdaArco(volume) {
        const ctx = this.audioCtx, t = ctx.currentTime;
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.type = 'triangle';
        o.frequency.setValueAtTime(170 + Math.random() * 40, t);
        o.frequency.exponentialRampToValueAtTime(110, t + 0.18);
        g.gain.setValueAtTime(volume * 0.35, t);
        g.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
        o.connect(g); g.connect(this.audioMaster);
        o.start(t); o.stop(t + 0.22);
    }

    updateAudio(dt) {
        if (!this.audioInited) return;

        // ── River Volume ──
        const riverZ = Math.sin(this.player.position.x / 150) * 120 + 350;
        const distToRiver = Math.abs(this.player.position.z - riverZ);
        const riverVol = Math.max(0, 1 - (distToRiver / 100)); // Audible up to 100 units
        const lz = this.sndLazos || {};
        if (lz.rio) {
            // El rio grabado reemplaza al ruido
            lz.rio.g.gain.setTargetAtTime(riverVol * riverVol * 0.6, this.audioCtx.currentTime, 0.3);
            this.audioSources.gainRiver.gain.setTargetAtTime(0, this.audioCtx.currentTime, 0.3);
        } else this.audioSources.gainRiver.gain.setTargetAtTime(riverVol * 0.2, this.audioCtx.currentTime, 0.1);
        // El bosque (pajaros) de fondo; de noche casi no se oye
        if (lz.bosque) lz.bosque.g.gain.setTargetAtTime(this.esNocheSonido ? 0.04 : 0.18, this.audioCtx.currentTime, 2.0);

        // ── Fire Volume (Closest campfire) ──
        let closestFireDist = Infinity;
        for (const cf of this.campfires) {
            if (!cf.isLit) continue;
            const d = this.player.position.distanceTo(cf.mesh.position);
            if (d < closestFireDist) closestFireDist = d;
        }
        const fireVol = Math.max(0, 1 - (closestFireDist / 40));
        this.audioSources.gainFire.gain.setTargetAtTime(fireVol * 0.4, this.audioCtx.currentTime, 0.1);

        // ── Crackle Logic ──
        if (fireVol > 0.1 && Math.random() < 0.03) {
            this.playSound('crackle', fireVol);
        }
    }

    // ─────────────────────────────────────────────
    // SCENE
    // ─────────────────────────────────────────────
    setupScene() {
        this.scene = new THREE.Scene();
        // El cielo ya no es un color plano: es un domo con degradado del
        // horizonte al cenit. Un color plano no tiene horizonte, y sin horizonte
        // el mundo no tiene profundidad -- el fondo se lee como una pared.
        // Cuesta un triangulo grande y nada mas: no tiene luces ni sombras.
        this.skyColors = {
            cenit: new THREE.Color(0x2b6cb8),
            horizonte: new THREE.Color(0xbcd8ee),
        };
        const skyGeo = new THREE.SphereGeometry(1400, 24, 14);
        // De dia el domo muestra una FOTO real del cielo (realismo.js, Poly Haven)
        // en vez del degradado; de noche se apaga la foto y vuelve el degradado
        // con la luna y las estrellas. foto = 0 mientras no cargo (o sin red):
        // queda el degradado de siempre.
        this.cieloFoto = {
            mapa: { value: null }, fuerza: { value: 0 },
            tinte: { value: new THREE.Color(1, 1, 1) },
        };
        const skyMat = new THREE.ShaderMaterial({
            side: THREE.BackSide,
            depthWrite: false,
            fog: false,
            uniforms: {
                cenit: { value: this.skyColors.cenit },
                horizonte: { value: this.skyColors.horizonte },
                fotoCielo: this.cieloFoto.mapa,
                fuerzaFoto: this.cieloFoto.fuerza,
                tinteFoto: this.cieloFoto.tinte,
            },
            vertexShader: `
                varying vec3 direccion;
                void main() {
                    vec4 p = modelMatrix * vec4(position, 1.0);
                    direccion = normalize(position);
                    gl_Position = projectionMatrix * viewMatrix * p;
                }`,
            fragmentShader: `
                uniform vec3 cenit;
                uniform vec3 horizonte;
                uniform sampler2D fotoCielo;
                uniform float fuerzaFoto;
                uniform vec3 tinteFoto;
                varying vec3 direccion;
                void main() {
                    vec3 d = normalize(direccion);
                    // pow() concentra el degradado cerca del horizonte, que es
                    // como se ve un cielo de verdad: arriba cambia poco.
                    float t = pow(clamp(d.y, 0.0, 1.0), 0.42);
                    vec3 col = mix(horizonte, cenit, t);
                    if (fuerzaFoto > 0.001) {
                        // Debajo del horizonte la foto tiene suelo: se repite la
                        // fila del horizonte. Y cerca del horizonte se funde con el
                        // color de la niebla, asi el terreno lejano no se recorta.
                        vec3 dd = normalize(vec3(d.x, max(d.y, 0.02), d.z));
                        vec2 uv = vec2(atan(dd.z, dd.x) * 0.15915494 + 0.5, asin(dd.y) * 0.31830989 + 0.5);
                        vec3 foto = texture2D(fotoCielo, uv).rgb * tinteFoto;
                        foto = mix(horizonte, foto, smoothstep(0.0, 0.16, d.y));
                        col = mix(col, foto, fuerzaFoto);
                    }
                    // El color es lineal, como el de la niebla: pasa por el mismo
                    // tono filmico y la misma conversion de pantalla que el resto,
                    // asi el horizonte y la niebla del terreno son el mismo color.
                    gl_FragColor = vec4(col, 1.0);
                    #include <tonemapping_fragment>
                    #include <colorspace_fragment>
                }`,
        });
        this.skyDome = new THREE.Mesh(skyGeo, skyMat);
        this.skyDome.frustumCulled = false;
        this.scene.add(this.skyDome);
        this.scene.fog = new THREE.FogExp2(0xbcd8ee, 0.0032);

        this.camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, 2000);
        this.scene.add(this.camera); // required so camera children (held weapon) render

        // Calidad de imagen. Antes: sin antialias y a 1 pixel por pixel CSS, o
        // sea que en una pantalla Retina se dibujaba a la mitad de resolucion y
        // se estiraba (todo borroso, bordes serruchados). Ahora se dibuja a la
        // resolucion de la pantalla, con antialias, y medirCalidad() la baja
        // sola si la maquina no llega a 50 cuadros por segundo.
        this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
        this.renderer.setSize(window.innerWidth, window.innerHeight);
        this.renderer.outputColorSpace = THREE.SRGBColorSpace;
        // Tres niveles de calidad; "auto" arranca en media y se mueve solo
        // midiendo los cuadros por segundo. La G los recorre a mano.
        const dprMax = Math.min(2, window.devicePixelRatio || 1);
        this.calidad = {
            niveles: [
                { nombre: 'Baja', dpr: Math.min(dprMax, 0.8), sombras: false },
                { nombre: 'Media', dpr: Math.min(dprMax, 1), sombras: true, mapa: 1024 },
                { nombre: 'Alta', dpr: dprMax, sombras: true, mapa: 2048 },
            ],
            nivel: 1, auto: true, cuadros: 0, desde: performance.now(), subidas: 0,
        };
        try {
            const elegida = localStorage.getItem('thearena_calidad');
            if (elegida !== null && elegida !== 'auto') { this.calidad.auto = false; this.calidad.nivel = Math.max(0, Math.min(2, +elegida)); }
        } catch (e) { }
        // En celulares y compus flojas (Realismo.liviano) "auto" arranca en Baja:
        // sin sombras y con menos pixeles. Si la maquina llega, medirCalidad la sube.
        if (this.calidad.auto && window.Realismo && window.Realismo.liviano) this.calidad.nivel = 0;
        this.renderer.setPixelRatio(this.calidad.niveles[this.calidad.nivel].dpr);
        this.renderer.shadowMap.enabled = true;
        // Sombras suaves en vez de las mas duras que hay. BasicShadowMap dibuja
        // el borde de un solo salto: dentado, y delata que es un mapa. PCFSoft
        // promedia unas muestras alrededor y el borde se difumina, que es lo que
        // hace una sombra de verdad. Se puede pagar ahora: el recuadro de sombra
        // pasa de cubrir 600x600 unidades a 140x140.
        this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

        // Tono filmico. Sin esto, todo lo que pasa de blanco se recorta de golpe
        // y los colores salen planos, de dibujo. ACES es la curva que usa el
        // cine: comprime las luces altas en vez de cortarlas, asi el sol puede
        // ser brillante sin quemar la escena, y las sombras conservan color.
        this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
        this.renderer.toneMappingExposure = 1.15;

        const container = document.getElementById('gameContainer') || document.body;
        container.appendChild(this.renderer.domElement);

        // Cielo de foto real (realismo.js). Se pide como fondo solo para quedarse
        // con la textura: el fondo lo sigue dibujando el domo, que es el que sabe
        // de dia y de noche. Los reflejos los sigue sacando la camara cubica de
        // abajo, que fotografia el domo -- asi el metal refleja la foto de dia y
        // el cielo oscuro de noche. Sin red, todo queda como antes.
        if (window.Realismo) {
            window.Realismo.iniciar(THREE, this.renderer, this.scene, { cielo: 'dia', fondo: true }).then(() => {
                const tex = this.scene.background;
                this.scene.background = null;
                if (tex && tex.isTexture) {
                    this.cieloFoto.mapa.value = tex;
                    this.envAcum = 99;   // que el reflejo tome la foto enseguida
                }
            });
        }

        // Un entorno para que los metales tengan QUE reflejar.
        //
        // Un material metalico casi no tiene color propio: lo que se ve en el es
        // el reflejo de lo que lo rodea. Sin entorno no hay reflejo, y el metal
        // sale NEGRO -- por eso la cornucopia y las armas eran manchas oscuras
        // con forma. Se fotografia el domo del cielo en un cubo chico y se usa
        // como entorno de toda la escena.
        //
        // 64 pixeles por cara alcanza de sobra: es un reflejo difuso sobre
        // superficies curvas, no un espejo, y ocupa nada de memoria.
        this.cubeRT = new THREE.WebGLCubeRenderTarget(64);
        this.cubeCam = new THREE.CubeCamera(1, 2000, this.cubeRT);
        this.scene.add(this.cubeCam);
        this.envAcum = 99;   // fuerza la primera captura enseguida

        // Lighting
        // Menos luz ambiente (era 0.6). La ambiente ilumina todo por igual desde
        // todas partes: mucha ambiente aplana el relieve y borra las sombras
        // propias. Bajandola, el sol y la hemisferica hacen el volumen.
        this.ambientLight = new THREE.AmbientLight(0xffffff, 0.32);
        this.scene.add(this.ambientLight);

        // Hemisferica: cielo arriba, rebote de la tierra abajo. Es la que da el
        // relleno azulado en las zonas de sombra, que es lo que se ve afuera.
        this.hemiLight = new THREE.HemisphereLight(0xbcd8ee, 0x4a5a2a, 0.75);
        this.scene.add(this.hemiLight);

        this.sun = new THREE.DirectionalLight(0xffffff, 1.5);
        this.sun.position.set(100, 200, 100);
        this.sun.castShadow = true;
        // La sombra cubre un cuadrado CHICO alrededor del jugador, no la arena
        // entera. Antes eran 600x600 unidades sobre un mapa de 1024 pixeles: cada
        // pixel de sombra cubria 58 cm, asi que las sombras salian dentadas Y
        // costaban carisimo, porque para calcularlas hay que volver a dibujar
        // todo lo que entra en ese cuadrado, en cada cuadro.
        //
        // Con 140x140 cada pixel cubre 14 cm -- cuatro veces mas nitido -- y en
        // el recuadro entra una fraccion de los arboles. Lo que queda afuera no
        // proyecta sombra, y a esa distancia no se nota: la niebla ya se lo come.
        const S = 70;
        this.sun.shadow.camera.left = -S;
        this.sun.shadow.camera.right = S;
        this.sun.shadow.camera.top = S;
        this.sun.shadow.camera.bottom = -S;
        this.sun.shadow.camera.near = 1;
        this.sun.shadow.camera.far = 600;
        // 2048 y no 1024: con el recuadro de 140 m cada pixel de sombra cubre
        // 7 cm en vez de 14, y el borde de las hojas deja de verse en escalones.
        this.sun.shadow.mapSize.set(1024, 1024);
        // Sin esto aparecen rayas en las superficies planas al achicar el area.
        this.sun.shadow.bias = -0.0008;
        this.sun.shadow.normalBias = 0.02;
        this.scene.add(this.sun);

        window.addEventListener('resize', () => {
            this.camera.aspect = window.innerWidth / window.innerHeight;
            this.camera.updateProjectionMatrix();
            this.renderer.setSize(window.innerWidth, window.innerHeight);
        });
    }

    // ─────────────────────────────────────────────
    // CONTROLS
    // ─────────────────────────────────────────────
    setupControls() {
        document.addEventListener('keydown', (e) => {
            const key = e.key.toLowerCase();

            // Double-tap W → sprint
            if (key === 'w') {
                const now = performance.now();
                if (now - this.lastWTap < this.doubleTapWindow) {
                    this.isSprinting = true;
                }
                this.lastWTap = now;
            }

            this.keys[key] = true;
            if (e.key === 'Escape') this.simulationRunning = !this.simulationRunning;

            if (key === 'g') this.ciclarCalidad();
            if (key === 'm') this.silenciar();

            // Toggle camera with P
            if (key === 'p') {
                this.cameraMode = this.cameraMode === 'first' ? 'third' : 'first';
                const badge = document.getElementById('camBadge');
                if (badge) badge.textContent = '📷 ' + (this.cameraMode === 'first' ? 'FIRST PERSON' : 'THIRD PERSON');
                if (this.playerMesh) this.playerMesh.visible = (this.cameraMode === 'third');
                this.equipWeapon(this.activeSlot); // reattach weapon to correct parent
            }
        });
        document.addEventListener('keyup', (e) => {
            const key = e.key.toLowerCase();
            this.keys[key] = false;
            if (key === 'w') this.isSprinting = false;
        });
        document.addEventListener('keydown', (e) => {
            // Slot select 1-7
            if (['1', '2', '3', '4', '5', '6', '7'].includes(e.key)) {
                const idx = parseInt(e.key) - 1;
                this.activeSlot = idx;
                document.querySelectorAll('.inv-slot').forEach((s, i) => s.classList.toggle('active', i === idx));
                this.equipWeapon(idx);
            }
            // Pickup or Climb
            if (e.key.toLowerCase() === 'e') {
                if (this.tryClimb()) return;
                this.tryPickup();
                this.tryPickupTwig();
            }
            // Drop active weapon
            if (e.key.toLowerCase() === 'q') this.dropWeapon();
        }, { capture: false });
        document.addEventListener('mousemove', (e) => {
            if (!this.simulationRunning) return;
            this.mouse.x = e.movementX * 0.002;
            this.mouse.y = e.movementY * 0.002;
        });
        // Scroll wheel → cycle inventory slots
        document.addEventListener('wheel', (e) => {
            if (!this.simulationRunning) return;
            const slots = this.inventory.length;
            this.activeSlot = (this.activeSlot + (e.deltaY > 0 ? 1 : -1) + slots) % slots;
            document.querySelectorAll('.inv-slot').forEach((s, i) =>
                s.classList.toggle('active', i === this.activeSlot));
            this.equipWeapon(this.activeSlot);
        }, { passive: true });

        // ── Non-combat item types ──────────────────────────────────────
        const NON_COMBAT = ['Bottle', 'Lighter', 'Rama'];

        // ── Combat: LMB = charge, release = fire ─────
        this.renderer.domElement.addEventListener('mousedown', (e) => {
            if (this._isDead) return;
            // Con el mundo quieto no se dispara ni se toma agua: la flecha
            // quedaria colgada en el aire (nada se actualiza hasta la ronda).
            if (this.isCountdownActive || this.mundoCongelado()) return;
            const activeItem = this.inventory[this.activeSlot];
            const activeType = activeItem ? activeItem.type : null;

            if (e.button === 0) { // left — start charging (weapons only)
                if (activeType === 'Bottle') {
                    this.startDrinking();       // canteen: drink animation
                } else if (activeType === 'Muslo' || activeType === 'Costilla') {
                    this.useFood();             // eat food
                } else if (activeItem && !NON_COMBAT.includes(activeType)) {
                    this.isCharging = true;
                    this.chargeStart = performance.now();
                }
            } else if (e.button === 2) { // right
                if (activeType === 'Bottle') {
                    // Extinguish fire if bottle is full
                    const cf = this.findNearbyCampfire(this.player.position.x, this.player.position.z, 3.0);
                    if (cf && cf.isLit && this.bottleWater >= 100) {
                        this.bottleWater = 0;
                        this.updateBottleHUD();
                        this.extinguishCampfire(cf);
                    } else {
                        this.useBottle();          // fill or drink
                    }
                } else if (activeType === 'Rama') {
                    this.useRama();            // place stick
                } else if (activeType === 'Lighter') {
                    this.useLighter();         // light fire
                } else if (activeType === 'Muslo' || activeType === 'Costilla') {
                    this.tryCookFood();        // cook meat near fire
                } else if (activeItem && !NON_COMBAT.includes(activeType)) {
                    this.setAiming(true);      // weapons: zoom in
                }
            }
        });

        this.renderer.domElement.addEventListener('mouseup', (e) => {
            if (this.isCountdownActive || this.mundoCongelado()) return;
            const activeItem = this.inventory[this.activeSlot];
            const activeType = activeItem ? activeItem.type : null;

            if (e.button === 0 && this.isCharging) {
                this.isCharging = false;
                this.fireWeapon();
                // Sound removed as per user request
            }
            if (e.button === 2 && activeType && !NON_COMBAT.includes(activeType)) {
                this.setAiming(false);
            }
        });

        // Block RMB context menu
        this.renderer.domElement.addEventListener('contextmenu', e => e.preventDefault());

        // Click to lock pointer (keep existing behavior)
        this.renderer.domElement.addEventListener('click', () => this.renderer.domElement.requestPointerLock());
    }

    extinguishCampfire(cf) {
        if (!cf || !cf.isLit) return;
        cf.isLit = false;
        cf.duration = 0;
        if (cf.fireGroup) {
            cf.mesh.remove(cf.fireGroup);
            cf.fireGroup = null;
        }

        // Leave ASHES
        if (!cf.ashMesh) {
            const ashGeo = new THREE.CircleGeometry(0.5, 12);
            const ashMat = new THREE.MeshStandardMaterial({ color: 0x222222, roughness: 1.0 });
            const ash = new THREE.Mesh(ashGeo, ashMat);
            ash.rotation.x = -Math.PI / 2;
            ash.position.y = 0.01;
            cf.mesh.add(ash);
            cf.ashMesh = ash;
        }
        this.showItemMsg('🔥 Fogata apagada');
    }

    // ─────────────────────────────────────────────
    // SURVIVAL SYSTEM
    // ─────────────────────────────────────────────
    updateSurvival(dt) {
        this.survivalTimer += dt;
        if (this.survivalTimer < 1) return; // update once per second
        this.survivalTimer = 0;
        const vidaAntes = this.health;

        // Drain rates per second
        this.hydration = Math.max(0, this.hydration - 0.4);
        this.hunger = Math.max(0, this.hunger - 0.25);

        // ── Damage: if Hydration OR Hunger ≤ 10 → Drain Health ────────
        let isDraining = false;
        if (this.hydration <= 10 || this.hunger <= 10) {
            this.health = Math.max(0, this.health - 5);
            this.triggerDamageFlash();
            this.playSound('damage', 0.6);
            isDraining = true;
        }

        // ── Health regen: if Hydration OR Hunger ≥ 50 (and not draining) ─
        if (!isDraining && (this.hydration >= 50 || this.hunger >= 50)) {
            this.health = Math.min(100, this.health + 2);
        }

        // ── Drowning: if head submerged for > 15s ───────────
        const riverZ = Math.sin(this.player.position.x / 150) * 120 + 350;
        const distToRiver = Math.abs(this.player.position.z - riverZ);
        const isSubmerged = distToRiver < 35 && this.player.position.y < 0.05;

        if (isSubmerged) {
            this.underwaterTimer++;
            if (this.underwaterTimer > 15) {
                this.health = Math.max(0, this.health - 15);
                this.triggerDamageFlash();
                this.playSound('damage', 0.8);
                this.showItemMsg("⚠️ ¡TE ESTÁS AHOGANDO!");
            }
        } else {
            this.underwaterTimer = 0;
        }

        // En linea la vida la lleva el servidor: el hambre o el ahogo se le
        // avisan y el devuelve la vida nueva. Si cada navegador se bajara la
        // vida por su cuenta, el servidor y la pantalla no coincidirian nunca.
        if (this.red) {
            const perdida = vidaAntes - this.health;
            this.health = vidaAntes;
            if (perdida > 0 && !this.red.mirando) this.red.herida(perdida);
            this.updateHUD();
            return;
        }

        this.updateHUD();

        if (this.health <= 0) {
            this.triggerDeath();
        }
    }

    triggerDeath() {
        if (this._isDead) return;
        this._isDead = true;
        this.simulationRunning = false;
        this.playSound('fire', 1.0); // Death cannon sound

        const screen = document.getElementById('death-screen');
        if (screen) {
            screen.style.display = 'flex';
            // Force reflow
            void screen.offsetWidth;
            screen.classList.add('active');
        }

        // Unlock cursor
        document.exitPointerLock();
    }

    // ─────────────────────────────────────────────
    // DAMAGE FLASH
    // ─────────────────────────────────────────────
    triggerDamageFlash() {
        const el = document.getElementById('damage-flash');
        if (!el) return;
        // Remove + re-add active class to retrigger if already flashing
        el.classList.remove('active');
        // Force reflow so the transition resets
        void el.offsetWidth;
        el.classList.add('active');
        // After a short delay, remove active → CSS transition fades it out
        clearTimeout(this._flashTimer);
        this._flashTimer = setTimeout(() => el.classList.remove('active'), 80);
    }

    // ─────────────────────────────────────────────
    // PICKUP
    // ─────────────────────────────────────────────
    tryPickup() {
        const REACH = 4.0;
        let best = null, bestDistSq = REACH * REACH;
        for (const item of this.weaponItems) {
            const dx = this.player.position.x - item.x;
            const dz = this.player.position.z - item.z;
            const d2 = dx * dx + dz * dz;
            if (d2 < bestDistSq) { bestDistSq = d2; best = item; }
        }
        if (!best) return;

        const pickedSlot = this.addToInventory(best.type, best.icon);
        // No separate slot for arrows — Bow includes arrows

        this.scene.remove(best.mesh);
        this.weaponItems.splice(this.weaponItems.indexOf(best), 1);

        if (pickedSlot === this.activeSlot) this.equipWeapon(this.activeSlot);
    }

    spawnLoot(type, icon, x, z, count = 1) {
        for (let i = 0; i < count; i++) {
            // Jitter position so they don't overlap perfectly
            const ox = (Math.random() - 0.5) * 1.5;
            const oz = (Math.random() - 0.5) * 1.5;
            const lx = x + ox, lz = z + oz;

            // Use the crate/box visual for now, or a simple colored box
            const mat = new THREE.MeshStandardMaterial({ color: 0x8b4513, roughness: 1 });
            const geo = new THREE.BoxGeometry(0.4, 0.4, 0.4);
            const mesh = new THREE.Mesh(geo, mat);
            // la carne de verdad tirada en el pasto (cruda): un grupo para poder vestirla
            const g = new THREE.Group();
            g.add(mesh);
            g.position.set(lx, alturaTerreno(lx, lz) + 0.2, lz);
            g.rotation.y = Math.random() * Math.PI;
            this.scene.add(g);
            if (window.ArenaReal) this.vestir(g, type === 'Muslo' ? 'muslo' : 'costilla', {
                eje: 'max', tam: type === 'Muslo' ? 0.28 : 0.34, base: true,
                despues: (grupo, env) => env.traverse(o => {
                    if (!o.isMesh) return;
                    o.material = o.material.clone();
                    o.material.color = new THREE.Color(1.25, 0.62, 0.6);
                }),
            });

            this.weaponItems.push({ type, icon, x: lx, z: lz, mesh: g });
        }
    }

    // El cajon de armas: el de madera de Poly Haven, del tamaño del de tablas.
    vestirCajon(wg) {
        if (!window.ArenaReal) return;
        // un poco mas largo que el de tablas: el de verdad es bajo (un baul), y asi abulta lo mismo
        this.vestir(wg, 'cajon', { eje: 'x', ejeModelo: 'max', tam: 1.3, base: true, sombra: true });
    }

    addToInventory(type, icon, count = 1, extraData = {}) {
        const STACK_LIMIT = 10;
        const isStackable = ['Rama', 'Muslo', 'Costilla'].includes(type);

        // 1. Try to find existing stack if stackable
        if (isStackable) {
            for (let i = 0; i < this.inventory.length; i++) {
                let item = this.inventory[i];
                // Check type and extra data consistency (like isCooked)
                const sameType = item && item.type === type;
                let sameState = true;
                if (extraData.iCooked !== undefined && item && item.isCooked !== extraData.isCooked) sameState = false;

                if (sameType && sameState && item.count < STACK_LIMIT) {
                    const toAdd = Math.min(count, STACK_LIMIT - item.count);
                    item.count += toAdd;
                    count -= toAdd;
                    this.refreshInventorySlot(i);
                    if (count <= 0) return i;
                }
            }
        }

        // 2. Find empty slot for remainders or non-stackables
        while (count > 0) {
            let slot = this.inventory.indexOf(null);
            if (slot === -1) {
                // If inventory is full, overwrite the current active slot (existing behavior)
                slot = this.activeSlot;
            }

            const toAdd = isStackable ? Math.min(count, STACK_LIMIT) : 1;
            this.inventory[slot] = { type, icon, count: toAdd, ...extraData };
            count -= isStackable ? toAdd : 1;
            this.refreshInventorySlot(slot);

            if (!isStackable || count <= 0) return slot;
        }
        return this.activeSlot;
    }

    refreshInventorySlot(slotIdx) {
        const item = this.inventory[slotIdx];
        const slotEl = document.getElementById('inv-' + slotIdx);
        if (!slotEl) return;

        const iconEl = slotEl.querySelector('.inv-slot-icon');
        const nameEl = slotEl.querySelector('.inv-slot-name');

        if (!item) {
            iconEl.textContent = '⬜';
            nameEl.textContent = 'Empty';
        } else {
            iconEl.textContent = item.icon;

            if (item.type === 'Bottle') {
                const pct = Math.round(this.bottleWater);
                iconEl.textContent = this.bottleWater <= 0 ? '🫙' : '🧴';
                nameEl.textContent = `Cantimplora ${pct}%`;
            } else {
                const countStr = (item.count && item.count > 1) ? ` x${item.count}` : "";
                nameEl.textContent = item.type + countStr;
            }
        }
    }

    checkNearWeapon() {
        const REACH = 4.0;
        const hint = document.getElementById('pickup-hint');
        for (const item of this.weaponItems) {
            const dx = this.player.position.x - item.x;
            const dz = this.player.position.z - item.z;
            if (dx * dx + dz * dz < REACH * REACH) {
                if (hint) { hint.style.display = 'block'; hint.textContent = `[E] Open crate: ${item.type}`; }
                return;
            }
        }
        if (hint) hint.style.display = 'none';

        // Also check for twigs
        const twigHint = this.getNearestTwig();
        if (twigHint && twigHint.distSq < 4.0 * 4.0) {
            if (hint) {
                hint.style.display = 'block';
                hint.textContent = `[E] Recoger rama`;
            }
            return;
        }

        // ── Climbing Check ────────────────────────
        const nearby = this.getNearbyObjects(this.player.position.x, this.player.position.z);
        for (const obj of nearby) {
            if (obj.type === 'tree') {
                const dx = this.player.position.x - obj.x;
                const dz = this.player.position.z - obj.z;
                if (dx * dx + dz * dz < 1.6 * 1.6) {
                    if (hint) {
                        hint.style.display = 'block';
                        hint.textContent = this.isClimbing ? '[E] Bajar del árbol' : '[E] Escalar árbol';
                    }
                    return;
                }
            }
        }
    }

    tryPickupTwig() {
        const result = this.getNearestTwig();
        if (result && result.distSq < 4.0 * 4.0) {
            const { twig, index } = result;
            // "Remove" by scaling to zero
            const dummy = new THREE.Object3D();
            dummy.scale.set(0, 0, 0);
            dummy.updateMatrix();
            twig.mesh.setMatrixAt(twig.indice, dummy.matrix);
            twig.mesh.instanceMatrix.needsUpdate = true;
            // y la rama de verdad que la tapa (mismo orden en su parcela)
            for (const r of twig.mesh.userData.reales || []) {
                r.setMatrixAt(twig.indice, dummy.matrix);
                r.instanceMatrix.needsUpdate = true;
            }

            // Mark as collected in metadata
            twig.collected = true;

            this.addToInventory('Rama', '🌳', 1);
            if (this.inventory[this.activeSlot] && this.inventory[this.activeSlot].type === 'Rama') {
                this.equipWeapon(this.activeSlot);
            }
        }
    }

    tryClimb() {
        if (this.isClimbing) {
            this.exitClimb();
            return true;
        }

        const nearby = this.getNearbyObjects(this.player.position.x, this.player.position.z);
        for (const obj of nearby) {
            if (obj.type === 'tree') {
                const dx = this.player.position.x - obj.x;
                const dz = this.player.position.z - obj.z;
                if (dx * dx + dz * dz < 2.0 * 2.0) {
                    this.isClimbing = true;
                    this.climbingTreePos = { x: obj.x, z: obj.z, r: obj.r, h: obj.h, isPine: obj.isPine, base: obj.base || 0 };

                    // Static attachment: Snap player to tree trunk surface
                    const angle = Math.atan2(dz, dx);
                    const snapDist = 0.85;
                    this.player.position.x = obj.x + Math.cos(angle) * snapDist;
                    this.player.position.z = obj.z + Math.sin(angle) * snapDist;
                    this.player.position.y += 0.8;

                    this.player.isOnGround = false;
                    this.player.verticalVelocity = 0;
                    this.showItemMsg('🪜 Trepando árbol (W/S para subir/bajar)');
                    return true;
                }
            }
        }
        return false;
    }

    exitClimb() {
        if (!this.isClimbing) return;

        // Push the player away from the trunk so they don't get stuck in collision
        if (this.climbingTreePos) {
            const dx = this.player.position.x - this.climbingTreePos.x;
            const dz = this.player.position.z - this.climbingTreePos.z;
            const angle = Math.atan2(dz, dx);
            const pR = 0.4;
            const pushDist = (this.climbingTreePos.r || 0.8) + pR + 0.35; // increased push for safety
            this.player.position.x = this.climbingTreePos.x + Math.cos(angle) * pushDist;
            this.player.position.z = this.climbingTreePos.z + Math.sin(angle) * pushDist;
        }

        this.isClimbing = false;
        this.climbingTreePos = null;
        this.showItemMsg('🪜 Bajaste del árbol');
    }

    getNearestTwig() {
        if (!this.twigInst || this.environmentMeshData.twigs.length === 0) return null;
        let best = null, bestDistSq = Infinity;
        for (let i = 0; i < this.environmentMeshData.twigs.length; i++) {
            const t = this.environmentMeshData.twigs[i];
            if (t.collected) continue;
            const dx = this.player.position.x - t.x;
            const dz = this.player.position.z - t.z;
            const d2 = dx * dx + dz * dz;
            if (d2 < bestDistSq) {
                bestDistSq = d2;
                best = { twig: t, index: i, distSq: d2 };
            }
        }
        return best;
    }

    // ─────────────────────────────────────────────
    // DROP WEAPON
    // ─────────────────────────────────────────────
    dropWeapon() {
        const item = this.inventory[this.activeSlot];
        if (!item) return; // nothing in hand

        // ── 1. Clear the inventory slot ──────────────
        this.inventory[this.activeSlot] = null;
        this.refreshInventorySlot(this.activeSlot);

        // ── 2. Detach held weapon mesh ───────────────
        if (this.heldWeaponMesh) {
            if (this.heldWeaponMesh.parent) this.heldWeaponMesh.parent.remove(this.heldWeaponMesh);
            this.heldWeaponMesh = null;
        }

        // ── 3. Compute drop position ─────────────────
        // Drop 1.5 units in front of the player (camera facing direction), at ground level
        const dropDist = 1.5;
        const px = this.player.position.x - Math.sin(this.player.rotationY) * dropDist;
        const pz = this.player.position.z - Math.cos(this.player.rotationY) * dropDist;

        // ── 4. Build a crate mesh (same style as Cornucopia crates) ──
        const mr = this.materialesReales();   // tablas, listones y herrajes de foto
        const crateMat = mr ? mr.madera : new THREE.MeshStandardMaterial({ color: 0x7a5c2e, roughness: 0.9 });
        const crateEdge = mr ? mr.maderaOscura : new THREE.MeshStandardMaterial({ color: 0x4a3010, roughness: 0.95 });
        const crateIron = mr ? mr.herraje : new THREE.MeshStandardMaterial({ color: 0x888888, metalness: 0.6, roughness: 0.4 });

        const wg = new THREE.Group();

        // Main box
        const box = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.75, 0.75), crateMat);
        box.position.y = 0.375; wg.add(box);

        // Horizontal plank lines front/back
        for (let i = 0; i < 2; i++) {
            const plank = new THREE.Mesh(new THREE.BoxGeometry(1.02, 0.05, 0.02), crateEdge);
            plank.position.set(0, 0.22 + i * 0.3, 0.375); wg.add(plank);
            const pb = plank.clone(); pb.position.z = -0.375; wg.add(pb);
        }

        // Vertical corner strips
        for (const xs of [-0.48, 0.48]) {
            const vert = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.77, 0.77), crateEdge);
            vert.position.set(xs, 0.375, 0); wg.add(vert);
        }

        // Iron corner brackets
        for (const xs of [-0.45, 0.45]) for (const zs of [-0.33, 0.33]) {
            const brkt = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.04, 0.04), crateIron);
            brkt.position.set(xs, 0.72, zs); wg.add(brkt);
        }

        // Lid
        const lid = new THREE.Mesh(new THREE.BoxGeometry(1.04, 0.08, 0.79), crateEdge);
        lid.position.y = 0.79; wg.add(lid);

        // Place the crate at ground level, slightly rotated to feel natural
        wg.position.set(px, alturaTerreno(px, pz), pz);
        wg.rotation.y = this.player.rotationY + (Math.random() - 0.5) * 0.6;
        if (mr) this.fundirConTexturas(wg);
        wg.traverse(c => { if (c.isMesh) { c.castShadow = true; c.receiveShadow = true; } });
        this.scene.add(wg);
        this.vestirCajon(wg);

        // ── 5. Register as a pickupable item ─────────
        this.weaponItems.push({ mesh: wg, x: px, z: pz, type: item.type, icon: item.icon });
    }

    // ─────────────────────────────────────────────
    // DRINK ANIMATION
    // ─────────────────────────────────────────────
    startDrinking() {
        // Only if bottle is active, has water, and not already animating
        const item = this.inventory[this.activeSlot];
        if (!item || item.type !== 'Bottle') return;
        if (this.drinkAnim.phase !== 'idle') return;
        if (this.bottleWater <= 0) {
            this.showItemMsg('🧴 La cantimplora está vacía — buscá un río (clic derecho)');
            return;
        }
        if (!this.heldWeaponMesh) return;

        // Save resting transform so we can smoothly return
        this.drinkAnim.restPos = this.heldWeaponMesh.position.clone();
        this.drinkAnim.restRot = this.heldWeaponMesh.rotation.clone();
        this.drinkAnim.restScale = this.heldWeaponMesh.scale.x;
        this.drinkAnim.t = 0;
        this.drinkAnim.phase = 'raising';
    }

    updateDrinkAnim(dt) {
        const da = this.drinkAnim;
        if (da.phase === 'idle') return;
        const wm = this.heldWeaponMesh;
        if (!wm) { da.phase = 'idle'; return; }

        // Speed constants (seconds per phase)
        const RAISE_DUR = 0.55;  // time to bring bottle to mouth
        const HOLD_DUR = 0.30;  // time held at mouth (drinking)
        const LOWER_DUR = 0.45;  // time to return

        // Target transform (bottle raised to mouth)
        // In first-person: move up + toward center, tilt backward
        const isFirst = this.cameraMode === 'first';

        if (da.phase === 'raising') {
            da.t = Math.min(1, da.t + dt / RAISE_DUR);
            const ease = da.t * da.t * (3 - 2 * da.t); // smoothstep

            if (isFirst) {
                // Raise toward mouth: move up+left, tilt can toward face
                wm.position.set(
                    da.restPos.x + ease * (-0.04),
                    da.restPos.y + ease * 0.18,
                    da.restPos.z + ease * 0.10
                );
                wm.rotation.set(
                    da.restRot.x + ease * (-1.1),  // tilt can mouth toward face
                    da.restRot.y + ease * 0.15,
                    da.restRot.z + ease * 0.2
                );
            } else {
                // Third-person: arm raises up
                wm.position.set(
                    da.restPos.x,
                    da.restPos.y + ease * 0.25,
                    da.restPos.z
                );
                wm.rotation.set(
                    da.restRot.x + ease * (-1.0),
                    da.restRot.y,
                    da.restRot.z
                );
            }

            if (da.t >= 1) {
                da.t = 0;
                da.phase = 'drinking';
            }

        } else if (da.phase === 'drinking') {
            da.t = Math.min(1, da.t + dt / HOLD_DUR);

            // Subtle tip wobble (drinking glug)
            const wobble = Math.sin(da.t * Math.PI * 4) * 0.06;
            if (isFirst) {
                wm.rotation.x = da.restRot.x - 1.1 + wobble;
            } else {
                wm.rotation.x = da.restRot.x - 1.0 + wobble;
            }

            if (da.t >= 1) {
                // ── Apply effect ──────────────────────────
                const sip = Math.min(30, this.bottleWater);
                this.bottleWater = Math.max(0, this.bottleWater - 30);
                this.hydration = Math.min(100, this.hydration + sip);
                this.updateBottleHUD();

                // Immediately refresh HUD bars
                const barEl = document.getElementById('bar-hydration');
                const valEl = document.getElementById('val-hydration');
                if (barEl) barEl.style.width = this.hydration + '%';
                if (valEl) valEl.textContent = Math.ceil(this.hydration);

                this.showItemMsg(`🧴 +${Math.round(sip)} hidratación · ${Math.round(this.bottleWater)}% restante`);

                da.t = 0;
                da.phase = 'lowering';
            }

        } else if (da.phase === 'lowering') {
            da.t = Math.min(1, da.t + dt / LOWER_DUR);
            const ease = 1 - (1 - da.t) * (1 - da.t); // ease-out

            if (isFirst) {
                wm.position.set(
                    da.restPos.x + (1 - ease) * (-0.04),
                    da.restPos.y + (1 - ease) * 0.18,
                    da.restPos.z + (1 - ease) * 0.10
                );
                wm.rotation.set(
                    da.restRot.x + (1 - ease) * (-1.1),
                    da.restRot.y + (1 - ease) * 0.15,
                    da.restRot.z + (1 - ease) * 0.2
                );
            } else {
                wm.position.set(
                    da.restPos.x,
                    da.restPos.y + (1 - ease) * 0.25,
                    da.restPos.z
                );
                wm.rotation.set(
                    da.restRot.x + (1 - ease) * (-1.0),
                    da.restRot.y,
                    da.restRot.z
                );
            }

            if (da.t >= 1) {
                // Snap exactly to rest position
                wm.position.copy(da.restPos);
                wm.rotation.copy(da.restRot);
                da.phase = 'idle';
            }
        }
    }

    // ─────────────────────────────────────────────
    // BOTTLE MECHANIC
    // ─────────────────────────────────────────────
    useBottle() {
        // River detection (same formula used in update())
        const riverZCenter = Math.sin(this.player.position.x / 150) * 120 + 350;
        const distToRiver = Math.abs(this.player.position.z - riverZCenter);
        const nearRiver = distToRiver < 45; // slightly wider than swim-zone so you can fill from the bank

        if (nearRiver) {
            // FILL (right-click near river)
            if (this.bottleWater >= 100) {
                this.showItemMsg('🧴 La cantimplora ya est\u00e1 llena');
            } else {
                this.bottleWater = 100;
                this.updateBottleHUD();
                this.showItemMsg('🧴 Cantimplora llena al 100%');
            }
        } else {
            // Not near river — remind player how to fill
            this.showItemMsg('🧴 Ve al r\u00edo para llenar la cantimplora (clic derecho cerca del agua)');
        }
    }

    useRama() {
        // 1. Check inventory
        const item = this.inventory[this.activeSlot];
        if (!item || item.type !== 'Rama' || item.count <= 0) return;

        // 2. Determine placement position (1.2m in front of player)
        const dropDist = 1.2;
        const px = this.player.position.x - Math.sin(this.player.rotationY) * dropDist;
        const pz = this.player.position.z - Math.cos(this.player.rotationY) * dropDist;
        const py = alturaTerreno(px, pz); // on ground

        // Block building in river
        const riverZ = Math.sin(px / 150) * 120 + 350;
        if (Math.abs(pz - riverZ) < 38) {
            this.showItemMsg('🚫 No podés armar una fogata en el río');
            return;
        }

        // 3. Find nearby pile
        let cf = this.findNearbyCampfire(px, pz, 1.5);

        if (cf) {
            if (cf.sticks >= 20) {
                this.showItemMsg('🔥 La fogata ya tiene el máximo de ramas (20)');
                return;
            }
            cf.sticks++;
            if (cf.isLit) {
                cf.duration += 20;
                cf.maxDuration += 20;

                // Update visual scale instantly
                const s = cf.sticks / 2;
                if (cf.fireMesh) cf.fireMesh.userData.baseScale = s;
                if (cf.fireLight) {
                    cf.fireLight.intensity = 15 * s;
                    cf.fireLight.distance = 12 * s;
                }
            }
            this.addStickToVisual(cf);
            this.showItemMsg(`🪵 Rama añadida (${cf.sticks}/20)`);
        } else {
            // Create new pile
            const g = new THREE.Group();
            g.position.set(px, py, pz);
            this.scene.add(g);
            cf = { mesh: g, sticks: 1, isLit: false, x: px, z: pz, duration: 0, maxDuration: 0 };
            this.campfires.push(cf);
            this.addStickToVisual(cf);
            this.showItemMsg('🪵 Iniciando fogata (1 rama — ya podés usar el encendedor)');
        }

        // 4. Consume 1 item
        item.count--;
        if (item.count <= 0) {
            this.inventory[this.activeSlot] = null;
        }
        this.refreshInventorySlot(this.activeSlot);
        if (item.count <= 0) this.equipWeapon(this.activeSlot);
    }

    useLighter() {
        const px = this.player.position.x;
        const pz = this.player.position.z;
        const cf = this.findNearbyCampfire(px, pz, 2.5);

        if (!cf) {
            this.showItemMsg('🔥 No hay ninguna fogata cerca');
            return;
        }
        if (cf.sticks < 1) {
            this.showItemMsg(`🔥 Faltan ramas (${cf.sticks}/1) para prender el fuego`);
            return;
        }
        if (cf.isLit) {
            this.showItemMsg('🔥 La fogata ya está encendida');
            return;
        }

        cf.isLit = true;
        cf.duration = cf.sticks * 20; // 20 seconds per stick
        cf.maxDuration = cf.duration;

        // Group fire visuals
        const fg = new THREE.Group();
        cf.fireGroup = fg;
        cf.mesh.add(fg);

        // Visual fire
        const s = cf.sticks / 2; // 2 sticks = 1.0, 5 sticks = 2.5
        const fireGeo = new THREE.ConeGeometry(0.35, 0.7, 8);
        const fireMat = new THREE.MeshStandardMaterial({
            color: 0xff4400,
            emissive: 0xff1100,
            emissiveIntensity: 2,
            transparent: true,
            opacity: 0.8
        });
        // Con reales.js las llamas son sprites (fuego dibujado), no un cono
        const llamas = this.fuegoReal(0.75, 1.1);
        const fire = llamas || new THREE.Mesh(fireGeo, fireMat);
        fire.position.set(0, llamas ? 0.05 : 0.35 * s, 0);
        fire.scale.set(s, s, s);
        fire.userData.baseScale = s;
        fg.add(fire);
        cf.fireMesh = fire;

        // Add a point light for the fire
        const light = new THREE.PointLight(0xff6600, 15 * s, 12 * s);
        light.position.set(0, 0.5 * s, 0);
        fg.add(light);
        cf.fireLight = light;

        // Progress Bar (Floating)
        const bar = this.createFireProgressBar();
        bar.position.set(0, 1.8 * s + 0.4, 0);
        fg.add(bar);
        cf.barMesh = bar;

        // Smoke particles
        cf.smokeParticles = [];
        const smokeGeo = new THREE.SphereGeometry(0.18, 5, 5);
        const smokeMat = new THREE.MeshStandardMaterial({ color: 0x555555, transparent: true, opacity: 0.5 });
        const humoReal = window.ArenaReal ? window.ArenaReal.materialHumo() : null;
        for (let i = 0; i < 25; i++) {
            // humo: sprites con una nube difusa (o las esferas de antes, sin reales.js)
            const sm = humoReal ? new THREE.Sprite(humoReal.clone()) : new THREE.Mesh(smokeGeo, smokeMat.clone());
            sm.position.set((Math.random() - 0.5) * 0.3, 0.5 + Math.random() * 15, (Math.random() - 0.5) * 0.3);
            sm.scale.setScalar((0.7 + Math.random() * 1.5) * s * (humoReal ? 0.55 : 1));
            fg.add(sm);
            cf.smokeParticles.push({ mesh: sm, speed: 0.8 + Math.random() * 2.0, offset: Math.random() * Math.PI * 2 });
        }

        this.showItemMsg('🔥 ¡Fogata encendida!');
    }

    updateCampfires(dt) {
        const time = performance.now() * 0.001;
        for (let i = this.campfires.length - 1; i >= 0; i--) {
            const cf = this.campfires[i];
            if (!cf.isLit) continue;

            cf.duration -= dt;
            if (cf.duration <= 0) {
                this.extinguishCampfire(cf);
                continue;
            }

            if (!cf.fireGroup) continue;

            // Flicker fire
            if (cf.fireMesh) {
                const s = cf.fireMesh.userData.baseScale || 1.0;
                cf.fireMesh.scale.x = s * (1 + Math.sin(time * 20) * 0.1);
                cf.fireMesh.scale.z = s * (1 + Math.cos(time * 22) * 0.1);
                cf.fireMesh.scale.y = s * (1 + Math.sin(time * 15) * 0.15);
            }

            // Update Progress Bar
            if (cf.barMesh) {
                const dir = new THREE.Vector3();
                this.camera.getWorldDirection(dir);
                const toFire = cf.mesh.position.clone().sub(this.player.position).normalize();
                const dot = dir.dot(toFire);
                const dist = this.player.position.distanceTo(cf.mesh.position);

                // Visible if looking at it and within 5 meters
                const isViewing = dot > 0.96 && dist < 5;
                cf.barMesh.visible = isViewing;

                if (isViewing) {
                    const pct = Math.max(0, cf.duration / cf.maxDuration);
                    const fill = cf.barMesh.children[1];
                    if (fill) {
                        fill.scale.x = pct;
                        fill.position.x = -0.5 * (1 - pct);
                    }
                    cf.barMesh.lookAt(this.camera.position);
                }
            }

            // Animate smoke
            if (cf.smokeParticles) {
                for (const p of cf.smokeParticles) {
                    p.mesh.position.y += p.speed * dt;
                    p.mesh.position.x += Math.sin(time * 1.5 + p.offset) * 0.05;
                    p.mesh.material.opacity -= 0.03 * dt; // slow fade

                    if (p.mesh.position.y > 28 || p.mesh.material.opacity <= 0) { // Height of tallest trees
                        p.mesh.position.y = 0.5;
                        p.mesh.position.x = (Math.random() - 0.5) * 0.4;
                        p.mesh.position.z = (Math.random() - 0.5) * 0.4;
                        p.mesh.material.opacity = 0.5;
                    }
                }
            }

            // ── PLAYER BURNING ──
            const dx = cf.x - this.player.position.x;
            const dz = cf.z - this.player.position.z;
            const distSq = dx * dx + dz * dz;

            if (distSq < (1.1 * (cf.fireMesh ? cf.fireMesh.userData.baseScale : 1.0)) ** 2) {
                // Take damage over time
                this.health -= 12 * dt; // approx 12 hp per second
                if (Math.random() < 0.15) this.triggerDamageFlash(); // flicker red
            }
        }
    }

    findNearbyCampfire(x, z, radius) {
        let best = null, bestDistSq = radius * radius;
        for (const cf of this.campfires) {
            const dx = cf.x - x, dz = cf.z - z;
            const d2 = dx * dx + dz * dz;
            if (d2 < bestDistSq) {
                bestDistSq = d2;
                best = cf;
            }
        }
        return best;
    }

    addStickToVisual(cf) {
        const woodMat = new THREE.MeshStandardMaterial({ color: 0x4a3a2a, roughness: 1.0 });
        const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.6, 6), woodMat);
        // la forma va adentro de un grupo y se inclina el grupo: asi la rama de
        // verdad (reales.js) se mide derecha y queda igual de inclinada
        const palo = new THREE.Group();
        palo.add(stick);

        // Arrange sticks in a "teepee" or pile shape based on count
        const i = cf.sticks - 1;
        const angle = (i / 5) * Math.PI * 2;
        palo.rotation.set(0.6, angle, 0); // Lean inward
        palo.position.set(Math.cos(angle) * 0.15, 0.2, Math.sin(angle) * 0.15);

        cf.mesh.add(palo);
        this.vestir(palo, 'rama', { eje: 'y', ejeModelo: 'max', giro: [-Math.PI / 2, 0, 0] });   // de Z (como viene) a Y (como el palo)
        // la primera rama arma el fogon: un anillo de piedras de verdad (Poly Haven)
        if (cf.sticks === 1 && window.ArenaReal) window.ArenaReal.pieza('fogon').then(p => {
            const anillo = window.ArenaReal.copia(p);
            anillo.scale.setScalar(1.3 / Math.max(p.tam.x, p.tam.z));
            anillo.position.y = -0.03;
            cf.mesh.add(anillo);
        }).catch(() => {});
    }

    // Update the Bottle HUD slot to show current fill %
    updateBottleHUD() {
        const slotIdx = this.inventory.findIndex(s => s && s.type === 'Bottle');
        if (slotIdx === -1) return;
        this.refreshInventorySlot(slotIdx);
    }

    useFood() {
        const item = this.inventory[this.activeSlot];
        if (!item || (item.type !== 'Muslo' && item.type !== 'Costilla')) return;

        let gain = item.isCooked ? 30 : 20;

        this.hunger = Math.min(100, this.hunger + gain);
        item.count--;

        if (item.count <= 0) {
            this.inventory[this.activeSlot] = null;
            this.equipWeapon(this.activeSlot);
        }
        this.refreshInventorySlot(this.activeSlot);

        this.showItemMsg(`😋 +${gain} hambre restaurada (${item.isCooked ? 'Cocinada' : 'Cruda'})`);
    }

    tryCookFood() {
        const activeItem = this.inventory[this.activeSlot];
        if (!activeItem || (activeItem.type !== 'Muslo' && activeItem.type !== 'Costilla')) return;
        if (activeItem.isCooked) {
            this.showItemMsg('👨‍🍳 La carne ya está cocinada');
            return;
        }

        const cf = this.findNearbyCampfire(this.player.position.x, this.player.position.z, 3.0);
        if (!cf || !cf.isLit) {
            this.showItemMsg('🔥 Necesitás una fogata encendida para cocinar');
            return;
        }

        activeItem.isCooked = true;
        this.refreshInventorySlot(this.activeSlot);
        this.equipWeapon(this.activeSlot); // update mesh if needed (color change)
        this.showItemMsg('👨‍🍳 ¡Carne cocinada! (Ahora nutre el doble)');
    }

    // Generic brief on-screen message that auto-fades after 2.5 s
    showItemMsg(text) {
        let el = document.getElementById('item-msg');
        if (!el) {
            el = document.createElement('div');
            el.id = 'item-msg';
            Object.assign(el.style, {
                position: 'fixed',
                top: '14%',
                left: '50%',
                transform: 'translateX(-50%)',
                background: 'rgba(0,0,0,0.72)',
                color: '#fff',
                fontFamily: "'Inter', sans-serif",
                fontSize: '15px',
                padding: '8px 20px',
                borderRadius: '8px',
                border: '1px solid rgba(255,255,255,0.15)',
                pointerEvents: 'none',
                zIndex: '9999',
                transition: 'opacity 0.4s',
            });
            document.body.appendChild(el);
        }
        el.textContent = text;
        el.style.opacity = '1';
        clearTimeout(this._itemMsgTimer);
        this._itemMsgTimer = setTimeout(() => { el.style.opacity = '0'; }, 2200);
    }

    // ─────────────────────────────────────────────
    // MODELOS DE VERDAD (reales.js)
    // ─────────────────────────────────────────────
    // Viste algo armado con formas (cajas, cilindros, conos) con su modelo 3D de
    // verdad: cuando el modelo llega de la nube se esconden las formas y queda el
    // modelo del mismo tamaño y en el mismo lugar. Mientras carga, o sin internet,
    // se ven las formas de antes. No toca nada del juego: solo lo que se ve.
    //   op.eje: la medida que se copia ('x' | 'y' | 'z' | 'max', en las formas)
    //   op.ejeModelo: la medida del modelo que se compara (por defecto, la misma)
    //   op.tam: medida fija en vez de medir las formas
    //   op.giro: [x, y, z] giro extra del modelo; op.base: apoyado abajo (no centrado)
    //   op.despues(g, envoltura, pieza): para agregar algo (la flecha del arco, la llama)
    vestir(g, clave, op = {}) {
        const AR = window.ArenaReal;
        if (!AR || !g) return null;
        // las formas, medidas en el espacio de g (sin su lugar ni su escala)
        const caja = new THREE.Box3(), m = new THREE.Matrix4();
        g.updateMatrixWorld(true);
        const inv = g.matrixWorld.clone().invert();
        g.traverse(o => {
            if (!o.isMesh || !o.geometry || o.userData.sinMedir) return;
            if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
            caja.union(o.geometry.boundingBox.clone().applyMatrix4(m.multiplyMatrices(inv, o.matrixWorld)));
        });
        if (caja.isEmpty()) return null;
        return AR.pieza(clave).then(p => {
            if (g.userData.vestido) return;
            g.userData.vestido = true;
            const real = AR.copia(p, !!op.sombra);
            const centro = new THREE.Group();   // el modelo con su centro en el origen
            centro.add(real); real.position.y = -p.tam.y / 2;
            if (op.giro) centro.rotation.set(op.giro[0], op.giro[1], op.giro[2]);
            const env = new THREE.Group(); env.add(centro);
            const ct = caja.getSize(new THREE.Vector3()), cc = caja.getCenter(new THREE.Vector3());
            const eje = op.eje || 'max', ejeM = op.ejeModelo || eje;
            const medida = op.tam || (eje === 'max' ? Math.max(ct.x, ct.y, ct.z) : ct[eje]);
            const suya = ejeM === 'max' ? Math.max(p.tam.x, p.tam.y, p.tam.z) : p.tam[ejeM];
            const k = medida / Math.max(suya, 1e-6);
            env.scale.setScalar(k);
            env.position.copy(cc);
            // fuera las formas
            g.traverse(o => { if (o.isMesh && !o.userData.real && !(o.parent && o.parent.userData.real)) o.visible = false; });
            g.add(env);
            if (op.base) {   // apoyado donde se apoyaban las formas
                g.updateMatrixWorld(true);
                const b = new THREE.Box3();
                const inv2 = g.matrixWorld.clone().invert();
                env.traverse(o => { if (o.isMesh) { if (!o.geometry.boundingBox) o.geometry.computeBoundingBox(); b.union(o.geometry.boundingBox.clone().applyMatrix4(m.multiplyMatrices(inv2, o.matrixWorld))); } });
                env.position.y += caja.min.y - b.min.y;
            }
            if (op.despues) op.despues(g, env, p);
            return env;
        }).catch(e => { console.warn('ArenaReal:', clave, e); return null; });
    }

    // Que modelo lleva cada cosa de la mano. La forma de antes queda debajo
    // (y es la que se mide): los modelos salen del mismo tamaño.
    vestirArma(g, type) {
        const AR = window.ArenaReal;
        if (!AR) return;
        if (type === 'Sword') this.vestir(g, 'espada', { eje: 'y' });
        else if (type === 'Knife') this.vestir(g, 'cuchillo', { eje: 'y' });
        else if (type === 'Spear') this.vestir(g, 'lanza', { eje: 'y' });
        else if (type === 'Bow') this.vestir(g, 'arco', {
            eje: 'y',
            despues: (grupo, env) => {
                // la flecha montada: de la cuerda (-X) hacia adelante (+X)
                AR.pieza('flecha').then(pf => {
                    env.updateMatrixWorld(true);
                    const b = new THREE.Box3();
                    const inv = env.matrixWorld.clone().invert(), mm = new THREE.Matrix4();
                    env.traverse(o => { if (o.isMesh) b.union(o.geometry.boundingBox.clone().applyMatrix4(mm.multiplyMatrices(inv, o.matrixWorld))); });
                    const fl = AR.copia(pf);
                    const largo = (b.max.y - b.min.y) * 0.82;
                    const kf = largo / pf.tam.y;
                    const f = new THREE.Group(); f.add(fl);
                    f.scale.setScalar(kf);
                    f.rotation.z = -Math.PI / 2;           // la punta (+Y) mira a +X
                    f.position.set(b.min.x, -pf.tam.x * kf * 0.1, 0);   // el culatin en la cuerda
                    env.add(f);
                    grupo.userData.flecha = f;
                }).catch(() => {});
            },
        });
        else if (type === 'Bottle') this.vestir(g, 'termo', { eje: 'y' });
        else if (type === 'Rama') this.vestir(g, 'rama', { eje: 'max', ejeModelo: 'max', giro: [0, Math.PI / 2, 0] });   // la rama viene a lo largo de Z
        else if (type === 'Muslo' || type === 'Costilla') {
            const invItem = this.inventory[this.activeSlot];
            const cocido = !!(invItem && invItem.isCooked);
            this.vestir(g, type === 'Muslo' ? 'muslo' : 'costilla', {
                eje: 'max', tam: type === 'Muslo' ? 0.2 : 0.22,
                // crudo: la carne rosada; cocido: dorada (el modelo ya viene asado)
                despues: (grupo, env) => {
                    if (cocido) return;
                    env.traverse(o => {
                        if (!o.isMesh) return;
                        o.material = o.material.clone();
                        o.material.color = new THREE.Color(1.25, 0.62, 0.6);
                    });
                },
            });
        } else if (type === 'Lighter') this.vestir(g, 'encendedor', {
            eje: 'max', tam: 0.1,
            despues: (grupo, env) => {
                // la llama sale de la chimenea: arriba del cuerpo (la tapa abierta queda a -X)
                const fuego = AR.llama(0.025, 0.055, 2, 0xffa850);
                grupo.updateMatrixWorld(true);
                const b = new THREE.Box3(), inv = grupo.matrixWorld.clone().invert(), mm = new THREE.Matrix4();
                env.traverse(o => { if (o.isMesh) b.union(o.geometry.boundingBox.clone().applyMatrix4(mm.multiplyMatrices(inv, o.matrixWorld))); });
                fuego.position.set(b.max.x - (b.max.x - b.min.x) * 0.27, b.max.y - 0.012, (b.min.z + b.max.z) / 2);
                grupo.add(fuego);
            },
        });
    }

    // Llamas de sprites para una fogata (la base en y = 0). Devuelve un grupo
    // que se puede estirar igual que el cono de antes.
    fuegoReal(ancho = 0.7, alto = 1.0) {
        const AR = window.ArenaReal;
        if (!AR) return null;
        const fuego = AR.llama(ancho, alto, 4);
        fuego.add(AR.llama(ancho * 0.5, alto * 0.55, 2, 0x8a6a34));   // el centro, mas claro
        return fuego;
    }

    // ─────────────────────────────────────────────
    // BRAZOS EN PRIMERA PERSONA (reales.js)
    // ─────────────────────────────────────────────
    // Un cuerpo de verdad (Personas) con la ropa y la piel del tributo, pegado a
    // la camara: solo se ven los brazos, y un IK pone las manos en el arma.
    crearBrazosFP() {
        const AR = window.ArenaReal;
        if (!AR || !window.Personas || this.brazosFP) return;
        const a = this.customColors || (window.Personaje && Personaje.defectos ? Personaje.defectos(this.gender) : {});
        const ropa = new THREE.Color(a.clothes || '#3d5a28').lerp(new THREE.Color(0xffffff), 0.55);
        const pielCol = new THREE.Color(a.skin || '#e8b882');
        const luz = 0.3 * pielCol.r + 0.59 * pielCol.g + 0.11 * pielCol.b;
        this.brazosFP = AR.brazos({
            padre: this.camera, tipo: this.gender === 'female' ? 'mujer' : 'hombre', altura: 1.72,
            ropa: ropa.getHex(), piel: Math.max(0, Math.min(1, (luz - 0.25) / 0.55)), semilla: 3,
            ojo: new THREE.Vector3(0, -0.08, 0.06), estirar: 1.12,   // hombros mas abajo: los antebrazos no tapan el medio
            alListo: () => this.equipWeapon(this.activeSlot),   // las poses cambian a tamaño real
        });
    }

    moverBrazosFP() {
        const B = this.brazosFP;
        if (!B || !B.listo) return;
        const item = this.inventory[this.activeSlot];
        const wm = this.heldWeaponMesh;
        B.visible = this.cameraMode === 'first' && !!item && !!wm && wm.parent === this.camera && !this._isDead;
        if (!B.visible) { B.raiz.visible = false; return; }
        const pose = RealWorldSim.POSE_FP[item.type];
        const manos = RealWorldSim.MANOS_FP[item.type] || RealWorldSim.MANOS_FP.otro;
        wm.updateMatrix();
        const metas = {};
        for (const lado of ['der', 'izq']) {
            const m = manos[lado], L = B.lados[lado];
            // la mano que no se usa se achica a nada (si no, cuelga en el borde de la pantalla)
            L.arm.scale.setScalar(m ? 1 : 1e-3);
            if (!m) continue;
            const en = m.en === 'agarre' ? (pose ? pose[0] : [0, 0, 0]) : m.en;
            const agarre = new THREE.Vector3(en[0], en[1], en[2]).applyMatrix4(wm.matrix);
            const f = new THREE.Vector3(...m.f).applyQuaternion(wm.quaternion).normalize();
            const palma = new THREE.Vector3(...m.palma).applyQuaternion(wm.quaternion).normalize();
            // la muñeca queda atras del agarre: lo que se agarra esta en el puño
            const p = agarre.addScaledVector(f, -0.075).addScaledVector(palma, -0.03);
            // el arco: la mano de la cuerda se va para atras al cargar
            if (m.tira && this.isCharging) p.z += (this.chargeAmount || 0) * 0.22;
            metas[lado] = { p, f, palma, dedos: m.dedos };
        }
        B.mover(metas);
    }

    // ─────────────────────────────────────────────
    // WEAPON IN HAND
    // ─────────────────────────────────────────────
    createWeaponMesh(type) {
        const ironMat = new THREE.MeshStandardMaterial({ color: 0xaaaaaa, metalness: 0.9, roughness: 0.2 });
        const bladeMat = new THREE.MeshStandardMaterial({ color: 0xd0d8e0, metalness: 0.95, roughness: 0.1 });
        const mr = this.materialesReales();
        const woodMat = mr ? mr.ramita : new THREE.MeshStandardMaterial({ color: 0x5c3a1e, roughness: 0.9 });
        const g = new THREE.Group();

        if (type === 'Sword') {
            const pommel = new THREE.Mesh(new THREE.SphereGeometry(0.025, 6, 6), ironMat);
            pommel.position.y = -0.13; g.add(pommel);
            const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.13, 7), woodMat);
            handle.position.y = -0.04; g.add(handle);
            const guard = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.025, 0.02), ironMat);
            guard.position.y = 0.04; g.add(guard);
            const bl = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.55, 0.008), bladeMat);
            bl.position.y = 0.32; g.add(bl);
        } else if (type === 'Spear') {
            // Long spear shaft
            const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.022, 1.9, 7), woodMat);
            shaft.position.y = 0.25; g.add(shaft);
            // Spear tip (long leaf-shaped blade)
            const tip = new THREE.Mesh(new THREE.ConeGeometry(0.038, 0.28, 6), ironMat);
            tip.position.y = 1.24; g.add(tip);
            // Butt cap
            const butt = new THREE.Mesh(new THREE.ConeGeometry(0.022, 0.08, 6), ironMat);
            butt.rotation.x = Math.PI;
            butt.position.y = -0.69; g.add(butt);
        } else if (type === 'Bow') {
            // ── Bow limbs: two QuadraticBezier arcs curving FORWARD (into +Z) ──
            // Top limb: center(0,0,0) → tip(0, 0.42, 0)
            const topCurve = new THREE.QuadraticBezierCurve3(
                new THREE.Vector3(0, 0.00, 0),   // nock point (center)
                new THREE.Vector3(0, 0.25, 0.18), // control — bows forward
                new THREE.Vector3(0, 0.42, 0.02)  // tip top
            );
            const botCurve = new THREE.QuadraticBezierCurve3(
                new THREE.Vector3(0, 0.00, 0),
                new THREE.Vector3(0, -0.25, 0.18),
                new THREE.Vector3(0, -0.42, 0.02)
            );
            const bowMat = mr ? mr.ramita : new THREE.MeshStandardMaterial({ color: 0x7a4a1a, roughness: 0.85 });
            g.add(new THREE.Mesh(new THREE.TubeGeometry(topCurve, 20, 0.022, 7), bowMat));
            g.add(new THREE.Mesh(new THREE.TubeGeometry(botCurve, 20, 0.022, 7), bowMat));

            // Small grip wrap at center
            const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.10, 8), new THREE.MeshStandardMaterial({ color: 0x2a1a0a, roughness: 1 }));
            grip.rotation.x = Math.PI / 2; // align with Y-axis limbs; it IS already along Y since limbs go in Y
            g.add(grip);

            // ── Bowstring: from tip-top to tip-bottom, slightly in front ──
            const strMat = new THREE.MeshStandardMaterial({ color: 0xe8ddc0, roughness: 0.6 });
            // String top half (tip to center, pulled back slightly in -Z)
            const strTop = new THREE.QuadraticBezierCurve3(
                new THREE.Vector3(0, 0.42, 0.02), // top tip
                new THREE.Vector3(0, 0.05, -0.06), // pulled back at nock
                new THREE.Vector3(0, 0.00, -0.05)  // center (nock)
            );
            const strBot = new THREE.QuadraticBezierCurve3(
                new THREE.Vector3(0, -0.42, 0.02), // bottom tip
                new THREE.Vector3(0, -0.05, -0.06),
                new THREE.Vector3(0, 0.00, -0.05)
            );
            g.add(new THREE.Mesh(new THREE.TubeGeometry(strTop, 12, 0.007, 4), strMat));
            g.add(new THREE.Mesh(new THREE.TubeGeometry(strBot, 12, 0.007, 4), strMat));

            // ── Nocked arrow: long shaft along X axis (pointing right = forward in FPS hand) ──
            const arrowMat = new THREE.MeshStandardMaterial({ color: 0x8a6030, roughness: 0.9 });
            const arrowTipMat = new THREE.MeshStandardMaterial({ color: 0xcccccc, metalness: 0.95, roughness: 0.1 });
            // Arrow shaft — long, horizontal
            const aShaft = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.009, 1.05, 6), arrowMat);
            aShaft.rotation.z = Math.PI / 2; // horizontal along X
            aShaft.position.set(0.02, 0, -0.05); g.add(aShaft);
            // Arrowhead
            const aTip = new THREE.Mesh(new THREE.ConeGeometry(0.020, 0.12, 5), arrowTipMat);
            aTip.rotation.z = -Math.PI / 2; // point toward +X
            aTip.position.set(0.57, 0, -0.05); g.add(aTip);
            // Fletching (3 small fins at nock end)
            const fletchMat = new THREE.MeshStandardMaterial({ color: 0xcc4444, roughness: 1, side: THREE.DoubleSide });
            for (let fi = 0; fi < 3; fi++) {
                const f = new THREE.Mesh(new THREE.PlaneGeometry(0.12, 0.04), fletchMat);
                f.position.set(-0.50, 0, -0.05);
                f.rotation.x = (fi / 3) * Math.PI * 2;
                f.position.y += Math.sin((fi / 3) * Math.PI * 2) * 0.025;
                f.position.z += Math.cos((fi / 3) * Math.PI * 2) * 0.025 - 0.05;
                g.add(f);
            }
        } else if (type === 'Knife') {
            // ── Survival knife (tactical style) ────────────────────────
            const bladeMat2 = new THREE.MeshStandardMaterial({ color: 0x111111, metalness: 0.95, roughness: 0.15 });
            const gripMat = new THREE.MeshStandardMaterial({ color: 0x1a1a1a, roughness: 0.95 });
            const guardMat = new THREE.MeshStandardMaterial({ color: 0x222222, metalness: 0.8, roughness: 0.3 });

            // Blade — tapered box, tip at +Y
            const blade = new THREE.Mesh(new THREE.BoxGeometry(0.016, 0.30, 0.07), bladeMat2);
            blade.position.y = 0.20; g.add(blade);
            // Serrated spine bump (decorative ridge)
            const spine = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.22, 0.01), bladeMat2);
            spine.position.set(0, 0.22, -0.035); g.add(spine);
            // Crossguard
            const guard = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.06, 0.14), guardMat);
            guard.position.y = 0.04; g.add(guard);
            // Handle — textured cylinder
            const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.030, 0.16, 8), gripMat);
            handle.position.y = -0.06; g.add(handle);
            // Pommel
            const pommel = new THREE.Mesh(new THREE.CylinderGeometry(0.033, 0.030, 0.04, 8), guardMat);
            pommel.position.y = -0.155; g.add(pommel);
            // Grip ridges (3 rings)
            for (let ri = 0; ri < 3; ri++) {
                const ring = new THREE.Mesh(new THREE.TorusGeometry(0.030, 0.005, 6, 12), guardMat);
                ring.rotation.x = Math.PI / 2;
                ring.position.y = -0.035 + ri * 0.048; g.add(ring);
            }

        } else if (type === 'Bottle') {
            // ── Military canteen flask ──────────────────────────────────
            const feltMat = new THREE.MeshStandardMaterial({ color: 0x4a5a38, roughness: 1.0 });
            const metalMat = new THREE.MeshStandardMaterial({ color: 0x8a8a7a, metalness: 0.7, roughness: 0.4 });
            const strapMat = new THREE.MeshStandardMaterial({ color: 0x2a1a0a, roughness: 1.0 });
            const capMat = new THREE.MeshStandardMaterial({ color: 0xaaaaaa, metalness: 0.8, roughness: 0.3 });

            // Flask body — flattened sphere (canteen shape)
            const body = new THREE.Mesh(new THREE.SphereGeometry(0.095, 10, 8), feltMat);
            body.scale.set(1.0, 1.25, 0.65);
            body.position.y = 0.0; g.add(body);
            // Neck
            const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.035, 0.055, 8), metalMat);
            neck.position.y = 0.128; g.add(neck);
            // Cap
            const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.035, 8), capMat);
            cap.position.y = 0.165; g.add(cap);
            // Horizontal leather straps (2)
            for (const sy of [-0.03, 0.05]) {
                const strap = new THREE.Mesh(new THREE.TorusGeometry(0.098, 0.010, 4, 16), strapMat);
                strap.rotation.x = Math.PI / 2;
                strap.scale.set(1.0, 1.0, 0.65);
                strap.position.y = sy; g.add(strap);
            }
            // Metal rivet dots (4 corners)
            for (const sx of [-0.07, 0.07]) for (const sy of [-0.04, 0.06]) {
                const rivet = new THREE.Mesh(new THREE.SphereGeometry(0.008, 5, 5), metalMat);
                rivet.position.set(sx, sy, 0.062); g.add(rivet);
            }
            // Rope loop at top
            const rope = new THREE.Mesh(new THREE.TorusGeometry(0.018, 0.005, 5, 10), strapMat);
            rope.position.set(0, 0.18, 0); g.add(rope);

        } else if (type === 'Rama') {
            const woodMat = new THREE.MeshStandardMaterial({ color: 0x4a3a2a, roughness: 1.0 });
            const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.6, 6), woodMat);
            stick.rotation.z = Math.PI / 2;
            g.add(stick);
        } else if (type === 'Muslo' || type === 'Costilla') {
            // Find if cooked from inventory state
            const invItem = this.inventory[this.activeSlot];
            const isCooked = invItem ? invItem.isCooked : false;

            if (type === 'Muslo') {
                const meatMat = new THREE.MeshStandardMaterial({ color: isCooked ? 0x5a2d0c : 0xc04040, roughness: 0.7 });
                const boneMat = new THREE.MeshStandardMaterial({ color: 0xeeecee, roughness: 0.5 });
                const meat = new THREE.Mesh(new THREE.CapsuleGeometry(0.045, 0.08, 4, 8), meatMat);
                meat.rotation.z = Math.PI / 3; g.add(meat);
                const bone = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.22, 6), boneMat);
                bone.rotation.z = Math.PI / 3; g.add(bone);
            } else {
                const meatMat = new THREE.MeshStandardMaterial({ color: isCooked ? 0x4a1a00 : 0x8b2222, roughness: 0.8 });
                const boneMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.4 });
                const slab = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.12, 0.05), meatMat);
                g.add(slab);
                for (let i = -1; i <= 1; i++) {
                    const bone = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.2, 4), boneMat);
                    bone.position.x = i * 0.05; g.add(bone);
                }
            }
        } else if (type === 'Lighter') {
            // ── Zippo-style flip lighter ────────────────────────────────
            const bodyMat = new THREE.MeshStandardMaterial({ color: 0x1a0a08, metalness: 0.85, roughness: 0.25 });
            const chromeMat = new THREE.MeshStandardMaterial({ color: 0xcccccc, metalness: 0.95, roughness: 0.1 });
            const flameMat = new THREE.MeshStandardMaterial({
                color: 0xff8800, emissive: 0xff4400, emissiveIntensity: 1.8,
                transparent: true, opacity: 0.9, roughness: 1.0
            });
            const flameTip = new THREE.MeshStandardMaterial({
                color: 0xffee00, emissive: 0xffcc00, emissiveIntensity: 2.0,
                transparent: true, opacity: 0.85, roughness: 1.0
            });

            // Main body
            const body = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.085, 0.022), bodyMat);
            body.position.y = 0.0; g.add(body);
            // Chrome rim line (bottom)
            const rim = new THREE.Mesh(new THREE.BoxGeometry(0.058, 0.008, 0.025), chromeMat);
            rim.position.y = -0.040; g.add(rim);
            // Lid (open, tilted back)
            const lid = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.055, 0.020), bodyMat);
            lid.position.set(0, 0.07, 0.005);
            lid.rotation.x = -0.55; g.add(lid);
            // Hinge
            const hinge = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, 0.058, 7), chromeMat);
            hinge.rotation.z = Math.PI / 2;
            hinge.position.set(0, 0.043, 0.011); g.add(hinge);
            // Flint wheel
            const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.010, 0.010, 0.016, 8), chromeMat);
            wheel.rotation.z = Math.PI / 2;
            wheel.position.set(0.02, 0.048, 0.000); g.add(wheel);
            // Flame — outer cone
            const flame = new THREE.Mesh(new THREE.ConeGeometry(0.010, 0.040, 6), flameMat);
            flame.position.set(0, 0.095, -0.002); g.add(flame);
            // Flame — inner bright tip
            const flameInner = new THREE.Mesh(new THREE.ConeGeometry(0.005, 0.022, 5), flameTip);
            flameInner.position.set(0, 0.103, -0.002); g.add(flameInner);
        }

        g.traverse(c => { if (c.isMesh) c.castShadow = true; });
        this.vestirArma(g, type);
        return g;
    }

    equipWeapon(slotIdx) {
        // Detach old weapon from wherever it was
        if (this.heldWeaponMesh) {
            if (this.heldWeaponMesh.parent) this.heldWeaponMesh.parent.remove(this.heldWeaponMesh);
            this.heldWeaponMesh = null;
        }
        const item = this.inventory[slotIdx];
        if (!item) return;

        const wm = this.createWeaponMesh(item.type);

        const poseFP = this.brazosFP && this.brazosFP.listo && RealWorldSim.POSE_FP[item.type];
        if (this.cameraMode === 'first' && poseFP) {
            // con brazos de verdad: tamaño real, el agarre donde llega la mano
            const [agarre, donde, giro, escala] = poseFP;
            wm.rotation.set(giro[0], giro[1], giro[2]);
            wm.scale.setScalar(escala);
            const a = new THREE.Vector3(...agarre).multiplyScalar(escala).applyEuler(wm.rotation);
            wm.position.set(donde[0] - a.x, donde[1] - a.y, donde[2] - a.z);
            this.camera.add(wm);
        } else if (this.cameraMode === 'first') {
            if (item.type === 'Bow') {
                // Bow: vertical limbs along Y, arrow along X.
                // Rotate 90° around Y → arrow now points along -Z (camera forward).
                // Tilt forward slightly so bow is at arms-length (like the reference image).
                wm.position.set(-0.20, -0.05, -0.50);
                wm.rotation.set(0.18, Math.PI * 0.5, -0.10);
                wm.scale.setScalar(0.40);
            } else if (item.type === 'Spear') {
                // Tip (+Y after rotating -PI/2 on X) points into -Z (forward / crosshair).
                // Move left and up so shaft goes bottom-right → tip near crosshair.
                wm.position.set(0.18, -0.22, -0.28);
                wm.rotation.set(-Math.PI / 2 + 0.22, 0.18, -0.22);
                wm.scale.setScalar(0.32);
            } else if (item.type === 'Knife') {
                // Low in hand, blade pointing forward-up
                wm.position.set(0.26, -0.22, -0.34);
                wm.rotation.set(0.15, -0.25, 0.05);
                wm.scale.setScalar(0.55);
            } else if (item.type === 'Bottle') {
                // Held at hip-right, canteen flat facing player
                wm.position.set(0.24, -0.22, -0.38);
                wm.rotation.set(0.10, -0.20, 0.30);
                wm.scale.setScalar(0.55);
            } else if (item.type === 'Rama') {
                wm.position.set(0.22, -0.18, -0.30);
                wm.rotation.set(0.4, -0.4, 0.2);
                wm.scale.setScalar(1.0);
            } else if (item.type === 'Muslo') {
                wm.position.set(0.24, -0.22, -0.32);
                wm.rotation.set(0.1, 0, 0);
                wm.scale.setScalar(1.2);
            } else if (item.type === 'Costilla') {
                wm.position.set(0.24, -0.20, -0.35);
                wm.rotation.set(-0.2, 0.4, 0.1);
                wm.scale.setScalar(1.2);
            } else if (item.type === 'Lighter') {
                // Small — cupped in palm, upright with flame visible
                wm.position.set(0.20, -0.18, -0.30);
                wm.rotation.set(-0.10, -0.20, 0.10);
                wm.scale.setScalar(0.65);
            } else {
                // Sword / default
                wm.position.set(0.28, -0.20, -0.38);
                wm.rotation.set(0.20, -0.30, 0.06);
                wm.scale.setScalar(0.38);
            }
            this.camera.add(wm);
        } else {
            // 3rd person: en la mano derecha. Antes iba colgada del hombro y
            // con el cuerpo nuevo el antebrazo se dobla: el arma tiene que seguir
            // a la mano, no al hombro.
            const mano = this.meshParts.manoR || this.meshParts.armR;
            if (!mano) return;
            const pose = RealWorldSim.POSE_ARMA_EN_MANO[item.type] || RealWorldSim.POSE_ARMA_EN_MANO.otro;
            wm.position.set(...pose[0]);
            wm.rotation.set(...pose[1]);
            wm.scale.setScalar(pose[2]);
            mano.add(wm);
        }
        this.heldWeaponMesh = wm;
    }

    // ─────────────────────────────────────────────
    // PLAYER MESH (simple humanoid)
    // ─────────────────────────────────────────────
    // ─────────────────────────────────────────────
    // PLAYER RENDERING & NAME TAG
    // ─────────────────────────────────────────────
    drawNameTagCanvas(canvas, name) {
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, canvas.width, canvas.height);

        // Background bubble
        ctx.fillStyle = 'rgba(0, 0, 0, 0.4)';
        const r = 20;
        ctx.beginPath();
        ctx.moveTo(r, 0);
        ctx.lineTo(canvas.width - r, 0);
        ctx.quadraticCurveTo(canvas.width, 0, canvas.width, r);
        ctx.lineTo(canvas.width, canvas.height - r);
        ctx.quadraticCurveTo(canvas.width, canvas.height, canvas.width - r, canvas.height);
        ctx.lineTo(r, canvas.height);
        ctx.quadraticCurveTo(0, canvas.height, 0, canvas.height - r);
        ctx.lineTo(0, r);
        ctx.quadraticCurveTo(0, 0, r, 0);
        ctx.closePath();
        ctx.fill();

        // Text
        ctx.fillStyle = '#f39c12'; // District Orange
        ctx.font = 'bold 70px Outfit, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.shadowColor = 'rgba(0,0,0,0.8)';
        ctx.shadowBlur = 4;
        ctx.shadowOffsetY = 4;
        ctx.fillText(name.toUpperCase(), canvas.width / 2, canvas.height / 2);
    }

    createNameTag(name) {
        const canvas = document.createElement('canvas');
        canvas.width = 512;
        canvas.height = 128;
        this.drawNameTagCanvas(canvas, name);

        const tex = new THREE.CanvasTexture(canvas);
        const mat = new THREE.SpriteMaterial({
            map: tex,
            transparent: true,
            depthTest: true
        });
        const sprite = new THREE.Sprite(mat);
        sprite.scale.set(0.9, 0.22, 1); // Reduced scale for a more integrated look
        sprite.renderOrder = 100;
        return sprite;
    }

    // Un cuerpo para otro tributo: el mismo constructor que el propio.
    construirCuerpo(genero, apariencia, nombre) {
        const pj = Personaje.crear(apariencia, genero);
        const cartel = this.createNameTag(nombre);
        cartel.position.y = 1.18;
        pj.raiz.add(cartel);
        this.scene.add(pj.raiz);
        return { grupo: pj.raiz, pj };
    }

    createPlayerMesh() {
        // El cuerpo sale de personaje.js: el mismo que ven los demas tributos y
        // el de la vista previa del menu.
        const pj = Personaje.crear(this.customColors, this.gender);
        const nameTag = this.createNameTag(this.playerName);
        nameTag.position.y = 1.18;
        pj.raiz.add(nameTag);

        // Los nombres viejos siguen existiendo (el resto del juego los usa).
        this.meshParts = {
            personaje: pj, torso: pj.torso, head: pj.cabeza, hair: pj.pelo, cuello: pj.cuello,
            legL: pj.piernaL.muslo, legR: pj.piernaR.muslo, shoeL: pj.piernaL.tobillo, shoeR: pj.piernaR.tobillo,
            armL: pj.brazoL.hombro, armR: pj.brazoR.hombro, manoR: pj.brazoR.mano, nameTag,
        };
        this.playerMesh = pj.raiz;
        this.playerMesh.visible = false;
        this.scene.add(this.playerMesh);
    }

    // ─────────────────────────────────────────────
    // ANIMATION
    // ─────────────────────────────────────────────
    animatePlayerMesh(isMoving, isCrouching, isSprinting, isSwimming, dt) {
        // Pasos: suenan aunque el cuerpo no se vea (primera persona).
        if (isMoving && !isSwimming) {
            this.footstepTime += dt * (isSprinting ? 1.5 : 1.0);
            if (this.footstepTime > 0.35) {
                this.playSound('step', isSprinting ? 0.35 : 0.2);
                this.footstepTime = 0;
            }
        } else {
            this.footstepTime = 0;
        }
        const pj = this.meshParts && this.meshParts.personaje;
        if (!pj || !this.playerMesh.visible) return;
        const item = this.inventory[this.activeSlot];
        Personaje.animar(pj, {
            mueve: isMoving, corre: isSprinting, agachado: isCrouching, nadando: isSwimming,
            enAire: !this.player.isOnGround && !isSwimming && !this.isClimbing,
            cargando: this.isCharging, arma: item ? item.type : '',
        }, dt);
    }

    // ─────────────────────────────────────────────
    // SPATIAL HASH
    // ─────────────────────────────────────────────
    addToSpatialHash(x, z, obj) {
        const cx = Math.floor(x / this.cellSize);
        const cz = Math.floor(z / this.cellSize);
        const key = `${cx},${cz}`;
        if (!this.spatialHash[key]) this.spatialHash[key] = [];
        this.spatialHash[key].push(obj);
    }

    getNearbyObjects(x, z) {
        const cx = Math.floor(x / this.cellSize);
        const cz = Math.floor(z / this.cellSize);
        const results = [];
        for (let ix = -1; ix <= 1; ix++) {
            for (let iz = -1; iz <= 1; iz++) {
                const cell = this.spatialHash[`${cx + ix},${cz + iz}`];
                if (cell) for (let j = 0; j < cell.length; j++) results.push(cell[j]);
            }
        }
        return results;
    }

    // ─────────────────────────────────────────────
    // WORLD
    // ─────────────────────────────────────────────
    // Materiales de fotos reales (realismo.js: color + relieve + rugosidad de
    // Poly Haven). Se crean UNA vez y se comparten: cada material clona sus
    // texturas. Sin realismo.js (sin red) devuelve null y quedan los de antes.
    materialesReales() {
        if (this._reales !== undefined) return this._reales;
        const R = window.Realismo;
        if (!R || !R.material) return (this._reales = null);
        const M = (n, op) => R.material(n, op);
        // La madera de la foto son tablas acostadas; en un tronco la veta tiene
        // que ir parada, asi que se giran las tres texturas.
        const corteza = M('madera', { repetir: [2, 1], color: 0x6a5242, relieve: 1.6 });
        [corteza.map, corteza.normalMap, corteza.roughnessMap].filter(Boolean).forEach(t => { t.center.set(0.5, 0.5); t.rotation = Math.PI / 2; });
        const agua = new THREE.MeshPhysicalMaterial({
            color: 0x0f2c2a, roughness: 0.06, metalness: 0, transparent: true, opacity: 0.9,
            side: THREE.DoubleSide, clearcoat: 0.6, clearcoatRoughness: 0.08,
        });
        // La arena mojada tiene el relieve de unas ondas: sirve de oleaje fino.
        agua.normalMap = M('arena', { repetir: [90, 8] }).normalMap;
        agua.normalScale.set(0.35, 0.35);
        // La foto "metal" es parda: de ella solo sirven el relieve y los rayones.
        // El color lo pone el material (oro, bronce, acero).
        const metal = (color, rugosidad, repetir) => {
            const m = M('metal', { repetir, color, metal: 1, rugosidad });
            if (m.map) { m.map.dispose(); m.map = null; }
            m.normalScale.set(0.45, 0.45);   // rayones finos, no chapa abollada
            return m;
        };
        // La foto "hormigon" es muy oscura: se aclara con un color mayor que 1.
        const losa = M('hormigon', { repetir: [6, 3.5] });
        losa.color.setRGB(1.9, 1.9, 1.85);
        // La foto "hojas" es hojarasca de otoño (marron): en copas y arbustos se
        // usa solo su relieve, y el verde lo pone el color.
        const follaje = (color, repetir) => {
            const m = M('hojas', { repetir, color });
            if (m.map) { m.map.dispose(); m.map = null; }
            return m;
        };
        // Suelos mate: sin el mapa de rugosidad de la foto (ver materialSuelo).
        const mate = m => { if (m.roughnessMap) { m.roughnessMap.dispose(); m.roughnessMap = null; } return m; };
        this._reales = {
            // cornucopia: oro y bronce de verdad, con rayones de la foto de metal
            oro: metal(0xc8912e, 0.32, [3, 1]),
            bronce: metal(0x8a5a2a, 0.45, [3, 1]),
            oroPulido: metal(0xe8b850, 0.18, [2, 1]),
            losa,
            pedestal: metal(0xb8bcc0, 0.5, [3, 1]),
            // cajones
            madera: M('madera', { repetir: [1, 1] }),
            maderaOscura: M('madera', { repetir: [1, 0.4], color: 0x7a5a44 }),
            herraje: M('oxido', { repetir: [0.3, 0.3], color: 0x9a9690, metal: 0.7 }),
            // bosque
            corteza,
            copa: follaje(0x1f4a1c, [4, 2]),
            copaPino: follaje(0x2b5626, [3, 3]),
            arbustos: [0x2a4a16, 0x1a3a10, 0x3a5220].map(c => follaje(c, [2, 2])),
            ramita: M('madera', { repetir: [0.3, 1], color: 0x6a5242 }),
            roca: M('roca', { repetir: [1.5, 1], color: 0xb0b0a8 }),
            // borde de la arena: un acantilado de roca de 80 m
            pared: M('roca', { repetir: [650, 13], color: 0x9a9a92 }),
            tapa: M('roca', { repetir: [210, 210], color: 0x9a9a92, lados: THREE.DoubleSide }),
            // rio
            agua,
            lecho: mate(M('arena', { repetir: [16, 17], color: 0x6e6852, lados: THREE.DoubleSide })),
            barranca: mate(M('tierra', { repetir: [16, 4], color: 0x6a5a48, lados: THREE.DoubleSide })),
            // texturas extra que se mezclan en el suelo
            sueloTierra: R.liviano ? null : M('tierra', { metros: 1 }).map,
            sueloHojas: R.liviano ? null : M('hojas', { metros: 1 }).map,
        };
        return this._reales;
    }

    // Junta las piezas de un objeto en UNA malla con un grupo por material
    // (como Personaje.fundir, pero conservando las UV para que las texturas de
    // foto se vean). Un cajon de doce piezas pasa a ser 1 objeto y 3 dibujados.
    fundirConTexturas(grupo) {
        const porMat = new Map();
        grupo.updateMatrixWorld(true);
        const inv = new THREE.Matrix4().copy(grupo.matrixWorld).invert();
        grupo.traverse(o => { if (o.isMesh) { if (!porMat.has(o.material)) porMat.set(o.material, []); porMat.get(o.material).push(o); } });
        const pos = [], nor = [], uv = [], idx = [], mats = [];
        const geo = new THREE.BufferGeometry();
        const m4 = new THREE.Matrix4(), m3 = new THREE.Matrix3(), v = new THREE.Vector3();
        let base = 0, inicio = 0;
        for (const [mat, mallas] of porMat) {
            for (const malla of mallas) {
                const g = malla.geometry;
                m4.multiplyMatrices(inv, malla.matrixWorld); m3.getNormalMatrix(m4);
                const P = g.attributes.position, N = g.attributes.normal, U = g.attributes.uv;
                for (let i = 0; i < P.count; i++) {
                    v.fromBufferAttribute(P, i).applyMatrix4(m4); pos.push(v.x, v.y, v.z);
                    v.fromBufferAttribute(N, i).applyMatrix3(m3).normalize(); nor.push(v.x, v.y, v.z);
                    uv.push(U ? U.getX(i) : 0, U ? U.getY(i) : 0);
                }
                if (g.index) for (let k = 0; k < g.index.count; k++) idx.push(g.index.getX(k) + base);
                else for (let k = 0; k < P.count; k++) idx.push(k + base);
                base += P.count;
            }
            geo.addGroup(inicio, idx.length - inicio, mats.length);
            inicio = idx.length; mats.push(mat);
        }
        geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
        geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
        geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
        geo.setIndex(idx);
        geo.computeBoundingSphere();
        while (grupo.children.length) grupo.remove(grupo.children[0]);
        const malla = new THREE.Mesh(geo, mats);
        malla.castShadow = true; malla.receiveShadow = true;
        grupo.add(malla);
        return grupo;
    }

    // Suelo de bosque con fotos reales: pasto de base, manchas de hojarasca y
    // tierra pelada en las laderas empinadas, en las barrancas del rio y en el
    // claro pisoteado de la cornucopia. La mezcla va por vertice (cada 5 m) y el
    // sombreador la usa para elegir textura: es una sola malla y un solo dibujo.
    materialSuelo(geo, lado, reales) {
        const mat = Realismo.material('pasto', { repetir: [lado / 3.5, lado / 3.5], color: 0xd8d8d0 });
        mat.vertexColors = true;
        // Sin mapa de rugosidad: el de la foto tiene zonas lisas que reflejaban
        // el cielo y el pasto se veia blanquecino, como mojado.
        if (mat.roughnessMap) { mat.roughnessMap.dispose(); mat.roughnessMap = null; }
        // En equipos flojos (Realismo.liviano) el suelo es solo el pasto de foto:
        // la mezcla cuesta tres lecturas de textura mas por pixel en toda la pantalla.
        if (Realismo.liviano || !reales.sueloTierra) return mat;
        const pos = geo.attributes.position;
        const mezcla = new Float32Array(pos.count * 2);
        const paso = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
        for (let i = 0; i < pos.count; i++) {
            const x = pos.getX(i), z = pos.getZ(i), y = pos.getY(i);
            const pendiente = Math.hypot(alturaTerreno(x + 2, z) - y, alturaTerreno(x, z + 2) - y) / 1.2;
            const rio = Math.abs(z - (Math.sin(x / 150) * 120 + 350));
            const claro = Math.hypot(x, z + 20);
            const tierra = Math.max(paso(0.45, 0.9, pendiente), 1 - paso(36, 46, rio), 0.75 * (1 - paso(26, 42, claro)));
            // hojarasca: dos ondas cruzadas hacen manchas irregulares de decenas de metros
            const ruido = Math.sin(x * 0.013 + z * 0.006) * Math.sin(z * 0.011 - x * 0.005) + 0.45 * Math.sin(x * 0.037 + 1.3) * Math.sin(z * 0.031 + 0.7);
            mezcla[i * 2] = tierra;
            mezcla[i * 2 + 1] = paso(0.0, 0.45, ruido) * (1 - paso(30, 45, claro));
        }
        geo.setAttribute('mezcla', new THREE.BufferAttribute(mezcla, 2));
        mat.onBeforeCompile = sh => {
            sh.uniforms.mapaTierra = { value: reales.sueloTierra };
            sh.uniforms.mapaHojas = { value: reales.sueloHojas };
            sh.vertexShader = 'attribute vec2 mezcla;\nvarying vec2 vMezcla;\n' +
                sh.vertexShader.replace('#include <uv_vertex>', '#include <uv_vertex>\nvMezcla = mezcla;');
            sh.fragmentShader = 'uniform sampler2D mapaTierra;\nuniform sampler2D mapaHojas;\nvarying vec2 vMezcla;\n' +
                sh.fragmentShader.replace('#include <map_fragment>', `
                    // el pasto se mezcla con el mismo pasto a otra escala: asi no
                    // se ve la baldosa repetida cada 3 m hasta el horizonte
                    vec4 suelo = mix(texture2D(map, vMapUv), texture2D(map, vMapUv * 0.131 + 0.37), 0.4);
                    suelo = mix(suelo, texture2D(mapaHojas, vMapUv * 0.8), vMezcla.y);
                    // la foto de tierra es clara: se oscurece para que parezca tierra humeda de bosque
                    suelo = mix(suelo, texture2D(mapaTierra, vMapUv * 0.9) * vec4(0.55, 0.5, 0.45, 1.0), vMezcla.x);
                    diffuseColor *= suelo;`);
        };
        return mat;
    }

    createWorld() {
        const textures = this.generateTextures();
        const reales = this.materialesReales();

        // Ground: una malla de 1240 m con un vertice cada 5 m, levantada con el
        // relieve. Antes era un disco plano: toda la arena era una mesa.
        const lado = this.arenaRadius * 2 + 40, divisiones = 248;
        const groundGeo = new THREE.PlaneGeometry(lado, lado, divisiones, divisiones);
        groundGeo.rotateX(-Math.PI / 2);
        const pos = groundGeo.attributes.position;
        for (let i = 0; i < pos.count; i++) pos.setY(i, alturaTerreno(pos.getX(i), pos.getZ(i)));
        groundGeo.computeVertexNormals();
        // Un tono mas seco en lo alto de las colinas: se leen las formas de lejos.
        const colores = new Float32Array(pos.count * 3);
        // y las laderas empinadas mas oscuras (tierra y sombra): el pasto era tan
        // parejo que una colina de 40 m se veia plana.
        for (let i = 0; i < pos.count; i++) {
            const x = pos.getX(i), z = pos.getZ(i), y = pos.getY(i);
            const h = Math.min(1, y / 40);
            const pendiente = Math.min(1, Math.hypot(alturaTerreno(x + 2, z) - y, alturaTerreno(x, z + 2) - y) / 1.2);
            const luz = 1 - pendiente * 0.38;
            colores[i * 3] = (0.9 + h * 0.25 + pendiente * 0.12) * luz;
            colores[i * 3 + 1] = (0.95 + h * 0.08) * luz;
            colores[i * 3 + 2] = (0.88 - h * 0.3) * luz;
        }
        groundGeo.setAttribute('color', new THREE.BufferAttribute(colores, 3));
        const groundMat = reales ? this.materialSuelo(groundGeo, lado, reales)
            : new THREE.MeshStandardMaterial({ map: textures.grass, roughness: 1, vertexColors: true });
        const ground = new THREE.Mesh(groundGeo, groundMat);
        ground.receiveShadow = true;
        this.scene.add(ground);
        this.ground = ground;

        this.createRiver(textures.water);
        this.createRiverRocks();
        this.createPedestals();
        this.createCornucopia();
        this.createForest(textures.bark);
        this.createEnvironmentDetails(textures.bark);
        this.createAnimals();
        this.createBorderWall();
    }

    // ─────────────────────────────────────────────
    // CORNUCOPIA & WEAPONS
    // ─────────────────────────────────────────────
    createCornucopia() {
        // Positioned ahead of the pedestal ring (~45 units away)
        const OX = 0, OZ = -45;

        // Con realismo.js la cornucopia es de oro y bronce, como en la pelicula:
        // metal de verdad, con los rayones de una foto de chapa.
        const reales = this.materialesReales();
        const steel = reales ? reales.oro : new THREE.MeshStandardMaterial({ color: 0x3a4a55, metalness: 0.9, roughness: 0.2 });
        const dark = reales ? reales.bronce : new THREE.MeshStandardMaterial({ color: 0x1e2830, metalness: 0.85, roughness: 0.3 });
        const accent = reales ? reales.oroPulido : new THREE.MeshStandardMaterial({ color: 0x607080, metalness: 0.95, roughness: 0.1 });
        const woodMat = reales ? reales.madera : new THREE.MeshStandardMaterial({ color: 0x5c3a1e, roughness: 0.95 });
        const ironMat = new THREE.MeshStandardMaterial({ color: 0x9a9a9a, metalness: 0.8, roughness: 0.3 });
        const bladeMat = new THREE.MeshStandardMaterial({ color: 0xc8d0d8, metalness: 0.95, roughness: 0.1 });
        const stringMat = new THREE.MeshStandardMaterial({ color: 0xd2b48c, roughness: 1 });

        const g = new THREE.Group();
        g.position.set(OX, 0, OZ);

        const p = (mesh, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) => {
            mesh.position.set(x, y, z);
            mesh.rotation.set(rx, ry, rz);
            mesh.castShadow = true; mesh.receiveShadow = true;
            g.add(mesh); return mesh;
        };

        // ── Ground base slab ─────────────────────
        const losa = p(new THREE.Mesh(new THREE.BoxGeometry(24, 0.4, 14), reales ? reales.losa : new THREE.MeshStandardMaterial({ color: 0x4a4a4a, roughness: 0.9 })), 0, 0.2, 0);

        // ── Main horn body: tapered angular hull ──
        // We build the horn as a series of cross-section boxes that get smaller toward the tip
        // Front (mouth) is large and open, rear tapers to a spike

        // Floor of the horn
        p(new THREE.Mesh(new THREE.BoxGeometry(18, 0.5, 10), dark), -0.5, 1.5, 0);

        // Left wall panel (outer)
        p(new THREE.Mesh(new THREE.BoxGeometry(18, 6, 0.5), steel), -0.5, 4, -5, 0, 0, 0.18);

        // Right wall panel (outer)
        p(new THREE.Mesh(new THREE.BoxGeometry(18, 6, 0.5), steel), -0.5, 4, 5, 0, 0, -0.18);

        // Roof panel (slopes down from front to back)
        p(new THREE.Mesh(new THREE.BoxGeometry(18, 0.5, 10), dark), -0.5, 7.5, 0, 0.28, 0, 0);

        // Back wall (closes the horn)
        p(new THREE.Mesh(new THREE.BoxGeometry(0.6, 10, 12), steel), 8.5, 5, 0);

        // ── Spine fin (top center) ─────────────────
        // Large triangular fin running along top-center, tapering to a point at back
        // Approximated with boxes at decreasing height
        for (let i = 0; i < 8; i++) {
            const t = i / 7;
            const bx = 1.8 - t * 1.4;
            const bh = 5 - t * 4.5;
            const bz = -3 + i * 1.0;
            p(new THREE.Mesh(new THREE.BoxGeometry(bx, bh, 0.9), accent), -1 + t * 9, 7.5 + bh / 2 - 0.3, bz);
        }

        // ── Inner ceiling ribs (structural panels) ─
        for (let r = 0; r < 4; r++) {
            const xPos = -5 + r * 3.5;
            p(new THREE.Mesh(new THREE.BoxGeometry(0.3, 5, 9), dark), xPos, 5, 0, 0, 0, 0.12);
        }

        // ── Mouth arch pillars (front opening) ───
        // Left pillar
        p(new THREE.Mesh(new THREE.BoxGeometry(0.7, 9, 0.7), steel), -9.5, 4.5, -5);
        // Right pillar
        p(new THREE.Mesh(new THREE.BoxGeometry(0.7, 9, 0.7), steel), -9.5, 4.5, 5);
        // Top lintel
        p(new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.8, 12), accent), -9.5, 9, 0);

        // ── Sharp spike tip at rear ───────────────
        p(new THREE.Mesh(new THREE.ConeGeometry(1.2, 5, 5), steel), 11, 5, 0, 0, 0.4, Math.PI / 2);

        // ── Side accent panel lines (grooves) ─────
        for (let l = 0; l < 3; l++) {
            p(new THREE.Mesh(new THREE.BoxGeometry(16, 0.15, 0.15), accent), -0.5, 3 + l * 2, -5.3);
            p(new THREE.Mesh(new THREE.BoxGeometry(16, 0.15, 0.15), accent), -0.5, 3 + l * 2, 5.3);
        }

        // ── El cuerno de verdad ───────────────────
        // Las cajas de arriba eran un cuerno "a bloques". Ahora es un cuerno
        // liso que se afina y se enrosca hacia arriba en la punta, con anillos
        // en relieve, como el de la pelicula. Las cajas quedan (escondidas) y
        // los choques no cambian: las paredes invisibles son las mismas.
        g.children.forEach(c => { if (c !== losa) c.visible = false; });
        g.add(this.crearCuerno(steel));

        this.scene.add(g);

        // ── Register solid wall colliders ─────────
        // Left wall (z = OZ - 5 = -50)
        this.solidBoxes.push({ x1: OX - 10, x2: OX + 10, z1: OZ - 5.4, z2: OZ - 4.6, h: 10 });
        // Right wall (z = OZ + 5 = -40)
        this.solidBoxes.push({ x1: OX - 10, x2: OX + 10, z1: OZ + 4.6, z2: OZ + 5.4, h: 10 });
        // Back wall (x = OX + 8.5 = 8.5)
        this.solidBoxes.push({ x1: OX + 8.0, x2: OX + 10, z1: OZ - 6, z2: OZ + 6, h: 10 });
        // Front pillars (mouth entrance sides)
        this.solidBoxes.push({ x1: OX - 10.2, x2: OX - 9.0, z1: OZ - 5.6, z2: OZ - 4.4, h: 10 });
        this.solidBoxes.push({ x1: OX - 10.2, x2: OX - 9.0, z1: OZ + 4.4, z2: OZ + 5.6, h: 10 });

        // ── Weapon Crates scattered in front of Cornucopia ──
        const mr = this.materialesReales();   // tablas, listones y herrajes de foto
        const crateMat = mr ? mr.madera : new THREE.MeshStandardMaterial({ color: 0x7a5c2e, roughness: 0.9 });
        const crateEdge = mr ? mr.maderaOscura : new THREE.MeshStandardMaterial({ color: 0x4a3010, roughness: 0.95 });
        const crateIron = mr ? mr.herraje : new THREE.MeshStandardMaterial({ color: 0x888888, metalness: 0.6, roughness: 0.4 });

        const makeCrate = (x, z, type, icon) => {
            const wg = new THREE.Group();
            const wx = OX + x, wz = OZ + z;

            // Main box
            const box = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.75, 0.75), crateMat);
            box.position.y = 0.375; wg.add(box);
            // Horizontal plank lines front/back
            for (let i = 0; i < 2; i++) {
                const plank = new THREE.Mesh(new THREE.BoxGeometry(1.02, 0.05, 0.02), crateEdge);
                plank.position.set(0, 0.22 + i * 0.3, 0.375); wg.add(plank);
                const pb = plank.clone(); pb.position.z = -0.375; wg.add(pb);
            }
            // Vertical corner strips
            for (const xs of [-0.48, 0.48]) {
                const vert = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.77, 0.77), crateEdge);
                vert.position.set(xs, 0.375, 0); wg.add(vert);
            }
            // Iron corner brackets
            for (const xs of [-0.45, 0.45]) for (const zs of [-0.33, 0.33]) {
                const brkt = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.04, 0.04), crateIron);
                brkt.position.set(xs, 0.72, zs); wg.add(brkt);
            }
            // Lid
            const lid = new THREE.Mesh(new THREE.BoxGeometry(1.04, 0.08, 0.79), crateEdge);
            lid.position.y = 0.79; wg.add(lid);

            wg.position.set(wx, 0, wz);
            wg.rotation.y = (x * 3.7 + z * 1.3) % (Math.PI * 2); // pseudo-random angle
            if (mr) this.fundirConTexturas(wg);   // doce tablas y herrajes: una malla, 3 dibujados
            else Personaje.fundir(wg);   // doce tablas y herrajes: una sola malla
            wg.traverse(c => { if (c.isMesh) { c.castShadow = true; c.receiveShadow = true; } });
            this.scene.add(wg);
            this.vestirCajon(wg);   // el cajon de madera de verdad (Poly Haven)
            this.weaponItems.push({ mesh: wg, x: wx, z: wz, type, icon });
        };

        makeCrate(-8, 8, 'Bow', '🏹');
        makeCrate(6, 9, 'Bow', '🏹');
        makeCrate(2, 12, 'Bow', '🏹');
        makeCrate(-5, 10, 'Sword', '⚔️');
        makeCrate(9, 6, 'Sword', '⚔️');
        makeCrate(-10, 5, 'Sword', '⚔️');
        makeCrate(0, 13, 'Sword', '⚔️');
        makeCrate(-3, 7, 'Spear', '🗡️');
        makeCrate(7, 11, 'Spear', '🗡️');
        makeCrate(-7, 13, 'Spear', '🗡️');
        makeCrate(4, 8, 'Spear', '🗡️');
    }

    // Un cuerno: un tubo que sigue una curva (boca en x = -9.6, punta enroscada
    // hacia arriba atras) y se afina hacia la punta. Una sola malla.
    crearCuerno(material) {
        const curva = new THREE.CatmullRomCurve3([
            new THREE.Vector3(-9.6, 5.0, 0), new THREE.Vector3(-4, 4.7, 0), new THREE.Vector3(2, 4.9, 0),
            new THREE.Vector3(7, 5.9, 0), new THREE.Vector3(10.4, 7.9, 0.4), new THREE.Vector3(12, 10.4, 0.9),
            new THREE.Vector3(11.4, 12.6, 1.2), new THREE.Vector3(9.9, 13.4, 1.3),
        ]);
        const largo = 120, vueltas = 48;
        const geo = new THREE.TubeGeometry(curva, largo, 1, vueltas, false);
        const pos = geo.attributes.position, nor = geo.attributes.normal, P = new THREE.Vector3(), N = new THREE.Vector3();
        for (let i = 0; i <= largo; i++) {
            const t = i / largo;
            curva.getPointAt(t, P);
            // se afina hacia la punta; anillos en relieve cada tanto (y un labio en la boca)
            const anillo = Math.pow(Math.max(0, Math.cos(t * Math.PI * 16)), 10) * 0.05 * (1 - t);
            const labio = t < 0.015 ? 0.06 : 0;
            const r = (0.1 + 4.75 * Math.pow(1 - t, 1.35)) * (1 + anillo + labio);
            for (let j = 0; j <= vueltas; j++) {
                const k = i * (vueltas + 1) + j;
                N.fromBufferAttribute(nor, k);
                pos.setXYZ(k, P.x + N.x * r, P.y + N.y * r, P.z + N.z * r);
            }
        }
        geo.computeVertexNormals();
        const mat = material.clone();
        mat.side = THREE.DoubleSide;   // de adentro tambien se ve (la boca esta abierta)
        mat.envMapIntensity = 0.75;     // menos espejo: abajo reflejaba el cielo verdoso y parecia de vidrio
        mat.roughness = 0.38;
        if (mat.map) mat.map.repeat.set(6, 2);
        const cuerno = new THREE.Mesh(geo, mat);
        cuerno.castShadow = true; cuerno.receiveShadow = true;
        return cuerno;
    }

    // ─────────────────────────────────────────────
    // BORDER WALL
    // ─────────────────────────────────────────────
    createBorderWall() {
        const wallHeight = 80, wallThickness = 6, segments = 128;

        const canvas = document.createElement('canvas');
        canvas.width = 512; canvas.height = 512;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#484848'; ctx.fillRect(0, 0, 512, 512);
        for (let y = 0; y < 512; y += 32) { ctx.fillStyle = '#282828'; ctx.fillRect(0, y, 512, 3); }
        for (let y = 0; y < 512; y += 32) {
            const off = ((y / 32) % 2 === 0) ? 0 : 64;
            for (let x = off; x < 512; x += 128) { ctx.fillStyle = '#282828'; ctx.fillRect(x, y, 3, 32); }
        }
        for (let i = 0; i < 200; i++) {
            const s = Math.floor(Math.random() * 30 + 55);
            ctx.fillStyle = `rgba(${s},${s},${s},0.25)`;
            ctx.fillRect(Math.floor(Math.random() * 4) * 128 + 4, Math.floor(Math.random() * 16) * 32 + 4, 120, 26);
        }
        const stoneTex = new THREE.CanvasTexture(canvas);
        stoneTex.wrapS = stoneTex.wrapT = THREE.RepeatWrapping;
        stoneTex.repeat.set(32, 4);

        const wallGeo = new THREE.CylinderGeometry(
            this.arenaRadius + wallThickness, this.arenaRadius + wallThickness,
            wallHeight, segments, 1, true
        );
        // Con realismo.js el borde es un acantilado de roca de foto.
        const mr = this.materialesReales();
        if (mr) mr.pared.side = THREE.BackSide;
        const wall = new THREE.Mesh(wallGeo, mr ? mr.pared : new THREE.MeshStandardMaterial({
            map: stoneTex, color: 0x888888, roughness: 0.95, side: THREE.BackSide
        }));
        wall.position.y = wallHeight / 2 - 1;
        this.scene.add(wall);

        const capGeo = new THREE.RingGeometry(this.arenaRadius, this.arenaRadius + wallThickness, segments);
        const cap = new THREE.Mesh(capGeo, mr ? mr.tapa : new THREE.MeshStandardMaterial({ map: stoneTex, side: THREE.DoubleSide }));
        cap.rotation.x = -Math.PI / 2;
        cap.position.y = wallHeight - 1;
        this.scene.add(cap);
    }

    // ─────────────────────────────────────────────
    // RIVER
    // ─────────────────────────────────────────────
    createRiver(waterTex) {
        const points = [];
        for (let i = -this.arenaRadius; i <= this.arenaRadius; i += 20)
            points.push(new THREE.Vector3(i, 0.05, Math.sin(i / 150) * 120 + 350));

        const curve = new THREE.CatmullRomCurve3(points);
        this.riverCurve = curve;

        const riverWidth = 70, riverDepth = 15, segments = 250;

        const groundTex = this.generateTextures().grass.clone();
        groundTex.repeat.set(1, 10);

        // Build a ribbon following the curve
        const ribbon = (width, height) => {
            const verts = [], uvs = [], idx = [];
            for (let i = 0; i <= segments; i++) {
                const t = i / segments;
                const pos = curve.getPoint(t);
                const tan = curve.getTangent(t);
                const norm = new THREE.Vector3(-tan.z, 0, tan.x).normalize();
                const p1 = pos.clone().addScaledVector(norm, width / 2);
                const p2 = pos.clone().addScaledVector(norm, -width / 2);
                verts.push(p1.x, height, p1.z, p2.x, height, p2.z);
                uvs.push(t * 20, 0, t * 20, 1);
                if (i < segments) {
                    const a = i * 2, b = i * 2 + 1, c = (i + 1) * 2, d = (i + 1) * 2 + 1;
                    idx.push(a, b, c, b, d, c);
                }
            }
            const g = new THREE.BufferGeometry();
            g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
            g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
            g.setIndex(idx);
            g.computeVertexNormals();
            return g;
        };

        // Water surface
        // Con realismo.js: agua oscura y transparente que refleja el cielo, con
        // un oleaje fino que se mueve (updateDayNight), lecho de arena y barrancas de tierra.
        const mr = this.materialesReales();
        if (mr) this.aguaMat = mr.agua;
        const water = new THREE.Mesh(ribbon(riverWidth, 0.05), mr ? mr.agua : new THREE.MeshStandardMaterial({
            map: waterTex, color: 0x40e0d0, transparent: true, opacity: 0.65,
            roughness: 0.1, metalness: 0.3, side: THREE.DoubleSide
        }));
        this.scene.add(water);

        // Bottom
        const bottom = new THREE.Mesh(ribbon(riverWidth, -riverDepth), mr ? mr.lecho : new THREE.MeshStandardMaterial({
            map: groundTex, color: 0x2e3b18, roughness: 1, side: THREE.DoubleSide
        }));
        bottom.receiveShadow = true;
        this.scene.add(bottom);

        // Side walls
        const wallRibbon = (side) => {
            const verts = [], uvs = [], idx = [];
            for (let i = 0; i <= segments; i++) {
                const t = i / segments;
                const pos = curve.getPoint(t);
                const tan = curve.getTangent(t);
                const norm = new THREE.Vector3(-tan.z, 0, tan.x).normalize();
                const pTop = pos.clone().addScaledVector(norm, side * riverWidth / 2); pTop.y = 0.05;
                const pBot = pTop.clone(); pBot.y = -riverDepth;
                verts.push(pTop.x, pTop.y, pTop.z, pBot.x, pBot.y, pBot.z);
                uvs.push(t * 20, 0, t * 20, 1);
                if (i < segments) {
                    const a = i * 2, b = i * 2 + 1, c = (i + 1) * 2, d = (i + 1) * 2 + 1;
                    idx.push(a, b, c, b, d, c);
                }
            }
            const g = new THREE.BufferGeometry();
            g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
            g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
            g.setIndex(idx);
            g.computeVertexNormals();
            return g;
        };
        const wallMat = mr ? mr.barranca : new THREE.MeshStandardMaterial({ map: groundTex, color: 0x222211, roughness: 1, side: THREE.DoubleSide });
        this.scene.add(new THREE.Mesh(wallRibbon(1), wallMat));
        this.scene.add(new THREE.Mesh(wallRibbon(-1), wallMat));
    }

    // ─────────────────────────────────────────────
    // RIVER ROCKS
    // ─────────────────────────────────────────────
    createRiverRocks() {
        if (!this.riverCurve) return;
        const count = 1000;
        const rockGeo = new THREE.DodecahedronGeometry(1.0, 0);
        const mr = this.materialesReales();
        const rockMat = mr ? mr.roca : new THREE.MeshStandardMaterial({ color: 0x666666, roughness: 0.9 });
        const mesh = new THREE.InstancedMesh(rockGeo, rockMat, count);
        mesh.castShadow = false;

        const dummy = new THREE.Object3D();
        const azar = azarConSemilla(this.semilla + 1);
        const reales = [];   // las piedras de verdad (reales.js): alto, ancho y lugar de cada una
        for (let i = 0; i < count; i++) {
            const t = azar();
            const pos = this.riverCurve.getPoint(t);
            const side = (azar() - 0.5) * 110;

            // Submerged rocks in the trench bottom
            if (Math.abs(side) < 30) {
                const rx = pos.x + (azar() - 0.5) * 10;
                const rz = pos.z + side;
                const scale = 0.8 + azar() * 2.0;
                dummy.position.set(rx, -14.8, rz);
                dummy.scale.set(scale, scale * 0.5, scale);
                dummy.rotation.set(0, azar() * Math.PI, 0);
                dummy.updateMatrix();
                mesh.setMatrixAt(i, dummy.matrix);
                reales.push({ x: rx, z: rz, y: -15.2, ancho: 2 * scale, alto: 0.9 * scale, giro: dummy.rotation.y });
                // These are decorative only — no collision needed
                continue;
            }

            // Bank rocks (jumpable)
            const scale = 0.5 + azar() * 1.4;
            const rx = pos.x + (azar() - 0.5) * 15;
            const rz = pos.z + side;
            const rockH = scale * 0.5; // top surface height

            dummy.position.set(rx, rockH * 0.5, rz);
            dummy.scale.set(scale, scale * 0.6, scale);
            dummy.rotation.set(azar() * 0.4, azar() * Math.PI, azar() * 0.4);
            dummy.updateMatrix();
            mesh.setMatrixAt(i, dummy.matrix);

            // la de verdad: con la base algo enterrada y la punta donde se pisa (topY)
            reales.push({ x: rx, z: rz, y: -0.25 * scale, ancho: 1.8 * scale, alto: rockH + 0.25 * scale, giro: dummy.rotation.y });

            // Store top-of-rock height for collision
            const rock = { type: 'rock', x: rx, z: rz, r: scale * 0.85, topY: rockH };
            this.rockData.push(rock);
            this.addToSpatialHash(rx, rz, rock);
        }
        mesh.receiveShadow = true;
        this.scene.add(mesh);

        if (window.ArenaReal) window.ArenaReal.pieza('roca').then(p => {
            const q = new THREE.Quaternion(), Y = new THREE.Vector3(0, 1, 0);
            const items = reales.map(r => {
                const kx = r.ancho / Math.max(p.tam.x, p.tam.z), ky = r.alto / p.tam.y;
                return { x: r.x, z: r.z, m: new THREE.Matrix4().compose(new THREE.Vector3(r.x, r.y, r.z), q.setFromAxisAngle(Y, r.giro), new THREE.Vector3(kx, ky, kx)) };
            });
            this.plantarReales('roca', items, { lejos: 250, recibe: true });
            mesh.visible = false;
        }).catch(() => {});
    }

    // ─────────────────────────────────────────────
    // PEDESTALS
    // ─────────────────────────────────────────────
    createPedestals() {
        const count = 24, radius = 15;
        // la placa de lanzamiento: un disco de metal con el borde biselado (perfil girado)
        const geo = new THREE.LatheGeometry([
            new THREE.Vector2(0, -0.3), new THREE.Vector2(1.22, -0.3), new THREE.Vector2(1.26, -0.26),
            new THREE.Vector2(1.26, 0.18), new THREE.Vector2(1.2, 0.27), new THREE.Vector2(1.05, 0.3),
            new THREE.Vector2(0.95, 0.28), new THREE.Vector2(0.9, 0.3), new THREE.Vector2(0, 0.3),
        ], 40);
        const mr = this.materialesReales();
        const mat = mr ? mr.pedestal : new THREE.MeshStandardMaterial({ color: 0x666666, metalness: 0.6, roughness: 0.2 });
        // acero cepillado: menos espejo (liso reflejaba el cielo y parecia hielo)
        if (mr) { mat.color.set(0x7d8186); mat.roughness = 0.55; mat.metalness = 0.85; }
        for (let i = 0; i < count; i++) {
            const angle = (i / count) * Math.PI * 2;
            const px = Math.cos(angle) * radius, pz = Math.sin(angle) * radius;
            const ped = new THREE.Mesh(geo, mat);
            ped.position.set(px, 0.3, pz);
            ped.castShadow = true; ped.receiveShadow = true;
            this.scene.add(ped);
            this.pedestals.push({ x: px, z: pz, r: 1.2, h: 0.6 });
        }
    }

    // Miles de instancias (arboles, arbustos) repartidas en parcelas de 150 m.
    // Un InstancedMesh se dibuja ENTERO o no se dibuja: con los 3.500 arboles en
    // uno solo, la placa de video los procesaba todos en cada cuadro -- tambien
    // los de atras de la camara y otra vez para las sombras (2 millones de
    // triangulos). Partidos, lo que no esta a la vista ni en el recuadro de la
    // sombra se salta solo.
    repartirEnParcelas(geo, mat, items, opciones = {}) {
        const lado = opciones.lado || 250, grupos = new Map();
        items.forEach((it, i) => {
            const k = Math.floor((it.x + 700) / lado) * 100 + Math.floor((it.z + 700) / lado);
            if (!grupos.has(k)) grupos.set(k, []);
            grupos.get(k).push(i);
        });
        const lugar = new Array(items.length);
        lugar.parcelas = new Map();   // clave de la parcela -> su InstancedMesh (para cambiarla por la de verdad)
        for (const [k, indices] of grupos) {
            const im = new THREE.InstancedMesh(geo, mat, indices.length);
            lugar.parcelas.set(k, im);
            indices.forEach((i, j) => { im.setMatrixAt(j, items[i].m); lugar[i] = { mesh: im, indice: j }; });
            im.castShadow = !!opciones.sombra;
            im.receiveShadow = !!opciones.recibe;
            im.computeBoundingSphere();
            this.scene.add(im);
            // Lo chico (flores, ramas, arbustos) no se dibuja lejos: a 250 m una
            // flor es menos de un pixel y la niebla ya la tapo.
            if (opciones.lejos) (this.parcelasChicas = this.parcelasChicas || []).push({ im, lejos: opciones.lejos });
        }
        return lugar;
    }

    esconderLoLejano() {
        const ahora = performance.now();
        if ((!this.parcelasChicas && !this.parcelasLod) || ahora - (this.ultimoLejano || 0) < 400) return;
        this.ultimoLejano = ahora;
        const p = this.player.position;
        for (const { im, lejos } of this.parcelasChicas || []) {
            const c = im.boundingSphere;
            im.visible = Math.hypot(c.center.x - p.x, c.center.z - p.z) - c.radius < lejos;
        }
        // Arboles: los de verdad de cerca; los de antes (conos), solo de lejos,
        // donde la niebla ya no deja ver la diferencia y los de verdad costarian
        // millones de triangulos. En calidad baja, los de verdad llegan menos lejos.
        const baja = this.calidad && this.calidad.nivel === 0;
        for (const L of this.parcelasLod || []) {
            const cerca = Math.hypot(L.cx - p.x, L.cz - p.z) - L.r < (baja ? L.lod * 0.6 : L.lod);
            for (const im of L.reales) im.visible = cerca;
            for (const im of L.viejas) im.visible = !cerca;
        }
    }

    // Planta copias del modelo de verdad `clave` en parcelas (las mismas que
    // repartirEnParcelas, del mismo lado) y esconde las formas de esas parcelas.
    //   items: [{ x, z, m }] con la matriz para el modelo de verdad (m)
    //   op.viejas: lista de `lugar.parcelas` (Map) de las formas a reemplazar
    //   op.lado, op.sombra, op.lejos (no se dibuja mas lejos), op.lod (de lejos vuelven las formas)
    //   op.enlazar: las instancias quedan en el mismo orden que las viejas (ramas que se levantan)
    plantarReales(clave, items, op = {}) {
        const AR = window.ArenaReal;
        if (!AR || !items.length) return;
        AR.pieza(clave).then(p => {
            const lado = op.lado || 250, grupos = new Map();
            items.forEach((it, i) => {
                const k = Math.floor((it.x + 700) / lado) * 100 + Math.floor((it.z + 700) / lado);
                if (!grupos.has(k)) grupos.set(k, []);
                grupos.get(k).push(i);
            });
            const cero = new THREE.Matrix4().makeScale(0, 0, 0);
            for (const [k, indices] of grupos) {
                const ims = AR.plantar(p, indices.map(i => items[i].oculto && items[i].oculto() ? cero : items[i].m), this.scene, { sombra: op.sombra, recibe: op.recibe });
                const viejas = (op.viejas || []).map(mapa => mapa.get(k)).filter(Boolean);
                for (const v of viejas) v.userData.reales = (v.userData.reales || []).concat(ims);
                if (op.lod) {
                    const c = ims[0].boundingSphere;
                    (this.parcelasLod = this.parcelasLod || []).push({ reales: ims, viejas, cx: c.center.x, cz: c.center.z, r: c.radius, lod: op.lod });
                } else {
                    for (const v of viejas) { v.visible = false; v.userData.fuera = true; }
                    if (this.parcelasChicas) this.parcelasChicas = this.parcelasChicas.filter(e => !viejas.includes(e.im));
                    if (op.lejos) for (const im of ims) (this.parcelasChicas = this.parcelasChicas || []).push({ im, lejos: op.lejos });
                }
            }
            this.ultimoLejano = 0;   // que se acomode ya
        }).catch(e => console.warn('ArenaReal:', clave, e));
    }

    // ─────────────────────────────────────────────
    // FOREST
    // ─────────────────────────────────────────────
    createForest(barkTex) {
        const realCount = 3500; // Increased Tree Count
        const trunkGeo = new THREE.CylinderGeometry(0.4, 0.6, 1, 8);
        const leavesGeo = new THREE.ConeGeometry(3, 10, 8);
        const pineTrunkGeo = new THREE.CylinderGeometry(0.3, 0.5, 1, 8);
        const pineLeavesGeo = new THREE.SphereGeometry(4, 8, 8);

        // Con realismo.js: corteza de madera de foto y copas con hojas de foto.
        const mr = this.materialesReales();
        const trunkMat = mr ? mr.corteza : new THREE.MeshStandardMaterial({ map: barkTex });
        const leavesMat = mr ? mr.copa : new THREE.MeshStandardMaterial({ color: 0x1a451b });
        const pineLeavesMat = mr ? mr.copaPino : new THREE.MeshStandardMaterial({ color: 0x2d5a27 });

        const tipos = { trunk: [], leaves: [], pineTrunk: [], pineLeaves: [] };
        const reales = { pino: [], arbol: [] };   // donde va cada arbol de verdad (reales.js)

        const dummy = new THREE.Object3D();
        let reg = 0, pine = 0;
        // OJO: el orden de las llamadas a azar() es parte del formato. Si se
        // agrega una, hay que agregarla igual en mundo_arena.bosque().
        const azar = azarConSemilla(this.semilla);

        for (let i = 0; i < realCount; i++) {
            const angle = azar() * Math.PI * 2;
            const dist = 40 + azar() * (this.arenaRadius - 80);
            const x = Math.cos(angle) * dist, z = Math.sin(angle) * dist;
            const riverZ = Math.sin(x / 150) * 120 + 350;
            if (Math.abs(z - riverZ) < 60) { i--; continue; }

            const isPine = azar() > 0.5;
            let h = 1.0;
            const base = alturaTerreno(x, z) - 0.3;   // un poco enterrado: en una ladera no flota
            if (isPine) {
                h = 15 + azar() * 10;
                dummy.position.set(x, base + h / 2, z); dummy.scale.set(1, h, 1); dummy.rotation.set(0, 0, 0); dummy.updateMatrix();
                tipos.pineTrunk.push({ x, z, m: dummy.matrix.clone() });
                dummy.position.set(x, base + h, z); dummy.scale.set(1.5, 0.4, 1.5); dummy.updateMatrix();
                tipos.pineLeaves.push({ x, z, m: dummy.matrix.clone() });
                pine++;
            } else {
                h = 5.0 + azar() * 10.0;
                dummy.position.set(x, base + h / 2, z); dummy.scale.set(1, h, 1); dummy.rotation.set(0, 0, 0); dummy.updateMatrix();
                tipos.trunk.push({ x, z, m: dummy.matrix.clone() });
                dummy.position.set(x, base + h + 4, z); dummy.scale.set(1, 1, 1); dummy.updateMatrix();
                tipos.leaves.push({ x, z, m: dummy.matrix.clone() });
                reg++;
            }
            const tree = { type: 'tree', x, z, r: 0.8, h: h, isPine: isPine, base: base + 0.3 };
            this.forestData.push(tree);
            this.addToSpatialHash(x, z, tree);
            // El arbol de verdad, del mismo alto que el de formas (tronco + copa).
            // El giro sale de la posicion y no de azar(): el orden de azar() no se toca.
            const giro = (Math.sin(x * 12.9898 + z * 78.233) * 43758.5453 % 1) * Math.PI * 2;
            const alto = isPine ? h + 1.6 : h + 9;
            reales[isPine ? 'pino' : 'arbol'].push({ x, z, alto, giro, base });
        }
        // Parcelas de 100 m (no de 250): los arboles de verdad solo se dibujan
        // cerca y cada parcela se cambia entera por su version de formas de lejos.
        const P = { lado: 100 };
        const tronco = this.repartirEnParcelas(trunkGeo, trunkMat, tipos.trunk, P);
        const copa = this.repartirEnParcelas(leavesGeo, leavesMat, tipos.leaves, P);
        const troncoPino = this.repartirEnParcelas(pineTrunkGeo, trunkMat, tipos.pineTrunk, { sombra: true, ...P });
        const copaPino = this.repartirEnParcelas(pineLeavesGeo, pineLeavesMat, tipos.pineLeaves, { sombra: true, ...P });
        if (window.ArenaReal) {
            const AR = window.ArenaReal;
            // las medidas del modelo se conocen recien cuando llega: la matriz se arma ahi
            const armar = (clave, lista, ancho, viejas) => AR.pieza(clave).then(p => {
                const q = new THREE.Quaternion(), Y = new THREE.Vector3(0, 1, 0);
                const items = lista.map(t => {
                    const ky = t.alto / p.tam.y, kx = ky * ancho;
                    return { x: t.x, z: t.z, m: new THREE.Matrix4().compose(new THREE.Vector3(t.x, t.base, t.z), q.setFromAxisAngle(Y, t.giro), new THREE.Vector3(kx, ky, kx)) };
                });
                this.plantarReales(clave, items, { lado: 100, viejas, sombra: true, recibe: false, lod: 230 });
            }).catch(() => {});
            armar('pino', reales.pino, 0.6, [troncoPino.parcelas, copaPino.parcelas]);
            armar('arbol', reales.arbol, 0.85, [tronco.parcelas, copa.parcelas]);
        }
    }

    // ─────────────────────────────────────────────
    // ENVIRONMENT DETAILS (Bushes & Twigs)
    // ─────────────────────────────────────────────
    createEnvironmentDetails(barkTex) {
        const azar = azarConSemilla(this.semilla + 2);
        // Bushes: spheres of different sizes and greens
        const bushCount = 4000;
        const bushGeo = new THREE.SphereGeometry(1, 8, 8);
        const bushColors = [0x224411, 0x11330a, 0x334a1a];

        // Since different colors, we split bushes into 3 InstancedMeshes
        const mr = this.materialesReales();
        const bushMats = mr ? mr.arbustos : bushColors.map(c => new THREE.MeshStandardMaterial({ color: c, roughness: 1 }));

        // Flowers
        const flowerCount = 3000;
        const flowerGeo = new THREE.DodecahedronGeometry(0.3, 0);
        const flowerColors = [0xff2255, 0xffbb00, 0x55aaff, 0xdd55ff];
        const flowerMats = flowerColors.map(c => new THREE.MeshStandardMaterial({ color: c, roughness: 0.8 }));

        // Twigs: small cylinders
        const twigCount = 1500;
        const twigGeo = new THREE.CylinderGeometry(0.04, 0.04, 1, 6);
        const twigMat = mr ? mr.ramita : new THREE.MeshStandardMaterial({ color: 0x4a3a2a, roughness: 1 });
        const ramas = [];
        // donde va cada cosa de verdad (reales.js) y las parcelas de formas que reemplaza
        const reales = { arbusto: [], flores: [], rama: [] }, viejas = { arbusto: [], flores: [] };

        const dummy = new THREE.Object3D();

        // Place Bushes
        for (let i = 0; i < 3; i++) {
            const lista = [];
            for (let j = 0; j < Math.floor(bushCount / 3); j++) {
                const angle = azar() * Math.PI * 2;
                const dist = 30 + azar() * (this.arenaRadius - 60);
                const x = Math.cos(angle) * dist, z = Math.sin(angle) * dist;
                const riverZ = Math.sin(x / 150) * 120 + 350;
                if (Math.abs(z - riverZ) < 50) { j--; continue; }

                const s = 0.5 + azar() * 2.0;
                dummy.position.set(x, alturaTerreno(x, z) + s * 0.4, z);
                dummy.scale.set(s, s * 0.8, s);
                dummy.rotation.set(0, azar() * Math.PI, 0);
                dummy.updateMatrix();
                lista.push({ x, z, m: dummy.matrix.clone() });
                reales.arbusto.push({ x, z, y: alturaTerreno(x, z) - 0.1, ancho: 2 * s, giro: dummy.rotation.y });
            }
            viejas.arbusto.push(this.repartirEnParcelas(bushGeo, bushMats[i], lista, { lejos: 260 }).parcelas);
        }

        // Place Flowers
        for (let i = 0; i < 4; i++) {
            const lista = [];
            for (let j = 0; j < Math.floor(flowerCount / 4); j++) {
                const angle = azar() * Math.PI * 2;
                const dist = 30 + azar() * (this.arenaRadius - 60);
                const x = Math.cos(angle) * dist, z = Math.sin(angle) * dist;
                const riverZ = Math.sin(x / 150) * 120 + 350;
                if (Math.abs(z - riverZ) < 45) { j--; continue; }

                const s = 0.4 + azar() * 0.4;
                dummy.position.set(x, alturaTerreno(x, z) + 0.1, z);
                dummy.scale.set(s, s, s);
                dummy.rotation.set(azar() * Math.PI, azar() * Math.PI, azar() * Math.PI);
                dummy.updateMatrix();
                lista.push({ x, z, m: dummy.matrix.clone() });
                reales.flores.push({ x, z, y: alturaTerreno(x, z) - 0.02, alto: 0.25 + s * 0.5, giro: dummy.rotation.y * 2 });
            }
            viejas.flores.push(this.repartirEnParcelas(flowerGeo, flowerMats[i], lista, { lejos: 120 }).parcelas);
        }

        // Place Twigs
        for (let i = 0; i < twigCount; i++) {
            const angle = azar() * Math.PI * 2;
            const dist = 30 + azar() * (this.arenaRadius - 60);
            const x = Math.cos(angle) * dist, z = Math.sin(angle) * dist;
            const riverZ = Math.sin(x / 150) * 120 + 350;
            if (Math.abs(z - riverZ) < 40) { i--; continue; }

            const s = 0.5 + azar();
            dummy.position.set(x, alturaTerreno(x, z) + 0.05, z);
            dummy.scale.set(1, s, 1);
            dummy.rotation.set(Math.PI / 2, azar() * Math.PI, azar() * 0.5);
            dummy.updateMatrix();
            ramas.push({ x, z, m: dummy.matrix.clone() });
            reales.rama.push({ x, z, y: alturaTerreno(x, z) + 0.01, largo: s, giro: dummy.rotation.y * 2, i });

            // Store metadata for picking up
            this.environmentMeshData.twigs.push({ x, z, originalIndex: i, collected: false });
        }
        // Cada rama recuerda en que parcela y en que lugar quedo, para poder
        // "sacarla" al levantarla.
        const lugares = this.repartirEnParcelas(twigGeo, twigMat, ramas, { lejos: 120 });
        this.environmentMeshData.twigs.forEach((t, i) => { t.mesh = lugares[i].mesh; t.indice = lugares[i].indice; });
        this.twigInst = true;

        // Los de verdad (reales.js): arbustos y flores de Quaternius, ramas secas
        // de Poly Haven. Cada uno del tamaño del de formas, en el mismo lugar.
        if (window.ArenaReal) {
            const AR = window.ArenaReal, q = new THREE.Quaternion(), Y = new THREE.Vector3(0, 1, 0);
            const mat = (x, y, z, giro, k) => new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), q.setFromAxisAngle(Y, giro), new THREE.Vector3(k, k, k));
            AR.pieza('arbusto').then(p => this.plantarReales('arbusto',
                reales.arbusto.map(b => ({ x: b.x, z: b.z, m: mat(b.x, b.y, b.z, b.giro, b.ancho / Math.max(p.tam.x, p.tam.z)) })),
                { viejas: viejas.arbusto, lejos: 260 })).catch(() => {});
            AR.pieza('flores').then(p => this.plantarReales('flores',
                reales.flores.map(f => ({ x: f.x, z: f.z, m: mat(f.x, f.y, f.z, f.giro, f.alto / p.tam.y) })),
                { viejas: viejas.flores, lejos: 120 })).catch(() => {});
            const twigs = this.environmentMeshData.twigs;
            AR.pieza('rama').then(p => this.plantarReales('rama',
                reales.rama.map(r => ({ x: r.x, z: r.z, oculto: () => twigs[r.i].collected,
                    m: mat(r.x, r.y, r.z, r.giro, r.largo / Math.max(p.tam.x, p.tam.y, p.tam.z)) })),
                { viejas: [lugares.parcelas], lejos: 120 })).catch(() => {});
        }
    }

    // ─────────────────────────────────────────────
    // ANIMALS
    // ─────────────────────────────────────────────
    createRabbit() {
        const g = new THREE.Group();
        const body = new THREE.Mesh(new THREE.SphereGeometry(0.2, 8, 8), new THREE.MeshStandardMaterial({ color: 0x998877 }));
        body.scale.set(1.4, 1, 1);
        const head = new THREE.Mesh(new THREE.SphereGeometry(0.12, 8, 8), new THREE.MeshStandardMaterial({ color: 0x998877 }));
        head.position.set(0.18, 0.15, 0);
        const ears = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.2, 0.08), new THREE.MeshStandardMaterial({ color: 0xaa9988 }));
        ears.position.set(0.2, 0.3, 0);
        g.add(body, head, ears);
        return g;
    }

    createDeer() {
        const g = new THREE.Group();
        const body = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.5, 0.3), new THREE.MeshStandardMaterial({ color: 0x8b5a2b }));
        body.position.y = 0.8;
        const neck = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.5, 0.15), new THREE.MeshStandardMaterial({ color: 0x8b5a2b }));
        neck.position.set(0.3, 1.2, 0); neck.rotation.z = -0.4;
        const head = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.15, 0.15), new THREE.MeshStandardMaterial({ color: 0x8b5a2b }));
        head.position.set(0.45, 1.4, 0);
        const legs = [];
        for (let i = 0; i < 4; i++) {
            const leg = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.8, 0.08), new THREE.MeshStandardMaterial({ color: 0x5d3a1a }));
            leg.position.set(i < 2 ? 0.2 : -0.2, 0.4, i % 2 ? 0.1 : -0.1);
            legs.push(leg);
        }
        if (Math.random() > 0.5) {
            const antlers = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.4, 0.4), new THREE.MeshStandardMaterial({ color: 0x4a2a1a }));
            antlers.position.set(0.45, 1.65, 0); g.add(antlers);
        }
        g.add(body, neck, head, ...legs);
        return g;
    }

    // `cerca` = {x, z}: donde buscarle lugar (por defecto, el centro de la
    // arena). Antes salian todos entre 50 y 550 metros del centro repartidos en
    // un millon de metros cuadrados: uno podia jugar una ronda entera sin cruzar
    // un solo conejo. Ahora se amontonan donde se juega, y el sorteo se repite
    // si cae en el rio en vez de perder el animal.
    spawnAnimal(type, cerca = null) {
        const cx = cerca ? cerca.x : 0, cz = cerca ? cerca.z : 0;
        const maximo = cerca ? 140 : this.arenaRadius - 120;
        let x = 0, z = 0, sirve = false;
        for (let intento = 0; intento < 12 && !sirve; intento++) {
            const angle = Math.random() * Math.PI * 2;
            // Plano sobre el radio, no sobre el area: asi la cantidad por metro
            // cuadrado baja hacia el borde y en el centro, donde se juega,
            // siempre hay algo cerca (con el azar sobre el area quedaban todos
            // pegados al alambrado).
            const dist = (cerca ? 25 : 8) + Math.random() * maximo;
            x = cx + Math.cos(angle) * dist;
            z = cz + Math.sin(angle) * dist;
            const riverZ = Math.sin(x / 150) * 120 + 350;
            sirve = Math.abs(z - riverZ) >= 80 && Math.hypot(x, z) < this.arenaRadius - 30;
        }
        if (!sirve) return;

        const mesh = (type === 'rabbit' ? this.createRabbit() : this.createDeer());
        // un animal son siete u ocho piezas quietas entre si: fundido es una
        Personaje.fundir(mesh);
        this.vestirAnimal(mesh, type);
        mesh.position.set(x, alturaTerreno(x, z), z);
        this.scene.add(mesh);
        this.animals.push({
            mesh, type, state: 'idle', t: 0,
            pos: mesh.position.clone(), rot: Math.random() * Math.PI * 2,
            hp: (type === 'rabbit' ? 1 : 2),
            maxHp: (type === 'rabbit' ? 1 : 2),
            radius: (type === 'rabbit' ? 0.4 : 0.8),
            height: (type === 'rabbit' ? 0.5 : 1.6)
        });
    }

    // El animal de verdad: conejo (Poly by Google) y ciervo o ciervo macho con
    // huesos y animaciones (Quaternius). El grupo de formas sigue siendo el que
    // se mueve, choca y se caza; el modelo va adentro, mirando a +Z (para donde camina).
    vestirAnimal(mesh, type) {
        const AR = window.ArenaReal;
        if (!AR) return;
        if (type === 'rabbit') {
            this.vestir(mesh, 'conejo', { eje: 'max', ejeModelo: 'z', tam: 0.42, base: true });
            return;
        }
        AR.animal(Math.random() < 0.45 ? 'ciervoMacho' : 'ciervo', 1.75).then(A => {
            if (!mesh.parent) return;   // lo cazaron antes de que llegara
            mesh.traverse(o => { if (o.isMesh) o.visible = false; });
            A.raiz.rotation.y = 0;
            mesh.add(A.raiz);
            mesh.userData.anim = A;
            A.mixer.setTime(Math.random() * 3);
        }).catch(e => console.warn('ArenaReal: ciervo', e));
    }

    // Las animaciones de los ciervos de verdad: solo los que se ven y estan cerca.
    animarAnimalesReales(dt) {
        const yo = this.player.position;
        for (const a of this.animals) {
            const A = a.mesh.userData.anim;
            if (!A || !a.mesh.visible) continue;
            const p = a.mesh.position;
            if (Math.abs(p.x - yo.x) > 110 || Math.abs(p.z - yo.z) > 110) continue;
            if (a.state === 'fleeing') A.animar('Gallop', 1.1);
            else if (a.state === 'moving') A.animar('Walk', 1.2);
            else A.animar((Math.floor(p.x) & 1) ? 'Eating' : 'Idle', 1);
            A.mixer.update(dt);
        }
    }

    updateAnimalSpawning(dt) {
        this.animalSpawnTimer += dt;
        if (this.animalSpawnTimer >= 15) {
            this.animalSpawnTimer = 0;
            // Alrededor del jugador, no en cualquier rincon: los que aparecen a
            // 500 metros no los ve nadie. Con tope: sin el, a los pocos minutos
            // habia miles, y cada uno se dibuja aunque este lejos.
            const cerca = { x: this.player.position.x, z: this.player.position.z };
            for (let i = 0; i < 8 && this.animals.length < RealWorldSim.MAX_ANIMALES; i++) {
                this.spawnAnimal(Math.random() > 0.6 ? 'deer' : 'rabbit', cerca);
            }
        }
    }
    createAnimals() {
        for (let i = 0; i < 150; i++) this.spawnAnimal('rabbit');
        for (let i = 0; i < 70; i++) this.spawnAnimal('deer');
    }
    _unused_createAnimals() {
        const createRabbit = () => {
            const g = new THREE.Group();
            const body = new THREE.Mesh(new THREE.SphereGeometry(0.2, 8, 8), new THREE.MeshStandardMaterial({ color: 0x998877 }));
            body.scale.set(1.4, 1, 1);
            const head = new THREE.Mesh(new THREE.SphereGeometry(0.12, 8, 8), new THREE.MeshStandardMaterial({ color: 0x998877 }));
            head.position.set(0.18, 0.15, 0);
            const ears = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.2, 0.08), new THREE.MeshStandardMaterial({ color: 0xaa9988 }));
            ears.position.set(0.2, 0.3, 0);
            g.add(body, head, ears);
            return g;
        };

        const createDeer = () => {
            const g = new THREE.Group();
            const body = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.5, 0.3), new THREE.MeshStandardMaterial({ color: 0x8b5a2b }));
            body.position.y = 0.8;
            const neck = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.5, 0.15), new THREE.MeshStandardMaterial({ color: 0x8b5a2b }));
            neck.position.set(0.3, 1.2, 0); neck.rotation.z = -0.4;
            const head = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.15, 0.15), new THREE.MeshStandardMaterial({ color: 0x8b5a2b }));
            head.position.set(0.45, 1.4, 0);
            const legs = [];
            for (let i = 0; i < 4; i++) {
                const leg = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.8, 0.08), new THREE.MeshStandardMaterial({ color: 0x5d3a1a }));
                leg.position.set(i < 2 ? 0.2 : -0.2, 0.4, i % 2 ? 0.1 : -0.1);
                legs.push(leg);
            }
            // Antlers for some deer
            if (Math.random() > 0.5) {
                const antlers = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.4, 0.4), new THREE.MeshStandardMaterial({ color: 0x4a2a1a }));
                antlers.position.set(0.45, 1.65, 0); g.add(antlers);
            }
            g.add(body, neck, head, ...legs);
            return g;
        };

        // Spawn 100 Rabbits
        for (let i = 0; i < 100; i++) {
            const angle = Math.random() * Math.PI * 2;
            const dist = 50 + Math.random() * (this.arenaRadius - 100);
            const x = Math.cos(angle) * dist, z = Math.sin(angle) * dist;

            // Avoid river during spawn
            const riverZ = Math.sin(x / 150) * 120 + 350;
            if (Math.abs(z - riverZ) < 80) { i--; continue; }

            const mesh = createRabbit();
            mesh.position.set(x, alturaTerreno(x, z), z);
            this.scene.add(mesh);
            this.animals.push({
                mesh, type: 'rabbit', state: 'idle', t: 0,
                pos: mesh.position.clone(), rot: Math.random() * Math.PI * 2,
                hp: 1, maxHp: 1, radius: 0.4, height: 0.5
            });
        }

        // Spawn 50 Deer
        for (let i = 0; i < 50; i++) {
            const angle = Math.random() * Math.PI * 2;
            const dist = 50 + Math.random() * (this.arenaRadius - 100);
            const x = Math.cos(angle) * dist, z = Math.sin(angle) * dist;

            // Avoid river during spawn
            const riverZ = Math.sin(x / 150) * 120 + 350;
            if (Math.abs(z - riverZ) < 80) { i--; continue; }

            const mesh = createDeer();
            mesh.position.set(x, alturaTerreno(x, z), z);
            this.scene.add(mesh);
            this.animals.push({
                mesh, type: 'deer', state: 'idle', t: 0,
                pos: mesh.position.clone(), rot: Math.random() * Math.PI * 2,
                hp: 2, maxHp: 2, radius: 0.8, height: 1.6
            });
        }
    }

    // ─────────────────────────────────────────────
    // ANIMAL AI
    // ─────────────────────────────────────────────
    updateAnimals(dt) {
        // Los lejanos no se dibujan (a 200 m un conejo no se ve, pero se dibujaba)
        const yo = this.player.position;
        for (const a of this.animals) {
            const p = a.mesh.position;
            a.mesh.visible = Math.abs(p.x - yo.x) < 200 && Math.abs(p.z - yo.z) < 200;
        }
        for (const a of this.animals) {
            // Los que no se ven tampoco piensan: con doscientos animales, buscar
            // arboles alrededor de cada uno, todos los cuadros, se nota.
            if (!a.mesh.visible) continue;
            const distToPlayer = a.mesh.position.distanceTo(this.player.position);
            a.t -= dt;

            // Simple State Machine
            if (a.t <= 0) {
                if (a.state === 'idle') {
                    a.state = 'moving';
                    a.t = 2 + Math.random() * 5;
                    a.targetRot = Math.random() * Math.PI * 2;
                } else {
                    a.state = 'idle';
                    a.t = 1 + Math.random() * 3;
                }
            }

            // Fear logic
            if (distToPlayer < 15 && this.isSprinting) {
                a.state = 'fleeing';
                a.t = 3;
                // Move away from player
                const dir = a.mesh.position.clone().sub(this.player.position).normalize();
                a.targetRot = Math.atan2(dir.x, dir.z);
            }

            if (a.state === 'moving' || a.state === 'fleeing') {
                const speed = (a.type === 'deer' ? (a.state === 'fleeing' ? 12 : 3) : (a.state === 'fleeing' ? 6 : 2)) * dt;

                // Smooth rotation
                a.rot += (a.targetRot - a.rot) * 0.1;
                a.mesh.rotation.y = a.rot;

                const vx = Math.sin(a.rot) * speed;
                const vz = Math.cos(a.rot) * speed;

                // Procedural Hop for rabbits
                const sueloAnimal = alturaTerreno(a.mesh.position.x, a.mesh.position.z);
                a.mesh.position.y = sueloAnimal + (a.type === 'rabbit' ? Math.abs(Math.sin(performance.now() * 0.01)) * 0.4 : 0);

                a.mesh.position.x += vx;
                a.mesh.position.z += vz;

                // River avoidance logic
                const xr = a.mesh.position.x;
                const zr = a.mesh.position.z;
                const riverZ = Math.sin(xr / 150) * 120 + 350;
                const distToRiver = Math.abs(zr - riverZ);

                if (distToRiver < 70) {
                    // Too close to river! Step back and turn around
                    a.mesh.position.x -= vx * 1.5;
                    a.mesh.position.z -= vz * 1.5;

                    // If still too close (e.g. pushing in), force push away
                    if (Math.abs(a.mesh.position.z - riverZ) < 65) {
                        const pushDir = zr > riverZ ? 1 : -1;
                        a.mesh.position.z += pushDir * 2;
                    }

                    a.targetRot = Math.atan2(a.mesh.position.x - (a.mesh.position.x + vx), a.mesh.position.z - riverZ) + (Math.random() - 0.5);
                    a.targetRot += Math.PI; // Pick a general away direction
                    a.t = 1; // pause shortly
                }

                // Tree/Rock collision for animals
                const nearby = this.getNearbyObjects(a.mesh.position.x, a.mesh.position.z);
                for (const obj of nearby) {
                    const dx = a.mesh.position.x - obj.x;
                    const dz = a.mesh.position.z - obj.z;
                    const rSum = obj.r + 0.6; // animal radius approx
                    if (dx * dx + dz * dz < rSum * rSum) {
                        a.mesh.position.x -= vx;
                        a.mesh.position.z -= vz;
                        a.targetRot += Math.PI * 0.5 + Math.random(); // Turn away
                        break;
                    }
                }

                // Arena boundary check
                if (a.mesh.position.length() > this.arenaRadius - 20) {
                    a.targetRot += Math.PI; // turn around
                }
            } else {
                a.mesh.position.y = alturaTerreno(a.mesh.position.x, a.mesh.position.z); // settle to ground
            }
        }
    }

    // ─────────────────────────────────────────────
    // TEXTURES
    // ─────────────────────────────────────────────
    generateTextures() {
        const createTex = (drawFn, w = 512, h = 512) => {
            const canvas = document.createElement('canvas');
            canvas.width = w; canvas.height = h;
            drawFn(canvas.getContext('2d'));
            const tex = new THREE.CanvasTexture(canvas);
            tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
            // Filtrado anisotropico: el pasto visto de costado, a lo lejos, deja
            // de ser una mancha borrosa.
            tex.anisotropy = this.renderer ? this.renderer.capabilities.getMaxAnisotropy() : 1;
            tex.colorSpace = THREE.SRGBColorSpace;
            return tex;
        };

        const grass = createTex(ctx => {
            ctx.fillStyle = '#3a5a2a'; ctx.fillRect(0, 0, 512, 512);
            for (let i = 0; i < 4000; i++) {
                ctx.fillStyle = `rgba(0,0,0,${Math.random() * 0.1})`;
                ctx.fillRect(Math.random() * 512, Math.random() * 512, 2, 2);
            }
        });
        grass.repeat.set(150, 150);

        const water = createTex(ctx => {
            ctx.fillStyle = '#40e0d0'; ctx.fillRect(0, 0, 512, 512);
            ctx.strokeStyle = 'rgba(255,255,255,0.5)'; ctx.lineWidth = 4;
            for (let i = 0; i < 40; i++) {
                ctx.beginPath(); const y = Math.random() * 512; ctx.moveTo(0, y);
                for (let x = 0; x < 512; x += 20) ctx.lineTo(x, y + (Math.random() - 0.5) * 15);
                ctx.stroke();
            }
        });
        water.repeat.set(1, 15);

        const bark = createTex(ctx => {
            ctx.fillStyle = '#4a332a'; ctx.fillRect(0, 0, 512, 512);
            ctx.fillStyle = '#2a1a10';
            for (let i = 0; i < 50; i++) ctx.fillRect(Math.random() * 512, 0, 2 + Math.random() * 3, 512);
        });

        return { grass, water, bark };
    }

    // ─────────────────────────────────────────────
    // UPDATE
    // ─────────────────────────────────────────────
    // Todo detenido hasta que el servidor diga que la ronda empezo.
    mundoCongelado() {
        return !!(this.red && this.red.fase === 'espera');
    }

    update() {
        if (!this.simulationRunning || this._isDead) return;

        const dt = Math.min(this.clock.getDelta(), 0.05);

        // ── 0. Mundo quieto: antes de empezar y en la cuenta ──
        // En linea, mientras la partida no arranca (fase "espera") NADA se
        // mueve: ni el reloj del dia, ni los animales, ni el jugador. Antes se
        // podia recorrer la arena esperando a un amigo y se llegaba a la ronda
        // muerto de hambre, de noche y lejos del pedestal.
        const congelado = this.mundoCongelado();
        if (this.isCountdownActive || congelado) {
            // Can look around, but NOT move or starve
            this.player.rotationY -= this.mouse.x;
            this.player.rotationX -= this.mouse.y;
            this.player.rotationX = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, this.player.rotationX));
            this.mouse.x = 0; this.mouse.y = 0;

            // Si se congelo con el arco cargado, se suelta la cuerda (el
            // mouseup no dispara mientras todo esta quieto).
            if (this.isCharging) { this.isCharging = false; this.updateCharge(dt); }
            // dt 0: el sol y el cielo se pintan igual, pero la hora no avanza.
            this.updateDayNight(0);
            this.updateFOV(dt);
            this.updateAudio(dt);
            this.updateCamera(this.player.height);
            this.animatePlayerMesh(false, false, false, false, dt);
            return;
        }

        // ── 1. Update Crouch State first ────────────────
        this.player.isCrouching = !!this.keys['shift'];
        const currentHeight = this.player.isCrouching ? this.player.crouchHeight : this.player.height;

        // ── 2. Global World State (Always Update) ───────
        this.updateSurvival(dt);
        this.updateAnimals(dt);
        this.animarAnimalesReales(dt);
        this.updateAnimalSpawning(dt);
        this.updateProjectiles(dt);
        this.updateDayNight(dt);
        this.updateFOV(dt);
        this.updateCampfires(dt);
        this.updateCharge(dt);
        this.updateDrinkAnim(dt);
        this.checkNearWeapon();
        this.updateAudio(dt);

        // ── 3. Player Movement & Physics ────────────────
        if (this.isClimbing) {
            // Rotation (Look around)
            this.player.rotationY -= this.mouse.x;
            this.player.rotationX -= this.mouse.y;
            this.player.rotationX = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, this.player.rotationX));
            this.mouse.x = 0; this.mouse.y = 0;

            // ── Sticky Attachment ─────────────────────
            if (this.climbingTreePos) {
                const dx = this.player.position.x - this.climbingTreePos.x;
                const dz = this.player.position.z - this.climbingTreePos.z;
                const angle = Math.atan2(dz, dx);
                const snapDist = 0.85;
                this.player.position.x = this.climbingTreePos.x + Math.cos(angle) * snapDist;
                this.player.position.z = this.climbingTreePos.z + Math.sin(angle) * snapDist;
            }

            const climbSpeed = 5 * dt;
            if (this.keys['w']) this.player.position.y += climbSpeed;
            if (this.keys['s']) this.player.position.y -= climbSpeed;

            // ── Height Limit (Stay on trunk, below leaves) ──
            let maxH = 25;
            if (this.climbingTreePos) {
                // Pine leaves (sphere) start at h - 4. Regular leaves (cone) start at h - 1.
                // We leave a small extra buffer so the camera doesn't clip into leaves at all.
                const leavesOffset = this.climbingTreePos.isPine ? 4.8 : 1.8;
                maxH = (this.climbingTreePos.base || 0) + this.climbingTreePos.h - leavesOffset;
            }
            this.player.position.y = Math.min(this.player.position.y, maxH + currentHeight);

            // Exit if reached floor
            const groundY = alturaTerreno(this.player.position.x, this.player.position.z);
            if (this.player.position.y < groundY + currentHeight + 0.1) {
                this.exitClimb();
                this.player.position.y = groundY + currentHeight;
                this.player.isOnGround = true;
            }

            this.animatePlayerMesh(false, false, false, false, dt);
            this.updateCamera(currentHeight);
            return;
        }

        // Normal rotation
        this.player.rotationY -= this.mouse.x;
        this.player.rotationX -= this.mouse.y;
        this.player.rotationX = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, this.player.rotationX));
        this.mouse.x = 0; this.mouse.y = 0;

        // ── Water detection ──────────────────────
        const riverZCenter = Math.sin(this.player.position.x / 150) * 120 + 350;
        const waterSurface = 0.05;
        const distToRiver = Math.abs(this.player.position.z - riverZCenter);
        const overRiver = distToRiver < 35;
        const inWater = overRiver && (this.player.position.y <= waterSurface + this.player.height + 0.3);

        // Horizontal Movement
        const moveDir = new THREE.Vector3();
        if (this.keys['w']) moveDir.z -= 1;
        if (this.keys['s']) moveDir.z += 1;
        if (this.keys['a']) moveDir.x -= 1;
        if (this.keys['d']) moveDir.x += 1;

        const isMoving = moveDir.lengthSq() > 0;
        if (isMoving) {
            let spd = this.player.speed;
            if (this.player.isCrouching) spd *= 0.5;
            if (this.isSprinting && !this.player.isCrouching) spd *= 1.9;
            if (inWater && this.player.position.y < waterSurface - 0.5) spd *= 0.55;

            moveDir.normalize().multiplyScalar(spd);
            moveDir.applyAxisAngle(new THREE.Vector3(0, 1, 0), this.player.rotationY);

            const nextX = this.player.position.x + moveDir.x;
            const nextZ = this.player.position.z + moveDir.z;

            if (nextX * nextX + nextZ * nextZ < this.arenaRadius * this.arenaRadius) {
                let col = false;
                const pR = 0.4;
                const pFeet = this.player.position.y - currentHeight;

                const nearby = this.getNearbyObjects(nextX, nextZ);
                for (const obj of nearby) {
                    const dx = nextX - obj.x, dz = nextZ - obj.z;
                    if (dx * dx + dz * dz < (obj.r + pR) ** 2) {
                        if (obj.type === 'tree') {
                            if (pFeet > -1) { col = true; break; }
                        } else if (obj.type === 'rock') {
                            if (pFeet < obj.topY + 0.05 && this.player.position.y < obj.topY + currentHeight + 0.4) {
                                col = true; break;
                            }
                        }
                    }
                }

                if (!col) {
                    for (const p of this.pedestals) {
                        const dx = nextX - p.x, dz = nextZ - p.z;
                        if (dx * dx + dz * dz < (pR + p.r) ** 2 && this.player.position.y < p.h + 0.15) { col = true; break; }
                    }
                }
                if (!col) {
                    for (const b of this.solidBoxes) {
                        if (nextX >= b.x1 - pR && nextX <= b.x2 + pR && nextZ >= b.z1 - pR && nextZ <= b.z2 + pR && this.player.position.y < b.h) { col = true; break; }
                    }
                }

                if (!col) {
                    this.player.position.x = nextX;
                    this.player.position.z = nextZ;
                }
            }
        }
        this.animatePlayerMesh(isMoving, this.player.isCrouching, this.isSprinting, this.player.isSwimming || false, dt);

        // Vertical physics
        let groundY = alturaTerreno(this.player.position.x, this.player.position.z);
        for (const p of this.pedestals) {
            const dx = this.player.position.x - p.x, dz = this.player.position.z - p.z;
            if (dx * dx + dz * dz < p.r * p.r) { groundY = p.h; break; }
        }
        for (const r of this.getNearbyObjects(this.player.position.x, this.player.position.z)) {
            if (r.type === 'rock') {
                const dx = this.player.position.x - r.x, dz = this.player.position.z - r.z;
                if (dx * dx + dz * dz < r.r * r.r * 0.7) {
                    if (r.topY > groundY) groundY = r.topY;
                }
            }
        }

        if (inWater) {
            this.player.isOnGround = false;
            const waterBaseY = waterSurface + currentHeight;

            // Sinking/Floating Logic
            const gravityInWater = 0.08 * dt; // Slow sinking
            const swimPower = 0.4 * dt;    // Floating up power

            if (this.keys[' ']) {
                this.player.verticalVelocity += swimPower;
                if (this.player.verticalVelocity > 0.15) this.player.verticalVelocity = 0.15;
            } else {
                this.player.verticalVelocity -= gravityInWater;
            }

            // Viscosity / Damping
            this.player.verticalVelocity *= Math.pow(0.5, dt * 8);
            this.player.position.y += this.player.verticalVelocity;

            // Floor of the river
            const riverFloorY = -14.8 + currentHeight;
            if (this.player.position.y < riverFloorY) {
                this.player.position.y = riverFloorY;
                this.player.verticalVelocity = 0;
            }

            // Surface limit (can't leap too high)
            const maxSurfaceY = waterSurface + currentHeight + 0.4;
            if (this.player.position.y > maxSurfaceY) {
                this.player.position.y = maxSurfaceY;
                this.player.verticalVelocity = 0;
            }

            // Set Swimming State (if body is deep enough)
            this.player.isSwimming = (this.player.position.y < waterSurface + currentHeight - 0.2);

            this.updateCamera(currentHeight);
            if (this.sun) { this.sun.target.position.set(this.player.position.x, 0, this.player.position.z); this.sun.target.updateMatrixWorld(); }
            return;
        } else {
            this.player.isSwimming = false;
        }

        const baseY = groundY + currentHeight;
        // Bajando una ladera se sigue pegado al piso (no se sale volando a cada paso).
        if (this.player.isOnGround && this.player.position.y > baseY + 0.12 && this.player.position.y < baseY + 0.9
            && this.player.verticalVelocity <= 0) this.player.position.y = baseY;
        if (this.player.isOnGround && this.player.position.y > baseY + 0.12) this.player.isOnGround = false;
        if (this.keys[' '] && this.player.isOnGround) {
            this.player.verticalVelocity = 0.26;
            this.player.isOnGround = false;
        }
        if (!this.player.isOnGround) {
            this.player.verticalVelocity -= 0.012;
            this.player.position.y += this.player.verticalVelocity;
        }
        if (this.player.position.y <= baseY) {
            this.player.position.y = baseY;
            this.player.verticalVelocity = 0;
            this.player.isOnGround = true;
        }

        if (this.sun) {
            this.sun.target.position.set(this.player.position.x, 0, this.player.position.z);
            this.sun.target.updateMatrixWorld();
        }
        this.updateCamera(currentHeight);
    }

    updateDayNight(dt) {
        this.dayCycleTime = (this.dayCycleTime + dt) % this.totalCycleDuration;
        const cyclePercent = this.dayCycleTime / this.totalCycleDuration;
        const angle = cyclePercent * Math.PI * 2;

        // Rotation: Sun rises in East (+X), sets in West (-X)
        // angle 0 = sunrise, angle PI/2 = noon, angle PI = sunset
        const radius = 600;
        let sunX = Math.cos(angle) * radius;
        let sunY = Math.sin(angle) * radius;
        const dayFactorSol = Math.max(0, Math.sin(angle));
        // La luna sale del lado opuesto: arriba cuando el sol esta abajo.
        const moonFactor = Math.max(0, -Math.sin(angle));
        if (!this.cielo) this.crearCieloNocturno();
        // De noche, la MISMA luz que hace de sol pasa a ser la luna: azulada,
        // mas debil y con sombras. Dos luces con sombra serian el doble de caras
        // en una maquina floja, y nunca estan las dos arriba a la vez.
        const esNoche = moonFactor > dayFactorSol;
        if (esNoche) { sunX = -sunX; sunY = -sunY; }

        // La luz VIAJA CON EL JUGADOR. Antes estaba clavada en un punto fijo del
        // mundo mientras su objetivo seguia al jugador, asi que al alejarse del
        // centro la sombra se proyectaba desde cada vez mas lejos y habia que
        // abarcar la arena entera para no dejarlo afuera. Poniendola siempre a
        // 250 unidades del jugador, en la DIRECCION del sol, la sombra sale
        // igual (la direccion es lo que se ve) y el recuadro puede ser chico.
        const dx = sunX, dy = sunY, dz = esNoche ? -150 : 150;
        const largo = Math.hypot(dx, dy, dz) || 1;
        const px = this.player ? this.player.position.x : 0;
        const pz = this.player ? this.player.position.z : 0;
        const D = 250;
        this.sun.position.set(px + (dx / largo) * D, (dy / largo) * D, pz + (dz / largo) * D);

        // Intensity
        const dayFactor = dayFactorSol; // 1 at noon, 0 at night
        // Cerca del horizonte la luz se apaga del todo: asi el cambio de sol a
        // luna no da un salto de direccion con la luz prendida.
        const lunaLuz = Math.min(1, moonFactor * 2.5);
        this.sun.intensity = esNoche ? lunaLuz * 0.62 : dayFactor * 1.5;
        // Antes la noche tenia 0.05 de ambiente: negro total, no se veia ni el
        // arbol de enfrente. Con la luna hay un relleno azul tenue.
        this.ambientLight.intensity = 0.07 + dayFactor * 0.5 + lunaLuz * 0.1;
        this.hemiLight.intensity = 0.06 + dayFactor * 0.5 + lunaLuz * 0.22;
        this.hemiLight.color.setRGB(0.74 + 0.0 * dayFactor, 0.85, 1.0);

        // Sun color (warmer during sunrise/sunset)
        const sunsetFactor = Math.pow(1 - Math.abs(dayFactor - 0.5) * 2, 2);
        if (esNoche) this.sun.color.setRGB(0.62, 0.72, 1.0);
        else this.sun.color.setHSL(0.1, 0.5 * sunsetFactor, 1.0);
        this.actualizarCieloNocturno(sunX, sunY, esNoche, moonFactor);
        this.esNocheSonido = esNoche;

        // Sky / Fog Colors
        const skyDay = new THREE.Color(0x87ceeb);
        const skyNight = new THREE.Color(0x0b1430);   // azul noche, no negro
        const currentSky = skyNight.clone().lerp(skyDay, dayFactor);

        // Apply sunset tint
        const sunSetColor = new THREE.Color(0xff7744);
        currentSky.lerp(sunSetColor, sunsetFactor * 0.4 * dayFactor);

        // El cielo ahora es el domo, no un color de fondo. Se le pintan las dos
        // puntas del degradado: el horizonte con el color de la hora, y el cenit
        // mas oscuro y saturado, que es lo que hace que el cielo tenga fondo.
        if (this.skyColors) {
            this.skyColors.horizonte.copy(currentSky);
            this.skyColors.cenit.copy(currentSky)
                .lerp(new THREE.Color(0x1b4c96), 0.55 * dayFactor + 0.25);
        }
        // La foto del cielo aparece con el dia y se tiñe al amanecer/atardecer.
        if (this.cieloFoto && this.cieloFoto.mapa.value) {
            const f = Math.min(1, Math.max(0, (dayFactor - 0.04) / 0.3));
            this.cieloFoto.fuerza.value = f * f * (3 - 2 * f);
            this.cieloFoto.tinte.value.setRGB(1, 1, 1)
                .lerp(new THREE.Color(1.0, 0.62, 0.42), sunsetFactor * 0.55)
                .multiplyScalar(0.55 + 0.45 * dayFactor);
        }
        // El agua corre: el relieve de la superficie se desliza despacio.
        if (this.aguaMat && this.aguaMat.normalMap) {
            this.aguaMat.normalMap.offset.x += dt * 0.012;
            this.aguaMat.normalMap.offset.y += dt * 0.004;
        }

        // El reflejo del cielo se vuelve a tomar cada tanto, no en cada cuadro:
        // el cielo cambia despacio con la hora, y fotografiar seis caras por
        // cuadro seria pagar seis dibujados de mas para algo que casi no se
        // mueve. Cada dos segundos el cambio no se percibe.
        if (this.cubeCam) {
            this.envAcum = (this.envAcum || 0) + dt;
            if (this.envAcum > 2) {
                this.envAcum = 0;
                // Solo el cielo entra en el reflejo: el resto se apaga un
                // instante. Si no, cada arbol cercano se copiaria en el metal.
                const visibles = [];
                this.scene.children.forEach(o => {
                    if (o !== this.skyDome && o !== this.cubeCam && o.visible) {
                        visibles.push(o); o.visible = false;
                    }
                });
                if (this.player) this.cubeCam.position.set(this.player.position.x, 20, this.player.position.z);
                this.cubeCam.update(this.renderer, this.scene);
                visibles.forEach(o => { o.visible = true; });
                this.scene.environment = this.cubeRT.texture;
            }
        }

        // El domo viaja con el jugador. Quieto en el origen, caminando 600
        // unidades hasta el borde de la arena el horizonte se le iria de lado y
        // el cielo quedaria torcido.
        if (this.skyDome && this.player) {
            this.skyDome.position.set(this.player.position.x, 0, this.player.position.z);
        }

        if (this.scene.fog) {
            // La niebla toma el color del HORIZONTE, no el del cielo entero: es
            // lo que hace que lo lejano se funda con el fondo en vez de
            // recortarse contra el. Y de noche cierra mas, que es cuando la
            // distancia deberia dar miedo.
            this.scene.fog.color.copy(currentSky);
            this.scene.fog.density = 0.0026 + (1 - dayFactor) * 0.0028;
        }
    }

    // La luna (disco + halo) y las estrellas. Viajan con el jugador, como el domo.
    crearCieloNocturno() {
        const grupo = new THREE.Group();
        const disco = new THREE.Mesh(new THREE.SphereGeometry(32, 24, 16),
            new THREE.MeshBasicMaterial({ color: 0xf2f0e6, fog: false }));
        // manchas (los "mares") para que se lea como luna y no como un foco
        const mares = new THREE.MeshBasicMaterial({ color: 0xc9c6bb, fog: false });
        [[8, 6, 29], [-10, -4, 29], [2, -12, 29.5]].forEach(([x, y, z], i) => {
            const m = new THREE.Mesh(new THREE.SphereGeometry(7 + i * 2, 10, 8), mares);
            m.position.set(x, y, z); m.scale.z = 0.25;
            disco.add(m);
        });
        const lienzo = document.createElement('canvas');
        lienzo.width = lienzo.height = 128;
        const c = lienzo.getContext('2d');
        const g = c.createRadialGradient(64, 64, 8, 64, 64, 64);
        g.addColorStop(0, 'rgba(200,215,255,0.55)'); g.addColorStop(1, 'rgba(200,215,255,0)');
        c.fillStyle = g; c.fillRect(0, 0, 128, 128);
        const halo = new THREE.Sprite(new THREE.SpriteMaterial({
            map: new THREE.CanvasTexture(lienzo), transparent: true, depthWrite: false,
            blending: THREE.AdditiveBlending, fog: false,
        }));
        halo.scale.set(320, 320, 1);
        const luna = new THREE.Group();
        luna.add(halo, disco);

        const n = 1400, pos = new Float32Array(n * 3);
        const azar = azarConSemilla(7);
        for (let i = 0; i < n; i++) {
            const a = azar() * Math.PI * 2, h = 0.08 + azar() * 0.92;
            const r = Math.sqrt(1 - h * h);
            pos.set([Math.cos(a) * r * 1300, h * 1300, Math.sin(a) * r * 1300], i * 3);
        }
        const geoEstrellas = new THREE.BufferGeometry();
        geoEstrellas.setAttribute('position', new THREE.BufferAttribute(pos, 3));
        const estrellas = new THREE.Points(geoEstrellas, new THREE.PointsMaterial({
            color: 0xffffff, size: 1.6, sizeAttenuation: false, transparent: true,
            opacity: 0, depthWrite: false, fog: false,
        }));
        grupo.add(luna, estrellas);
        grupo.traverse(o => { o.frustumCulled = false; o.renderOrder = -1; });
        this.scene.add(grupo);
        this.cielo = { grupo, luna, estrellas };
    }

    actualizarCieloNocturno(x, y, esNoche, moonFactor) {
        const cielo = this.cielo;
        if (!cielo || !this.player) return;
        cielo.grupo.position.set(this.player.position.x, 0, this.player.position.z);
        // la luna, en la direccion opuesta al sol, a 1200 unidades (adentro del domo)
        const lx = -Math.cos(this.dayCycleTime / this.totalCycleDuration * Math.PI * 2);
        const ly = -Math.sin(this.dayCycleTime / this.totalCycleDuration * Math.PI * 2);
        const largo = Math.hypot(lx, ly, 0.25) || 1;
        cielo.luna.position.set(lx / largo * 1200, ly / largo * 1200, -0.25 / largo * 1200);
        cielo.luna.lookAt(0, 0, 0);
        cielo.luna.visible = ly > -0.1;
        cielo.estrellas.material.opacity = Math.min(1, moonFactor * 2.2) * 0.9;
        cielo.estrellas.visible = moonFactor > 0.01;
    }

    // ─────────────────────────────────────────────
    // CAMERA
    // ─────────────────────────────────────────────
    updateCamera(currentHeight) {
        if (this.cameraMode === 'first') {
            this.camera.position.copy(this.player.position);
            if (this.playerMesh) this.playerMesh.visible = false;
        } else {
            // Third person
            if (this.playerMesh) {
                this.playerMesh.visible = true;
                // player.position.y is the HEAD position (position + height)
                // feet are at player.position.y - currentHeight
                const feetY = this.player.position.y - currentHeight;
                this.playerMesh.position.set(
                    this.player.position.x,
                    feetY,              // mesh y=0 is feet, so this places feet at ground
                    this.player.position.z
                );
                this.playerMesh.rotation.y = this.player.rotationY + Math.PI;
            }

            // Camera behind & above
            const offset = new THREE.Vector3(0, 2.2, 5);
            offset.applyAxisAngle(new THREE.Vector3(0, 1, 0), this.player.rotationY);
            this.camera.position.set(
                this.player.position.x + offset.x,
                this.player.position.y - currentHeight + 2.5,
                this.player.position.z + offset.z
            );
            this.camera.lookAt(
                this.player.position.x,
                this.player.position.y - currentHeight + 1.2,
                this.player.position.z
            );
            return;
        }

        this.camera.rotation.order = 'YXZ';
        this.camera.rotation.y = this.player.rotationY;
        this.camera.rotation.x = this.player.rotationX;
    }

    // ─────────────────────────────────────────────
    // LOOP
    // ─────────────────────────────────────────────
    setupMinimap() {
        this.minimapCanvas = document.getElementById('minimap');
        this.minimapCtx = this.minimapCanvas ? this.minimapCanvas.getContext('2d') : null;
        // View range: 1/3 of full arena radius
        this.minimapViewRange = this.arenaRadius * 1.05; // Extend to full arena
    }

    // ─────────────────────────────────────────────
    // STARTING INVENTORY
    // ─────────────────────────────────────────────
    setupStartingInventory() {
        const startItems = [
            { type: 'Knife', icon: '🔪' },   // slot 0
            { type: 'Bottle', icon: '🧴' },   // slot 1
            { type: 'Lighter', icon: '🔥' },   // slot 2
        ];

        startItems.forEach((item, idx) => {
            this.inventory[idx] = { type: item.type, icon: item.icon };
            const slotEl = document.getElementById('inv-' + idx);
            if (slotEl) {
                slotEl.querySelector('.inv-slot-icon').textContent = item.icon;
                slotEl.querySelector('.inv-slot-name').textContent = item.type;
            }
        });

        // Equip slot 0 (Knife) as the active weapon
        this.activeSlot = 0;
        document.querySelectorAll('.inv-slot').forEach((s, i) =>
            s.classList.toggle('active', i === 0));
        this.equipWeapon(0);
    }

    renderMinimap() {
        const canvas = this.minimapCanvas;
        const ctx = this.minimapCtx;
        if (!ctx || !canvas) return;

        const W = canvas.width;   // 180
        const H = canvas.height;  // 180
        const cx = W / 2, cy = H / 2;
        const R = W / 2;          // circle radius in pixels
        const range = this.minimapViewRange; // world units visible from center

        const toScreen = (wx, wz) => {
            const dx = wx - this.player.position.x;
            const dz = wz - this.player.position.z;
            // +rotationY rotates world so the player's view direction always faces UP
            const rot = this.player.rotationY;
            const rx = dx * Math.cos(rot) - dz * Math.sin(rot);
            const rz = dx * Math.sin(rot) + dz * Math.cos(rot);
            return {
                x: cx + (rx / range) * R,
                y: cy + (rz / range) * R
            };
        };

        // ── Clip circle ──────────────────────────
        ctx.save();
        ctx.clearRect(0, 0, W, H);
        ctx.beginPath();
        ctx.arc(cx, cy, R, 0, Math.PI * 2);
        ctx.clip();

        // ── Background (dark forest) ─────────────
        ctx.fillStyle = '#1a2d12';
        ctx.fillRect(0, 0, W, H);

        // ── Arena border ─────────────────────────
        const borderPx = toScreen(
            this.player.position.x + this.arenaRadius,
            this.player.position.z
        );
        const borderRadius = Math.abs(borderPx.x - cx);
        ctx.beginPath();
        ctx.arc(cx, cy, Math.min(borderRadius * 1.0, R - 2), 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(231, 76, 60, 0.5)';
        ctx.lineWidth = 1.5;
        ctx.stroke();

        // ── River ─────────────────────────────────
        if (this.riverCurve) {
            ctx.beginPath();
            const steps = 80;
            let first = true;
            for (let i = 0; i <= steps; i++) {
                const pt = this.riverCurve.getPoint(i / steps);
                const s = toScreen(pt.x, pt.z);
                if (s.x < -R || s.x > W + R || s.y < -R || s.y > H + R) { first = true; continue; }
                if (first) { ctx.moveTo(s.x, s.y); first = false; }
                else ctx.lineTo(s.x, s.y);
            }
            ctx.strokeStyle = 'rgba(64,224,208,0.75)';
            ctx.lineWidth = 6;
            ctx.lineJoin = 'round';
            ctx.stroke();
        }

        // ── Trees (sample) ────────────────────────
        const treeDotR = 1.5;
        ctx.fillStyle = 'rgba(40, 100, 40, 0.6)';
        const stride = 4; // draw every Nth tree for performance
        for (let i = 0; i < this.forestData.length; i += stride) {
            const t = this.forestData[i];
            const dx = t.x - this.player.position.x;
            const dz = t.z - this.player.position.z;
            if (dx * dx + dz * dz > range * range) continue; // outside view
            const s = toScreen(t.x, t.z);
            ctx.beginPath();
            ctx.arc(s.x, s.y, treeDotR, 0, Math.PI * 2);
            ctx.fill();
        }

        // ── Campfires ────────────────────────────
        for (const cf of this.campfires) {
            if (!cf.isLit) continue;
            const s = toScreen(cf.x, cf.z);
            if (s.x < 0 || s.x > W || s.y < 0 || s.y > H) continue;

            const pulse = (Math.sin(performance.now() * 0.01) + 1) / 2;
            ctx.beginPath();
            ctx.arc(s.x, s.y, 4 + pulse * 4, 0, Math.PI * 2);
            ctx.fillStyle = `rgba(255, 100, 0, ${0.4 + pulse * 0.4})`;
            ctx.fill();

            ctx.beginPath();
            ctx.arc(s.x, s.y, 2.5, 0, Math.PI * 2);
            ctx.fillStyle = '#ffcc00';
            ctx.fill();
        }

        // ── Pedestals ────────────────────────────
        ctx.fillStyle = 'rgba(200,180,80,0.85)';
        for (const p of this.pedestals) {
            const dx = p.x - this.player.position.x;
            const dz = p.z - this.player.position.z;
            if (dx * dx + dz * dz > range * range) continue;
            const s = toScreen(p.x, p.z);
            ctx.beginPath();
            ctx.arc(s.x, s.y, 3, 0, Math.PI * 2);
            ctx.fill();
        }

        // ── Otros tributos (en linea) ──────────────
        if (this.red) this.red.dibujarEnMinimapa(ctx, toScreen);

        // ── Player dot ────────────────────────────
        // Always center
        ctx.save();
        ctx.translate(cx, cy);

        // Direction cone (FOV indicator)
        const fovAngle = Math.PI / 3; // 60°
        const coneLen = 22;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.arc(0, 0, coneLen, -Math.PI / 2 - fovAngle / 2, -Math.PI / 2 + fovAngle / 2);
        ctx.closePath();
        ctx.fillStyle = 'rgba(255,255,255,0.12)';
        ctx.fill();

        // Player circle
        ctx.beginPath();
        ctx.arc(0, 0, 5, 0, Math.PI * 2);
        ctx.fillStyle = '#e74c3c';
        ctx.fill();
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 1.5;
        ctx.stroke();

        // Arrow (facing direction = up on minimap since map rotates with player)
        ctx.beginPath();
        ctx.moveTo(0, -9);
        ctx.lineTo(-4, -3);
        ctx.lineTo(4, -3);
        ctx.closePath();
        ctx.fillStyle = '#fff';
        ctx.fill();

        ctx.restore();

        // ── Subtle vignette ──────────────────────
        const grad = ctx.createRadialGradient(cx, cy, R * 0.6, cx, cy, R);
        grad.addColorStop(0, 'transparent');
        grad.addColorStop(1, 'rgba(0,0,0,0.55)');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, W, H);

        ctx.restore();
    }

    // Cada 2 s mira cuantos cuadros por segundo salen y ajusta la resolucion:
    // baja rapido (una sola medicion mala) y sube despacio (tres buenas), porque
    // cambiarla a cada rato se nota mas que una resolucion un poco menor.
    medirCalidad() {
        const c = this.calidad;
        if (!c) return;
        c.cuadros++;
        const ahora = performance.now();
        if (ahora - c.desde < 2000) return;
        const fps = c.cuadros * 1000 / (ahora - c.desde);
        c.fps = fps;
        c.cuadros = 0; c.desde = ahora;
        if (!c.auto || document.hidden) return;
        // baja rapido (una medicion mala) y sube despacio (tres buenas): prender
        // o apagar las sombras recompila los materiales y eso mismo da un tiron
        if (fps < 45 && c.nivel > 0) { c.subidas = 0; this.aplicarCalidad(c.nivel - 1); }
        else if (fps > 58 && c.nivel < c.niveles.length - 1) { if (++c.subidas >= 3) { c.subidas = 0; this.aplicarCalidad(c.nivel + 1); } }
        else c.subidas = 0;
    }

    aplicarCalidad(nivel) {
        const c = this.calidad;
        const n = c.niveles[nivel];
        c.nivel = nivel;
        this.renderer.setPixelRatio(n.dpr);
        this.renderer.setSize(window.innerWidth, window.innerHeight);
        this.sun.castShadow = n.sombras;
        if (n.sombras && this.sun.shadow.mapSize.x !== n.mapa) {
            this.sun.shadow.mapSize.set(n.mapa, n.mapa);
            if (this.sun.shadow.map) { this.sun.shadow.map.dispose(); this.sun.shadow.map = null; }
        }
        // (la distancia de vision NO se acorta: el domo del cielo esta a 1400 m
        // y con la camara mas corta el cielo quedaba negro; lo lejano ya lo
        // esconden la niebla y esconderLoLejano)
    }

    ciclarCalidad() {
        const c = this.calidad;
        // Auto -> Alta -> Media -> Baja -> Auto
        if (c.auto) { c.auto = false; this.aplicarCalidad(2); }
        else if (c.nivel > 0) this.aplicarCalidad(c.nivel - 1);
        else { c.auto = true; this.aplicarCalidad(1); }
        try { localStorage.setItem('thearena_calidad', c.auto ? 'auto' : String(c.nivel)); } catch (e) { }
        this.showItemMsg(`🎚️ Calidad: ${c.auto ? 'Automática' : c.niveles[c.nivel].nombre}`);
    }

    render() {
        if (this.renderer && this.scene && this.camera)
            this.renderer.render(this.scene, this.camera);
        this.renderMinimap();
    }

    loop() {
        this.update();
        this.moverBrazosFP();
        if (this.red) this.red.cuadro();
        this.esconderLoLejano();
        this.medirCalidad();
        this.render();
        requestAnimationFrame(() => this.loop());
    }

    // ─────────────────────────────────────────────
    // AIM / ZOOM
    // ─────────────────────────────────────────────
    setAiming(on) {
        this.isAiming = on;
        const overlay = document.getElementById('aim-overlay');
        if (overlay) overlay.classList.toggle('active', on);
    }

    updateFOV(dt) {
        const target = this.isAiming ? this.aimFOV : this.normalFOV;
        this.currentFOV += (target - this.currentFOV) * Math.min(1, dt * 14);
        if (this.camera) {
            this.camera.fov = this.currentFOV;
            this.camera.updateProjectionMatrix();
        }
    }

    // ─────────────────────────────────────────────
    // CHARGE
    // ─────────────────────────────────────────────
    updateCharge(dt) {
        const fill = document.getElementById('charge-bar-fill');
        const wrap = document.getElementById('charge-wrap');

        if (!this.isCharging) {
            this.chargeAmount = 0;
            if (wrap) wrap.style.opacity = '0';
            if (fill) fill.style.width = '0%';
            // Handle recoil animation
            if (this.weaponRecoil > 0) {
                this.weaponRecoil = Math.max(0, this.weaponRecoil - dt * 3);
                if (this.weaponRecoil === 0) this.equipWeapon(this.activeSlot);
            }
            return;
        }

        const elapsed = (performance.now() - this.chargeStart) / 1000;
        this.chargeAmount = Math.min(1, elapsed / this.maxChargeTime);

        if (wrap) wrap.style.opacity = '1';
        if (fill) {
            fill.style.width = (this.chargeAmount * 100) + '%';
            // Color: green → yellow → red
            const r = Math.round(40 + this.chargeAmount * 215);
            const g = Math.round(200 - this.chargeAmount * 160);
            fill.style.background = `linear-gradient(90deg,rgb(${r},${g},0),rgb(${Math.min(255, r + 30)},${Math.max(0, g + 20)},0))`;
        }

        // Visual: nudge held weapon backward as charge builds (bow-draw feel)
        if (this.heldWeaponMesh) {
            const kick = this.chargeAmount * 0.06;
            this.heldWeaponMesh.position.z += kick * 0.04;
        }
    }

    // ─────────────────────────────────────────────
    // FIRE
    // ─────────────────────────────────────────────
    fireWeapon() {
        const item = this.inventory[this.activeSlot];
        if (!item) return;

        const power = Math.max(0.15, this.chargeAmount);
        this.chargeAmount = 0;

        // Melee weapons (Sword / Knife)
        if (item.type === 'Sword' || item.type === 'Knife') {
            this.weaponRecoil = 0.25;
            if (this.heldWeaponMesh) {
                this.heldWeaponMesh.rotation.x -= 0.6; // swing animation
                setTimeout(() => { if (this.heldWeaponMesh) this.heldWeaponMesh.rotation.x += 0.6; }, 150);
            }

            if (this.red) this.red.golpe(item.type);
            if (this.meshParts.personaje) Personaje.accion(this.meshParts.personaje, 'tajo');
            this.playSound('swing', item.type === 'Sword' ? 0.8 : 0.6);
            const range = item.type === 'Sword' ? 3.5 : 2.2;
            const dmg = item.type === 'Sword' ? 1.0 : 0.6; // 2 hits with sword = 2hp (deer)

            // Hit detection for animals
            const dir = new THREE.Vector3();
            this.camera.getWorldDirection(dir);
            for (let j = this.animals.length - 1; j >= 0; j--) {
                const a = this.animals[j];
                const dx = a.mesh.position.x - this.player.position.x;
                const dz = a.mesh.position.z - this.player.position.z;
                const d2 = dx * dx + dz * dz;

                if (d2 < range * range) {
                    // Check if in front of player
                    const toA = a.mesh.position.clone().sub(this.player.position).normalize();
                    if (dir.dot(toA) > 0.4) {
                        a.hp -= dmg;
                        this.playSound('hitFlesh', 0.8);
                        if (a.hp <= 0) {
                            this.killAnimal(a, j);
                        } else {
                            this.showItemMsg(`💥 Golpe! (${a.type} ${Math.ceil(a.hp)} HP)`);
                        }
                        break; // only hit one per swing
                    }
                }
            }
            return;
        }

        const projGroup = this.construirProyectil(item.type);
        if (!projGroup) return;
        // ── Position & orient ─────────────────────
        const eyeY = this.player.position.y + (this.player.isCrouching ? this.player.crouchHeight * 0.85 : this.player.height * 0.85);
        const start = this.player.position.clone();
        start.y = eyeY;

        const dir = new THREE.Vector3();
        this.camera.getWorldDirection(dir);
        // Offset spawn slightly forward so it doesn't clip the player
        start.addScaledVector(dir, 1.0);

        projGroup.position.copy(start);
        // lookAt(pos - dir) makes +Z point backward so -Z (tip) faces forward
        const lookTarget = start.clone().sub(dir);
        projGroup.lookAt(lookTarget);

        const baseSpeed = item.type === 'Bow' ? 52 : 38;
        const velocity = dir.clone().multiplyScalar(baseSpeed * power);

        projGroup.traverse(c => { if (c.isMesh) { c.castShadow = true; } });
        this.scene.add(projGroup);

        this.projectiles.push({
            mesh: projGroup,
            velocity,
            life: 0,
            maxLife: 8,
            type: item.type
        });
        if (this.meshParts.personaje) Personaje.accion(this.meshParts.personaje, 'tiro');
        this.playSound(item.type === 'Bow' ? 'bow' : 'throw', 0.4 + power * 0.5);
        // El vuelo que CUENTA lo calcula el servidor; este es el que se ve.
        if (this.red) this.red.tiro(item.type, start, velocity);

        // Weapon recoil kick
        this.weaponRecoil = 0.20;
        this.equipWeapon(this.activeSlot); // re-attach so recoil restores position
    }

    // La flecha o la lanza, sin posicion. La usan el tiro propio y los tiros de
    // los otros tributos que llegan por la red.
    construirProyectil(tipo) {
        const item = { type: tipo };
        const projGroup = new THREE.Group();
        const woodMat = new THREE.MeshStandardMaterial({ color: 0x7a4a18, roughness: 0.9 });
        const ironMat = new THREE.MeshStandardMaterial({ color: 0xc0c8d0, metalness: 0.95, roughness: 0.1 });

        if (item.type === 'Bow') {
            const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 1.0, 6), woodMat);
            shaft.rotation.x = Math.PI / 2;
            const tip = new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.28, 5), ironMat);
            tip.rotation.x = -Math.PI / 2;
            tip.position.z = -0.64;
            // Fletching
            const fletchMat = new THREE.MeshStandardMaterial({ color: 0xcc3333, side: THREE.DoubleSide });
            for (let i = 0; i < 3; i++) {
                const f = new THREE.Mesh(new THREE.PlaneGeometry(0.22, 0.07), fletchMat);
                f.position.set(0, 0, 0.45);
                f.rotation.z = (i / 3) * Math.PI * 2;
                f.position.y += Math.sin((i / 3) * Math.PI * 2) * 0.05;
                f.position.x += Math.cos((i / 3) * Math.PI * 2) * 0.05;
                projGroup.add(f);
            }
            projGroup.add(shaft, tip);
        } else if (item.type === 'Spear') {
            const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 2.2, 7), woodMat);
            shaft.rotation.x = Math.PI / 2;
            const tip = new THREE.Mesh(new THREE.ConeGeometry(0.11, 0.50, 6), ironMat);
            tip.rotation.x = -Math.PI / 2;
            tip.position.z = -1.35;
            const butt = new THREE.Mesh(new THREE.ConeGeometry(0.055, 0.12, 6), ironMat);
            butt.rotation.x = Math.PI / 2;
            butt.position.z = 1.21;
            projGroup.add(shaft, tip, butt);
        }

        else return null;
        // Una flecha son cinco piezas; con los bots tirando cada dos segundos se
        // juntaban cientos clavadas en el pasto. Fundida es una sola.
        Personaje.fundir(projGroup);
        projGroup.traverse(c => { if (c.isMesh) { c.castShadow = false; } });
        // la flecha y la lanza de verdad, apuntando a -Z como las de antes
        if (window.ArenaReal) this.vestir(projGroup, item.type === 'Bow' ? 'flecha' : 'lanza', { eje: 'z', ejeModelo: 'y', giro: [-Math.PI / 2, 0, 0] });
        return projGroup;
    }

    // Un tiro de otro tributo: solo se ve. El daño lo reparte el servidor.
    tiroAjeno(tipo, pos, vel) {
        const m = this.construirProyectil(tipo);
        if (!m) return;
        m.position.set(pos[0], pos[1], pos[2]);
        const v = new THREE.Vector3(vel[0], vel[1], vel[2]);
        m.lookAt(m.position.clone().sub(v));
        this.scene.add(m);
        this.projectiles.push({ mesh: m, velocity: v, life: 0, maxLife: 8, type: tipo, ajeno: true });
        this.playSound(tipo === 'Bow' ? 'bow' : 'throw', 0.7, m.position);
    }

    // ─────────────────────────────────────────────
    // PROJECTILE PHYSICS
    // ─────────────────────────────────────────────
    updateProjectiles(dt) {
        const GRAVITY = -9;
        const GROUND_Y = 0.05;   // flat terrain surface
        // 15 s clavada y no 60: con doce tributos tirando, en un minuto habia
        // cientos de flechas en el piso y cada una se dibuja (tambien la sombra).
        const STICK_LIFE = 15;     // seconds stuck before removal
        const FADE_START = 12;     // start fading 3s before removal
        const MAX_CLAVADAS = 50;   // y nunca mas que estas: las mas viejas se van primero
        let clavadas = 0;
        for (let i = this.projectiles.length - 1; i >= 0; i--) {
            const p = this.projectiles[i];
            if (!p.stuck) continue;
            if (++clavadas > MAX_CLAVADAS) { this.scene.remove(p.mesh); this.projectiles.splice(i, 1); }
        }

        for (let i = this.projectiles.length - 1; i >= 0; i--) {
            const p = this.projectiles[i];
            p.life += dt;

            // ── Already stuck ────────────────────────────
            if (p.stuck) {
                if (p.life > FADE_START) {
                    const frac = (p.life - FADE_START) / (STICK_LIFE - FADE_START);
                    const opacity = Math.max(0, 1 - frac);
                    p.mesh.traverse(c => {
                        if (c.isMesh && c.material) {
                            c.material.transparent = true;
                            c.material.opacity = opacity;
                        }
                    });
                }
                if (p.life > STICK_LIFE) {
                    this.scene.remove(p.mesh);
                    this.projectiles.splice(i, 1);
                }
                continue;
            }

            // ── In flight ───────────────────────────────
            p.velocity.y += GRAVITY * dt;
            p.mesh.position.addScaledVector(p.velocity, dt);

            // Three.js Object3D.lookAt(target) makes +Z point TOWARD target.
            // Our tip is at local -Z (z = -0.64 / -1.35).
            // To make the tip (-Z) lead the flight we need -Z → velocity direction,
            // i.e. +Z → opposite of velocity.  So we look at (pos - velocity).
            if (p.velocity.lengthSq() > 0.01) {
                const tailPt = p.mesh.position.clone().sub(p.velocity);
                p.mesh.lookAt(tailPt);
            }

            // ── Collision detection ──────────────────────
            // Helper: embed tip into surface and freeze
            const stickIt = (embedLen) => {
                // tip direction = -Z in world space
                const tipDir = new THREE.Vector3(0, 0, -1).applyQuaternion(p.mesh.quaternion);
                p.mesh.position.addScaledVector(tipDir, embedLen);
                p.velocity.set(0, 0, 0);
                p.stuck = true;
                p.life = 0;       // restart counter from landing
            };

            let hit = false;

            // 1. Ground / pedestal
            let groundHere = GROUND_Y + alturaTerreno(p.mesh.position.x, p.mesh.position.z);
            for (const ped of this.pedestals) {
                const dx = p.mesh.position.x - ped.x;
                const dz = p.mesh.position.z - ped.z;
                if (dx * dx + dz * dz < ped.r * ped.r)
                    groundHere = Math.max(groundHere, ped.h);
            }
            if (p.mesh.position.y <= groundHere) {
                p.mesh.position.y = groundHere;
                stickIt(0.18);   // embed tip 18 cm into ground
                this.playSound('hitGround', 0.6, p.mesh.position);
                hit = true;
            }

            // 2. Tree trunks
            if (!hit) {
                const nearby = this.getNearbyObjects(p.mesh.position.x, p.mesh.position.z);
                for (const obj of nearby) {
                    if (obj.type !== 'tree') continue;
                    const dx = p.mesh.position.x - obj.x;
                    const dz = p.mesh.position.z - obj.z;
                    const trunkR = Math.min(obj.r * 0.45, 0.55); // trunk is narrower than crown
                    if (dx * dx + dz * dz < trunkR * trunkR && p.mesh.position.y < (obj.base || 0) + 7) {
                        stickIt(0.12);   // embed tip into bark
                        this.playSound('hitWood', 0.7, p.mesh.position);
                        hit = true;
                        break;
                    }
                }
            }

            // 3. Animals
            if (!hit && !p.ajeno) {
                for (let j = this.animals.length - 1; j >= 0; j--) {
                    const a = this.animals[j];
                    const dx = p.mesh.position.x - a.mesh.position.x;
                    const dz = p.mesh.position.z - a.mesh.position.z;
                    const dy = p.mesh.position.y - (a.mesh.position.y + a.height * 0.5);

                    const distSq = dx * dx + dz * dz + dy * dy;
                    if (distSq < a.radius * a.radius) {
                        const dmg = p.type === 'Spear' ? 2 : 1;
                        a.hp -= dmg;

                        // Impact effect: small red flash or just stick it
                        stickIt(0.05);
                        this.playSound('hitFlesh', 0.7, p.mesh.position);
                        hit = true;

                        if (a.hp <= 0) {
                            this.killAnimal(a, j);
                        }
                        break;
                    }
                }
            }

            // 4. Fell into abyss
            if (!hit && p.mesh.position.y < -20) {
                this.scene.remove(p.mesh);
                this.projectiles.splice(i, 1);
            }
        }
    }

    killAnimal(animal, index) {
        this.scene.remove(animal.mesh);
        if (animal.type === 'rabbit') {
            this.spawnLoot('Muslo', '🍗', animal.mesh.position.x, animal.mesh.position.z, 5);
        } else if (animal.type === 'deer') {
            this.spawnLoot('Costilla', '🍖', animal.mesh.position.x, animal.mesh.position.z, 2);
        }
        this.animals.splice(index, 1);
        this.showItemMsg(`💥 ${animal.type.toUpperCase()} ELIMINADO`);
    }

    createFireProgressBar() {
        const group = new THREE.Group();

        // Background
        const bgGeo = new THREE.PlaneGeometry(1.0, 0.12);
        const bgMat = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.5, side: THREE.DoubleSide });
        const bg = new THREE.Mesh(bgGeo, bgMat);
        group.add(bg);

        // Fill
        const fillGeo = new THREE.PlaneGeometry(1.0, 0.08);
        const fillMat = new THREE.MeshBasicMaterial({ color: 0xff9900, side: THREE.DoubleSide });
        const fill = new THREE.Mesh(fillGeo, fillMat);
        fill.position.z = 0.01;
        group.add(fill); // fill is child index 1

        group.visible = false;
        return group;
    }
}
