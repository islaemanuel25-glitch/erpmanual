// scripts/auditoria/costos-aplicados-fuera-de-rango.mjs
//
// QUÉ COSTOS SE ESCRIBIERON FUERA DEL RANGO QUE EL PROVEEDOR TENÍA CONFIGURADO.
//
// ── DE DÓNDE SALE ───────────────────────────────────────────────────────────
//
// Hasta `27c70832` nada volvía a controlar el rango en el momento de aplicar. El
// estado de una fila se congela al conciliar, `clasificarLinea` nunca miró el
// rango, y la rama de las filas confirmadas se salteaba el cálculo entero. Con
// eso, una fila que quedó LISTO con un +1.008 % sobre un proveedor que aumenta
// entre 2 y 15 se aplicaba sin que nada preguntara.
//
// Desde `27c70832` eso no puede volver a pasar: aplicar revisa el rango fila por
// fila y rechaza todo lo que esté afuera y nadie haya elegido explícitamente.
// Pero LO QUE YA SE ESCRIBIÓ, se escribió. Este script lo busca.
//
// ── POR QUÉ UN SCRIPT Y NO UNA PANTALLA ────────────────────────────────────
//
// Porque es una pregunta de UNA vez, sobre el pasado, y la contesta quien
// despliega. Una pantalla para eso sería una pantalla que dentro de un mes no
// mira nadie y que hay que mantener igual.
//
// ── SOLO LECTURA, Y SE PUEDE COMPROBAR ─────────────────────────────────────
//
// Pide el cliente en nivel LECTURA, que es el único que la fábrica deja apuntar
// a un host que no sea local. Ese nivel es también lo que hace que este script
// PUEDA correr contra producción: los otros dos abortan si el host no es local.
//
// No hay una sola llamada de escritura acá adentro, ni transacciones. El candado
// de al lado lo afirma leyendo el fuente, así que agregar un `update` lo pone en
// rojo.
//
// ── QUÉ RANGO SE USA PARA JUZGAR ───────────────────────────────────────────
//
// El CONGELADO EN LA FILA, y recién si falta, el de la cabecera. Es el mismo
// orden que usa `rangoDeLaFila` en el motor: lo que se decidió con la fila manda
// sobre lo que el proveedor tenga configurado hoy. Sin eso, cambiarle el rango a
// un proveedor reescribiría el veredicto sobre decisiones viejas y el informe
// diría que se escribieron mal costos que en su momento estaban bien.
//
// ── EL MISMO NÚMERO QUE EL CHEQUEO DEL MCP (2026-12-09) ────────────────────
//
// El despliegue informó "254 costos fuera de rango en 10 productos" y
// `ejecutar_chequeos_salud` dijo 162. No era otro criterio de fila: este
// script titulaba con TODOS los costos fuera de rango —también los que una
// persona eligió a mano sabiendo, que son legítimos— y de TODAS las empresas, y
// su "Con costos fuera de rango: 10" contaba IMPORTACIONES, no productos. El
// chequeo cuenta los que nadie eligió, de una empresa.
//
// Desde entonces la consulta entera vive en `lib/auditoria/costosFueraDeRango.js`
// y la leen los dos. El título es el número que importa —los que NADIE eligió—
// y es, empresa por empresa, el `totalRegistros` de `costos_fuera_de_rango`.
// Los elegidos a mano van aparte, y cada costo dice si sigue fuera HOY
// (vigente) o ya se corrigió (histórico), con el mismo criterio que el chequeo.
//
// Uso:
//   DATABASE_URL=... node --import ./scripts/alias-loader.mjs \
//     scripts/auditoria/costos-aplicados-fuera-de-rango.mjs [--json] [--grupo N]

import { crearClientePrisma, LECTURA } from "../lib/clientePrisma.mjs";

const args = process.argv.slice(2);
const pide = (nombre) => {
  const i = args.indexOf(`--${nombre}`);
  return i > -1 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : null;
};
const COMO_JSON = args.includes("--json");
const GRUPO = Number(pide("grupo")) || null;

const plata = (v) =>
  Number.isFinite(Number(v)) && v !== null
    ? Number(v).toLocaleString("es-AR", { style: "currency", currency: "ARS", minimumFractionDigits: 2 })
    : "—";

// Con coma decimal, como el resto del sistema. Un informe que dice "+99.5 %" al
// lado de una pantalla que dice "+99,5 %" obliga a mirar dos veces para
// confirmar que es el mismo número.
const porcentaje = (v) =>
  Number.isFinite(Number(v)) && v !== null
    ? `${Number(v) > 0 ? "+" : ""}${Number(v).toLocaleString("es-AR", {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      })} %`
    : "—";

/** Los totales de una lista de costos: el mismo corte que el chequeo del MCP. */
function totales(costos) {
  const sinElegir = costos.filter((x) => !x.loEligioUnaPersona);
  return {
    sinElegir: sinElegir.length,
    productos: new Set(sinElegir.map((x) => x.productoId).filter((x) => x !== null)).size,
    importaciones: new Set(sinElegir.map((x) => x.listaId)).size,
    vigentes: sinElegir.filter((x) => x.estado === "vigente").length,
    historicos: sinElegir.filter((x) => x.estado !== "vigente").length,
    elegidosAMano: costos.length - sinElegir.length,
  };
}

async function main() {
  const db = await crearClientePrisma({ nivel: LECTURA });
  // La consulta y el criterio, los mismos que el chequeo de salud del MCP. Se
  // importa después de la fábrica, que va primero de todo.
  const { costosAplicadosFueraDeRango } = await import("../../lib/auditoria/costosFueraDeRango.js");
  const { costos, listas } = await costosAplicadosFueraDeRango(db, { grupoId: GRUPO, conListas: true });
  await db.$disconnect();

  const porEmpresa = [...new Set(costos.map((x) => x.grupoId))]
    .sort((a, b) => a - b)
    .map((grupoId) => ({ grupoId, ...totales(costos.filter((x) => x.grupoId === grupoId)) }));
  const importaciones = [...listas.values()]
    .sort((a, b) => a.listaId - b.listaId)
    .map((l) => {
      const suyos = costos.filter((x) => x.listaId === l.listaId).sort((a, b) => a.filaExcel - b.filaExcel || a.filaId - b.filaId);
      return { ...l, fueraDeRango: suyos.length, sinElegir: suyos.filter((x) => !x.loEligioUnaPersona).length, filas: suyos };
    });
  const resumen = totales(costos);

  if (COMO_JSON) {
    console.log(JSON.stringify({ resumen, porEmpresa, importaciones }, null, 2));
    return;
  }
  imprimir(resumen, porEmpresa, importaciones);
}

function imprimir(resumen, porEmpresa, importaciones) {
  console.log("");
  console.log("COSTOS APLICADOS FUERA DEL RANGO CONFIGURADO");
  console.log("=".repeat(60));

  if (importaciones.length === 0) {
    console.log("");
    console.log("Ningún costo escrito por una lista quedó fuera del rango. Nada que revisar.");
    console.log("");
    return;
  }

  console.log(`Costos fuera de rango que NADIE eligió: ${resumen.sinElegir}`);
  console.log(`  en ${resumen.productos} productos y ${resumen.importaciones} importaciones`);
  console.log(`  siguen fuera HOY (vigentes):          ${resumen.vigentes}`);
  console.log(`  ya corregidos (históricos):           ${resumen.historicos}`);
  console.log(`Elegidos a mano sabiendo (aparte):      ${resumen.elegidosAMano}`);
  console.log("");
  console.log("Por empresa (el primer número es el de costos_fuera_de_rango en ejecutar_chequeos_salud):");
  for (const e of porEmpresa) {
    console.log(`  empresa #${e.grupoId}: ${e.sinElegir} sin elegir (${e.vigentes} vigentes) · ${e.elegidosAMano} elegidos a mano`);
  }
  console.log("");

  for (const imp of importaciones) {
    const r = imp.rangoConfigurado;
    console.log("-".repeat(60));
    console.log(`#${imp.listaId} · ${imp.proveedor} · ${imp.archivo} · ${imp.estado}`);
    console.log(
      `  Rango configurado: ${porcentaje(r.minPct)} a ${porcentaje(r.maxPct)} · ` +
        `${imp.fueraDeRango} de ${imp.aplicadas} costos escritos quedaron afuera (${imp.sinElegir} sin elegir)`
    );
    console.log("");
    for (const f of imp.filas) {
      const marca = f.loEligioUnaPersona ? "  [elegido a mano]" : "";
      console.log(`  · ${f.producto}${marca}  [${f.estado}]`);
      console.log(
        `      ${plata(f.costoAnterior)} → ${plata(f.costoAplicado)}   ${porcentaje(f.variacionPct)}` +
          `   (esperaba ${porcentaje(f.rango.minPct)} a ${porcentaje(f.rango.maxPct)})` +
          `   hoy ${plata(f.costoActual)} ${porcentaje(f.variacionActualPct)}`
      );
    }
    console.log("");
  }

  console.log("-".repeat(60));
  console.log("Este informe NO corrige nada: solo mira. Los costos que haya que");
  console.log("arreglar se arreglan desde la aplicación, producto por producto.");
  console.log("");
}

main().catch((e) => {
  console.error("Falló la auditoría:", e?.message ?? e);
  process.exit(1);
});
