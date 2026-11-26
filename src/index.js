// Bot de tareas: Telegram -> Groq (Whisper + LLM) -> GitHub Issues
// Corre como Cloudflare Worker. Todo en un archivo para poder pegarlo en el dashboard.

const PRIORIDADES = ["alta", "media", "baja"];
const EMOJI_PRIORIDAD = { alta: "🔴", media: "🟡", baja: "🟢" };
const DIAS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];

const AYUDA = `Mándame un audio o un texto y lo anoto como tarea.

Comandos:
/pendientes  ver tareas abiertas
/hecha 12  marcar la #12 como hecha (puedes poner varias: /hecha 12 13)
/id  ver tu chat id`;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/setup") {
      return setup(url, env);
    }

    if (request.method === "POST" && url.pathname === "/webhook") {
      if (request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.WEBHOOK_SECRET) {
        return new Response("forbidden", { status: 403 });
      }
      const update = await request.json();
      // Respondemos altiro a Telegram y procesamos en segundo plano
      ctx.waitUntil(handleUpdate(update, env));
      return new Response("ok");
    }

    return new Response("Bot de tareas funcionando ✅");
  },
};

// ---------- Setup del webhook ----------

async function setup(url, env) {
  if (!env.WEBHOOK_SECRET || url.searchParams.get("key") !== env.WEBHOOK_SECRET) {
    return new Response("Falta ?key=TU_WEBHOOK_SECRET o no coincide", { status: 403 });
  }
  const faltan = ["TELEGRAM_TOKEN", "GROQ_API_KEY", "GITHUB_TOKEN", "GITHUB_REPO"].filter((k) => !env[k]);
  if (faltan.length) {
    return new Response(`Faltan variables: ${faltan.join(", ")}`, { status: 500 });
  }

  const webhook = await tg(env, "setWebhook", {
    url: `${url.origin}/webhook`,
    secret_token: env.WEBHOOK_SECRET,
    allowed_updates: ["message"],
    drop_pending_updates: true,
  });
  await tg(env, "setMyCommands", {
    commands: [
      { command: "pendientes", description: "Ver tareas abiertas" },
      { command: "hecha", description: "Marcar tarea como hecha: /hecha 12" },
      { command: "ayuda", description: "Cómo usar el bot" },
    ],
  });

  const ok = webhook.ok
    ? "✅ Listo. Ahora mándale un mensaje a tu bot en Telegram."
    : `❌ Telegram respondió: ${JSON.stringify(webhook)}`;
  return new Response(ok, { headers: { "content-type": "text/plain; charset=utf-8" } });
}

// ---------- Manejo de mensajes ----------

export async function handleUpdate(update, env) {
  const msg = update.message;
  if (!msg) return;
  const chatId = msg.chat.id;

  try {
    const text = (msg.text || msg.caption || "").trim();
    const [rawCmd, ...args] = text.split(/\s+/);
    const cmd = text.startsWith("/") ? rawCmd.split("@")[0].toLowerCase() : null;

    if (cmd === "/id") {
      return reply(env, chatId, `Tu chat id es: ${chatId}`);
    }

    // Solo tú puedes usar el bot
    if (!env.ALLOWED_CHAT_ID || String(chatId) !== String(env.ALLOWED_CHAT_ID)) {
      return reply(
        env,
        chatId,
        `Este bot es privado.\nTu chat id es: ${chatId}\nSi eres el dueño, ponlo en la variable ALLOWED_CHAT_ID.`
      );
    }

    if (cmd === "/start" || cmd === "/ayuda" || cmd === "/help") return reply(env, chatId, AYUDA);
    if (cmd === "/pendientes" || cmd === "/lista") return listarPendientes(env, chatId);
    if (cmd === "/hecha" || cmd === "/hecho") return cerrarTareas(env, chatId, args);
    if (cmd) return reply(env, chatId, `No conozco ese comando.\n\n${AYUDA}`);

    const media = msg.voice || msg.audio || msg.video_note;
    if (media) {
      await tg(env, "sendChatAction", { chat_id: chatId, action: "typing" });
      const transcripcion = await transcribir(env, media);
      if (!transcripcion) return reply(env, chatId, "No te entendí nada en el audio 🤷");
      return crearDesdeTexto(env, chatId, transcripcion, true);
    }

    if (text) return crearDesdeTexto(env, chatId, text, false);

    return reply(env, chatId, "Por ahora solo entiendo audios y texto.");
  } catch (err) {
    console.error(err);
    await reply(env, chatId, `❌ Algo falló: ${err.message}`).catch(() => {});
  }
}

async function crearDesdeTexto(env, chatId, texto, esAudio) {
  let tareas;
  try {
    tareas = await extraerTareas(env, texto);
  } catch (err) {
    console.error("Fallo extrayendo tareas, se guarda tal cual", err);
    tareas = [];
  }
  if (!tareas.length) {
    tareas = [{ titulo: recortar(texto, 80), descripcion: "", prioridad: "media", fecha: null, etiquetas: [] }];
  }

  const creadas = [];
  for (const t of tareas) {
    const issue = await crearIssue(env, t, texto, esAudio);
    creadas.push(`#${issue.number} ${formatearTarea(t.titulo, t.prioridad, t.fecha)}`);
  }

  const encabezado = esAudio ? `🎙️ Escuché: "${recortar(texto, 300)}"\n\n` : "";
  const plural = creadas.length === 1 ? "tarea" : "tareas";
  return reply(env, chatId, `${encabezado}✅ Anoté ${creadas.length} ${plural}:\n${creadas.join("\n")}`);
}

async function listarPendientes(env, chatId) {
  const issues = await github(env, "GET", `/issues?state=open&per_page=100`);
  const tareas = issues
    .filter((i) => !i.pull_request)
    .map((i) => {
      const nombres = i.labels.map((l) => (typeof l === "string" ? l : l.name));
      const prioridad = PRIORIDADES.find((p) => nombres.includes(p)) || "media";
      const fecha = (i.body || "").match(/^📅 Fecha: (\d{4}-\d{2}-\d{2})/m)?.[1] || null;
      return { numero: i.number, titulo: i.title, prioridad, fecha };
    })
    .sort(
      (a, b) =>
        PRIORIDADES.indexOf(a.prioridad) - PRIORIDADES.indexOf(b.prioridad) ||
        (a.fecha || "9999").localeCompare(b.fecha || "9999") ||
        a.numero - b.numero
    );

  if (!tareas.length) return reply(env, chatId, "🎉 No tienes tareas pendientes.");
  const lineas = tareas.map((t) => `#${t.numero} ${formatearTarea(t.titulo, t.prioridad, t.fecha)}`);
  return reply(env, chatId, `📋 Pendientes (${tareas.length}):\n${lineas.join("\n")}`);
}

async function cerrarTareas(env, chatId, args) {
  const numeros = args.map((a) => parseInt(a.replace("#", ""), 10)).filter((n) => n > 0);
  if (!numeros.length) return reply(env, chatId, "Dime cuál, por ejemplo: /hecha 12");

  const resultados = [];
  for (const n of numeros) {
    try {
      const issue = await github(env, "PATCH", `/issues/${n}`, { state: "closed", state_reason: "completed" });
      resultados.push(`✅ #${n} ${issue.title}`);
    } catch (err) {
      resultados.push(`❌ #${n} no se pudo cerrar (${err.message})`);
    }
  }
  return reply(env, chatId, resultados.join("\n"));
}

// ---------- Groq ----------

async function transcribir(env, media) {
  const info = await tg(env, "getFile", { file_id: media.file_id });
  if (!info.ok) throw new Error("No pude descargar el audio de Telegram");
  const filePath = info.result.file_path;

  const audioRes = await fetch(`https://api.telegram.org/file/bot${env.TELEGRAM_TOKEN}/${filePath}`);
  if (!audioRes.ok) throw new Error("No pude descargar el audio de Telegram");
  const audio = await audioRes.arrayBuffer();

  const nombre = filePath.split("/").pop() || "audio.ogg";
  const form = new FormData();
  form.append("file", new Blob([audio], { type: media.mime_type || "audio/ogg" }), nombre.endsWith(".oga") ? nombre.replace(/\.oga$/, ".ogg") : nombre);
  form.append("model", env.GROQ_WHISPER_MODEL || "whisper-large-v3-turbo");
  form.append("language", "es");
  form.append("response_format", "json");

  const res = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.GROQ_API_KEY}` },
    body: form,
  });
  if (!res.ok) throw new Error(`Groq (transcripción) ${res.status}: ${await res.text()}`);
  const data = await res.json();
  return (data.text || "").trim();
}

export async function extraerTareas(env, texto) {
  const tz = env.TIMEZONE || "America/Santiago";
  const hoy = fechaHoy(tz);

  const sistema = `Eres un asistente que convierte mensajes en tareas pendientes.
Hoy es ${hoy.diaSemana} ${hoy.iso} (zona ${tz}).
Del mensaje del usuario, extrae una o más tareas. Si menciona varias cosas distintas, sepáralas.
Responde SOLO con JSON con esta forma:
{"tareas":[{"titulo":"...","descripcion":"...","prioridad":"alta|media|baja","fecha":"YYYY-MM-DD o null","etiquetas":["..."]}]}
Reglas:
- titulo: corto, empieza con un verbo en infinitivo (ej: "Llamar al dentista"). Máximo 80 caracteres.
- descripcion: detalles útiles del mensaje que no caben en el título. Puede ser "".
- prioridad: "alta" si dice urgente, importante, hoy, ya; "baja" si dice cuando pueda, algún día; si no, "media".
- fecha: solo si menciona un día o plazo. Convierte fechas relativas (mañana, el viernes, la próxima semana) a YYYY-MM-DD. Si no hay, null.
- etiquetas: 0 a 2 palabras en minúscula que clasifiquen la tarea (ej: "trabajo", "personal", "casa", "compras", "salud", "plata").
- Escribe en español.`;

  const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.GROQ_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: env.GROQ_MODEL || "llama-3.3-70b-versatile",
      temperature: 0.2,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: sistema },
        { role: "user", content: texto },
      ],
    }),
  });
  if (!res.ok) throw new Error(`Groq (chat) ${res.status}: ${await res.text()}`);
  const data = await res.json();
  const parsed = JSON.parse(data.choices[0].message.content);
  return normalizarTareas(parsed.tareas);
}

export function normalizarTareas(tareas) {
  if (!Array.isArray(tareas)) return [];
  return tareas
    .filter((t) => t && typeof t.titulo === "string" && t.titulo.trim())
    .slice(0, 10)
    .map((t) => ({
      titulo: recortar(t.titulo.trim(), 100),
      descripcion: typeof t.descripcion === "string" ? t.descripcion.trim() : "",
      prioridad: PRIORIDADES.includes(t.prioridad) ? t.prioridad : "media",
      fecha: typeof t.fecha === "string" && /^\d{4}-\d{2}-\d{2}$/.test(t.fecha) ? t.fecha : null,
      etiquetas: Array.isArray(t.etiquetas)
        ? t.etiquetas
            .filter((e) => typeof e === "string" && e.trim())
            .map((e) => e.trim().toLowerCase().slice(0, 30))
            .filter((e) => !PRIORIDADES.includes(e))
            .slice(0, 2)
        : [],
    }));
}

// ---------- GitHub ----------

async function crearIssue(env, tarea, original, esAudio) {
  const partes = [];
  if (tarea.fecha) partes.push(`📅 Fecha: ${tarea.fecha}`);
  if (tarea.descripcion) partes.push(tarea.descripcion);
  partes.push(`---\n${esAudio ? "🎙️ Audio" : "💬 Texto"} original:\n> ${original.replace(/\n/g, "\n> ")}`);

  const body = { title: tarea.titulo, body: partes.join("\n\n"), labels: [tarea.prioridad, ...tarea.etiquetas] };
  try {
    return await github(env, "POST", "/issues", body);
  } catch (err) {
    // Si fallan las etiquetas, se crea igual sin ellas
    if (err.status === 422) {
      delete body.labels;
      return github(env, "POST", "/issues", body);
    }
    throw err;
  }
}

async function github(env, method, path, body) {
  const res = await fetch(`https://api.github.com/repos/${env.GITHUB_REPO}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "bot-tareas",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const err = new Error(`GitHub ${res.status}`);
    err.status = res.status;
    console.error(await res.text());
    throw err;
  }
  return res.json();
}

// ---------- Telegram ----------

async function tg(env, method, payload) {
  const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return res.json();
}

function reply(env, chatId, text) {
  return tg(env, "sendMessage", { chat_id: chatId, text: recortar(text, 4000) });
}

// ---------- Utilidades ----------

function formatearTarea(titulo, prioridad, fecha) {
  let s = `${EMOJI_PRIORIDAD[prioridad] || ""} ${titulo}`;
  if (fecha) {
    const [y, m, d] = fecha.split("-").map(Number);
    const dia = DIAS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
    s += ` (📅 ${dia} ${d}/${m})`;
  }
  return s;
}

function fechaHoy(tz) {
  const ahora = new Date();
  const iso = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(ahora);
  const diaSemana = new Intl.DateTimeFormat("es-CL", { timeZone: tz, weekday: "long" }).format(ahora);
  return { iso, diaSemana };
}

function recortar(s, n) {
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}
