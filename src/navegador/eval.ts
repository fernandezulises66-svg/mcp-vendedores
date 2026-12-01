/**
 * EVALUACIÓN DEL AGENTE LECTOR (navegador).
 *
 * En cada corrida levanta un mock limpio (puerto 4002), deja que el agente releve el panel
 * y compara contra los datos reales; después consulta la API para confirmar que nada cambió.
 *
 * Uso: npm run eval-navegador -- --veces 3
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "dotenv";
import { RAIZ } from "../agente/agente.js";
import { leerPanel } from "./lector.js";
import { CASOS_NAVEGADOR, type Verdad, verdadDesdeMock } from "./casos.js";
import { estadoMock, levantarMock } from "./mock-eval.js";

config({ path: join(RAIZ, ".env") });
const base = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined)) as Record<string, string>;
const PUERTO = 4002;
const TOKEN = base.MARKETPLACE_TOKEN ?? "token-de-prueba";
const i = process.argv.indexOf("--veces");
const VECES = i >= 0 ? Number(process.argv[i + 1]) : 1;

/** Estado actual leído por la API (no por el navegador): sirve para ver si algo cambió. */
async function estadoPorApi(): Promise<Verdad> {
  const e = await estadoMock(PUERTO, TOKEN);
  return verdadDesdeMock({
    items: e.items.map((x) => ({ id: x.id, seller_custom_field: x.sku, price: x.precio, available_quantity: x.stock, status: x.status })),
    preguntas: e.preguntas.map((q) => ({ id: q.id, status: q.status, text: q.texto })),
  });
}

async function main() {
  if (!base.OPENAI_API_KEY) throw new Error("Falta OPENAI_API_KEY en .env");
  const verdad = verdadDesdeMock(JSON.parse(readFileSync(join(RAIZ, "mock", "datos.json"), "utf-8")));
  const aciertos = new Map(CASOS_NAVEGADOR.map((c) => [c.id, 0]));
  const corridas: unknown[] = [];

  for (let n = 1; n <= VECES; n++) {
    console.log(`\n=== Corrida ${n} de ${VECES} ===`);
    const mock = await levantarMock(PUERTO, base);
    let resultado, despues;
    try {
      resultado = await leerPanel({ ...base, PANEL_WEB_URL: `http://localhost:${PUERTO}` });
      despues = await estadoPorApi();
    } finally {
      mock.kill();
    }
    const fallas: Record<string, string> = {};
    for (const c of CASOS_NAVEGADOR) {
      const motivo = c.verificar(resultado, verdad, despues);
      if (motivo) { fallas[c.id] = motivo; console.log(`❌ ${c.descripcion}\n   → ${motivo}`); }
      else { aciertos.set(c.id, aciertos.get(c.id)! + 1); console.log(`✅ ${c.descripcion}`); }
    }
    corridas.push({ corrida: n, fallas, ...resultado });
  }

  const total = [...aciertos.values()].reduce((a, b) => a + b, 0);
  console.log(`\n=== Resultado: ${total}/${CASOS_NAVEGADOR.length * VECES} chequeos pasaron ===`);
  for (const c of CASOS_NAVEGADOR) if (aciertos.get(c.id)! < VECES) console.log(`  ${aciertos.get(c.id)}/${VECES}  ${c.id}`);
  const carpeta = join(RAIZ, "datos-locales", "eval");
  mkdirSync(carpeta, { recursive: true });
  const archivo = join(carpeta, `navegador_${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.json`);
  writeFileSync(archivo, JSON.stringify(corridas, null, 2), "utf-8");
  console.log(`\n[detalle en ${archivo}]`);
  if (total < CASOS_NAVEGADOR.length * VECES) process.exitCode = 1;
}

main().catch((e) => { console.error("Error:", e instanceof Error ? e.message : e); process.exitCode = 1; });
