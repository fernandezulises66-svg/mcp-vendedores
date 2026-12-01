/**
 * ALMACÉN DE PROPUESTAS Y AUDITORÍA (SQLite, incluido en Node).
 *
 * Lo usan dos procesos a la vez: el servidor MCP (crea propuestas) y el panel
 * (las aprueba y ejecuta). SQLite maneja esa concurrencia; además, los cambios
 * de estado son condicionales ("pasá a aprobada SOLO si sigue pendiente"), así
 * dos clics o dos pestañas no pueden aprobar ni ejecutar dos veces lo mismo.
 */
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { Accion, EstadoPropuesta, Propuesta, Resultado } from "./tipos.js";

export interface EventoAuditoria {
  id: number;
  fecha: string;
  propuesta_id: number | null;
  evento: string;
  actor: string;
  detalle: unknown;
}

export class Almacen {
  private db: DatabaseSync;

  constructor(ruta: string, private readonly horasVencimiento = 48) {
    if (ruta !== ":memory:") mkdirSync(dirname(ruta), { recursive: true });
    this.db = new DatabaseSync(ruta);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS propuestas (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        creada TEXT NOT NULL,
        motivo TEXT NOT NULL,
        acciones TEXT NOT NULL,
        avisos TEXT NOT NULL,
        estado TEXT NOT NULL,
        decision TEXT,
        resultados TEXT
      );
      CREATE TABLE IF NOT EXISTS auditoria (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        fecha TEXT NOT NULL,
        propuesta_id INTEGER,
        evento TEXT NOT NULL,
        actor TEXT NOT NULL,
        detalle TEXT
      );`);
  }

  private fila(r: any): Propuesta {
    return {
      id: Number(r.id),
      creada: r.creada,
      motivo: r.motivo,
      acciones: JSON.parse(r.acciones),
      avisos: JSON.parse(r.avisos),
      estado: r.estado,
      ...(r.decision && { decision: JSON.parse(r.decision) }),
      ...(r.resultados && { resultados: JSON.parse(r.resultados) }),
    };
  }

  registrar(evento: string, actor: string, propuestaId: number | null, detalle?: unknown): void {
    this.db.prepare("INSERT INTO auditoria (fecha, propuesta_id, evento, actor, detalle) VALUES (?, ?, ?, ?, ?)")
      .run(new Date().toISOString(), propuestaId, evento, actor, detalle === undefined ? null : JSON.stringify(detalle));
  }

  crear(motivo: string, acciones: Accion[], avisos: string[], actor: string): Propuesta {
    const r = this.db.prepare("INSERT INTO propuestas (creada, motivo, acciones, avisos, estado) VALUES (?, ?, ?, ?, 'pendiente')")
      .run(new Date().toISOString(), motivo, JSON.stringify(acciones), JSON.stringify(avisos));
    const id = Number(r.lastInsertRowid);
    this.registrar("propuesta_creada", actor, id, { motivo, acciones, avisos });
    return this.obtener(id)!;
  }

  obtener(id: number): Propuesta | null {
    this.vencerViejas();
    const r = this.db.prepare("SELECT * FROM propuestas WHERE id = ?").get(id);
    return r ? this.fila(r) : null;
  }

  listar(filtro: { estado?: EstadoPropuesta; limite?: number } = {}): Propuesta[] {
    this.vencerViejas();
    const limite = filtro.limite ?? 50;
    const filas = filtro.estado
      ? this.db.prepare("SELECT * FROM propuestas WHERE estado = ? ORDER BY id DESC LIMIT ?").all(filtro.estado, limite)
      : this.db.prepare("SELECT * FROM propuestas ORDER BY id DESC LIMIT ?").all(limite);
    return filas.map((r) => this.fila(r));
  }

  /**
   * Cambio de estado condicional y atómico. Devuelve false si la propuesta ya no
   * estaba en el estado esperado (alguien la aprobó/rechazó antes, o venció).
   */
  transicion(id: number, desde: EstadoPropuesta, hacia: EstadoPropuesta, actor: string,
             extra: { decision?: Propuesta["decision"]; resultados?: Resultado[]; acciones?: Accion[] } = {}): boolean {
    const r = this.db.prepare(`
      UPDATE propuestas SET estado = ?,
        decision = COALESCE(?, decision), resultados = COALESCE(?, resultados), acciones = COALESCE(?, acciones)
      WHERE id = ? AND estado = ?`).run(
      hacia,
      extra.decision ? JSON.stringify(extra.decision) : null,
      extra.resultados ? JSON.stringify(extra.resultados) : null,
      extra.acciones ? JSON.stringify(extra.acciones) : null,
      id, desde);
    const ok = Number(r.changes) === 1;
    if (ok) this.registrar(`estado_${hacia}`, actor, id, extra);
    return ok;
  }

  auditoria(limite = 100): EventoAuditoria[] {
    return this.db.prepare("SELECT * FROM auditoria ORDER BY id DESC LIMIT ?").all(limite).map((r: any) => ({
      id: Number(r.id), fecha: r.fecha, propuesta_id: r.propuesta_id === null ? null : Number(r.propuesta_id),
      evento: r.evento, actor: r.actor, detalle: r.detalle ? JSON.parse(r.detalle) : null,
    }));
  }

  /** Las pendientes que nadie revisó a tiempo se vencen: sus valores "antes" pueden estar viejos. */
  private vencerViejas(): void {
    const limite = new Date(Date.now() - this.horasVencimiento * 3600_000).toISOString();
    const viejas = this.db.prepare("SELECT id FROM propuestas WHERE estado = 'pendiente' AND creada < ?").all(limite) as any[];
    for (const v of viejas) this.transicion(Number(v.id), "pendiente", "vencida", "sistema");
  }

  cerrar(): void {
    this.db.close();
  }
}
