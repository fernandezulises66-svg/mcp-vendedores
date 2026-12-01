/**
 * SERVIDOR MCP PARA VENDEDORES (paso 1: solo lectura).
 *
 * - Habla por stdio: el cliente (Claude Desktop, el MCP Inspector, tu agente)
 *   lo lanza como proceso y se comunican por stdin/stdout.
 *   Por eso NUNCA usamos console.log acá: cualquier cosa en stdout rompe el protocolo.
 *   Los logs van a stderr (console.error).
 * - Las tools se registran según las capacidades de las fuentes activas:
 *   si ninguna fuente tiene "reclamos", la tool de reclamos no existe.
 * - Si una fuente falla, las demás responden igual y el error se informa aparte.
 */
import { fileURLToPath } from "node:url";
import { config } from "dotenv";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import type { Capacidad } from "./modelo.js";
import type { Adaptador } from "./adaptadores/tipos.js";
import { conCapacidad, crearFuentes, rutaAlmacen } from "./registro.js";
import { compararCanales } from "./comparar.js";
import { Almacen } from "./acciones/almacen.js";
import { type Accion, type Propuesta, describirAccion } from "./acciones/tipos.js";
import { resolverConflictos } from "./acciones/conflictos.js";
import { avisosDe, ErrorValidacion, validarPrecio, validarRespuesta, validarStock } from "./acciones/validar.js";

config({ path: fileURLToPath(new URL("../.env", import.meta.url)) });

const fuentes = crearFuentes();
const MAX_FILAS = 100;
const SOLO_LECTURA = { readOnlyHint: true, openWorldHint: true } as const;

const server = new McpServer(
  { name: "mcp-vendedores", version: "0.3.0" },
  {
    instructions:
      "Herramientas para atender un negocio que vende por varios canales (marketplaces, tienda online, planillas). " +
      "Todas las fuentes usan el mismo formato. El SKU identifica el mismo producto en distintas fuentes. " +
      "Antes de redactar la respuesta a una pregunta de un comprador, leé la descripción del producto con ver_producto. " +
      "Las tools proponer_* NO cambian nada: crean una propuesta que el vendedor aprueba o rechaza en su panel. " +
      "No hay forma de aprobar desde acá; consultá el resultado con ver_propuestas.",
  },
);

// ---------- helpers ----------
const responder = (datos: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(datos, null, 2) }] });
const fallar = (mensaje: string) => ({ isError: true, content: [{ type: "text" as const, text: mensaje }] });

/** Enum de zod con los ids de las fuentes que tienen una capacidad. */
function enumFuentes(lista: Adaptador[]) {
  return z.enum(lista.map((f) => f.id) as [string, ...string[]]);
}

/** Corre la misma consulta en varias fuentes; las que fallan no frenan a las demás. */
async function deVarias<T>(lista: Adaptador[], consulta: (f: Adaptador) => Promise<T[]>) {
  const resultados = await Promise.allSettled(lista.map(consulta));
  const datos: T[] = [];
  const errores: string[] = [];
  resultados.forEach((r, i) => {
    if (r.status === "fulfilled") datos.push(...r.value);
    else errores.push(`${lista[i].id}: ${r.reason instanceof Error ? r.reason.message : String(r.reason)}`);
  });
  return { datos, errores };
}

function elegir(cap: Capacidad, fuente?: string): Adaptador[] {
  const lista = conCapacidad(fuentes, cap);
  return fuente ? lista.filter((f) => f.id === fuente) : lista;
}

// ---------- tools ----------
server.registerTool("listar_fuentes", {
  title: "Listar fuentes conectadas",
  description: "Muestra las fuentes de datos conectadas (marketplaces, tienda, planillas) y qué sabe hacer cada una.",
  annotations: SOLO_LECTURA,
}, async () => responder(fuentes.map((f) => ({ id: f.id, nombre: f.nombre, capacidades: [...f.capacidades] }))));

const conProductos = conCapacidad(fuentes, "productos");
if (conProductos.length) {
  server.registerTool("listar_productos", {
    title: "Listar productos",
    description:
      "Lista productos con precio, stock y estado, de todas las fuentes o de una. " +
      "Filtros opcionales: texto (busca en título y SKU) y stock_maximo (ej. 3 para ver los que se están por agotar).",
    inputSchema: {
      fuente: enumFuentes(conProductos).optional().describe("Id de la fuente. Si se omite, todas."),
      texto: z.string().optional().describe("Texto a buscar en el título o el SKU."),
      stock_maximo: z.number().int().min(0).optional().describe("Solo productos con stock menor o igual a este número."),
    },
    annotations: SOLO_LECTURA,
  }, async ({ fuente, texto, stock_maximo }) => {
    const { datos, errores } = await deVarias(elegir("productos", fuente), (f) => f.listarProductos());
    const t = texto?.toLowerCase();
    const filtrados = datos.filter((p) =>
      (!t || p.titulo.toLowerCase().includes(t) || p.sku?.toLowerCase().includes(t)) &&
      (stock_maximo === undefined || p.stock <= stock_maximo));
    return responder({
      total: filtrados.length,
      productos: filtrados.slice(0, MAX_FILAS).map(({ url, vendidos, ...p }) => p),
      ...(filtrados.length > MAX_FILAS && { aviso: `Se muestran ${MAX_FILAS} de ${filtrados.length}. Usá filtros para acotar.` }),
      ...(errores.length && { errores }),
    });
  });

  server.registerTool("stock_por_sku", {
    title: "Stock de un SKU en todas las fuentes",
    description:
      "Muestra el stock y el precio de un mismo producto (por SKU) en cada fuente, y avisa si difieren. " +
      "Sirve para detectar riesgo de vender algo que no hay.",
    inputSchema: { sku: z.string().min(1).describe("SKU del producto, ej. TERMO-1L.") },
    annotations: SOLO_LECTURA,
  }, async ({ sku }) => {
    const { datos, errores } = await deVarias(conProductos, (f) => f.listarProductos());
    const iguales = datos.filter((p) => p.sku?.toLowerCase() === sku.toLowerCase());
    if (!iguales.length) return fallar(`No encontré el SKU "${sku}" en ninguna fuente.${errores.length ? " Errores: " + errores.join("; ") : ""}`);
    const stocks = new Set(iguales.map((p) => p.stock));
    const precios = new Set(iguales.map((p) => p.precio));
    return responder({
      sku,
      por_fuente: iguales.map((p) => ({ fuente: p.fuente, id: p.idExterno, stock: p.stock, precio: p.precio, estado: p.estado })),
      stock_distinto: stocks.size > 1,
      precio_distinto: precios.size > 1,
      ...(iguales.length === 1 && { nota: "El SKU está en una sola fuente: no hay nada que comparar todavía." }),
      ...(errores.length && { errores }),
    });
  });
}

if (conProductos.length >= 2) {
  server.registerTool("comparar_canales", {
    title: "Comparar productos entre canales",
    description:
      "Cruza los productos de todas las fuentes por SKU y marca diferencias de stock, de precio y de estado " +
      "(por ejemplo, activo en un canal y pausado en otro), y los SKUs que faltan en alguna fuente. " +
      "Usala para detectar riesgo de vender sin stock o precios desalineados.",
    inputSchema: {
      solo_diferencias: z.boolean().optional().describe("Si es true (por defecto), muestra solo los SKUs con alguna diferencia."),
    },
    annotations: SOLO_LECTURA,
  }, async ({ solo_diferencias = true }) => {
    const { datos, errores } = await deVarias(conProductos, (f) => f.listarProductos());
    const fuentesOk = conProductos.map((f) => f.id).filter((id) => !errores.some((e) => e.startsWith(`${id}:`)));
    const r = compararCanales(datos, fuentesOk);
    return responder({
      fuentes_comparadas: fuentesOk,
      resumen: r.resumen,
      skus: (solo_diferencias ? r.conDiferencias : r.comparaciones).slice(0, MAX_FILAS),
      ...(errores.length && { errores, aviso: "Alguna fuente falló: la comparación es parcial." }),
    });
  });
}

const conDetalle = conCapacidad(fuentes, "detalle_producto");
if (conDetalle.length) {
  server.registerTool("ver_producto", {
    title: "Ver detalle de un producto",
    description: "Devuelve la ficha completa de un producto, incluida la descripción. Usala antes de responder una pregunta sobre ese producto.",
    inputSchema: {
      fuente: enumFuentes(conDetalle).describe("Id de la fuente."),
      id: z.string().min(1).describe("Id del producto en esa fuente (idExterno / idProducto)."),
    },
    annotations: SOLO_LECTURA,
  }, async ({ fuente, id }) => {
    try {
      return responder(await conDetalle.find((f) => f.id === fuente)!.detalleProducto!(id));
    } catch (e) {
      return fallar(e instanceof Error ? e.message : String(e));
    }
  });
}

const conPreguntas = conCapacidad(fuentes, "preguntas");
if (conPreguntas.length) {
  server.registerTool("preguntas_pendientes", {
    title: "Preguntas sin responder",
    description: "Lista las preguntas de compradores que todavía no tienen respuesta, con el producto al que se refieren. Más antiguas primero.",
    inputSchema: { fuente: enumFuentes(conPreguntas).optional().describe("Id de la fuente. Si se omite, todas.") },
    annotations: SOLO_LECTURA,
  }, async ({ fuente }) => {
    const { datos, errores } = await deVarias(elegir("preguntas", fuente), (f) => f.listarPreguntas!({ estado: "pendiente" }));
    datos.sort((a, b) => a.fecha.localeCompare(b.fecha));
    return responder({ total: datos.length, preguntas: datos.slice(0, MAX_FILAS), ...(errores.length && { errores }) });
  });
}

const conPedidos = conCapacidad(fuentes, "pedidos");
if (conPedidos.length) {
  server.registerTool("listar_pedidos", {
    title: "Listar pedidos",
    description: "Lista pedidos (ventas) de todas las fuentes o de una, con un resumen de totales por estado. Más recientes primero.",
    inputSchema: {
      fuente: enumFuentes(conPedidos).optional().describe("Id de la fuente. Si se omite, todas."),
      desde: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Fecha mínima, formato AAAA-MM-DD."),
      estado: z.enum(["pendiente", "pagado", "enviado", "entregado", "cancelado"]).optional(),
    },
    annotations: SOLO_LECTURA,
  }, async ({ fuente, desde, estado }) => {
    const { datos, errores } = await deVarias(elegir("pedidos", fuente), (f) => f.listarPedidos!({ desde, estado }));
    datos.sort((a, b) => b.fecha.localeCompare(a.fecha));
    const sumar = (clave: (p: (typeof datos)[number]) => string) => {
      const r: Record<string, { cantidad: number; total: number }> = {};
      for (const p of datos) {
        r[clave(p)] ??= { cantidad: 0, total: 0 };
        r[clave(p)].cantidad++;
        r[clave(p)].total += p.total;
      }
      return r;
    };
    return responder({
      total: datos.length,
      resumen_por_estado: sumar((p) => p.estado),
      // ventas por canal: solo pedidos no cancelados
      resumen_por_fuente: Object.fromEntries(Object.entries(sumar((p) => p.estado === "cancelado" ? "_cancelados" : p.fuente)).filter(([k]) => k !== "_cancelados")),
      pedidos: datos.slice(0, MAX_FILAS),
      ...(errores.length && { errores }),
    });
  });
}

const conReclamos = conCapacidad(fuentes, "reclamos");
if (conReclamos.length) {
  server.registerTool("reclamos_abiertos", {
    title: "Reclamos abiertos",
    description: "Lista los reclamos o mediaciones abiertos. Cada uno indica el pedido afectado (buscalo con listar_pedidos).",
    inputSchema: { fuente: enumFuentes(conReclamos).optional().describe("Id de la fuente. Si se omite, todas.") },
    annotations: SOLO_LECTURA,
  }, async ({ fuente }) => {
    const { datos, errores } = await deVarias(elegir("reclamos", fuente), (f) => f.listarReclamos!({ estado: "abierto" }));
    return responder({ total: datos.length, reclamos: datos, ...(errores.length && { errores }) });
  });
}

// ---------- propuestas (escritura con aprobación humana) ----------
const almacen = new Almacen(rutaAlmacen(), Number(process.env.VENCIMIENTO_HORAS ?? 48));
const PANEL_URL = `http://localhost:${process.env.PANEL_PORT ?? 4100}`;
const PROPONE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;

/** Crea la propuesta si no hay otra pendiente sobre lo mismo. Nunca ejecuta. */
function proponer(motivo: string, acciones: Accion[], opciones: { reemplazable?: boolean } = {}) {
  const r = resolverConflictos(acciones, almacen.listar({ estado: "pendiente", limite: 500 }), opciones);
  const resumen = (p: Propuesta) => `#${p.id}: ${p.acciones.map(describirAccion).join("; ")}`;
  if (r.tipo === "duplicada") return fallar(`Ya está pendiente exactamente esta propuesta (${resumen(r.propuesta)}). No hace falta repetirla.`);
  if (r.tipo === "bloqueada") return fallar(`Ya hay una propuesta pendiente sobre eso (${resumen(r.propuesta)}). Esperá a que el vendedor la revise.`);
  const p = almacen.crear(motivo, acciones, avisosDe(acciones), "mcp");
  // Las pendientes desactualizadas salen del panel con una nota que dice por qué
  const reemplazadas = r.reemplaza.filter((v) => almacen.transicion(v.id, "pendiente", "reemplazada", "mcp", {
    decision: { por: "sistema", fecha: new Date().toISOString(), nota: `Desactualizada: la reemplaza la #${p.id}.` },
  }));
  return responder({
    propuesta_id: p.id,
    estado: p.estado,
    acciones: p.acciones.map(describirAccion),
    ...(p.avisos.length && { avisos: p.avisos }),
    ...(reemplazadas.length && { reemplaza_a: reemplazadas.map(resumen) }),
    siguiente_paso: `Quedó pendiente de aprobación en el panel del vendedor (${PANEL_URL}). Todavía no se cambió nada.`,
  });
}

const capturar = async (fn: () => Promise<ReturnType<typeof responder> | ReturnType<typeof fallar>>) => {
  try { return await fn(); } catch (e) { return fallar(e instanceof ErrorValidacion ? e.message : `Error: ${e instanceof Error ? e.message : e}`); }
};

const conResponder = conCapacidad(fuentes, "responder_preguntas");
if (conResponder.length) {
  server.registerTool("proponer_respuesta", {
    title: "Proponer respuesta a una pregunta",
    description:
      "Propone la respuesta a una pregunta de un comprador. NO la publica: queda pendiente hasta que el vendedor la apruebe " +
      "(puede editarla antes). Respondé solo con información de la ficha del producto (ver_producto) y sin datos de contacto ni links: " +
      "una respuesta con teléfono, email, redes o links se rechaza.",
    inputSchema: {
      fuente: enumFuentes(conResponder),
      id_pregunta: z.string().min(1),
      texto: z.string().min(1).describe("La respuesta, en tono cordial y breve."),
      motivo: z.string().optional().describe("Por qué se responde así (ej. datos tomados de la descripción)."),
    },
    annotations: PROPONE,
  }, ({ fuente, id_pregunta, texto, motivo }) => capturar(async () => {
    const f = conResponder.find((x) => x.id === fuente)!;
    const pregunta = await f.obtenerPregunta!(id_pregunta);
    if (pregunta.estado !== "pendiente") return fallar("Esa pregunta ya está respondida.");
    return proponer(motivo ?? "Respuesta a pregunta de comprador", [{
      tipo: "responder", fuente, idPregunta: id_pregunta, texto: validarRespuesta(texto),
      pregunta: pregunta.texto, producto: pregunta.tituloProducto,
    }]);
  }));
}

for (const [cap, tipo] of [["editar_precio", "precio"], ["editar_stock", "stock"]] as const) {
  const lista = conCapacidad(fuentes, cap);
  if (!lista.length) continue;
  server.registerTool(`proponer_${tipo}`, {
    title: tipo === "precio" ? "Proponer cambio de precio" : "Proponer cambio de stock",
    description:
      `Propone cambiar el ${tipo} de un producto en una fuente. NO lo cambia: queda pendiente hasta que el vendedor lo apruebe. ` +
      "Al ejecutarse se verifica que el valor actual siga siendo el mismo que al proponer." +
      (tipo === "stock" ? " Stock 0 pausa la publicación." : " Cambios de más del 30% quedan marcados para revisión."),
    inputSchema: {
      fuente: enumFuentes(lista),
      id_producto: z.string().min(1).describe("idExterno del producto en esa fuente (en la planilla, el SKU)."),
      nuevo: tipo === "precio" ? z.number().positive().describe("Precio nuevo.") : z.number().int().min(0).describe("Stock nuevo."),
      motivo: z.string().min(3).describe("Por qué se propone el cambio."),
    },
    annotations: PROPONE,
  }, ({ fuente, id_producto, nuevo, motivo }) => capturar(async () => {
    tipo === "precio" ? validarPrecio(nuevo) : validarStock(nuevo);
    const p = await lista.find((x) => x.id === fuente)!.obtenerProducto!(id_producto);
    if (tipo === "stock" && p.stockIlimitado) {
      return fallar(`${p.titulo} no controla stock en ${fuente} (stock ilimitado). Activar el control de stock lo decide el vendedor.`);
    }
    const antes = tipo === "precio" ? p.precio : p.stock;
    if (antes === nuevo) return fallar(`El ${tipo} ya es ${nuevo}: no hay nada que cambiar.`);
    return proponer(motivo, [{ tipo, fuente, idProducto: p.idExterno, sku: p.sku, titulo: p.titulo, antes, despues: nuevo }]);
  }));
}

const conStock = conCapacidad(fuentes, "editar_stock");
if (conStock.length >= 2) {
  server.registerTool("proponer_sincronizar_stock", {
    title: "Proponer sincronizar el stock de un SKU",
    description:
      "Propone dejar el mismo stock de un SKU en todas las fuentes donde existe, en UNA propuesta que se aprueba de una vez. " +
      "Si ya hay una pendiente igual, avisa; si la pendiente quedó desactualizada (otro canal u otro valor), la reemplaza. " +
      "Si no sabés cuál es el stock real, usá el menor (evita vender lo que no hay) y decilo en el motivo.",
    inputSchema: {
      sku: z.string().min(1),
      stock_objetivo: z.number().int().min(0),
      motivo: z.string().min(3),
    },
    annotations: PROPONE,
  }, ({ sku, stock_objetivo, motivo }) => capturar(async () => {
    const { datos, errores } = await deVarias(conStock, (f) => f.listarProductos());
    if (errores.length) return fallar(`No puedo sincronizar con fuentes caídas: ${errores.join("; ")}`);
    const iguales = datos.filter((p) => p.sku?.toUpperCase() === sku.toUpperCase());
    if (!iguales.length) return fallar(`No encontré el SKU ${sku}.`);
    // Las fuentes con stock ilimitado no se tocan: pasar a contar unidades es decisión del vendedor
    const acciones: Accion[] = iguales.filter((p) => !p.stockIlimitado && p.stock !== stock_objetivo).map((p) => ({
      tipo: "stock", fuente: p.fuente, idProducto: p.idExterno, sku: p.sku, titulo: p.titulo, antes: p.stock, despues: stock_objetivo,
    }));
    if (!acciones.length) return fallar(`${sku} ya tiene stock ${stock_objetivo} en todas las fuentes.`);
    return proponer(motivo, acciones, { reemplazable: true });
  }));
}

server.registerTool("ver_propuestas", {
  title: "Ver propuestas y su estado",
  description: "Lista las propuestas recientes (pendientes, aprobadas, ejecutadas, rechazadas, fallidas, vencidas o reemplazadas) con su resultado.",
  inputSchema: {
    estado: z.enum(["pendiente", "aprobada", "rechazada", "ejecutada", "fallida", "vencida", "reemplazada"]).optional(),
    limite: z.number().int().min(1).max(50).optional(),
  },
  annotations: SOLO_LECTURA,
}, async ({ estado, limite }) => responder(almacen.listar({ estado, limite: limite ?? 20 }).map((p) => ({
  id: p.id, estado: p.estado, creada: p.creada, motivo: p.motivo,
  acciones: p.acciones.map(describirAccion),
  ...(p.avisos.length && { avisos: p.avisos }),
  ...(p.decision && { decision: p.decision }),
  ...(p.resultados && { resultados: p.resultados }),
}))));

// ---------- arranque ----------
await server.connect(new StdioServerTransport());
console.error(`[mcp-vendedores] listo. Fuentes: ${fuentes.map((f) => f.id).join(", ") || "ninguna"}`);
