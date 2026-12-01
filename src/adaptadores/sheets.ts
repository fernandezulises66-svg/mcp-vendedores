/**
 * ADAPTADOR GOOGLE SHEETS: una planilla como "sistema mínimo" de stock y pedidos.
 *
 * Formato esperado (los nombres de columna importan; el orden no):
 *   Pestaña "Productos": SKU | Producto | Precio | Stock | Estado (opcional)
 *   Pestaña "Pedidos":   ID pedido | Fecha | Estado | Cliente | SKU | Cantidad | Precio unitario
 *                        (un pedido con varios productos ocupa varias filas con el mismo ID)
 *
 * La lectura (LectorRangos) está separada de la traducción: en los tests se usa
 * un lector falso con datos fijos, sin tocar Google.
 */
import { JWT } from "google-auth-library";
import type { Capacidad, EstadoPedido, EstadoProducto, Pedido, Producto } from "../modelo.js";
import { type Adaptador, ErrorFuente } from "./tipos.js";

/** Devuelve las filas de un rango (primera fila = encabezados), con números como números. */
export type LectorRangos = (rango: string) => Promise<unknown[][]>;
/** Escribe un valor en una celda (ej. "Productos!C4"). */
export type EscritorCelda = (celda: string, valor: string | number) => Promise<void>;

export interface ClienteSheets {
  leer: LectorRangos;
  escribir?: EscritorCelda;   // sin escritor, el adaptador es de solo lectura
}

/**
 * Cliente real: Sheets API con una cuenta de servicio.
 * Mínimo privilegio: si no se habilita la escritura, pide el permiso de solo lectura.
 */
export function clienteGoogle(spreadsheetId: string, archivoCredenciales: string, permitirEscritura: boolean): ClienteSheets {
  const scope = permitirEscritura ? "https://www.googleapis.com/auth/spreadsheets" : "https://www.googleapis.com/auth/spreadsheets.readonly";
  const jwt = new JWT({ keyFile: archivoCredenciales, scopes: [scope] });
  const base = `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/`;
  const leer: LectorRangos = async (rango) => {
    const r = await jwt.request<{ values?: unknown[][] }>({ url: `${base}${encodeURIComponent(rango)}?valueRenderOption=UNFORMATTED_VALUE` });
    return r.data.values ?? [];   // UNFORMATTED_VALUE: números crudos, no "$38,999"
  };
  const escribir: EscritorCelda = async (celda, valor) => {
    await jwt.request({
      url: `${base}${encodeURIComponent(celda)}?valueInputOption=RAW`,
      method: "PUT",
      data: { range: celda, values: [[valor]] },
    });
  };
  return permitirEscritura ? { leer, escribir } : { leer };
}

/** 0 -> A, 25 -> Z, 26 -> AA */
function letraColumna(indice: number): string {
  let s = "";
  for (let n = indice + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

const ESTADOS_PRODUCTO: Record<string, EstadoProducto> = { activo: "activo", pausado: "pausado", inactivo: "inactivo" };
const ESTADOS_PEDIDO: EstadoPedido[] = ["pendiente", "pagado", "enviado", "entregado", "cancelado"];

/** "Precio (ARS)" -> "precio", "ID pedido" -> "id pedido", "Precio unitario (ARS)" -> "precio unitario" */
function normalizar(encabezado: unknown): string {
  return String(encabezado ?? "")
    .toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/\(.*?\)/g, "").trim();
}

/** Convierte filas en objetos por nombre de columna y valida que estén las obligatorias. */
function aRegistros(filas: unknown[][], obligatorias: string[], pestana: string, fuente: string) {
  if (!filas.length) return [];
  const encabezados = filas[0].map(normalizar);
  const faltan = obligatorias.filter((c) => !encabezados.includes(c));
  if (faltan.length) throw new ErrorFuente(fuente, `La pestaña "${pestana}" no tiene las columnas: ${faltan.join(", ")}.`);
  return filas.slice(1).map((fila, i) => {
    const r: Record<string, unknown> = { _fila: i + 2 };
    encabezados.forEach((e, j) => { r[e] = fila[j]; });
    return r;
  });
}

function numero(valor: unknown, campo: string, fila: number, fuente: string): number {
  const n = typeof valor === "number" ? valor : Number(String(valor ?? "").replace(/[$\s.]/g, "").replace(",", "."));
  if (!Number.isFinite(n)) throw new ErrorFuente(fuente, `Fila ${fila}: "${campo}" no es un número (${String(valor)}).`);
  return n;
}

/**
 * Fechas: si la celda es una fecha "de verdad", Sheets la devuelve como número de serie
 * (días desde 30/12/1899). Si es texto, se usa tal cual. Siempre devolvemos AAAA-MM-DD.
 */
export function fechaISO(valor: unknown): string {
  if (typeof valor === "number" && Number.isFinite(valor)) {
    return new Date(Date.UTC(1899, 11, 30) + Math.round(valor * 86400000)).toISOString().slice(0, 10);
  }
  const texto = String(valor ?? "").trim();
  const dmy = texto.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);   // 30/11/2026 (formato argentino)
  return dmy ? `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}` : texto;
}

export class AdaptadorSheets implements Adaptador {
  readonly nombre = "Planilla de Google Sheets";
  readonly capacidades: ReadonlySet<Capacidad>;

  constructor(private readonly cliente: ClienteSheets, readonly id = "sheets", private readonly moneda = "ARS") {
    this.capacidades = new Set<Capacidad>(
      cliente.escribir ? ["productos", "pedidos", "editar_precio", "editar_stock"] : ["productos", "pedidos"]);
  }

  private async filas(rango: string): Promise<unknown[][]> {
    try {
      return await this.cliente.leer(rango);
    } catch (e: any) {
      const status = e?.response?.status ?? e?.status;
      if (status === 403) throw new ErrorFuente(this.id, "Sin acceso a la planilla: compartila con el email de la cuenta de servicio.", 403);
      if (status === 404) throw new ErrorFuente(this.id, "Planilla no encontrada: revisá SHEETS_ID.", 404);
      if (status === 400) throw new ErrorFuente(this.id, `No se pudo leer "${rango}": ¿existe esa pestaña?`, 400);
      throw new ErrorFuente(this.id, `Error leyendo la planilla: ${e?.message ?? e}`);
    }
  }

  async listarProductos(): Promise<Producto[]> {
    const registros = aRegistros(await this.filas("Productos!A:Z"), ["sku", "producto", "precio", "stock"], "Productos", this.id);
    return registros
      .filter((r) => String(r.sku ?? "").trim())                     // filas vacías o sin SKU se ignoran
      .map((r) => {
        const fila = r._fila as number;
        return {
          fuente: this.id,
          idExterno: String(r.sku).trim(),                           // en la planilla, el SKU es el id
          sku: String(r.sku).trim(),
          titulo: String(r.producto ?? "").trim(),
          precio: numero(r.precio, "Precio", fila, this.id),
          moneda: this.moneda,
          stock: numero(r.stock, "Stock", fila, this.id),
          estado: ESTADOS_PRODUCTO[normalizar(r.estado)] ?? "activo",
        };
      });
  }

  async listarPedidos(filtro: { desde?: string; estado?: EstadoPedido }): Promise<Pedido[]> {
    const [filasPedidos, productos] = await Promise.all([
      this.filas("Pedidos!A:Z"),
      this.listarProductos().catch(() => [] as Producto[]),          // solo para poner títulos; si falla, seguimos
    ]);
    const titulos = new Map(productos.map((p) => [p.sku, p.titulo]));
    const registros = aRegistros(filasPedidos, ["id pedido", "fecha", "estado", "sku", "cantidad", "precio unitario"], "Pedidos", this.id);

    // Un pedido puede ocupar varias filas (una por producto): agrupamos por ID
    const porId = new Map<string, Pedido>();
    for (const r of registros) {
      const id = String(r["id pedido"] ?? "").trim();
      if (!id) continue;
      const fila = r._fila as number;
      const sku = String(r.sku ?? "").trim() || null;
      const cantidad = numero(r.cantidad, "Cantidad", fila, this.id);
      const precio = numero(r["precio unitario"], "Precio unitario", fila, this.id);
      const estado = normalizar(r.estado) as EstadoPedido;
      const pedido = porId.get(id) ?? {
        fuente: this.id,
        id,
        fecha: fechaISO(r.fecha),
        estado: ESTADOS_PEDIDO.includes(estado) ? estado : "pendiente",
        total: 0,
        moneda: this.moneda,
        comprador: String(r.cliente ?? "").trim(),
        items: [],
      };
      pedido.items.push({ sku, titulo: (sku && titulos.get(sku)) || sku || "", cantidad, precioUnitario: precio });
      pedido.total += cantidad * precio;
      porId.set(id, pedido);
    }
    return [...porId.values()].filter((p) =>
      (!filtro.estado || p.estado === filtro.estado) && (!filtro.desde || p.fecha >= filtro.desde));
  }

  // ---------- Lectura puntual ----------
  async obtenerProducto(idExterno: string): Promise<Producto> {
    const p = (await this.listarProductos()).find((x) => x.idExterno.toUpperCase() === idExterno.toUpperCase());
    if (!p) throw new ErrorFuente(this.id, `No existe el SKU ${idExterno} en la pestaña Productos.`, 404);
    return p;
  }

  // ---------- Escritura (solo desde el ejecutor) ----------
  async actualizarPrecio(idExterno: string, precio: number): Promise<void> {
    await this.escribirCampo(idExterno, "precio", precio);
  }

  async actualizarStock(idExterno: string, stock: number): Promise<void> {
    await this.escribirCampo(idExterno, "stock", stock);
  }

  /** Busca la fila del SKU y la columna por nombre, y escribe solo esa celda. */
  private async escribirCampo(sku: string, columna: "precio" | "stock", valor: number): Promise<void> {
    if (!this.cliente.escribir) throw new ErrorFuente(this.id, "La planilla está configurada como solo lectura.");
    const filas = await this.filas("Productos!A:Z");
    const encabezados = (filas[0] ?? []).map(normalizar);
    const colSku = encabezados.indexOf("sku");
    const colCampo = encabezados.indexOf(columna);
    if (colSku < 0 || colCampo < 0) throw new ErrorFuente(this.id, `La pestaña Productos no tiene las columnas SKU y ${columna}.`);
    const coincidencias = filas.map((f, i) => ({ f, i })).filter(({ f, i }) => i > 0 && String(f[colSku] ?? "").trim().toUpperCase() === sku.toUpperCase());
    if (coincidencias.length !== 1) {
      throw new ErrorFuente(this.id, coincidencias.length ? `El SKU ${sku} aparece ${coincidencias.length} veces: no sé cuál fila cambiar.` : `No existe el SKU ${sku}.`);
    }
    await this.cliente.escribir(`Productos!${letraColumna(colCampo)}${coincidencias[0].i + 1}`, valor);
  }
}
