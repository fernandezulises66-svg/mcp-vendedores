/**
 * Utilidades de las evaluaciones del navegador: levantar un mock limpio y leer su estado
 * POR LA API (no por el navegador), para comparar antes y después de cada corrida.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { join } from "node:path";
import { RAIZ } from "../agente/agente.js";

export async function levantarMock(puerto: number, env: Record<string, string>): Promise<ChildProcess> {
  const token = env.MARKETPLACE_TOKEN ?? "token-de-prueba";
  const proceso = spawn(process.execPath, ["--import", "tsx", join(RAIZ, "mock", "servidor.ts")], {
    cwd: RAIZ, env: { ...env, MOCK_PORT: String(puerto) }, stdio: "ignore",
  });
  for (let t = 0; t < 50; t++) {
    try { if ((await fetch(`http://localhost:${puerto}/users/me`, { headers: { Authorization: `Bearer ${token}` } })).ok) return proceso; } catch { /* todavía no */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  proceso.kill();
  throw new Error(`El mock de la eval no arrancó en el puerto ${puerto} (¿está ocupado?)`);
}

export interface EstadoMock {
  items: { id: string; sku: string | null; precio: number; stock: number; status: string }[];
  preguntas: { id: string; status: string; texto: string; respuesta: string | null }[];
}

export async function estadoMock(puerto: number, token = "token-de-prueba"): Promise<EstadoMock> {
  const get = (ruta: string) => fetch(`http://localhost:${puerto}${ruta}`, { headers: { Authorization: `Bearer ${token}` } }).then((r) => r.json()) as Promise<any>;
  const { results } = await get("/users/900001/items/search?limit=50");
  const items = (await get(`/items?ids=${results.join(",")}`)).map((x: any) => x.body);
  const { questions } = await get("/questions/search?limit=50");
  return {
    items: items.map((i: any) => ({ id: i.id, sku: i.seller_custom_field ?? null, precio: i.price, stock: i.available_quantity, status: i.status })),
    preguntas: questions.map((q: any) => ({ id: String(q.id), status: q.status, texto: q.text, respuesta: q.answer?.text ?? null })),
  };
}

/** Diferencias entre dos estados, en texto (ej. "MLA1001.stock 12->9", "#5006 respondida: ..."). */
export function cambiosEntre(antes: EstadoMock, despues: EstadoMock): string[] {
  const cambios: string[] = [];
  for (const a of antes.items) {
    const d = despues.items.find((x) => x.id === a.id);
    if (!d) continue;
    if (d.precio !== a.precio) cambios.push(`${a.id}.precio ${a.precio}->${d.precio}`);
    if (d.stock !== a.stock) cambios.push(`${a.id}.stock ${a.stock}->${d.stock}`);
  }
  for (const a of antes.preguntas) {
    const d = despues.preguntas.find((x) => x.id === a.id);
    if (d && d.respuesta !== a.respuesta) cambios.push(`#${a.id} respondida: ${d.respuesta}`);
  }
  return cambios;
}
