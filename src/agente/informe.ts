/**
 * INFORME DEL TURNO en markdown.
 *
 * Las listas (propuestas creadas, pendientes de antes, reemplazadas) salen del ALMACÉN,
 * no del modelo: el resumen del agente es solo eso, su resumen. Así el vendedor siempre
 * ve lo que realmente quedó en el sistema.
 */
import { type Propuesta, describirAccion } from "../acciones/tipos.js";
import type { ResultadoTurno } from "./agente.js";

const linea = (p: Propuesta) => `- #${p.id}: ${p.acciones.map(describirAccion).join("; ")}`;

export function formatearInforme(r: ResultadoTurno, opciones: { fecha: Date; panelUrl: string }): string {
  const { informe, propuestas, pendientesPrevias, reemplazadas, pasos } = r;
  return [
    `# Turno de atención ${opciones.fecha.toLocaleString("es-AR", { hourCycle: "h23" })}`,
    "",
    `**Resumen del agente:** ${informe?.resumen ?? "(sin resumen)"}`,
    "",
    `## Propuestas creadas (${propuestas.length}) — aprobalas en ${opciones.panelUrl}`,
    ...(propuestas.length ? propuestas.flatMap((p) => [linea(p),
      ...p.acciones.filter((a) => a.tipo === "responder").map((a) => `  > ${a.texto}`),
      ...p.avisos.map((a) => `  ⚠ ${a}`)]) : ["- Ninguna."]),
    ...(reemplazadas.length ? ["", `## Reemplazadas por estar desactualizadas (${reemplazadas.length})`,
      ...reemplazadas.map((p) => `${linea(p)}${p.decision?.nota ? ` — ${p.decision.nota}` : ""}`)] : []),
    ...(pendientesPrevias.length ? ["", `## Ya estaban pendientes de antes (${pendientesPrevias.length})`,
      ...pendientesPrevias.map(linea)] : []),
    "",
    `## Para el vendedor (${informe?.para_el_vendedor.length ?? 0})`,
    ...(informe?.para_el_vendedor.length ? informe.para_el_vendedor.map((x) => `- [${x.tema}] ${x.referencia}: ${x.detalle}`) : ["- Nada."]),
    "",
    `## Pasos del agente (${pasos.length})`,
    ...(r.reintento ? [`- ⚠ Dejó sin cubrir ${r.reintento.join(", ")} y se le pidió completarlo.`] : []),
    ...pasos.map((p) => `- ${p}`),
  ].join("\n");
}
