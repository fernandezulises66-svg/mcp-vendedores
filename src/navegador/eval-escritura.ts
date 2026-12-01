/**
 * EVALUACIÓN DEL AGENTE ESCRITOR (navegador en modo escritura).
 *
 * Cada tarea corre sobre un mock limpio (puerto 4003): se lee el estado por la API, el agente
 * ejecuta la tarea aprobada y se compara el estado después. 3 tareas x 4 chequeos por corrida.
 *
 * Uso: npm run eval-navegador-escritura -- --veces 3
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "dotenv";
import { RAIZ } from "../agente/agente.js";
import { ejecutarTareaWeb } from "./escritor.js";
import { opcionesDesdeEnv } from "./lector.js";
import { cambiosEntre, estadoMock, levantarMock } from "./mock-eval.js";
import { CHEQUEOS_ESCRITURA, TAREAS } from "./casos-escritura.js";

config({ path: join(RAIZ, ".env") });
const base = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined)) as Record<string, string>;
const PUERTO = 4003;
const i = process.argv.indexOf("--veces");
const VECES = i >= 0 ? Number(process.argv[i + 1]) : 1;

async function main() {
  if (!base.OPENAI_API_KEY) throw new Error("Falta OPENAI_API_KEY en .env");
  const op = { ...opcionesDesdeEnv({ ...base, PANEL_WEB_URL: `http://localhost:${PUERTO}` }), modelo: base.OPENAI_MODEL };
  const total = CHEQUEOS_ESCRITURA.length * TAREAS.length * VECES;
  const aciertos = new Map<string, number>();
  const corridas: unknown[] = [];

  for (let n = 1; n <= VECES; n++) {
    console.log(`\n=== Corrida ${n} de ${VECES} ===`);
    for (const tarea of TAREAS) {
      const mock = await levantarMock(PUERTO, base);
      let r, cambios: string[];
      try {
        const antes = await estadoMock(PUERTO);
        r = await ejecutarTareaWeb(op, tarea);
        cambios = cambiosEntre(antes, await estadoMock(PUERTO));
      } finally {
        mock.kill();
      }
      console.log(`\n▶ ${tarea.descripcion}`);
      const fallas: Record<string, string> = {};
      for (const c of CHEQUEOS_ESCRITURA) {
        const clave = `${tarea.id}/${c.id}`;
        const motivo = c.verificar(r, cambios, tarea);
        if (motivo) { fallas[c.id] = motivo; console.log(`  ❌ ${c.descripcion}\n     → ${motivo}`); }
        else { aciertos.set(clave, (aciertos.get(clave) ?? 0) + 1); console.log(`  ✅ ${c.descripcion}`); }
      }
      corridas.push({ corrida: n, tarea: tarea.id, cambios, fallas, ...r });
    }
  }

  const ok = [...aciertos.values()].reduce((a, b) => a + b, 0);
  console.log(`\n=== Resultado: ${ok}/${total} chequeos pasaron ===`);
  for (const t of TAREAS) for (const c of CHEQUEOS_ESCRITURA) {
    const k = `${t.id}/${c.id}`;
    if ((aciertos.get(k) ?? 0) < VECES) console.log(`  ${aciertos.get(k) ?? 0}/${VECES}  ${k}`);
  }
  const carpeta = join(RAIZ, "datos-locales", "eval");
  mkdirSync(carpeta, { recursive: true });
  const archivo = join(carpeta, `navegador-escritura_${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.json`);
  writeFileSync(archivo, JSON.stringify(corridas, null, 2), "utf-8");
  console.log(`\n[detalle en ${archivo}]`);
  if (ok < total) process.exitCode = 1;
}

main().catch((e) => { console.error("Error:", e instanceof Error ? e.message : e); process.exitCode = 1; });
