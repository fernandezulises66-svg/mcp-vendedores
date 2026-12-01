/**
 * COMPARAR CANALES: lógica pura (sin red), testeable con datos fijos.
 *
 * Agrupa los productos de todas las fuentes por SKU y marca:
 *  - stock distinto entre fuentes (riesgo de vender lo que no hay)
 *  - precio distinto
 *  - fuentes donde falta el SKU
 *  - activo en una fuente y pausado/sin stock en otra
 *  - fuentes que no controlan stock de ese SKU (stock ilimitado): no se comparan, se avisan
 */
import type { Producto } from "./modelo.js";

export interface ComparacionSku {
  sku: string;
  titulo: string;
  por_fuente: { fuente: string; id: string; stock: number | "ilimitado"; precio: number; estado: string }[];
  stock_distinto: boolean;
  precio_distinto: boolean;
  estado_distinto: boolean;
  falta_en: string[];
  stock_sin_control_en: string[];
}

export function compararCanales(productos: Producto[], fuentes: string[]) {
  const porSku = new Map<string, Producto[]>();
  let sinSku = 0;
  for (const p of productos) {
    if (!p.sku) { sinSku++; continue; }
    const clave = p.sku.trim().toUpperCase();
    porSku.set(clave, [...(porSku.get(clave) ?? []), p]);
  }

  const comparaciones: ComparacionSku[] = [...porSku.entries()].map(([sku, lista]) => {
    const presentes = new Set(lista.map((p) => p.fuente));
    return {
      sku,
      titulo: lista[0].titulo,
      por_fuente: lista.map((p) => ({
        fuente: p.fuente, id: p.idExterno, stock: p.stockIlimitado ? "ilimitado" as const : p.stock, precio: p.precio, estado: p.estado,
      })),
      // Solo se comparan las fuentes que cuentan unidades
      stock_distinto: new Set(lista.filter((p) => !p.stockIlimitado).map((p) => p.stock)).size > 1,
      precio_distinto: new Set(lista.map((p) => p.precio)).size > 1,
      estado_distinto: new Set(lista.map((p) => p.estado)).size > 1,
      falta_en: fuentes.filter((f) => !presentes.has(f)),
      stock_sin_control_en: lista.filter((p) => p.stockIlimitado).map((p) => p.fuente),
    };
  });

  const conDiferencias = comparaciones.filter((c) => c.stock_distinto || c.precio_distinto || c.estado_distinto || c.falta_en.length || c.stock_sin_control_en.length);
  return {
    resumen: {
      skus: comparaciones.length,
      con_diferencias: conDiferencias.length,
      stock_distinto: comparaciones.filter((c) => c.stock_distinto).length,
      precio_distinto: comparaciones.filter((c) => c.precio_distinto).length,
      falta_en_alguna_fuente: comparaciones.filter((c) => c.falta_en.length).length,
      stock_sin_control: comparaciones.filter((c) => c.stock_sin_control_en.length).length,
      productos_sin_sku: sinSku,
    },
    comparaciones,
    conDiferencias,
  };
}
