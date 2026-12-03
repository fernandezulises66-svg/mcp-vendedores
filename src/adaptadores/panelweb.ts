/**
 * ADAPTADOR PANEL WEB: un canal SIN API, operado con navegador.
 *
 *  - Lecturas: código determinístico (Playwright) sobre las páginas del panel. Son rápidas, baratas
 *    y exactas; las consulta seguido el agente de atención y el ejecutor antes de escribir.
 *  - Escrituras: el AGENTE DE NAVEGADOR ejecuta la tarea aprobada, con un validador que solo deja
 *    salir el envío exacto. Después el código vuelve a leer y VERIFICA que el cambio se vea.
 *
 * Usá esta fuente EN LUGAR de "marketplace" (en el mock leen los mismos datos: tenerlas a las dos
 * sería contar dos veces el mismo canal).
 */
import type { Capacidad, DetalleProducto, Pregunta, Producto } from "../modelo.js";
import { type Adaptador, ErrorFuente } from "./tipos.js";
import { Navegador } from "../navegador/navegador.js";
import { type OpcionesWeb, ejecutarTareaWeb } from "../navegador/escritor.js";
import { validadorPrecio, validadorRespuesta, validadorStock } from "../navegador/tareas.js";

// Scripts que corren DENTRO de la página (texto JS: el transpilador no los toca)
const EXTRAER_PUBLICACIONES = `[...document.querySelectorAll("tbody tr")].map((tr) => {
  const td = tr.querySelectorAll("td"); const a = td[0].querySelector("a");
  return { id: a.getAttribute("href").split("/").pop(), titulo: a.innerText.trim(),
    mute: td[0].querySelector(".mute").innerText, precio: td[1].innerText, stock: td[2].innerText, estado: td[3].innerText };
})`;
const EXTRAER_FICHA = `({ titulo: document.querySelector("h1").innerText.trim(),
  mute: document.querySelector("main p.mute").innerText,
  descripcion: (document.querySelector("h2 + p") || {}).innerText || "",
  precio: document.querySelector("#precio").value, stock: document.querySelector("#stock").value })`;
const EXTRAER_PREGUNTAS = `[...document.querySelectorAll(".pregunta")].map((d) => {
  const a = d.querySelector('a[href*="/preguntas/"]'); const resp = [...d.querySelectorAll("p.mute")].find((p) => p.innerText.startsWith("Tu respuesta:"));
  return { cabecera: d.querySelector("div.mute").innerText, texto: d.querySelector("p").innerText,
    id: a ? a.getAttribute("href").split("/").pop() : null, respuesta: resp ? resp.innerText.replace(/^Tu respuesta:\\s*/, "") : null };
})`;
const EXTRAER_PREGUNTA = `({ titulo: document.querySelector("h1").innerText.replace(/^Pregunta sobre:\\s*/, "").trim(),
  fecha: document.querySelector(".pregunta .mute").innerText, texto: document.querySelector(".pregunta p").innerText,
  respondida: (document.querySelector("p.ok") || {}).innerText || null })`;

const pesos = (s: string) => Number(s.replace(/[^\d,]/g, "").replace(",", "."));
const skuDe = (mute: string) => { const m = /SKU (\S+)/.exec(mute); return m && m[1] !== "—" ? m[1] : null; };
/** "29/11/26, 21:14" -> "2026-11-29T21:14:00-03:00" */
const fechaPanel = (s: string) => {
  const m = /(\d{1,2})\/(\d{1,2})\/(\d{2,4}),?\s+(\d{1,2}):(\d{2})/.exec(s);
  if (!m) return s;
  const anio = m[3].length === 2 ? `20${m[3]}` : m[3];
  return `${anio}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}T${m[4].padStart(2, "0")}:${m[5]}:00-03:00`;
};

export class AdaptadorPanelWeb implements Adaptador {
  readonly id = "panelweb";
  readonly nombre = "Panel web de vendedor (sin API, por navegador)";
  readonly capacidades: ReadonlySet<Capacidad> = new Set<Capacidad>([
    "productos", "detalle_producto", "preguntas", "responder_preguntas", "editar_precio", "editar_stock",
  ]);
  private lector: Promise<Navegador> | null = null;
  private cola: Promise<unknown> = Promise.resolve();   // una sola pestaña: las lecturas van de a una

  constructor(private readonly op: OpcionesWeb) {}

  /**
   * Abre una página del panel y corre un script de extracción, como UNA operación atómica.
   * El agente puede pedir varias cosas a la vez (ej. tres fichas en paralelo): sin la cola,
   * las navegaciones sobre la misma pestaña se pisan (net::ERR_ABORTED).
   */
  private leer<T>(ruta: string, script: string): Promise<T> {
    const op = this.cola.then(async () => (await this.pagina(ruta)).evaluate(script) as Promise<T>);
    this.cola = op.catch(() => {});   // un error no traba las lecturas siguientes
    return op;
  }

  /** Navegador de LECTURA, abierto una vez y reutilizado (con la sesión iniciada por el código). */
  private async pagina(ruta: string) {
    this.lector ??= (async () => {
      const nav = await Navegador.abrir({ base: this.op.base, prefijo: "/vendedores", modo: "lectura", ejecutable: this.op.ejecutable, canal: this.op.canal });
      await nav.iniciarSesion(this.op.usuario, this.op.clave);
      return nav;
    })().catch((e) => { this.lector = null; throw new ErrorFuente(this.id, `No se pudo abrir el panel: ${e instanceof Error ? e.message : e}`); });
    const nav = await this.lector;
    const res = await nav.page.goto(`${this.op.base}${ruta}`);
    if (new URL(nav.page.url()).pathname.endsWith("/login")) {   // la sesión venció: el código vuelve a entrar
      await nav.iniciarSesion(this.op.usuario, this.op.clave);
      await nav.page.goto(`${this.op.base}${ruta}`);
    } else if (res && res.status() === 404) {
      throw new ErrorFuente(this.id, `No existe: ${ruta}`, 404);
    }
    return nav.page;
  }

  async listarProductos(): Promise<Producto[]> {
    const filas = await this.leer<any[]>("/vendedores/publicaciones", EXTRAER_PUBLICACIONES);
    return filas.map((f) => ({
      fuente: this.id, idExterno: f.id, sku: skuDe(f.mute), titulo: f.titulo, precio: pesos(f.precio), moneda: "ARS",
      stock: Number(f.stock), estado: /activa/i.test(f.estado) ? "activo" : "pausado",
    }));
  }

  async obtenerProducto(id: string): Promise<Producto> {
    return this.productoDeFicha(id, await this.leer<any>(`/vendedores/publicaciones/${id}`, EXTRAER_FICHA));
  }

  private productoDeFicha(id: string, f: any): Producto {
    return { fuente: this.id, idExterno: id, sku: skuDe(f.mute), titulo: f.titulo, precio: Number(f.precio), moneda: "ARS",
      stock: Number(f.stock), estado: /Activa/.test(f.mute) ? "activo" : "pausado" };
  }

  async detalleProducto(id: string): Promise<DetalleProducto> {
    const f = await this.leer<any>(`/vendedores/publicaciones/${id}`, EXTRAER_FICHA);
    return { ...this.productoDeFicha(id, f), descripcion: f.descripcion };
  }

  async listarPreguntas(filtro: { estado?: "pendiente" | "respondida" }): Promise<Pregunta[]> {
    const productos = await this.listarProductos();
    const deTitulo = (t: string) => productos.find((p) => p.titulo === t);
    const leer = async (respondidas: boolean) => {
      const items = await this.leer<any[]>(`/vendedores/preguntas${respondidas ? "?estado=respondidas" : ""}`, EXTRAER_PREGUNTAS);
      return items.map((q): Pregunta => {
        const corte = q.cabecera.lastIndexOf(" · ");
        const titulo = q.cabecera.slice(0, corte), prod = deTitulo(titulo);
        return { fuente: this.id, id: String(q.id ?? "?"), idProducto: prod?.idExterno ?? "", sku: prod?.sku ?? null,
          tituloProducto: titulo, texto: q.texto, fecha: fechaPanel(q.cabecera.slice(corte + 3)),
          estado: respondidas ? "respondida" : "pendiente", ...(q.respuesta && { respuesta: q.respuesta }) };
      });
    };
    if (filtro.estado === "pendiente") return leer(false);
    if (filtro.estado === "respondida") return leer(true);
    return [...(await leer(false)), ...(await leer(true))];
  }

  async obtenerPregunta(id: string): Promise<Pregunta> {
    const q = await this.leer<any>(`/vendedores/preguntas/${id}`, EXTRAER_PREGUNTA);
    const prod = (await this.listarProductos()).find((p) => p.titulo === q.titulo);
    return { fuente: this.id, id, idProducto: prod?.idExterno ?? "", sku: prod?.sku ?? null, tituloProducto: q.titulo,
      texto: q.texto, fecha: fechaPanel(q.fecha), estado: q.respondida ? "respondida" : "pendiente",
      ...(q.respondida && { respuesta: String(q.respondida).replace(/^Respondida:\s*/, "") }) };
  }

  // ---------- Escritura: agente de navegador + verificación del código ----------

  private async tarea(instruccion: string, ruta: string, validar: Parameters<typeof ejecutarTareaWeb>[1]["validar"], verificar: () => Promise<string | null>) {
    const r = await ejecutarTareaWeb(this.op, { instruccion, ruta, validar });
    const problema = await verificar();   // la verdad la dice el panel, no lo que cuenta el agente
    if (problema) {
      const extra = r.bloqueadas.length ? ` El navegador bloqueó: ${r.bloqueadas.join("; ")}.` : "";
      throw new ErrorFuente(this.id, `El agente de navegador no completó la tarea (${problema}). Dijo: ${r.detalle}.${extra}`);
    }
  }

  async actualizarStock(id: string, stock: number): Promise<void> {
    const actual = await this.obtenerProducto(id);
    await this.tarea(`En la publicación ${id}, cambiá el stock disponible a ${stock}. El precio queda igual.`,
      `/vendedores/publicaciones/${id}`, validadorStock(id, stock, actual.precio),
      async () => { const p = await this.obtenerProducto(id); return p.stock === stock ? null : `el stock quedó en ${p.stock}`; });
  }

  async actualizarPrecio(id: string, precio: number): Promise<void> {
    const actual = await this.obtenerProducto(id);
    await this.tarea(`En la publicación ${id}, cambiá el precio a ${precio}. El stock queda igual.`,
      `/vendedores/publicaciones/${id}`, validadorPrecio(id, precio, actual.stock),
      async () => { const p = await this.obtenerProducto(id); return p.precio === precio ? null : `el precio quedó en ${p.precio}`; });
  }

  async responderPregunta(id: string, texto: string): Promise<void> {
    await this.tarea(`Respondé la pregunta ${id} con este texto exacto, sin cambiarle nada:\n"""${texto}"""`,
      `/vendedores/preguntas/${id}`, validadorRespuesta(id, texto),
      async () => { const q = await this.obtenerPregunta(id); return q.estado === "respondida" && q.respuesta?.trim() === texto.trim() ? null : "la pregunta no quedó respondida con ese texto"; });
  }
}
