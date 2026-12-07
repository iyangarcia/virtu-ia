# VirtuIA: tu campus con tu IA, guía paso a paso

Con esta extensión de Chrome, tu IA (Claude, ChatGPT o Gemini) puede **consultar tu Campus Virtual**:

- buscar dentro de las diapositivas y PDFs de todas tus asignaturas (y decirte la página);
- ver tus entregas y exámenes ordenados por fecha;
- leer los avisos de los foros y encontrar las fechas de examen que anuncian los profesores.

No hay que instalar ningún programa: **solo la extensión**. Tus archivos se guardan dentro de Chrome, en tu ordenador.

Página de descarga: <https://iyangarcia.github.io/uniovi-virtual-extension/>

---

## 1. Instalar (una vez, 3 minutos)

**Necesitas:** un ordenador con Google Chrome.

### Paso 1. Descarga y descomprime

1. En la página de descarga, pulsa **Descargar**. Se guarda `uniovi-virtual.zip` en tu carpeta **Descargas**.
2. Haz clic derecho en el zip y elige **Extraer todo…**
3. Pulsa **Examinar…**, elige **Documentos** y pulsa **Extraer**.

![Clic derecho, Extraer todo, destino Documentos](img/paso1-extraer.png)

Ahora tienes la carpeta `Documentos\uniovi-virtual`. **No la borres ni la muevas**: Chrome la usa mientras la extensión esté instalada.

### Paso 2. Modo desarrollador

1. Abre Chrome, escribe `chrome://extensions` en la barra de direcciones y pulsa Intro.
2. Arriba a la derecha, activa **Modo Desarrollador**.

![Interruptor Modo Desarrollador](img/paso2-modo-desarrollador.png)

3. Pulsa **Cargar descomprimida**.

![Botón Cargar descomprimida](img/paso2-cargar-descomprimida.png)

### Paso 3. Elige la carpeta

1. Se abre una ventana para elegir una carpeta. Ve a **Documentos**.
2. Haz **un solo clic** en `uniovi-virtual` y pulsa **Seleccionar carpeta**.

Aparece **VirtuIA** en la lista:

![La extensión ya cargada](img/paso3-extension-cargada.png)

Y se abre la **página de bienvenida**, que te guía con lo que falta:

![Página de bienvenida](img/welcome.png)

> Consejo: pulsa el icono del puzle 🧩 (arriba a la derecha de Chrome) y luego la chincheta junto a VirtuIA. Así tendrás su icono siempre a mano: abre el panel con tus apuntes y ajustes.

---

## 2. Sincronizar con el campus

1. Entra en el [Campus Virtual](https://campusvirtual.uniovi.es) como siempre, con tu usuario y contraseña.
2. La extensión se pone a copiar tus asignaturas, apuntes, avisos y fechas. La primera vez tarda unos minutos si tienes muchos archivos. **Deja la pestaña del campus abierta** mientras tanto.
3. En la página de bienvenida, el paso «Entra en el Campus Virtual» se marca con ✓ cuando termina.

Después se actualiza sola cada vez que abres el campus (si han pasado unas horas desde la última vez).

La extensión **nunca ve tu contraseña**: usa la sesión que ya tienes abierta en Chrome. Y solo lee: no entrega tareas, no escribe en foros, no cambia nada del campus.

En tu **Área personal** del campus verás además un panel con tus próximos exámenes y entregas, y lo nuevo desde tu última visita.

---

## 3. Conectar tu IA (una vez)

Tu IA se conecta con un **enlace personal** que crea la extensión. Solo hay que pegarlo una vez: el enlace no cambia.

| IA | ¿Funciona? | Qué necesitas |
|---|---|---|
| **Claude** (claude.ai) | Sí, gratis | Una cuenta gratuita. El plan gratis permite 1 conector, justo el que necesitas. **Recomendado.** |
| **ChatGPT** | Sí, gratis | Una cuenta gratuita basta. |
| **Gemini** | Sí, avanzado (Modo desarrollador, en inglés) | Una cuenta de Google. Los menús están en inglés y el plan gratuito se agota rápido. |

### Forma fácil: «Conectar automáticamente»

1. Abre la página de bienvenida (o, en el panel de la extensión, **Conectar mi IA**; si ya conectaste una, **Ajustes → Conectar otra IA**).
2. En la tarjeta de tu IA, pulsa **Conectar automáticamente**.
3. Chrome te pide permiso para esa página (claude.ai, chatgpt.com o gemini.google.com). Pulsa **Permitir**.
4. Se abre la página de conectores de tu IA con el nombre y el enlace **ya escritos**.
5. Revisa y pulsa el botón de confirmar de la propia IA (por ejemplo, **Añadir**). En Gemini hay varias pantallas: mira su apartado más abajo.

En las imágenes el enlace aparece tapado (`https://…/mcp/••••••••/••••••••`); el tuyo será distinto.

Si algo no sale bien, la extensión te lo dice y puedes usar la forma manual.

### Forma manual: copiar y pegar

1. Pulsa el icono de la extensión y, en su panel, **Copiar enlace** (o, antes de conectar ninguna IA, **Ajustes → Conecta tus IAs → Copiar enlace**).
2. Pégalo en tu IA como **conector personalizado**:

**Claude (claude.ai)**
1. Ve a **Plugins** (también se llega desde **Personalizar → Conectores**).
2. **Add** → **Add custom connector** (en español: **Añadir** → **Añadir conector personalizado**).

![Menú Add de Claude con Add custom connector](img/claude-1-conectores.png)

3. Nombre: `VirtuIA`. URL: pega el enlace. Pulsa **Continue** (o **Añadir** si Claude está en español).

![Ventana Add custom connector con el nombre y el enlace tapado](img/claude-2-formulario.png)

4. En un chat nuevo, comprueba que VirtuIA está activado en el menú de herramientas.

En el plan gratuito solo cabe **un** conector personalizado. Si ya tenías otro, tendrás que quitarlo para añadir este.

**ChatGPT (también gratis)**
1. Ve a <https://chatgpt.com/plugins> y pulsa **Añadir**.
2. Elige **Añadir servidor MCP personalizado**.

![Menú Añadir de ChatGPT con Añadir servidor MCP personalizado](img/chatgpt-1-menu.png)

3. Nombre: `VirtuIA`. En **URL del servidor**: pega el enlace.
   En **Autenticación** elige **Sin autenticación** (si dejas «OAuth», no conecta).
4. Marca **Lo entiendo y quiero continuar** y pulsa **Crear como complemento**.

![Formulario de ChatGPT con el nombre, el enlace tapado y la casilla Lo entiendo y quiero continuar](img/chatgpt-2-formulario.png)

5. En el chat, elige VirtuIA en el menú **+**.

**Gemini (Modo desarrollador)**

Es la opción más avanzada: todo está en inglés y hay tres pantallas. Con **Conectar automáticamente** la extensión hace casi todo; solo te deja a ti marcar el aviso y pulsar **Connect**.
1. Ve a <https://gemini.google.com/devmode?hl=en> (con `?hl=en` al final: si tu Google está en español, sin eso te lleva al chat normal) y pulsa **Create new**.
2. Pega el enlace en **MCP server URL** y pulsa **Next**.

![Gemini: ventana Connect to an MCP server con el enlace tapado](img/gemini-1-url.png)

3. Lee el aviso, marca **I understand and accept…** y pulsa **Connect**.

![Gemini: casilla I understand and accept y botón Connect](img/gemini-2-aviso.png)

4. En **App name** escribe `VirtuIA` (con la forma automática ya está escrito). Debajo verás la lista de lo que puede consultar. Pulsa **Connect**.

![Gemini: ventana Save your custom app con el nombre VirtuIA](img/gemini-3-nombre.png)

5. En un chat normal escribe `@VirtuIA` y tu pregunta. Cuando pregunte si puede usarlo, responde **Permitir siempre**.

El plan gratuito de Gemini se agota rápido; si te quedas sin mensajes, prueba con Claude.

Los menús de las IAs cambian a menudo. Si no encuentras la opción, busca «conectores» o «MCP» en la ayuda de tu IA.

---

## 4. Qué preguntarle

- «¿Qué exámenes tengo esta semana?»
- «¿Qué entregas y exámenes tengo en las próximas dos semanas?»
- «Prepárame el próximo examen de Derecho Civil: fecha, qué entra, plan de estudio y preguntas de práctica.»
- «Explícame el tema 3 de Derecho Romano con los apuntes de la asignatura y hazme un mini test.»
- «Busca en mis apuntes dónde se explica la usucapión.»
- «¿Ha habido avisos nuevos en los foros esta semana?»

Las fechas que salen de los foros se detectan automáticamente: la IA debería citarte la frase y el enlace al aviso. **Compruébalas siempre en el campus.**

---

## 5. El panel de VirtuIA

Pulsa el icono de VirtuIA (arriba a la derecha de Chrome) y se abre su **panel** a un lado de la pantalla. Se queda abierto mientras cambias de pestaña, así que puedes tener tus apuntes al lado del campus o de tu IA. También se abre desde el panel del campus (**Abrir Uniovi Virtual**). Todo está en él: tus apuntes, el enlace para tu IA y los ajustes.

![Panel de VirtuIA](img/panel.png)

Mientras no hayas conectado tu IA, arriba verás **Conecta tu IA**: el botón **Conectar mi IA** abre la página de bienvenida. Cuando tu IA ya ha preguntado algo, en su lugar aparece una frase que te dice cómo va todo, con el botón **Copiar enlace**:

- **✓ Tu IA ya puede ver tus apuntes**: todo bien.
- **✓ Conectado** y «Abre el Campus Virtual para traer tus apuntes»: entra en el campus una vez.
- **Sin conexión ahora mismo**: revisa tu Internet; la extensión vuelve a intentarlo sola.

![Panel recién instalado, con Conecta tu IA](img/panel-empty.png)

### Mis apuntes

Todos los archivos que copió la extensión, ordenados por asignatura y tema, sin salir de Chrome.

- Ordena por nombre, fecha o asignatura, y filtra escribiendo en la caja.
- **Buscar dentro de los apuntes** busca dentro del texto de los PDF y diapositivas.
- Los archivos nuevos desde tu última visita llevan la marca **Nuevo**.
- Al hacer clic en el nombre, el PDF se abre en una pestaña nueva.
- El botón **⋯** de cada archivo tiene **Ventana nueva** (para poner dos PDF lado a lado, por ejemplo los ejercicios y sus soluciones) y **Descargar**. Word y PowerPoint no se pueden ver dentro de Chrome: al hacer clic se descargan.
- Los archivos comprimidos (zip, rar…) no se copian; su nombre lleva al campus.

### Añadir tus propios archivos

Tu IA también puede leer archivos que no están en el campus: tus propios apuntes o el calendario oficial de exámenes.

1. Descarga el archivo. Por ejemplo, el calendario de exámenes en Excel: está en la página de tu facultad en uniovi.es.
2. En el panel, pulsa **Añadir archivo** (o arrastra el archivo encima del panel).
3. Aparece en el grupo **Mis archivos**. Ahora pregúntale a tu IA, por ejemplo: «¿Cuándo es el examen de Derecho Civil I?».

Sirven los mismos tipos que en el campus: PDF, Word, PowerPoint, Excel (.xlsx) y texto. Un Excel antiguo (.xls) o una hoja .ods hay que guardarlos antes como .xlsx. Los archivos que añades tú se pueden borrar (**⋯** → **Borrar**); los del campus no, porque vuelven con la siguiente sincronización.

### Ajustes

Abajo del todo, en **Ajustes**:

- **Conecta tus IAs**: abre la página para conectar otra IA, con tu enlace. Allí, **Cambiar enlace** crea un enlace nuevo y el antiguo deja de funcionar para siempre. Úsalo solo si crees que alguien tiene tu enlace. Después tendrás que pegar el nuevo en tu IA.
- **Tamaño máximo de archivo** (40 MB de serie): los archivos más grandes se quedan como enlace al campus.
- **Avisarme de anuncios nuevos**: desmárcalo si no quieres avisos de Chrome.
- **Dejar que mi IA vea mis notas**: si lo desmarcas, tus notas se borran de la extensión y no se vuelven a guardar.

La extensión se actualiza sola cada 6 horas con el campus abierto, y guarda todas tus asignaturas, también las de años pasados.

![Ajustes del panel](img/panel-ajustes.png)

---

## 6. Si cierras Chrome

Tu IA **solo** puede leer tus apuntes mientras Chrome está abierto en tu ordenador. No hace falta tener el campus abierto, solo Chrome.

Si Chrome está cerrado (o el ordenador apagado o suspendido), la IA te dirá algo como: «VirtuIA no está conectado: abre Chrome…». Abre Chrome, espera unos segundos y vuelve a preguntar.

Puedes preguntar desde el móvil (en la app de tu IA) siempre que Chrome siga abierto en tu ordenador.

---

## 7. Actualizar

Cuando haya una versión nueva, la extensión te avisará: **«Hay una versión nueva»**. Entonces:

1. En la [página de descarga](https://iyangarcia.github.io/uniovi-virtual-extension/), pulsa **Descargar**.
2. Extrae el zip **en el mismo sitio**: clic derecho → **Extraer todo…** → **Documentos** → **Extraer**. Cuando Windows pregunte, elige **Reemplazar los archivos en el destino**.
3. Abre `chrome://extensions` y pulsa la flecha circular **⟳** en la tarjeta de VirtuIA.

Tus apuntes y tu enlace **se mantienen**: no tienes que volver a conectar la IA.

---

## 8. Tu privacidad

- **Tus archivos se quedan en tu ordenador**, dentro de Chrome. No se suben a ningún sitio.
- **Tus preguntas y las respuestas pasan por el servicio de conexión**, que solo las reenvía entre tu IA y tu Chrome. **No guarda nada.**
- **El enlace es personal, como una contraseña.** Quien lo tenga puede leer tus asignaturas, apuntes y avisos mientras tu Chrome esté abierto. No lo compartas. Si crees que se ha filtrado, usa **Cambiar enlace** (sección 5, Ajustes).
- Lo que tu IA lee (un PDF, una lista de fechas, un aviso…) pasa a tu conversación con esa empresa (Anthropic, OpenAI o Google) y se rige por sus condiciones, como cualquier cosa que le escribas.
- Todo es **de solo lectura**: la IA no puede entregar tareas, escribir en foros ni cambiar nada del campus.

---

## 9. Si algo falla

- **Chrome dice «Falta el archivo de manifiesto» al cargar la carpeta.** Has elegido una carpeta de más o de menos. Elige la carpeta `uniovi-virtual` que tiene dentro `manifest.json`. A veces está dentro de otra carpeta con el mismo nombre: entra en la de fuera y elige la de dentro.
- **No veo «Cargar descomprimida».** Activa **Modo Desarrollador**, arriba a la derecha de `chrome://extensions`.
- **La IA dice que VirtuIA no está conectado.** Abre Chrome. Si ya está abierto, mira que tengas internet.
- **La IA no encuentra mis apuntes o los datos son viejos.** Entra en el campus y espera a que termine de sincronizar. Puedes pedirle a la IA que mire `sync_status`: te dirá cuándo fue la última sincronización y si hubo avisos.
- **La IA da un error o no responde.** Comprueba que pegaste el enlace completo. Si no funciona, bórralo de tu IA, pulsa **Copiar enlace** otra vez y vuelve a añadirlo.
- **Chrome me avisa de que tengo extensiones en modo desarrollador.** Es normal. Déjala activada.
- **He quitado la extensión sin querer.** Instálala otra vez (sección 1) y entra en el campus: tus apuntes se vuelven a descargar. Tu enlace será nuevo, así que tendrás que conectar tu IA otra vez.
- **Desinstalar.** En `chrome://extensions`, pulsa **Quitar** en la tarjeta de VirtuIA y borra la carpeta `Documentos\uniovi-virtual`. Quita también el conector de tu IA.

---

### Para desarrolladores

`npm install && npm run build`, y carga `extension/dist` en `chrome://extensions`. Para usarlo desde Claude Code (stdio), ver el README. Lista de pruebas manuales: [PRUEBAS-MANUALES.md](PRUEBAS-MANUALES.md).
