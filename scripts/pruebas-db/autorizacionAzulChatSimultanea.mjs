// TRES AUTORIZACIONES DE AZUL CHAT A LA VEZ, VEINTE VECES, CONTRA POSTGRES.
//
//   npm run test:db -- autorizacionAzulChatSimultanea
//
// `azulChatVentasResumen.mjs` lanza las tres juntas UNA vez y a veces daba 500
// en vez de 409: la carrera no sale siempre igual, así que una sola pasada en
// verde no prueba nada. Acá se repite veinte veces por la ruta, con la sesión
// de la persona, y en cada vuelta se pide: un solo vínculo vigente, cada
// respuesta 200 o 409, al menos una 200, y una 409 que diga
// AUTORIZACION_SIMULTANEA.
//
// Las veinte vueltas no dieron el 500 en la máquina de desarrollo (cinco
// corridas, cien vueltas): la carrera depende del reloj. Por eso hay además
// una carrera FORZADA, al final, que lo da siempre. Contraprueba hecha al
// escribirlo: sin el `autorizadoEn <= ahora` de `autorizarVinculo`, la forzada
// da rojo con el CHECK "VinculoIntegracion_revocacion_check" (23514), que la
// ruta devolvía como 500.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-autorizacion-simultanea-0123456789abcdef";
const { NextRequest } = await import("next/server");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { cookiesDelUsuario } = await import("../../lib/mcp/rutaDelErp.js");
const ruta = await import("../../app/api/integraciones/azul-chat/vinculo/autorizar/route.js");

const VUELTAS = 20;
const A_LA_VEZ = 3;
const marca = `ci-autorizar-${Date.now()}`;
const fallas = [];

try {
  const local = await c.local.create({ data: { nombre: `${marca}-local` } });
  const rol = await c.rol.create({ data: { nombre: `${marca}-rol`, permisos: ["reportes.ver"] } });
  const usuario = await c.usuario.create({ data: { nombre: `${marca}-u`, email: `${marca}@ci.local`, passwordHash: "x", rolId: rol.id, localId: local.id, activo: true } });
  const cookie = cookiesDelUsuario(await leerUsuario(c, usuario.id));
  const autorizar = async () => {
    const res = await ruta.POST(new NextRequest(new URL("/api/integraciones/azul-chat/vinculo/autorizar", "http://ci"), { method: "POST", headers: { cookie } }));
    return { status: res.status, ...(await res.json().catch(() => ({}))) };
  };

  // La primera, sola: así cada vuelta choca también contra un vínculo vigente.
  const primera = await autorizar();
  if (primera.status !== 200) fallas.push(`la primera autorización, sola, dio ${primera.status} ${primera.codigo ?? ""}`);

  const cuenta = { 200: 0, 409: 0, otros: 0 };
  for (let v = 1; v <= VUELTAS; v++) {
    const rs = await Promise.all(Array.from({ length: A_LA_VEZ }, autorizar));
    const vigentes = await c.vinculoIntegracion.count({ where: { usuarioId: usuario.id, revocadoEn: null } });
    for (const r of rs) cuenta[r.status === 200 || r.status === 409 ? r.status : "otros"] += 1;
    const malas = rs.filter((r) => r.status !== 200 && !(r.status === 409 && r.codigo === "AUTORIZACION_SIMULTANEA"));
    const problemas = [
      vigentes !== 1 && `${vigentes} vínculos vigentes`,
      malas.length && `respuestas fuera de 200/409: ${malas.map((r) => `${r.status} ${r.codigo ?? ""} ${r.error ?? ""}`.trim()).join(" | ")}`,
      !rs.some((r) => r.status === 200) && "ninguna 200",
    ].filter(Boolean);
    console.log(`  vuelta ${String(v).padStart(2)}: ${rs.map((r) => r.status).join(", ")} · vigentes ${vigentes}${problemas.length ? ` ✗ ${problemas.join("; ")}` : ""}`);
    if (problemas.length) fallas.push(`vuelta ${v}: ${problemas.join("; ")}`);
  }
  // Cuántas chocaron depende de cómo las reparta la máquina: se informa, no se
  // exige. Antes se exigía al menos un 409 en las veinte vueltas, y en una
  // máquina cargada las tres pueden entrar de a una. Que el choque se pruebe
  // lo asegura la carrera forzada de abajo, que lo da siempre y afirma su 409.
  console.log(`\n  ${VUELTAS} vueltas de ${A_LA_VEZ}: ${cuenta[200]} en 200, ${cuenta[409]} en 409, ${cuenta.otros} otras`);

  // ── La carrera que daba 500, forzada ───────────────────────────────────
  // Las veinte vueltas dependen del reloj y en esta máquina no la dan. Ésta
  // sí, siempre: A toma su hora y se demora antes de revocar; mientras tanto
  // B autoriza entera. Cuando A sigue, revocaba el vínculo de B con una hora
  // ANTERIOR a la de B, el CHECK "revocar después de autorizar" saltaba, y la
  // ruta lo devolvía como 500. Se llama a `autorizarVinculo` —lo que la ruta
  // llama— con un cliente que demora a A justo antes de revocar.
  const { autorizarVinculo } = await import("../../lib/integraciones/vinculos/vinculos.js");
  const { APLICACION_INTEGRACION } = await import("../../lib/integraciones/vinculos/codigoVinculo.js");
  const aplicacion = APLICACION_INTEGRACION.AZUL_CHAT;
  let soltarA;
  const compuerta = new Promise((r) => { soltarA = r; });
  let llegoA;
  const aEnLaCompuerta = new Promise((r) => { llegoA = r; });
  // La guarda de 10 minutos de la transacción de A no es una medida: A espera
  // en la compuerta lo que tarde B, sea cual sea la carga de la máquina.
  const demorado = {
    $transaction: (fn, ...resto) =>
      c.$transaction((tx) => fn(new Proxy(tx, {
        get(t, k) {
          if (k !== "vinculoIntegracion") return t[k];
          return { ...t.vinculoIntegracion, updateMany: async (...a) => { llegoA(Date.now()); await compuerta; return t.vinculoIntegracion.updateMany(...a); } };
        },
      })), { ...(resto[0] ?? {}), timeout: 600_000 }),
  };
  const pA = autorizarVinculo(demorado, { usuarioId: usuario.id, aplicacion }).then((r) => r, (e) => ({ lanzo: e }));
  // Hasta que A llegue a la compuerta (o termine sin llegar), sin tope de
  // reloj: antes eran 2 s, y si A llegaba después la carrera no se forzaba.
  const llegadaDeA = await Promise.race([aEnLaCompuerta, pA.then(() => null)]);
  if (llegadaDeA === null) fallas.push("carrera forzada: A terminó sin llegar a revocar");
  // La hora de A se tomó antes de llegar a la compuerta: B arranca cuando el
  // reloj de la aplicación —el que pone las dos horas— ya pasó ese instante,
  // así la hora de B es posterior a la de A. Antes era una pausa fija de 20 ms.
  while (llegadaDeA !== null && Date.now() <= llegadaDeA) await new Promise((r) => setImmediate(r));
  const rB = await autorizarVinculo(c, { usuarioId: usuario.id, aplicacion }).then((r) => r, (e) => ({ lanzo: e }));
  soltarA();
  const rA = await pA;
  const estado = (r) => (r.lanzo ? `lanzó: ${String(r.lanzo?.message ?? r.lanzo).split("\n").filter(Boolean).slice(-1)[0]}` : r.ok ? 200 : `${r.status} ${r.codigo}`);
  const vigentesForzada = await c.vinculoIntegracion.count({ where: { usuarioId: usuario.id, revocadoEn: null } });
  console.log(`  forzada: A ${estado(rA)} · B ${estado(rB)} · vigentes ${vigentesForzada}`);
  const bien = (r) => !r.lanzo && (r.ok || (r.status === 409 && r.codigo === "AUTORIZACION_SIMULTANEA"));
  if (!bien(rA) || !bien(rB)) fallas.push(`carrera forzada: A ${estado(rA)}, B ${estado(rB)} (la ruta lo devolvería como 500)`);
  if (vigentesForzada !== 1) fallas.push(`carrera forzada: ${vigentesForzada} vínculos vigentes`);
  if (!rA.ok && !rB.ok) fallas.push("carrera forzada: ninguna de las dos autorizó");
  // El choque, exacto: B autorizó con una hora posterior a la de A, así que A
  // no revoca el de B, su alta choca con el índice de un solo vigente y recibe
  // el 409 de siempre; B, el 200.
  if (!(rB.ok && !rA.lanzo && rA.status === 409 && rA.codigo === "AUTORIZACION_SIMULTANEA")) {
    fallas.push(`carrera forzada: se esperaba B 200 y A 409 AUTORIZACION_SIMULTANEA, salió A ${estado(rA)}, B ${estado(rB)}`);
  }
} catch (e) {
  fallas.push(String(e?.stack || e));
} finally {
  await c.$disconnect().catch(() => {});
}

if (fallas.length) {
  for (const f of fallas) console.log(`  ✗ ${f}`);
  process.exit(1);
}
console.log("  ✓ siempre un solo vínculo vigente, y el choque siempre 409");
