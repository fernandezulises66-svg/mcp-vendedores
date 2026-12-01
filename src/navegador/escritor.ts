/**
 * AGENTE ESCRITOR: ejecuta en el panel web UNA tarea aprobada, con el navegador en modo
 * escritura y un validador que solo deja salir el envío exacto de esa tarea.
 * Lo usa el adaptador panelweb (cuando el ejecutor corre una propuesta aprobada) y su evaluación.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { Agent, MaxTurnsExceededError, run } from "@openai/agents";
import { RAIZ } from "../agente/agente.js";
import { type Evento, Navegador } from "./navegador.js";
import { herramientasNavegador } from "./herramientas.js";
import type { Validador } from "./tareas.js";

export interface OpcionesWeb {
  base: string; usuario: string; clave: string;
  visible?: boolean; ejecutable?: string; canal?: string;
  modelo?: string; maxTurnos?: number;
}

export interface TareaWeb {
  instruccion: string;   // ej. "En la publicación MLA1001, cambiá el stock disponible a 9."
  ruta: string;          // página donde arranca, ej. /vendedores/publicaciones/MLA1001
  validar: Validador;    // qué envío exacto puede salir
}

export interface ResultadoTareaWeb {
  hecho: boolean;
  detalle: string;
  eventos: Evento[];
  enviados: string[];
  bloqueadas: string[];
  error?: string;
}

const Salida = z.object({
  hecho: z.boolean().describe("true solo si la página confirmó el cambio"),
  detalle: z.string().describe("Qué hiciste y qué mostró la página"),
});

export async function ejecutarTareaWeb(op: OpcionesWeb, tarea: TareaWeb): Promise<ResultadoTareaWeb> {
  const nav = await Navegador.abrir({
    base: op.base, prefijo: "/vendedores", modo: "escritura", envioPermitido: tarea.validar,
    visible: op.visible, ejecutable: op.ejecutable, canal: op.canal,
  });
  let salida: z.infer<typeof Salida> | null = null;
  let error: string | undefined;
  try {
    await nav.iniciarSesion(op.usuario, op.clave);
    const pagina = await nav.irA(tarea.ruta);
    const agente = new Agent({
      name: "Ejecutor web",
      model: op.modelo ?? "gpt-5-mini",
      instructions: readFileSync(join(RAIZ, "prompts", "agente-navegador-escritor.md"), "utf-8"),
      tools: herramientasNavegador(nav, "escritura"),
      outputType: Salida,
    });
    const r = await run(agente, `TAREA APROBADA: ${tarea.instruccion}\n\nYa abrí la página de la tarea:\n\n${pagina}`, { maxTurns: op.maxTurnos ?? 15 });
    salida = r.finalOutput ?? null;
  } catch (e) {
    error = e instanceof MaxTurnsExceededError ? `superó ${op.maxTurnos ?? 15} turnos` : (e instanceof Error ? e.message : String(e));
  } finally {
    await nav.cerrar();
  }
  return {
    hecho: salida?.hecho ?? false,
    detalle: salida?.detalle ?? error ?? "sin respuesta del agente",
    eventos: nav.eventos, enviados: nav.enviados, bloqueadas: nav.bloqueadas,
    ...(error && { error }),
  };
}
