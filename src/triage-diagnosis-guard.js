// "OK venda direta" manda a TV para o estoque de venda (VENDA B2B) sem ninguem olhar de novo.
// Antes, o sistema aceitava esse laudo mesmo com a grade vazia ou com a descricao dizendo que a TV
// tem detalhe ("moldura com detalhe, loja"), e a etiqueta saia como Venda B2B. Esta trava recusa o
// salvamento nesses casos; o operador tem que usar "OK com detalhes".

// Codigo do laudo (nao o nome, que cada conta pode renomear).
export const TRIAGE_STRICT_OK_CONDITION = "OK_VENDA_DIRETA";

// Grades que podem ir como "OK venda direta". Ajuste aqui para liberar a grade B, por exemplo.
export const TRIAGE_STRICT_OK_ALLOWED_GRADES = Object.freeze(["A"]);

const DEFECT_WORD = /\b(detalhes?|riscos?|riscad[oa]s?|arranh\w*|manchas?|manchad[oa]s?|trinc\w*|rachad\w*|amassad\w*|avarias?|avariad[oa]s?|marcas?|quebrad\w*|lascad\w*|vincos?|pixels?|linhas?)\b/;
// "sem detalhe", "nenhum risco", "nao tem marca": negacao logo antes da palavra nao conta como avaria.
const NEGATION_BEFORE = /\b(sem|nenhum|nenhuma|nao tem|nao possui|nao apresenta|livre de)\s+(\w+\s+)?$/;

function plain(text) {
  return String(text || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
}

function findDefectWord(description) {
  const text = plain(description);
  const pattern = new RegExp(DEFECT_WORD.source, "g");
  let match;
  while ((match = pattern.exec(text))) {
    if (!NEGATION_BEFORE.test(text.slice(0, match.index))) return match[0];
  }
  return "";
}

/**
 * Devolve o motivo (texto para o operador) quando o laudo "OK venda direta" nao pode ser salvo,
 * ou "" quando pode. `gradeAvaliada` ja vem normalizada (A a D ou vazia).
 */
export function triageDiagnosisBlockReason({ diagnosisCondition, gradeAvaliada, diagnosis } = {}) {
  if (String(diagnosisCondition || "").trim().toUpperCase() !== TRIAGE_STRICT_OK_CONDITION) return "";
  const allowed = TRIAGE_STRICT_OK_ALLOWED_GRADES.join(" ou ");
  const grade = String(gradeAvaliada || "").trim().toUpperCase();
  if (!grade) {
    return `Para OK venda direta, informe a grade avaliada (${allowed}). Se a TV tem qualquer detalhe, use OK com detalhes.`;
  }
  if (!TRIAGE_STRICT_OK_ALLOWED_GRADES.includes(grade)) {
    return `Grade ${grade} nao pode ser OK venda direta (so ${allowed}). Use OK com detalhes.`;
  }
  const word = findDefectWord(diagnosis);
  if (word) {
    return `A descricao cita "${word}". TV com detalhe ou avaria deve ser OK com detalhes, nao OK venda direta.`;
  }
  return "";
}
