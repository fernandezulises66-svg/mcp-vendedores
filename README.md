# MCP para vendedores multicanal

Servidor MCP que le da a cualquier cliente de IA (Claude Desktop, Cursor, un agente propio) acceso al negocio de un vendedor que vende por varios canales: marketplaces, tienda online, planillas, ERP.

- **Modelo común:** productos, pedidos, preguntas y reclamos con el mismo formato, vengan de donde vengan. El **SKU** une el mismo producto entre fuentes.
- **Un adaptador por fuente:** cada uno traduce su plataforma al modelo común y declara qué sabe hacer. Las tools se registran según esas capacidades.
- **Falla suave:** si una fuente no responde, las demás contestan igual y el error se informa aparte.
- **Escrituras con aprobación humana:** las tools `proponer_*` no cambian nada; crean una propuesta. El vendedor la aprueba o rechaza en un panel local, un canal al que el modelo no tiene acceso. Antes de ejecutar se verifica que el valor actual siga siendo el de la propuesta; todo queda en un registro de auditoría.

## Estado

| Paso | Qué agrega | Estado |
|---|---|---|
| 1 | Núcleo, marketplace simulado, tools de lectura | ✅ |
| 2 | Adaptador Google Sheets + tools entre canales | ✅ |
| 3 | Escrituras con aprobación + auditoría | ✅ |
| 4 | Agente de atención sobre el MCP | ✅ |
| 5 | Adaptador real de Tiendanube | ✅ (probar con tu tienda) |

## Estructura

```
src/modelo.ts                 tipos comunes (Producto, Pedido, Pregunta, Reclamo, Capacidad)
src/adaptadores/tipos.ts      contrato que cumple cada adaptador
src/adaptadores/marketplace.ts adaptador para APIs con forma de Mercado Libre
src/adaptadores/sheets.ts     adaptador para una planilla de Google Sheets (Productos + Pedidos)
src/adaptadores/tiendanube.ts adaptador para la API real de Tiendanube (una variante = un producto)
src/comparar.ts               comparación entre canales por SKU (lógica pura, testeada)
src/acciones/                 propuestas, validaciones, almacén SQLite, ejecutor
src/panel/                    panel web local de aprobación
src/probar-propuestas.ts      propuestas de prueba a través del MCP
src/agente/turno.ts           agente de atención (OpenAI Agents SDK) que usa este MCP
prompts/                      instrucciones del agente y contexto de la tienda
test/                         tests sin red (npm test)
src/registro.ts               arma las fuentes activas según FUENTES
src/server.ts                 servidor MCP (stdio) y sus tools
src/probar-cliente.ts         cliente MCP de prueba
mock/servidor.ts              marketplace SIMULADO (forma de la API de Mercado Libre)
mock/datos.json               tienda de ejemplo
```

## Correrlo

```bash
npm install
cp .env.example .env          # en Windows: copy .env.example .env
npm run mock                  # terminal 1: marketplace simulado en :4000
npm run probar                # terminal 2: cliente de prueba que llama las tools
npm test                      # tests sin red
```

### Google Sheets

La planilla necesita dos pestañas con encabezados en la fila 1 (importan los nombres, no el orden):

- **Productos:** SKU, Producto, Precio, Stock, Estado (opcional)
- **Pedidos:** ID pedido, Fecha (AAAA-MM-DD), Estado, Cliente, SKU, Cantidad, Precio unitario. Un pedido con varios productos usa varias filas con el mismo ID.

Compartila como Editor con el email de una cuenta de servicio de Google y completá `SHEETS_ID` y `SHEETS_CREDENCIALES` en `.env`.

Inspector visual: `npm run build` y después `npm run inspector`.

### Tiendanube

1. En el admin de la tienda: **Aplicaciones a medida** → Crear. Permisos: Productos (lectura y escritura) y Pedidos (lectura).
2. Copiá el token (se ve una sola vez) y completá `TIENDANUBE_TOKEN`, `TIENDANUBE_STORE_ID` y `TIENDANUBE_USER_AGENT` en `.env`.
3. Sumala a `FUENTES` (ej. `marketplace,sheets,tiendanube`).

Cómo se traduce: cada **variante** es un producto del modelo común (el SKU, el precio y el stock viven en la variante), con id `idProducto:idVariante`. Una variante sin control de stock (stock infinito) no se compara ni se sincroniza: `comparar_canales` la informa en `stock_sin_control_en` y activar el control queda a decisión del vendedor. Tiendanube no tiene preguntas tipo marketplace, así que no declara esa capacidad. Ante el límite de la API (2 solicitudes/s) el adaptador espera y reintenta.

### Propuestas y panel

```bash
npm run mock                  # terminal 1
npm run panel                 # terminal 2: http://localhost:4100
npm run proponer              # terminal 3: propuestas de prueba a través del MCP
```

Reglas que aplica el código (no el prompt): respuestas sin datos de contacto ni links y de hasta 2000 caracteres; precio > 0; stock entero ≥ 0; aviso si el precio cambia 30% o más o si el stock llega a 0; una sola propuesta pendiente por pregunta o producto (si una sincronización de stock pendiente quedó desactualizada, por ejemplo porque se sumó un canal, la nueva la reemplaza y la vieja queda como `reemplazada` con una nota); las pendientes vencen a las 48 h; si el valor cambió desde la propuesta, no se ejecuta nada.

### En Claude Desktop

Compilá (`npm run build`), dejá corriendo `npm run mock` y agregá a `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "vendedores": {
      "command": "node",
      "args": ["C:\\ruta\\al\\proyecto\\dist\\server.js"]
    }
  }
}
```

### Agente de atención

Un agente (OpenAI Agents SDK) que usa este MCP como cualquier cliente: lanza el servidor por stdio y hace un "turno":
propone respuestas a las preguntas que la ficha del producto puede responder, propone sincronizar stock con la fuente
maestra, y deriva al vendedor lo que no puede decidir (datos que faltan, precios distintos, reclamos).

- **Mínimo privilegio:** un filtro de tools le oculta `proponer_precio` y `proponer_stock`. Igual no puede aprobar nada.
- **El informe sale del sistema:** las propuestas listadas se leen del almacén, no de lo que el modelo dice que hizo.

```bash
npm run agente -- --tools     # qué tools ve el agente (sin llamar al modelo)
npm run agente                # un turno de atención (necesita OPENAI_API_KEY en .env)
npm run eval-agente -- --veces 3   # evaluación: 14 casos, en un mock limpio y una base temporal
```

La evaluación levanta su propio marketplace simulado (puerto 4001) y una base de propuestas temporal en cada corrida,
y verifica los casos de `src/agente/casos.ts` contra lo que quedó en el almacén.
El informe de cada turno (`src/agente/informe.ts`) lista desde el almacén lo creado, lo que ya estaba pendiente y lo reemplazado; el resumen del modelo va aparte y sin cantidades. `test/agente-casos.test.ts` comprueba
que esos casos detectan las fallas reales que se vieron en un turno (y que un turno correcto los pasa).
La evaluación usa siempre `FUENTES=marketplace,sheets`, aunque tu `.env` sume Tiendanube: mide al agente con los mismos datos en cada corrida.
