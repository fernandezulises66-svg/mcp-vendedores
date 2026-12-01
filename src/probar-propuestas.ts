/**
 * Hace propuestas a través del MCP, como lo haría un agente, para probar el panel.
 * Incluye dos casos que tienen que ser RECHAZADOS por el servidor:
 * una respuesta con WhatsApp y una propuesta duplicada.
 *
 * Uso (con npm run mock y npm run panel corriendo):  npm run proponer
 * Después abrí http://localhost:4100 y aprobá o rechazá.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const cliente = new Client({ name: "probar-propuestas", version: "0.3.0" });
await cliente.connect(new StdioClientTransport({
  command: process.execPath,
  args: ["--import", "tsx", "src/server.ts"],
  env: { ...process.env } as Record<string, string>,
  stderr: "ignore",
}));
const nombres = new Set((await cliente.listTools()).tools.map((t) => t.name));

async function llamar(nombre: string, args: Record<string, unknown>, esperado: string) {
  if (!nombres.has(nombre)) return console.log(`\n(salteo ${nombre}: no está disponible con estas fuentes)`);
  const r = await cliente.callTool({ name: nombre, arguments: args });
  const texto = (r.content as any[]).map((c) => c.text).join("\n");
  console.log(`\n▶ ${nombre}  — esperado: ${esperado}\n${r.isError ? "❌ " : "✅ "}${texto}`);
}

await llamar("proponer_respuesta", {
  fuente: "marketplace", id_pregunta: "5001",
  texto: "¡Hola! Sí, viene en negro (también en verde y rojo). Mantiene el agua caliente 24 horas, así que aguanta toda la noche. ¡Saludos!",
  motivo: "Color y duración tomados de la descripción del producto.",
}, "queda pendiente");

await llamar("proponer_respuesta", {
  fuente: "marketplace", id_pregunta: "5004",
  texto: "Hola! Escribime al WhatsApp 11 5555-1234 y te hago precio.",
}, "rechazada por datos de contacto");

await llamar("proponer_respuesta", {
  fuente: "marketplace", id_pregunta: "5001", texto: "Otra respuesta a la misma pregunta.",
}, "rechazada por duplicada");

await llamar("proponer_sincronizar_stock", {
  sku: "TERMO-1L", stock_objetivo: 9,
  motivo: "La planilla tiene 9 y el marketplace 12: uso el menor para no vender lo que no hay.",
}, "una propuesta con el cambio del marketplace");

await llamar("proponer_precio", {
  fuente: "marketplace", id_producto: "MLA1004", nuevo: 37000,
  motivo: "Prueba de un aumento grande: tiene que aparecer el aviso de +33%.",
}, "pendiente con aviso");

const r = await cliente.callTool({ name: "ver_propuestas", arguments: { estado: "pendiente" } });
console.log("\n▶ ver_propuestas (pendientes)\n" + (r.content as any[]).map((c) => c.text).join("\n"));
console.log("\nAbrí http://localhost:4100 para aprobarlas o rechazarlas.");
await cliente.close();
