/**
 * REGISTRO DE FUENTES: arma los adaptadores activos según la variable FUENTES.
 *
 * FUENTES=marketplace          -> solo el marketplace
 * FUENTES=marketplace,sheets   -> los dos (paso 2)
 * FUENTES=marketplace,sheets,tiendanube -> + la tienda real
 * FUENTES=panelweb,sheets      -> el canal sin API por navegador (en lugar de marketplace)
 */
import type { Capacidad } from "./modelo.js";
import type { Adaptador } from "./adaptadores/tipos.js";
import { AdaptadorMarketplace } from "./adaptadores/marketplace.js";
import { AdaptadorSheets, clienteGoogle } from "./adaptadores/sheets.js";
import { AdaptadorTiendanube } from "./adaptadores/tiendanube.js";
import { AdaptadorPanelWeb } from "./adaptadores/panelweb.js";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Raíz del proyecto (registro.ts está en src/ o dist/): las rutas relativas del .env se resuelven desde acá
const RAIZ = fileURLToPath(new URL("..", import.meta.url));

export function crearFuentes(): Adaptador[] {
  const pedidas = (process.env.FUENTES ?? "marketplace").split(",").map((s) => s.trim()).filter(Boolean);
  const fuentes: Adaptador[] = [];
  for (const id of pedidas) {
    if (id === "marketplace") {
      fuentes.push(new AdaptadorMarketplace(
        process.env.MARKETPLACE_URL ?? "http://localhost:4000",
        process.env.MARKETPLACE_TOKEN ?? "token-de-prueba",
      ));
    } else if (id === "sheets") {
      const planilla = process.env.SHEETS_ID;
      const credenciales = resolve(RAIZ, process.env.SHEETS_CREDENCIALES ?? "credenciales/service_account.json");
      // Falla suave: si falta configuración, avisamos y seguimos con las demás fuentes
      if (!planilla) { console.error("[registro] sheets: falta SHEETS_ID en .env, la ignoro."); continue; }
      if (!existsSync(credenciales)) { console.error(`[registro] sheets: no existe ${credenciales}, la ignoro.`); continue; }
      const escritura = (process.env.SHEETS_ESCRITURA ?? "si").toLowerCase() !== "no";
      fuentes.push(new AdaptadorSheets(clienteGoogle(planilla, credenciales, escritura)));
    } else if (id === "panelweb") {
      if (pedidas.includes("marketplace")) console.error("[registro] panelweb y marketplace leen el mismo canal en el mock: usá uno solo.");
      fuentes.push(new AdaptadorPanelWeb({
        base: process.env.PANEL_WEB_URL ?? "http://localhost:4000",
        usuario: process.env.PANEL_WEB_USUARIO ?? "vendedor@demo.com",
        clave: process.env.PANEL_WEB_CLAVE ?? "demo1234",
        ejecutable: process.env.NAVEGADOR_EJECUTABLE || undefined,
        canal: process.env.NAVEGADOR_CANAL || undefined,
        visible: (process.env.NAVEGADOR_VISIBLE ?? "no").toLowerCase() === "si",
        modelo: process.env.OPENAI_MODEL,
      }));
    } else if (id === "tiendanube") {
      const { TIENDANUBE_TOKEN: token, TIENDANUBE_STORE_ID: storeId, TIENDANUBE_USER_AGENT: userAgent } = process.env;
      const faltan = [!token && "TIENDANUBE_TOKEN", !storeId && "TIENDANUBE_STORE_ID", !userAgent && "TIENDANUBE_USER_AGENT"].filter(Boolean);
      if (faltan.length) { console.error(`[registro] tiendanube: falta ${faltan.join(", ")} en .env, la ignoro.`); continue; }
      fuentes.push(new AdaptadorTiendanube({
        token: token!, storeId: storeId!, userAgent: userAgent!,
        escritura: (process.env.TIENDANUBE_ESCRITURA ?? "si").toLowerCase() !== "no",
        baseUrl: process.env.TIENDANUBE_API_URL,
      }));
    } else {
      // stderr: en un servidor MCP por stdio, stdout es el canal del protocolo
      console.error(`[registro] Fuente desconocida "${id}", la ignoro.`);
    }
  }
  return fuentes;
}

export function conCapacidad(fuentes: Adaptador[], cap: Capacidad): Adaptador[] {
  return fuentes.filter((f) => f.capacidades.has(cap));
}

/** Dónde se guardan propuestas y auditoría (compartido entre el servidor MCP y el panel). */
export function rutaAlmacen(): string {
  return resolve(RAIZ, process.env.ALMACEN_PATH ?? "datos-locales/acciones.db");
}
