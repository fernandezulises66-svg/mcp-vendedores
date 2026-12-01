/**
 * CONTRATO DE UN ADAPTADOR.
 *
 * Para sumar una fuente nueva (Tiendanube, tu ERP, otra planilla) se escribe una
 * clase que cumpla esta interfaz. Las tools no cambian.
 *
 * Los métodos opcionales corresponden a capacidades: una planilla no tiene
 * "preguntas de compradores", así que no implementa listarPreguntas ni declara
 * esa capacidad. No achatamos todo al mínimo común.
 */
import type { Capacidad, DetalleProducto, EstadoPedido, Pedido, Pregunta, Producto, Reclamo } from "../modelo.js";

export interface Adaptador {
  readonly id: string;
  readonly nombre: string;
  readonly capacidades: ReadonlySet<Capacidad>;

  listarProductos(): Promise<Producto[]>;
  detalleProducto?(idExterno: string): Promise<DetalleProducto>;
  listarPreguntas?(filtro: { estado?: "pendiente" | "respondida" }): Promise<Pregunta[]>;
  listarPedidos?(filtro: { desde?: string; estado?: EstadoPedido }): Promise<Pedido[]>;
  listarReclamos?(filtro: { estado?: "abierto" | "cerrado" }): Promise<Reclamo[]>;

  // ---- Lectura puntual (para validar antes de escribir) ----
  obtenerProducto?(idExterno: string): Promise<Producto>;
  obtenerPregunta?(id: string): Promise<Pregunta>;

  // ---- Escritura: SOLO las llama el ejecutor, después de una aprobación humana ----
  responderPregunta?(id: string, texto: string): Promise<void>;
  actualizarPrecio?(idExterno: string, precio: number): Promise<void>;
  actualizarStock?(idExterno: string, stock: number): Promise<void>;
}

/** Error de una fuente puntual: así una fuente caída no tira abajo las demás. */
export class ErrorFuente extends Error {
  constructor(readonly fuente: string, mensaje: string, readonly status?: number) {
    super(`[${fuente}] ${mensaje}`);
  }
}
