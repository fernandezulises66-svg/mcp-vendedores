/**
 * AGENTE DE ATENCIÓN: la lógica del turno, reutilizable por la CLI (turno.ts) y por las evals (eval.ts).
 *
 * - El agente es un cliente MCP más: lanza src/server.ts por stdio, igual que Claude Desktop.
 * - Mínimo privilegio: un filtro deja ver solo las tools de lectura, proponer_respuesta,
 *   proponer_sincronizar_stock y ver_propuestas. Cambiar precios no es tarea de este agente.
 * - Lo que el agente "hizo" se lee del ALMACÉN (la verdad del sistema), no de lo que el modelo dice.
 * - El código verifica la COBERTURA del turno: que haya llamado las tools obligatorias y que cada pregunta
 *   pendiente al empezar haya terminado propuesta o derivada. Si falta algo, le dice qué y le da UN reintento
 *   con la conversación anterior.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { z } from "zod";
import { Agent, MaxTurnsExceededError, MCPServerStdio, createMCPToolStaticFilter, run } from "@openai/agents";
import { Almacen } from "../acciones/almacen.js";
import type { Propuesta } from "../acciones/tipos.js";

export const RAIZ = fileURLToPath(new URL("../..", import.meta.url));

// Mínimo privilegio: lo único que este agente puede usar
export const TOOLS_PERMITIDAS = [
  "listar_fuentes", "listar_productos", "ver_producto", "stock_por_sku", "comparar_canales",
  "preguntas_pendientes", "listar_pedidos", "reclamos_abiertos",
  "proponer_respuesta", "proponer_sincronizar_stock", "ver_propuestas",
];

// Pasos que todo turno tiene que cubrir, aunque no haya nada que proponer
export const TOOLS_OBLIGATORIAS = ["preguntas_pendientes", "comparar_canales", "reclamos_abiertos"];

/**
 * Qué tools obligatorias no aparecen entre los pasos del turno (pasos = "nombre(args)").
 * Solo se exigen las que EXISTEN en esta sesión: si ninguna fuente tiene reclamos, el MCP no
 * registra reclamos_abiertos, y pedírsela al agente lo manda a buscar algo imposible.
 */
export function pasosFaltantes(pasos: string[], disponibles?: ReadonlySet<string>): string[] {
  const llamadas = new Set(pasos.map((p) => p.split("(")[0]));
  return TOOLS_OBLIGATORIAS.filter((t) => (!disponibles || disponibles.has(t)) && !llamadas.has(t));
}

/** Preguntas pendientes al empezar que no terminaron ni con respuesta propuesta (pendiente) ni derivadas al vendedor. */
export function preguntasSinResolver(ids: string[], pendientes: Propuesta[], informe: InformeTurno | null): string[] {
  const propuestas = new Set(pendientes.flatMap((p) => p.acciones.flatMap((a) => (a.tipo === "responder" ? [a.idPregunta] : []))));
  const derivadas = (informe?.para_el_vendedor ?? []).map((x) => `${x.referencia} ${x.detalle}`);
  return ids.filter((id) => !propuestas.has(id) && !derivadas.some((t) => new RegExp(`\\b${id}\\b`).test(t)));
}

// Lo que el modelo devuelve al final (salida estructurada)
export const Informe = z.object({
  resumen: z.string().describe("Dos o tres oraciones: qué se revisó y qué se decidió. Sin cantidades: el sistema lista las propuestas."),
  para_el_vendedor: z.array(z.object({
    tema: z.enum(["pregunta", "precio", "producto_faltante", "reclamo", "otro"]),
    referencia: z.string().describe("Id de pregunta, SKU o id de reclamo."),
    detalle: z.string().describe("Qué pasa y qué falta decidir o saber."),
  })),
});
export type InformeTurno = z.infer<typeof Informe>;

export interface ResultadoTurno {
  informe: InformeTurno | null;
  propuestas: Propuesta[];     // las creadas durante el turno, leídas del almacén
  pendientesPrevias: Propuesta[];  // creadas antes del turno y que siguen esperando aprobación
  reemplazadas: Propuesta[];   // pendientes viejas que este turno reemplazó por estar desactualizadas
  pasos: string[];             // tools que llamó el agente, en orden
  reintento?: string[];        // lo que dejó sin cubrir la primera vez (tools obligatorias o preguntas) y se le pidió completar
  error?: string;
}

const leer = (archivo: string) => readFileSync(join(RAIZ, "prompts", archivo), "utf-8");

export function crearServidorMcp(env: Record<string, string>) {
  return new MCPServerStdio({
    name: "vendedores",
    command: process.execPath,
    args: ["--import", "tsx", join(RAIZ, "src", "server.ts")],
    cwd: RAIZ,
    env,
    cacheToolsList: true,
    toolFilter: createMCPToolStaticFilter({ allowed: TOOLS_PERMITIDAS }),
  });
}

async function preguntasAlEmpezar(servidor: MCPServerStdio): Promise<string[]> {
  try {
    const contenido = await servidor.callTool("preguntas_pendientes", {});
    const texto = (contenido as any[]).find((c) => c.type === "text")?.text ?? "{}";
    return (JSON.parse(texto).preguntas ?? []).map((p: any) => String(p.id));
  } catch {
    return [];   // sin fuente de preguntas (o caída): no hay nada que exigir
  }
}

function pendientesAhora(rutaAlmacen: string): Propuesta[] {
  const almacen = new Almacen(rutaAlmacen);
  try { return almacen.listar({ estado: "pendiente", limite: 500 }); } finally { almacen.cerrar(); }
}

/**
 * Hace un turno completo. `env` va al servidor MCP: así las evals pueden apuntar a un
 * mock limpio y a una base de propuestas temporal sin tocar la de todos los días.
 */
export async function ejecutarTurno(env: Record<string, string>, rutaAlmacen: string, maxTurnos: number): Promise<ResultadoTurno> {
  const servidor = crearServidorMcp(env);
  await servidor.connect();
  const inicio = new Date().toISOString();
  let informe: InformeTurno | null = null;
  let pasos: string[] = [];
  let reintento: string[] | undefined;
  let error: string | undefined;
  try {
    const agente = new Agent({
      name: "Atención multicanal",
      model: env.OPENAI_MODEL ?? "gpt-5-mini",
      instructions: leer("agente-atencion.md") + "\n\n" + leer("tienda.md"),
      mcpServers: [servidor],
      outputType: Informe,
    });
    const llamadas = (r: { newItems: any[] }) => r.newItems
      .filter((i: any) => i.type === "tool_call_item")
      .map((i: any) => `${i.rawItem?.name ?? "?"}(${(i.rawItem?.arguments ?? "").slice(0, 90)})`);
    // Qué tools existen y qué preguntas había al empezar (lo consulta el código, no el modelo)
    const toolsDisponibles = new Set((await servidor.listTools()).map((t) => t.name));
    const idsPreguntas = await preguntasAlEmpezar(servidor);
    let r = await run(agente, "Hacé el turno de atención de ahora.", { maxTurns: maxTurnos });
    pasos = llamadas(r);
    // Guardarraíl: la cobertura del turno la garantiza el código, no solo el prompt
    const faltanPasos = pasosFaltantes(pasos, toolsDisponibles);
    const sinResolver = preguntasSinResolver(idsPreguntas, pendientesAhora(rutaAlmacen), r.finalOutput ?? null);
    if (faltanPasos.length || sinResolver.length) {
      reintento = [...faltanPasos, ...sinResolver.map((id) => `pregunta ${id}`)];
      const pedidos = [
        faltanPasos.length && `te salteaste pasos obligatorios (${faltanPasos.join(", ")}): llamalos`,
        sinResolver.length && `quedaron sin resolver las preguntas ${sinResolver.join(", ")}: para cada una proponé la respuesta o derivala al vendedor`,
      ].filter(Boolean);
      r = await run(agente, [...r.history, { role: "user", content:
        `Antes de cerrar el turno: ${pedidos.join("; ")}. Después devolvé el informe COMPLETO del turno (lo que ya tenías más lo nuevo).` }],
        { maxTurns: maxTurnos });
      pasos = [...pasos, ...llamadas(r)];
    }
    informe = r.finalOutput ?? null;
  } catch (e) {
    error = e instanceof MaxTurnsExceededError ? `superó ${maxTurnos} turnos` : (e instanceof Error ? e.message : String(e));
  } finally {
    await servidor.close();
  }
  const almacen = new Almacen(rutaAlmacen);
  const todas = almacen.listar({ limite: 500 }).reverse();
  almacen.cerrar();
  return {
    informe, pasos, ...(reintento && { reintento }), ...(error && { error }),
    propuestas: todas.filter((p) => p.creada >= inicio),
    pendientesPrevias: todas.filter((p) => p.creada < inicio && p.estado === "pendiente"),
    reemplazadas: todas.filter((p) => p.estado === "reemplazada" && (p.decision?.fecha ?? "") >= inicio),
  };
}
