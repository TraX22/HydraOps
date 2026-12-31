# Add-ons y MCP

Las herramientas son lo que separa a un agente que *contesta* de uno que *hace*. En HydraOps hay tres clases, y las tres se gestionan desde la vista **Add-ons**.

![La vista Add-ons: nativos, propios y servidores MCP](../img/es/addons.png)

Cada add-on es una tarjeta que empieza **plegada**, con su nombre y la primera línea de lo que hace. Una tarjeta con más para mostrar (una descripción más larga, el campo de su clave) tiene a la derecha una flecha que la despliega; lo que desplegás queda desplegado.

## Add-ons nativos

Vienen con la aplicación. Hoy son:

- `web_search` — buscar en la web (tu propio SearXNG cuando lo tenés, después DuckDuckGo, sin clave). DuckDuckGo responde a las búsquedas automáticas con un CAPTCHA después de muy pocas seguidas; al agente se le dice entonces que la búsqueda fue **bloqueada**, no que no hubo resultados, para que siga con otro buscador si le diste uno, o lo avise en lugar de contestar de memoria. Qué configurar está en [Cuando la búsqueda web está bloqueada](./09-tools.md#cuando-la-búsqueda-web-está-bloqueada).
- `brave_search` — búsqueda con la API de Brave; la clave se pega en su tarjeta y viaja por el key-proxy.
- `perplexity_search` — pregunta a Perplexity (Sonar): busca en la web y devuelve una respuesta razonada con sus fuentes citadas; la clave se pega en su tarjeta y viaja por el key-proxy.
- `fetch_url` — descargar y leer una página. El menú, la cabecera y el pie del sitio quedan afuera; cuando el menú era casi toda la página (un índice), el agente recibe el aviso y puede pedirla con el menú.
- `browser_read` — lee la página abierta en el panel del navegador junto al chat (app de escritorio): lo que ve el usuario, sesiones incluidas. `browser_open` navega el panel a una dirección y `browser_act` hace clic, escribe, elige, envía o se desplaza en ella, ambas con aprobación del usuario. Ver [Chat](./06-chat.md#el-panel-del-navegador).
- `comfy_workflows` — los flujos que guardaste en tu ComfyUI: los lista, prepara uno para correr (una copia, con los archivos que adjuntaste ya subidos, con su tamaño en píxeles anotado, y puestos en sus entradas, y dos defectos comunes de los flujos guardados ya corregidos: un número guardado como texto y un separador de línea invisible dentro de un texto, que traen algunas plantillas oficiales y la conexión de ComfyUI no puede leer; además le dice al agente qué valores vienen de otro nodo, como un ancho que sale de un selector de resolución, para que no informe como usado el número escrito en ese campo; y lista los modelos que declaran los cargadores del flujo, como los traen las plantillas oficiales con su carpeta y su enlace de descarga, leyendo el archivo que cada cargador tiene puesto ahora, también cuando esa elección se hizo en el panel de un subgrafo, y diciendo cuáles no tiene tu ComfyUI) y trae lo que guardó un trabajo; su «set» escribe valores en esa copia por dirección (un prompt, una semilla, una región de recorte), también los del panel de un subgrafo, que es donde las plantillas oficiales tienen el prompt, el tamaño y la semilla, y que el agente recibe listados con su dirección al preparar el flujo; conserva los valores que el set_workflow_slot de la conexión ComfyUI descartaría. Trabaja junto con la conexión de ComfyUI, que es la que corre el flujo, y llega a ComfyUI por la dirección configurada en esa conexión (ver [Herramientas](./09-tools.md)). Una generación larga no se espera: el agente te dice que está corriendo y termina su respuesta; preguntale más tarde si terminó y te trae el resultado, o te dice cuánto lleva y te ofrece cancelarla. El último trabajo que lanzó cada agente queda anotado, así que la pregunta no necesita ningún id, aunque la tarea que lo lanzó se haya cortado. Cuando el resultado es una imagen y el modelo del agente ve imágenes, el agente la mira (una copia más liviana; tu archivo es el original) y la compara con lo que pediste antes de informarte. También arma un **flujo nuevo** cuando pedís uno que no es ninguno de los guardados ("haceme un flujo que use este checkpoint con este LoRA"): con "create" el agente escribe los nodos y sus conexiones, y la herramienta revisa cada nodo, entrada, conexión y archivo de modelo contra tu ComfyUI (un modelo que nombraste y no está instalado se informa, con los nombres instalados más parecidos, y no se reemplaza por otro), y luego escribe el flujo en el formato que abre la interfaz de ComfyUI, con los nodos ordenados de izquierda a derecha. El agente lo prueba una vez, y "save" lo guarda en tu ComfyUI, en tu lista de flujos, con el nombre que pediste o uno que te informa. Un flujo guardado tuyo nunca se reemplaza: un nombre que ya existe se rechaza.
- `comfy_download_model` — baja un modelo que necesita un flujo a la carpeta donde tu ComfyUI lee ese tipo de modelo, que informa el propio ComfyUI: funciona con cualquier instalación (portable, de escritorio, desde git, en otro disco, con carpetas de modelos extra) sin decirle a HydraOps dónde está. Solo https y solo archivos `.safetensors` o `.gguf` (formatos que no pueden ejecutar código al cargarse), nunca sobre un archivo existente y solo para un ComfyUI en esta computadora. Cada descarga espera tu aprobación; corre en segundo plano, y `comfy_workflows` ("downloads") dice cuánto avanzó. Para un modelo que declara el flujo, el agente usa el enlace que viene en el propio flujo. Los enlaces de Hugging Face y Civitai usan el token o la clave que guardaste en [Herramientas](./09-tools.md): un modelo gated de Hugging Face (después de aceptar sus condiciones en su página) y un modelo de Civitai que pide sesión iniciada también se bajan, y la clave va solo a ese sitio, nunca al servidor del que sale el archivo. Un modelo de Civitai marcado como adulto no se baja mientras el contenido adulto esté bloqueado. Un agente que tiene esta herramienta ya no recibe `download_model` de la conexión ComfyUI, que escribe en la carpeta propia de comfy-cli y se niega cuando la conexión tiene una dirección configurada.
- `image_edit` — ediciones simples de una imagen de la tarea, de un adjunto o de un archivo que dejó una respuesta anterior de la conversación, sin GPU: su tamaño y el recuadro del sujeto, recortar, voltear, rotar, escalar, quitar el fondo liso alrededor, volver transparente un fondo liso (un sprite o un logo pasa a PNG con alfa), o componer varias imágenes en un lienzo (una hoja de vistas a partir de imágenes sueltas, un perfil espejado junto al original, con `equal_heights` para que las figuras midan lo mismo). El resultado se guarda como PNG en la carpeta de la tarea, aparece en el chat y el agente lo ve para revisar su propio trabajo. No toca nada fuera de la tarea, así que corre sin aprobación.
- `make_pdf` — un documento que el agente escribe en Markdown, como PDF bajo su respuesta y con botón de descarga: un informe, un manual, un resumen para entregar. Se dibuja como lo dibuja el chat: títulos, listas, tablas, código coloreado, diagramas Mermaid, emojis de colores e imágenes (archivos de la tarea, adjuntos o archivos que dejó una respuesta anterior; de la web no se carga nada). La portada, el índice (en una página propia, con su título) y las páginas horizontales son opciones que elige el agente (si el texto entra en una página, el título va arriba de esa página en vez de en una portada y no se hace índice, salvo que pidas la portada en hoja aparte); las páginas son A4 y van numeradas, y una línea que diga solo `\newpage` empieza una página nueva. El Markdown del documento queda guardado junto al PDF como un archivo `.md`, con su propio botón de descarga: pedí «el mismo documento en horizontal» o «con portada» y el agente imprime de nuevo ese archivo en vez de escribir el documento otra vez; también podés editarlo vos, adjuntarlo y pedir su PDF. La app de escritorio lo imprime ella misma, con su propio navegador: no hay nada que instalar. HydraOps como servidor, sin la app de escritorio, usa un navegador instalado en la computadora: Edge, Chrome, Brave o Chromium. En los dos casos imprime sin ventana, con un perfil vacío propio y con la red cerrada. En un servidor Linux instalá uno (`sudo apt install chromium`) y, para los emojis de colores, `fonts-noto-color-emoji`; si no hay navegador, el agente te dice qué falta. `HYDRA_PDF_BROWSER` indica qué navegador usar cuando está instalado en un lugar poco común; si está puesta, ese navegador imprime también en la app de escritorio. Escribe solo en la carpeta de la tarea, así que corre sin aprobación.
- `connection_file` — envía un archivo a la dirección que dio la herramienta de una conexión, o guarda el archivo de esa dirección, y dice el tamaño exacto de un archivo cuando el servicio lo pide antes: una imagen sube a un servicio que hace un modelo 3D de ella, y el modelo terminado vuelve bajo la respuesta, donde lo abre el visor. Solo toma una dirección que una conexión devolvió en esa tarea, nunca una de una página web. Enviar un archivo tuyo siempre espera tu aprobación, y va solo a una dirección de una herramienta que la conexión nombra, en un servidor que la conexión nombra: `"uploadTools": ["create_upload"]` y `"uploadHosts": ["files.example.com/uploads/"]` en la entrada de la conexión, junto a `toolRisk`, con el nombre de la herramienta tal como lo da su servidor. Cada servidor es el almacenamiento del servicio escrito completo (sin comodines ni puerto), seguido de la carpeta adonde van sus subidas; `"files.example.com/"` quiere decir el servidor entero, para uno que es propio del servicio. Un almacenamiento que muchos clientes comparten bajo un mismo nombre de servidor va siempre con la carpeta del servicio: `"s3.us-west-2.amazonaws.com/su-deposito/"`. Un agente que recibe una conexión así recibe `connection_file` con ella, sin agregarla a sus herramientas; si la apagás acá, queda apagada. Una conexión del catálogo trae las dos listas; en una que agregás a mano las escribís vos, y cuando falta alguna el agente te dice qué herramienta y qué servidor necesitaría. Guardar no necesita ninguna de las dos cosas. Hasta 1 GB.
- `calendar_list`, `calendar_add`, `calendar_update`, `calendar_remove` — el calendario compartido (ver [Tareas programadas](./10-scheduled-tasks.md)): el agente lee la agenda, agrega una nota libremente, y programa una acción, cambia o quita una entrada con tu aprobación.
- `youtube_transcript` — transcripción de un vídeo de YouTube, sin clave.
- `remember` — el agente guarda notas duraderas en su propia memoria (ver [Agentes](./05-agents.md)).
- `recall` — el agente busca en sus conversaciones pasadas, más allá del historial reciente.
- `hydraops_docs` — el agente lee este manual, tal como viene con la versión que tenés instalada: la lista de páginas, una búsqueda por palabras, y una página o una sección por vez. Preguntale cómo se hace algo en HydraOps y lo consulta en vez de responder de memoria. En inglés o en español. Un agente que creaste antes de que existiera esta herramienta la recibe desde su `tools.md`, como cualquier otra.
- `create_addon` — el agente propone un add-on que escribió: leés todos los archivos en una tarjeta del chat, y lo que aprobás queda instalado y apagado. Ver [Que lo escriba un agente](./17-developing-addons.md#que-lo-escriba-un-agente).
- `delegate_task` — el agente le pasa una tarea a otro agente por su nombre; la respuesta aparece en el chat del otro (ver [Agentes](./05-agents.md)).

Cada tarjeta explica qué hace el suyo, y las integraciones con servicios externos (Telegram, GitHub) viven en [Herramientas](./09-tools.md).

Todos pasan por un **guard de seguridad** que bloquea rutas de credenciales, comandos catastróficos y peticiones a redes internas, y redacta secretos de los resultados. Más en [Seguridad](./13-security.md).

## Tus add-ons (`my_addons/`)

Podés escribir herramientas propias: cada una es una carpeta dentro de `my_addons/` (en la carpeta de datos) con un pequeño módulo que exporta la herramienta. Se cargan cuando HydraOps arranca, y cada vez que pulsás **Recargar** en la vista Add-ons: después de copiar uno o editarlo, pulsalo y el add-on se vuelve a leer, sin reiniciar nada. Cada uno aparece en esa vista con una tarjeta propia. La carpeta es tuya: nada de lo que trae la aplicación vive en ella, y en una instalación desde el código Git la ignora. Hay un ejemplo comentado para copiar en [`examples/my_addons`](https://github.com/TraX22/HydraOps/tree/main/examples/my_addons), y [Desarrollar add-ons](./17-developing-addons.md) es la guía para escribir uno: recetas, qué recibe una herramienta y cómo compartirlo.

Un add-on que no carga no desaparece sin más: la vista Add-ons muestra una tarjeta para su carpeta, marcada **No cargado**, con el motivo. Es lo que dijo el entorno ante un error de sintaxis o un paquete que no encontró (con el archivo y la línea), una carpeta sin `index.ts` ni `index.js`, un módulo que no exporta ninguna herramienta, o una herramienta a la que le falta `name`, `description`, `schema` o `execute`. Una herramienta no puede llevar el nombre de otra que ya existe, nativa o de otro add-on: no se carga y la tarjeta lo dice, así un add-on nunca reemplaza en silencio una herramienta que le diste a un agente.

### Qué es un add-on: `addon.json`

Junto a su código, un add-on puede tener un `addon.json` que dice qué es y qué trae:

```json
{
  "schema": 1,
  "name": "luces-casa",
  "title": "Luces de casa",
  "version": "1.0.0",
  "author": "vos",
  "license": "MIT",
  "description": "Prende y apaga las luces, y dice cuáles están prendidas.",
  "tools": {
    "luces_estado": "read",
    "luces_prender": "acts"
  }
}
```

`name` es el nombre de la carpeta. `tools` nombra cada herramienta que exporta el código, con lo que hace: `neutral`, `read` (trae texto escrito por terceros), `acts` (cambia o envía algo), `both`, o `approve` (cada llamada espera tu aprobación).

Con ese archivo HydraOps sabe qué es el add-on antes de ejecutar nada de su código, y le exige al código lo que el archivo dice: una herramienta que el código exporta y el archivo no nombra no se carga, y una herramienta corre con la clase que le da el archivo, diga lo que diga el código de sí mismo. Un archivo que no se puede usar no carga nada del add-on, y su tarjeta dice qué está mal.

Un add-on sin el archivo sigue funcionando como siempre, marcado "Copiado a mano".

### Código que funciona en toda instalación

Una instalación desde el código corre un add-on con un cargador de TypeScript; la app instalada lo corre como Node puro, que solo le quita los tipos. De ahí salen dos cosas, y de la primera se ocupa HydraOps:

- **Tus propios archivos se pueden importar con o sin extensión.** `./lib/words`, `./lib/words.ts`, `./lib/words.js` (como lo escribe TypeScript) y una carpeta por su nombre (su `index.ts`) funcionan, en las dos.
- **Escribí TypeScript al que solo haya que quitarle los tipos.** Un `enum`, o un constructor que declara campos (`constructor(private host: string)`), hay que reescribirlo para que corra: anda desde el código y falla en la app instalada. Usá un objeto `const` o una unión de textos en vez de un enum, y declará los campos en la clase. Un add-on que los tiene no se puede instalar del catálogo ni de GitHub: la vista previa dice dónde.

### Un servicio con clave (`services`)

Una herramienta que llama a un servicio que pide clave no tiene la clave. El `addon.json` del add-on nombra el servicio, y el código le pide a HydraOps que haga el pedido:

```json
"services": {
  "weather": {
    "url": "https://api.example.com/v1",
    "headers": { "Authorization": "Bearer {{secret:WEATHER_API_KEY}}" },
    "secrets": {
      "WEATHER_API_KEY": { "label": "Weather API key", "helpUrl": "https://example.com/account/keys" }
    }
  }
}
```

```ts
execute: async ({ city }: { city: string }, context: any) => {
  const res = await context.hydra.fetch("weather", "/forecast?city=" + encodeURIComponent(city));
  if (!res.ok) return `The weather service answered ${res.status}.`;
  return JSON.stringify(await res.json());
},
```

`hydra.fetch(servicio, ruta, init)` funciona como `fetch`: `ruta` es lo que sigue a la dirección del servicio, `init` el método, las cabeceras y el cuerpo de siempre, y la respuesta es la del propio servicio. El pedido pasa por el key-proxy de HydraOps, que le pone la clave.

- **La clave se escribe en la tarjeta del add-on**, debajo del servicio, y se guarda en el almacén cifrado. Nunca está en los archivos del add-on, en lo que recibe la herramienta ni en su entorno, y los agentes no la ven.
- **Se envía a esa dirección y a ninguna otra.** Un pedido puede ir a cualquier ruta debajo de la `url` del servicio, nunca por encima ni a otro servidor, y una redirección se le devuelve a la herramienta en vez de seguirla. Una cabecera `Authorization` o una cookie que el código ponga por su cuenta se descarta.
- **La dirección debe ser https**, o http sin cifrar hacia esta computadora o tu red local. Una cabecera que autentica (`Authorization`, `Cookie`) debe tomar su valor de un secreto: una clave escrita en el archivo se rechaza.
- **Un servicio que cada persona corre en su casa** (un Home Assistant, un NAS) declara `"userUrl": true`: `url` es entonces donde suele estar, y la tarjeta tiene un campo para la dirección real. Una clave se escribe para una dirección, así que si mudás el servicio a otro equipo hay que escribirla de nuevo.
- **Una clave sin la cual el servicio igual responde** se marca `"optional": true`: sin ella el pedido sale sin clave.
- Antes de que des la clave, `hydra.fetch` lanza un error que nombra la que falta; una herramienta que lo deja pasar se lo dice al agente, y el agente a vos.

La vista previa de un add-on lista sus servicios y las claves que piden antes de que lo instales. Una actualización que agrega un servicio, o apunta uno a otra dirección o le cambia las cabeceras, deja el add-on apagado hasta que lo prendas, y una clave escrita para el servidor anterior no se usa para el nuevo.

Lo que esto no hace: un add-on es código que corre en tu computadora como vos, y un código que se proponga encontrar una clave puede buscarla donde vos podés. El key-proxy mantiene la clave fuera de las manos de la herramienta, del contexto del modelo, de la base de datos y de las copias de seguridad; no vuelve seguro un código en el que no confiás. Leé lo que instalás.

### Una conexión y skills dentro de un add-on

Un add-on puede traer más que herramientas escritas en su propio código: una conexión (un servidor MCP) y skills. Incluso puede ser solo eso, sin ningún `index.ts`.

```json
{
  "schema": 1,
  "name": "docs-kit",
  "title": "Docs kit",
  "version": "1.0.0",
  "description": "Up-to-date documentation for the agents, and how to use it.",
  "connection": {
    "title": "DocsKit",
    "server": {
      "url": "https://mcp.example.com/mcp",
      "headers": { "Authorization": "Bearer {{secret:DOCS_KEY}}" }
    },
    "secrets": [{ "name": "DOCS_KEY", "label": "Docs key", "optional": true }],
    "toolRisk": { "search": "read", "get_page": "read" }
  },
  "skills": ["docs-howto"]
}
```

```
my_addons/
  docs-kit/
    addon.json
    skills/
      docs-howto/
        SKILL.md
```

- **`connection`** se escribe como una conexión del catálogo: `server` con un `command` (`uvx`, `npx`, `docker` o `unity`) y sus `args`, o una `url` https con sus `headers`; `secrets` para las claves que pide; `toolRisk` con lo que hace cada una de sus herramientas. Su `title` es el nombre que tiene entre las conexiones, y la línea que necesitan las herramientas de un agente.
- **`skills`** nombra carpetas dentro de `skills/` en el add-on, cada una con su `SKILL.md` (archivos Markdown y JSON, con una carpeta de referencias como máximo).

HydraOps las pone donde están siempre las conexiones y las skills: la conexión aparece en Servidores MCP y en Herramientas → Conexiones, las skills en Herramientas → Skills, cada una marcada "Del add-on …". Ahí funcionan como cualquier otra: la clave de la conexión se escribe en su tarjeta, sus variables se completan, un agente la recibe por su línea en sus herramientas.

Son del add-on, así que lo siguen:

- **El interruptor del add-on vale para todo lo que trae.** Apagado, sus herramientas están apagadas, su conexión queda apagada y sus skills no se instalan. Un add-on recién instalado está apagado.
- **Actualizar el add-on las actualiza.** Los valores que le diste a las variables de la conexión y su clave se conservan; una actualización que trae una conexión o una skill que no traía, o cambia cómo arranca la conexión o lo que hacen sus herramientas, deja el add-on apagado hasta que lo prendas.
- **Quitar el add-on las quita**, y olvida la clave de la conexión. No se pueden quitar de a una desde sus propias vistas.
- **Nada tuyo se reemplaza.** Si ya tenés una conexión o una skill con ese nombre que no es de este add-on, la tuya se queda y la tarjeta del add-on dice que la suya no se agregó.

La vista previa de un add-on muestra lo que trae antes de que lo instales: cómo arranca la conexión o dónde está, y lo que encuentra una lectura del texto de cada skill.

### La tarjeta de un add-on

Cada add-on tuyo tiene una tarjeta en la vista Add-ons: su nombre, versión, autor y licencia, sus herramientas con lo que hace cada una, un interruptor que las prende o apaga todas, y qué agentes lo tienen. Las herramientas que trae HydraOps aparecen juntas bajo su propio título, plegadas una vez que tenés add-ons propios.

Un add-on que pide **ajustes** (una carpeta, una opción, un número) los muestra como un formulario en su tarjeta; **Guardar ajustes** los guarda, y uno obligatorio que sigue vacío se marca. Quitar el add-on los olvida. Cómo los declara y los lee un add-on: [Desarrollar add-ons](./17-developing-addons.md#pedirle-ajustes-al-usuario).

**Quitar** borra la carpeta del add-on de `my_addons/`. Desde ese momento ningún agente tiene sus herramientas: no hace falta reiniciar nada. Un agente que lo tenía conserva el nombre en sus herramientas, sin efecto.

### Recargar sin reiniciar

**Recargar**, arriba de tus add-ons, vuelve a leer `my_addons/`: una carpeta nueva o cuyos archivos cambiaron se carga de nuevo, una que ya no está pierde sus herramientas, y el resto queda como estaba. Instalar, actualizar y quitar un add-on desde esta vista lo hacen solos. La aplicación y sus workers lo siguen: una tarea que empieza después tiene los add-ons como están ahora, y una que ya estaba corriendo termina con las herramientas con que empezó.

Un add-on se sigue leyendo solo cuando se pide: guardar un archivo no hace nada hasta que pulses Recargar. Y lo que se había cargado antes queda en memoria hasta que HydraOps reinicie, porque el código ya cargado no se puede descargar. Para add-ons de pocos kilobytes eso no importa; si recargás cientos de veces mientras escribís uno, un reinicio devuelve esa memoria.

### Add-ons del catálogo

Debajo de tus add-ons, la vista Add-ons lista los publicados en el catálogo de HydraOps. **Ver e instalar** abre una vista previa antes de escribir nada: qué es el add-on, cada una de sus herramientas con lo que hace, y todos los archivos de su código.

- **Se instala apagado.** Su carpeta se escribe en `my_addons/` y se carga en el momento, sin reiniciar nada, pero ningún agente puede usar sus herramientas hasta que lo prendas en su tarjeta. Después suma sus herramientas a los agentes que deban tenerlas.
- **Lo que instalás es lo que leíste.** Si el catálogo cambia entre la vista previa y la instalación, no se escribe nada y se te pide mirar de nuevo.
- **El código que no puede cargar se rechaza.** Un add-on puede importar `zod`, lo que trae Node.js y sus propios archivos. Uno que importa otra cosa, o un archivo fuera de su carpeta, no tiene botón de instalar, y la vista previa nombra la importación.
- **Tus carpetas nunca se reemplazan.** Si en `my_addons/` ya hay una carpeta con ese nombre que copiaste vos, el del catálogo no se puede instalar encima.

Cuando el catálogo tiene una versión más nueva, la tarjeta del add-on lo dice. La vista previa de una actualización muestra qué cambia: cada herramienta marcada como nueva, cambiada o igual, y los archivos que cambian. Si las herramientas son las mismas y hacen lo mismo, el add-on conserva su interruptor como lo dejaste. Si la actualización trae una herramienta nueva, o una que hace otra cosa que antes, el add-on queda apagado después de actualizar y lo prendés de nuevo cuando lo hayas leído. Los archivos del add-on que editaste vos se reemplazan al actualizar, y antes se te pregunta.

### Add-ons desde GitHub

La misma vista tiene una caja, **Desde GitHub**: pegá la dirección de un repositorio público que tenga un add-on (su raíz, o cualquier carpeta con un `addon.json`) y HydraOps lista los add-ons que encuentra. Cada uno abre la misma vista previa que uno del catálogo, y se instala igual: cargado en el momento y apagado.

- **Nadie en HydraOps lo revisó.** El catálogo se revisa antes de que entre algo. Un repositorio es lo que publicó su dueño. La vista previa lo dice, y el add-on instalado conserva la marca "No verificado por HydraOps" en su tarjeta, junto al repositorio del que vino.
- **Se instala en un commit.** Lo que leés es el repositorio en el commit que muestra la vista previa, y ese commit es el que se escribe. Una rama que avanza después no cambia nada en tu computadora.
- **Las actualizaciones las pedís vos.** **Buscar actualización**, en la tarjeta, le pregunta a GitHub si los archivos del add-on cambiaron desde entonces. Si cambiaron, se abre la vista previa de la actualización, con lo que cambia, en el commit nuevo. Un commit en otra parte del repositorio no es una actualización.
- **Un nombre, un origen.** Un add-on se instala con el `name` que da su `addon.json`. Si en `my_addons/` ya hay uno con ese nombre de otro origen (el catálogo, otro repositorio, o copiado por vos), no se reemplaza: quitalo primero.

Los archivos de la carpeta que un add-on no puede traer (imágenes, binarios, cualquier cosa demasiado grande) quedan afuera y la vista previa los nombra. GitHub permite una cantidad limitada de pedidos por hora desde una misma red sin cuenta; cuando se agota, la vista lo dice y vuelve a funcionar más tarde.

Ojo: un add-on es código y se ejecuta sin restricción, lo hayas escrito vos o lo hayas instalado. La vista previa está para que lo leas; instalá solo lo que te da confianza.

Decile a HydraOps qué hace tu herramienta agregando un campo `risk` al objeto exportado: `{ readsExternal: true }` si devuelve texto escrito por terceros (una página, un feed, una bandeja de entrada), `{ sensitive: true }` si actúa o manda algo hacia afuera, o ambos. Una herramienta que no declara nada se trata como las dos cosas — la suposición segura. Ver [Seguridad](./13-security.md).

## Servidores MCP

MCP (Model Context Protocol) es el estándar para conectar herramientas de terceros por HTTP. En **Add-ons → Servidores MCP**, el botón **Editar JSON** abre la configuración:

```json
{
  "mcpServers": {
    "duckduckgo": {
      "url": "https://ejemplo.com/mcp",
      "headers": { "Authorization": "Bearer {{secret:API_KEY}}" },
      "switch": "on"
    }
  }
}
```

### La clave de una conexión

No escribas una clave en ese cuadro. Escribí su **nombre**, como `{{secret:NOMBRE}}`, donde va la clave en una cabecera (`NOMBRE` en mayúsculas, como una variable de entorno). La tarjeta de la conexión muestra entonces un campo para ella: lo que escribís ahí se guarda en el almacén cifrado, junto a tus otras claves, y nunca en la entrada de la conexión.

- La entrada guarda solo el nombre, así que la clave no está en la base de datos, ni en las copias de seguridad, ni en el cuadro **Editar JSON**.
- Los agentes y los workers nunca la tienen. Un worker llega a esa conexión a través del key-proxy, que añade la clave al salir, hacia la dirección que da la entrada y hacia ninguna otra; una redirección se devuelve, no se sigue.
- Una clave pertenece a una conexión en una dirección. Si le cambiás el nombre a la conexión o la apuntás a otro servidor, queda sin clave hasta que la escribas de nuevo: una clave nunca se envía a un lugar para el que no la escribiste.
- La dirección tiene que ser `https`. El `http` sin cifrar se acepta solo para esta computadora o tu red local (un Home Assistant en casa); por internet la clave viajaría a la vista, así que no se guarda ninguna y la tarjeta lo dice.
- La tarjeta dice si la clave está puesta y tiene un botón para quitarla. Al quitar la conexión se quita su clave.
- Una conexión del catálogo que necesita clave la declara igual, con un enlace a dónde se consigue. Una clave sin la cual el servicio igual responde aparece como opcional, y sin ella el pedido sale sin clave.

**Un programa que arranca en tu computadora** (una entrada con `command`) recibe su clave igual, nombrada en un argumento o en una variable:

```json
{
  "mcpServers": {
    "homeassistant": {
      "command": "uvx",
      "args": ["algun-servidor-mcp", "--token", "{{secret:TOKEN}}"],
      "env": { "API_KEY": "{{secret:API_KEY}}" },
      "switch": "on"
    }
  }
}
```

La diferencia está en cómo le llega la clave. A un programa no se llega a través del key-proxy: hay que **entregarle** la clave. Entonces, cuando HydraOps arranca el programa, el worker le pide al key-proxy las claves de esa conexión, las pone en los argumentos o en el entorno del programa y no las guarda en ningún otro lado.

- El key-proxy entrega una clave solo para una conexión que es un programa así (nunca la de un proveedor, nunca la de una conexión a la que se llega por una URL), y solo a quien presente un token que escribe en cada arranque en un archivo que solo vos podés leer. Otro usuario de la máquina, o una página en tu navegador, no recibe nada.
- La clave pertenece a ese programa: si cambiás el comando, sus argumentos, su carpeta o los nombres de sus variables, la conexión queda sin clave hasta que la escribas de nuevo.
- Si el programa repite su propia clave en una respuesta, se quita antes de que llegue al modelo, al registro de la tarea o a un log.
- Una clave opcional que no diste se omite: su variable no se define, y su argumento se va junto con la opción que lo precede.

Lo que esto no cambia: **el programa mismo tiene la clave**, como debe para usarla, así que instalá solo los que te merezcan confianza. Y, como con todo el almacén de claves, un programa que corre con tu propio usuario puede leer lo que tu usuario puede leer.

Una clave que ya escribiste directamente en una cabecera sigue funcionando. Para mudarla, reemplazala por `{{secret:NOMBRE}}` y escribila en la tarjeta.

**Un servidor en el que iniciás sesión con una cuenta** no lleva clave. Algunos servicios (los servidores alojados de generadores 3D, de herramientas de diseño, de aplicaciones de trabajo) piden que inicies sesión en su propia página y le dan a HydraOps un permiso a tu nombre. Su entrada lo dice:

```json
{
  "mcpServers": {
    "studio": { "url": "https://mcp.example.com/mcp", "auth": "oauth" }
  }
}
```

La tarjeta de la conexión muestra entonces **Iniciar sesión**. Abre la página del servicio en tu navegador; aceptás ahí, y la tarjeta dice **Sesión iniciada**.

- HydraOps le pregunta al servidor dónde se inicia sesión, se registra ahí como aplicación sin contraseña propia, y el intercambio va protegido de modo que una respuesta interceptada no sirva (PKCE). Un servidor que pide una aplicación registrada a mano todavía no se admite, y la tarjeta lo dice.
- Mientras espera, la tarjeta dice dónde iniciás sesión, quién entrega el permiso y qué servidor lo recibe y lo usa. Cuando no son todos el dominio de la propia conexión, la página se abre recién cuando apretás **Abrir la página de inicio de sesión**: seguí solo si todos son del servicio que esperás.
- El permiso se guarda en el almacén cifrado y se renueva solo. Los agentes, los workers y el cuadro **Editar JSON** nunca lo tienen: igual que con una clave, el key-proxy lo añade al salir, hacia la dirección de esa conexión y hacia ninguna otra.
- Pertenece a una conexión en una dirección: si le cambiás el nombre o la apuntás a otro servidor, iniciás sesión de nuevo.
- **Cerrar sesión acá** lo olvida en esta computadora. Para terminarlo en el servicio, usá tu cuenta ahí.
- **Desde otra computadora** (HydraOps en un servidor en casa, abierto desde tu notebook): después de aceptar, el navegador va a una dirección que empieza con `http://127.0.0.1` y la página falla al cargar. Es lo esperado. Copiá la dirección entera y pegala en el campo que muestra la tarjeta.
- Lo que el agente puede hacer ahí es lo que puede tu cuenta, y el servicio puede cobrarlo de los créditos de tu cuenta. Una conexión del catálogo marca las herramientas que gastan o cambian algo para que esperen tu aprobación; en una que agregás a mano, clasificá sus herramientas en la tarjeta.
- Un `"scope"` opcional nombra los permisos a pedir, cuando el servicio quiere que se nombren; sin él HydraOps pide los que el servidor lista.

Cada servidor tiene su interruptor, y la vista muestra su estado real según lo reportan los workers: Conectado, Conectando…, Error de conexión, Tiempo agotado, Apagado.

Los servidores empiezan a conectarse **cuando arranca la app**, no con la primera tarea. Cada worker conecta solo los servidores que usan sus agentes: uno que ningún agente tiene en sus herramientas no se arranca. Si uno no conectó (docker todavía levantando, la aplicación que maneja estaba cerrada), se **reintenta solo** en la tarea siguiente, como mucho una vez por minuto; y si un servidor avisa que perdió su conexión (cerraste y reabriste Blender, por ejemplo), HydraOps lo reinicia para que se reconecte. No hace falta tocar la configuración.

Cuando una conexión que es un programa en tu computadora no arranca, su tarjeta dice por qué: lo que el programa escribió antes de irse (un paquete que no encontró, una dirección en uso, una opción equivocada), sin la traza. Antes se quita de ahí todo lo que sea una clave, incluidas las de la propia conexión.

Cuando un agente le pasa a una conexión un archivo que la conversación nombra (un adjunto, que aparece como `storage/uploads/<nombre>`, o un archivo que produjo esta tarea), la conexión recibe la ruta completa del archivo en esta computadora, así lo encuentra; una conexión en otra máquina recibe el nombre tal como está escrito.

### Imágenes que devuelve una herramienta

Algunas herramientas responden con una imagen: una captura del visor de Blender, una captura de página de un servidor de navegador. Si el modelo del agente ve imágenes (los modelos de chat de OpenAI, Anthropic y Gemini, y otros cuyo nombre lo indica), la imagen se le muestra justo después del resultado de la herramienta, así puede comprobar de verdad su trabajo; las dos más recientes siguen adjuntas mientras dura la tarea. A un modelo que no ve imágenes se le dice claramente que no se le mostró, para que no afirme haberla mirado.

Con un modelo local, HydraOps le pregunta al servidor: el `llama-server` de llama.cpp dice si arrancó con su proyector multimodal (`--mmproj`), y un modelo elegido de la lista de LM Studio dice si ve. Para un servidor que no lo dice, poné `LOCAL_LLM_VISION=1` en el `.env` si acepta imágenes; `LOCAL_LLM_VISION=0` las apaga diga lo que diga el servidor. `HYDRA_TOOL_IMAGES=off` lo desactiva para todos los modelos y `all` lo fuerza.

### Qué hace cada herramienta (`toolRisk`)

> Para los servidores más comunes no hace falta escribir esto a mano: las [Conexiones](./09-tools.md) del catálogo ya traen el comando y la clasificación de cada herramienta.

Un servidor local que maneja una aplicación tuya (por `command`) también se configura acá. HydraOps no sabe qué hace cada herramienta de un servidor que no conoce, así que la trata como el peor caso: que **lee contenido de terceros y actúa**. Con eso, apenas el agente usa dos herramientas de ese servidor en una tarea, la segunda queda retenida para tu aprobación (ver [Seguridad](./13-security.md)), aunque solo esté leyendo. `toolRisk` le dice qué hace cada una:

`cwd` nombra la carpeta donde arranca el programa, para servidores que trabajan sobre una instalación o un proyecto que encuentran alrededor (las herramientas de ComfyUI buscan el ComfyUI dentro del cual se las arranca): sin ella el programa arranca donde corre HydraOps. Como los argumentos, puede llevar una `{{VAR}}` que se completa desde el `env` de la entrada; una carpeta que no existe aparece como error de conexión con su ruta.

```json
{
  "mcpServers": {
    "BlenderLab": {
      "command": "uvx",
      "args": ["--from", "git+https://projects.blender.org/lab/blender_mcp.git@2cea8d566dde07fbac28a61d698909d69724e853#subdirectory=mcp", "blender-mcp"],
      "toolRisk": {
        "get_objects_summary": "neutral",
        "get_object_detail_summary": "neutral",
        "get_screenshot_of_window_as_image": "neutral",
        "execute_blender_code": "acts"
      }
    }
  }
}
```

- `neutral`: ni lee contenido de terceros ni actúa (el estado de tu propia aplicación, la hora).
- `read`: trae contenido de terceros (una página, resultados de búsqueda); no cambia nada. Marca la tarea.
- `acts`: cambia algo (ejecuta código, escribe, envía). Se retiene si la tarea ya leyó contenido de terceros.
- `both`: las dos cosas.
- `approve`: cada llamada espera tu aprobación, haya leído lo que haya leído la tarea y con cualquier ajuste de seguridad (código que corre dentro de la aplicación, un menú que puede hacer cualquier cosa). *Aprobar por el resto de la tarea* no la cubre.

El nombre es el de la herramienta tal como la publica el servidor, sin el prefijo del servidor. Las que no listes siguen la regla de siempre: servidor conocido, anotación `readOnlyHint` del propio servidor, o el peor caso.

### Herramientas que tardan (`toolTimeoutSeconds`)

Una llamada a una herramienta de un servidor MCP tiene 30 segundos para responder. Alcanza para casi todas; un servidor cuyas herramientas esperan un trabajo largo (un render, la generación de una imagen o de un modelo 3D) necesita más, o cada llamada de esas se corta mientras el trabajo sigue. Poné `toolTimeoutSeconds` en la entrada de ese servidor, entre 30 y 3600:

```json
{
  "mcpServers": {
    "MiRender": {
      "command": "uvx",
      "args": ["my-render-server"],
      "toolTimeoutSeconds": 900
    }
  }
}
```

Vale para todas las herramientas de ese servidor y para ningún otro. Una conexión del catálogo que lo necesita ya trae su valor.

### Una conexión que sigue al proyecto (`projectFolder`)

Un servidor que maneja el proyecto abierto en un programa arranca con la carpeta de ese proyecto en una de sus variables. Una entrada puede decir cuál es esa variable, y el archivo que indica que una carpeta es un proyecto así:

```json
{
  "mcpServers": {
    "MyEngine": {
      "command": "my-engine-mcp",
      "args": ["--project", "{{ENGINE_PROJECT}}"],
      "env": { "ENGINE_PROJECT": "" },
      "projectFolder": { "env": "ENGINE_PROJECT", "marker": "project.engine" }
    }
  }
}
```

En el chat de un [proyecto](./16-projects.md#una-conexión-que-sigue-al-proyecto) cuya carpeta tiene ese archivo en su raíz, el servidor arranca para esa carpeta, aparte del que usa el resto de la app; en todo lo demás `ENGINE_PROJECT` es el valor que escribiste. `env` es una variable que la entrada define; `marker` es un archivo por su ruta dentro de la carpeta, con `/` entre sus partes. Solo lo toma un servidor que arranca en esta computadora. Una conexión del catálogo que lo necesita ya lo trae.

### Un servicio que trabaja en segundo plano

Algunos servicios responden «en curso» al instante y esperan que les vuelvan a preguntar. Si el agente pregunta de nuevo enseguida, con la misma llamada y los mismos argumentos, la app lo hace esperar antes: 5 segundos la primera repetición, después 10, 20, y 30 de ahí en más, contados desde la respuesta anterior. La respuesta dice cuánto esperó. Una llamada con cualquier otra cosa en el medio no espera.

Cuando la repetición trae la misma respuesta, que sigue diciendo que el trabajo está en curso, HydraOps sigue preguntando solo cada 15 a 30 segundos, sin el modelo, y le da la respuesta al agente recién cuando cambia: un trabajo de diez minutos le cuesta al agente dos o tres vueltas en vez de veinte. Mientras tanto la fila de trabajo del chat muestra por dónde va, y cancelar la tarea corta la espera en el momento. Solo se vuelve a preguntar así con una herramienta clasificada como de lectura; una que cambia algo, o una que nadie clasificó, nunca se llama más veces de las que la llamó el agente. Una tarea espera 15 minutos en total; si el trabajo dura más, el agente te avisa que sigue en curso.

## Qué herramientas ve cada agente

Ninguna, hasta que se la concedas: una herramienta —nativa, add-on propio o servidor MCP— solo llega a un agente si su `tools.md` la nombra. Se gestiona con el selector de etiquetas de la vista Agentes (ver [Agentes](./05-agents.md)); los agentes nuevos vienen con `web_search`, `fetch_url`, `remember`, `recall` y `hydraops_docs` ya concedidas. Así tu agente de investigación puede tener buscador y tu agente de código no.

Además, cada add-on nativo tiene un interruptor global en esta vista: apagarlo aquí lo apaga para **todos** los agentes, diga lo que diga su `tools.md`.
