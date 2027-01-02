"use client";

// CUÁNTA PLATA ESTÁ POR ENTRAR, Y CUÁNTO HACE QUE ESPERA.
//
// ── EL NÚMERO ES ESTIMADO Y LA PANTALLA LO DICE ───────────────────────────
//
// Sale de lo que se calculó AL PEDIR —la suma de cantidad × costo de cada
// línea— y no de lo que el proveedor va a facturar. Son dos números distintos:
// entre que se manda el pedido y llega el remito puede haber un aumento, un
// faltante o una bonificación, y ninguno de los tres está acá.
//
// Por eso el rótulo dice "Estimado" al lado del monto, en chico. Sin esa
// palabra alguien compara este total contra una factura y la diferencia se lee
// como un error del sistema en vez de como lo que es: el precio cambió.
//
// ── EL BORDE ES DE 2 Y EN ACENTO, Y NO ES DECORACIÓN ──────────────────────
//
// Es la única tarjeta de la pantalla que resume en vez de listar. Con el borde
// de 1 que tienen los grupos de día quedaba como un grupo más y había que
// leerla para darse cuenta.

// El formateador del ERP, el mismo que usa la cuenta de transferencias —que es
// la pantalla que esta copia—. No se escribe un `fmtPesos` acá: ya hay dos
// copias sueltas de ese helper en el módulo y una tercera sería peor.
import { formatearMoneda } from "@/lib/moneda";

/** "· el más viejo hace 10 días". Con 0 días se dice que es de hoy. */
function cuantoHace(pedidos, dias) {
  if (dias === 0) return pedidos === 1 ? " · de hoy" : " · el más viejo, de hoy";
  return ` · el más viejo hace ${dias} ${dias === 1 ? "día" : "días"}`;
}

// Los textos llegan por props con el default de Recibir mercadería: Pedidos
// pendientes usa esta misma tarjeta y cambia las palabras. `sinDatos` es que
// todavía no se sabe cuántos hay —cargando, o no se pudieron traer—: un $0,00 y
// un "Sin pedidos" ahí serían falsos.
export default function TarjetaPorEntrar({
  total = 0,
  rotuloDelPeriodo = "",
  pedidos = 0,
  diasDelMasViejo = null,
  titulo = "Por entrar",
  aclaracion = "estimado al pedir",
  estadoSingular = "pedido esperando",
  estadoPlural = "pedidos esperando",
  sinDatos = false,
}) {
  const hayPedidos = pedidos > 0;

  return (
    <div className="min-h-tarjetaPorEntrar rounded-xl border-2 sunmi-border-accent sunmi-bg-card px-4 py-filtro flex flex-col gap-dato">
      <span className="text-sm3 sunmi-text-muted">{titulo}</span>

      <span className="text-xl3 font-bold sunmi-text-strong tabular-nums">
        {sinDatos ? "—" : formatearMoneda(total)}
      </span>

      {/* El período debajo del monto: sin esto el número no dice DE CUÁNDO es,
          y cambiar de semana con las flechas movería una cifra sin explicar. */}
      <span className="text-sm3 sunmi-text-muted">
        {rotuloDelPeriodo}
        {/* La palabra que evita la discusión con la factura. */}
        {` · ${aclaracion}`}
      </span>

      <div className="border-t sunmi-divider pt-dato mt-dato">
        <span className="text-sm3 font-medium sunmi-text-accent">
          {sinDatos
            ? "\u00a0"
            : hayPedidos
            ? `${pedidos} ${pedidos === 1 ? estadoSingular : estadoPlural}`
            : `Sin ${estadoPlural}`}
          {!sinDatos && hayPedidos && diasDelMasViejo != null ? cuantoHace(pedidos, diasDelMasViejo) : ""}
        </span>
      </div>
    </div>
  );
}
