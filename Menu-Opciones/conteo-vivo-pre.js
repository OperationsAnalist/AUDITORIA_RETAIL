document.addEventListener("DOMContentLoaded", async () => {
  if (typeof window.requireAuth === "function") window.requireAuth();

  const clienteRaw = localStorage.getItem("clienteSeleccionado");
  if (!clienteRaw) return (window.location.href = "./clientes-retail.html");

  const cliente = JSON.parse(clienteRaw);
  const esPredi = cliente.tipo_flujo === "PREDISTRIBUIDO";
  const urlAuditoriaDestino = esPredi ? "./auditoria-sodimac-pre.html" : "./auditoria-cliente.html";
  const user = typeof window.getUser === "function" ? window.getUser() : null;

  // --- RESTRICCIÓN DE ACCESO EXCLUSIVO ---
  function normalizarTexto(v) {
    return String(v || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }

  const AUTORIZADO_NOMBRE = "celis carhuaricra, jean marco";
  if (normalizarTexto(user?.nombre) !== AUTORIZADO_NOMBRE) {
    window.location.href = urlAuditoriaDestino;
    return;
  }

  // ELEMENTOS DOM
  const clienteLogo = document.getElementById("clienteLogo");
  const pillModuloVivo = document.getElementById("pillModuloVivo");
  const lblKpiUnicos = document.getElementById("lblKpiUnicos");
  const subtituloVivo = document.getElementById("subtituloVivo");
  const kpiAuditores = document.getElementById("kpiAuditores");
  const kpiTotalLineas = document.getElementById("kpiTotalLineas");
  const kpiLpnsUnicos = document.getElementById("kpiLpnsUnicos");
  const bloquesAuditoresContainer = document.getElementById("bloquesAuditoresContainer");
  const badgeConexionVivo = document.getElementById("badgeConexionVivo");
  const btnVolverAuditoria = document.getElementById("btnVolverAuditoria");
  const filtroVivoInput = document.getElementById("filtroVivoInput");
  const chkAutoScroll = document.getElementById("chkAutoScroll");
  const loadingOverlay = document.getElementById("loadingOverlay");

  if (!esPredi) {
    if (pillModuloVivo) pillModuloVivo.textContent = "AUDITORIA RETAIL";
    if (lblKpiUnicos) lblKpiUnicos.textContent = "PALLETS ÚNICOS";
    if (filtroVivoInput) filtroVivoInput.placeholder = "🔍 Filtrar por auditor, Tienda, Pallet o EAN...";
  }
  // CONFIGURACIÓN DE ACTIVIDAD EN VIVO (Si supera este tiempo sin registrar, pasa a OFFLINE)
  const TIEMPO_LIMITE_ONLINE_SEGUNDOS = 120; // 2 minutos

  // ESTADO EN MEMORIA
  const cacheNombresAuditores = new Map();
  const cacheActividadLocal = new Map(); // email -> timestamp ms de última edición detectada en vivo
  const snapshotFilasPrevias = new Map(); // id -> { bulto, tienda, ean, cantidad }
  let primeraCargaCompleta = false;
  let sincronizando = false;
  let pendientesRecarga = false;
  let canalRealtime = null;
  let pollingInterval = null;

  function obtenerTimestampRegistroMs(item) {
    const raw = item?.updated_at || item?.created_at || item?.fecha || null;
    if (!raw) return 0;
    const ms = new Date(raw).getTime();
    return Number.isFinite(ms) ? ms : 0;
  }

  function formatearFechaHoraCorta(ms) {
    if (!ms || !Number.isFinite(ms) || ms <= 0) return "Sin registros";
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return "Sin registros";

    const dd = String(d.getDate()).padStart(2, "0");
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const aa = String(d.getFullYear()).slice(-2);
    const hh = String(d.getHours()).padStart(2, "0");
    const min = String(d.getMinutes()).padStart(2, "0");
    const ss = String(d.getSeconds()).padStart(2, "0");

    return `${dd}/${mm}/${aa} ${hh}:${min}:${ss}`;
  }
  // CABECERA
  if (clienteLogo) {
    clienteLogo.src = !cliente.logo_url
      ? "../IMG/logo.png"
      : cliente.logo_url.startsWith("IMG/")
        ? "../" + cliente.logo_url
        : cliente.logo_url;
    clienteLogo.onerror = () => { clienteLogo.src = "../IMG/logo.png"; };
  }

  if (subtituloVivo) {
    subtituloVivo.textContent = `Cliente: ${cliente.nombre} | Supervisor en piso: ${user?.nombre || "-"}`;
  }

  if (btnVolverAuditoria) {
    btnVolverAuditoria.addEventListener("click", () => {
      window.location.href = urlAuditoriaDestino;
    });
  }
  if (filtroVivoInput) {
    filtroVivoInput.addEventListener("input", aplicarFiltroVisual);
  }

  // RESOLVER NOMBRE COMPLETO DESDE PLANILLA (CON CACHÉ)
  async function obtenerNombreAuditor(email) {
    const key = String(email || "").trim().toLowerCase();
    if (!key) return "Auditor sin identificar";
    if (cacheNombresAuditores.has(key)) return cacheNombresAuditores.get(key);

    if (normalizarTexto(user?.email) === key && user?.nombre) {
      cacheNombresAuditores.set(key, user.nombre);
      return user.nombre;
    }

    try {
      if (typeof window.apiPost === "function") {
        const res = await window.apiPost("validarUsuario", { usuario: email });
        if (res?.user?.nombre) {
          cacheNombresAuditores.set(key, res.user.nombre);
          return res.user.nombre;
        }
      }
    } catch (_) {
      // Fallback al correo si el usuario no figura en PLANILLA
    }

    const fallback = email.split("@")[0].toUpperCase();
    cacheNombresAuditores.set(key, fallback);
    return fallback;
  }

  function actualizarEstadoConexion(texto, ok = true) {
    if (!badgeConexionVivo) return;
    badgeConexionVivo.textContent = texto;
    badgeConexionVivo.style.backgroundColor = ok ? "#dcfce7" : "#fee2e2";
    badgeConexionVivo.style.color = ok ? "#16a34a" : "#dc2626";
    badgeConexionVivo.style.borderColor = ok ? "#bbf7d0" : "#fecaca";
  }

  function horaActual() {
    return new Date().toLocaleTimeString("es-PE", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit"
    });
  }

  // CARGA Y RENDERIZADO INCREMENTAL EN VIVO
  async function refrescarDatosEnVivo(esInicial = false) {
    if (sincronizando) {
      pendientesRecarga = true;
      return;
    }
    sincronizando = true;

    if (esInicial && loadingOverlay) loadingOverlay.classList.remove("oculto");

    try {
      const [items, lotes] = await Promise.all([
        window.getConteoItems(cliente.id),
        typeof window.getConteoLotesCliente === "function"
          ? window.getConteoLotesCliente(cliente.id)
          : Promise.resolve([])
      ]);

      // Agrupar por auditor
      const mapaAuditores = new Map();

      (lotes || []).forEach((lote) => {
        const email = String(lote.auditor_email || "").trim();
        if (!email) return;
        const k = email.toLowerCase();
        if (!mapaAuditores.has(k)) {
          mapaAuditores.set(k, {
            email,
            estado: String(lote.estado || "ABIERTO").toUpperCase(),
            items: [],
            ultimoId: 0,
            ultimoRegistroMs: 0
          });
        } else if (String(lote.estado || "").toUpperCase() === "ABIERTO") {
          mapaAuditores.get(k).estado = "ABIERTO";
        }
      });

      (items || []).forEach((item) => {
        const email = String(item.auditor_email || "").trim();
        if (!email) return;
        const k = email.toLowerCase();
        if (!mapaAuditores.has(k)) {
          mapaAuditores.set(k, {
            email,
            estado: "ABIERTO",
            items: [],
            ultimoId: 0,
            ultimoRegistroMs: 0
          });
        }
        const grupo = mapaAuditores.get(k);
        grupo.items.push(item);
        if (Number(item.id) > grupo.ultimoId) grupo.ultimoId = Number(item.id);

        const tsItem = obtenerTimestampRegistroMs(item);
        if (tsItem > grupo.ultimoRegistroMs) {
          grupo.ultimoRegistroMs = tsItem;
        }
      });

      const ahoraMs = Date.now();
      const limiteMs = TIEMPO_LIMITE_ONLINE_SEGUNDOS * 1000;

      // Resolver nombres completos y determinar estado ONLINE / OFFLINE
      const grupos = Array.from(mapaAuditores.values());
      await Promise.all(
        grupos.map(async (g) => {
          const k = g.email.toLowerCase();
          const tsLocal = cacheActividadLocal.get(k) || 0;
          if (tsLocal > g.ultimoRegistroMs) {
            g.ultimoRegistroMs = tsLocal;
          }

          g.estaOnline =
            g.estado === "ABIERTO" &&
            g.ultimoRegistroMs > 0 &&
            (ahoraMs - g.ultimoRegistroMs) <= limiteMs;

          g.nombreCompleto = await obtenerNombreAuditor(g.email);
        })
      );

      // Ordenar: primero los ONLINE activos, luego por última actividad más reciente
      grupos.sort((a, b) => {
        if (a.estaOnline && !b.estaOnline) return -1;
        if (!a.estaOnline && b.estaOnline) return 1;
        if (b.ultimoRegistroMs !== a.ultimoRegistroMs) {
          return b.ultimoRegistroMs - a.ultimoRegistroMs;
        }
        return b.ultimoId - a.ultimoId;
      });
      renderizarBloquesAuditores(grupos, items || []);
      primeraCargaCompleta = true;
      actualizarEstadoConexion(`● En vivo • ${horaActual()}`, true);
    } catch (error) {
      console.error("Error refrescando conteo en vivo:", error);
      actualizarEstadoConexion("⚠ Reconectando...", false);
    } finally {
      sincronizando = false;
      if (esInicial && loadingOverlay) loadingOverlay.classList.add("oculto");
      if (pendientesRecarga) {
        pendientesRecarga = false;
        refrescarDatosEnVivo(false);
      }
    }
  }

  function renderizarBloquesAuditores(grupos, todosLosItems) {
    // Actualizar KPIs globales (LPNs únicos en Predi / Pallets únicos en Regular)
    const unicosGlobales = new Set();
    todosLosItems.forEach((it) => {
      const claveUnica = esPredi
        ? String(it.tienda || "").trim().toUpperCase()
        : String(it.bulto || "").trim().toUpperCase();
      if (claveUnica) unicosGlobales.add(claveUnica);
    });

    if (kpiAuditores) kpiAuditores.textContent = grupos.length;
    if (kpiTotalLineas) kpiTotalLineas.textContent = todosLosItems.length;
    if (kpiLpnsUnicos) kpiLpnsUnicos.textContent = unicosGlobales.size;

    if (!grupos.length) {
      bloquesAuditoresContainer.innerHTML = `
        <div class="empty-live-box">
          <h3>Aún no hay auditores registrando este cliente</h3>
          <p>En cuanto un auditor abra el módulo de conteo o escanee el primer código, su bloque aparecerá aquí automáticamente.</p>
        </div>
      `;
      return;
    }

    // Quitar mensaje vacío si existía
    const emptyBox = bloquesAuditoresContainer.querySelector(".empty-live-box");
    if (emptyBox) emptyBox.remove();

    const keysActivas = new Set();
    const col2Header = esPredi ? "Paleta" : "Tienda";
    const col3Header = esPredi ? "LPN" : "Pallet";
    const etiquetaUnicos = esPredi ? "LPNs ÚNICOS" : "PALLETS ÚNICOS";

    grupos.forEach((grupo) => {
      const keyAuditor = grupo.email.toLowerCase();
      keysActivas.add(keyAuditor);

      let blockEl = bloquesAuditoresContainer.querySelector(`[data-auditor-key="${CSS.escape(keyAuditor)}"]`);

      if (!blockEl) {
        blockEl = document.createElement("article");
        blockEl.className = "auditor-block";
        blockEl.dataset.auditorKey = keyAuditor;
        blockEl.innerHTML = `
          <header class="auditor-block-header">
            <div class="auditor-info">
              <h2 class="auditor-nombre"></h2>
              <span class="auditor-email"></span>
            </div>
            <div class="auditor-header-right">
              <div class="ultimo-registro-box">
                <span>HORA ULTIMO REGISTRO =</span>
                <strong class="val-ultimo-registro">Sin registros</strong>
              </div>
              <div class="auditor-badges">
                <span class="badge-auditor-stat stat-items">ITEMS = 0</span>
                <span class="badge-auditor-stat stat-lpns">${etiquetaUnicos} = 0</span>
                <span class="badge-estado-lote badge-estado-offline">● OFFLINE</span>
              </div>
            </div>
          </header>
          <div class="tabla-scroll-bloque">
            <table class="vivo-table">
              <thead>
                <tr>
                  <th>ITEM</th>
                  <th>${col2Header}</th>
                  <th>${col3Header}</th>
                  <th>EAN</th>
                  <th>Cantidad</th>
                </tr>
              </thead>
              <tbody class="tbody-auditor"></tbody>
            </table>
          </div>
        `;
        bloquesAuditoresContainer.appendChild(blockEl);
      }

      // Actualizar cabecera del bloque
      blockEl.querySelector(".auditor-nombre").textContent = grupo.nombreCompleto;
      blockEl.querySelector(".auditor-email").textContent = grupo.email;
      blockEl.querySelector(".val-ultimo-registro").textContent = formatearFechaHoraCorta(grupo.ultimoRegistroMs);

      const unicosAuditor = new Set();
      grupo.items.forEach((it) => {
        const claveUnica = esPredi
          ? String(it.tienda || "").trim().toUpperCase()
          : String(it.bulto || "").trim().toUpperCase();
        if (claveUnica) unicosAuditor.add(claveUnica);
      });

      blockEl.querySelector(".stat-items").textContent = `ITEMS = ${grupo.items.length}`;
      blockEl.querySelector(".stat-lpns").textContent = `${etiquetaUnicos} = ${unicosAuditor.size}`;
      const badgeEstado = blockEl.querySelector(".badge-estado-lote");
      if (grupo.estaOnline) {
        badgeEstado.className = "badge-estado-lote badge-estado-online";
        badgeEstado.textContent = "● ONLINE";
      } else {
        badgeEstado.className = "badge-estado-lote badge-estado-offline";
        badgeEstado.textContent = "● OFFLINE";
      }
      // Sincronizar filas del bloque sin resetear el scroll
      const tbody = blockEl.querySelector(".tbody-auditor");
      const scrollWrap = blockEl.querySelector(".tabla-scroll-bloque");
      const idsActuales = new Set();
      let huboCambioEnBloque = false;

      grupo.items.forEach((item, index) => {
        const rowId = String(item.id);
        idsActuales.add(rowId);

        const col2Val = esPredi ? String(item.bulto ?? "") : String(item.tienda ?? "");
        const col3Val = esPredi ? String(item.tienda ?? "") : String(item.bulto ?? "");
        const ean = String(item.ean ?? "");
        const cantidad = item.cantidad !== null && item.cantidad !== undefined ? String(item.cantidad) : "";

        const previo = snapshotFilasPrevias.get(rowId);
        let tr = tbody.querySelector(`tr[data-row-id="${CSS.escape(rowId)}"]`);

        if (!tr) {
          tr = document.createElement("tr");
          tr.dataset.rowId = rowId;
          tr.innerHTML = `
            <td class="col-item">${index + 1}</td>
            <td data-col="col2"></td>
            <td data-col="col3"></td>
            <td class="col-ean" data-col="ean"></td>
            <td class="col-cant" data-col="cantidad"></td>
          `;
          tr.querySelector('[data-col="col2"]').textContent = col2Val;
          tr.querySelector('[data-col="col3"]').textContent = col3Val;
          tr.querySelector('[data-col="ean"]').textContent = ean;
          tr.querySelector('[data-col="cantidad"]').textContent = cantidad;

          tbody.appendChild(tr);

          if (primeraCargaCompleta) {
            huboCambioEnBloque = true;
            tr.classList.add("fila-nueva-live");
            setTimeout(() => tr.classList.remove("fila-nueva-live"), 3000);
          }
        } else {
          tr.querySelector(".col-item").textContent = index + 1;
          const cambios = [
            { col: "col2", nuevo: col2Val, viejo: previo?.col2Val ?? "" },
            { col: "col3", nuevo: col3Val, viejo: previo?.col3Val ?? "" },
            { col: "ean", nuevo: ean, viejo: previo?.ean ?? "" },
            { col: "cantidad", nuevo: cantidad, viejo: previo?.cantidad ?? "" }
          ];

          cambios.forEach(({ col, nuevo, viejo }) => {
            const td = tr.querySelector(`[data-col="${col}"]`);
            if (td && td.textContent !== nuevo) {
              td.textContent = nuevo;
              if (primeraCargaCompleta && nuevo !== viejo) {
                huboCambioEnBloque = true;
                td.classList.add("celda-actualizada-live");
                setTimeout(() => td.classList.remove("celda-actualizada-live"), 3000);
              }
            }
          });
        }

        snapshotFilasPrevias.set(rowId, { col2Val, col3Val, ean, cantidad });
      });
      // Remover filas eliminadas por el auditor
      Array.from(tbody.querySelectorAll("tr[data-row-id]")).forEach((trExistente) => {
        if (!idsActuales.has(trExistente.dataset.rowId)) {
          snapshotFilasPrevias.delete(trExistente.dataset.rowId);
          trExistente.remove();
        }
      });

      // Si hubo inserción o edición en vivo, actualizamos hora y estado ONLINE al instante
      if (huboCambioEnBloque) {
        const ahoraCambioMs = Date.now();
        cacheActividadLocal.set(keyAuditor, ahoraCambioMs);
        blockEl.querySelector(".val-ultimo-registro").textContent = formatearFechaHoraCorta(ahoraCambioMs);

        if (grupo.estado === "ABIERTO") {
          badgeEstado.className = "badge-estado-lote badge-estado-online";
          badgeEstado.textContent = "● ONLINE";
        }

        if (chkAutoScroll?.checked && scrollWrap) {
          scrollWrap.scrollTop = scrollWrap.scrollHeight;
        }
      }
    });

    // Remover bloques de auditores que ya no existan (por ejemplo tras Reiniciar ciclo)
    Array.from(bloquesAuditoresContainer.querySelectorAll("[data-auditor-key]")).forEach((el) => {
      if (!keysActivas.has(el.dataset.auditorKey)) {
        el.remove();
      }
    });

    aplicarFiltroVisual();
  }

  function aplicarFiltroVisual() {
    const q = normalizarTexto(filtroVivoInput?.value);
    const bloques = Array.from(bloquesAuditoresContainer.querySelectorAll(".auditor-block"));

    bloques.forEach((bloque) => {
      const nombreAuditor = normalizarTexto(bloque.querySelector(".auditor-nombre")?.textContent);
      const emailAuditor = normalizarTexto(bloque.querySelector(".auditor-email")?.textContent);
      const coincideAuditor = !q || nombreAuditor.includes(q) || emailAuditor.includes(q);

      const filas = Array.from(bloque.querySelectorAll(".tbody-auditor tr"));
      let filasVisibles = 0;

      filas.forEach((tr) => {
        const textoFila = normalizarTexto(tr.textContent);
        const visible = coincideAuditor || textoFila.includes(q);
        tr.style.display = visible ? "" : "none";
        if (visible) filasVisibles++;
      });

      bloque.style.display = coincideAuditor || filasVisibles > 0 ? "" : "none";
    });
  }

  // SUSCRIPCIÓN REALTIME EN SUPABASE + POLLING DE RESPALDO
  function iniciarTiempoReal() {
    try {
      if (window.supabase && typeof window.supabase.createClient === "function") {
        const sbUrl = "https://nejbtfzioxmernkknkmv.supabase.co";
        const sbKey = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5lamJ0Znppb3htZXJua2tua212Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTAyNzQ0NDUsImV4cCI6MjEwNTg1MDQ0NX0.UAGuqFHP8i-OK9pNEZSMgEGxcdPctZDM3TigMN_cxI8";
        const sbClient = window.supabase.createClient(sbUrl, sbKey);

        canalRealtime = sbClient
          .channel(`conteo-vivo-${cliente.id}`)
          .on(
            "postgres_changes",
            { event: "*", schema: "public", table: "conteo_items", filter: `client_id=eq.${cliente.id}` },
            () => refrescarDatosEnVivo(false)
          )
          .on(
            "postgres_changes",
            { event: "*", schema: "public", table: "conteo_lotes", filter: `client_id=eq.${cliente.id}` },
            () => refrescarDatosEnVivo(false)
          )
          .subscribe();
      }
    } catch (e) {
      console.warn("Realtime WebSocket no disponible, usando sincronización automática:", e);
    }

    pollingInterval = setInterval(() => {
      if (document.visibilityState === "visible") {
        refrescarDatosEnVivo(false);
      }
    }, 3000);
  }

  window.addEventListener("beforeunload", () => {
    if (pollingInterval) clearInterval(pollingInterval);
    if (canalRealtime) canalRealtime.unsubscribe();
  });

  await refrescarDatosEnVivo(true);
  iniciarTiempoReal();
});
