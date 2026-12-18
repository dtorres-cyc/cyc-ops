// minutas.js — Minutas de las reuniones de operaciones
//
// Deja por escrito, el mismo día, lo conversado en las reuniones del taller:
//   diaria        martes a viernes, Cris con el jefe de taller
//   lunes         lunes, con Diego; incluye lo ocurrido el fin de semana
//   presentacion  miércoles y viernes, Cris presenta a Diego
//
// Hay una sola minuta por fecha y tipo. Solo se puede escribir la del día y la
// del día hábil anterior; las más antiguas quedan de solo lectura (los
// acuerdos sí se pueden marcar como cumplidos en cualquier momento).
//
// Además: estatus por cliente (todos los equipos, operativo o no), avances del
// taller con la revisión al día siguiente, borrador automático e informe.
//
// Las tablas están en schema.sql. Se instala desde server.js con
// instalarMinutas(app, db), después del control de acceso.

import { correoListo, enviarCorreo } from './correo.js';

const TIPOS = ['diaria', 'lunes', 'presentacion'];
const NOMBRE_TIPO = { diaria: 'Diaria', lunes: 'Lunes', presentacion: 'Presentación' };
// A quiénes se manda la minuta con el botón «Enviar por correo»: Luca, Nicole,
// Cristóbal y Diego. Se puede cambiar sin tocar código con MINUTAS_DESTINATARIOS.
const DESTINATARIOS = () => (process.env.MINUTAS_DESTINATARIOS || 'lciuffardi@tcyc.cl,nosorio@tcyc.cl,cmunoz@tcyc.cl,dtorres@tcyc.cl')
  .split(',').map(e => e.trim()).filter(Boolean);
const OPS_URL = (process.env.CYC_OPS_URL || 'https://cyc-ops-production.up.railway.app').replace(/\/+$/, '');
const ESTADOS_REPUESTO = ['por pedir', 'pedido', 'en tránsito', 'recibido'];
const ASISTENTES = ['Diego', 'Cris', 'Héctor', 'Alfredo'];

// ─── Fechas (texto AAAA-MM-DD, día de Chile) ─────────────────────────────────
const hoyChile = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Santiago' });
const esFecha = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T12:00:00Z`));
function sumarDias(fecha, n) {
  const d = new Date(`${fecha}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const diasEntre = (desde, hasta) => Math.round((new Date(`${hasta}T12:00:00Z`) - new Date(`${desde}T12:00:00Z`)) / 86400000);
// 1 = lunes … 7 = domingo
const diaSemana = fecha => ((new Date(`${fecha}T12:00:00Z`).getUTCDay() + 6) % 7) + 1;
// Día hábil = lunes a viernes. No se consideran feriados.
const esHabil = fecha => diaSemana(fecha) <= 5;
function diaHabilAnterior(fecha) {
  let f = sumarDias(fecha, -1);
  while (!esHabil(f)) f = sumarDias(f, -1);
  return f;
}
// Se puede escribir la minuta de hoy y la del día hábil anterior
function esEditable(fecha, hoy = hoyChile()) {
  return fecha === hoy || fecha === diaHabilAnterior(hoy);
}
const tipoSugerido = fecha => (diaSemana(fecha) === 1 ? 'lunes' : 'diaria');

const texto = v => String(v ?? '').trim();
const fechaONull = v => (esFecha(v) ? v : null);

export function instalarMinutas(app, db) {
  // Cuándo y a quiénes se envió la minuta por correo (columnas agregadas después)
  const cols = new Set(db.prepare('PRAGMA table_info(minutas)').all().map(c => c.name));
  for (const [col, tipo] of [['enviada_en', 'TEXT'], ['enviada_por', 'TEXT'], ['enviada_a', 'TEXT']]) {
    if (!cols.has(col)) db.exec(`ALTER TABLE minutas ADD COLUMN ${col} ${tipo}`);
  }

  // ─── Lectura ───────────────────────────────────────────────────────────────
  const DETENIDOS_SQL = `
    SELECT d.*, e.tipo AS equipo_tipo, e.marca AS equipo_marca, e.modelo AS equipo_modelo, e.patente AS equipo_patente
    FROM minuta_detenidos d LEFT JOIN equipos e ON e.equipo_id = d.equipo_id
    WHERE d.minuta_id = ? ORDER BY d.id
  `;

  // Desde cuándo está detenido un equipo que figura en una minuta: la fecha
  // «desde» si alguien la anotó; si no, la de la primera minuta consecutiva en
  // que aparece. Las presentaciones sin lista de detenidos no cortan la serie.
  function inicioDetencion(equipoId, fechaMinuta) {
    const serie = db.prepare(`
      SELECT m.fecha, d.id AS detenido, d.desde
      FROM minutas m LEFT JOIN minuta_detenidos d ON d.minuta_id = m.id AND d.equipo_id = ?
      WHERE m.fecha <= ?
        AND (m.tipo != 'presentacion' OR EXISTS (SELECT 1 FROM minuta_detenidos x WHERE x.minuta_id = m.id))
      ORDER BY m.fecha DESC, m.id DESC
    `).all(equipoId, fechaMinuta);
    let inicio = fechaMinuta;
    for (const fila of serie) {
      if (!fila.detenido) break;
      if (fila.desde) return fila.desde;
      inicio = fila.fecha;
    }
    return inicio;
  }

  function minutaCompleta(m, hoy = hoyChile()) {
    if (!m) return null;
    return {
      ...m,
      asistentes: m.asistentes ? m.asistentes.split(',').map(a => a.trim()).filter(Boolean) : [],
      editable: esEditable(m.fecha, hoy),
      detenidos: db.prepare(DETENIDOS_SQL).all(m.id).map(d => {
        const inicio = inicioDetencion(d.equipo_id, m.fecha);
        return { ...d, detenido_desde: inicio, dias_detenido: Math.max(0, diasEntre(inicio, hoy)) };
      }),
      repuestos: db.prepare('SELECT * FROM minuta_repuestos WHERE minuta_id = ? ORDER BY id').all(m.id),
      acuerdos: db.prepare('SELECT * FROM minuta_acuerdos WHERE minuta_id = ? ORDER BY fecha, id').all(m.id)
        .map(a => ({ ...a, vencido: !a.cumplido && a.fecha < hoy })),
      estatus: db.prepare(ESTATUS_SQL).all(m.id),
      avances: db.prepare(AVANCES_SQL).all(m.id),
      // Las tareas del taller de la minuta anterior, con lo que se anotó al revisarlas
      tareas_anteriores: tareasAnteriores(m.fecha).tareas,
    };
  }

  const ESTATUS_SQL = `
    SELECT s.*, e.tipo AS equipo_tipo, e.marca AS equipo_marca, e.modelo AS equipo_modelo
    FROM minuta_estatus s LEFT JOIN equipos e ON e.equipo_id = s.equipo_id
    WHERE s.minuta_id = ? ORDER BY COALESCE(s.cliente, 'zzz'), s.equipo_id
  `;
  const AVANCES_SQL = `
    SELECT a.*, e.tipo AS equipo_tipo, e.marca AS equipo_marca, e.modelo AS equipo_modelo
    FROM minuta_avances a LEFT JOIN equipos e ON e.equipo_id = a.equipo_id
    WHERE a.minuta_id = ? ORDER BY a.id
  `;

  // Tareas asignadas al taller en la última minuta anterior a esa fecha que
  // tenga avances: son las que hoy se revisan (¿quedaron listas?).
  function tareasAnteriores(fecha) {
    const m = db.prepare(`
      SELECT * FROM minutas m
      WHERE m.fecha < ? AND EXISTS (SELECT 1 FROM minuta_avances a WHERE a.minuta_id = m.id)
      ORDER BY m.fecha DESC, m.updated_at DESC LIMIT 1
    `).get(fecha);
    if (!m) return { origen: null, tareas: [] };
    return { origen: { id: m.id, fecha: m.fecha, tipo: m.tipo }, tareas: db.prepare(AVANCES_SQL).all(m.id).map(t => ({ ...t, minuta_fecha: m.fecha })) };
  }

  // Todos los equipos activos con el cliente que tenían a esa fecha según el
  // calendario de flota. Es la base del «estatus por cliente».
  function flotaPorCliente(fecha) {
    return db.prepare(`
      SELECT e.equipo_id, e.tipo, e.marca, e.modelo,
        (SELECT r.cliente FROM registro_diario r WHERE r.equipo_id = e.equipo_id AND r.fecha <= @fecha ORDER BY r.fecha DESC LIMIT 1) AS cliente,
        (SELECT r.estado FROM registro_diario r WHERE r.equipo_id = e.equipo_id AND r.fecha <= @fecha ORDER BY r.fecha DESC LIMIT 1) AS estado
      FROM equipos e WHERE e.activo = 1 ORDER BY e.equipo_id
    `).all({ fecha }).map(e => ({ ...e, cliente: texto(e.cliente) || null }));
  }

  // Lo que la pantalla necesita saber antes de mostrar el formulario
  app.get('/api/minutas/contexto', (req, res) => {
    const hoy = hoyChile();
    res.json({
      hoy, tipo_sugerido: tipoSugerido(hoy), editable_desde: diaHabilAnterior(hoy),
      tipos: TIPOS, estados_repuesto: ESTADOS_REPUESTO, asistentes: ASISTENTES,
      autor: req.usuario?.nombre || null,
      correo: { listo: correoListo(), destinatarios: DESTINATARIOS() },
    });
  });

  // La minuta de una fecha y tipo, si existe (para abrirla a editar)
  app.get('/api/minutas/una', (req, res) => {
    try {
      const { fecha, tipo } = req.query;
      if (!esFecha(fecha) || !TIPOS.includes(tipo)) return res.status(400).json({ error: 'Fecha o tipo inválido' });
      const m = db.prepare('SELECT * FROM minutas WHERE fecha = ? AND tipo = ?').get(fecha, tipo);
      const b = db.prepare('SELECT * FROM minuta_borradores WHERE fecha = ? AND tipo = ?').get(fecha, tipo);
      // El borrador solo vale si es posterior a la última vez que se guardó la minuta
      const borrador = b && (!m || b.updated_at >= m.updated_at) ? { ...b, datos: JSON.parse(b.datos) } : null;
      const anteriores = tareasAnteriores(fecha);
      res.json({
        minuta: minutaCompleta(m), editable: esEditable(fecha), tipo_sugerido: tipoSugerido(fecha), borrador,
        flota: flotaPorCliente(fecha), tareas_anteriores: anteriores.tareas, tareas_origen: anteriores.origen,
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Una minuta por id, para el informe
  app.get('/api/minutas/:id(\\d+)', (req, res) => {
    try {
      const m = db.prepare('SELECT * FROM minutas WHERE id = ?').get(req.params.id);
      if (!m) return res.status(404).json({ error: 'Minuta no encontrada' });
      res.json(minutaCompleta(m));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // «Copiar desde la minuta anterior»: detenidos y repuestos de la última
  // minuta que los tenga, sin contar la que se está escribiendo. Los repuestos
  // ya recibidos no se arrastran.
  app.get('/api/minutas/anterior', (req, res) => {
    try {
      const { fecha, tipo } = req.query;
      if (!esFecha(fecha)) return res.status(400).json({ error: 'Fecha inválida' });
      const m = db.prepare(`
        SELECT * FROM minutas m
        WHERE m.fecha <= @fecha AND NOT (m.fecha = @fecha AND m.tipo = @tipo)
          AND (EXISTS (SELECT 1 FROM minuta_detenidos d WHERE d.minuta_id = m.id)
            OR EXISTS (SELECT 1 FROM minuta_repuestos r WHERE r.minuta_id = m.id))
        ORDER BY m.fecha DESC, m.updated_at DESC LIMIT 1
      `).get({ fecha, tipo: tipo || '' });
      if (!m) return res.json({ origen: null, detenidos: [], repuestos: [] });
      const c = minutaCompleta(m);
      res.json({
        origen: { fecha: m.fecha, tipo: m.tipo },
        detenidos: c.detenidos.map(d => ({ equipo_id: d.equipo_id, causa: d.causa, desde: d.detenido_desde, estimado_operativo: d.estimado_operativo })),
        repuestos: c.repuestos.filter(r => r.estado !== 'recibido')
          .map(r => ({ equipo_id: r.equipo_id, repuesto: r.repuesto, estado: r.estado, fecha_estimada: r.fecha_estimada })),
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Equipos que el calendario de flota tiene detenidos a una fecha. Sirve para
  // partir la primera minuta sin escribir la lista a mano.
  app.get('/api/minutas/sugeridos', (req, res) => {
    try {
      const fecha = esFecha(req.query.fecha) ? req.query.fecha : hoyChile();
      const NOMBRE = { en_taller: 'En taller', fuera_servicio: 'Fuera de servicio (panne)', mantencion: 'Mantención', arrendado_fs: 'Arrendado fuera de servicio' };
      const filas = db.prepare(`
        SELECT e.equipo_id,
          (SELECT r.estado FROM registro_diario r WHERE r.equipo_id = e.equipo_id AND r.fecha <= @fecha ORDER BY r.fecha DESC LIMIT 1) AS estado,
          (SELECT r.comentario FROM registro_diario r WHERE r.equipo_id = e.equipo_id AND r.fecha <= @fecha ORDER BY r.fecha DESC LIMIT 1) AS comentario
        FROM equipos e WHERE e.activo = 1 ORDER BY e.equipo_id
      `).all({ fecha }).filter(f => NOMBRE[f.estado]);
      res.json(filas.map(f => ({ equipo_id: f.equipo_id, causa: texto(f.comentario) || NOMBRE[f.estado], desde: null, estimado_operativo: null })));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ─── Borrador ──────────────────────────────────────────────────────────────
  // La pantalla lo manda solo mientras se escribe. Se borra al guardar la minuta.
  app.put('/api/minutas/borrador', (req, res) => {
    try {
      const { fecha, tipo, datos } = req.body || {};
      if (!esFecha(fecha) || !TIPOS.includes(tipo) || !datos || typeof datos !== 'object') return res.status(400).json({ error: 'Borrador inválido' });
      if (!esEditable(fecha)) return res.status(403).json({ error: 'Esa minuta ya no se puede editar' });
      const json = JSON.stringify(datos);
      if (json.length > 500000) return res.status(413).json({ error: 'El borrador es demasiado grande' });
      db.prepare(`INSERT INTO minuta_borradores (fecha, tipo, datos, autor, updated_at) VALUES (?, ?, ?, ?, datetime('now'))
        ON CONFLICT(fecha, tipo) DO UPDATE SET datos = excluded.datos, autor = excluded.autor, updated_at = excluded.updated_at`)
        .run(fecha, tipo, json, req.usuario?.nombre || null);
      res.json({ ok: true, guardado: db.prepare('SELECT updated_at FROM minuta_borradores WHERE fecha = ? AND tipo = ?').get(fecha, tipo).updated_at });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.delete('/api/minutas/borrador', (req, res) => {
    try {
      const { fecha, tipo } = req.query;
      db.prepare('DELETE FROM minuta_borradores WHERE fecha = ? AND tipo = ?').run(String(fecha || ''), String(tipo || ''));
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ─── Guardar ───────────────────────────────────────────────────────────────
  // Crea la minuta de esa fecha y tipo, o la actualiza si ya existe.
  app.put('/api/minutas', (req, res) => {
    try {
      const b = req.body || {};
      const hoy = hoyChile();
      if (!esFecha(b.fecha) || !TIPOS.includes(b.tipo)) return res.status(400).json({ error: 'Falta la fecha o el tipo de reunión' });
      if (b.fecha > hoy) return res.status(400).json({ error: 'No se puede registrar una minuta con fecha futura' });
      if (!esEditable(b.fecha, hoy)) return res.status(403).json({ error: 'Solo se puede editar la minuta de hoy y la del día hábil anterior' });

      const asistentes = (Array.isArray(b.asistentes) ? b.asistentes : []).map(texto).filter(Boolean);
      const detenidos = (Array.isArray(b.detenidos) ? b.detenidos : []).map(d => ({
        equipo_id: texto(d.equipo_id), causa: texto(d.causa), desde: fechaONull(d.desde), estimado: fechaONull(d.estimado_operativo),
      }));
      const repuestos = (Array.isArray(b.repuestos) ? b.repuestos : []).map(r => ({
        equipo_id: texto(r.equipo_id) || null, repuesto: texto(r.repuesto), estado: texto(r.estado) || 'por pedir', fecha: fechaONull(r.fecha_estimada),
      }));
      const acuerdos = (Array.isArray(b.acuerdos) ? b.acuerdos : []).map(a => ({
        id: Number(a.id) || null, texto: texto(a.texto), responsable: texto(a.responsable), fecha: fechaONull(a.fecha),
      }));

      const existeEquipo = db.prepare('SELECT 1 FROM equipos WHERE equipo_id = ?');
      for (const d of detenidos) {
        if (!d.equipo_id || !d.causa) return res.status(400).json({ error: 'Cada equipo detenido necesita el equipo y la causa' });
        if (!existeEquipo.get(d.equipo_id)) return res.status(400).json({ error: `El equipo ${d.equipo_id} no está en la flota` });
      }
      if (new Set(detenidos.map(d => d.equipo_id)).size !== detenidos.length) return res.status(400).json({ error: 'Hay un equipo detenido repetido' });
      for (const r of repuestos) {
        if (!r.repuesto) return res.status(400).json({ error: 'Cada repuesto necesita su descripción' });
        if (!ESTADOS_REPUESTO.includes(r.estado)) return res.status(400).json({ error: 'Estado de repuesto inválido' });
        if (r.equipo_id && !existeEquipo.get(r.equipo_id)) return res.status(400).json({ error: `El equipo ${r.equipo_id} no está en la flota` });
      }
      for (const a of acuerdos) {
        if (!a.texto || !a.responsable || !a.fecha) return res.status(400).json({ error: 'Cada acuerdo necesita texto, responsable y fecha' });
      }
      const marca = v => (v === true || v === 1 || v === '1' ? 1 : v === false || v === 0 || v === '0' ? 0 : null);
      const estatus = (Array.isArray(b.estatus) ? b.estatus : []).map(x => ({
        equipo_id: texto(x.equipo_id), cliente: texto(x.cliente) || null, operativo: marca(x.operativo), comentario: texto(x.comentario) || null,
      })).filter(x => x.equipo_id);
      if (new Set(estatus.map(x => x.equipo_id)).size !== estatus.length) return res.status(400).json({ error: 'Hay un equipo repetido en el estatus por cliente' });
      const avances = (Array.isArray(b.avances) ? b.avances : []).map(a => ({
        id: Number(a.id) || null, equipo_id: texto(a.equipo_id) || null, avance: texto(a.avance),
      })).filter(a => a.avance || a.equipo_id);
      for (const a of avances) {
        if (!a.avance) return res.status(400).json({ error: `Falta describir el trabajo del taller${a.equipo_id ? ` en ${a.equipo_id}` : ''}` });
        if (a.equipo_id && !existeEquipo.get(a.equipo_id)) return res.status(400).json({ error: `El equipo ${a.equipo_id} no está en la flota` });
      }
      // Revisión de las tareas del día anterior: solo las de esa minuta anterior
      const anteriores = tareasAnteriores(b.fecha);
      const idsAnteriores = new Set(anteriores.tareas.map(t => t.id));
      const revision = (Array.isArray(b.tareas_anteriores) ? b.tareas_anteriores : [])
        .map(t => ({ id: Number(t.id), lista: marca(t.lista), comentario: texto(t.comentario) || null }))
        .filter(t => idsAnteriores.has(t.id));

      // Con sesión firma quien está conectado; sin login, lo que diga el formulario
      const autor = req.usuario?.nombre || texto(b.autor) || 'Cris';

      const id = db.transaction(() => {
        let m = db.prepare('SELECT * FROM minutas WHERE fecha = ? AND tipo = ?').get(b.fecha, b.tipo);
        if (m) {
          db.prepare(`UPDATE minutas SET asistentes = ?, trabajos_del_dia = ?, novedades = ?, updated_at = datetime('now') WHERE id = ?`)
            .run(asistentes.join(', '), texto(b.trabajos_del_dia) || null, texto(b.novedades) || null, m.id);
        } else {
          const r = db.prepare('INSERT INTO minutas (fecha, tipo, autor, asistentes, trabajos_del_dia, novedades) VALUES (?, ?, ?, ?, ?, ?)')
            .run(b.fecha, b.tipo, autor, asistentes.join(', '), texto(b.trabajos_del_dia) || null, texto(b.novedades) || null);
          m = { id: r.lastInsertRowid };
        }
        // Detenidos y repuestos se reemplazan completos: son la foto del día
        db.prepare('DELETE FROM minuta_detenidos WHERE minuta_id = ?').run(m.id);
        db.prepare('DELETE FROM minuta_repuestos WHERE minuta_id = ?').run(m.id);
        const insD = db.prepare('INSERT INTO minuta_detenidos (minuta_id, equipo_id, causa, desde, estimado_operativo) VALUES (?, ?, ?, ?, ?)');
        detenidos.forEach(d => insD.run(m.id, d.equipo_id, d.causa, d.desde, d.estimado));
        const insR = db.prepare('INSERT INTO minuta_repuestos (minuta_id, equipo_id, repuesto, estado, fecha_estimada) VALUES (?, ?, ?, ?, ?)');
        repuestos.forEach(r => insR.run(m.id, r.equipo_id, r.repuesto, r.estado, r.fecha));
        // Los acuerdos conservan su id para no perder si ya se cumplieron
        const previos = new Set(db.prepare('SELECT id FROM minuta_acuerdos WHERE minuta_id = ?').all(m.id).map(a => a.id));
        const quedan = new Set();
        for (const a of acuerdos) {
          if (a.id && previos.has(a.id)) {
            db.prepare('UPDATE minuta_acuerdos SET texto = ?, responsable = ?, fecha = ? WHERE id = ?').run(a.texto, a.responsable, a.fecha, a.id);
            quedan.add(a.id);
          } else {
            db.prepare('INSERT INTO minuta_acuerdos (minuta_id, texto, responsable, fecha) VALUES (?, ?, ?, ?)').run(m.id, a.texto, a.responsable, a.fecha);
          }
        }
        for (const idPrevio of previos) if (!quedan.has(idPrevio)) db.prepare('DELETE FROM minuta_acuerdos WHERE id = ?').run(idPrevio);

        // Estatus por cliente: foto del día, se reemplaza completo
        db.prepare('DELETE FROM minuta_estatus WHERE minuta_id = ?').run(m.id);
        const insS = db.prepare('INSERT INTO minuta_estatus (minuta_id, equipo_id, cliente, operativo, comentario) VALUES (?, ?, ?, ?, ?)');
        estatus.forEach(x => insS.run(m.id, x.equipo_id, x.cliente, x.operativo, x.operativo === 1 ? null : x.comentario));

        // Avances: conservan su id para no perder la revisión del día siguiente
        const avPrevios = new Set(db.prepare('SELECT id FROM minuta_avances WHERE minuta_id = ?').all(m.id).map(a => a.id));
        const avQuedan = new Set();
        for (const a of avances) {
          if (a.id && avPrevios.has(a.id)) {
            db.prepare('UPDATE minuta_avances SET equipo_id = ?, avance = ? WHERE id = ?').run(a.equipo_id, a.avance, a.id);
            avQuedan.add(a.id);
          } else {
            db.prepare('INSERT INTO minuta_avances (minuta_id, equipo_id, avance) VALUES (?, ?, ?)').run(m.id, a.equipo_id, a.avance);
          }
        }
        for (const idPrevio of avPrevios) if (!avQuedan.has(idPrevio)) db.prepare('DELETE FROM minuta_avances WHERE id = ?').run(idPrevio);

        const updT = db.prepare('UPDATE minuta_avances SET lista = ?, comentario = ?, revisada_en = ? WHERE id = ?');
        revision.forEach(t => updT.run(t.lista, t.lista === 1 ? null : t.comentario, t.lista === null && !t.comentario ? null : m.id, t.id));

        db.prepare('DELETE FROM minuta_borradores WHERE fecha = ? AND tipo = ?').run(b.fecha, b.tipo);
        return m.id;
      })();

      res.json({ ok: true, minuta: minutaCompleta(db.prepare('SELECT * FROM minutas WHERE id = ?').get(id)) });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Marcar un acuerdo como cumplido (o deshacerlo). Vale para cualquier minuta.
  app.patch('/api/minutas/acuerdos/:id', (req, res) => {
    try {
      const a = db.prepare('SELECT * FROM minuta_acuerdos WHERE id = ?').get(req.params.id);
      if (!a) return res.status(404).json({ error: 'Acuerdo no encontrado' });
      const cumplido = req.body?.cumplido ? 1 : 0;
      db.prepare('UPDATE minuta_acuerdos SET cumplido = ?, cumplido_en = ? WHERE id = ?').run(cumplido, cumplido ? hoyChile() : null, a.id);
      res.json({ ok: true, id: a.id, cumplido });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ─── Enviar por correo ─────────────────────────────────────────────────────
  // Manda el informe de una minuta ya guardada a Luca, Nicole, Cristóbal y
  // Diego. Se puede reenviar: queda anotada la última vez.
  app.post('/api/minutas/:id(\\d+)/enviar', async (req, res) => {
    try {
      const m = minutaCompleta(db.prepare('SELECT * FROM minutas WHERE id = ?').get(req.params.id));
      if (!m) return res.status(404).json({ error: 'Minuta no encontrada' });
      if (!correoListo()) return res.status(503).json({ error: 'El envío de correo no está configurado en el servidor' });
      const para = DESTINATARIOS();
      const titulo = `${NOMBRE_TIPO[m.tipo]} · ${mayuscula(fechaLargaServidor(m.fecha))}`;
      await enviarCorreo({ para, asunto: `Minuta de operaciones — ${titulo}`, html: correoDeMinuta(m, titulo), nombreRemitente: 'Minutas CyC' });
      const por = req.usuario?.nombre || null;
      db.prepare(`UPDATE minutas SET enviada_en = datetime('now'), enviada_por = ?, enviada_a = ? WHERE id = ?`).run(por, para.join(', '), m.id);
      const fila = db.prepare('SELECT enviada_en, enviada_por, enviada_a FROM minutas WHERE id = ?').get(m.id);
      res.json({ ok: true, ...fila });
    } catch (e) {
      console.error('[minutas] Error al enviar por correo:', e.message);
      res.status(502).json({ error: e.message });
    }
  });

  // ─── Historial ─────────────────────────────────────────────────────────────
  // ?tipo=&equipo=&desde=&hasta=  Por defecto, los últimos 30 días.
  // dias_sin_minuta: días hábiles del rango sin ninguna minuta, contados desde
  // la primera minuta que existe (antes de eso no había dónde escribirlas).
  app.get('/api/minutas', (req, res) => {
    try {
      const hoy = hoyChile();
      const hasta = esFecha(req.query.hasta) ? req.query.hasta : hoy;
      const desde = esFecha(req.query.desde) ? req.query.desde : sumarDias(hasta, -30);
      const tipo = TIPOS.includes(req.query.tipo) ? req.query.tipo : null;
      const equipo = texto(req.query.equipo);

      let sql = 'SELECT * FROM minutas m WHERE m.fecha BETWEEN ? AND ?';
      const params = [desde, hasta];
      if (tipo) { sql += ' AND m.tipo = ?'; params.push(tipo); }
      if (equipo) {
        sql += ` AND (EXISTS (SELECT 1 FROM minuta_detenidos d WHERE d.minuta_id = m.id AND d.equipo_id LIKE ?)
                   OR EXISTS (SELECT 1 FROM minuta_repuestos r WHERE r.minuta_id = m.id AND r.equipo_id LIKE ?)
                   OR EXISTS (SELECT 1 FROM minuta_avances a WHERE a.minuta_id = m.id AND a.equipo_id LIKE ?)
                   OR EXISTS (SELECT 1 FROM minuta_estatus s WHERE s.minuta_id = m.id AND s.operativo = 0 AND s.equipo_id LIKE ?))`;
        params.push(`%${equipo}%`, `%${equipo}%`, `%${equipo}%`, `%${equipo}%`);
      }
      sql += ' ORDER BY m.fecha DESC, m.id DESC';
      const minutas = db.prepare(sql).all(...params).map(m => minutaCompleta(m, hoy));

      const primera = db.prepare('SELECT MIN(fecha) AS f FROM minutas').get().f;
      const conMinuta = new Set(db.prepare('SELECT DISTINCT fecha FROM minutas WHERE fecha BETWEEN ? AND ?').all(desde, hasta).map(f => f.fecha));
      const sinMinuta = [];
      if (primera) {
        // Hoy no cuenta como falta: todavía se puede escribir
        const fin = hasta < hoy ? hasta : sumarDias(hoy, -1);
        for (let f = primera > desde ? primera : desde; f <= fin; f = sumarDias(f, 1)) {
          if (esHabil(f) && !conMinuta.has(f)) sinMinuta.push(f);
        }
      }
      res.json({ desde, hasta, hoy, minutas, dias_sin_minuta: sinMinuta.reverse() });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ─── Estado actual ─────────────────────────────────────────────────────────
  // Resumen para Diego: detenidos y repuestos según la última minuta de taller,
  // y todos los acuerdos sin cumplir, vengan de la minuta que vengan.
  app.get('/api/minutas/estado', (_req, res) => {
    try {
      const hoy = hoyChile();
      const ultima = minutaCompleta(db.prepare(`
        SELECT * FROM minutas m
        WHERE m.tipo != 'presentacion'
          OR EXISTS (SELECT 1 FROM minuta_detenidos d WHERE d.minuta_id = m.id)
          OR EXISTS (SELECT 1 FROM minuta_repuestos r WHERE r.minuta_id = m.id)
        ORDER BY m.fecha DESC, m.updated_at DESC, m.id DESC LIMIT 1
      `).get(), hoy);
      const acuerdos = db.prepare(`
        SELECT a.*, m.fecha AS minuta_fecha, m.tipo AS minuta_tipo
        FROM minuta_acuerdos a JOIN minutas m ON m.id = a.minuta_id
        WHERE a.cumplido = 0 ORDER BY a.fecha, a.id
      `).all().map(a => ({ ...a, vencido: a.fecha < hoy }));
      res.json({
        hoy,
        falta_hoy: esHabil(hoy) && !db.prepare('SELECT 1 FROM minutas WHERE fecha = ?').get(hoy),
        ultima: ultima && { id: ultima.id, fecha: ultima.fecha, tipo: ultima.tipo, autor: ultima.autor, asistentes: ultima.asistentes,
          trabajos_del_dia: ultima.trabajos_del_dia, novedades: ultima.novedades },
        detenidos: ultima ? [...ultima.detenidos].sort((a, b) => b.dias_detenido - a.dias_detenido) : [],
        repuestos: ultima ? ultima.repuestos.filter(r => r.estado !== 'recibido').map(r => ({ ...r, atrasado: !!r.fecha_estimada && r.fecha_estimada < hoy })) : [],
        acuerdos,
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
}

// ─── Correo de la minuta ─────────────────────────────────────────────────────
// HTML con estilos en línea (los clientes de correo ignoran las hojas de estilo).
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
function fechaLargaServidor(fecha) {
  const d = new Date(`${fecha}T12:00:00Z`);
  return `${DIAS[d.getUTCDay()]} ${d.getUTCDate()} de ${MESES[d.getUTCMonth()]}`;
}
const fechaCortaServidor = fecha => (fecha ? `${Number(fecha.slice(8, 10))}/${Number(fecha.slice(5, 7))}` : '');
const mayuscula = t => t.charAt(0).toUpperCase() + t.slice(1);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const conSaltos = v => esc(v).replace(/\n/g, '<br>');
const nombreEquipo = x => [x.equipo_tipo, x.equipo_marca, x.equipo_modelo].filter(Boolean).join(' ');

function correoDeMinuta(m, titulo) {
  const NARANJA = '#E87722', GRIS = '#6b7280', BORDE = '#e5e7eb';
  const pill = (txt, color, fondo) => `<span style="display:inline-block;padding:2px 8px;border-radius:10px;font-size:12px;font-weight:600;color:${color};background:${fondo}">${txt}</span>`;
  const verde = t => pill(t, '#166534', '#dcfce7'), rojo = t => pill(t, '#991b1b', '#fee2e2'), gris = t => pill(t, '#374151', '#f3f4f6');
  const td = (html, extra = '') => `<td style="padding:7px 8px;border-bottom:1px solid ${BORDE};font-size:13px;vertical-align:top;${extra}">${html}</td>`;
  const tabla = filas => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">${filas.join('')}</table>`;
  const vacio = t => `<p style="margin:0;color:${GRIS};font-size:13px">${t}</p>`;
  const seccion = (t, cuerpo) => `<tr><td style="padding:18px 28px 0"><h3 style="margin:0 0 8px;font-size:15px;color:#111827;border-bottom:2px solid ${NARANJA};padding-bottom:4px">${t}</h3>${cuerpo}</td></tr>`;
  const equipo = x => `<b>${esc(x.equipo_id || 'General')}</b> <span style="color:${GRIS}">${esc(nombreEquipo(x))}</span>`;

  const est = m.estatus || [];
  const ok = est.filter(x => x.operativo === 1).length, no = est.filter(x => x.operativo === 0);
  const tareas = m.tareas_anteriores || [];
  const listas = tareas.filter(t => t.lista === 1).length;
  const kpi = (valor, txt, alerta) => `<td align="center" style="padding:10px;background:${alerta ? '#fef2f2' : '#f9fafb'};border:1px solid ${BORDE}"><div style="font-size:20px;font-weight:700;color:${alerta ? '#b91c1c' : '#111827'}">${valor}</div><div style="font-size:11px;color:${GRIS}">${txt}</div></td>`;

  // Del estatus se detallan solo los equipos no operativos, agrupados por cliente
  const porCliente = new Map();
  no.forEach(x => { const c = x.cliente || 'Sin cliente'; if (!porCliente.has(c)) porCliente.set(c, []); porCliente.get(c).push(x); });
  const estatusHtml = no.length
    ? [...porCliente.entries()].map(([c, lista]) => `<p style="margin:8px 0 4px;font-weight:600;font-size:13px">${esc(c)}</p>${tabla(lista.map(x => `<tr>${td(equipo(x))}${td(esc(x.comentario || ''))}</tr>`))}`).join('')
    : vacio(est.length ? 'Todos los equipos marcados están operativos.' : 'Sin estatus registrado.');

  return `<!DOCTYPE html><html><body style="margin:0;padding:0;background:#f3f4f6;font-family:Arial,Helvetica,sans-serif;color:#111827">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f6;padding:20px 0"><tr><td align="center">
<table role="presentation" width="640" cellpadding="0" cellspacing="0" style="max-width:640px;width:100%;background:#ffffff;border-radius:8px;overflow:hidden">
  <tr><td style="background:${NARANJA};padding:18px 28px">
    <div style="color:#fff;font-size:12px;letter-spacing:.5px;text-transform:uppercase">Transportes CyC · Minuta de operaciones</div>
    <div style="color:#fff;font-size:20px;font-weight:700;margin-top:4px">${esc(titulo)}</div>
  </td></tr>
  <tr><td style="padding:14px 28px 0;font-size:13px;color:${GRIS}">Registra ${esc(m.autor || '—')} · Asisten ${esc(m.asistentes.join(', ') || '—')}</td></tr>
  <tr><td style="padding:14px 28px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="6"><tr>
    ${kpi(`${ok}/${est.length}`, 'Equipos operativos')}
    ${kpi(no.length, 'No operativos', no.length > 0)}
    ${kpi(tareas.length ? `${listas}/${tareas.length}` : '—', 'Tareas de ayer listas')}
    ${kpi((m.avances || []).length, 'Trabajos del taller hoy')}
  </tr></table></td></tr>
  ${seccion('Equipos no operativos', estatusHtml)}
  ${seccion('Tareas del día anterior', tareas.length ? tabla(tareas.map(t => `<tr>${td(`<b>${esc(t.equipo_id || 'General')}</b> <span style="color:${GRIS}">${esc(t.avance)}</span>`)}${td(t.lista === 1 ? verde('Lista') : t.lista === 0 ? rojo('No quedó lista') : gris('Sin revisar'), 'white-space:nowrap')}${td(esc(t.comentario || ''))}</tr>`)) : vacio('No había tareas del taller en la minuta anterior.'))}
  ${seccion('Avances del día del taller', (m.avances || []).length ? tabla(m.avances.map(a => `<tr>${td(equipo(a))}${td(esc(a.avance))}</tr>`)) : vacio('Sin trabajos anotados.'))}
  ${seccion('Equipos detenidos', m.detenidos.length ? tabla(m.detenidos.map(d => `<tr>${td(`${equipo(d)}<br><span style="color:${GRIS}">${esc(d.causa)}</span>`)}${td(`Desde el ${fechaCortaServidor(d.detenido_desde)} (${d.dias_detenido} d)${d.estimado_operativo ? `<br>Vuelta estimada: ${fechaCortaServidor(d.estimado_operativo)}` : ''}`, 'white-space:nowrap;color:' + GRIS)}</tr>`)) : vacio('Ninguno.'))}
  ${seccion('Repuestos', m.repuestos.length ? tabla(m.repuestos.map(r => `<tr>${td(`<b>${esc(r.equipo_id || 'General')}</b> ${esc(r.repuesto)}`)}${td(gris(esc(r.estado)), 'white-space:nowrap')}${td(r.fecha_estimada ? `Estimado: ${fechaCortaServidor(r.fecha_estimada)}` : '', 'white-space:nowrap;color:' + GRIS)}</tr>`)) : vacio('Ninguno.'))}
  ${m.trabajos_del_dia ? seccion('Trabajos del día', `<p style="margin:0;font-size:13px;line-height:1.5">${conSaltos(m.trabajos_del_dia)}</p>`) : ''}
  ${m.novedades ? seccion('Novedades', `<p style="margin:0;font-size:13px;line-height:1.5">${conSaltos(m.novedades)}</p>`) : ''}
  ${seccion('Acuerdos', m.acuerdos.length ? tabla(m.acuerdos.map(a => `<tr>${td(esc(a.texto))}${td(esc(a.responsable), 'white-space:nowrap')}${td(`${fechaCortaServidor(a.fecha)} ${a.cumplido ? verde('Cumplido') : a.vencido ? rojo('Vencido') : ''}`, 'white-space:nowrap')}</tr>`)) : vacio('Ninguno.'))}
  <tr><td style="padding:22px 28px">
    <a href="${OPS_URL}/#minutas" style="display:inline-block;background:${NARANJA};color:#fff;text-decoration:none;font-weight:600;font-size:13px;padding:9px 16px;border-radius:6px">Abrir minutas en Operaciones</a>
  </td></tr>
  <tr><td style="background:#f9fafb;padding:12px 28px;border-top:1px solid ${BORDE};font-size:11px;color:${GRIS};text-align:center">Correo enviado desde el módulo de Operaciones de Transportes CyC.</td></tr>
</table></td></tr></table></body></html>`;
}
