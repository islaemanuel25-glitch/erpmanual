// lib/libros/libroCostos.js
//
// LO QUE EL LIBRO DE COSTOS PROMETE, ESCRITO DONDE JAVASCRIPT LO PUEDE LEER.
//
// El libro vive en SQL —`prisma/migrations/20260929120000_libro_costos`—: las
// tablas, la captura, la inmutabilidad y la activación. El SQL no puede importar
// constantes, así que acá están los nombres que las dos mitades tienen que
// compartir, y `libroCostos.test.mjs` las ata: si alguien cambia un nombre de un
// lado, el otro se entera.
//
// Módulo puro: sin Prisma y sin React.

/** La migración que crea el libro. Lo deja INERTE: la activación es otra. */
export const MIGRACION_LIBRO_COSTOS = "20260929120000_libro_costos";

/**
 * Cómo se tiene que llamar la migración que lo active en producción:
 * `<fecha>_libro_costo_activacion`. `libro_costo_estado()` la busca por este
 * sufijo en `_prisma_migrations` para distinguir un intento fallido.
 */
export const SUFIJO_MIGRACION_ACTIVACION = "_libro_costo_activacion";

/**
 * La migración que lo activa: separada de la que lo instala, y con una sola
 * sentencia, `SELECT "libro_costo_activar"();`. La lógica es de la función.
 */
export const MIGRACION_ACTIVACION_COSTOS = `20260929200000${SUFIJO_MIGRACION_ACTIVACION}`;

/**
 * Las migraciones que EXTIENDEN la captura de un libro ya instalado, y nada
 * más que eso: agregan una columna a `CostoBaseVersion`, reemplazan las dos
 * funciones de captura de la base y recrean su trigger SOLO si ya existe (no
 * activan nada; activar es de la activación, que además escribe el punto cero).
 *
 * Es una lista y no un "cualquiera que cumpla": una migración nueva que toque el
 * libro tiene que anotarse acá a propósito, y los candados le exigen esa forma.
 *
 * Desde el 2026-12-06 una extensión puede hacer lo mismo con la ubicación, con
 * las mismas reglas: columnas nulas en `CostoUbicacionVersion` y reemplazar
 * `libro_costo_ubicacion_insertar`, sin tocar su trigger.
 * `20261206200000_historia_precio_venta` suma `usuarioId` y `operacion` a las
 * dos tablas.
 */
export const MIGRACION_EXTENSION_SUELTOS = "20261103230000_tercer_nivel_empaque";
export const MIGRACION_EXTENSION_USUARIO_Y_OPERACION = "20261206200000_historia_precio_venta";
export const MIGRACIONES_DE_EXTENSION = Object.freeze([MIGRACION_EXTENSION_SUELTOS, MIGRACION_EXTENSION_USUARIO_Y_OPERACION]);

/** El origen de las versiones PUNTO_CERO. */
export const ORIGEN_ACTIVACION_COSTOS = "ACTIVACION_DEL_LIBRO_DE_COSTOS";

/** Lo que devuelve `libro_costo_estado()`. */
export const ESTADO_LIBRO_COSTOS = Object.freeze({
  NO_ACTIVADO: "NO_ACTIVADO",
  ACTIVADO: "ACTIVADO",
  INTENTO_FALLIDO: "INTENTO_FALLIDO",
  INCONSISTENTE: "INCONSISTENTE",
});

/**
 * Los triggers que crea la activación y NADA MÁS. Que existan los seis es parte
 * de ACTIVADO; que exista alguno sin activación es INCONSISTENTE.
 */
export const TRIGGERS_DE_ACTIVACION = Object.freeze([
  "ProductoBase_costo_version",
  "ProductoLocal_costo_version",
  "Local_costo_version",
  "CostoBaseVersion_sin_truncate",
  "CostoUbicacionVersion_sin_truncate",
  "LibroCostoActivacion_sin_truncate",
]);

/**
 * Las columnas de ProductoBase cuyo cambio deja una versión: el costo, la escala
 * con la que se lee —lo que `costoPorUnidadFisica` necesita— y el grupo. Son
 * los nombres de `camposCambiados`.
 */
export const CAMPOS_BASE = Object.freeze([
  "grupoId",
  "precio_costo",
  "unidad_medida",
  "factor_pack",
  "pesoReferenciaKg",
  "pesoEsFijo",
  "modoCompraProveedor",
  "modoVentaDeposito",
  "es_combo",
  // Tercer nivel de empaque: cuántos sueltos trae la unidad cambia en qué se
  // reparte el costo. Lo agregó `MIGRACION_EXTENSION_SUELTOS`.
  "sueltos_por_unidad",
]);

/** Las de ProductoLocal: su costo propio. Cambiar de local o de base es BAJA + ALTA. */
export const CAMPOS_UBICACION = Object.freeze(["precio_costo"]);

/** El nombre del cambio que llega por `Local.es_deposito`. */
export const CAMPO_ES_DEPOSITO = "esDeposito";
