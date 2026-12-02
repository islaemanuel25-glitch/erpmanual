# Relevamiento: el ERP celular como un único sistema de componentes

**Relevado el 2026-12-02 sobre `11d145f`, solo lectura.** Objetivo fijado por
Emanuel: que la versión celular del ERP use las mismas piezas del kit
(`components/sunmi/`) en todos los módulos, nada dibujado a mano en las
pantallas, y que una página que se diferencie diga por qué. Esto es la base
para planificar la migración; no cambia código.

Cada número dice con qué se contó. Si el hash de arriba no es `git rev-parse
HEAD`, los números son históricos.

## 1. La deuda por módulo

**Cómo se contó.** El contador de siempre (`lib/hardcodeo/contador.mjs`, con
las mismas opciones que `scripts/hardcodeo.mjs`) sobre los 513 archivos que da
`git ls-files --cached --others --exclude-standard 'app/**/*.jsx'
'components/**/*.jsx'`. El módulo es el que usa el propio script
(`pantallaDe`): `app/modulos/<m>/**` y `components/<m>/**` cuentan juntos. La
suma da 2.283, igual que `node scripts/hardcodeo.mjs --linea-base` (colores 240,
tema paralelo del POS 87, modales a mano 33, kit pisado 0, crudos 248, celdas
de tabla 391, medidas mágicas 1.284). Verificado: delta cero contra la base.

**Celular contra escritorio — lo que se pudo separar y lo que no.**

- Por nombre de archivo (`*Escritorio*`, `*Desktop*`) solo caen 6 hallazgos,
  todos del tablero (`dashboard`).
- Las **celdas de tabla** (391) se sacan del orden: en este ERP las tablas son
  la rama de escritorio y el celular usa tarjetas (comprobado en Productos:
  la tabla vive en `hidden md:block` y el celular en `TarjetaProductoMovil`).
  Es una regla general con excepciones posibles, no una medición archivo por
  archivo.
- **791 hallazgos** están en archivos que mezclan las dos ramas (`hidden md:`,
  `md:hidden`, `useDesdeMd`, `useEsEscritorio`, `LayoutFinanzasEscritorio`) y
  no se pueden repartir leyendo. Quedan contados como celular.

**El orden, de más a menos deuda en celular** (total menos celdas; entre
paréntesis colores fijos / tema paralelo / modales a mano / elementos crudos /
medidas mágicas, y aparte las celdas):

1. `pos-ventas` — 337 (37 / 86 / 17 / 60 / 137; celdas 16). Lo peor:
   `CarritoVenta`, `FormaPago`, la página del POS, `HistorialArqueos`. Botones
   crudos (54), modales hechos a mano (17), las clases de tema propio del POS,
   letras de tamaño escrito a mano.
2. `productos` — 269 (38 / 0 / 1 / 31 / 199; celdas 91). La página del
   listado, Actualización de precios, `FormCombo`.
3. `compras-proveedor` — 182 (15 / 0 / 4 / 18 / 145; celdas 26). Casi todo en
   Nuevo pedido (`nueva/page.jsx`, 114) y el carrito del pedido.
4. `reportes-ventas` — 157 (0 / 0 / 0 / 12 / 145; celdas 34). El editor de
   corrección de venta y el detalle de venta.
5. `pos-transferencias` — 144 (4 / 0 / 0 / 29 / 111; celdas 15). Preparar
   transferencia: sugeridos y preparados.
6. `clientes` — 120 (26 / 0 / 0 / 26 / 68; celdas 54). Lista, unir clientes,
   ficha, análisis; 6 `<select>` nativos.
7. `caja` — 73 (0 / 0 / 1 / 9 / 63). Paneles de apertura, retiro y cierre.
8. `transferencias` — 72 (0 / 0 / 0 / 7 / 65; celdas 29). Lista y detalle.
9. `auditoria-pos-ventas` — 64 (10 / 0 / 0 / 6 / 48; celdas 42). Balances,
   tickets conflictivos, medios de pago.
10. `layout` (el shell) — 44 (10 / 0 / 2 / 5 / 27). Menú del celular, mosaicos
    de aplicaciones, submenú.
11. `grupos` — 40 (15 / 0 / 0 / 4 / 21; celdas 6).
12. `proveedores` — 36 (1 / 0 / 0 / 6 / 29; celdas 8). Página de proveedores,
    modal de revertir lista.
13. `stock_locales` — 35 (3 / 0 / 0 / 8 / 24; celdas 10). Tabla de stock,
    modal de ajuste (4 `<input>` nativos).
14. `notificaciones` — 32 (1 / 0 / 1 / 9 / 21). La campanita.
15. `dashboard` — 31 (6 / 0 / 1 / 4 / 20; celdas 4; escritorio 6).
16. `configuracion` — 28. Mantenimiento y ticket.
17. `listas-precios` — 25.
18. Pantallas sueltas fuera de módulos — 22. Login, bloqueo de operador,
    inicio, un andamio.
19. `sidebar` — 19. Menú lateral del celular (11 colores fijos).
20. `fidelidad` — 17.
21. `operador` — 14. Selector de operador.
22. `usuarios` — 11; `locales` — 6; `reportes-stock` — 4; `auditoria` — 4;
    `inicio` — 3; `auth` — 3; `categorias`, `compras`, `pedidos` — 2;
    `comprobantes`, `version` — 1.
23. Sin deuda: `empleados`, `finanzas`, `ofertas`, `turnos-y-cierres`,
    `ventas`, `configuracion-pos`, `integraciones`, `periodo`, `revision`,
    `stock_diario`, `tesoreria`; y `operadores` y `roles` solo tienen celdas.

**Renglón de escritorio, fuera del orden:** 391 celdas de tabla escritas a mano
más 6 hallazgos en archivos de escritorio por nombre (tablero). El kit mismo
tiene 86 (32 colores, 52 medidas), en su mayoría en `SunmiToaster` y en piezas
que el roadmap del kit ya anota.

## 2. Piezas duplicadas

**Cómo se contó.** `git grep --untracked` sobre `app/` y `components/` sin
`components/sunmi/`; usos con `git grep -lE '<Nombre\b'` o por ruta. Lo
marcado *heurístico* sale de una expresión regular y puede tener falsos
positivos.

**Avisos de color** (los reemplaza `SunmiAviso`):
- `Aviso` de `components/caja/PanelesRetiro.jsx` — 4 importadores más 7 usos
  propios.
- `Aviso` de `components/proveedores/listas/PiezasPantallas.jsx` — 4.
- `Aviso` privado de `components/comprobantes/PanelComprobantes.jsx` — 2 usos.
- **Cuarto, nuevo:** `Aviso` privado de
  `components/stock_locales/control/PantallaControlStock.jsx:103` — 6 usos.
- `AvisoDeEstado` de `components/tesoreria/PiezasTesoreria.jsx` — 3 archivos.
- `AvisoVentasSinCaja` (Turnos y cierres), `AvisoCorteHecho` (Caja, 2) y siete
  avisos de un solo uso hechos con un `div` de color: `AvisoArqueo`,
  `AvisoVentaInterna`, `AvisoCambioDeEscala`, `AvisoCodigoDeCaja`,
  `AvisoVersionNueva`, `ProveedoresDeHoyAlert`, `AvisoCostoRedondo`.

**Botones:**
- 94 archivos escriben `<button>` crudo.
- `BotonPaso` (el − / + de las denominaciones), **duplicado exacto** en
  `components/caja/GrillaCambio.jsx:167` y `TablaDenominaciones.jsx:222`
  (verificado). Lo reemplaza `SunmiCampoCantidad`; si hace falta el botón
  solo, el kit no lo tiene y el molde es esta pieza de Caja.
- `BotonTesoreria` (`PiezasTesoreria.jsx`) — 6 archivos de tres módulos
  (Tesorería, Sueldos, Control de stock). Lo cubre `SunmiButton` salvo las
  variantes con contorno a ancho completo, que el kit no tiene: molde
  `BotonTesoreria`.
- "Volver" hecho a mano con flecha y texto de 11 px, sin `SunmiBackButton`:
  8 páginas del POS (aperturas, cierres, retiros), Recetas de proveedores y el
  editor de corrección de venta. Volver "‹" con `SunmiButton` fantasma en
  `EncabezadoDeDetalle` (Tesorería) y en `ModalPagar`.

**Tarjetas:**
- `MetricCard`, **duplicado exacto** en `app/modulos/reportes-ventas/page.jsx:619`
  y `app/modulos/transferencias/page.jsx:960` (verificado). El kit no tiene
  tarjeta de métrica: molde la de Reportes de ventas. Misma familia que
  `KpiCard` del tablero (solo escritorio).
- `TarjetaHero` + `CifraHero` (Tesorería, la cifra grande) — 4 y 3 archivos.
  El contenedor lo cubre `SunmiCard`; la cifra protagonista no está en el kit:
  molde estas dos.
- `TarjetaDeTurno` con el mismo nombre en Tesorería y en Turnos y cierres,
  las dos con la caja de tarjeta escrita a mano.
- 18 archivos arman la caja de tarjeta con clases del tema a mano en vez de
  `SunmiCard` (Ofertas, Pago a depósito, los tres paneles de Caja, entre otros).

**Encabezados de sección:**
- `SectionHead`, **duplicado exacto** en 4 lugares (Reportes de ventas,
  Transferencias, `VentaDetalleAdmin`, `detallePresentacion`; verificado). Lo
  reemplaza `SunmiCardHeader`.
- `Campo` (rótulo + valor) duplicado exacto en `VentaDetalleAdmin` y
  `detallePresentacion`, más tres variantes; se dibuja en 11 archivos. Lo
  reemplaza `SunmiPar`.
- `Seccion` (título + tarjeta) duplicado exacto en `FormularioMedio` y
  `FormularioModalidad` de Configuración POS, más variantes en la ficha de
  producto y en `FormProducto`. Lo reemplaza `SunmiCardHeader` dentro de
  `SunmiCard`.
- `EncabezadoDeDetalle` (Tesorería: volver, título, local y etiqueta) — 3
  módulos. El kit no tiene encabezado de detalle: molde éste.
- Encabezados con nombre propio en Transferencias, Grupos, Preparar
  transferencia, Turnos y cierres, `ModalPagar` y Control de stock.

**Insignias de estado** (las rellenas las reemplaza `SunmiPill`):
- `EstadoTransferenciaBadge`, `DiferenciasBadge`, `InsigniaTerminada`,
  `InsigniaEnCurso` (Transferencias, 8 archivos el primero).
- Badges privados en Reportes de ventas (3), `VentaDetalleAdmin` (3) y
  `detallePresentacion` (3).
- Píldoras inline sin componente: 20 archivos (*heurístico*).
- Las insignias **con contorno y punto** — `InsigniaDeEstado` de Tesorería (3)
  e `Insignia` de Turnos y cierres (2), casi iguales — no tienen pieza en el
  kit: molde `InsigniaDeEstado` (Figma 14:29).

**Filtros, opciones y pestañas:**
- `FiltroEstadoCompacto` (Transferencias) es una copia de `SunmiFiltroEstado`
  en una fila — solo escritorio.
- El par "Formato xN / Unidad suelta" del carrito del POS está dibujado dos
  veces con botones crudos (`ChipsRowMobile` y `ModoVentaToggle`, éste solo
  escritorio). Lo reemplaza `SunmiSelectorDeOpciones`.
- 17 archivos arman botones de opción con `aria-pressed` a mano
  (*heurístico*).
- Pestañas a mano en Auditoría de productos, la ficha de cliente, el listado
  de Productos y Notificaciones. Las reemplaza `SunmiSolapas` o
  `SunmiFiltroEstado`.

**Fechas y períodos** — compartidos fuera del kit, y son el estándar:
`SelectorDePeriodo` (19 archivos), `ChipsDePeriodo`, `NavegadorDePeriodo`,
`DiaConBanda` (7), `ResumenConImporte` (7) y `FilaConImporte` (4). El kit no
tiene equivalentes: los moldes son estos archivos, que habría que mudar al kit.
Fuera de ese estándar: Stock diario arma su propio selector con las piezas
sueltas, y 9 archivos usan `<input type="date">` crudo; el kit no tiene un
campo de fecha suelto (molde sugerido: `ModalNuevoGasto`, el que más lo usa).

**Modales:** 16 modales hechos a mano con `fixed inset-0`: `ModalProcesoPendiente`
(Caja), `ModalDetalleVenta` (tablero), `ModalPedirOperador` y 13 del POS (10
en uso, 3 sin uso). Overlays inline en Nuevo pedido (2), Mantenimiento, el
carrito del pedido (2), el historial del día del POS, el selector de cliente
del POS y Actualización de precios. Los reemplaza `SunmiModalLayout`
(`ModalConfirmacion` del POS, `SunmiHojaDeConfirmacion`).

**Estados vacíos:** 57 archivos escriben "No hay… / Sin datos…" sin pieza
(*heurístico*). `SunmiTableEmpty` solo sirve dentro de tablas; para listas y
tarjetas el kit no tiene vacío: molde `Vacio` de
`components/proveedores/listas/PiezasListas.jsx`.

**Paginadores:** 11 paginaciones a mano con Anterior/Siguiente (categorías,
grupos, locales, notificaciones, proveedores, roles, usuarios, bitácora,
Actualización de precios, detalle de transferencia, pedidos a proveedor). Las
reemplaza `SunmiPaginador`.

**Búsqueda:** 30 archivos con buscador propio (casi todos `SunmiInput`) en vez
de `SunmiCampoBusquedaVoz` (*heurístico*).

**Cargando:** 7 archivos con su propio spinner en vez de `SunmiLoader`; algunos
pueden ser spinners dentro de un botón.

**Tablas Sunmi de una sola pantalla:** `SunmiTablaProductos` (1 importador,
escritorio). `SunmiTableLocales` y `SunmiTableUsuarios` tienen **0
importadores** (verificado).

**Código sin uso que apareció** (0 importadores, verificado):
`components/pos-ventas/ModalAperturaTurno.jsx`, `ModalArqueoCaja.jsx`,
`ModalCierreTurno.jsx`, `HistorialArqueos.jsx`,
`components/pos-transferencias/nueva/FiltrosDeposito.jsx`,
`components/locales/SunmiTableLocales.jsx`,
`components/usuarios/SunmiTableUsuarios.jsx`.

## 3. Las siete piezas del kit sin importadores

Contado con `git grep --untracked -l 'components/sunmi/<Pieza>"'` y
`git grep --untracked -oE '<Pieza\b'` fuera del kit: las siete siguen en 0, y
ninguna otra pieza del kit las usa por dentro.

Se pueden borrar sin perder nada:
- `SunmiBadge` — duplicado de `SunmiBadgeEstado`, con una función interna que
  además se llama igual.
- `SunmiEstadoCell` — un `SunmiBadgeEstado` centrado.
- `SunmiTableMaster` — tabla con paginado propio; lo cubren `SunmiTable` +
  `SunmiPaginador`.
- `SunmiList` — lista vacía con clases de tema; no aporta nada.
- `SunmiGrid` — grilla con estilo inline; se arma con clases de Tailwind.
- `SunmiEntityCard` — tarjeta con encabezado y acciones; la cubren `SunmiCard`
  y `SunmiCardHeader`.
- `SunmiSection` — título y descripción de sección; lo cubre `SunmiCardHeader`.
  Su versión plegable se probó en la ficha de producto y se revirtió el
  2026-12-02. Al borrarla hay que sacar su entrada de `KIT_QUE_PISA` en
  `lib/hardcodeo/contador.mjs`; el fixture de `contador.test.mjs` la usa solo
  como texto.

## 4. Las páginas que hoy se diferencian

**Cómo se contó.** `git ls-files --cached --others --exclude-standard
'app/**/page.jsx'`: 136 páginas, 8 fuera de `app/modulos/`. El shell
(`components/LayoutBase.jsx`) lo monta solo `app/modulos/layout.jsx`, no tiene
excepciones por ruta y un candado lo prohíbe
(`lib/layout/accionDePagina.test.mjs:114`).

- **POS** (`app/modulos/pos-ventas/page.jsx`): encabezado propio compacto,
  carrito y cobro, y sus piezas pintan con un tema aparte (`pos-*`, definidas
  en `styles/sunmi.css:389-441` y repetidas por tema en `app/globals.css`),
  más estilos propios del cobro (`styles/sunmi.css:1031-1046`). **Sin motivo
  escrito** para el tema propio. Sí lo tienen el turno debajo del título
  (`page.jsx:150-152`) y el paso a la apertura de caja (`page.jsx:1995-1996`);
  la pantalla de caja vencida, sin motivo escrito.
- **Vista previa e impresión del ticket** (`configuracion/ticket`, y la
  ventana de ticket sin conexión del POS): papel blanco de ancho fijo con
  letra negra, que no sigue el tema. **Sin motivo escrito** (el código lo
  describe pero no lo justifica).
- **Comprobante Z** (`turnos-y-cierres/cajas/[id]/z`): imprime el mismo papel
  que la ficha del turno (`z/page.jsx:3-5`); no tiene estilos propios.
- **Login** (`app/login`): tarjeta centrada sin shell, hecha con el kit. **Sin
  motivo escrito.**
- **Elegir local** (`app/inicio`): sin shell, para no entrar en bucle con el
  layout (`app/modulos/layout.jsx:28`).
- **PIN del operario** (`app/bloqueo-operador`): tarjeta centrada sin shell.
  **Sin motivo escrito.**
- **Andamios** (`app/andamio-*`, 5): no son pantallas del ERP; dan 404 en
  producción. Motivo en su encabezado y en `scripts/andamiosNoSeCommitean.test.mjs`.

Pantallas que montan una versión distinta según el ancho, todas con motivo
escrito salvo una: Pedidos y su historial, la entrada de transferencias del
depósito, Preparar transferencia ("corte decidido por Emanuel"), el tablero de
Transferencias en el teléfono y el título de una transferencia. **Pedidos
pendientes a proveedor** monta dos pantallas distintas **sin motivo escrito**.
Hay además **dos hooks que hacen lo mismo** para el corte de 1024 px:
`lib/layout/useEsEscritorio.js` y `hooks/useEsEscritorio.js`.

## 5. Propuesta: dónde registrar las páginas especiales y cómo atajarlas

Solo la propuesta; no está implementada.

**El registro.** Un archivo de datos puros, `lib/layout/paginasEspeciales.js`,
con una entrada por página: la ruta del `page.jsx`, en qué se aparta (por
ejemplo "tema propio del POS" o "sin shell"), el motivo en palabras y la fecha
o el commit de la decisión. Sigue la forma que ya funciona en el repo: la lista
de `WHITELIST` con excepciones con alcance (`scripts/check-theme-tokens.js`,
que exige archivo, líneas y un motivo de al menos 25 caracteres) y las listas
comentadas de `lib/layout/accionDePagina.test.mjs`. Un dato, una entrada: el
motivo no vive en un comentario suelto.

**El candado.** Un `*.test.mjs` que:
1. enumera todas las páginas con `git ls-files --cached --others
   --exclude-standard 'app/**/page.jsx'` (con lo no commiteado, regla 10);
2. a cada página que NO está en el registro le cuenta, con el mismo contador,
   su pantalla (página + `components/<módulo>/`) y exige **cero** en colores
   fijos, tema paralelo, modales a mano y elementos crudos para toda página
   que no figure en la línea de base sellada. Las que ya figuran no pueden
   subir, que es lo que hoy hace el trinquete; así una pantalla nueva nace
   dentro del kit o entra al registro con su motivo;
3. se pone en rojo si una entrada del registro apunta a una página que ya no
   existe, o trae un motivo vacío o corto;
4. lleva su contraprueba: una página nueva con un `<button>` crudo, sin
   commitear y fuera del registro, tiene que dar rojo nombrándola.

Las medidas mágicas y las celdas quedan fuera del cero al principio, porque
hoy son la mayor parte de la deuda y no tienen todavía todos sus reemplazos en
el kit (ver los moldes faltantes de la sección 2).

## Lo que quedó sin verificar

- El reparto celular / escritorio: las celdas se sacaron por regla general y
  791 hallazgos en archivos mixtos no se pudieron separar.
- Los conteos marcados *heurístico* (vacíos, búsquedas, `aria-pressed`,
  píldoras inline, spinners) pueden tener falsos positivos y negativos.
- No se asignó pieza por pieza a los 94 archivos con `<button>` crudo ni a los
  17 con `aria-pressed`.
- No se comparó si los modales del POS tienen comportamiento (teclado, foco,
  capas sobre el POS) que `SunmiModalLayout` no cubra.
- Nada se miró en pantalla: no se abrió navegador.
