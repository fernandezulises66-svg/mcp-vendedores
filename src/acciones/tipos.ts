/**
 * PROPUESTAS DE ACCIÓN.
 *
 * El modelo nunca escribe directo en una fuente: crea una propuesta.
 * Una persona la aprueba o la rechaza en el panel, y recién ahí se ejecuta.
 *
 *   pendiente -> aprobada -> ejecutada | fallida
 *   pendiente -> rechazada
 *   pendiente -> vencida   (si nadie la revisa a tiempo: los datos ya pueden estar viejos)
 *   pendiente -> reemplazada (quedó desactualizada y una propuesta nueva ocupa su lugar)
 */
export type Accion =
  | { tipo: "responder"; fuente: string; idPregunta: string; texto: string; pregunta: string; producto: string }
  | { tipo: "precio"; fuente: string; idProducto: string; sku: string | null; titulo: string; antes: number; despues: number }
  | { tipo: "stock"; fuente: string; idProducto: string; sku: string | null; titulo: string; antes: number; despues: number };

export type EstadoPropuesta = "pendiente" | "aprobada" | "rechazada" | "ejecutada" | "fallida" | "vencida" | "reemplazada";

export interface Resultado {
  ok: boolean;
  detalle: string;
}

export interface Propuesta {
  id: number;
  creada: string;
  motivo: string;
  acciones: Accion[];
  avisos: string[];            // cosas que el humano debería mirar (ej. cambio de precio grande)
  estado: EstadoPropuesta;
  decision?: { por: string; fecha: string; nota?: string };
  resultados?: Resultado[];    // uno por acción, al ejecutar
}

/** Clave que identifica "sobre qué" actúa una acción, para no duplicar propuestas pendientes. */
export function claveAccion(a: Accion): string {
  return a.tipo === "responder" ? `responder:${a.fuente}:${a.idPregunta}` : `${a.tipo}:${a.fuente}:${a.idProducto.toUpperCase()}`;
}

export function describirAccion(a: Accion): string {
  if (a.tipo === "responder") return `Responder en ${a.fuente} la pregunta "${a.pregunta}"`;
  const campo = a.tipo === "precio" ? "Precio" : "Stock";
  return `${campo} de ${a.sku ?? a.idProducto} en ${a.fuente}: ${a.antes} -> ${a.despues}`;
}
