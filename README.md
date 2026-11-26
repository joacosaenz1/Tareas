# Bot de tareas

Le mandas un audio o un texto a tu bot de Telegram y queda guardado como tarea (Issue) en este repo.

```
Telegram (audio o texto)
  → Cloudflare Worker (gratis)
  → Groq: Whisper transcribe y Llama ordena la tarea (gratis)
  → GitHub Issues de este repo
  → El bot te confirma
```

## Cómo se usa

| Mandas | Pasa esto |
|---|---|
| Un audio: *"tengo que llamar al dentista y pagar la luz el viernes, eso es urgente"* | Se crean 2 tareas, con prioridad y fecha |
| Un texto: `comprar regalo para la Cata` | Se crea 1 tarea |
| `/pendientes` | Ves la lista ordenada por prioridad y fecha |
| `/hecha 12` | Se cierra la #12 (también vale `/hecha 12 13`) |

Para ver o editar las tareas desde el celular o el computador, abre la pestaña **Issues** del repo (en la app de GitHub o en github.com).

## Instalación (unos 15 minutos, no hay que instalar nada)

### 1. Crear el bot en Telegram
1. En Telegram, búscate a **@BotFather** y mándale `/newbot`.
2. Elige un nombre y un usuario (tiene que terminar en `bot`, por ejemplo `tareas_joaco_bot`).
3. Copia el **token** que te da (algo como `123456:ABC...`).

### 2. Sacar la llave de Groq
1. Entra a https://console.groq.com y crea una cuenta.
2. Ve a **API Keys**, luego **Create API Key**, y copia la llave (empieza con `gsk_`).

### 3. Crear el token de GitHub
1. Ve a https://github.com/settings/personal-access-tokens/new
2. Nombre: `bot-tareas`. En Expiration pon la máxima que te deje.
3. En **Repository access** elige **Only select repositories** y luego `Tareas`.
4. En **Permissions**, busca **Issues** y ponlo en **Read and write**.
5. Haz clic en **Generate token** y cópialo (empieza con `github_pat_`).

### 4. Crear el Worker en Cloudflare
1. Crea una cuenta gratis en https://dash.cloudflare.com
2. Ve a **Workers & Pages**, luego **Create**, luego **Create Worker**. Ponle de nombre `bot-tareas` y dale a **Deploy**.
3. Haz clic en **Edit code**, borra todo lo que trae, pega el contenido de [`src/index.js`](src/index.js) y dale a **Deploy**.
4. Vuelve al Worker y abre **Settings**, luego **Variables and Secrets**. Agrega estas variables (las que dicen *Secret*, agrégalas con tipo **Secret**):

| Nombre | Valor | Tipo |
|---|---|---|
| `TELEGRAM_TOKEN` | el token de BotFather | Secret |
| `GROQ_API_KEY` | la llave de Groq | Secret |
| `GITHUB_TOKEN` | el token de GitHub | Secret |
| `WEBHOOK_SECRET` | una clave inventada, solo letras y números, por ejemplo `miClaveSuperLarga2026` | Secret |
| `GITHUB_REPO` | `joacosaenz1/Tareas` | Text |
| `TIMEZONE` | `America/Santiago` | Text |

5. Guarda con **Deploy**.

### 5. Conectar Telegram con el Worker
1. Copia la URL de tu Worker (sale arriba, algo como `https://bot-tareas.TU-USUARIO.workers.dev`).
2. Ábrela en el navegador agregándole `/setup?key=` y tu `WEBHOOK_SECRET`:
   ```
   https://bot-tareas.TU-USUARIO.workers.dev/setup?key=miClaveSuperLarga2026
   ```
3. Tiene que decir **✅ Listo**.

### 6. Dejar el bot solo para ti
1. Mándale cualquier mensaje a tu bot. Te va a responder *"Este bot es privado. Tu chat id es: 12345678"*.
2. Agrega en Cloudflare la variable `ALLOWED_CHAT_ID` (tipo Text) con ese número y dale a **Deploy**.
3. Listo. Mándale un audio para probar.

## Si algo falla

- **El bot no responde:** vuelve a abrir la URL de `/setup`. Revisa que `TELEGRAM_TOKEN` esté bien.
- **Dice "GitHub 401" o "403":** el token de GitHub venció o no tiene permiso de Issues.
- **Dice "Groq 401":** revisa la `GROQ_API_KEY`.
- **Dice "Groq 404" o que el modelo no existe:** Groq cambió de modelo. Agrega la variable `GROQ_MODEL` con uno que aparezca en https://console.groq.com/docs/models
- Para ver errores en detalle: en Cloudflare, abre tu Worker y ve a **Logs**.

## Para desarrollar

```bash
npm test          # corre los tests (no necesita llaves)
npx wrangler deploy   # despliega desde la terminal en vez del dashboard
```

Si actualizas el código, vuelve a pegar `src/index.js` en Cloudflare (o usa `npx wrangler deploy`).
