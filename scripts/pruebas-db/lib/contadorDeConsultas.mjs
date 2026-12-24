// CONTAR LAS CONSULTAS QUE UNA OPERACIÓN LE HACE A POSTGRES, EN VEZ DE
// CRONOMETRARLA (2026-12-21).
//
// Un tope en milisegundos sobre una operación de la app mide la máquina además
// del código: en CI, con las pruebas corriendo en paralelo, la misma
// confirmación de 300 renglones que tarda 4,9 s en una máquina quieta pasa los
// 10 s sin que el código haya cambiado. Lo que esos topes defienden es que el
// trabajo no crezca —que no vuelva una carga del universo del proveedor por
// renglón—, y eso se cuenta exacto.
//
// Esto es un pasamanos TCP entre los clientes de la prueba y Postgres: reenvía
// cada byte tal cual y, al pasar, lee el tipo de cada mensaje del protocolo. Cuenta
//   · sentencias: los mensajes Execute ('E') y Query ('Q') que manda el cliente
//     —una por sentencia que Postgres corre, con caché de sentencias o sin ella—;
//   · filas: los DataRow ('D') que devuelve Postgres —las filas que el cliente
//     recibió, que es lo que cuesta cargar un universo—;
//   · lecturas: de esas sentencias, las que son un SELECT (2026-12-24). Sirve
//     para afirmar que leer no crece con los renglones aunque escribir sí.
// No depende de las estadísticas de Postgres, que se publican tarde y se
// comparten entre sesiones, ni del reloj.
//
// La URL que devuelve lleva `sslmode=disable`: con TLS el protocolo viaja
// cifrado y no se podría leer. Si igual llega un pedido de TLS, el pasamanos
// corta la conexión y lo dice, en vez de contar mal en silencio.

import net from "node:net";

const PEDIDO_TLS = 80877103;
const PEDIDO_GSS = 80877104;
const EXECUTE = 0x45;
const QUERY = 0x51;
const DATA_ROW = 0x44;
const PARSE = 0x50;
const BIND = 0x42;

/** El texto que termina en un byte cero, desde `desde`, y dónde sigue el mensaje. */
function textoEn(cuerpo, desde) {
  const fin = cuerpo.indexOf(0, desde);
  return { texto: cuerpo.toString("utf8", desde, fin), sigue: fin + 1 };
}
// `SELECT 1` es Prisma probando una conexión que estuvo quieta más de 15 s:
// depende del reloj y no de la app, así que no cuenta como lectura.
const esLectura = (sql) => /^\s*(select|with)\b/i.test(sql) && !/^\s*select 1\s*$/i.test(sql);

/**
 * Dice si cada sentencia que corre UNA conexión es una lectura. Con la caché de
 * sentencias, Execute no lleva el SQL: se lo busca por el nombre que le puso
 * Parse y que ató el Bind anterior.
 */
function lecturasDeLaConexion(alLeer) {
  const preparadas = new Map();
  let atada = false;
  return (tipo, cuerpo) => {
    if (tipo === PARSE) {
      const nombre = textoEn(cuerpo, 0);
      preparadas.set(nombre.texto, esLectura(textoEn(cuerpo, nombre.sigue).texto));
    } else if (tipo === BIND) {
      const portal = textoEn(cuerpo, 0);
      atada = preparadas.get(textoEn(cuerpo, portal.sigue).texto) === true;
    } else if (tipo === EXECUTE ? atada : tipo === QUERY && esLectura(textoEn(cuerpo, 0).texto)) alLeer();
  };
}

/**
 * Lee un flujo del protocolo de Postgres y avisa el tipo de cada mensaje.
 * El primer mensaje del cliente no tiene tipo (el de arranque o el de cancelar).
 */
function lector({ empiezaSinTipo, alMensaje, alError }) {
  let pendiente = Buffer.alloc(0);
  let sinTipo = empiezaSinTipo;
  return (trozo) => {
    pendiente = pendiente.length ? Buffer.concat([pendiente, trozo]) : trozo;
    for (;;) {
      if (sinTipo) {
        if (pendiente.length < 8) return;
        const largo = pendiente.readInt32BE(0);
        const codigo = pendiente.readInt32BE(4);
        if (codigo === PEDIDO_TLS || codigo === PEDIDO_GSS) {
          alError(new Error("el cliente pidió TLS: la URL del contador lleva sslmode=disable"));
          return;
        }
        if (pendiente.length < largo) return;
        pendiente = pendiente.subarray(largo);
        sinTipo = false;
        continue;
      }
      if (pendiente.length < 5) return;
      const total = 1 + pendiente.readInt32BE(1);
      if (pendiente.length < total) return;
      alMensaje(pendiente[0], pendiente.subarray(5, total));
      pendiente = pendiente.subarray(total);
    }
  };
}

/**
 * Levanta el pasamanos hacia la base de `url`. Devuelve la URL para los
 * clientes de la prueba, `contar()` con lo pasado hasta ahora y `cerrar()`.
 */
export async function contadorDeConsultas(url) {
  const destino = new URL(url);
  const totales = { sentencias: 0, filas: 0, lecturas: 0 };
  const enCurso = new Set();
  const servidor = net.createServer((cliente) => {
    const base = net.connect(Number(destino.port || 5432), destino.hostname);
    enCurso.add(cliente);
    enCurso.add(base);
    const cortar = (e) => {
      if (e) console.error(`  contador de consultas: ${e.message}`);
      cliente.destroy();
      base.destroy();
    };
    const mirarLecturas = lecturasDeLaConexion(() => { totales.lecturas++; });
    const ida = lector({
      empiezaSinTipo: true,
      alMensaje: (tipo, cuerpo) => {
        if (tipo === EXECUTE || tipo === QUERY) totales.sentencias++;
        mirarLecturas(tipo, cuerpo);
      },
      alError: cortar,
    });
    const vuelta = lector({
      empiezaSinTipo: false,
      alMensaje: (tipo) => { if (tipo === DATA_ROW) totales.filas++; },
      alError: cortar,
    });
    cliente.on("data", (b) => { ida(b); base.write(b); });
    base.on("data", (b) => { vuelta(b); cliente.write(b); });
    for (const lado of [cliente, base]) {
      lado.on("error", () => cortar());
      lado.on("close", () => { enCurso.delete(lado); cortar(); });
    }
  });
  await new Promise((listo, fallo) => {
    servidor.once("error", fallo);
    servidor.listen(0, "127.0.0.1", listo);
  });
  const propia = new URL(url);
  propia.hostname = "127.0.0.1";
  propia.port = String(servidor.address().port);
  propia.searchParams.set("sslmode", "disable");
  return {
    url: propia.toString(),
    contar: () => ({ ...totales }),
    cerrar: async () => {
      for (const s of enCurso) s.destroy();
      await new Promise((listo) => servidor.close(() => listo()));
    },
  };
}
