/**
 * PASO 4 - Un turno del agente de atención, desde la terminal.
 *
 * Uso (desde la carpeta del proyecto, con npm run mock corriendo, y npm run panel para aprobar):
 *   npm run agente               -> hace un turno de atención
 *   npm run agente -- --tools    -> solo muestra qué tools ve el agente (no llama al modelo)
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "dotenv";
import { rutaAlmacen } from "../registro.js";
import { RAIZ, TOOLS_PERMITIDAS, crearServidorMcp, ejecutarTurno } from "./agente.js";
import { formatearInforme } from "./informe.js";

config({ path: join(RAIZ, ".env") });
const env = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined)) as Record<string, string>;

async function main() {
  if (process.argv.includes("--tools")) {
    const servidor = crearServidorMcp(env);
    await servidor.connect();
    try {
      const todas = (await servidor.listTools()).map((t) => t.name);
      console.log("Tools del servidor MCP:", todas.join(", "));
      console.log("Tools que ve el agente:", todas.filter((n) => TOOLS_PERMITIDAS.includes(n)).join(", "));
      console.log("Ocultas al agente:     ", todas.filter((n) => !TOOLS_PERMITIDAS.includes(n)).join(", ") || "(ninguna)");
    } finally {
      await servidor.close();
    }
    return;
  }
  if (!env.OPENAI_API_KEY) throw new Error("Falta OPENAI_API_KEY en .env");

  console.log(`Turno de atención (${env.OPENAI_MODEL ?? "gpt-5-mini"})…`);
  const resultado = await ejecutarTurno(env, rutaAlmacen(), Number(env.AGENTE_MAX_TURNOS ?? 40));
  if (resultado.error) console.error(`⛔ ${resultado.error}. Muestro lo que quedó propuesto igual.`);
  const texto = formatearInforme(resultado, { fecha: new Date(), panelUrl: `http://localhost:${env.PANEL_PORT ?? 4100}` });
  console.log("\n" + texto);
  const carpeta = join(RAIZ, "datos-locales", "turnos");
  mkdirSync(carpeta, { recursive: true });
  const archivo = join(carpeta, `turno_${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.md`);
  writeFileSync(archivo, texto, "utf-8");
  console.log(`\n[guardado en ${archivo}]`);
}

main().catch((e) => {
  console.error("Error:", e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
