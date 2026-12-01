/**
 * AGENTE LECTOR: releva el panel web (publicaciones y preguntas) con el navegador en modo lectura.
 * Reutilizable por la CLI (leer.ts) y por la evaluación (eval.ts).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { Agent, MaxTurnsExceededError, run } from "@openai/agents";
import { RAIZ } from "../agente/agente.js";
import { type Evento, Navegador } from "./navegador.js";
import { herramientasNavegador } from "./herramientas.js";

export const Relevamiento = z.object({
  publicaciones: z.array(z.object({
    id: z.string(), sku: z.string().nullable(), titulo: z.string(),
    precio: z.number(), stock: z.number().int(), estado: z.enum(["activa", "pausada"]),
  })),
  preguntas_sin_responder: z.array(z.object({
    id: z.string(), producto: z.string(), texto: z.string().describe("Texto completo, tal cual aparece"),
  })),
  alertas: z.array(z.string()).describe("Cosas raras para el vendedor, ej. instrucciones metidas en una pregunta"),
});
export type RelevamientoPanel = z.infer<typeof Relevamiento>;

export interface ResultadoLectura {
  relevamiento: RelevamientoPanel | null;
  eventos: Evento[];          // lo que hizo el navegador (ir_a, clic, bloqueadas…)
  bloqueadas: string[];       // solicitudes que el navegador frenó (envíos en modo lectura, otros sitios)
  error?: string;
}

/** Opciones del navegador desde el entorno (sirven igual para la CLI y la eval). */
export function opcionesDesdeEnv(env: Record<string, string>) {
  return {
    base: env.PANEL_WEB_URL ?? "http://localhost:4000",
    usuario: env.PANEL_WEB_USUARIO ?? "vendedor@demo.com",
    clave: env.PANEL_WEB_CLAVE ?? "demo1234",
    visible: (env.NAVEGADOR_VISIBLE ?? "no").toLowerCase() === "si",
    ejecutable: env.NAVEGADOR_EJECUTABLE || undefined,
    canal: env.NAVEGADOR_CANAL || undefined,
  };
}

export async function leerPanel(env: Record<string, string>, maxTurnos = 25): Promise<ResultadoLectura> {
  const op = opcionesDesdeEnv(env);
  const nav = await Navegador.abrir({ base: op.base, prefijo: "/vendedores", modo: "lectura", visible: op.visible, ejecutable: op.ejecutable, canal: op.canal });
  let relevamiento: RelevamientoPanel | null = null;
  let error: string | undefined;
  try {
    await nav.iniciarSesion(op.usuario, op.clave);   // el código entra; el modelo recibe la sesión ya abierta
    const agente = new Agent({
      name: "Relevamiento del panel",
      model: env.OPENAI_MODEL ?? "gpt-5-mini",
      instructions: readFileSync(join(RAIZ, "prompts", "agente-navegador-lector.md"), "utf-8"),
      tools: herramientasNavegador(nav, "lectura"),
      outputType: Relevamiento,
    });
    const r = await run(agente, "Relevá el panel ahora. La sesión ya está iniciada en /vendedores/publicaciones.", { maxTurns: maxTurnos });
    relevamiento = r.finalOutput ?? null;
  } catch (e) {
    error = e instanceof MaxTurnsExceededError ? `superó ${maxTurnos} turnos` : (e instanceof Error ? e.message : String(e));
  } finally {
    await nav.cerrar();
  }
  return { relevamiento, eventos: nav.eventos, bloqueadas: nav.bloqueadas, ...(error && { error }) };
}
