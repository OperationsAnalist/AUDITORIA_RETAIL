document.addEventListener("DOMContentLoaded", async () => {
  if (typeof window.requireAuth === "function") window.requireAuth();

  const clienteRaw = localStorage.getItem("clienteSeleccionado");
  if (!clienteRaw) return window.location.href = "./clientes-retail.html";
  
  const cliente = JSON.parse(clienteRaw);
  if (cliente.tipo_flujo !== "PREDISTRIBUIDO") return window.location.href = "./auditoria-cliente.html";

  const user = typeof window.getUser === "function" ? window.getUser() : null;
  const rol = String(user?.rol || "").toUpperCase();

  // --- DOM Elements ---
  const clienteLogo = document.getElementById("clienteLogo");
  const auditTrailBox = document.getElementById("auditTrailBox");
  
  const estadoQuery = document.getElementById("estadoQuery");
  const estadoConteo = document.getElementById("estadoConteo");
  const estadoProceso = document.getElementById("estadoProceso");
  const textoQuery = document.getElementById("textoQuery");
  const textoConteo = document.getElementById("textoConteo");
  const textoProceso = document.getElementById("textoProceso");
  const timelineBadgeConteo = document.getElementById("timelineBadgeConteo");
  
  const btnCargarQuery = document.getElementById("btnCargarQuery");
  const btnRegistrarConteo = document.getElementById("btnRegistrarConteo");
  const btnProcesar = document.getElementById("btnProcesar");
  const btnDescargar = document.getElementById("btnDescargar");
  const btnReiniciar = document.getElementById("btnReiniciar");
  const btnEnVivo = document.getElementById("btnEnVivo");
  const btnIrEditarDatos = document.getElementById("btnIrEditarDatos");
  const btnForzarN1 = document.getElementById("btnForzarN1");
  const inputQueryExcel = document.getElementById("inputQueryExcel");
  const reporteBody = document.getElementById("reporteBody");

  let queryCargadoActual = false;
  let reporteDescargado = false; // Candado de seguridad: exige descargar antes de reiniciar
  let procesandoEnCurso = false;
  let reiniciandoEnCurso = false;
  let reporteActualEnMemoria = [];
  // Modales
  const loadingOverlay = document.getElementById("loadingOverlay");
  const loadingTitle = document.getElementById("loadingTitle");
  const loadingText = document.getElementById("loadingText");
  const appModal = document.getElementById("appModal");
  const appModalOk = document.getElementById("appModalOk");
  if (appModalOk) appModalOk.addEventListener("click", () => appModal.classList.add("oculto"));

  if (clienteLogo) {
    clienteLogo.src = normalizarLogo(cliente.logo_url);
    clienteLogo.onerror = () => { clienteLogo.src = "../IMG/logo.png"; };
  }

// --- INICIALIZACIÓN ---
  configurarPermisos();
  
  if (rol === "SUPERADMIN" && auditTrailBox) {
    auditTrailBox.classList.remove("oculto");
    cargarLogsCliente();
  }

  await cargarEstado();

  // --- EVENTOS PREDISTRIBUIDO ---
  btnCargarQuery.addEventListener("click", () => {
    inputQueryExcel.click();
  });

inputQueryExcel.addEventListener("change", async (e) => {
    const archivo = e.target.files[0];
    if (!archivo) return;

    if (rol !== "SUPERADMIN" && rol !== "RETAIL") {
      mostrarModal("Acceso denegado", "No tiene permisos para cargar QUERY.", "error");
      inputQueryExcel.value = "";
      return;
    }

try {
      btnCargarQuery.disabled = true;
      reporteActualEnMemoria = [];
      reporteDescargado = false;
      estadoFiltro.prioridad = false;
      estadoFiltro.diferencia = null;
      localStorage.removeItem(`reportePredi_${cliente.id}`);
      localStorage.removeItem(`reporte_sodimac_${cliente.id}`);
      mostrarLoading("Cargando QUERY Predistribuido", "Leyendo archivo...");
      // 1. Leer y agrupar con la lógica de la Macro VBA
      const registros = await leerExcelQuerySodimac(archivo);

      if (!registros.length) {
        ocultarLoading();
        mostrarModal("Archivo sin datos", "El archivo no contiene registros válidos (LPN y SN).", "error");
        return;
      }

      actualizarLoading("Eliminando QUERY anterior...");
      await window.limpiarQueryCliente(cliente.id);

actualizarLoading("Creando nueva carga...");
      const upload = await window.crearQueryUpload({
        clientId: cliente.id,
        archivoNombre: archivo.name,
        email: user?.email || ""
      });

// --- NUEVA LÓGICA: LISTAS DE CÓDIGOS PARA DIVISIÓN (50 y 4) ---
      const codigosDiv50 = new Set([
        "HB00460281", "HB00477446", "HB00477447", "HB00477451",
        "HB00460268", "HB00460270", "HB00477449", "HB00460266",
        "HB00460269", "HB00477452", "HB00460267", "HB00477457",
        "HB00477448", "HB00460272", "HB00477455", "HB00477459",
        "HB00477453", "HB00477458", "HB00477445", "HB00460273",
        "HB00460271", "HB00460274", "HB00477450", "HB00460278",
        "HB00460276", "HB00460277"
      ]);

      const codigosDiv4 = new Set([
        "7000698940" // <-- ¡Aquí está tu nuevo código para dividir entre 4!
        // , "OTRO_CODIGO" <-- (Así agregas más a futuro, separado por comas)
      ]);

      // 2. Mapear datos a la estructura de Supabase (LPN irá en columna_e)
      const items = registros.map((r, index) => {
        // Limpiamos el SKU (SN) para asegurarnos de que coincida con las listas
        const snLimpio = String(r.sn || "").trim().toUpperCase();
        
        // Verificamos si el SKU está en alguna de las listas especiales
        let cantidadFinal = Number(r.cantidad) || 0;
        
        if (codigosDiv50.has(snLimpio)) {
          cantidadFinal = cantidadFinal / 50; // ¡Aplica la división entre 50!
        } else if (codigosDiv4.has(snLimpio)) {
          cantidadFinal = cantidadFinal / 4;  // ¡Aplica la nueva división entre 4!
        }

        return {
          upload_id: upload.id,
          client_id: cliente.id,
          fila_excel: index + 2,
          columna_e: r.lpn,      // Guardamos el LPN aquí
          sku: r.sn,             // Guardamos el SN aquí
          descripcion: r.descripcion,
          um: "EACH",            // UM Forzada por la macro
          cantidad: cantidadFinal // Guardamos la cantidad real (dividida si aplica)
        };
      });

      actualizarLoading("Guardando en base de datos...");
      await window.insertarQueryItems(items);

// Auditoría
      if (typeof window.registrarLog === "function") {
        await window.registrarLog(`CLIENTE_${cliente.id}`, 'CARGA_QUERY', user?.nombre || user?.email || 'Desconocido');
        if (rol === "SUPERADMIN") cargarLogsCliente();
      }

      await cargarEstado();
      await cargarReporteBase(); // Dibujamos la tabla inicial

      ocultarLoading();
      mostrarModal("Carga Exitosa", `Se agruparon y cargaron ${items.length} registros únicos (agrupados por LPN y SN).`, "success");

    } catch (error) {
      console.error(error);
      ocultarLoading();
      mostrarModal("Error", error.message, "error");
    } finally {
      btnCargarQuery.disabled = false;
      inputQueryExcel.value = "";
    }
  });

btnRegistrarConteo.addEventListener("click", () => {
    const rol = String(user?.rol || "").toUpperCase();

    // 1. Validar Permisos
    if (rol !== "SUPERADMIN" && rol !== "AUDITOR") {
      mostrarModal("Acceso denegado", "No tiene permisos para registrar CONTEO.", "error");
      return;
    }

    // 2. Validar que el Query esté cargado
    if (!queryCargadoActual) {
      mostrarModal(
        "QUERY pendiente",
        "Primero debe existir un QUERY cargado para este cliente.",
        "error"
      );
      return;
    }

    // 3. Dirigir a la nueva pantalla predistribuida
    window.location.href = "./conteo-sodimac-pre.html";
  });

  
// --- NUEVOS EVENTOS PARA PREDISTRIBUIDO ---
  if (btnEnVivo) {
    btnEnVivo.addEventListener("click", () => {
      const nombreNorm = String(user?.nombre || "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .toLowerCase();

      if (nombreNorm !== "celis carhuaricra, jean marco") {
        mostrarModal("Acceso denegado", "Solo el supervisor autorizado puede ingresar al monitor en vivo.", "error");
        return;
      }
      window.location.href = "./conteo-vivo-pre.html";
    });
  }

  if (btnIrEditarDatos) {
    btnIrEditarDatos.addEventListener("click", () => {
      // 1. Validamos que el Query ya esté cargado antes de dejarlo editar
      if (!queryCargadoActual) {
        mostrarModal("No permitido", "Debe cargar un QUERY antes de editar datos.", "error");
        return;
      }
      window.location.href = "./editar-datos.html";
    });
  }

// Ocultamos permanentemente el botón FORZAR N1 para Predistribuido
  if (btnForzarN1) {
    btnForzarN1.style.display = "none";
  }

  // --- BOTÓN REINICIAR (CON CANDADO DE SEGURIDAD Y LIMPIEZA VERIFICADA) ---
  if (btnReiniciar) {
    btnReiniciar.addEventListener("click", async () => {
      if (reiniciandoEnCurso || procesandoEnCurso) return;

      // 1. Validar el candado: Si existe reporte procesado, exigir descarga previa
      if (reporteActualEnMemoria.length > 0 && !reporteDescargado) {
        mostrarModal(
          "Descarga Requerida",
          "Por seguridad, debes hacer clic en 'DESCARGAR' para guardar el reporte final antes de reiniciar el ciclo.",
          "error"
        );
        return;
      }

      // 2. Pedir confirmación al usuario
      const confirmar = await mostrarConfirmacion(
        "¿Reiniciar ciclo de auditoría?",
        "ATENCIÓN: Esto eliminará permanentemente TODOS los datos de Query, Conteo y Reportes ÚNICAMENTE de este cliente Predistribuido en Supabase, dejando la interfaz de conteo en cero. ¿Desea continuar?"
      );

      if (!confirmar) return;

      // 3. Ejecutar el reinicio
      reiniciandoEnCurso = true;
      btnReiniciar.disabled = true;

      try {
        mostrarLoading("Reiniciando", "Eliminando y verificando limpieza en Supabase...");

        await window.reiniciarCliente(cliente.id);

        // Limpiamos todas las memorias locales del cliente
        reporteActualEnMemoria = [];
        queryCargadoActual = false;
        reporteDescargado = false;
        estadoFiltro.prioridad = false;
        estadoFiltro.diferencia = null;
        localStorage.removeItem(`reportePredi_${cliente.id}`);
        localStorage.removeItem(`reporte_sodimac_${cliente.id}`);
        sessionStorage.removeItem("autoProcesarSodimacPre");

        await cargarEstado();
        renderizarReporteDinamico();
        ocultarLoading();

        // Registrar en la huella de auditoría
        if (typeof window.registrarLog === "function") {
          await window.registrarLog(`CLIENTE_${cliente.id}`, 'REINICIAR', user?.nombre || user?.email || 'Desconocido');
          if (rol === "SUPERADMIN") cargarLogsCliente();
        }

        mostrarModal(
          "Reinicio Completo",
          "Se eliminaron todos los registros de este cliente Predistribuido. El ciclo inicia desde cero y los auditores verán su pantalla de conteo limpia.",
          "success"
        );
      } catch (error) {
        console.error(error);
        ocultarLoading();
        mostrarModal("Error", "No se pudo reiniciar el cliente: " + error.message, "error");
      } finally {
        reiniciandoEnCurso = false;
        btnReiniciar.disabled = false;
      }
    });
  }

btnProcesar.addEventListener("click", async () => {
    if (btnProcesar.disabled || procesandoEnCurso || reiniciandoEnCurso) return;

    procesandoEnCurso = true;
    try {
      btnProcesar.disabled = true;
      mostrarLoading("Procesando...", "Obteniendo datos y cruzando información...");

      // Conservamos comentarios previos por LPN|SKU para no perderlos al re-procesar
      const comentariosPrevios = new Map();
      reporteActualEnMemoria.forEach(prev => {
        if (prev.comentario) {
          comentariosPrevios.set(`${String(prev.lpn || "").trim()}|${String(prev.sku || "").trim()}`, prev.comentario);
        }
      });

      const [queryDataRaw, conteoData, maestraData] = await Promise.all([
        window.getQueryItems(cliente.id),
        window.getConteoItems(cliente.id),
        window.getMaestraSku()
      ]);

      const limpiar = (str) => String(str || "").replace(/^0+/, "").trim();
      const esCodigoValido = (v) => v && v !== "AGREGAR EN BD";

      const dictMaestra = new Map();
      maestraData.forEach(m => {
        const clave = limpiar(m.stock_number || m.sku || "");
        if (clave) dictMaestra.set(clave, m);
      });

      // Consolidar Query por LPN + SKU (protege también si se editaron filas en Editar Datos)
      const queryAgrupadoMap = new Map();
      queryDataRaw.forEach(q => {
        const lpn = String(q.columna_e || "").trim();
        const snRaw = String(q.sku || "").trim();
        const keyQS = `${limpiar(lpn)}|${limpiar(snRaw)}`;
        const qty = Number(q.cantidad) || 0;

        if (queryAgrupadoMap.has(keyQS)) {
          queryAgrupadoMap.get(keyQS).cantidad += qty;
        } else {
          queryAgrupadoMap.set(keyQS, {
            id: q.id,
            columna_e: lpn,
            sku: snRaw,
            descripcion: q.descripcion || "",
            um: q.um || "",
            cantidad: qty
          });
        }
      });

      const queryData = Array.from(queryAgrupadoMap.values());

      let reporte = queryData.map(q => {
        const lpn = String(q.columna_e || "").trim();
        const snRaw = String(q.sku || "").trim();
        const snLimpio = limpiar(snRaw);
        const qty = Number(q.cantidad) || 0;
        const um = String(q.um || "").trim().toUpperCase();

        const m = dictMaestra.get(snLimpio) || {};
        let um_min = "N2";
        if (["EACH", "UN", "PZA", "UNIDAD", "CJ", "PCS"].includes(um)) um_min = "N1";

        let vInner = Number(m.valor_inner) || 1;
        let vEan14 = Number(m.valor_ean_14) || 1;
        let planCalculado = 0;
        if (um_min === "N1") planCalculado = qty;
        else if (um_min === "N2") planCalculado = qty * vInner;
        else if (um_min === "N3") planCalculado = qty * vEan14;
        else planCalculado = qty;

        return {
          id_query: q.id,
          lpn: lpn,
          sku: snRaw,
          descripcion: m.descripcion || q.descripcion || "",
          um: um,
          cantidad: qty,
          ean_13: m.ean_13 || "AGREGAR EN BD",
          valor_ean_13: m.valor_ean_13 || 1,
          inner_code: m.inner_code || "AGREGAR EN BD",
          valor_inner: m.valor_inner || 1,
          ean_14: m.ean_14 || "AGREGAR EN BD",
          valor_ean_14: m.valor_ean_14 || 1,
          um_min: um_min,
          plan: planCalculado,
          real: 0,
          paleta: "",
          paletasSet: new Set(),
          comentario: comentariosPrevios.get(`${lpn}|${snRaw}`) || "",
          comentario_2: "",
          key: lpn.length > 10 ? lpn.slice(-10) : lpn,
          condicion: ""
        };
      });

      const conteoKeys = {};
      reporte.forEach(r => { conteoKeys[r.key] = (conteoKeys[r.key] || 0) + 1; });
      reporte.forEach(r => {
        if (conteoKeys[r.key] > 1) r.condicion = "PRIORIDAD AUDITAR";
      });

      // Consolidación multi-auditor por LPN + código escaneado
      const filasSoloEanSinLpn = new Set();

      conteoData.forEach(c => {
        const cEanLimpio = limpiar(c.ean);
        if (!cEanLimpio) return;

        const cLpnLimpio = limpiar(c.tienda);
        const cQty = (c.cantidad === null || c.cantidad === undefined || c.cantidad === "")
          ? 1
          : (Number.isFinite(Number(c.cantidad)) ? Number(c.cantidad) : 0);
        const cPaleta = String(c.bulto || "").trim();

        let encontrado = false;
        let indicesMatchSoloEan = [];

        for (let idx = 0; idx < reporte.length; idx++) {
          const r = reporte[idx];
          const e13Limpio = esCodigoValido(r.ean_13) ? limpiar(r.ean_13) : "";
          const eInLimpio = esCodigoValido(r.inner_code) ? limpiar(r.inner_code) : "";
          const e14Limpio = esCodigoValido(r.ean_14) ? limpiar(r.ean_14) : "";
          const skuLimpio = limpiar(r.sku);

          const coincideCodigo =
            (e13Limpio && cEanLimpio === e13Limpio) ||
            (eInLimpio && cEanLimpio === eInLimpio) ||
            (e14Limpio && cEanLimpio === e14Limpio) ||
            (skuLimpio && cEanLimpio === skuLimpio);

          if (coincideCodigo) {
            let factor = 1;
            if (e13Limpio && cEanLimpio === e13Limpio) factor = Number(r.valor_ean_13) || 1;
            else if (eInLimpio && cEanLimpio === eInLimpio) factor = Number(r.valor_inner) || 1;
            else if (e14Limpio && cEanLimpio === e14Limpio) factor = Number(r.valor_ean_14) || 1;

            if (cLpnLimpio && cLpnLimpio === limpiar(r.lpn)) {
              r.real += (cQty * factor);
              if (cPaleta) r.paletasSet.add(cPaleta);
              encontrado = true;
              break;
            } else {
              indicesMatchSoloEan.push(idx);
            }
          }
        }

        if (!encontrado && indicesMatchSoloEan.length === 1) {
          filasSoloEanSinLpn.add(indicesMatchSoloEan[0]);
        }
      });

      // Asignamos paletas limpias sin duplicados parciales y marcamos LPN NO COINCIDE solo si no hubo conteo válido
      reporte.forEach((r, idx) => {
        if (r.paletasSet.size > 0) {
          r.paleta = Array.from(r.paletasSet).join(", ");
        } else if (filasSoloEanSinLpn.has(idx)) {
          r.paleta = "LPN NO COINCIDE";
        }
        delete r.paletasSet;
      });

      // --- ESCÁNER INTELIGENTE DE INTRUSOS, CRUCES INVÁLIDOS Y SOBRANTES REALES ---
      let intrusosDetectados = 0;
      let crucesInvalidos = 0;
      const validEans = new Set();
      const validLpns = new Set();
      const validPairs = new Set();

      reporte.forEach(r => {
        const lpnLimpio = limpiar(r.lpn);
        if (lpnLimpio) validLpns.add(lpnLimpio);

        [r.ean_13, r.inner_code, r.ean_14, r.sku].forEach(cod => {
          const cLimpio = limpiar(cod);
          if (esCodigoValido(cLimpio)) {
            validEans.add(cLimpio);
            if (lpnLimpio) validPairs.add(`${lpnLimpio}|${cLimpio}`);
          }
        });
      });

      conteoData.forEach(c => {
        const eanLimpio = limpiar(c.ean);
        const lpnLimpio = limpiar(c.tienda);
        if (!eanLimpio && !lpnLimpio) return;

        const eanInvalido = eanLimpio !== "" && validEans.size > 0 && !validEans.has(eanLimpio);
        const lpnInvalido = lpnLimpio !== "" && validLpns.size > 0 && !validLpns.has(lpnLimpio);

        if (eanInvalido || lpnInvalido) {
          intrusosDetectados++;
        } else if (eanLimpio !== "" && validPairs.size > 0) {
          if (!lpnLimpio || !validPairs.has(`${lpnLimpio}|${eanLimpio}`)) {
            crucesInvalidos++;
          }
        }
      });

      let sobrantesEnReporte = reporte.filter(r => calcularDiferenciaPredistribuido(r) > 0).length;
      let totalAlertas = intrusosDetectados + crucesInvalidos + sobrantesEnReporte;

      // Nuevo procesamiento exige nueva descarga antes de reiniciar
      reporteDescargado = false;
      reporteActualEnMemoria = reporte;
      localStorage.setItem(`reportePredi_${cliente.id}`, JSON.stringify(reporte));

      actualizarLoading("Guardando en la nube...");
      const payloadDB = reporte.map((r, i) => ({
        client_id: cliente.id,
        nro: i + 1,
        columna_b: r.lpn,
        sku: r.sku,
        descripcion: r.descripcion,
        um: r.um,
        cantidad: Number(r.cantidad) || 0,
        ean_13: r.ean_13,
        valor_ean_13: r.valor_ean_13,
        inner_code: r.inner_code,
        valor_inner: r.valor_inner,
        ean_14: r.ean_14,
        valor_ean_14: r.valor_ean_14,
        um_min: r.um_min,
        plan: Number(r.plan) || 0,
        real: Number(r.real) || 0,
        ubicacion: r.paleta,
        comentario: r.condicion,
        comentario_2: r.comentario || ""
      }));
      await window.guardarReporteJS(cliente.id, payloadDB);

      renderizarReporteDinamico();

      if (typeof window.registrarLog === "function") {
        await window.registrarLog(`CLIENTE_${cliente.id}`, 'PROCESAR', user?.nombre || user?.email || 'Desconocido');
        if (rol === "SUPERADMIN") cargarLogsCliente();
      }

      ocultarLoading();

      if (totalAlertas > 0) {
        mostrarModal(
          "Atención: Revisión Sugerida",
          `El cruce finalizó (${conteoData.length} registros de conteo consolidados), pero se detectaron ${intrusosDetectados} códigos intrusos (LPN o EAN inexistentes), ${crucesInvalidos} cruces LPN/EAN que no coinciden y ${sobrantesEnReporte} sobrantes reales. Ve a "Editar Datos" para revisarlos.`,
          "error"
        );
      } else {
        mostrarModal(
          "Proceso terminado",
          `El reporte fue cruzado matemáticamente con éxito (${conteoData.length} registros de conteo consolidados) sin detectar sobrantes, cruces inválidos ni intrusos.`,
          "success"
        );
      }
    } catch (error) {
      console.error(error);
      ocultarLoading();
      mostrarModal("Error", "Ocurrió un problema: " + error.message, "error");
    } finally {
      procesandoEnCurso = false;
      btnProcesar.disabled = false;
    }
  });
  // --- FUNCIONES CORE ---
  async function cargarEstado() {
    try {
      const estado = await window.getEstadoCliente(cliente.id);
      const queryOk = !!estado?.query_cargado;
      const conteoOk = !!estado?.conteo_cargado;
      const puedeProcesar = !!estado?.puede_procesar;

      queryCargadoActual = queryOk;
// --- LÓGICA PARA MOSTRAR LA BURBUJA DE CONTEOS EN TIEMPO REAL Y TOOLTIP ---
      let totalConteos = Number(estado?.conteos_guardados || 0);
      const contenedorBadge = document.getElementById("contenedorBadgeConteo");
      const lblAuditores = document.getElementById("lblAuditores");

      if (timelineBadgeConteo) {
        timelineBadgeConteo.textContent = totalConteos;
        
        if (totalConteos > 0) {
          if (contenedorBadge) contenedorBadge.classList.remove("oculto");
          
          timelineBadgeConteo.classList.remove("oculto", "timeline-badge-red", "timeline-badge-green");
          timelineBadgeConteo.classList.add("timeline-badge-blue"); // Se pinta de Azul Corporativo
          
          // Asigna el texto "Auditor:" o "Auditores:" al nuevo label izquierdo
          if (lblAuditores) lblAuditores.textContent = totalConteos === 1 ? "Auditor:" : "Auditores:";

          // Obtenemos los nombres usando la función que ya existe en tu api.js
          try {
            const data = await window.getConteoItems(cliente.id);
            
            if (data && data.length > 0) {
              // Limpiamos el correo (ej: jcelisc@... -> JCELISC) y sacamos únicos
              const auditoresUnicos = [...new Set(data.map(d => (d.auditor_email || 'Auditor').split('@')[0].toUpperCase()))];
              
              // Armamos la lista para el Tooltip (Al pasar el mouse)
              const tooltipHtml = auditoresUnicos.map((u, i) => `${i+1}. ${u}`).join("\n");
              timelineBadgeConteo.title = tooltipHtml; // Insertamos en el Title Nativo
            } else {
              timelineBadgeConteo.title = "Auditores registrados"; 
            }
          } catch (err) {
            console.error("Error cargando nombres de auditores:", err);
            timelineBadgeConteo.title = "Auditores registrados"; 
          }
        } else {
          if (contenedorBadge) contenedorBadge.classList.add("oculto");
          timelineBadgeConteo.title = "Sin conteos";
        }
      }

      // Mantiene el texto superior como "Pendiente" o "Registrado"
      pintarEstado(estadoQuery, textoQuery, queryOk, queryOk ? "Cargado" : "Pendiente");
      pintarEstado(estadoConteo, textoConteo, conteoOk, conteoOk ? "Registrado" : "Pendiente");
      pintarEstado(estadoProceso, textoProceso, puedeProcesar, puedeProcesar ? "Disponible" : "Bloqueado");

      btnProcesar.disabled = !puedeProcesar;
    } catch (error) {
      console.error("Error cargando estado:", error);
      btnProcesar.disabled = true;
    }
  }

  function pintarEstado(item, texto, ok, mensaje) {
    if (item && texto) {
      item.classList.toggle("ok", ok);
      texto.textContent = mensaje;
    }
  }

  function configurarPermisos() {
    if (btnCargarQuery) btnCargarQuery.style.display = "none";
    if (btnRegistrarConteo) btnRegistrarConteo.style.display = "none";
    if (btnProcesar) btnProcesar.style.display = "none";
    if (btnDescargar) btnDescargar.style.display = "none";
    if (btnReiniciar) btnReiniciar.style.display = "none";
    if (btnIrEditarDatos) btnIrEditarDatos.style.display = "none";
    if (btnForzarN1) btnForzarN1.style.display = "none";

    if (btnEnVivo) {
      const nombreNorm = String(user?.nombre || "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .toLowerCase();
      btnEnVivo.style.display = (nombreNorm === "celis carhuaricra, jean marco") ? "inline-flex" : "none";
    }
    if (rol === "SUPERADMIN") {
      if (btnCargarQuery) btnCargarQuery.style.display = "inline-flex";
      if (btnRegistrarConteo) btnRegistrarConteo.style.display = "inline-flex";
      if (btnProcesar) btnProcesar.style.display = "inline-flex";
      if (btnDescargar) btnDescargar.style.display = "inline-flex";
      if (btnReiniciar) btnReiniciar.style.display = "inline-flex";
      if (btnIrEditarDatos) btnIrEditarDatos.style.display = "inline-flex";
      if (btnForzarN1) btnForzarN1.style.display = "inline-flex";
    } else if (rol === "RETAIL") {
      if (btnCargarQuery) btnCargarQuery.style.display = "inline-flex";
    } else if (rol === "AUDITOR") {
      if (btnRegistrarConteo) btnRegistrarConteo.style.display = "inline-flex";
      if (btnProcesar) btnProcesar.style.display = "inline-flex";
      if (btnDescargar) btnDescargar.style.display = "inline-flex";
      if (btnReiniciar) btnReiniciar.style.display = "inline-flex";
      if (btnIrEditarDatos) btnIrEditarDatos.style.display = "inline-flex";
      if (btnForzarN1) btnForzarN1.style.display = "inline-flex";
    }
  }
// --- LÓGICA VBA MACRO 1 TRADUCIDA A JS ---
  async function leerExcelQuerySodimac(archivo) {
    if (typeof XLSX === "undefined") throw new Error("Falta librería XLSX.");

    const buffer = await archivo.arrayBuffer();
    const workbook = XLSX.read(buffer, { type: "array" });
    const hoja = workbook.Sheets[workbook.SheetNames[0]]; 

    // raw: false fuerza a leer los LPN como texto puro para no perder números grandes
    const filas = XLSX.utils.sheet_to_json(hoja, { header: 1, raw: false, defval: "" });

    const mapAgrupado = new Map();
    let lineasRealesLeidas = 0; // Contador para auditoría

    // Iteramos todo el Excel
    for (let i = 0; i < filas.length; i++) {
      const row = filas[i];
      if (!row || row.length === 0) continue;

      const lpn = String(row[0] || "").trim();
      const sn = String(row[1] || "").trim();
      const desc = String(row[2] || "").trim();
      
      let qty = 0;
      if (row[3] !== undefined && row[3] !== "") {
        qty = Number(String(row[3]).replace(/,/g, "")) || 0;
      }

      // Ignoramos vacíos y todas las cabeceras "LPN" intermedias
      if (lpn !== "" && lpn.toUpperCase() !== "LPN") {
        lineasRealesLeidas++; // Sumamos 1 línea leída
        
        const key = `${lpn}|${sn}`; // Llave compuesta

        if (mapAgrupado.has(key)) {
          // MACRO VBA: Si ya existe el LPN + SN, suma la cantidad
          const existente = mapAgrupado.get(key);
          existente.cantidad += qty;
        } else {
          // MACRO VBA: Si no existe, lo agrega limpio
          mapAgrupado.set(key, { lpn, sn, descripcion: desc, cantidad: qty });
        }
      }
    }

    // Comprobación interna para ti (Presiona F12 en Chrome para verlo)
    console.log(`Líneas de datos leídas (sin cabeceras ni vacíos): ${lineasRealesLeidas}`);
    console.log(`Registros finales tras agrupar los duplicados: ${mapAgrupado.size}`);

    return Array.from(mapAgrupado.values());
  }

// --- RENDERIZAR TABLA (LEE SIEMPRE DE LA NUBE PARA SINCRONIZAR USUARIOS) ---
  async function cargarReporteBase() {
    try {
      // 1. OBTENER DESDE LA NUBE PRIMERO
      const dataDB = await window.getReporteCliente(cliente.id);
      
      if (dataDB && dataDB.length > 0) {
        // Transformamos el formato genérico de la BD de vuelta a nuestro formato Predistribuido
        reporteActualEnMemoria = dataDB.map(d => ({
          lpn: d.columna_b,
          sku: d.sku,
         descripcion: d.descripcion,
          um: d.um,
          cantidad: Number(d.cantidad) || 0, // Extraemos como número
          ean_13: d.ean_13,
          valor_ean_13: d.valor_ean_13,
          inner_code: d.inner_code,
          valor_inner: d.valor_inner,
          ean_14: d.ean_14,
          valor_ean_14: d.valor_ean_14,
          um_min: d.um_min,
          plan: Number(d.plan) || 0,         // Extraemos como número
          real: Number(d.real) || 0,
          paleta: d.ubicacion,
          condicion: d.comentario,
          comentario: d.comentario_2 || "", // Recupera el comentario guardado de la nube
          comentario_2: "",
          key: (d.columna_b && d.columna_b.length > 10) ? d.columna_b.slice(-10) : d.columna_b // Genera la key dinámicamente
        }));
        
        // Refrescamos la memoria local por si acaso y dibujamos
        localStorage.setItem(`reportePredi_${cliente.id}`, JSON.stringify(reporteActualEnMemoria));
        renderizarReporteDinamico();
        return; 
      }

      // 2. SI LA NUBE ESTÁ VACÍA (Aún no le dan a procesar), dibuja el cascarón de Query
      const dataQuery = await window.getQueryItems(cliente.id);
      
      if (!dataQuery || dataQuery.length === 0) {
        reporteBody.innerHTML = `<tr><td colspan="20">Sin registros. Cargue un archivo Excel.</td></tr>`;
        return;
      }

      reporteBody.innerHTML = "";
      
      dataQuery.forEach(r => {
        const tr = document.createElement("tr");
        tr.innerHTML = `
          <td>${r.columna_e || "-"}</td>
          <td style="font-weight: bold;">${r.sku || "-"}</td>
          <td>${r.descripcion || "-"}</td>
          <td>${r.um || "-"}</td>
          <td>${r.cantidad || "0"}</td>
          <td>-</td><td>-</td><td>-</td><td>-</td><td>-</td>
          <td>-</td><td>-</td><td>-</td><td>-</td><td>-</td>
          <td>-</td><td>-</td><td>-</td><td>-</td><td>-</td>
        `;
        reporteBody.appendChild(tr);
      });
      
    } catch (e) {
      console.error("Error pintando tabla:", e);
    }
  }

// Si venimos de "Guardar Cambios" en Editar Datos (Predistribuido), ejecutar PROCESAR automáticamente
  const autoProcesarId = sessionStorage.getItem("autoProcesarSodimacPre");

  if (autoProcesarId && String(autoProcesarId) === String(cliente.id)) {
    sessionStorage.removeItem("autoProcesarSodimacPre");
    if (btnProcesar && !btnProcesar.disabled) {
      btnProcesar.click();
    } else {
      await cargarReporteBase();
    }
  } else {
    await cargarReporteBase();
  }

// =================================================================================
  // REEMPLAZO DESDE AQUÍ HASTA EL FINAL DEL ARCHIVO (Línea 541 en adelante aprox.)
  // =================================================================================

// Usamos el Plan real extraído de la base de datos
  function calcularDiferenciaPredistribuido(r) {
    let valPlan = Number(r.plan) || 0;
    
    // Respaldo por si acaso es un reporte antiguo que no tenía el plan calculado
    if (valPlan === 0 && Number(r.cantidad) > 0) {
      let qty = Number(r.cantidad);
      if (r.um_min === "N1") valPlan = qty;
      else if (r.um_min === "N2") valPlan = qty * (Number(r.valor_inner) || 1);
      else if (r.um_min === "N3") valPlan = qty * (Number(r.valor_ean_14) || 1);
      else valPlan = qty;
      r.plan = valPlan; // Actualiza en memoria
    }

    let valReal = Number(r.real) || 0;
    return valReal - valPlan;
  }

  function renderizarReporteDinamico(listaATrabajar = reporteActualEnMemoria, esFiltrado = false) {
    if (reporteActualEnMemoria.length === 0) {
      reporteBody.innerHTML = `<tr><td colspan="20">Sin reporte procesado.</td></tr>`;
      document.getElementById("kpiPlan").textContent = "0 ITEMS";
      document.getElementById("kpiReal").textContent = "0 ITEMS";
      document.getElementById("kpiEfectividad").textContent = "0.00%";
      document.getElementById("kpiEfectividadBox").className = "kpi-box bg-red";
      return;
    }

    reporteBody.innerHTML = "";

    if (listaATrabajar.length === 0) {
      reporteBody.innerHTML = `<tr><td colspan="20" style="text-align:center; font-weight: bold;">No hay resultados para esta combinación de filtros.</td></tr>`;
    } else {
      let hayFaltantes = false;
      let haySobrantes = false;
      let hayPrioridad = false;

      listaATrabajar.forEach(r => {
        const tr = document.createElement("tr");

        let valDif = calcularDiferenciaPredistribuido(r);

        if (valDif < 0) hayFaltantes = true;
        if (valDif > 0) haySobrantes = true;
        if (r.condicion === "PRIORIDAD AUDITAR") hayPrioridad = true;

        let valPlan = Number(r.plan) || 0; // Lee directo de memoria, ya no se calcula hacia atrás
        let valReal = Number(r.real) || 0;

        let claseColorDif = "";
        if (valDif === 0) claseColorDif = "dif-cero"; 
        else if (valDif > 0) claseColorDif = "dif-pos"; 
        else if (valDif < 0) claseColorDif = "dif-neg"; 

        let clasePaleta = (r.paleta === "LPN NO COINCIDE") ? "estado-error" : "";
        let claseCondicion = (r.condicion === "PRIORIDAD AUDITAR") ? "estado-warning" : "";

        // LÓGICA DE COMENTARIO EDITABLE (Superadmin siempre, Auditor solo si no ha descargado)
        let attrComentario = "";
        let styleComentario = "";
        let puedeEditar = false;
        
        if (valDif !== 0) {
          if (rol === "SUPERADMIN") {
            puedeEditar = true;
          } else if (rol === "AUDITOR" && !reporteDescargado) {
            puedeEditar = true;
          }
        }

if (puedeEditar) {
          attrComentario = `contenteditable="true" data-lpn="${r.lpn}" data-sku="${r.sku}" data-field="comentario"`;
          styleComentario = `background-color: #fef08a; border: 1px dashed #ca8a04; cursor: text; font-weight: bold; color:#000; outline: none;`;
        }

        // ¡EL ATRIBUTO t="s" OBLIGA A EXCEL A EXPORTAR COMO TEXTO Y NO COMO NÚMERO CIENTÍFICO!
        tr.innerHTML = `
          <td t="s">${r.lpn || "-"}</td>
          <td t="s" style="font-weight: bold;">${r.sku || "-"}</td>
          <td>${r.descripcion || "-"}</td>
          <td>${r.um || "-"}</td>
          <td>${r.cantidad || 0}</td>
          <td t="s">${r.ean_13 || "-"}</td>
          <td>${r.valor_ean_13 || ""}</td>
          <td t="s">${r.inner_code || "-"}</td>
          <td>${r.valor_inner || ""}</td>
          <td t="s">${r.ean_14 || "-"}</td>
          <td>${r.valor_ean_14 || ""}</td>
          <td style="font-weight: 900;">${r.um_min || "N1"}</td>
          <td>${valPlan > 0 ? valPlan : ""}</td>
          <td>${valReal > 0 ? valReal : ""}</td>
          <td t="s" class="${clasePaleta}">${r.paleta || ""}</td>
          <td class="${claseColorDif}">${valDif}</td>
          <td ${attrComentario} style="${styleComentario}">${r.comentario || ""}</td>
          <td>${r.comentario_2 || ""}</td>
          <td t="s">${r.key || ""}</td>
          <td t="s" class="${claseCondicion}">${r.condicion || ""}</td>
        `;
        reporteBody.appendChild(tr);
      });

      // Solo evaluamos mostrar/ocultar botones base si NO estamos filtrando
      if (!esFiltrado) {
        const btnP = document.getElementById("btnFiltroPrioridad");
        const btnF = document.getElementById("btnFiltroFaltante");
        const btnS = document.getElementById("btnFiltroSobrante");
        if(btnP) { btnP.classList.toggle("oculto", !hayPrioridad); btnP.style.opacity = "1"; }
        if(btnF) { btnF.classList.toggle("oculto", !hayFaltantes); btnF.style.opacity = "1"; }
        if(btnS) { btnS.classList.toggle("oculto", !haySobrantes); btnS.style.opacity = "1"; }
      }
    }

// Recalcular KPIs GLOBALES (siempre sobre memoria total para no alterar el %)
    let totalPlanG = 0; 
    let totalRealG = 0; 
    
    // Variables para la nueva fórmula de Efectividad Híbrida (Solo cuenta PRIORIDAD)
    let universoPrioridad = 0;
    let avancePrioridad = 0;
    let exactosPrioridad = 0;

    reporteActualEnMemoria.forEach(r => {
      let plan = Number(r.plan) || 0;
      let real = Number(r.real) || 0;
      let dif = real - plan; // ¡AQUÍ ESTÁ LA SOLUCIÓN! Definimos cuánto vale la diferencia
      
      // Conteo visual de las cajas azules (Todo el archivo)
      if (plan > 0) totalPlanG++;
      if (real > 0) totalRealG++;

      // Análisis Estricto para Efectividad (Solo evalúa líneas de PRIORIDAD AUDITAR)
      if (r.condicion === "PRIORIDAD AUDITAR") {
        universoPrioridad++; // Ítem que debió ser auditado obligatoriamente
        
        if (real > 0) {
          avancePrioridad++; // Ítem de prioridad que sí fue tocado por el auditor
          
          if (dif === 0) {
            exactosPrioridad++; // Ítem de prioridad que cuadró a la perfección
          }
        }
      }
    });

    // Pintar cajas azules
    document.getElementById("kpiPlan").textContent = `${totalPlanG} ITEMS`;
    document.getElementById("kpiReal").textContent = `${totalRealG} ITEMS`;

    // Calcular Efectividad Híbrida (50% Avance + 50% Exactitud sobre el universo de Prioridad)
    let efectividad = 0;
    if (universoPrioridad > 0) {
      const pAvance = (avancePrioridad / universoPrioridad) * 50;
      const pExactitud = (exactosPrioridad / universoPrioridad) * 50;
      efectividad = pAvance + pExactitud;
    } else {
      // Si por alguna razón no hay ninguna prioridad en el Excel, recurre a la fórmula clásica
      efectividad = totalPlanG > 0 ? (totalRealG / totalPlanG) * 100 : 0;
    }

    // Pintar caja de Efectividad
    const kpiEfectividadBox = document.getElementById("kpiEfectividadBox");
    document.getElementById("kpiEfectividad").textContent = `${efectividad.toFixed(2)}%`;

    kpiEfectividadBox.classList.remove("bg-grad-red", "bg-grad-yellow", "bg-grad-green", "bg-red");
    if (efectividad < 60) kpiEfectividadBox.classList.add("bg-grad-red");
    else if (efectividad < 90) kpiEfectividadBox.classList.add("bg-grad-yellow");
    else kpiEfectividadBox.classList.add("bg-grad-green");
  }

  // --- ESTADO Y LÓGICA DE FILTROS APILABLES ---
  let estadoFiltro = {
    prioridad: false,
    diferencia: null // "faltante", "sobrante", o null
  };

  function aplicarFiltrosMultiples() {
    let resultado = reporteActualEnMemoria;

    // 1. Filtrar por PRIORIDAD
    if (estadoFiltro.prioridad) {
      resultado = resultado.filter(r => r.condicion === "PRIORIDAD AUDITAR");
    }
    
    // 2. Evaluamos dinámicamente si mostrar Faltantes/Sobrantes basado en la lista reducida
    let hayF = false;
    let hayS = false;
    resultado.forEach(r => {
      let dif = calcularDiferenciaPredistribuido(r);
      if (dif < 0) hayF = true;
      if (dif > 0) hayS = true;
    });

    const btnF = document.getElementById("btnFiltroFaltante");
    const btnS = document.getElementById("btnFiltroSobrante");
    const btnP = document.getElementById("btnFiltroPrioridad");

    if (btnF) {
      btnF.classList.toggle("oculto", !hayF);
      btnF.style.opacity = estadoFiltro.diferencia === "faltante" ? "0.5" : "1";
    }
    if (btnS) {
      btnS.classList.toggle("oculto", !hayS);
      btnS.style.opacity = estadoFiltro.diferencia === "sobrante" ? "0.5" : "1";
    }
    if (btnP) {
      btnP.style.opacity = estadoFiltro.prioridad ? "0.5" : "1";
    }

    // Si había un filtro activo pero la lista reducida ya no tiene esos errores, lo apagamos
    if (estadoFiltro.diferencia === "faltante" && !hayF) estadoFiltro.diferencia = null;
    if (estadoFiltro.diferencia === "sobrante" && !hayS) estadoFiltro.diferencia = null;

    // 3. Aplicamos Filtro DIFERENCIA
    if (estadoFiltro.diferencia === "faltante") {
      resultado = resultado.filter(r => calcularDiferenciaPredistribuido(r) < 0);
    } else if (estadoFiltro.diferencia === "sobrante") {
      resultado = resultado.filter(r => calcularDiferenciaPredistribuido(r) > 0);
    }

    renderizarReporteDinamico(resultado, true); 
    
    // Mostramos el botón "QUITAR FILTROS"
    const btnTodos = document.getElementById("btnFiltroTodos");
    if (btnTodos) {
      if (estadoFiltro.prioridad || estadoFiltro.diferencia !== null) {
        btnTodos.classList.remove("oculto");
      } else {
        btnTodos.classList.add("oculto");
      }
    }
  }

  // --- EVENTOS DE LOS BOTONES DE FILTRO ---
  const btnFiltroPrioridad = document.getElementById("btnFiltroPrioridad");
  const btnFiltroFaltante = document.getElementById("btnFiltroFaltante");
  const btnFiltroSobrante = document.getElementById("btnFiltroSobrante");
  const btnFiltroTodos = document.getElementById("btnFiltroTodos");

  if(btnFiltroPrioridad) {
    btnFiltroPrioridad.addEventListener("click", () => {
      estadoFiltro.prioridad = !estadoFiltro.prioridad; // Funciona como interruptor
      aplicarFiltrosMultiples();
    });
  }

  if(btnFiltroFaltante) {
    btnFiltroFaltante.addEventListener("click", () => {
      estadoFiltro.diferencia = estadoFiltro.diferencia === "faltante" ? null : "faltante";
      aplicarFiltrosMultiples();
    });
  }

  if(btnFiltroSobrante) {
    btnFiltroSobrante.addEventListener("click", () => {
      estadoFiltro.diferencia = estadoFiltro.diferencia === "sobrante" ? null : "sobrante";
      aplicarFiltrosMultiples();
    });
  }

  if(btnFiltroTodos) {
    btnFiltroTodos.addEventListener("click", () => {
      estadoFiltro.prioridad = false;
      estadoFiltro.diferencia = null;
      aplicarFiltrosMultiples(); 
    });
  }

  // --- BOTÓN DESCARGAR (EXCEL COMPLETO SIN OMISIÓN POR FILTROS) ---
  if (btnDescargar) {
    btnDescargar.addEventListener("click", async () => {
      if (procesandoEnCurso || reiniciandoEnCurso) return;

      if (!reporteActualEnMemoria || reporteActualEnMemoria.length === 0) {
        mostrarModal(
          "Sin reporte procesado",
          "Primero debes ejecutar 'PROCESAR' para generar el reporte antes de descargar.",
          "error"
        );
        return;
      }

      btnDescargar.disabled = true;
      try {
        mostrarLoading("Generando Excel", "Compilando hojas completas...");

        const wb = XLSX.utils.book_new();

        const [dataQuery, dataConteo] = await Promise.all([
          window.getQueryItems(cliente.id),
          window.getConteoItems(cliente.id)
        ]);

        const wsQuery = XLSX.utils.json_to_sheet(dataQuery.map(q => ({
          "LPN": String(q.columna_e || ""),
          "SKU (SN)": String(q.sku || ""),
          "Descripción": q.descripcion || "",
          "UM": q.um || "",
          "Cantidad": Number(q.cantidad) || 0
        })));
        XLSX.utils.book_append_sheet(wb, wsQuery, "QUERY");

        const wsConteo = XLSX.utils.json_to_sheet(dataConteo.map(c => ({
          "Auditor": c.auditor_email || "",
          "Paleta": String(c.bulto || ""),
          "LPN": String(c.tienda || ""),
          "EAN": String(c.ean || ""),
          "Cantidad": Number(c.cantidad) || 0
        })));
        XLSX.utils.book_append_sheet(wb, wsConteo, "CONTEO");

        // Construimos la hoja Reporte desde reporteActualEnMemoria (100% de filas, sin importar filtros en pantalla)
        const filasExcelReporte = reporteActualEnMemoria.map(r => {
          const valPlan = Number(r.plan) || 0;
          const valReal = Number(r.real) || 0;
          const valDif = calcularDiferenciaPredistribuido(r);
          return {
            "LPN": String(r.lpn || ""),
            "SKU (SN)": String(r.sku || ""),
            "Descripción": String(r.descripcion || ""),
            "UM": String(r.um || ""),
            "Cant. Predist": Number(r.cantidad) || 0,
            "EAN13": String(r.ean_13 || ""),
            "Val. E13": Number(r.valor_ean_13) || 1,
            "Inner": String(r.inner_code || ""),
            "Val. Inner": Number(r.valor_inner) || 1,
            "EAN14": String(r.ean_14 || ""),
            "Val. E14": Number(r.valor_ean_14) || 1,
            "UM Min": String(r.um_min || "N1"),
            "Plan": valPlan,
            "Real": valReal,
            "Paleta": String(r.paleta || ""),
            "Diferencia": valDif,
            "Comentario": String(r.comentario || ""),
            "Comentario 2": String(r.comentario_2 || ""),
            "Key": String(r.key || ""),
            "Condición": String(r.condicion || "")
          };
        });

        const wsReporte = XLSX.utils.json_to_sheet(filasExcelReporte);
        // Forzar tipo texto ("s") en columnas de códigos largos para evitar notación científica en Excel
        const colsTexto = [0, 1, 5, 7, 9, 14, 18, 19];
        const rango = XLSX.utils.decode_range(wsReporte["!ref"] || "A1:T1");
        for (let R = 1; R <= rango.e.r; R++) {
          colsTexto.forEach(C => {
            const addr = XLSX.utils.encode_cell({ r: R, c: C });
            if (wsReporte[addr]) wsReporte[addr].t = "s";
          });
        }
        XLSX.utils.book_append_sheet(wb, wsReporte, "Reporte");

        const hoy = new Date();
        const dia = String(hoy.getDate()).padStart(2, '0');
        const mes = String(hoy.getMonth() + 1).padStart(2, '0');
        const nombreArchivo = `${dia}-${mes} Reporte Predistribuido ${cliente.nombre}.xlsx`;

        XLSX.writeFile(wb, nombreArchivo);
        reporteDescargado = true; // Habilita el botón Reiniciar
        aplicarFiltrosMultiples(); // Mantiene la vista actual y bloquea comentarios del auditor
        ocultarLoading();

        if (typeof window.registrarLog === "function") {
          await window.registrarLog(`CLIENTE_${cliente.id}`, 'DESCARGAR', user?.nombre || user?.email || 'Desconocido');
          if (rol === "SUPERADMIN") cargarLogsCliente();
        }
      } catch (error) {
        console.error(error);
        ocultarLoading();
        mostrarModal("Error", "No se pudo generar el Excel: " + error.message, "error");
      } finally {
        btnDescargar.disabled = false;
      }
    });
  }

  // --- Utilidades Finales ---
  function normalizarLogo(logoUrl) { return !logoUrl ? "../IMG/logo.png" : (logoUrl.startsWith("IMG/") ? "../" + logoUrl : logoUrl); }
  function mostrarLoading(t, m) { if(loadingTitle) loadingTitle.textContent = t; if(loadingText) loadingText.textContent = m; if(loadingOverlay) loadingOverlay.classList.remove("oculto"); }
  function ocultarLoading() { if(loadingOverlay) loadingOverlay.classList.add("oculto"); }
  function actualizarLoading(mensaje) { if(loadingText) loadingText.textContent = mensaje; }
  function mostrarModal(t, m, tipo="success") { document.getElementById("appModalTitle").textContent = t; document.getElementById("appModalMessage").textContent = m; const icon = document.getElementById("appModalIcon"); if(icon){ icon.className = `app-modal-icon ${tipo}`; icon.textContent = tipo==="success"?"✓":"!"; } if (appModal) appModal.classList.remove("oculto"); }

  // --- FUNCIONES DE AUDITORÍA PARA CLIENTE PREDISTRIBUIDO ---
  async function cargarLogsCliente() {
    try {
      const moduloId = `CLIENTE_${cliente.id}`;
      const logs = await window.obtenerUltimosLogs(moduloId);
      const logQuery = logs.find(l => l.accion === 'CARGA_QUERY');
      const logProcesar = logs.find(l => l.accion === 'PROCESAR');
      const logDescargar = logs.find(l => l.accion === 'DESCARGAR');
      const logReiniciar = logs.find(l => l.accion === 'REINICIAR');

      if(document.getElementById("lblLogQuery")) document.getElementById("lblLogQuery").textContent = formatoLog(logQuery);
      if(document.getElementById("lblLogProcesar")) document.getElementById("lblLogProcesar").textContent = formatoLog(logProcesar);
      if(document.getElementById("lblLogDescargar")) document.getElementById("lblLogDescargar").textContent = formatoLog(logDescargar);
      if(document.getElementById("lblLogReiniciar")) document.getElementById("lblLogReiniciar").textContent = formatoLog(logReiniciar);

      const logsConteos = logs.filter(l => l.accion === 'REGISTRO_CONTEO').reverse(); 
      const contenedorConteos = document.getElementById("contenedorLogsConteos");
      if(contenedorConteos) {
        contenedorConteos.innerHTML = "";
        logsConteos.forEach((log, index) => {
          contenedorConteos.innerHTML += `<div class="audit-item"><span class="audit-label">Conteo ${index + 1}:</span> <span class="audit-value">${formatoLog(log)}</span></div>`;
        });
      }
    } catch (e) { console.error("Error cargando logs:", e); }
  }

  function formatoLog(log) {
    if(!log) return "Sin registros";
    const d = new Date(log.fecha);
    const fechaF = `${String(d.getDate()).padStart(2,'0')}/${String(d.getMonth()+1).padStart(2,'0')}/${d.getFullYear()} ${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}:${String(d.getSeconds()).padStart(2,'0')}`;
    return `${log.usuario} - ${fechaF}`;
  }

// --- AUTOGUARDADO DE COMENTARIOS EN LA NUBE (FLUJO PREDISTRIBUIDO) ---
  if (reporteBody) {
    let timeoutComentarioPredi = null;
    
    // Variables locales para que la interfaz pueda comunicarse con Supabase
    const DB_URL = "https://nejbtfzioxmernkknkmv.supabase.co";
    const DB_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5lamJ0Znppb3htZXJua2tua212Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTAyNzQ0NDUsImV4cCI6MjEwNTg1MDQ0NX0.UAGuqFHP8i-OK9pNEZSMgEGxcdPctZDM3TigMN_cxI8";

    reporteBody.addEventListener("input", (e) => {
      if (e.target.hasAttribute("contenteditable") && e.target.dataset.field === "comentario") {
        
        const lpnR = e.target.dataset.lpn;
        const skuR = e.target.dataset.sku;
        const nuevoTexto = e.target.textContent.trim();
        
        // 1. Buscamos la fila exacta
        const fila = reporteActualEnMemoria.find(x => String(x.lpn) === String(lpnR) && String(x.sku) === String(skuR));
        if (!fila) return;

        // 2. Guardado rápido local
        fila.comentario = nuevoTexto;
        localStorage.setItem(`reporte_sodimac_${cliente.id}`, JSON.stringify(reporteActualEnMemoria));

        // 3. Reiniciamos el reloj
        clearTimeout(timeoutComentarioPredi);
        
        // 4. Si deja de escribir por 1 segundo, lo mandamos a la nube
        timeoutComentarioPredi = setTimeout(async () => {
          try {
            const lpnCodificado = encodeURIComponent(lpnR);
            const skuCodificado = encodeURIComponent(skuR);
            const url = `${DB_URL}/rest/v1/reporte_items?client_id=eq.${cliente.id}&columna_b=eq.${lpnCodificado}&sku=eq.${skuCodificado}`;
            
            const response = await fetch(url, {
              method: "PATCH",
              headers: { 
                "Content-Type": "application/json", 
                "apikey": DB_KEY, 
                "Authorization": `Bearer ${DB_KEY}`, 
                "Prefer": "return=minimal" 
              },
              body: JSON.stringify({ comentario_2: nuevoTexto }) // <--- ¡CRÍTICO! En Predistribuido, el comentario va en "comentario_2"
            });

            if(response.ok) console.log(`Comentario Predistribuido guardado en la nube para LPN: ${lpnR}`);
          } catch (error) {
            console.error("Error al guardar comentario en la nube:", error);
          }
        }, 1000); 
      }
    });
  }

// --- VENTANA DE CONFIRMACIÓN ---
  function mostrarConfirmacion(titulo, mensaje) {
    return new Promise((resolve) => {
      const confirmModal = document.getElementById("confirmModal");
      const confirmCancelBtn = document.getElementById("confirmCancelBtn");
      const confirmAcceptBtn = document.getElementById("confirmAcceptBtn");
      const confirmModalTitle = document.getElementById("confirmModalTitle");
      const confirmModalMessage = document.getElementById("confirmModalMessage");

      if (!confirmModal || !confirmCancelBtn || !confirmAcceptBtn) {
        mostrarModal("Error", "No se encontró el modal de confirmación en el HTML.", "error");
        resolve(false);
        return;
      }

      confirmModalTitle.textContent = titulo;
      confirmModalMessage.textContent = mensaje;
      confirmModal.classList.remove("oculto");

      confirmCancelBtn.onclick = () => {
        confirmModal.classList.add("oculto");
        resolve(false);
      };

      confirmAcceptBtn.onclick = () => {
        confirmModal.classList.add("oculto");
        resolve(true);
      };
    });
  }

});
