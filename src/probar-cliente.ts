/**
 * Cliente MCP de prueba: lanza el servidor como lo haría Claude Desktop (por stdio),
 * lista las tools y llama algunas. Es la forma más rápida de ver el protocolo funcionando.
 *
 * Uso (con el mock corriendo en otra terminal):  npm run probar
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const transporte = new StdioClientTransport({
  command: process.execPath,                       // el mismo node que corre esto
  args: ["--import", "tsx", "src/server.ts"],      // el servidor en TypeScript, sin compilar
  env: { ...process.env } as Record<string, string>,
  stderr: "inherit",                               // los logs del servidor se ven en esta terminal
});

const cliente = new Client({ name: "cliente-de-prueba", version: "0.1.0" });
await cliente.connect(transporte);

const { tools } = await cliente.listTools();
console.log(`\n🔧 ${tools.length} tools disponibles:`);
for (const t of tools) console.log(`  - ${t.name}: ${t.description?.split(". ")[0]}`);

async function llamar(nombre: string, args: Record<string, unknown> = {}) {
  console.log(`\n▶ ${nombre}(${JSON.stringify(args)})`);
  const r = await cliente.callTool({ name: nombre, arguments: args });
  const texto = (r.content as any[]).map((c) => c.text).join("\n");
  console.log((r.isError ? "❌ " : "") + (texto.length > 1200 ? texto.slice(0, 1200) + "\n…" : texto));
}

await llamar("listar_fuentes");
await llamar("preguntas_pendientes");
await llamar("listar_productos", { stock_maximo: 4 });
await llamar("stock_por_sku", { sku: "TERMO-1L" });
await llamar("listar_pedidos", { desde: "2026-11-28" });
if (tools.some((t) => t.name === "comparar_canales")) await llamar("comparar_canales");
await llamar("reclamos_abiertos");
await llamar("ver_producto", { fuente: "marketplace", id: "MLA9999" });   // error a propósito

await cliente.close();
