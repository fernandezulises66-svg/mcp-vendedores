/**
 * HTML del panel. Una sola página, sin dependencias. Todo texto que viene de los
 * datos (preguntas, respuestas, motivos) se escapa antes de insertarlo.
 */
export function pagina(token: string, fuentes: string[]): string {
  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Aprobaciones</title>
<style>
:root{color-scheme:light dark;--bg:light-dark(#f6f7f9,#111418);--card:light-dark(#fff,#1a1f26);--ink:light-dark(#14171c,#e9edf2);--mute:light-dark(#5f6875,#9aa4b1);--rule:light-dark(#e3e6ea,#2a313b);--ok:#0a8f4e;--no:#c2321f;--warn:#a96a00;--blue:#1d5bd8}
*{box-sizing:border-box;min-width:0}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
header{display:flex;flex-wrap:wrap;align-items:baseline;gap:8px 20px;padding:20px max(4vw,16px);border-bottom:1px solid var(--rule);background:var(--card)}
h1{margin:0;font-size:24px}
h2{font-size:18px;margin:28px 0 12px}
.mute{color:var(--mute)}
main{max-width:980px;margin:0 auto;padding:8px max(4vw,16px) 48px}
.card{background:var(--card);border:1px solid var(--rule);border-radius:12px;padding:16px 18px;margin-bottom:14px}
.top{display:flex;flex-wrap:wrap;gap:6px 12px;align-items:baseline}
.top b{font-size:16px}
.chip{font-size:12px;font-weight:600;padding:2px 8px;border-radius:10px;background:var(--bg);border:1px solid var(--rule);white-space:nowrap}
.aviso{margin:10px 0 0;padding:8px 10px;border-radius:8px;background:color-mix(in srgb,var(--warn) 14%,transparent);color:light-dark(#6b4300,#ffc56b);font-size:14px}
blockquote{margin:10px 0;padding:8px 12px;border-left:3px solid var(--blue);background:var(--bg);border-radius:0 8px 8px 0}
textarea{width:100%;min-height:90px;font:inherit;padding:10px;border-radius:8px;border:1px solid var(--rule);background:var(--bg);color:var(--ink)}
input[type=text]{width:100%;font:inherit;padding:8px 10px;border-radius:8px;border:1px solid var(--rule);background:var(--bg);color:var(--ink)}
.cambio{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4px 14px;padding:8px 0;border-top:1px solid var(--rule)}
.cambio .num{font-variant-numeric:tabular-nums;white-space:nowrap;text-align:right}
.acciones{display:flex;flex-wrap:wrap;gap:10px;margin-top:12px;align-items:center}
button{font:600 15px system-ui,sans-serif;min-height:40px;padding:0 18px;border-radius:20px;border:0;cursor:pointer;color:#fff}
.aprobar{background:var(--ok)}.rechazar{background:var(--no)}
button:disabled{opacity:.5;cursor:default}
button:focus-visible,textarea:focus-visible,input:focus-visible{outline:3px solid var(--blue);outline-offset:2px}
.msg{font-size:14px}
.scroll{overflow-x:auto}
table{width:100%;border-collapse:collapse;font-size:14px}
th{text-align:left;color:var(--mute);font-weight:600;border-bottom:1px solid var(--rule);padding:6px}
td{border-bottom:1px solid var(--rule);padding:8px 6px;vertical-align:top}
.e-ejecutada{color:var(--ok)}.e-fallida,.e-rechazada{color:var(--no)}.e-vencida,.e-reemplazada{color:var(--mute)}
details{margin-top:24px}
.vacio{padding:28px;text-align:center;color:var(--mute)}
</style>
</head>
<body>
<header>
  <h1>Aprobaciones</h1>
  <span class="mute" id="resumen">Cargando…</span>
  <span class="mute">Fuentes: ${fuentes.map((f) => f.replace(/[^\w-]/g, "")).join(", ") || "ninguna"}</span>
</header>
<main>
  <h2>Pendientes</h2>
  <div id="pendientes"></div>
  <h2>Historial</h2>
  <div class="scroll"><table id="historial"></table></div>
  <details><summary>Registro de auditoría</summary><div class="scroll"><table id="auditoria"></table></div></details>
</main>
<script>
{
const TOKEN = ${JSON.stringify(token)};
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const $ = (id) => document.getElementById(id);
const hace = (iso) => { const m = Math.round((Date.now() - new Date(iso)) / 60000); return m < 1 ? "recién" : m < 60 ? "hace " + m + " min" : m < 1440 ? "hace " + Math.round(m / 60) + " h" : new Date(iso).toLocaleString("es-AR"); };
const pesos = (n) => typeof n === "number" ? n.toLocaleString("es-AR") : esc(n);
const TIPO = { responder: "Responder pregunta", precio: "Cambio de precio", stock: "Cambio de stock" };
let editando = false;

async function api(ruta, opciones = {}) {
  const r = await fetch(ruta, { ...opciones, headers: { "x-panel-token": TOKEN, "content-type": "application/json" } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || ("Error " + r.status));
  return j;
}

function accionHtml(a, id) {
  if (a.tipo === "responder") {
    return '<div class="mute">Producto: ' + esc(a.producto) + ' · ' + esc(a.fuente) + '</div>' +
      '<blockquote>' + esc(a.pregunta) + '</blockquote>' +
      '<label class="mute" for="t' + id + '">Respuesta (podés editarla antes de aprobar)</label>' +
      '<textarea id="t' + id + '" maxlength="2000">' + esc(a.texto) + '</textarea>';
  }
  const pct = a.antes ? Math.round((a.despues - a.antes) / a.antes * 100) : null;
  const fmt = a.tipo === "precio" ? pesos : (n) => n;
  return '<div class="cambio"><div><b>' + esc(a.sku || a.idProducto) + '</b> · ' + esc(a.fuente) + '<br><span class="mute">' + esc(a.titulo) + '</span></div>' +
    '<div class="num">' + esc(fmt(a.antes)) + ' → <b>' + esc(fmt(a.despues)) + '</b>' + (pct !== null && a.tipo === "precio" ? '<br><span class="mute">' + (pct > 0 ? "+" : "") + pct + '%</span>' : "") + '</div></div>';
}

function tarjeta(p) {
  const tipos = [...new Set(p.acciones.map((a) => TIPO[a.tipo]))].join(" + ");
  return '<div class="card" id="p' + p.id + '">' +
    '<div class="top"><b>#' + p.id + ' · ' + esc(tipos) + '</b><span class="chip">' + p.acciones.length + ' cambio' + (p.acciones.length > 1 ? "s" : "") + '</span><span class="mute">' + hace(p.creada) + '</span></div>' +
    '<div class="mute" style="margin-top:4px">Motivo: ' + esc(p.motivo) + '</div>' +
    p.avisos.map((a) => '<div class="aviso">' + esc(a) + '</div>').join("") +
    '<div style="margin-top:10px">' + p.acciones.map((a) => accionHtml(a, p.id)).join("") + '</div>' +
    '<div style="margin-top:10px"><input type="text" id="n' + p.id + '" placeholder="Nota (opcional)" maxlength="500"></div>' +
    '<div class="acciones"><button class="aprobar" data-id="' + p.id + '" data-op="aprobar">Aprobar y ejecutar</button>' +
    '<button class="rechazar" data-id="' + p.id + '" data-op="rechazar">Rechazar</button><span class="msg" id="m' + p.id + '"></span></div></div>';
}

function filaHistorial(p) {
  const res = (p.resultados || []).map((r) => (r.ok ? "✓ " : "✗ ") + esc(r.detalle)).join("<br>");
  const cambios = p.acciones.map((a) => a.tipo === "responder" ? "Respuesta: " + esc(a.texto.slice(0, 80)) + (a.texto.length > 80 ? "…" : "") : esc(a.sku || a.idProducto) + " (" + esc(a.fuente) + ") " + esc(a.tipo) + ": " + esc(a.antes) + " → " + esc(a.despues)).join("<br>");
  return '<tr><td>#' + p.id + '</td><td class="e-' + esc(p.estado) + '">' + esc(p.estado) + '</td><td>' + cambios + '</td><td>' + (p.decision ? esc(p.decision.por) + "<br><span class='mute'>" + hace(p.decision.fecha) + "</span>" + (p.decision.nota ? "<br>" + esc(p.decision.nota) : "") : "<span class='mute'>sistema</span>") + '</td><td>' + (res || "<span class='mute'>—</span>") + '</td></tr>';
}

async function cargar() {
  if (editando) return;
  try {
    const d = await api("/api/estado");
    $("resumen").textContent = d.pendientes.length + " pendiente" + (d.pendientes.length === 1 ? "" : "s");
    $("pendientes").innerHTML = d.pendientes.map(tarjeta).join("") || '<div class="card vacio">No hay nada pendiente. Las propuestas del agente aparecen acá.</div>';
    $("historial").innerHTML = '<thead><tr><th>#</th><th>Estado</th><th>Cambios</th><th>Decisión</th><th>Resultado</th></tr></thead><tbody>' + (d.historial.map(filaHistorial).join("") || '<tr><td colspan="5" class="mute">Todavía no hay historial.</td></tr>') + '</tbody>';
    $("auditoria").innerHTML = '<thead><tr><th>Fecha</th><th>#</th><th>Evento</th><th>Actor</th></tr></thead><tbody>' + d.auditoria.map((e) => '<tr><td>' + esc(new Date(e.fecha).toLocaleString("es-AR")) + '</td><td>' + esc(e.propuesta_id ?? "") + '</td><td>' + esc(e.evento) + '</td><td>' + esc(e.actor) + '</td></tr>').join("") + '</tbody>';
  } catch (e) {
    $("resumen").textContent = "Error: " + e.message;
  }
}

document.addEventListener("focusin", (e) => { if (e.target.matches("textarea, input")) editando = true; });
document.addEventListener("focusout", (e) => { if (e.target.matches("textarea, input")) editando = false; });

document.addEventListener("click", async (e) => {
  const b = e.target.closest("button[data-op]");
  if (!b) return;
  const id = b.dataset.id, op = b.dataset.op, msg = $("m" + id);
  const cuerpo = { nota: $("n" + id)?.value || undefined };
  if (op === "aprobar" && $("t" + id)) cuerpo.texto = $("t" + id).value;
  document.querySelectorAll('#p' + id + ' button').forEach((x) => x.disabled = true);
  msg.textContent = op === "aprobar" ? "Verificando y ejecutando…" : "Rechazando…";
  try {
    const r = await api("/api/propuestas/" + id + "/" + op, { method: "POST", body: JSON.stringify(cuerpo) });
    msg.textContent = "Listo: " + r.estado + (r.resultados ? " · " + r.resultados.map((x) => (x.ok ? "✓ " : "✗ ") + x.detalle).join(" · ") : "");
  } catch (err) {
    msg.textContent = "✗ " + err.message;
    document.querySelectorAll('#p' + id + ' button').forEach((x) => x.disabled = false);
  }
  editando = false;
  setTimeout(cargar, 1500);
});

cargar();
setInterval(cargar, 5000);
}
</script>
</body>
</html>`;
}
