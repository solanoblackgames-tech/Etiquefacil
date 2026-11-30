/**
 * Envio de eventos para o globalview (painel de erros e auditoria).
 * Contrato: docs/contrato-ingestao.md no repositório do globalview.
 *
 * Regras: nunca lança para o Etiquefacil, nunca segura a requisição esperando o globalview,
 * e descarta (com aviso no console) quando o globalview não responde.
 * Sem GLOBALVIEW_URL ou GLOBALVIEW_INGEST_KEY, nada é enviado.
 */

const SENSITIVE = [
  "password",
  "senha",
  "token",
  "secret",
  "authorization",
  "cpf",
  "cnpj",
  "document",
  "documento",
  "phone",
  "telefone",
  "email"
];
const MAX_INPUT_BYTES = 8192;
const PREVIEW_CHARS = 8000;
const MAX_MESSAGE_CHARS = 2000;
const MAX_STACK_CHARS = 8000;
const MAX_EVENTS_PER_REQUEST = 200;
/** Abaixo dos 512 KB do contrato, com folga para o envelope JSON. */
const MAX_BYTES_PER_REQUEST = 400 * 1024;

function isSensitive(key) {
  const k = key.toLowerCase();
  return SENSITIVE.some(s => k.includes(s));
}

function strip(value, seen) {
  if (value && typeof value === "object") {
    if (seen.has(value)) return "[circular]";
    seen.add(value);
    if (Array.isArray(value)) return value.map(v => strip(v, seen));
    if (value instanceof Date) return value.toISOString();
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, isSensitive(k) ? "[removido]" : strip(v, seen)]));
  }
  return value;
}

/** Tira segredos e dados pessoais (por trecho do nome da chave) e limita o tamanho. */
export function redactInput(value) {
  const clean = strip(value, new WeakSet());
  const json = JSON.stringify(clean) ?? "";
  if (Buffer.byteLength(json, "utf8") > MAX_INPUT_BYTES) {
    return { truncated: true, preview: json.slice(0, PREVIEW_CHARS) };
  }
  return clean;
}

/** Divide os eventos em lotes de até 200 e até MAX_BYTES_PER_REQUEST. */
function batches(events) {
  const out = [];
  let current = [];
  let bytes = 0;
  for (const e of events) {
    const size = Buffer.byteLength(JSON.stringify(e), "utf8") + 1;
    if (current.length && (current.length >= MAX_EVENTS_PER_REQUEST || bytes + size > MAX_BYTES_PER_REQUEST)) {
      out.push(current);
      current = [];
      bytes = 0;
    }
    current.push(e);
    bytes += size;
  }
  if (current.length) out.push(current);
  return out;
}

const cut = (text, max) => (typeof text === "string" && text.length > max ? text.slice(0, max) : text);

export function createSender({
  url,
  key,
  fetch: doFetch = globalThis.fetch,
  intervalMs = 3000,
  maxBatch = 50,
  maxQueue = 1000,
  timeoutMs = 3000,
  appVersion,
  environment
} = {}) {
  const enabled = Boolean(url && key);
  const endpoint = enabled ? `${url.replace(/\/+$/, "")}/api/ingest` : "";
  let queue = [];
  let timer;
  /** Um envio por vez: enquanto um está em andamento, os eventos novos esperam na fila (que tem teto). */
  let running;

  async function send(events) {
    try {
      const res = await doFetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify({ events }),
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (!res.ok) console.warn(`[globalview] lote recusado (${res.status}); ${events.length} eventos descartados`);
    } catch (e) {
      console.warn(`[globalview] envio falhou; ${events.length} eventos descartados: ${e instanceof Error ? e.message : e}`);
    }
  }

  async function drain() {
    while (queue.length) {
      const [first] = batches(queue.slice(0, MAX_EVENTS_PER_REQUEST));
      queue = queue.slice(first.length);
      await send(first);
    }
  }

  function flush() {
    if (!enabled) return Promise.resolve();
    if (!running) {
      running = drain().finally(() => {
        running = undefined;
      });
    }
    return running;
  }

  if (enabled) {
    timer = setInterval(() => void flush(), intervalMs);
    timer.unref?.();
  }

  return {
    enabled,
    track(e) {
      if (!enabled) return;
      try {
        const event = {
          ...e,
          environment: e.environment ?? environment,
          appVersion: e.appVersion ?? appVersion,
          ...(e.message !== undefined ? { message: cut(e.message, MAX_MESSAGE_CHARS) } : {}),
          ...(e.stack !== undefined ? { stack: cut(e.stack, MAX_STACK_CHARS) } : {}),
          ...(e.input !== undefined ? { input: redactInput(e.input) } : {})
        };
        queue.push(event);
        if (queue.length > maxQueue) queue.splice(0, queue.length - maxQueue);
        if (queue.length >= maxBatch) void flush();
      } catch (err) {
        console.warn(`[globalview] evento ignorado: ${err instanceof Error ? err.message : err}`);
      }
    },
    flush,
    async stop() {
      if (timer) clearInterval(timer);
      await flush();
      if (queue.length) await flush();
    },
    size: () => queue.length
  };
}

// ---- instância única do processo -------------------------------------------

let current;

export function initGlobalview(sender) {
  current = sender;
}

/** Enfileira um evento. Nunca lança; sem init ou sem configuração, não faz nada. */
export function track(e) {
  try {
    current?.track(e);
  } catch {
    // o envio nunca pode atrapalhar o Etiquefacil
  }
}

/** Envia o que estiver na fila, esperando no máximo `timeoutMs`. */
export async function flushGlobalview(timeoutMs = 2000) {
  if (!current) return;
  await Promise.race([current.flush().catch(() => {}), new Promise(r => setTimeout(r, timeoutMs).unref?.())]);
}
