# Componentes Sunmi (Design System)

Todos los componentes estan en `/components/sunmi/`. Usan `"use client"` y acceden al tema via `useSunmiTheme()`.

## Theming

El tema se gestiona con `SunmiThemeProvider` que lee/guarda en localStorage (`erp-sunmi-theme`). Los temas se definen en `lib/sunmiThemes.js`.

```javascript
const { themeKey, theme, setThemeKey } = useSunmiTheme();
```

Colores principales: **amber-400** (primario), **cyan-500** (secundario), **slate** (neutros).

---

## Componentes de Layout

### SunmiPantallaDeTrabajo
El armado de una pantalla de trabajo en el telefono: donde estoy, buscar,
filtrar, la lista y la barra de abajo. Salio de `RecepcionMovil` tal cual
estaba. Fija lo que ninguna pantalla puede cambiar —que no scrollea nada
adentro, el gutter unico, la separacion entre bloques y el pie en `sticky`— y
recibe el contenido por ranuras.
```jsx
<SunmiPantallaDeTrabajo
  contexto={<>{filas}</>}
  buscador={<SunmiCampoBusquedaVoz … />}
  filtros={<SunmiFiltroEstado … />}
  categoria={<SunmiSelectAdv id="categoria-x" … />}
  idCategoria="categoria-x"
  lista={items.map(…)}
  pieDePantalla={<>{total}{boton}</>}
/>
```
Props: `contexto?`, `buscador?`, `filtros?`, `categoria?`, `idCategoria?`,
`rotuloCategoria?`, `antesDeLista?`, `lista?`, `despuesDeLista?`,
`pieDePantalla?`, `despuesDelPie?`

La ranura del pie se llama `pieDePantalla` y no `pie` porque `pie={` ya es el
pie de `SunmiTabla`, con otro contrato y su propio candado.

### SunmiCard
Contenedor principal con bordes redondeados y sombra.
```jsx
<SunmiCard className="extra-class">
  {children}
</SunmiCard>
```
Props: `children`, `className?`

### SunmiCardHeader
Header de tarjeta con titulo y acciones.
```jsx
<SunmiCardHeader title="Productos">
  <SunmiButton>Accion</SunmiButton>
</SunmiCardHeader>
```
Props: `title`, `children?`

### SunmiPanel
Contenedor con rounded-2xl y padding opcional.
```jsx
<SunmiPanel noPadding>{children}</SunmiPanel>
```
Props: `children`, `className?`, `noPadding?`

### SunmiRow
Layout de 3 columnas (left, center, right).
```jsx
<SunmiRow
  left={<span>Label</span>}
  center={<span>Medio</span>}
  right={<SunmiButton>OK</SunmiButton>}
  align="center"
/>
```
Props: `left`, `right?`, `center?`, `align?` ("start"|"center"|"end"), `className?`

### SunmiSeparator
Linea horizontal con label opcional: sin label es una sola linea entera; con label,
una de cada lado.
```jsx
<SunmiSeparator label="Paso 1" className="!my-0" />
```
Props: `label?`, `className?`

### SunmiHeader
Header con gradiente para secciones.
```jsx
<SunmiHeader title="STOCK" color="amber" />
```
Props: `title`, `color?` ("amber"|"cyan"), `children?`

### SunmiTituloSeccion
El título de una sección: un renglón en negrita alineado a la izquierda y, si
hay, una línea de 11 px debajo. El título mide 15 px (`text-base2`) debajo de md
y `text-sm` desde md, idéntico a antes (`TAMANO_DEL_TITULO`, candado
`lib/sunmi/tituloSeccionTamano.test.mjs`). Si la pantalla declara un tamaño de
letra, el título cede el suyo. Era `SectionHead`, escrito igual
en Reportes de ventas, Transferencias, `VentaDetalleAdmin` y
`detallePresentacion` (2026-12-02). No es `SunmiCardHeader`, que es 15 px
semibold con margen propio.
```jsx
<SunmiTituloSeccion title="Ventas del período" subtitle="120 ventas" />
```
Props: `title`, `subtitle?`, `className?` (si declara un ancho mínimo, cede el
`min-w-0`).

### SunmiEncabezadoDetalle
El encabezado de una pantalla de detalle en el celular: la flecha de volver de
44 px, el título en 17 px y el local a la derecha, con una etiqueta opcional
arriba y una línea de contexto abajo. Sale de Tesorería (2026-12-02).
```jsx
<SunmiEncabezadoDetalle titulo="Cierre #188" local="Centro" contexto="Lunes 12" onVolver={volver} />
```
Props: `titulo`, `local?`, `contexto?`, `onVolver?`, `etiqueta?`, `className?`
(si declara un `space-y-*`, cede el suyo).

### SunmiModalLayout
Modal full-screen con scroll.
```jsx
<SunmiModalLayout open={true} title="Editar" onClose={close} footer={<SunmiButton>Guardar</SunmiButton>}>
  {content}
</SunmiModalLayout>
```
Props: `open`, `title`, `subtitle?`, `color?`, `onClose`, `children`, `footer?`, `maxWidth?`, `showCloseButton?`

---

## Componentes de Formulario

### SunmiButton
Boton con 3 variantes de color.
```jsx
<SunmiButton color="amber" onClick={fn} disabled={loading}>
  Guardar
</SunmiButton>
```
Props: `color?` ("amber"|"red"|"cyan"), `children`, `...htmlButtonProps`

### SunmiButtonIcon
Boton de icono compacto.
```jsx
<SunmiButtonIcon icon={Pencil} color="amber" size={16} onClick={fn} />
```
Props: `icon` (componente Lucide), `color?` ("amber"|"red"|"slate"), `size?` (16), `onClick?`

### SunmiBotonAncho
El botón de ancho completo de las pantallas del celular: alto de toque
(`min-h-toque`), `rounded-xl`, 14 px semibold. Delega en `SunmiButton`. Era
`BotonTesoreria`; lo usan Tesorería, Sueldos y Control de stock (2026-12-02).
```jsx
<SunmiBotonAncho tipo="primario" onClick={confirmar}>Verificar efectivo</SunmiBotonAncho>
```
Props: `tipo?` ("primario"|"secundario"|"secundarioRelleno"|"peligro"|
"peligroRelleno"|"fantasma"; `secundarioRelleno` es el color de «Volver»), `children`,
`className?` (cede ancho, alto mínimo, justificado, radio, tamaño y peso de
letra), `...htmlButtonProps`. Exporta `TIPOS_DE_BOTON_ANCHO`.

### SunmiInput
Input de texto con estilos del tema.
```jsx
<SunmiInput type="number" step="0.01" value={val} onChange={fn} placeholder="Ej: 10" />
```
Props: `className?`, `destacado?` (fondo con acento y borde bien visible, sin cambiar la medida; también en `SunmiTextarea`; hoy en los campos de la caja), `...htmlInputProps`

### SunmiCampoFecha
Un día suelto, con el calendario del navegador: es `SunmiInput` con
`type="date"`. Salió de Nuevo gasto (2026-12-02). **No es para elegir un
período**: eso es `SelectorDePeriodo` con `usePeriodoEnPantalla`, y las
pantallas que salieron del calendario viejo tienen un candado que les prohíbe
volver por acá.
```jsx
<SunmiCampoFecha value={fecha} onChange={(e) => setFecha(e.target.value)} aria-label="Fecha del gasto" />
```
Props: las de `SunmiInput`, con `ref`.

### SunmiSelect
Select con chevron custom.
```jsx
<SunmiSelect value={sel} onChange={fn} disabled={loading}>
  <option value="">Seleccionar</option>
  {items.map(i => <option key={i.id} value={i.id}>{i.nombre}</option>)}
</SunmiSelect>
```
Props: `className?`, `children`, `...htmlSelectProps`

### SunmiSelectAdv
Select avanzado con multi-select y dropdown custom.
```jsx
<SunmiSelectAdv value={selected} onChange={fn} multiple placeholder="Elegir...">
  <SunmiSelectOption value="a">Opcion A</SunmiSelectOption>
</SunmiSelectAdv>
```
Props: `value`, `onChange`, `children`, `placeholder?`, `className?`, `multiple?`

### SunmiToggle
Toggle switch con label.
```jsx
<SunmiToggle value={activo} onChange={setActivo} label="Habilitado" />
```
Props: `value?`, `onChange?`, `label?`

### SunmiToggleEstado
Toggle de estado activo/inactivo.
```jsx
<SunmiToggleEstado value={activo} onChange={fn} />
```
Props: `value?`, `onChange?`

### SunmiCampoHora
Una hora "HH:MM" de 24 horas. Cerrado es un botón que muestra el valor tal
cual —nunca AM/PM—; al tocarlo abre una hoja del kit (`SunmiModalLayout`,
`hoja-o-centrado`) con dos ruedas con scroll-snap —Hora 00–23 y Minutos
00–59— y Cancelar / Confirmar, según el diseño aprobado en Figma
(`uptcbzbnV5M4q32kgmupF9`, nodo `22:2`). Cancelar y tocar afuera no cambian el
valor. Reemplaza a `<input type="time">`, que en Android mostraba "p. m." y
abría el reloj del navegador.
```jsx
<SunmiCampoHora etiqueta="Desde" value={desde} onChange={setDesde} />
```
Props: `value` ("HH:MM" o vacío), `onChange` (recibe "HH:MM", o "" si se
quitó), `etiqueta`, `vaciable?` (muestra «Sin hora»).

### SunmiNavegadorDePeriodo
"‹ período ›": el título del período con una flecha a cada lado. No sabe de
calendario: cuánto salta cada flecha lo decide quien la usa, y cuándo están
apagadas lo contesta el servidor. Se mudó de `components/transferencias` al kit
el 2026-12-02. El selector completo de Día / Semana / Mes / Otro sigue afuera,
en `components/periodo/SelectorDePeriodo.jsx`, porque sabe del negocio.
```jsx
<SunmiNavegadorDePeriodo titulo="Semana del 7" subtitulo="7 al 13 de diciembre" puedeAvanzar={false} onAtras={atras} onAdelante={adelante} />
```
Props: `titulo`, `subtitulo?`, `puedeAvanzar?` (false), `puedeRetroceder?`
(true), `onAtras`, `onAdelante`, `tamano?` ("normal"|"compacto"), `className?`
(cede superficie, borde, radio y padding).

---

## Componentes de Tabla

### SunmiTable
Tabla con headers fijos y scroll horizontal.
```jsx
<SunmiTable headers={["Nombre", "Precio", "Stock"]}>
  <tr className="bg-slate-950 hover:bg-slate-900">
    <td className="px-2 py-1.5">Coca Cola</td>
    <td className="px-2 py-1.5 text-right">$ 1.500,00</td>
    <td className="px-2 py-1.5 text-right">42</td>
  </tr>
</SunmiTable>
```
Props: `headers` (string[]), `children` (tr elements)

### SunmiTableRow
Fila con hover y seleccion.
```jsx
<SunmiTableRow selected={active} onClick={fn}>
  <td>...</td>
</SunmiTableRow>
```
Props: `children`, `selected?`, `onClick?`

### SunmiTableEmpty
Estado vacio para tablas.
```jsx
<SunmiTableEmpty message="No hay productos" colSpan={6} />
```
Props: `message?`, `colSpan?`

---

## Componentes de Display

### SunmiBadgeEstado
Badge de estado activo/inactivo.
```jsx
<SunmiBadgeEstado value={true} />  // → "Activo" (verde)
<SunmiBadgeEstado value={false} /> // → "Inactivo" (rojo)
```
Props: `estado` o `value` (boolean/string)

### SunmiPill
Pill/badge compacto.
```jsx
<SunmiPill>NUEVO</SunmiPill>
```
Props: `children`

### SunmiInsignia
Etiqueta de estado: borde del color del texto, un punto adelante, `rounded-lg`,
11 px semibold. Sale de Tesorería (2026-12-02); desde la misma fecha la usa
también la tarjeta de venta del listado de Reportes en el celular.
```jsx
<SunmiInsignia tono="success">Cobrado</SunmiInsignia>
```
Props: `tono` ("warning"|"success"|"danger"|"muted"), `children`, `className?`
(cede radio, padding y —desde el 2026-12-02— el tamaño de letra: la tarjeta de
venta del celular de Reportes la pide con `text-sm3`), `...props` (se reenvían
al `<span>`). Exporta `TONOS_DE_INSIGNIA`.

### SunmiTarjetaMetrica
La tarjeta de números: ícono en un cuadrado y el valor con su rótulo. En el
celular el ícono va arriba para que un importe grande no se corte. Era
`MetricCard`, igual en Reportes de ventas y Transferencias (2026-12-02).
```jsx
<SunmiTarjetaMetrica icon={Banknote} tone="accent" label="Total bruto" value={money(total)} />
```
Props: `icon` (componente Lucide), `label`, `value`, `tone?`
("neutral"|"link"|"accent"|"warning"|"success"), `highlight?`, `tamano?`
("normal"|"compacto", `TAMANOS_DE_TARJETA`), `explicacion?`, `signo?`,
`className?` (cede superficie, radio y padding, en los dos tamaños).

**Tamaño compacto** (2026-12-02): la forma del resumen financiero del celular de
Reportes (Figma `uKqV9nKnR7pfzNfi6wTWbx`, nodo `160:448` corregido), y la única
que la usa. Cuadro de ícono `size-9` con el ícono de 18, rótulo de 13 px con el
signo PEGADO en el mismo texto ("− Comisiones"; `SIGNOS_DE_TARJETA`), importe de
17 px en un renglón y, debajo, la explicación de 11 px. El importe nunca se
parte: si no entra, baja de a un escalón de `ESCALONES_DEL_IMPORTE` (17, 15, 14,
13 px). Medido en la página real a 360 px, el más largo ("$ 9.999.999,99")
queda en 15 px. `explicacion` y `signo` solo se dibujan en la compacta; sin
`tamano`, la tarjeta es la de siempre.
```jsx
<SunmiTarjetaMetrica tamano="compacto" icon={Wallet} tone="success" label="Neto recibido" value={money(neto)} signo={SIGNOS_DE_TARJETA.IGUAL} explicacion="lo que te entró de verdad" />
```

### SunmiCifraGrande / SunmiTarjetaCifra
El número protagonista de una pantalla, en 28 px con su rótulo arriba, y la
tarjeta que lo contiene, con una franja de acento. Salen de Tesorería
(2026-12-02).
```jsx
<SunmiTarjetaCifra>
  <SunmiCifraGrande rotulo="EFECTIVO EN CAJA" valor={money(saldo)} />
</SunmiTarjetaCifra>
```
Props de `SunmiCifraGrande`: `rotulo`, `valor`, `color?`
("sunmi-text-strong"), `accesorio?`, `className?`. Props de
`SunmiTarjetaCifra`: `children`, `franja?` (true), `className?` (cede
superficie, radio, borde, padding y espacio entre hijos).

### SunmiUserCell
Celda de usuario con avatar y email.
```jsx
<SunmiUserCell nombre="Juan" email="juan@mail.com" />
```
Props: `nombre?`, `email?`

### SunmiLoader
Spinner de carga.
```jsx
<SunmiLoader size={20} />
```
Props: `size?` (20)

---

## Componentes de Lista

### SunmiListItem
Item de lista con icono y accion.
```jsx
<SunmiListItem label="Producto" description="Categoria X" left={<Icon />} right={<Button />} clickable onClick={fn} />
```
Props: `label`, `description?`, `left?`, `right?`, `onClick?`, `clickable?`, `className?`

### SunmiListCard / SunmiListCardItem / SunmiListCardRemove
Lista tipo card con items removibles.
```jsx
<SunmiListCard>
  <SunmiListCardItem>
    <span>Item 1</span>
    <SunmiListCardRemove onClick={fn} />
  </SunmiListCardItem>
</SunmiListCard>
```

### SunmiVacio
Estado vacío para listas y tarjetas, dicho sin que parezca un error:
`SunmiCard` centrada, el título en negrita y el detalle debajo.
`SunmiTableEmpty` solo sirve dentro de una tabla. Salió de Listas de proveedor
(2026-12-02).
```jsx
<SunmiVacio titulo="Todavía no subiste ninguna lista" detalle="Subí el archivo de un proveedor." accion={<SunmiButton>Subir una lista</SunmiButton>} />
```
Props: `titulo`, `detalle?`, `accion?`, `className?` (cede padding, alineación
y espacio entre hijos).

---

## Wrapper

### ThemeClientWrapper
Envuelve toda la app con el provider de tema. Se usa en `app/layout.jsx`.
```jsx
<ThemeClientWrapper>
  <UserProvider>{children}</UserProvider>
</ThemeClientWrapper>
```

## Convenciones de UI

- Tipografia: 10.5px, 11px, 12px, 13px, 15px
- Spacing: p-2, p-3, gap-2, gap-3
- Bordes: rounded-md (inputs), rounded-xl (cards), rounded-2xl (panels)
- Focus: border-amber-400
- Disabled: opacity reducida
- Dark mode por defecto (fondo slate-900/950)
