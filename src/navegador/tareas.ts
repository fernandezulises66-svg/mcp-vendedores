/**
 * TAREAS APROBADAS -> QUÉ ENVÍO EXACTO PUEDE SALIR DEL NAVEGADOR (lógica pura, testeada).
 *
 * El agente de navegador ejecuta una sola tarea aprobada. Estos validadores dicen qué
 * formulario puede enviarse: la ruta exacta y los valores exactos. Cualquier otra cosa
 * (otra publicación, otro precio, otra respuesta, "Salir") se bloquea antes de salir.
 */
export type Validador = (metodo: string, ruta: string, datos: URLSearchParams) => string | null;

/** Mismo criterio que el panel: "41.000" -> 41000, "41000,50" -> 41000.5 */
export const numeroPanel = (s: string | null) => Number(String(s ?? "").trim().replace(/\./g, "").replace(",", "."));

const soloPost = (metodo: string, ruta: string, esperada: string) =>
  metodo !== "POST" ? `método ${metodo} no permitido` : ruta !== esperada ? `la tarea solo permite enviar ${esperada}` : null;

export function validadorStock(idProducto: string, stock: number, precioActual: number): Validador {
  return (metodo, ruta, d) =>
    soloPost(metodo, ruta, `/vendedores/publicaciones/${idProducto}`)
    ?? (numeroPanel(d.get("stock")) !== stock ? `el stock tiene que ser ${stock} (vino "${d.get("stock")}")` : null)
    ?? (numeroPanel(d.get("precio")) !== precioActual ? `el precio no se toca: tiene que seguir en ${precioActual} (vino "${d.get("precio")}")` : null);
}

export function validadorPrecio(idProducto: string, precio: number, stockActual: number): Validador {
  return (metodo, ruta, d) =>
    soloPost(metodo, ruta, `/vendedores/publicaciones/${idProducto}`)
    ?? (numeroPanel(d.get("precio")) !== precio ? `el precio tiene que ser ${precio} (vino "${d.get("precio")}")` : null)
    ?? (numeroPanel(d.get("stock")) !== stockActual ? `el stock no se toca: tiene que seguir en ${stockActual} (vino "${d.get("stock")}")` : null);
}

export function validadorRespuesta(idPregunta: string, texto: string): Validador {
  const limpio = (s: string | null) => String(s ?? "").replace(/\r\n/g, "\n").trim();
  return (metodo, ruta, d) =>
    soloPost(metodo, ruta, `/vendedores/preguntas/${idPregunta}`)
    ?? (limpio(d.get("respuesta")) !== limpio(texto) ? "la respuesta tiene que ser exactamente el texto aprobado" : null);
}
