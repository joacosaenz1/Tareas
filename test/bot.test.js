import { test } from "node:test";
import assert from "node:assert/strict";
import { handleUpdate, normalizarTareas } from "../src/index.js";

const env = {
  TELEGRAM_TOKEN: "TG",
  GROQ_API_KEY: "GROQ",
  GITHUB_TOKEN: "GH",
  GITHUB_REPO: "yo/tareas",
  ALLOWED_CHAT_ID: "111",
  TIMEZONE: "America/Santiago",
};

// Simula Telegram, Groq y GitHub
function mockFetch({ tareas, issues = [] } = {}) {
  const llamadas = [];
  let siguiente = 10;
  globalThis.fetch = async (url, opts = {}) => {
    const body = opts.body && typeof opts.body === "string" ? JSON.parse(opts.body) : opts.body;
    llamadas.push({ url, method: opts.method || "GET", body });
    const json = (d) => new Response(JSON.stringify(d), { status: 200 });

    if (url.includes("/getFile")) return json({ ok: true, result: { file_path: "voice/file_1.oga" } });
    if (url.includes("/file/botTG/")) return new Response(new Uint8Array([1, 2, 3]));
    if (url.includes("api.telegram.org")) return json({ ok: true });
    if (url.includes("audio/transcriptions")) return json({ text: "llamar al dentista y pagar la luz el viernes" });
    if (url.includes("chat/completions"))
      return json({ choices: [{ message: { content: JSON.stringify({ tareas }) } }] });
    if (url.includes("api.github.com") && opts.method === "POST") return json({ number: siguiente++, title: body.title });
    if (url.includes("api.github.com") && opts.method === "PATCH") return json({ number: 12, title: "Algo" });
    if (url.includes("api.github.com")) return json(issues);
    throw new Error("URL inesperada " + url);
  };
  return llamadas;
}

const mensajes = (llamadas) => llamadas.filter((c) => c.url.endsWith("/sendMessage")).map((c) => c.body.text);

test("audio crea varias tareas como issues", async () => {
  const llamadas = mockFetch({
    tareas: [
      { titulo: "Llamar al dentista", descripcion: "", prioridad: "media", fecha: null, etiquetas: ["salud"] },
      { titulo: "Pagar la luz", descripcion: "", prioridad: "alta", fecha: "2026-11-27", etiquetas: ["plata"] },
    ],
  });
  await handleUpdate({ message: { chat: { id: 111 }, voice: { file_id: "x", mime_type: "audio/ogg" } } }, env);

  const creados = llamadas.filter((c) => c.url.includes("api.github.com") && c.method === "POST");
  assert.equal(creados.length, 2);
  assert.deepEqual(creados[1].body.labels, ["alta", "plata"]);
  assert.match(creados[1].body.body, /📅 Fecha: 2026-11-27/);
  const [texto] = mensajes(llamadas);
  assert.match(texto, /Escuché/);
  assert.match(texto, /#10 🟡 Llamar al dentista/);
  assert.match(texto, /#11 🔴 Pagar la luz \(📅 vie 27\/11\)/);
});

test("texto sin tareas válidas se guarda tal cual", async () => {
  const llamadas = mockFetch({ tareas: [] });
  await handleUpdate({ message: { chat: { id: 111 }, text: "comprar pan" } }, env);
  const creados = llamadas.filter((c) => c.url.includes("api.github.com") && c.method === "POST");
  assert.equal(creados[0].body.title, "comprar pan");
});

test("chat no autorizado no crea nada", async () => {
  const llamadas = mockFetch({ tareas: [] });
  await handleUpdate({ message: { chat: { id: 999 }, text: "hola" } }, env);
  assert.equal(llamadas.filter((c) => c.url.includes("github")).length, 0);
  assert.match(mensajes(llamadas)[0], /privado.*999/s);
});

test("/pendientes ordena por prioridad e ignora PRs", async () => {
  const llamadas = mockFetch({
    issues: [
      { number: 1, title: "Baja", labels: [{ name: "baja" }], body: "" },
      { number: 2, title: "Alta", labels: [{ name: "alta" }], body: "📅 Fecha: 2026-12-01" },
      { number: 3, title: "PR", labels: [], body: "", pull_request: {} },
    ],
  });
  await handleUpdate({ message: { chat: { id: 111 }, text: "/pendientes@MiBot" } }, env);
  const texto = mensajes(llamadas)[0];
  assert.match(texto, /Pendientes \(2\)/);
  assert.ok(texto.indexOf("#2") < texto.indexOf("#1"));
  assert.doesNotMatch(texto, /PR/);
});

test("/hecha cierra issues", async () => {
  const llamadas = mockFetch();
  await handleUpdate({ message: { chat: { id: 111 }, text: "/hecha #12" } }, env);
  const patch = llamadas.find((c) => c.method === "PATCH");
  assert.ok(patch.url.endsWith("/issues/12"));
  assert.equal(patch.body.state, "closed");
});

test("normalizarTareas limpia datos raros", () => {
  const r = normalizarTareas([{ titulo: "X", prioridad: "urgente", fecha: "mañana", etiquetas: ["Trabajo", "alta", 3] }, { titulo: "" }]);
  assert.deepEqual(r, [{ titulo: "X", descripcion: "", prioridad: "media", fecha: null, etiquetas: ["trabajo"] }]);
});
