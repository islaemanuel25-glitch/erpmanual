// Candado: las piezas que entraron al kit el 2026-12-02 (tanda 1 del plan "un
// único sistema de componentes en el celular") NEGOCIAN el `className`.
//
// Cada una se sacó TAL CUAL de una pantalla, así que sin `className` dibuja lo
// de siempre. Lo que este candado afirma es la otra mitad del contrato del kit
// (CLAUDE.md, "Cómo negocia una pieza"): cuando la pantalla declara un eje, la
// pieza CEDE el suyo en vez de ponerlo al lado y dejar que gane la hoja de
// estilos.
//
// Afirma comportamiento —la cadena de clases que termina en la raíz— y no la
// forma del archivo. Y cada caso comprueba primero que, sin `className`, la
// pieza SÍ pone su default: si no lo pusiera, "no lo puso" sería verdad sin
// que nadie cediera nada, y el candado acompañaría en vez de afirmar.

import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ShoppingCart } from "lucide-react";

import SunmiTarjetaMetrica from "@/components/sunmi/SunmiTarjetaMetrica";
import SunmiVacio from "@/components/sunmi/SunmiVacio";
import SunmiCampoFecha from "@/components/sunmi/SunmiCampoFecha";
import SunmiNavegadorDePeriodo from "@/components/sunmi/SunmiNavegadorDePeriodo";
import SunmiTituloSeccion from "@/components/sunmi/SunmiTituloSeccion";
import SunmiInsignia from "@/components/sunmi/SunmiInsignia";
import SunmiBotonAncho from "@/components/sunmi/SunmiBotonAncho";
import SunmiEncabezadoDetalle from "@/components/sunmi/SunmiEncabezadoDetalle";
import SunmiCifraGrande, { SunmiTarjetaCifra } from "@/components/sunmi/SunmiCifraGrande";

const h = React.createElement;

/** Las clases del primer elemento con `class` que dibuja la pieza: su raíz. */
const raiz = (c, p) => {
  const m = renderToStaticMarkup(h(c, p)).match(/class="([^"]*)"/);
  return m ? m[1].split(/\s+/) : [];
};

const CASOS = [
  // [pieza, props, lo que declara la pantalla, los defaults que tienen que ceder]
  [SunmiTarjetaMetrica, { icon: ShoppingCart, label: "Ventas", value: 1 }, "p-5 rounded-md", ["p-3", "rounded-xl"]],
  [SunmiVacio, { titulo: "Nada" }, "p-2 text-left", ["p-6", "text-center"]],
  [SunmiCampoFecha, {}, "w-40", ["w-full"]],
  [SunmiNavegadorDePeriodo, { titulo: "Semana" }, "p-4 rounded-none", ["p-2", "rounded-xl"]],
  [SunmiNavegadorDePeriodo, { titulo: "Semana", tamano: "compacto" }, "p-1 rounded-none", ["p-0.5", "rounded-lg"]],
  [SunmiTituloSeccion, { title: "Totales" }, "min-w-[10rem]", ["min-w-0"]],
  [SunmiInsignia, { tono: "success", children: "Verificado" }, "rounded-full px-3", ["rounded-lg", "px-2"]],
  // El tamaño de letra cede desde el 2026-12-02 (la tarjeta de venta del celular).
  [SunmiInsignia, { tono: "success", children: "Cobrado" }, "text-sm3", ["text-sm2"]],
  // El tamaño compacto, con explicación y signo (2026-12-02), negocia igual que
  // el normal.
  [SunmiTarjetaMetrica, { icon: ShoppingCart, label: "Neto", value: 1, tamano: "compacto", explicacion: "lo que entró", signo: "=" }, "p-2 rounded-md", ["p-3.5", "rounded-xl"]],
  [SunmiBotonAncho, { children: "Verificar" }, "w-auto rounded-md", ["w-full", "rounded-xl"]],
  [SunmiTarjetaCifra, { children: "1" }, "p-2 rounded-md", ["p-4", "rounded-xl2"]],
];

for (const [pieza, props, pide, cede] of CASOS) {
  test(`${pieza.name} cede ${cede.join(" y ")} ante "${pide}"`, () => {
    const sin = raiz(pieza, props);
    const con = raiz(pieza, { ...props, className: pide });
    for (const t of cede) {
      assert.ok(sin.includes(t), `sin className no pone ${t}: ${sin.join(" ")}`);
      assert.ok(!con.includes(t), `no cedió ${t}: ${con.join(" ")}`);
    }
    for (const t of pide.split(" ")) assert.ok(con.includes(t), `perdió ${t}: ${con.join(" ")}`);
  });
}

test("las dos que solo componen dejan llegar el className a la raíz", () => {
  assert.ok(raiz(SunmiEncabezadoDetalle, { titulo: "Detalle", className: "mt-4" }).includes("mt-4"));
  assert.ok(raiz(SunmiCifraGrande, { rotulo: "Saldo", valor: 1, className: "mt-4" }).includes("mt-4"));
});
