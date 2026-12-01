/**
 * Tests sin red: el adaptador de Sheets con un lector falso (los mismos datos que la
 * planilla de ejemplo) y la comparación entre canales con productos fijos.
 *
 * Uso: npm test
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { AdaptadorSheets, fechaISO, type LectorRangos } from "../src/adaptadores/sheets.js";
import { compararCanales } from "../src/comparar.js";
import type { Producto } from "../src/modelo.js";

const HOJAS: Record<string, unknown[][]> = {
  "Productos!A:Z": [
    ["SKU", "Producto", "Precio (ARS)", "Stock", "Estado"],
    ["TERMO-1L", "Termo de acero inoxidable 1 L", 38999, 9, "activo"],
    ["", "Fila sin SKU: se ignora", 100, 1, "activo"],
    ["SET-MATERO", "Set matero completo", 42500, 2, "Activo"],
  ],
  "Pedidos!A:Z": [
    ["ID pedido", "Fecha", "Estado", "Cliente", "SKU", "Cantidad", "Precio unitario (ARS)", "Total (ARS)"],
    ["P-1", "2026-11-30", "pagado", "Ana", "TERMO-1L", 1, 38999, 38999],
    ["P-1", "2026-11-30", "pagado", "Ana", "SET-MATERO", 2, 42500, 85000],   // mismo pedido, otra línea
    ["P-0", "2026-11-20", "raro", "Beto", "TERMO-1L", 1, 38999, 38999],      // estado desconocido
  ],
};
const lectorFalso: LectorRangos = async (rango) => HOJAS[rango] ?? [];
const clienteFalso = { leer: lectorFalso };

test("lee productos por nombre de columna e ignora filas sin SKU", async () => {
  const productos = await new AdaptadorSheets(clienteFalso).listarProductos();
  assert.equal(productos.length, 2);
  assert.deepEqual(productos[0], {
    fuente: "sheets", idExterno: "TERMO-1L", sku: "TERMO-1L", titulo: "Termo de acero inoxidable 1 L",
    precio: 38999, moneda: "ARS", stock: 9, estado: "activo",
  });
  assert.equal(productos[1].estado, "activo");   // "Activo" con mayúscula también vale
});

test("agrupa las líneas de un mismo pedido y suma el total", async () => {
  const pedidos = await new AdaptadorSheets(clienteFalso).listarPedidos({});
  const p1 = pedidos.find((p) => p.id === "P-1")!;
  assert.equal(p1.items.length, 2);
  assert.equal(p1.total, 38999 + 2 * 42500);
  assert.equal(p1.items[1].titulo, "Set matero completo");   // título tomado de Productos
  assert.equal(pedidos.find((p) => p.id === "P-0")!.estado, "pendiente");
});

test("filtra pedidos por fecha y estado", async () => {
  const a = new AdaptadorSheets(clienteFalso);
  assert.deepEqual((await a.listarPedidos({ desde: "2026-11-25" })).map((p) => p.id), ["P-1"]);
  assert.deepEqual((await a.listarPedidos({ estado: "pendiente" })).map((p) => p.id), ["P-0"]);
});

test("avisa qué columna falta", async () => {
  const sinStock: LectorRangos = async () => [["SKU", "Producto", "Precio"]];
  await assert.rejects(new AdaptadorSheets({ leer: sinStock }).listarProductos(), /no tiene las columnas: stock/);
});

test("avisa en qué fila hay un número inválido", async () => {
  const roto: LectorRangos = async () => [["SKU", "Producto", "Precio", "Stock"], ["X", "Algo", "caro", 1]];
  await assert.rejects(new AdaptadorSheets({ leer: roto }).listarProductos(), /Fila 2: "Precio" no es un número/);
});

const prod = (fuente: string, sku: string | null, stock: number, precio: number, estado: Producto["estado"] = "activo"): Producto =>
  ({ fuente, idExterno: `${fuente}-${sku}`, sku, titulo: sku ?? "sin sku", precio, moneda: "ARS", stock, estado });

test("compararCanales marca stock, precio, estado y faltantes", () => {
  const r = compararCanales([
    prod("marketplace", "TERMO-1L", 12, 38999), prod("sheets", "termo-1l", 9, 38999),          // stock distinto (SKU sin distinguir mayúsculas)
    prod("marketplace", "LAMP-LED", 25, 27800), prod("sheets", "LAMP-LED", 25, 26500),          // precio distinto
    prod("marketplace", "SET-MATERO", 0, 42500, "pausado"), prod("sheets", "SET-MATERO", 2, 42500), // estado y stock
    prod("marketplace", "MOCH-25L", 7, 54900), prod("sheets", "MOCH-25L", 7, 54900),            // igual
    prod("sheets", "VASO-TERM", 15, 18900),                                                     // falta en marketplace
    prod("marketplace", null, 1, 1),                                                            // sin SKU
  ], ["marketplace", "sheets"]);
  assert.deepEqual(r.resumen, { skus: 5, con_diferencias: 4, stock_distinto: 2, precio_distinto: 1, falta_en_alguna_fuente: 1, productos_sin_sku: 1, stock_sin_control: 0 });
  assert.deepEqual(r.conDiferencias.find((c) => c.sku === "VASO-TERM")!.falta_en, ["marketplace"]);
  assert.ok(r.conDiferencias.find((c) => c.sku === "SET-MATERO")!.estado_distinto);
  assert.ok(!r.conDiferencias.some((c) => c.sku === "MOCH-25L"));
});

test("fechaISO entiende fechas reales, texto ISO y formato argentino", () => {
  assert.equal(fechaISO(46356), "2026-11-30");          // número de serie de Sheets
  assert.equal(fechaISO("2026-11-30"), "2026-11-30");
  assert.equal(fechaISO("30/11/2026"), "2026-11-30");
  assert.equal(fechaISO("1/2/2026"), "2026-02-01");     // día/mes, como se escribe en Argentina
});

test("escribe solo la celda del SKU, buscando la columna por nombre", async () => {
  const escrituras: [string, unknown][] = [];
  const a = new AdaptadorSheets({ leer: lectorFalso, escribir: async (c, v) => { escrituras.push([c, v]); } });
  assert.ok(a.capacidades.has("editar_stock"));
  await a.actualizarStock("set-matero", 5);       // fila 4 (hay una fila sin SKU en el medio), columna D
  await a.actualizarPrecio("TERMO-1L", 40000);    // fila 2, columna C
  assert.deepEqual(escrituras, [["Productos!D4", 5], ["Productos!C2", 40000]]);
});

test("sin escritor, la planilla es de solo lectura", async () => {
  const a = new AdaptadorSheets(clienteFalso);
  assert.ok(!a.capacidades.has("editar_precio"));
  await assert.rejects(a.actualizarPrecio("TERMO-1L", 1), /solo lectura/);
});
