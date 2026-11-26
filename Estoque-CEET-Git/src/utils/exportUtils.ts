/**
 * Sistema de Estoque de Enfermagem CEET
 * Utilitários de Exportação de Dados e Relatórios (Excel, CSV, Print/PDF) - RN-037 / RF-010 / Cap 11
 */

import * as XLSX from "xlsx";

export function exportToExcel<T extends Record<string, any>>(
  data: T[],
  fileName: string,
  sheetName = "Relatório CEET",
  metadata: { period?: string } = {},
): void {
  if (!data || !data.length) {
    alert("Não há dados para exportar.");
    return;
  }
  const worksheet = XLSX.utils.json_to_sheet(data);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, sheetName.slice(0, 31));
  XLSX.utils.book_append_sheet(
    workbook,
    XLSX.utils.json_to_sheet([
      {
        Instituição: "CEET Giuseppe Altoé",
        Responsável:
          localStorage.getItem("ceet_active_user_name") ||
          "Usuário autenticado",
        Emissão: new Date().toLocaleString("pt-BR"),
        Período: metadata.period || "Posição atual",
      },
    ]),
    "Emissão",
  );
  XLSX.writeFile(
    workbook,
    `${fileName}_${new Date().toISOString().slice(0, 10)}.xlsx`,
  );
}

export function exportToCSV<T extends Record<string, any>>(
  data: T[],
  fileName: string,
): void {
  if (!data || !data.length) {
    alert("Não há dados para exportar.");
    return;
  }
  const worksheet = XLSX.utils.json_to_sheet(data);
  const csv = XLSX.utils.sheet_to_csv(worksheet);
  const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
  const link = document.createElement("a");
  const url = URL.createObjectURL(blob);
  link.setAttribute("href", url);
  link.setAttribute(
    "download",
    `${fileName}_${new Date().toISOString().slice(0, 10)}.csv`,
  );
  link.style.visibility = "hidden";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

export function exportToPrint(
  title: string,
  tableHtml: string,
  existingWindow?: Window,
): void {
  const printWindow =
    existingWindow || window.open("", "_blank", "width=900,height=600");
  if (!printWindow) {
    alert("O navegador bloqueou a abertura da janela de impressão.");
    return;
  }

  const html = `
    <!DOCTYPE html>
    <html lang="pt-BR">
    <head>
      <meta charset="UTF-8">
      <title>${escapeHtml(title)} - CEET</title>
      <style>
        body { font-family: 'Inter', Arial, sans-serif; padding: 24px; color: #1e293b; }
        .header { border-bottom: 2px solid #3b82f6; padding-bottom: 12px; margin-bottom: 20px; }
        .header h1 { margin: 0; font-size: 20px; color: #1e3a8a; }
        .header p { margin: 4px 0 0; font-size: 13px; color: #64748b; }
        table { width: 100%; border-collapse: collapse; margin-top: 16px; font-size: 13px; }
        th, td { border: 1px solid #cbd5e1; padding: 8px 10px; text-align: left; }
        th { background-color: #f1f5f9; font-weight: 600; color: #334155; }
        tr:nth-child(even) { background-color: #f8fafc; }
        .footer { margin-top: 24px; font-size: 11px; color: #94a3b8; text-align: center; border-top: 1px solid #e2e8f0; padding-top: 12px; }
      </style>
    </head>
    <body>
      <div class="header">
        <h1>Centro Estadual de Educação Técnica Giuseppe Altoé (CEET)</h1>
        <p><strong>${escapeHtml(title)}</strong> &bull; Gerado em ${new Date().toLocaleString("pt-BR")}</p>
      </div>
      ${cleanPrintHtml(tableHtml)}
      <div class="footer">
        ${escapeHtml(localStorage.getItem("ceet_active_user_name") || "Usuário autenticado")} &bull; Sistema de Estoque CEET &bull; Todos os direitos reservados.
      </div>
      <script>
        window.onload = () => { window.print(); };
      </script>
    </body>
    </html>
  `;

  printWindow.document.open();
  printWindow.document.write(html);
  printWindow.document.close();
}

export function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
}
export function htmlTable(rows: Record<string, any>[]): string {
  const headers = Object.keys(rows[0] || {});
  return (
    "<table><thead><tr>" +
    headers.map((h) => "<th>" + escapeHtml(h) + "</th>").join("") +
    "</tr></thead><tbody>" +
    rows
      .map(
        (r) =>
          "<tr>" +
          headers.map((h) => "<td>" + escapeHtml(r[h]) + "</td>").join("") +
          "</tr>",
      )
      .join("") +
    "</tbody></table>"
  );
}
function cleanPrintHtml(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  for (const node of Array.from(doc.body.querySelectorAll("*"))) {
    if (
      ![
        "TABLE",
        "THEAD",
        "TBODY",
        "TR",
        "TH",
        "TD",
        "DIV",
        "P",
        "H1",
        "H2",
        "H3",
        "H4",
        "STRONG",
        "SPAN",
        "BR",
        "B",
        "I",
        "IMG",
      ].includes(node.tagName)
    ) {
      node.remove();
      continue;
    }
    for (const attr of Array.from(node.attributes))
      if (
        !["style", "colspan", "rowspan", "src", "alt"].includes(attr.name) ||
        (attr.name === "src" &&
          !/^(data:image\/(png|jpeg|webp);base64,|blob:)/.test(attr.value))
      )
        node.removeAttribute(attr.name);
  }
  return doc.body.innerHTML;
}
