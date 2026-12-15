# Problemas frecuentes

## Envío mensajes y nadie contesta

- **¿Hay agentes?** Sin agentes, las tareas se quedan sin asignar en silencio. Creá uno en la vista Agentes.
- **¿El agente tiene modelo utilizable?** Si su modelo es de un proveedor sin clave, la tarea falla. Mirá su ficha y la vista Configuración.
- **¿Están vivos los workers?** Vista Sistema: si el worker del tipo del agente está caído, sus logs dicen por qué.
- **¿Está `nats-server` instalado?** Es el bus que conecta la API con los agentes; sin él los workers no arrancan y las tareas se quedan sin respuesta. Instalalo (`.deb`/`.rpm` de doble clic en Linux) siguiendo [Instalación](./02-installation.md) y comprobá con `nats-server --version`.

## "No hay servidor local configurado" / errores de conexión con el modelo local

Los tres `LOCAL_LLM_*` viven en el `.env` — ver [Claves de API y modelos](./04-api-keys.md). Comprobá que `LOCAL_LLM_URL` apunta a tu servidor real (con `/v1` si toca) y que el servidor está arrancado. No hace falta reiniciar HydraOps: se relee en cada tarea.

## El agente no "ve" las imágenes que adjunto

El modelo del agente tiene que tener visión. Con modelo local, además, el servidor debe llevar el proyector multimodal cargado (en llama.cpp, el archivo `mmproj`); si el modelo es solo-texto, el agente inventará una descripción en vez de ver la imagen.

## "El modelo no respondió a tiempo"

Cada **respuesta** del modelo puede tardar hasta **10 minutos** con modelos en la nube y **15** con el modelo local. El reloj corre por ronda: arranca cuando una ronda se envía al modelo, se pausa mientras corren las herramientas de esa ronda (una construcción en Blender o la lectura de una página tienen su propio límite, en la conexión) y vuelve a empezar en la ronda siguiente. Así, una tarea larga de muchas rondas nunca se corta por larga; lo que se corta es un proveedor que deja de responder. Cuando pasa, la tarea se cierra con lo que gastaron las rondas terminadas y el chat lo explica. **Configuración → Tiempo máximo por respuesta del modelo** cambia los minutos (de 1 a 25). Como último recurso, una corrida entera también se corta a los 25 minutos (`HYDRA_LLM_TIMEOUT_MIN` en el `.env` lo baja), por debajo del barrido de tareas atascadas de los 30 minutos.

## "El modelo se quedó repitiendo el mismo texto"

Un modelo puede caer en un bucle: escribe la misma frase o el mismo bloque una y otra vez, en su respuesta o en su razonamiento, y no termina nunca. Pasa sobre todo con modelos locales chicos e instrucciones largas, y la misma tarea puede andar un día y quedar en bucle al siguiente. HydraOps lee lo que el modelo local escribe mientras lo escribe (LM Studio, llama.cpp y otros servidores que hablan el mismo protocolo) y corta la llamada apenas el final del texto es un mismo bloque repetido muchas veces, en vez de dejar la computadora ocupada hasta el límite de tiempo de arriba. El chat lo avisa y la tarea se cierra; no se reintenta sola, porque un modelo que entró en bucle con una tarea suele volver a hacerlo.

Mandá la tarea de nuevo y, si vuelve a pasar, dale otro modelo a ese agente. El corte busca un bloque que se repite igual: a un modelo que da vueltas con palabras distintas cada vez lo sigue frenando solo el límite de tiempo. Los modelos en la nube no se vigilan así. `HYDRA_LLM_REPEAT_CUT=0` en el `.env` apaga el corte.

## El agente dice que hizo algo y no cambió nada

Algunos modelos, sobre todo los locales chicos, escriben que están usando una herramienta («*(ejecutando `project_write` en main.c)*», «listo, el archivo quedó corregido») sin llamarla. No se leyó ni se escribió nada, y la respuesta siguiente se apoya en un trabajo que nunca ocurrió. Cuando una respuesta nombra una herramienta que el agente tiene y la tarea no la llamó, el chat lo dice bajo la respuesta: *«La respuesta nombra project_write, pero el agente no llamó esa herramienta en esta respuesta. Si dice que la usó, eso no pasó.»* La misma línea sigue a la respuesta en Telegram, y el próximo pedido del agente queda avisado, para que no continúe como si el trabajo estuviera hecho.

El aviso mira solo los nombres de las herramientas, así que tiene dos límites. Una respuesta que afirma un trabajo sin nombrar ninguna herramienta («ya lo arreglé») no lo recibe. Y una respuesta que nombra una herramienta por otro motivo (para decir que *no* la usó, o para listar lo que puede hacer) lo recibe igual; por eso está redactado como condición. Un nombre que ya estaba en tu propio mensaje nunca lo dispara. Si un agente lo hace seguido, dale un modelo que llame herramientas de forma confiable: es un hábito del modelo, no una opción.

## No arranca: NATS no se encuentra

El binario `nats-server` tiene que estar en el `PATH`, en una carpeta `nats/` del repositorio, o apuntado con `NATS_SERVER_BIN` en el `.env` — ver [Instalación](./02-installation.md). El instalador de Windows lo trae dentro; esto solo aplica al modo desde el código.

## No arranca: el puerto 3000 está ocupado

Otra cosa escucha en el 3000 (¿otra instancia de HydraOps?). Cerrá la otra aplicación o cambiá `PORT` en el `.env`.

## Desde otro equipo no llego a la aplicación

- ¿`HYDRA_HOST=0.0.0.0` **y** `HYDRA_AUTH_TOKEN` en el `.env`? Sin token, la API se queda en `127.0.0.1` a propósito.
- ¿El cortafuegos de la máquina permite el puerto 3000?
- Tras demasiados intentos fallidos de login hay un bloqueo temporal por IP: esperá unos minutos.

## He perdido el token

Está en claro en el `.env` del servidor (`HYDRA_AUTH_TOKEN`). Cambialo cuando quieras y reiniciá la pila; las sesiones abiertas siguen valiendo hasta que caduquen o cierren sesión.

## El instalador de Windows falla al actualizar

Cerrá HydraOps antes de instalar: el instalador no puede sobrescribir archivos en uso.

## El botón Actualizar dice que se cambiaron archivos de la aplicación

Pasa en una instalación desde el código fuente. La actualización pone los archivos de la versión nueva sobre el clon, así que se detiene cuando ahí se cambió un archivo que trae la aplicación, y nombra cuáles. Guardá tu cambio en otro lado o descartalo (`git checkout -- <archivo>`) y volvé a tocar **Actualizar**.

Los archivos tuyos que Git no registra (un add-on en `my_addons/`, una nota, un script) no detienen la actualización desde la 0.1.111. Antes de esa versión cualquiera de ellos la detenía, con el aviso "hay cambios locales en el repositorio". Para salir de una versión anterior, decile a Git que ignore la carpeta y volvé a tocar **Actualizar**:

```bash
cd ~/HydraOps
echo "/my_addons/*/" >> .git/info/exclude     # tus add-ons (0.1.110 y anteriores)
echo "/projects/" >> .git/info/exclude        # tus proyectos (0.1.102 a 0.1.105)
```

Nada tuyo se toca. Si el aviso sigue, `git status` muestra qué otro archivo estorba.

Al actualizar a la 0.1.111, el add-on de ejemplo `get_current_time` sale de `my_addons/`: los ejemplos pasaron a `examples/my_addons/`, para que en la carpeta quede solo lo tuyo. Si un agente tuyo lo usaba, copialo de vuelta: `cp -r examples/my_addons/get_current_time my_addons/` y reiniciá.

## Un post que guardé en el calendario me vuelve a pedir aprobación a la hora de publicar

Esa entrada es una tarea con el texto adentro ("el viernes publicá esto"), no una publicación programada. Aprobaste la tarea; a su hora el agente escribe la publicación de nuevo, y una publicación siempre espera tu aprobación. Las entradas guardadas antes de la 0.1.107 son de ese tipo. Abrí la entrada en el Calendario: una publicación programada muestra su cuenta y su texto y no nombra ninguna tarea. Para cambiar una, quitala y pedile al agente que programe la publicación de nuevo: la tarjeta que aprobás entonces es la publicación con su fecha, y sale a su hora sin preguntar. Ver [Tareas programadas](./10-scheduled-tasks.md#el-calendario).

## Algo se rompió después de una actualización

Antes de cada actualización iniciada desde la barra lateral, HydraOps hace una copia de tu instalación (agentes, skills, usuarios, configuración, base de datos). Abrí **Sistema → Copias de seguridad**, buscá la copia marcada *antes de actualizar* y tocá **Restaurar**: la app se reinicia con los datos que tenías antes. Tu estado actual también queda guardado como copia, así que no se pierde nada por probar. La copia es de la versión anterior, así que las migraciones de siempre la ponen al día al arrancar. Ver [Estadísticas y Sistema](./11-stats-system.md#copias-de-seguridad).

## Después de reiniciar la computadora, mi buscador propio no encuentra nada

Un servicio que sale a la web (SearXNG, Crawl4AI) lo hace por el filtro de HydraOps, un contenedor que el motor arranca solo cuando la computadora enciende. Si arranca antes de que la red tenga sus servidores de nombres, se queda sin ninguno: los servicios siguen corriendo y no llegan a nada, una búsqueda responde sin resultados y `web_search` cae en DuckDuckGo. Desde la 0.1.129 HydraOps revisa el filtro poco después de arrancar, y cada tanto después, y lo reinicia cuando pasa esto. En una versión anterior, reinicialo vos:

```bash
docker restart hydraops-egress
```

Hay un segundo camino al mismo resultado. Cuando el motor arranca todos los contenedores al encender, puede darle la dirección del filtro a un servicio antes de que el filtro arranque, y entonces el filtro queda parado: `docker ps -a` muestra `hydraops-egress` como terminado. La tarjeta de Docker marca cada servicio que queda aislado como **sin salida a la web**. Desde la 0.1.131 HydraOps mantiene esa dirección fuera del alcance de los servicios y arranca el filtro solo. En una versión anterior, pará en **Herramientas → Docker** los servicios que salen a la web, arrancá el filtro y volvé a arrancar los servicios:

```bash
docker start hydraops-egress
```

## Una conexión (servidor MCP) no conecta

Abrí **Herramientas → Conexiones** y mirá su estado. *Ningún agente la usa todavía*: dásela a un agente en Agentes → Herramientas; un worker solo arranca los servidores que tienen sus agentes. *Sin respuesta · se reintenta sola*: la aplicación que maneja está cerrada (abrí Blender, iniciá el servidor del add-on) o falta el lanzador; **Ver** dice si `uvx`, `npx` o `docker` está instalado y cómo conseguirlo. No hace falta reiniciar nada: se reintenta en la próxima tarea. El primer arranque de un servidor puede tardar un minuto o más, mientras se descarga.

## Un agente en "Automático" no genera imágenes

Actualizá a la 0.1.46 o superior: el motor por defecto anterior era un modelo de Google que ya no existe. Si sigue fallando, elegí un motor por nombre en la ficha del agente y revisá la clave de ese proveedor en Config.

## Borré un proyecto y su carpeta sigue en el disco

Un programa tenía abiertos archivos de la copia del agente cuando borraste el proyecto: un editor, un motor de juegos, un servidor de desarrollo tuyo. HydraOps lo avisó con la ruta de la carpeta y la elimina la próxima vez que arranca. Para liberar el espacio ahora, cerrá ese programa y borrá la carpeta (está dentro de `projects/` en la carpeta de datos). Tu propia carpeta del proyecto no se toca.

## El comando de un agente en un proyecto muestra solo parte de su salida

Un comando conserva el principio y el final de lo que imprimió y deja afuera el medio cuando es largo, y dice cuánto dejó afuera. Pedile al agente que mande la salida a un archivo y lea la parte que necesita, o que la filtre en el mismo comando. Antes de la 0.1.105 un comando largo podía dejarle al agente casi nada de su salida: actualizá.

## Una cuenta de Gmail dice que todavía llama directo a la API de Gmail

El servidor de Google para agentes de IA rechazó esa cuenta, y el aviso cita su respuesta. Dos cosas hacen que la acepte: la **Gmail MCP API** activada en tu proyecto de Google Cloud, y un cliente OAuth con **Use this client for an AI-powered agent** marcada (mirá [Gmail, sección 8](./09-tools.md)). Después pulsá **conectar de nuevo** en la fila de la cuenta. Hasta entonces la cuenta funciona como siempre; los términos de Google dejan de permitírselo a los agentes de IA el 1 de febrero de 2027.

## El servidor de Drive de Google rechazó una cuenta

La fila de la cuenta en **Herramientas → Google Drive** cita la respuesta de Google. Revisá tres cosas en el proyecto de Google Cloud de tu cliente OAuth: que la **Google Drive API** esté activada, que la **Google Drive MCP API** esté activada, y que el cliente tenga marcada la casilla **Use this client for an AI-powered agent**. Un cambio ahí puede tardar unos minutos. Después pulsá **Revisar de nuevo** en la fila.

## ¿Reinstalar borra mis datos?

No. Datos y claves viven fuera de la instalación (`%APPDATA%\HydraOps` y `%APPDATA%\hydraops\keys.json`). Desinstalar y reinstalar te devuelve tus agentes, tu historial y tus claves. Eso también significa que **borrar la aplicación no borra tus claves**: para eso, borrá esas dos carpetas.

## Dónde mirar cuando nada de esto encaja

Los logs: vista Sistema, o los archivos de `storage/logs/` en la carpeta de datos (en el modo systemd, `journalctl -u hydraops -f`). Con el fragmento del error, abrí un issue en el repositorio o escribí a **hi@hydraops.org**. También podés seguir el proyecto y escribirnos en X: [@HydraOpsApp](https://x.com/HydraOpsApp).
