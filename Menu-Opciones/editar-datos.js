document.addEventListener("DOMContentLoaded", async () => {
  if (typeof window.requireAuth === "function") window.requireAuth();

  const clienteRaw = localStorage.getItem("clienteSeleccionado");
  if (!clienteRaw) return window.location.href = "./clientes-retail.html";
  
  const cliente = JSON.parse(clienteRaw);
  
  // NECESITAMOS AL USUARIO PARA GUARDAR NUEVAS FILAS A SU NOMBRE
  const user = typeof window.getUser === "function" ? window.getUser() : null;

  document.getElementById("clienteNombreSplit").textContent = cliente.nombre;

  const clienteLogoSplit = document.getElementById("clienteLogoSplit");
  if (clienteLogoSplit) {
    clienteLogoSplit.src = normalizarLogo(cliente.logo_url);
    clienteLogoSplit.onerror = () => { clienteLogoSplit.src = "../IMG/logo.png"; };
  }

  // Elementos
  const bodyQuery = document.getElementById("bodyQuery");
  const bodyConteo = document.getElementById("bodyConteo");
  const buscarQuery = document.getElementById("buscarQuery");
  const buscarConteo = document.getElementById("buscarConteo");
  const btnGuardarQuery = document.getElementById("btnGuardarQuery");
  const btnGuardarConteo = document.getElementById("btnGuardarConteo");
  const btnAgregarConteo = document.getElementById("btnAgregarConteo");
  const loadingOverlay = document.getElementById("loadingOverlay");

// Arrays en memoria
  let dataQuery = [];
  let dataConteo = [];
  let conteoEliminados = []; 
  let guardandoConteoEnCurso = false;
  let redirigiendoTrasGuardar = false;
  let validEansGlobal = new Set();            // Guardará los códigos EAN/SKU permitidos
  let validLpnsGlobal = new Set();            // Guardará los LPN permitidos
  let validPairsGlobal = new Set();           // Combinaciones LPN|EAN válidas en el Query/Reporte
  let sobrantesPairsGlobal = new Set();       // Combinaciones LPN|EAN con sobrante real (Predistribuido)
  let sobrantesEansRegularGlobal = new Set(); // Códigos EAN/SKU con sobrante real (Regular: Real > Plan)
  function limpiarCeldaTexto(valor) {
    return String(valor ?? "").replace(/\u00A0/g, " ").replace(/\r?\n/g, " ").trim();
  }

  function parsearCantidadCelda(valorRaw) {
    const limpio = limpiarCeldaTexto(valorRaw).replace(",", ".");
    if (limpio === "") return { ok: true, value: null };
    const num = Number(limpio);
    if (!Number.isFinite(num) || num < 0) return { ok: false, value: null };
    return { ok: true, value: num };
  }
// --- ADAPTAR CABECERAS Y LEYENDA SEGÚN FLUJO ---
  if (cliente.tipo_flujo === "PREDISTRIBUIDO") {
    // Tabla Query
    document.querySelector("#bodyQuery").previousElementSibling.innerHTML = `<tr><th>LPN</th><th>SKU</th><th>Descripción</th><th>UM</th><th>Cantidad</th></tr>`;
    
    // Tabla Conteo Predistribuido
    document.querySelector("#bodyConteo").previousElementSibling.innerHTML = `<tr><th>Auditor</th><th>Paleta</th><th>LPN</th><th>EAN</th><th>Cantidad</th><th style="width:70px;text-align:center;">Eliminar</th></tr>`;
  } else {
    // Tabla Conteo Regular
    document.querySelector("#bodyConteo").previousElementSibling.innerHTML = `<tr><th>Auditor</th><th>Tienda</th><th>Bulto (Pallet)</th><th>EAN</th><th>Cantidad</th><th style="width:70px;text-align:center;">Eliminar</th></tr>`;
    document.querySelectorAll("#leyendaDiscrepanciasConteo .solo-predi").forEach((el) => {
      el.style.display = "none";
    });
  }

  // --- MODALES ---
  const appModal = document.getElementById("appModal");
  const appModalOk = document.getElementById("appModalOk");
  if (appModalOk) appModalOk.addEventListener("click", () => appModal.classList.add("oculto"));

  const confirmModal = document.getElementById("confirmModal");
  const confirmCancelBtn = document.getElementById("confirmCancelBtn");
  const confirmAcceptBtn = document.getElementById("confirmAcceptBtn");

  function mostrarModal(titulo, mensaje, tipo = "success") {
    document.getElementById("appModalTitle").textContent = titulo;
    document.getElementById("appModalMessage").textContent = mensaje;
    const icon = document.getElementById("appModalIcon");
    if(icon) {
      icon.className = `app-modal-icon ${tipo}`;
      icon.textContent = tipo === "success" ? "✓" : "!";
    }
    if(appModal) appModal.classList.remove("oculto");
  }

  function mostrarConfirmacion(titulo, mensaje) {
    return new Promise((resolve) => {
      document.getElementById("confirmModalTitle").textContent = titulo;
      document.getElementById("confirmModalMessage").textContent = mensaje;
      if(confirmModal) confirmModal.classList.remove("oculto");

      if(confirmCancelBtn) confirmCancelBtn.onclick = () => { confirmModal.classList.add("oculto"); resolve(false); };
      if(confirmAcceptBtn) confirmAcceptBtn.onclick = () => { confirmModal.classList.add("oculto"); resolve(true); };
    });
  }

// Limpiar pegado desde Excel para evitar HTML o saltos de línea invisibles dentro de celdas
  function manejarPegadoLimpio(e) {
    const celda = e.target;
    if (!celda || celda.getAttribute("contenteditable") !== "true") return;
    e.preventDefault();
    const textoPlano = (e.clipboardData || window.clipboardData).getData("text/plain") || "";
    const limpio = textoPlano.split(/\r?\n/)[0].split("\t")[0].replace(/\u00A0/g, " ").trim();
    celda.textContent = limpio;
    celda.dispatchEvent(new Event("input", { bubbles: true }));
  }

  bodyQuery.addEventListener("paste", manejarPegadoLimpio);
  bodyConteo.addEventListener("paste", manejarPegadoLimpio);

// --- INICIO DE CARGA ---
  await cargarDatos();

  async function cargarDatos() {
    loadingOverlay.classList.remove("oculto");
    try {
      const [dQ, dC, dR] = await Promise.all([
        window.getQueryItems(cliente.id),
        window.getConteoItems(cliente.id),
        window.getReporteCliente(cliente.id) // Traemos el reporte cruzado de la BD
      ]);
      dataQuery = dQ;
      dataConteo = dC;

// Alimentar listas de EANs, LPNs, cruces LPN|EAN válidos y sobrantes reales
      validEansGlobal.clear();
      validLpnsGlobal.clear();
      validPairsGlobal.clear();
      sobrantesPairsGlobal.clear();
      sobrantesEansRegularGlobal.clear();

      const limpiar = (str) => String(str || "").replace(/^0+/, "").trim();
      const esCodigoValido = (v) => v && v !== "AGREGAR EN BD" && v !== "-";

      if (dR && dR.length > 0) {
        dR.forEach(r => {
          const esSobrante = (Number(r.real) || 0) > (Number(r.plan) || 0);

          if (cliente.tipo_flujo === "PREDISTRIBUIDO") {
            const lpnLimpio = limpiar(r.columna_b);
            if (lpnLimpio) validLpnsGlobal.add(lpnLimpio);

            [r.ean_13, r.inner_code, r.ean_14, r.sku].forEach(cod => {
              const cLimpio = limpiar(cod);
              if (esCodigoValido(cLimpio)) {
                validEansGlobal.add(cLimpio);
                if (lpnLimpio) {
                  const pairKey = `${lpnLimpio}|${cLimpio}`;
                  validPairsGlobal.add(pairKey);
                  if (esSobrante) sobrantesPairsGlobal.add(pairKey);
                }
              }
            });
          } else {
            // Flujo Regular (sin LPN)
            [r.ean_13, r.inner_code, r.ean_14, r.sku].forEach(cod => {
              const cLimpio = limpiar(cod);
              if (esCodigoValido(cLimpio)) {
                validEansGlobal.add(cLimpio);
                if (esSobrante) sobrantesEansRegularGlobal.add(cLimpio);
              }
            });
          }
        });
      }
      renderQuery(dataQuery);
      renderConteo(dataConteo);
    } catch (error) {
      mostrarModal("Error de carga", "No se pudieron cargar los datos: " + error.message, "error");
    } finally {
      loadingOverlay.classList.add("oculto");
    }
  }

  // --- RENDERIZAR TABLA QUERY ---
  function renderQuery(lista) {
    bodyQuery.innerHTML = "";
    if(!lista.length) return bodyQuery.innerHTML = "<tr><td colspan='5'>No hay datos</td></tr>";

    lista.forEach(r => {
      const tr = document.createElement("tr");
      tr.dataset.id = r.id; 
      
      if (cliente.tipo_flujo === "PREDISTRIBUIDO") {
          tr.innerHTML = `
            <td contenteditable="true" data-field="lpn">${r.columna_e || ''}</td>
            <td contenteditable="true" data-field="sku">${r.sku || ''}</td>
            <td contenteditable="true" data-field="descripcion">${r.descripcion || ''}</td>
            <td contenteditable="true" data-field="um">${r.um || ''}</td>
            <td contenteditable="true" data-field="cantidad" class="col-number">${r.cantidad !== null && r.cantidad !== undefined ? r.cantidad : ''}</td>
          `;
      } else {
          tr.innerHTML = `
            <td>${r.fila_excel || ''}</td>
            <td contenteditable="true" data-field="sku">${r.sku || ''}</td>
            <td contenteditable="true" data-field="descripcion">${r.descripcion || ''}</td>
            <td contenteditable="true" data-field="um">${r.um || ''}</td>
            <td contenteditable="true" data-field="cantidad" class="col-number">${r.cantidad !== null && r.cantidad !== undefined ? r.cantidad : ''}</td>
          `;
      }
      tr.addEventListener("input", () => tr.classList.add("row-modified"));
      bodyQuery.appendChild(tr);
    });
  }

  // --- RENDERIZAR TABLA CONTEO Y CREAR FILAS ---
  function renderConteo(lista) {
    bodyConteo.innerHTML = "";
    conteoEliminados = []; // Reiniciamos la basura temporal
    if(!lista.length) return bodyConteo.innerHTML = "<tr><td colspan='6'>No hay datos</td></tr>";

    lista.forEach(r => agregarFilaConteo(r));
  }

function agregarFilaConteo(r = {}) {
    const tr = document.createElement("tr");
    if (r.id) tr.dataset.id = r.id;
    
    // Si r viene vacío (nueva fila), usamos el auditor actual
    const auditorName = (r.auditor_email || user?.email || '').split('@')[0];
    
const eanLimpio = String(r.ean || "").replace(/^0+/, "").trim();
    const lpnLimpio = String(r.tienda || "").replace(/^0+/, "").trim();

    let classEan = "";
    let titleEan = "";
    let classLpn = "";
    let titleLpn = "";
    let classCant = "";
    let titleCant = "";
    let colorBordeFila = "";

    // 1. Detectar EAN intruso -> Rojo Intenso
    if (validEansGlobal.size > 0 && eanLimpio !== "" && !validEansGlobal.has(eanLimpio)) {
      classEan = "celda-alerta-ean";
      titleEan = "EAN NO EXISTE: Este código EAN/SKU no figura en el Query.";
      colorBordeFila = "#dc2626";
    }

    if (cliente.tipo_flujo === "PREDISTRIBUIDO") {
      // 2. Detectar LPN intruso -> Azul Cobalto
      if (validLpnsGlobal.size > 0 && lpnLimpio !== "" && !validLpnsGlobal.has(lpnLimpio)) {
        classLpn = "celda-alerta-lpn";
        titleLpn = "LPN NO EXISTE: Este LPN no figura en el Query.";
        if (!colorBordeFila) colorBordeFila = "#2563eb";
      }

      // 3. Detectar cruce LPN + EAN inválido -> Verde Esmeralda
      if (validPairsGlobal.size > 0 && eanLimpio !== "" && !classEan && !classLpn) {
        const pairKey = `${lpnLimpio}|${eanLimpio}`;
        if (!lpnLimpio || !validPairsGlobal.has(pairKey)) {
          classLpn = "celda-alerta-cruce";
          classEan = "celda-alerta-cruce";
          titleLpn = !lpnLimpio
            ? "CRUCE LPN+EAN: Falta ingresar el LPN para este EAN."
            : "CRUCE LPN+EAN: Este EAN no pertenece a este LPN en el Query.";
          titleEan = titleLpn;
          if (!colorBordeFila) colorBordeFila = "#059669";
        }
      }

      // 4. Detectar sobrante real (Real > Plan) -> Violeta / Morado
      if (sobrantesPairsGlobal.size > 0 && lpnLimpio !== "" && eanLimpio !== "") {
        const pairKey = `${lpnLimpio}|${eanLimpio}`;
        if (sobrantesPairsGlobal.has(pairKey)) {
          classCant = "celda-alerta-sobrante";
          titleCant = "SOBRANTE: La cantidad contada supera el Plan del Query.";
          if (!colorBordeFila) colorBordeFila = "#7c3aed";
        }
      }

      if (colorBordeFila) {
        tr.style.borderLeft = `4px solid ${colorBordeFila}`;
      }

      tr.innerHTML = `
        <td>${auditorName}</td>
        <td contenteditable="true" data-field="bulto">${r.bulto || ''}</td>
        <td contenteditable="true" data-field="tienda" class="${classLpn}" title="${titleLpn}">${r.tienda || ''}</td>
        <td contenteditable="true" data-field="ean" class="${classEan}" title="${titleEan}">${r.ean || ''}</td>
        <td contenteditable="true" data-field="cantidad" class="col-number ${classCant}" title="${titleCant}">${r.cantidad !== null && r.cantidad !== undefined ? r.cantidad : ''}</td>
        <td style="text-align:center;"><button class="btn-delete-row" style="color:#dc2626; font-weight:bold; background:transparent; border:none; cursor:pointer; font-size:16px;">✕</button></td>
      `;
    } else {
      // Detectar sobrante real en Regular (Real > Plan) -> Violeta / Morado
      if (sobrantesEansRegularGlobal.size > 0 && eanLimpio !== "" && sobrantesEansRegularGlobal.has(eanLimpio)) {
        classCant = "celda-alerta-sobrante";
        titleCant = "SOBRANTE: La cantidad contada supera el Plan del Query.";
        if (!colorBordeFila) colorBordeFila = "#7c3aed";
      }

      if (colorBordeFila) {
        tr.style.borderLeft = `4px solid ${colorBordeFila}`;
      }

      tr.innerHTML = `
        <td>${auditorName}</td>
        <td contenteditable="true" data-field="tienda">${r.tienda || ''}</td>
        <td contenteditable="true" data-field="bulto">${r.bulto || ''}</td>
        <td contenteditable="true" data-field="ean" class="${classEan}" title="${titleEan}">${r.ean || ''}</td>
        <td contenteditable="true" data-field="cantidad" class="col-number ${classCant}" title="${titleCant}">${r.cantidad !== null && r.cantidad !== undefined ? r.cantidad : ''}</td>
        <td style="text-align:center;"><button class="btn-delete-row" style="color:#dc2626; font-weight:bold; background:transparent; border:none; cursor:pointer; font-size:16px;">✕</button></td>
      `;
    }
    
    // Si editan el texto, marcamos la fila y replicamos datos superiores según flujo
    tr.addEventListener("input", (e) => {
      tr.classList.add("row-modified");
      const campoEditado = e.target?.dataset?.field;

      if (cliente.tipo_flujo === "PREDISTRIBUIDO") {
        if (campoEditado === "ean" || campoEditado === "tienda") {
          replicarPaletaYLpnPredistribuido(tr, campoEditado);
        }
      } else {
        if (campoEditado === "ean" || campoEditado === "bulto") {
          replicarTiendaYPalletRegular(tr, campoEditado);
        }
      }
    });

    // Respaldo al salir de la celda EAN y evitar saltos de línea con Enter
    if (cliente.tipo_flujo === "PREDISTRIBUIDO") {
      const celdaEan = tr.querySelector('[data-field="ean"]');
      if (celdaEan) {
        celdaEan.addEventListener("blur", () => replicarPaletaYLpnPredistribuido(tr));
      }

      tr.addEventListener("keydown", (e) => {
        if (e.key !== "Enter" || !e.target || e.target.getAttribute("contenteditable") !== "true") return;
        e.preventDefault();

        const campo = e.target.dataset.field;
        if (campo === "bulto") {
          tr.querySelector('[data-field="tienda"]')?.focus();
        } else if (campo === "tienda") {
          tr.querySelector('[data-field="ean"]')?.focus();
        } else if (campo === "ean" || campo === "cantidad") {
          replicarPaletaYLpnPredistribuido(tr);
          const siguienteFila = tr.nextElementSibling;
          if (siguienteFila) {
            siguienteFila.querySelector('[data-field="ean"]')?.focus();
          }
        }
      });
    } else {
      const celdaEan = tr.querySelector('[data-field="ean"]');
      if (celdaEan) {
        celdaEan.addEventListener("blur", () => replicarTiendaYPalletRegular(tr, "ean"));
      }

      tr.addEventListener("keydown", (e) => {
        if (e.key !== "Enter" || !e.target || e.target.getAttribute("contenteditable") !== "true") return;
        e.preventDefault();

        const campo = e.target.dataset.field;
        if (campo === "tienda") {
          tr.querySelector('[data-field="bulto"]')?.focus();
        } else if (campo === "bulto") {
          tr.querySelector('[data-field="ean"]')?.focus();
        } else if (campo === "ean" || campo === "cantidad") {
          replicarTiendaYPalletRegular(tr, "ean");
          const siguienteFila = tr.nextElementSibling;
          if (siguienteFila) {
            siguienteFila.querySelector('[data-field="ean"]')?.focus();
          }
        }
      });
    }
    
    // BOTÓN ELIMINAR (Solo borra visualmente. La DB se actualiza al Guardar)
    tr.querySelector(".btn-delete-row").addEventListener("click", () => {
       if (tr.dataset.id) {
         conteoEliminados.push(tr.dataset.id); // Guardamos el ID en la basura temporal
       }
       tr.remove(); // Desaparece de pantalla
    });

    bodyConteo.appendChild(tr);
  }

  // --- REPLICAR PALETA Y LPN EN FILAS NUEVAS (SOLO PREDISTRIBUIDO) ---
  function replicarPaletaYLpnPredistribuido(tr, campoDisparador = "ean") {
    if (cliente.tipo_flujo !== "PREDISTRIBUIDO") return;
    if (!tr || tr.dataset.esNueva !== "true") return;

    const tdBulto = tr.querySelector('[data-field="bulto"]');   // Paleta
    const tdTienda = tr.querySelector('[data-field="tienda"]'); // LPN
    const tdEan = tr.querySelector('[data-field="ean"]');       // EAN

    if (!tdBulto || !tdTienda || !tdEan) return;

    const eanActual = limpiarCeldaTexto(tdEan.textContent);
    const lpnDigitado = limpiarCeldaTexto(tdTienda.textContent);
    if (campoDisparador === "ean" && !eanActual) return;
    if (campoDisparador === "tienda" && !lpnDigitado) return;

    let paletaActual = limpiarCeldaTexto(tdBulto.textContent);
    let lpnActual = lpnDigitado;

    if (paletaActual && (campoDisparador === "tienda" || lpnActual)) return;

    // Busca hacia arriba en cualquier fila visible (existente o agregada) sin alterar filas superiores
    let filaAnterior = tr.previousElementSibling;
    while (filaAnterior && (!paletaActual || (campoDisparador === "ean" && !lpnActual))) {
      if (filaAnterior.style.display !== "none" && !filaAnterior.querySelector("td[colspan]")) {
        if (!paletaActual) {
          const prevPaleta = limpiarCeldaTexto(filaAnterior.querySelector('[data-field="bulto"]')?.textContent);
          if (prevPaleta) paletaActual = prevPaleta;
        }
        if (campoDisparador === "ean" && !lpnActual) {
          const prevLpn = limpiarCeldaTexto(filaAnterior.querySelector('[data-field="tienda"]')?.textContent);
          if (prevLpn) lpnActual = prevLpn;
        }
      }
      filaAnterior = filaAnterior.previousElementSibling;
    }

    if (!limpiarCeldaTexto(tdBulto.textContent) && paletaActual) {
      tdBulto.textContent = paletaActual;
      tr.classList.add("row-modified");
    }
    if (campoDisparador === "ean" && !limpiarCeldaTexto(tdTienda.textContent) && lpnActual) {
      tdTienda.textContent = lpnActual;
      tr.classList.add("row-modified");
    }
  }

  // --- REPLICAR TIENDA (SI HUBIERA) Y PALLET EN FILAS NUEVAS (SOLO REGULAR) ---
  function replicarTiendaYPalletRegular(tr, campoDisparador = "ean") {
    if (cliente.tipo_flujo === "PREDISTRIBUIDO") return;
    if (!tr || tr.dataset.esNueva !== "true") return;

    const tdTienda = tr.querySelector('[data-field="tienda"]'); // Tienda
    const tdBulto = tr.querySelector('[data-field="bulto"]');   // Pallet
    const tdEan = tr.querySelector('[data-field="ean"]');       // EAN

    if (!tdTienda || !tdBulto || !tdEan) return;

    const eanActual = limpiarCeldaTexto(tdEan.textContent);
    const palletDigitado = limpiarCeldaTexto(tdBulto.textContent);
    if (campoDisparador === "ean" && !eanActual) return;
    if (campoDisparador === "bulto" && !palletDigitado) return;

    let tiendaActual = limpiarCeldaTexto(tdTienda.textContent);
    let palletActual = palletDigitado;

    if (tiendaActual && (campoDisparador === "bulto" || palletActual)) return;

    let filaAnterior = tr.previousElementSibling;
    while (filaAnterior && (!tiendaActual || (campoDisparador === "ean" && !palletActual))) {
      if (filaAnterior.style.display !== "none" && !filaAnterior.querySelector("td[colspan]")) {
        if (!tiendaActual) {
          const prevTienda = limpiarCeldaTexto(filaAnterior.querySelector('[data-field="tienda"]')?.textContent);
          if (prevTienda) tiendaActual = prevTienda;
        }
        if (campoDisparador === "ean" && !palletActual) {
          const prevPallet = limpiarCeldaTexto(filaAnterior.querySelector('[data-field="bulto"]')?.textContent);
          if (prevPallet) palletActual = prevPallet;
        }
      }
      filaAnterior = filaAnterior.previousElementSibling;
    }

    if (!limpiarCeldaTexto(tdTienda.textContent) && tiendaActual) {
      tdTienda.textContent = tiendaActual;
      tr.classList.add("row-modified");
    }
    if (campoDisparador === "ean" && !limpiarCeldaTexto(tdBulto.textContent) && palletActual) {
      tdBulto.textContent = palletActual;
      tr.classList.add("row-modified");
    }
  }

  // --- BOTÓN AGREGAR FILA ---
  if (btnAgregarConteo) {
    btnAgregarConteo.addEventListener("click", () => {
      const trVacio = bodyConteo.querySelector("td[colspan]");
      if (trVacio) bodyConteo.innerHTML = ""; // Borramos el texto "No hay datos"
      
      agregarFilaConteo({}); // Fila vacía
      
      const ultimaFila = bodyConteo.lastElementChild;
      ultimaFila.dataset.esNueva = "true";   // Identifica las filas agregadas en esta sesión
      ultimaFila.classList.add("row-modified");
      
      // Foco automático en la primera celda editable
      const primeraCeldaEditable = ultimaFila.querySelector("td[contenteditable='true']");
      if(primeraCeldaEditable) primeraCeldaEditable.focus();
    });
  }
// --- BUSCADORES (FILTRADO VISUAL SIN PERDER EDICIONES NI FILAS AGREGADAS) ---
  buscarQuery.addEventListener("input", (e) => {
    const text = limpiarCeldaTexto(e.target.value).toLowerCase();
    Array.from(bodyQuery.querySelectorAll("tr")).forEach((tr) => {
      if (tr.querySelector("td[colspan]")) return;
      const contenido = tr.textContent.toLowerCase();
      tr.style.display = !text || contenido.includes(text) ? "" : "none";
    });
  });
  
  buscarConteo.addEventListener("input", (e) => {
    const text = limpiarCeldaTexto(e.target.value).toLowerCase();
    Array.from(bodyConteo.querySelectorAll("tr")).forEach((tr) => {
      if (tr.querySelector("td[colspan]")) return;
      // Siempre mantener visibles las filas nuevas agregadas en esta sesión
      if (tr.dataset.esNueva === "true") {
        tr.style.display = "";
        return;
      }
      const contenido = tr.textContent.toLowerCase();
      tr.style.display = !text || contenido.includes(text) ? "" : "none";
    });
  });

  // --- GUARDAR CAMBIOS QUERY ---
  btnGuardarQuery.addEventListener("click", async () => {
    const filasModificadas = Array.from(bodyQuery.querySelectorAll(".row-modified"));
    if (!filasModificadas.length) {
      return mostrarModal("Sin cambios", "No hay modificaciones para guardar en Datos Query.", "error");
    }

    const actualizaciones = [];
    for (const tr of filasModificadas) {
      const id = tr.dataset.id;
      const sku = limpiarCeldaTexto(tr.querySelector('[data-field="sku"]')?.textContent);
      const descripcion = limpiarCeldaTexto(tr.querySelector('[data-field="descripcion"]')?.textContent);
      const um = limpiarCeldaTexto(tr.querySelector('[data-field="um"]')?.textContent);
      const cantRaw = limpiarCeldaTexto(tr.querySelector('[data-field="cantidad"]')?.textContent);
      const lpn = cliente.tipo_flujo === "PREDISTRIBUIDO"
        ? limpiarCeldaTexto(tr.querySelector('[data-field="lpn"]')?.textContent)
        : "";

      if (cliente.tipo_flujo === "PREDISTRIBUIDO" && lpn === "") {
        tr.style.display = "";
        tr.querySelector('[data-field="lpn"]')?.focus();
        return mostrarModal("LPN vacío en Query", "No puedes dejar el LPN vacío en una fila de Query.", "error");
      }

      if (sku === "") {
        tr.style.display = "";
        tr.querySelector('[data-field="sku"]')?.focus();
        return mostrarModal("SKU vacío en Query", "No puedes dejar el SKU vacío en una fila de Query.", "error");
      }

      const cantParsed = parsearCantidadCelda(cantRaw);
      if (!cantParsed.ok) {
        tr.style.display = "";
        tr.querySelector('[data-field="cantidad"]')?.focus();
        return mostrarModal("Cantidad inválida en Query", `La cantidad "${cantRaw}" en el SKU ${sku} no es válida.`, "error");
      }

      const payload = { sku, descripcion, um, cantidad: cantParsed.value };
      if (cliente.tipo_flujo === "PREDISTRIBUIDO") payload.columna_e = lpn;

      actualizaciones.push({ tr, id, payload });
    }

    const confirmar = await mostrarConfirmacion("¿Guardar Query?", `Se actualizarán ${actualizaciones.length} filas en la base de datos.`);
    if (!confirmar) return;

    btnGuardarQuery.disabled = true;
    loadingOverlay.classList.remove("oculto");

    try {
      for (const { tr, id, payload } of actualizaciones) {
        await window.actualizarQueryItem(id, payload);
        tr.classList.remove("row-modified");
      }

      localStorage.removeItem(`reportePredi_${cliente.id}`);
      mostrarModal("Éxito", "Cambios de QUERY guardados en Supabase.", "success");
      await cargarDatos();
    } catch (e) {
      mostrarModal("Error", "Error al guardar Query: " + e.message, "error");
    } finally {
      btnGuardarQuery.disabled = false;
      loadingOverlay.classList.add("oculto");
    }
  });

  // --- GUARDAR CAMBIOS CONTEO (BLINDADO CONTRA DUPLICADOS, CRUCES Y PÉRDIDAS) ---
  btnGuardarConteo.addEventListener("click", async () => {
    if (guardandoConteoEnCurso) return;
    if (!user || !user.email) {
      return mostrarModal("Sesión inválida", "No se detectó el usuario activo. Vuelva a iniciar sesión.", "error");
    }

    const todasModificadas = Array.from(bodyConteo.querySelectorAll(".row-modified"));
    const filasModificadas = [];

    for (const tr of todasModificadas) {
      if (cliente.tipo_flujo === "PREDISTRIBUIDO" && !tr.dataset.id) {
        replicarPaletaYLpnPredistribuido(tr, "ean");
      } else if (cliente.tipo_flujo !== "PREDISTRIBUIDO" && !tr.dataset.id) {
        replicarTiendaYPalletRegular(tr, "ean");
      }

      const tienda = limpiarCeldaTexto(tr.querySelector('[data-field="tienda"]')?.textContent);
      const bulto = limpiarCeldaTexto(tr.querySelector('[data-field="bulto"]')?.textContent);
      const ean = limpiarCeldaTexto(tr.querySelector('[data-field="ean"]')?.textContent);
      const cantRaw = limpiarCeldaTexto(tr.querySelector('[data-field="cantidad"]')?.textContent);

      // Ignorar filas nuevas dejadas totalmente en blanco
      if (!tr.dataset.id && tienda === "" && bulto === "" && ean === "" && cantRaw === "") {
        tr.classList.remove("row-modified");
        continue;
      }

      // Validación 1: Nunca permitir guardar ni vaciar un registro sin EAN
      if (ean === "") {
        tr.style.display = "";
        tr.querySelector('[data-field="ean"]')?.focus();
        return mostrarModal(
          "Fila sin código EAN",
          "No se puede guardar una fila de conteo con el EAN vacío. Complete el EAN o elimine la fila con ✕.",
          "error"
        );
      }

      // Validación 2: En Predistribuido, exigir LPN para evitar cruces huérfanos
      if (cliente.tipo_flujo === "PREDISTRIBUIDO" && tienda === "") {
        tr.style.display = "";
        tr.querySelector('[data-field="tienda"]')?.focus();
        return mostrarModal(
          "Falta LPN en fila",
          `El EAN ${ean} no tiene LPN asignado. Complete el LPN antes de guardar para evitar cruces.`,
          "error"
        );
      }

      // Validación 3: Cantidad numérica válida
      const cantParsed = parsearCantidadCelda(cantRaw);
      if (!cantParsed.ok) {
        tr.style.display = "";
        tr.querySelector('[data-field="cantidad"]')?.focus();
        return mostrarModal(
          "Cantidad inválida",
          `La cantidad "${cantRaw}" en el EAN ${ean} no es un número válido.`,
          "error"
        );
      }

      filasModificadas.push({
        tr,
        id: tr.dataset.id || null,
        payload: {
          tienda,
          bulto,
          ean,
          cantidad: cantParsed.value
        }
      });
    }

    if (!filasModificadas.length && !conteoEliminados.length) {
      return mostrarModal("Sin cambios", "No eliminaste ni modificaste ninguna fila.", "error");
    }

    const confirmar = await mostrarConfirmacion(
      "¿Guardar Conteo?",
      `Se actualizarán/crearán ${filasModificadas.length} filas y se eliminarán ${conteoEliminados.length} de la base de datos.`
    );
    if (!confirmar) return;

    guardandoConteoEnCurso = true;
    btnGuardarConteo.disabled = true;
    loadingOverlay.classList.remove("oculto");

    try {
      // 1. Eliminar registros marcados con X (limpiando el array a medida que se confirman)
      while (conteoEliminados.length > 0) {
        const idEliminado = conteoEliminados[0];
        await window.eliminarConteoItem(idEliminado);
        conteoEliminados.shift();
      }

      // 2. Obtener/crear lote si hay filas nuevas
      let loteActual = null;
      if (filasModificadas.some((item) => !item.id)) {
        loteActual = await window.getOrCreateConteoLote({ clientId: cliente.id, auditorEmail: user.email });
      }

      // 3. Actualizar o insertar asignando inmediatamente el ID devuelto (evita duplicados en reintentos)
      for (const item of filasModificadas) {
        const { tr, id, payload } = item;

        if (id) {
          if (typeof window.actualizarConteoItemVerificado === "function") {
            const actualizado = await window.actualizarConteoItemVerificado(id, payload);
            if (!actualizado) {
              throw new Error(`El registro ID ${id} (EAN ${payload.ean}) ya no existe en la base de datos. Recargue la vista.`);
            }
          } else {
            await window.actualizarConteoItem(id, payload);
          }
        } else {
          const nuevoPayload = {
            ...payload,
            client_id: cliente.id,
            conteo_lote_id: loteActual.id,
            auditor_email: user.email
          };

          if (typeof window.insertarConteoItemRetorno === "function") {
            const creado = await window.insertarConteoItemRetorno(nuevoPayload);
            if (creado && creado.id) {
              tr.dataset.id = creado.id;
            }
          } else {
            await window.insertarConteoItem(nuevoPayload);
          }
          delete tr.dataset.esNueva;
        }

        tr.classList.remove("row-modified");
      }

      localStorage.removeItem(`reportePredi_${cliente.id}`); // Fuerza recálculo

      if (typeof window.registrarLog === "function") {
        await window.registrarLog(`CLIENTE_${cliente.id}`, "EDITAR_CONTEO", user?.nombre || user?.email || "Desconocido");
      }

      // --- SOLO PREDISTRIBUIDO: RETORNAR Y EJECUTAR PROCESAR AUTOMÁTICAMENTE ---
      if (cliente.tipo_flujo === "PREDISTRIBUIDO") {
        redirigiendoTrasGuardar = true;
        sessionStorage.setItem("autoProcesarSodimacPre", String(cliente.id));
        window.location.href = "./auditoria-sodimac-pre.html";
        return;
      }

      // --- FLUJO REGULAR: RETORNAR Y EJECUTAR PROCESAR AUTOMÁTICAMENTE ---
      localStorage.removeItem(`reporteRegular_${cliente.id}`);
      redirigiendoTrasGuardar = true;
      sessionStorage.setItem("autoProcesarClienteRegular", String(cliente.id));
      window.location.href = "./auditoria-cliente.html";
      return;
    } catch (e) {
      mostrarModal("Error", "Error al guardar Conteo: " + e.message, "error");
    } finally {
      guardandoConteoEnCurso = false;
      btnGuardarConteo.disabled = false;
      loadingOverlay.classList.add("oculto");
    }
  });

  // Advertir si intentan salir o recargar con ediciones, filas nuevas o eliminaciones sin guardar
  window.addEventListener("beforeunload", (e) => {
    if (redirigiendoTrasGuardar) return;
    const hayPendientes =
      guardandoConteoEnCurso ||
      conteoEliminados.length > 0 ||
      bodyQuery.querySelector(".row-modified") !== null ||
      bodyConteo.querySelector(".row-modified") !== null;

    if (hayPendientes) {
      e.preventDefault();
      e.returnValue = "";
    }
  });

  function normalizarLogo(logoUrl) {
    if (!logoUrl) return "../IMG/logo.png";
    if (logoUrl.startsWith("IMG/")) return "../" + logoUrl;
    return logoUrl;
  }
});
