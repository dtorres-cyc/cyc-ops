/* Minutas de operaciones: pantalla del panel #panel-minutas.
   Tres vistas: Estado actual (lo que Cris proyecta y Diego revisa), Nueva
   minuta (pensada para llenarse en el celular) e Historial. Al guardar se
   muestra el informe de la minuta, desde donde se puede volver a editarla o
   enviarla por correo (a Luca, Nicole, Cristóbal y Diego).
   Mientras se escribe, la minuta se guarda sola como borrador (en el
   servidor y en este navegador) para no perderla si se cierra la página.
   Usa escHtml() y toast() de index.html. El servidor está en /minutas.js. */
const Minutas = (() => {
  const TIPO = { diaria: 'Diaria', lunes: 'Lunes', presentacion: 'Presentación' };
  // Para frases: «la minuta de presentación del miércoles 25»
  const MINUTA = { diaria: 'minuta diaria', lunes: 'minuta de los lunes', presentacion: 'minuta de presentación' };
  // Quiénes se proponen como asistentes según el tipo de reunión
  const ASISTEN = { diaria: ['Cris', 'Héctor'], lunes: ['Diego', 'Cris', 'Héctor'], presentacion: ['Diego', 'Cris'] };
  const X = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';

  let ctx = null;          // hoy, tipos, estados de repuesto, asistentes (lo entrega el servidor)
  let equipos = [];        // flota, para el selector de equipo
  let vista = 'estado';
  let f = null;            // minuta que se está escribiendo
  let fichas = {};         // equipo_id → datos del equipo (tipo, marca, modelo)
  const SIN_CLIENTE = 'Sin cliente';

  const $ = id => document.getElementById(id);
  const api = async (url, opciones) => {
    const r = await fetch(url, opciones);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'No se pudo completar la acción');
    return j;
  };
  const enviar = (metodo, url, cuerpo) => api(url, { method: metodo, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo) });

  // «2026-11-24» → «martes 24 de noviembre»
  function fechaLarga(fecha) {
    return new Date(`${fecha}T12:00:00`).toLocaleDateString('es-CL', { weekday: 'long', day: 'numeric', month: 'long' });
  }
  // «2026-11-24» → «24 nov»
  function fechaCorta(fecha) {
    return fecha ? new Date(`${fecha}T12:00:00`).toLocaleDateString('es-CL', { day: 'numeric', month: 'short' }).replace('.', '') : '';
  }
  const nombreEquipo = e => [e.tipo || e.equipo_tipo, e.marca || e.equipo_marca, e.modelo || e.equipo_modelo].filter(Boolean).join(' ');
  const plural = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;

  // ─── Entrada ───────────────────────────────────────────────────────────────
  async function abrir() {
    try {
      if (!ctx) ctx = await api('/api/minutas/contexto');
      equipos = await api('/api/equipos');
    } catch (e) { toast(e.message, 'error'); return; }
    ver(vista);
  }

  function ver(cual) {
    vista = cual;
    document.querySelectorAll('.mn-tabs button').forEach(b => b.classList.toggle('active', b.dataset.mn === cual));
    $('mnEstado').hidden = cual !== 'estado';
    $('mnForm').hidden = cual !== 'nueva';
    $('mnHistorial').hidden = cual !== 'historial';
    $('mnInforme').hidden = cual !== 'informe';
    if (cual === 'estado') cargarEstado();
    else if (cual === 'informe') { /* lo dibuja verInforme() */ }
    else if (cual === 'nueva') { if (!f) nuevaMinuta(ctx.hoy, ctx.tipo_sugerido); else pintarFormulario(); }
    else cargarHistorial();
  }

  // ─── Estado actual ─────────────────────────────────────────────────────────
  function filaAcuerdo(a, conOrigen) {
    return `<div class="mn-fila ${a.cumplido ? 'cumplido' : ''}">
      <input type="checkbox" class="mn-check" ${a.cumplido ? 'checked' : ''} onchange="Minutas.cumplir(${a.id}, this.checked)" aria-label="Marcar como cumplido">
      <div class="mn-fila-cuerpo">
        <div class="mn-fila-titulo">${escHtml(a.texto)}</div>
        <div class="mn-fila-sub">${escHtml(a.responsable)}${conOrigen ? ` · acordado el ${fechaCorta(a.minuta_fecha)}` : ''}</div>
      </div>
      <div class="mn-fila-lado">
        <span class="mn-pill ${a.vencido ? 'rojo' : ''}">${a.vencido ? 'Vencido · ' : ''}${fechaCorta(a.fecha)}</span>
      </div>
    </div>`;
  }

  function filaDetenido(d) {
    const dias = d.dias_detenido;
    const atrasado = d.estimado_operativo && ctx && d.estimado_operativo < ctx.hoy;
    return `<div class="mn-fila">
      <div class="mn-fila-cuerpo">
        <div class="mn-fila-titulo">${escHtml(d.equipo_id)} <span style="font-weight:500;color:var(--text-secondary)">${escHtml(nombreEquipo(d))}</span></div>
        <div class="mn-fila-sub">${escHtml(d.causa)}</div>
      </div>
      <div class="mn-fila-lado">
        <span class="mn-pill ${dias > 7 ? 'rojo' : dias > 2 ? 'ambar' : ''}">${plural(dias, 'día detenido', 'días detenido')}</span>
        <span>${d.estimado_operativo ? `${atrasado ? 'Debía volver' : 'Vuelve'} el ${fechaCorta(d.estimado_operativo)}` : 'Sin fecha de vuelta'}</span>
      </div>
    </div>`;
  }

  function filaRepuesto(r) {
    const color = { 'por pedir': 'rojo', pedido: 'ambar', 'en tránsito': 'ambar', recibido: 'verde' }[r.estado] || '';
    return `<div class="mn-fila">
      <div class="mn-fila-cuerpo">
        <div class="mn-fila-titulo">${escHtml(r.repuesto)}</div>
        <div class="mn-fila-sub">${r.equipo_id ? `Para ${escHtml(r.equipo_id)}` : 'Sin equipo asociado'}</div>
      </div>
      <div class="mn-fila-lado">
        <span class="mn-pill ${color}">${escHtml(r.estado)}</span>
        <span>${r.fecha_estimada ? `${r.atrasado ? 'Se esperaba' : 'Llega'} el ${fechaCorta(r.fecha_estimada)}` : ''}</span>
      </div>
    </div>`;
  }

  async function cargarEstado() {
    let d;
    try { d = await api('/api/minutas/estado'); } catch (e) { toast(e.message, 'error'); return; }
    const vencidos = d.acuerdos.filter(a => a.vencido).length;
    const u = d.ultima;
    $('mnEstado').innerHTML = `
      ${d.falta_hoy ? `<div class="mn-aviso"><span>Hoy todavía no hay minuta.</span><button class="btn btn-primary btn-sm" onclick="Minutas.ver('nueva')">Escribir la de hoy</button></div>` : ''}
      ${u ? `<p class="mn-nota" style="margin-bottom:14px">Según la <strong>${MINUTA[u.tipo]}</strong> del <strong>${fechaLarga(u.fecha)}</strong>, registrada por ${escHtml(u.autor || '—')}.</p>`
          : '<p class="mn-nota" style="margin-bottom:14px">Todavía no hay minutas. La primera se escribe en «Nueva minuta».</p>'}
      <div class="mn-kpis">
        <div class="mn-kpi ${d.detenidos.length ? 'alerta' : ''}"><b>${d.detenidos.length}</b><small>Equipos detenidos</small></div>
        <div class="mn-kpi"><b>${d.repuestos.length}</b><small>Repuestos pendientes</small></div>
        <div class="mn-kpi"><b>${d.acuerdos.length}</b><small>Acuerdos abiertos</small></div>
        <div class="mn-kpi ${vencidos ? 'alerta' : ''}"><b>${vencidos}</b><small>Acuerdos vencidos</small></div>
      </div>
      <div class="mn-card"><h3>Equipos detenidos <span class="mn-count">${d.detenidos.length}</span></h3>
        ${d.detenidos.map(filaDetenido).join('') || '<div class="mn-vacio">Ningún equipo detenido en la última minuta.</div>'}</div>
      <div class="mn-card"><h3>Repuestos pendientes <span class="mn-count">${d.repuestos.length}</span></h3>
        ${d.repuestos.map(filaRepuesto).join('') || '<div class="mn-vacio">Sin repuestos pendientes.</div>'}</div>
      <div class="mn-card"><h3>Acuerdos abiertos <span class="mn-count">${d.acuerdos.length}</span></h3>
        ${d.acuerdos.map(a => filaAcuerdo(a, true)).join('') || '<div class="mn-vacio">No hay acuerdos pendientes.</div>'}</div>
      ${u && (u.trabajos_del_dia || u.novedades) ? `<div class="mn-card">
        ${u.trabajos_del_dia ? `<h3>Trabajos del día</h3><div class="mn-texto" style="margin-bottom:14px">${escHtml(u.trabajos_del_dia)}</div>` : ''}
        ${u.novedades ? `<h3>Novedades</h3><div class="mn-texto">${escHtml(u.novedades)}</div>` : ''}
      </div>` : ''}`;
  }

  async function cumplir(id, cumplido) {
    try {
      await enviar('PATCH', `/api/minutas/acuerdos/${id}`, { cumplido });
      toast(cumplido ? 'Acuerdo cumplido' : 'Acuerdo reabierto');
      if (vista === 'estado') cargarEstado(); else if (vista === 'historial') cargarHistorial();
    } catch (e) { toast(e.message, 'error'); }
  }

  // ─── Nueva minuta ──────────────────────────────────────────────────────────
  // Deja en «f» la minuta de esa fecha y tipo: la que ya existe, o una en blanco.
  // Si hay un borrador más nuevo que lo guardado (aquí o en el servidor), lo retoma.
  let cargando = 0;
  async function nuevaMinuta(fecha, tipo) {
    const turno = ++cargando;
    await guardarBorradorYa();
    let r;
    try { r = await api(`/api/minutas/una?fecha=${fecha}&tipo=${tipo}`); } catch (e) { toast(e.message, 'error'); return; }
    if (turno !== cargando) return; // llegó otra carga después de esta
    const m = r.minuta;
    fichas = {};
    [...equipos, ...r.flota].forEach(e => { fichas[e.equipo_id] = e; });
    f = {
      fecha, tipo, existe: !!m, editable: r.editable, id: m?.id || null, guardadaMs: m ? msServidor(m.updated_at) : 0,
      autor: m ? m.autor : (ctx.autor || 'Cris'),
      asistentes: new Set(m ? m.asistentes : ASISTEN[tipo]),
      trabajos_del_dia: m?.trabajos_del_dia || '', novedades: m?.novedades || '',
      detenidos: (m?.detenidos || []).map(d => ({ equipo_id: d.equipo_id, causa: d.causa, desde: d.desde || '', estimado_operativo: d.estimado_operativo || '' })),
      repuestos: (m?.repuestos || []).map(x => ({ equipo_id: x.equipo_id || '', repuesto: x.repuesto, estado: x.estado, fecha_estimada: x.fecha_estimada || '' })),
      acuerdos: (m?.acuerdos || []).map(a => ({ id: a.id, texto: a.texto, responsable: a.responsable, fecha: a.fecha })),
      estatus: armarEstatus(m?.estatus || [], r.flota),
      avances: (m?.avances || []).map(a => ({ id: a.id, equipo_id: a.equipo_id || '', avance: a.avance })),
      tareas_anteriores: r.tareas_anteriores.map(t => ({ id: t.id, equipo_id: t.equipo_id || '', avance: t.avance, lista: t.lista, comentario: t.comentario || '' })),
      tareas_origen: r.tareas_origen,
      borrador: null,
    };
    retomarBorrador(r.borrador);
    pintarFormulario();
  }

  // Todos los equipos activos agrupados por cliente. Lo ya guardado manda; los
  // equipos que falten se agregan sin marcar, con el cliente del calendario.
  function armarEstatus(guardado, flota) {
    const filas = guardado.map(x => ({ equipo_id: x.equipo_id, cliente: x.cliente || '', operativo: x.operativo, comentario: x.comentario || '' }));
    const ya = new Set(filas.map(x => x.equipo_id));
    flota.filter(e => !ya.has(e.equipo_id)).forEach(e => filas.push({ equipo_id: e.equipo_id, cliente: e.cliente || '', operativo: null, comentario: '' }));
    return filas;
  }

  // ─── Borrador automático ───────────────────────────────────────────────────
  const claveLocal = (fecha, tipo) => `cyc-minuta-borrador:${fecha}:${tipo}`;
  const leerLocal = clave => { try { return JSON.parse(localStorage.getItem(clave) || 'null'); } catch { return null; } };
  const borrarLocal = clave => { try { localStorage.removeItem(clave); } catch { /* sin almacenamiento */ } };
  // «2026-12-01 13:05:00» (UTC, de SQLite) → milisegundos
  const msServidor = t => (t ? Date.parse(t.replace(' ', 'T') + 'Z') : 0);
  const horaCorta = ms => new Date(ms).toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' });

  function datosFormulario() {
    return {
      autor: f.autor, asistentes: [...f.asistentes], trabajos_del_dia: f.trabajos_del_dia, novedades: f.novedades,
      detenidos: f.detenidos, repuestos: f.repuestos, acuerdos: f.acuerdos,
      estatus: f.estatus, avances: f.avances, tareas_anteriores: f.tareas_anteriores,
    };
  }

  function retomarBorrador(delServidor) {
    if (!f.editable) return;
    let local = leerLocal(claveLocal(f.fecha, f.tipo));
    // Un borrador de este navegador más viejo que la minuta guardada ya no sirve
    if (local && local.t < f.guardadaMs) { borrarLocal(claveLocal(f.fecha, f.tipo)); local = null; }
    const enServidor = delServidor ? { datos: delServidor.datos, t: msServidor(delServidor.updated_at) } : null;
    // Se queda con el más reciente de los dos
    const b = [local, enServidor].filter(Boolean).sort((a, c) => c.t - a.t)[0];
    if (!b || !b.datos) return;
    const d = b.datos;
    Object.assign(f, {
      autor: d.autor ?? f.autor, asistentes: new Set(d.asistentes || []),
      trabajos_del_dia: d.trabajos_del_dia || '', novedades: d.novedades || '',
      detenidos: d.detenidos || [], repuestos: d.repuestos || [], acuerdos: d.acuerdos || [],
      avances: d.avances || [],
    });
    // Estatus: lo del borrador sobre la flota de hoy (por si entró o salió un equipo)
    if (Array.isArray(d.estatus)) {
      const porEquipo = new Map(d.estatus.map(x => [x.equipo_id, x]));
      f.estatus = f.estatus.map(x => porEquipo.get(x.equipo_id) ? { ...x, ...porEquipo.get(x.equipo_id) } : x);
    }
    // Tareas anteriores: solo las que siguen existiendo
    if (Array.isArray(d.tareas_anteriores)) {
      const porId = new Map(d.tareas_anteriores.map(t => [t.id, t]));
      f.tareas_anteriores = f.tareas_anteriores.map(t => porId.has(t.id) ? { ...t, lista: porId.get(t.id).lista, comentario: porId.get(t.id).comentario || '' } : t);
    }
    f.borrador = { t: b.t };
  }

  let esperaBorrador = null;
  let borradorPendiente = false;
  function marcarCambio() {
    if (!f || !f.editable) return;
    const t = Date.now();
    try { localStorage.setItem(claveLocal(f.fecha, f.tipo), JSON.stringify({ t, datos: datosFormulario() })); } catch { /* sin almacenamiento */ }
    borradorPendiente = true;
    estadoBorrador('Guardando borrador…');
    clearTimeout(esperaBorrador);
    esperaBorrador = setTimeout(guardarBorradorYa, 1200);
  }
  async function guardarBorradorYa(alSalir) {
    clearTimeout(esperaBorrador);
    if (!borradorPendiente || !f) return;
    borradorPendiente = false;
    const cuerpo = JSON.stringify({ fecha: f.fecha, tipo: f.tipo, datos: datosFormulario() });
    try {
      // keepalive: el envío sigue aunque se esté cerrando la página
      const r = await fetch('/api/minutas/borrador', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: cuerpo, keepalive: !!alSalir && cuerpo.length < 60000 });
      if (!r.ok) throw new Error();
      estadoBorrador(`Borrador guardado · ${horaCorta(Date.now())}`);
    } catch {
      estadoBorrador('Sin conexión: el borrador quedó guardado en este equipo');
    }
  }
  function estadoBorrador(txt) { const el = $('mnBorrador'); if (el) el.textContent = txt; }

  async function descartarBorrador() {
    if (!confirm('¿Descartar el borrador y volver a lo último guardado?')) return;
    borradorPendiente = false;
    clearTimeout(esperaBorrador);
    borrarLocal(claveLocal(f.fecha, f.tipo));
    try { await api(`/api/minutas/borrador?fecha=${f.fecha}&tipo=${f.tipo}`, { method: 'DELETE' }); } catch { /* sigue igual */ }
    nuevaMinuta(f.fecha, f.tipo);
  }

  const opcionesEquipo = (elegido, vacio) => `<option value="">${vacio}</option>` +
    equipos.map(e => `<option value="${escHtml(e.equipo_id)}" ${e.equipo_id === elegido ? 'selected' : ''}>${escHtml(e.equipo_id)}${nombreEquipo(e) ? ' · ' + escHtml(nombreEquipo(e)) : ''}</option>`).join('') +
    // Un equipo que ya no está activo en la flota igual se muestra, para no perderlo
    (elegido && !equipos.some(e => e.equipo_id === elegido) ? `<option value="${escHtml(elegido)}" selected>${escHtml(elegido)}</option>` : '');

  // Cada campo lleva data-l (lista), data-i (posición) y data-c (campo): así
  // un solo listener guarda lo que se escribe sin volver a dibujar el formulario.
  const campo = (lista, i, c) => `data-l="${lista}" data-i="${i}" data-c="${c}"`;
  const quitar = (lista, i) => `<button type="button" class="mn-quitar" title="Quitar" aria-label="Quitar" onclick="Minutas.quitar('${lista}', ${i})">${X}</button>`;

  function itemDetenido(d, i) {
    return `<div class="mn-item">
      <div class="mn-ancho"><label class="mn-lbl">Equipo</label><select ${campo('detenidos', i, 'equipo_id')}>${opcionesEquipo(d.equipo_id, 'Elegir equipo…')}</select></div>
      <div class="mn-ancho"><label class="mn-lbl">Causa</label><input type="text" ${campo('detenidos', i, 'causa')} value="${escHtml(d.causa)}" placeholder="Qué lo tiene detenido"></div>
      <div><label class="mn-lbl">Detenido desde</label><input type="date" ${campo('detenidos', i, 'desde')} value="${d.desde}" max="${f.fecha}"></div>
      <div><label class="mn-lbl">Vuelve a operar</label><input type="date" ${campo('detenidos', i, 'estimado_operativo')} value="${d.estimado_operativo}"></div>
      ${quitar('detenidos', i)}
    </div>`;
  }
  function itemRepuesto(r, i) {
    return `<div class="mn-item">
      <div class="mn-ancho"><label class="mn-lbl">Equipo (opcional)</label><select ${campo('repuestos', i, 'equipo_id')}>${opcionesEquipo(r.equipo_id, 'Sin equipo')}</select></div>
      <div class="mn-ancho"><label class="mn-lbl">Repuesto</label><input type="text" ${campo('repuestos', i, 'repuesto')} value="${escHtml(r.repuesto)}" placeholder="Qué repuesto falta"></div>
      <div><label class="mn-lbl">Estado</label><select ${campo('repuestos', i, 'estado')}>${ctx.estados_repuesto.map(e => `<option ${e === r.estado ? 'selected' : ''}>${e}</option>`).join('')}</select></div>
      <div><label class="mn-lbl">Llega</label><input type="date" ${campo('repuestos', i, 'fecha_estimada')} value="${r.fecha_estimada}"></div>
      ${quitar('repuestos', i)}
    </div>`;
  }
  function itemAcuerdo(a, i) {
    return `<div class="mn-item acuerdo">
      <div class="mn-ancho"><label class="mn-lbl">Acuerdo</label><input type="text" ${campo('acuerdos', i, 'texto')} value="${escHtml(a.texto)}" placeholder="Qué se acordó" required></div>
      <div><label class="mn-lbl">Responsable</label><input type="text" list="mnPersonas" ${campo('acuerdos', i, 'responsable')} value="${escHtml(a.responsable)}" placeholder="Quién" required></div>
      <div><label class="mn-lbl">Fecha</label><input type="date" ${campo('acuerdos', i, 'fecha')} value="${a.fecha}" required></div>
      ${quitar('acuerdos', i)}
    </div>`;
  }

  const nombreDe = id => { const e = fichas[id]; return e ? nombreEquipo(e) : ''; };

  // Estatus por cliente: un grupo por cliente con sus equipos
  function pintarEstatus() {
    const grupos = new Map();
    f.estatus.forEach((x, i) => {
      const c = x.cliente || SIN_CLIENTE;
      if (!grupos.has(c)) grupos.set(c, []);
      grupos.get(c).push(i);
    });
    const orden = [...grupos.keys()].sort((a, b) => (a === SIN_CLIENTE) - (b === SIN_CLIENTE) || a.localeCompare(b, 'es'));
    const total = f.estatus.length, ok = f.estatus.filter(x => x.operativo === 1).length, no = f.estatus.filter(x => x.operativo === 0).length;
    $('mnEstatusResumen').innerHTML = `<span class="mn-pill verde">${plural(ok, 'operativo', 'operativos')}</span><span class="mn-pill ${no ? 'rojo' : ''}">${plural(no, 'no operativo', 'no operativos')}</span>${total - ok - no ? `<span class="mn-pill ambar">${total - ok - no} sin marcar</span>` : ''}`;
    $('mnEstatus').innerHTML = orden.map(c => {
      const idx = grupos.get(c);
      const okC = idx.filter(i => f.estatus[i].operativo === 1).length;
      return `<div class="mn-cliente">
        <div class="mn-cliente-cab">
          <strong>${escHtml(c)}</strong><span class="mn-count">${okC}/${idx.length} operativos</span>
          <button type="button" class="btn btn-sm mn-todos" onclick="Minutas.todosOperativos(${escHtml(JSON.stringify(c === SIN_CLIENTE ? '' : c))})">Todos operativos</button>
        </div>
        ${idx.map(i => filaEstatus(f.estatus[i], i)).join('')}
      </div>`;
    }).join('') || '<div class="mn-vacio">No hay equipos activos en la flota.</div>';
  }
  function filaEstatus(x, i) {
    return `<div class="mn-est ${x.operativo === 1 ? 'ok' : x.operativo === 0 ? 'no' : ''}">
      <div class="mn-est-equipo"><b>${escHtml(x.equipo_id)}</b> <span>${escHtml(nombreDe(x.equipo_id))}</span></div>
      <div class="mn-est-botones" role="group" aria-label="Estado de ${escHtml(x.equipo_id)}">
        <button type="button" class="mn-btn-ok" aria-pressed="${x.operativo === 1}" onclick="Minutas.marcar(${i}, 1)">✓ Operativo</button>
        <button type="button" class="mn-btn-no" aria-pressed="${x.operativo === 0}" onclick="Minutas.marcar(${i}, 0)">✗ No operativo</button>
      </div>
      ${x.operativo === 0 ? `<input type="text" class="mn-est-com" ${campo('estatus', i, 'comentario')} value="${escHtml(x.comentario)}" placeholder="¿Por qué no está operativo?">` : ''}
    </div>`;
  }

  function itemAvance(a, i) {
    return `<div class="mn-item avance">
      <div><label class="mn-lbl">Equipo en que se trabaja</label><select ${campo('avances', i, 'equipo_id')}>${opcionesEquipo(a.equipo_id, 'Sin equipo / general')}</select></div>
      <div class="mn-ancho"><label class="mn-lbl">Trabajo / avance</label><input type="text" ${campo('avances', i, 'avance')} value="${escHtml(a.avance)}" placeholder="Qué se hace o se avanzó hoy"></div>
      ${quitar('avances', i)}
    </div>`;
  }

  function filaTarea(t, i) {
    return `<div class="mn-est ${t.lista === 1 ? 'ok' : t.lista === 0 ? 'no' : ''}">
      <div class="mn-est-equipo"><b>${t.equipo_id ? escHtml(t.equipo_id) : 'General'}</b> <span>${escHtml(t.avance)}</span></div>
      <div class="mn-est-botones" role="group" aria-label="¿Quedó lista?">
        <button type="button" class="mn-btn-ok" aria-pressed="${t.lista === 1}" onclick="Minutas.revisar(${i}, 1)">✓ Lista</button>
        <button type="button" class="mn-btn-no" aria-pressed="${t.lista === 0}" onclick="Minutas.revisar(${i}, 0)">✗ No quedó lista</button>
      </div>
      ${t.lista === 0 ? `<input type="text" class="mn-est-com" ${campo('tareas_anteriores', i, 'comentario')} value="${escHtml(t.comentario)}" placeholder="¿Por qué no se completó?">` : ''}
    </div>`;
  }
  function pintarTareas() {
    const o = f.tareas_origen;
    const listas = f.tareas_anteriores.filter(t => t.lista === 1).length;
    $('mnTareasOrigen').innerHTML = o
      ? `Tareas del taller anotadas el ${fechaLarga(o.fecha).replace(',', '')} (${MINUTA[o.tipo]}). ${listas} de ${f.tareas_anteriores.length} listas.`
      : 'No hay tareas del taller en la minuta anterior. Las que anotes hoy en «Avances del día» aparecerán aquí mañana.';
    $('mnTareas').innerHTML = f.tareas_anteriores.map(filaTarea).join('');
    $('mnPasarTareas').hidden = !f.tareas_anteriores.some(t => t.lista === 0);
  }

  function pintarListas() {
    $('mnDetenidos').innerHTML = f.detenidos.map(itemDetenido).join('') || '<div class="mn-vacio">Ningún equipo detenido.</div>';
    $('mnRepuestos').innerHTML = f.repuestos.map(itemRepuesto).join('') || '<div class="mn-vacio">Sin repuestos pendientes.</div>';
    $('mnAcuerdos').innerHTML = f.acuerdos.map(itemAcuerdo).join('') || '<div class="mn-vacio">Sin acuerdos todavía.</div>';
    $('mnAvances').innerHTML = f.avances.map(itemAvance).join('') || '<div class="mn-vacio">Sin trabajos anotados todavía.</div>';
    pintarEstatus();
    pintarTareas();
    if (!f.editable) $('mnForm').querySelectorAll('#mnCuerpo input, #mnCuerpo select, #mnCuerpo textarea, #mnCuerpo button').forEach(el => { el.disabled = true; });
  }

  function pintarFormulario() {
    const aviso = !f.editable
      ? `<div class="mn-aviso lectura"><span>La minuta del ${fechaLarga(f.fecha)} ya no se puede editar: solo la de hoy y la del día hábil anterior.</span></div>`
      : f.existe ? `<div class="mn-aviso"><span>Ya existe la ${MINUTA[f.tipo]} del ${fechaLarga(f.fecha)}: la estás editando.</span></div>` : '';
    const avisoBorrador = f.borrador
      ? `<div class="mn-aviso borrador"><span>Se recuperó el borrador de las ${horaCorta(f.borrador.t)}: sigue donde quedaste.</span><button type="button" class="btn btn-sm" onclick="Minutas.descartarBorrador()">Descartar borrador</button></div>` : '';
    $('mnForm').innerHTML = `
      ${aviso}${avisoBorrador}
      <div class="mn-card">
        <div class="mn-dos">
          <div><label class="mn-lbl" for="mnFecha">Fecha</label><input type="date" id="mnFecha" value="${f.fecha}" max="${ctx.hoy}"></div>
          <div><label class="mn-lbl" for="mnTipo">Reunión</label><select id="mnTipo">${ctx.tipos.map(t => `<option value="${t}" ${t === f.tipo ? 'selected' : ''}>${TIPO[t]}</option>`).join('')}</select></div>
        </div>
      </div>
      <div id="mnCuerpo">
        <div class="mn-card">
          <h3>Asistentes</h3>
          <div class="mn-chips">${ctx.asistentes.map(n => `<label class="mn-chip"><input type="checkbox" data-asistente="${n}" ${f.asistentes.has(n) ? 'checked' : ''}> ${n}</label>`).join('')}</div>
          ${ctx.autor ? '' : `<div style="margin-top:14px;max-width:260px"><label class="mn-lbl" for="mnAutor">Registra</label><input type="text" id="mnAutor" list="mnPersonas" value="${escHtml(f.autor)}"></div>`}
        </div>
        <div class="mn-card">
          <h3>Estatus por cliente <span id="mnEstatusResumen" class="mn-resumen"></span></h3>
          <p class="mn-nota" style="margin-bottom:12px">Todos los equipos de la flota, agrupados por el cliente que tienen en el calendario. Un clic si está operativo; si no, anota por qué.</p>
          <div id="mnEstatus"></div>
        </div>
        <div class="mn-card">
          <h3>Equipos detenidos y repuestos</h3>
          <div class="mn-acciones" style="margin-bottom:14px">
            <button type="button" class="btn btn-sm" onclick="Minutas.copiarAnterior()">Copiar desde la minuta anterior</button>
            <button type="button" class="btn btn-sm" onclick="Minutas.sugerir()">Traer detenidos del calendario</button>
          </div>
          <label class="mn-lbl">Equipos detenidos</label>
          <div id="mnDetenidos"></div>
          <button type="button" class="btn btn-sm" onclick="Minutas.agregar('detenidos')">+ Equipo detenido</button>
          <label class="mn-lbl" style="margin-top:20px">Repuestos pendientes</label>
          <div id="mnRepuestos"></div>
          <button type="button" class="btn btn-sm" onclick="Minutas.agregar('repuestos')">+ Repuesto</button>
        </div>
        <div class="mn-card">
          <label class="mn-lbl" for="mnTrabajos">Trabajos del día</label>
          <textarea id="mnTrabajos" placeholder="Qué se hace hoy en el taller">${escHtml(f.trabajos_del_dia)}</textarea>
          <label class="mn-lbl" for="mnNovedades" style="margin-top:14px">Novedades (faena, clientes, personal)</label>
          <textarea id="mnNovedades" placeholder="${f.tipo === 'lunes' ? 'Incluye lo ocurrido el fin de semana' : 'Lo que Diego debería saber'}">${escHtml(f.novedades)}</textarea>
        </div>
        <div class="mn-card">
          <h3>Acuerdos</h3>
          <div id="mnAcuerdos"></div>
          <button type="button" class="btn btn-sm" onclick="Minutas.agregar('acuerdos')">+ Acuerdo</button>
        </div>
        <div class="mn-card">
          <h3>Tareas del día anterior</h3>
          <p class="mn-nota" id="mnTareasOrigen" style="margin-bottom:10px"></p>
          <div id="mnTareas"></div>
          <button type="button" class="btn btn-sm" id="mnPasarTareas" onclick="Minutas.pasarPendientes()" hidden>Pasar las no terminadas a los avances de hoy</button>
        </div>
        <div class="mn-card">
          <h3>Avances del día del taller</h3>
          <p class="mn-nota" style="margin-bottom:12px">Elige el equipo en que se trabaja y qué se hace. Mañana aparecerán como tareas del día anterior para marcar si quedaron listas.</p>
          <div id="mnAvances"></div>
          <button type="button" class="btn btn-sm" onclick="Minutas.agregar('avances')">+ Trabajo del taller</button>
        </div>
        <div class="mn-guardar">
          <button type="submit" class="btn btn-primary">${f.existe ? 'Guardar cambios' : 'Guardar minuta'}</button>
          ${f.editable ? `<span class="mn-borrador-estado" id="mnBorrador">${f.borrador ? `Borrador de las ${horaCorta(f.borrador.t)}` : 'Se guarda solo como borrador mientras escribes'}</span>` : ''}
        </div>
      </div>
      <datalist id="mnPersonas">${ctx.asistentes.map(n => `<option value="${n}"></option>`).join('')}</datalist>`;
    pintarListas();
  }

  // Guarda en «f» lo que se va escribiendo
  function alEscribir(e) {
    const t = e.target;
    if (t.dataset.l) f[t.dataset.l][Number(t.dataset.i)][t.dataset.c] = t.value;
    else if (t.dataset.asistente) { if (t.checked) f.asistentes.add(t.dataset.asistente); else f.asistentes.delete(t.dataset.asistente); }
    else if (t.id === 'mnTrabajos') f.trabajos_del_dia = t.value;
    else if (t.id === 'mnNovedades') f.novedades = t.value;
    else if (t.id === 'mnAutor') f.autor = t.value;
    else return;
    marcarCambio();
  }
  // Cambiar fecha o tipo abre la minuta que corresponda (o una en blanco)
  function alCambiar(e) {
    if (e.target.id === 'mnFecha' && e.target.value) nuevaMinuta(e.target.value, e.target.value === f.fecha ? f.tipo : (new Date(`${e.target.value}T12:00:00`).getDay() === 1 ? 'lunes' : 'diaria'));
    else if (e.target.id === 'mnTipo') nuevaMinuta(f.fecha, e.target.value);
  }

  function agregar(lista) {
    const nuevo = {
      detenidos: { equipo_id: '', causa: '', desde: f.fecha, estimado_operativo: '' },
      repuestos: { equipo_id: '', repuesto: '', estado: 'por pedir', fecha_estimada: '' },
      acuerdos: { texto: '', responsable: '', fecha: '' },
      avances: { equipo_id: '', avance: '' },
    }[lista];
    f[lista].push(nuevo);
    pintarListas();
    marcarCambio();
    // Deja el cursor en el primer campo de lo recién agregado
    const contenedor = { detenidos: 'mnDetenidos', repuestos: 'mnRepuestos', acuerdos: 'mnAcuerdos', avances: 'mnAvances' }[lista];
    $(contenedor).lastElementChild?.querySelector('select, input')?.focus();
  }
  function quitar_(lista, i) { f[lista].splice(i, 1); pintarListas(); marcarCambio(); }

  // Un clic marca el equipo; otro clic en el mismo botón lo deja sin marcar
  function marcar(i, valor) {
    if (!f.editable) return;
    const x = f.estatus[i];
    x.operativo = x.operativo === valor ? null : valor;
    pintarEstatus();
    marcarCambio();
    if (x.operativo === 0) document.querySelector(`#mnEstatus [data-i="${i}"][data-c="comentario"]`)?.focus();
  }
  function todosOperativos(cliente) {
    if (!f.editable) return;
    // Los que ya están como no operativos se respetan: tienen su comentario
    f.estatus.filter(x => (x.cliente || '') === cliente && x.operativo !== 0).forEach(x => { x.operativo = 1; });
    pintarEstatus();
    marcarCambio();
  }
  function revisar(i, valor) {
    if (!f.editable) return;
    const t = f.tareas_anteriores[i];
    t.lista = t.lista === valor ? null : valor;
    pintarTareas();
    marcarCambio();
    if (t.lista === 0) document.querySelector(`#mnTareas [data-i="${i}"][data-c="comentario"]`)?.focus();
  }
  // Lo que no quedó listo ayer pasa a la lista de trabajos de hoy
  function pasarPendientes() {
    const ya = new Set(f.avances.map(a => `${a.equipo_id}|${a.avance}`));
    const nuevas = f.tareas_anteriores.filter(t => t.lista === 0 && !ya.has(`${t.equipo_id}|${t.avance}`));
    f.avances.push(...nuevas.map(t => ({ equipo_id: t.equipo_id, avance: t.avance })));
    pintarListas();
    marcarCambio();
    toast(nuevas.length ? `${plural(nuevas.length, 'tarea pasada', 'tareas pasadas')} a los avances de hoy` : 'Esas tareas ya están en los avances de hoy');
  }

  // Suma a la lista los equipos que no estén ya anotados
  function sumarDetenidos(nuevos) {
    const ya = new Set(f.detenidos.map(d => d.equipo_id));
    const agregados = nuevos.filter(d => !ya.has(d.equipo_id));
    f.detenidos.push(...agregados.map(d => ({ equipo_id: d.equipo_id, causa: d.causa || '', desde: d.desde || '', estimado_operativo: d.estimado_operativo || '' })));
    return agregados.length;
  }

  async function copiarAnterior() {
    try {
      const r = await api(`/api/minutas/anterior?fecha=${f.fecha}&tipo=${f.tipo}`);
      if (!r.origen) { toast('No hay una minuta anterior con detenidos o repuestos', 'error'); return; }
      const n = sumarDetenidos(r.detenidos);
      const ya = new Set(f.repuestos.map(x => `${x.equipo_id}|${x.repuesto}`));
      const repuestos = r.repuestos.filter(x => !ya.has(`${x.equipo_id || ''}|${x.repuesto}`));
      f.repuestos.push(...repuestos.map(x => ({ equipo_id: x.equipo_id || '', repuesto: x.repuesto, estado: x.estado, fecha_estimada: x.fecha_estimada || '' })));
      pintarListas();
      marcarCambio();
      toast(`Copiado de la minuta del ${fechaCorta(r.origen.fecha)}: ${plural(n, 'equipo', 'equipos')} y ${plural(repuestos.length, 'repuesto', 'repuestos')}. Edita solo lo que cambió.`);
    } catch (e) { toast(e.message, 'error'); }
  }

  async function sugerir() {
    try {
      const n = sumarDetenidos(await api(`/api/minutas/sugeridos?fecha=${f.fecha}`));
      pintarListas();
      if (n) marcarCambio();
      toast(n ? `${plural(n, 'equipo agregado', 'equipos agregados')} desde el calendario. Revisa la causa.` : 'El calendario no tiene equipos detenidos que falten acá');
    } catch (e) { toast(e.message, 'error'); }
  }

  async function guardar(e) {
    e.preventDefault();
    if (!f.editable) return;
    const sinMarcar = f.estatus.filter(x => x.operativo === null).length;
    if (sinMarcar && !confirm(`${plural(sinMarcar, 'equipo queda', 'equipos quedan')} sin marcar en el estatus por cliente. ¿Guardar igual?`)) return;
    clearTimeout(esperaBorrador);
    borradorPendiente = false;
    try {
      const r = await enviar('PUT', '/api/minutas', {
        fecha: f.fecha, tipo: f.tipo, autor: f.autor, asistentes: [...f.asistentes],
        trabajos_del_dia: f.trabajos_del_dia, novedades: f.novedades,
        detenidos: f.detenidos, repuestos: f.repuestos, acuerdos: f.acuerdos,
        estatus: f.estatus, avances: f.avances,
        tareas_anteriores: f.tareas_anteriores.map(t => ({ id: t.id, lista: t.lista, comentario: t.comentario })),
      });
      borrarLocal(claveLocal(f.fecha, f.tipo));
      toast(f.existe ? 'Minuta actualizada' : 'Minuta guardada');
      f = null;
      mostrarInforme(r.minuta);
    } catch (err) { toast(err.message, 'error'); marcarCambio(); }
  }

  function editar(fecha, tipo) {
    f = null;
    vista = 'nueva';
    document.querySelectorAll('.mn-tabs button').forEach(b => b.classList.toggle('active', b.dataset.mn === 'nueva'));
    $('mnEstado').hidden = true; $('mnHistorial').hidden = true; $('mnInforme').hidden = true; $('mnForm').hidden = false;
    nuevaMinuta(fecha, tipo);
  }

  // ─── Informe ───────────────────────────────────────────────────────────────
  // Cómo quedó la minuta, listo para revisar, imprimir o volver a editar.
  async function verInforme(id) {
    try { mostrarInforme(await api(`/api/minutas/${id}`)); } catch (e) { toast(e.message, 'error'); }
  }

  function mostrarInforme(m) {
    ver('informe');
    document.querySelectorAll('.mn-tabs button').forEach(b => b.classList.remove('active'));
    const est = m.estatus || [];
    const ok = est.filter(x => x.operativo === 1).length, no = est.filter(x => x.operativo === 0).length, sin = est.length - ok - no;
    const tareas = m.tareas_anteriores || [];
    const listas = tareas.filter(t => t.lista === 1).length;
    const grupos = new Map();
    est.forEach(x => { const c = x.cliente || SIN_CLIENTE; if (!grupos.has(c)) grupos.set(c, []); grupos.get(c).push(x); });
    const clientes = [...grupos.keys()].sort((a, b) => (a === SIN_CLIENTE) - (b === SIN_CLIENTE) || a.localeCompare(b, 'es'));
    const marcaEst = v => (v === 1 ? '<span class="mn-pill verde">Operativo</span>' : v === 0 ? '<span class="mn-pill rojo">No operativo</span>' : '<span class="mn-pill">Sin marcar</span>');
    const marcaTarea = v => (v === 1 ? '<span class="mn-pill verde">Lista</span>' : v === 0 ? '<span class="mn-pill rojo">No quedó lista</span>' : '<span class="mn-pill">Sin revisar</span>');
    const vacio = t => `<div class="mn-vacio">${t}</div>`;
    const seccion = (titulo, cuerpo) => `<section class="mn-inf-sec"><h3>${titulo}</h3>${cuerpo}</section>`;

    $('mnInforme').innerHTML = `
      <div class="mn-acciones mn-no-print" style="margin-bottom:16px">
        ${m.editable ? `<button type="button" class="btn btn-primary btn-sm" onclick="Minutas.editar('${m.fecha}', '${m.tipo}')">Editar minuta</button>` : ''}
        <button type="button" class="btn btn-sm" id="mnEnviarCorreo" onclick="Minutas.enviarCorreo(${m.id})">${m.enviada_en ? 'Reenviar por correo' : 'Enviar por correo'}</button>
        <button type="button" class="btn btn-sm" onclick="Minutas.imprimir()">Imprimir / PDF</button>
        <button type="button" class="btn btn-sm" onclick="Minutas.ver('estado')">Volver al estado actual</button>
        <span class="mn-nota" id="mnEnviada">${textoEnviada(m)}</span>
        ${m.editable ? '' : '<span class="mn-nota">Esta minuta ya no se puede editar: solo la de hoy y la del día hábil anterior.</span>'}
      </div>
      <article class="mn-card mn-informe">
        <header class="mn-inf-cab">
          <div>
            <div class="mn-inf-sup">Transportes CyC · Informe de minuta</div>
            <h2>${TIPO[m.tipo]} · ${(t => t.charAt(0).toUpperCase() + t.slice(1))(fechaLarga(m.fecha))}</h2>
            <div class="mn-nota">Registra ${escHtml(m.autor || '—')} · Asisten ${escHtml(m.asistentes.join(', ') || '—')}</div>
          </div>
        </header>
        <div class="mn-kpis">
          <div class="mn-kpi"><b>${ok}/${est.length}</b><small>Equipos operativos</small></div>
          <div class="mn-kpi ${no ? 'alerta' : ''}"><b>${no}</b><small>No operativos</small></div>
          <div class="mn-kpi"><b>${tareas.length ? `${listas}/${tareas.length}` : '—'}</b><small>Tareas de ayer listas</small></div>
          <div class="mn-kpi"><b>${(m.avances || []).length}</b><small>Trabajos del taller hoy</small></div>
        </div>
        ${sin ? `<div class="mn-aviso"><span>${plural(sin, 'equipo quedó', 'equipos quedaron')} sin marcar en el estatus. Revisa si falta información.</span></div>` : ''}
        ${seccion('Estatus por cliente', clientes.map(c => `<div class="mn-inf-cliente"><h4>${escHtml(c)} <span class="mn-count">${grupos.get(c).filter(x => x.operativo === 1).length}/${grupos.get(c).length} operativos</span></h4>
          <table class="mn-tabla"><tbody>${grupos.get(c).map(x => `<tr class="${x.operativo === 0 ? 'no' : ''}"><td><b>${escHtml(x.equipo_id)}</b> <span class="mn-gris">${escHtml(nombreEquipo(x))}</span></td><td class="mn-td-estado">${marcaEst(x.operativo)}</td><td>${escHtml(x.comentario || '')}</td></tr>`).join('')}</tbody></table></div>`).join('') || vacio('Sin estatus registrado.'))}
        ${seccion('Tareas del día anterior', tareas.length ? `<table class="mn-tabla"><tbody>${tareas.map(t => `<tr class="${t.lista === 0 ? 'no' : ''}"><td><b>${escHtml(t.equipo_id || 'General')}</b> <span class="mn-gris">${escHtml(t.avance)}</span></td><td class="mn-td-estado">${marcaTarea(t.lista)}</td><td>${escHtml(t.comentario || '')}</td></tr>`).join('')}</tbody></table>` : vacio('No había tareas del taller en la minuta anterior.'))}
        ${seccion('Avances del día del taller', (m.avances || []).length ? `<table class="mn-tabla"><tbody>${m.avances.map(a => `<tr><td><b>${escHtml(a.equipo_id || 'General')}</b> <span class="mn-gris">${escHtml(nombreEquipo(a))}</span></td><td colspan="2">${escHtml(a.avance)}</td></tr>`).join('')}</tbody></table>` : vacio('Sin trabajos anotados.'))}
        ${seccion('Equipos detenidos', m.detenidos.map(filaDetenido).join('') || vacio('Ninguno.'))}
        ${seccion('Repuestos', m.repuestos.map(filaRepuesto).join('') || vacio('Ninguno.'))}
        ${m.trabajos_del_dia ? seccion('Trabajos del día', `<div class="mn-texto">${escHtml(m.trabajos_del_dia)}</div>`) : ''}
        ${m.novedades ? seccion('Novedades', `<div class="mn-texto">${escHtml(m.novedades)}</div>`) : ''}
        ${seccion('Acuerdos', m.acuerdos.map(a => filaAcuerdo(a, false)).join('') || vacio('Ninguno.'))}
      </article>`;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // ─── Enviar por correo ─────────────────────────────────────────────────────
  // «Enviada el 18/12 a las 10:32 por Cris». enviada_en viene en UTC desde SQLite.
  function textoEnviada(m) {
    if (!m.enviada_en) return '';
    const d = new Date(m.enviada_en.replace(' ', 'T') + 'Z');
    const cuando = d.toLocaleString('es-CL', { timeZone: 'America/Santiago', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });
    return `Enviada por correo el ${escHtml(cuando)}${m.enviada_por ? ` por ${escHtml(m.enviada_por)}` : ''}`;
  }

  async function enviarCorreo(id) {
    const para = ctx?.correo?.destinatarios || [];
    if (ctx?.correo && !ctx.correo.listo) { toast('El envío de correo todavía no está configurado en el servidor', 'error'); return; }
    if (!confirm(`¿Enviar esta minuta por correo a:\n${para.join('\n')}?`)) return;
    const boton = $('mnEnviarCorreo');
    if (boton) { boton.disabled = true; boton.textContent = 'Enviando…'; }
    try {
      const r = await enviar('POST', `/api/minutas/${id}/enviar`, {});
      toast('Minuta enviada por correo');
      if (boton) boton.textContent = 'Reenviar por correo';
      const nota = $('mnEnviada');
      if (nota) nota.innerHTML = textoEnviada(r);
    } catch (e) {
      toast(e.message, 'error');
      if (boton) boton.textContent = 'Enviar por correo';
    } finally { if (boton) boton.disabled = false; }
  }

  // Imprime solo el informe (el navegador permite guardarlo como PDF)
  function imprimir() {
    document.body.classList.add('mn-imprimiendo');
    const fin = () => { document.body.classList.remove('mn-imprimiendo'); window.removeEventListener('afterprint', fin); };
    window.addEventListener('afterprint', fin);
    window.print();
    setTimeout(fin, 1000);
  }

  // ─── Historial ─────────────────────────────────────────────────────────────
  function minutaHistorial(m) {
    const datos = [plural(m.detenidos.length, 'detenido', 'detenidos'), plural(m.repuestos.length, 'repuesto', 'repuestos'), plural(m.acuerdos.length, 'acuerdo', 'acuerdos')].join(' · ');
    const abiertos = m.acuerdos.filter(a => a.vencido).length;
    const noOperativos = (m.estatus || []).filter(x => x.operativo === 0).length;
    return `<details class="mn-minuta">
      <summary>
        <span class="mn-sum-fecha">${fechaLarga(m.fecha)}</span>
        <span class="mn-pill">${TIPO[m.tipo]}</span>
        ${abiertos ? `<span class="mn-pill rojo">${plural(abiertos, 'acuerdo vencido', 'acuerdos vencidos')}</span>` : ''}
        ${noOperativos ? `<span class="mn-pill ambar">${plural(noOperativos, 'no operativo', 'no operativos')}</span>` : ''}
        <span class="mn-sum-datos">${datos} · ${escHtml(m.autor || '')}</span>
      </summary>
      <div class="mn-detalle">
        <h4>Asistentes</h4><div class="mn-texto">${escHtml(m.asistentes.join(', ') || '—')}</div>
        <h4>Equipos detenidos</h4>${m.detenidos.map(d => `<div class="mn-fila"><div class="mn-fila-cuerpo"><div class="mn-fila-titulo">${escHtml(d.equipo_id)} <span style="font-weight:500;color:var(--text-secondary)">${escHtml(nombreEquipo(d))}</span></div><div class="mn-fila-sub">${escHtml(d.causa)}</div></div><div class="mn-fila-lado"><span>Desde el ${fechaCorta(d.detenido_desde)}</span><span>${d.estimado_operativo ? `Vuelta estimada: ${fechaCorta(d.estimado_operativo)}` : ''}</span></div></div>`).join('') || '<div class="mn-vacio">Ninguno.</div>'}
        <h4>Repuestos</h4>${m.repuestos.map(filaRepuesto).join('') || '<div class="mn-vacio">Ninguno.</div>'}
        ${m.trabajos_del_dia ? `<h4>Trabajos del día</h4><div class="mn-texto">${escHtml(m.trabajos_del_dia)}</div>` : ''}
        ${m.novedades ? `<h4>Novedades</h4><div class="mn-texto">${escHtml(m.novedades)}</div>` : ''}
        <h4>Acuerdos</h4>${m.acuerdos.map(a => filaAcuerdo(a, false)).join('') || '<div class="mn-vacio">Ninguno.</div>'}
        <div class="mn-acciones" style="margin-top:14px">
          <button class="btn btn-sm" onclick="Minutas.verInforme(${m.id})">Ver informe</button>
          ${m.editable ? `<button class="btn btn-sm" onclick="Minutas.editar('${m.fecha}', '${m.tipo}')">Editar minuta</button>` : ''}
        </div>
      </div>
    </details>`;
  }

  async function cargarHistorial() {
    const cont = $('mnHistorial');
    if (!cont.dataset.listo) {
      cont.dataset.listo = '1';
      cont.innerHTML = `
        <div class="mn-form mn-filtros">
          <select id="mnFTipo" aria-label="Tipo de reunión"><option value="">Todas las reuniones</option>${ctx.tipos.map(t => `<option value="${t}">${TIPO[t]}</option>`).join('')}</select>
          <input type="text" id="mnFEquipo" placeholder="Buscar por equipo…" aria-label="Buscar por equipo">
          <input type="date" id="mnFDesde" aria-label="Desde">
          <input type="date" id="mnFHasta" aria-label="Hasta" max="${ctx.hoy}">
        </div>
        <div id="mnLista"></div>`;
      let espera;
      cont.querySelectorAll('select, input').forEach(el => el.addEventListener('input', () => { clearTimeout(espera); espera = setTimeout(cargarHistorial, 250); }));
    }
    // Para conservar abiertas las minutas que ya estaban desplegadas
    const abiertas = new Set([...cont.querySelectorAll('details[open]')].map(d => d.dataset.k));
    const q = new URLSearchParams();
    for (const [k, id] of [['tipo', 'mnFTipo'], ['equipo', 'mnFEquipo'], ['desde', 'mnFDesde'], ['hasta', 'mnFHasta']]) if ($(id).value) q.set(k, $(id).value.trim());
    let d;
    try { d = await api('/api/minutas?' + q); } catch (e) { toast(e.message, 'error'); return; }
    if (!$('mnFDesde').value) $('mnFDesde').value = d.desde;
    if (!$('mnFHasta').value) $('mnFHasta').value = d.hasta;

    // Una sola línea de tiempo: minutas y días hábiles sin minuta, de lo más nuevo a lo más viejo.
    // Con un filtro puesto no se marcan faltas: el día puede tener una minuta que el filtro oculta.
    const conFiltro = q.has('tipo') || q.has('equipo');
    const lineas = d.minutas.map(m => ({ fecha: m.fecha, html: minutaHistorial(m).replace('<details class="mn-minuta">', `<details class="mn-minuta" data-k="${m.id}" ${abiertas.has(String(m.id)) ? 'open' : ''}>`) }));
    if (!conFiltro) d.dias_sin_minuta.forEach(fecha => lineas.push({ fecha, html: `<div class="mn-dia-falta">Sin minuta · <span style="text-transform:capitalize">${fechaLarga(fecha)}</span></div>` }));
    lineas.sort((a, b) => (a.fecha < b.fecha ? 1 : a.fecha > b.fecha ? -1 : 0));
    $('mnLista').innerHTML = (!conFiltro && d.dias_sin_minuta.length ? `<p class="mn-nota" style="margin-bottom:12px">${plural(d.dias_sin_minuta.length, 'día hábil sin minuta', 'días hábiles sin minuta')} en el período.</p>` : '')
      + (lineas.map(l => l.html).join('') || '<div class="mn-card"><div class="mn-vacio">No hay minutas en este período.</div></div>');
  }

  document.addEventListener('DOMContentLoaded', () => {
    const form = $('mnForm');
    if (!form) return;
    form.addEventListener('input', alEscribir);
    form.addEventListener('change', e => { alEscribir(e); alCambiar(e); });
    form.addEventListener('submit', guardar);
    // Al cerrar o esconder la página se manda lo pendiente; además ya quedó en este navegador
    window.addEventListener('pagehide', () => guardarBorradorYa(true));
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') guardarBorradorYa(true); });
  });

  return { abrir, ver, cumplir, agregar, quitar: quitar_, copiarAnterior, sugerir, editar, marcar, todosOperativos, revisar, pasarPendientes, descartarBorrador, verInforme, imprimir, enviarCorreo };
})();
