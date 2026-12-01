/**
 * Tests sin red del adaptador de Tiendanube: un fetch falso que responde como la API real
 * (variantes, multilenguaje, 404 al pasarse de página, 429 por límite, 403 por permisos).
 *
 * Uso: npm test
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { AdaptadorTiendanube, htmlATexto } from "../src/adaptadores/tiendanube.js";
import { compararCanales } from "../src/comparar.js";

interface Llamada { metodo: string; url: string; headers: Record<string, string>; cuerpo?: any }

const PRODUCTOS = [
  {
    id: 11, published: true, canonical_url: "https://demo.mitiendanube.com/productos/termo",
    name: { es: "Termo acero 1 L" }, description: { es: "<p>Acero inoxidable.</p><ul><li>Color negro</li></ul>" },
    variants: [{ id: 111, price: "38999.00", stock: 12, sku: "TERMO-1L", values: [] }],
  },
  {
    id: 22, published: true, name: { es: "Lámpara LED" }, description: { es: "" },
    variants: [{ id: 221, price: "26500.00", stock: null, sku: "LAMP-LED", values: [] }],
  },
  {
    id: 33, published: false, name: { es: "Mate", pt: "Cuia" }, description: { es: "" },
    variants: [
      { id: 331, price: "15999.00", stock: 4, sku: "MATE-NEGRO", values: [{ es: "Negro" }] },
      { id: 332, price: "15999.00", stock: 0, sku: null, values: [{ es: "Marrón" }] },
    ],
  },
];

const PEDIDOS = [
  { id: 9001, number: 101, created_at: "2026-11-29T10:00:00+0000", status: "open", payment_status: "paid", shipping_status: "unpacked",
    total: "38999.00", currency: "ARS", contact_name: "Ana", products: [{ sku: "TERMO-1L", name: "Termo acero 1 L", quantity: 1, price: "38999.00" }] },
  { id: 9002, number: 102, created_at: "2026-11-28T10:00:00+0000", status: "cancelled", payment_status: "voided", shipping_status: "unpacked",
    total: "15999.00", currency: "ARS", contact_name: "Beto", products: [] },
  { id: 9003, number: 103, created_at: "2026-11-27T10:00:00+0000", status: "closed", payment_status: "paid", shipping_status: "shipped",
    total: "1.00", currency: "ARS", contact_name: "Caro", products: [] },
];

const json = (status: number, cuerpo: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(cuerpo), { status, headers: { "content-type": "application/json", ...headers } });

/** API falsa: devuelve el adaptador, las llamadas que recibió y los productos (para ver las escrituras). */
function armar(opciones: { porPagina?: number; limite429?: number; sinPermisoEscritura?: boolean } = {}) {
  const llamadas: Llamada[] = [];
  const esperas: number[] = [];
  let pendientes429 = opciones.limite429 ?? 0;
  const productos = structuredClone(PRODUCTOS);

  const fetchFalso = (async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    const cuerpo = init?.body ? JSON.parse(String(init.body)) : undefined;
    llamadas.push({ metodo: init?.method ?? "GET", url: u.pathname + u.search, headers: init?.headers as Record<string, string>, cuerpo });
    if (pendientes429 > 0) { pendientes429--; return json(429, { message: "Too many" }, { "x-rate-limit-reset": "700" }); }
    const ruta = u.pathname.replace("/v1/123", "");
    const pagina = Number(u.searchParams.get("page") ?? 1);
    const porPagina = Number(u.searchParams.get("per_page") ?? 30);

    if (ruta === "/store") return json(200, { main_currency: "ARS" });
    if (ruta === "/products" || ruta === "/orders") {
      const lista = ruta === "/products" ? productos : PEDIDOS;
      const trozo = lista.slice((pagina - 1) * porPagina, pagina * porPagina);
      return trozo.length ? json(200, trozo)
        : json(404, { code: 404, message: "Not Found", description: `Last page is ${Math.ceil(lista.length / porPagina)}` });
    }
    const m = /^\/products\/(\d+)(?:\/variants\/(stock|\d+))?$/.exec(ruta);
    if (m) {
      const p = productos.find((x) => String(x.id) === m[1]);
      if (!p) return json(404, { code: 404 });
      if (!m[2]) return json(200, p);
      if (opciones.sinPermisoEscritura) return json(403, { code: 403, message: "Forbidden" });
      if (m[2] === "stock") {
        const v = p.variants.find((x) => x.id === cuerpo.id)!;
        v.stock = cuerpo.value;
        return json(200, [v]);
      }
      const v = p.variants.find((x) => String(x.id) === m[2]);
      if (!v) return json(404, { code: 404 });
      Object.assign(v, cuerpo);
      return json(200, v);
    }
    return json(404, { code: 404 });
  }) as typeof fetch;

  const adaptador = new AdaptadorTiendanube({
    storeId: "123", token: "tok", userAgent: "mcp-vendedores (yo@ejemplo.com)",
    fetch: fetchFalso, esperar: async (ms) => { esperas.push(ms); }, porPagina: opciones.porPagina,
  });
  return { adaptador, llamadas, esperas, productos };
}

test("cada variante es un producto: SKU, precio en número, multilenguaje y publicado", async () => {
  const { adaptador, llamadas } = armar();
  const productos = await adaptador.listarProductos();
  assert.equal(productos.length, 4);   // 1 + 1 + 2 variantes
  assert.deepEqual(productos[0], {
    fuente: "tiendanube", idExterno: "11:111", sku: "TERMO-1L", titulo: "Termo acero 1 L",
    precio: 38999, moneda: "ARS", stock: 12, estado: "activo", url: "https://demo.mitiendanube.com/productos/termo",
  });
  const mate = productos.find((p) => p.idExterno === "33:331")!;
  assert.equal(mate.titulo, "Mate (Negro)");
  assert.equal(mate.estado, "pausado");                     // published: false
  assert.equal(productos.find((p) => p.idExterno === "33:332")!.sku, null);
  // Headers que exige Tiendanube
  assert.equal(llamadas[0].headers.Authentication, "bearer tok");
  assert.equal(llamadas[0].headers["User-Agent"], "mcp-vendedores (yo@ejemplo.com)");
});

test("recorre todas las páginas y corta con el 404 de 'última página'", async () => {
  const paginasPedidas = (llamadas: Llamada[]) => llamadas.filter((l) => l.url.startsWith("/v1/123/products?"))
    .map((l) => new URL("http://x" + l.url).searchParams.get("page"));
  // 3 productos de a 2: página 1 llena, página 2 corta -> no pide la 3
  const a = armar({ porPagina: 2 });
  assert.equal((await a.adaptador.listarProductos()).length, 4);
  assert.deepEqual(paginasPedidas(a.llamadas), ["1", "2"]);
  // 3 productos de a 3: página 1 llena, la 2 no existe (404) -> termina sin error
  const b = armar({ porPagina: 3 });
  assert.equal((await b.adaptador.listarProductos()).length, 4);
  assert.deepEqual(paginasPedidas(b.llamadas), ["1", "2"]);
});

test("stock null = ilimitado: no se traduce a un número comparable", async () => {
  const { adaptador } = armar();
  const lamp = (await adaptador.listarProductos()).find((p) => p.sku === "LAMP-LED")!;
  assert.equal(lamp.stockIlimitado, true);
  const r = compararCanales([
    lamp,
    { fuente: "sheets", idExterno: "LAMP-LED", sku: "LAMP-LED", titulo: "Lámpara", precio: 26500, moneda: "ARS", stock: 25, estado: "activo" },
  ], ["tiendanube", "sheets"]);
  const c = r.comparaciones[0];
  assert.equal(c.stock_distinto, false);                    // no es una diferencia de stock...
  assert.deepEqual(c.stock_sin_control_en, ["tiendanube"]); // ...pero se avisa
  assert.equal(c.por_fuente[0].stock, "ilimitado");
  assert.equal(r.resumen.con_diferencias, 1);
});

test("pedidos: número visible, estados traducidos y filtro por estado", async () => {
  const { adaptador } = armar();
  const pedidos = await adaptador.listarPedidos({});
  assert.deepEqual(pedidos.map((p) => [p.id, p.estado]), [["101", "pagado"], ["102", "cancelado"], ["103", "enviado"]]);
  assert.deepEqual(pedidos[0].items, [{ sku: "TERMO-1L", titulo: "Termo acero 1 L", cantidad: 1, precioUnitario: 38999 }]);
  assert.equal((await adaptador.listarPedidos({ estado: "cancelado" })).length, 1);
});

test("detalle: la descripción HTML llega como texto plano", async () => {
  const { adaptador } = armar();
  const d = await adaptador.detalleProducto("11:111");
  assert.equal(d.descripcion, "Acero inoxidable.\n- Color negro");
  assert.equal(htmlATexto("Hola&nbsp;<b>mundo</b><br>chau"), "Hola mundo\nchau");
});

test("ante un 429 espera lo que indica la API y reintenta", async () => {
  const { adaptador, esperas } = armar({ limite429: 2 });
  const p = await adaptador.obtenerProducto("11:111");
  assert.equal(p.stock, 12);
  assert.deepEqual(esperas, [700, 700]);
});

test("escribe precio en la variante y stock con el endpoint de stock", async () => {
  const { adaptador, llamadas, productos } = armar();
  await adaptador.actualizarPrecio("11:111", 41000);
  await adaptador.actualizarStock("11:111", 9);
  assert.deepEqual(llamadas.at(-2), { metodo: "PUT", url: "/v1/123/products/11/variants/111",
    headers: llamadas.at(-2)!.headers, cuerpo: { price: "41000.00" } });
  assert.deepEqual(llamadas.at(-1)!.cuerpo, { action: "replace", value: 9, id: 111 });
  assert.equal(productos[0].variants[0].price, "41000.00");
  assert.equal(productos[0].variants[0].stock, 9);
});

test("sin permiso de escritura, el error dice qué revisar", async () => {
  const { adaptador } = armar({ sinPermisoEscritura: true });
  await assert.rejects(adaptador.actualizarStock("11:111", 9), /Perfiles de acceso/);
});

test("id mal formado o variante inexistente: error claro", async () => {
  const { adaptador } = armar();
  await assert.rejects(adaptador.obtenerProducto("TERMO-1L"), /idProducto:idVariante/);
  await assert.rejects(adaptador.obtenerProducto("11:999"), /no tiene la variante 999/);
});

test("en solo lectura no declara las capacidades de edición", () => {
  const ro = new AdaptadorTiendanube({ storeId: "1", token: "t", userAgent: "x", escritura: false });
  assert.equal(ro.capacidades.has("editar_stock"), false);
  assert.equal(ro.capacidades.has("productos"), true);
  assert.equal(ro.capacidades.has("preguntas"), false);
});
