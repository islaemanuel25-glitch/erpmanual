// MEDICIÓN DE LOS DAÑOS HISTÓRICOS DE LA AUDITORÍA DEL 2026-12-18. SOLO LECTURA.
//
//   DATABASE_URL=… node scripts/medir-danos-auditoria.mjs [--json <archivo>]
//
// En producción NO se corre desde el repo: viaja en la imagen y lo corre el
// despliegue en un contenedor descartable de la imagen que está atendiendo.
// Cómo: docs/deploy/MEDIR-DANOS-AUDITORIA.md.
//
// QUÉ MIDE. Lo que dejaron en la base los defectos de
// `docs/incidents/auditoria-2026-12-18.md` que ya están arreglados: cuántos
// casos, cuánta plata (o cuántas unidades de stock, valorizadas al costo de HOY
// con `costoPorUnidadFisica`, la función de la app), en qué ubicación y cuáles.
// Las consultas son las de ese informe, una por defecto, en `MEDICIONES`.
//
// POR QUÉ NO PUEDE ESCRIBIR. Todo corre en UNA transacción abierta con
// `SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY` —PostgreSQL
// rechaza cualquier escritura con 25006— y antes de la primera consulta se
// comprueba que la transacción quedó de verdad en solo lectura. La foto es una
// sola: todas las mediciones ven el mismo instante.
//
// POR QUÉ NO CARGA LA BASE. Cada consulta tiene `statement_timeout`
// (`TOPE_POR_CONSULTA`): si una tarda más, se corta esa sola —vuelve a su
// SAVEPOINT—, se informa como NO MEDIDA y las demás siguen. `lock_timeout`
// corto: una lectura no espera a nadie.
//
// Lo que no ve cada consulta está en su `limites` y se imprime con el
// resultado: un número sin sus límites se lee como más exacto de lo que es.

import { crearClientePrisma, LECTURA } from "./lib/clientePrisma.mjs";
import { costoPorUnidadFisica } from "../lib/conversiones/costoPorUnidadFisica.js";
import fs from "node:fs";
import { pathToFileURL } from "node:url";

export const TOPE_POR_CONSULTA = "60s";
export const TOPE_DE_BLOQUEO = "2s";
export const EN_PANTALLA = 50;

/**
 * Cada consulta devuelve filas con la misma forma:
 *   caso            texto que identifica el caso (los ids)
 *   ubicacion       el Local donde quedó el daño
 *   producto_local  si el daño es de stock: la fila a valorizar; si no, null
 *   unidades        unidades de stock (con signo: + de más en el sistema)
 *   pesos           plata (con signo), si el daño es de plata
 *   puntos          puntos de fidelidad, si el daño es de puntos
 *   detalle         lo demás, para el JSON
 * Un caso puede dar más de una fila (AUD-31 deja daño en dos ubicaciones).
 *
 * Una medición puede traer `valorizar(fila, unidades)`: los pesos de una fila
 * de stock con OTRO costo que el de hoy (AUD-56, el del momento de la venta).
 * Si devuelve null, la fila se valoriza al costo de hoy, como las demás.
 */
export const MEDICIONES = [
  {
    clave: "AUD-31",
    titulo: "Bolsa por pieza descontada de a 1 en el depósito",
    limites: [
      "Usa el factor de HOY de la ficha: si cambió desde la venta, la diferencia cambia con él.",
      "No sabe de la corrección a mano del 2026-11-16 (bitácora 7827–7840) sobre trece ventas internas de la 2210: esas salen y ya están compensadas.",
      "El destino se valoriza en su propia unidad de stock con la diferencia del depósito, como la consulta del informe.",
    ],
    sql: `
      WITH fichas AS (
        SELECT id FROM "ProductoBase"
        WHERE ("modoVentaDeposito" = 'PIEZA' AND COALESCE("pesoReferenciaKg", 0) > 0
               AND NOT (unidad_medida::text = 'kg' AND "modoCompraProveedor"::text = 'UNIDAD'))
           OR id = 2210
      ), lineas AS (
        SELECT v.id AS venta, v."createdAt" AS fecha, v."localId" AS deposito, t."destinoId" AS destino,
               b.id AS base, b.nombre, vd."productoLocalId", vd.cantidad, vd."cantidadStock",
               vd.cantidad * b.factor_pack - vd."cantidadStock" AS diferencia
        FROM "VentaDetalle" vd
        JOIN "Venta" v ON v.id = vd."ventaId"
        JOIN "Local" l ON l.id = v."localId"
        JOIN fichas f ON f.id = vd."productoBaseId"
        JOIN "ProductoBase" b ON b.id = f.id
        LEFT JOIN "Transferencia" t ON t."ventaId" = v.id AND t."canceladaEn" IS NULL
        WHERE l.es_deposito AND v."anuladaEn" IS NULL AND vd."cantidadStock" = vd.cantidad
          AND COALESCE(b.factor_pack, 1) > 1
          AND COALESCE(b.modo_envio::text, CASE WHEN b.unidad_medida::text IN ('pack', 'cajon') THEN 'SOLO_BULTO' ELSE 'SOLO_UNIDAD' END) <> 'SOLO_UNIDAD'
      )
      SELECT 'venta ' || venta || ' · ficha ' || base AS caso, deposito AS ubicacion, "productoLocalId" AS producto_local,
             diferencia AS unidades, NULL::numeric AS pesos, NULL::int AS puntos,
             jsonb_build_object('lado', 'depósito: de más en el sistema', 'venta', venta, 'ficha', base, 'nombre', nombre, 'fecha', fecha) AS detalle
      FROM lineas
      UNION ALL
      SELECT 'venta ' || venta || ' · ficha ' || base, destino, pl.id, -diferencia, NULL, NULL,
             jsonb_build_object('lado', 'destino: de menos en el sistema', 'venta', venta, 'ficha', base, 'nombre', lineas.nombre, 'fecha', fecha)
      FROM lineas JOIN "ProductoLocal" pl ON pl."localId" = lineas.destino AND pl."baseId" = lineas.base
      WHERE destino IS NOT NULL`,
  },
  {
    clave: "AUD-41",
    titulo: "Venta interna fiada recibida con faltante: la cuenta corriente cobra lo que no llegó",
    limites: ["Toma toda venta interna fiada viva cuya cuenta corriente no cierra con el total: un descuadre por otra causa también sale."],
    sql: `
      WITH internas AS (
        SELECT v.id, v.numero, v."localId" AS local_vende, cl."localVinculadoId" AS local_recibe, v.total
        FROM "Venta" v JOIN "Cliente" cl ON cl.id = v."clienteId"
        WHERE cl."localVinculadoId" IS NOT NULL AND v."anuladaEn" IS NULL
          AND (v."esFiado" OR EXISTS (SELECT 1 FROM "VentaPago" p WHERE p."ventaId" = v.id AND p.medio = 'FIADO'))
      ), deuda AS (
        SELECT m."ventaId", SUM(CASE WHEN m.direccion = 'DEBITO' THEN m.monto ELSE -m.monto END) AS deuda_cc
        FROM "MovimientoCuenta" m WHERE m."ventaId" IS NOT NULL GROUP BY m."ventaId"
      )
      SELECT 'venta ' || i.id AS caso, i.local_recibe AS ubicacion, NULL::int AS producto_local, NULL::numeric AS unidades,
             ROUND(COALESCE(d.deuda_cc, 0) - i.total, 2) AS pesos, NULL::int AS puntos,
             jsonb_build_object('numero', i.numero, 'vende', i.local_vende, 'total', i.total, 'deudaEnCuenta', COALESCE(d.deuda_cc, 0)) AS detalle
      FROM internas i LEFT JOIN deuda d ON d."ventaId" = i.id
      WHERE ROUND(COALESCE(d.deuda_cc, 0), 2) <> ROUND(i.total, 2)`,
  },
  {
    clave: "AUD-23 pago",
    titulo: "Pago de cuenta corriente acreditado dos veces",
    limites: ["Firma, no prueba: dos pagos iguales a menos de 2 minutos pueden ser de verdad. Cada uno se confirma con la persona."],
    sql: `
      SELECT 'pago ' || a.id || ' repetido en ' || b.id AS caso, a."localId" AS ubicacion, NULL::int AS producto_local,
             NULL::numeric AS unidades, b.monto AS pesos, NULL::int AS puntos,
             jsonb_build_object('cliente', a."clienteId", 'nombre', c.nombre, 'nota', a.nota, 'usuario', a."userId", 'fecha', a."createdAt", 'separacion', (b."createdAt" - a."createdAt")::text) AS detalle
      FROM "MovimientoCuenta" a
      JOIN "MovimientoCuenta" b ON b."clienteId" = a."clienteId" AND b.tipo = 'PAGO' AND b.direccion = a.direccion
        AND b.monto = a.monto AND b.nota IS NOT DISTINCT FROM a.nota AND b."userId" IS NOT DISTINCT FROM a."userId"
        AND b.id > a.id AND b."createdAt" - a."createdAt" BETWEEN interval '0' AND interval '2 minutes'
      JOIN "Cliente" c ON c.id = a."clienteId"
      WHERE a.tipo = 'PAGO' AND a."ventaId" IS NULL AND b."ventaId" IS NULL
        AND a."idempotencyKey" IS NULL AND b."idempotencyKey" IS NULL`,
  },
  {
    clave: "AUD-23 ajuste",
    titulo: "Ajuste de cuenta corriente aplicado dos veces",
    limites: ["Firma, no prueba: dos ajustes iguales a menos de 2 minutos pueden ser de verdad."],
    sql: `
      SELECT 'ajuste ' || a.id || ' repetido en ' || b.id AS caso, a."localId" AS ubicacion, NULL::int AS producto_local,
             NULL::numeric AS unidades, CASE WHEN b.direccion = 'DEBITO' THEN b.monto ELSE -b.monto END AS pesos, NULL::int AS puntos,
             jsonb_build_object('cliente', a."clienteId", 'nombre', c.nombre, 'direccion', a.direccion, 'nota', a.nota, 'usuario', a."userId", 'fecha', a."createdAt") AS detalle
      FROM "MovimientoCuenta" a
      JOIN "MovimientoCuenta" b ON b."clienteId" = a."clienteId" AND b.tipo = 'AJUSTE' AND b.direccion = a.direccion
        AND b.monto = a.monto AND b.nota IS NOT DISTINCT FROM a.nota AND b."userId" IS NOT DISTINCT FROM a."userId"
        AND b.id > a.id AND b."createdAt" - a."createdAt" BETWEEN interval '0' AND interval '2 minutes'
      JOIN "Cliente" c ON c.id = a."clienteId"
      WHERE a.tipo = 'AJUSTE' AND a."ventaId" IS NULL AND b."ventaId" IS NULL
        AND a."idempotencyKey" IS NULL AND b."idempotencyKey" IS NULL`,
  },
  {
    clave: "AUD-24",
    titulo: "Caja +/− duplicado al reintentar",
    limites: ["Firma, no prueba: dos Caja +/− iguales a menos de 2 minutos pueden ser legítimos (dos pagos al fletero)."],
    sql: `
      SELECT 'movimiento ' || a.id || ' repetido en ' || b.id AS caso, t."localId" AS ubicacion, NULL::int AS producto_local,
             NULL::numeric AS unidades, b.monto AS pesos, NULL::int AS puntos,
             jsonb_build_object('turno', a."turnoId", 'tipo', a.tipo, 'motivo', a.motivo, 'usuario', a."usuarioId", 'fecha', a."createdAt") AS detalle
      FROM "CajaMovimiento" a
      JOIN "CajaMovimiento" b ON b."turnoId" = a."turnoId" AND b.tipo = a.tipo AND b.monto = a.monto
        AND b.motivo IS NOT DISTINCT FROM a.motivo AND b."usuarioId" = a."usuarioId" AND b.id > a.id
        AND b."createdAt" - a."createdAt" BETWEEN interval '0' AND interval '2 minutes'
      JOIN "Turno" t ON t.id = a."turnoId"
      WHERE a."idempotencyKey" IS NULL AND b."idempotencyKey" IS NULL AND a.motivo NOT ILIKE 'Retiro de recaudaci%'
        AND NOT EXISTS (SELECT 1 FROM "ArqueoCaja" x WHERE x."cajaMovimientoRetiroId" IN (a.id, b.id))
        AND NOT EXISTS (SELECT 1 FROM "PagoProveedor" x WHERE x."cajaMovimientoId" IN (a.id, b.id) OR x."movimientoAnulacionId" IN (a.id, b.id))
        AND NOT EXISTS (SELECT 1 FROM "PagoGasto" x WHERE x."cajaMovimientoId" IN (a.id, b.id) OR x."movimientoAnulacionId" IN (a.id, b.id))
        AND NOT EXISTS (SELECT 1 FROM "CajaMovimientoDePago" x WHERE x."cajaMovimientoId" IN (a.id, b.id))`,
  },
  {
    clave: "AUD-26",
    titulo: "Ajuste manual de stock aplicado dos veces",
    limites: ["Firma, no prueba: dos ajustes iguales a menos de 2 minutos pueden ser legítimos.", "Solo sumar y restar: un fijar repetido no mueve nada."],
    sql: `
      SELECT 'ajuste ' || a.id || ' repetido en ' || b.id AS caso, a."localId" AS ubicacion, a."productoLocalId" AS producto_local,
             b."cantidadNueva" - b."cantidadAnterior" AS unidades, NULL::numeric AS pesos, NULL::int AS puntos,
             jsonb_build_object('accion', a.accion, 'causa', a."motivoPrincipal", 'motivo', a.motivo, 'usuario', a."userId", 'fecha', a."createdAt") AS detalle
      FROM "AuditoriaStock" a
      JOIN "AuditoriaStock" b ON b."localId" = a."localId" AND b."productoLocalId" = a."productoLocalId"
        AND b."userId" = a."userId" AND b.accion = a.accion AND b.id > a.id AND b."cantidadAnterior" = a."cantidadNueva"
        AND b."cantidadNueva" - b."cantidadAnterior" = a."cantidadNueva" - a."cantidadAnterior"
        AND b."motivoPrincipal" IS NOT DISTINCT FROM a."motivoPrincipal" AND b.motivo IS NOT DISTINCT FROM a.motivo
        AND b."createdAt" - a."createdAt" BETWEEN interval '0' AND interval '2 minutes'
      WHERE a.accion IN ('AJUSTE_SUMAR', 'AJUSTE_RESTAR') AND a."idempotencyKey" IS NULL AND b."idempotencyKey" IS NULL
        AND a."controlStockId" IS NULL AND a."transferenciaId" IS NULL AND a."cantidadNueva" <> a."cantidadAnterior"`,
  },
  {
    clave: "AUD-21",
    titulo: "Cambio de escala que pisó una venta confirmada en el medio",
    limites: [
      "Punto ciego: si la venta dejó un valor que justo divide, no aparece.",
      "El error se calcula con la escala que anotó el mismo cambio (`cambioDeEscala` toca la ficha y después el stock, en una transacción): la última ReinterpretacionDeStock de origen CAMBIO_DE_ESCALA de la ficha hasta ese instante. Sin ella, el caso sale sin unidades.",
    ],
    sql: `
      SELECT DISTINCT ON (c.id)
             'movimiento ' || c.id || ' (venta ' || v."origenRef" || ')' AS caso, c."localId" AS ubicacion, c."productoLocalId" AS producto_local,
             c."cantidadPosterior" - c."cantidadAnterior" * f.factor AS unidades, NULL::numeric AS pesos, NULL::int AS puntos,
             jsonb_build_object('ficha', c."origenRef", 'instante', c.instante, 'anterior', c."cantidadAnterior", 'posterior', c."cantidadPosterior", 'factor', f.factor) AS detalle
      FROM "MovimientoStock" c
      JOIN "MovimientoStock" v ON v."stockLocalId" = c."stockLocalId" AND v.origen IN ('VENTA', 'AJUSTE_MANUAL', 'CORRECCION_VENTA')
        AND v.id < c.id AND v.instante >= c.instante - interval '60 seconds'
      LEFT JOIN LATERAL (
        SELECT COALESCE(NULLIF(r."valorPosterior", '')::numeric, 1) / COALESCE(NULLIF(r."valorAnterior", '')::numeric, 1) AS factor
        FROM "ReinterpretacionDeStock" r
        WHERE r.entidad = 'ProductoBase' AND r.campo = 'sueltos_por_unidad' AND r."entidadId" = c."productoBaseId"
          AND r.origen = 'CAMBIO_DE_ESCALA' AND r.instante <= c.instante
        ORDER BY r.instante DESC, r.id DESC LIMIT 1
      ) f ON true
      WHERE c.origen = 'CAMBIO_DE_ESCALA' AND c."cantidadAnterior" <> 0 AND c."cantidadPosterior" % c."cantidadAnterior" <> 0
        AND (c."cantidadPosterior" = 0 OR c."cantidadAnterior" % c."cantidadPosterior" <> 0)
      ORDER BY c.id, v.id DESC`,
  },
  {
    clave: "AUD-22",
    titulo: "Venta que descontó con la escala vieja sobre el stock ya convertido",
    limites: ["No ve los componentes de combo, el consumo del personal ni la corrección, ni los cambios de escala anteriores al registro de reinterpretaciones."],
    sql: `
      SELECT 'venta ' || v."origenRef" || ' · ficha ' || v."productoBaseId" || ' · movimiento ' || v.id AS caso, v."localId" AS ubicacion,
             v."productoLocalId" AS producto_local,
             d."cantidadStock" * COALESCE(NULLIF(r."valorPosterior", '')::numeric, 1) / COALESCE(d."sueltosPorUnidadCongelado", 1) - d."cantidadStock" AS unidades,
             NULL::numeric AS pesos, NULL::int AS puntos,
             jsonb_build_object('descuento', v.instante, 'cambioDeEscala', r.instante, 'escalaVigente', r."valorPosterior", 'escalaConQueDesconto', d."sueltosPorUnidadCongelado", 'cantidadStock', d."cantidadStock") AS detalle
      FROM "MovimientoStock" v
      JOIN LATERAL (
        SELECT r.instante, r."valorPosterior" FROM "ReinterpretacionDeStock" r
        WHERE r.entidad = 'ProductoBase' AND r.campo = 'sueltos_por_unidad' AND r."entidadId" = v."productoBaseId" AND r.instante <= v.instante
        ORDER BY r.instante DESC, r.id DESC LIMIT 1
      ) r ON true
      JOIN "VentaDetalle" d ON d."ventaId" = (CASE WHEN v."origenRef" ~ '^[0-9]+$' THEN v."origenRef"::int END) AND d."productoBaseId" = v."productoBaseId"
      WHERE v.origen = 'VENTA' AND COALESCE(d."sueltosPorUnidadCongelado", 1) <> COALESCE(NULLIF(r."valorPosterior", '')::int, 1)`,
  },
  {
    clave: "AUD-22b",
    titulo: "Anulación que devolvió con la escala vieja sobre el stock ya convertido",
    limites: ["No ve los componentes de combo ni los cambios de escala anteriores al registro de reinterpretaciones."],
    sql: `
      WITH dev AS (
        SELECT m.id, m."localId", m."productoLocalId", m."productoBaseId", m.instante, vc."ventaId",
               m."cantidadPosterior" - m."cantidadAnterior" AS devuelto
        FROM "MovimientoStock" m JOIN "VentaCorreccion" vc ON vc.id = (CASE WHEN m."origenRef" ~ '^[0-9]+$' THEN m."origenRef"::int END)
        WHERE m.origen = 'ANULACION_VENTA'
      )
      SELECT 'movimiento ' || dev.id || ' (venta ' || dev."ventaId" || ')' AS caso, dev."localId" AS ubicacion, dev."productoLocalId" AS producto_local,
             dev.devuelto - SUM(d."cantidadStock" * COALESCE(NULLIF(r."valorPosterior", '')::int, 1) / COALESCE(d."sueltosPorUnidadCongelado", 1)) AS unidades,
             NULL::numeric AS pesos, NULL::int AS puntos,
             jsonb_build_object('ficha', dev."productoBaseId", 'instante', dev.instante, 'devuelto', dev.devuelto,
               'esperado', SUM(d."cantidadStock" * COALESCE(NULLIF(r."valorPosterior", '')::int, 1) / COALESCE(d."sueltosPorUnidadCongelado", 1)),
               'escalaVigente', r."valorPosterior") AS detalle
      FROM dev
      JOIN LATERAL (
        SELECT r."valorPosterior" FROM "ReinterpretacionDeStock" r
        WHERE r.entidad = 'ProductoBase' AND r.campo = 'sueltos_por_unidad' AND r."entidadId" = dev."productoBaseId" AND r.instante <= dev.instante
        ORDER BY r.instante DESC, r.id DESC LIMIT 1
      ) r ON true
      JOIN "VentaDetalle" d ON d."ventaId" = dev."ventaId" AND d."productoLocalId" = dev."productoLocalId"
      GROUP BY dev.id, dev."localId", dev."productoLocalId", dev."ventaId", dev."productoBaseId", dev.instante, dev.devuelto, r."valorPosterior"
      HAVING dev.devuelto <> SUM(d."cantidadStock" * COALESCE(NULLIF(r."valorPosterior", '')::int, 1) / COALESCE(d."sueltosPorUnidadCongelado", 1))`,
  },
  {
    clave: "AUD-55",
    titulo: "Caja cerrada por el cierre directo con un retiro a medio contar",
    limites: ["El importe es el efectivo que el retiro esperaba sacar: lo que quedó sin contar en el cierre, no necesariamente una pérdida."],
    sql: `
      SELECT 'retiro ' || r.id || ' (turno ' || r."turnoId" || ')' AS caso, t."localId" AS ubicacion, NULL::int AS producto_local,
             NULL::numeric AS unidades, r."efectivoRetiradoEsperado" AS pesos, NULL::int AS puntos,
             jsonb_build_object('estado', r.estado, 'corteEn', r."corteEn", 'cierre', t.cierre, 'diferenciaDelCierre', t."diferenciaEfectivo") AS detalle
      FROM "RetiroPreparacion" r JOIN "Turno" t ON t.id = r."turnoId"
      WHERE t.cierre IS NOT NULL AND r."corteEn" < t.cierre
        AND (r."confirmadoEn" IS NULL OR r."confirmadoEn" > t.cierre)
        AND (r."canceladoEn" IS NULL OR r."canceladoEn" > t.cierre)`,
  },
  {
    clave: "AUD-42 desde el arreglo",
    titulo: "Puntos de fidelidad no acreditados (ventas con puntosAcreditables, exacto)",
    limites: ["Puntos, no pesos."],
    sql: `
      SELECT 'venta ' || v.id AS caso, v."localId" AS ubicacion, NULL::int AS producto_local, NULL::numeric AS unidades,
             NULL::numeric AS pesos, v."puntosAcreditables" AS puntos,
             jsonb_build_object('numero', v.numero, 'cliente', v."clienteId", 'fecha', v.fecha) AS detalle
      FROM "Venta" v
      WHERE v."clienteId" IS NOT NULL AND v."anuladaEn" IS NULL AND v."puntosAcreditables" > 0
        AND NOT EXISTS (SELECT 1 FROM "ClientePuntoMovimiento" c WHERE c."ventaId" = v.id AND c.tipo = 'ACREDITACION' AND c."correccionId" = 0)`,
  },
  {
    clave: "AUD-42 historia",
    titulo: "Puntos de fidelidad no acreditados (ventas anteriores al arreglo, cota superior)",
    limites: ["Cota superior: no descuenta exclusiones ni cambios de configuración desde la venta.", "Puntos, no pesos."],
    sql: `
      SELECT 'venta ' || v.id AS caso, v."localId" AS ubicacion, NULL::int AS producto_local, NULL::numeric AS unidades,
             NULL::numeric AS pesos, FLOOR(v.total * COALESCE((p."reglasJson" ->> 'puntosPorPeso')::numeric, 0))::int AS puntos,
             jsonb_build_object('numero', v.numero, 'cliente', v."clienteId", 'total', v.total, 'fecha', v."createdAt") AS detalle
      FROM "Venta" v JOIN "PuntosConfigLocal" p ON p."localId" = v."localId" AND p.activo
      WHERE v."clienteId" IS NOT NULL AND v."anuladaEn" IS NULL AND v."puntosAcreditables" IS NULL
        AND FLOOR(v.total * COALESCE((p."reglasJson" ->> 'puntosPorPeso')::numeric, 0)) > 0
        AND NOT EXISTS (SELECT 1 FROM "ClientePuntoMovimiento" c WHERE c."ventaId" = v.id AND c.tipo = 'ACREDITACION')`,
  },
  {
    clave: "AUD-60",
    titulo: "Clientes con saldo de puntos negativo hoy (canje cruzado con una anulación)",
    limites: [
      "Puntos, no pesos: `puntos` es el saldo de hoy, negativo, con signo.",
      "El saldo es el de la app: por cliente, local y grupo, sumando el libro de puntos (créditos menos débitos).",
      "No dice qué venta lo dejó así: es el saldo, no el cruce. El detalle trae el último débito del cliente para empezar a mirar.",
      "No lee `puntosNoDescontados` (la columna del arreglo): mide lo que quedó de antes, que no la tiene.",
    ],
    sql: `
      WITH saldos AS (
        SELECT c."grupoId", c."localId", c."clienteId",
               SUM(CASE WHEN c.direccion = 'CREDITO' THEN c.puntos ELSE -c.puntos END)::int AS saldo,
               MAX(CASE WHEN c.direccion = 'DEBITO' THEN c.id END) AS ultimo_debito
        FROM "ClientePuntoMovimiento" c
        GROUP BY 1, 2, 3
      )
      SELECT 'cliente ' || s."clienteId" AS caso, s."localId" AS ubicacion, NULL::int AS producto_local, NULL::numeric AS unidades,
             NULL::numeric AS pesos, s.saldo AS puntos,
             jsonb_build_object('cliente', cl.nombre, 'grupo', s."grupoId", 'ultimoDebito', s.ultimo_debito,
               'ultimoDebitoNota', m.nota, 'ultimoDebitoFecha', m."createdAt", 'ultimoDebitoVenta', m."ventaId") AS detalle
      FROM saldos s JOIN "Cliente" cl ON cl.id = s."clienteId"
      LEFT JOIN "ClientePuntoMovimiento" m ON m.id = s.ultimo_debito
      WHERE s.saldo < 0`,
  },
  // ── Las sospechas, investigadas el 2026-12-20 ──────────────────────────────
  {
    clave: "AUD-56",
    titulo: "Renglones de venta congelados con costo 0 que debían tener costo (el POS mandaba el costo y sin él mandaba 0)",
    limites: [
      "Solo el costo 0: un costo viejo o falso distinto de 0 no se distingue desde la base.",
      "\"Debían tener costo\": la ficha de esa ubicación tenía costo cuando se vendió, según el libro de costos (CostoBaseVersion y CostoUbicacionVersion). Los que no lo tenían quedan afuera: su 0 era verdad.",
      "Los pesos son la ganancia que quedó inflada: el costo de lo vendido, al costo de la ficha EN EL MOMENTO DE LA VENTA y con su escala, por las unidades de stock que descontó. La unidad de stock se valoriza como el Valor del Stock (`costoPorUnidadFisica`); la venta desde el arreglo usa la cuenta del combo, que da lo mismo salvo en una ficha \"unidad\" con factor (la venta divide por el factor) y en una pieza comprada por bulto en el depósito (la venta cuenta kilos).",
      "Una venta anterior a todo el libro de costos de su producto no tiene costo al vender: se valoriza al costo de HOY y se cuenta en `alCostoDeHoy`; si hoy tampoco tiene, queda sin pesos.",
      "Las unidades son las vendidas a costo 0, no stock de más.",
    ],
    sql: `
      SELECT 'renglón ' || d.id || ' de la venta ' || v.id AS caso, v."localId" AS ubicacion, d."productoLocalId" AS producto_local,
             d."cantidadStock" AS unidades, NULL::numeric AS pesos, NULL::int AS puntos,
             jsonb_build_object('venta', v.id, 'numero', v.numero, 'fecha', v.fecha, 'nombre', d.nombre, 'cantidad', d.cantidad, 'precio', d.precio,
               'alVender', CASE WHEN b.version IS NULL THEN NULL ELSE jsonb_build_object(
                 'costoBase', b."precioCosto", 'costoUbicacion', u."precioCosto",
                 'esDeposito', COALESCE(u."esDeposito", l.es_deposito),
                 'unidadMedida', b."unidadMedida", 'factorPack', b."factorPack", 'pesoReferenciaKg', b."pesoReferenciaKg",
                 'pesoEsFijo', b."pesoEsFijo", 'modoCompraProveedor', b."modoCompraProveedor", 'modoVentaDeposito', b."modoVentaDeposito",
                 'sueltosPorUnidad', b."sueltosPorUnidad") END) AS detalle
      FROM "VentaDetalle" d JOIN "Venta" v ON v.id = d."ventaId" JOIN "Local" l ON l.id = v."localId"
      LEFT JOIN LATERAL (
        SELECT * FROM "CostoBaseVersion" x
        WHERE x."productoBaseId" = d."productoBaseId" AND x.instante <= v.fecha
        ORDER BY x.instante DESC, x.version DESC LIMIT 1
      ) b ON true
      LEFT JOIN LATERAL (
        SELECT * FROM "CostoUbicacionVersion" x
        WHERE x."productoLocalId" = d."productoLocalId" AND x.instante <= v.fecha
        ORDER BY x.instante DESC, x.version DESC LIMIT 1
      ) u ON true
      WHERE d."precioCosto" = 0 AND NOT d."esServicio" AND d."sueltosPorUnidadCongelado" IS NULL
        AND d."productoLocalId" IS NOT NULL AND d."cantidadStock" > 0 AND v."anuladaEn" IS NULL
        AND NOT EXISTS (SELECT 1 FROM "VentaDetalleComponente" k WHERE k."ventaDetalleId" = d.id)
        -- Debía tener costo: el efectivo de ese momento (el de la ubicación salvo
        -- vacío o 0, como precioDeLaUbicacion) era mayor que 0. Sin libro, no se sabe.
        AND (b.version IS NULL OR COALESCE(NULLIF(u."precioCosto", 0), b."precioCosto") > 0)`,
    // Con `costoPorUnidadFisica`, la misma que valoriza el stock de hoy en las
    // demás mediciones, pero con el costo y la escala del momento. No con
    // `valorDeUnaUnidadDeStock` de la venta: este script corre en producción con
    // `node` pelado y `lib/combos/costo.js` arrastra imports con "@/".
    valorizar: (f, unidades) => {
      const a = f.detalle?.alVender;
      if (!a || unidades === null) return null;
      const producto = {
        unidadMedida: a.unidadMedida, factorPack: a.factorPack, pesoReferenciaKg: num(a.pesoReferenciaKg), pesoEsFijo: a.pesoEsFijo,
        modoCompraProveedor: a.modoCompraProveedor, modoVentaDeposito: a.modoVentaDeposito, sueltos_por_unidad: a.sueltosPorUnidad,
      };
      const r = costoPorUnidadFisica({ costoBase: a.costoBase, costoLocal: a.costoUbicacion, producto, esDeposito: a.esDeposito === true });
      return r.estado === "CONOCIDO" ? redondear(unidades * r.costoPorUnidadFisica) : null;
    },
  },
  {
    clave: "AUD-57",
    titulo: "Pedidos a proveedor que parecen duplicados (mismo proveedor, misma ubicación, mismos renglones, creados a menos de 2 minutos)",
    limites: [
      "\"Parece\": desde la base no se distingue un doble toque de dos compras iguales hechas a propósito en el mismo minuto. Por eso es una lista para mirar, no un daño contado.",
      "Cada caso es un par: el pedido y el anterior que se le parece. Tres seguidos dan dos pares.",
      "Los renglones son los de HOY (producto, cantidad y unidad): un pedido editado después de crearse puede dejar de parecerse, o empezar a parecerse.",
      "Un pedido nacido de una factura nace sin renglones (los pone el papel al leerse): dos nacidos de factura del mismo proveedor y ubicación a menos de 2 minutos cuentan como parecidos aunque uno ya tenga los renglones del papel. Ése es el caso de AUD-57 que deja un segundo pedido listo para recibir.",
      "Recibido: estado RECIBIDO o con fecha de recibido. Pagado: con algún pago no anulado en su cuenta por pagar no anulada.",
      "Los pesos son el total real del segundo cuando los dos se recibieron (lo que pudo entrar dos veces al stock y a la deuda); si no, vacío.",
      "No lee la clave del intento (la columna del arreglo): mide lo que quedó de antes, que no la tiene.",
    ],
    sql: `
      WITH firmas AS (
        SELECT p.id, p."proveedorId", p."creadoEnLocalId", p."createdAt", p.estado, p."nacidoDeFactura", p."fechaRecibido", p."totalReal",
               CASE WHEN p."nacidoDeFactura" THEN 'nacido de factura'
                    ELSE COALESCE((SELECT string_agg(d."productoLocalId" || ':' || d.cantidad::numeric(18,3) || ':' || d.unidad, ',' ORDER BY d."productoLocalId", d.cantidad, d.unidad)
                                   FROM "PedidoProveedorDetalle" d WHERE d."pedidoId" = p.id), '') END AS renglones,
               EXISTS (SELECT 1 FROM "CuentaPorPagarProveedor" c JOIN "PagoProveedor" g ON g."cuentaId" = c.id
                       WHERE c."pedidoProveedorId" = p.id AND c."anuladaEn" IS NULL AND g."anuladoEn" IS NULL) AS pagado
        FROM "PedidoProveedor" p
      ),
      pares AS (
        SELECT f.*, LAG(f.id) OVER w AS id_anterior, LAG(f."createdAt") OVER w AS creado_anterior
        FROM firmas f
        WINDOW w AS (PARTITION BY f."proveedorId", f."creadoEnLocalId", f.renglones ORDER BY f."createdAt", f.id)
      )
      SELECT 'pedidos #' || a.id || ' y #' || b.id AS caso, b."creadoEnLocalId" AS ubicacion, NULL::int AS producto_local, NULL::numeric AS unidades,
             CASE WHEN (a.estado = 'RECIBIDO' OR a."fechaRecibido" IS NOT NULL) AND (b.estado = 'RECIBIDO' OR b."fechaRecibido" IS NOT NULL)
                  THEN b."totalReal" END AS pesos,
             NULL::int AS puntos,
             jsonb_build_object(
               'proveedor', b."proveedorId", 'nacidosDeFactura', b."nacidoDeFactura",
               'segundosEntreUnoYOtro', EXTRACT(EPOCH FROM (b."createdAt" - a."createdAt"))::int,
               'primero', jsonb_build_object('pedido', a.id, 'estado', a.estado, 'creado', a."createdAt",
                 'recibido', (a.estado = 'RECIBIDO' OR a."fechaRecibido" IS NOT NULL), 'pagado', a.pagado),
               'segundo', jsonb_build_object('pedido', b.id, 'estado', b.estado, 'creado', b."createdAt",
                 'recibido', (b.estado = 'RECIBIDO' OR b."fechaRecibido" IS NOT NULL), 'pagado', b.pagado),
               'losDosRecibidos', (a.estado = 'RECIBIDO' OR a."fechaRecibido" IS NOT NULL) AND (b.estado = 'RECIBIDO' OR b."fechaRecibido" IS NOT NULL),
               'losDosPagados', a.pagado AND b.pagado) AS detalle
      FROM pares b JOIN firmas a ON a.id = b.id_anterior
      WHERE b."createdAt" - b.creado_anterior < INTERVAL '2 minutes'`,
  },
  {
    clave: "AUD-58",
    titulo: "Pedidos al depósito que parecen duplicados (mismo local, mismo depósito, mismos renglones, creados a menos de 2 minutos)",
    limites: [
      "\"Parece\": desde la base no se distingue un doble toque de dos pedidos iguales hechos a propósito en el mismo minuto, ni dos personas del local armando cada una el suyo. Es una lista para mirar, no un daño contado.",
      "Cada caso es un par: el pedido y el anterior que se le parece. Tres seguidos dan dos pares.",
      "Los renglones son los de HOY (producto, cantidad pedida y unidad): el local los sigue cambiando hasta que el depósito empieza, así que un pedido editado puede dejar de parecerse o empezar a parecerse. Dos borradores vacíos cuentan como parecidos: es lo que dejaba la ruta que se borró.",
      "Entran también los cancelados, con su estado: un duplicado que alguien canceló no hizo daño, pero dice que pasó.",
      "Preparado: alguna línea revisada por el depósito (algo preparado, o decidida aunque sea en 0). Enviado: estado Enviando o Enviado.",
      "Sin pesos: lo que cuesta un pedido preparado dos veces está en las transferencias que salieron, no en el pedido.",
    ],
    sql: `
      WITH firmas AS (
        SELECT p.id, p."origenId", p."destinoId", p."createdAt", p.estado, p."usuarioId", p."solicitadoAt",
               COALESCE((SELECT string_agg(d."productoId" || ':' || COALESCE(d.sugerido, 0)::numeric(18,3) || ':' || d."unidadSugerida", ',' ORDER BY d."productoId", d.sugerido, d."unidadSugerida")
                         FROM "PosTransferenciaDetalle" d WHERE d."posTransferenciaId" = p.id), '') AS renglones,
               EXISTS (SELECT 1 FROM "PosTransferenciaDetalle" d
                       WHERE d."posTransferenciaId" = p.id AND (d.preparado > 0 OR d."revisadoEn" IS NOT NULL)) AS preparado,
               p.estado IN ('Enviando', 'Enviado') AS enviado
        FROM "PosTransferencia" p
      ),
      pares AS (
        SELECT f.*, LAG(f.id) OVER w AS id_anterior, LAG(f."createdAt") OVER w AS creado_anterior
        FROM firmas f
        WINDOW w AS (PARTITION BY f."origenId", f."destinoId", f.renglones ORDER BY f."createdAt", f.id)
      )
      SELECT 'pedidos al depósito #' || a.id || ' y #' || b.id AS caso, b."destinoId" AS ubicacion, NULL::int AS producto_local,
             NULL::numeric AS unidades, NULL::numeric AS pesos, NULL::int AS puntos,
             jsonb_build_object(
               'deposito', b."origenId", 'renglones', CASE WHEN b.renglones = '' THEN 0 ELSE array_length(string_to_array(b.renglones, ','), 1) END,
               'segundosEntreUnoYOtro', EXTRACT(EPOCH FROM (b."createdAt" - a."createdAt"))::int,
               'mismaPersona', a."usuarioId" = b."usuarioId",
               'primero', jsonb_build_object('pedido', a.id, 'estado', a.estado, 'creado', a."createdAt", 'solicitado', a."solicitadoAt",
                 'preparado', a.preparado, 'enviado', a.enviado),
               'segundo', jsonb_build_object('pedido', b.id, 'estado', b.estado, 'creado', b."createdAt", 'solicitado', b."solicitadoAt",
                 'preparado', b.preparado, 'enviado', b.enviado),
               'losDosPreparados', a.preparado AND b.preparado,
               'losDosEnviados', a.enviado AND b.enviado) AS detalle
      FROM pares b JOIN firmas a ON a.id = b.id_anterior
      WHERE b."createdAt" - b.creado_anterior < INTERVAL '2 minutes'`,
  },
  {
    clave: "S-01 remitos del 2210",
    titulo: "Los remitos cerrados de la bolsa de 78 (ficha 2210), renglón por renglón: lo que salió y lo que se leyó que llegó",
    limites: [
      "Un listado para leer, no un daño: cada renglón es un caso, sin pesos.",
      "Solo los remitos ya cerrados: los abiertos los cuenta la consulta del tránsito.",
      "Las unidades son lo que el renglón da por faltante (enviado − recibido, en unidades físicas).",
      "Un remito sin presentación congelada se cuenta en su cantidad, como lo cuenta el informe.",
    ],
    sql: `
      SELECT 'remito ' || t.id || ' renglón ' || d.id AS caso, t."destinoId" AS ubicacion, NULL::int AS producto_local,
             (CASE WHEN d."presentacionEnvio" IN ('PACK', 'CAJON') AND d."factorPresentacion" > 1
                   THEN d."cantidadPresentada" * d."factorPresentacion" + COALESCE(d."sueltasEnviadas", 0)
                   WHEN d."presentacionEnvio" IS NULL THEN d.cantidad ELSE COALESCE(d."cantidadPresentada", d.cantidad) END)
             - COALESCE(CASE WHEN d."presentacionEnvio" IN ('PACK', 'CAJON') AND d."factorPresentacion" > 1
                   THEN d.recibido * d."factorPresentacion" + COALESCE(d."recibidoUnidadesSueltas", 0) ELSE d.recibido END, 0) AS unidades,
             NULL::numeric AS pesos, NULL::int AS puntos,
             jsonb_build_object('estado', t.estado, 'fechaEnvio', t."fechaEnvio", 'fechaRecepcion', t."fechaRecepcion", 'venta', t."ventaId",
               'destino', l.nombre, 'noConfirmaRecepcion', l."noConfirmaRecepcion", 'cantidad', d.cantidad, 'unidadEnviada', d."unidadEnviada",
               'presentacionEnvio', d."presentacionEnvio", 'cantidadPresentada', d."cantidadPresentada", 'sueltasEnviadas', d."sueltasEnviadas",
               'factorPresentacion', d."factorPresentacion", 'recibido', d.recibido, 'recibidoUnidadesSueltas', d."recibidoUnidadesSueltas",
               'precioCosto', d."precioCosto") AS detalle
      FROM "TransferenciaDetalle" d JOIN "Transferencia" t ON t.id = d."transferenciaId"
      JOIN "ProductoLocal" pl ON pl.id = d."productoId" JOIN "Local" l ON l.id = t."destinoId"
      WHERE pl."baseId" = 2210 AND t.estado NOT IN ('Enviada', 'Recibiendo', 'Confirmando')`,
  },
  {
    clave: "S-01 tránsito del 2210 sin documento",
    titulo: "Tránsito de la bolsa de 78 (ficha 2210) que no sale de ningún remito abierto",
    limites: [
      "Unidades: el tránsito del stock menos el de los remitos abiertos de esa ubicación (+ de más en el stock).",
      "Pesos al costo de hoy de la fila de stock.",
    ],
    sql: `
      WITH documentos AS (
        SELECT t."origenId" AS local, SUM(CASE WHEN d."presentacionEnvio" IN ('PACK', 'CAJON') AND d."factorPresentacion" > 1
                 THEN d."cantidadPresentada" * d."factorPresentacion" + COALESCE(d."sueltasEnviadas", 0)
                 WHEN d."presentacionEnvio" IS NULL THEN d.cantidad ELSE COALESCE(d."cantidadPresentada", d.cantidad) END) AS unidades
        FROM "TransferenciaDetalle" d JOIN "Transferencia" t ON t.id = d."transferenciaId"
        JOIN "ProductoLocal" p2 ON p2.id = d."productoId"
        WHERE p2."baseId" = 2210 AND t.estado IN ('Enviada', 'Recibiendo', 'Confirmando') AND NOT d."agregadoEnRecepcion"
        GROUP BY 1
      )
      SELECT 'stock ' || s.id AS caso, s."localId" AS ubicacion, s."productoId" AS producto_local,
             s."enTransito" - COALESCE(doc.unidades, 0) AS unidades, NULL::numeric AS pesos, NULL::int AS puntos,
             jsonb_build_object('enTransito', s."enTransito", 'deLosRemitos', COALESCE(doc.unidades, 0), 'cantidad', s.cantidad) AS detalle
      FROM "StockLocal" s JOIN "ProductoLocal" pl ON pl.id = s."productoId"
      LEFT JOIN documentos doc ON doc.local = s."localId"
      WHERE pl."baseId" = 2210 AND s."enTransito" <> COALESCE(doc.unidades, 0)`,
  },
  {
    clave: "S-03",
    titulo: "Lo que viaja hacia los locales que no confirman la recepción (decidido: quedan Enviadas)",
    limites: [
      "No es un daño: es el tamaño de lo que el Valor del Stock muestra como no conciliado.",
      "Las unidades son las del remito, en unidades físicas; los pesos, al costo de hoy de la fila del local.",
    ],
    sql: `
      SELECT 'transferencia ' || t.id AS caso, t."destinoId" AS ubicacion, d."productoId" AS producto_local,
             CASE WHEN d."presentacionEnvio" IN ('PACK', 'CAJON') AND d."factorPresentacion" > 1
                  THEN d."cantidadPresentada" * d."factorPresentacion" + COALESCE(d."sueltasEnviadas", 0)
                  WHEN d."presentacionEnvio" IS NULL THEN d.cantidad ELSE COALESCE(d."cantidadPresentada", d.cantidad) END AS unidades,
             NULL::numeric AS pesos, NULL::int AS puntos,
             jsonb_build_object('estado', t.estado, 'fechaEnvio', t."fechaEnvio", 'origen', t."origenId", 'renglon', d.id) AS detalle
      FROM "Transferencia" t JOIN "Local" l ON l.id = t."destinoId" AND l."noConfirmaRecepcion"
      JOIN "TransferenciaDetalle" d ON d."transferenciaId" = t.id AND NOT d."agregadoEnRecepcion"
      WHERE t.estado IN ('Enviada', 'Recibiendo')`,
  },
];

/**
 * Corre `fn(tx)` en una transacción REPEATABLE READ de SOLO LECTURA. Antes de
 * devolverle el control comprueba que PostgreSQL la tiene en solo lectura: si
 * no, aborta sin consultar nada.
 */
export async function enLecturaSola(prisma, fn, { tope = TOPE_POR_CONSULTA, bloqueo = TOPE_DE_BLOQUEO } = {}) {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
      await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = '${tope}'`);
      await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '${bloqueo}'`);
      const [{ ro }] = await tx.$queryRawUnsafe("SELECT current_setting('transaction_read_only') AS ro");
      if (ro !== "on") throw new Error("la transacción no quedó en solo lectura: no se consulta nada");
      return fn(tx);
    },
    { maxWait: 10_000, timeout: 30 * 60_000 }
  );
}

const num = (x) => (x === null || x === undefined ? null : Number(x));
const redondear = (x) => (x === null ? null : Math.round(x * 100) / 100);

/** El costo de HOY de una unidad de stock de cada fila, con la función de la app. */
async function costosDeHoy(tx, ids) {
  if (!ids.length) return new Map();
  const filas = await tx.productoLocal.findMany({ where: { id: { in: ids } }, include: { base: true, local: true } });
  return new Map(
    filas.map((pl) => {
      const c = costoPorUnidadFisica({ costoBase: pl.base.precio_costo, costoLocal: pl.precio_costo, producto: pl.base, esDeposito: pl.local.es_deposito === true });
      return [pl.id, c.estado === "CONOCIDO" ? c.costoPorUnidadFisica : null];
    })
  );
}

/** Mide todo en `tx` (una transacción de solo lectura). Devuelve una medición por defecto. */
export async function medirDanos(tx, mediciones = MEDICIONES) {
  const locales = new Map((await tx.$queryRawUnsafe(`SELECT id, nombre FROM "Local"`)).map((l) => [l.id, l.nombre]));
  const resultados = [];
  for (const m of mediciones) {
    let filas;
    try {
      await tx.$executeRawUnsafe("SAVEPOINT medicion");
      filas = await tx.$queryRawUnsafe(m.sql);
      await tx.$executeRawUnsafe("RELEASE SAVEPOINT medicion");
    } catch (e) {
      await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT medicion");
      resultados.push({ clave: m.clave, titulo: m.titulo, limites: m.limites, error: String(e.meta?.message ?? e.message).split("\n")[0], casos: null, pesos: null, filas: [] });
      continue;
    }
    const costos = await costosDeHoy(tx, [...new Set(filas.map((f) => f.producto_local).filter((x) => x !== null))]);
    const filasListas = filas.map((f) => {
      const unidades = num(f.unidades);
      let pesos = num(f.pesos);
      let sinCosto = false;
      let alCostoDeHoy = false;
      if (pesos === null && m.valorizar) pesos = m.valorizar(f, unidades) ?? null;
      if (pesos === null && unidades !== null && f.producto_local !== null) {
        const costo = costos.get(f.producto_local) ?? null;
        if (costo === null) sinCosto = true;
        else {
          pesos = redondear(unidades * costo);
          alCostoDeHoy = Boolean(m.valorizar);
        }
      }
      return { caso: f.caso, ubicacion: f.ubicacion, ubicacionNombre: locales.get(f.ubicacion) ?? `ubicación ${f.ubicacion}`, productoLocal: f.producto_local, unidades, pesos, puntos: num(f.puntos), sinCosto, alCostoDeHoy, detalle: f.detalle };
    });
    const porUbicacion = new Map();
    for (const f of filasListas) {
      const u = porUbicacion.get(f.ubicacionNombre) ?? { ubicacion: f.ubicacionNombre, casos: new Set(), pesos: 0, unidades: 0, puntos: 0 };
      u.casos.add(f.caso);
      u.pesos += Math.abs(f.pesos ?? 0);
      u.unidades += f.unidades ?? 0;
      u.puntos += f.puntos ?? 0;
      porUbicacion.set(f.ubicacionNombre, u);
    }
    const hayPlata = filasListas.some((f) => f.pesos !== null);
    resultados.push({
      clave: m.clave,
      titulo: m.titulo,
      limites: m.limites,
      casos: new Set(filasListas.map((f) => f.caso)).size,
      // La suma de los valores absolutos: un faltante y un sobrante no se compensan.
      pesos: hayPlata ? redondear(filasListas.reduce((s, f) => s + Math.abs(f.pesos ?? 0), 0)) : null,
      unidades: filasListas.some((f) => f.unidades !== null) ? filasListas.reduce((s, f) => s + Math.abs(f.unidades ?? 0), 0) : null,
      puntos: filasListas.some((f) => f.puntos !== null) ? filasListas.reduce((s, f) => s + (f.puntos ?? 0), 0) : null,
      sinCosto: filasListas.filter((f) => f.sinCosto).length,
      // Las que tenían que ir a otro costo (`valorizar`) y fueron al de hoy.
      alCostoDeHoy: filasListas.filter((f) => f.alCostoDeHoy).length,
      porUbicacion: [...porUbicacion.values()].map((u) => ({ ...u, casos: u.casos.size, pesos: redondear(u.pesos) })).sort((a, b) => b.pesos - a.pesos),
      filas: filasListas,
    });
  }
  return resultados;
}

const pesosTexto = (p) => (p === null ? "—" : `$ ${p.toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

/** El informe en texto: cada defecto con sus primeros casos, y la tabla de resumen al final. */
export function informe(resultados, { archivoJson = null } = {}) {
  const l = [];
  for (const r of resultados) {
    l.push("", `── ${r.clave} · ${r.titulo}`);
    if (r.error) {
      l.push(`   NO MEDIDO: ${r.error}`);
      continue;
    }
    l.push(`   casos: ${r.casos}   pesos: ${pesosTexto(r.pesos)}${r.unidades !== null ? `   unidades de stock: ${r.unidades}` : ""}${r.puntos !== null ? `   puntos: ${r.puntos}` : ""}${r.sinCosto ? `   (${r.sinCosto} sin costo cargado: sin pesos)` : ""}${r.alCostoDeHoy ? `   (${r.alCostoDeHoy} sin costo del momento: al de hoy)` : ""}`);
    for (const u of r.porUbicacion) l.push(`   · ${u.ubicacion}: ${u.casos} caso(s), ${pesosTexto(u.pesos)}${r.unidades !== null ? `, ${u.unidades} unidades` : ""}${r.puntos !== null ? `, ${u.puntos} puntos` : ""}`);
    const casos = [...new Set(r.filas.map((f) => f.caso))];
    if (casos.length) l.push(`   ${casos.length > EN_PANTALLA ? `los primeros ${EN_PANTALLA} de ${casos.length}` : "casos"}: ${casos.slice(0, EN_PANTALLA).join("; ")}`);
    for (const x of r.limites) l.push(`   límite: ${x}`);
  }
  const orden = [...resultados].sort((a, b) => (b.pesos ?? -1) - (a.pesos ?? -1));
  const anchoClave = Math.max(7, ...orden.map((r) => r.clave.length));
  l.push("", "RESUMEN (ordenado por pesos)", `${"defecto".padEnd(anchoClave)}  ${"casos".padStart(6)}  ${"pesos".padStart(18)}  ubicaciones`);
  for (const r of orden) {
    const ubic = r.error ? "NO MEDIDO" : r.porUbicacion.map((u) => u.ubicacion).join(", ") || "—";
    const casos = r.casos === null ? "—" : String(r.casos);
    const pesos = r.pesos === null ? (r.puntos ? `${r.puntos} puntos` : "—") : pesosTexto(r.pesos);
    l.push(`${r.clave.padEnd(anchoClave)}  ${casos.padStart(6)}  ${pesos.padStart(18)}  ${ubic}`);
  }
  if (archivoJson) l.push("", `Todos los casos, en ${archivoJson}`);
  return l.join("\n");
}

async function principal() {
  const i = process.argv.indexOf("--json");
  const archivoJson = i > 0 ? process.argv[i + 1] : `/tmp/danos-auditoria-2026-12-18-${new Date().toISOString().slice(0, 10)}.json`;
  const prisma = await crearClientePrisma({ nivel: LECTURA });
  try {
    const resultados = await enLecturaSola(prisma, (tx) => medirDanos(tx));
    fs.writeFileSync(archivoJson, JSON.stringify({ medidoEn: new Date().toISOString(), resultados }, null, 2));
    console.log(informe(resultados, { archivoJson }));
    if (resultados.some((r) => r.error)) process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await principal();
