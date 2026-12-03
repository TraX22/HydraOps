# Política de seguridad

[English](SECURITY.md) | **Español**

## Cómo reportar un fallo

Escribí a **security@hydraops.org**, o usá el **reporte privado de vulnerabilidades** de
GitHub: pestaña *Security* → *Report a vulnerability*. Los dos canales son privados hasta
que exista un arreglo.

Por favor, no abras un issue público para un fallo de seguridad.

## Qué esperar

Es un proyecto mantenido por una sola persona: la respuesta puede tardar días. Se le da
crédito a quien reporte, salvo que prefiera lo contrario.

## Postura actual — leelo antes de reportar

Estas no son vulnerabilidades, son decisiones de diseño conocidas y documentadas. Un reporte
sobre ellas no aporta nada nuevo:

- **Las conexiones desde la propia máquina no pagan peaje.** La API escucha de fábrica
  **solo en loopback** (`127.0.0.1`) y abrirla a la red es una decisión explícita
  —`HYDRA_HOST=0.0.0.0`— que exige definir `HYDRA_AUTH_TOKEN` (sin token, la API se queda
  en loopback). El tráfico loopback se acepta sin token a propósito: un proceso local ya
  puede leer el disco entero, así que pedírselo no suma seguridad — y si adelante hay un
  proxy inverso, existe `HYDRA_AUTH_STRICT=1`. El token viaja en claro por HTTP: está
  pensado para la red local; para acceso desde internet, poné HTTPS o una VPN adelante.
- **Los agentes ejecutan herramientas.** Eso es lo que hacen. El guard
  (`packages/addons/src/guard.ts`) bloquea rutas de credenciales, comandos catastróficos y
  pedidos a redes internas, y tapa secretos en los resultados, pero **no es un sandbox**:
  un aislamiento real requiere contenedores, y está en el mapa. Lo mismo vale para los
  comandos de un proyecto (`project_run`): cada uno espera la aprobación del usuario, y una
  vez aprobado corre en su computadora con sus permisos.
- **El código de un add-on corre con los mismos permisos que HydraOps.** Lo que escribís
  en `my_addons/` se carga tal cual. Un add-on del catálogo, de un repositorio de GitHub o
  escrito por un agente (`create_addon`) se instala recién después de que ves todos sus
  archivos, y entra apagado; cuando lo prendés, su código es de confianza como el tuyo.
- **Un almacén de claves sin llavero ni frase es débil.** Las claves están cifradas, y la
  clave maestra vive en el llavero del sistema o sale de `HYDRA_KEYSTORE_PASSPHRASE`. Un
  servidor Linux sin ninguno de los dos la guarda en un archivo `master.key` al lado de los
  almacenes, que solo puede leer su usuario. HydraOps avisa que ese caso es débil; poné una
  frase para evitarlo.

Sí interesan, y mucho:

- fugas de claves de API fuera del key-proxy, o una clave que llega a otra dirección que
  la que tenía cuando se escribió (la de una conexión o la de un servicio de un add-on);
- formas de saltarse el guard, escapes de ruta al leer o escribir archivos, SSRF en
  `fetch_url`;
- una acción que cambia algo y corre sin la aprobación del usuario después de que la tarea
  leyó contenido de afuera, o una acción retenida que aprueba alguien que no es el usuario;
- un add-on, una skill o una conexión que se instala con otro contenido que el que se le
  mostró al usuario;
- y cualquier camino por el que un prompt termine ejecutando algo que el usuario no pidió.

## Dónde viven las claves

Las claves reales están **solo** en el almacén de claves cifrado, fuera del proyecto y de
la carpeta de datos: `%APPDATA%\hydraops\` en Windows, `~/.config/hydraops/` en Linux y
`~/Library/Application Support/hydraops/` en macOS. Ahí están las claves de API, las
sesiones de las cuentas que conectás (ChatGPT, X, Gmail) y las claves de las conexiones y
de los servicios de los add-ons, cada archivo cifrado con AES-256-GCM.

Ni el repositorio, ni la base de datos, ni el `.env`, ni las copias de seguridad, ni los
procesos worker llegan a verlas: donde debería ir una clave hay un marcador (`proxy`, o
`{{secret:NOMBRE}}` en una conexión o un add-on), y el key-proxy pone la clave en la
frontera de red, solo camino a la dirección a la que pertenece.

Si encontrás una clave real en cualquier otro lugar, **eso sí es un fallo** y merece un
reporte.
