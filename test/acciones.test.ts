/**
 * Tests de la capa de acciones (sin red): validaciones, almacén y ejecutor con fuentes falsas.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { avisosDe, validarRespuesta } from "../src/acciones/validar.js";
import { Almacen } from "../src/acciones/almacen.js";
import { ejecutarPropuesta } from "../src/acciones/ejecutor.js";
import type { Accion } from "../src/acciones/tipos.js";
import type { Adaptador } from "../src/adaptadores/tipos.js";
import type { Capacidad, Producto } from "../src/modelo.js";

test("las respuestas con datos de contacto o links se rechazan", () => {
  for (const mal of [
    "Escribime al 11 5555-1234 y lo vemos",
    "mandame un mail a ventas@tienda.com",
    "Hablame por WhatsApp",
    "Mirá las fotos en https://ejemplo.com/fotos",
    "Seguinos en instagram",
  ]) assert.throws(() => validarRespuesta(mal), /datos de contacto/, mal);
  assert.equal(validarRespuesta("  ¡Hola! Sí, viene en negro. ¡Saludos!  "), "¡Hola! Sí, viene en negro. ¡Saludos!");
  assert.throws(() => validarRespuesta("   "), /vacía/);
  assert.throws(() => validarRespuesta("a".repeat(2001)), /2000/);
});

test("avisa cambios de precio grandes y stock que llega a 0", () => {
  const avisos = avisosDe([
    { tipo: "precio", fuente: "sheets", idProducto: "X", sku: "X", titulo: "", antes: 1000, despues: 1400 },
    { tipo: "precio", fuente: "sheets", idProducto: "Y", sku: "Y", titulo: "", antes: 1000, despues: 1100 },
    { tipo: "stock", fuente: "marketplace", idProducto: "Z", sku: "Z", titulo: "", antes: 3, despues: 0 },
  ]);
  assert.equal(avisos.length, 2);
  assert.match(avisos[0], /\+40%/);
  assert.match(avisos[1], /sin stock/);
});

test("una propuesta no se puede aprobar dos veces", () => {
  const db = new Almacen(":memory:");
  const p = db.crear("prueba", [{ tipo: "stock", fuente: "f", idProducto: "A", sku: "A", titulo: "", antes: 1, despues: 2 }], [], "test");
  assert.equal(p.estado, "pendiente");
  assert.equal(db.transicion(p.id, "pendiente", "aprobada", "ana"), true);
  assert.equal(db.transicion(p.id, "pendiente", "aprobada", "beto"), false);   // segundo clic / otra pestaña
  assert.equal(db.transicion(p.id, "pendiente", "rechazada", "beto"), false);
  assert.deepEqual(db.auditoria().map((e) => e.evento).reverse(), ["propuesta_creada", "estado_aprobada"]);
});

test("las pendientes viejas se vencen", () => {
  const db = new Almacen(":memory:", -1);  // límite en el futuro: cualquier pendiente ya está "vieja"
  const p = db.crear("vieja", [{ tipo: "stock", fuente: "f", idProducto: "A", sku: "A", titulo: "", antes: 1, despues: 2 }], [], "test");
  assert.equal(db.obtener(p.id)!.estado, "vencida");
});

/** Fuente falsa en memoria: productos con stock/precio que se pueden cambiar. */
function fuenteFalsa(id: string, productos: Record<string, { stock: number; precio: number }>, opciones: { fallarEscritura?: boolean } = {}): Adaptador {
  const caps: Capacidad[] = ["productos", "editar_precio", "editar_stock"];
  const aProducto = (sku: string): Producto => ({ fuente: id, idExterno: sku, sku, titulo: sku, moneda: "ARS", estado: "activo", ...productos[sku] });
  return {
    id, nombre: id, capacidades: new Set(caps),
    listarProductos: async () => Object.keys(productos).map(aProducto),
    obtenerProducto: async (sku) => aProducto(sku),
    actualizarPrecio: async (sku, precio) => { if (opciones.fallarEscritura) throw new Error("API caída"); productos[sku].precio = precio; },
    actualizarStock: async (sku, stock) => { if (opciones.fallarEscritura) throw new Error("API caída"); productos[sku].stock = stock; },
  };
}

const stock = (fuente: string, sku: string, antes: number, despues: number): Accion =>
  ({ tipo: "stock", fuente, idProducto: sku, sku, titulo: sku, antes, despues });

test("ejecuta una sincronización aprobada en todas las fuentes", async () => {
  const db = new Almacen(":memory:");
  const a = { T: { stock: 12, precio: 100 } }, b = { T: { stock: 9, precio: 100 } };
  const p = db.crear("sync", [stock("a", "T", 12, 9), stock("b", "T", 9, 9)], [], "test");
  db.transicion(p.id, "pendiente", "aprobada", "ana");
  const res = await ejecutarPropuesta({ ...db.obtener(p.id)! }, [fuenteFalsa("a", a), fuenteFalsa("b", b)], db, "ana");
  assert.ok(res.every((r) => r.ok));
  assert.equal(a.T.stock, 9);
  assert.equal(db.obtener(p.id)!.estado, "ejecutada");
});

test("si el valor cambió desde la propuesta, no ejecuta NADA", async () => {
  const db = new Almacen(":memory:");
  const a = { T: { stock: 11, precio: 100 } };      // alguien vendió uno: ya no es 12
  const b = { T: { stock: 9, precio: 100 } };
  const p = db.crear("sync", [stock("b", "T", 9, 5), stock("a", "T", 12, 5)], [], "test");
  db.transicion(p.id, "pendiente", "aprobada", "ana");
  const res = await ejecutarPropuesta(db.obtener(p.id)!, [fuenteFalsa("a", a), fuenteFalsa("b", b)], db, "ana");
  assert.equal(b.T.stock, 9);                       // la otra fuente tampoco se tocó
  assert.match(res[1].detalle, /cambió desde la propuesta \(era 12, ahora es 11\)/);
  assert.equal(db.obtener(p.id)!.estado, "fallida");
});

test("si una escritura falla, el resultado lo dice acción por acción", async () => {
  const db = new Almacen(":memory:");
  const a = { T: { stock: 12, precio: 100 } }, b = { T: { stock: 9, precio: 100 } };
  const p = db.crear("sync", [stock("a", "T", 12, 9), stock("b", "T", 9, 7)], [], "test");
  db.transicion(p.id, "pendiente", "aprobada", "ana");
  const res = await ejecutarPropuesta(db.obtener(p.id)!, [fuenteFalsa("a", a), fuenteFalsa("b", b, { fallarEscritura: true })], db, "ana");
  assert.deepEqual(res.map((r) => r.ok), [true, false]);
  assert.match(res[1].detalle, /API caída/);
  assert.equal(db.obtener(p.id)!.estado, "fallida");
});

// ---------- Conflictos con propuestas pendientes ----------
import { resolverConflictos } from "../src/acciones/conflictos.js";
import type { Propuesta } from "../src/acciones/tipos.js";

const pendiente = (id: number, acciones: Accion[]): Propuesta =>
  ({ id, creada: "2026-11-30T15:56:00Z", motivo: "", acciones, avisos: [], estado: "pendiente" });
const respuesta: Accion = { tipo: "responder", fuente: "marketplace", idPregunta: "5001", texto: "¡Hola!", pregunta: "", producto: "" };

test("sin pendientes sobre lo mismo, se crea", () => {
  const r = resolverConflictos([stock("marketplace", "TERMO-1L", 12, 9)], [pendiente(1, [stock("marketplace", "MATE", 4, 3)])], { reemplazable: true });
  assert.deepEqual(r, { tipo: "crear", reemplaza: [] });
});

test("una sincronización vieja sin el canal nuevo se reemplaza", () => {
  const vieja = pendiente(5, [stock("marketplace", "TERMO-1L", 12, 9)]);
  const nueva = [stock("marketplace", "TERMO-1L", 12, 9), stock("tiendanube", "TERMO-1L", 12, 9)];
  const r = resolverConflictos(nueva, [vieja], { reemplazable: true });
  assert.equal(r.tipo, "crear");
  assert.deepEqual(r.tipo === "crear" && r.reemplaza.map((p) => p.id), [5]);
});

test("si cambió el valor objetivo, también se reemplaza", () => {
  const r = resolverConflictos([stock("marketplace", "TERMO-1L", 12, 7)], [pendiente(5, [stock("marketplace", "TERMO-1L", 12, 9)])], { reemplazable: true });
  assert.deepEqual(r.tipo === "crear" && r.reemplaza.map((p) => p.id), [5]);
});

test("una sincronización idéntica es duplicada: no se crea otra", () => {
  const acciones = [stock("marketplace", "TERMO-1L", 12, 9), stock("tiendanube", "TERMO-1L", 12, 9)];
  const r = resolverConflictos([...acciones].reverse(), [pendiente(10, acciones)], { reemplazable: true });
  assert.equal(r.tipo, "duplicada");
});

test("lo que no es reemplazable (respuestas, cambios sueltos) sigue bloqueando", () => {
  assert.equal(resolverConflictos([respuesta], [pendiente(1, [respuesta])]).tipo, "bloqueada");
  assert.equal(resolverConflictos([stock("marketplace", "TERMO-1L", 12, 5)], [pendiente(5, [stock("marketplace", "TERMO-1L", 12, 9)])]).tipo, "bloqueada");
});

test("una pendiente que además toca otro SKU no se reemplaza", () => {
  const mezcla = pendiente(7, [stock("marketplace", "TERMO-1L", 12, 9), stock("marketplace", "MATE", 4, 3)]);
  assert.equal(resolverConflictos([stock("marketplace", "TERMO-1L", 12, 9), stock("tiendanube", "TERMO-1L", 12, 9)], [mezcla], { reemplazable: true }).tipo, "bloqueada");
});
