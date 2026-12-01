/**
 * API de marketplace SIMULADA, con la forma de la API de Mercado Libre.
 *
 * Sirve para desarrollar y testear sin cuenta ni permisos: el adaptador habla con
 * esta API igual que hablaría con la real. Cuando haya acceso a Mercado Libre,
 * se cambia la URL base y el token; el resto del código no se toca.
 *
 * Los datos viven en memoria: cada vez que arranca, vuelve al estado de datos.json.
 *
 * También sirve un PANEL WEB de vendedor (http://localhost:4000/vendedores) sobre los mismos
 * datos: es el "sitio sin API" que opera el agente de navegador.
 *
 * Uso: npm run mock   (escucha en http://localhost:4000)
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { manejarPanelWeb } from "./panel-web.js";

const PUERTO = Number(process.env.MOCK_PORT ?? 4000);
const TOKEN = process.env.MARKETPLACE_TOKEN ?? "token-de-prueba";
const datos = JSON.parse(readFileSync(new URL("./datos.json", import.meta.url), "utf-8"));

type Item = (typeof datos.items)[number];

function json(res: ServerResponse, status: number, cuerpo: unknown) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(cuerpo));
}

function error(res: ServerResponse, status: number, mensaje: string, codigo: string) {
  json(res, status, { message: mensaje, error: codigo, status, cause: [] });
}

async function leerCuerpo(req: IncomingMessage): Promise<any> {
  let texto = "";
  for await (const parte of req) texto += parte;
  try { return texto ? JSON.parse(texto) : {}; } catch { return null; }
}

function paginar<T>(lista: T[], url: URL) {
  const offset = Number(url.searchParams.get("offset") ?? 0);
  const limit = Math.min(Number(url.searchParams.get("limit") ?? 50), 50);
  return { pagina: lista.slice(offset, offset + limit), paging: { total: lista.length, offset, limit } };
}

function itemPublico(i: Item) {
  const { description, ...resto } = i;
  return resto;
}

const servidor = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://localhost:${PUERTO}`);
  const metodo = req.method ?? "GET";
  const ruta = url.pathname;
  console.log(`${metodo} ${ruta}${url.search}`);

  // Panel web (login con cookie, no con token)
  if (await manejarPanelWeb(req, res, url, datos)) return;

  // Igual que la API real: sin token válido, 401
  if (req.headers.authorization !== `Bearer ${TOKEN}`) {
    return error(res, 401, "invalid access token", "unauthorized");
  }

  // GET /users/me
  if (metodo === "GET" && ruta === "/users/me") return json(res, 200, datos.vendedor);

  // GET /users/:id/items/search?status=active
  let m = ruta.match(/^\/users\/(\d+)\/items\/search$/);
  if (metodo === "GET" && m) {
    const estado = url.searchParams.get("status");
    const ids = datos.items.filter((i: Item) => !estado || i.status === estado).map((i: Item) => i.id);
    const { pagina, paging } = paginar(ids, url);
    return json(res, 200, { seller_id: m[1], results: pagina, paging });
  }

  // GET /items?ids=MLA1,MLA2  (multiget, como la API real)
  if (metodo === "GET" && ruta === "/items") {
    const ids = (url.searchParams.get("ids") ?? "").split(",").filter(Boolean);
    return json(res, 200, ids.map((id) => {
      const it = datos.items.find((i: Item) => i.id === id);
      return it ? { code: 200, body: itemPublico(it) } : { code: 404, body: { message: `Item ${id} not found` } };
    }));
  }

  // GET /items/:id/description  y  GET/PUT /items/:id
  m = ruta.match(/^\/items\/(MLA\d+)(\/description)?$/);
  if (m) {
    const it = datos.items.find((i: Item) => i.id === m![1]);
    if (!it) return error(res, 404, `Item ${m[1]} not found`, "not_found");
    if (metodo === "GET" && m[2]) return json(res, 200, { plain_text: it.description });
    if (metodo === "GET") return json(res, 200, itemPublico(it));
    if (metodo === "PUT" && !m[2]) {
      const cambios = await leerCuerpo(req);
      if (!cambios) return error(res, 400, "invalid json", "bad_request");
      if (cambios.price !== undefined) it.price = Number(cambios.price);
      if (cambios.available_quantity !== undefined) {
        it.available_quantity = Number(cambios.available_quantity);
        it.status = it.available_quantity > 0 ? "active" : "paused";
      }
      return json(res, 200, itemPublico(it));
    }
  }

  // GET /questions/search?seller_id=...&status=UNANSWERED
  if (metodo === "GET" && ruta === "/questions/search") {
    const estado = url.searchParams.get("status");
    const lista = datos.preguntas.filter((q: any) => !estado || q.status === estado);
    const { pagina, paging } = paginar(lista, url);
    return json(res, 200, { total: paging.total, limit: paging.limit, questions: pagina });
  }

  // POST /answers  { question_id, text }
  if (metodo === "POST" && ruta === "/answers") {
    const cuerpo = await leerCuerpo(req);
    const q = datos.preguntas.find((p: any) => p.id === Number(cuerpo?.question_id));
    if (!q) return error(res, 404, "question not found", "not_found");
    if (q.status !== "UNANSWERED") return error(res, 400, "question already answered", "bad_request");
    q.status = "ANSWERED";
    q.answer = { text: String(cuerpo.text ?? ""), date_created: new Date().toISOString() };
    return json(res, 200, q);
  }

  // GET /orders/search?seller=...&order.status=paid
  if (metodo === "GET" && ruta === "/orders/search") {
    const estado = url.searchParams.get("order.status");
    const desde = url.searchParams.get("order.date_created.from");
    const lista = datos.ordenes.filter((o: any) =>
      (!estado || o.status === estado) && (!desde || new Date(o.date_created) >= new Date(desde)));
    const { pagina, paging } = paginar(lista, url);
    return json(res, 200, { results: pagina, paging });
  }

  // GET /post-purchase/v1/claims/search?status=opened
  if (metodo === "GET" && ruta === "/post-purchase/v1/claims/search") {
    const estado = url.searchParams.get("status");
    const lista = datos.reclamos.filter((c: any) => !estado || c.status === estado);
    const { pagina, paging } = paginar(lista, url);
    return json(res, 200, { data: pagina, paging });
  }

  error(res, 404, `Resource ${ruta} not found`, "not_found");
});

servidor.listen(PUERTO, () => {
  console.log(`Marketplace simulado en http://localhost:${PUERTO} (token: ${TOKEN})`);
  console.log(`Panel web de vendedor en http://localhost:${PUERTO}/vendedores`);
});
