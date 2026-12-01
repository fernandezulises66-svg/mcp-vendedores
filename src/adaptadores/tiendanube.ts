/**
 * ADAPTADOR TIENDANUBE: la API real de Tiendanube / Nuvemshop.
 *
 * Diferencias con las otras fuentes, resueltas acá para que las tools no se enteren:
 *  - SKU, precio y stock viven en cada VARIANTE (termo negro / termo rojo), no en el producto.
 *    Cada variante es un Producto del modelo común; su idExterno es "idProducto:idVariante".
 *  - Una variante puede no controlar stock (stock null = infinito). No lo traducimos a 0:
 *    lo marcamos con stockIlimitado para que nadie proponga "sincronizar" algo que no es una diferencia.
 *  - Textos multilenguaje ({ es: "...", pt: "..." }) y descripción en HTML.
 *  - No hay preguntas tipo Mercado Libre: esa capacidad no se declara.
 *
 * Autenticación: token de una "aplicación a medida" (se crea desde el admin de la tienda).
 * Header "Authentication: bearer <token>" (sí, Authentication) + User-Agent con un email de contacto.
 * Límite: 2 solicitudes por segundo con un margen de 40; ante un 429 esperamos y reintentamos.
 */
import type { Capacidad, DetalleProducto, EstadoPedido, Pedido, Producto } from "../modelo.js";
import { type Adaptador, ErrorFuente } from "./tipos.js";

export interface OpcionesTiendanube {
  storeId: string;
  token: string;
  userAgent: string;
  /** false = solo lectura: no declara editar_precio / editar_stock. */
  escritura?: boolean;
  baseUrl?: string;
  /** Inyectables para los tests (sin red y sin esperas reales). */
  fetch?: typeof fetch;
  esperar?: (ms: number) => Promise<void>;
  porPagina?: number;
}

const REINTENTOS_429 = 3;

/** Toma el texto en español de un campo multilenguaje (o el primero que haya). */
export function textoEs(campo: unknown): string {
  if (typeof campo === "string") return campo;
  if (campo && typeof campo === "object") {
    const o = campo as Record<string, string>;
    return o.es ?? Object.values(o).find((v) => typeof v === "string" && v) ?? "";
  }
  return "";
}

/** HTML de la descripción -> texto plano legible para el agente. */
export function htmlATexto(html: string): string {
  return html
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6])\s*>/gi, "\n")
    .replace(/<li[^>]*>/gi, "- ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
}

export function estadoPedido(o: any): EstadoPedido {
  if (o.status === "cancelled") return "cancelado";
  if (o.shipping_status === "delivered") return "entregado";
  if (o.shipping_status === "shipped" || o.shipping_status === "fulfilled") return "enviado";
  if (o.payment_status === "paid") return "pagado";
  return "pendiente";
}

export class AdaptadorTiendanube implements Adaptador {
  readonly id = "tiendanube";
  readonly nombre = "Tiendanube";
  readonly capacidades: ReadonlySet<Capacidad>;
  private readonly base: string;
  private readonly http: typeof fetch;
  private readonly esperar: (ms: number) => Promise<void>;
  private moneda: string | null = null;
  private readonly porPagina: number;

  constructor(private readonly op: OpcionesTiendanube) {
    this.base = `${(op.baseUrl ?? "https://api.tiendanube.com/v1").replace(/\/$/, "")}/${op.storeId}`;
    this.http = op.fetch ?? fetch;
    this.porPagina = op.porPagina ?? 200;   // máximo que acepta la API
    this.esperar = op.esperar ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    const caps: Capacidad[] = ["productos", "detalle_producto", "pedidos"];
    if (op.escritura !== false) caps.push("editar_precio", "editar_stock");
    this.capacidades = new Set(caps);
  }

  // ---------- HTTP ----------
  private async pedir<T>(metodo: "GET" | "PUT" | "POST", ruta: string, cuerpo?: unknown): Promise<{ status: number; datos: T }> {
    for (let intento = 0; ; intento++) {
      let res: Response;
      try {
        res = await this.http(`${this.base}${ruta}`, {
          method: metodo,
          headers: {
            Authentication: `bearer ${this.op.token}`,
            "User-Agent": this.op.userAgent,
            ...(cuerpo !== undefined && { "Content-Type": "application/json" }),
          },
          body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
        });
      } catch {
        throw new ErrorFuente(this.id, "No se pudo conectar con la API de Tiendanube.");
      }
      if (res.status === 429 && intento < REINTENTOS_429) {
        // x-rate-limit-reset: milisegundos hasta que se libera el cupo
        const reset = Number(res.headers.get("x-rate-limit-reset"));
        await this.esperar(Number.isFinite(reset) && reset > 0 ? Math.min(reset, 5000) : 1000);
        continue;
      }
      const datos = await res.json().catch(() => null) as any;
      if (res.ok) return { status: res.status, datos };
      if (res.status === 404) return { status: 404, datos };   // quien llama decide si es "no existe" o "no hay más páginas"
      const detalle = datos?.description ?? datos?.message ?? "";
      if (res.status === 401) throw new ErrorFuente(this.id, "Token inválido o revocado. Revisá TIENDANUBE_TOKEN.", 401);
      if (res.status === 403) throw new ErrorFuente(this.id,
        `El token no tiene permiso para ${metodo} ${ruta}. Revisá los "Perfiles de acceso" de la aplicación a medida.`, 403);
      if (res.status === 429) throw new ErrorFuente(this.id, "Límite de solicitudes de Tiendanube: probá en un momento.", 429);
      throw new ErrorFuente(this.id, `Error ${res.status} en ${metodo} ${ruta}${detalle ? `: ${typeof detalle === "string" ? detalle : JSON.stringify(detalle)}` : ""}`, res.status);
    }
  }

  private async get<T>(ruta: string): Promise<T> {
    const r = await this.pedir<T>("GET", ruta);
    if (r.status === 404) throw new ErrorFuente(this.id, `No existe: ${ruta}`, 404);
    return r.datos;
  }

  /** Recorre las páginas (1, 2, ...). Tiendanube responde 404 cuando la página no existe ("Last page is N"). */
  private async todasLasPaginas(ruta: string): Promise<any[]> {
    const todo: any[] = [];
    const sep = ruta.includes("?") ? "&" : "?";
    for (let pagina = 1; ; pagina++) {
      const r = await this.pedir<any[]>("GET", `${ruta}${sep}page=${pagina}&per_page=${this.porPagina}`);
      if (r.status === 404 || !Array.isArray(r.datos)) return todo;
      todo.push(...r.datos);
      if (r.datos.length < this.porPagina) return todo;
    }
  }

  private async monedaTienda(): Promise<string> {
    if (!this.moneda) {
      try { this.moneda = textoEs((await this.get<any>("/store")).main_currency) || "ARS"; }
      catch { this.moneda = "ARS"; }
    }
    return this.moneda;
  }

  // ---------- Traducción ----------
  private aProducto(p: any, v: any, moneda: string): Producto {
    const nombre = textoEs(p.name);
    const valores = (v.values ?? []).map(textoEs).filter(Boolean);
    const ilimitado = v.stock === null || v.stock === undefined || v.stock === "";
    return {
      fuente: this.id,
      idExterno: `${p.id}:${v.id}`,
      sku: v.sku ? String(v.sku) : null,
      titulo: valores.length ? `${nombre} (${valores.join(" / ")})` : nombre,
      precio: Number(v.price ?? 0),
      moneda,
      stock: ilimitado ? 0 : Number(v.stock),
      ...(ilimitado && { stockIlimitado: true }),
      estado: p.published === false ? "pausado" : "activo",
      ...(p.canonical_url && { url: p.canonical_url }),
    };
  }

  private separarId(idExterno: string): [string, string] {
    const m = /^(\d+):(\d+)$/.exec(idExterno);
    if (!m) throw new ErrorFuente(this.id, `id inválido "${idExterno}": se espera "idProducto:idVariante".`);
    return [m[1], m[2]];
  }

  private async productoYVariante(idExterno: string): Promise<{ p: any; v: any }> {
    const [pid, vid] = this.separarId(idExterno);
    const p = await this.get<any>(`/products/${pid}`);
    const v = (p.variants ?? []).find((x: any) => String(x.id) === vid);
    if (!v) throw new ErrorFuente(this.id, `El producto ${pid} no tiene la variante ${vid}.`, 404);
    return { p, v };
  }

  // ---------- Capacidades ----------
  async listarProductos(): Promise<Producto[]> {
    const [productos, moneda] = await Promise.all([this.todasLasPaginas("/products"), this.monedaTienda()]);
    return productos.flatMap((p) => (p.variants ?? []).map((v: any) => this.aProducto(p, v, moneda)));
  }

  async detalleProducto(idExterno: string): Promise<DetalleProducto> {
    const { p, v } = await this.productoYVariante(idExterno);
    return { ...this.aProducto(p, v, await this.monedaTienda()), descripcion: htmlATexto(textoEs(p.description)) };
  }

  async listarPedidos(filtro: { desde?: string; estado?: EstadoPedido }): Promise<Pedido[]> {
    const desde = filtro.desde ? `?created_at_min=${encodeURIComponent(filtro.desde)}` : "";
    const ordenes = await this.todasLasPaginas(`/orders${desde}`);
    const pedidos = ordenes.map((o): Pedido => ({
      fuente: this.id,
      id: String(o.number ?? o.id),   // el número que ve el vendedor en su panel
      fecha: o.created_at,
      estado: estadoPedido(o),
      total: Number(o.total ?? 0),
      moneda: o.currency ?? "ARS",
      comprador: o.contact_name ?? o.customer?.name ?? "",
      items: (o.products ?? []).map((li: any) => ({
        sku: li.sku ? String(li.sku) : null,
        titulo: textoEs(li.name),
        cantidad: Number(li.quantity ?? 0),
        precioUnitario: Number(li.price ?? 0),
      })),
    }));
    return filtro.estado ? pedidos.filter((p) => p.estado === filtro.estado) : pedidos;
  }

  // ---------- Lectura puntual ----------
  async obtenerProducto(idExterno: string): Promise<Producto> {
    const { p, v } = await this.productoYVariante(idExterno);
    return this.aProducto(p, v, await this.monedaTienda());
  }

  // ---------- Escritura (solo desde el ejecutor) ----------
  async actualizarPrecio(idExterno: string, precio: number): Promise<void> {
    const [pid, vid] = this.separarId(idExterno);
    const r = await this.pedir("PUT", `/products/${pid}/variants/${vid}`, { price: precio.toFixed(2) });
    if (r.status === 404) throw new ErrorFuente(this.id, `No existe la variante ${idExterno}.`, 404);
  }

  async actualizarStock(idExterno: string, stock: number): Promise<void> {
    const [pid, vid] = this.separarId(idExterno);
    const r = await this.pedir("POST", `/products/${pid}/variants/stock`, { action: "replace", value: stock, id: Number(vid) });
    if (r.status === 404) throw new ErrorFuente(this.id, `No existe la variante ${idExterno}.`, 404);
  }
}
