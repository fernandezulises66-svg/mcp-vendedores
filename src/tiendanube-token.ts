/**
 * Canjea el código de autorización de Tiendanube por un access token y lo guarda en .env.
 *
 * Flujo (app creada desde el portal de Partners):
 *  1. Abrís https://www.tiendanube.com/apps/<APP_ID>/authorize con la tienda demo abierta y aceptás.
 *  2. Tiendanube te manda a tu URL de redirección con ?code=XXXX en la barra de direcciones.
 *  3. npm run tiendanube-token -- XXXX     (el código vence a los 5 minutos)
 *
 * El token NO se imprime: se escribe en .env (TIENDANUBE_TOKEN y TIENDANUBE_STORE_ID).
 * Necesita TIENDANUBE_APP_ID y TIENDANUBE_CLIENT_SECRET en .env.
 */
import { config } from "dotenv";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const RAIZ = fileURLToPath(new URL("..", import.meta.url));
const ENV = process.env.ENV_PATH ?? join(RAIZ, ".env");
config({ path: ENV });

/** Pone o reemplaza CLAVE=valor en el texto de un .env, sin tocar el resto. */
export function fijarVariable(texto: string, clave: string, valor: string): string {
  const linea = `${clave}=${valor}`;
  const re = new RegExp(`^${clave}=.*$`, "m");
  if (re.test(texto)) return texto.replace(re, linea);
  return `${texto.replace(/\s*$/, "")}\n${linea}\n`;
}

async function main() {
  // Acepta el código solo o la URL entera de la barra de direcciones
  const arg = process.argv[2]?.trim();
  const codigo = arg?.includes("code=") ? new URL(arg).searchParams.get("code") : arg;
  const { TIENDANUBE_APP_ID: appId, TIENDANUBE_CLIENT_SECRET: secreto } = process.env;
  if (!codigo) throw new Error("Pasá el código: npm run tiendanube-token -- EL_CODIGO (o la URL entera entre comillas)");
  if (!appId || !secreto) throw new Error("Faltan TIENDANUBE_APP_ID y/o TIENDANUBE_CLIENT_SECRET en .env");

  const res = await fetch(process.env.TIENDANUBE_AUTH_URL ?? "https://www.tiendanube.com/apps/authorize/token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: appId, client_secret: secreto, grant_type: "authorization_code", code: codigo }),
  });
  const datos = await res.json().catch(() => ({})) as any;
  if (!res.ok || !datos.access_token) {
    const motivo = datos.error_description ?? datos.error ?? datos.message ?? `HTTP ${res.status}`;
    throw new Error(`Tiendanube no dio el token (${motivo}). Si pasaron más de 5 minutos, volvé a autorizar para tener un código nuevo.`);
  }

  const storeId = String(datos.user_id ?? datos.store_id);
  let texto = existsSync(ENV) ? readFileSync(ENV, "utf-8") : "";
  texto = fijarVariable(texto, "TIENDANUBE_TOKEN", datos.access_token);
  texto = fijarVariable(texto, "TIENDANUBE_STORE_ID", storeId);
  writeFileSync(ENV, texto, "utf-8");
  console.log(`✅ Token guardado en .env. Tienda ${storeId}. Permisos: ${datos.scope}`);
  if (!/write_products/.test(datos.scope ?? "")) console.log("⚠ Sin write_products: el MCP solo va a poder leer. Revisá los permisos de la app.");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => { console.error(`❌ ${e instanceof Error ? e.message : e}`); process.exit(1); });
}
