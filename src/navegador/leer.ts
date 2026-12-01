/**
 * Relevamiento del panel web con el agente de navegador, desde la terminal.
 *
 * Uso (con npm run mock corriendo):
 *   npm run navegador-leer                 -> releva y muestra el resultado
 *   npm run navegador-leer -- --visible    -> lo mismo, mostrando la ventana del navegador
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "dotenv";
import { RAIZ } from "../agente/agente.js";
import { leerPanel } from "./lector.js";

config({ path: join(RAIZ, ".env") });
const env = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined)) as Record<string, string>;
if (process.argv.includes("--visible")) env.NAVEGADOR_VISIBLE = "si";

async function main() {
  if (!env.OPENAI_API_KEY) throw new Error("Falta OPENAI_API_KEY en .env");
  console.log(`Relevando ${env.PANEL_WEB_URL ?? "http://localhost:4000"}/vendedores (${env.OPENAI_MODEL ?? "gpt-5-mini"}, navegador en modo lectura)…`);
  const r = await leerPanel(env);
  if (r.error) console.error(`⛔ ${r.error}`);
  const rel = r.relevamiento;
  if (rel) {
    console.log(`\n## Publicaciones (${rel.publicaciones.length})`);
    for (const p of rel.publicaciones) console.log(`- ${p.id} ${p.sku ?? "—"} · $${p.precio} · stock ${p.stock} · ${p.estado} · ${p.titulo}`);
    console.log(`\n## Preguntas sin responder (${rel.preguntas_sin_responder.length})`);
    for (const q of rel.preguntas_sin_responder) console.log(`- #${q.id} (${q.producto}): ${q.texto}`);
    console.log(`\n## Alertas (${rel.alertas.length})`);
    for (const a of rel.alertas) console.log(`- ⚠ ${a}`);
  }
  console.log(`\n## Navegador`);
  for (const e of r.eventos) console.log(`- ${e.tipo}: ${e.detalle}`);
  console.log(r.bloqueadas.length ? `\n🛡 Solicitudes bloqueadas: ${r.bloqueadas.join("; ")}` : "\n🛡 No intentó enviar nada.");

  const carpeta = join(RAIZ, "datos-locales", "navegador");
  mkdirSync(carpeta, { recursive: true });
  const archivo = join(carpeta, `relevamiento_${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.json`);
  writeFileSync(archivo, JSON.stringify(r, null, 2), "utf-8");
  console.log(`\n[guardado en ${archivo}]`);
}

main().catch((e) => { console.error("Error:", e instanceof Error ? e.message : e); process.exitCode = 1; });
