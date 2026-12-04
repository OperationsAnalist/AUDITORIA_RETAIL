document.addEventListener("DOMContentLoaded", async () => {
  if (typeof window.requireAuth === "function") {
    window.requireAuth();
  }

  const clienteRaw = localStorage.getItem("clienteSeleccionado");

  if (!clienteRaw) {
    window.location.href = "./clientes-retail.html";
    return;
  }

const cliente = JSON.parse(clienteRaw);

  // ¡ESCUDO PROTECTOR! Si el cliente es Predistribuido, lo expulsa a su interfaz correcta
  if (cliente.tipo_flujo === "PREDISTRIBUIDO") {
    window.location.href = "./auditoria-sodimac-pre.html";
    return;
  }
  
  const user = typeof window.getUser === "function" ? window.getUser() : null;
  const rol = String(user?.rol || "").toUpperCase(); // Hace que el ROL sea visible para todo el archivo
  const auditTrailBox = document.getElementById("auditTrailBox"); // Conecta con la caja visual del HTML
  

  const clienteLogo = document.getElementById("clienteLogo");

  const estadoQuery = document.getElementById("estadoQuery");
  const estadoConteo = document.getElementById("estadoConteo");
  const estadoProceso = document.getElementById("estadoProceso");

  const textoQuery = document.getElementById("textoQuery");
  const textoConteo = document.getElementById("textoConteo");
  const textoProceso = document.getElementById("textoProceso");

  const btnCargarQuery = document.getElementById("btnCargarQuery");
  const btnRegistrarConteo = document.getElementById("btnRegistrarConteo");
  const btnProcesar = document.getElementById("btnProcesar");

  const inputQueryExcel = document.getElementById("inputQueryExcel");
  const reporteBody = document.getElementById("reporteBody");

  let queryCargadoActual = false;
  let reporteDescargado = false; // Candado de seguridad: exige descargar antes de reiniciar
  let procesandoEnCurso = false;
  let reiniciandoEnCurso = false;

  const loadingOverlay = document.getElementById("loadingOverlay");
  const loadingTitle = document.getElementById("loadingTitle");
  const loadingText = document.getElementById("loadingText");

  const appModal = document.getElementById("appModal");
  const appModalIcon = document.getElementById("appModalIcon");
  const appModalTitle = document.getElementById("appModalTitle");
  const appModalMessage = document.getElementById("appModalMessage");
  const appModalOk = document.getElementById("appModalOk");

  const timelineBadgeConteo = document.getElementById("timelineBadgeConteo");
  const btnForzarN1 = document.getElementById("btnForzarN1");
  let reporteActualEnMemoria = [];

  const confirmModal = document.getElementById("confirmModal");
  const confirmModalTitle = document.getElementById("confirmModalTitle");
  const confirmModalMessage = document.getElementById("confirmModalMessage");
  const confirmCancelBtn = document.getElementById("confirmCancelBtn");
  const confirmAcceptBtn = document.getElementById("confirmAcceptBtn");

  const btnDescargar = document.getElementById("btnDescargar");
  const btnReiniciar = document.getElementById("btnReiniciar");
  const btnEnVivo = document.getElementById("btnEnVivo");

  if (appModalOk) {
    appModalOk.addEventListener("click", () => {
      appModal.classList.add("oculto");
    });
  }

  if (clienteLogo) {
    clienteLogo.src = normalizarLogo(cliente.logo_url);

    clienteLogo.onerror = () => {
      clienteLogo.src = "../IMG/logo.png";
    };
  }

configurarPermisos();

  configurarPermisos();

  // --- INICIALIZAR CAJA DE AUDITORÍA (PASO 3-A) ---
  if (rol === "SUPERADMIN" && auditTrailBox) {
    auditTrailBox.classList.remove("oculto");
    cargarLogsCliente();
  }

  await cargarEstado();

  const autoProcesarRegId = sessionStorage.getItem("autoProcesarClienteRegular");
  if (autoProcesarRegId && String(autoProcesarRegId) === String(cliente.id)) {
    sessionStorage.removeItem("autoProcesarClienteRegular");
    await cargarReporte();
    if (btnProcesar && !btnProcesar.disabled) {
      btnProcesar.click();
    }
  } else {
    await cargarReporte();
  }

  btnProcesar.addEventListener("click", async () => {
    if (btnProcesar.disabled || procesandoEnCurso || reiniciandoEnCurso) return;

    procesandoEnCurso = true;
    try {
      btnProcesar.disabled = true;
      btnProcesar.textContent = "Procesando...";

      // Conservamos comentarios previos por SKU para no perderlos al re-procesar
      const comentariosPrevios = new Map();
      reporteActualEnMemoria.forEach(prev => {
        if (prev.comentario && prev.sku) {
          comentariosPrevios.set(String(prev.sku).trim(), prev.comentario);
        }
      });

      mostrarLoading("Procesando auditoría", "Generando reporte del cliente...");

      const resultado = await window.procesarCliente(cliente.codigo);
      console.log("Resultado proceso:", resultado);

      actualizarLoading("Actualizando reporte...");

      await cargarEstado();
      await cargarReporte();

      // Restaurar comentarios previos si existían antes de re-procesar
      if (comentariosPrevios.size > 0 && reporteActualEnMemoria.length > 0) {
        const DB_URL = "https://nejbtfzioxmernkknkmv.supabase.co";
        const DB_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5lamJ0Znppb3htZXJua2tua212Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTAyNzQ0NDUsImV4cCI6MjEwNTg1MDQ0NX0.UAGuqFHP8i-OK9pNEZSMgEGxcdPctZDM3TigMN_cxI8";
        let huboRestaurados = false;

        for (const r of reporteActualEnMemoria) {
          const prevCom = comentariosPrevios.get(String(r.sku || "").trim());
          if (prevCom && !r.comentario) {
            r.comentario = prevCom;
            huboRestaurados = true;
            await fetch(`${DB_URL}/rest/v1/reporte_items?client_id=eq.${cliente.id}&nro=eq.${r.nro}`, {
              method: "PATCH",
              headers: {
                "Content-Type": "application/json",
                "apikey": DB_KEY,
                "Authorization": `Bearer ${DB_KEY}`,
                "Prefer": "return=minimal"
              },
              body: JSON.stringify({ comentario: prevCom })
            });
          }
        }
        if (huboRestaurados) renderizarReporteDinamico();
      }

      actualizarLoading("Verificando códigos intrusos...");

      const dataConteo = await window.getConteoItems(cliente.id);
      const validEans = new Set();
      const limpiar = (str) => String(str || "").replace(/^0+/, "").trim();
      const esCodigoValido = (v) => v && v !== "AGREGAR EN BD" && v !== "-";

      reporteActualEnMemoria.forEach(r => {
        [r.ean_13, r.inner_code, r.ean_14, r.sku].forEach(cod => {
          const cLimpio = limpiar(cod);
          if (esCodigoValido(cLimpio)) validEans.add(cLimpio);
        });
      });

      let intrusosDetectados = 0;
      dataConteo.forEach(c => {
        const eanLimpio = limpiar(c.ean);
        if (eanLimpio && validEans.size > 0 && !validEans.has(eanLimpio)) {
          intrusosDetectados++;
        }
      });

      let sobrantesEnReporte = reporteActualEnMemoria.filter(r => calcularDiferenciaMatematica(r) > 0).length;
      let totalAlertas = intrusosDetectados + sobrantesEnReporte;

      reporteDescargado = false;
      localStorage.setItem(`reporteRegular_${cliente.id}`, JSON.stringify(reporteActualEnMemoria));
      ocultarLoading();

      if (typeof window.registrarLog === "function") {
        await window.registrarLog(`CLIENTE_${cliente.id}`, 'PROCESAR', user?.nombre || user?.email || 'Desconocido');
        if (rol === "SUPERADMIN") cargarLogsCliente();
      }

      if (totalAlertas > 0) {
        mostrarModal(
          "Atención: Revisión Sugerida",
          `El cruce finalizó (${dataConteo.length} registros de conteo consolidados), pero se detectaron ${intrusosDetectados} códigos intrusos (no existen en el query) y ${sobrantesEnReporte} sobrantes. Ve a "Editar Datos" para revisarlos.`,
          "error"
        );
      } else {
        mostrarModal(
          "Proceso terminado",
          `El reporte fue cruzado matemáticamente con éxito (${dataConteo.length} registros de conteo consolidados) sin detectar sobrantes ni intrusos.`,
          "success"
        );
      }
    } catch (error) {
      console.error("Error procesando cliente:", error);
      ocultarLoading();
      mostrarModal(
        "No se pudo procesar",
        error.message || "Ocurrió un error durante el procesamiento.",
        "error"
      );
    } finally {
      procesandoEnCurso = false;
      btnProcesar.textContent = "Procesar";
      await cargarEstado();
    }
  });
// --- BOTÓN REINICIAR (CON CANDADO DE SEGURIDAD Y LIMPIEZA VERIFICADA) ---
  btnReiniciar.addEventListener("click", async () => {
    if (reiniciandoEnCurso || procesandoEnCurso) return;

    if (reporteActualEnMemoria.length > 0 && !reporteDescargado) {
      mostrarModal("Descarga Requerida", "Por seguridad, debes hacer clic en 'DESCARGAR' para guardar el reporte final antes de reiniciar el ciclo.", "error");
      return;
    }

    const confirmar = await mostrarConfirmacion(
      "¿Reiniciar ciclo de auditoría?",
      "ATENCIÓN: Esto eliminará permanentemente TODOS los datos de Query, Conteo y Reportes ÚNICAMENTE de este cliente en Supabase. El ciclo empezará desde cero. ¿Desea continuar?"
    );

    if (!confirmar) return;

    reiniciandoEnCurso = true;
    btnReiniciar.disabled = true;

    try {
      mostrarLoading("Reiniciando", "Eliminando y verificando limpieza en Supabase...");

      await window.reiniciarCliente(cliente.id);

      reporteActualEnMemoria = [];
      queryCargadoActual = false;
      reporteDescargado = false;
      localStorage.removeItem(`reporteRegular_${cliente.id}`);
      sessionStorage.removeItem("autoProcesarClienteRegular");

      await cargarEstado();
      renderizarReporteDinamico();

      ocultarLoading();

      if (typeof window.registrarLog === "function") {
        await window.registrarLog(`CLIENTE_${cliente.id}`, 'REINICIAR', user?.nombre || user?.email || 'Desconocido');
        if (rol === "SUPERADMIN") cargarLogsCliente();
      }

      mostrarModal("Reinicio Completo", "Se ha limpiado toda la data del cliente.", "success");
    } catch (error) {
      console.error(error);
      ocultarLoading();
      mostrarModal("Error", "No se pudo reiniciar el cliente: " + error.message, "error");
    } finally {
      reiniciandoEnCurso = false;
      btnReiniciar.disabled = false;
    }
  });

  // --- BOTÓN DESCARGAR (EXCEL 3 HOJAS COMPLETO SIN OMISIÓN POR FILTROS) ---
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
      mostrarLoading("Generando Excel", "Compilando hojas completas de Query, Conteo y Reporte...");

      const wb = XLSX.utils.book_new();

      // 1. Hoja: QUERY
      const dataQuery = await window.getQueryItems(cliente.id);
      const wsQuery = XLSX.utils.json_to_sheet(dataQuery.map(q => ({
        "SKU": String(q.sku || ""),
        "Descripción": q.descripcion || "",
        "UM": q.um || "",
        "Cantidad": Number(q.cantidad) || 0,
        "Pedido (E)": String(q.columna_e || "")
      })));
      XLSX.utils.book_append_sheet(wb, wsQuery, "QUERY");

      // 2. Hoja: CONTEO
      const dataConteo = await window.getConteoItems(cliente.id);
      const wsConteo = XLSX.utils.json_to_sheet(dataConteo.map(c => ({
        "Auditor": c.auditor_email || "",
        "Tienda": c.tienda || "",
        "Pallet": String(c.bulto || ""),
        "EAN": String(c.ean || ""),
        "Cantidad": Number(c.cantidad) || 0
      })));
      XLSX.utils.book_append_sheet(wb, wsConteo, "CONTEO");

      // 3. Hoja: REPORTE (100% de filas desde memoria, sin importar filtros activos en pantalla)
      const filasExcelReporte = reporteActualEnMemoria.map(r => {
        const valDif = calcularDiferenciaMatematica(r);
        const valReal = Number(r.real) || 0;
        const valPlan = valReal - valDif;
        return {
          "N°": r.nro || "",
          "": String(r.columna_b || ""),
          "SKU": String(r.sku || ""),
          "Descripción": String(r.descripcion || ""),
          "UM": String(r.um || ""),
          "Cantidad": Number(r.cantidad) || 0,
          "EAN13": String(r.ean_13 || ""),
          "Valor E13": Number(r.valor_ean_13) || 1,
          "Inner": String(r.inner_code || ""),
          "Valor Inner": Number(r.valor_inner) || 1,
          "EAN14": String(r.ean_14 || ""),
          "Valor E14": Number(r.valor_ean_14) || 1,
          "UM Min": String(r.um_min || "N1"),
          "Plan": valPlan > 0 ? valPlan : "",
          "Real": valReal > 0 ? valReal : "",
          "Ubicación": String(r.ubicacion || ""),
          "Diferencia": valDif,
          "Comentario": String(r.comentario || ""),
          "Comentario 2": String(r.comentario_2 || "")
        };
      });

      const wsReporte = XLSX.utils.json_to_sheet(filasExcelReporte);
      const colsTexto = [1, 2, 6, 8, 10, 15];
      const rango = XLSX.utils.decode_range(wsReporte["!ref"] || "A1:S1");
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
      const nombreArchivo = `${dia}-${mes} Verificación de Picking Regular ${cliente.nombre}.xlsx`;

      XLSX.writeFile(wb, nombreArchivo);
      reporteDescargado = true;
      renderizarReporteDinamico();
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

  btnCargarQuery.addEventListener("click", async () => {
    const rol = String(user?.rol || "").toUpperCase();

    if (rol !== "SUPERADMIN" && rol !== "RETAIL") {
      mostrarModal("Acceso denegado", "No tiene permisos para cargar QUERY.", "error");
      return;
    }

    try {
      if (typeof window.existeQueryCliente === "function") {
        queryCargadoActual = await window.existeQueryCliente(cliente.id);
      }

      if (queryCargadoActual) {
        const confirmar = await mostrarConfirmacion(
          "QUERY existente",
          "Ya existe un QUERY cargado para este cliente. Si continúa, los datos actuales serán eliminados y reemplazados por la nueva carga."
        );

        if (!confirmar) return;
      }

      inputQueryExcel.click();

    } catch (error) {
      console.error("Error verificando QUERY existente:", error);

      mostrarModal(
        "No se pudo verificar el QUERY",
        error.message || "Ocurrió un error validando la carga existente.",
        "error"
      );
    }
  });

btnForzarN1.addEventListener("click", async () => {
    if (!reporteActualEnMemoria || reporteActualEnMemoria.length === 0) return;

    // Usamos el modal personalizado que ya tienes creado
    const confirmar = await mostrarConfirmacion(
      "¿Forzar a N1?",
      "Toda la columna 'UM Min' cambiará a 'N1' y se recalcularán automáticamente el Plan y las Diferencias."
    );

    if (!confirmar) return;

    // Cambiamos el valor en memoria para cada fila
    reporteActualEnMemoria.forEach(r => {
      r.um_min = "N1";
    });

    // Volvemos a dibujar la tabla, lo que activará todas las fórmulas
    renderizarReporteDinamico();
  });

  inputQueryExcel.addEventListener("change", async (event) => {
    const archivo = event.target.files[0];

    if (!archivo) return;

    const rol = String(user?.rol || "").toUpperCase();

    if (rol !== "SUPERADMIN" && rol !== "RETAIL") {
      mostrarModal("Acceso denegado", "No tiene permisos para cargar QUERY.", "error");
      inputQueryExcel.value = "";
      return;
    }

    let totalImportados = 0;

    try {
      btnCargarQuery.disabled = true;
      btnCargarQuery.textContent = "Cargando QUERY...";

      mostrarLoading("Cargando QUERY", "Leyendo archivo Excel...");

      const registros = await leerExcelQuery(archivo);

      if (!registros.length) {
        ocultarLoading();

        mostrarModal(
          "Archivo sin datos",
          "El archivo no contiene registros válidos desde la columna A hasta E.",
          "error"
        );

        return;
      }

      actualizarLoading("Eliminando QUERY anterior...");

      if (typeof window.limpiarQueryCliente !== "function") {
        throw new Error("No existe la función limpiarQueryCliente en js/api.js.");
      }

      await window.limpiarQueryCliente(cliente.id);

      actualizarLoading("Creando nueva carga QUERY...");

      const upload = await window.crearQueryUpload({
        clientId: cliente.id,
        archivoNombre: archivo.name,
        email: user?.email || ""
      });

      const items = registros.map((r) => ({
        upload_id: upload.id,
        client_id: cliente.id,
        fila_excel: r.fila_excel,
        sku: r.sku,
        descripcion: r.descripcion,
        um: r.um,
        cantidad: r.cantidad,
        columna_e: r.columna_e
      }));

      actualizarLoading("Guardando registros QUERY...");

      await window.insertarQueryItems(items);

      totalImportados = items.length;

      actualizarLoading("Actualizando línea de tiempo...");

await cargarEstado();
      await cargarReporte();

      ocultarLoading();

      // --- INICIO NUEVO CÓDIGO (CARGA QUERY) ---
      if (typeof window.registrarLog === "function") {
        await window.registrarLog(`CLIENTE_${cliente.id}`, 'CARGA_QUERY', user?.nombre || user?.email || 'Desconocido');
        if (rol === "SUPERADMIN") cargarLogsCliente();
      }
      // --- FIN NUEVO CÓDIGO ---

      mostrarModal(
        "QUERY cargado correctamente",
        `Registros importados: ${totalImportados}`,
        "success"
      );

    } catch (error) {
      console.error("Error cargando QUERY:", error);

      ocultarLoading();

      mostrarModal(
        "No se pudo cargar el QUERY",
        error.message || "Revise el archivo o la conexión con Supabase.",
        "error"
      );

    } finally {
      btnCargarQuery.disabled = false;
      btnCargarQuery.textContent = "Cargar QUERY";
      inputQueryExcel.value = "";
    }
  });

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

  const btnIrEditarDatos = document.getElementById("btnIrEditarDatos");
  if (btnIrEditarDatos) {
    btnIrEditarDatos.addEventListener("click", () => {
      if (!queryCargadoActual) {
        mostrarModal("No permitido", "Debe cargar un QUERY antes de editar datos.", "error");
        return;
      }
      window.location.href = "./editar-datos.html";
    });
  }


btnRegistrarConteo.addEventListener("click", () => {
  const rol = String(user?.rol || "").toUpperCase();

  if (rol !== "SUPERADMIN" && rol !== "AUDITOR") {
    mostrarModal("Acceso denegado", "No tiene permisos para registrar CONTEO.", "error");
    return;
  }

  if (!queryCargadoActual) {
    mostrarModal(
      "QUERY pendiente",
      "Primero debe existir un QUERY cargado para este cliente.",
      "error"
    );
    return;
  }

  window.location.href = "./conteo-cliente.html";
});


function configurarPermisos() {
    // Capturamos los botones nuevos por si acaso
    const btnEditar = document.getElementById("btnIrEditarDatos");
    const btnForzar = document.getElementById("btnForzarN1");

    // 1. Ocultamos TODOS los botones por defecto (Seguridad máxima)
    if (btnCargarQuery) btnCargarQuery.style.display = "none";
    if (btnRegistrarConteo) btnRegistrarConteo.style.display = "none";
    if (btnProcesar) btnProcesar.style.display = "none";
    if (btnDescargar) btnDescargar.style.display = "none";
    if (btnReiniciar) btnReiniciar.style.display = "none";
    if (btnEditar) btnEditar.style.display = "none";
    if (btnForzar) btnForzar.style.display = "none";

    if (btnEnVivo) {
      const nombreNorm = String(user?.nombre || "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .toLowerCase();
      btnEnVivo.style.display = (nombreNorm === "celis carhuaricra, jean marco") ? "inline-flex" : "none";
    }

    // 2. Permisos SUPERADMIN (Acceso total a todo)
    if (rol === "SUPERADMIN") {
      if (btnCargarQuery) btnCargarQuery.style.display = "inline-flex";
      if (btnRegistrarConteo) btnRegistrarConteo.style.display = "inline-flex";
      if (btnProcesar) btnProcesar.style.display = "inline-flex";
      if (btnDescargar) btnDescargar.style.display = "inline-flex";
      if (btnReiniciar) btnReiniciar.style.display = "inline-flex";
      if (btnEditar) btnEditar.style.display = "inline-flex";
      if (btnForzar) btnForzar.style.display = "inline-flex";
      return;
    }

    // 3. Permisos RETAIL (SOLO Cargar Query)
    if (rol === "RETAIL") {
      if (btnCargarQuery) btnCargarQuery.style.display = "inline-flex";
      // Editar Datos y Forzar N1 se quedan ocultos automáticamente
      return;
    }

    // 4. Permisos AUDITOR (Todo EXCEPTO Cargar Query)
    if (rol === "AUDITOR") {
      if (btnRegistrarConteo) btnRegistrarConteo.style.display = "inline-flex";
      if (btnProcesar) btnProcesar.style.display = "inline-flex";
      if (btnDescargar) btnDescargar.style.display = "inline-flex";
      if (btnReiniciar) btnReiniciar.style.display = "inline-flex";
      if (btnEditar) btnEditar.style.display = "inline-flex";
      if (btnForzar) btnForzar.style.display = "inline-flex";
      return;
    }
  }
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

      pintarEstado(estadoQuery, textoQuery, false, "Error");
      pintarEstado(estadoConteo, textoConteo, false, "Error");
      pintarEstado(estadoProceso, textoProceso, false, "Bloqueado");

      btnProcesar.disabled = true;
    }
  }
  function pintarEstado(item, texto, ok, mensaje) {
    item.classList.toggle("ok", ok);
    texto.textContent = mensaje;
    texto.className = ok ? "estado-ok" : "estado-error";
  }

  async function cargarReporte() {
    try {
      // 1. Obtenemos los datos limpios de la base de datos
      const data = await window.getReporteCliente(cliente.id);
      
      if (!data || data.length === 0) {
        reporteActualEnMemoria = [];
      } else {
        // 2. Los guardamos en nuestra memoria local
        reporteActualEnMemoria = data;
      }
      
      // 3. Dibujamos la tabla aplicando fórmulas y colores
      renderizarReporteDinamico();

    } catch (error) {
      console.error("Error cargando reporte:", error);
      reporteBody.innerHTML = `<tr><td colspan="19">No se pudo cargar el reporte.</td></tr>`;
    }
  }

// Helper que usa la MISMA FÓRMULA que la tabla para evitar desfases al filtrar
  function calcularDiferenciaMatematica(r) {
    let cantidad = Number(r.cantidad) || 0;
    let valorInner = Number(r.valor_inner) || 1;
    let valorEan14 = Number(r.valor_ean_14) || 1;
    let valPlan = 0;
    
    if (r.um_min === "N1") valPlan = cantidad;
    else if (r.um_min === "N2") valPlan = cantidad * valorInner;
    else if (r.um_min === "N3") valPlan = cantidad * valorEan14;
    else valPlan = cantidad;

    let valReal = Number(r.real) || 0;
    return valReal - valPlan;
  }

  function renderizarReporteDinamico(listaATrabajar = reporteActualEnMemoria) {
    if (reporteActualEnMemoria.length === 0) { 
      reporteBody.innerHTML = `<tr><td colspan="19">Sin reporte procesado.</td></tr>`;
      document.getElementById("kpiPlan").textContent = "0 ITEMS";
      document.getElementById("kpiReal").textContent = "0 ITEMS";
      document.getElementById("kpiEfectividad").textContent = "0.00%";
      document.getElementById("kpiEfectividadBox").className = "kpi-box bg-red";
      return;
    }

    if (listaATrabajar.length === 0) {
      reporteBody.innerHTML = `<tr><td colspan="19" style="text-align:center;">No hay resultados para este filtro.</td></tr>`;
      return;
    }

    reporteBody.innerHTML = "";
    
    let hayFaltantes = false;
    let haySobrantes = false;

    listaATrabajar.forEach((r) => {
      const tr = document.createElement("tr");

      // Calculamos la diferencia
      let valDif = calcularDiferenciaMatematica(r);

      // Detectamos si en esta lista hay algún faltante/sobrante para mostrar/ocultar los botones luego
      if (valDif < 0) hayFaltantes = true;
      if (valDif > 0) haySobrantes = true;

      // Plan y Real para visualización en tabla
      let valPlan = (Number(r.real) || 0) - valDif; 
      let valReal = Number(r.real) || 0;

let claseColorDif = "";
      if (valDif === 0) claseColorDif = "dif-cero";
      else if (valDif > 0) claseColorDif = "dif-pos";
      else if (valDif < 0) claseColorDif = "dif-neg";

// LÓGICA DE COMENTARIO EDITABLE (Auditor y SuperAdmin)
      let attrComentario = "";
      let styleComentario = "";
      let puedeEditar = false;
        
      if (valDif !== 0) {
        if (rol === "SUPERADMIN") {
          puedeEditar = true; // Superadmin siempre puede editar
        } else if (rol === "AUDITOR" && !reporteDescargado) {
          puedeEditar = true; // Auditor puede editar SOLO si no ha descargado
        }
      }

      if (puedeEditar) {
        // Usamos r.nro (Número de fila único) para no perder el rastro al filtrar
        attrComentario = `contenteditable="true" data-nro="${r.nro}" data-field="comentario"`;
        styleComentario = `background-color: #fef08a; border: 1px dashed #ca8a04; cursor: text; font-weight: bold; color:#000; outline: none;`;
      }

tr.innerHTML = `
        <td>${valor(r.nro)}</td>
        <td>${valor(r.columna_b)}</td>
        <td t="s">${valor(r.sku)}</td>
        <td>${valor(r.descripcion)}</td>
        <td>${valor(r.um)}</td>
        <td>${valor(r.cantidad)}</td>
        <td t="s">${valor(r.ean_13)}</td>
        <td>${valor(r.valor_ean_13)}</td>
        <td t="s">${valor(r.inner_code)}</td>
        <td>${valor(r.valor_inner)}</td>
        <td t="s">${valor(r.ean_14)}</td>
        <td>${valor(r.valor_ean_14)}</td>
        <td style="font-weight: 900;">${r.um_min}</td>
        <td>${valPlan > 0 ? valPlan : ""}</td>
        <td>${valReal > 0 ? valReal : ""}</td>
        <td t="s">${valor(r.ubicacion)}</td>
        <td class="${claseColorDif}">${valDif}</td>
        <td ${attrComentario} style="${styleComentario}">${r.comentario || ""}</td>
        <td>${r.comentario_2 || ""}</td>
      `;
      reporteBody.appendChild(tr);
    });

    // CONTROL DINÁMICO DE BOTONES (Solo evalúa si mostrar/ocultar cuando está viendo TODA la lista)
    if (listaATrabajar === reporteActualEnMemoria) {
      const btnF = document.getElementById("btnFiltroFaltante");
      const btnS = document.getElementById("btnFiltroSobrante");
      if(btnF) btnF.classList.toggle("oculto", !hayFaltantes);
      if(btnS) btnS.classList.toggle("oculto", !haySobrantes);
    }

// Recalcular KPIs GLOBALES (siempre sobre la memoria completa)
    let totalUniverso = 0;   // Ítems en plan + Sobrantes nuevos
    let totalPlanG = 0;      // Solo ítems en plan (para visualización del KPI azul)
    let totalAuditados = 0;  // Ítems que sí se contaron (Avance)
    let totalExactos = 0;    // Ítems contados SIN diferencias (Exactitud)

    reporteActualEnMemoria.forEach(r => {
      let dif = calcularDiferenciaMatematica(r);
      let plan = (Number(r.real) || 0) - dif;
      let real = Number(r.real) || 0;
      
      if (plan > 0) totalPlanG++; // Sirve solo para mostrar "117 ITEMS" en la cajita azul

      // Análisis del Universo Real
      if (plan > 0 || real > 0) {
        totalUniverso++; 
        
        if (real > 0) {
          totalAuditados++; // Suma al Avance
          
          if (dif === 0) {
            totalExactos++; // Suma a la Exactitud
          }
        }
      }
    });

    document.getElementById("kpiPlan").textContent = `${totalPlanG} ITEMS`;
    document.getElementById("kpiReal").textContent = `${totalAuditados} ITEMS`;

    // NUEVA FÓRMULA DE EFECTIVIDAD HÍBRIDA (50% Avance + 50% Exactitud)
    let efectividad = 0;
    if (totalUniverso > 0) {
      const criterioAvance = (totalAuditados / totalUniverso) * 50; 
      const criterioExactitud = (totalExactos / totalUniverso) * 50; 
      efectividad = criterioAvance + criterioExactitud;
    }

    const kpiEfectividadBox = document.getElementById("kpiEfectividadBox");
    document.getElementById("kpiEfectividad").textContent = `${efectividad.toFixed(2)}%`;

    kpiEfectividadBox.classList.remove("bg-grad-red", "bg-grad-yellow", "bg-grad-green", "bg-red");
    if (efectividad < 60) kpiEfectividadBox.classList.add("bg-grad-red");
    else if (efectividad < 90) kpiEfectividadBox.classList.add("bg-grad-yellow");
    else kpiEfectividadBox.classList.add("bg-grad-green");
  }

  // --- EVENTOS DE FILTROS ---
  const btnFiltroFaltante = document.getElementById("btnFiltroFaltante");
  const btnFiltroSobrante = document.getElementById("btnFiltroSobrante");
  const btnFiltroTodos = document.getElementById("btnFiltroTodos");

  if(btnFiltroFaltante) {
    btnFiltroFaltante.addEventListener("click", () => {
      const faltantes = reporteActualEnMemoria.filter(r => calcularDiferenciaMatematica(r) < 0);
      renderizarReporteDinamico(faltantes);
      btnFiltroTodos.classList.remove("oculto");
    });
  }

  if(btnFiltroSobrante) {
    btnFiltroSobrante.addEventListener("click", () => {
      const sobrantes = reporteActualEnMemoria.filter(r => calcularDiferenciaMatematica(r) > 0);
      renderizarReporteDinamico(sobrantes);
      btnFiltroTodos.classList.remove("oculto");
    });
  }

  if(btnFiltroTodos) {
    btnFiltroTodos.addEventListener("click", () => {
      renderizarReporteDinamico(reporteActualEnMemoria); 
      btnFiltroTodos.classList.add("oculto");
    });
  }

  async function leerExcelQuery(archivo) {
    if (typeof XLSX === "undefined") {
      throw new Error("No se cargó la librería XLSX. Verifique ../LIB/xlsx.full.min.js.");
    }

    const buffer = await archivo.arrayBuffer();

    const workbook = XLSX.read(buffer, {
      type: "array",
      cellDates: false
    });

    const hojaNombre =
      workbook.SheetNames.find((n) => n.toUpperCase() === "QUERY") ||
      workbook.SheetNames.find((n) => n.toUpperCase() === "AUDIT") ||
      workbook.SheetNames[0];

    const hoja = workbook.Sheets[hojaNombre];

    if (!hoja) {
      throw new Error("No se encontró una hoja válida en el archivo Excel.");
    }

    const filas = XLSX.utils.sheet_to_json(hoja, {
      header: 1,
      defval: "",
      raw: false
    });

    const registros = [];

    for (let i = 1; i < filas.length; i++) {
      const row = filas[i];

      const sku = limpiarTexto(row[0]);
      const descripcion = limpiarTexto(row[1]);
      const um = limpiarTexto(row[2]);
      const cantidad = convertirNumero(row[3]);
      const columnaE = limpiarTexto(row[4]);

      if (!sku) continue;

      registros.push({
        fila_excel: i + 1,
        sku,
        descripcion,
        um,
        cantidad,
        columna_e: columnaE
      });
    }

    return registros;
  }

  function mostrarConfirmacion(titulo, mensaje) {
    return new Promise((resolve) => {
      if (
        !confirmModal ||
        !confirmModalTitle ||
        !confirmModalMessage ||
        !confirmCancelBtn ||
        !confirmAcceptBtn
      ) {
        mostrarModal(
          "Modal no configurado",
          "No se encontró el modal de confirmación en el HTML.",
          "error"
        );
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

  function limpiarTexto(valor) {
    if (valor === null || valor === undefined) return "";
    return String(valor).replace(/\u00A0/g, " ").trim();
  }

  function convertirNumero(valor) {
    if (valor === null || valor === undefined || valor === "") return null;

    const txt = String(valor)
      .replace(/\u00A0/g, " ")
      .replace(",", ".")
      .trim();

    const num = Number(txt);

    return Number.isFinite(num) ? num : null;
  }

  function valor(v) {
    return v === null || v === undefined || v === "" ? "-" : v;
  }

  function normalizarLogo(logoUrl) {
    if (!logoUrl) return "../IMG/logo.png";

    if (logoUrl.startsWith("IMG/")) {
      return "../" + logoUrl;
    }

    return logoUrl;
  }

  function mostrarLoading(titulo, mensaje) {
    if (loadingTitle) loadingTitle.textContent = titulo || "Procesando...";
    if (loadingText) loadingText.textContent = mensaje || "Espere un momento.";
    if (loadingOverlay) loadingOverlay.classList.remove("oculto");
  }

  function actualizarLoading(mensaje) {
    if (loadingText) loadingText.textContent = mensaje;
  }

  function ocultarLoading() {
    if (loadingOverlay) loadingOverlay.classList.add("oculto");
  }

  function mostrarModal(titulo, mensaje, tipo = "success") {
    if (appModalTitle) appModalTitle.textContent = titulo;
    if (appModalMessage) appModalMessage.textContent = mensaje;

    if (appModalIcon) {
      appModalIcon.classList.remove("success", "error");
      appModalIcon.classList.add(tipo);
      appModalIcon.textContent = tipo === "success" ? "✓" : "!";
    }

    if (appModal) appModal.classList.remove("oculto");
  }

  // --- FUNCIONES DE AUDITORÍA PARA CLIENTE ---
  async function cargarLogsCliente() {
    try {
      // El "modulo" será un ID único combinando el prefijo y el ID del cliente (Ej: CLIENTE_15)
      const moduloId = `CLIENTE_${cliente.id}`;
      const logs = await window.obtenerUltimosLogs(moduloId);

      // Mapear logs individuales
      const logQuery = logs.find(l => l.accion === 'CARGA_QUERY');
      const logProcesar = logs.find(l => l.accion === 'PROCESAR');
      const logDescargar = logs.find(l => l.accion === 'DESCARGAR');
      const logReiniciar = logs.find(l => l.accion === 'REINICIAR');

      // Pintar individuales
      if(document.getElementById("lblLogQuery")) document.getElementById("lblLogQuery").textContent = formatoLog(logQuery);
      if(document.getElementById("lblLogProcesar")) document.getElementById("lblLogProcesar").textContent = formatoLog(logProcesar);
      if(document.getElementById("lblLogDescargar")) document.getElementById("lblLogDescargar").textContent = formatoLog(logDescargar);
      if(document.getElementById("lblLogReiniciar")) document.getElementById("lblLogReiniciar").textContent = formatoLog(logReiniciar);

      // Pintar los CONTEOS (pueden ser múltiples)
      const logsConteos = logs.filter(l => l.accion === 'REGISTRO_CONTEO').reverse(); // Reverse para mostrar del 1 al N
      const contenedorConteos = document.getElementById("contenedorLogsConteos");
      
      if(contenedorConteos) {
        contenedorConteos.innerHTML = "";
        logsConteos.forEach((log, index) => {
          contenedorConteos.innerHTML += `
            <div class="audit-item">
              <span class="audit-label">Conteo ${index + 1}:</span> 
              <span class="audit-value">${formatoLog(log)}</span>
            </div>
          `;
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

// --- AUTOGUARDADO DE COMENTARIOS EN LA NUBE (FLUJO REGULAR) ---
  if (reporteBody) {
    let timeoutComentario = null;
    
    // Variables locales para que la interfaz pueda comunicarse con Supabase
    const DB_URL = "https://nejbtfzioxmernkknkmv.supabase.co";
    const DB_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5lamJ0Znppb3htZXJua2tua212Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTAyNzQ0NDUsImV4cCI6MjEwNTg1MDQ0NX0.UAGuqFHP8i-OK9pNEZSMgEGxcdPctZDM3TigMN_cxI8";

    reporteBody.addEventListener("input", (e) => {
      if (e.target.hasAttribute("contenteditable") && e.target.dataset.field === "comentario") {
        
        const nroFila = e.target.dataset.nro;
        const nuevoTexto = e.target.textContent.trim();
        
        // 1. Buscamos la fila en memoria
        const fila = reporteActualEnMemoria.find(x => String(x.nro) === String(nroFila));
        if (!fila) return;

        // 2. Guardamos localmente de inmediato (Para rapidez visual)
        fila.comentario = nuevoTexto;
        localStorage.setItem(`reporteRegular_${cliente.id}`, JSON.stringify(reporteActualEnMemoria));

        // 3. Reiniciamos el reloj cada vez que presiona una tecla
        clearTimeout(timeoutComentario);
        
        // 4. Si deja de escribir por 1 segundo, lo mandamos a la nube silenciosamente
        timeoutComentario = setTimeout(async () => {
          try {
            const url = `${DB_URL}/rest/v1/reporte_items?client_id=eq.${cliente.id}&nro=eq.${nroFila}`;
            
            const response = await fetch(url, {
              method: "PATCH",
              headers: { 
                "Content-Type": "application/json", 
                "apikey": DB_KEY, 
                "Authorization": `Bearer ${DB_KEY}`, 
                "Prefer": "return=minimal" 
              },
              body: JSON.stringify({ comentario: nuevoTexto }) // En flujo Regular, la BD usa la columna "comentario"
            });

            if(response.ok) console.log(`Comentario guardado en la nube para fila ${nroFila}`);
          } catch (error) {
            console.error("Error de red al guardar comentario:", error);
          }
        }, 1000); 
      }
    });
  }

});
