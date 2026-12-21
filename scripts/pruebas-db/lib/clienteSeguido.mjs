// ESPERAR LO QUE LA APP ESCRIBE SIN ESPERAR, SIN RELOJ (2026-12-21).
//
// El registro de errores, la limpieza de lo viejo y el registro de llamadas
// escriben sin que nadie los espere. Las pruebas miraban la base cada 50 o 200
// ms durante 2 a 6 s, y en una máquina cargada la escritura podía llegar
// después: rojo sin que el código cambiara.
//
// Esto envuelve el cliente de la prueba y anota cada consulta que se le pide.
// `quieto()` vuelve cuando ninguna de las que se le pidieron sigue en curso,
// incluidas las que se pidieron mientras se esperaba a otras. `cliente` es el
// `db()` que piden algunas piezas (la captura de consola): `pedido` dice si ya
// lo pidieron.

export function clienteSeguido(base) {
  const anotadas = [];
  const anotar = (v) => {
    if (v && typeof v.then === "function") anotadas.push(v);
    return v;
  };
  const envolver = (objeto) => new Proxy(objeto, {
    get(t, p) {
      const v = Reflect.get(t, p);
      if (typeof v === "function") return (...a) => anotar(v.apply(t, a));
      if (typeof p === "string" && !p.startsWith("$") && v && typeof v === "object") return envolver(v);
      return v;
    },
  });
  const seguido = {
    db: envolver(base),
    pedido: false,
    /** Hasta que ninguna consulta pedida a este cliente siga en curso. */
    async quieto() {
      let vistas = -1;
      while (vistas !== anotadas.length) {
        vistas = anotadas.length;
        await Promise.allSettled(anotadas.slice());
        await new Promise((r) => setImmediate(r));
      }
    },
    /**
     * Hasta que alguien pida el cliente por `cliente()`. La guarda de 10
     * minutos no es una medida: solo se alcanza si nadie lo pide nunca, y
     * entonces quien espera afirma `pedido` y da rojo.
     */
    async hastaQueLoPidan() {
      for (const guarda = Date.now() + 600_000; !seguido.pedido && Date.now() < guarda;) await new Promise((r) => setTimeout(r, 10));
      return seguido.pedido;
    },
  };
  seguido.cliente = async () => {
    seguido.pedido = true;
    return seguido.db;
  };
  return seguido;
}
