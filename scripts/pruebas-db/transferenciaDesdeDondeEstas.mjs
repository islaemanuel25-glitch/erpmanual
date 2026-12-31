// scripts/pruebas-db/transferenciaDesdeDondeEstas.mjs
// LA RUTA DE OPCIONES DE POS TRANSFERENCIAS DICE DÓNDE ESTÁ PARADO EL ADMINISTRADOR (2026-12-31).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al AUTH_SECRET=… \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/transferenciaDesdeDondeEstas.mjs
//
// Parado en un depósito venía elegido el primer grupo de la lista, y se podía
// mandar mercadería desde otro depósito. La pantalla elige con `activo`; acá se
// comprueba que la ruta lo diga, con el contexto de la cookie:
//
//   A. En un depósito, en un local, mirando todo, sin contexto y con un id que
//      no existe.
//   B. Un usuario con local fijo recibe lo de siempre.
//
// NO se corre contra producción: `clientePrisma.mjs` en ESCRITURA exige host
// local y NODE_ENV distinto de production, y aborta si no.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-transferencia-contexto-0123456789";
const jwt = (await import("jsonwebtoken")).default;
const opciones = await import("../../app/api/pos-transferencias/opciones/route.js");
const { leer } = await import("./lib/aud2Fixture.mjs");

let pasadas = 0;
const fallas = [];
const json = (x) => JSON.stringify(x);
function igual(t, o, e) {
  if (json(o) === json(e)) { pasadas += 1; console.log(`  ✓ ${t}`); }
  else { fallas.push(`${t} — esperado ${json(e)}, obtenido ${json(o)}`); console.log(`  ✗ ${t} — esperado ${json(e)}, obtenido ${json(o)}`); }
}

const marca = `ci-contexto-${Date.now()}`;

try {
  const rol = await c.rol.create({ data: { nombre: `${marca}-rol`, permisos: ["*"] } });
  const armarGrupo = async (sufijo) => {
    const grupo = await c.grupo.create({ data: { nombre: `${marca}-${sufijo}` } });
    const deposito = await c.local.create({ data: { nombre: `${marca}-${sufijo}-dep`, tipo: "deposito", es_deposito: true } });
    const local = await c.local.create({ data: { nombre: `${marca}-${sufijo}-loc`, tipo: "local" } });
    await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: deposito.id } });
    await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: local.id } });
    // Solo recibe transferencias el local que tiene su cliente vinculado.
    await c.cliente.create({ data: { nombre: `${marca}-${sufijo}-cli`, grupoId: grupo.id, localVinculadoId: local.id } });
    return { grupo, deposito, local };
  };
  await armarGrupo("uno");
  const dos = await armarGrupo("dos");
  const usuario = await c.usuario.create({ data: { nombre: `${marca}-admin`, email: `${marca}@ci.local`, passwordHash: "x", rolId: rol.id } });

  const pedir = async (contexto, { localId = null, permisos = ["*"] } = {}) => {
    const sesion = jwt.sign({ id: usuario.id, nombre: usuario.nombre, email: usuario.email, localId, permisos }, process.env.AUTH_SECRET, { expiresIn: "1h" });
    const cookie = [`erpazul_sesion=${sesion}`, contexto && `erpazul_contexto_activo=${encodeURIComponent(json(contexto))}`].filter(Boolean).join("; ");
    return leer(await opciones.GET(new Request("http://ci/api/pos-transferencias/opciones", { headers: { cookie } })));
  };

  console.log("\nA. Dónde está parado el administrador");
  const enDeposito = await pedir({ localId: dos.deposito.id, esDeposito: true });
  igual("en un depósito: ese depósito y su grupo", [enDeposito.status, enDeposito.modo, enDeposito.activo], [200, "admin", { localId: dos.deposito.id, grupoId: dos.grupo.id }]);
  const suGrupo = enDeposito.grupos.find((g) => g.id === dos.grupo.id);
  igual("y los dos están en la lista que se ofrece", [suGrupo?.depositos.map((d) => d.id), suGrupo?.locales.map((l) => l.id)], [[dos.deposito.id], [dos.local.id]]);
  igual("en un local: ese local y su grupo", (await pedir({ localId: dos.local.id, esDeposito: false })).activo, { localId: dos.local.id, grupoId: dos.grupo.id });
  igual("mirando todas las ubicaciones: ninguna", (await pedir({ global: true })).activo, null);
  igual("sin contexto: ninguna", (await pedir(null)).activo, null);
  igual("un id que no existe: sin grupo", (await pedir({ localId: 2147483000 })).activo, { localId: 2147483000, grupoId: null });

  console.log("\nB. Con local fijo, como siempre");
  const fijo = await pedir({ localId: dos.deposito.id }, { localId: dos.local.id, permisos: ["pos_transferencias.ver"] });
  igual("la cookie no lo mueve de su local", [fijo.modo, fijo.local?.id, "activo" in fijo], ["local", dos.local.id, false]);
} catch (e) {
  fallas.push(`excepción: ${e.message}`);
  console.error(e);
} finally {
  await c.$disconnect();
}

console.log(`\n${pasadas} en verde, ${fallas.length} en rojo`);
if (fallas.length) {
  for (const x of fallas) console.log(`  ✗ ${x}`);
  process.exit(1);
}
