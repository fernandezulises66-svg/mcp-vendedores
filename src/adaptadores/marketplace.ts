/**
 * ADAPTADOR MARKETPLACE: habla con una API con la forma de Mercado Libre.
 *
 * Hoy apunta al marketplace simulado (npm run mock). La traducción de formatos
 * (status "paid" -> "pagado", seller_custom_field -> sku, etc.) es la misma que
 * hará falta con la API real.
 */
import type { Capacidad, DetalleProducto, EstadoPedido, EstadoProducto, Pedido, Pregunta, Producto, Reclamo } from "../modelo.js";
import { type Adaptador, ErrorFuente } from "./tipos.js";

const ESTADOS_PRODUCTO: Record<string, EstadoProducto> = { active: "activo", paused: "pausado", closed: "inactivo" };

export class AdaptadorMarketplace implements Adaptador {
  readonly id = "marketplace";
  readonly nombre = "Marketplace (API estilo Mercado Libre)";
  readonly capacidades: ReadonlySet<Capacidad> = new Set<Capacidad>([
    "productos", "detalle_producto", "preguntas", "pedidos", "reclamos",
    "responder_preguntas", "editar_precio", "editar_stock",
  ]);
  private vendedorId: number | null = null;

  constructor(private readonly baseUrl: string, private readonly token: string) {}

  // ---------- HTTP ----------
  private async get<T>(ruta: string): Promise<T> {
    return this.pedir<T>("GET", ruta);
  }

  private async pedir<T>(metodo: "GET" | "POST" | "PUT", ruta: string, cuerpo?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${ruta}`, {
        method: metodo,
        headers: { Authorization: `Bearer ${this.token}`, ...(cuerpo !== undefined && { "content-type": "application/json" }) },
        body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
      });
    } catch {
      throw new ErrorFuente(this.id, `No se pudo conectar a ${this.baseUrl}. ¿Está corriendo el marketplace simulado (npm run mock)?`);
    }
    if (res.status === 401) throw new ErrorFuente(this.id, "Token inválido o vencido.", 401);
    if (res.status === 429) throw new ErrorFuente(this.id, "Demasiadas solicitudes: esperá un momento.", 429);
    if (!res.ok) {
      const detalle = await res.json().then((j: any) => j?.message).catch(() => "");
      throw new ErrorFuente(this.id, `Error ${res.status} en ${metodo} ${ruta}${detalle ? `: ${detalle}` : ""}`, res.status);
    }
    return res.json() as Promise<T>;
  }

  private async miId(): Promise<number> {
    this.vendedorId ??= (await this.get<{ id: number }>("/users/me")).id;
    return this.vendedorId;
  }

  /** Recorre todas las páginas de un listado paginado. */
  private async todasLasPaginas<T>(ruta: (offset: number) => string, extraer: (r: any) => T[]): Promise<T[]> {
    const todo: T[] = [];
    for (let offset = 0; ; offset += 50) {
      const r = await this.get<any>(ruta(offset));
      todo.push(...extraer(r));
      const total = r.paging?.total ?? r.total ?? 0;
      if (offset + 50 >= total) return todo;
    }
  }

  /** Multiget de ítems de a 20 (como la API real). */
  private async itemsPorId(ids: string[]): Promise<any[]> {
    const items: any[] = [];
    for (let i = 0; i < ids.length; i += 20) {
      const r = await this.get<any[]>(`/items?ids=${ids.slice(i, i + 20).join(",")}`);
      items.push(...r.filter((x) => x.code === 200).map((x) => x.body));
    }
    return items;
  }

  private aProducto(it: any): Producto {
    return {
      fuente: this.id,
      idExterno: it.id,
      sku: it.seller_custom_field ?? null,
      titulo: it.title,
      precio: it.price,
      moneda: it.currency_id,
      stock: it.available_quantity,
      estado: ESTADOS_PRODUCTO[it.status] ?? "inactivo",
      vendidos: it.sold_quantity,
      url: it.permalink,
    };
  }

  // ---------- Capacidades ----------
  async listarProductos(): Promise<Producto[]> {
    const id = await this.miId();
    const ids = await this.todasLasPaginas(
      (o) => `/users/${id}/items/search?offset=${o}&limit=50`, (r) => r.results as string[]);
    return (await this.itemsPorId(ids)).map((it) => this.aProducto(it));
  }

  async detalleProducto(idExterno: string): Promise<DetalleProducto> {
    const [it, desc] = await Promise.all([
      this.get<any>(`/items/${encodeURIComponent(idExterno)}`),
      this.get<{ plain_text: string }>(`/items/${encodeURIComponent(idExterno)}/description`),
    ]);
    return { ...this.aProducto(it), descripcion: desc.plain_text };
  }

  async listarPreguntas(filtro: { estado?: "pendiente" | "respondida" }): Promise<Pregunta[]> {
    const id = await this.miId();
    const status = filtro.estado === "respondida" ? "ANSWERED" : filtro.estado === "pendiente" ? "UNANSWERED" : "";
    const preguntas = await this.todasLasPaginas(
      (o) => `/questions/search?seller_id=${id}${status ? `&status=${status}` : ""}&offset=${o}&limit=50`,
      (r) => r.questions as any[]);
    // Sumamos título y SKU de cada publicación: así quien lee la pregunta tiene contexto sin otra llamada
    const items = new Map((await this.itemsPorId([...new Set(preguntas.map((q) => q.item_id))])).map((it) => [it.id, it]));
    return preguntas.map((q) => ({
      fuente: this.id,
      id: String(q.id),
      idProducto: q.item_id,
      sku: items.get(q.item_id)?.seller_custom_field ?? null,
      tituloProducto: items.get(q.item_id)?.title ?? q.item_id,
      texto: q.text,
      fecha: q.date_created,
      estado: q.status === "ANSWERED" ? "respondida" : "pendiente",
      respuesta: q.answer?.text,
    }));
  }

  async listarPedidos(filtro: { desde?: string; estado?: EstadoPedido }): Promise<Pedido[]> {
    const id = await this.miId();
    const desde = filtro.desde ? `&order.date_created.from=${encodeURIComponent(filtro.desde)}` : "";
    const ordenes = await this.todasLasPaginas(
      (o) => `/orders/search?seller=${id}${desde}&offset=${o}&limit=50`, (r) => r.results as any[]);
    const pedidos = ordenes.map((o): Pedido => ({
      fuente: this.id,
      id: String(o.id),
      fecha: o.date_created,
      estado: o.status === "cancelled" ? "cancelado"
        : o.shipping?.status === "delivered" ? "entregado"
        : o.shipping?.status === "shipped" ? "enviado"
        : o.status === "paid" ? "pagado" : "pendiente",
      total: o.total_amount,
      moneda: o.currency_id,
      comprador: o.buyer?.nickname ?? String(o.buyer?.id ?? ""),
      items: (o.order_items ?? []).map((li: any) => ({
        sku: li.item?.seller_custom_field ?? null,
        titulo: li.item?.title ?? "",
        cantidad: li.quantity,
        precioUnitario: li.unit_price,
      })),
    }));
    return filtro.estado ? pedidos.filter((p) => p.estado === filtro.estado) : pedidos;
  }

  async listarReclamos(filtro: { estado?: "abierto" | "cerrado" }): Promise<Reclamo[]> {
    const status = filtro.estado === "abierto" ? "opened" : filtro.estado === "cerrado" ? "closed" : "";
    const reclamos = await this.todasLasPaginas(
      (o) => `/post-purchase/v1/claims/search?${status ? `status=${status}&` : ""}offset=${o}&limit=50`, (r) => r.data as any[]);
    return reclamos.map((c) => ({
      fuente: this.id,
      id: String(c.id),
      idPedido: String(c.resource_id),
      estado: c.status === "opened" ? "abierto" : "cerrado",
      motivo: c.reason_id,
      fecha: c.date_created,
      detalle: c.detalle,
    }));
  }

  // ---------- Lectura puntual ----------
  async obtenerProducto(idExterno: string): Promise<Producto> {
    return this.aProducto(await this.get<any>(`/items/${encodeURIComponent(idExterno)}`));
  }

  async obtenerPregunta(id: string): Promise<Pregunta> {
    const p = (await this.listarPreguntas({})).find((q) => q.id === id);
    if (!p) throw new ErrorFuente(this.id, `No existe la pregunta ${id}.`, 404);
    return p;
  }

  // ---------- Escritura (solo desde el ejecutor) ----------
  async responderPregunta(id: string, texto: string): Promise<void> {
    await this.pedir("POST", "/answers", { question_id: Number(id), text: texto });
  }

  async actualizarPrecio(idExterno: string, precio: number): Promise<void> {
    await this.pedir("PUT", `/items/${encodeURIComponent(idExterno)}`, { price: precio });
  }

  async actualizarStock(idExterno: string, stock: number): Promise<void> {
    await this.pedir("PUT", `/items/${encodeURIComponent(idExterno)}`, { available_quantity: stock });
  }
}
