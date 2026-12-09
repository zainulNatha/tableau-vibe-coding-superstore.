/**
 * SuperstoreDataAdapter
 * Connects strictly to Tableau Desktop 2025.3 via the official Tableau Extensions API.
 * Never silently substitutes fictional data if the Tableau connection fails or required fields are unmapped.
 */
class SuperstoreDataAdapter {
  constructor() {
    this.isTableauLive = false;
    this.worksheet = null;
    this.rawRecords = [];
    this.availableColumns = [];
    this.fieldMap = {
      orderDate: "",
      orderId: "",
      region: "",
      category: "",
      subCategory: "",
      productName: "",
      sales: "",
      profit: ""
    };
    this.onDataUpdatedCallback = null;
    this.onErrorCallback = null;
  }

  async initialize(onDataUpdated, onError) {
    this.onDataUpdatedCallback = onDataUpdated;
    this.onErrorCallback = onError;

    if (!window.tableau || !window.tableau.extensions) {
      const msg = "Tableau Extensions API library (tableau.extensions) failed to load or this page was opened outside Tableau Desktop.";
      if (this.onErrorCallback) {
        this.onErrorCallback({
          title: "Tableau Extensions API Unavailable",
          message: msg,
          details: [
            "Ensure you open this extension inside Tableau Desktop 2025.3 via Marks Card -> Mark Type -> Add Extension -> Access Local Extensions.",
            "Verify that tableau.extensions.1.latest.min.js is accessible (either via CDN or placed locally in the extension directory)."
          ]
        });
      }
      return { ok: false, error: msg };
    }

    try {
      await window.tableau.extensions.initializeAsync({
        configure: () => this.openConfigureDialog()
      });

      const content = window.tableau.extensions.worksheetContent;
      if (!content || !content.worksheet) {
        throw new Error("worksheetContent.worksheet is undefined. Verify that the .trex manifest uses <worksheet-extension>.");
      }

      this.worksheet = content.worksheet;
      this.isTableauLive = true;

      // Restore persisted field mappings if saved previously in workbook settings
      const savedMap = window.tableau.extensions.settings.get("superstoreFieldMap");
      if (savedMap) {
        try {
          this.fieldMap = { ...this.fieldMap, ...JSON.parse(savedMap) };
        } catch (parseErr) {
          console.warn("Could not parse saved field mapping:", parseErr);
        }
      }

      // Refresh automatically when encodings, filters, or underlying data change
      this.worksheet.addEventListener(
        window.tableau.TableauEventType.SummaryDataChanged,
        async () => {
          try {
            await this.loadFromTableauWorksheet();
            this.isTableauLive = true;
            if (this.onDataUpdatedCallback) this.onDataUpdatedCallback();
          } catch (refreshErr) {
            if (this.onErrorCallback) {
              this.onErrorCallback({
                title: "Error Refreshing Worksheet Data",
                message: refreshErr.message || String(refreshErr),
                details: ["Check the Marks card encodings and Field Mapping configuration."]
              });
            }
          }
        }
      );

      await this.loadFromTableauWorksheet();
      return { ok: true, count: this.rawRecords.length };
    } catch (err) {
      this.isTableauLive = false;
      const errMsg = err && err.message ? err.message : String(err);
      if (this.onErrorCallback) {
        this.onErrorCallback({
          title: "Tableau Viz Extension Connection Failed",
          message: errMsg,
          details: [
            "Confirm Tableau Desktop 2025.3 is hosting this Viz Extension on a worksheet.",
            "Verify your .trex manifest uses <worksheet-extension> and that http://localhost:8766 is running."
          ]
        });
      }
      return { ok: false, error: errMsg };
    }
  }

  /**
   * Reads summary data from the active Tableau Viz Extension worksheet using
   * getSummaryDataReaderAsync() and inspects encoding assignments via getVisualSpecificationAsync().
   */
  async loadFromTableauWorksheet() {
    if (!this.worksheet) {
      throw new Error("No active Tableau worksheet reference.");
    }

    // Inspect visual specification encodings to assist automatic field resolution
    let encodingHints = {};
    if (typeof this.worksheet.getVisualSpecificationAsync === "function") {
      try {
        const visualSpec = await this.worksheet.getVisualSpecificationAsync();
        const activeSpec = visualSpec && visualSpec.marksSpecifications
          ? visualSpec.marksSpecifications[visualSpec.activeMarksSpecificationIndex || 0]
          : null;
        if (activeSpec && Array.isArray(activeSpec.encodings)) {
          for (const enc of activeSpec.encodings) {
            if (enc.field && enc.field.name) {
              (encodingHints[enc.id] ||= []).push(enc.field.name);
            }
          }
        }
      } catch (specErr) {
        console.warn("Visual specification inspection skipped:", specErr);
      }
    }

    const dataTableReader = await this.worksheet.getSummaryDataReaderAsync();
    const records = [];
    let colDefs = [];

    try {
      for (let pageIndex = 0; pageIndex < dataTableReader.pageCount; pageIndex++) {
        const page = await dataTableReader.getPageAsync(pageIndex);
        if (pageIndex === 0) {
          colDefs = page.columns;
          this.availableColumns = colDefs.map(c => c.fieldName);

          if (colDefs.length === 0) {
            throw new Error("The worksheet has no fields placed on the Viz Extension Marks card shelves.");
          }

          this.autoDetectFieldMappings(colDefs, encodingHints);
          this.validateRequiredMappings(colDefs);
        }

        const idx = this.resolveColumnIndices(colDefs);

        for (const row of page.data) {
          const rawDateCell = row[idx.orderDate];
          const parsedDate = this.parseTableauDate(rawDateCell);
          if (!parsedDate) continue;

          const orderIdCell = row[idx.orderId];
          const orderIdVal = orderIdCell && orderIdCell.value !== null && orderIdCell.value !== undefined
            ? String(orderIdCell.formattedValue || orderIdCell.value).trim()
            : "";
          if (!orderIdVal) continue;

          const salesVal = Number(row[idx.sales]?.value) || 0;
          const profitVal = Number(row[idx.profit]?.value) || 0;

          records.push({
            orderId: orderIdVal,
            orderDate: parsedDate.iso,
            year: parsedDate.year,
            month: parsedDate.month,
            quarter: `Q${Math.floor((parsedDate.month - 1) / 3) + 1}`,
            region: idx.region >= 0 ? String(row[idx.region].formattedValue || row[idx.region].value) : "All Regions",
            category: idx.category >= 0 ? String(row[idx.category].formattedValue || row[idx.category].value) : "All Categories",
            subCategory: idx.subCategory >= 0 ? String(row[idx.subCategory].formattedValue || row[idx.subCategory].value) : "All Sub-Categories",
            productName: idx.productName >= 0 ? String(row[idx.productName].formattedValue || row[idx.productName].value) : "All Products",
            sales: salesVal,
            profit: profitVal
          });
        }
      }
    } finally {
      await dataTableReader.releaseAsync();
    }

    if (records.length === 0) {
      throw new Error(
        "0 valid rows were parsed from the worksheet. Ensure Order Date is set to Exact Date (or Month/Day/Year) and Order ID, Sales, and Profit are placed on the Marks card."
      );
    }

    this.rawRecords = records;
  }

  /**
   * Resolves Tableau summary column headers (e.g., "SUM(Sales)", "DAY(Order Date)", "Order ID")
   * to our canonical Superstore schema.
   */
  autoDetectFieldMappings(colDefs, encodingHints) {
    const colNames = colDefs.map(c => c.fieldName);

    const findMatch = (keywords, currentVal, hintEncodingId) => {
      if (currentVal && colNames.includes(currentVal)) return currentVal;

      // Check encoding hints first if available
      if (hintEncodingId && Array.isArray(encodingHints[hintEncodingId])) {
        for (const hintedField of encodingHints[hintEncodingId]) {
          const matchedCol = colNames.find(cn => cn.toLowerCase().includes(hintedField.toLowerCase()));
          if (matchedCol && keywords.some(kw => matchedCol.toLowerCase().includes(kw))) {
            return matchedCol;
          }
        }
      }

      // Exact or wrapped match (e.g. "SUM(Sales)" matches "sales", excluding "sub-category" for "category")
      for (const kw of keywords) {
        const hit = colNames.find(cn => {
          const lower = cn.toLowerCase();
          if (kw === "category" && lower.includes("sub")) return false;
          return lower === kw || lower.includes(`(${kw})`) || lower.includes(kw);
        });
        if (hit) return hit;
      }
      return "";
    };

    this.fieldMap.orderDate = findMatch(["order date", "date"], this.fieldMap.orderDate, "date");
    this.fieldMap.orderId = findMatch(["order id", "order_id"], this.fieldMap.orderId, "dimensions");
    this.fieldMap.region = findMatch(["region"], this.fieldMap.region, "dimensions");
    this.fieldMap.category = findMatch(["category"], this.fieldMap.category, "dimensions");
    this.fieldMap.subCategory = findMatch(["sub-category", "subcategory", "sub category"], this.fieldMap.subCategory, "dimensions");
    this.fieldMap.productName = findMatch(["product name", "product"], this.fieldMap.productName, "dimensions");
    this.fieldMap.sales = findMatch(["sales"], this.fieldMap.sales, "measures");
    this.fieldMap.profit = findMatch(["profit"], this.fieldMap.profit, "measures");
  }

  /**
   * Enforces presence of mandatory fields including actual Order ID for accurate COUNTD([Order ID]).
   */
  validateRequiredMappings(colDefs) {
    const colNames = colDefs.map(c => c.fieldName);
    const missing = [];
    if (!this.fieldMap.orderDate || !colNames.includes(this.fieldMap.orderDate)) missing.push("Order Date");
    if (!this.fieldMap.orderId || !colNames.includes(this.fieldMap.orderId)) missing.push("Order ID");
    if (!this.fieldMap.sales || !colNames.includes(this.fieldMap.sales)) missing.push("Sales");
    if (!this.fieldMap.profit || !colNames.includes(this.fieldMap.profit)) missing.push("Profit");

    if (missing.length > 0) {
      throw new Error(
        `Missing mandatory Superstore fields on the Marks card: ${missing.join(", ")}. Available columns: [${colNames.join(", ")}]. Drag these fields onto the Marks card shelves or click 'Field Mapping'.`
      );
    }
  }

  resolveColumnIndices(colDefs) {
    const getIdx = (targetName) => (targetName ? colDefs.findIndex(c => c.fieldName === targetName) : -1);
    return {
      orderDate: getIdx(this.fieldMap.orderDate),
      orderId: getIdx(this.fieldMap.orderId),
      region: getIdx(this.fieldMap.region),
      category: getIdx(this.fieldMap.category),
      subCategory: getIdx(this.fieldMap.subCategory),
      productName: getIdx(this.fieldMap.productName),
      sales: getIdx(this.fieldMap.sales),
      profit: getIdx(this.fieldMap.profit)
    };
  }

  parseTableauDate(cell) {
    if (!cell) return null;
    const raw = cell.value !== null && cell.value !== undefined ? cell.value : cell.formattedValue;
    if (!raw) return null;

    if (raw instanceof Date && !isNaN(raw.getTime())) {
      const year = raw.getUTCFullYear();
      const month = raw.getUTCMonth() + 1;
      const day = String(raw.getUTCDate()).padStart(2, "0");
      return { year, month, iso: `${year}-${String(month).padStart(2, "0")}-${day}` };
    }

    const str = String(raw).trim();
    // Handle ISO YYYY-MM-DD or YYYY/MM/DD
    const isoMatch = str.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
    if (isoMatch) {
      const year = Number(isoMatch[1]);
      const month = Number(isoMatch[2]);
      const day = String(Number(isoMatch[3])).padStart(2, "0");
      return { year, month, iso: `${year}-${String(month).padStart(2, "0")}-${day}` };
    }

    // Fallback native Date parse
    const d = new Date(str);
    if (isNaN(d.getTime())) return null;
    const year = d.getUTCFullYear();
    const month = d.getUTCMonth() + 1;
    const day = String(d.getUTCDate()).padStart(2, "0");
    return { year, month, iso: `${year}-${String(month).padStart(2, "0")}-${day}` };
  }

  async saveFieldMappings(newMap) {
    this.fieldMap = { ...this.fieldMap, ...newMap };
    if (this.worksheet && window.tableau && window.tableau.extensions && window.tableau.extensions.settings) {
      window.tableau.extensions.settings.set("superstoreFieldMap", JSON.stringify(this.fieldMap));
      await window.tableau.extensions.settings.saveAsync();
      try {
        await this.loadFromTableauWorksheet();
        this.isTableauLive = true;
        if (this.onDataUpdatedCallback) this.onDataUpdatedCallback();
      } catch (err) {
        if (this.onErrorCallback) {
          this.onErrorCallback({
            title: "Field Mapping Validation Error",
            message: err.message || String(err),
            details: ["Verify that all mandatory fields (Order Date, Order ID, Sales, Profit) are mapped to valid columns."]
          });
        }
      }
    }
  }

  openConfigureDialog() {
    const modal = document.getElementById("configModal");
    if (modal) modal.classList.add("open");
  }

  getFilteredRecords(filters) {
    return this.rawRecords.filter(r => {
      if (filters.year !== "ALL" && String(r.year) !== String(filters.year)) return false;
      if (filters.quarter !== "ALL" && r.quarter !== filters.quarter) return false;
      if (filters.region !== "ALL" && r.region !== filters.region) return false;
      if (filters.category !== "ALL" && r.category !== filters.category) return false;
      if (filters.subCategory !== "ALL" && r.subCategory !== filters.subCategory) return false;
      if (filters.month !== "ALL" && Number(r.month) !== Number(filters.month)) return false;
      return true;
    });
  }

  getFilterOptions() {
    const years = [...new Set(this.rawRecords.map(r => r.year))].sort((a, b) => b - a);
    const regions = [...new Set(this.rawRecords.map(r => r.region))].sort();
    const categories = [...new Set(this.rawRecords.map(r => r.category))].sort();
    return { years, regions, categories };
  }
}
