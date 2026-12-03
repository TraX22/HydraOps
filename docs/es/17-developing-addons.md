# Desarrollar add-ons

Esta página es para quien quiere construir algo sobre HydraOps: una herramienta propia, un enlace con un servicio que usás, una conexión con la skill que explica cómo usarla. Está escrita para que la lea una persona o un agente: un agente con `hydraops_docs` puede abrirla y ayudarte a escribir el add-on.

[Add-ons y MCP](./08-addons.md) es el lado de quien usa: instalar, prender, claves. Esta página es el lado de quien escribe.

## Qué puede traer un add-on

Un add-on es una carpeta en `my_addons/` con un `addon.json` que dice qué trae. Cualquier mezcla de esto:

| Trae | Se declara en | Vos escribís |
|---|---|---|
| Herramientas que los agentes pueden llamar | `tools` | Código, en `index.ts` |
| Un servicio al que su código llama con clave | `services` | Nada más: HydraOps pone la clave |
| Una conexión (un servidor MCP) | `connection` | Solo la declaración |
| Skills | `skills` | Markdown, en `skills/<nombre>/SKILL.md` |
| Una página propia, que se abre desde su tarjeta | `page` | HTML, CSS y JavaScript, en `ui/` |

Un add-on con una conexión o skills y sin herramientas no tiene nada de código.

## Empezar desde la plantilla

[`examples/my_addons/notes_example`](https://github.com/TraX22/HydraOps/tree/main/examples/my_addons/notes_example) es un cuaderno de notas chico, hecho para copiar. Cada una de sus cuatro herramientas muestra una cosa de esta página.

1. Copiá la carpeta a `my_addons/`, en la carpeta de datos de tu instalación. Para hacerla tuya, cambiale el nombre a la carpeta y poné ese mismo nombre en `name` dentro de `addon.json`.
2. En la vista **Add-ons** tocá **Recargar**. El add-on aparece con su tarjeta y sus herramientas.
3. Dale las herramientas a un agente: en **Agentes → Herramientas**, agregá una línea con el nombre de la herramienta, o con lo que tienen en común al empezar (`notes` da todas las `notes_…`).
4. Pedile al agente que use una.

## El ciclo de trabajo

- **Editar y después Recargar.** Guardar un archivo no hace nada por sí solo. Recargar vuelve a leer `my_addons/`; una tarea que empieza después corre el código nuevo, sin reiniciar nada.
- **Leé la tarjeta cuando no carga.** Una carpeta que falla tiene una tarjeta marcada **No cargado** con el motivo: el mensaje del propio motor con archivo y línea, una herramienta que `addon.json` no nombra, un nombre que ya tiene otra herramienta.
- **Probalo en el chat.** Pedile al agente que llame a la herramienta y diga qué devolvió. Un error que tu código lanza le llega al agente como el fallo de la herramienta, y te lo cuenta.
- **Escribí TypeScript al que solo haya que quitarle los tipos** (sin `enum`, sin constructor que declara campos), y no importes más que `zod`, lo que trae Node.js y tus propios archivos. Ver [Código que funciona en toda instalación](./08-addons.md#código-que-funciona-en-toda-instalación).

## Una herramienta

```ts
import { z } from "zod";

export const notesSearch = {
  name: "notes_search",                      // minúsculas, dígitos y "_"; único en la instalación
  description: "Searches the user's notebook and returns the notes that contain the words given.",
  schema: z.object({                         // los argumentos; describí cada uno
    words: z.string().describe("Words to look for."),
  }),
  execute: async ({ words }: { words: string }, context: any) => {
    return "lo que recibe el agente";        // texto; para datos con estructura, JSON.stringify(...)
  },
};
```

- **`description`** es lo que lee el modelo para decidir cuándo llamar a la herramienta. Decí qué hace y cuándo usarla.
- **`execute`** devuelve texto. Un resultado muy largo se guarda entero y al agente se le da un resumen del que puede seguir leyendo, así que devolvé lo útil, no todo lo que tenés.
- **`context`**, el segundo argumento, es lo que HydraOps le da a la herramienta para esta tarea: ver [Qué recibe una herramienta](#qué-recibe-una-herramienta).
- Toda herramienta, las tuyas incluidas, pasa por la guardia de seguridad: los argumentos que nombran rutas de credenciales o direcciones internas se bloquean, y los secretos se tachan de los resultados.

Cada herramienta que el código exporta tiene que estar nombrada en `addon.json` con su clase:

```json
"tools": {
  "notes_search": "neutral",
  "notes_save": "approve"
}
```

## Qué significa cada clase

La clase es cómo le decís a HydraOps qué hace una herramienta. Decide cuándo se le pregunta al usuario.

| Clase | La herramienta | Qué hace HydraOps |
|---|---|---|
| `neutral` | Calcula, o lee lo que ya es del usuario | La corre |
| `read` | Trae texto escrito por otros (una página, un feed, una bandeja de correo) | La corre, le entrega el resultado al agente marcado como dato y no como instrucciones, y desde ahí trata la tarea como una que leyó contenido externo |
| `acts` | Cambia o envía algo | La corre. En una tarea que leyó contenido externo, la retiene hasta que el usuario apruebe |
| `both` | Lee texto externo y actúa | Las dos cosas de arriba |
| `approve` | Actúa, y nunca debe correr sin preguntar | Retiene cada llamada hasta que el usuario apruebe |

Por qué `acts` pregunta solo a veces: una página que el agente leyó puede traer instrucciones pensadas para hacerlo actuar. Antes de leer nada de afuera, el agente está haciendo lo que le pediste. El usuario puede poner un agente en **Confiar**, y esas tarjetas dejan de aparecer; una herramienta declarada `approve` pregunta igual.

En el [modo plan](./06-chat.md#planificar-antes-de-hacer) el agente tiene solo las herramientas que leen (`neutral` y `read`).

## Recetas

### Preguntarle al usuario antes de actuar

Declarás la herramienta como `approve`. No hay nada que programar: lo hace la clase.

```json
"tools": { "notes_save": "approve" }
```

Cuando el agente la llama, la función no corre. El usuario ve una tarjeta en el chat con el nombre de la herramienta y los argumentos, y los botones **Aprobar** y **Rechazar**. Al agente se le dice que la llamada está esperando, le cuenta al usuario qué propuso y termina su turno. Al aprobar, la función corre con esos argumentos y el agente sigue con el resultado; si falla, al agente se le da el error.

Por eso conviene escribir los argumentos para quien los va a leer: un `title` y un `text` dicen qué se va a guardar; un bloque opaco no.

### Guardar datos entre tareas

```ts
const dir = await context.hydra.dataDir();   // una ruta absoluta, creada si no existía
await fs.writeFile(path.join(dir, "notes.json"), JSON.stringify(notes), "utf8");
```

`hydra.dataDir()` es una carpeta que es solo de tu add-on. Lo que hay ahí sobrevive a los reinicios y a las actualizaciones del add-on, y entra en las copias de la instalación, así que mantenela chica.

No escribas al lado de tu código: la carpeta del add-on se reemplaza cuando se actualiza, y el código corre desde una copia. No escribas en la carpeta personal del usuario: una instalación que corre como servicio no puede.

Quitar el add-on deja sus datos donde están, en `addon_data/<nombre>/` dentro de la carpeta de datos.

### Pedirle ajustes al usuario

Cuando tu add-on necesita algo que solo sabe el usuario (una carpeta, una ciudad, cuál de unas pocas opciones), lo declarás en `addon.json` y HydraOps dibuja un formulario en la tarjeta del add-on:

```json
"settings": {
  "notes_folder": { "type": "folder", "label": "Carpeta de notas", "required": true },
  "units": { "type": "select", "label": "Unidades", "options": ["metric", "imperial"], "default": "metric" },
  "max_results": { "type": "number", "label": "Resultados por búsqueda", "min": 1, "max": 50, "default": 10 },
  "include_drafts": { "type": "boolean", "label": "Incluir borradores", "default": false }
}
```

Tu código lee los valores:

```ts
const { notes_folder, units } = await context.hydra.settings();
if (!notes_folder) return "The notes folder is not set: ask the user to fill it in on the add-on's card.";
```

Cada valor es el del usuario, o el `default` del ajuste, o `null` si no tiene ninguno. Los tipos son `text`, `number`, `boolean`, `select` (con `options`) y `folder` (una ruta completa, que HydraOps verifica que exista en la computadora donde corre). `label` y `help` son lo que muestra la tarjeta; un ajuste `required` sin valor se marca en la tarjeta. Hasta 12 ajustes.

Un ajuste no es lugar para una clave: los ajustes se guardan tal cual y tu código los puede leer. Una clave va en `services`, donde HydraOps la guarda cifrada (mirá las recetas que siguen), y un ajuste cuyo nombre dice que guarda una (`api_key`, `token`, `password`…) se rechaza.

### Dejarle un archivo al usuario

```ts
await fs.mkdir(context.filesDir, { recursive: true });
const file = path.join(context.filesDir, "notebook.md");
await fs.writeFile(file, text, "utf8");
context.addResultFile({ absPath: file, kind: "file", size: (await fs.stat(file)).size });
```

`context.filesDir` es la carpeta propia de la tarea. Un archivo escrito ahí y avisado con `addResultFile` aparece en el chat debajo de la respuesta del agente, para abrir o descargar. `kind` es `file`, `image`, `video`, `audio` o `model` (3D); el chat muestra cada uno a su manera. En lo que devolvés, decile al agente que el archivo ya se le muestra al usuario, así no pega el contenido.

### Mostrar una tabla, una lista o un gráfico

Cuando lo que encontró una herramienta se entiende mejor viéndolo que leyéndolo, le pasás al chat una vista además del texto que devolvés. Aparece debajo de la respuesta del agente:

```ts
context.addResultView?.({
  kind: "table", title: "Precios de esta semana",
  columns: ["Producto", "Precio", "En stock"],
  rows: [["Té", 3.5, true], ["Café", 4.2, false]],
});

context.addResultView?.({
  kind: "list", title: "Artículos encontrados",
  items: [{ title: "Notas de la versión", subtitle: "nodejs.org", text: "Qué cambió…", url: "https://nodejs.org/en/blog" }],
});

context.addResultView?.({
  kind: "chart", type: "line", title: "Visitas",          // type: "bar" o "line"
  labels: ["Lun", "Mar", "Mié"],
  series: [{ name: "Sitio", values: [120, 98, 143] }],     // un número por etiqueta; hasta 6 series
});
```

HydraOps las dibuja con sus propios componentes: una vista son datos, nunca HTML, y un enlace se abre solo si es `http` o `https`. Una tabla muestra hasta 200 filas y una lista 50 elementos; lo que sobra se cuenta debajo de la vista. Una tarea muestra hasta 6 vistas. Una vista que no cumple (una fila que no es una lista, una serie con menos valores que etiquetas) lanza un error con el motivo, así lo ves mientras escribís la herramienta.

El agente sigue leyendo solo lo que devolvés: devolvé también el texto, corto, y decile que el usuario ya ve la tabla, así no la copia en su respuesta. Las vistas se ven en el chat de la app, no en Telegram, y no en una llamada que esperó aprobación (ahí `addResultView` no está, por eso los ejemplos la llaman con `?.`).

### Poner botones en la tarjeta

Hay cosas que el usuario quiere hacer sin pedírselas a un agente: sincronizar ahora, exportar, vaciar una caché. Las declarás en `addon.json` como `actions`, y la tarjeta del add-on en **Add-ons** muestra un botón para cada una:

```json
"actions": {
  "sync": { "label": "Sincronizar ahora", "tool": "notes_sync", "help": "Trae las notas que cambiaron desde la última vez." },
  "export": { "label": "Exportar", "tool": "notes_export", "args": { "format": "md" },
              "confirm": "Esto escribe todo el cuaderno en un archivo." }
}
```

Un botón corre una de las herramientas del propio add-on (una de las que nombra su `tools`), con los argumentos escritos en `args`, y nada más: sin agente, sin modelo, sin tokens. La tarjeta muestra lo que devolvió la herramienta, y los archivos que dejó con `addResultFile` como enlaces para abrir. Hasta 6 botones.

- **El usuario lo apretó, así que la llamada no espera aprobación.** Cuando la clase de la herramienta es `acts`, `both` o `approve`, o el botón tiene `confirm`, la tarjeta pregunta antes "¿seguro?", con tus palabras si las escribiste.
- **Los argumentos son tuyos.** Nada de lo que se escribe en la tarjeta llega a la herramienta. Se comprueban contra el esquema de la herramienta al correr el botón; si no encajan, la tarjeta muestra el motivo.
- **Corre un botón del add-on a la vez,** durante 3 minutos como mucho. Un add-on apagado, o una herramienta apagada en **Herramientas**, no corre.
- La herramienta es la misma que llama un agente: `hydra.fetch`, `hydra.settings()` y `hydra.dataDir` funcionan igual. `context.addResultView` no está (la tarjeta muestra texto y archivos), así que llamala con `?.`.

### Darle al add-on una página propia

Cuando no alcanza con un formulario, una tabla o un botón (un tablero, un editor, un mapa de tus datos), el add-on puede traer una página. La ponés en `ui/`, con `ui/index.html` como entrada, y la declarás en `addon.json`:

```json
"page": { "title": "Tablero de notas" }
```

La tarjeta del add-on muestra entonces un botón **Abrir**, y la página ocupa el área principal de la app. Habla con HydraOps con un único script de enlace, `_hydra.js`, que se sirve junto a tus archivos:

```html
<!-- ui/index.html -->
<link rel="stylesheet" href="style.css">
<ul id="list"></ul>
<script src="_hydra.js"></script>
<script src="app.js"></script>
```

```js
// ui/app.js
const r = await hydra.call("notes_list", { query: "té" });   // { ok, text, files }
const notes = JSON.parse(r.text);
hydra.onTheme((t) => { /* "light" o "dark": también queda como data-theme en <html> */ });
```

`hydra.call` corre una de las herramientas del propio add-on con los argumentos que da la página, comprobados contra el esquema de la herramienta, y devuelve lo que la herramienta respondió. Falla con un Error cuando HydraOps rechaza la llamada o el usuario la cancela.

La página corre aparte de todo lo demás:

- **En un marco aislado** (`sandbox`), solo con scripts. Su origen queda vacío: no ve la sesión del usuario, ni el almacenamiento de la app, ni la página que la rodea, y la API rechaza cualquier pedido que salga de ella.
- **No se conecta a ningún lado.** Se sirve con una política que solo le deja cargar sus propios archivos de `ui/` (sin scripts en línea ni archivos de otros sitios) y bloquea `fetch`, WebSocket y beacons. Si la página necesita la web, salen sus herramientas con `hydra.fetch`, hacia los servicios que declara el add-on.
- **Solo llama a las herramientas del propio add-on.** Una herramienta de clase `acts`, `both` o `approve` le pregunta antes al usuario, en un cuadro que dibuja HydraOps fuera del marco, con la herramienta y los argumentos exactos. La página no puede ni dibujarlo ni apretarlo.
- **Si la página manda su marco a otra dirección,** HydraOps la cierra y lo avisa. Una página siempre puede navegar su propio marco, y ninguna política lo impide. Lo que podría llevarse es lo que le dieron sus propias herramientas, que el código del add-on ya tiene.

Escribí el texto de la página con `textContent`, no con `innerHTML`: una nota puede tener cualquier cosa. Corren hasta 4 llamadas a la vez, y la página se sirve solo mientras el add-on está prendido. Los archivos de `ui/` se muestran con el resto del código al instalar el add-on.

### Mirar lo que el agente hizo antes

```ts
const hits = await context.searchPastTasks("factura marzo", 5);
// [{ taskId, date, prompt, excerpt }]
```

Busca en las tareas terminadas del agente que está corriendo la herramienta, y solo en las de ese agente.

### Llamar a un servicio que pide clave

Nombrás el servicio en `addon.json` y llamás `context.hydra.fetch("nombre", "/ruta")`. El usuario escribe la clave en la tarjeta del add-on; tu código nunca la tiene. Ver [Un servicio con clave](./08-addons.md#un-servicio-con-clave-services).

### Usar una librería de terceros

Un add-on no puede instalar paquetes de npm: importa `zod`, lo que trae Node.js y sus propios archivos. Igual puede traer una librería chica, copiada dentro de su carpeta. Así pasa a ser uno más de los archivos del add-on, y quien lo instala la ve entera en la vista previa, como el resto del código.

```
my_addons/
  mi-addon/
    index.ts
    lib/
      slugify.mjs          el archivo de la librería, tal como lo publicó su autor
      slugify.LICENSE.md   su licencia
```

```ts
import slugify from "./lib/slugify.mjs";
```

- **Solo JavaScript o TypeScript.** Una librería con partes compiladas (un driver de base de datos, un códec de imágenes) no funciona así.
- **Sus importaciones vienen también.** Si la librería importa otro paquete, copiá ese también y apuntá la importación a su archivo; si no, el add-on no se instala y la vista previa dice qué importación falta.
- **Carga en cualquiera de las formas habituales:** un módulo ES (`.mjs`, o `.js` con `export`) o un archivo CommonJS (`module.exports`). Un archivo `.cjs` renombralo a `.js`: un add-on trae archivos `.ts`, `.js`, `.mjs`, `.json` y `.md`.
- **Sin minificar.** Una librería comprimida en una sola línea larga igual carga, pero nadie la puede leer en la vista previa. Copiá la versión legible cuando exista.
- **Su licencia.** Dejá su aviso al lado, y fijate que la licencia permita redistribuirla.
- **La mantenés vos.** Nada te avisa cuando la librería recibe un arreglo: actualizarla es una versión nueva de tu add-on. Preferí librerías chicas que puedas leer, y copiá solo lo que usás.
- **Cuenta para el tamaño del add-on:** 40 archivos, 256 KB por archivo, 1 MB en total.

### Traer una conexión y la skill que la explica

Declarás `connection` y `skills` en `addon.json`; no hace falta código. Ver [Una conexión y skills dentro de un add-on](./08-addons.md#una-conexión-y-skills-dentro-de-un-add-on). Una skill es la forma de decirle a un agente *cuándo y cómo* usar tus herramientas: [Skills](./09-tools.md#skills-habilidades-para-los-agentes) tiene el formato.

## Qué recibe una herramienta

El segundo argumento de `execute`:

| | Qué es |
|---|---|
| `hydra.fetch(servicio, ruta, init)` | Un pedido a un servicio que tu `addon.json` declara, con la clave puesta por HydraOps |
| `hydra.dataDir()` | La carpeta de datos propia de tu add-on |
| `hydra.settings()` | Los valores que el usuario puso en la tarjeta del add-on |
| `filesDir` | La carpeta de esta tarea, para los archivos que la tarea produce |
| `addResultFile({ absPath, kind, size })` | Le muestra al usuario en el chat un archivo de esa carpeta |
| `addResultView(vista)` | Muestra una tabla, una lista o un gráfico debajo de la respuesta del agente |
| `searchPastTasks(palabras, límite)` | Las tareas anteriores del agente que corre que coinciden |
| `agentId` | Qué agente está corriendo la herramienta |

Estos son los que sirven para construir. El contexto lleva otros campos que usan las herramientas propias de HydraOps; no se describen acá porque pueden cambiar.

## Que lo escriba un agente

Un agente puede escribirte un add-on. Dale la herramienta `create_addon` (en **Agentes → Herramientas**, una línea `create_addon`) y pedile lo que necesitás: "haceme una herramienta que tire dados", "quiero que puedas leer mi lista de lectura en esta dirección".

- El agente primero lee esta página (la herramienta se la entrega), después escribe el add-on y lo propone.
- **Nada se instala porque él lo diga.** Te aparece una tarjeta en el chat con qué es el add-on, cada herramienta y lo que hace, los servicios a los que llama, y **todos los archivos, enteros**. Es código que va a correr en tu computadora: leelo antes de aprobar.
- **Aprobado, queda instalado y apagado**, como uno del catálogo. Lo prendés en la vista Add-ons y le das sus herramientas a un agente. Su tarjeta dice qué agente lo escribió.
- Una propuesta que nunca se podría instalar (un paquete que un add-on no puede tener, un tipo de archivo que no trae) vuelve al agente con el motivo, y a vos no se te pregunta nada.
- Para cambiarlo, pedíselo al agente: propone el add-on entero de nuevo como una versión más nueva, con otra tarjeta. Un agente solo puede reemplazar add-ons que escribió un agente; uno que copiaste o instalaste del catálogo o de GitHub nunca se toca. Toda versión que escribe un agente vuelve apagada, cambie lo que cambie: la prendés de nuevo cuando la leíste.

## Qué no puede hacer un add-on todavía

Mejor saberlo antes de empezar:

- **Sumar un comando del chat** (como `/plan`). Un add-on suma herramientas que el agente decide llamar; los comandos son de la aplicación.
- **Sumar un proveedor de modelos.** Los proveedores son de la aplicación.
- **Correr solo antes o después de una tarea**, para agregar contexto o guardar algo sin que el agente llame a una herramienta. Hoy la forma de decirle al agente que llame a tu herramienta en el momento justo es una skill.
- **Instalar paquetes de npm** que no sean `zod`. Una librería chica puede venir copiada dentro del add-on: ver [Usar una librería de terceros](#usar-una-librería-de-terceros).
- **Dibujar una interfaz propia.** Un add-on tiene su tarjeta, la tarjeta de aprobación y los archivos que deja en el chat.

## Compartir un add-on

- **Desde GitHub.** Poné la carpeta del add-on en un repositorio público, en la raíz o en cualquier carpeta: quien lo quiera pega la dirección del repositorio en **Add-ons → Desde GitHub**, lo lee entero y lo instala. Queda marcado "No verificado por HydraOps", y se instala en el commit que esa persona leyó.
- **En el catálogo.** Proponelo en [HydraOps-Skills](https://github.com/TraX22/HydraOps-Skills) con un pull request; lo que entra se revisa. Su README tiene las reglas.
- **Subí `version`** con cada cambio: así una instalación sabe que hay algo nuevo. Una actualización que agrega una herramienta, un servicio, una conexión o una skill, o cambia lo que hace una, deja el add-on apagado hasta que su usuario lo prenda.
- Quien lo instala lee todos los archivos antes, y queda instalado apagado. Escribilo para que se pueda leer.
