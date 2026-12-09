/**
 * Safe HTML escaping utility for all dynamic Tableau data strings
 */
function escapeHtml(raw) {
  if (raw === null || raw === undefined) return "";
  return String(raw)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * AnalyticsEngine: Pure aggregation logic with zero-division safeguards
 * and exact distinct order counting via Set(Order ID).
 */
const AnalyticsEngine = {
  safeMargin(profit, sales) {
    if (!sales || Math.abs(sales) < 1e-9) return 0;
    return profit / sales;
  },

  computeKPIs(records, allRecords, filters) {
    const sum = (arr) => {
      let sales = 0;
      let profit = 0;
      const orders = new Set();
      for (const r of arr) {
        sales += r.sales;
        profit += r.profit;
        orders.add(r.orderId);
      }
      return {
        sales,
        profit,
        margin: this.safeMargin(profit, sales),
        orders: orders.size
      };
    };

    const current = sum(records);

    // Compare against prior year when a single year is selected
    let prior = null;
    if (filters.year !== "ALL") {
      const prevYear = Number(filters.year) - 1;
      const prevRecords = allRecords.filter(r => {
        if (r.year !== prevYear) return false;
        if (filters.quarter !== "ALL" && r.quarter !== filters.quarter) return false;
        if (filters.region !== "ALL" && r.region !== filters.region) return false;
        if (filters.category !== "ALL" && r.category !== filters.category) return false;
        if (filters.subCategory !== "ALL" && r.subCategory !== filters.subCategory) return false;
        if (filters.month !== "ALL" && Number(r.month) !== Number(filters.month)) return false;
        return true;
      });
      if (prevRecords.length > 0) prior = sum(prevRecords);
    }

    // Monthly series for sparklines and main trend chart
    const monthlyMap = new Map();
    for (const r of records) {
      const key = `${r.year}-${String(r.month).padStart(2, "0")}`;
      if (!monthlyMap.has(key)) {
        monthlyMap.set(key, { key, year: r.year, month: r.month, sales: 0, profit: 0, orders: new Set() });
      }
      const bucket = monthlyMap.get(key);
      bucket.sales += r.sales;
      bucket.profit += r.profit;
      bucket.orders.add(r.orderId);
    }

    const monthlySeries = [...monthlyMap.values()]
      .sort((a, b) => a.key.localeCompare(b.key))
      .map(b => ({
        key: b.key,
        year: b.year,
        month: b.month,
        sales: b.sales,
        profit: b.profit,
        margin: this.safeMargin(b.profit, b.sales),
        orders: b.orders.size
      }));

    return { current, prior, monthlySeries };
  },

  groupByRegion(records) {
    const map = new Map();
    for (const r of records) {
      if (!map.has(r.region)) map.set(r.region, { region: r.region, sales: 0, profit: 0, orders: new Set() });
      const b = map.get(r.region);
      b.sales += r.sales;
      b.profit += r.profit;
      b.orders.add(r.orderId);
    }
    return [...map.values()]
      .map(b => ({
        region: b.region,
        sales: b.sales,
        profit: b.profit,
        margin: this.safeMargin(b.profit, b.sales),
        orders: b.orders.size
      }))
      .sort((a, b) => b.sales - a.sales);
  },

  groupBySubCategory(records) {
    const map = new Map();
    for (const r of records) {
      const key = `${r.category}||${r.subCategory}`;
      if (!map.has(key)) {
        map.set(key, { category: r.category, subCategory: r.subCategory, sales: 0, profit: 0 });
      }
      const b = map.get(key);
      b.sales += r.sales;
      b.profit += r.profit;
    }
    return [...map.values()]
      .map(b => ({
        ...b,
        margin: this.safeMargin(b.profit, b.sales)
      }))
      .sort((a, b) => b.profit - a.profit);
  },

  buildHeatmap(records) {
    const years = [...new Set(records.map(r => r.year))].sort((a, b) => a - b);
    const matrix = {};
    for (const y of years) {
      matrix[y] = {};
      for (let m = 1; m <= 12; m++) {
        matrix[y][m] = { sales: 0, profit: 0, margin: 0 };
      }
    }
    for (const r of records) {
      const cell = matrix[r.year][r.month];
      cell.sales += r.sales;
      cell.profit += r.profit;
    }
    for (const y of years) {
      for (let m = 1; m <= 12; m++) {
        const cell = matrix[y][m];
        cell.margin = this.safeMargin(cell.profit, cell.sales);
      }
    }
    return { years, matrix };
  },

  groupByProduct(records) {
    const map = new Map();
    for (const r of records) {
      const key = r.productName;
      if (!map.has(key)) {
        map.set(key, {
          productName: r.productName,
          category: r.category,
          subCategory: r.subCategory,
          sales: 0,
          profit: 0,
          orders: new Set()
        });
      }
      const b = map.get(key);
      b.sales += r.sales;
      b.profit += r.profit;
      b.orders.add(r.orderId);
    }

    const list = [...map.values()].map(b => ({
      productName: b.productName,
      category: b.category,
      subCategory: b.subCategory,
      sales: b.sales,
      profit: b.profit,
      margin: this.safeMargin(b.profit, b.sales),
      orders: b.orders.size
    }));

    const medianSales = list.length
      ? [...list].sort((a, b) => a.sales - b.sales)[Math.floor(list.length / 2)].sales
      : 0;

    return list.map(item => {
      let status = "steady";
      if (item.profit < 0 && item.sales >= medianSales * 0.6) status = "bleeder";
      else if (item.margin >= 0.18 && item.sales >= medianSales) status = "driver";
      return { ...item, status };
    });
  }
};

/**
 * DashboardController: State, Responsive SVG Charting & Interactive DOM Rendering
 */
class DashboardController {
  constructor() {
    this.adapter = new SuperstoreDataAdapter();
    this.filters = {
      year: "ALL",
      quarter: "ALL",
      region: "ALL",
      category: "ALL",
      subCategory: "ALL",
      month: "ALL"
    };
    this.heatmapMetric = "sales";
    this.subCatMetric = "profit";
    this.productTab = "ALL";
    this.productSearch = "";
    this.sortCol = "sales";
    this.sortDir = "desc";
    this.tooltip = document.getElementById("vizTooltip");
    this.currentProducts = [];
    this.resizeRaf = null;
  }

  async init() {
    this.bindEvents();
    this.setupResizeObserver();

    const result = await this.adapter.initialize(
      () => {
        this.clearError();
        const badge = document.getElementById("modeBadge");
        badge.className = "mode-pill live";
        badge.innerHTML = `<span class="mode-dot"></span> Tableau 2025.3 Connected (${this.adapter.rawRecords.length.toLocaleString()} marks)`;
        this.populateDropdowns();
        this.scheduleRender();
      },
      (errInfo) => {
        this.showError(errInfo);
      }
    );

    if (result.ok) {
      this.clearError();
      const badge = document.getElementById("modeBadge");
      badge.className = "mode-pill live";
      badge.innerHTML = `<span class="mode-dot"></span> Tableau 2025.3 Connected (${result.count.toLocaleString()} marks)`;
      this.populateDropdowns();
      this.scheduleRender();
    }
  }

  /**
   * Uses ResizeObserver + animation frame debouncing so SVG charts dynamically adapt
   * to actual container dimensions whenever Tableau Desktop worksheet panes resize.
   */
  setupResizeObserver() {
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(() => {
      if (this.adapter.isTableauLive && this.adapter.rawRecords.length > 0) {
        this.scheduleRender();
      }
    });
    const targets = ["dashboardGrid", "trendChart", "subCatChart"];
    targets.forEach(id => {
      const el = document.getElementById(id);
      if (el) observer.observe(el);
    });
  }

  scheduleRender() {
    if (this.resizeRaf) cancelAnimationFrame(this.resizeRaf);
    this.resizeRaf = requestAnimationFrame(() => {
      this.resizeRaf = null;
      this.render();
    });
  }

  showError(errInfo) {
    const badge = document.getElementById("modeBadge");
    badge.className = "mode-pill error";
    badge.innerHTML = `<span class="mode-dot"></span> Connection / Binding Error`;

    const banner = document.getElementById("errorBanner");
    const grid = document.getElementById("dashboardGrid");
    const activeBar = document.getElementById("activeFiltersBar");

    if (grid) grid.classList.add("hidden");
    if (activeBar) activeBar.classList.remove("visible");

    const detailsHtml = Array.isArray(errInfo.details) && errInfo.details.length
      ? `<ul>${errInfo.details.map(d => `<li>${escapeHtml(d)}</li>`).join("")}</ul>`
      : "";

    banner.innerHTML = `
      <div class="error-card">
        <h2>${escapeHtml(errInfo.title || "Tableau Data Error")}</h2>
        <p>${escapeHtml(errInfo.message)}</p>
        ${detailsHtml}
      </div>
    `;
    banner.classList.add("visible");
    this.populateConfigModal();
  }

  clearError() {
    const banner = document.getElementById("errorBanner");
    const grid = document.getElementById("dashboardGrid");
    if (banner) {
      banner.classList.remove("visible");
      banner.innerHTML = "";
    }
    if (grid) grid.classList.remove("hidden");
  }

  populateDropdowns() {
    const opts = this.adapter.getFilterOptions();

    const yearSel = document.getElementById("filterYear");
    yearSel.innerHTML = `<option value="ALL">All Years</option>` +
      opts.years.map(y => `<option value="${escapeHtml(y)}">${escapeHtml(y)}</option>`).join("");
    if (opts.years.map(String).includes(String(this.filters.year))) {
      yearSel.value = String(this.filters.year);
    } else {
      this.filters.year = "ALL";
      yearSel.value = "ALL";
    }

    const regSel = document.getElementById("filterRegion");
    regSel.innerHTML = `<option value="ALL">All Regions</option>` +
      opts.regions.map(r => `<option value="${escapeHtml(r)}">${escapeHtml(r)}</option>`).join("");
    if (opts.regions.includes(this.filters.region)) {
      regSel.value = this.filters.region;
    } else {
      this.filters.region = "ALL";
      regSel.value = "ALL";
    }

    const catSel = document.getElementById("filterCategory");
    catSel.innerHTML = `<option value="ALL">All Categories</option>` +
      opts.categories.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join("");
    if (opts.categories.includes(this.filters.category)) {
      catSel.value = this.filters.category;
    } else {
      this.filters.category = "ALL";
      catSel.value = "ALL";
    }

    this.populateConfigModal();
  }

  populateConfigModal() {
    const cols = this.adapter.availableColumns;
    const fields = ["orderDate", "orderId", "region", "category", "subCategory", "productName", "sales", "profit"];
    fields.forEach(f => {
      const el = document.getElementById(`map_${f}`);
      if (!el) return;
      const current = this.adapter.fieldMap[f];
      const options = [...new Set(["", current, ...cols])].filter((v, i, arr) => i === 0 || v !== "");
      el.innerHTML = options.map(o => {
        const label = o === "" ? "-- Unmapped --" : escapeHtml(o);
        return `<option value="${escapeHtml(o)}" ${o === current ? "selected" : ""}>${label}</option>`;
      }).join("");
    });
  }

  bindEvents() {
    document.getElementById("filterYear").addEventListener("change", e => {
      this.filters.year = e.target.value;
      this.scheduleRender();
    });
    document.getElementById("filterQuarter").addEventListener("change", e => {
      this.filters.quarter = e.target.value;
      this.scheduleRender();
    });
    document.getElementById("filterRegion").addEventListener("change", e => {
      this.filters.region = e.target.value;
      this.scheduleRender();
    });
    document.getElementById("filterCategory").addEventListener("change", e => {
      this.filters.category = e.target.value;
      this.filters.subCategory = "ALL";
      this.scheduleRender();
    });

    document.getElementById("btnResetFilters").addEventListener("click", () => {
      this.filters = { year: "ALL", quarter: "ALL", region: "ALL", category: "ALL", subCategory: "ALL", month: "ALL" };
      document.getElementById("filterYear").value = "ALL";
      document.getElementById("filterQuarter").value = "ALL";
      document.getElementById("filterRegion").value = "ALL";
      document.getElementById("filterCategory").value = "ALL";
      this.scheduleRender();
    });

    document.querySelectorAll("[data-hm-metric]").forEach(btn => {
      btn.addEventListener("click", () => {
        document.querySelectorAll("[data-hm-metric]").forEach(b => b.classList.remove("active"));
        btn.classList.add("active");
        this.heatmapMetric = btn.dataset.hmMetric;
        this.scheduleRender();
      });
    });

    document.querySelectorAll("[data-sub-metric]").forEach(btn => {
      btn.addEventListener("click", () => {
        document.querySelectorAll("[data-sub-metric]").forEach(b => b.classList.remove("active"));
        btn.classList.add("active");
        this.subCatMetric = btn.dataset.subMetric;
        this.scheduleRender();
      });
    });

    document.querySelectorAll("[data-prod-tab]").forEach(btn => {
      btn.addEventListener("click", () => {
        document.querySelectorAll("[data-prod-tab]").forEach(b => b.classList.remove("active"));
        btn.classList.add("active");
        this.productTab = btn.dataset.prodTab;
        if (this.adapter.isTableauLive && this.adapter.rawRecords.length > 0) {
          this.renderProductTable(AnalyticsEngine.groupByProduct(this.adapter.getFilteredRecords(this.filters)));
        }
      });
    });

    document.getElementById("productSearch").addEventListener("input", e => {
      this.productSearch = e.target.value.toLowerCase();
      if (this.adapter.isTableauLive && this.adapter.rawRecords.length > 0) {
        this.renderProductTable(AnalyticsEngine.groupByProduct(this.adapter.getFilteredRecords(this.filters)));
      }
    });

    document.querySelectorAll("table.data-table thead th[data-sort]").forEach(th => {
      th.addEventListener("click", () => {
        const col = th.dataset.sort;
        if (this.sortCol === col) {
          this.sortDir = this.sortDir === "desc" ? "asc" : "desc";
        } else {
          this.sortCol = col;
          this.sortDir = "desc";
        }
        if (this.adapter.isTableauLive && this.adapter.rawRecords.length > 0) {
          this.renderProductTable(AnalyticsEngine.groupByProduct(this.adapter.getFilteredRecords(this.filters)));
        }
      });
    });

    document.getElementById("btnConfigure").addEventListener("click", () => {
      this.populateConfigModal();
      document.getElementById("configModal").classList.add("open");
    });
    document.getElementById("btnCancelModal").addEventListener("click", () => {
      document.getElementById("configModal").classList.remove("open");
    });
    document.getElementById("btnSaveModal").addEventListener("click", async () => {
      const fields = ["orderDate", "orderId", "region", "category", "subCategory", "productName", "sales", "profit"];
      const updated = {};
      fields.forEach(f => {
        updated[f] = document.getElementById(`map_${f}`)?.value || "";
      });
      document.getElementById("configModal").classList.remove("open");
      await this.adapter.saveFieldMappings(updated);
    });

    window.addEventListener("resize", () => {
      if (this.adapter.isTableauLive && this.adapter.rawRecords.length > 0) {
        this.scheduleRender();
      }
    });
  }

  fmtCurrency(v) {
    const sign = v < 0 ? "-" : "";
    const abs = Math.abs(v);
    if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
    if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
    return `${sign}$${abs.toFixed(0)}`;
  }

  fmtFullCurrency(v) {
    return v.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
  }

  fmtPct(v) {
    return `${(v * 100).toFixed(1)}%`;
  }

  showTooltip(evt, title, rows) {
    this.tooltip.innerHTML = `<div class="tt-title">${escapeHtml(title)}</div>` +
      rows.map(r => `<div class="tt-row"><span>${escapeHtml(r.label)}</span><span class="tt-val">${escapeHtml(r.value)}</span></div>`).join("");
    this.tooltip.classList.add("visible");
    const pad = 12;
    const rect = this.tooltip.getBoundingClientRect();
    let x = evt.clientX + pad;
    let y = evt.clientY + pad;
    if (x + rect.width > window.innerWidth - 8) x = evt.clientX - rect.width - pad;
    if (y + rect.height > window.innerHeight - 8) y = evt.clientY - rect.height - pad;
    if (x < 8) x = 8;
    if (y < 8) y = 8;
    this.tooltip.style.left = `${x}px`;
    this.tooltip.style.top = `${y}px`;
  }

  hideTooltip() {
    this.tooltip.classList.remove("visible");
  }

  renderActiveFilterChips() {
    const bar = document.getElementById("activeFiltersBar");
    const chips = [];
    const monthNames = ["", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

    if (this.filters.subCategory !== "ALL") {
      chips.push({ key: "subCategory", label: `Sub-Category: ${this.filters.subCategory}` });
    }
    if (this.filters.month !== "ALL") {
      chips.push({ key: "month", label: `Month: ${monthNames[this.filters.month]}` });
    }
    if (this.filters.region !== "ALL") {
      chips.push({ key: "region", label: `Region: ${this.filters.region}` });
    }

    if (chips.length === 0) {
      bar.classList.remove("visible");
      bar.innerHTML = "";
      return;
    }

    bar.classList.add("visible");
    bar.innerHTML = `<span style="font-size:10.5px;font-weight:600;color:var(--text-muted)">Active Cross-Filters:</span>` +
      chips.map(c => `<span class="filter-chip">${escapeHtml(c.label)} <button data-clear-key="${escapeHtml(c.key)}" title="Remove">&times;</button></span>`).join("");

    bar.querySelectorAll("button[data-clear-key]").forEach(btn => {
      btn.addEventListener("click", () => {
        const k = btn.dataset.clearKey;
        this.filters[k] = "ALL";
        if (k === "region") document.getElementById("filterRegion").value = "ALL";
        this.scheduleRender();
      });
    });
  }

  render() {
    if (!this.adapter.isTableauLive || this.adapter.rawRecords.length === 0) return;

    const filtered = this.adapter.getFilteredRecords(this.filters);
    const kpiData = AnalyticsEngine.computeKPIs(filtered, this.adapter.rawRecords, this.filters);
    const regional = AnalyticsEngine.groupByRegion(filtered);
    const subCats = AnalyticsEngine.groupBySubCategory(filtered);
    const heatmap = AnalyticsEngine.buildHeatmap(filtered);
    const products = AnalyticsEngine.groupByProduct(filtered);

    this.renderActiveFilterChips();
    this.renderKPIs(kpiData);
    this.renderTrendChart(kpiData.monthlySeries);
    this.renderRegions(regional);
    this.renderHeatmap(heatmap);
    this.renderSubCategories(subCats);
    this.renderProductTable(products);
  }

  renderKPIs({ current, prior, monthlySeries }) {
    const setDelta = (elId, currVal, prevVal, isPctPoints = false) => {
      const el = document.getElementById(elId);
      if (!prevVal && prevVal !== 0) {
        el.className = "kpi-delta neutral";
        el.textContent = `${monthlySeries.length} active months`;
        return;
      }
      if (isPctPoints) {
        const diffPts = (currVal - prevVal) * 100;
        el.className = `kpi-delta ${diffPts >= 0 ? "up" : "down"}`;
        el.textContent = `${diffPts >= 0 ? "+" : ""}${diffPts.toFixed(1)} pts YoY`;
      } else {
        const pct = prevVal !== 0 ? ((currVal - prevVal) / Math.abs(prevVal)) * 100 : 0;
        el.className = `kpi-delta ${pct >= 0 ? "up" : "down"}`;
        el.textContent = `${pct >= 0 ? "+" : ""}${pct.toFixed(1)}% YoY`;
      }
    };

    document.getElementById("kpiSales").textContent = this.fmtCurrency(current.sales);
    document.getElementById("kpiProfit").textContent = this.fmtCurrency(current.profit);
    document.getElementById("kpiMargin").textContent = this.fmtPct(current.margin);
    document.getElementById("kpiOrders").textContent = current.orders.toLocaleString();

    setDelta("kpiSalesDelta", current.sales, prior?.sales);
    setDelta("kpiProfitDelta", current.profit, prior?.profit);
    setDelta("kpiMarginDelta", current.margin, prior?.margin, true);
    setDelta("kpiOrdersDelta", current.orders, prior?.orders);

    this.drawSparkline("sparkSales", monthlySeries, "sales", "Total Sales", "#2563eb", v => this.fmtFullCurrency(v));
    this.drawSparkline("sparkProfit", monthlySeries, "profit", "Total Profit", "#0d9488", v => this.fmtFullCurrency(v));
    this.drawSparkline("sparkMargin", monthlySeries, "margin", "Profit Margin", "#7c3aed", v => this.fmtPct(v));
    this.drawSparkline("sparkOrders", monthlySeries, "orders", "Distinct Orders", "#0284c7", v => v.toLocaleString());
  }

  drawSparkline(containerId, series, fieldKey, metricLabel, color, formatter) {
    const el = document.getElementById(containerId);
    if (!el) return;

    if (!series || series.length === 0) {
      el.innerHTML = "";
      return;
    }

    const w = 118;
    const h = 44;
    const padX = 6;
    const padY = 6;
    const values = series.map(d => d[fieldKey]);
    const min = Math.min(...values);
    const max = Math.max(...values);
    const span = max - min || 1;
    const monthNames = ["", "January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

    const coords = series.map((d, i) => {
      const x = series.length === 1
        ? w / 2
        : padX + (i / (series.length - 1)) * (w - padX * 2);
      const y = series.length === 1
        ? h / 2
        : h - padY - ((d[fieldKey] - min) / span) * (h - padY * 2);
      return { x, y, item: d };
    });

    const ptsStr = coords.map(c => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ");
    const areaPts = coords.length > 1
      ? `${padX},${h - padY} ${ptsStr} ${w - padX},${h - padY}`
      : "";

    const sliceHalf = coords.length > 1 ? ((w - padX * 2) / (coords.length - 1)) / 2 : w / 2;

    const hitZonesSvg = coords.map((c, idx) => {
      const rx = Math.max(0, c.x - sliceHalf);
      const rw = Math.min(w - rx, sliceHalf * 2);
      return `<rect class="spark-hit" data-sidx="${idx}" x="${rx.toFixed(1)}" y="0" width="${rw.toFixed(1)}" height="${h}" fill="transparent" style="cursor:crosshair" />`;
    }).join("");

    el.innerHTML = `
      <svg viewBox="0 0 ${w} ${h}" width="100%" height="100%" style="overflow:visible">
        ${areaPts ? `<polygon points="${areaPts}" fill="${color}" fill-opacity="0.12"></polygon>` : ""}
        ${coords.length > 1 ? `<polyline points="${ptsStr}" fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"></polyline>` : ""}
        ${coords.length === 1 ? `<circle cx="${coords[0].x}" cy="${coords[0].y}" r="3" fill="${color}"></circle>` : ""}
        <line class="spark-guide" x1="0" y1="${padY}" x2="0" y2="${h - padY}" stroke="${color}" stroke-opacity="0.35" stroke-width="1" stroke-dasharray="2,2" visibility="hidden"/>
        <circle class="spark-halo" cx="0" cy="0" r="5.5" fill="${color}" fill-opacity="0.22" visibility="hidden"/>
        <circle class="spark-marker" cx="0" cy="0" r="3.2" fill="${color}" stroke="#ffffff" stroke-width="1.4" visibility="hidden"/>
        ${hitZonesSvg}
      </svg>
    `;

    const guide = el.querySelector(".spark-guide");
    const halo = el.querySelector(".spark-halo");
    const marker = el.querySelector(".spark-marker");

    el.querySelectorAll(".spark-hit").forEach(hit => {
      hit.addEventListener("mousemove", evt => {
        const idx = Number(hit.dataset.sidx);
        const c = coords[idx];
        const d = c.item;

        guide.setAttribute("x1", c.x.toFixed(1));
        guide.setAttribute("x2", c.x.toFixed(1));
        guide.setAttribute("visibility", "visible");

        halo.setAttribute("cx", c.x.toFixed(1));
        halo.setAttribute("cy", c.y.toFixed(1));
        halo.setAttribute("visibility", "visible");

        marker.setAttribute("cx", c.x.toFixed(1));
        marker.setAttribute("cy", c.y.toFixed(1));
        marker.setAttribute("visibility", "visible");

        this.showTooltip(evt, `${monthNames[d.month]} ${d.year}`, [
          { label: metricLabel, value: formatter(d[fieldKey]) }
        ]);
      });

      hit.addEventListener("mouseleave", () => {
        guide.setAttribute("visibility", "hidden");
        halo.setAttribute("visibility", "hidden");
        marker.setAttribute("visibility", "hidden");
        this.hideTooltip();
      });
    });
  }

  /**
   * Renders Monthly Sales & Profit Trajectory sized precisely to its container's actual
   * pixel rect so both negative profit troughs and the bottom date axis remain 100% visible.
   */
  renderTrendChart(series) {
    const container = document.getElementById("trendChart");
    if (!series.length) {
      container.innerHTML = `<div style="padding:20px;text-align:center;color:var(--text-muted)">No data matches current filters.</div>`;
      return;
    }

    const rect = container.getBoundingClientRect();
    const w = Math.max(Math.floor(rect.width), 340);
    const h = Math.max(Math.floor(rect.height), 130);
    const margin = { top: 10, right: 14, bottom: 24, left: 50 };
    const plotW = Math.max(120, w - margin.left - margin.right);
    const plotH = Math.max(60, h - margin.top - margin.bottom);

    const maxSales = Math.max(...series.map(d => d.sales), 100);
    const maxProfit = Math.max(...series.map(d => d.profit), 10);
    const minProfit = Math.min(...series.map(d => d.profit), 0);
    const yMax = Math.max(maxSales, maxProfit) * 1.08;
    const yMin = minProfit < 0 ? minProfit * 1.25 : 0;
    const ySpan = yMax - yMin || 1;

    const yScale = (val) => margin.top + plotH - ((val - yMin) / ySpan) * plotH;
    const zeroY = yScale(0);
    const stepX = plotW / series.length;
    const barW = Math.max(3, Math.min(20, stepX * 0.56));

    const monthShort = ["", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

    let gridSvg = "";
    const ticks = 4;
    for (let i = 0; i <= ticks; i++) {
      const val = yMin + (ySpan * i) / ticks;
      const y = yScale(val);
      gridSvg += `
        <line x1="${margin.left}" y1="${y.toFixed(1)}" x2="${w - margin.right}" y2="${y.toFixed(1)}" stroke="#e2e8f0" stroke-dasharray="3,3"/>
        <text x="${margin.left - 6}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" fill="#64748b" font-size="9.5">${this.fmtCurrency(val)}</text>
      `;
    }

    let barsSvg = "";
    const profitPts = [];
    let dotsSvg = "";
    let xLabelsSvg = "";
    const maxLabels = Math.max(4, Math.floor(plotW / 54));
    const labelEvery = Math.max(1, Math.ceil(series.length / maxLabels));

    series.forEach((d, idx) => {
      const cx = margin.left + stepX * idx + stepX / 2;
      const barTop = yScale(d.sales);
      const barHeight = Math.max(1, zeroY - barTop);

      barsSvg += `<rect class="trend-bar" data-idx="${idx}" x="${(cx - barW / 2).toFixed(1)}" y="${barTop.toFixed(1)}" width="${barW.toFixed(1)}" height="${barHeight.toFixed(1)}" rx="1.5" fill="#93c5fd" />`;

      const py = yScale(d.profit);
      profitPts.push(`${cx.toFixed(1)},${py.toFixed(1)}`);
      const dotColor = d.profit >= 0 ? "#0d9488" : "#e11d48";
      dotsSvg += `<circle class="trend-dot" data-idx="${idx}" cx="${cx.toFixed(1)}" cy="${py.toFixed(1)}" r="2.9" fill="${dotColor}" stroke="#fff" stroke-width="1.2" style="cursor:pointer"/>`;

      if (idx % labelEvery === 0) {
        const lbl = `${monthShort[d.month]} '${String(d.year).slice(-2)}`;
        xLabelsSvg += `<text x="${cx.toFixed(1)}" y="${h - 6}" text-anchor="middle" fill="#475569" font-size="9.5" font-weight="500">${lbl}</text>`;
      }
    });

    container.innerHTML = `
      <svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" preserveAspectRatio="none">
        ${gridSvg}
        <line x1="${margin.left}" y1="${zeroY.toFixed(1)}" x2="${w - margin.right}" y2="${zeroY.toFixed(1)}" stroke="#94a3b8" stroke-width="1"/>
        ${barsSvg}
        <polyline points="${profitPts.join(" ")}" fill="none" stroke="#0f766e" stroke-width="1.9" stroke-linejoin="round"/>
        ${dotsSvg}
        ${xLabelsSvg}
      </svg>
    `;

    container.querySelectorAll("[data-idx]").forEach(el => {
      el.addEventListener("mousemove", evt => {
        const d = series[Number(el.dataset.idx)];
        this.showTooltip(evt, `${monthShort[d.month]} ${d.year}`, [
          { label: "Sales", value: this.fmtFullCurrency(d.sales) },
          { label: "Profit", value: this.fmtFullCurrency(d.profit) },
          { label: "Profit Margin", value: this.fmtPct(d.margin) },
          { label: "Distinct Orders", value: d.orders.toLocaleString() }
        ]);
      });
      el.addEventListener("mouseleave", () => this.hideTooltip());
    });
  }

  renderRegions(regional) {
    const grid = document.getElementById("regionGrid");
    const maxSales = Math.max(...regional.map(r => r.sales), 1);

    grid.innerHTML = regional.map(r => {
      const pctWidth = Math.round((r.sales / maxSales) * 100);
      const badgeClass = r.margin >= 0.14 ? "good" : r.margin >= 0.06 ? "warn" : "bad";
      const isSelected = this.filters.region === r.region;
      return `
        <div class="region-card ${isSelected ? "selected" : ""}" data-region="${escapeHtml(r.region)}">
          <div class="region-card-top">
            <span class="region-name">${escapeHtml(r.region)}</span>
            <span class="margin-badge ${badgeClass}">${this.fmtPct(r.margin)} Margin</span>
          </div>
          <div class="region-metrics">
            <span>Sales: <strong>${this.fmtCurrency(r.sales)}</strong></span>
            <span>Profit: <strong style="color:${r.profit >= 0 ? "var(--profit-pos)" : "var(--profit-neg)"}">${this.fmtCurrency(r.profit)}</strong></span>
          </div>
          <div class="region-bar-track">
            <div class="region-bar-fill" style="width:${pctWidth}%"></div>
          </div>
        </div>
      `;
    }).join("");

    grid.querySelectorAll(".region-card").forEach(card => {
      card.addEventListener("click", () => {
        const reg = card.dataset.region;
        this.filters.region = this.filters.region === reg ? "ALL" : reg;
        document.getElementById("filterRegion").value = this.filters.region;
        this.scheduleRender();
      });
    });
  }

  renderHeatmap({ years, matrix }) {
    const wrap = document.getElementById("heatmapContainer");
    if (!years.length) {
      wrap.innerHTML = `<div style="padding:12px;text-align:center;color:var(--text-muted)">No monthly records available.</div>`;
      return;
    }

    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const allVals = [];
    for (const y of years) {
      for (let m = 1; m <= 12; m++) {
        allVals.push(matrix[y][m][this.heatmapMetric]);
      }
    }
    const maxVal = Math.max(...allVals, 0.01);
    const minVal = Math.min(...allVals, 0);

    const cellStyle = (val) => {
      if (this.heatmapMetric === "sales") {
        const ratio = Math.max(0.08, Math.min(1, val / maxVal));
        const bg = `rgba(37, 99, 235, ${ratio * 0.85})`;
        const fg = ratio > 0.5 ? "#ffffff" : "#0f172a";
        return `background:${bg};color:${fg};`;
      } else {
        if (val < 0) {
          const ratio = Math.min(1, Math.abs(val) / (Math.abs(minVal) || 1));
          return `background:rgba(225, 29, 72, ${0.18 + ratio * 0.65});color:${ratio > 0.45 ? "#fff" : "#881337"};`;
        }
        const ratio = Math.min(1, val / (maxVal || 1));
        return `background:rgba(13, 148, 136, ${0.12 + ratio * 0.75});color:${ratio > 0.5 ? "#fff" : "#115e59"};`;
      }
    };

    let html = `<table class="heatmap-table"><thead><tr><th class="row-hdr">Year</th>` +
      months.map(m => `<th>${m}</th>`).join("") + `</tr></thead><tbody>`;

    for (const y of years) {
      html += `<tr><th class="row-hdr">${escapeHtml(y)}</th>`;
      for (let m = 1; m <= 12; m++) {
        const c = matrix[y][m];
        const v = c[this.heatmapMetric];
        const disp = this.heatmapMetric === "margin" ? this.fmtPct(v) : this.fmtCurrency(v);
        const sel = Number(this.filters.month) === m ? "selected" : "";
        html += `<td class="hm-cell ${sel}" data-yr="${y}" data-mo="${m}" style="${cellStyle(v)}">${disp}</td>`;
      }
      html += `</tr>`;
    }
    html += `</tbody></table>`;
    wrap.innerHTML = html;

    wrap.querySelectorAll(".hm-cell").forEach(cell => {
      cell.addEventListener("mousemove", evt => {
        const y = Number(cell.dataset.yr);
        const m = Number(cell.dataset.mo);
        const c = matrix[y][m];
        this.showTooltip(evt, `${months[m - 1]} ${y}`, [
          { label: "Sales", value: this.fmtFullCurrency(c.sales) },
          { label: "Profit", value: this.fmtFullCurrency(c.profit) },
          { label: "Profit Margin", value: this.fmtPct(c.margin) }
        ]);
      });
      cell.addEventListener("mouseleave", () => this.hideTooltip());
      cell.addEventListener("click", () => {
        const m = Number(cell.dataset.mo);
        this.filters.month = Number(this.filters.month) === m ? "ALL" : m;
        this.scheduleRender();
      });
    });
  }

  /**
   * Renders diverging Sub-Category Profitability horizontal bars sized to actual container rect,
   * with a dedicated negative-value gutter so negative labels never overlap category text.
   */
  renderSubCategories(subCats) {
    const container = document.getElementById("subCatChart");
    if (!subCats.length) {
      container.innerHTML = `<div style="padding:16px;text-align:center;color:var(--text-muted)">No sub-category data.</div>`;
      return;
    }

    const sorted = [...subCats].sort((a, b) => b[this.subCatMetric] - a[this.subCatMetric]);
    const rect = container.getBoundingClientRect();
    const w = Math.max(Math.floor(rect.width), 340);
    const availH = Math.max(Math.floor(rect.height), 205);
    const rowH = Math.max(14, Math.min(20, Math.floor((availH - 6) / sorted.length)));
    const h = sorted.length * rowH + 6;

    const vals = sorted.map(d => d[this.subCatMetric]);
    const maxVal = Math.max(...vals, 0.01);
    const minVal = Math.min(...vals, 0);
    const hasNeg = minVal < 0;

    // Dedicated columns: Category Label (86px) | Vertical Divider | Negative Label Gutter (52px) | Plot Area | Positive Label Gutter (52px)
    const catColWidth = 86;
    const negLabelGutter = hasNeg ? 54 : 8;
    const posLabelGutter = 52;
    const plotLeft = catColWidth + negLabelGutter;
    const plotRight = w - posLabelGutter;
    const plotW = Math.max(70, plotRight - plotLeft);

    const span = maxVal - minVal || 1;
    const zeroX = plotLeft + ((0 - minVal) / span) * plotW;

    let rowsSvg = "";
    sorted.forEach((d, idx) => {
      const y = 3 + idx * rowH;
      const val = d[this.subCatMetric];
      const barEnd = plotLeft + ((val - minVal) / span) * plotW;
      const x = Math.min(zeroX, barEnd);
      const bw = Math.max(2, Math.abs(barEnd - zeroX));
      const isNeg = val < 0;
      const fill = isNeg ? "#e11d48" : "#0d9488";
      const labelStr = this.subCatMetric === "margin" ? this.fmtPct(val) : this.fmtCurrency(val);
      const textX = isNeg ? x - 4 : barEnd + 4;
      const anchor = isNeg ? "end" : "start";
      const labelFill = isNeg ? "#be123c" : "#0f172a";
      const isSelected = this.filters.subCategory === d.subCategory;
      const barH = Math.max(7, rowH - 5);
      const barY = y + (rowH - barH) / 2;
      const textY = y + rowH / 2 + 3.2;

      rowsSvg += `
        <g class="subcat-row" data-sub="${escapeHtml(d.subCategory)}" data-idx="${idx}" style="cursor:pointer">
          <rect x="0" y="${y}" width="${w}" height="${rowH - 1}" fill="${isSelected ? "#eff6ff" : "transparent"}" rx="2"/>
          <text x="${catColWidth - 6}" y="${textY.toFixed(1)}" text-anchor="end" fill="${isSelected ? "#1e3a8a" : "#334155"}" font-weight="${isSelected ? "700" : "500"}" font-size="10">${escapeHtml(d.subCategory)}</text>
          <rect x="${x.toFixed(1)}" y="${barY.toFixed(1)}" width="${bw.toFixed(1)}" height="${barH.toFixed(1)}" rx="2" fill="${fill}" opacity="${isSelected ? "1" : "0.9"}"/>
          <text x="${textX.toFixed(1)}" y="${textY.toFixed(1)}" text-anchor="${anchor}" fill="${labelFill}" font-weight="700" font-size="9.5">${labelStr}</text>
        </g>
      `;
    });

    container.innerHTML = `
      <svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">
        <line x1="${catColWidth}" y1="2" x2="${catColWidth}" y2="${h - 2}" stroke="#f1f5f9" stroke-width="1"/>
        <line x1="${zeroX.toFixed(1)}" y1="2" x2="${zeroX.toFixed(1)}" y2="${h - 2}" stroke="#94a3b8" stroke-width="1"/>
        ${rowsSvg}
      </svg>
    `;

    container.querySelectorAll(".subcat-row").forEach(row => {
      row.addEventListener("mousemove", evt => {
        const d = sorted[Number(row.dataset.idx)];
        this.showTooltip(evt, `${d.subCategory} (${d.category})`, [
          { label: "Sales", value: this.fmtFullCurrency(d.sales) },
          { label: "Profit", value: this.fmtFullCurrency(d.profit) },
          { label: "Profit Margin", value: this.fmtPct(d.margin) }
        ]);
      });
      row.addEventListener("mouseleave", () => this.hideTooltip());
      row.addEventListener("click", () => {
        const sub = row.dataset.sub;
        this.filters.subCategory = this.filters.subCategory === sub ? "ALL" : sub;
        this.scheduleRender();
      });
    });
  }

  renderProductTable(products) {
    let rows = products;
    if (this.productTab === "BLEEDERS") rows = rows.filter(r => r.status === "bleeder");
    else if (this.productTab === "DRIVERS") rows = rows.filter(r => r.status === "driver");

    if (this.productSearch) {
      rows = rows.filter(r =>
        r.productName.toLowerCase().includes(this.productSearch) ||
        r.subCategory.toLowerCase().includes(this.productSearch)
      );
    }

    rows.sort((a, b) => {
      const vA = a[this.sortCol];
      const vB = b[this.sortCol];
      if (typeof vA === "string") return this.sortDir === "asc" ? vA.localeCompare(vB) : vB.localeCompare(vA);
      return this.sortDir === "asc" ? vA - vB : vB - vA;
    });

    const displayed = rows.slice(0, 75);
    this.currentProducts = displayed;

    const tbody = document.getElementById("productTableBody");
    if (!displayed.length) {
      tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;padding:16px;color:var(--text-muted)">No products match the selected investigation criteria.</td></tr>`;
      return;
    }

    const badgeMap = {
      bleeder: `<span class="status-tag bleeder">Bleeder</span>`,
      driver: `<span class="status-tag driver">Driver</span>`,
      steady: `<span class="status-tag steady">Core</span>`
    };

    tbody.innerHTML = displayed.map((r, idx) => `
      <tr class="prod-row" data-pidx="${idx}">
        <td><div class="sku-name">${escapeHtml(r.productName)}</div></td>
        <td>${escapeHtml(r.subCategory)}</td>
        <td class="num">${this.fmtFullCurrency(r.sales)}</td>
        <td class="num" style="font-weight:700;color:${r.profit >= 0 ? "var(--profit-pos)" : "var(--profit-neg)"}">${this.fmtFullCurrency(r.profit)}</td>
        <td class="num">${this.fmtPct(r.margin)}</td>
        <td>${badgeMap[r.status]}</td>
      </tr>
    `).join("");

    tbody.querySelectorAll(".prod-row").forEach(tr => {
      tr.addEventListener("mousemove", evt => {
        const item = this.currentProducts[Number(tr.dataset.pidx)];
        if (!item) return;
        this.showTooltip(evt, item.productName, [
          { label: "Category / Sub", value: `${item.category} > ${item.subCategory}` },
          { label: "Total Sales", value: this.fmtFullCurrency(item.sales) },
          { label: "Total Profit", value: this.fmtFullCurrency(item.profit) },
          { label: "Profit Margin", value: this.fmtPct(item.margin) },
          { label: "Distinct Orders", value: item.orders.toLocaleString() }
        ]);
      });
      tr.addEventListener("mouseleave", () => this.hideTooltip());
    });
  }
}

window.addEventListener("DOMContentLoaded", () => {
  const app = new DashboardController();
  app.init();
});
