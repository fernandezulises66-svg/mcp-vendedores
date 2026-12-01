/**
 * PANEL DE APROBACIÓN: el canal humano, separado del modelo.
 *
 * El servidor MCP crea propuestas; acá una persona las ve, puede editar la
 * respuesta, y aprueba o rechaza. Al aprobar, el ejecutor verifica y ejecuta.
 *
 * Seguridad básica de un panel local:
 *  - escucha solo en 127.0.0.1 (no es accesible desde otra máquina);
 *  - las acciones exigen un token que se genera al arrancar y va embebido en la página,
 *    y se rechazan pedidos con Origin de otro sitio (otra pestaña no puede aprobar por vos).
 *
 * Uso: npm run panel   ->  http://localhost:4100
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { config } from "dotenv";
import { Almacen } from "../acciones/almacen.js";
import { ejecutarPropuesta } from "../acciones/ejecutor.js";
import { ErrorValidacion, validarRespuesta } from "../acciones/validar.js";
import { crearFuentes, rutaAlmacen } from "../registro.js";
import { pagina } from "./pagina.js";

config({ path: fileURLToPath(new URL("../../.env", import.meta.url)) });

const PUERTO = Number(process.env.PANEL_PORT ?? 4100);
const TOKEN = randomBytes(24).toString("hex");
const ACTOR = process.env.PANEL_USUARIO ?? "vendedor";
const almacen = new Almacen(rutaAlmacen(), Number(process.env.VENCIMIENTO_HORAS ?? 48));
const fuentes = crearFuentes();

function json(res: ServerResponse, status: number, cuerpo: unknown) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(cuerpo));
}

async function leerCuerpo(req: IncomingMessage): Promise<any> {
  let texto = "";
  for await (const parte of req) {
    texto += parte;
    if (texto.length > 100_000) throw new Error("Cuerpo demasiado grande");
  }
  return texto ? JSON.parse(texto) : {};
}

function autorizado(req: IncomingMessage): boolean {
  const origen = req.headers.origin;
  const origenOk = !origen || origen === `http://localhost:${PUERTO}` || origen === `http://127.0.0.1:${PUERTO}`;
  return origenOk && req.headers["x-panel-token"] === TOKEN;
}

const servidor = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://localhost:${PUERTO}`);
  try {
    if (req.method === "GET" && url.pathname === "/") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      return res.end(pagina(TOKEN, fuentes.map((f) => f.id)));
    }

    if (req.method === "GET" && url.pathname === "/api/estado") {
      if (!autorizado(req)) return json(res, 403, { error: "No autorizado" });
      return json(res, 200, {
        pendientes: almacen.listar({ estado: "pendiente", limite: 100 }).reverse(),   // las más viejas primero
        historial: almacen.listar({ limite: 30 }).filter((p) => p.estado !== "pendiente"),
        auditoria: almacen.auditoria(40),
      });
    }

    const m = url.pathname.match(/^\/api\/propuestas\/(\d+)\/(aprobar|rechazar)$/);
    if (req.method === "POST" && m) {
      if (!autorizado(req)) return json(res, 403, { error: "No autorizado" });
      const id = Number(m[1]);
      const cuerpo = await leerCuerpo(req);
      const p = almacen.obtener(id);
      if (!p) return json(res, 404, { error: "No existe la propuesta" });
      if (p.estado !== "pendiente") return json(res, 409, { error: `La propuesta ya está ${p.estado}` });
      const decision = { por: ACTOR, fecha: new Date().toISOString(), ...(cuerpo.nota && { nota: String(cuerpo.nota).slice(0, 500) }) };

      if (m[2] === "rechazar") {
        if (!almacen.transicion(id, "pendiente", "rechazada", ACTOR, { decision })) return json(res, 409, { error: "Ya no está pendiente" });
        return json(res, 200, { estado: "rechazada" });
      }

      // Aprobar: si la persona editó la respuesta, se vuelve a validar
      let acciones = p.acciones;
      if (typeof cuerpo.texto === "string") {
        const texto = validarRespuesta(cuerpo.texto);
        acciones = acciones.map((a) => (a.tipo === "responder" ? { ...a, texto } : a));
        if (texto !== p.acciones.find((a) => a.tipo === "responder")?.texto) almacen.registrar("respuesta_editada", ACTOR, id, { texto });
      }
      if (!almacen.transicion(id, "pendiente", "aprobada", ACTOR, { decision, acciones })) return json(res, 409, { error: "Ya no está pendiente" });
      const resultados = await ejecutarPropuesta({ ...p, acciones, estado: "aprobada", decision }, fuentes, almacen, ACTOR);
      return json(res, 200, { estado: almacen.obtener(id)!.estado, resultados });
    }

    json(res, 404, { error: "No encontrado" });
  } catch (e) {
    json(res, e instanceof ErrorValidacion ? 400 : 500, { error: e instanceof Error ? e.message : String(e) });
  }
});

servidor.listen(PUERTO, "127.0.0.1", () => {
  console.log(`Panel de aprobación en http://localhost:${PUERTO}  (fuentes: ${fuentes.map((f) => f.id).join(", ") || "ninguna"})`);
});
