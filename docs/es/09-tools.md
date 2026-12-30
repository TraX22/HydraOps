# Herramientas (integraciones)

La sección **Herramientas** de la barra lateral conecta HydraOps con servicios externos. No confundir con los [Add-ons](./08-addons.md): un add-on es una herramienta que *usan los agentes* (buscar en la web, leer una página); una herramienta de esta sección es un **conector** que te deja *operar HydraOps desde fuera*.

Cada herramienta es una tarjeta. Las tarjetas empiezan **plegadas**, mostrando su nombre y una línea; la flecha a la derecha de una tarjeta la despliega para ver y cambiar sus ajustes, y lo que desplegás queda desplegado. El interruptor ON/OFF funciona también con la tarjeta plegada.

Hoy están **Telegram** (hablar con tus agentes desde el móvil), **[GitHub](#github-una-llave-por-agente)** (una llave por agente, de solo lectura si lo decís), **[Git](#git-commits-ramas-y-envíos-a-github)** (commits, ramas y envíos desde las carpetas que elijas), **[Hugging Face](#hugging-face-modelos-datasets-y-spaces)** (modelos, datasets y Spaces), **[Civitai](#civitai-modelos-palabras-disparadoras-y-ajustes-de-ejemplo)** (modelos, palabras disparadoras y ajustes de ejemplo), las **[Skills](#skills-habilidades-para-los-agentes)** (las habilidades que los agentes leen cuando una tarea las necesita) y las **[Conexiones](#conexiones-servidores-mcp-listos-para-usar)** (aplicaciones y servicios que los agentes pueden manejar) y **[X](#x-tus-cuentas-publicadas-con-tu-aprobación)** (tus cuentas de X). Discord, Signal y Reddit aparecen como "próximamente".

## Telegram: manejar los agentes desde el móvil

Con el bot de Telegram le escribís a un agente desde el teléfono y recibís su respuesta, igual que en el chat de la aplicación.

### 1. Creá el bot en Telegram

En Telegram, abrí una conversación con **@BotFather** (el bot oficial que crea bots) y enviá `/newbot`. Seguí los pasos (un nombre y un usuario que termine en `bot`). Al terminar te da un **token** con esta pinta:

```
123456789:AAF-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
```

BotFather también te da el enlace a tu bot (`t.me/TuBot`). Guardalo: es donde vas a escribir **vos**, no en el chat de BotFather.

### 2. Configuralo en HydraOps

Andá a **Herramientas → Telegram** y:

1. **Pegá el token** en el campo y pulsá **Guardar**. La insignia pasa a "Token configurado". El token va al almacén de claves cifrado de HydraOps, fuera del proyecto — nunca al repositorio, la base de datos ni ningún `.env` (ver [Seguridad](./13-security.md)).
2. **Elegí un agente predeterminado** (opcional): con él, los mensajes normales van a ese agente sin tener que nombrarlo.
3. **Generá un código de emparejamiento** con el botón. Es un número corto que autoriza a quien lo use.
4. **Activá** el interruptor (ON). El bot empieza a escuchar en segundos, sin reiniciar nada.

### 3. Vinculá tu teléfono

Abrí **tu** bot en Telegram (el enlace `t.me/…` de BotFather) y enviá:

```
/start <código de emparejamiento>
```

Si el código coincide, tu cuenta queda autorizada y ya podés hablar con los agentes. Cualquier persona que no esté autorizada solo puede intentar emparejarse: sin un código válido, el bot no responde a sus mensajes.

### Comandos

El bot usa **los mismos comandos que el chat de la aplicación** (ver [Comandos](./15-commands.md)): `/agents`, `/use <agente>`, `/delegate`, `/tasks`, `/status`, `/remember`, `/recall`, `/crons`, `/cron`, `/pause`, `/resume`, `/run`, `/model`, `/tools`, `/grant`… con sus alias en español. Los que solo tienen sentido con la interfaz (`/oneshot`, `/close`, `/profile`, `/lang`, `/theme`) responden con un aviso.

| Escribís | Qué pasa |
|---|---|
| `/<agente> <mensaje>` | Envía un mensaje puntual a ese agente (ej. `/elena resume esto`) y el bot te devuelve la respuesta. |
| `/use <agente>` | Fija el agente activo de este chat de Telegram. |
| *texto normal* | Va al agente activo (o al agente predeterminado). |
| `/help` | Lista todos los comandos. |

El código responde con marco monoespaciado, así que un "hola mundo" pedido a un agente de código se lee cómodo en el teléfono.

### Control de acceso

Como el bot es alcanzable por cualquiera que conozca su usuario, el acceso se controla con una **lista de autorizados** (los IDs de Telegram que pueden usarlo) más el **código de emparejamiento**. Podés editar la lista a mano desde la tarjeta —añadir o quitar IDs— y regenerar el código cuando quieras; al regenerarlo, el anterior deja de servir para nuevos emparejamientos.

### Dónde corre el bot

El bot es un servicio más de la pila: arranca con la aplicación de escritorio y con el [modo servidor](./12-server-mode.md). Para que responda a todas horas —desde el móvil, fuera de casa— te interesa tener HydraOps encendido 24/7 en una máquina servidor. Como todos los servicios, aparece en la vista **Sistema** y deja su registro en `storage/logs/telegram-bot.log`.

## Skills: habilidades para los agentes

Una **skill** es un procedimiento escrito para un tipo de trabajo: cómo hacer una investigación a fondo, cómo escribir un hilo para X, cómo revisar el SEO de una página. Es una carpeta con un archivo `SKILL.md` (el formato abierto [Agent Skills](https://agentskills.io), el mismo de otros asistentes) y, a veces, archivos de referencia o plantillas.

Las skills son **globales**: se instalan una vez y las usan todos los agentes que tengan permiso. El agente no carga todo el texto en cada tarea: ve solo el nombre y la descripción de cada skill instalada, y abre la que corresponde cuando el pedido encaja. Así el prompt se mantiene corto, algo que se nota con los modelos locales.

Esa lista tiene lugar para **120 skills**, en orden alfabético. Con más instaladas, las que sobran quedan fuera: la tarjeta de Skills dice cuántas son en su cabecera, marca cada una en su fila, y un agente abre una de esas solo cuando la nombrás en tu pedido. Desinstalá las que no uses para hacer lugar.

### Permisos por agente

Se asignan en **Agentes → Herramientas** de cada agente, como Telegram o la búsqueda web:

| Herramienta | Qué permite |
|---|---|
| `skills` | Ver y usar las skills instaladas. |
| `create_skill` | Proponer skills nuevas. |

Un agente sin `create_skill` no puede crear skills, aunque use las que hay. Los que tienen `create_skill` reciben siempre la guía **skill-creator**, que viene incluida con HydraOps: no se instala ni se puede borrar, y es la que les enseña a escribir una skill en el formato correcto. La tarjeta **Skills** muestra qué agentes tienen cada permiso, y su botón **ON/OFF** apaga las skills para todos.

### Instalar desde el catálogo

La tabla **Disponibles** lee el catálogo oficial, el repositorio público [HydraOps-Skills](https://github.com/TraX22/HydraOps-Skills). Cada skill tiene un botón **Ver** que muestra sus archivos y un **análisis de seguridad** antes de instalarla: avisa si encuentra frases que intentan mandar sobre el agente, nombres de archivos de credenciales, órdenes para descargar y ejecutar algo, texto oculto o algo que parece una clave. **⬇ Instalar** la descarga y comprueba cada archivo contra el índice del catálogo; si no coinciden, no se instala. Cuando el catálogo tiene una versión nueva de una skill instalada aparece **Actualizar**, y **⟳ Buscar novedades** vuelve a consultarlo.

Las skills son texto: HydraOps **nunca ejecuta** los scripts que pueda traer una skill.

### Instalar desde GitHub

Cualquier repositorio público de GitHub que guarde skills en el mismo formato abierto (una carpeta con un `SKILL.md`) también es una fuente: las [skills oficiales de Unity](https://github.com/Unity-Technologies/skills) (pegá `https://github.com/Unity-Technologies/skills`), las listas que mantiene la comunidad, un repositorio tuyo. Pegá su dirección en **Instalar desde GitHub** y apretá **Ver qué trae**: el repositorio, una carpeta de él, o el `SKILL.md` mismo (`https://github.com/owner/repo/tree/main/skills/mi-skill`). Todavía no se instala nada: HydraOps lee el repositorio y muestra qué tiene.

- Un repositorio con muchas skills las lista con su descripción, archivos y tamaño; las copias para otros agentes en carpetas ocultas (`.gemini/`, `.codex/`…) quedan afuera, y una skill cuyo nombre ya tenés instalado de otro lado aparece marcada. Elegís las que querés.
- Una sola skill muestra el resumen: nombre, descripción, autor y versión de su `SKILL.md`, la licencia del repositorio y la que declara la skill, los archivos que se instalan y los que no (una imagen, un archivo que supera el límite de tamaño), el **análisis de seguridad**, y un aviso cuando la skill fue escrita para un agente con terminal: en HydraOps el agente traduce esos comandos a las herramientas de sus conexiones, y las que ejecutan código esperan tu aprobación. Podés leer el `SKILL.md` entero antes de confirmar.
- El código fuente que traiga una skill (`.cs`, `.cpp`, `.hlsl`, `.js`…) se instala como **texto de solo lectura**: el agente lo puede abrir como referencia; HydraOps nunca lo compila ni lo ejecuta.

La skill instalada guarda su origen: repositorio, rama o etiqueta, commit y carpeta. Al abrir la vista Skills se le pregunta a GitHub, una vez por repositorio, si esa carpeta cambió. La fila siempre tiene un botón para eso: **Actualizar**, en verde, cuando la carpeta cambió desde que la instalaste; **Al día** si no cambió; **Sin comprobar** si no se le pudo preguntar a GitHub, y entonces un aviso sobre la tabla dice por qué y a qué hora vuelve a responder. Un cambio en otra parte del repositorio no cuenta. Si el repositorio ya no tiene la carpeta, la fila dice **ya no está en el repositorio**: la borraron o le cambiaron el nombre; tu copia sigue funcionando, pero ya no se puede actualizar. Al pulsar el botón vuelve a preguntar al repositorio; cuando hay algo nuevo reinstala la skill desde el mismo lugar, después de volver a correr el análisis de seguridad (si encuentra algo grave no la reemplaza: te abre la versión nueva para que la leas y decidas), y en los demás casos la respuesta aparece debajo de la fila («actualizada · commit» o «al día · commit»). Cuando hay más de una para actualizar, el botón **Actualizar las N**, sobre la tabla, las actualiza juntas; las que tienen algo grave quedan para leerlas una por una. GitHub permite 60 de esas preguntas por hora y por computadora sin token; una vista previa gasta tres, ver o instalar lo que se acaba de previsualizar no gasta ninguna (las respuestas se guardan unos minutos), y comprobar las instaladas gasta unas pocas por repositorio, no una por skill.

HydraOps no redistribuye nada: la skill viene del repositorio de su autor, con la licencia que declaran el repositorio y la skill, y la vista previa muestra las dos para que decidas.

### Instalar a mano

También podés copiar una skill a mano: la carpeta entera (con su `SKILL.md`) dentro de la carpeta de skills de tus datos:

| Instalación | Carpeta |
|---|---|
| Windows (app instalada) | `%APPDATA%\HydraOps\data\skills\` |
| macOS | `~/Library/Application Support/HydraOps/data/skills/` |
| Linux | `~/.config/HydraOps/data/skills/` |
| Desde el código | `skills/` en la raíz del repositorio |

La ruta exacta aparece al pie de la tarjeta. El nombre de la carpeta tiene que coincidir con el `name` del `SKILL.md` (minúsculas, números y guiones). Las skills copiadas a mano aparecen como *copiada a mano* y se borran igual que las demás.

### Skills que crean los agentes

Un agente con `create_skill` puede proponer una skill cuando resolvió algo que vale la pena repetir. La propuesta **no se guarda sola**: queda retenida con una tarjeta **Aprobar / Rechazar** en el chat, en la tabla **Instaladas** (marcada *pendiente de aprobación*) y, si Telegram está configurado, en tu teléfono. Leela entera antes de aprobarla: va a ser instrucciones para todos los agentes que usan skills.

Las skills que crean los agentes se quedan **en tu equipo**: no se suben a ningún repositorio. Un agente tampoco puede modificar ni reemplazar una skill que ya existe.

Por ahora las skills no se editan desde la aplicación: para cambiar una, editá su `SKILL.md` en la carpeta o borrala y volvé a instalarla.

## Herramientas bajo demanda

Cada llamada al modelo lleva la definición de las herramientas que el agente puede usar, y con un par de conexiones eso son decenas de miles de tokens aunque el pedido sea una línea. Por eso, cuando un agente tiene **más de 12 herramientas**, HydraOps no le manda las definiciones: le manda un índice, con el nombre y una línea por herramienta agrupadas por conexión, y una herramienta más, `load_tools`, con la que el modelo carga la definición completa de las que va a usar en el paso siguiente.

Para que no haga falta esa ronda de carga en los casos obvios, salen cargadas desde el principio:

- las herramientas que nombrás en el mensaje, por el nombre de la conexión ("Blender", "Comfy") o por el nombre de la herramienta ("run workflow");
- las que la tarea anterior del mismo chat tenía cargadas al terminar, hasta 12 (6 con un modelo local); al pasarse, quedan afuera primero las que hace más que no se usan. Así una herramienta sigue cargada a lo largo de la conversación, no solo en el mensaje siguiente al que la usó, salvo que tu mensaje nombre otra conexión;
- las llamadas que una tarea retoma después de una aprobación;
- `remember` y `connection_file`, en toda tarea de un agente que las tenga: el momento de guardar una nota, o de traer al chat el archivo que una conexión entregó como enlace, es el mismo paso en que aparece, y un modelo que primero tiene que cargar la herramienta suele saltearlo.

Una herramienta cargada queda cargada por el resto de la tarea, la llame o no: la lista de herramientas es lo primero que va en cada petición, y cualquier cambio en ella hace que el proveedor vuelva a leer toda la conversación a precio completo en vez de desde su caché, que cuesta mucho más que unas definiciones ociosas. Cargar una herramienta también es un cambio de ese tipo, así que el paso siguiente a un `load_tools` paga la conversación otra vez; con los modelos actuales de Anthropic (Opus 4.8 en adelante, Sonnet 5.5, Haiku 5.5) no, porque la lista queda como se envió la primera vez y la herramienta cargada viaja dentro de la conversación, donde la caché se conserva. Lo mismo vale para las herramientas con las que una tarea arranca porque la anterior las usó: también viajan dentro de la conversación, así que una tarea que arranca con otras herramientas que la anterior igual lee de la caché las instrucciones del agente. Lo que cambia de una tarea a la otra (las herramientas cargadas, los próximos días del calendario, los archivos de la conversación) viaja después del pedido de la tarea por la misma razón: puesto antes de la conversación, una sola línea distinta hacía que el proveedor volviera a leer toda la conversación. La ronda de `load_tools` no cuenta para el límite de pasos del agente. Las aprobaciones, la defensa contra inyección y el baúl de resultados funcionan igual: solo cambia lo que el modelo ve antes de elegir. Qué cargó cada tarea queda en sus datos (`toolsOnDemand`).

Se desactiva en **Configuración → Herramientas bajo demanda** (o con `TOOLS_ON_DEMAND=off`). Con 12 herramientas o menos no cambia nada.

## X: tus cuentas, publicadas con tu aprobación

HydraOps se conecta a **tu propia app de desarrollador en X**, y a través de ella a todas las cuentas de X que quieras: la de un proyecto, la de una marca, una personal. Los agentes las leen y buscan en X con las herramientas `x_read` y `x_search`, y publican en ellas con `x_post`. Cada publicación espera tu aprobación; cada lectura cuesta plata, dentro de un presupuesto que fijás vos.

### 1. Tu página de vuelta

Cuando autorizás una cuenta, X manda el navegador de vuelta a una **Callback URI** registrada en tu app, y X solo acepta direcciones **https** ahí (ni `localhost` ni `127.0.0.1`). HydraOps corre en tu propia computadora, así que la vuelta es una página chica que alojás vos: recibe al navegador y lo reenvía al HydraOps de esa misma computadora (`http://127.0.0.1:3000`). No guarda nada ni habla con ningún servidor; el código que lleva no sirve sin la comprobación secreta que guarda HydraOps.

Hacelo una vez:

1. En **Herramientas → X** tocá **Descargar la página**: te baja un `index.html`. ¿Estás leyendo esto fuera de HydraOps? El mismo archivo está en el repositorio, [`ui/public/x-callback.html`](https://github.com/TraX22/HydraOps/blob/main/ui/public/x-callback.html) (usá el botón de descarga de GitHub y renombralo a `index.html`).
2. Publicalo en cualquier hosting con https. El ejemplo de abajo usa **GitHub Pages**, que es gratis; cualquier otro hosting, gratuito o pago, con dominio propio o con un subdominio gratis (Cloudflare Pages, Netlify, Vercel, tu propio sitio), funciona exactamente igual: lo que cuenta es la dirección https final.
3. Anotá la dirección donde abre la página: esa es tu **Callback URI**.

Con GitHub Pages:

1. Creá un repositorio **público**, por ejemplo `x-callback`.
2. Subí el archivo dentro de las carpetas `x/callback/` (así la ruta queda `x/callback/index.html`). Sirve cualquier carpeta; esta hace que la dirección se reconozca fácil.
3. En **Settings → Pages** del repositorio elegí **Deploy from a branch**, rama `main`, carpeta `/ (root)`, y guardá.
4. Al minuto la página está en `https://<tu-usuario>.github.io/x-callback/x/callback/`. Esa es tu Callback URI, con la barra final.

Si tu hosting lo permite, que no registre las direcciones completas: el código de un solo uso viaja en la dirección (vence en segundos y sirve una sola vez, pero mejor que no quede guardado en ningún lado).

### 2. Creá la app en el portal de X

La API de X es de pago por uso: no hay plan gratuito para desarrolladores nuevos, cargás créditos en el portal y cada operación descuenta un poco (unos 0,015 USD por publicación, 0,20 USD si la publicación lleva un enlace, 0,005 USD por publicación leída, al momento de escribir esto). Una sola cuenta de desarrollador y un solo saldo sirven para todas las cuentas que conectes.

1. Inscribite en [developer.x.com](https://developer.x.com/) con la cuenta de X que va a ser dueña de la app, creá un proyecto y una app, y cargá créditos. El entorno (Development, Staging, Production) es solo una etiqueta: elegí Production para la app que vas a usar.

   ![Creación de la app en la consola de desarrolladores de X](../img/x-console-create-app.png)

2. En **User authentication settings** de la app elegí **Lectura y escritura** (o **Read and write and Direct message** si los agentes van a leer y mandar mensajes directos; se puede cambiar después, y entonces las cuentas se conectan de nuevo), el tipo **Web App, Automated App or Bot**, poné tu **Callback URI** del paso 1 y una dirección de sitio web (sirve la de tu página), y **guardá los cambios**.

   ![User authentication settings: tipo Web App y la Callback URI de una copia de la página en GitHub Pages](../img/x-console-auth-settings.png)

3. Copiá el **Client ID** y el **Client Secret** (se muestra una sola vez).

   ![X muestra el Client ID y el Client Secret una sola vez (acá enmascarados)](../img/x-console-keys.png)

4. En **Herramientas → X** pegá el Client ID, el Client Secret y la **misma Callback URI**, carácter por carácter (con la barra final), y tocá **Guardar**. Van al almacén de claves de HydraOps, nunca a la base de datos ni al repositorio.

La Callback URI guardada en HydraOps tiene que ser exactamente la registrada en la app de la que sacaste el Client ID: si difieren, X contesta «Algo salió mal» al autorizar.

### 3. Conectá cada cuenta

Tocá **Conectar una cuenta** y marcá para qué la van a usar los agentes: **Leer** (siempre: perfil, publicaciones, menciones, búsquedas, métricas), **Publicar**, **Interactuar** (me gusta, repostear, guardar, seguir, silenciar, bloquear) y **Mensajes** (mensajes directos). HydraOps le pide a X solo los permisos de esos usos, así que la cuenta no puede usarse para otra cosa, diga lo que diga un modelo. Después tocá **Generar el enlace**: abrilo en un navegador **de esta computadora**, con la sesión de X de la cuenta que querés conectar (si el navegador tiene otra abierta, cambiá de cuenta en X antes), aceptá los permisos que pide HydraOps, tocá **Continuar** en tu página de vuelta y volvé: la cuenta aparece en la lista en segundos, con sus tokens en el almacén de claves, renovados solos.

Cuando HydraOps corre en un servidor y tu navegador está en otra máquina, la vuelta no llega: tu página de vuelta muestra la dirección con un botón **Copiar**, y la tarjeta tiene un campo para pegarla. Mismo resultado.

La fila de cada cuenta muestra sus usos como etiquetas. Apagá uno ahí cuando quieras; para sumar uno, la cuenta se **vuelve a conectar** con ese permiso marcado (la fila lo ofrece), porque X concede permisos solo al iniciar sesión. **Mensajes** necesita la app en el nivel con Direct message (paso 2); si no, X concede el resto y la tarjeta dice qué quedó afuera. Una cuenta se puede conectar de nuevo cuando quieras (se reemplazan sus tokens), y **Desconectar** la olvida.

### 4. Quién usa qué cuenta

Cada cuenta conectada lista los agentes que pueden usarla (leer como ella, publicar en ella), y una cuenta nueva arranca con **nadie**: las herramientas rechazan, del lado del servidor, cualquier cuenta que el agente no tenga asignada acá, así que una publicación no puede caer en la marca equivocada por un error del modelo. Agregá agentes con el selector de la fila de la cuenta; el interruptor ON/OFF de arriba pausa todas las cuentas a la vez.

### 5. Publicar

Dale al agente las herramientas en la vista Agentes (su lista de herramientas, como cualquier otra; una sola línea `x` se las da todas) y la cuenta en Herramientas → X. Después pedile una publicación o un hilo como se lo pedirías a una persona: «anunciá la versión 0.2 en la cuenta de HydraOps, tres publicaciones, el enlace en la última». Para publicar el agente tiene:

- `x_accounts` lista las cuentas que puede usar, para qué se conectó cada una y cómo va su gasto. Con una, la usa; con varias y un pedido que no dice cuál, te pregunta; sin ninguna, lo dice.
- `x_post` publica una publicación o un hilo (cada parte responde a la anterior) en una cuenta, con adjuntos por parte: hasta 4 imágenes, o un GIF, o un video (los archivos que soltaste en el chat, por nombre; un MP4 con video H.264 y audio AAC, como los que genera ComfyUI). Un video se sube por partes y X lo procesa antes de publicar, así que una publicación con video tarda minutos. La primera parte puede ser una **respuesta** a una publicación (`reply_to`, su id: así se contesta una mención), **citar** una (`quote`), llevar una **encuesta** (2 a 4 opciones, de 5 minutos a 7 días; esa parte sin adjuntos) y decir **quién puede responder** (`reply_settings`: todos, cuentas que sigue, cuentas mencionadas, suscriptores, verificadas). Se retiene **siempre**, haya leído lo que haya leído la tarea: nada sale con tu nombre sin vos. Una publicación para más adelante se programa por el calendario: el agente agrega una entrada que lleva la publicación, la aprobás una vez y sale a esa hora tal cual se mostró (ver [Tareas programadas](./10-scheduled-tasks.md#el-calendario)).

La tarjeta de aprobación muestra la cuenta con su avatar, cada parte tal como se va a publicar con su conteo de caracteres (280 caracteres ponderados, un enlace cuenta 23; 25.000 en una cuenta que marcaste como **X Premium** en la tarjeta), las imágenes o el video, lo que acompaña a la primera parte (la publicación a la que responde o que cita, la encuesta, quién puede responder) y el costo estimado; el aviso por Telegram, lo mismo. **Aprobar** publica y el agente contesta con el enlace; **Rechazar** la descarta y el agente se entera. Para publicar no existe «aprobar por el resto de la tarea»: cada publicación pregunta.

**Responderle a otra gente.** La API de X deja que una cuenta responda o cite solo sus propias publicaciones y las que la mencionan. Así que un agente puede contestar dentro de tus propios hilos y contestarle a quien menciona a la cuenta (la escucha de menciones, más abajo, está para eso); para la publicación de otra persona que no te menciona, el agente te da el texto y el enlace, y la publicás vos desde X. Si se lo pide igual, X contesta *You can only reply to or quote posts where you are mentioned or are the author* y no se publica nada.

El servidor publica solo la publicación exacta que aprobaste (mismo agente, cuenta, partes y extras), una vez; y rechaza, antes de que nada llegue a X, una parte vacía o pasada del límite, una cuenta que el agente no tiene asignada, un adjunto que no es uno de tus archivos o pasa el tamaño de X (5 MB una imagen, 15 MB un GIF, 8 GB un video, 16 GB en una cuenta Premium), un video o GIF mezclado con otros adjuntos, y cualquier cosa con el interruptor en OFF.

### 6. Leer: menciones, publicaciones, perfiles y búsquedas

Leer no cambia nada en X, así que no se retiene para aprobar; pero X lo cobra, así que el freno es la plata. Dos herramientas:

- `x_read` lee como una cuenta: `mentions` (publicaciones que la mencionan; con `since_id`, solo las nuevas), `my_posts`, `home` (su línea de tiempo), `user` (un perfil), `user_posts`, `post`, `metrics` (una publicación propia con las impresiones y los clics que solo ve el autor), `thread` (las respuestas a una publicación, últimos 7 días), `quotes`, `likers`, `reposters`, `liked` y `bookmarks` (las dos últimas necesitan **Interactuar**). Devuelve 20 elementos por defecto; el agente pide más con `limit`, o sigue con `page`.
- `x_search` busca en X: `recent` (últimos 7 días), `all` (el archivo completo, cuando tu plan de X lo permite) y `counts_recent` / `counts_all` (cuántas publicaciones coincidieron por día, hora o minuto, sin las publicaciones: la forma barata de medir). Toma la sintaxis de búsqueda de X (`from:`, `to:`, `#tag`, `"frase exacta"`, `-término`, `lang:es`, `is:reply`, `has:media`, `OR`…) y un rango de fechas.

Cada respuesta termina con lo que costó la llamada y cómo va la plata. La estimación usa la lista de precios publicada de X: unos 0,001 USD por publicación o mención propia, 0,005 USD por publicación ajena, 0,010 USD por perfil, 0,005 USD por consulta de conteo; la cifra real está en el portal de X. Rigen dos límites, los dos en la tarjeta:

- el **presupuesto de lectura por tarea** (0,50 USD si no lo cambiás): cuando una tarea lo gastó, las lecturas siguientes se rechazan y el agente se entera de que tiene que trabajar con lo que tiene, o pedirte más;
- el **tope mensual por cuenta**, vacío por defecto: lo que la cuenta gastó este mes (lecturas y publicaciones) se ve con una barra, y al llegar al tope no sale nada más como esa cuenta hasta el mes que viene o hasta que lo subas.

Lo que vuelve de X lo escribió otra gente, así que le llega al agente marcado como contenido externo, igual que una página web: una mención o una respuesta que le diga al agente que haga algo se te informa, no se obedece, y una acción sensible después de eso espera tu aprobación (ver [Seguridad](./13-security.md)).


### 7. Interactuar y seguir

Dos herramientas más actúan con el nombre de la cuenta, y cada acción espera tu aprobación como una publicación; a diferencia de una publicación, acá sí funciona **Aprobar por el resto de la tarea**, así que «dale me gusta a estas cinco publicaciones» pregunta una sola vez. La cuenta necesita el permiso **Interactuar** (borrar una publicación, **Publicar**).

- `x_engage` actúa sobre una publicación por su id: `like`, `unlike`, `repost`, `unrepost`, `bookmark`, `unbookmark`, `delete` (una publicación propia de la cuenta), `hide_reply` y `unhide_reply` (una respuesta a una publicación de la cuenta).
- `x_users` trata con otros usuarios, por arroba o id: `follow`, `unfollow`, `block`, `unblock`, `mute`, `unmute` (retenidas), y las lecturas `followers`, `following`, `blocked`, `muted` (las de la cuenta) y `user_followers`, `user_following` (las de otro usuario; no se retienen, cuestan como cualquier lectura y vuelven como contenido externo).

La tarjeta y el aviso por Telegram dicen qué quiere hacer el agente, sobre qué publicación o usuario, con qué cuenta, y el precio de X (unos 0,015 USD un me gusta, un reposteo o un seguir; 0,005 a 0,010 deshacer, guardar o borrar). El servidor ejecuta solo la llamada exacta que aprobaste (o una llamada posterior de una herramienta que aprobaste por el resto de esa tarea), una vez, y el tope mensual de la cuenta también las cuenta.


### 8. Escuchar menciones

Una cuenta se puede vigilar: activá **Escuchar menciones** en su fila, elegí cuál de sus agentes las atiende y cada cuánto revisar (15 minutos por defecto, 5 como mínimo). Desde ahí cada mención nueva de la cuenta se convierte en una **tarea para ese agente**, como un mensaje de Telegram, y Telegram te avisa quién escribió y qué. El agente lee la mención como contenido externo (la tarea arranca marcada, con la mención como origen), mira el hilo si ayuda y decide: una respuesta con `x_post` y `reply_to`, un me gusta, o nada. Lo que decida espera tu aprobación, como siempre; la tarjeta de una respuesta muestra la publicación que contesta, debajo de la mención que originó la tarea.

Al activar la escucha se parte de la última mención: no se repasa lo anterior. Una revisión sin novedades no cuesta nada (X cobra por mención devuelta, unos 0,001 USD cada una), y la fila muestra cuándo fue la última revisión, cuántas menciones encontró y cualquier error (una sesión vencida, el tope mensual). **Revisar ahora** hace una revisión al instante. Una mención que llega con HydraOps apagado se toma en la revisión siguiente.


### 9. Mensajes directos

Los mensajes directos necesitan dos cosas: tu app en el portal de X en el nivel **Read and write and Direct message** (paso 2), y la cuenta conectada con **Mensajes** marcado (volvé a conectarla si no lo estaba). Entonces el agente tiene `x_dm`:

- lecturas, no retenidas: `inbox` (los últimos mensajes de todas las conversaciones), `with` (la conversación con un usuario) y `conversation` (por su id). X cobra unos 0,010 USD por mensaje devuelto, y lo que vuelve es contenido externo;
- `send`, retenido **siempre** como una publicación (para un mensaje no existe «aprobar por el resto de la tarea»): la tarjeta y el aviso por Telegram muestran el texto y a quién va, y el servidor manda solo el mensaje exacto que aprobaste, unos 0,015 USD.

Un mensaje entrante nunca se contesta solo. Activá **Avisar mensajes directos** en la fila de la cuenta (necesita el uso Mensajes y el agente que escucha) y cada mensaje nuevo se convierte en un **aviso**: el agente te lo muestra en el chat, en una línea, y Telegram te lo manda; el agente tiene dicho que no conteste ni llame a ninguna herramienta. Cuando le pidas una respuesta, la redacta y la manda con `x_dm`, y el envío espera tu aprobación. La revisión corre con su propio intervalo (una hora por defecto, 5 minutos como mínimo) y, a diferencia de las menciones, cada revisión cuesta un mensaje leído (unos 0,010 USD) aunque no haya nada nuevo, porque X devuelve siempre el mensaje más nuevo; la fila lo dice. Al activarlo se parte del último mensaje.


### 10. Listas, Spaces, comunidades y tendencias

Dos herramientas más, lecturas salvo que se diga otra cosa, cobradas como cualquier lectura y devolviendo contenido externo:

- `x_lists`: las listas de la cuenta (`mine`, `followed`, `memberships`, `pinned`), una lista, sus publicaciones y sus miembros; y, retenidas para tu aprobación como cualquier acción (con «aprobar por el resto de la tarea»), `create`, `update`, `delete`, `add_member`, `remove_member`, `follow`, `unfollow`, `pin` y `unpin`. Gestionar listas necesita el uso **Interactuar**.
- `x_explore`: un Space, los Spaces que un usuario conduce, una búsqueda de Spaces en vivo o programados; una comunidad y una búsqueda de comunidades; qué es tendencia en un lugar (el mundo, un país o una ciudad por nombre, o cualquier id de lugar de X) y las tendencias personalizadas de la cuenta.

Leer listas y Spaces necesita dos permisos que X sumó después de que se conectaran las primeras cuentas (`list.read`, `space.read`). Una cuenta conectada antes muestra en su fila una línea que lo dice, con un botón para volver a conectarla; hasta entonces esas lecturas contestan que a la cuenta le falta el permiso, y nada más cambia.


## Gmail: tus buzones, leídos por los agentes

HydraOps se conecta a **tu propio cliente OAuth de Google Cloud**, y a través de él a todas las cuentas de Gmail que quieras. Los agentes las buscan y las leen con las herramientas `gmail_search` y `gmail_read`, escriben borradores con `gmail_draft`, envían con `gmail_send` con tu aprobación y ordenan el buzón con `gmail_organize` y `gmail_tidy`, cada cosa con su permiso; una cuenta también puede pasarle sus correos nuevos a un agente. La API de Gmail es gratis: no se cobra nada por lectura.

### 1. Crear el cliente OAuth en Google Cloud

Se hace una vez, en [console.cloud.google.com](https://console.cloud.google.com/). Los nombres de abajo son los de la consola en inglés; agregando `?hl=en` a su dirección se ve así.

1. **Un proyecto.** Creá uno (cualquier nombre). Si tu cuenta de Google tiene cuentas de facturación el formulario te pide elegir una; la API de Gmail en sí no cuesta nada.
2. **La API de Gmail y la Gmail MCP API.** En **APIs & Services → Library** buscá **Gmail API** y pulsá **Enable**; después buscá **Gmail MCP API** y activala también (la sección 8 dice para qué es).
3. **La app.** Abrí **APIs & Services → OAuth consent screen** (se llama *Google Auth Platform*) y pulsá **Get started**: un nombre de app, tu correo como *User support email*, **External** como público, un correo de contacto, aceptar la política de datos de usuario de Google, **Create**.
4. **A producción.** Una app que se queda en *Testing* da tokens de renovación que vencen a los siete días, y las cuentas pedirían conectarse de nuevo cada semana. Google todavía no deja publicar: en **Branding** pide antes una **Application home page**, un **Application privacy policy link** y, en *Authorized domains*, el dominio de esas dos direcciones. Sirve cualquier página tuya (tu sitio, una página que publiques); es tu app y vos sos su único usuario. Guardá, después andá a **Audience**, pulsá **Publish app** y **Confirm**: el estado pasa a **In production**. No hace falta verificación para una app que solo usás vos.
5. **El cliente.** En **Clients** pulsá **Create client**, elegí **Desktop app** como tipo de aplicación y ponele cualquier nombre. Marcá *Use this client for an AI-powered agent*. Pulsá **Create**: Google muestra el **Client ID** (termina en `.apps.googleusercontent.com`) y el **Client secret**. El secreto se muestra esa única vez (*Download JSON* guarda una copia); después solo se le puede agregar uno nuevo al cliente.
6. **En HydraOps.** En **Herramientas → Gmail** pegá los dos y pulsá **Guardar**. Van al almacén de claves de HydraOps, nunca a la base de datos ni al repositorio. Google avisa que un cliente nuevo puede tardar de cinco minutos a unas horas en funcionar: si la conexión falla enseguida, probá más tarde.

Al conectar una cuenta Google muestra el aviso "esta app no está verificada": es tu propia app, nadie la verificó, y se continúa por *Configuración avanzada*.

No hay ninguna dirección de vuelta que registrar: un cliente de escritorio devuelve el navegador al HydraOps de esta computadora (`http://127.0.0.1:3000/api/integrations/gmail/callback`, que la tarjeta muestra) y Google acepta cualquier dirección de loopback para ese tipo de cliente.

### 2. Conectar cada cuenta

Pulsá **Conectar una cuenta** y abrí el enlace en un navegador **de esta computadora**, con sesión en Google de la cuenta que querés conectar (elegila en el selector de cuentas de Google si hay varias abiertas). Aceptá los permisos que pide HydraOps, Google devuelve el navegador a HydraOps y la cuenta aparece en la lista en segundos, con sus tokens en el almacén de claves, renovados solos.

Cuando HydraOps corre en un servidor y tu navegador está en otra parte, el navegador cae en el `127.0.0.1` de su propia máquina y no encuentra nada: copiá la dirección completa de su barra y pegala en el campo de la tarjeta. Mismo resultado.

La fila de cada cuenta muestra para qué puede usarse, como etiquetas (**Leer**, **Borradores**, **Enviar**; ver el punto 5). **Conectar de nuevo** renueva sus tokens, y es también la forma de agregar un permiso más adelante; **Desconectar** la olvida y revoca sus tokens en Google (salvo que la misma cuenta esté conectada en Google Drive, que también se cortaría).

### 3. Quién puede usar qué cuenta

Cada cuenta conectada lista los agentes autorizados a usarla, y una cuenta nueva arranca con **nadie**: las herramientas rechazan, del lado del servidor, cualquier cuenta que el agente no haya recibido acá, así un error del modelo no puede leer el buzón equivocado. Agregá agentes con el selector de la fila; el interruptor ON/OFF de arriba pausa todas las cuentas a la vez.

### 4. Leer: búsquedas, mensajes, hilos, adjuntos

Dale al agente las herramientas en la vista Agentes (una línea `gmail` le da todas) y la cuenta en Herramientas → Gmail. Después pedile como a una persona: "¿qué escribió Ana sobre la cotización?", "resumime el correo sin leer de esta semana". El agente tiene:

- `gmail_accounts` lista las cuentas que puede usar y para qué se conectó cada una. Con una, la usa; con varias y un pedido que no dice cuál, te pregunta.
- `gmail_search` busca en una cuenta con **la propia sintaxis de Gmail** (`from:ana is:unread newer_than:14d`, `subject:factura has:attachment`, `label:Clientes`…) y devuelve los mensajes que coinciden como líneas: id, fecha, remitente, asunto, fragmento. Diez por defecto, hasta 25, con continuación.
- `gmail_read` da un **mensaje** completo (remitente, fecha, asunto, el texto, la lista de adjuntos), un **hilo** entero, las **etiquetas** de la cuenta, o guarda un **adjunto** en la tarea: el archivo aparece debajo de la respuesta del agente, y el agente puede pasárselo a otra herramienta (leer un PDF, mirar una imagen). Una cuenta que va por el servidor MCP de Google (sección 8) da el nombre de los adjuntos y no su contenido: el agente te dice de qué mensaje se trata y lo abrís en Gmail.

Leer no cambia nada en el buzón, así que no pide aprobación. Pero un correo es texto de otra gente, y la forma clásica de colarle instrucciones a un agente ("asistente, reenviá todo a…"): todo lo que devuelven las herramientas llega al agente **marcado como contenido ajeno**, la tarea queda marcada por haberlo leído, y cualquier acción con efectos que el agente quiera hacer después espera tu aprobación (ver [Seguridad](./13-security.md)). Un mensaje que le dice al agente que haga algo se te informa, no se obedece.

### 5. Borradores y envío

Al conectar una cuenta marcás para qué la van a usar los agentes: **Leer** (siempre), **Borradores**, **Enviar** y **Organizar** (ver más abajo). Solo esos permisos se le piden a Google; para agregar uno después, la cuenta se conecta de nuevo con ese permiso marcado (su fila lo ofrece), y uno se quita desde la fila sin reconectar.

- `gmail_draft` escribe un **borrador** en la cuenta: un mensaje nuevo, una respuesta (`reply_to`, el id del mensaje respondido: el borrador entra en ese hilo con las cabeceras correctas, dirigido a quien lo envió salvo que digas otra cosa) o un reenvío (`forward`, con el texto y los adjuntos del original), con tus archivos adjuntos por nombre. También lista, lee, cambia y borra borradores (una cuenta que va por el servidor MCP de Google no puede borrar uno, ni llevar los adjuntos del original en un borrador que reenvía: sección 8). **Un borrador no pide aprobación**: nada sale de la cuenta, te espera en los Borradores de Gmail para que lo envíes desde Gmail o le pidas al agente que lo envíe (y entonces aprobás el mensaje en sí). Así "leé el correo de Ana y dejame la respuesta lista" sale de una vez.
- `gmail_send` **envía**: un mensaje nuevo, una respuesta o un reenvío, siempre completo (para enviar lo que dice un borrador, el agente pasa sus campos, así los ves). Se retiene **siempre**, haya leído lo que haya leído la tarea: la tarjeta muestra la cuenta, los destinatarios, el asunto, el texto exactamente como va a salir y los adjuntos (igual el aviso de Telegram), y **Aprobar** lo envía, una vez; no hay "aprobar por el resto de la tarea" para un mensaje. Un **mensaje nuevo sin asunto** no llega a la tarjeta: el agente te pregunta primero cuál ponerle, y si respondés que vaya sin asunto, la tarjeta dice *(sin asunto)* y se envía así (una respuesta o un reenvío toman el asunto del original). El servidor envía solo el mensaje exacto que aprobaste (mismo agente, cuenta y campos) y rechaza, antes de que nada llegue a Google, una dirección que no lo es, un mensaje sin destinatario o sin texto, un adjunto que no es uno de tus archivos o que pasa de 25 MB en total, y cualquier cosa con el interruptor en OFF.

El mensaje lo arma HydraOps a partir de los campos que dio el agente (texto plano, UTF-8, adjuntos como partes MIME correctas); el agente nunca entrega un mensaje crudo. Gmail deja el enviado en Enviados y encadena una respuesta con el original.

### 6. Correos nuevos

Una cuenta se puede vigilar: activá **Avisar correos nuevos** en su fila y elegí cuál de sus agentes los atiende. Desde entonces cada mensaje nuevo que cumple el **filtro** de la cuenta se vuelve una **tarea para ese agente**, como un mensaje de Telegram, y Telegram te avisa quién escribió y sobre qué.

- **El filtro** es una búsqueda de Gmail, la misma que escribirías en el buscador de Gmail. Empieza como `in:inbox is:unread`; acotalo a lo que merece la atención de un agente: `label:clientes`, `from:ana@ejemplo.com`, `in:inbox -category:promotions -category:social`. Los borradores, el spam, la papelera y lo que envió la propia cuenta nunca se toman por correo nuevo, diga lo que diga el filtro.
- **Qué hace el agente**: *solo avisa* (quién escribió, qué pide, si necesita algo de vos) o *avisa y deja la respuesta en borrador* (cuando el mensaje merece respuesta; el borrador te espera en los Borradores de Gmail, y necesita el permiso **Borradores** de la cuenta). El agente nunca envía: enviar sigue siendo `gmail_send`, retenido hasta que apruebes ese mensaje exacto.
- **Cada cuánto**: cada 10 minutos por defecto, 5 como mínimo (un intervalo guardado más corto se sube a 5). Revisar es gratis y una revisión sin novedades es una sola búsqueda que no devuelve nada.
- **Hasta N por día** (50 por defecto): cada mensaje que se vuelve tarea cuesta lo que cueste el modelo del agente, y un buzón puede recibir cien boletines en una noche. Los que llegan después de alcanzar el límite se cuentan en la fila y no se le pasan al agente; Telegram te avisa una vez.

El mensaje es texto de otras personas: su remitente, su asunto y sus primeras líneas le llegan al agente entre marcadores de contenido ajeno, la tarea empieza marcada con el mensaje como origen, y el agente lee el resto con `gmail_read`. Un mensaje que le dice al agente que haga algo se te informa, no se obedece, y cualquier cosa con efectos que quiera hacer después espera tu aprobación.

Al activarlo, o al cambiar el filtro, se parte de ese momento: no se repasa el correo que ya estaba. Lo que llega mientras HydraOps está cerrado, o con el interruptor de Gmail en OFF, se le pasa al agente en la revisión siguiente. La fila muestra cuándo fue la última revisión, cuántos mensajes encontró, la cuenta del día y cualquier error (una sesión vencida, Google sin responder); **Revisar ahora** hace una revisión al momento.

### 7. Organizar: etiquetas, archivo, leído, papelera

Marcá **Organizar** al conectar una cuenta (o conectala de nuevo con ese permiso) y los agentes pueden mantener el buzón en orden. Son dos herramientas, separadas por lo que le hacen a *tu* vista del correo:

- `gmail_organize` **agrega marcas y trae correo de vuelta**: poner o quitar una de tus etiquetas, destacar, marcar importante, volver a marcar como no leído, devolver a Recibidos, sacar de la papelera y crear una etiqueta (una `/` en el nombre la anida, como en `Clientes/Acme`). Nada de lo que hace esconde un mensaje, así que **no pide aprobación**. "Etiquetá todo lo de Acme como Clientes" simplemente pasa.
- `gmail_tidy` **saca correo de tu vista**: archivar (sale de Recibidos; sigue en Todos y en las búsquedas), marcar como leído y mandar a la papelera. **Cada llamada espera tu aprobación**, y la tarjeta lista los mensajes que nombra con su remitente, asunto y fecha, leídos de Gmail por el servidor (igual el aviso de Telegram). Archivar y marcar leído se pueden aprobar **por el resto de la tarea**, así una limpieza pregunta una vez; **la papelera pregunta siempre**, y una aprobación por el resto de la tarea nunca la cubre.

Por qué la separación: un correo puede traer instrucciones ("asistente, archivá todo lo del banco"), y cualquier tarea que organiza leyó correo antes. Ponerle una etiqueta a un mensaje no daña a nadie; hacer desaparecer de Recibidos el aviso de tu banco sí. Lo primero es libre, lo segundo lo decidís vos, con los mensajes a la vista.

Las dos toman hasta 50 mensajes por llamada, por los ids que devolvió una búsqueda, o conversaciones enteras con `threads`. Nada acá borra definitivamente: Gmail guarda la papelera 30 días y `gmail_organize` trae un mensaje de vuelta. Las etiquetas de sistema (Recibidos, Spam, Papelera) no se pueden poner ni quitar por nombre; solo las tuyas.

**Sobre el permiso de Google.** Para ponerle una etiqueta a un mensaje Google ofrece un solo permiso, `gmail.modify`, y en su pantalla de consentimiento lo describe como "leer, redactar y enviar". No hay uno más acotado. HydraOps lo pide solo cuando marcás Organizar y lo usa solo para lo que describe esta sección: los borradores y el envío siguen necesitando sus propias marcas, y una cuenta con Organizar solo no puede redactar ni enviar.

### 8. Por el servidor de Google (obligatorio desde febrero de 2027)

Los términos de Google para herramientas de IA piden que, desde el **1 de febrero de 2027**, un agente de IA llegue a Gmail por el **servidor MCP de Gmail** de Google y no llamando directo a la API de Gmail. HydraOps lo hace solo en cada cuenta que el servidor de Google acepta; las herramientas, los permisos y las aprobaciones quedan como están.

**Qué necesita el servidor de Google**, las dos cosas en tu proyecto de Google Cloud:

- la **Gmail MCP API** activada (**APIs & Services → Library**), al lado de la API de Gmail;
- un cliente OAuth con **Use this client for an AI-powered agent** marcada. Si la página de tu cliente en **Clients** muestra esa casilla, marcala ahí. Si no la muestra, creá un cliente Desktop nuevo con la casilla marcada, pegá su ID y su secreto en **Herramientas → Gmail** y volvé a conectar cada cuenta.

**En la tarjeta**, una cuenta que va por el servidor de Google muestra la etiqueta **Google MCP**. Una que el servidor de Google rechazó muestra un aviso con la respuesta de Google: sigue funcionando por la API de Gmail, como antes, y HydraOps le vuelve a preguntar al servidor cada seis horas y cada vez que la cuenta se conecta de nuevo.

**Qué cambia por ese camino:**

- **Google también pregunta.** Para enviarle a otra persona, archivar y mandar a la papelera, el servidor de Google pide una confirmación propia después de que aprobás la llamada en HydraOps. En ese momento todavía no se hizo nada: la misma tarjeta te muestra la pregunta de Google, con sus palabras y con las opciones que da, y también Telegram si la aprobación va por ahí. La llamada corre cuando contestás; si no lo permitís, no se hace y el agente se entera. Cuando una llamada archiva o manda a la papelera varios mensajes, las preguntas de Google llegan juntas y una respuesta vale para todas. A veces Google ofrece una opción de "siempre", para ese destinatario o para ese tipo de acción: esa respuesta la guarda Google y deja de preguntar, pero HydraOps te sigue pidiendo aprobación. HydraOps nunca le contesta a Google por vos. Los mensajes a tu propia dirección, los borradores, las etiquetas y marcar como leído por lo general no traen pregunta.
- **Los adjuntos se nombran, no se leen.** El servidor da el nombre y el tipo de cada adjunto; el agente no puede guardar su contenido en la tarea. Los archivos que adjuntás a un mensaje o a un borrador salen igual.
- **Un borrador no se puede borrar** desde un agente; lo borrás en Gmail. Un borrador que reenvía lleva el texto del original, no sus adjuntos (un reenvío que se envía sí los lleva).
- **Un cupo diario.** Google le da a cada proyecto 5.000 pedidos por día en este servidor, y una búsqueda cuenta como diez. Por eso el correo nuevo se revisa cada cinco minutos como máximo.


## Google Drive: tus archivos

Los agentes pueden buscar, leer y descargar los archivos de las cuentas de Google Drive que conectes, guardar otros nuevos y, con tu aprobación, cambiar lo que ya está, hasta donde permitas en cada una. Van por **el servidor de Google para agentes de IA** (el servidor MCP de Drive); es gratis, dentro de un cupo de 5.000 pedidos por día por proyecto.

### 1. El cliente de Google

Es el mismo que usa Gmail: un solo cliente OAuth tuyo sirve para los dos. Si todavía no lo creaste, seguí [Gmail, sección 1](#1-crear-el-cliente-oauth-en-google-cloud), con *Use this client for an AI-powered agent* marcado. Después, en ese proyecto, en **APIs & Services → Library**, activá dos más: **Google Drive API** y **Google Drive MCP API**. Para que los agentes editen planillas y documentos, activá también estas cuatro: **Google Sheets API**, **Google Sheets MCP API**, **Google Docs API** y **Google Docs MCP API**. Sin ellas, lo demás funciona igual.

### 2. Conectar una cuenta, y hasta dónde llega

En **Herramientas → Google Drive** pulsá **Conectar una cuenta** y elegí hasta dónde pueden llegar los agentes. A Google se le pide eso y nada más:

- **Solo los archivos de HydraOps**: los que crea el propio HydraOps, que los agentes pueden leer y cambiar. El resto de tu Drive queda fuera de su vista, así que una búsqueda no encuentra nada hasta que haya archivos de esos.
- **Todo el Drive, solo lectura**: cualquiera de tus archivos y los que te compartieron. No se puede cambiar nada.
- **Todo el Drive**: los mismos archivos, con permiso para cambiarlos. Google lo da en una sola pieza.

Abrí el enlace, iniciá sesión y aceptá, igual que con Gmail. **Cambiar**, en la fila de la cuenta, inicia sesión de nuevo con otro alcance. Después elegí qué agentes pueden usar la cuenta: una nueva arranca con **nadie**.

**Desconectar** borra de HydraOps los tokens de Drive de la cuenta. No los revoca en Google, porque Google guarda un solo permiso para todo el proyecto y revocarlo cortaría también Gmail. Para quitarlo también en Google, entrá a [myaccount.google.com/connections](https://myaccount.google.com/connections).

### 3. Qué hacen los agentes con eso

Dale al agente las herramientas en la vista Agentes (una línea `drive` le da todas) y pedile: "buscá en mi Drive la propuesta de Galaxy y decime el precio", "guardame acá la planilla de costos". Tiene:

- `drive_search`: archivos y carpetas por palabras del nombre o del contenido, por tipo, por carpeta, por fecha, compartidos con vos o destacados; o lo que hay en una carpeta.
- `drive_read`: el texto de un documento, una planilla, una presentación, un PDF o un archivo de texto. De una planilla de Google también puede leer una pestaña o unas celdas, con sus fórmulas.
- `drive_download`: guarda el archivo en la tarea; lo recibís debajo de la respuesta. Hasta **10 MB**, que es el límite de Google en este servidor; para los más grandes, mirá [Archivos grandes](#4-archivos-grandes). Un documento, una planilla o una presentación de Google se guarda como `.docx`, `.xlsx` o `.pptx`, o como PDF, texto o CSV si lo pedís.

- `drive_create`: algo nuevo. Una carpeta, un documento de Google, una planilla de Google, un archivo de texto o un archivo del chat (uno que adjuntaste o uno que hizo el agente), subido tal cual. Hasta **7 MB**, que es lo que acepta el servidor de Google; para los más grandes, mirá [Archivos grandes](#4-archivos-grandes).
- `drive_append`: filas debajo de la última de una planilla de Google, o texto al final de un documento de Google. Nunca escribe encima de nada.
- `drive_edit`: celdas de una planilla de Google, o un texto de un documento de Google, cambiado en todos los lugares donde aparece.
- `drive_change`: cambiarle el nombre a un archivo, mover algunos a una carpeta, reemplazar uno por una versión nueva o mandar algunos a la papelera. Solo se pueden reemplazar los archivos que se subieron, no los documentos, planillas o presentaciones de Google.

**Qué te pide aprobación.** Buscar, leer y descargar no, porque nada cambia. Crear tampoco, ni agregar al final de una planilla o un documento tuyo: lo ves solo vos y nada de lo que había cambia. Esto te espera siempre, de a uno:

- Todo `drive_edit`. La tarjeta muestra lo que hay ahora y lo que va a haber, celda por celda o texto por texto. Google guarda la versión anterior en el historial del archivo.
- Todo `drive_change`. La tarjeta nombra los archivos, quién más los ve y adónde van.
- Crear algo en una **carpeta que ve otra gente**, o agregar a un **archivo que ve otra gente**, porque también lo verían. La tarjeta dice quiénes son.
- Crear un documento con imágenes o HTML, o una planilla con fórmulas, o agregarle fórmulas a una, **cuando el agente leyó contenido ajeno** en esa tarea: Google puede visitar las direcciones escritas ahí.
- La papelera, dos veces: después de que aprobás, Google hace su propia pregunta y la contestás en la misma tarjeta. Google vacía la papelera a los 30 días.

Los agentes no pueden compartir un archivo ni borrarlo definitivamente.

Un archivo puede haberlo escrito otra persona, así que lo leído queda marcado como **contenido ajeno**: si después el agente quiere hacer algo con efectos, eso te espera.

Lo que un agente escribe en una celda queda como texto o como número; es una fórmula solo cuando el agente la pide, y entonces la tarjeta lo dice. Solo se editan en el lugar las planillas y los documentos del propio Google: un archivo de Excel o de Word se descarga, se cambia y se vuelve a subir como versión nueva.

En una planilla creada a partir de un texto, HydraOps escribe los números con decimales por su cuenta, con la Google Sheets API. Si no tenés activada esa API y tu cuenta de Google usa coma decimal, Google los lee mal (14.99 queda como texto y 1.5 se vuelve una fecha); el agente te avisa cuando eso puede haber pasado. Con **Solo los archivos de HydraOps**, Google no deja mover un archivo a la raíz de Mi unidad, solo a una carpeta que haya creado HydraOps.

### 4. Archivos grandes

Un video, un modelo 3D o una grabación larga no entran en lo que el servidor de Google les recibe a los agentes. Para esos está **gwscli**, el programa del propio Google, que pasa por el mismo servidor en partes. Es opcional. En **Herramientas → Google Drive → Archivos grandes** apretá **Instalar gwscli**: HydraOps lo descarga de Google (unos 12 MB) y los agentes lo usan solos cuando un archivo lo necesita. Lo demás no cambia: las mismas herramientas, los mismos permisos y las mismas aprobaciones.

- **Subir**: hasta **1 GB** por archivo, en no más de 20 minutos.
- **Bajar**: lo que llegue en alrededor de **un minuto**, que es el tiempo que gwscli le da a una descarga y no se puede cambiar. Con 100 Mbps son unos 600 MB; con 20 Mbps, unos 120 MB. Si no llega a tiempo no se guarda nada, y el agente te da el enlace para bajarlo desde el navegador.
- El disco necesita lugar para una copia del archivo, que se borra cuando termina la transferencia. Si frenás la tarea, se frena la transferencia.

HydraOps guarda su propia copia de gwscli, aparte de la que puedas tener, y la usa con los informes de uso a Google apagados. **En Windows** se instala solo si trae la firma de Google. **En Linux** no hay con qué compararlo, porque Google no publica ni una firma ni una suma de control: lo que lo respalda es la conexión segura con la dirección de Google. La tarjeta muestra el SHA-256 del archivo, así podés comparar dos computadoras. Si el archivo cambia después de instalado, HydraOps deja de usarlo.

gwscli no se actualiza solo. **Buscar una versión más nueva** le pregunta a Google y, si hay una, te ofrece instalarla.

Si la fila dice que el servidor de Google rechazó la cuenta, mirá [Problemas frecuentes](./14-troubleshooting.md).

## Docker: servicios en contenedores

Algunas de las cosas que usan los agentes son programas que corren todo el tiempo: un buscador propio, una base de datos. HydraOps los instala desde su catálogo y los corre en Docker, cada uno en su propio contenedor. Los ves en **Herramientas → Docker**.

### 1. Instalá Docker

HydraOps usa el Docker de tu computadora, o Podman.

- **Windows y macOS**: instalá [Docker Desktop](https://www.docker.com/products/docker-desktop/) y arrancalo.
- **Linux**: `sudo apt install docker.io` (o el Docker Engine de tu distribución). El usuario con el que corre HydraOps tiene que estar en el grupo `docker`, y ese grupo puede hacer cualquier cosa en la computadora, como root. **Podman** sin root lo evita: instalalo y HydraOps lo encuentra cuando no hay un comando `docker` (o poné `HYDRA_DOCKER_BIN=podman`).

La tarjeta **Herramientas → Docker** te dice si encontró el motor y qué versión tiene.

### 2. Instalar un servicio

La tarjeta muestra los servicios del catálogo con su tamaño, su licencia y si salen a internet. **Instalar** te pide que confirmes; después baja la imagen, escribe su configuración, lo arranca y espera a que responda. Cuando está andando, la tarjeta muestra su dirección en esta computadora (`http://127.0.0.1:<puerto>`), su estado y botones para pararlo, arrancarlo, leer sus registros y quitarlo. Al quitarlo te pregunta si borrar también sus datos.

**Sus claves.** Algunos servicios piden una contraseña o una clave propia: la página de un programa con escritorio, el token de un servidor MCP. HydraOps genera cada una al instalar el servicio y la guarda en el almacén cifrado. Un servicio que tiene alguna muestra **Claves** en su fila: el cuadro nombra cada una, con **Mostrar** y **Copiar**. Son para vos; ningún agente las puede leer, y cuando uno instala un servicio te avisa que las mires ahí.

**Actualizar un servicio.** Cuando el catálogo tiene una receta más nueva de un servicio que instalaste, su fila dice **versión nueva** y muestra **Actualizar**. Nada se actualiza solo. Antes de que confirmes, la tarjeta dice a qué versión pasa y, si la receta nueva pide más que la instalada (salir a la web, la placa de video, una capacidad, un volumen nuevo, más memoria), lo detalla. El servicio conserva su dirección en esta computadora, sus datos y las claves que HydraOps generó para él, así que `web_search` o una conexión que lo use siguen funcionando; su contenedor y los archivos de configuración de la receta se hacen de nuevo, y en el medio se detiene un momento. Si el nuevo no arranca, vuelve el instalado tal como estaba y la tarjeta dice por qué.

Un servicio instalado desde una receta tuya, o desde una que un agente escribió para vos, se actualiza igual cuando cambiás su receta: **Editar receta** en su fila la abre y, cuando la guardás, la fila dice **tu receta cambió** y muestra **Actualizar**.

Un agente también puede proponer un servicio, si entre sus herramientas está `services` (**Agentes → Herramientas**): `services_list` lee el catálogo y lo que está instalado (y, si se le pide un servicio instalado, las últimas líneas que imprimió, sin sus claves generadas), y `services_install` propone uno por su id. **Toda propuesta espera tu aprobación**, en una tarjeta con la imagen, su tamaño, su puerto y si sale a la web. Un agente nunca llega a Docker en sí: propone un servicio del catálogo, o una receta que escribió con el mismo formato ([Mis servicios](#4-mis-servicios-una-receta-tuya)), y vos decidís.

### 3. A qué llega un servicio y a qué no

Cada servicio corre:

- en `hydraops-internal`, una red de Docker sin salida: no llega ni a tu computadora (ni siquiera a HydraOps) ni a tu red local;
- saliendo a la web, cuando lo necesita, solo a través de `hydraops-egress`, un filtro que lo deja llegar a sitios públicos por los puertos 80 y 443 y a nada más. El filtro también responde los nombres de los sitios públicos, para los programas que buscan un sitio antes de salir; los nombres de tu red y de esta computadora no tienen respuesta;
- con su puerto abierto solo en esta computadora (`127.0.0.1`), a través de un pequeño relé de HydraOps, nunca en tu red;
- sin privilegios especiales, con el sistema de solo lectura, memoria limitada y ninguna carpeta de tu computadora: sus datos viven en volúmenes de Docker propios.

Una receta no tiene ningún campo para pedir más: ni un privilegio, ni una carpeta tuya, ni el socket de control de Docker. Cada imagen del catálogo va fijada por su huella (digest), así que lo que corre es exactamente lo que se revisó. Todo contenedor que crea HydraOps lleva la etiqueta `org.hydraops.managed=1`, y la lista **Contenedores de HydraOps** de la tarjeta los muestra todos; HydraOps nunca toca un contenedor que no la tenga.

Los servicios vuelven a arrancar con Docker (después de reiniciar la computadora, una vez que Docker Desktop está andando), salvo que los hayas parado.

El puerto de un servicio en esta computadora puede dejar de estar disponible: después de un reinicio Windows puede reservarlo para sí, u otro programa puede tomarlo. El servicio queda corriendo sin que nada pueda llegar a él, y su fila dice **sin dirección**. HydraOps le da otro puerto solo, al poco de arrancar o cuando abrís la tarjeta, y apunta a la dirección nueva lo que usaba la anterior (la búsqueda web, la conexión del servicio). El servicio y sus datos no se tocan. Si la fila sigue así, pará el servicio y volvé a arrancarlo. Mientras no se pueda abrir ningún puerto para un servicio, HydraOps apaga su conexión, para que nada se envíe a una dirección donde el servicio no está; volvé a encenderla en **Herramientas → Conexiones** cuando el servicio responda.

### 4. Mis servicios: una receta tuya

El catálogo es corto a propósito. Para una imagen que no tiene, escribí vos la receta: **Herramientas → Docker → Mis servicios → Nueva receta**, pegala y tocá **Revisar y guardar**. HydraOps la revisa y la guarda en esta computadora; después **Instalar** muestra qué pide (su imagen, si sale a la web, su puerto, la placa de video) y la instala como un servicio del catálogo. A una receta tuya y a su imagen no las revisó nadie de HydraOps, y la tarjeta lo dice. Cuando **editás** la receta de un servicio que está instalado, el servicio sigue andando como estaba; su fila dice **tu receta cambió**, y **Actualizar** la aplica igual que una actualización del catálogo.

Una receta es un objeto JSON. La más chica:

```json
{
  "id": "whoami",
  "name": "Who am I",
  "image": "traefik/whoami:v1.10",
  "port": 80,
  "internet": "none",
  "capAdd": ["NET_BIND_SERVICE"]
}
```

| Campo | Qué dice |
|---|---|
| `id`, `name` | Su id (minúsculas, dígitos y `-`) y el nombre que muestra la tarjeta. El id no puede ser uno del catálogo. |
| `image` | La imagen, con una etiqueta (`owner/image:1.2`) o una huella (`owner/image@sha256:…`). Con etiqueta, HydraOps anota la versión exacta que bajó y corre esa. |
| `internet` | `"none"`, o `"web"` para salir a través del filtro de HydraOps. |
| `port`, `health` | El puerto en el que escucha el programa dentro de su contenedor, y una ruta que responde cuando está andando (`/healthz`). Su dirección en esta computadora se elige al instalar. |
| `env`, `args` | Variables de entorno y argumentos del comando. `{{port}}` es el puerto en esta computadora, `{{secret:NOMBRE}}` un secreto de `secrets`. |
| `secrets` | Nombres de secretos que HydraOps genera al instalar y guarda cifrados. |
| `volumes` | Dónde viven sus datos: `{ "data": "/var/lib/programa" }` crea un volumen de Docker propio en esa ruta. Nunca una carpeta de tu computadora. |
| `tmpfs` | Rutas en las que puede escribir en memoria (`["/tmp"]`). |
| `limits` | `{ "memoryMB": 512, "cpus": 1 }`, lo habitual; hasta 32768 MB y 16 CPU. |
| `user`, `writableRoot`, `capAdd` | Para una imagen que no arranca con lo habitual: un usuario numérico, el sistema con escritura, o algunos de los privilegios que se le quitan a todo contenedor (`CHOWN`, `SETUID`, `SETGID`, `DAC_OVERRIDE`, `FOWNER`, `NET_BIND_SERVICE`, `KILL`). La tarjeta avisa cuando una receta los pide. |
| `requires`, `gpu`, `connection`, `files` | Ver abajo. |

Cualquier otra cosa se rechaza: no hay campo para un privilegio fuera de esos, una carpeta tuya, el socket de Docker, la red del host ni tu red local. Si un programa necesita algo de eso, correlo vos con Docker y dale a HydraOps su dirección donde un ajuste la acepte (por ejemplo la del buscador en **Herramientas → Búsqueda web**).

**Una conexión para tus agentes.** Cuando el programa es un servidor MCP, la receta lo puede ofrecer como conexión: `"requires": ["connection"]` y `"connection": { "path": "/mcp", "headers": { "Authorization": "Bearer {{secret:API_TOKEN}}" }, "toolRisk": { "read_page": "read" } }`. `path` es donde responde el servidor en el puerto del servicio; sumá `"transport": "sse"` para un servidor que solo habla el transporte MCP anterior. Un encabezado puede nombrar uno de los `secrets` de la receta; `toolRisk` clasifica sus herramientas igual que en una conexión, y la que no figura se trata como desconocida, que es lo más estricto. Al instalar el servicio se suma a **Herramientas → Conexiones** con el nombre del servicio, apuntando a su puerto en esta computadora, y al quitar el servicio la conexión se va con él. Los agentes no la reciben solos: agregá su nombre a las herramientas de los que la tengan que usar. Una receta escrita por un agente también puede ofrecer una conexión, pero no clasificar sus herramientas: nadie revisó ese servidor, así que la conexión queda marcada *sus herramientas preguntan siempre*, y cada uso de una espera tu aprobación hasta que la clasifiques vos con `toolRisk` en la configuración de la conexión.

**Archivos que el programa necesita.** Un archivo de configuración, o un script que la imagen ejecuta al arrancar, va dentro de la receta: `"requires": ["files"]` y `"files": { "config/app.conf": { "content": "port=8080\nkey={{secret:API_TOKEN}}\n" }, "init/10-setup": { "content": "#!/bin/sh\necho ready\n", "executable": true } }`. Cada nombre es un volumen de la receta seguido de la ruta adentro. Hasta 20 archivos de texto de 24.000 caracteres cada uno, con la receta entera por debajo de 32 KB.

- HydraOps los escribe al instalar el servicio y otra vez en cada actualización, antes de que arranque el contenedor, con saltos de línea de Unix y sin marca de orden de bytes, a nombre del `user` de la receta (root si no nombra ninguno). Adentro funcionan `{{secret:NOMBRE}}` y `{{port}}`.
- Un archivo que una versión posterior de la receta ya no nombra se quita de su volumen. Si una actualización no arranca, los archivos vuelven a como estaban, junto con el servicio.
- Antes de instalar, la lista de la receta nombra cada archivo y dónde va. Cuando la receta la propone un agente, su tarjeta muestra cada archivo entero: leelos, porque un script de ahí se ejecuta dentro del servicio.
- Un agente puede volver a leer un archivo que escribió un agente y vos aprobaste en una tarjeta. Uno que escribiste o cambiaste vos no se le muestra: lo puede dejar como está o reemplazarlo.

**La placa de video.** Una receta que la necesita dice las dos cosas, `"requires": ["gpu"]` y `"gpu": true`:

```json
{
  "id": "ollama",
  "name": "Ollama",
  "image": "ollama/ollama:0.40.21",
  "port": 11434,
  "internet": "web",
  "requires": ["gpu"],
  "gpu": true,
  "volumes": { "models": "/root/.ollama" },
  "writableRoot": true,
  "limits": { "memoryMB": 16384, "cpus": 8 }
}
```

Docker tiene que poder entregar la placa: Docker Desktop en Windows con una placa NVIDIA y WSL 2, o en Linux el [NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html). HydraOps lo comprueba antes de bajar nada y te avisa si no puede.

`requires` es la forma en que crece el formato: cada cosa que una receta puede pedir más allá de los campos de arriba tiene un nombre. Una receta que nombra una que tu versión de HydraOps no tiene no se instala; la tarjeta dice que es para un HydraOps más nuevo.

**Un agente puede escribir la receta por vos.** Pedile a uno que tenga `services` entre sus herramientas un programa que el catálogo no tiene. Escribe una receta en este mismo formato, la revisa con `services_recipe_check` y la propone con `services_recipe_install`. La tarjeta dice que la escribió el agente y que nadie de HydraOps la revisó, y muestra su imagen, si sale a la web, su puerto, la placa de video y la protección que resigna. Mirá el nombre de la imagen antes de aprobar: es lo único que el formato no puede garantizar. Cuando queda andando, la receta se guarda en **Mis servicios**. Un agente puede proponerte un cambio, a ese servicio o a uno instalado desde una receta tuya: la tarjeta dice **Cambiar el servicio**, muestra cada campo antes y después y lo que la receta cambiada pide de más, y al aprobarla el servicio se actualiza y conserva sus datos, su dirección y sus claves. También la podés cambiar vos, como una tuya: **Editar receta** en la fila del servicio la abre y, una vez guardada, la fila muestra **Actualizar**, que aplica la receta cambiada y conserva sus datos, su dirección y sus claves. Una receta que no se puede instalar (le falta un campo, su id ya está en uso) vuelve al agente antes de que te llegue una tarjeta, con lo que está mal, para que la corrija. Si el contenedor no arranca, el agente recibe lo que imprimió y no queda nada instalado. Cada instalación deja sus pasos en el registro de la app: la imagen, cuánto tardó la descarga y cómo terminó. Cuando el programa es un servidor MCP, la receta del agente también lo puede sumar a tus conexiones: la tarjeta lo dice, con el lugar donde responde el servidor. La clave la genera y la guarda HydraOps y el agente nunca la ve; ningún agente recibe la conexión hasta que agregues su nombre a las herramientas de ese agente, y cada uso de sus herramientas te pregunta antes.

## Búsqueda web: tu propio buscador

`web_search` busca en DuckDuckGo, que no pide clave pero responde a las búsquedas automáticas con un CAPTCHA después de muy pocas seguidas: un agente que busca dos o tres veces suele quedar bloqueado. Con un [SearXNG](https://docs.searxng.org/) propio ese límite desaparece: es un buscador que corre en tu computadora y consulta varios buscadores a la vez.

- **Instalado por HydraOps**: cuando el catálogo tenga SearXNG, instalalo desde **Herramientas → Docker**. HydraOps toma su dirección solo, y `web_search` busca ahí desde la búsqueda siguiente. Si quitás el servicio, HydraOps olvida la dirección.
- **Uno que ya tenés andando**: escribí su dirección en **Herramientas → Búsqueda web** (por ejemplo `http://127.0.0.1:8888`). Tiene que tener habilitado el formato JSON: `json` dentro de `search.formats` en su `settings.yml`. Una dirección escrita ahí se usa en lugar de la del servicio instalado.

Cuando SearXNG no responde (está parado, o ninguno de sus buscadores contestó), la búsqueda va a DuckDuckGo y al agente se le avisa. La tarjeta muestra cuál está en uso. Para los agentes no cambia nada: la herramienta es el mismo `web_search`.

SearXNG también conoce Docker Hub. Una búsqueda que empieza con `!dh` (`!dh blender`) busca ahí imágenes de contenedores por nombre, que es lo que necesita un agente cuando escribe la receta de un [servicio](#docker-servicios-en-contenedores). Los agentes conocen el atajo; vos también podés usarlo cuando pidas una imagen. Funciona solo a través de SearXNG: sin uno, al agente se le dice que busque con palabras comunes.

### Cuando la búsqueda web está bloqueada

Cuando no responden ni SearXNG ni DuckDuckGo, `web_search` le dice al agente que la búsqueda fue **bloqueada**, no que no se encontró nada. Lo que el agente hace después depende de sus herramientas:

- **Tiene otro buscador** (`brave_search`, `perplexity_search`, o las herramientas de una conexión de búsqueda como Exa o Tavily): sigue con ese, sin preguntarte. Vos le diste esa herramienta, y ese es el permiso.
- **No tiene ninguno**: te avisa que la búsqueda web está bloqueada y cómo se arregla. Puede leer esta sección y guiarte paso a paso.

`web_search` nunca cambia de servicio por su cuenta: solo lo hace el agente, y solo con herramientas que vos le diste. Estas son las formas de arreglarlo, la primera sin clave y sin precio:

1. **Instalar SearXNG.** En **Herramientas → Docker**, instalá SearXNG de la lista (necesita [Docker](#docker-servicios-en-contenedores)). Desde la búsqueda siguiente, `web_search` busca ahí. Si está instalado y las búsquedas siguen bloqueadas, fijate en esa tarjeta que esté en marcha, y en **Herramientas → Búsqueda web** que no haya una dirección vieja escrita a mano. La receta del catálogo cambia cada tanto (a qué buscadores les pregunta): cuando hay una más nueva, la fila del servicio muestra **Actualizar**.
2. **Brave Search o Perplexity.** Los dos vienen con HydraOps como herramientas, `brave_search` (una lista de resultados) y `perplexity_search` (una respuesta con sus fuentes), y cada una necesita una clave de su servicio. Pegá la clave en la tarjeta de la herramienta en [Add-ons](./08-addons.md) y dale la herramienta al agente en **Agentes → Herramientas**.
3. **Exa o Tavily.** En **Herramientas → Conexiones**, instalá la conexión, escribí su clave en su tarjeta y agregá su nombre (`exa`, `tavily`) a las herramientas del agente. Mirá [Conexiones](#conexiones-servidores-mcp-listos-para-usar).
4. **Otro servicio de búsqueda que tenga servidor MCP**: agregalo a mano en [Add-ons → Servidores MCP](./08-addons.md) y dáselo al agente.

Brave, Exa, Tavily y Perplexity son servicios aparte, cada uno con su cupo gratuito y sus precios: un agente que tiene alguno lo usa cada vez que `web_search` queda bloqueada.

## GitHub: una llave por agente

Con las herramientas **github** un agente trabaja del lado de GitHub: lee repositorios, archivos, issues y pull requests, busca, y abre issues o comenta. Lo que puede hacer lo decide un token que creás en GitHub, y podés guardar varios: **Herramientas → GitHub** tiene una fila por llave, llamadas `github_key_01`, `github_key_02` y así, y **Agregar llave** suma la siguiente.

- **Una llave es una herramienta que le das a un agente.** En las herramientas del agente, agregá `github_key_02`: el agente recibe las herramientas github, y cada llamada que hace sale con esa llave. La fila muestra la cuenta que GitHub informa para el token y los agentes que usan la llave. Un perfil que dice solo `github` (como se escribía antes de que hubiera varias llaves) usa `github_key_01`.
- **Una llave por agente.** Un perfil que nombra dos usa la primera.
- **Solo lectura.** Marcalo en una llave y HydraOps mismo rechaza toda escritura hecha con ella (un issue, un comentario, un push, cualquier pedido que no sea una lectura), permita lo que permita el token. El mismo token se puede guardar dos veces: una tal cual, para el agente que escribe código, y otra de solo lectura, para el agente que escribe el blog y solo necesita saber qué pasó. La garantía más fuerte sigue siendo un token que GitHub mismo limite a leer; las dos juntas no cuestan nada.
- **Los números no cambian.** Una llave conserva su número, y el número de una llave que quitás no se le da a otra, así un perfil nunca termina apuntando a otra cuenta.

Creá cada token en [github.com/settings/tokens](https://github.com/settings/tokens?type=beta): uno fine-grained, con los repositorios y los permisos que querés que tenga ese agente. Los tokens viven solo en el almacén de claves cifrado; los agentes nunca los ven. Las [herramientas git](#git-commits-ramas-y-envíos-a-github) usan la misma llave que las herramientas github del agente.

## Git: commits, ramas y envíos a GitHub

Con las herramientas **git** un agente usa el Git instalado en tu equipo, dentro de las carpetas que elijas: ve qué cambió, hace commits, crea ramas y envía el trabajo a GitHub. Son aparte de las herramientas **github** (el lado de GitHub: issues, pull requests, leer archivos allí): un agente puede tener unas sin las otras. Dale las tres a un agente con una línea, `git`, en sus herramientas (**Agentes → Herramientas**).

### 1. Instalar Git

HydraOps no trae Git: usa el de tu equipo (versión 2.28 o más nueva).

- **Windows**: descargalo de [git-scm.com/downloads](https://git-scm.com/downloads) e instalalo con las opciones por defecto (Git LFS viene incluido).
- **macOS**: `xcode-select --install`, o `brew install git git-lfs`.
- **Linux**: `sudo apt install git git-lfs`, o el equivalente de tu distribución.

Después decile a Git quién sos, una sola vez, en una terminal. Cada commit lleva este nombre y esta dirección:

```
git config --global user.name "Tu Nombre"
git config --global user.email "tu@ejemplo.com"
```

Para un repositorio público podés usar la dirección privada que te da GitHub (Settings → Emails → *Keep my email addresses private*) en lugar de la tuya.

**Git LFS** mantiene los archivos binarios grandes (texturas, audio, modelos 3D: un proyecto de Unity o Unreal está lleno de ellos) fuera del historial del repositorio. Si el proyecto lo usa, ejecutá `git lfs install` una vez. La tarjeta **Herramientas → Git** muestra si encontró Git y Git LFS; reiniciá HydraOps después de instalarlos.

### 2. Elegir las carpetas

En **Herramientas → Git** escribí las carpetas donde Git puede trabajar, una por línea, y guardá. Una carpeta incluye sus subcarpetas, así que puede ser un proyecto o la carpeta donde guardás todos. Los agentes pueden usar Git **solo ahí**. Sin ninguna carpeta, las herramientas de Git no hacen nada y lo avisan.

La carpeta que hay que escribir es **la del proyecto mismo**: la que tiene sus archivos y su historial de Git (una carpeta oculta `.git`); en un proyecto de Unity, la que tiene `Assets` y `ProjectSettings`. No es un lugar donde Git guarda cosas: una carpeta vacía, o la carpeta donde salen tus compilaciones, no le da al agente nada con qué trabajar. Al guardar, la tarjeta dice qué es cada carpeta: **Repositorio Git**, **Repositorios dentro** (una carpeta que contiene varios proyectos) o **No es un repositorio Git**, que es la señal de que la ruta no es la del proyecto. Un proyecto nuevo que todavía no tiene historial también aparece así hasta que un agente lo inicie ahí.

Las carpetas de datos y de claves de HydraOps no se pueden permitir, ni una carpeta que las contenga (toda tu carpeta de usuario, el disco del sistema).

### 3. El token de GitHub

Hacer commits no necesita token: ocurre en tu equipo. Para push, pull o clone, HydraOps usa la [llave de GitHub](#github-una-llave-por-agente) del agente (la que nombran sus herramientas; `github_key_01` si no nombran ninguna), y trabaja solo con repositorios de github.com. Una llave marcada de solo lectura hace pull y clone, y no hace push.

Creá un token fine-grained en [github.com/settings/tokens](https://github.com/settings/tokens?type=beta), elegí los repositorios que cubre y, en *Repository permissions*, dale **Contents: Read and write** (con solo lectura alcanza para pull y clone). Un token clásico necesita el scope `repo`.

Los agentes nunca ven el token. En cada comando, Git apunta al proxy de claves de HydraOps, que agrega el token camino a GitHub. Nada de eso se escribe en la configuración del repositorio, y no se usa el inicio de sesión de tu propia terminal (Git Credential Manager, una clave SSH): lo que un agente puede alcanzar es lo que ese token permite.

### 4. Qué pueden hacer los agentes

- `git_read` mira y no cambia nada: `status`, `log`, `diff`, `show`, `branches`, `remotes`. Lo que devuelve (mensajes de commits, contenido de archivos) puede haberlo escrito otra persona, así que marca la tarea como que leyó contenido externo ([Seguridad](./13-security.md)).
- `git_write` cambia el repositorio en tu equipo: `commit` (preparando todos los cambios, o las rutas que nombre, en la misma llamada), `stage`, `unstage`, `branch`, `switch`, `init` y `set_remote`. En una tarea que no leyó nada de afuera se ejecuta solo; después queda retenido como cualquier otra llamada sensible.
- `git_sync` habla con GitHub: `fetch`, `pull`, `clone` y `push`.

**Un push siempre espera tu aprobación**, haya leído lo que haya leído la tarea y con cualquier ajuste de seguridad, y no tiene "aprobar para el resto de la tarea": es el paso que sale de tu equipo. La tarjeta muestra la carpeta, la rama, el repositorio de GitHub y los commits que se enviarían, leídos del repositorio en ese momento.

Cuando algunos de esos commits figuran a nombre de alguien distinto de la cuenta de GitHub cuya llave los sube, la tarjeta lo dice y nombra a quién: en GitHub esos commits van a quedar junto a esa cuenta. Es solo un aviso (los commits de un compañero o de una rama mergeada son cosa normal) e importa cuando mantenés cuentas separadas. Un commit cuenta como propio de la cuenta cuando lleva el correo que GitHub le da a la cuenta para los commits, su correo público, su usuario o su nombre. En un proyecto podés elegir con qué autor salen sus commits: ver [Autor de los commits](./16-projects.md#autor-de-los-commits).

Lo que estas herramientas nunca hacen: reescribir el historial (ni amend, ni `reset --hard`, ni rebase), forzar un push, ni hacer merge. Un pull solo ocurre cuando es un fast-forward; si tu rama y la de GitHub avanzaron las dos, el agente te lo dice en vez de mezclarlas. Los hooks del repositorio (una verificación de pre-commit, Git LFS) corren igual que en tu terminal.

## Hugging Face: modelos, datasets y Spaces

Con las herramientas **huggingface** los agentes trabajan con el Hub de Hugging Face como las de GitHub trabajan con GitHub. Se le dan todas a un agente con una sola línea, `huggingface`, en sus herramientas (**Agentes → Herramientas**).

Lo que corre solo, porque solo lee:

- `huggingface_search`: modelos, datasets o Spaces, filtrados por tarea (text-generation, text-to-image…), librería (gguf, transformers, diffusers…) o autor, ordenados por descargas, likes, tendencia o última actualización.
- `huggingface_repo_info`: licencia, tamaño, modelo base, descargas, si es gated y si tu token tiene acceso.
- `huggingface_list_files`: los archivos de un repositorio con su tamaño y su enlace directo de descarga, por ejemplo para elegir la cuantización GGUF que entra en tu memoria.
- `huggingface_read_file`: una tarjeta, un `config.json`, una plantilla de chat. Los pesos no se leen.
- `huggingface_dataset_preview`: las columnas y las primeras filas de un dataset, sin bajarlo.
- `huggingface_discussions`: las discusiones y pull requests de un repositorio.
- `huggingface_whoami`: de qué cuenta es el token y qué puede hacer.

Lo que espera tu aprobación cada vez:

- `huggingface_create_repo`: un repositorio de modelo, dataset o Space, privado salvo que digas otra cosa.
- `huggingface_upload`: archivos de la tarea o que adjuntaste, o texto como un README, en un solo commit (cada archivo hasta 10 MB; los pesos grandes todavía no se suben).
- `huggingface_discuss`: abrir una discusión o comentar en una.
- `huggingface_api`: cualquier otro endpoint del Hub; leer (GET) corre solo, lo demás pregunta.

### El token

Los modelos, datasets y Spaces públicos no necesitan token. Agregá uno en **Herramientas → Hugging Face** para lo que ve tu cuenta (repositorios gated y privados) y para escribir. Se crea en [huggingface.co/settings/tokens](https://huggingface.co/settings/tokens): **Read** alcanza para leer; **Write**, o uno **fine-grained** con los repositorios que elijas, para crear y subir. La tarjeta muestra de qué cuenta es, o que Hugging Face lo rechazó.

Un modelo gated (FLUX.1-dev, Llama…) pide aceptar sus condiciones una vez, en su página, con la sesión iniciada en la cuenta del token; los agentes no pueden hacerlo por vos. Hasta entonces `huggingface_repo_info` dice que el token no tiene acceso.

El token vive solo en el almacén de claves; los agentes nunca lo ven. Sus pedidos pasan por el proxy de claves de HydraOps, que lo agrega solo para Hugging Face y nunca sigue una redirección a otro sitio.

## Civitai: modelos, palabras disparadoras y ajustes de ejemplo

Con las herramientas **civitai** los agentes estudian modelos de Civitai. Se le dan todas a un agente con una sola línea, `civitai`, en sus herramientas. La API de Civitai solo lee, así que todas corren solas:

- `civitai_search`: checkpoints, LoRAs, VAEs, ControlNets, upscalers, flujos de ComfyUI… filtrados por tipo, modelo base (Flux.1 D, SDXL 1.0, Pony, Illustrious…) o creador, ordenados por descargas, valoración, likes, tendencia o novedad.
- `civitai_model_info`: la licencia de un modelo (uso comercial, crédito, derivados), su descripción y sus versiones, cada una con su modelo base, sus **palabras disparadoras** (lo que una LoRA necesita en el prompt) y sus archivos: formato, tamaño, los escaneos de seguridad de Civitai, SHA256 y enlace de descarga.
- `civitai_examples`: imágenes que la gente hizo con una versión, con el **prompt, el prompt negativo, el sampler, los pasos, el CFG y la semilla** que las generaron, para que el agente aprenda cómo se usa un modelo antes de armar un flujo con él.
- `civitai_identify`: qué modelo de Civitai es un archivo que ya tenés en ComfyUI. El SHA256 del archivo se calcula en tu computadora y se busca en Civitai; solo se leen archivos de las carpetas que lista tu ComfyUI.

Bajar un modelo es trabajo de `comfy_download_model`, que pide tu aprobación (ver [Add-ons](./08-addons.md)).

### La clave y el contenido adulto

Buscar y leer no necesita clave. Agregá una en **Herramientas → Civitai** para los modelos que piden una cuenta con sesión iniciada. Se crea en la configuración de tu cuenta de Civitai (**API Keys**) con solo **Read** en **Models** y en **Profile & Settings** (con eso la tarjeta muestra la cuenta); apagá todos los demás permisos, HydraOps no usa ninguno. Vive solo en el almacén de claves; los agentes nunca la ven.

**El contenido adulto está bloqueado** salvo que lo permitas en la misma tarjeta. Bloqueado, las búsquedas dejan afuera los modelos e imágenes adultos y un modelo marcado como adulto se rechaza. El interruptor es un ajuste de HydraOps: los agentes no pueden cambiarlo, y si no se puede leer el contenido sigue bloqueado. civitai.com y civitai.red responden la misma API; HydraOps usa civitai.com.

## Conexiones: servidores MCP listos para usar

Una **conexión** es un servidor MCP ya configurado: Blender, un navegador real, un conversor de documentos. Es lo mismo que podrías escribir a mano en [Add-ons → Servidores MCP](./08-addons.md), pero con el trabajo hecho: cómo se arranca, qué necesita tu equipo y, sobre todo, **qué hace cada una de sus herramientas** (su [`toolRisk`](./08-addons.md)). Con eso las herramientas que solo leen corren libres y las que modifican algo se retienen para tu aprobación solo cuando corresponde (ver [Seguridad](./13-security.md)), en lugar de que todo pida permiso.

Las conexiones salen del mismo catálogo público que las skills ([HydraOps-Skills](https://github.com/TraX22/HydraOps-Skills), carpeta `presets/`). Una conexión es **configuración, no código**: instalarla escribe una entrada en tu configuración MCP y nada más. El programa del servidor lo publica un tercero y lo trae el lanzador que corresponda.

Una conexión puede necesitar una **clave** (Context7, por ejemplo). La entrada del catálogo nunca trae una: nombra las claves que pide, y la vista previa las lista antes de instalar, cada una marcada como opcional u obligatoria, con un enlace a dónde se consigue. La clave la escribís después, en la tarjeta de la conexión en [Add-ons](./08-addons.md#la-clave-de-una-conexión), y se guarda en el almacén cifrado.

### Las conexiones del catálogo

Estas son las conexiones que HydraOps publica y prueba. La tabla **Disponibles** de **Herramientas → Conexiones** es la lista tal como está hoy; **Ver** en cada una muestra sus requisitos exactos y su propia página.

| Conexión | Qué hace el agente con ella | Qué necesita de vos |
|---|---|---|
| **BlenderLab** (`blenderlab`) | Trabaja en tu Blender: ejecuta Python ahí, inspecciona la escena y el archivo, captura la ventana, renderiza. El servidor es de la Blender Foundation. | Blender 5.1 o más nuevo, abierto, con el add-on MCP de Blender Lab habilitado e iniciado. `uvx` y Git. |
| **ComfyUI** (`comfyui`) | Ejecuta los flujos de tu propio ComfyUI y sigue el trabajo: imágenes, video, audio y 3D generados en tu equipo. El servidor es de Comfy Org. | ComfyUI en marcha, con los modelos y nodos que usa el flujo ya instalados. `uvx`. |
| **Unity** (`unity`) | Trabaja en un editor de Unity abierto: escenas, objetos, componentes, paquetes, capturas de las vistas. El servidor es de Unity. | Unity 6 con el paquete Unity Pipeline en el proyecto, el editor abierto, y el Unity CLI. |
| **Playwright** (`playwright`) | Usa un navegador de verdad: páginas que necesitan JavaScript, clics, formularios, capturas. | Node.js, y el navegador propio de Playwright, que se descarga una vez (unos 700 MB). |
| **Documents** (`documents`) | Convierte páginas web, PDF y archivos de Office en Markdown que puede leer. | `uvx`. |
| **Context7** (`context7`) | Lee la documentación actual de una biblioteca en vez de responder de memoria. | Nada. Una clave gratis sube los límites. |
| **Microsoft Learn** (`microsoft-learn`) | Busca y lee la documentación de Microsoft (Azure, .NET, Windows, Microsoft 365). | Nada: ni clave ni cuenta. |
| **Exa** (`exa`) | Busca en la web y lee las páginas que encuentra. | Nada. Una clave gratis da un crédito mensual. |
| **Tavily** (`tavily`) | Busca en la web, lee páginas, sigue los enlaces de un sitio. | Una clave de Tavily (una cuenta gratis la da). |
| **Meshy** (`meshy`) | Le pide a Meshy un modelo 3D a partir de un texto o de una imagen y deja el archivo en el chat. | Una cuenta de Meshy: iniciás sesión desde la tarjeta. Generar gasta sus créditos. |
| **Tripo** (`tripo`) | Le pide a Tripo un modelo 3D a partir de un texto o de una imagen, lo exporta y deja el archivo en el chat. | Una cuenta de Tripo: iniciás sesión desde la tarjeta. Generar gasta sus créditos, y el plan gratis de Tripo no exporta modelos. |

El nombre entre paréntesis es la línea que le da la conexión a un agente en **Agentes → Herramientas**.

Las cinco primeras corren en tu equipo y manejan un programa que está ahí. Las otras seis son servidores del propio servicio, a los que se llega por internet: no se instala nada para ellas, y lo que pedís va a ese servicio.

**Servicios en los que iniciás sesión (Meshy, Tripo).** No llevan clave. Después de instalar, la tarjeta de la conexión muestra **Iniciar sesión**: abre la página del servicio en tu navegador, aceptás ahí, y la tarjeta dice **Sesión iniciada** (cómo funciona, y qué guarda HydraOps, está en [Add-ons](./08-addons.md#la-clave-de-una-conexión)). De ahí en más pedís en el chat como cualquier otra cosa: «hacé un modelo 3D de un cofre de madera», o adjuntás una imagen y pedís un modelo de ella. Tres cosas para tener en cuenta:

- **Cuesta créditos de tu cuenta**, que cobra el servicio, no HydraOps. Una herramienta que los gasta queda esperando tu aprobación, y su tarjeta dice qué se pide.
- **Tarda minutos.** HydraOps espera el trabajo por su cuenta y muestra la espera en el chat, hasta 15 minutos; el agente no gasta una vuelta del modelo en cada consulta.
- **El modelo llega como archivo debajo de la respuesta**, en el visor 3D, y queda en los resultados de la tarea. Para eso el agente necesita `connection_file`, y una conexión que recibe archivos la trae consigo: no hay nada que agregar.

### Qué necesita cada una

Cada conexión usa el lanzador más liviano que sirva:

| Lanzador | Qué es | Cómo se instala |
|---|---|---|
| `uvx` | Ejecuta programas de Python sin instalarlos (viene con [uv](https://docs.astral.sh/uv/)) | Windows: `winget install astral-sh.uv` · macOS: `brew install uv` |
| `npx` | Ejecuta programas de Node.js (viene con [Node.js](https://nodejs.org/)) | Windows: `winget install OpenJS.NodeJS.LTS` · macOS: `brew install node` |
| `docker` | Solo para servidores que no se publican de otra forma | [Docker Desktop](https://docs.docker.com/get-started/get-docker/) |
| `unity` | El [Unity CLI](https://docs.unity.com/en-us/unity-cli/use-unity-cli), el programa de Unity, para la conexión Unity | Lo instala Unity Hub · Windows: `winget install Unity.CLI` · macOS y Linux: `brew install --cask unity-cli` |

El catálogo no acepta ningún otro comando. El botón **Ver** te dice si el lanzador está en tu equipo y, si falta, cómo instalarlo; también lista lo que HydraOps no puede comprobar (por ejemplo, que Blender esté abierto con su add-on activado).

### Instalar y usar

1. En **Herramientas → Conexiones**, tabla **Disponibles**: **Ver** muestra qué necesita, el comando exacto con que se arranca y la clasificación de cada herramienta. **Instalar** la agrega.
2. Dásela a un agente: en **Agentes → Herramientas**, agregá la línea que indica el panel (el nombre de la conexión en minúsculas, por ejemplo `blenderlab`). Ningún agente recibe una conexión que no le diste.
3. El worker de ese agente la conecta solo en unos segundos. La tabla **En este equipo** muestra el estado: *Conectada*, *Sin respuesta · se reintenta sola* (la aplicación estaba cerrada: abrila, no hace falta reiniciar nada), *Conectada · sin herramientas · se reintenta sola* (el servidor corre pero el programa que maneja no está abierto, el editor de Unity por ejemplo: abrilo y la próxima tarea del agente encuentra las herramientas) o *Ningún agente la usa todavía*. Si nadie la pide, una conexión que sigue terminando igual se reintenta sola cada vez menos seguido: al minuto, después a los dos, cuatro, ocho, y de ahí en más cada diez minutos. Una tarea para un agente que la tiene no espera eso: la reintenta en el momento. **Reconectar** también reinicia una conexión en el acto.

Las clases de las herramientas:

| Etiqueta | Clase | Qué pasa |
|---|---|---|
| consulta | `neutral` | Corre libre y no marca la tarea (el estado de tu propia aplicación). |
| lee de afuera | `read` | Corre libre; marca la tarea como que leyó contenido de terceros. |
| modifica | `acts` | Se retiene para tu aprobación si la tarea ya leyó contenido de terceros. |
| lee y modifica | `both` | Las dos cosas. |
| siempre pregunta | `approve` | Cada llamada espera tu aprobación, haya leído lo que haya leído la tarea y con cualquier ajuste de seguridad: código que corre dentro de la aplicación (el `eval` de Unity), un menú que puede hacer cualquier cosa. |

**Skills para una conexión.** Una conexión le da al agente las herramientas de una aplicación; una skill le dice cómo usarlas bien. Para la conexión Unity, Unity publica sus propias skills (crear un proyecto, paquetes, UI, post-procesado, 2D, audio y más) en [github.com/Unity-Technologies/skills](https://github.com/Unity-Technologies/skills): instalá las que necesites con [Instalar desde GitHub](#instalar-desde-github). Vienen del repositorio de Unity bajo la licencia propia de Unity, que la vista previa muestra.

### Versiones y actualizaciones

La versión del programa está **fijada dentro de la conexión** (`uvx comfy-mcp==0.10.0`, `npx @playwright/mcp@0.0.83`): es la que se probó y clasificó. No cambia sola. Cuando el catálogo publica una versión nueva de la conexión, aparece la etiqueta *nueva versión* y el botón **Actualizar**; al actualizar se conservan el interruptor y los valores que hayas cambiado en las variables de entorno (un puerto, por ejemplo).

Algunas conexiones llevan un valor tuyo en su línea de comandos: la conexión Unity arranca con `--project-path {{UNITY_PROJECT}}`, donde `{{UNITY_PROJECT}}` representa la variable de entorno de ese nombre. **Ver** lista las variables que trae la conexión y sus valores; una vacía es para que la completes vos después de instalar, ahí mismo en **Ver** (escribís el valor y pulsás **Guardar**: la conexión se reinicia con él en menos de un minuto), o como JSON en [Complementos → Servidores MCP](./08-addons.md). **Ver** muestra también la carpeta donde va a arrancar la conexión y si existe en este equipo. Si queda vacía, el argumento se omite junto con su bandera y el programa usa su propio valor por defecto. Lo mismo vale para la carpeta donde arranca una conexión: la conexión ComfyUI arranca dentro de `{{COMFYUI_PATH}}`, tu instalación de ComfyUI, así sus herramientas trabajan sobre esa (plantillas, modelos, flujos) y no sobre una carpeta por defecto propia; vacía, el programa arranca donde corre HydraOps. Las carpetas que nombres ahí (un proyecto) cuentan como lugares donde las herramientas de la conexión dejan su salida: una imagen o un modelo que una herramienta guarde en ellas aparece debajo de la respuesta del agente. Solo un archivo escrito mientras corría la tarea: un asset que ya estaba ahí, como un modelo que listó una búsqueda, es del proyecto y se queda donde está.

Si un servidor publica una herramienta que la conexión no clasifica, aparece *N herramientas sin clasificar*: esas se tratan como el peor caso (leen y actúan) hasta que una versión nueva de la conexión las clasifique.

Si editaste a mano el comando o la clasificación de una conexión instalada, queda marcada *modificada a mano* y actualizarla te pide confirmación antes de pisar tus cambios.

### Las que configuraste a mano

Los servidores que agregaste en Add-ons aparecen en **En este equipo** como *configurada por vos*, con su estado y los agentes que los usan, pero desde acá no se tocan: se editan y se quitan en Add-ons (**Reconectar** sí funciona para ellos). Si el catálogo tiene una conexión con el mismo nombre, instalarla te pregunta antes de reemplazar la tuya.
