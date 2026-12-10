// lib/mcp/gastoDelChat.test.mjs
//
// Las piezas puras de `registrar_gasto`. Las categorías tienen la forma que
// devuelve `/api/finanzas/gastos/categorias` (`categoriasDeGasto`, `{ id,
// nombre }`) con los nombres que sembró la migración `20260929230000_gastos`
// más "Consumo del personal"; sin Sueldos, como las pide la pantalla. Lo que la
// herramienta hace contra la base lo probaba `scripts/mcp/probarMcpContraBase.mjs`,
// borrado el 2026-12-10 porque no corría en `test:db` ni en CI.
//
//   node --import ./scripts/alias-loader.mjs --test lib/mcp/gastoDelChat.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  FORMA_DE_PAGO,
  cajaDelGasto,
  categoriaDelGasto,
  cuerpoDelGastoDictado,
  dondeImpacta,
  mismosGastos,
  queFaltaDelGasto,
} from "./gastoDelChat.js";
import { cuerpoDelNuevoGasto, PAGO_AL_CREAR } from "@/lib/finanzas/nuevoGasto";

const CATEGORIAS = [
  { id: 1, nombre: "Servicios" },
  { id: 2, nombre: "Alquiler" },
  { id: 4, nombre: "Mantenimiento" },
  { id: 5, nombre: "Insumos y limpieza" },
  { id: 6, nombre: "Impuestos" },
  { id: 8, nombre: "Consumo del personal" },
  { id: 7, nombre: "Otros" },
];

test("la categoría: nombre exacto (sin acentos ni mayúsculas), la única que coincide, el id elegido", () => {
  assert.equal(categoriaDelGasto({ categoria: "ALQUILER" }, CATEGORIAS).categoria.id, 2);
  assert.equal(categoriaDelGasto({ categoria: "limpieza" }, CATEGORIAS).categoria.id, 5);
  assert.equal(categoriaDelGasto({ categoriaId: 6 }, CATEGORIAS).categoria.id, 6);
});

test("ambigua o inexistente vuelve con candidatas y no inventa; el consumo del personal no se ofrece", () => {
  const amb = categoriaDelGasto({ categoria: "s" }, CATEGORIAS);
  assert.match(amb.pendiente, /coincide con/);
  assert.ok(amb.candidatos.length > 1);
  const no = categoriaDelGasto({ categoria: "luz" }, CATEGORIAS);
  assert.match(no.pendiente, /No hay una categoría/);
  assert.match(no.pendiente, /No se crean categorías/);
  assert.equal(no.candidatos.length, 6);
  assert.ok(!no.candidatos.some((c) => c.nombre === "Consumo del personal"));
  assert.ok(categoriaDelGasto({ categoria: "consumo del personal" }, CATEGORIAS).pendiente);
  assert.ok(categoriaDelGasto({ categoriaId: 8 }, CATEGORIAS).pendiente);
  assert.match(categoriaDelGasto({}, CATEGORIAS).pendiente, /Falta la categoría/);
});

test("lo obligatorio que falta se dice: importe y forma de pago", () => {
  assert.match(queFaltaDelGasto({ formaPago: "efectivo" }), /importe/);
  assert.match(queFaltaDelGasto({ importe: 100 }), /forma de pago/);
  assert.match(queFaltaDelGasto({ importe: 0, formaPago: "otro" }), /importe/);
  assert.equal(queFaltaDelGasto({ importe: 100, formaPago: "pendiente" }), null);
});

test("la caja de un efectivo: la única abierta, la elegida, o pendiente diciendo por qué", () => {
  const t = [{ id: 10, quien: "Ana" }, { id: 11, quien: "Juan" }];
  assert.equal(cajaDelGasto({}, [t[0]]).turno.id, 10);
  assert.equal(cajaDelGasto({ turnoId: 11 }, t).turno.id, 11);
  assert.match(cajaDelGasto({}, t, { local: "Mini" }).pendiente, /2 cajas abiertas/);
  assert.match(cajaDelGasto({}, [], { local: "Mini" }).pendiente, /no hay ninguna/);
  assert.ok(cajaDelGasto({ turnoId: 99 }, t).pendiente);
});

test("el cuerpo es el de 'Nuevo gasto' (cuerpoDelNuevoGasto): pendiente sin pago; un medio paga el total; efectivo con su caja", () => {
  const categoria = CATEGORIAS[1];
  const pend = cuerpoDelGastoDictado({ categoria: "alquiler", importe: 50000, formaPago: FORMA_DE_PAGO.PENDIENTE, comprobante: "A-1" }, { categoria, fecha: "2026-12-05", clave: "k" });
  assert.deepEqual(
    pend,
    cuerpoDelNuevoGasto(
      { categoriaId: "2", concepto: "alquiler", total: 50000, fecha: "2026-12-05", beneficiario: "", comprobante: "A-1", vencimiento: "", pago: PAGO_AL_CREAR.PENDIENTE, monto: 50000, medio: "TRANSFERENCIA", turnoId: "", fechaPago: "2026-12-05" },
      "k"
    )
  );
  assert.equal(pend.pagoInicial, null);
  const ef = cuerpoDelGastoDictado({ categoria: "alquiler", detalle: "Alquiler diciembre", importe: 1500, formaPago: FORMA_DE_PAGO.EFECTIVO }, { categoria, turno: { id: 10 }, fecha: "2026-12-05", clave: "k" });
  assert.deepEqual(ef.pagoInicial, { monto: 1500, medio: "EFECTIVO", turnoId: 10, fecha: null });
  assert.equal(ef.concepto, "Alquiler diciembre");
  const mp = cuerpoDelGastoDictado({ categoria: "alquiler", importe: 1500, formaPago: FORMA_DE_PAGO.MERCADO_PAGO }, { categoria, fecha: "2026-12-04", clave: "k" });
  assert.deepEqual(mp.pagoInicial, { monto: 1500, medio: "MERCADO_PAGO", turnoId: null, fecha: "2026-12-04" });
});

test("dónde impacta, y la huella ignora la clave pero no el importe", () => {
  assert.match(dondeImpacta({ formaPago: "pendiente" }), /Queda pendiente/);
  assert.match(dondeImpacta({ formaPago: "efectivo" }, { id: 10, quien: "Ana" }), /Caja #10 \(Ana\)/);
  assert.match(dondeImpacta({ formaPago: "transferencia" }), /no toca ninguna caja/);
  assert.equal(mismosGastos([{ total: 1, idempotencyKey: "a" }], [{ total: 1, idempotencyKey: "b" }]), true);
  assert.equal(mismosGastos([{ total: 1 }], [{ total: 2 }]), false);
  // Lo guardado vuelve de un jsonb con las claves en otro orden: es lo mismo.
  assert.equal(mismosGastos([{ total: 1, concepto: "x", pagoInicial: { monto: 1, medio: "EFECTIVO" } }], [{ pagoInicial: { medio: "EFECTIVO", monto: 1 }, concepto: "x", total: 1 }]), true);
});
