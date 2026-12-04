// UN COMPROBANTE SIN NÚMERO SE PREPARA SIN INVENTARLE UNO, Y SE RECONOCE POR SUS DATOS.
//
//   node --import ./scripts/alias-loader.mjs --test lib/compras-proveedor/comprobante/huellaSinNumero.test.mjs
//
// ── EL CASO (2026-12-04) ──────────────────────────────────────────────────
//
// `preparar_recepcion_factura` exigía el número del comprobante. Un remito o
// una compra sin factura fiscal no lo traen, y la salida no puede ser
// inventarlo. Ahora el número es opcional: sin él, el comprobante queda con el
// número vacío y se lo conoce por el id del ERP; el duplicado se frena por la
// huella de sus datos (fecha, total y renglones). Dos compras distintas del
// mismo proveedor el mismo día entran las dos.
//
// ── DE DÓNDE SALE LO GUARDADO ─────────────────────────────────────────────
//
// No se escribe a mano: la lectura pasa por `lecturaDesdeDatos` y la puerta, y
// la guarda `guardarLaLectura` —la de verdad— sobre una base en memoria que
// devuelve las cifras como `Prisma.Decimal`, con la precisión de sus columnas,
// igual que Postgres. Así la huella se compara contra lo que el ERP escribe.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { Prisma } from "@prisma/client";
import { z } from "zod";

import { comprobanteConLaMismaHuella, huellaDeLaLectura } from "./huellaSinNumero.js";
import { guardarLaLectura } from "./guardarLaLectura.js";
import { lecturaDesdeDatos } from "./lecturaDesdeDatos.js";
import { pasarPorLaPuerta, ESTADO } from "./lector/puerta.js";
import { textoDeDuplicado } from "./facturaRepetida.js";

const { HERRAMIENTAS_ESCRITURA } = await import("@/lib/mcp/herramientasEscritura");

const D = (v, d) => new Prisma.Decimal(Number(v).toFixed(d));
const PROVEEDOR = 3;
const GRUPO = 1;

/** Una compra sin número: dos renglones que cierran contra el total. */
const compra = (cambios = {}) => ({
  tipo: null,
  fecha: "2026-12-04",
  total: 175000,
  renglones: [
    { descripcion: "Dover Rojo", cantidad: 10, enQueViene: "bulto", precioUnitario: 8700, subtotal: 87000 },
    { descripcion: "OCB Negro", cantidad: 5, enQueViene: "bulto", precioUnitario: 17600, subtotal: 88000 },
  ],
  ...cambios,
});

/** La base en memoria: los comprobantes y sus renglones, con cifras Decimal como Postgres. */
function baseEnMemoria() {
  const comprobantes = new Map();
  let siguiente = 500;
  const conDecimales = (c) => ({
    ...c,
    totalLeido: c.totalLeido == null ? null : D(c.totalLeido, 2),
    lineas: (c.lineas ?? []).map((l) => ({ ...l, cantidad: D(l.cantidad, 3), subtotalImpreso: D(l.subtotalImpreso, 2) })),
  });
  const tx = {
    comprobanteLinea: {
      findMany: async () => [],
      deleteMany: async ({ where }) => {
        comprobantes.get(where.comprobanteId).lineas = [];
      },
      createMany: async ({ data }) => {
        for (const l of data) comprobantes.get(l.comprobanteId).lineas.push(l);
      },
    },
    comprobanteProveedor: {
      update: async ({ where, data }) => {
        const c = comprobantes.get(where.id);
        Object.assign(c, { ...data, intentosLectura: (c.intentosLectura ?? 0) + 1 });
        return { id: c.id, estado: c.estado, diferenciaCentavos: c.diferenciaCentavos ?? null, intentosLectura: c.intentosLectura };
      },
    },
  };
  const db = {
    $transaction: async (fn) => fn(tx),
    comprobanteProveedor: {
      // El CAE (no hay) y la identidad por número (no hay).
      findFirst: async () => null,
      findMany: async ({ where }) =>
        [...comprobantes.values()]
          .filter((c) => c.grupoId === where.grupoId && c.proveedorId === where.proveedorId && c.estado !== "ANULADO")
          .filter((c) => (where.id?.not ? c.id !== where.id.not : true))
          .filter((c) => (where.numero === null ? c.numero == null : true))
          .filter((c) => (where.cae === null ? c.cae == null : true))
          .filter((c) => (where.totalLeido !== undefined ? Number(c.totalLeido) === Number(where.totalLeido) : true))
          .map(conDecimales),
    },
  };
  /** Lo que hace la ruta: crear el comprobante vacío y guardar la lectura en él. */
  const guardar = async (datos) => {
    const c = { id: siguiente++, grupoId: GRUPO, proveedorId: PROVEEDOR, pedidoId: 900 + siguiente, estado: "PENDIENTE_LECTURA", intentosLectura: 0, cerroEnIntento: null, lineas: [] };
    comprobantes.set(c.id, c);
    const r = await guardarLaLectura(db, { comprobante: c, grupoId: GRUPO, lectura: lecturaDesdeDatos(datos), receta: null, recetaVersion: null });
    assert.equal(r.duplicado, undefined);
    return c;
  };
  return { db, comprobantes, guardar };
}

/** Lo que pregunta la ruta antes de preparar: ¿este papel sin número ya está? */
async function yaEsta(db, datos) {
  const lectura = lecturaDesdeDatos(datos);
  const puerta = pasarPorLaPuerta({ lectura, receta: null });
  assert.equal(puerta.estado, ESTADO.CARGADO, puerta.porque);
  return comprobanteConLaMismaHuella(db, { grupoId: GRUPO, proveedorId: PROVEEDOR, lectura, aGuardar: puerta.aGuardar });
}

test("SIN NÚMERO: se guarda con el número vacío, sin inventar ninguno", async () => {
  const { guardar } = baseEnMemoria();
  const c = await guardar(compra());
  assert.equal(c.numero ?? null, null);
  assert.equal(c.puntoVenta ?? null, null);
  assert.equal(c.estado, "CARGADO");
  assert.equal(c.lineas.length, 2);
});

test("EL MISMO PAPEL SIN NÚMERO SE RECONOCE: es lo que encuentra la segunda llamada de la herramienta", async () => {
  const { db, guardar } = baseEnMemoria();
  const c = await guardar(compra());
  const choca = await yaEsta(db, compra());
  assert.ok(choca, "la huella de lo que llega tiene que dar la de lo guardado");
  assert.equal(choca.id, c.id);
  // Con espacios o mayúsculas distintas en el texto, sigue siendo el mismo papel.
  const otraVez = compra();
  otraVez.renglones = otraVez.renglones.map((r) => ({ ...r, descripcion: `  ${r.descripcion.toLowerCase()} ` }));
  assert.equal((await yaEsta(db, otraVez))?.id, c.id);
});

test("VARIAS COMPRAS DEL MISMO PROVEEDOR EL MISMO DÍA: distintas, no chocan", async () => {
  const { db, guardar } = baseEnMemoria();
  await guardar(compra());
  // Otra compra, mismo día, mismo total, pero otras cantidades.
  const otra = compra({
    renglones: [
      { descripcion: "Dover Rojo", cantidad: 5, enQueViene: "bulto", precioUnitario: 8700, subtotal: 43500 },
      { descripcion: "OCB Negro", cantidad: 5, enQueViene: "bulto", precioUnitario: 26300, subtotal: 131500 },
    ],
  });
  assert.equal(await yaEsta(db, otra), null);
  // Otra compra, mismo día, otro total.
  assert.equal(await yaEsta(db, compra({ total: 87000, renglones: [compra().renglones[0]] })), null);
  // Las dos se guardan y cada una se reconoce a sí misma.
  const segunda = await guardar(otra);
  assert.equal((await yaEsta(db, otra))?.id, segunda.id);
});

test("el mismo contenido otro día es otra compra; un comprobante anulado no cuenta", async () => {
  const { db, comprobantes, guardar } = baseEnMemoria();
  const c = await guardar(compra());
  assert.equal(await yaEsta(db, compra({ fecha: "2026-12-05" })), null);
  comprobantes.get(c.id).estado = "ANULADO";
  assert.equal(await yaEsta(db, compra()), null);
});

test("la huella mira los renglones en orden, con la precisión de sus columnas", () => {
  const lectura = lecturaDesdeDatos(compra());
  const { aGuardar } = pasarPorLaPuerta({ lectura, receta: null });
  const h = huellaDeLaLectura({ lectura, aGuardar });
  assert.match(h, /^[0-9a-f]{64}$/);
  const invertida = compra();
  invertida.renglones = [...invertida.renglones].reverse();
  const l2 = lecturaDesdeDatos(invertida);
  assert.notEqual(huellaDeLaLectura({ lectura: l2, aGuardar: pasarPorLaPuerta({ lectura: l2, receta: null }).aGuardar }), h);
});

test("el aviso de duplicado sin número nombra el comprobante del ERP, nunca un número", () => {
  const t = textoDeDuplicado({ id: 512, proveedorId: PROVEEDOR, tipo: null, puntoVenta: null, numero: null, cae: null, pedidoId: 913, sinNumero: true });
  assert.match(t, /comprobante #512/);
  assert.match(t, /pedido #913/);
  assert.doesNotMatch(t, /\d{4}-\d{8}/);
});

// ── LA HERRAMIENTA ────────────────────────────────────────────────────────

const herramienta = HERRAMIENTAS_ESCRITURA.find((h) => h.nombre === "preparar_recepcion_factura");

test("el número es opcional en la herramienta, y la descripción dice que no se inventa", () => {
  const args = z.object(herramienta.argumentos);
  assert.equal(args.safeParse({ proveedorId: PROVEEDOR, total: 175000, renglones: compra().renglones }).success, true, "sin número");
  assert.equal(args.safeParse({ proveedorId: PROVEEDOR, numero: "0003-00012345", total: 175000, renglones: compra().renglones }).success, true);
  assert.match(herramienta.descripcion, /NÚMERO es opcional y no se inventa/);
  assert.match(herramienta.argumentos.numero.description, /NUNCA inventes/);
});

/** Las rutas que llama la herramienta, contestando como las de verdad para una factura que se prepara. */
function rutasDeLaHerramienta() {
  const cuerpos = [];
  const consultar = async (_h, ruta, _p, opciones = {}) => {
    if (ruta === "/api/compras-proveedor/comprobantes/desde-datos") {
      cuerpos.push(opciones.cuerpo);
      const totales = { papel: 175000, calculado: 175000, diferencia: 0 };
      if (opciones.cuerpo.soloVerificar && cuerpos.length === 1) return { status: 200, datos: { ok: true, verificado: true, yaEstaba: false, totales } };
      return { status: 200, datos: { ok: true, yaEstaba: false, comprobanteId: 512, pedidoId: 913, totales, renglones: [] } };
    }
    if (ruta === "/api/compras-proveedor/crear") return { status: 200, datos: { ok: true, item: { id: 913 } } };
    throw new Error(`ruta inesperada ${ruta}`);
  };
  return { consultar, cuerpos };
}

test("HERRAMIENTA SIN NÚMERO: manda el número vacío y devuelve el comprobante del ERP", async () => {
  const { consultar, cuerpos } = rutasDeLaHerramienta();
  const r = await herramienta.ejecutar({ proveedorId: PROVEEDOR, total: 175000, renglones: compra().renglones }, consultar, { origen: "https://operix.cloud" });
  assert.equal(r.status, 200, JSON.stringify(r.datos));
  assert.ok(cuerpos.length >= 2);
  assert.ok(cuerpos.every((c) => c.datos.numero === null), "nunca un número inventado");
  assert.deepEqual(r.datos.recepcion, { pedidoId: 913, comprobanteId: 512, numeroDelComprobante: null });
});

test("HERRAMIENTA CON NÚMERO: sin cambios, el número del papel viaja tal cual", async () => {
  const { consultar, cuerpos } = rutasDeLaHerramienta();
  const r = await herramienta.ejecutar({ proveedorId: PROVEEDOR, numero: "0003-00012345", total: 175000, renglones: compra().renglones }, consultar, { origen: "https://operix.cloud" });
  assert.equal(r.status, 200, JSON.stringify(r.datos));
  assert.ok(cuerpos.every((c) => c.datos.numero === "0003-00012345"));
  assert.equal(r.datos.recepcion.numeroDelComprobante, "0003-00012345");
});

// ── LA RUTA ───────────────────────────────────────────────────────────────

const sinComentarios = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
const ruta = sinComentarios(fs.readFileSync(new URL("../../../app/api/compras-proveedor/comprobantes/desde-datos/route.js", import.meta.url), "utf8"));

test("LA RUTA: sin número busca por huella, con número por identidad, y un número ilegible se rechaza", () => {
  assert.doesNotMatch(ruta, /SIN_NUMERO/, "volvió a exigir el número");
  assert.match(ruta, /const sinNumero = !lectura\.identidad\.puntoVenta \|\| !lectura\.identidad\.numero;/);
  assert.match(ruta, /if \(vinoNumero && sinNumero\)/);
  assert.match(ruta, /motivo: "NUMERO_ILEGIBLE"/);
  assert.match(
    ruta,
    /const yaEsta = sinNumero\s*\? await comprobanteConLaMismaHuella\(prisma, \{ grupoId, proveedorId, lectura, aGuardar: puerta\.aGuardar \}\)\s*: await comprobanteConLaMismaIdentidad\(prisma, \{ grupoId, proveedorId, identidad: puerta\.aGuardar \}\);/
  );
});
