// Relatorio do lote de leilao: planilha e PDF com um cartao por item. Modulo puro, sem banco.
import PDFDocument from "pdfkit";
import QRCode from "qrcode";
import XLSX from "xlsx";
import { decodeLaudoPhoto, listLaudoPhotos } from "./public-laudo.js";

export const AUCTION_REPORT_HEADERS = ["ETIQUETA", "SKU", "EAN", "PRODUTO", "LAUDO", "DESCRICAO DO LAUDO", "GRADE", "DATA DO TESTE", "LINK DO LAUDO", "FOTOS"];

function formatDate(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "numeric" }).format(date);
}

export function buildAuctionReportRows(items, { publicUrlFor, diagnosisLabelFor }) {
  return (items || []).map((item) => {
    const diagnosed = item.status === "diagnosticado";
    const photos = listLaudoPhotos(item.diagnosisPhoto).length;
    const label = diagnosed ? String(diagnosisLabelFor?.(item) || item.diagnosisCondition || "") : "";
    return {
      ETIQUETA: item.code || "",
      SKU: item.sku || "",
      EAN: item.ean || "",
      PRODUTO: item.descricao || "",
      LAUDO: diagnosed ? label : "Aguardando teste",
      "DESCRICAO DO LAUDO": diagnosed ? String(item.diagnosis || "") : "",
      GRADE: diagnosed ? String(item.gradeAvaliada || "") : "",
      "DATA DO TESTE": diagnosed ? formatDate(item.diagnosedAt) : "",
      "LINK DO LAUDO": item.publicToken ? publicUrlFor(item.publicToken) : "",
      FOTOS: diagnosed && photos === 0 ? "SEM FOTO" : photos
    };
  });
}

export function buildAuctionReportXlsx(lotName, rows) {
  const sheet = XLSX.utils.json_to_sheet(rows, { header: AUCTION_REPORT_HEADERS });
  sheet["!cols"] = [14, 16, 16, 40, 24, 40, 8, 14, 50, 10].map((wch) => ({ wch }));
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, "Leilao");
  return XLSX.write(book, { type: "buffer", bookType: "xlsx" });
}

// pdfkit so desenha JPEG e PNG; qualquer outra coisa (ou imagem corrompida) fica sem miniatura.
function thumbnailBuffer(item) {
  const first = listLaudoPhotos(item?.diagnosisPhoto)[0];
  const decoded = first ? decodeLaudoPhoto(first) : null;
  if (!decoded?.buffer) return null;
  return ["image/jpeg", "image/png"].includes(decoded.contentType) ? decoded.buffer : null;
}

export async function buildAuctionReportPdf(lotName, rows, items = []) {
  const doc = new PDFDocument({ size: "A4", margin: 36 });
  const chunks = [];
  doc.on("data", (chunk) => chunks.push(chunk));
  const done = new Promise((resolve, reject) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  const left = doc.page.margins.left;
  const width = doc.page.width - left - doc.page.margins.right;
  const cardHeight = 112;
  const gap = 8;
  const today = formatDate(new Date());

  doc.font("Helvetica-Bold").fontSize(15).text(`Relatorio do leilao - ${lotName}`, left, doc.page.margins.top, { width });
  doc.font("Helvetica").fontSize(9).fillColor("#555555").text(`${today} - ${rows.length} item(ns)`, { width });
  doc.fillColor("#000000");
  let y = doc.y + 10;

  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    const item = items[index];
    if (y + cardHeight > doc.page.height - doc.page.margins.bottom) {
      doc.addPage();
      y = doc.page.margins.top;
    }
    doc.save().lineWidth(0.6).strokeColor("#999999").rect(left, y, width, cardHeight).stroke().restore();

    let qrBuffer = null;
    if (row["LINK DO LAUDO"]) qrBuffer = await QRCode.toBuffer(row["LINK DO LAUDO"], { margin: 1, width: 240 });
    if (qrBuffer) doc.image(qrBuffer, left + 6, y + 6, { width: 96, height: 96 });

    const thumb = thumbnailBuffer(item);
    let thumbDrawn = false;
    const thumbSize = 96;
    const thumbX = left + width - thumbSize - 6;
    if (thumb) {
      try {
        doc.image(thumb, thumbX, y + 6, { fit: [thumbSize, thumbSize], align: "center", valign: "center" });
        thumbDrawn = true;
      } catch {
        thumbDrawn = false;
      }
    }

    const textX = left + 112;
    const textWidth = (thumbDrawn ? thumbX - 8 : left + width - 6) - textX;
    const noPhoto = row.FOTOS === "SEM FOTO";
    doc.font("Helvetica-Bold").fontSize(10).fillColor("#000000").text(`${row.ETIQUETA}  |  ${row.SKU}`, textX, y + 6, { width: textWidth, lineBreak: false, ellipsis: true });
    doc.font("Helvetica").fontSize(8.5);
    doc.text(`${row.PRODUTO}`, textX, y + 20, { width: textWidth, height: 11, ellipsis: true });
    doc.text(`EAN: ${row.EAN || "-"}   Grade: ${row.GRADE || "-"}   Teste: ${row["DATA DO TESTE"] || "-"}`, textX, y + 33, { width: textWidth, lineBreak: false, ellipsis: true });
    doc.font("Helvetica-Bold").text(`Laudo: ${row.LAUDO}`, textX, y + 46, { width: textWidth, lineBreak: false, ellipsis: true });
    doc.font("Helvetica").text(String(row["DESCRICAO DO LAUDO"] || ""), textX, y + 59, { width: textWidth, height: 24, ellipsis: true });
    if (noPhoto) doc.font("Helvetica-Bold").fillColor("#b91c1c").text("SEM FOTO", textX, y + 86, { width: textWidth, lineBreak: false });
    else doc.font("Helvetica").fillColor("#555555").text(`Fotos: ${row.FOTOS}`, textX, y + 86, { width: textWidth, lineBreak: false });
    if (row["LINK DO LAUDO"]) doc.font("Helvetica").fontSize(7).fillColor("#555555").text(row["LINK DO LAUDO"], textX, y + 98, { width: textWidth, lineBreak: false, ellipsis: true });
    doc.fillColor("#000000");
    y += cardHeight + gap;
  }

  doc.end();
  return done;
}
