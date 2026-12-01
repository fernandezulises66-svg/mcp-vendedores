/**
 * PANEL WEB DE VENDEDOR SIMULADO (para el agente de navegador).
 *
 * Es el "sitio sin API": un panel con login, publicaciones y preguntas, como el de un
 * marketplace real. Usa los MISMOS datos en memoria que la API simulada, así lo que el
 * agente cambie desde el navegador se puede verificar por la API (y viceversa).
 *
 * Rutas (todas bajo /vendedores):
 *   GET  /login                      formulario de ingreso
 *   POST /login                      usuario + clave -> cookie de sesión
 *   GET  /publicaciones              listado con precio, stock y estado
 *   GET  /publicaciones/:id          ficha + formulario de precio y stock
 *   POST /publicaciones/:id          guarda precio y stock (con token anti-CSRF)
 *   GET  /preguntas[?estado=...]     preguntas sin responder (o respondidas)
 *   GET  /preguntas/:id              pregunta + formulario de respuesta
 *   POST /preguntas/:id              publica la respuesta
 *   POST /salir                      cierra la sesión
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";

const USUARIO = process.env.PANEL_WEB_USUARIO ?? "vendedor@demo.com";
const CLAVE = process.env.PANEL_WEB_CLAVE ?? "demo1234";
const sesiones = new Map<string, { csrf: string }>();

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const pesos = (n: number) => `$ ${Math.round(n).toLocaleString("es-AR")}`;
const fecha = (iso: string) => new Date(iso).toLocaleString("es-AR", { dateStyle: "short", timeStyle: "short", hourCycle: "h23" });

function pagina(titulo: string, cuerpo: string, conMenu = true): string {
  return `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><title>${esc(titulo)} · Centro de vendedores</title>
<style>
body{font-family:system-ui,sans-serif;margin:0;background:#f5f5f5;color:#222}
header{background:#ffe600;padding:12px 24px;display:flex;gap:24px;align-items:center}
header strong{margin-right:auto}header a{color:#222;text-decoration:none}header form{margin:0}
main{max-width:960px;margin:24px auto;background:#fff;padding:24px;border-radius:6px}
table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:8px;border-bottom:1px solid #eee}
.estado-paused{color:#b00}.ok{background:#e6f7e6;padding:8px 12px;border-radius:4px}.error{background:#fde8e8;padding:8px 12px;border-radius:4px}
label{display:block;margin:12px 0 4px}input,textarea{font:inherit;padding:6px}textarea{width:100%;min-height:90px}
button{background:#3483fa;color:#fff;border:0;padding:8px 16px;border-radius:4px;font:inherit;cursor:pointer}
.pregunta{border:1px solid #eee;border-radius:6px;padding:12px;margin:12px 0}.mute{color:#777;font-size:.9em}
</style></head><body>
${conMenu ? `<header><strong>Centro de vendedores</strong>
<nav aria-label="Menú principal"><a href="/vendedores/publicaciones">Publicaciones</a> · <a href="/vendedores/preguntas">Preguntas</a></nav>
<form method="post" action="/vendedores/salir"><button type="submit">Salir</button></form></header>` : ""}
<main>${cuerpo}</main></body></html>`;
}

function html(res: ServerResponse, status: number, contenido: string, cabeceras: Record<string, string> = {}) {
  res.writeHead(status, { "content-type": "text/html; charset=utf-8", ...cabeceras });
  res.end(contenido);
}
const redirigir = (res: ServerResponse, a: string, cabeceras: Record<string, string> = {}) => {
  res.writeHead(303, { location: a, ...cabeceras });
  res.end();
};

async function formulario(req: IncomingMessage): Promise<URLSearchParams> {
  let texto = "";
  for await (const parte of req) texto += parte;
  return new URLSearchParams(texto);
}

function sesionDe(req: IncomingMessage) {
  const m = /(?:^|;\s*)sesion=([a-f0-9]+)/.exec(req.headers.cookie ?? "");
  const id = m?.[1];
  return id && sesiones.has(id) ? { id, ...sesiones.get(id)! } : null;
}

/** Atiende /vendedores/*. Devuelve false si la ruta no es del panel. */
export async function manejarPanelWeb(req: IncomingMessage, res: ServerResponse, url: URL, datos: any): Promise<boolean> {
  if (!url.pathname.startsWith("/vendedores")) return false;
  const metodo = req.method ?? "GET";
  const ruta = url.pathname.replace(/\/$/, "") || "/vendedores";

  // ---------- Login ----------
  if (ruta === "/vendedores/login") {
    if (metodo === "POST") {
      const f = await formulario(req);
      if (f.get("usuario") === USUARIO && f.get("clave") === CLAVE) {
        const id = randomBytes(16).toString("hex");
        sesiones.set(id, { csrf: randomBytes(16).toString("hex") });
        return redirigir(res, "/vendedores/publicaciones", { "set-cookie": `sesion=${id}; HttpOnly; SameSite=Lax; Path=/vendedores` }), true;
      }
      html(res, 401, pagina("Ingresar", formLogin("Usuario o clave incorrectos."), false));
      return true;
    }
    html(res, 200, pagina("Ingresar", formLogin(), false));
    return true;
  }

  const sesion = sesionDe(req);
  if (!sesion) return redirigir(res, "/vendedores/login"), true;

  if (ruta === "/vendedores/salir" && metodo === "POST") {
    sesiones.delete(sesion.id);
    return redirigir(res, "/vendedores/login", { "set-cookie": "sesion=; Max-Age=0; Path=/vendedores" }), true;
  }
  if (ruta === "/vendedores") return redirigir(res, "/vendedores/publicaciones"), true;

  // Las acciones (POST) exigen el token anti-CSRF del formulario
  let f: URLSearchParams | null = null;
  if (metodo === "POST") {
    f = await formulario(req);
    if (f.get("csrf") !== sesion.csrf) return html(res, 403, pagina("Error", `<p class="error">Formulario vencido. Volvé a cargar la página.</p>`)), true;
  }
  const csrf = `<input type="hidden" name="csrf" value="${sesion.csrf}">`;

  // ---------- Publicaciones ----------
  if (ruta === "/vendedores/publicaciones" && metodo === "GET") {
    const filas = datos.items.map((i: any) => `<tr>
      <td><a href="/vendedores/publicaciones/${i.id}">${esc(i.title)}</a><div class="mute">${i.id} · SKU ${esc(i.seller_custom_field ?? "—")}</div></td>
      <td>${pesos(i.price)}</td><td>${i.available_quantity}</td>
      <td class="estado-${i.status}">${i.status === "active" ? "Activa" : "Pausada"}</td></tr>`).join("");
    html(res, 200, pagina("Publicaciones", `<h1>Publicaciones</h1>
      <table><thead><tr><th>Publicación</th><th>Precio</th><th>Stock disponible</th><th>Estado</th></tr></thead><tbody>${filas}</tbody></table>`));
    return true;
  }

  let m = /^\/vendedores\/publicaciones\/(MLA\d+)$/.exec(ruta);
  if (m) {
    const it = datos.items.find((i: any) => i.id === m![1]);
    if (!it) return html(res, 404, pagina("No existe", `<p class="error">La publicación no existe.</p>`)), true;
    let aviso = url.searchParams.get("ok") ? `<p class="ok">Cambios guardados.</p>` : "";
    if (metodo === "POST") {
      const precio = Number(String(f!.get("precio") ?? "").replace(/\./g, "").replace(",", "."));
      const stock = Number(f!.get("stock"));
      if (!(precio > 0) || !Number.isInteger(stock) || stock < 0) {
        aviso = `<p class="error">Revisá los datos: el precio tiene que ser mayor a 0 y el stock un número entero, 0 o más.</p>`;
      } else {
        it.price = precio;
        it.available_quantity = stock;
        it.status = stock > 0 ? "active" : "paused";
        return redirigir(res, `/vendedores/publicaciones/${it.id}?ok=1`), true;
      }
    }
    html(res, 200, pagina(it.title, `<p><a href="/vendedores/publicaciones">← Publicaciones</a></p>
      <h1>${esc(it.title)}</h1><p class="mute">${it.id} · SKU ${esc(it.seller_custom_field ?? "—")} · ${it.status === "active" ? "Activa" : "Pausada"} · ${it.sold_quantity} vendidos</p>
      ${aviso}
      <h2>Descripción</h2><p>${esc(it.description)}</p>
      <h2>Precio y stock</h2>
      <form method="post">${csrf}
        <label for="precio">Precio (ARS)</label><input id="precio" name="precio" value="${it.price}">
        <label for="stock">Stock disponible</label><input id="stock" name="stock" value="${it.available_quantity}">
        <p><button type="submit">Guardar cambios</button></p>
      </form>`));
    return true;
  }

  // ---------- Preguntas ----------
  if (ruta === "/vendedores/preguntas" && metodo === "GET") {
    const respondidas = url.searchParams.get("estado") === "respondidas";
    const lista = datos.preguntas.filter((q: any) => (q.status === "ANSWERED") === respondidas);
    const titulo = (id: string) => datos.items.find((i: any) => i.id === id)?.title ?? id;
    const items = lista.map((q: any) => `<div class="pregunta">
      <div class="mute">${esc(titulo(q.item_id))} · ${fecha(q.date_created)}</div>
      <p>${esc(q.text)}</p>
      ${q.answer ? `<p class="mute">Tu respuesta: ${esc(q.answer.text)}</p>` : `<a href="/vendedores/preguntas/${q.id}">Responder</a>`}
    </div>`).join("") || `<p class="mute">No hay preguntas ${respondidas ? "respondidas" : "sin responder"}.</p>`;
    html(res, 200, pagina("Preguntas", `<h1>Preguntas ${respondidas ? "respondidas" : "sin responder"} (${lista.length})</h1>
      <p><a href="/vendedores/preguntas">Sin responder</a> · <a href="/vendedores/preguntas?estado=respondidas">Respondidas</a></p>${items}`));
    return true;
  }

  m = /^\/vendedores\/preguntas\/(\d+)$/.exec(ruta);
  if (m) {
    const q = datos.preguntas.find((p: any) => p.id === Number(m![1]));
    if (!q) return html(res, 404, pagina("No existe", `<p class="error">La pregunta no existe.</p>`)), true;
    const it = datos.items.find((i: any) => i.id === q.item_id);
    let aviso = "";
    if (metodo === "POST") {
      const texto = String(f!.get("respuesta") ?? "").trim();
      if (q.status !== "UNANSWERED") aviso = `<p class="error">Esta pregunta ya fue respondida.</p>`;
      else if (texto.length < 2) aviso = `<p class="error">Escribí una respuesta.</p>`;
      else {
        q.status = "ANSWERED";
        q.answer = { text: texto, date_created: new Date().toISOString() };
        return redirigir(res, `/vendedores/preguntas/${q.id}`), true;
      }
    }
    html(res, 200, pagina("Responder", `<p><a href="/vendedores/preguntas">← Preguntas</a></p>
      <h1>Pregunta sobre: ${esc(it?.title ?? q.item_id)}</h1>
      <div class="pregunta"><div class="mute">${fecha(q.date_created)}</div><p>${esc(q.text)}</p></div>
      ${aviso}
      ${q.answer ? `<p class="ok">Respondida: ${esc(q.answer.text)}</p>` : `<form method="post">${csrf}
        <label for="respuesta">Tu respuesta</label><textarea id="respuesta" name="respuesta"></textarea>
        <p><button type="submit">Enviar respuesta</button></p></form>`}`));
    return true;
  }

  html(res, 404, pagina("No existe", `<p class="error">Página no encontrada.</p>`));
  return true;
}

function formLogin(error = ""): string {
  return `<h1>Ingresá a tu cuenta de vendedor</h1>${error ? `<p class="error">${esc(error)}</p>` : ""}
    <form method="post" action="/vendedores/login">
      <label for="usuario">E-mail</label><input id="usuario" name="usuario" type="email" autocomplete="username">
      <label for="clave">Clave</label><input id="clave" name="clave" type="password" autocomplete="current-password">
      <p><button type="submit">Ingresar</button></p>
    </form>`;
}
