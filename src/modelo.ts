/**
 * MODELO COMÚN: el idioma en el que hablan las tools.
 *
 * Cada plataforma (Mercado Libre, Tiendanube, una planilla, un ERP) tiene su
 * propio formato. Los adaptadores traducen ese formato a estos tipos, así las
 * tools y el agente no necesitan saber de dónde vienen los datos.
 */

/** Lo que una fuente sabe hacer. Las tools se registran según esto. */
export type Capacidad =
  | "productos"          // listar productos con precio y stock
  | "detalle_producto"   // descripción completa (para responder preguntas)
  | "preguntas"          // preguntas de compradores
  | "pedidos"            // ventas
  | "reclamos"           // reclamos / mediaciones
  | "responder_preguntas"
  | "editar_precio"
  | "editar_stock";

export type EstadoProducto = "activo" | "pausado" | "inactivo";

export interface Producto {
  fuente: string;          // id de la fuente: "marketplace", "sheets"...
  idExterno: string;       // id en esa plataforma (ej. MLA1001, o la fila de la planilla)
  sku: string | null;      // la clave para cruzar el mismo producto entre fuentes
  titulo: string;
  precio: number;
  moneda: string;
  stock: number;
  /** La fuente no controla stock de este producto (ej. Tiendanube con stock infinito). stock no significa nada. */
  stockIlimitado?: boolean;
  estado: EstadoProducto;
  vendidos?: number;
  url?: string;
}

export interface DetalleProducto extends Producto {
  descripcion: string;
}

export interface Pregunta {
  fuente: string;
  id: string;
  idProducto: string;
  sku: string | null;
  tituloProducto: string;
  texto: string;
  fecha: string;           // ISO 8601
  estado: "pendiente" | "respondida";
  respuesta?: string;
}

export type EstadoPedido = "pendiente" | "pagado" | "enviado" | "entregado" | "cancelado";

export interface Pedido {
  fuente: string;
  id: string;
  fecha: string;
  estado: EstadoPedido;
  total: number;
  moneda: string;
  comprador: string;
  items: { sku: string | null; titulo: string; cantidad: number; precioUnitario: number }[];
}

export interface Reclamo {
  fuente: string;
  id: string;
  idPedido: string;
  estado: "abierto" | "cerrado";
  motivo: string;
  fecha: string;
  detalle?: string;
}
