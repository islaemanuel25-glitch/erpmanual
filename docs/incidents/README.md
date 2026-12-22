# Incidentes

Qué salió mal en producción y qué se aprendió. **Solo lo que tiene evidencia en el
repo**: un commit, una migración, un documento. Un incidente reconstruido de
memoria no es un incidente documentado, es un relato.

## Formato

```
INC-XXXX — Título

Estado:      Cerrado | Abierto | Mitigado
Cuándo:      fecha, con la precisión que la evidencia permita
Qué pasó:    los hechos
Detección:   cómo se enteró alguien
Resolución:  qué se hizo
Lección:     qué cambió para que no vuelva a pasar
Evidencia:   commit, archivo, documento
Sin verificar: lo que se cree pero no se puede sostener con el repo
```

El campo **"Sin verificar"** es obligatorio cuando existe. Es la diferencia entre
un incidente y una anécdota.

## Índice

| ID | Título | Estado |
|---|---|---|
| [INC-0001](INC-0001-react2shell.md) | React2Shell — RCE crítica en Next.js | Cerrado |
| [INC-0002](INC-0002-bitacora-incompleta.md) | La bitácora anterior al 2026-08-09 está incompleta | Mitigado |
| [INC-0003](INC-0003-stock-negativo.md) | Stock negativo grande y silencioso | **ABIERTO** |
| [INC-0004](INC-0004-mauro-no-es-una-factura.md) | El comprobante de Mauro no es una factura | Cerrado |
| [INC-0005](INC-0005-caidas-por-despliegue.md) | El sitio se cayó dos veces en una jornada de 15 despliegues | **ABIERTO** |
| [INC-0006](INC-0006-editar-proveedor-500.md) | Editar un proveedor devuelve 500 desde el 2026-07-26 | Arreglado, sin desplegar |
| [INC-0007](INC-0007-proveedores-listar-sin-permiso.md) | 19 rutas de lectura le contestan a un rol sin el permiso | 13 arregladas, 6 a decidir |
| [INC-0008](INC-0008-packs-contados-sobre-un-envio-sin-bultos.md) | 6 packs contados sobre un envío sin packs: 180 unidades donde llegaron 8 | **ABIERTO** (la fila sigue mal; no movió stock) |
| [INC-0009](INC-0009-el-documento-resta-dos-escalas.md) | El documento de una transferencia cerrada resta dos escalas: 595 unidades informadas como faltantes que están en el local | Arreglado, sin desplegar (el stock estaba bien) |
| [INC-0010](INC-0010-la-propuesta-confirmada-a-mano-no-se-podia-aplicar.md) | Con impuesto adicional, ninguna fila confirmada a mano se podía aplicar: 8 de 11 omitidas en silencio en la #12 | Arreglado, sin desplegar (ningún costo quedó mal) |
| [INC-0011](INC-0011-siete-centavos-frenaban-la-aplicacion.md) | Siete centavos sobre $31.428 frenaban la aplicación, y el cartel afirmaba que el precio había cambiado | Arreglado, sin desplegar (ningún costo quedó mal) |
| [INC-0012](INC-0012-el-local-no-manda-en-su-propio-producto.md) | Un admin en un local no podía ponerle proveedor a un producto que ese local creó: el rechazo decía que era del depósito | Arreglado, sin desplegar (el dato siempre estuvo bien; migración frenada por falta de rastro) |
| [INC-0013](INC-0013-la-guardia-del-erp-freno-una-migracion-de-azul-chat.md) | La guardia de migraciones del ERP frenó una migración de Azul Chat calculando el rango del ERP | Arreglado, sin desplegar (falla cerrado; no hubo daño) |
| [INC-0014](INC-0014-la-guardia-corria-otra-copia-y-consultaba-otro-clon.md) | La guardia de migraciones corría la copia del directorio actual y el clasificador consultaba el clon de trabajo, no el checkout de producción | Arreglado, sin activar (detectado antes de usarlo) |
| [INC-0015](INC-0015-la-misma-venta-interna-se-cobro-dos-veces.md) | La misma venta interna se cobró dos veces (#1880/#1881) y salieron dos transferencias (#832/#833): el id del cobro no sobrevivía a una recarga | Arreglado y desplegado (`c5ccad6`); falta ver un fiado y una venta interna reales con el control nuevo |
| [INC-0016](INC-0016-costo-de-la-venta-interna-dividido-dos-veces.md) | La recepción con diferencias dividió dos veces por el pack el costo de los renglones vendidos en unidades: Coca $625 (ganancia falsa $50.000) y Aceite $251,11 ($31.640,03) | Arreglado, sin desplegar; reparación armada y probada en base de prueba, falta generar su migración contra pruebas |
| [INC-0017](INC-0017-cantidad-en-unidades-con-costo-por-bulto.md) | La recepción dejó renglones con la cantidad en unidades y el costo del bulto: −$ 12,2 millones en la venta interna 15234 | La causa no ocurre desde `5f37cd8`; reparación armada y probada en base de prueba, sin generar |

## Incidentes que existen pero no se documentaron acá

Se encontró evidencia de que ocurrieron, pero no la suficiente para escribirlos
sin inventar:

- **Un vínculo de código viejo metía productos ajenos en la conciliación.** Es el
  caso que originó `productoDelProveedorWhere` (mira los tres lugares de la
  ficha, no los vínculos de código), en `c95eae6f`. Desde el 2026-12-22 la regla
  es otra: un vínculo activo alcanza para que el producto participe
  (`alcanceDeLaListaWhere`), porque exigir la ficha hacía que la recepción
  volviera a pedir productos ya vinculados (Colombres #1157).
- **Una fila en `ERROR` desaparecía de la lista**, dejando un problema que nadie
  podía resolver porque nadie lo veía. Lo encontró un candado en rojo. Citado en
  `CLAUDE.md` §5.
- **`scripts/generador/fix-admin-role.js` fue invisible en tres auditorías
  seguidas** por estar en un subdirectorio. Citado en `CLAUDE.md` §10.

Los tres están en `CLAUDE.md` sosteniendo una regla permanente, que es donde
mejor sirven. Se listan acá para que quien busque incidentes sepa que existen.
