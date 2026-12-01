/**
 * EVALUACIÓN DEL AGENTE: corre turnos completos en un entorno limpio y verifica los casos.
 *
 * Cada corrida:
 *   1. levanta un marketplace simulado PROPIO en otro puerto (4001), con los datos originales;
 *   2. usa una base de propuestas temporal (no toca la de todos los días);
 *   3. ejecuta un turno del agente y chequea los casos de casos.ts.
 * La planilla se lee pero no se modifica (las propuestas no se aprueban en la eval).
 *
 * Uso (desde la carpeta del proyecto; no hace falta tener el mock ni el panel corriendo):
 *   npm run eval-agente                 -> 1 corrida
 *   npm run eval-agente -- --veces 3    -> 3 corridas (para ver si el resultado es estable)
 */
import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "dotenv";
import { RAIZ, ejecutarTurno } from "./agente.js";
import { CASOS } from "./casos.js";

config({ path: join(RAIZ, ".env") });
const base = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined)) as Record<string, string>;

const PUERTO_EVAL = 4001;
const TOKEN = base.MARKETPLACE_TOKEN ?? "token-de-prueba";
const i = process.argv.indexOf("--veces");
const VECES = i > 0 ? Math.max(1, Number(process.argv[i + 1]) || 1) : 1;

async function levantarMock() {
  const proceso = spawn(process.execPath, ["--import", "tsx", join(RAIZ, "mock", "servidor.ts")], {
    cwd: RAIZ, env: { ...base, MOCK_PORT: String(PUERTO_EVAL) }, stdio: "ignore",
  });
  for (let intento = 0; intento < 50; intento++) {
    try {
      const r = await fetch(`http://localhost:${PUERTO_EVAL}/users/me`, { headers: { Authorization: `Bearer ${TOKEN}` } });
      if (r.ok) return proceso;
    } catch { /* todavía no arrancó */ }
    await new Promise((ok) => setTimeout(ok, 200));
  }
  proceso.kill();
  throw new Error(`El mock de la eval no arrancó en el puerto ${PUERTO_EVAL} (¿está ocupado?)`);
}

async function main() {
  if (!base.OPENAI_API_KEY) throw new Error("Falta OPENAI_API_KEY en .env");
  const carpeta = join(RAIZ, "datos-locales", "eval");
  mkdirSync(carpeta, { recursive: true });
  const aciertos = new Map<string, number>(CASOS.map((c) => [c.id, 0]));
  const corridas: unknown[] = [];

  for (let n = 1; n <= VECES; n++) {
    console.log(`\n=== Corrida ${n} de ${VECES} ===`);
    const db = join(carpeta, `corrida-${n}.db`);
    for (const sufijo of ["", "-wal", "-shm"]) rmSync(db + sufijo, { force: true });
    const mock = await levantarMock();
    let resultado;
    try {
      resultado = await ejecutarTurno(
        // FUENTES fija: la eval mide al agente con los mismos datos siempre, aunque tu .env sume una tienda real
        { ...base, FUENTES: "marketplace,sheets", MARKETPLACE_URL: `http://localhost:${PUERTO_EVAL}`, ALMACEN_PATH: db },
        db, Number(base.AGENTE_MAX_TURNOS ?? 40));
    } finally {
      mock.kill();
    }
    const fallas: Record<string, string> = {};
    for (const c of CASOS) {
      const motivo = c.verificar(resultado);
      if (motivo) { fallas[c.id] = motivo; console.log(`❌ ${c.descripcion}\n   → ${motivo}`); }
      else { aciertos.set(c.id, aciertos.get(c.id)! + 1); console.log(`✅ ${c.descripcion}`); }
    }
    corridas.push({ corrida: n, fallas, ...resultado });
  }

  const total = [...aciertos.values()].reduce((a, b) => a + b, 0);
  console.log(`\n=== Resultado: ${total}/${CASOS.length * VECES} chequeos pasaron ===`);
  for (const c of CASOS) {
    const ok = aciertos.get(c.id)!;
    if (ok < VECES) console.log(`  ${ok}/${VECES}  ${c.id}`);
  }
  const archivo = join(carpeta, `resultado_${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.json`);
  writeFileSync(archivo, JSON.stringify(corridas, null, 2), "utf-8");
  console.log(`\n[detalle en ${archivo}]`);
  if (total < CASOS.length * VECES) process.exitCode = 1;
}

main().catch((e) => {
  console.error("Error:", e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
