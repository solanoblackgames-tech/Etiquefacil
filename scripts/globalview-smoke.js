// Manda um evento de teste ao globalview e mostra a resposta (a chave nunca é impressa).
// Uso: GLOBALVIEW_URL=https://... GLOBALVIEW_INGEST_KEY=... node scripts/globalview-smoke.js
const url = String(process.env.GLOBALVIEW_URL || "").replace(/\/+$/, "");
const key = process.env.GLOBALVIEW_INGEST_KEY || "";

if (!url || !key) {
  console.error("Defina GLOBALVIEW_URL e GLOBALVIEW_INGEST_KEY.");
  process.exit(1);
}

const res = await fetch(`${url}/api/ingest`, {
  method: "POST",
  headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
  body: JSON.stringify({
    events: [
      {
        kind: "warning",
        occurredAt: new Date().toISOString(),
        actorType: "system",
        action: "smoke.test",
        message: "Teste do globalview (pode marcar como resolvido)"
      }
    ]
  }),
  signal: AbortSignal.timeout(10_000)
});
console.log(res.status, await res.text());
