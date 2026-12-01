/**
 * EJECUTOR: el único código que llama a los métodos de escritura de los adaptadores,
 * y solo con propuestas aprobadas.
 *
 * 1. Verifica TODAS las acciones antes de ejecutar ninguna: el valor actual tiene que
 *    seguir siendo el "antes" de la propuesta (si alguien vendió o cambió el precio
 *    mientras tanto, se aborta todo) y la pregunta tiene que seguir sin responder.
 * 2. Ejecuta en orden. Si una falla a mitad de camino, las anteriores ya quedaron
 *    hechas (no hay "deshacer" en una API externa): el resultado lo dice acción por acción.
 */
import type { Adaptador } from "../adaptadores/tipos.js";
import type { Almacen } from "./almacen.js";
import type { Accion, Propuesta, Resultado } from "./tipos.js";

const mensaje = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function verificar(a: Accion, fuente: Adaptador): Promise<string | null> {
  if (a.tipo === "responder") {
    if (!fuente.obtenerPregunta || !fuente.responderPregunta) return `${fuente.id} no permite responder preguntas.`;
    const p = await fuente.obtenerPregunta(a.idPregunta);
    return p.estado === "pendiente" ? null : "La pregunta ya fue respondida.";
  }
  const puede = a.tipo === "precio" ? fuente.actualizarPrecio : fuente.actualizarStock;
  if (!fuente.obtenerProducto || !puede) return `${fuente.id} no permite cambiar ${a.tipo}.`;
  const actual = await fuente.obtenerProducto(a.idProducto);
  if (a.tipo === "stock" && actual.stockIlimitado) return "El producto dejó de controlar stock desde la propuesta (ahora es ilimitado).";
  const valor = a.tipo === "precio" ? actual.precio : actual.stock;
  return valor === a.antes ? null : `El ${a.tipo} cambió desde la propuesta (era ${a.antes}, ahora es ${valor}).`;
}

async function ejecutarUna(a: Accion, fuente: Adaptador): Promise<void> {
  if (a.tipo === "responder") return fuente.responderPregunta!(a.idPregunta, a.texto);
  if (a.tipo === "precio") return fuente.actualizarPrecio!(a.idProducto, a.despues);
  return fuente.actualizarStock!(a.idProducto, a.despues);
}

/** Ejecuta una propuesta que ya está en estado "aprobada" y la deja en "ejecutada" o "fallida". */
export async function ejecutarPropuesta(p: Propuesta, fuentes: Adaptador[], almacen: Almacen, actor: string): Promise<Resultado[]> {
  const buscar = (id: string) => fuentes.find((f) => f.id === id);

  // 1. Verificación previa de todas las acciones
  const problemas = await Promise.all(p.acciones.map(async (a) => {
    const fuente = buscar(a.fuente);
    if (!fuente) return `La fuente ${a.fuente} no está conectada.`;
    try { return await verificar(a, fuente); } catch (e) { return `No se pudo verificar: ${mensaje(e)}`; }
  }));
  if (problemas.some(Boolean)) {
    const resultados = problemas.map((pr) => ({ ok: false, detalle: pr ?? "No se ejecutó porque otra acción de la propuesta no pasó la verificación." }));
    almacen.transicion(p.id, "aprobada", "fallida", actor, { resultados });
    return resultados;
  }

  // 2. Ejecución en orden
  const resultados: Resultado[] = [];
  for (const a of p.acciones) {
    try {
      await ejecutarUna(a, buscar(a.fuente)!);
      resultados.push({ ok: true, detalle: "Hecho." });
    } catch (e) {
      resultados.push({ ok: false, detalle: mensaje(e) });
    }
  }
  almacen.transicion(p.id, "aprobada", resultados.every((r) => r.ok) ? "ejecutada" : "fallida", actor, { resultados });
  return resultados;
}
