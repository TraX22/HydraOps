# Agentes

Un agente es quien hace el trabajo: tiene nombre, avatar, personalidad, un tipo de worker, un modelo y sus herramientas. Podés tener los que quieras, cada uno especializado en algo.

![La ficha de un agente: modelo, worker y sus seis archivos](../img/es/agents.png)

## Crear un agente

En la vista **Agentes**, pulsá **Nuevo agente** y elegí:

- **Nombre** — de él sale su identificador (por ejemplo "Ana María" → `ana_maria`).
- **Tipo de worker** — qué clase de tareas resuelve:
  - **general** — preguntas, investigación, redacción; el todoterreno.
  - **coder** — tareas de código.
  - **graphic** — generación de imágenes.
  - **video** — generación de vídeo.
- **Modelo** — el LLM que usará; si no elegís, el modelo predeterminado de Configuración.

El agente nuevo nace con lo básico ya concedido: `web_search`, `fetch_url`, `remember`, `recall` y `hydraops_docs`. Todo lo demás queda apagado hasta que se lo des desde su `tools.md`.

## La ficha del agente

Al seleccionar un agente en la lista se abre su ficha:

- **Avatar** — clic para cambiarlo (PNG/JPG/WebP, máximo 2 MB).
- **Renombrar** — el lápiz junto al nombre.
- **Modelo y motor** — el LLM del agente; en los workers de imagen y vídeo, además el motor de generación y la **resolución/aspecto** (o "Automático": el worker decide). Para imágenes, "Automático" dibuja con `gemini-3.1-flash-image` de Google salvo que el propio modelo del agente sea de imagen; la variable `DEFAULT_IMAGE_MODEL` cambia ese valor por defecto.
- **Contenido externo** — qué hace el agente cuando quiere actuar después de leer una página, una búsqueda o un archivo de terceros: pedir tu aprobación (por defecto) o actuar como de confianza. Ver [Seguridad](./13-security.md).
- **Pasos por tarea** — cuántas rondas de herramientas puede usar el agente en una tarea: 20 (por defecto), 40, 60 u 80. Un agente que construye cosas largas (un modelo en Blender, una investigación con muchas fuentes) puede necesitar más; pero cada paso reenvía toda la conversación al modelo, así que una tarea de 80 pasos puede costar varias veces lo que una de 20. Cuando una tarea llega al límite, el agente cierra con lo que tiene y podés pedirle que continúe.
- **Memoria de la conversación** — cuánto del chat anterior acompaña a cada mensaje nuevo: nada, corta (3 días, 6 intercambios), normal (7 días, 10 intercambios) o larga (30 días, 20 intercambios, la predeterminada). El chat anterior se reenvía en cada paso de una tarea, así que a un agente cuyos pedidos se entienden solos (generá esta imagen, revisá esa página) le sale más barato con menos. La cantidad de intercambios es un piso: un chat largo conserva algunos más (hasta un cuarto más) y suelta los más viejos de a varios, así la conversación que recibe el agente empieza en el mismo lugar durante varias tareas seguidas y el proveedor puede leerla de su caché. Las tareas programadas nunca lo reciben, y lo que queda afuera se puede buscar igual con `recall`.
- **Archivos de configuración** — los seis Markdown de su personalidad, editables en un modal.
- **💬** — abre el chat con él.

## Los seis archivos

Cada agente es una carpeta `agents/<id>/` con seis archivos Markdown. Son texto libre: escribilos como le hablarías a la persona que contratás.

| Archivo | Qué va dentro |
|---|---|
| `<id>.soul.md` | Quién es: personalidad, tono, forma de responder. |
| `<id>.skill.md` | Qué sabe hacer: sus especialidades y cómo debe abordarlas. |
| `<id>.agent.md` | Su ficha: rol, descripción, emoji. |
| `<id>.tools.md` | Qué herramientas puede usar y cuáles no (ver [Add-ons y MCP](./08-addons.md)). |
| `<id>.memory.md` | Memoria persistente: lo que debe recordar entre conversaciones. La escribís vos, y el propio agente la amplía con `remember`. |
| `<id>.heartbeat.md` | Su latido: instrucciones que se aplican en cada ciclo. |

Los cambios se aplican en las tareas siguientes, sin reiniciar nada.

**Herramientas por agente (`<id>.tools.md`).** Un agente solo puede usar una herramienta —nativa, add-on o servidor MCP— si su `tools.md` la **nombra**. Al editar el archivo en la vista Agentes se abre un **selector de etiquetas**: cada herramienta concedida es una etiqueta con su **×** para quitarla, y el botón **Agregar herramienta** al final de la caja (o un clic en cualquier punto de ella) abre el desplegable con lo disponible agrupado en **Add-ons, Herramientas y MCP**; escribir en la caja lo filtra. Una etiqueta **roja** avisa de que ese nombre no coincide con ninguna herramienta actual (y por tanto no concede nada). Si preferís el texto plano, **Editar como texto** muestra el archivo real: una viñeta por herramienta, con el nombre exacto (`- web_search`) o un grupo por prefijo (`- github_key_01` habilita todas las `github_*` con [esa llave de GitHub](09-tools.md#github-una-llave-por-agente), `- git` las tres `git_*`; el nombre de un servidor MCP habilita sus herramientas). Si no lista ninguna, el agente no tiene herramientas. Esto vale para cualquier tipo de worker. Desde el chat del agente también podés verlas y cambiarlas con `/tools`, `/grant <tool>` y `/revoke <tool>` (ver [Comandos](./15-commands.md)).

**Agentes que delegan.** Con el add-on `delegate_task` concedido, un agente puede pasarle una tarea a otro ("decile a Luna que dibuje dos naves más"): la tarea aparece en el chat del otro agente, que queda con el punto verde hasta que la leas. Sin ese add-on, el agente te dirá que no puede hacerlo — nunca fingirá que lo hizo.

**Memoria que se escribe sola.** Con `remember` y `recall` (concedidas de serie a los agentes nuevos), el agente puede **guardar** notas duraderas en su `memory.md` cuando se lo pedís ("acordate de que…") y **buscar** en sus conversaciones pasadas más allá del historial reciente ("¿qué te pedí el mes pasado sobre…?"). Cada agente solo escribe y busca en lo suyo.

Además de estos archivos, **cada tipo de worker aporta su oficio de serie**: el de imagen sabe de teoría del color y composición, el de vídeo de encuadre y cinematografía, el de código de arquitectura y patrones, y el general del trato con las personas. Ese saber viene con la aplicación y lo heredan todos los agentes del tipo — tus seis archivos definen *quién es* tu agente y su especialización concreta; el worker pone la profesión.

## Borrar un agente

Desde su ficha. Se borra su carpeta y su configuración; sus mensajes ya enviados se quedan en el historial del chat.
