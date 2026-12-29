// A bipagem no PC recarrega o agrupamento com fotos logo depois (selectTransferLot).
// A resposta da bipagem vai sem o conteudo das fotos: com quase toda linha com foto
// do laudo, ela pesaria varios MB a cada bipagem. hasPhoto continua indo.
export function respostaDaBipagemSemFotos(result) {
  if (!result || typeof result !== "object") return result;
  const leve = { ...result };
  if (result.product && typeof result.product === "object") leve.product = { ...result.product, diagnosisPhoto: "", foto: "" };
  if (result.lot && Array.isArray(result.lot.items)) {
    leve.lot = { ...result.lot, items: result.lot.items.map((item) => ({ ...item, diagnosisPhoto: "", productPhoto: "" })) };
  }
  return leve;
}
