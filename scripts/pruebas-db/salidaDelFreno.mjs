// SI EL CIERRE FRENA POR UN COSTO ACEPTADO, CORREGIR SIEMPRE TIENE UNA SALIDA (2026-12-31).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al npm run test:db -- salidaDelFreno
//
// El cierre frena si un costo aceptado no va a entrar. Acá cada caso se acepta
// primero y después el renglón queda en un estado que apaga la pregunta del
// precio (`hayDiferenciaDePrecio`): la hoja tiene que ofrecer dejar el que tenía,
// y con eso la recepción se cierra desde la pantalla.
//
//   · Hay que elegir en qué viene (la escala sin deducir): por la ficha y por el papel.
//   · Falta leer un papel de la entrega.
//   · Los números pueden ser los de otra fila (corrimiento).
//   · El papel no cierra, o quedó de una lectura anterior: no frenan nunca.
//
// Falta uno, que no se da con un renglón aceptado: "la cuenta no da el importe".
// La cantidad y el precio de la fila salen de la misma lectura del mismo
// importe, así que al corregir el papel o la ficha se mueven juntos. La salida
// pregunta por el resultado y no por el motivo: si un día pasara, también está.

import { correr, igual, json, ok, requerir, seccion } from "./lib/entregaPreparada.mjs";

import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DECISION_DE_PRECIO } from "@/lib/compras-proveedor/decisionDePrecio";
import { AVISO_PAPEL_CORRIDO, hayDiferenciaDePrecio, motivoSinComparacion, saltoDePrecioAceptable } from "@/lib/compras-proveedor/estadoDeLineaFacturada";

const { default: HojaCorregirLinea } = await import("../../components/compras-proveedor/HojaCorregirLinea.jsx");
const { ACEPTA_FACTURA, DEJA_EL_MIO } = DECISION_DE_PRECIO;
const DE_6 = { enQueViene: "bulto", unidadesPorBulto: 6 };

/** La opción de la hoja, como la ve la persona: null si no está. */
function opcion(fila, titulo) {
  const html = renderToStaticMarkup(
    React.createElement(HojaCorregirLinea, { fila, abierta: true, onCerrar() {}, onGuardar() {}, onCorregirPapel() {}, onAceptarPrecio() {}, onDejarMiPrecio() {} })
  );
  const boton = html.split("<button").find((b) => b.includes(`>${titulo}<`));
  return boton ? { marcada: /aria-pressed="true"/.test(boton.slice(0, boton.indexOf(">"))) } : null;
}
const DEJAR = "Dejar el que tenía";
const ACEPTAR = "Aceptar el precio nuevo";

await correr({ marca: "ci-salida-freno", clienteId: 8136, conLocal: true }, async (E) => {
  const { c, renglon, corregirPapel } = E;
  const laFila = async (P) => (await E.filasDe(P)).find((f) => f.lineaId === P.lineas[0].id);

  async function aceptado({ factor = 1, viene, otros = [[2000, 2]] } = {}) {
    const p = await E.producto({ costo: 10000, factor });
    const mas = [];
    for (const [costo, cantidad] of otros) mas.push(renglon(await E.producto({ costo, factor: 1 }), cantidad, costo));
    const P = await E.preparar([renglon(p, 4, 11000, viene), ...mas]);
    await E.elegir(P, ACEPTA_FACTURA);
    return [p, P];
  }

  /** Frena, la hoja no pregunta el precio, ofrece dejar, y con eso cierra. */
  async function conSalida(t, [p, P], { costo, motivo }) {
    const f = await laFila(P);
    igual(`${t}: la hoja no tiene un precio que preguntar`, [hayDiferenciaDePrecio(f), saltoDePrecioAceptable(f), motivoSinComparacion(f)], [false, false, motivo]);
    const frenado = await E.cerrarPorPantalla(P);
    ok(`${t}: el cierre frena y manda a Corregir`, frenado.ok !== true && /aceptaste .*Abrí Corregir/.test(frenado.error ?? ""), json(frenado).slice(0, 300));
    igual(`${t}: la hoja ofrece dejar el que tenía, sin marcarlo, y nada más`, [opcion(f, DEJAR), opcion(f, ACEPTAR)], [{ marcada: false }, null]);
    requerir(`${t}: se deja`, (await E.elegirPrecio(P, f, DEJA_EL_MIO, null)).ok === true);
    igual(`${t}: y ya no se pregunta`, opcion(await laFila(P), DEJAR), null);
    const r = await E.cerrarPorPantalla(P);
    igual(`${t}: cierra, y el costo queda`, [r.ok, await E.costoDe(p)], [true, costo], json(r).slice(0, 300));
  }

  seccion("A · Hay que elegir en qué viene");
  {
    const [p, P] = await aceptado({ factor: 6, viene: DE_6 });
    await E.moverLaFicha(p, 30000);
    await conSalida("se movió la ficha", [p, P], { costo: 30000, motivo: "Elegí en qué viene." });
  }
  {
    const [p, P] = await aceptado({ factor: 6, viene: DE_6 });
    requerir("se corrige el papel", (await corregirPapel(P, { 0: { cantidad: 11, importe: 44000 } })).ok === true);
    await conSalida("se corrigió la cantidad del papel", [p, P], { costo: 10000, motivo: "Elegí en qué viene." });
  }
  {
    // Otra recepción del mismo producto dejó el suyo: esa decisión no es de acá.
    const [p, P] = await aceptado({ factor: 6, viene: DE_6 });
    const Q = await E.preparar([renglon(p, 5, 12000, DE_6)]);
    await E.elegir(Q, DEJA_EL_MIO);
    await E.moverLaFicha(p, 30000);
    await conSalida("y en otra recepción se había dejado el que tenía", [p, P], { costo: 30000, motivo: "Elegí en qué viene." });
  }

  seccion("B · Falta leer un papel de la entrega");
  {
    const [p, P] = await aceptado();
    await E.moverLaFicha(p, 5000);
    await E.papelSinLeer(P);
    await conSalida("y se movió la ficha", [p, P], { costo: 5000, motivo: null });
  }

  seccion("C · Los números pueden ser los de otra fila");
  {
    const [p, P] = await aceptado({ otros: [[2000, 2], [500, 6], [55000, 1]] });
    // Solo se busca con un pedido hecho antes: en uno que nació del papel no hay contra qué probar.
    await c.pedidoProveedor.update({ where: { id: P.pedidoId }, data: { nacidoDeFactura: false } });
    const r = await corregirPapel(P, {
      0: { cantidad: 5, importe: 55000 }, 1: { cantidad: 4, importe: 44000 }, 2: { cantidad: 2, importe: 4000 }, 3: { cantidad: 6, importe: 3000 },
    });
    requerir("se corrige el papel y cierra", r.ok === true && r.cierra === true, json(r).slice(0, 300));
    await E.moverLaFicha(p, 5000);
    await conSalida("y se movió la ficha", [p, P], { costo: 5000, motivo: AVISO_PAPEL_CORRIDO });
  }

  seccion("D · Un papel que no propone costo no frena");
  {
    const [p, P] = await aceptado();
    requerir("se corrige y no cierra", (await corregirPapel(P, { 1: { cantidad: 7, importe: 9999 } })).cierra === false);
    igual("el papel no cierra: la hoja no ofrece nada", opcion(await laFila(P), DEJAR), null);
    igual("y se recibe con el costo que tenía", [(await E.cerrarPorPantalla(P)).ok, await E.costoDe(p)], [true, 10000]);
  }
  {
    const [p, P] = await aceptado();
    // Lo que dejaba el lector anterior al 2026-10-10: sin el costo final del renglón.
    await c.comprobanteLinea.updateMany({ where: { comprobanteId: P.lineas[0].comprobanteId }, data: { costoFinalRenglon: null } });
    igual("una lectura anterior: la hoja no ofrece nada", opcion(await laFila(P), DEJAR), null);
    igual("y se recibe con el costo que tenía", [(await E.cerrarPorPantalla(P)).ok, await E.costoDe(p)], [true, 10000]);
  }

  seccion("E · Lo que ya tiene salida queda como estaba");
  {
    const [p, P] = await aceptado();
    igual("aceptado y va a entrar: no se ofrece dejarlo", [opcion(await laFila(P), DEJAR), (await E.cerrarPorPantalla(P)).ok, await E.costoDe(p)], [null, true, 11000]);
  }
  {
    const [p, P] = await aceptado();
    await E.moverLaFicha(p, 5000);
    const f = await laFila(P);
    igual("se movió la ficha y se puede comparar: las dos opciones", [opcion(f, ACEPTAR) !== null, opcion(f, DEJAR) !== null], [true, true]);
  }
});
