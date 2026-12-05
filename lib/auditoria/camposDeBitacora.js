// lib/auditoria/camposDeBitacora.js
//
// LOS CAMPOS EN CRIOLLO DE LAS FILAS QUE LAS OPERACIONES ESCRIBEN EN SU
// TRANSACCIÓN (`registrarEnBitacora`, lib/auditoria/interceptor.js).
//
// Puro: lo leen las rutas y los candados. Cada campo es `{ label, antes,
// despues }`, como los del flush, y cada valor va como texto, como los muestra
// la pantalla de la Bitácora.

const txt = (v) => (v === null || v === undefined ? null : String(v));

/**
 * Los renglones y los pagos de una corrección completa, del diff del motor
 * (`construirDiffProductos` y `construirDiffPagos`): uno por renglón agregado,
 * quitado o cambiado, y uno por medio de pago que cambió.
 */
export function camposDeLaCorreccion(diffProductos = {}, diffPagos = []) {
  const campos = [];
  const nombre = (l) => l?.nombre ?? `Producto #${l?.productoBaseId ?? "?"}`;
  for (const l of diffProductos.agregadas ?? []) {
    campos.push({ label: `Producto ${nombre(l)}`, antes: null, despues: `${l.cantidad} × ${l.precio}` });
  }
  for (const l of diffProductos.eliminadas ?? []) {
    campos.push({ label: `Producto ${nombre(l)}`, antes: `${l.cantidad} × ${l.precio}`, despues: null });
  }
  for (const l of diffProductos.modificadas ?? []) {
    campos.push({ label: `Producto ${nombre(l)}`, antes: `${l.cantidadAntes} × ${l.precioAntes}`, despues: `${l.cantidadDespues} × ${l.precioDespues}` });
  }
  for (const p of diffPagos ?? []) {
    campos.push({ label: `Pago ${String(p.medio).toLowerCase()}`, antes: txt(p.montoAntes), despues: txt(p.montoDespues) });
  }
  return campos;
}

/**
 * Lo cargado como recibido en un renglón de transferencia, SOLO cuando queda
 * con diferencia y cambió algo de lo persistido (cantidad, sueltas o motivo).
 * Un guardado que repite lo mismo, o uno que cierra sin diferencia, no deja
 * campo: la Bitácora cuenta las diferencias, no cada toque.
 *
 * `antes` es la fila persistida; `despues`, lo que se va a escribir.
 * Devuelve `null` cuando no hay nada que contar.
 */
export function campoDeRecepcionConDiferencia({ nombre, antes = {}, despues = {}, hayDiferencia }) {
  if (!hayDiferencia) return null;
  const forma = (f) => {
    if (f.recibido == null) return null;
    const sueltas = Number(f.recibidoUnidadesSueltas ?? 0);
    const motivo = [f.motivoPrincipal, f.motivoDetalle].filter(Boolean).join(": ");
    return `${txt(f.recibido)}${sueltas ? ` + ${txt(f.recibidoUnidadesSueltas)} sueltas` : ""}${motivo ? ` · ${motivo}` : " · sin motivo"}`;
  };
  const a = forma(antes);
  const d = forma(despues);
  if (a === d) return null;
  return { label: `Recibido ${nombre}`, antes: a, despues: d };
}

/** Renglones como campos que se van (o que había): "producto: cantidad". */
export function camposDeRenglones(renglones = [], { prefijo = "Producto", sale = true } = {}) {
  return renglones.map((r) => ({
    label: `${prefijo} ${r.nombre ?? `#${r.id}`}`,
    antes: sale ? txt(r.cantidad) : null,
    despues: sale ? null : txt(r.cantidad),
  }));
}
