/**
 * CONFLICTOS ENTRE UNA PROPUESTA NUEVA Y LAS PENDIENTES (lógica pura, testeada).
 *
 * Una propuesta pendiente bloquea otra sobre lo mismo, para que el vendedor no apruebe
 * dos cambios contradictorios. Pero una pendiente puede quedar DESACTUALIZADA: por ejemplo,
 * una sincronización de stock creada antes de sumar Tiendanube no incluye ese canal.
 *
 * Para las propuestas "reemplazables" (sincronizar el stock de un SKU):
 *  - pendiente idéntica (mismos productos, mismos valores)   -> duplicada: no se crea nada
 *  - pendiente de stock del MISMO SKU pero distinta          -> se reemplaza por la nueva
 *  - pendiente que además toca otra cosa                     -> bloquea, como siempre
 */
import { type Accion, type Propuesta, claveAccion } from "./tipos.js";

export type Resolucion =
  | { tipo: "crear"; reemplaza: Propuesta[] }
  | { tipo: "duplicada"; propuesta: Propuesta }
  | { tipo: "bloqueada"; propuesta: Propuesta };

const firma = (a: Accion) => `${claveAccion(a)}=${a.tipo === "responder" ? a.texto : a.despues}`;
const mismoConjunto = (x: Accion[], y: Accion[]) => {
  const fx = new Set(x.map(firma)), fy = new Set(y.map(firma));
  return fx.size === fy.size && [...fx].every((f) => fy.has(f));
};

export function resolverConflictos(nuevas: Accion[], pendientes: Propuesta[], opciones: { reemplazable?: boolean } = {}): Resolucion {
  const claves = new Set(nuevas.map(claveAccion));
  const enConflicto = pendientes.filter((p) => p.estado === "pendiente" && p.acciones.some((a) => claves.has(claveAccion(a))));
  if (!enConflicto.length) return { tipo: "crear", reemplaza: [] };
  if (!opciones.reemplazable) return { tipo: "bloqueada", propuesta: enConflicto[0] };

  // Alcance de la nueva: stock de un único SKU
  const skus = new Set(nuevas.map((a) => (a.tipo === "stock" ? a.sku?.toUpperCase() : undefined)));
  const sku = skus.size === 1 ? [...skus][0] : undefined;
  const mismoAlcance = (p: Propuesta) => !!sku && p.acciones.every((a) => a.tipo === "stock" && a.sku?.toUpperCase() === sku);

  const reemplaza: Propuesta[] = [];
  for (const p of enConflicto) {
    if (!mismoAlcance(p)) return { tipo: "bloqueada", propuesta: p };
    if (mismoConjunto(p.acciones, nuevas)) return { tipo: "duplicada", propuesta: p };
    reemplaza.push(p);
  }
  return { tipo: "crear", reemplaza };
}
