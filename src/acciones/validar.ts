/**
 * VALIDACIONES EN CÓDIGO (no en el prompt): se aplican al proponer y otra vez al aprobar,
 * porque en el panel la persona puede editar la respuesta.
 */
import type { Accion } from "./tipos.js";

export const MAX_RESPUESTA = 2000;
export const UMBRAL_CAMBIO_PRECIO = 0.3;   // más de 30% de diferencia: se marca en el panel

// Los marketplaces no permiten pasar datos de contacto en las respuestas, y es la trampa más común
const CONTACTO: [RegExp, string][] = [
  [/\b[\w.+-]+@[\w-]+\.[\w.]+\b/i, "un email"],
  [/(\+?\d[\d\s().-]{7,}\d)/, "un número de teléfono"],
  [/\b(whats\s?app|wpp|wsp|telegram|instagram|facebook)\b/i, "una red de mensajería o social"],
  [/(https?:\/\/|www\.)\S+/i, "un link"],
];

export class ErrorValidacion extends Error {}

export function validarRespuesta(texto: string): string {
  const limpio = texto.trim();
  if (!limpio) throw new ErrorValidacion("La respuesta está vacía.");
  if (limpio.length > MAX_RESPUESTA) throw new ErrorValidacion(`La respuesta supera los ${MAX_RESPUESTA} caracteres.`);
  for (const [patron, que] of CONTACTO) {
    if (patron.test(limpio)) throw new ErrorValidacion(`La respuesta incluye ${que}: no se permiten datos de contacto ni links.`);
  }
  return limpio;
}

export function validarPrecio(precio: number): void {
  if (!Number.isFinite(precio) || precio <= 0) throw new ErrorValidacion("El precio tiene que ser un número mayor a 0.");
}

export function validarStock(stock: number): void {
  if (!Number.isInteger(stock) || stock < 0) throw new ErrorValidacion("El stock tiene que ser un entero mayor o igual a 0.");
}

/** Avisos para el humano: no bloquean, pero aparecen destacados en el panel. */
export function avisosDe(acciones: Accion[]): string[] {
  const avisos: string[] = [];
  for (const a of acciones) {
    // Se compara el mismo porcentaje redondeado que muestra el panel, para que número y aviso coincidan
    const pct = a.tipo === "precio" && a.antes > 0 ? Math.round(((a.despues - a.antes) / a.antes) * 100) : 0;
    if (a.tipo === "precio" && Math.abs(pct) >= UMBRAL_CAMBIO_PRECIO * 100) {
      avisos.push(`Cambio de precio grande en ${a.sku ?? a.idProducto} (${a.fuente}): ${pct > 0 ? "+" : ""}${pct}%.`);
    }
    if (a.tipo === "stock" && a.despues === 0) avisos.push(`${a.sku ?? a.idProducto} queda sin stock en ${a.fuente} (la publicación se pausa).`);
    if (a.tipo === "stock" && a.antes === 0 && a.despues > 0) avisos.push(`${a.sku ?? a.idProducto} se reactiva en ${a.fuente} con stock ${a.despues}.`);
  }
  return avisos;
}
