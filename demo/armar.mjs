// Arma demo/index.html a partir de plantilla.html + datos-demo.json (extractos de corridas reales).
// Uso: node demo/armar.mjs [URL_DEL_REPO]
import { readFileSync, writeFileSync } from "node:fs";
const aqui = new URL(".", import.meta.url);
const plantilla = readFileSync(new URL("plantilla.html", aqui), "utf-8");
const datos = readFileSync(new URL("datos-demo.json", aqui), "utf-8");
const repo = process.argv[2] ?? "https://github.com/fernandezulises66-svg/mcp-vendedores";
// </ dentro del JSON cerraría el <script>: lo escapamos
const html = plantilla.replace("__DATOS__", () => JSON.stringify(JSON.parse(datos)).replace(/</g, "\\u003c")).replace("__GITHUB__", repo);
writeFileSync(new URL("index.html", aqui), html, "utf-8");
console.log(`demo/index.html listo (${(html.length / 1024).toFixed(0)} KB) · repo: ${repo}`);
