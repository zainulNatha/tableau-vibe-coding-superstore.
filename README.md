# Tableau vibe coding – Superstore V3

A learning experiment using Gemini to generate an interactive sales and profitability dashboard, hosted locally and connected to Tableau via a custom Viz Extension. Demonstrated in Tableau Desktop 2025.3. This is not a native multi-worksheet Tableau dashboard or a production-ready extension.

## Getting started

1. Download the repository (Code > Download ZIP) and extract it. You need Tableau Desktop 2025.3, Python 3 and Sample Superstore. The workbook/data are not included. Local extensions must be permitted, and the external Tableau API script must be reachable.
2. Open a terminal in the extracted folder (the folder containing `index.html`). On Windows you can open the folder in File Explorer, type `cmd` into the address bar and press Enter.
3. Run:

   ```sh
   python -m http.server 8767 --bind 127.0.0.1
   ```

   Keep this terminal open. The manifest points to `http://localhost:8767/index.html`. The server is only serving the application files; it does not calculate the metrics or query the data.
4. Open Sample Superstore in Tableau Desktop and create a worksheet. On the Marks card, open the mark type menu > Add Extension > Access Local Extensions. Select `superstore-viz-extension.trex`. Review any extension permissions before accepting.
5. Add the fields to the extension's Marks card encodings:

   | Encoding | Fields |
   | --- | --- |
   | Order Date | Order Date (exact date, to retain monthly detail) |
   | Dimensions | Order ID, Region, Category, Sub-Category, Product Name |
   | Measures | Sales, Profit (SUM) |

   If necessary, use Field Mapping in the application to match the worksheet column names. Ensure the worksheet grain retains order ID and the required date/product detail for the calculations.
6. Try the filters, KPI tooltips, regional cards and product table. Use Ctrl+C in the terminal to stop the local server when finished.

## How it works

- `index.html`: application structure and controls.
- `styles.css`: layout and responsive styling.
- `app.js`: calculations, charts and in-app interactions.
- `data-adapter.js`: initializes the Extensions API and reads worksheet summary data using `getSummaryDataReaderAsync()`.
- `superstore-viz-extension.trex`: manifest specifying the local application URL and field encodings.

## Notes

- This version requires Tableau worksheet data; opening the HTML in a normal browser is not a substitute for loading the extension in Tableau.
- Cross-filtering within the app is implemented in JavaScript, not as native Tableau dashboard actions.
- `index.html` loads the Tableau Extensions API JavaScript from jsDelivr (the Tableau extensions-api GitHub main branch); an internet connection and organisational approval may be needed. No external library is bundled.
- If an adapter error mentions port 8766, that is a leftover V2 message. V3 uses 8767.
- The source files are the original V3 files. Calculation accuracy, security and all target viewport sizes have not been independently validated. Review before using with real business data. No reuse licence is specified; confirm permission before redistribution.

Official resources: [Get started with Viz Extensions](https://tableau.github.io/extensions-api/docs/vizext/trex_viz_getstarted/) and [Create a Viz Extension](https://tableau.github.io/extensions-api/docs/vizext/trex_viz_create/).
