// CONTAR CUÁNTAS VECES CORRE UNA FUNCIÓN DE LA APP, EN VEZ DE CRONOMETRAR
// (2026-12-21).
//
// Hay regresiones que no son consultas: corregir_codigo_proveedor vencía porque
// el plan armaba el índice de códigos de TODO el proveedor una vez por vínculo,
// en memoria. Un tope en milisegundos lo atrapa, pero mide también la máquina:
// en CI, cargada, la misma corrida sana puede pasarlo. La cantidad de veces que
// corre la función cara es exacta y no depende de la máquina.
//
// Usa la cobertura precisa de V8 con conteo de llamadas (el mismo mecanismo de
// `c8`), por el inspector del propio proceso: cada `contar` devuelve cuántas
// veces corrió la función desde el `contar` anterior, porque tomar la cobertura
// reinicia los contadores. Se arranca ANTES de importar la app, así cada
// función se compila ya contando.
//
// Se cuentan funciones SINCRÓNICAS: en una async, V8 cuenta como llamada cada
// vez que se retoma después de un `await`, así que el número no es cuántas
// veces se la llamó.

import { Session } from "node:inspector/promises";

export async function contadorDeLlamadas() {
  const sesion = new Session();
  sesion.connect();
  await sesion.post("Profiler.enable");
  await sesion.post("Profiler.startPreciseCoverage", { callCount: true, detailed: false });
  return {
    /**
     * Cuántas veces corrió `funcion` del archivo cuya ruta termina en `archivo`
     * desde la llamada anterior. Una función que no corrió no aparece en la
     * cobertura y cuenta cero; por eso quien cuenta afirma también un mínimo
     * —que corrió al menos una vez—: una función renombrada daría cero, y un
     * tope máximo solo, sin ese mínimo, quedaría verde sin mirar nada.
     */
    async contar(archivo, funcion) {
      const { result } = await sesion.post("Profiler.takePreciseCoverage");
      let n = 0;
      for (const script of result) {
        if (!script.url.endsWith(archivo)) continue;
        for (const f of script.functions) if (f.functionName === funcion) n += f.ranges[0].count;
      }
      return n;
    },
    /**
     * Cuántas veces corrieron, sumadas, TODAS las funciones de los archivos
     * bajo alguna de las `carpetas` (URLs `file://`), desde la llamada
     * anterior. Es el trabajo de la app en memoria, contado: incluye las async
     * con cada vez que se retoman, que para el mismo camino da siempre lo mismo.
     */
    async contarEnLaApp(carpetas) {
      const { result } = await sesion.post("Profiler.takePreciseCoverage");
      let n = 0;
      for (const script of result) {
        if (!carpetas.some((c) => script.url.startsWith(c))) continue;
        for (const f of script.functions) n += f.ranges[0].count;
      }
      return n;
    },
    async cerrar() {
      await sesion.post("Profiler.stopPreciseCoverage");
      await sesion.post("Profiler.disable");
      sesion.disconnect();
    },
  };
}
