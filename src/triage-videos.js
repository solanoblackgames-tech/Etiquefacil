// Video curto do laudo (celular filmando o aparelho aberto): so uso interno, apagado apos 60 dias.
// Constantes, SQL e helpers puros; a gravacao fica no store.js.
export const MAX_VIDEO_BYTES = 5 * 1024 * 1024;
export const MAX_VIDEOS_POR_LAUDO = 3;
export const DIAS_RETENCAO_VIDEO = 60;
export const VIDEO_MIMES = ["video/webm", "video/mp4"];

// "video/webm;codecs=vp9" -> "video/webm"; tipo fora da lista -> "".
export function mimeBaseVideo(contentType) {
  const base = String(contentType || "").split(";")[0].trim().toLowerCase();
  return VIDEO_MIMES.includes(base) ? base : "";
}

export const extensaoVideo = (mime) => (mime === "video/mp4" ? "mp4" : "webm");

export const TRIAGE_VIDEOS_SCHEMA_SQL = `
  create table if not exists triage_videos (
    id text primary key,
    user_id text not null,
    triage_item_id text not null references triage_items(id) on delete cascade,
    triage_code text not null,
    mime text not null,
    size integer not null,
    data bytea not null,
    created_by text,
    created_at timestamptz not null default now()
  );
  create index if not exists triage_videos_user_item_idx on triage_videos(user_id, triage_item_id);
  create index if not exists triage_videos_created_at_idx on triage_videos(created_at);
`;

export const TRIAGE_VIDEOS_PURGE_SQL = "delete from triage_videos where created_at < now() - make_interval(days => $1::int)";

function falha(mensagem, status) {
  const error = new Error(mensagem);
  error.status = status;
  return error;
}

export function laudoNaoEncontrado(codigo) {
  return falha(`O laudo ${codigo} nao foi encontrado.`, 409);
}

export function limiteVideos() {
  return falha(`Limite de ${MAX_VIDEOS_POR_LAUDO} videos por laudo. Remova um para gravar outro.`, 429);
}
