# Ficha de VirtuIA en la Chrome Web Store

Textos para pegar en el panel de desarrollador (https://chrome.google.com/webstore/devconsole).
Zip: `npm run package:store` → `release/virtuia-store-<versión>.zip`. Después, `npm run build`.

## Ficha de la tienda (Store listing)

**Nombre:** VirtuIA (sale del manifest)

**Resumen** (sale del `description` del manifest, máx. 132 caracteres):

> Tus próximos exámenes, entregas y avisos del Campus Virtual, y tus apuntes para tu IA.

**Descripción:**

```
Busca y abre tus apuntes del Campus Virtual de la Universidad de Oviedo y recibe notificaciones de nuevos anuncios sin conectar ninguna IA. Si quieres consultar fechas de exámenes y entregas o preguntar por tus materiales, puedes vincular una IA compatible.

EL PANEL
Pulsa el icono de VirtuIA y se abre un panel al lado de la página:
• «Mis apuntes»: todos los archivos de tus asignaturas, ordenados por asignatura y tema. Busca dentro de ellos y abre el PDF en la página exacta.
• Añade tus propios archivos, como el calendario oficial de exámenes.
• Se actualiza solo cada 6 horas cuando tienes el campus abierto, o al momento con «Actualizar ahora».
• Te avisa cuando hay un anuncio nuevo en los foros.

TU IA CONOCE TU CAMPUS
Conecta tu IA con un par de clics, con tu propia cuenta. ChatGPT y Claude funcionan con su plan gratuito. Gemini también funciona, pero hay que activar su modo de desarrollador, así que no es la opción recomendada. Las condiciones de cada IA dependen de su empresa y pueden cambiar.
Después pregúntale como siempre:
• «¿Qué tengo esta semana?»
• «¿Cuándo es el examen de Derecho Civil y qué entra?»
• «Hazme un resumen del tema 4 con preguntas tipo test.»
Tu IA busca en tus apuntes, avisos, entregas y fechas de examen, y te dice de qué archivo y página lo ha sacado. Con Chrome abierto en tu ordenador, también funciona desde la app de tu IA en el móvil.

TUS DATOS
• Los datos del campus y los archivos que añades se guardan solo en tu ordenador, dentro de Chrome.
• Si activas la sincronización de Chrome, tu enlace y su clave viajan cifrados en tu cuenta de Google. Google no se los envía a Iyán García. «Cambiar enlace» los cambia en todos tus ordenadores sincronizados.
• Tu IA recibe solo lo que necesita para responder, cuando lo pide, bajo las normas de su empresa.
• Nunca lee tu contraseña, los datos de tus compañeros ni el contenido de lo que entregas en el campus: de tus entregas solo guarda si están entregadas y el nombre de los archivos.
• Desinstalar VirtuIA borra los datos locales de ese ordenador.
Política de privacidad: https://iyangarcia.github.io/virtu-ia/privacidad.html

La IA puede equivocarse. Comprueba siempre las fechas de examen y la información importante en el campus.

Herramienta no oficial, sin relación con la Universidad de Oviedo, creada por un estudiante. Se ofrece tal cual, sin garantía.

Funciona en Chrome, Edge o Brave en el ordenador.
Guía y ayuda: https://iyangarcia.github.io/virtu-ia/
Contacto: iyangarcias@gmail.com
```

**Categoría:** Educación (Education)
**Idioma:** Español
**Imágenes:** icono 128 px (`extension/icons/icon128.png`), al menos una captura de 1280×800, mosaico promocional pequeño de 440×280.
**Web oficial:** https://iyangarcia.github.io/virtu-ia/
**Soporte:** iyangarcias@gmail.com

## Prácticas de privacidad (Privacy practices)

**Finalidad única (Single purpose):**

```
Consultar tu Campus Virtual de la Universidad de Oviedo: buscar y abrir tus apuntes, recibir avisos de anuncios nuevos y, si quieres, dejar que la IA que conectes (ChatGPT, Claude o Gemini) consulte tus materiales y fechas para responderte.
```

**Justificación de cada permiso:**

| Permiso | Justificación |
|---|---|
| `storage` | Guarda los ajustes y el estado de actualización en el navegador. Solo sincroniza entre ordenadores el enlace y su clave, con la fecha y la versión del enlace. |
| `unlimitedStorage` | Los apuntes del campus (PDF, diapositivas) ocupan cientos de MB y se guardan solo en el ordenador del estudiante, no en ningún otro sitio. |
| `alarms` | Programa la sincronización automática cada 6 horas y mantiene activa la conexión con la IA del estudiante mientras Chrome está abierto. |
| `notifications` | Avisa al estudiante cuando aparece un anuncio nuevo en los foros de sus asignaturas; se puede desactivar en Ajustes. |
| `scripting` | Inicia la sincronización en la pestaña del campus que el estudiante tiene abierta y, solo cuando él pulsa «Conectar», rellena el formulario de conector en la web de su IA. |
| `sidePanel` | La interfaz de la extensión es un panel lateral con los apuntes del estudiante, sus ajustes y el botón para conectar su IA. |
| Hosts `campusvirtual.uniovi.es` | Lee el Campus Virtual con la sesión que el estudiante ya tiene abierta, para guardar sus asignaturas, archivos, avisos y fechas. |
| Hosts opcionales `claude.ai`, `chatgpt.com`, `gemini.google.com` | Se piden solo cuando el estudiante pulsa el botón de una IA, para rellenar por él el formulario del conector en esa web. |

**¿Usas código remoto?** No, no uso código remoto. (Todo el JavaScript va dentro del paquete.)

**Datos que recoge** (marcar):

- [x] **Información de identificación personal**: las notas y los grupos del estudiante (las notas solo si lo permite en Ajustes), y los nombres de sus profesores y de quien publica en los foros de avisos. Los mensajes de otros estudiantes se guardan sin su nombre.
- [x] **Comunicaciones personales**: mensajes de los foros de sus asignaturas.
- [x] **Contenido del sitio web**: archivos, páginas y avisos de sus asignaturas en el campus.
- [ ] Salud, información financiera, autenticación, ubicación, historial web, actividad del usuario: no.

**Certificaciones** (marcar las tres):

- [x] No vendo ni transfiero los datos de los usuarios a terceros, salvo en los casos de uso aprobados.
- [x] No uso ni transfiero los datos de los usuarios para fines no relacionados con la finalidad única del elemento.
- [x] No uso ni transfiero los datos de los usuarios para determinar la solvencia económica ni para conceder préstamos.

**URL de la política de privacidad:** https://iyangarcia.github.io/virtu-ia/privacidad.html

## Distribución y cuenta

- **Visibilidad:** Pública. **Regiones:** todas (o solo España).
- **Comerciante (trader):** No comerciante (non-trader).
- **Correo de contacto del desarrollador:** iyangarcias@gmail.com (se muestra en la ficha).
