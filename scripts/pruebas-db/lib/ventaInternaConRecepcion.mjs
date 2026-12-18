// LA VENTA INTERNA DEL DEPÓSITO AL MINI Y SU RECEPCIÓN CON DIFERENCIAS, POR SUS RUTAS.
//
// Lo usan los dos candados de Postgres del INC-0016: el del arreglo
// (`costoCorreccionRecepcion.mjs`) y el de la reparación de lo histórico
// (`reparacionCostoDividido.mjs`). Un solo armado: dos que hacen lo mismo se
// rompen el día que uno cambia (CLAUDE.md, regla 1).
//
// Todo lo que importa se escribe por la aplicación: la venta la graba
// `pos-ventas/crear`, el remito lo arma esa misma venta y la corrección la
// aplica `confirmar-recepcion`. Lo único que se escribe a mano es la base de
// la prueba —grupo, locales, usuarios, fichas— y el corrimiento del libro.

import { abrirTurnoDePrueba, crearOperadorDeCaja, crearProductoVendible } from "../fixturePos.mjs";

const ORIGEN = "http://ci";

/**
 * El depósito, el mini, el cliente interno con lista a costo y las seis fichas
 * de los casos, con el libro corrido dos días atrás.
 *
 * @param {object} c  cliente en nivel ESCRITURA sobre la copia del runner.
 * @param {{ marca: string, requerir: Function }} opciones
 */
export async function sembrarDepositoYMini(c, { marca, requerir }) {
  if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-costo-correccion-0123456789abcdef";
  const { NextRequest } = await import("next/server");
  const { leerUsuario } = await import("../../../lib/mcp/oauthServidor.js");
  const { cookiesDelUsuario } = await import("../../../lib/mcp/rutaDelErp.js");
  const { firmarTokenOperador, OperadorCookie } = await import("../../../lib/operador.js");
  const R = {
    venta: await import("../../../app/api/pos-ventas/crear/route.js"),
    guardar: await import("../../../app/api/transferencias/guardar-recepcion/route.js"),
    revisar: await import("../../../app/api/transferencias/revisar-producto/route.js"),
    confirmar: await import("../../../app/api/transferencias/confirmar-recepcion/route.js"),
  };
  const json = (x) => JSON.stringify(x, (_, v) => (typeof v === "bigint" ? String(v) : v));
  const n = (x) => (x === null || x === undefined ? null : Number(x));

  /** Una ruta como la llama la pantalla. */
  async function comoPantalla(usuario, handler, metodo, ruta, { cuerpo, contexto, extraCookie } = {}) {
    const u = await leerUsuario(c, usuario.id);
    let cookie = cookiesDelUsuario(u, contexto);
    if (extraCookie) cookie = `${cookie}; ${extraCookie}`;
    const headers = { cookie };
    if (cuerpo !== undefined) headers["content-type"] = "application/json";
    const req = new NextRequest(new URL(ruta, ORIGEN), { method: metodo, headers, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
    const res = await handler[metodo](req);
    return { status: res.status, ...(await res.json().catch(() => ({}))) };
  }

  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  const local = await c.local.create({ data: { nombre: `${marca}-mini` } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: local.id } });
  for (const l of [dep, local]) await c.configuracionLocal.create({ data: { localId: l.id, exigirOperador: false, allowNegativeStock: true } });
  const rol = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  const usuario = (nombre, localId) =>
    c.usuario.create({ data: { nombre: `${marca}-${nombre}`, email: `${marca}-${nombre}@ci.local`, passwordHash: "x", rolId: rol.id, localId, activo: true } });
  const uDep = await usuario("deposito", dep.id);
  const uLocal = await usuario("local", local.id);
  const opDep = await crearOperadorDeCaja(c, { localId: dep.id, nombre: `${marca}-cajero-dep` });
  const opLocal = await crearOperadorDeCaja(c, { localId: local.id, nombre: `${marca}-cajera-mini` });
  const pinDe = (op, localId) => `${OperadorCookie.nombre}=${firmarTokenOperador({ operadorId: op.id, nombre: op.nombre, localId })}`;
  const pinDep = pinDe(opDep, dep.id);
  const pinLocal = pinDe(opLocal, local.id);
  const enDep = { localId: dep.id, esDeposito: true };
  const enLocal = { localId: local.id, esDeposito: false };
  const turno = await abrirTurnoDePrueba(c, { localId: dep.id, vendedorId: uDep.id, operadorId: opDep.id });

  // La lista "a costo" del cliente interno: tipoBase COSTO con margen 0 es lo
  // que `pos-ventas/crear` graba como COSTO_PURO.
  const lista = await c.listaPrecio.create({ data: { grupoId: grupo.id, nombre: `${marca}-costo`, tipoBase: "COSTO", margenPorcentaje: 0 } });
  const cliente = await c.cliente.create({
    data: { grupoId: grupo.id, localId: dep.id, nombre: `${marca}-mini (interno)`, localVinculadoId: local.id, listaPrecioId: lista.id },
  });

  // Las fichas como están en la base: el costo de la ficha es el del PACK.
  const producto = async (nombre, precioVenta, precioCosto, ficha) => {
    const p = await crearProductoVendible(c, { grupoId: grupo.id, localId: dep.id, nombre, precioVenta, precioCosto, stock: 1000 });
    if (ficha) await c.productoBase.update({ where: { id: p.baseId }, data: ficha });
    return p;
  };
  const productos = {
    coca: await producto("COCA COLA 1,5 L", 27000, 22500, { unidad_medida: "pack", factor_pack: 6 }),
    aceite: await producto("ACEITE COCINERO 900 ML X15", 67800, 56500, { unidad_medida: "pack", factor_pack: 15 }),
    agua: await producto("AGUA 2 L X6", 7200, 6000, { unidad_medida: "pack", factor_pack: 6 }),
    queso: await producto("QUESO CREMOSO", 9800, 6500, { unidad_medida: "kg" }),
    salame: await producto("SALAME MILAN PIEZA", 12000, 8000, {
      unidad_medida: "kg", modoVentaDeposito: "PIEZA", pesoReferenciaKg: 1.5, modoCompraProveedor: "UNIDAD",
    }),
    cif: await producto("CIF LIMA 300ml", 2500, 1832.67),
  };

  // ── El libro arranca dos días antes ──────────────────────────────────────
  //
  // El detector (y la auditoría y la reparación, que lo reusan) solo compara
  // contra días VALORIZADOS, y el primero es el día siguiente al punto cero del
  // libro y a la activación del de costos. En una base recién armada los dos
  // son hoy, y no habría contra qué comparar: daría cero con o sin el defecto
  // —medido: con la división vieja daba cero—. Por eso lo escrito hasta acá
  // (la activación de la plantilla, las fichas, sus costos y su stock inicial)
  // se corre dos días atrás, como hace `reubicar` en `mcpAnomaliasOperativas.mjs`.
  // Las ventas y la recepción quedan hoy. Se apagan los triggers de
  // inmutabilidad: solo en la copia que se tira.
  const [{ base: nombreBase }] = await c.$queryRaw`SELECT current_database() AS "base"`;
  requerir("corre sobre una copia descartable del runner", /_t_|_contra_/.test(nombreBase), `la base es ${nombreBase}: correrla con npm run test:db`);
  const [{ corte }] = await c.$queryRaw`SELECT (clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3)::text AS "corte"`;
  for (const t of ["MovimientoStock", "ReinterpretacionDeStock", "CostoBaseVersion", "CostoUbicacionVersion", "LibroCostoActivacion", "PrecioVentaVersion"]) {
    await c.$executeRawUnsafe(`ALTER TABLE "${t}" DISABLE TRIGGER "${t}_inmutable"`);
    await c.$executeRawUnsafe(
      `UPDATE "${t}" SET "instante" = "instante" - interval '2 days', "dia" = "libro_stock_dia"("instante" - interval '2 days') WHERE "instante" <= '${corte}'`
    );
    await c.$executeRawUnsafe(`ALTER TABLE "${t}" ENABLE TRIGGER "${t}_inmutable"`);
  }

  // El carrito como lo manda el POS del depósito (`itemCrearPayload`): en
  // NORMAL cuenta bultos al precio del bulto; en UNIDAD_REMANENTE cuenta
  // unidades al precio y al costo de la unidad.
  const linea = (p, nombre, precio, cantidad, precioCosto, modoVentaLinea = "NORMAL", listaPrecioId = lista.id) => ({
    productoBaseId: p.baseId, nombre, precio, cantidad, precioCosto, modoVentaLinea,
    listaPrecioId, tipoPrecioAplicado: listaPrecioId ? "COSTO_PURO" : "PRECIO_VENTA", margenAplicado: listaPrecioId ? 0 : null,
    esServicio: false, importeBaseServicio: null, subtotalFijado: null,
  });
  // `medio` (auditoría 2026-12-18): por defecto EFECTIVO, como siempre; FIADO
  // para la venta interna a cuenta corriente del local vinculado.
  const vender = async (txn, items, clienteId, medio = "EFECTIVO") => {
    const total = items.reduce((a, i) => a + Math.round(i.precio * i.cantidad * 100), 0) / 100;
    return comoPantalla(uDep, R.venta, "POST", "/api/pos-ventas/crear", {
      cuerpo: {
        clientTxnId: `${marca}-${txn}`, localId: dep.id, turnoId: turno.id, ...(clienteId ? { clienteId } : {}),
        formaPago: medio, totalPantalla: total, items, pagos: [{ medio, monto: total }],
      },
      contexto: enDep, extraCookie: pinDep,
    });
  };

  /**
   * El mini cuenta, revisa y confirma, con un faltante de una unidad de lo que
   * diga `faltaUnoDe` y el resto como vino. Lo contado va como lo manda la
   * pantalla: los bultos (o kilos, piezas, unidades) en `recibido` y las
   * sueltas del pack en `recibidoUnidadesSueltas`, tal como el remito los dejó
   * en `cantidadPresentada` y `sueltasEnviadas`.
   */
  //
  // Un renglón del remito VIEJO —sin presentación congelada, como el de la
  // transferencia 180— se cuenta en su `cantidad` y su `unidadEnviada`.
  const recibirConFaltante = async (transf, faltaUnoDe) => {
    const falta = (d) => d.producto.baseId === faltaUnoDe.baseId;
    const contado = (d) => ({
      recibido: (d.presentacionEnvio == null ? n(d.cantidad) : n(d.cantidadPresentada)) - (falta(d) ? 1 : 0),
      recibidoUnidadesSueltas: n(d.sueltasEnviadas),
      motivoPrincipal: falta(d) ? "Producto dañado" : null,
    });
    const g = await comoPantalla(uLocal, R.guardar, "POST", "/api/transferencias/guardar-recepcion", {
      cuerpo: { transferenciaId: transf.id, items: transf.detalle.map((d) => ({ id: d.id, ...contado(d) })) },
      contexto: enLocal, extraCookie: pinLocal,
    });
    requerir("guarda lo contado", g.status === 200, json(g).slice(0, 300));
    for (const d of transf.detalle) {
      const rv = await comoPantalla(uLocal, R.revisar, "POST", "/api/transferencias/revisar-producto", {
        cuerpo: { transferenciaId: transf.id, detalleId: d.id, ...contado(d) },
        contexto: enLocal, extraCookie: pinLocal,
      });
      requerir(`revisa ${d.nombre ?? d.id}`, rv.status === 200, json(rv).slice(0, 300));
    }
    const cf = await comoPantalla(uLocal, R.confirmar, "POST", "/api/transferencias/confirmar-recepcion", {
      cuerpo: { transferenciaId: transf.id }, contexto: enLocal, extraCookie: pinLocal,
    });
    requerir("confirma la recepción", cf.status === 200 && cf.ok === true, json(cf).slice(0, 400));
  };

  /** La transferencia que creó una venta interna, con su detalle y la ficha de cada renglón. */
  const transferenciaDe = (ventaId) =>
    c.transferencia.findFirst({
      where: { ventaId },
      include: { detalle: { orderBy: { id: "asc" }, include: { producto: { select: { baseId: true } } } } },
    });

  return { grupo, dep, local, uDep, uLocal, lista, cliente, productos, linea, vender, recibirConFaltante, transferenciaDe, leerUsuario, ORIGEN };
}
