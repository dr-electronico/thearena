#!/usr/bin/env python3
"""Banco de pruebas de The Arena: un Chrome sin ventana, en tiempo real.

   mirar_arena.py salida.png [modo] [segundos] ["js antes de la foto"]

modo: bots (por defecto), online, solo. Levanta SU PROPIO servidor en el 8772
(el publicado no se toca) y saca la foto con Page.captureScreenshot, que trae el
3D y la interfaz encima: --screenshot deja el WebGL negro.
"""
import base64, json, os, re, socket, struct, subprocess, sys, time, urllib.request

AQUI = os.path.dirname(os.path.abspath(__file__))
PUERTO = 8772
PUERTO_CDP = 9334
CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"


def preparar():
    s = open(os.path.join(AQUI, "index.html")).read()
    sonda = """
<script>
window.__errores = [];
addEventListener('error', (e) => window.__errores.push(String(e.message) + ' @' + e.filename + ':' + e.lineno));
addEventListener('unhandledrejection', (e) => window.__errores.push('promesa: ' + (e.reason && e.reason.stack || e.reason)));
window.__sonda = {
  entrar: (modo) => { document.getElementById('player-name-input').value = 'Sonda'; selectChar('female'); return finalStart(modo); },
  // El camino de una persona: nombre, siguiente, y clic en la tarjeta del modo.
  clic: async (modo, codigo) => {
    if (modo === 'unirse' && !codigo) {
      // un "amigo" crea la partida desde otra conexion y nos pasa el codigo
      codigo = await new Promise(res => {
        const w = new WebSocket('ws://' + location.host + '/ws');
        window.__amigo = w;
        w.onopen = () => w.send(JSON.stringify({ t: 'entrar', modo: 'crear', nombre: 'Amigo' }));
        w.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === 'bienvenida') res(m.codigo); };
      });
    }
    window.prompt = () => codigo || '';
    document.getElementById('player-name-input').value = 'Lauti\uf8ff';
    document.getElementById('card-male').click();
    document.getElementById('nextBtn').click();
    for (let i = 0; i < 40 && !document.getElementById('step2').classList.contains('active'); i++) await new Promise(r => setTimeout(r, 100));
    if (!document.getElementById('step2').classList.contains('active')) return 'no paso del paso 1';
    const tarjetas = [...document.querySelectorAll('.modos-arena .mode-card')];
    const cual = { online: 0, bots: 1, crear: 2, unirse: 3, solo: 4 }[modo];
    tarjetas[cual].click();
    return 'clic en ' + tarjetas[cual].querySelector('.mode-name').textContent;
  },
  estado: () => {
    const g = window.game, r = g && g.red;
    const espera = document.getElementById('red-espera');
    return { errores: window.__errores, hayJuego: !!g, cartelEspera: !!(espera && espera.style.display !== 'none'),
             avisoConexion: document.getElementById('estado-conexion').textContent, fase: r && r.fase, otros: r ? r.otros.size : 0,
             codigo: r && r.codigo, vida: g && g.health, arboles: g && g.forestData.length,
             ratio: g && g.renderer.getPixelRatio(), barra: r && r.barra && r.barra.textContent };
  },
};
</script>
"""
    s = s.replace("</body>", sonda + "</body>")
    open(os.path.join(AQUI, "_prueba.html"), "w").write(s)


class Cable:
    def __init__(self, url):
        m = re.match(r"ws://([^:/]+):(\d+)(/.*)", url)
        self.s = socket.create_connection((m.group(1), int(m.group(2))))
        self.s.sendall((f"GET {m.group(3)} HTTP/1.1\r\nHost: {m.group(1)}\r\nUpgrade: websocket\r\n"
                        "Connection: Upgrade\r\nSec-WebSocket-Key: x3JJHMbDL1EzLkh9GBhXDw==\r\n"
                        "Sec-WebSocket-Version: 13\r\n\r\n").encode())
        self.f = self.s.makefile("rb")
        cab = b""
        while not cab.endswith(b"\r\n\r\n"):
            cab += self.f.read(1)
        self.n = 0

    def _leer(self, n):
        d = b""
        while len(d) < n:
            t = self.f.read(n - len(d))
            if not t:
                raise ConnectionError
            d += t
        return d

    def pedir(self, metodo, **params):
        self.n += 1
        cuerpo = json.dumps({"id": self.n, "method": metodo, "params": params}).encode()
        mask = os.urandom(4)
        n = len(cuerpo)
        cabeza = struct.pack("!BB", 0x81, 0x80 | n) if n < 126 else (
            struct.pack("!BBH", 0x81, 0x80 | 126, n) if n < 65536 else struct.pack("!BBQ", 0x81, 0x80 | 127, n))
        self.s.sendall(cabeza + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(cuerpo)))
        while True:
            partes = []
            while True:
                b1, b2 = self._leer(2)
                largo = b2 & 0x7F
                if largo == 126:
                    largo = struct.unpack("!H", self._leer(2))[0]
                elif largo == 127:
                    largo = struct.unpack("!Q", self._leer(8))[0]
                partes.append(self._leer(largo))
                if b1 & 0x80:
                    break
            msg = json.loads(b"".join(partes).decode())
            if msg.get("id") == self.n:
                return msg

    def js(self, expresion):
        r = self.pedir("Runtime.evaluate", expression=expresion, returnByValue=True, awaitPromise=True)
        res = r.get("result", {})
        if "exceptionDetails" in res:
            raise RuntimeError(json.dumps(res["exceptionDetails"])[:800])
        return res.get("result", {}).get("value")


def main():
    salida = sys.argv[1]
    modo = sys.argv[2] if len(sys.argv) > 2 else "bots"
    espera = float(sys.argv[3]) if len(sys.argv) > 3 else 8
    antes = sys.argv[4] if len(sys.argv) > 4 else ""
    preparar()
    servidor = subprocess.Popen(["/opt/homebrew/bin/python3", os.path.join(AQUI, "servidor.py")],
                                env={**os.environ, "PUERTO_ARENA": str(PUERTO), "ARENA_PRUEBAS": "1",
                                     "ARENA_CUENTA": os.environ.get("ARENA_CUENTA", "3")},
                                stdout=open("/tmp/arena_prueba.log", "w"), stderr=subprocess.STDOUT)
    time.sleep(1.2)
    chrome = subprocess.Popen([CHROME, "--headless=new", "--use-gl=angle", "--use-angle=swiftshader",
                               "--enable-unsafe-swiftshader", f"--remote-debugging-port={PUERTO_CDP}",
                               "--user-data-dir=/tmp/chrome-arena", "--window-size=1280,760",
                               "--hide-scrollbars", "--no-first-run",
                               f"http://localhost:{PUERTO}/_prueba.html"],
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        url = None
        for _ in range(60):
            time.sleep(0.5)
            try:
                for t in json.load(urllib.request.urlopen(f"http://127.0.0.1:{PUERTO_CDP}/json")):
                    if t["type"] == "page" and "_prueba" in t.get("url", ""):
                        url = t["webSocketDebuggerUrl"]
                if url:
                    break
            except Exception:
                pass
        cable = Cable(url)
        for _ in range(40):
            if cable.js("typeof window.__sonda") == "object" and cable.js("document.readyState") == "complete":
                break
            time.sleep(0.3)
        time.sleep(1.0)
        if modo.startswith("clic:"):
            _, cual, *resto = modo.split(":")
            print(cable.js(f"window.__sonda.clic('{cual}', '{resto[0] if resto else ''}')"))
        elif modo != "menu":
            cable.js(f"window.__sonda.entrar('{modo}')")
        time.sleep(espera)
        if antes:
            resultado = cable.js(antes)
            if resultado not in (None, True):
                print("antes ->", json.dumps(resultado, ensure_ascii=False))
            time.sleep(0.8)
        print(json.dumps(cable.js("window.__sonda.estado()"), ensure_ascii=False))
        cable.pedir("Page.enable")
        r = cable.pedir("Page.captureScreenshot", format="png")
        open(salida, "wb").write(base64.b64decode(r["result"]["data"]))
    finally:
        chrome.terminate()
        servidor.terminate()
        try:
            os.remove(os.path.join(AQUI, "_prueba.html"))
        except OSError:
            pass


if __name__ == "__main__":
    sys.exit(main())
