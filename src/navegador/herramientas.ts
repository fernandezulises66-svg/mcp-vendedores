/**
 * Las tools que ve el modelo, sobre el Navegador controlado.
 * En modo lectura no existe "escribir": el modelo ni siquiera tiene cómo llenar un formulario
 * (y si hace clic en un botón de envío, el navegador lo bloquea igual).
 */
import { tool } from "@openai/agents";
import { z } from "zod";
import type { Modo, Navegador } from "./navegador.js";

export function herramientasNavegador(nav: Navegador, modo: Modo) {
  const base = [
    tool({
      name: "ir_a",
      description: "Abre una ruta del panel (ej. /vendedores/preguntas) y devuelve la página simplificada.",
      parameters: z.object({ ruta: z.string().describe("Ruta que empieza con /vendedores") }),
      execute: async ({ ruta }) => nav.irA(ruta),
    }),
    tool({
      name: "ver_pagina",
      description: "Devuelve la página actual simplificada, con los elementos numerados [n].",
      parameters: z.object({}),
      execute: async () => nav.vista(),
    }),
    tool({
      name: "hacer_clic",
      description: "Hace clic en el elemento [n] de la página actual y devuelve la página resultante.",
      parameters: z.object({ ref: z.number().int().describe("El número entre corchetes del elemento") }),
      execute: async ({ ref }) => nav.clic(ref),
    }),
  ];
  if (modo === "lectura") return base;
  return [...base, tool({
    name: "escribir",
    description: "Escribe un texto en el campo [n] de la página actual (reemplaza lo que tenga).",
    parameters: z.object({ ref: z.number().int(), texto: z.string() }),
    execute: async ({ ref, texto }) => nav.escribir(ref, texto),
  })];
}
