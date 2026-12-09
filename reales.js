// The Arena · Reales: modelos 3D de verdad bajados de la nube en vez de cajas, conos y esferas.
//  - Armas (arco, flecha, lanza, machete, cuchillo), cantimplora, encendedor, ramas, comida, cajones,
//    piedras, fogón: Poly Haven (CC0), Quaternius (CC0), Kenney (CC0) y Poly by Google (CC-BY 3.0),
//    los tres últimos servidos por Poly Pizza (static.poly.pizza, con CORS).
//  - Bosque: pinos, árboles, arbustos y flores de Quaternius (CC0), instanciados por parcelas.
//  - Animales: ciervo y ciervo macho animados (Quaternius, CC0) y conejo (Poly by Google, CC-BY 3.0).
//  - Brazos en primera persona: un cuerpo de Personas pegado a la cámara con IK de dos huesos
//    (la misma idea que turno-noche/reales.js).
//  - Fuego y humo con sprites de verdad (dibujados en un canvas), no conos.
// Todo se carga de a poco y en segundo plano: mientras tanto (o sin internet) quedan las formas de antes.
window.ArenaReal = (function(){
  if (!window.THREE || !window.Realismo || !window.__crearCargadorGLTF) return null;
  const T = THREE, RL = window.Realismo;
  const lib = window.__crearCargadorGLTF(T);
  const PP = 'https://static.poly.pizza/', PH = 'https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/';
  const phTex = u => u.replace(/\/Models\/gltf\/1k\/([^/]+)\/textures\//, '/Models/jpg/1k/$1/');

  // Qué modelo va para cada cosa. giro: [x, y, z] para dejarlo como lo esperaba la forma de antes.
  //  ph: id de Poly Haven (filtro: nombre de un nodo). pp: archivo de Poly Pizza.
  //  plano: los colores lisos de Quaternius/Kenney reflejan menos el cielo (si no parecen de plástico).
  const CAT = {
    // armas: todas con la hoja / la punta hacia +Y, como las de antes
    espada:    { ph:'machete' },
    cuchillo:  { pp:'db1c8b42-5e15-47c3-99dc-0d19b1ee5115', plano:true },
    lanza:     { pp:'85591d23-e537-4562-8b28-80c30c0e696d', plano:true },
    arco:      { pp:'e1abc1c7-47db-48c3-9c65-0879273e8bc8', plano:true, giro:[0, Math.PI, 0] },   // la cuerda queda en -X (del lado del arquero)
    flecha:    { pp:'5af9e305-e42c-4f87-a033-28261fdaa3a4', plano:true },
    // cosas de la mano
    termo:     { ph:'plastic_thermos' },
    encendedor:{ ph:'vintage_lighter' },
    rama:      { ph:'dry_branches_medium_01', filtro:'dry_branches_medium_01_b' },
    muslo:     { pp:'acae9567-fdd7-42fb-b1e6-0c713e223dea', plano:true },
    costilla:  { pp:'40f3eae9-7151-4a3b-b0ca-20b9d7c0b1aa', plano:true },
    // mundo
    cajon:     { ph:'wooden_crate_01' },
    roca:      { ph:'moon_rock_02' },
    fogon:     { ph:'stone_fire_pit' },
    pino:      { pp:'712aaefa-ae7f-4cb3-8834-a1b8860df3b2', plano:true, hojas:true },
    arbol:     { pp:'24cf9df9-435f-408e-971b-640d670ce973', plano:true, hojas:true },
    arbusto:   { pp:'6bbb833e-26cb-4bf9-ae67-a31b98e30bd9', plano:true, hojas:true },
    flores:    { pp:'89f163b2-af28-4dd7-bd09-ed7b80fde2b7', plano:true, hojas:true },
    conejo:    { pp:'3d1a8206-367c-4b31-992d-5d8e18c56a9f', plano:true, giro:[0, Math.PI, 0] },   // viene mirando a -Z
  };
  const ANIMALES = {
    ciervo: PP + '4b6c2a41-43c7-404c-ae37-e8c4645ff93b.glb',
    ciervoMacho: PP + 'a9c69fbc-bf7c-4585-9a49-a82e0be1ac6b.glb',
  };

  const url = c => c.ph ? PH + c.ph + '/' + c.ph + '_1k.gltf' : PP + c.pp + '.glb';
  const piezas = {}, listas = {};
  // Una pieza lista para copiar o instanciar: sus mallas con la matriz de cada una, apoyada en y = 0 y centrada.
  function pieza(clave){
    if (piezas[clave]) return piezas[clave];
    const c = CAT[clave]; if (!c) return Promise.reject(new Error('ArenaReal: no hay ' + clave));
    return piezas[clave] = RL.modelo(url(c), c.ph ? { escala:1, urls:phTex } : { escala:1 }).then(g => {
      const giro = new T.Group(); giro.add(g);
      if (c.giro) giro.rotation.set(c.giro[0], c.giro[1], c.giro[2]);
      giro.updateMatrixWorld(true);
      const raiz = typeof c.filtro === 'string' ? g.getObjectByName(c.filtro) : g;
      if (!raiz) throw new Error('ArenaReal: no está ' + clave);
      const mallas = [], caja = new T.Box3();
      raiz.traverse(o => {
        if (!o.isMesh || /LOD[1-9]/.test(o.name)) return;
        const M = o.matrixWorld.clone();
        if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
        caja.union(o.geometry.boundingBox.clone().applyMatrix4(M));
        const m = o.material;
        m.envMapIntensity = c.plano ? 0.25 : 0.6;
        if (c.plano){ m.roughness = Math.max(m.roughness ?? 1, 0.75); m.metalness = Math.min(m.metalness ?? 0, 0.3); }
        // hojas con transparencia: recorte en vez de mezcla (no hay que ordenarlas y se instancian bien)
        if (c.hojas && (m.transparent || m.alphaTest)) { m.transparent = false; m.alphaTest = 0.45; m.depthWrite = true; m.side = T.DoubleSide; }
        m.needsUpdate = true;
        mallas.push({ geo:o.geometry, mat:m, M });
      });
      const cen = caja.getCenter(new T.Vector3()), base = new T.Matrix4().makeTranslation(-cen.x, -caja.min.y, -cen.z);
      for (const m of mallas) m.M.premultiply(base);
      const p = { mallas, tam:caja.getSize(new T.Vector3()), clave };
      listas[clave] = p;
      return p;
    });
  }
  // la pieza ya bajada (o null): para armar algo en el momento sin esperar
  const ya = clave => listas[clave] || null;

  // Una copia suelta: un grupo con las mallas (comparten geometría y material con las demás).
  function copia(p, sombra = false){
    const g = new T.Group();
    for (const { geo, mat, M } of p.mallas){
      const m = new T.Mesh(geo, mat); m.matrixAutoUpdate = false; m.matrix.copy(M);
      m.castShadow = sombra; m.receiveShadow = sombra; g.add(m);
    }
    g.userData.real = true;
    return g;
  }
  // Copias instanciadas: una InstancedMesh por material. lugares: Matrix4 de cada copia.
  function plantar(p, lugares, padre, op = {}){
    const t = new T.Matrix4();
    return p.mallas.map(({ geo, mat, M }) => {
      const im = new T.InstancedMesh(geo, mat, Math.max(1, lugares.length));
      lugares.forEach((A, i) => im.setMatrixAt(i, t.multiplyMatrices(A, M)));
      im.count = lugares.length; im.instanceMatrix.needsUpdate = true;
      im.castShadow = !!op.sombra; im.receiveShadow = !!op.recibe; im.computeBoundingSphere();
      if (padre) padre.add(im);
      return im;
    });
  }

  // ---------- Animales con huesos y animaciones ----------
  const glbs = {};
  const glb = u => glbs[u] || (glbs[u] = new Promise((ok, mal) => new lib.GLTFLoader().load(u, ok, undefined, mal)));
  // Devuelve { raiz (mira a +Z, patas en y = 0, del largo pedido), mixer, animar(nombre) }
  function animal(clave, largo){
    return glb(ANIMALES[clave]).then(gltf => {
      const cuerpo = lib.SkeletonUtils.clone(gltf.scene);
      cuerpo.traverse(o => { if (!o.isMesh) return; o.frustumCulled = false; o.castShadow = false; o.receiveShadow = false;
        o.material.envMapIntensity = 0.2; o.material.roughness = 0.9; o.material.metalness = 0; });
      const raiz = new T.Group(), giro = new T.Group(); giro.add(cuerpo); raiz.add(giro);
      raiz.updateMatrixWorld(true);
      const cab = cuerpo.getObjectByName('Head'), cad = cuerpo.getObjectByName('Body') || cuerpo;
      const pc = cab.getWorldPosition(new T.Vector3()), pa = cad.getWorldPosition(new T.Vector3());
      if (Math.abs(pc.x - pa.x) > Math.abs(pc.z - pa.z)) giro.rotation.y = pc.x > pa.x ? -Math.PI / 2 : Math.PI / 2;
      else giro.rotation.y = pc.z > pa.z ? 0 : Math.PI;
      raiz.updateMatrixWorld(true);
      const caja = new T.Box3().setFromObject(cuerpo), tam = caja.getSize(new T.Vector3());
      const k = largo / Math.max(tam.z, 0.001);
      giro.scale.setScalar(k);
      giro.position.set(-(caja.min.x + caja.max.x) / 2 * k, -caja.min.y * k, -(caja.min.z + caja.max.z) / 2 * k);
      const mixer = new T.AnimationMixer(cuerpo), acc = {};
      for (const c of gltf.animations) if (!c.name.includes('|')) acc[c.name] = mixer.clipAction(c);
      let actual = null;
      const A = { raiz, mixer, acc,
        animar(nombre, vel = 1){ const a = acc[nombre] || acc.Idle; if (!a) return; a.timeScale = vel; if (a === actual) return;
          if (nombre === 'Death'){ a.setLoop(T.LoopOnce); a.clampWhenFinished = true; }
          a.reset().fadeIn(actual ? 0.25 : 0).play(); if (actual) actual.fadeOut(0.25); actual = a; } };
      A.animar('Idle');
      return A;
    });
  }

  // ---------- Fuego y humo ----------
  // Sprites con una llama dibujada en un canvas: se ven de cualquier lado y suman luz (blending aditivo).
  let texLlama = null, texHumo = null;
  function lienzo(dibujar){ const c = document.createElement('canvas'); c.width = 64; c.height = 128; dibujar(c.getContext('2d')); const t = new T.CanvasTexture(c); t.colorSpace = T.SRGBColorSpace; return t; }
  function texturaLlama(){
    return texLlama || (texLlama = lienzo(x => {
      // lengua de fuego: ancha abajo, en punta arriba, del amarillo al rojo
      const g = x.createRadialGradient(32, 96, 2, 32, 84, 60);
      g.addColorStop(0, 'rgba(255,250,210,1)'); g.addColorStop(0.25, 'rgba(255,200,80,0.95)');
      g.addColorStop(0.55, 'rgba(255,110,20,0.6)'); g.addColorStop(1, 'rgba(180,30,0,0)');
      x.fillStyle = g; x.beginPath(); x.moveTo(32, 2);
      x.bezierCurveTo(46, 40, 62, 70, 56, 100); x.bezierCurveTo(52, 124, 12, 124, 8, 100); x.bezierCurveTo(2, 70, 18, 40, 32, 2); x.fill();
    }));
  }
  function texturaHumo(){
    return texHumo || (texHumo = lienzo(x => {
      const g = x.createRadialGradient(32, 64, 2, 32, 64, 31);
      g.addColorStop(0, 'rgba(120,120,120,0.7)'); g.addColorStop(0.6, 'rgba(90,90,90,0.3)'); g.addColorStop(1, 'rgba(80,80,80,0)');
      x.fillStyle = g; x.fillRect(0, 32, 64, 64);
    }));
  }
  // Un grupo de llamas (sprites) de ~ancho x alto metros, con la base en y = 0.
  function llama(ancho = 0.6, alto = 0.9, n = 4, color = 0xc8661e){
    // suman luz: con blanco se quemaba a una mancha; con naranja oscuro queda la forma de la llama
    const g = new T.Group(), m = new T.SpriteMaterial({ map:texturaLlama(), color, blending:T.AdditiveBlending, depthWrite:false, transparent:true, fog:true });
    for (let i = 0; i < n; i++){
      const s = new T.Sprite(m), k = 0.6 + 0.4 * ((i * 0.618) % 1);
      s.scale.set(ancho * k, alto * k, 1);
      s.center.set(0.5, 0.05);
      s.position.set((i % 2 ? 1 : -1) * ancho * 0.12 * (i > 1 ? 1 : 0.4), 0, (i % 3 - 1) * ancho * 0.1);
      g.add(s);
    }
    g.renderOrder = 5;
    return g;
  }
  const materialHumo = () => new T.SpriteMaterial({ map:texturaHumo(), transparent:true, depthWrite:false, opacity:0.5 });

  // ---------- Brazos en primera persona ----------
  // Copia de turno-noche/reales.js: un cuerpo de Personas pegado a la cámara con la cabeza, las piernas
  // y el pecho achicados a nada; un IK de dos huesos pone cada muñeca donde se le pide.
  // mover({ der, izq }) con metas en el espacio del padre:
  //   { p:[x,y,z] muñeca, f:[x,y,z] para dónde apuntan los nudillos, palma:[x,y,z], dedos (0 abierta .. 1.6 puño), polo:[x,y,z] codo }
  function brazos(op = {}){
    const B = { listo:false, visible:true };
    if (!window.Personas) return B;
    const padre = op.padre;
    const g = Personas.crear({ tipo:op.tipo || 'mujer', altura:op.altura || 1.7, ropa:op.ropa, piel:op.piel, semilla:op.semilla ?? 1, listo(){
      try { armar(g.persona.cuerpo); } catch(e){ console.warn('ArenaReal: brazos', e); }
    } });
    function armar(cuerpo){
      // los brazos los mueve el IK: la animacion de quieto no tiene que pisarlos
      if (g.persona.mixer) g.persona.mixer.stopAllAction();
      const H = n => cuerpo.getObjectByName('mixamorig' + n);
      cuerpo.traverse(o => { if (!o.isMesh) return; o.frustumCulled = false; o.castShadow = o.receiveShadow = false;
        if (o.material.metalness){ o.material.metalness = 0; o.material.metalnessMap = null; }
        o.material.envMapIntensity = 0.25; });
      for (const n of ['Head', 'Neck', 'LeftUpLeg', 'RightUpLeg']) if (H(n)) H(n).scale.setScalar(1e-3);
      const pecho = H('Spine2'), k = 0.02;
      if (pecho){ pecho.scale.setScalar(k); for (const h of pecho.children){ h.scale.multiplyScalar(1 / k); h.position.multiplyScalar(1 / k); } }
      const est = op.estirar || 1.12;
      for (const L of ['Right', 'Left']){ H(L + 'ForeArm').position.multiplyScalar(est); H(L + 'Hand').position.multiplyScalar(est); }
      const raiz = new T.Group(); raiz.add(g); padre.add(raiz);
      g.rotation.y = Math.PI;   // Personas mira a +Z; la cámara, a -Z
      raiz.updateMatrixWorld(true);
      const pd = H('RightHand').getWorldPosition(new T.Vector3()), pi = H('LeftHand').getWorldPosition(new T.Vector3());
      raiz.worldToLocal(pd); raiz.worldToLocal(pi);
      if (pd.x < pi.x){ g.rotation.y = 0; raiz.updateMatrixWorld(true); }
      const hd = raiz.worldToLocal(H('RightArm').getWorldPosition(new T.Vector3())), hi = raiz.worldToLocal(H('LeftArm').getWorldPosition(new T.Vector3()));
      const medio = hd.add(hi).multiplyScalar(0.5), ojo = op.ojo || new T.Vector3();
      raiz.position.set(ojo.x - medio.x, ojo.y - 0.2 - medio.y, ojo.z + 0.06 - medio.z);
      raiz.updateMatrixWorld(true);
      const qInv = new T.Quaternion();
      const enHueso = (h, v) => v.clone().applyQuaternion(h.getWorldQuaternion(qInv).invert()).normalize();
      const lados = {};
      for (const [lado, L] of [['der', 'Right'], ['izq', 'Left']]){
        const arm = H(L + 'Arm'), fore = H(L + 'ForeArm'), hand = H(L + 'Hand');
        const P = n => H(L + 'Hand' + n).getWorldPosition(new T.Vector3());
        const muneca = hand.getWorldPosition(new T.Vector3());
        const f = P('Middle1').sub(muneca).normalize(), v = P('Index1').sub(P('Pinky1')).normalize();
        const palma = (lado === 'der' ? v.clone().cross(f) : f.clone().cross(v)); palma.sub(f.clone().multiplyScalar(palma.dot(f))).normalize();
        const fL = enHueso(hand, f), pL = enHueso(hand, palma);
        const base = new T.Matrix4().makeBasis(fL, pL, fL.clone().cross(pL));
        const ejeCierre = f.clone().cross(palma).normalize(), dedos = [];
        for (const d of ['Index', 'Middle', 'Ring', 'Pinky', 'Thumb']) for (let i = 1; i <= 3; i++){
          const h = H(L + 'Hand' + d + i); if (!h) continue;
          const e = d === 'Thumb' ? f.clone().multiplyScalar(lado === 'der' ? -1 : 1) : ejeCierre.clone().multiplyScalar(lado === 'der' ? 1 : -1);
          dedos.push({ h, reposo:h.quaternion.clone(), eje:enHueso(h, e), peso:d === 'Thumb' ? (i === 1 ? 0.3 : 0.45) : (i === 1 ? 0.8 : 1) });
        }
        lados[lado] = { arm, fore, hand, dedos, base, cierre:-1, reposo:[arm.quaternion.clone(), fore.quaternion.clone(), hand.quaternion.clone()] };
      }
      Object.assign(B, { listo:true, raiz, cuerpo, lados });
      raiz.visible = B.visible;
      if (op.alListo) op.alListo(B);
    }
    const _a = new T.Vector3(), _b = new T.Vector3(), _q1 = new T.Quaternion(), _q2 = new T.Quaternion(), _m = new T.Matrix4(), _m2 = new T.Matrix4();
    function girarHueso(h, hijo, dir){
      h.getWorldPosition(_a); hijo.getWorldPosition(_b);
      _q1.setFromUnitVectors(_b.sub(_a).normalize(), dir);
      h.getWorldQuaternion(_q2).premultiply(_q1);
      h.quaternion.copy(h.parent.getWorldQuaternion(_q1).invert().multiply(_q2)); h.updateMatrixWorld(true);
    }
    function doblar(L, meta, polo, f, palma){
      const { arm, fore, hand } = L;
      arm.quaternion.copy(L.reposo[0]); fore.quaternion.copy(L.reposo[1]); hand.quaternion.copy(L.reposo[2]); arm.updateMatrixWorld(true);
      const S = arm.getWorldPosition(new T.Vector3()), C = fore.getWorldPosition(new T.Vector3()), M = hand.getWorldPosition(new T.Vector3());
      const la = S.distanceTo(C), lb = C.distanceTo(M), hacia = meta.clone().sub(S);
      const dist = Math.min(Math.max(hacia.length(), Math.abs(la - lb) + 1e-4), (la + lb) * 0.999); hacia.normalize();
      const cosA = (la * la + dist * dist - lb * lb) / (2 * la * dist), sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
      const lado = polo.clone().sub(hacia.clone().multiplyScalar(polo.dot(hacia))).normalize();
      const codo = S.clone().addScaledVector(hacia, la * cosA).addScaledVector(lado, la * sinA);
      girarHueso(arm, fore, codo.clone().sub(S).normalize());
      girarHueso(fore, hand, S.clone().addScaledVector(hacia, dist).sub(codo).normalize());
      const fo = f.clone().normalize(), pa = palma.clone().sub(fo.clone().multiplyScalar(palma.dot(fo))).normalize();
      _m.makeBasis(fo, pa, fo.clone().cross(pa)); _m2.copy(L.base).transpose(); _m.multiply(_m2);
      _q1.setFromRotationMatrix(_m);
      hand.quaternion.copy(hand.parent.getWorldQuaternion(_q2).invert().multiply(_q1)); hand.updateMatrixWorld(true);
    }
    function cerrar(L, cuanto){
      if (Math.abs(L.cierre - cuanto) < 1e-3) return; L.cierre = cuanto;
      const q = new T.Quaternion();
      for (const d of L.dedos) d.h.quaternion.copy(d.reposo).multiply(q.setFromAxisAngle(d.eje, cuanto * d.peso));
    }
    const qp = new T.Quaternion(), v3 = a => (a.isVector3 ? a.clone() : new T.Vector3(a[0], a[1], a[2]));
    B.mover = function(metas){
      if (!B.listo) return;
      B.raiz.visible = B.visible; if (!B.visible) return;
      padre.updateMatrixWorld(true);
      padre.getWorldQuaternion(qp);
      for (const lado of ['der', 'izq']){
        const a = metas[lado], L = B.lados[lado]; if (!a) continue;
        const meta = padre.localToWorld(v3(a.p));
        doblar(L, meta, v3(a.polo || (lado === 'der' ? [1, -1.3, 0.3] : [-1, -1.3, 0.3])).applyQuaternion(qp), v3(a.f).applyQuaternion(qp), v3(a.palma).applyQuaternion(qp));
        cerrar(L, a.dedos ?? 0.4);
      }
    };
    return B;
  }

  return { CAT, pieza, ya, copia, plantar, animal, llama, materialHumo, brazos };
})();
