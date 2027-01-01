# Proyectos

Un **proyecto** es una carpeta con tu código y un agente que trabaja en él. El agente lee el código, escribe el cambio, y vos ves lo que cambió como un diff. Nada llega a tu carpeta hasta que lo aceptás.

Cada proyecto tiene su pestaña en la sección **Proyectos** de la barra lateral, con tres partes: los archivos del proyecto, el chat con su agente y los cambios que esperan tu decisión.

## Qué necesitás

- **Git** instalado en tu equipo (versión 2.28 o más nueva), con tu nombre y tu correo configurados (o un autor elegido para el proyecto, ver [Autor de los commits](#autor-de-los-commits)). La [página Herramientas](./09-tools.md#1-instalar-git) tiene los pasos. Sin Git, la vista Proyectos lo avisa.
- Un **agente**. Sirve cualquiera; en un proyecto recibe las herramientas para los archivos del proyecto además de las suyas.
- **Permiso de escritura en la carpeta del proyecto.** En tu propio equipo lo tenés. Si HydraOps corre como servicio en un servidor, primero hay que listar la carpeta en la unidad del servicio: ver [Modo servidor](./12-server-mode.md#arrancar-solo-al-encender-linux-systemd).


No hace falta permitir la carpeta en Herramientas → Git ni tener un token de GitHub: un proyecto trabaja solo en tu equipo.

## Crear un proyecto

Pulsá **Nuevo proyecto** y completá:

- **Nombre.** Cómo se llama la pestaña.
- **Carpeta.** La ruta completa de la carpeta del proyecto: un repositorio de Git, o una carpeta que contiene varios (por ejemplo `backend` y `frontend`, cada uno un repositorio). Las carpetas de datos y de claves de HydraOps no pueden ser un proyecto.
- **Agente.** Un agente por proyecto.
- **Cargar también la memoria personal del agente.** Apagado por defecto; ver [Notas y memoria](#notas-y-memoria).

En los ajustes del proyecto también está **Avisar por Telegram las aprobaciones de este proyecto**, encendido por defecto. Un proyecto donde el agente corre muchos comandos envía un mensaje de Telegram por cada aprobación; apagado, lo que te espera en este proyecto espera solo en HydraOps, y el resto de tus avisos de Telegram queda como está.

Si la carpeta todavía no es un repositorio de Git, la pestaña ofrece convertirla:

- **Con los archivos que hay**: todos los archivos van a un primer commit. Lo que nombra un `.gitignore` queda afuera, así que escribí uno antes si la carpeta tiene dependencias o secretos.
- **Vacío**: el agente arranca de un proyecto vacío y tus archivos quedan como están, sin seguimiento.

Antes de que elijas, la pestaña dice cuántos archivos pondría la primera opción en ese commit. Si son miles lo avisa y nombra las carpetas que más tienen: casi siempre es señal de que falta un `.gitignore`.

Si la carpeta no tiene `.gitignore` y HydraOps reconoce qué tipo de proyecto es por un archivo que solo ese tipo tiene (Unity, Godot, Node.js, Python), ofrece **crear antes un `.gitignore`** para ese tipo, marcado por defecto. Deja afuera lo que la herramienta vuelve a generar sola: la carpeta `Library` de Unity, `node_modules`, un entorno virtual de Python, y en Node.js y Python también el archivo `.env`. No se borra nada de la carpeta, y un `.gitignore` que ya tengas no se toca nunca. Desmarcalo para guardar la carpeta tal como está.

Esto importa sobre todo en un proyecto de un motor de juegos: una carpeta de Unity abierta una vez en el editor tiene decenas de miles de archivos generados, y un commit que se los lleva solo se deshace haciendo el repositorio de nuevo.

## Cómo trabaja el agente

El agente **nunca escribe en tu carpeta**. Por cada repositorio del proyecto, HydraOps guarda una copia propia en una rama llamada `hydraops/<proyecto>`, hecha a partir del commit en el que está tu rama. El agente lee y escribe ahí.

Esto tiene tres consecuencias que conviene conocer:

- **El agente ve lo que está en un commit.** El trabajo que no guardaste en un commit no está en su copia, y tampoco lo que Git ignora: dependencias, compilaciones, archivos `.env`.
- **Sus cambios no corren en tu carpeta.** Tu servidor de desarrollo sigue sirviendo tu versión hasta que aceptes.
- **Puede ejecutar los comandos del proyecto, de a uno y solo cuando aprobás cada uno.** Las instalaciones, las pruebas, el chequeo de tipos y las compilaciones corren en tu computadora, sobre la copia del agente: ver [Comandos](#comandos).

Pedí en el chat del proyecto como en cualquier chat: *"agregá un campo `slug` a las notas y usalo en la lista"*. El agente no pide permiso por cada archivo, porque después decidís sobre el cambio completo.

## Revisar, aceptar o descartar

El panel **Cambios** lista cada archivo que el agente cambió, con las líneas agregadas y quitadas. Hacé clic en un archivo para ver su diff. Los mismos archivos aparecen marcados en el árbol: **A** agregado, **M** modificado, **D** borrado.

- **Aceptar** guarda los cambios en tu carpeta como **un commit en tu rama**, con tu nombre. El agente propone el mensaje, una línea que dice qué hace el cambio; editalo o escribí el tuyo. No se envía nada a GitHub: el push sigue siendo de las [herramientas de Git](./09-tools.md#git-commits-ramas-y-envíos-a-github) y de su aprobación.
- **Descartar** tira los cambios y devuelve la copia del agente a tu último commit. También podés descartar un solo archivo.

Aceptar nunca fuerza nada. Se detiene, y deja los cambios esperando, cuando:

- **Tu rama cambió las mismas líneas mientras tanto.** Descartá los cambios y pedíselo de nuevo al agente; parte de tu última versión.
- **Tu carpeta tiene trabajo sin guardar en los mismos archivos.** Hacé un commit de tus cambios o apartalos, y aceptá de nuevo.
- **Git no tiene nombre ni correo.** Configuralos una vez (ver [Herramientas](./09-tools.md#1-instalar-git)).

Si tu rama avanzó en *otros* archivos, el commit del agente simplemente se coloca encima.

Al agente se le avisa lo que hiciste. Aceptar, descartar y editar un archivo a mano ocurren fuera de la conversación, así que en su siguiente turno el agente recibe una nota breve: qué archivos quedaron en un commit, qué cambios descartaste y qué archivos editaste. No va a seguir como si un cambio descartado todavía estuviera ahí.

Mientras el agente está trabajando, Aceptar y Descartar esperan a que termine.

Los hooks de Git del repositorio (un lint al hacer commit, por ejemplo) **no corren** en estos commits. Un repositorio puede guardar sus hooks en una carpeta que el agente puede escribir, así que ejecutarlos sería ejecutar lo que el agente escribió.

## Leer y editar el código

Hacé clic en un archivo del árbol y se abre en un editor, en una pestaña junto a **Cambios**. Puede haber varios archivos abiertos a la vez.

- **Lo que ves es la copia del agente**: tu último commit más lo que espera ser aceptado. Las líneas que difieren de tu commit llevan una barra a la izquierda.
- **Podés editar.** Corregí un detalle vos mismo en vez de pedirlo. **Guardar** (o Ctrl+S) escribe tu edición en la copia del agente, donde se suma a los cambios que esperan tu decisión; llega a tu carpeta cuando aceptás, igual que el trabajo del agente. Lo que no guardaste no entra en lo que aceptás, y el panel Cambios te lo recuerda.
- **Mientras el agente trabaja, el archivo es de solo lectura.** Cuando termina, un archivo abierto muestra el texto nuevo por sí solo.
- **Si el agente cambió un archivo que estabas editando**, el guardado se detiene y lo avisa, para que el trabajo de ninguno de los dos se pise sin que lo veas. Vos elegís: cargar la versión del agente, o conservar tu texto y copiar lo que necesites.
- **Cerrar una pestaña con cambios sin guardar pregunta antes.** Ir a otra sección y volver conserva los archivos abiertos y lo que escribiste; recargar la página no.

**Copiar ruta** da la ubicación del archivo en tu propia carpeta, para abrirlo en tu editor de siempre. En la app de escritorio, **Mostrar en la carpeta** abre tu explorador de archivos con el archivo seleccionado; un archivo que el agente creó y todavía no aceptaste no está en tu carpeta, así que muestra la carpeta más cercana que sí existe. Recordá que tu carpeta tiene tu versión, no los cambios pendientes.

El editor abre archivos de texto de hasta 1 MB. Las imágenes, las compilaciones y otros archivos binarios no se muestran, y los archivos de credenciales (`.env` y sus variantes, claves) no se abren nunca. Las plantillas que un repositorio incluye para mostrar qué variables existen (`.env.example`, `.env.sample`, `.env.template`) son archivos comunes: vos y el agente pueden leerlas y escribirlas, así que no pongas valores reales en ellas.

## Comandos

El agente puede ejecutar los comandos del proyecto: instalar las dependencias, correr las pruebas y el chequeo de tipos, compilar, ejecutar un script o un generador. Lee lo que salió y sigue a partir de ahí, así que ya no tenés que correr cada comando y pegarle el resultado.

**Cada comando te espera.** Una tarjeta en el chat muestra el comando exacto y la carpeta donde correría, con **Aprobar** y **Rechazar**. Nada corre hasta que lo aprobás, y cada comando es una decisión aparte: no se pueden aprobar de una vez todos los comandos de una tarea.

Leé el comando antes de aprobar, y mirá también el cambio pendiente: un comando como `npm test` ejecuta el código del proyecto tal como lo tiene el agente ahora, incluidos los archivos que cambió y que todavía no aceptaste. La tarjeta los lista. También avisa cuando el comando probablemente **descargue e instale software de internet**, y por medio de qué: por las palabras del propio comando (`npm install`, `pip install`, `cargo build`, `curl`…) o por lo que el proyecto declara, como un build con `cmake` en un proyecto con manifiesto de vcpkg. Ese aviso nombra los gestores de paquetes que HydraOps conoce; cualquier comando puede usar la red, así que un comando sin el aviso no es una promesa de que no se descarga nada. Cuando las aprobaciones se anuncian por Telegram, el mensaje de un comando trae lo mismo: el comando, su carpeta, lo que probablemente descargue y cuántos archivos sin aceptar ejecuta. Corre **en tu computadora, con tu usuario y las herramientas que tenés instaladas**, y nada lo aísla del resto de la máquina: un comando aprobado puede hacer lo mismo que vos desde una terminal. Eso es lo que hace que funcione con cualquier lenguaje y cualquier herramienta sin preparar nada (si podés compilar el proyecto en una terminal, el agente también), y por eso la decisión es tuya cada vez.

- **Dónde corre.** En la copia del proyecto del agente, con los cambios en los que está trabajando, no en tu carpeta. Lo que un comando escribe queda en esa copia: un archivo que genera forma parte del cambio pendiente, y lo que Git ignora (`node_modules`, compilaciones) queda ahí sin aparecer en el diff. A tu carpeta sigue llegando solo lo que aceptás.
- **Qué shell.** bash, en todos los sistemas, para que el agente escriba una sola sintaxis. En Windows es el bash que viene con Git; si no está, PowerShell. Los ajustes muestran cuál se usa.
- **Qué no recibe.** Los ajustes propios de HydraOps (su token, sus direcciones) se quitan del entorno del comando. Tus archivos de claves (`.env`, `.dev.vars`) no están en la copia del agente.
- **Git queda en la pestaña.** Un comando que cambiaría algo con Git (`git commit`, `git push`, `git reset`…) se rechaza antes de preguntarte: aceptás y hacés el commit desde la pestaña. Lo mismo `git config`, incluso para leer, porque la configuración de Git puede tener un token; el agente sabe con qué autor salen los commits del proyecto porque se lo dice el propio proyecto, así que no tiene motivo para mandarte a configurar Git. Un comando pedido mientras el proyecto no está listo (su carpeta todavía no tiene commits) se responde igual, sin tarjeta. Un generador que inicia un repositorio propio dentro del proyecto pierde los datos de ese repositorio; sus archivos quedan como archivos de tu proyecto.
- **Límites.** Un comando tiene 10 minutos salvo que el agente pida más (hasta 30) y se detiene, con todo lo que haya iniciado, cuando se le acaba el tiempo. Un comando a la vez por proyecto.

Lo que no hace:

- **Un programa que queda corriendo**, como un servidor de desarrollo o un vigilante de archivos: eso es un [servidor](#servidores), que se inicia aparte.
- **Nada que haga preguntas.** Nadie puede responder, así que el agente pasa cada elección como opción del comando.

Si rechazás un comando, no corre y el agente se entera; no debería volver a pedirlo salvo que se lo digas.

## Servidores

Un servidor de desarrollo, un vigilante de archivos: un programa que queda corriendo no es un comando, que tiene que terminar. El agente lo inicia como un **servidor** del proyecto, y sigue en marcha después de que el agente respondió, así podés abrir la página mientras los dos siguen trabajando.

- **Iniciar uno te espera**, como un comando: la tarjeta muestra el comando exacto, la carpeta, los archivos que el agente cambió y que no aceptaste, y cuáles de tus archivos de claves se van a copiar. Corre en tu computadora, con tu usuario y tus herramientas, sin nada que lo aísle.
- **Dónde lo ves.** Arriba de los cambios, la pestaña lista lo que está corriendo, con la dirección que imprimió el servidor (un enlace que podés abrir), sus últimas líneas de salida y **Detener**. El agente también puede leer esa salida y detener un servidor; ninguna de las dos cosas te pregunta nada.
- **Corre la copia del agente**, con sus cambios pendientes. La mayoría de los servidores de desarrollo se recargan solos cuando cambia un archivo, así que ves el trabajo del agente a medida que avanza, antes de aceptarlo.
- **Varios a la vez**, hasta tres por proyecto, cada uno con un nombre: una API y un frente web, por ejemplo.
- **Cuándo termina.** Cuando vos o el agente lo detienen, cuando borrás el proyecto y cuando se cierra HydraOps. Uno que quedó corriendo porque HydraOps terminó de golpe se detiene la próxima vez que arranca.

### Tus archivos de claves

Un servidor corre la copia del agente, y tus archivos de claves (`.env`, `.dev.vars` y sus variantes) no están en ella, así que un servidor que los necesite arrancaría sin ellos. En los ajustes del proyecto, en **Archivos de claves para los servidores del proyecto**, marcá los que un servidor necesita. Al principio no hay ninguno marcado.

- Se **copian a la copia del agente cuando un servidor arranca y se quitan cuando se detiene el último**. Entre una corrida y otra no están.
- Solo se puede copiar un archivo que **Git ignora** en tu repositorio: uno que no ignora terminaría en el cambio pendiente.
- **El agente sigue sin poder abrirlos.** Pero el código que corre el servidor, que el agente pudo haber cambiado, sí puede leerlos: eso es lo que significa correr su código con tus claves. Usá claves de prueba cuando puedas, y mirá el cambio pendiente antes de aprobar un inicio.

## Instrucciones: HydraOps.md

`HydraOps.md`, en la raíz de la carpeta del proyecto, guarda las instrucciones del proyecto: cómo se construye y se ejecuta, sus convenciones, qué no tocar. El agente lo recibe en cada mensaje del proyecto. Abrilo desde la columna izquierda para escribirlo o editarlo.

Como va entero en cada mensaje, el archivo admite **32 KB como máximo** (unos 9.000 tokens). Debajo de la caja ves su tamaño y cuánto cuesta, más o menos, en cada mensaje, y un texto que pasa el límite no se guarda: la pantalla dice por cuánto. Dejá acá lo que rige siempre, y poné el material largo de consulta (un documento de diseño, una especificación) en un archivo del proyecto al que estas instrucciones apunten: el agente lee la parte que necesita.

El agente sigue **solo el texto que aceptaste**:

- Si el archivo vino con la carpeta (un repositorio clonado, la copia de un colega) o cambió por fuera de HydraOps, la pestaña muestra **a revisar** y el agente no lo recibe hasta que lo aceptes.
- Si le pedís al agente que escriba o actualice las instrucciones, su propuesta espera tu aprobación en el chat, todas las veces, con el texto completo en la tarjeta.

## Los dos archivos y tus commits

`HydraOps.md` y `ProjectMemory.md` viven en tu carpeta, pero **no forman parte de tus commits**. Cuando la carpeta del proyecto es un repositorio, HydraOps los anota en la lista de exclusión propia del repositorio (`.git/info/exclude`), que queda en tu equipo: tu `.gitignore` no se toca, y un `git add .` los deja fuera.

- **Para versionarlos** (por ejemplo, para compartir las instrucciones con un equipo), abrí `.git/info/exclude`, borrá las dos líneas con sus nombres y dejá la línea de HydraOps que está encima: esa línea le dice a HydraOps que no los vuelva a agregar.
- **Si alguno ya está en el historial de tu repositorio**, ignorarlo no hace que Git deje de seguirlo. La pestaña lo avisa y da el comando: `git rm --cached <archivo>`, y luego un commit. El archivo queda en tu carpeta.

## Notas y memoria

`ProjectMemory.md`, también en la raíz de la carpeta, es donde el agente guarda notas sobre el proyecto: decisiones y sus razones, cómo está hecho algo, qué se probó. Las agrega por su cuenta, y podés pedírselo: *"anotá que la API corre en el puerto 4000"*. Cada mensaje del proyecto lleva estas notas. Podés leerlas desde la columna izquierda y editar el archivo con cualquier editor.

Las notas le llegan al agente como notas, no como órdenes, y cuentan como contenido de fuera de la aplicación (ver [Seguridad](./13-security.md)): el archivo puede venir con una carpeta clonada.

Por defecto la **memoria personal** del agente, lo que recuerda de su propio chat, no se carga en un proyecto, y "recordá esto" va a las notas del proyecto. Activá **Cargar también la memoria personal del agente** en los ajustes del proyecto para tener las dos.

## El chat del proyecto es aparte

El chat de un proyecto no es el chat propio del agente. Tiene su historial, y lo que hablás en uno no está en el otro. Así el trabajo largo de un proyecto queda fuera de tus conversaciones de todos los días con el agente, y al revés.

Los comandos con barra también funcionan aquí, incluido `/plan` (ver [Comandos](./15-commands.md)): en modo plan el agente solo lee el proyecto y propone.

## Una conexión que sigue al proyecto

Algunas conexiones manejan el proyecto que está abierto en un programa: la conexión Unity trabaja en el editor de Unity. Una conexión así arranca para una sola carpeta, la que escribiste en su variable (`UNITY_PROJECT`), y de esas hay una sola. En el chat de un proyecto eso deja de ser asunto tuyo:

- Si la carpeta del proyecto es un proyecto de ese programa (para Unity, una carpeta con `ProjectSettings/ProjectVersion.txt` en su raíz), en este chat la conexión arranca **para esta carpeta**. El agente le habla al editor abierto en este proyecto, diga lo que diga tu variable.
- Cada proyecto tiene la suya. Dos proyectos con sus dos editores abiertos funcionan a la vez, cada chat con su editor.
- El agente necesita la conexión entre sus herramientas, como siempre (**Agentes → Herramientas**). No hay nada más que configurar.
- Si el editor no está abierto en este proyecto, el agente no tiene las herramientas de esa conexión en este chat: abrilo, y el próximo mensaje las encuentra.
- Después de un rato sin que ninguna tarea del proyecto la use, la conexión propia del proyecto se cierra. La próxima tarea la vuelve a arrancar.

Los ajustes del proyecto (el engranaje junto al agente) listan estas conexiones en **Conexiones en este proyecto**, con la carpeta en la que trabajan, y avisan cuando el agente del proyecto no tiene alguna.

Fuera del chat de un proyecto, y en un proyecto cuya carpeta no es de ese tipo, la conexión funciona como la configuraste.

> **Lo que hace una conexión así queda hecho al momento, en tu carpeta.** Todo lo demás en un proyecto te espera: el agente escribe en su propia copia y vos aceptás o descartás. Una conexión como la de Unity es distinta, porque el editor está abierto en tu carpeta real: un objeto que el agente crea, una escena que cambia o un paquete que agrega está ahí en cuanto corre la herramienta, sin revisión. Y al revés: un script que el agente escribe con las herramientas del proyecto queda en su copia, así que el editor no lo ve hasta que lo aceptás. Las herramientas que pueden hacer cualquier cosa (ejecutar código en el editor) siguen esperando tu aprobación, como en todos lados.

## Ajustes y borrado

El engranaje junto al agente abre los ajustes del proyecto: su nombre, su agente, el interruptor de la memoria, si sus aprobaciones se avisan por Telegram y con qué autor salen sus commits. En **Comandos** dice cómo corren los comandos del agente en esta computadora y con qué shell, y en **Archivos de claves para los servidores del proyecto** elegís cuáles de tus archivos de claves recibe un servidor.

### Autor de los commits

Un proyecto nuevo cuyo agente tiene una llave de GitHub empieza con la cuenta de esa llave como autor, para que sus commits salgan con la misma cuenta que los sube. Si el agente no tiene llave, o si el repositorio de la carpeta ya tiene un autor propio, los commits salen con el autor que dice el Git de tu computadora: el nombre y el correo que configuraste al instalarlo. **Autor de los commits** muestra la opción elegida y te deja cambiarla. Hay tres opciones:

- **El Git de esta computadora**: no se configura nada para el proyecto.
- **La cuenta de la llave de GitHub del agente**: la llave con la que trabaja el agente del proyecto, la que nombra su lista de herramientas (ver [GitHub: una llave por agente](./09-tools.md#github-una-llave-por-agente)). Tus otras llaves no se ofrecen: el agente no puede subir con ellas. El nombre es el de la cuenta, y el correo es el que GitHub le da a esa cuenta para los commits (termina en `users.noreply.github.com`): GitHub enlaza los commits a la cuenta y no se muestra ninguna dirección tuya.
- **Un nombre y un correo** que escribís vos.

El autor se escribe en la configuración del propio repositorio del proyecto (en cada repositorio, si tiene varios). Por eso vale para los commits que se hacen cuando aceptás cambios, para los del agente y para los que hagas vos desde una terminal en esa carpeta. La configuración de Git de tu computadora no se toca. Al volver a **El Git de esta computadora**, se quita del repositorio. Borrar el proyecto no lo quita: el repositorio es tuyo y conserva el autor que elegiste.

Debajo de la opción, el panel muestra con qué autor saldría un commit hecho ahora, tal como lo responde Git. Si le das otro agente al proyecto, u otra llave al agente, el autor queda como estaba y el panel avisa que viene de una llave que el agente ya no usa: al guardar los ajustes pasa a la cuenta de la llave del agente, salvo que elijas otra opción.

Los commits que ya existen conservan su autor: HydraOps no reescribe el historial. Si un proyecto tiene commits que no querés bajo una cuenta, arreglalo antes de publicarlo.

**Borrar el proyecto** quita las copias del agente y su rama. Tu carpeta, sus archivos, los dos archivos del proyecto y el historial del chat quedan. Si todavía hay cambios esperando, al borrar se avisa que se van a perder.

Si otro programa tiene abiertos archivos de la copia (un editor o un motor de juegos trabajando sobre ella), la copia no se puede eliminar en ese momento. HydraOps lo avisa, con la carpeta, y la elimina la próxima vez que arranca; también podés cerrar ese programa y borrar la carpeta vos. El proyecto se borra de todos modos.

## Seguridad, en breve

- Las herramientas del agente alcanzan solo las copias del proyecto: ninguna otra carpeta, nada de los datos propios de Git, ningún archivo de credenciales, ningún enlace que lleve a otro lado.
- El código que escribió el agente corre solo como un comando o un servidor que aprobaste, mostrado tal como va a correr. Corre en tu computadora sin aislamiento: la protección es tu aprobación, así que leelo. HydraOps no ejecuta nada del agente por su cuenta.
- Leer código cuenta como leer contenido externo: después, lo que el agente quiera enviar o hacer fuera del proyecto espera tu aprobación, como en cualquier tarea (ver [Seguridad](./13-security.md)).
- Un push siempre espera tu aprobación.
